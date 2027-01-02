// The notices the cloud pushes to all of a user's devices (5.10): a passkey added, removed or
// reset, a passkey whose signature counter went back, a device added. They come in hello's
// `notices` (those not acknowledged yet) and as events. Each is checked, kept once by its seq
// (the store), and acknowledged with notice.ack as the highest seq kept with none missing below
// it; a gap (a notice the cloud did not give) waits for the next hello, which gives again what
// was not acknowledged, and is logged once. A notice that does not check out is logged; if its
// seq can be read, a placeholder is kept under it (shown already, not in the run log), so that it
// does not hold back the ones after it; if not even its seq can be read, it is only logged.
//
// Two operators' command lines saying hello at once may both show the same notices: shown twice
// at worst, never lost. A notice swept after the 90 days the cloud keeps it, given again with the
// same seq, is taken for a new one; the cloud no longer gives it by then.
//
// Guardrails, not boundaries: a session injected on this device can suppress what the command
// line shows (it can run the command line, or change the data directory).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { isStableUser } from "@fluxvita/batolin-protocol/rules.ts";
import type {
  CloudNotices,
  DeviceToAskOf,
  Notice,
  NoticeEvent,
  NoticeInvite,
  NoticeKey,
  OpenedName,
} from "../local/store/cloud-notices.ts";
import type { RunEvent, Store } from "../local/store/store.ts";
import type { CloudLink, HubFollowed } from "./cloud-link.ts";
import { deviceNameProblem } from "./join.ts";
import type { HubOp } from "./line-names.ts";
import type { AcceptedInvite, OpeningNow } from "./waiting-invites.ts";

/** The latest `at` a Date can show (seconds). */
const MAX_AT_S = 8.64e12;

export const NOTICE_EVENTS: readonly NoticeEvent[] = [
  "passkey.added",
  "device.added",
  "passkey.reset",
  "passkey.removed",
  "passkey.counter_regressed",
  "confirm_key.added",
  "confirm_key.revoked",
  "user.reset",
  "line.removed",
  "hub.superseded",
  "pair_code.used",
  "reset_code.used",
  "reset_code.spoilt",
  "invite.waiting",
  "invite.accepted",
  "invite.declined",
  "invite.expired",
  "invite.opened",
  "admission.asked",
  "admission.crowded",
  "confirm_key.first",
  "user.removed",
  "collaborator.left",
  "collaborator.removed",
];

/**
 * To a LAN hub's administrator, of a code they gave: whose, and on which device (0053); and of the
 * first confirm key of somebody let in with an invitation, to the owners of their lines too (0063).
 */
export const CODE_EVENTS: readonly string[] = [
  "pair_code.used",
  "reset_code.used",
  "reset_code.spoilt",
  "confirm_key.first",
];

/**
 * Whether an event of the connection is a notice of a kind this version does not know (a newer
 * cloud's): it has a seq and an at, and is no queue's or stream's. Kept as a placeholder under
 * its seq, so that the ones after it are acknowledged.
 */
function unknownNotice(f: Record<string, unknown>): boolean {
  return (
    typeof f["event"] === "string" &&
    typeof f["seq"] === "number" &&
    typeof f["at"] === "number" &&
    f["queue"] === undefined &&
    f["stream"] === undefined
  );
}

/** A confirm_key.added notice's key, or null when the hub did not say all of it, or not so. */
function noticeKey(f: Record<string, unknown>): NoticeKey | null {
  const { device_id: device, key, first, how } = f;
  const thumbprint = (v: unknown): v is string =>
    typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v);
  if (!thumbprint(device) || !thumbprint(key) || typeof first !== "boolean") return null;
  return { device_id: device, key, first, ...(how === "reset_code" ? { how } : {}) };
}

/** Whether the device, or its key, was registered as the hub was restored on it (0052). */
const restored = (f: Record<string, unknown>): { restored?: true } =>
  f["restored"] === true ? { restored: true } : {};

/** An account of a LAN hub's, as a notice names it. */
const LOCAL_ACCOUNT = /^lan:[a-z0-9][a-z0-9._-]{0,31}$/;

