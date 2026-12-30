// Waiting to be let in to a colleague's hub (5.11 "一段话加入", decision record 0063): from the moment
// the person agreed on the page until the hub's owner let this computer in, the local process asks
// every 30 seconds. No command waits for it: it goes on after the page is closed, the session gone,
// the computer asleep or batolin restarted.
//
// What is waited for is kept in `<data directory>/join-ask.json`, its owner's alone: the invitation
// as it was agreed to, the device code, the check code and the certificate the hub showed. The code
// is of no use without the device's key; no token is ever written. The hub gives the token again as
// long as this device has not connected, so that an answer lost on the way, or a stop between it and
// cloud.json, is asked for once more and nothing has to be kept of it.
//
// One at a time: another invitation takes its place only once the person has agreed to that one and
// its hub has taken the request. Until when: as the invitation says and 24 hours at most, never what
// the hub says now.

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { joinWords } from "../cli/words/device-join.ts";
import { noteNoConfirmKey } from "../confirm-key-none.ts";
import type { DeviceKey } from "../device-key.ts";
import { deviceKey } from "../device-key.ts";
import { readOwnFile, replaceOwnFile } from "../files.ts";
import { isNetworkId } from "../hub/lan/network-id.ts";
import { observeHub } from "../hub/lan/observe.ts";
import type { RecordedStart } from "../local/process-start.ts";
import {
  ADMISSION_MS,
  type AdmissionEnd,
  type Admitted,
  admitCheckCode,
  type Invitation,
  isAdmissionEnd,
  isAdmissionOpen,
  isAdmissionPrefix,
  readInvite,
  waitsUntil,
} from "../protocol/admission.ts";
import { cloudAddress } from "./address.ts";
import { certificateFingerprint, writeCloudFile } from "./cloud-file.ts";
import {
  askForToken,
  askToJoin,
  LanJoinError,
  MAX_INTERVAL_S,
  type Withdrawal,
  withdrawDevice,
} from "./lan-join.ts";
import { mayBeKeptOff, systemCode } from "./local-network.ts";
import { type Pin, pinnedFetch } from "./pinned.ts";
import { newRegistrationDir, registrations } from "./registrations.ts";
import { TokenClient, tokenFrom } from "./token-client.ts";

export const JOIN_ASK_FILE = "join-ask.json";

/** What the hub's owner made different when letting this computer in: what the person agreed to
 * and what it is now. */
export type Difference = "name" | "line" | "prefix" | "open" | "devices";
const DIFFERENCES: readonly Difference[] = ["name", "line", "prefix", "open", "devices"];

/** What became of a request to join. */
export type AskState =
  /** The person agreed; the owner has not let them in yet. */
  | "waiting"
  /** Let in, but not as the person agreed: asked again, nothing joined yet. */
  | "differs"
  | "admitted"
  | "refused"
  | "expired"
  /** Let in otherwise than agreed, and the person did not want that. */
  | "declined";

export interface AskingProcess {
  pid: number;
  start: RecordedStart;
}

export type Desk =
  /** Seated by batolin, `session` as its host calls it; `wakes`: it was woken to go on. */
  | { how: "seated"; seat: string; session: string | null; wakes: boolean }
  /** It runs commands without asking by now, which the person had not been told. */
  | { how: "skips" }
  | { how: "not" };

export interface Ask {
  state: AskState;
  /** As it was agreed to. */
  invitation: Invitation;
  /** Whether the person lets the session that asked take the seat. */
  seat: boolean;
  /** The session the page named (join-asks.ts's key); with `seat`, it alone is told so. */
  session: string | null;
  /** The host's process that session was in as it asked: the same one now has begun a turn. */
  process?: AskingProcess;
  /** With `seat`: the person was told that it runs commands without asking, and said they know. */
  sure?: true;
  /** Let in, its command waiting no longer: what became of its seat. Tried once and no more. */
  desk?: Desk;
  /** Let in, and that session goes on by itself: nobody has to tell it. */
  carried?: true;
  /** When the person agreed, and until when it is waited for (Unix ms). */
  asked: number;
  until: number;
  checkCode: string;
  /** The check code before this one, no longer good: the file was gone, or another took its place. */
  before?: string;
  /** While waiting: the hub could not be reached at the last try, or another is at its address. */
  away?: true;
  /** Of `away`: another certificate is at its address, by the last try. */
  otherHub?: true;
  /** Of `refused`: why, when the hub said it in one of its fixed words, or this computer knows. */
  reason?: AskEnd;
  /** Of `differs`: what is not as agreed, and how it is now. */
  differs?: Difference[];
  now?: Admitted | null;
  /** When it ended (Unix ms), for a state that is an end. */
  ended?: number;
}

