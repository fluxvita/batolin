// DPoP proofs (RFC 9449, 5.10): every token request, connection handshake and renewal on a
// connection carries one, signed by the device's key. The proof's own public key (in its
// header) is what the device is: its thumbprint (RFC 7638) is the device id and the cnf.jkt of
// its tokens. Checked here: the type and algorithm (ES256, the device keys' only one), a public
// P-256 key, the signature, the method and the address of the request (canonical form), when it
// was made (within 60 s of the cloud's clock), and the token it goes with (ath). Whether its jti
// was seen before is the caller's to ask (rememberProof) once the key is known to be a device's
// or a token's: an unknown key adds nothing to the replay table. The table also holds renewal
// assertions' jtis, under their own prefix.

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { calculateJwkThumbprint, EmbeddedJWK, type JWK, jwtVerify } from "jose";

/** How far a proof's iat may be from the cloud's clock (5.10: 60 s). */
export const DPOP_SKEW_S = 60;
/** How long a jti is remembered at least (5.10: 120 s). */
export const REPLAY_KEEP_MS = 120_000;

/**
 * An address in the canonical form 5.10 compares htu by: no query or fragment, scheme and host
 * lower case, the default port left out. Null when it is not an https, http, wss or ws address,
 * or carries a user name or password.
 */
export function canonicalUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!["https:", "http:", "wss:", "ws:"].includes(url.protocol)) return null;
  if (url.username !== "" || url.password !== "") return null;
  // URL already lower-cases scheme and host and drops a default port.
  return `${url.protocol}//${url.host}${url.pathname}`;
}

/** The ath of a token: base64url(SHA-256(token)). */
export function accessTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

export interface Expected {
  /** The request's method, upper case. */
  htm: string;
  /** The request's address (made canonical here). */
  htu: string;
  /** The access token the proof goes with, when there is one (its ath is checked). */
  accessToken?: string;
}

/** A proof that holds in every part but its jti, which is not yet remembered. */
export interface Proof {
  jkt: string;
  jwk: JWK;
  jti: string;
  iat: number;
}

export type ProofResult = ({ ok: true } & Proof) | { ok: false; reason: string };

/**
 * Records (jkt, jti) as seen until `expires` (Unix milliseconds); false when it was seen
 * already. Expired entries go in purgeExpired(), not here.
 */
export function rememberJti(db: DatabaseSync, jkt: string, jti: string, expires: number): boolean {
  try {
    db.prepare("INSERT INTO dpop_jti (jkt, jti, expires) VALUES (?, ?, ?)").run(jkt, jti, expires);
    return true;
  } catch (err) {
    if (/UNIQUE constraint failed: dpop_jti/.test((err as Error).message)) return false;
    throw err;
  }
}

/**
 * Remembers a proof's jti; false when it was used already. It is kept 120 s at least, and until
 * its iat is outside the window: a proof made 60 s ahead of the cloud's clock is still taken for
 * 121 s after its first use.
 */
export function rememberProof(db: DatabaseSync, proof: Proof, now: number): boolean {
  const expires = Math.max(now + REPLAY_KEEP_MS, (proof.iat + DPOP_SKEW_S + 1) * 1000);
  return rememberJti(db, proof.jkt, proof.jti, expires);
}

/** Removes the replay table's expired entries. */
export function purgeExpired(db: DatabaseSync, now: number): void {
  db.prepare("DELETE FROM dpop_jti WHERE expires <= ?").run(now);
}

/**
 * Checks a DPoP proof for a request in every part but its jti's novelty: the caller remembers
 * it (rememberProof) once the key is known.
 */
export async function verifyProof(
  proof: unknown,
  expected: Expected,
  now: number,
): Promise<ProofResult> {
  if (typeof proof !== "string" || proof.length > 8192)
    return { ok: false, reason: "no DPoP proof" };
  let payload: Record<string, unknown>;
  let header: Record<string, unknown>;
  try {
    const result = await jwtVerify(proof, EmbeddedJWK, {
      typ: "dpop+jwt",
      algorithms: ["ES256"],
      currentDate: new Date(now),
    });
    payload = result.payload as Record<string, unknown>;
    header = result.protectedHeader as Record<string, unknown>;
  } catch (err) {
    return { ok: false, reason: `the proof does not verify: ${(err as Error).message}` };
  }
  const jwk = header["jwk"] as JWK | undefined;
  // A public P-256 key: never one carrying its private part.
  if (jwk === undefined || jwk.kty !== "EC" || jwk.crv !== "P-256" || "d" in jwk) {
    return { ok: false, reason: "the proof's key is not a public P-256 key" };
  }
  if (payload["htm"] !== expected.htm)
    return { ok: false, reason: "htm is not the request's method" };
  const htu = typeof payload["htu"] === "string" ? canonicalUrl(payload["htu"]) : null;
  if (htu === null || htu !== canonicalUrl(expected.htu)) {
    return { ok: false, reason: "htu is not the request's address" };
  }
  const iat = payload["iat"];
  if (
    typeof iat !== "number" ||
    !Number.isInteger(iat) ||
    Math.abs(iat - Math.floor(now / 1000)) > DPOP_SKEW_S
  ) {
    return { ok: false, reason: "iat is too far from the cloud's clock" };
  }
  const jti = payload["jti"];
  if (typeof jti !== "string" || jti.length < 16 || jti.length > 256) {
    return { ok: false, reason: "jti is missing or malformed" };
  }
  if (expected.accessToken !== undefined) {
    if (payload["ath"] !== accessTokenHash(expected.accessToken)) {
      return { ok: false, reason: "ath is not the token's" };
    }
  } else if (payload["ath"] !== undefined) {
    return { ok: false, reason: "ath without a token" };
  }
  const jkt = await calculateJwkThumbprint(jwk, "sha256");
  return { ok: true, jkt, jwk, jti, iat };
}