/** A line.removed notice as the hub gave it (5.10), before it is kept. */
export interface LineRemovedNotice extends Notice {
  event: "line.removed";
  removed: {
    line: string;
    own: boolean;
    /** The line's version when it was removed. */
    version: number;
    proposal_id: string;
    /** Whether it was this user's line. */
    owner: boolean;
    /** This user's devices that took part in it. */
    devices: string[];
    /** Its owner, when the line went with their account (`because`: user_removed, 5.11). */
    account?: string;
  };
}

/** A collaborator.removed notice as the hub gave it (5.10), before it is kept. */
export interface OffLineNotice extends Notice {
  event: "collaborator.removed";
  removed: {
    line: string;
    /** Whether they left by themselves. */
    own: boolean;
    /** The line's version from then on. */
    version: number;
    /** This user's devices that took part in it. */
    devices: string[];
    /** The one they left on, told there already; null: none, or not said. */
    asked_on: string | null;
    /** Whose line it is. */
    account: string;
  };
}

function offLine(f: Record<string, unknown>, seq: number, at: number): Notice | string {
  const { line, version, account, self, devices, asked_on: on } = f;
  const why = (what: string) => `collaborator.removed ${seq}: ${what}`;
  if (!isName(line)) return why("line is not a line name");
  if (typeof version !== "number" || !Number.isSafeInteger(version)) {
    return why("version is not a whole number");
  }
  if (!isStableUser(account)) return why("account is not a user");
  if (typeof self !== "boolean") return why("self is not true or false");
  if (!Array.isArray(devices) || devices.some((d) => typeof d !== "string")) {
    return why("devices is not a list of devices");
  }
  const removed: OffLineNotice["removed"] = {
    ...{ line, own: self, version, account, asked_on: typeof on === "string" ? on : null },
    devices: devices as string[],
  };
  return { seq, event: "collaborator.removed", at, device_name: null, method: null, removed };
}

function lineRemoved(f: Record<string, unknown>, seq: number, at: number): Notice | string {
  const { line, version, proposal_id, by, owner, devices, because, account } = f;
  const why = (what: string) => `line.removed ${seq}: ${what}`;
  if (!isName(line)) return why("line is not a line name");
  if (typeof version !== "number" || !Number.isSafeInteger(version)) {
    return why("version is not a whole number");
  }
  if (typeof proposal_id !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(proposal_id)) {
    return why("proposal_id is not a proposal's");
  }
  if (by !== null && (typeof by !== "string" || deviceNameProblem(by, "en") !== null)) {
    return why("by is not a device name, nor null");
  }
  if (typeof owner !== "boolean") return why("owner is not true or false");
  if (!Array.isArray(devices) || devices.some((d) => typeof d !== "string")) {
    return why("devices is not a list of devices");
  }
  const removed: LineRemovedNotice["removed"] = {
    line,
    own: false,
    version,
    proposal_id,
    owner,
    devices: devices as string[],
    ...(because === "user_removed" && typeof account === "string" && LOCAL_ACCOUNT.test(account)
      ? { account }
      : {}),
  };
  return { seq, event: "line.removed", at, device_name: by, method: null, removed };
}

/** hub.superseded (5.11, 0052): another hub made with this one's key, by its certificate's code. */
function superseded(f: Record<string, unknown>, seq: number, at: number): Notice | string {
  const { of, code, address, since } = f;
  const why = (what: string) => `hub.superseded ${seq}: ${what}`;
  if (typeof of !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(of)) {
    return why("of is not a certificate's fingerprint");
  }
  if (typeof code !== "string" || !/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/.test(code)) {
    return why("code is not a certificate's");
  }
  if (
    typeof address !== "string" ||
    address.length > 100 ||
    !/^https:\/\/[0-9a-f.:[\]]+$/.test(address)
  ) {
    return why("address is not a hub's");
  }
  if (typeof since !== "number" || !Number.isSafeInteger(since) || since < 0 || since > MAX_AT_S) {
    return why("since must be Unix seconds");
  }
  const other = { of, code, address, since };
  return { seq, event: "hub.superseded", at, device_name: null, method: code, other };
}

