// The states of this device's seats on lines on the cloud, reported to the cloud (5.10
// status.report): each change of a seat's state object, while the connection is ready (after
// sync.ready, step 5 of "重连之后的顺序"), and every such seat once each time it becomes ready
// (step 6). Only what other devices are shown goes: state, since, instance, waiting_for (at most
// 256 bytes), capabilities, and its name and description (0057; the cloud gives those to the
// user's own devices only). Nothing is queued while offline: the report at the next step 6
// carries the state then. The cloud keeps states in memory only (5.10), so this is all it has.

import { isErrorCode, ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { instanceHolder, isRfc3339 } from "@fluxvita/batolin-protocol/message.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { cutBytes } from "../cut-bytes.ts";
import type { SeatSignals } from "../local/signals.ts";
import { SEAT_STATES, type SeatStatus, type StatusObject } from "../local/status.ts";
import type { CachedLine } from "../local/store/cloud-lines.ts";
import { closedIn, type SeatClosed } from "../protocol/closed.ts";
import { type Description, describedIn, NOT_DESCRIBED } from "../protocol/description.ts";
import { type Capabilities, parseCapabilities } from "../protocol/hello.ts";
import type { Upstream } from "./deployment.ts";
import type { HubOp } from "./line-names.ts";

/** The longest waiting_for the cloud takes (5.10 status.report). */
export const REPORT_WAITING_FOR_BYTES = 256;

/** What status.report carries of a state object (5.10). */
export interface StatusReport extends Partial<Description> {
  line: string;
  seat: string;
  state: string;
  since: string;
  instance: string | null;
  waiting_for: string | null;
  capabilities: SeatStatus["capabilities"];
  /** It takes no work for now (0061); `tell`: until when is for other users too. */
  closed?: SeatClosed & { tell?: true };
  /**
   * 0033, each when known here: the signals (4.7; the cloud gives the question's text only to the
   * user's own devices), the command to attach to it (argv only: no env, no account's path
   * leaves the device), and its account's opaque identifier.
   */
  signals?: SeatSignals;
  attach_argv?: string[];
  account_ref?: string;
}

/** The cache of the cloud's lines, as far as which seats are this device's. */
export interface OwnedLines {
  joined(): string[];
  get(line: string): Pick<CachedLine, "names"> | null;
}

/** Whether `seat` on `line` is held by `deviceId` (the cache's names, 5.10 sync.pull). */
export function heldHere(
  lines: OwnedLines,
  deviceId: string | null,
  line: string,
  seat: string,
): boolean {
  if (deviceId === null) return false;
  return (lines.get(line)?.names ?? []).some(
    (n) => n.kind === "seat" && n.name === seat && n.device === deviceId,
  );
}

/** The seats on lines on the cloud held by `deviceId`. */
export function seatsHeldHere(
  lines: OwnedLines,
  deviceId: string | null,
): { line: string; seat: string }[] {
  if (deviceId === null) return [];
  return lines
    .joined()
    .flatMap((line) =>
      (lines.get(line)?.names ?? [])
        .filter((n) => n.kind === "seat" && n.device === deviceId)
        .map((n) => ({ line, seat: n.name })),
    );
}

const keyOf = (line: string, seat: string) => `${line}\u0000${seat}`;

export interface StatusReporterOptions {
  lines: OwnedLines;
  /** The device the connection is for (cloud.json's device_id), or null. */
  deviceId(): string | null;
  /**
   * A seat's current state object, or null when it has none; given here or later (useStatus:
   * the local process makes its state objects after the cloud link).
   */
  current?(line: string, seat: string): Promise<SeatStatus | null>;
  /**
   * Sends status.report on the control channel: resolves with the reply frame, rejects (offline)
   * when there is no answer.
   */
  send(report: StatusReport): Promise<Record<string, unknown>>;
  /** Whether the hub reported to runs on this computer, and so is its owner's (0061). */
  ownHub?(): boolean;
  /** Whether until when no work is taken is for other users to know (4.13 `tell_others`). */
  tellOthers?(): boolean;
  log(line: string): void;
}

export class StatusReporter {
  private readonly o: StatusReporterOptions;
  /** Past sync.ready on the current connection (step 5): reports go. */
  private isReady = false;
  /** Per seat: a report in flight, and the latest object to report after it. */
  private readonly flights = new Map<string, { next: SeatStatus | null }>();
  /** Per seat: what was last reported on this connection (a change of nothing reported is none). */
  private readonly reported = new Map<string, string>();
  /** Per seat: how many changes were told (step 6 does not report a state older than one). */
  private readonly changes = new Map<string, number>();
  private current: ((line: string, seat: string) => Promise<SeatStatus | null>) | null;

  constructor(o: StatusReporterOptions) {
    this.o = o;
    this.current = o.current ?? null;
  }

  /** Where the current state objects come from (the local process's Status). */
  useStatus(current: (line: string, seat: string) => Promise<SeatStatus | null>): void {
    this.current = current;
  }

  /** What status.report carries of `s`. */
  report(s: SeatStatus): StatusReport {
    const attach = (s as { attach?: { argv?: unknown } | null }).attach?.argv;
    return {
      ...(s.signals === undefined ? {} : { signals: s.signals }),
      ...(Array.isArray(attach) && attach.length > 0 && attach.every((a) => typeof a === "string")
        ? { attach_argv: attach as string[] }
        : {}),
      ...(typeof s.account_ref === "string" ? { account_ref: s.account_ref } : {}),
      line: s.line,
      seat: s.seat,
      state: s.state,
      since: s.since,
      // On a line on the cloud the instance carries the control plane's holder (4.14, !227).
      instance: s.instance,
      waiting_for:
        s.waiting_for === null ? null : cutBytes(s.waiting_for, REPORT_WAITING_FOR_BYTES),
      capabilities: s.capabilities,
      ...(s.closed == null ? {} : { closed: this.closedAsTold(s.closed) }),
      ...describedIn({ ...s }),
    };
  }

  /**
   * Until when is told to a hub known to be one's own, which keeps it from other users; to any
   * other only where its owner tells everybody: whoever has the hub could read it there (0061).
   */
  private closedAsTold(closed: SeatClosed): SeatClosed & { tell?: true } {
    if (this.o.tellOthers?.() === true) return { ...closed, tell: true };
    return this.o.ownHub?.() === true ? closed : { ...closed, until: null };
  }

  /**
   * A state object changed (status.follow's trigger): reported if it is this device's. The
   * trigger does not count a change of since alone; since moves with the state, which does.
   * Of its signals alone, the trigger has the conditions and the interval (4.14): none here.
   */
  changed(object: StatusObject): void {
    if (!("instance" in object)) return;
    const key = keyOf(object.line, object.seat);
    this.changes.set(key, (this.changes.get(key) ?? 0) + 1);
    if (!this.isReady) return;
    if (!heldHere(this.o.lines, this.o.deviceId(), object.line, object.seat)) return;
    this.enqueue(object);
  }

  /** Step 6: the connection is ready; every seat held here is reported once. */
  async ready(): Promise<void> {
    this.isReady = true;
    // A new connection (or the cloud restarted): every seat again, whatever was reported before.
    this.reported.clear();
    for (const { line, seat } of seatsHeldHere(this.o.lines, this.o.deviceId())) {
      if (!this.isReady || this.current === null) return;
      const key = keyOf(line, seat);
      const told = this.changes.get(key) ?? 0;
      const s = await this.current(line, seat);
      // A change told meanwhile was reported, or is on its way: this object may be older.
      if (s !== null && (this.changes.get(key) ?? 0) === told) this.enqueue(s);
    }
    await this.settled();
  }

  /**
   * The cache of `line` changed (pulled): its seats now held here that this connection has not
   * reported yet are reported once. A seat registered while connected changes state before the
   * cache has its name (the control plane answers, then the seat is made here, then the pull
   * comes), so that change was not reported; nor is a name moved to this device.
   */
  async lineChanged(line: string): Promise<void> {
    if (!this.isReady || this.current === null) return;
    for (const held of seatsHeldHere(this.o.lines, this.o.deviceId())) {
      if (held.line !== line) continue;
      const key = keyOf(line, held.seat);
      if (this.reported.has(key)) continue;
      const told = this.changes.get(key) ?? 0;
      const s = await this.current(line, held.seat);
      // A change told meanwhile was reported, or is on its way: this object may be older.
      if (s !== null && (this.changes.get(key) ?? 0) === told) this.enqueue(s);
    }
  }

  /** The connection is gone: nothing is reported until it is ready again. */
  disconnected(): void {
    this.isReady = false;
  }

  /** The connection's state changed (a CloudLink handler): anything but connected stops reports. */
  state(state: string): void {
    if (state !== "connected") this.disconnected();
  }

  /** The reports in flight settled (tests, and ready()). */
  async settled(): Promise<void> {
    while (this.flights.size > 0) await new Promise((r) => setImmediate(r));
  }

  private enqueue(s: SeatStatus): void {
    const key = keyOf(s.line, s.seat);
    const said = JSON.stringify(this.report(s));
    if (this.reported.get(key) === said) return;
    this.reported.set(key, said);
    const flight = this.flights.get(key);
    if (flight !== undefined) {
      flight.next = s;
      return;
    }
    const f = { next: null as SeatStatus | null };
    this.flights.set(key, f);
    this.fly(key, s, f).catch((err: Error) => {
      this.flights.delete(key);
      this.o.log(`cloud: status.report: ${err.message}`);
    });
  }

  private async fly(key: string, first: SeatStatus, f: { next: SeatStatus | null }): Promise<void> {
    let s: SeatStatus | null = first;
    while (s !== null && this.isReady) {
      // No longer held here (released, moved): nothing more of it.
      if (!heldHere(this.o.lines, this.o.deviceId(), s.line, s.seat)) {
        this.reported.delete(key);
        break;
      }
      const said = JSON.stringify(this.report(s));
      // Not taken (refused, or no answer on a connection still up): the same change goes again.
      if (!(await this.sendOne(s)) && this.reported.get(key) === said) this.reported.delete(key);
      s = f.next;
      f.next = null;
    }
    this.flights.delete(key);
  }

  /** Sends one report; whether the cloud took it. */
  private async sendOne(s: SeatStatus): Promise<boolean> {
    try {
      const reply = await this.o.send(this.report(s));
      if (reply["ok"] === true) return true;
      const error = (reply["error"] ?? {}) as Record<string, unknown>;
      this.o.log(
        `cloud: status.report ${s.seat} on ${s.line} refused: ${String(error["code"] ?? "?")}`,
      );
    } catch (err) {
      // Offline: the report at the next step 6 carries the state then.
      this.o.log(`cloud: status.report ${s.seat} on ${s.line}: ${(err as Error).message}`);
    }
    return false;
  }
}

// ---- seats on other devices (5.10 status.get, status.follow; 4.14 as !227 gives it) ----

/**
 * Whether `seat` on `line` is not this device's (the cache's names): another device's, or
 * another user's (`device` null, 6.2), whose state the cloud gives alike.
 */
export function heldElsewhere(
  lines: OwnedLines,
  deviceId: string | null,
  line: string,
  seat: string,
): boolean {
  // Not joined, or the key not cloud.json's: no seat can be told apart from this device's.
  if (deviceId === null) return false;
  return (lines.get(line)?.names ?? []).some(
    (n) => n.kind === "seat" && n.name === seat && n.device !== deviceId,
  );
}

/**
 * Why the state of a name on another device is not known (4.14 status.get): this device is not
 * connected to the cloud or it did not answer in time; the seat has not been reported yet; its
 * holding device is gone (5.5); a source (status.report is a seat's). Null when it is known.
 */
export type RemoteReason = "offline" | "not_reported" | "holder_offline" | "source";

/**
 * A seat on another device as the local protocol gives it (4.14, !227): the shape of a seat's
 * state object, with only line, seat, state, since, instance, waiting_for, capabilities and (for
 * the user's own devices only) its name and description
 * filled in, and device_name (the holding device's, for the user's own devices only) and
 * remote_reason; the rest null, arrays empty. `since` is null while the cloud has had no report.
 */
export type RemoteSeatStatus = Omit<
  SeatStatus,
  "since" | "undelivered" | "unconfirmed" | "failed_deliveries" | "account_ref"
> & {
  since: string | null;
  /** 0033: the holding device's report, for this user as the cloud gives it. */
  attach_argv: string[] | null;
  account_ref: string | null;
  undelivered: null;
  failed_deliveries: null;
  unconfirmed: null;
  device_name: string | null;
  remote_reason: RemoteReason | null;
};

/** A source on another device as status.get gives it (4.14): its name, unknown, and why. */
export interface RemoteSourceStatus {
  line: string;
  seat: string;
  state: "unknown";
  since: null;
  usage: null;
  remote_reason: RemoteReason;
}

/** How long status.get waits for the cloud's status.list before listing from the cache. */
export const STATUS_LIST_TIMEOUT_MS = 5_000;
/** How long a status.list's answer is used again for the same line (sessions poll status). */
export const STATUS_LIST_REUSE_MS = 1_000;
/** The most names a status.list may give, as a multiple of the cache's (and at least 64). */
const LIST_NAMES_FACTOR = 4;
const LIST_NAMES_MIN = 64;
/**
 * The longest since (RFC 3339 to the nanosecond, with an offset) and instance (two safe
 * integers) taken.
 */
const TIME_CHARS = 40;
const INSTANCE_CHARS = 33;

/** The state object of a seat on another device from the cloud's answer, or why it is not one. */
export function remoteObject(
  line: string,
  seat: string,
  r: Record<string, unknown>,
): RemoteSeatStatus | string {
  const { state, since, instance, waiting_for: waitingFor, capabilities } = r;
  const deviceName = r["device_name"];
  if (typeof state !== "string" || !SEAT_STATES.has(state)) return "state is not a seat's state";
  if (deviceName !== undefined && typeof deviceName !== "string") {
    return "device_name must be a string";
  }
  if (
    since !== null &&
    (typeof since !== "string" || since.length > TIME_CHARS || !isRfc3339(since))
  ) {
    return "since must be an RFC 3339 time or null";
  }
  if (
    instance !== null &&
    (typeof instance !== "string" ||
      instance.length > INSTANCE_CHARS ||
      instanceHolder(instance) === null)
  ) {
    return "instance must be an instance (<holder>.<sequence>) or null";
  }
  if (waitingFor !== null && typeof waitingFor !== "string") {
    return "waiting_for must be a string or null";
  }
  let caps: Capabilities | null = null;
  if (capabilities !== null) {
    try {
      caps = parseCapabilities(capabilities, "capabilities");
    } catch (err) {
      return (err as Error).message;
    }
  }
  return {
    line,
    seat,
    state: state as SeatStatus["state"],
    since,
    instance,
    host: null,
    session_id: null,
    last_active: null,
    capabilities: caps,
    undelivered: null,
    unconfirmed: null,
    failed_deliveries: null,
    // 0057: of the user's own devices only, as the cloud gives them; checked again here.
    ...NOT_DESCRIBED,
    ...describedIn(r),
    usage: [],
    waiting_for: waitingFor === null ? null : cutBytes(waitingFor, REPORT_WAITING_FOR_BYTES),
    closed: closedIn(r),
    // Never sent (4.16): this device's own seats only.
    attention: null,
    same_name: [],
    name_mismatch: null,
    follows_name: null,
    reply_blocked: null,
    batches_full: null,
    host_note: null,
    launcher: null,
    open: null,
    device_name: typeof deviceName === "string" ? deviceName : null,
    // 0033: what the holding device reported, for this user as the cloud gives it (the
    // question's text, the attach command and the account to the user's own devices only).
    // Checked again here; what does not pass is unknown, never the whole answer refused.
    signals: remoteSignals(r["signals"]),
    attach_argv: remoteArgv(r["attach_argv"]),
    account_ref:
      typeof r["account_ref"] === "string" && /^[A-Za-z0-9_-]{22,64}$/.test(r["account_ref"])
        ? r["account_ref"]
        : null,
    // The cloud's unknown (4.14 status.get): its holder gone (lost, the cloud's own mark), or
    // never reported (no since). One its device reported is that device's state: known.
    remote_reason:
      state !== "unknown"
        ? null
        : r["lost"] === true
          ? "holder_offline"
          : since === null
            ? "not_reported"
            : null,
  };
}

const UNKNOWN = { state: "unknown", reason: "not_reported" } as const;

/** Text from another device: control and unseen characters out, at most `max` characters. */
function remoteText(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, " ").trim();
  return t === "" ? null : [...t].slice(0, max).join("");
}

