// Joining a LAN hub with a committed check code (5.11 "设备加入", "加入的端点"; 4.15 cloud.json
// "加入的那一次连接"): `batolin device join --lan`'s part that talks to the hub and writes
// cloud.json. The device commits to n_d (its SHA-256) before it sees the hub's n_h, reveals n_d,
// computes the check code itself over what it saw (its key, its confirm key, the certificate the
// hub presented on the first connection, n_d, n_h) and gives up if the hub's differs. The person
// approves on another of their devices; the device polls the token endpoint with its device code.
// The token reply must name the certificate it saw and the network id the commit gave; then the
// person (or --account) recognizes the account it was approved into. Only then is cloud.json
// written, with the certificate seen. A device approved into an account not recognized, or
// whose reply does not match, withdraws itself (device.withdraw) with the token just got, and
// nothing is written.
//
// Every connection of a join is held to the certificate its first one presented (pinned.ts
// observingFetch, then pinnedTls); nothing is pinned before the check code is compared by a
// person, which is what the check code is for.

import { createHash, randomBytes } from "node:crypto";
import { type Language, ours } from "../cli/words/catalogue.ts";
import { type JoinWords, joinWords } from "../cli/words/device-join.ts";
import { sharedWords } from "../cli/words/shared.ts";
import { AbortedError, RequestError } from "../client.ts";
import type { PublicJwk } from "../confirm-key.ts";
import { type DeviceKey, deviceKey, readDeviceKey } from "../device-key.ts";
import { thumbprint } from "../hub/jws.ts";
import { joinCheckCode } from "../hub/lan/join-check-code.ts";
import { type AddressCheck, checkMoved } from "../hub/lan/moved.ts";
import { isNetworkId } from "../hub/lan/network-id.ts";
import { VERSION } from "../version.ts";
import { type CloudAddress, cloudAddress } from "./address.ts";
import { type CloudFile, writeCloudFile } from "./cloud-file.ts";
import { abortableSleep, CLIENT_ID, DEVICE_CODE_GRANT, type Pending } from "./join.ts";
import { publicJwk } from "./jws.ts";
import { mayBeKeptOff } from "./local-network.ts";
import { leaveFirst, listensAt, ownHub, shownAddress } from "./own-hub.ts";
import { observingFetch, type Pin, pinnedFetch, pinnedTls } from "./pinned.ts";
import { dpopProof } from "./proofs.ts";
import { newRegistrationDir, theRegistration, type UsableRegistration } from "./registrations.ts";
import { type OAuthReply, TokenClient, tokenFrom } from "./token-client.ts";
import { dial } from "./websocket.ts";

/** The polling interval when the hub names none (RFC 8628: 5 s). */
const DEFAULT_INTERVAL_S = 5;
/**
 * The bounds taken from a hub, which is not trusted yet: the polling interval (slow_down's too)
 * within 1 to 60 s, the device code's life at most 15 minutes. Without them a hub in the middle
 * could have the device wait forever, or (an interval past setTimeout's range) poll in a loop.
 */
export const MAX_INTERVAL_S = 60;
export const MAX_EXPIRES_S = 900;
/** A user code as a hub shows it (5.10: eight consonants, two groups of four). */
const USER_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
/** How long withdrawing waits for the hub (its answer, or the connection's end). */
export const WITHDRAW_MS = 15_000;