const CHECK_CODE = /^[0-9A-Z]{5}-[0-9A-Z]{5}$/;

/** Devices to ask their person of, each checked; those that are not so are left out. */
export function devicesToAskOf(v: unknown): DeviceToAskOf[] {
  return (Array.isArray(v) ? v : []).flatMap((d: Record<string, unknown> | null) => {
    const { device_name: name, check_code: code } = d ?? {};
    return typeof name === "string" &&
      deviceNameProblem(name, "en") === null &&
      typeof code === "string" &&
      CHECK_CODE.test(code)
      ? [{ device_name: name, check_code: code }]
      : [];
  });
}

/** What an invite.accepted says was opened; nothing of a hub that does not say, or not so. */
function openedOf(f: Record<string, unknown>): Partial<NoticeInvite> {
  const { opens, match, devices, until } = f;
  if (opens !== "now" && opens !== "waiting") return {};
  const names = (Array.isArray(match) ? match : []).flatMap((m: unknown): OpenedName[] => {
    const prefix = (m as { prefix?: unknown } | null)?.prefix;
    return isName(m) ? [m] : isName(prefix) ? [{ prefix }] : [];
  });
  return {
    ...{ opens, match: names },
    ...(opens === "waiting" ? { devices: devicesToAskOf(devices) } : {}),
    ...(opens === "waiting" && Number.isSafeInteger(until) ? { until: until as number } : {}),
  };
}