/** Another device's signals (4.7) as the cloud gave them, checked again; unknown where not. */
export function remoteSignals(v: unknown): SeatSignals {
  const o = (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {}) as Record<
    string,
    unknown
  >;
  const q = o["question"] as Record<string, unknown> | null | undefined;
  const kind = q?.["kind"];
  const since = q?.["since"];
  const question: SeatSignals["question"] =
    q !== null &&
    typeof q === "object" &&
    (kind === "permission" || kind === "question") &&
    typeof since === "string" &&
    since.length <= TIME_CHARS &&
    isRfc3339(since)
      ? {
          kind,
          tool: remoteText(q["tool"]),
          text: remoteText(q["text"]),
          options: Array.isArray(q["options"])
            ? q["options"]
                .slice(0, 32)
                .map((x) => remoteText(x))
                .filter((x): x is string => x !== null)
            : null,
          since,
        }
      : null;
  /** `x` when it is a known signal with these numeric fields and a time; null otherwise. */
  const known = (x: unknown, fields: string[]): Record<string, unknown> | null => {
    const r = x as Record<string, unknown> | null;
    if (typeof r !== "object" || r === null || r["state"] !== "known") return null;
    for (const f of fields) {
      if (typeof r[f] !== "number" || !Number.isFinite(r[f] as number) || (r[f] as number) < 0) {
        return null;
      }
    }
    const at = r["observed_at"];
    if (typeof at !== "string" || at.length > TIME_CHARS || !isRfc3339(at)) return null;
    return r;
  };
  const context = known(o["context"], ["used_percent", "window_tokens"]);
  const rawCtx =
    typeof o["context"] === "object" && o["context"] !== null && !Array.isArray(o["context"])
      ? (o["context"] as Record<string, unknown>)
      : null;
  const ctxUsedTokens = (r: Record<string, unknown> | null): number | null => {
    const n = r?.["used_tokens"];
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  const remoteContext: SeatSignals["context"] = (() => {
    if (context !== null) {
      const ut = ctxUsedTokens(context);
      return {
        state: "known",
        used_percent: Math.min(100, context["used_percent"] as number),
        window_tokens: context["window_tokens"] as number,
        ...(ut === null ? {} : { used_tokens: ut }),
        source: remoteText(context["source"], 64) ?? "unknown",
        observed_at: context["observed_at"] as string,
      };
    }
    if (rawCtx?.["state"] === "unknown") {
      const ut = ctxUsedTokens(rawCtx);
      const reason = remoteText(rawCtx["reason"], 64) ?? "not_reported";
      const at = rawCtx["observed_at"];
      if (ut !== null && reason === "no_window_size") {
        const src = remoteText(rawCtx["source"], 64);
        return {
          state: "unknown",
          reason,
          used_tokens: ut,
          ...(src === null ? {} : { source: src }),
          ...(typeof at === "string" && at.length <= TIME_CHARS && isRfc3339(at)
            ? { observed_at: at }
            : {}),
        };
      }
    }
    return UNKNOWN;
  })();
  const bg = known(o["background"], ["count"]);
  const by = bg?.["by_type"] as Record<string, unknown> | undefined;
  const level = o["quota_level"];
  return {
    question,
    context: remoteContext,
    background:
      bg !== null &&
      by !== undefined &&
      ["shell", "subagent", "other"].every(
        (k) => Number.isSafeInteger(by[k]) && (by[k] as number) >= 0,
      )
        ? {
            state: "known",
            count: bg["count"] as number,
            by_type: {
              shell: by["shell"] as number,
              subagent: by["subagent"] as number,
              other: by["other"] as number,
            },
            source: remoteText(bg["source"]) ?? "unknown",
            observed_at: bg["observed_at"] as string,
          }
        : UNKNOWN,
    quota_level: level === "ok" || level === "near" || level === "at" ? level : "unknown",
  };
}

/** Another device's attach command (argv only), checked again; null when it is not one. */
function remoteArgv(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 16) return null;
  return v.every(
    (a) =>
      typeof a === "string" &&
      a !== "" &&
      Buffer.byteLength(a) <= 512 &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u.test(a),
  )
    ? (v as string[])
    : null;
}