/**
 * What this computer itself found: it has joined another hub meanwhile, and is on that one; it has a
 * line of the name it was let in to; the hub did not say, whole, what it was let in to.
 */
const OWN_ENDS = ["other_hub", "line_here", "unclear"] as const;
export type AskEnd = AdmissionEnd | (typeof OWN_ENDS)[number];

/** join-ask.json: an Ask, its invitation as text, and what asking the hub takes. */
interface Kept extends Omit<Ask, "invitation"> {
  version: 1;
  invite: string;
  deviceName: string;
  device: string;
  code: string;
  networkId: string;
  pin: Pin;
  interval: number;
}

export interface HubSide {
  /** The hub's certificate, looked at on a connection on which nothing is sent. */
  look(origin: string, signal: AbortSignal): Promise<Pin>;
  client(origin: string, pin: Pin, key: DeviceKey, signal: AbortSignal): Pick<TokenClient, "post">;
  withdraw(
    o: { origin: string; pin: Pin; key: DeviceKey; token: string } & {
      networkId: string;
      epoch: number;
    },
    stop: AbortSignal,
  ): Promise<Withdrawal>;
}

const realHub = (now: () => number): HubSide => ({
  async look(origin, signal) {
    const seen = await observeHub(origin, signal);
    seen.close();
    return {
      certificate: seen.certificate.toString("base64url"),
      fingerprint: certificateFingerprint(seen.certificate),
    };
  },
  client: (origin, pin, key, signal) =>
    new TokenClient({ key, address: cloudAddress(origin), fetch: pinnedFetch(pin), now, signal }),
  withdraw: (o, stop) =>
    withdrawDevice(cloudAddress(o.origin), o.key, o.token, o.pin, {
      networkId: o.networkId,
      epoch: o.epoch,
      language: "en",
      now,
      stop,
    }),
});

export interface AdmissionWaitOptions {
  home: string;
  /** The lines there are on this computer. */
  lines: () => string[];
  /** Something to see changed: the page and the commands look again. */
  changed?: () => void;
  /** What became of this one is deleted next. */
  lapsed?: (ask: Ask) => void;
  log: (line: string) => void;
  now?: () => number;
  timers?: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  hub?: HubSide;
  /** Which system this is, for a hub that cannot be reached; as it is when left out. */
  on?: Parameters<typeof mayBeKeptOff>[1];
}

/** What the person said: `session` as in Ask. */
type Agreed = Pick<Ask, "seat" | "session" | "process" | "sure"> & { deviceName: string };
type End = Pick<Ask, "state" | "reason" | "now">;

/** The wait after the hub could not be asked, at most. */
const RETRY_MAX_MS = 10 * 60_000;
/** An answer to `differs` that has not come: given up this long before the request ends. */
const LAST_MS = 60_000;
const ACCOUNT = /^lan:[a-z0-9][a-z0-9._-]{0,31}$/;

export class AdmissionWait {
  private readonly o: AdmissionWaitOptions;
  private readonly now: () => number;
  private readonly timers: NonNullable<AdmissionWaitOptions["timers"]>;
  private readonly hub: HubSide;
  private readonly stop = new AbortController();
  private kept: Kept | null = null;
  private timer: unknown = null;
  /** Counts what is waited for: an answer to a poll of an earlier one is not this one's. */
  private turn = 0;
  /** `differs`: the token to go back out with, had on this run; asked for again after a restart. */
  private token: { token: string; epoch: number } | null = null;
  /** The last try met another certificate at the address than the one agreed to. */
  private otherHub = false;
  private working: Promise<unknown> = Promise.resolve();
  /** The last try got no answer of the hub's. */
  private away = false;

  constructor(o: AdmissionWaitOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.hub = o.hub ?? realHub(this.now);
    this.timers = o.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
  }

  /** Goes on with what was waited for before batolin stopped. */
  start(): void {
    this.kept = this.read();
    if (this.kept !== null && this.pending(this.kept)) this.later(0);
  }

  /** What is waited for or what became of it, for as long as that is of use; null: nothing. */
  current(): Ask | null {
    const k = this.kept;
    if (k === null) return null;
    if (k.ended !== undefined && this.now() - k.ended >= ADMISSION_MS) {
      // Not again, whatever `lapsed` looks at; and the file goes last: a stop before that tells anew.
      this.kept = null;
      this.o.lapsed?.(this.shown(k));
      this.write(null);
      return null;
    }
    return this.shown(k);
  }