/** A notice from its frame (an event, or an item of hello's notices), or why it is not one. */
export function parseNotice(f: Record<string, unknown>): Notice | string {
  const event = f["event"];
  if (typeof event !== "string" || !(NOTICE_EVENTS as readonly string[]).includes(event)) {
    return "not a notice event";
  }
  const seq = f["seq"];
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) {
    return `${event}: seq must be a positive integer`;
  }
  const at = f["at"];
  // Unix seconds, within the range a Date can show (8.64e15 ms).
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || at > MAX_AT_S) {
    return `${event} ${seq}: at must be Unix seconds`;
  }
  if (event === "line.removed") return lineRemoved(f, seq, at);
  if (event === "hub.superseded") return superseded(f, seq, at);
  if (event === "collaborator.removed") return offLine(f, seq, at);
  if (event === "collaborator.left") {
    const { line, account } = f;
    if (!isName(line)) return `${event} ${seq}: line is not a line name`;
    if (!isStableUser(account)) return `${event} ${seq}: account is not a user`;
    return { seq, event, at, device_name: null, method: null, invite: { line, account } };
  }
  // Of who asked with an invitation (0063): whom it is for, who has no account yet.
  if (event === "admission.asked" || event === "admission.crowded") {
    const { line, name } = f;
    const account = `lan:${String(name)}`;
    if (!isName(line)) return `${event} ${seq}: line is not a line name`;
    if (typeof name !== "string" || !LOCAL_ACCOUNT.test(account)) {
      return `${event} ${seq}: name is not an account's`;
    }
    return { seq, event, at, device_name: null, method: null, invite: { line, account } };
  }
  if (event.startsWith("invite.")) {
    const { line, account } = f;
    if (!isName(line)) return `${event} ${seq}: line is not a line name`;
    if (typeof account !== "string" || !LOCAL_ACCOUNT.test(account)) {
      return `${event} ${seq}: account is not a local account`;
    }
    const about = { invite: { line, account, ...openedOf(f) } };
    return { seq, event: event as NoticeEvent, at, device_name: null, method: null, ...about };
  }
  if (event === "user.removed") {
    const { account, lines, by } = f;
    if (typeof account !== "string" || !LOCAL_ACCOUNT.test(account)) {
      return `${event} ${seq}: account is not a local account`;
    }
    if (lines !== null && (!Array.isArray(lines) || !lines.every(isName))) {
      return `${event} ${seq}: lines is not a list of lines, nor null`;
    }
    if (by !== null && (typeof by !== "string" || deviceNameProblem(by, "en") !== null)) {
      return `${event} ${seq}: by is not a device name, nor null`;
    }
    return { seq, event, at, device_name: null, method: by, account: { account, lines } };
  }
  if (CODE_EVENTS.includes(event)) {
    const { account, device_name: device, check_code } = f;
    if (typeof account !== "string" || !LOCAL_ACCOUNT.test(account)) {
      return `${event} ${seq}: account is not a local account`;
    }
    if (typeof device !== "string" || deviceNameProblem(device, "en") !== null) {
      return `${event} ${seq}: device_name is not a device name`;
    }
    if (typeof check_code !== "string" || !CHECK_CODE.test(check_code)) {
      return `${event} ${seq}: check_code is not one`;
    }
    const admin = event === "confirm_key.first" && f["admin"] === true;
    const pairing = { account, check_code, ...(admin ? { admin: true as const } : {}) };
    return { seq, event: event as NoticeEvent, at, device_name: device, method: null, pairing };
  }
  if (event === "confirm_key.added" || event === "confirm_key.revoked" || event === "user.reset") {
    // by: the device it was confirmed on, by its name; null when none (5.11).
    const by = f["by"];
    if (by !== null && (typeof by !== "string" || deviceNameProblem(by, "en") !== null)) {
      return `${event} ${seq}: by is not a device name, nor null`;
    }
    if (event === "user.reset") return { seq, event, at, device_name: null, method: by };
    const name = f["device_name"];
    if (typeof name !== "string" || deviceNameProblem(name, "en") !== null) {
      return `${event} ${seq}: device_name is not a device name`;
    }
    const key = event === "confirm_key.added" ? noticeKey(f) : null;
    const more = {
      ...(key === null ? {} : { key }),
      ...(event === "confirm_key.added" && restored(f)),
    };
    return { seq, event, at, device_name: name, method: by, ...more };
  }
  if (event !== "device.added") {
    return { seq, event: event as NoticeEvent, at, device_name: null, method: null };
  }
  const name = f["device_name"];
  if (typeof name !== "string" || deviceNameProblem(name, "en") !== null) {
    return `${event} ${seq}: device_name is not a device name`;
  }
  const method = f["method"];
  if (method !== "device_code" && method !== "join_key" && method !== "pair_code") {
    return `${event} ${seq}: method must be device_code, join_key or pair_code`;
  }
  // Which device, by which proposal: a LAN hub's (5.11); one that does not say, or not so, is told.
  const { device_id, proposal_id } = f;
  const approval =
    typeof device_id === "string" &&
    /^[A-Za-z0-9_-]{43}$/.test(device_id) &&
    typeof proposal_id === "string" &&
    /^[A-Za-z0-9_-]{22}$/.test(proposal_id)
      ? { approval: { device_id, proposal_id } }
      : {};
  return { seq, event: "device.added", at, device_name: name, method, ...approval, ...restored(f) };
}

export interface NoticeKeeperOptions {
  notices: CloudNotices;
  /** The device the connection is for (cloud.json's device_id), or null. */
  deviceId(): string | null;
  /**
   * Sends notice.ack on the control channel: resolves with the reply frame, rejects (offline)
   * when there is no answer.
   */
  ack(seq: number): Promise<Record<string, unknown>>;
  log(line: string): void;
  /**
   * Acts on a line.removed notice, before it is kept (5.0): whether it was asked for on this
   * computer. One it throws for is not kept, so not acknowledged, and is given again.
   */
  lineRemoved?(n: LineRemovedNotice): { own: boolean };
  /**
   * The hub's storage has gone back (its `notices_id` is another): it says that this device takes
   * part in `lines`. Before the new name is kept, so that one it throws for, or a stop after it,
   * has it done again at the next hello.
   */
  wentBack?(lines: string[]): void;
  /** Acts on a collaborator.removed notice, before it is kept, in the same way (5.0). */
  offLine?(n: OffLineNotice): void;
  /** Told of each notice kept for the first time (for the run log). */
  kept?(deviceId: string, n: Notice): void;
}

export class NoticeKeeper {
  private readonly o: NoticeKeeperOptions;
  /** The ack in flight: one at a time, in order. */
  private acking: Promise<void> = Promise.resolve();
  /** The gaps logged already (device:seq), each once. */
  private readonly gapsLogged = new Set<string>();
  /** This connection's notices are of a numbering not taken yet: none is, all are given again. */
  private held = false;