/** A seat on another device whose state cannot be had now (offline): unknown, all null. */
function offlineSeat(line: string, seat: string): RemoteSeatStatus {
  return {
    line,
    seat,
    state: "unknown",
    since: null,
    instance: null,
    host: null,
    session_id: null,
    last_active: null,
    capabilities: null,
    undelivered: null,
    unconfirmed: null,
    failed_deliveries: null,
    // Not known without the cloud (0057).
    ...NOT_DESCRIBED,
    usage: [],
    waiting_for: null,
    closed: null,
    attention: null,
    same_name: [],
    name_mismatch: null,
    follows_name: null,
    reply_blocked: null,
    batches_full: null,
    host_note: null,
    launcher: null,
    open: null,
    device_name: null,
    attach_argv: null,
    account_ref: null,
    remote_reason: "offline",
  };
}

function remoteSource(line: string, seat: string, reason: RemoteReason): RemoteSourceStatus {
  return { line, seat, state: "unknown", since: null, usage: null, remote_reason: reason };
}

const byName = (a: { seat: string }, b: { seat: string }) =>
  a.seat < b.seat ? -1 : a.seat > b.seat ? 1 : 0;

/** The control channel, as far as seats on other devices need it (CloudLink.request). */
export interface RemoteChannel {
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** What it reaches, as a person is told (CloudLink.upstream); absent: the cloud. */
  upstream?(): Upstream;
}