  private shown(k: Kept): Ask {
    const { version: _v, invite, deviceName: _n, device: _d, code: _c, ...rest } = k;
    const { networkId: _i, pin: _p, interval: _s, ...ask } = rest;
    const away = this.pending(k) && this.away;
    return {
      ...ask,
      ...(away ? { away: true } : {}),
      ...(away && this.otherHub ? { otherHub: true } : {}),
      invitation: readInvite(invite),
    };
  }

  /**
   * The person agreed: this computer asks the hub to be let in, and it is waited for. The same
   * invitation again while it is waited for: as it is, the check code too. Throws LanJoinError when
   * the hub cannot be reached, is another one, or refuses; what was waited for before stays then.
   */
  agree(invite: string, o: Agreed): Promise<Ask> {
    return this.inTurn(() => this.askHub(invite, o));
  }

  private async askHub(invite: string, o: Agreed): Promise<Ask> {
    const invitation = readInvite(invite);
    const say = joinWords("en");
    const had = this.kept;
    if (had !== null && this.pending(had) && readInvite(had.invite).id === invitation.id) {
      const { deviceName: _n, ...said } = o;
      const { process: _p, sure: _s, ...rest } = had;
      const now = { ...rest, ...said };
      if (!isDeepStrictEqual(now, had)) this.write(now);
      return this.current() as Ask;
    }
    if (registrations(this.o.home).length > 0) {
      throw new LanJoinError({ code: "not_allowed", message: "this computer has joined a hub" });
    }
    const asked = this.now();
    const until = waitsUntil(invitation, asked);
    if (until <= asked) throw new LanJoinError({ code: "expired_token", message: "expired" });
    const { signal } = this.stop;
    let pin: Pin;
    try {
      pin = await this.hub.look(invitation.origin, signal);
    } catch (err) {
      const message = say("pair_no_hub", { hub: invitation.origin, why: (err as Error).message });
      const failed = { code: systemCode(err), afterMs: this.now() - asked };
      const off = mayBeKeptOff({ ...failed, origin: invitation.origin }, this.o.on);
      throw new LanJoinError({ code: off ? "kept_off" : "unavailable", message });
    }
    // Nothing was sent yet: another hub at the address learns nothing of this computer.
    if (pin.fingerprint !== invitation.fingerprint) {
      throw new LanJoinError({ code: "hub_changed", message: "another certificate" });
    }
    const key = this.key();
    const got = await askToJoin({
      address: cloudAddress(invitation.origin),
      client: this.hub.client(invitation.origin, pin, key, signal),
      key,
      pin: () => pin,
      form: { device_name: o.deviceName, invite: invitation.id },
      checkCode: (seen) => admitCheckCode({ ...seen, invite: invitation.id }),
      signal,
      say,
    });
    // Joined another way meanwhile: this one is not waited for, and ends at that hub by itself.
    if (registrations(this.o.home).length > 0) {
      throw new LanJoinError({ code: "not_allowed", message: "this computer has joined a hub" });
    }
    this.turn++;
    this.token = null;
    this.otherHub = false;
    this.away = false;
    this.write({
      version: 1,
      state: "waiting",
      invite,
      seat: o.seat,
      session: o.session,
      ...(o.process === undefined ? {} : { process: o.process }),
      ...(o.sure === undefined ? {} : { sure: o.sure }),
      asked,
      until,
      checkCode: got.checkCode,
      ...(had !== null && this.pending(had) ? { before: had.checkCode } : {}),
      deviceName: o.deviceName,
      device: key.thumbprint,
      code: got.code,
      networkId: got.networkId,
      pin,
      interval: got.interval,
    });
    this.later(got.interval * 1000);
    return this.current() as Ask;
  }

  /** The person's answer to `differs`: joined as it is now, or gone from the hub again. */
  answer(yes: boolean): Promise<Ask | null> {
    return this.inTurn(() => this.settle(yes));
  }

  private async settle(yes: boolean): Promise<Ask | null> {
    const k = this.kept;
    if (k?.state !== "differs") return this.current();
    if (this.token === null) {
      // After a restart: the token first, then as answered.
      await this.poll(yes);
    } else if (yes) await this.join(k, this.token.epoch, k.now ?? null);
    else await this.leave(k, { state: "declined" });
    return this.current();
  }

