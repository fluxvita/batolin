// Joining a cloud (5.10, 4.15): `batolin device join`'s part that talks to the cloud and writes
// `cloud.json`. With the device code flow (RFC 8628) the device asks device_authorization with
// its public key and name, shows the person the user code, the address to enter it at and the
// check code, and polls the token endpoint until the person confirms; with a join key it redeems
// the key at once. Either way the token it gets is only the proof that it is registered: it is
// dropped, never written (the local process renews its own with the device key), and
// `cloud.json` records which cloud, under which id and name.
//
// A device joins one cloud: a `cloud.json` for another cloud, or for another key, is refused
// (`batolin device reset-key` first).

import type { Language } from "../cli/words/catalogue.ts";
import { type JoinWords, joinWords } from "../cli/words/device-join.ts";
import { AbortedError, RequestError } from "../client.ts";
import { type DeviceKey, deviceKey, readDeviceKey } from "../device-key.ts";
import type { CloudAddress } from "./address.ts";
import { type CloudFile, writeCloudFile } from "./cloud-file.ts";
import { publicJwk } from "./jws.ts";
import { leaveFirst } from "./own-hub.ts";
import { newRegistrationDir, theRegistration } from "./registrations.ts";
import { type OAuthReply, TokenClient, tokenFrom } from "./token-client.ts";

export const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
export const JOIN_KEY_GRANT = "urn:batolin:params:oauth:grant-type:join_key";
/** The client every device is (5.10). */
export const CLIENT_ID = "batolin";
/** The longest device name (bytes of UTF-8), as the cloud takes it. */
export const DEVICE_NAME_MAX_BYTES = 64;
/** The polling interval when the cloud names none (RFC 8628: 5 s). */
const DEFAULT_INTERVAL_S = 5;

/** What the person is shown while the device waits for the confirmation. */
export interface Pending {
  user_code: string;
  /** null on a LAN hub (5.11: approved on another device, not on a page). */
  verification_uri: string | null;
  verification_uri_complete: string | null;
  check_code: string;
  expires_in: number;
}

/** Crockford's base32 (the check code). */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * The check code of a device (5.10): the first 10 characters of its thumbprint's 32 bytes in
 * Crockford base32, as two groups of 5. The cloud's page shows the same; a person compares them.
 */