export interface RemoteSeatsOptions {
  lines: OwnedLines;
  deviceId(): string | null;
  /**
   * Whether this device holds the name: what the control plane answered counts before the names
   * are pulled again. Absent: the cached names alone.
   */
  holds?(line: string, seat: string): boolean;
  channel: RemoteChannel;
  /** Tests only: in place of STATUS_LIST_TIMEOUT_MS. */
  listTimeoutMs?: number;
  /** Tests only: in place of setTimeout, for the list's wait. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  /** Tests only: in place of Date.now, for reusing a list's answer. */
  now?: () => number;
}

/** Seats on other devices, for the local callers (status.get, seat.wait, status.follow). */
export class RemoteSeats {
  private readonly o: RemoteSeatsOptions;
  /**
   * Each line's status.list asked now, or answered within STATUS_LIST_REUSE_MS: one at a time
   * per line, its answer used again meanwhile (null: listed from the cache).
   */
  private readonly lists = new Map<
    string,
    { answer: Promise<Record<string, unknown>[] | null>; at: number | null }
  >();

  constructor(o: RemoteSeatsOptions) {
    this.o = o;
  }

  /** What the channel reaches, as a person is told. */
  private up(): Upstream {
    return this.o.channel.upstream?.() ?? "the cloud";
  }