  /** One thing at a time: the hub is asked over several requests, and two clicks are one request. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.working.then(work, work);
    this.working = mine.catch(() => {});
    return mine;
  }

  /** The session that is to take the seat knows that it is let in. */
  carried(): void {
    const k = this.kept;
    if (k?.state === "admitted" && k.carried !== true) this.write({ ...k, carried: true });
  }

  /** What became of the seat of the session that was chosen. */
  seated(desk: Desk): void {
    if (this.kept?.state === "admitted") this.write({ ...this.kept, desk });
  }

  /** A session has taken the seat, or nothing more is to be told of it. */
  done(): void {
    if (this.kept !== null && !this.pending(this.kept)) this.write(null);
  }

  close(): void {
    this.stop.abort();
    this.timers.clearTimeout(this.timer);
  }

  /** This device's key, made the first time it asks a hub. */
  private key(): DeviceKey {
    const dir = newRegistrationDir(this.o.home);
    return deviceKey(dir);
  }

  /** `other`: not reached, for another certificate is at the address. */
  private reached(yes: boolean, other = false): void {
    const changed = this.away === yes || this.otherHub !== other;
    this.away = !yes;
    this.otherHub = other;
    if (changed) this.o.changed?.();
  }

  private pending(k: Kept): boolean {
    return k.state === "waiting" || k.state === "differs";
  }