export interface LanJoinOptions {
  /** The command's: English until it is said in Chinese whole (decision 0054). */
  language: Language;
  /** The checked data directory. */
  home: string;
  /** The hub's address, https://host:port. */
  origin: string;
  /** The device name, already checked. */
  name: string;
  /** The confirm key's public half (confirm-key.json's, unlocked once by the caller). */
  confirmJwk: PublicJwk;
  /** --account lan:<name>, or null: then `recognize` asks the person. */
  account: string | null;
  /**
   * Asks the person whether `account` is theirs (in a terminal); false, or a rejection (an
   * interruption), is no. Not called with --account.
   */
  recognize: (account: string) => Promise<boolean>;
  signal: AbortSignal;
  /** Once the person has a user code and the check code to compare. */
  onPending: (p: Pending) => void;
  /**
   * The moment the device is approved (the token in hand): from then on the hub has its confirm
   * key registered, so the caller keeps the private one whatever fails after.
   */
  onApproved?: () => void;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Tests only: the waits between withdrawal tries (5.11 device.withdraw, hub_moving). */
  withdrawSleep?: (ms: number, stop: AbortSignal) => Promise<void>;
  /** Tests only: how long a withdrawal goes on (WITHDRAW_DEADLINE_MS by default). */
  withdrawDeadlineMs?: number;
  /** How a hub.moved's address is checked while withdrawing; in-process only (tests). */
  addressCheck?: AddressCheck;
  /** Told what a withdrawal waits for (the hub handing over), each time it waits. */
  withdrawing?: (why: string) => void;
  /** A second interruption (CommandContext.again): what a withdrawal begun on one stops on. */
  again?: AbortSignal;
  /**
   * A rejoin (5.11 "移交中枢"): this device's cloud.json as it is. The device, marked on the hub,
   * joins again with the keys it has; its network must be the one recorded; once approved its
   * account is not asked about (it is the one it was), and nothing withdraws it: a failure then
   * leaves cloud.json as it was. Joined, cloud.json gets the hub's address, certificate and
   * epoch (not compared with the one recorded).
   */
  rejoin?: UsableRegistration;
}

/** Joining refused or given up; `registered`: the device was approved first (and withdrawn). */
export class LanJoinError extends RequestError {
  readonly registered: boolean;
  /** Withdrawn when it had to be; false when withdrawing failed (the device is still valid). */
  readonly withdrawn: boolean;
  constructor(e: { code: string; message: string }, registered = false, withdrawn = false) {
    super(e);
    this.registered = registered;
    this.withdrawn = withdrawn;
  }
}

export interface LanJoined {
  file: CloudFile;
  /** cloud.json was there already, for this hub and this key: nothing was asked. */
  already: boolean;
  /** Joined already, and the hub is this very computer's. */
  here?: boolean;
}

/**
 * cloud.json as it is for a join to `origin`: null when there is none; this hub's for this key,
 * joined already; else an error (another hub or cloud, another key, an unusable file), which says
 * how to join it after all (`account`: --account, as given or to be filled in).
 */
export function joinedAlready(
  home: string,
  origin: string,
  account: string | null,
  language: Language,
): LanJoined | null {
  const say = joinWords(language);
  const address = cloudAddress(origin);
  const { dir, cloud: state } = theRegistration(home);
  if (state.kind === "unusable") {
    throw new LanJoinError({
      code: "bad_request",
      message: say("record_unusable", { why: state.reason }),
    });
  }
  if (state.kind !== "present") return null;
  const had = state.file;
  const key = readDeviceKey(dir);
  const mine = key.kind === "present" ? key.key.thumbprint : null;
  const own = ownHub(home, had);
  // Its own hub by any address it listens on: 127.0.0.1 is what cloud.json has there.
  const same = had.origin === address.origin || (own !== null && listensAt(own, address.origin));
  if (had.mode === "lan" && same && had.device_id === mine) {
    return { file: had, already: true, here: own !== null };
  }
  const into = account === null ? "" : ` --account ${account}`;
  throw leaveFirst(
    home,
    had,
    `batolin device join --lan ${shownAddress(address.origin)}${into}`,
    language,
  );
}

/** What a hub gave for a join that waits to be approved. */
export interface JoinAsked {
  networkId: string;
  /** The certificate the hub showed on the first connection: every later one is held to it. */
  pin: Pin;
  /** The device code: with the device key, what the token is asked for with. */
  code: string;
  userCode: string;
  /** Computed here over what this device saw, and the hub's is the same. */
  checkCode: string;
  /** Seconds, as the hub gave it. */
  expiresIn: number;
  /** Seconds between two polls, within bounds. */
  interval: number;
}