export function checkCode(thumbprint: string): string {
  const bits = [...Buffer.from(thumbprint, "base64url")]
    .map((b) => b.toString(2).padStart(8, "0"))
    .join("")
    .slice(0, 50);
  let out = "";
  for (let i = 0; i < 50; i += 5) out += CROCKFORD[Number.parseInt(bits.slice(i, i + 5), 2)];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

/**
 * A device name as the cloud takes it: trimmed, not empty, at most 64 bytes, no character that
 * is not seen as it is. The reason when it is not one.
 */
/** Characters not seen as they are (a device name may have none; text is shown without). */
export const UNSEEN = "\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}";

export function deviceNameProblem(name: string, language: Language = "en"): string | null {
  const say = joinWords(language);
  if (name === "") return say("name_empty");
  if (Buffer.byteLength(name) > DEVICE_NAME_MAX_BYTES) {
    return say("name_long", { bytes: String(DEVICE_NAME_MAX_BYTES) });
  }
  return new RegExp(`[${UNSEEN}]`, "u").test(name) ? say("name_unseen") : null;
}

export interface JoinOptions {
  /** The checked data directory. */
  home: string;
  address: CloudAddress;
  /** The device name, already checked (deviceNameProblem). */
  name: string;
  /** A join key (from standard input), or null for the device code flow. */
  joinKey: string | null;
  signal: AbortSignal;
  /** The command's (decision 0054); English when not given. */
  language?: Language;
  /** Called once the person has a user code to enter (the device code flow only). */
  onPending: (p: Pending) => void;
  /** Stands in for fetch in tests. */
  fetch?: typeof fetch;
  now?: () => number;
  /** Waits `ms`, or rejects when `signal` aborts (tests pass one that does not wait). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** What joining came to: the registration recorded, or found already there. */
export interface Joined {
  file: CloudFile;
  /** cloud.json was there already, for this cloud and this key: nothing was asked. */
  already: boolean;
}

/**
 * Registers this device with the cloud and writes cloud.json; or finds it registered already.
 * Throws RequestError: not_allowed (registered to another cloud or key), the cloud's refusal
 * (access_denied with its batolin_error, expired_token, invalid_grant, …), unreachable.
 */
export async function joinCloud(o: JoinOptions): Promise<Joined> {
  const say = joinWords(o.language ?? "en");
  const { dir: place, cloud: state } = theRegistration(o.home);
  if (state.kind === "unusable") {
    throw new RequestError({
      code: "bad_request",
      message: say("record_unusable", { why: state.reason }),
    });
  }
  if (state.kind === "present") {
    const had = state.file;
    const key = readDeviceKey(place);
    if (key.kind === "unusable") {
      throw new RequestError({
        code: "bad_request",
        message: say("device_key_refused", { why: key.reason }),
      });
    }
    const mine = key.kind === "present" ? key.key.thumbprint : null;
    if (had.origin === o.address.origin && had.device_id === mine) {
      return { file: had, already: true };
    }
    throw leaveFirst(o.home, had, `batolin device join ${o.address.origin}`, o.language);
  }
  const dir = newRegistrationDir(o.home);
  const key = deviceKey(dir);
  const client = new TokenClient({
    key,
    address: o.address,
    ...(o.fetch === undefined ? {} : { fetch: o.fetch }),
    ...(o.now === undefined ? {} : { now: o.now }),
  });
  const deviceId =
    o.joinKey === null ? await deviceCode(o, key, client) : await joinKey(o, key, client);
  const file: CloudFile = { origin: o.address.origin, device_id: deviceId, device_name: o.name };
  // Interrupted, even with the token in hand: nothing is written (4.13).
  stopIfAborted(o.signal);
  // Atomic, 0600, opened as 4.2 says (cloud-file.ts); the token itself is not kept.
  writeCloudFile(dir, file);
  return { file, already: false };
}

/** The device code flow: authorized, shown, polled until confirmed; the device id. */
async function deviceCode(o: JoinOptions, key: DeviceKey, client: TokenClient): Promise<string> {
  const say = joinWords(o.language ?? "en");
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? abortableSleep;
  const started = await client.post(o.address.deviceAuthorization, {
    client_id: CLIENT_ID,
    device_jwk: JSON.stringify(publicJwk(key.jwk)),
    device_name: o.name,
  });
  stopIfAborted(o.signal);
  if (started.kind !== "ok") throw refusal(started, "cloud_refused", say);
  const b = started.body;
  const { device_code: code, user_code: userCode } = b;
  const uri = b["verification_uri"];
  const complete = b["verification_uri_complete"];
  const expiresIn = b["expires_in"];
  if (
    typeof code !== "string" ||
    typeof userCode !== "string" ||
    typeof uri !== "string" ||
    typeof expiresIn !== "number" ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0
  ) {
    throw new RequestError({ code: "unreachable", message: say("bad_authorization") });
  }
  let interval =
    typeof b["interval"] === "number" && Number.isSafeInteger(b["interval"]) && b["interval"] > 0
      ? b["interval"]
      : DEFAULT_INTERVAL_S;
  o.onPending({
    user_code: userCode,
    verification_uri: uri,
    verification_uri_complete: typeof complete === "string" ? complete : uri,
    check_code: checkCode(key.thumbprint),
    expires_in: expiresIn,
  });
  const deadline = now() + expiresIn * 1000;
  for (;;) {
    await sleep(interval * 1000, o.signal);
    if (now() >= deadline) {
      throw new RequestError({
        code: "expired_token",
        message: say("expired_cloud"),
      });
    }
    const sent = now();
    const reply = await client.post(o.address.tokenEndpoint, {
      grant_type: DEVICE_CODE_GRANT,
      device_code: code,
      client_id: CLIENT_ID,
    });
    // A request does not take the signal: an interrupt during it is seen here.
    stopIfAborted(o.signal);
    if (reply.kind === "ok") return deviceIdFrom(reply.body, key, sent, say);
    if (reply.kind === "error" && reply.error === "authorization_pending") continue;
    // RFC 8628 3.5: the interval grows by 5 s.
    if (reply.kind === "error" && reply.error === "slow_down") {
      interval += 5;
      continue;
    }
    throw refusal(reply, "not_approved", say);
  }
}

/** The join key grant: the key redeemed at once; the device id. */
async function joinKey(o: JoinOptions, key: DeviceKey, client: TokenClient): Promise<string> {
  const say = joinWords(o.language ?? "en");
  const sent = (o.now ?? Date.now)();
  const reply = await client.post(o.address.tokenEndpoint, {
    grant_type: JOIN_KEY_GRANT,
    join_key: o.joinKey as string,
    device_jwk: JSON.stringify(publicJwk(key.jwk)),
    device_name: o.name,
  });
  if (reply.kind !== "ok") throw refusal(reply, "key_refused", say);
  return deviceIdFrom(reply.body, key, sent, say);
}

/** The device id of a token reply, which must be this device's; the token is dropped. */
function deviceIdFrom(
  body: Record<string, unknown>,
  key: DeviceKey,
  sent: number,
  say: JoinWords,
): string {
  const token = tokenFrom(body, key, sent);
  if (typeof token === "string") {
    throw new RequestError({ code: "unreachable", message: say("bad_token", { why: token }) });
  }
  return token.deviceId;
}

/** A reply that is not a success, as the command's error: the cloud's code and reason. */
function refusal(
  reply: Exclude<OAuthReply, { kind: "ok" }>,
  what: "cloud_refused" | "not_approved" | "key_refused",
  say: JoinWords,
): RequestError {
  if (reply.kind === "unreachable") {
    // A certificate TLS does not trust (5.11): a LAN hub's is self-signed. Only said: the public
    // flow is never left for the LAN one on a TLS failure (a man in the middle would choose it).
    const said = say(what, { why: reply.reason });
    const message = reply.untrusted === true ? say("add_lan", { said }) : said;
    return new RequestError({ code: "unreachable", message });
  }
  const why = reply.batolinError === null ? "" : ` (${reply.batolinError})`;
  return new RequestError({
    code: reply.error,
    message: say(what, { why: `${reply.description ?? reply.error}${why}` }),
    ...(reply.batolinError === null ? {} : { batolin_error: reply.batolinError }),
    ...(reply.retryAfterS === null ? {} : { retry_after: reply.retryAfterS }),
  });
}

/** Throws AbortedError once `signal` is aborted (Ctrl-C). */
function stopIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new AbortedError("device join", signal.reason);
}

/** Waits `ms`; rejects with AbortedError as soon as `signal` aborts. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AbortedError("waiting for the confirmation", signal.reason));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError("waiting for the confirmation", signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