  constructor(o: NoticeKeeperOptions) {
    this.o = o;
  }

  /**
   * As a CloudHandler that hears hello before any other: whether the hub numbers its notices anew,
   * before any of them is looked at; then the line.removed and collaborator.removed notices in it are
   * acted on before the lines it names are looked at (5.0).
   */
  readonly first = {
    hello: (reply: Record<string, unknown>): void => {
      this.held = !this.numbering(reply["notices_id"], reply["lines"]);
      if (this.held) return;
      const list = reply["notices"];
      if (!Array.isArray(list)) return;
      for (const f of list) {
        const event = (f as Record<string, unknown> | null)?.["event"];
        if (event === "line.removed" || event === "collaborator.removed")
          this.actOn(parseNotice(f as Record<string, unknown>));
      }
    },
  };

  /**
   * hello's `notices_id` (5.10): absent from a hub that never numbered them anew. False when it is
   * another and could not be taken.
   */
  private numbering(id: unknown, lines: unknown): boolean {
    const device = this.o.deviceId();
    if (id === undefined || device === null) return true;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(id)) {
      this.o.log("cloud: hello's notices_id is not one: ignored");
      return true;
    }
    if (this.o.notices.numbering(device) === id) return true;
    try {
      this.o.wentBack?.(Array.isArray(lines) ? lines.filter((l) => isName(l)) : []);
      this.o.notices.renumbered(device, id);
    } catch (err) {
      this.o.log(`cloud: the hub's notices wait for the next connection: ${String(err)}`);
      return false;
    }
    this.gapsLogged.clear();
    this.o.log("cloud: the hub numbers its notices anew: counted from the start here too");
    return true;
  }

  /** Whether `n` may be kept: one to be acted on that could not be may not. */
  private actOn(n: Notice | string): boolean {
    if (typeof n === "string") return true;
    if (n.event !== "line.removed" && n.event !== "collaborator.removed") return true;
    const device = this.o.deviceId();
    if (device !== null && this.o.notices.isKept(device, n.seq)) return true;
    try {
      if (n.event === "collaborator.removed") {
        this.o.offLine?.(n as OffLineNotice);
        return true;
      }
      const notice = n as LineRemovedNotice;
      const { own } = this.o.lineRemoved?.(notice) ?? { own: false };
      notice.removed.own = own;
      return true;
    } catch (err) {
      this.o.log(`cloud: notice ${n.seq} not acted on, to be given again: ${String(err)}`);
      return false;
    }
  }

  /** hello's reply: the notices not acknowledged yet. */
  hello(reply: Record<string, unknown>): void {
    // Kept as long as the cloud keeps them (90 days).
    this.o.notices.sweep();
    if (this.held) return;
    const list = reply["notices"];
    if (list === undefined) return;
    if (!Array.isArray(list)) {
      this.o.log("cloud: hello's notices is not an array");
      return;
    }
    for (const item of list) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        this.o.log("cloud: an item of hello's notices is not an object");
        continue;
      }
      this.take(item as Record<string, unknown>);
    }
    this.ackAfter();
  }

  /** An event of the connection: true if it was a notice (taken, or refused and logged). */
  event(f: Record<string, unknown>): boolean {
    if (!(NOTICE_EVENTS as readonly unknown[]).includes(f["event"]) && !unknownNotice(f)) {
      return false;
    }
    if (this.held) return true;
    this.take(f);
    this.ackAfter();
    return true;
  }

  /** The acks sent so far settled (tests). */
  settled(): Promise<void> {
    return this.acking;
  }

  private take(f: Record<string, unknown>): void {
    const n = parseNotice(f);
    const device = this.o.deviceId();
    if (typeof n === "string") {
      this.o.log(`cloud: a notice refused: ${n}`);
      // Its seq readable: a placeholder, so that the ones after it are acknowledged.
      const seq = f["seq"];
      if (device !== null && typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0) {
        this.o.notices.keepPlaceholder(device, seq);
      }
      return;
    }
    if (device === null) return;
    if (!this.actOn(n)) return;
    if (!this.o.notices.keep(device, n.removed === undefined ? n : keptRemoved(n))) return;
    try {
      this.o.kept?.(device, n);
    } catch (err) {
      this.o.log(`cloud: notice ${n.seq} kept, not recorded: ${(err as Error).message}`);
    }
  }

  private ackAfter(): void {
    this.acking = this.acking
      .then(() => this.ackNow())
      .catch((err: Error) => this.o.log(`cloud: notice.ack: ${err.message}`));
  }

  /** Acknowledges the contiguous highest, if it is new; offline waits for the next hello. */
  private async ackNow(): Promise<void> {
    const device = this.o.deviceId();
    if (device === null) return;
    const seq = this.o.notices.contiguous(device);
    const gap = this.o.notices.gapAfter(device, seq ?? this.o.notices.acked(device));
    if (gap !== null && !this.gapsLogged.has(`${device}:${gap}`)) {
      this.gapsLogged.add(`${device}:${gap}`);
      this.o.log(`cloud: notice ${gap} has not come; those after it wait for it`);
    }
    if (seq === null) return;
    try {
      const reply = await this.o.ack(seq);
      if (reply["ok"] === true) {
        this.o.notices.setAcked(device, seq);
      } else {
        const error = (reply["error"] ?? {}) as Record<string, unknown>;
        this.o.log(`cloud: notice.ack ${seq} refused: ${String(error["code"] ?? "?")}`);
      }
    } catch (err) {
      // Offline (or the connection went): the next hello gives them again.
      this.o.log(`cloud: notice.ack ${seq}: ${(err as Error).message}`);
    }
  }
}