/**
 * Asks a hub to let this device in (5.11 "设备加入" steps 1 to 3): commits to n_d, sees n_h, reveals
 * n_d, and computes the check code over what it saw. Throws when the hub refuses, answers what
 * cannot be used, or shows another check code than the one computed here.
 */
export async function askToJoin(o: {
  address: CloudAddress;
  client: Pick<TokenClient, "post">;
  key: DeviceKey;
  /** The certificate of the connections so far; null when none was seen. */
  pin: () => Pin | null;
  /** The commit's parameters besides the device's key and the hash. */
  form: Record<string, string>;
  checkCode: (seen: { device: string; certificate: string; nD: string; nH: string }) => string;
  /** Looks at the network the hub says it is, before anything is revealed; throws to stop. */
  network?: (id: string) => void;
  signal: AbortSignal;
  say: JoinWords;
  /** What the hub not reached at all is told of as, where a Mac may be in the way (#1183). */
  keptOff?: (failure: { code: string | null; afterMs: number }) => string | null;
}): Promise<JoinAsked> {
  const { say } = o;
  const post = (path: string, form: Record<string, string>) =>
    o.client.post(`${o.address.origin}${path}`, form);

  // Commit to n_d, see n_h, reveal n_d.
  const nD = randomBytes(32);
  const committed = await post("/lan/join/commit", {
    device_jwk: JSON.stringify(publicJwk(o.key.jwk)),
    ...o.form,
    commit: createHash("sha256").update(nD).digest().toString("base64url"),
  });
  stopIfAborted(o.signal);
  if (committed.kind === "unreachable") {
    const { code = null, afterMs = Number.POSITIVE_INFINITY } = committed;
    const said = o.keptOff?.({ code, afterMs }) ?? null;
    if (said !== null) throw unreachable(said);
  }
  if (committed.kind !== "ok") throw refusal(committed, "hub_refused", say);
  const { join_id: joinId, n_h: nH, network_id: networkId } = committed.body;
  if (typeof joinId !== "string" || typeof nH !== "string" || !isNetworkId(networkId)) {
    throw unreachable(say("bad_commit"));
  }
  o.network?.(networkId);
  const pin = o.pin();
  if (pin === null) throw unreachable(say("no_certificate"));
  const revealed = await post("/lan/join/reveal", {
    join_id: joinId,
    n_d: nD.toString("base64url"),
  });
  stopIfAborted(o.signal);
  if (revealed.kind !== "ok") throw refusal(revealed, "hub_refused", say);
  const b = revealed.body;
  const { device_code: code, user_code: userCode, check_code: given } = b;
  const expiresIn = b["expires_in"];
  if (
    typeof code !== "string" ||
    typeof userCode !== "string" ||
    !USER_CODE.test(userCode) ||
    typeof given !== "string" ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0
  ) {
    throw unreachable(say("bad_reveal"));
  }
  // Computed here over what this device saw: a hub in the middle shows another.
  let checkCode: string;
  try {
    checkCode = o.checkCode({
      device: o.key.thumbprint,
      certificate: pin.fingerprint,
      nD: nD.toString("base64url"),
      nH,
    });
  } catch {
    throw unreachable(say("bad_n_h"));
  }
  if (checkCode !== given) {
    throw new LanJoinError({
      code: "bad_credential",
      message: say("other_code"),
    });
  }
  const interval =
    typeof b["interval"] === "number" && Number.isSafeInteger(b["interval"]) && b["interval"] > 0
      ? Math.min(b["interval"], MAX_INTERVAL_S)
      : DEFAULT_INTERVAL_S;
  return { networkId, pin, code, userCode, checkCode, expiresIn, interval };
}

/** Asks once whether the join of `code` was approved: the token's answer when it was. */
export function askForToken(
  client: Pick<TokenClient, "post">,
  address: CloudAddress,
  code: string,
): Promise<OAuthReply> {
  return client.post(`${address.origin}/oauth/token`, {
    grant_type: DEVICE_CODE_GRANT,
    device_code: code,
    client_id: CLIENT_ID,
  });
}