  /** Whether `seat` on `line` is held by another device (the cache). */
  isRemote(line: string, seat: string): boolean {
    if (this.o.holds?.(line, seat) === true) return false;
    return heldElsewhere(this.o.lines, this.o.deviceId(), line, seat);
  }

  /**
   * Every name of other devices on `line` (4.14 status.get without a seat): the cloud's
   * status.list in one round trip (5.10), each with its remote_reason. The cloud not reached,
   * not answering within STATUS_LIST_TIMEOUT_MS, or answering with an error or something that is
   * not a list: the names of the cache, unknown, `offline`. None when the line is not one taken
   * part in. Sorted by name.
   */
  async list(line: string): Promise<(RemoteSeatStatus | RemoteSourceStatus)[]> {
    const me = this.o.deviceId();
    const cached = this.o.lines.get(line);
    if (me === null || cached === null || !this.o.lines.joined().includes(line)) return [];
    const offline = () =>
      cached.names
        .filter((n) => n.device !== me)
        .map((n) =>
          n.kind === "seat" ? offlineSeat(line, n.name) : remoteSource(line, n.name, "offline"),
        )
        .sort(byName);
    const listed = await this.shared(line);
    if (listed === null) return offline();
    // More names than the line could have: not taken (a bound on what a hub may make us hold).
    if (listed.length > Math.max(LIST_NAMES_MIN, cached.names.length * LIST_NAMES_FACTOR)) {
      return offline();
    }
    const out: (RemoteSeatStatus | RemoteSourceStatus)[] = [];
    const seen = new Set<string>();
    for (const r of listed) {
      const seat = r["seat"];
      if (r["line"] !== line || !isName(seat)) return offline();
      // A name given twice: the first one.
      if (seen.has(seat)) continue;
      seen.add(seat);
      // A source's has its name and state only; a seat's has its instance (null or not).
      if (!("instance" in r)) {
        out.push(remoteSource(line, seat, "source"));
        continue;
      }
      const object = remoteObject(line, seat, r);
      if (typeof object === "string") return offline();
      out.push(object);
    }
    return out.sort(byName);
  }

