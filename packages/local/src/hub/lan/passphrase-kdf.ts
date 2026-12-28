// A key from a passphrase, by scrypt with bounds on its parameters (4.15): for confirm-key.json,
// which stays on its device, and for a hub's backup (decision 0052). In the hub's core, as the
// backup is made and opened there; the confirm key's file loads it from here.

import { scryptSync } from "node:crypto";

export interface Kdf {
  name: "scrypt";
  N: number;
  r: number;
  p: number;
  salt: string;
}

/** scrypt's parameters for a new key (5.11's initial values). */
export const KDF_N = 2 ** 17;
export const KDF_R = 8;
export const KDF_P = 1;
/** The bounds a file's parameters must be in (4.15): checked before scrypt runs. */
export const KDF_N_MIN = 2 ** 14;
export const KDF_N_MAX = 2 ** 18;
const KDF_R_MAX = 16;
const KDF_P_MAX = 4;
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
/** A passphrase's length in characters (code points, after NFC): at most. */
export const PASSPHRASE_MAX = 1024;

/** Room for the largest parameters allowed: scrypt needs about 128·N·r bytes (plus some). */
export const MAXMEM = 128 * KDF_N_MAX * KDF_R_MAX + 32 * 1024 * 1024;

/** scrypt could not run: what it needed; `cause` is its own error. */
export class KdfError extends Error {}

/** The memory scrypt takes with these parameters. */
export const scryptMiB = (kdf: Kdf) => Math.ceil((128 * kdf.N * kdf.r) / 1048576);

/** Said plainly: the memory scrypt needs, not a passphrase that does not fit. */
export function scryptProblem(kdf: Kdf, e: Error): string {
  return `the passphrase could not be checked: scrypt with N=${kdf.N}, r=${kdf.r} needs about ${scryptMiB(kdf)} MiB (${e.message})`;
}

/**
 * The key derived from `passphrase` by the file's scrypt parameters. `maxmem` is room for the
 * largest parameters allowed (tests give less, to see what too little memory says).
 */
export function deriveKey(passphrase: string, kdf: Kdf, maxmem: number = MAXMEM): Buffer {
  try {
    return scryptSync(
      Buffer.from(passphrase.normalize("NFC"), "utf8"),
      Buffer.from(kdf.salt, "base64url"),
      KEY_BYTES,
      { N: kdf.N, r: kdf.r, p: kdf.p, maxmem },
    );
  } catch (e) {
    throw new KdfError(scryptProblem(kdf, e as Error), { cause: e });
  }
}

/** Whether `v` is scrypt's parameters within the bounds (4.15), checked before scrypt runs. */
export function isKdf(v: unknown): v is Kdf {
  const k = v as Record<string, unknown> | null;
  if (k === null || typeof k !== "object") return false;
  if (Object.keys(k).sort().join() !== "N,name,p,r,salt") return false;
  const whole = (n: unknown, min: number, max: number): n is number =>
    typeof n === "number" && Number.isInteger(n) && n >= min && n <= max;
  const { N, salt } = k;
  if (typeof salt !== "string" || !/^[A-Za-z0-9_-]+$/.test(salt)) return false;
  return (
    k["name"] === "scrypt" &&
    whole(N, KDF_N_MIN, KDF_N_MAX) &&
    (N & (N - 1)) === 0 &&
    whole(k["r"], 1, KDF_R_MAX) &&
    whole(k["p"], 1, KDF_P_MAX) &&
    Buffer.from(salt, "base64url").length === SALT_BYTES
  );
}