/** Joins the LAN hub at `o.origin` and writes cloud.json; or finds it joined already. */
export async function joinLan(o: LanJoinOptions): Promise<LanJoined> {
  const language = o.language;
  const say = joinWords(language);
  const address = cloudAddress(o.origin);
  if (o.rejoin === undefined) {
    const had = joinedAlready(o.home, o.origin, o.account, language);
    if (had !== null) return had;
  }
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? abortableSleep;
  const dir = o.rejoin?.dir ?? newRegistrationDir(o.home);
  const had = o.rejoin?.file;
  const key = deviceKey(dir);
  const observing = observingFetch();
  const client = new TokenClient({ key, address, fetch: observing.fetch, now, signal: o.signal });
  const asked = await askToJoin({
    address,
    client,
    key,
    pin: () => observing.pin(),
    keptOff: ({ code, afterMs }) =>
      mayBeKeptOff({ code, afterMs, origin: address.origin })
        ? sharedWords(language)("kept_off_again", {
            what: ours(
              sharedWords(language)("kept_off", { address: new URL(address.origin).host }),
            ),
          })
        : null,
    form: {
      confirm_jwk: JSON.stringify(o.confirmJwk),
      // A rejoin's name is the one it joined with (cloud.json's), whatever o.name says.
      device_name: had?.device_name ?? o.name,
      rejoin: o.rejoin === undefined ? "false" : "true",
    },
    checkCode: (seen) => joinCheckCode({ ...seen, confirmKey: thumbprint(o.confirmJwk) }),
    network: (id) => {
      if (o.rejoin !== undefined && id !== had?.network_id) {
        throw new LanJoinError({ code: "not_allowed", message: say("other_network") });
      }
    },
    signal: o.signal,
    say,
  });
  const { networkId, pin, code, userCode, checkCode, expiresIn } = asked;
  let interval = asked.interval;
  o.onPending({
    user_code: userCode,
    verification_uri: null,
    verification_uri_complete: null,
    check_code: checkCode,
    expires_in: Math.min(expiresIn, MAX_EXPIRES_S),
  });

  // Polled until approved, refused or expired.
  const deadline = now() + Math.min(expiresIn, MAX_EXPIRES_S) * 1000;
  let body: Record<string, unknown>;
  let sent: number;
  for (;;) {
    await sleep(interval * 1000, o.signal);
    if (now() >= deadline) {
      throw new LanJoinError({
        code: "expired_token",
        message: say("expired_hub"),
      });
    }
    sent = now();
    const reply = await askForToken(client, address, code);
    if (reply.kind === "ok") {
      // Approved, whatever comes next: the hub has registered the confirm key (5.11).
      o.onApproved?.();
      body = reply.body;
      break;
    }
    stopIfAborted(o.signal);
    if (reply.kind === "error" && reply.error === "authorization_pending") continue;
    if (reply.kind === "error" && reply.error === "slow_down") {
      interval = Math.min(interval + 5, MAX_INTERVAL_S);
      continue;
    }
    throw refusal(reply, "not_approved", say);
  }
  const token = tokenFrom(body, key, sent);
  if (typeof token === "string") throw unreachable(say("bad_token", { why: token }));
  // From here the device is registered: anything that stops the join withdraws it. Not a
  // rejoin's: that device was the account's before, and stays so; nothing is written.
  const withdraw = async (why: string): Promise<never> => {
    if (o.rejoin !== undefined) {
      throw new LanJoinError({
        code: "not_allowed",
        message: say("as_it_was", { why }),
      });
    }
    // The epoch the token reply gave, when it gave one (a hub.moved must be later).
    const given = body["epoch"];
    const done = await withdrawDevice(address, key, token.token, pin, {
      networkId,
      language,
      epoch: typeof given === "number" && Number.isSafeInteger(given) ? given : 0,
      now,
      // A withdrawal begun on an interruption stops on the next one; else on the first.
      ...(o.signal.aborted ? (o.again === undefined ? {} : { stop: o.again }) : { stop: o.signal }),
      ...(o.withdrawSleep === undefined ? {} : { sleep: o.withdrawSleep }),
      ...(o.withdrawDeadlineMs === undefined ? {} : { deadlineMs: o.withdrawDeadlineMs }),
      ...(o.addressCheck === undefined ? {} : { addressCheck: o.addressCheck }),
      ...(o.withdrawing === undefined ? {} : { waiting: o.withdrawing }),
    });
    throw new LanJoinError(
      { code: "not_allowed", message: withdrawalSaid(why, done, language) },
      true,
      done.kind === "withdrawn",
    );
  };
  // Interrupted once approved (Ctrl-C between the token and cloud.json): not recognized (5.11).
  if (o.signal.aborted) return withdraw(say("why_interrupted"));
  if (body["fingerprint"] !== pin.fingerprint) {
    return withdraw(say("why_certificate"));
  }
  if (body["network_id"] !== networkId) {
    return withdraw(say("why_network"));
  }
  const account = body["account"];
  const epoch = body["epoch"];
  if (typeof account !== "string" || !/^lan:[a-z0-9][a-z0-9._-]{0,31}$/.test(account)) {
    return withdraw(say("why_no_account"));
  }
  if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 1) {
    return withdraw(say("why_no_epoch"));
  }
  if (o.rejoin !== undefined) {
    // Its account is the one it was: not asked about again (5.11).
  } else if (o.account !== null) {
    if (o.account !== account) {
      return withdraw(say("why_other_account", { account, wanted: o.account }));
    }
  } else {
    let yes = false;
    try {
      yes = await o.recognize(account);
    } catch {
      // Interrupted while asked: not recognized (5.11).
      yes = false;
    }
    if (!yes) return withdraw(say("why_not_yours", { account }));
  }
  const file: CloudFile = {
    ...(had ?? {}),
    origin: address.origin,
    device_id: token.deviceId,
    device_name: had?.device_name ?? o.name,
    mode: "lan",
    certificate: pin.certificate,
    fingerprint: pin.fingerprint,
    network_id: networkId,
    epoch,
  };
  writeCloudFile(dir, file);
  return { file, already: false };
}