/** What is kept of a notice of a line gone: not the devices, which are of no use later. */
function keptRemoved(n: Notice): Notice {
  const { line, own, account } = (n as LineRemovedNotice | OffLineNotice).removed;
  return { ...n, removed: { line, own, ...(account === undefined ? {} : { account }) } };
}

/** A notice as the run log records it (4.14 `notice`): action, device and reason. */
export function noticeRunEvent(n: Notice, ts: string): RunEvent {
  return {
    ts,
    type: "notice",
    action: n.event,
    ...(n.device_name === null ? {} : { device: n.device_name }),
    ...(n.restored === true
      ? { reason: "restored" }
      : n.method === null
        ? {}
        : { reason: n.method }),
    ...(n.removed === undefined ? {} : { line: n.removed.line }),
    ...(n.invite === undefined ? {} : { line: n.invite.line }),
  };
}

/** A notice as hello's `cloud_notices` gives it to an operator (4.14). */
export interface HelloNotice {
  action: string;
  /** When it happened on the cloud, Unix seconds. */
  at: number;
  device: string | null;
  reason: string | null;
  /** confirm_key.added: which key (5.11), for the device that has just made it not to warn. */
  device_id?: string;
  key?: string;
  first?: boolean;
  /** line.removed, collaborator.*: which line. */
  line?: string;
  /** hub.superseded, hub.followed: where the other hub is. */
  address?: string;
  /** hub.followed: where the hub before was, and until when this device can go back. */
  from?: string;
  back_until?: string;
  /** confirm_key.added: by a reset code. */
  how?: string;
  /** device.added, confirm_key.added: as the hub was restored, on that device. */
  restored?: true;
  /** CODE_EVENTS, user.removed: whose account; line.removed: its owner's, removed. The check code. */
  account?: string;
  check_code?: string;
  /** seat_stopped_asking (NoticeUnasked), with `line`. */
  seat?: string;
  users?: { user: string; name: string }[];
  /** user.removed (NoticeAccount). */
  lines?: string[] | null;
  /** join_not_seated: `never`, it runs commands without asking by now, or `other`. */
  why?: string;
  /** join_seated, join_not_seated (NoticeSeated), with `line` and `seat`. */
  session?: string | null;
  woken?: boolean;
  /** invite.accepted (NoticeInvite). */
  opens?: string;
  match?: OpenedName[];
  devices?: DeviceToAskOf[];
  until?: number;
  /** invite.accepted that waited for the owner: how it is now (waiting-invites.ts OpeningNow). */
  opening?: OpeningNow;
}