  private later(ms: number): void {
    if (this.stop.signal.aborted) return;
    this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      this.poll(null).catch((err: unknown) => {
        this.o.log(`joining with an invitation: ${(err as Error).message}`);
        this.later(RETRY_MAX_MS);
      });
    }, ms);
  }

  private end(k: Kept, how: End): void {
    this.token = null;
    this.write({ ...k, ...how, ended: this.now() });
  }

  /** Asks the hub once. `said`: the person's answer to what differs, when they gave it. */
  private async poll(said: boolean | null): Promise<void> {
    const k = this.kept;
    if (k === null || !this.pending(k) || this.stop.signal.aborted) return;
    if (this.dropped()) return;
    const turn = this.turn;
    const invitation = readInvite(k.invite);
    const now = this.now();
    // Joined already: stopped between cloud.json and saying so, or by another way meanwhile.
    const joined = this.joined(k);
    if (joined === "this") return this.end(k, { state: "admitted" });
    if (joined === "other") return this.leave(k, ELSEWHERE);
    if (k.state === "differs" && this.token !== null && said === null) {
      // Nobody answered: gone from the hub again before the request ends there.
      if (now >= k.until - LAST_MS) await this.leave(k, { state: "expired" });
      else this.later(k.until - LAST_MS - now);
      return;
    }
    if (now >= k.until) {
      this.end(k, this.otherHub ? { state: "refused", reason: "hub_changed" } : EXPIRED);
      return;
    }
    const key = this.key();
    const client = this.hub.client(invitation.origin, k.pin, key, this.stop.signal);
    const reply = await askForToken(client, cloudAddress(invitation.origin), k.code);
    if (this.stop.signal.aborted || turn !== this.turn || this.kept !== k) return;
    const again = (ms: number) =>
      this.later(Math.min(ms, Math.max(0, k.until - this.now()), RETRY_MAX_MS));
    if (reply.kind === "unreachable") {
      // Another certificate at the address is not the end: away from the office, the same address
      // may be somebody else's. The hub itself may be there again.
      this.reached(false, reply.untrusted === true);
      return again(k.interval * 1000);
    }
    this.reached(true);
    if (reply.kind === "error") {
      if (reply.error === "slow_down") {
        const interval = Math.min(k.interval + 5, MAX_INTERVAL_S);
        this.kept = { ...k, interval };
        return again(interval * 1000);
      }
      if (reply.error === "access_denied") {
        const reason = isAdmissionEnd(reply.batolinError) ? { reason: reply.batolinError } : {};
        return this.end(k, { state: "refused", ...reason });
      }
      if (reply.error === "expired_token") return this.end(k, EXPIRED);
      if (reply.error === "invalid_grant") return this.end(k, { state: "refused" });
      return again(Math.max(k.interval, reply.retryAfterS ?? 0) * 1000);
    }
    const { body } = reply;
    const token = tokenFrom(body, key, now);
    if (typeof token === "string") {
      this.o.log(`joining with an invitation: ${token}`);
      return again(k.interval * 1000);
    }
    const epoch = body["epoch"];
    const account = body["account"];
    const good = typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch >= 1;
    this.token = { token: token.token, epoch: good ? epoch : 0 };
    if (
      !good ||
      typeof account !== "string" ||
      !ACCOUNT.test(account) ||
      body["fingerprint"] !== k.pin.fingerprint ||
      body["network_id"] !== k.networkId
    ) {
      // Not the hub that was asked, by its own words.
      return this.leave(k, { state: "refused", reason: "hub_changed" });
    }
    if (said === false) return this.leave(k, { state: "declined" });
    const admitted = readAdmitted(body["admitted"], account);
    if (this.dropped()) return this.off(k, this.token);
    // Nothing the person could be shown, so nothing they could agree to.
    if (admitted === null) return this.leave(k, { state: "refused", reason: "unclear" });
    if (this.lineHere(admitted)) return this.leave(k, lineHere(admitted));
    const differs = different(invitation, admitted);
    if (differs.length === 0 || (said === true && isDeepStrictEqual(admitted, k.now))) {
      return this.join(k, epoch, admitted);
    }
    this.write({ ...k, state: "differs", differs, now: admitted });
    this.later(Math.max(0, k.until - LAST_MS - this.now()));
  }

  /** Let in, and as the person agreed: cloud.json, which the connection starts from. */
  private join(k: Kept, epoch: number, admitted: Admitted | null): void | Promise<void> {
    // Looked at right before it is written: while the hub was asked, the person may have joined
    // another one, whose registration this would take the place of.
    if (this.joined(k) === "other") return this.leave(k, ELSEWHERE);
    // The same for a line: one of that name may have been made here before they said yes.
    if (admitted !== null && this.lineHere(admitted)) return this.leave(k, lineHere(admitted));
    const dir = newRegistrationDir(this.o.home);
    // First: stopped between the two, it names this device and says nothing until it is registered.
    noteNoConfirmKey(dir, k.device);
    writeCloudFile(dir, {
      origin: cloudAddress(readInvite(k.invite).origin).origin,
      device_id: k.device,
      device_name: k.deviceName,
      mode: "lan",
      certificate: k.pin.certificate,
      fingerprint: k.pin.fingerprint,
      network_id: k.networkId,
      epoch,
    });
    this.end(k, { state: "admitted" });
  }

  /** Off the hub again (device.withdraw): nothing of it is kept here. */
  private async leave(k: Kept, how: End): Promise<void> {
    const held = this.token;
    this.turn++;
    this.timers.clearTimeout(this.timer);
    this.end(k, how);
    await this.off(k, held);
  }

  private async off(k: Kept, held: { token: string; epoch: number } | null): Promise<void> {
    this.token = null;
    if (held === null) return;
    const w = await this.hub.withdraw(
      {
        origin: readInvite(k.invite).origin,
        pin: k.pin,
        key: this.key(),
        token: held.token,
        networkId: k.networkId,
        epoch: held.epoch,
      },
      this.stop.signal,
    );
    if (w.kind !== "withdrawn") {
      this.o.log("this computer could not be taken off the hub it did not join: its owner can");
    }
  }

  /** Two lines cannot have the same name: the one on the hub would take this computer's place. */
  private lineHere({ line }: Admitted): boolean {
    return this.o.lines().includes(line);
  }

  /** The hub this computer is on: the one asked, another, or none. */
  private joined(k: Kept): "this" | "other" | null {
    const there = registrations(this.o.home)[0]?.cloud;
    if (there === undefined) return null;
    return there.kind === "present" &&
      there.file.device_id === k.device &&
      there.file.network_id === k.networkId
      ? "this"
      : "other";
  }

  /** join-ask.json was taken away (device reset-key): the request is given up with it. */
  private dropped(): boolean {
    if (existsSync(join(this.o.home, JOIN_ASK_FILE))) return false;
    this.kept = null;
    this.o.changed?.();
    return true;
  }

  private write(k: Kept | null): void {
    this.kept = k;
    if (k === null) rmSync(join(this.o.home, JOIN_ASK_FILE), { force: true });
    else replaceOwnFile(this.o.home, JOIN_ASK_FILE, `${JSON.stringify(k, null, 2)}\n`);
    this.o.changed?.();
  }

  private read(): Kept | null {
    let text: string | null;
    try {
      text = readOwnFile(join(this.o.home, JOIN_ASK_FILE));
    } catch (err) {
      this.o.log(`${JOIN_ASK_FILE} cannot be read: ${(err as Error).message}`);
      return null;
    }
    if (text === null) return null;
    const k = readKept(text);
    if (k === null)
      this.o.log(`${JOIN_ASK_FILE} cannot be used: the invitation is asked with anew`);
    return k;
  }
}