  /**
   * `line`'s status.list as shared: the one asked now, or one answered less than
   * STATUS_LIST_REUSE_MS ago; else a new one.
   */
  private shared(line: string): Promise<Record<string, unknown>[] | null> {
    const now = this.o.now ?? Date.now;
    const had = this.lists.get(line);
    if (had !== undefined && (had.at === null || now() - had.at < STATUS_LIST_REUSE_MS)) {
      return had.answer;
    }
    const entry = { answer: this.listed(line), at: null as number | null };
    this.lists.set(line, entry);
    void entry.answer.then(() => {
      entry.at = now();
    });
    return entry.answer;
  }

  /** The cloud's status.list of `line`, or null when there is none in time (list). */
  private async listed(line: string): Promise<Record<string, unknown>[] | null> {
    const ms = this.o.listTimeoutMs ?? STATUS_LIST_TIMEOUT_MS;
    const timer =
      this.o.setTimer ??
      ((fn, after) => {
        const h = setTimeout(fn, after);
        h.unref();
        return () => clearTimeout(h);
      });
    let cancel = () => {};
    const late = new Promise<null>((resolve) => {
      cancel = timer(() => resolve(null), ms);
    });
    const asked = this.o.channel.request("status.list", { line }).then(
      (reply) => {
        const result = reply["result"];
        if (reply["ok"] !== true || !Array.isArray(result)) return null;
        return result.every((x) => typeof x === "object" && x !== null && !Array.isArray(x))
          ? (result as Record<string, unknown>[])
          : null;
      },
      // Offline, or anything else the channel throws: listed from the cache.
      () => null,
    );
    try {
      return await Promise.race([asked, late]);
    } finally {
      cancel();
    }
  }