/** How it is now with what the invitation of a notice opens. */
export type OpeningOf = (invite: AcceptedInvite) => OpeningNow;

/** A notice kept, as an operator is given it (4.14 `cloud_notices`, notice.list). */
export function givenNotice(n: Notice, opening: OpeningOf): HelloNotice {
  return {
    action: n.event,
    at: n.at,
    device: n.device_name,
    reason: n.method,
    ...n.key,
    ...(n.restored === true ? { restored: true as const } : {}),
    ...(n.removed === undefined
      ? {}
      : {
          line: n.removed.line,
          ...(n.removed.account === undefined ? {} : { account: n.removed.account }),
        }),
    ...n.unasked,
    ...n.account,
    ...n.pairing,
    ...n.invite,
    ...n.seated,
    ...(n.invite?.opens === "waiting" ? { opening: opening(n.invite) } : {}),
    ...(n.other === undefined ? {} : { address: n.other.address, since: n.other.since }),
  };
}

/** This device's own word that it went over to a hub with another certificate (0052). */
export const followedNotice = (f: HubFollowed, origin: string | null): HelloNotice => ({
  action: "hub.followed",
  at: Math.floor(Date.parse(f.at) / 1000),
  device: null,
  reason: f.certificate,
  address: origin ?? "",
  from: f.from,
  back_until: f.until,
});

/**
 * hello's `cloud_notices` for an operator: the notices of `deviceId` not shown yet, marked shown
 * once the reply is written (4.14). Null when there are none.
 */
export function helloNotices(
  notices: CloudNotices,
  deviceId: string | null,
  opening: OpeningOf = () => null,
): { fields: { cloud_notices: HelloNotice[] }; written(ok: boolean): void } | null {
  if (deviceId === null) return null;
  const unshown = notices.unshown(deviceId);
  if (unshown.length === 0) return null;
  return {
    fields: {
      cloud_notices: unshown.map((n) => ({
        ...givenNotice(n, opening),
        // Done on this device: the command line does not warn of it (5.11).
        ...(notices.approvedHere(n) ? { approved_here: true } : {}),
      })),
    },
    written: (ok) => {
      if (ok) notices.markShown(unshown.map((n) => n.id));
    },
  };
}

/**
 * `extra` with this device's own word, once, that it went over to a hub with another certificate
 * (0052): told as the hub's notices are, though none of the hub's.
 */
export function withHubFollowed(
  extra: ReturnType<typeof helloNotices>,
  link: Pick<CloudLink, "status" | "hubFollowedSeen"> | null,
): ReturnType<typeof helloNotices> {
  const { hub_followed: f, origin } = link?.status() ?? { hub_followed: null, origin: null };
  if (link === null || f === null || f.seen) return extra;
  const own = followedNotice(f, origin);
  return {
    fields: { cloud_notices: [...(extra?.fields.cloud_notices ?? []), own] },
    written: (ok) => {
      extra?.written(ok);
      if (ok) link.hubFollowedSeen();
    },
  };
}

/** The control channel as notices need it (the cloud link's). */
export interface NoticeLink {
  deviceId(): string | null;
  request(op: HubOp, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/**
 * The notice keeper as the local process runs it: the store's notices, notice.ack on `link`
 * (asked for when needed: the link may be made after), and each notice kept recorded in the run
 * log (notice).
 */
export function makeNoticeKeeper(
  store: Store,
  link: () => NoticeLink | null,
  log: (line: string) => void,
  acts: Pick<NoticeKeeperOptions, "lineRemoved" | "offLine" | "wentBack"> = {},
): NoticeKeeper {
  return new NoticeKeeper({
    notices: store.cloudNotices,
    deviceId: () => link()?.deviceId() ?? null,
    ack: (seq) => {
      const l = link();
      if (l === null) return Promise.reject(new Error("no cloud link"));
      return l.request("notice.ack", { seq });
    },
    log,
    ...acts,
    kept: (_device, n) => store.appendEvent(noticeRunEvent(n, new Date().toISOString())),
  });
}