/** How long a withdrawal goes on through a hub handing over (5.11 device.withdraw, initial). */
export const WITHDRAW_DEADLINE_MS = 30 * 60_000;
/** The first wait between tries, doubled each time up to WITHDRAW_BACKOFF_MAX_MS (5.10). */
const WITHDRAW_BACKOFF_FIRST_MS = 1_000;
const WITHDRAW_BACKOFF_MAX_MS = 60_000;

/** One try at device.withdraw: what the hub made of it. */
type WithdrawTry =
  | { kind: "withdrawn" }
  /** The hub is handing over (hub_moving): tried again after a wait. */
  | { kind: "moving" }
  /** The hub handed over: its hub.moved, to check and follow. */
  | { kind: "moved"; moved: unknown }
  /** Refused for good (not_allowed, say): not tried again; the hub's message as it gave it. */
  | { kind: "refused"; code: string; message: string }
  /** No answer (the hub gone, a timeout): tried again after a wait. */
  | { kind: "unreachable" };

/**
 * One device.withdraw with the token just got, over a connection of its own to the hub, held to
 * `pin`: what came of it. A hub that handed over gives hub.moved on the connection (before the
 * hello's answer, or at any time after).
 */
async function withdrawOnce(
  address: CloudAddress,
  key: DeviceKey,
  token: string,
  pin: Pin,
  now: () => number,
): Promise<WithdrawTry> {
  let resolveDone: (t: WithdrawTry) => void = () => {};
  const done = new Promise<WithdrawTry>((resolve) => {
    resolveDone = resolve;
  });
  let said = false;
  const r = await dial({
    url: address.deviceSocket,
    headers: {
      authorization: `DPoP ${token}`,
      dpop: dpopProof(key, {
        htm: "GET",
        htu: address.deviceSocket,
        accessToken: token,
        now: now(),
      }),
    },
    tls: pinnedTls(pin),
    handlers: {
      message: (text) => {
        let f: Record<string, unknown>;
        try {
          f = JSON.parse(text) as Record<string, unknown>;
        } catch {
          return;
        }
        const error = f["error"] as { code?: string; message?: unknown } | undefined;
        const code = error?.code;
        if (f["event"] === "hub.moved") {
          resolveDone({ kind: "moved", moved: f["moved"] });
        } else if (f["id"] === "w") {
          if (f["ok"] === true) resolveDone({ kind: "withdrawn" });
          else if (code === "hub_moving") resolveDone({ kind: "moving" });
          else {
            const message = typeof error?.message === "string" ? error.message : "";
            resolveDone({ kind: "refused", code: code ?? "internal", message });
          }
        } else if (f["id"] === null && f["ok"] === true && !said && r.ok) {
          // hello answered: withdraw.
          said = true;
          r.socket.send(JSON.stringify({ id: "w", op: "device.withdraw" }));
        } else if (f["id"] === null && f["ok"] === false) {
          if (code === "revoked") resolveDone({ kind: "withdrawn" });
          else if (code === "hub_moving") resolveDone({ kind: "moving" });
          else resolveDone({ kind: "unreachable" });
        }
      },
      ping: () => {},
      close: () => resolveDone({ kind: "unreachable" }),
    },
  });
  if (!r.ok) return { kind: "unreachable" };
  r.socket.send(JSON.stringify({ op: "hello", v: 1, device: { version: VERSION }, queue: null }));
  const timer = setTimeout(() => resolveDone({ kind: "unreachable" }), WITHDRAW_MS);
  try {
    return await done;
  } finally {
    clearTimeout(timer);
    r.socket.close();
  }
}