const EXPIRED = { state: "expired" } as const;
const ELSEWHERE = { state: "refused", reason: "other_hub" } as const;
const lineHere = (now: Admitted): End => ({ state: "refused", reason: "line_here", now });

/** Taken away with the device it is of (device reset-key): the local process gives the request up. */
export function forgetJoinAsk(home: string): void {
  rmSync(join(home, JOIN_ASK_FILE), { force: true });
}

/** The token answer's `admitted`; null when it is not there, not whole, or not of `account`. */
function readAdmitted(v: unknown, account: string): Admitted | null {
  if (v === null || typeof v !== "object") return null;
  const { name, line, prefix, open, devices } = v as Record<string, unknown>;
  if (
    typeof name !== "string" ||
    account !== `lan:${name}` ||
    !isName(line) ||
    !isAdmissionPrefix(prefix) ||
    !isAdmissionOpen(open, prefix) ||
    typeof devices !== "number" ||
    !Number.isSafeInteger(devices)
  ) {
    return null;
  }
  return { name, line, prefix, open, devices };
}

/** What the hub says now, against what the person agreed to. */
function different(i: Invitation, now: Admitted): Difference[] {
  return DIFFERENCES.filter((k) =>
    k === "devices" ? now.devices !== 1 : !isDeepStrictEqual(now[k], i[k]),
  );
}

const isOwnEnd = (v: unknown) => (OWN_ENDS as readonly unknown[]).includes(v);
const CHECK_CODE = /^[0-9A-Z]{5}-[0-9A-Z]{5}$/;
const STATES: readonly AskState[] = [
  ...(["waiting", "differs", "admitted", "refused", "expired", "declined"] as const),
];

const isProcess = (p: AskingProcess | null) =>
  Number.isSafeInteger(p?.pid) &&
  (typeof p?.start === "number" || typeof p?.start?.wall === "number");
const isDesk = (d: Desk | null) =>
  d?.how === "skips" ||
  d?.how === "not" ||
  (d?.how === "seated" &&
    isName(d.seat) &&
    (d.session === null || typeof d.session === "string") &&
    typeof d.wakes === "boolean");

/** join-ask.json as it is, or null: a session can change it too, so all that is used is looked at. */
function readKept(text: string): Kept | null {
  let k: Kept;
  try {
    k = JSON.parse(text) as Kept;
    if (k === null || typeof k !== "object" || k.version !== 1) return null;
    readInvite(k.invite);
  } catch {
    return null;
  }
  const time = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  const words = (v: unknown) => typeof v === "string" && v !== "";
  const code = (v: unknown) => typeof v === "string" && CHECK_CODE.test(v);
  const differences = (v: unknown) =>
    Array.isArray(v) && v.length > 0 && v.every((d) => DIFFERENCES.includes(d));
  const certificate = k.pin?.certificate;
  return STATES.includes(k.state) &&
    typeof k.seat === "boolean" &&
    (k.carried === undefined || k.carried === true) &&
    (k.sure === undefined || k.sure === true) &&
    (k.process === undefined || isProcess(k.process)) &&
    (k.desk === undefined || isDesk(k.desk)) &&
    (k.session === null ? !k.seat : words(k.session)) &&
    [k.asked, k.until, k.interval].every(time) &&
    k.until <= waitsUntil(readInvite(k.invite), k.asked) &&
    k.interval <= MAX_INTERVAL_S &&
    [k.deviceName, k.device, k.code].every(words) &&
    // Read out by the person, or shown to them: nobody else's words.
    code(k.checkCode) &&
    (k.before === undefined || code(k.before)) &&
    (k.reason === undefined || isOwnEnd(k.reason) || isAdmissionEnd(k.reason)) &&
    (k.differs === undefined ? k.state !== "differs" : differences(k.differs)) &&
    (k.state !== "differs" || k.now != null) &&
    (k.now == null || readAdmitted(k.now, `lan:${k.now.name}`) !== null) &&
    isNetworkId(k.networkId) &&
    typeof certificate === "string" &&
    certificateFingerprint(Buffer.from(certificate, "base64url")) === k.pin.fingerprint &&
    k.pin.fingerprint === readInvite(k.invite).fingerprint &&
    (k.ended === undefined || time(k.ended)) &&
    // An end has its time, and only an end.
    (k.ended === undefined) === (k.state === "waiting" || k.state === "differs")
    ? k
    : null;
}
