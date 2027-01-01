// The passkey of the page after setup (4.13 "装好以后的一页", decision record 0067): that a person was at
// this computer when an account was let run batolin's commands unasked. One per data directory, for
// that page alone: it confirms nothing on a hub.
//
// What a browser sends back is checked here against what it was asked: nothing of it is taken on its
// word. What cannot be checked is that the first one is a real authenticator's: a program of the same
// user can make one up (8.2). So when it was made is always to be seen.

import { createHash, createPublicKey, verify } from "node:crypto";
import { readOwnFile, replaceOwnFile } from "../files.ts";

export const SETUP_PASSKEY = "setup-passkey.json";
const RP_ID = "localhost";

export interface SetupPasskey {
  /** The credential's id, base64url. */
  id: string;
  /** Its P-256 point: x and y, base64url. */
  x: string;
  y: string;
  /** Unix seconds. */
  made: number;
}

/** The one there is; null: none. `why`: it cannot be read, which is not that there is none. */
export function readPasskey(path: string): SetupPasskey | null | { why: string } {
  let doc: Record<string, unknown> | null;
  try {
    const text = readOwnFile(path);
    if (text === null) return null;
    doc = JSON.parse(text) as Record<string, unknown> | null;
  } catch (err) {
    return { why: (err as Error).message };
  }
  const { version, id, x, y, made } = doc ?? {};
  const texts = [id, x, y].every((v) => typeof v === "string" && /^[\w-]+$/.test(v));
  if (version !== 1 || !texts || typeof made !== "number")
    return { why: "it is not a version 1 record" };
  return { id, x, y, made } as SetupPasskey;
}

/** What is signed: this page's one-time number, what the person was shown, and what they ticked. */
export function challengeOf(nonce: string, shown: string, ticked: readonly string[]): string {
  const parts = ["batolin-setup-v1", nonce, shown, [...ticked].sort().join(",")];
  return createHash("sha256").update(parts.join("\0")).digest("base64url");
}

/** What the browser gave back: base64url, as navigator.credentials has it. */
export interface PasskeyAnswer {
  id: string;
  client_data: string;
  auth_data: string;
  /** Of one that signs; none of one just made. */
  signature?: string;
}

/** Why it does not count; nothing of it is repeated. */
export class PasskeyRefused extends Error {}

const bytes = (v: unknown, what: string): Buffer => {
  if (typeof v !== "string" || v.length > 8192 || !/^[\w-]+$/.test(v)) {
    throw new PasskeyRefused(`${what} is missing`);
  }
  return Buffer.from(v, "base64url");
};

const PRESENT = 0x01;
const VERIFIED = 0x04;
const ATTESTED = 0x40;

/**
 * Checks what came back for `challenge` on a page of `origin`. With `known` it has to be that one's
 * signature; with null it is one just made, and is returned. Throws PasskeyRefused.
 */
export function checkPasskey(
  a: PasskeyAnswer,
  o: { challenge: string; origin: string; known: SetupPasskey | null },
  now: () => number = Date.now,
): SetupPasskey {
  const client = bytes(a.client_data, "client_data");
  const auth = bytes(a.auth_data, "auth_data");
  let said: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    said = JSON.parse(client.toString("utf8"));
  } catch {
    throw new PasskeyRefused("client_data is not JSON");
  }
  const type = o.known === null ? "webauthn.create" : "webauthn.get";
  if (said?.type !== type) throw new PasskeyRefused("it is for another use");
  if (said.challenge !== o.challenge) throw new PasskeyRefused("it is an answer to something else");
  if (said.origin !== o.origin || said.crossOrigin === true) {
    throw new PasskeyRefused("it was given on another page");
  }
  const rp = createHash("sha256").update(RP_ID).digest();
  if (auth.length < 37 || !auth.subarray(0, 32).equals(rp)) {
    throw new PasskeyRefused("it is for another name");
  }
  const flags = auth[32] as number;
  if ((flags & PRESENT) === 0 || (flags & VERIFIED) === 0) {
    throw new PasskeyRefused("nobody was verified");
  }
  if (o.known === null) return made(auth, a.id, Math.floor(now() / 1000));
  if (a.id !== o.known.id)
    throw new PasskeyRefused("it is another passkey than the one registered");
  const jwk = { kty: "EC", crv: "P-256", x: o.known.x, y: o.known.y };
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const signed = Buffer.concat([auth, createHash("sha256").update(client).digest()]);
  if (!verify("sha256", signed, key, bytes(a.signature, "signature"))) {
    throw new PasskeyRefused("the signature is not its");
  }
  return o.known;
}

/** An ES256 key as an authenticator writes it (COSE): these bytes, x, these, y. */
const COSE_X = Buffer.from("a5010203262001215820", "hex");
const COSE_Y = Buffer.from("225820", "hex");

function made(auth: Buffer, id: string, at: number): SetupPasskey {
  // After the flags a counter, then the authenticator's own id, the credential's length, it, its key.
  if (((auth[32] as number) & ATTESTED) === 0 || auth.length < 55) {
    throw new PasskeyRefused("no passkey was made");
  }
  const end = 55 + auth.readUInt16BE(53);
  const own = auth.subarray(55, end);
  if (own.length === 0 || own.toString("base64url") !== id) {
    throw new PasskeyRefused("it is not the passkey it says");
  }
  const cose = auth.subarray(end);
  const y = COSE_X.length + 32 + COSE_Y.length;
  if (
    cose.length < y + 32 ||
    !cose.subarray(0, COSE_X.length).equals(COSE_X) ||
    !cose.subarray(COSE_X.length + 32, y).equals(COSE_Y)
  ) {
    throw new PasskeyRefused("its key is of another kind than asked for (ES256)");
  }
  const point = {
    x: cose.subarray(COSE_X.length, COSE_X.length + 32).toString("base64url"),
    y: cose.subarray(y, y + 32).toString("base64url"),
  };
  try {
    createPublicKey({ key: { kty: "EC", crv: "P-256", ...point }, format: "jwk" });
  } catch {
    throw new PasskeyRefused("its key is not one");
  }
  return { id, ...point, made: at };
}

/** Throws when it cannot be written. */
export function keepPasskey(home: string, p: SetupPasskey): void {
  replaceOwnFile(home, SETUP_PASSKEY, `${JSON.stringify({ version: 1, ...p })}\n`);
}