export interface WithdrawOptions {
  /** The command's: English until it is said in Chinese whole (decision 0054). */
  language: Language;
  /** What the join saw of the network (5.11): to check a hub.moved against. */
  networkId: string;
  epoch: number;
  now?: () => number;
  /** Waits between tries: not the join's signal (a withdrawal after an interruption goes on). */
  sleep?: (ms: number, stop: AbortSignal) => Promise<void>;
  deadlineMs?: number;
  /** How a hub.moved's address is checked (moved.ts AddressCheck); in-process only (tests). */
  addressCheck?: AddressCheck;
  /** Told what it waits for (a hub handing over), and until when, each time it waits. */
  waiting?: (why: string) => void;
  /** Stops the tries (a second interruption): given up as it stands. */
  stop?: AbortSignal;
  /** Tests only: what renews the token on a hub followed to (pinned to its certificate). */
  renew?: (address: CloudAddress, pin: Pin) => Promise<string | Refusal>;
}

/** A hub's refusal: its code and its message. */
export interface Refusal {
  code: string;
  message: string;
}

/** What a withdrawal came to (5.11 device.withdraw). */
export type Withdrawal =
  | { kind: "withdrawn" }
  /** Refused for good: what the hub said. */
  | { kind: "refused"; code: string; message: string }
  /** Not done by the deadline, or stopped (a second interruption). */
  | { kind: "not_done"; stopped: boolean };

/** At most this many hub.moved followed in one withdrawal (each a hub trusted already). */
const WITHDRAW_MOVES = 2;

/**
 * device.withdraw with the token just got (5.11): what came of it. A hub handing over
 * (hub_moving) or not answering is tried again with 5.10's backoff, up to WITHDRAW_DEADLINE_MS:
 * the hand-over failing, the old hub takes it once unfrozen; succeeding, its hub.moved is checked
 * against the certificate this join saw (and the network, a later epoch), a token got from the
 * new hub (the old one's tokens are not handed over), and the device withdraws itself there; at
 * most WITHDRAW_MOVES of them. Nothing is written meanwhile. A refusal is not tried again.
 */
