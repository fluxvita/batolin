// The codes an administrator hands to a person (5.11 "配对码", "忘了口令"): a 128-bit secret and the
// hub certificate's whole fingerprint (its DER's SHA-256, 256 bits), together in Crockford base32,
// 77 characters in groups of 5. With the fingerprint whole, the device knows the hub before it
// hands the secret over: no certificate can be made to match. Pure.

import { createHash, randomBytes } from "node:crypto";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const SECRET_BYTES = 16;
const FINGERPRINT_BYTES = 32;
const BITS = (SECRET_BYTES + FINGERPRINT_BYTES) * 8;
/** 384 bits in 5s: 77 characters, the last bit of the last one 0. */
const LENGTH = Math.ceil(BITS / 5);

export interface SecretCode {
  /** base64url of the 16 bytes: what is handed to the hub, once it is known to be the hub. */
  secret: string;
  /** base64url of the certificate's SHA-256, as cloud.json's `fingerprint`. */
  fingerprint: string;
}

/** A new secret, and the code that carries it with `fingerprint`. */
export function newSecretCode(fingerprint: string): { secret: string; code: string } {
  const secret = randomBytes(SECRET_BYTES).toString("base64url");
  return { secret, code: writeSecretCode({ secret, fingerprint }) };
}

export function writeSecretCode(c: SecretCode): string {
  const bytes = Buffer.concat([
    Buffer.from(c.secret, "base64url"),
    Buffer.from(c.fingerprint, "base64url"),
  ]);
  if (bytes.length !== SECRET_BYTES + FINGERPRINT_BYTES) throw new Error("not a code's two parts");
  let n = BigInt(`0x${bytes.toString("hex")}`) << BigInt(LENGTH * 5 - BITS);
  let out = "";
  for (let i = 0; i < LENGTH; i++) {
    out = CROCKFORD[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return (out.match(/.{1,5}/g) as string[]).join("-");
}

/**
 * A code as a person pasted or typed it: case, white space and hyphens aside, and the letters
 * Crockford's alphabet leaves out read as what they look like (O as 0, I and L as 1). Null when it
 * is not a whole code.
 */
export function readSecretCode(typed: string): SecretCode | null {
  const text = typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (text.length !== LENGTH) return null;
  let n = 0n;
  for (const ch of text) {
    const v = CROCKFORD.indexOf(ch);
    if (v < 0) return null;
    n = (n << 5n) | BigInt(v);
  }
  const spare = BigInt(LENGTH * 5 - BITS);
  if ((n & ((1n << spare) - 1n)) !== 0n) return null;
  const bytes = Buffer.from((n >> spare).toString(16).padStart(BITS / 4, "0"), "hex");
  return {
    secret: bytes.subarray(0, SECRET_BYTES).toString("base64url"),
    fingerprint: bytes.subarray(SECRET_BYTES).toString("base64url"),
  };
}

/** What the hub keeps of a secret. A secret of 128 random bits needs no slow hash. */
export function secretHash(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("base64url");
}