  /**
   * status.get of a seat on another device (5.10). Throws ProtocolError: offline when the cloud
   * cannot be reached (5.10 "离线时"), not_found when the cloud knows none the user may see,
   * internal for an answer that is not one.
   */
  async get(line: string, seat: string): Promise<RemoteSeatStatus> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.channel.request("status.get", { line, seat });
    } catch (err) {
      if (err instanceof ProtocolError && err.code === "offline") {
        throw new ProtocolError(
          "offline",
          `${seat} is not on this device, and ${this.up()} cannot be reached: ${err.message}`,
        );
      }
      throw err;
    }
    if (reply["ok"] !== true) {
      const error = (reply["error"] ?? {}) as Record<string, unknown>;
      const code = typeof error["code"] === "string" ? error["code"] : "internal";
      const message = typeof error["message"] === "string" ? error["message"] : code;
      if (isErrorCode(code) && code !== "internal") throw new ProtocolError(code, message);
      throw new ProtocolError("internal", `${this.up()} refused status.get: ${code}: ${message}`, {
        cloud_code: code,
      });
    }
    const result = (reply["result"] ?? {}) as Record<string, unknown>;
    const object = remoteObject(line, seat, result);
    if (typeof object === "string") {
      throw new ProtocolError("internal", `${this.up()}'s state of ${seat} is not one: ${object}`);
    }
    return object;
  }
}