export async function withdrawDevice(
  address: CloudAddress,
  key: DeviceKey,
  token: string,
  pin: Pin,
  o: WithdrawOptions,
): Promise<Withdrawal> {
  const now = o.now ?? Date.now;
  const stop = o.stop ?? new AbortController().signal;
  const sleep = o.sleep ?? abortableSleep;
  const deadline = now() + (o.deadlineMs ?? WITHDRAW_DEADLINE_MS);
  const until = new Date(deadline).toTimeString().slice(0, 5);
  const renew =
    o.renew ??
    (async (at: CloudAddress, held: Pin): Promise<string | Refusal> => {
      const r = await new TokenClient({
        key,
        address: at,
        fetch: pinnedFetch(held),
        // A LAN hub's renewal names its network (5.11).
        audience: `lan:${o.networkId}`,
        now,
      }).renew();
      if (r.ok) return r.token.token;
      return r.reply.kind === "unreachable"
        ? { code: "unreachable", message: r.reply.reason }
        : { code: r.reply.error, message: r.reply.description ?? r.reply.error };
    });
  let at = address;
  let held = pin;
  let current = token;
  let epoch = o.epoch;
  let moves = 0;
  let wait = WITHDRAW_BACKOFF_FIRST_MS;
  for (;;) {
    if (stop.aborted) return { kind: "not_done", stopped: true };
    let t = await withdrawOnce(at, key, current, held, now);
    if (t.kind === "withdrawn") return { kind: "withdrawn" };
    if (t.kind === "refused") return { kind: "refused", code: t.code, message: t.message };
    if (t.kind === "moved" && moves < WITHDRAW_MOVES) {
      const c = checkMoved(
        t.moved,
        { certificate: Buffer.from(held.certificate, "base64url"), network_id: o.networkId, epoch },
        Math.floor(now() / 1000),
        o.addressCheck,
      );
      if (typeof c !== "string") {
        // Followed: a token of the new hub's first (the old one's are not handed over), then
        // withdrawn there at once.
        const next = cloudAddress(c.address);
        const nextPin = { certificate: c.certificate, fingerprint: c.fingerprint };
        const got = await renew(next, nextPin);
        if (typeof got !== "string" && got.code !== "unreachable") {
          return { kind: "refused", code: got.code, message: got.message };
        }
        moves += 1;
        at = next;
        held = nextPin;
        epoch = c.epoch;
        if (typeof got === "string") {
          current = got;
          wait = WITHDRAW_BACKOFF_FIRST_MS;
          if (now() >= deadline) return { kind: "not_done", stopped: false };
          continue;
        }
        // The new hub not reached yet: waited for as any other.
        t = { kind: "unreachable" };
      }
      // Not one this join can take: as no answer.
    }
    if (now() + wait > deadline) return { kind: "not_done", stopped: false };
    o.waiting?.(
      joinWords(o.language)(t.kind === "moving" ? "again_moving" : "again_silent", {
        time: until,
      }),
    );
    try {
      await sleep(wait, stop);
    } catch {
      return { kind: "not_done", stopped: true };
    }
    wait = Math.min(wait * 2, WITHDRAW_BACKOFF_MAX_MS);
  }
}

/** What the person is told of a withdrawal (5.11): done, refused (as the hub said), or not. */
export function withdrawalSaid(why: string, w: Withdrawal, language: Language): string {
  const say = joinWords(language);
  if (w.kind === "withdrawn") return say("withdrawn", { why });
  if (w.kind === "not_done") return say(w.stopped ? "still_stopped" : "still_late", { why });
  if (w.code !== "not_allowed") return say("still_refused", { why, code: w.code });
  // The administrator's last device, say: a revocation from another device is refused alike, so
  // it is not advised.
  return w.message === ""
    ? say("still_last", { why })
    : say("still_last_why", { why, message: w.message });
}

function unreachable(message: string): LanJoinError {
  return new LanJoinError({ code: "unreachable", message });
}

/** A reply that is not a success, as the command's error: the hub's code and reason. */
function refusal(
  reply: Exclude<OAuthReply, { kind: "ok" }>,
  what: "hub_refused" | "not_approved",
  say: JoinWords,
): LanJoinError {
  if (reply.kind === "unreachable") return unreachable(say(what, { why: reply.reason }));
  const why = reply.batolinError === null ? "" : ` (${reply.batolinError})`;
  return new LanJoinError({
    code: reply.error,
    message: say(what, { why: `${reply.description ?? reply.error}${why}` }),
  });
}

function stopIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new AbortedError("device join", signal.reason);
}
