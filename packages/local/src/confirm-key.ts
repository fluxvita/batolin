// A device's confirm key on a LAN hub (5.11 "人在场"; 4.15 confirm-key.json): a P-256 key pair
// whose private key is kept in <data directory>/confirm-key.json encrypted under a passphrase
// the person sets (scrypt, then AES-256-GCM). Only the command line's process (and batolin ui's)
// reads it, asks for the passphrase, unlocks the key and signs: the local process never touches
// the passphrase or the private key (4.14 cloud.control takes the signature only).
//
// The file: {"version": 1, "public_jwk", "kdf": {"name": "scrypt", N, r, p, salt}, "nonce",
// "ciphertext"}, salt, nonce and ciphertext base64url; ciphertext is the encrypted private JWK
// followed by GCM's 16-byte tag. The JCS text of {version, public_jwk, kdf} is the additional
// authenticated data: a public key or kdf changed in the file makes decryption fail. The
// passphrase is NFC-normalised first. kdf parameters out of bounds are refused before scrypt
// runs, so a file changed by someone else cannot make the command line spend its memory.
//
// Opened as 4.2 says, owner only; written whole to a temporary file then linked into place:
// one file per device, never overwritten (a new key only by a reset, 5.11), replaced in place
// only by a passphrase change, which keeps the key.

import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  scryptSync,
  sign,
} from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  lstatSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "./cloud/canonical.ts";
import {
  openOwnFile,
  readOwnFile,
  replaceOwnFile,
  sweepReplaceTemps,
  syncDirectory,
  tempName,
} from "./files.ts";
import { b64url } from "./hub/jws.ts";

export const CONFIRM_KEY_FILE = "confirm-key.json";

/** scrypt's parameters for a new key (5.11's initial values). */
export const KDF_N = 2 ** 17;
export const KDF_R = 8;
export const KDF_P = 1;
/** The bounds a file's parameters must be in (4.15): checked before scrypt runs. */
export const KDF_N_MIN = 2 ** 14;
export const KDF_N_MAX = 2 ** 18;
const KDF_R_MAX = 16;
const KDF_P_MAX = 4;
const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
/** A passphrase's length in characters (code points, after NFC): at least, and at most. */
export const PASSPHRASE_MIN = 12;
export const PASSPHRASE_MAX = 1024;

/** Room for the largest parameters allowed: scrypt needs about 128·N·r bytes (plus some). */
const MAXMEM = 128 * KDF_N_MAX * KDF_R_MAX + 32 * 1024 * 1024;

/** The confirm key file, or the private key, cannot be used: one message for every reason. */
export class ConfirmKeyError extends Error {}

/** A public P-256 JWK, as kept in the file. */
export interface PublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

export interface Kdf {
  name: "scrypt";
  N: number;
  r: number;
  p: number;
  salt: string;
}

export interface ConfirmKeyFile {
  version: 1;
  public_jwk: PublicJwk;
  kdf: Kdf;
  nonce: string;
  ciphertext: string;
}

/** Why a passphrase may not be set, or null. Counted in code points after NFC. */
export function passphraseProblem(passphrase: string): string | null {
  const n = [...passphrase.normalize("NFC")].length;
  if (n < PASSPHRASE_MIN) return `a passphrase is at least ${PASSPHRASE_MIN} characters`;
  if (n > PASSPHRASE_MAX) return `a passphrase is at most ${PASSPHRASE_MAX} characters`;
  return null;
}

/** The additional authenticated data: the JCS text of what the file says around the key. */
function aad(f: Pick<ConfirmKeyFile, "version" | "public_jwk" | "kdf">): Buffer {
  return Buffer.from(
    canonicalJson({ version: f.version, public_jwk: f.public_jwk, kdf: f.kdf }),
    "utf8",
  );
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
    // Said plainly: the memory scrypt needs, not a passphrase that does not fit.
    throw new ConfirmKeyError(
      `the passphrase could not be checked: scrypt with N=${kdf.N}, r=${kdf.r} needs about ${Math.ceil((128 * kdf.N * kdf.r) / 1048576)} MiB (${(e as Error).message})`,
    );
  }
}

/** The public JWK of a P-256 key, its four members only. */
function publicJwkOf(key: KeyObject): PublicJwk {
  const j = key.export({ format: "jwk" }) as Record<string, string>;
  return { kty: "EC", crv: "P-256", x: j["x"] as string, y: j["y"] as string };
}

/** The file's text for a key pair, encrypted under `passphrase` with fresh salt and nonce. */
function sealed(privateKey: KeyObject, passphrase: string): string {
  const kdf: Kdf = {
    name: "scrypt",
    N: KDF_N,
    r: KDF_R,
    p: KDF_P,
    salt: randomBytes(SALT_BYTES).toString("base64url"),
  };
  const head = { version: 1 as const, public_jwk: publicJwkOf(privateKey), kdf };
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(passphrase, kdf), nonce);
  cipher.setAAD(aad(head));
  const plain = Buffer.from(JSON.stringify(privateKey.export({ format: "jwk" })), "utf8");
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const file: ConfirmKeyFile = {
    ...head,
    nonce: nonce.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Makes this device's confirm key under `passphrase` and writes confirm-key.json; its public
 * JWK. Refused when the device has one already (one per device, 5.11) or the passphrase is not
 * one.
 */
export function createConfirmKey(home: string, passphrase: string): PublicJwk {
  const problem = passphraseProblem(passphrase);
  if (problem !== null) throw new ConfirmKeyError(problem);
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const text = sealed(privateKey, passphrase);
  const path = join(home, CONFIRM_KEY_FILE);
  // A write cut short before (it holds an encrypted private key) is taken away first.
  sweepReplaceTemps(home, CONFIRM_KEY_FILE);
  const temp = join(home, tempName(CONFIRM_KEY_FILE));
  try {
    // Written whole and flushed, linked into place, then the directory flushed: a power cut
    // leaves either no file or the whole one, never an empty one that could not be made again.
    const fd = openOwnFile(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temp, path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") {
        let link = false;
        try {
          link = lstatSync(path).isSymbolicLink();
        } catch {
          // Gone meanwhile.
        }
        throw new ConfirmKeyError(
          link
            ? `${path} is a symbolic link: batolin does not write through it; remove it if it is not meant to be there`
            : "this device has a confirm key already: only a reset replaces it (batolin device confirm-key reset)",
        );
      }
      throw e;
    }
    syncDirectory(home);
  } finally {
    try {
      unlinkSync(temp);
    } catch {
      // Gone.
    }
  }
  return publicJwkOf(privateKey);
}

const B64URL = /^[A-Za-z0-9_-]+$/;

function b64(value: unknown, bytes?: number): value is string {
  if (typeof value !== "string" || !B64URL.test(value)) return false;
  return bytes === undefined || Buffer.from(value, "base64url").length === bytes;
}

function exactKeys(o: Record<string, unknown>, keys: readonly string[]): boolean {
  const have = Object.keys(o);
  return have.length === keys.length && keys.every((k) => have.includes(k));
}

/** A file's contents checked (shape, bounds); null when it is not one. Nothing is derived. */
export function parseConfirmKey(text: string): ConfirmKeyFile | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!exactKeys(o, ["version", "public_jwk", "kdf", "nonce", "ciphertext"])) return null;
  if (o["version"] !== 1) return null;
  const j = o["public_jwk"] as Record<string, unknown> | null;
  if (j === null || typeof j !== "object" || !exactKeys(j, ["kty", "crv", "x", "y"])) return null;
  if (j["kty"] !== "EC" || j["crv"] !== "P-256" || !b64(j["x"], 32) || !b64(j["y"], 32)) {
    return null;
  }
  const k = o["kdf"] as Record<string, unknown> | null;
  if (k === null || typeof k !== "object" || !exactKeys(k, ["name", "N", "r", "p", "salt"])) {
    return null;
  }
  const N = k["N"];
  const r = k["r"];
  const p = k["p"];
  if (
    k["name"] !== "scrypt" ||
    typeof N !== "number" ||
    !Number.isInteger(N) ||
    N < KDF_N_MIN ||
    N > KDF_N_MAX ||
    (N & (N - 1)) !== 0 ||
    typeof r !== "number" ||
    !Number.isInteger(r) ||
    r < 1 ||
    r > KDF_R_MAX ||
    typeof p !== "number" ||
    !Number.isInteger(p) ||
    p < 1 ||
    p > KDF_P_MAX ||
    !b64(k["salt"], SALT_BYTES)
  ) {
    return null;
  }
  if (!b64(o["nonce"], NONCE_BYTES) || !b64(o["ciphertext"])) return null;
  if (Buffer.from(o["ciphertext"] as string, "base64url").length <= TAG_BYTES) return null;
  return o as unknown as ConfirmKeyFile;
}

/** This device's confirm key file, or null when it has none; refused when it is not one. */
export function readConfirmKey(home: string): ConfirmKeyFile | null {
  const text = readOwnFile(join(home, CONFIRM_KEY_FILE));
  if (text === null) return null;
  const file = parseConfirmKey(text);
  if (file === null) {
    throw new ConfirmKeyError(
      `${join(home, CONFIRM_KEY_FILE)} is not a confirm key file batolin can use`,
    );
  }
  return file;
}

/**
 * The private key, unlocked with `passphrase`. A wrong passphrase and a file changed anywhere
 * (its public key, its kdf, its nonce, its ciphertext) fail alike; the key unlocked must be the
 * file's public key's.
 */
export function unlockConfirmKey(file: ConfirmKeyFile, passphrase: string): KeyObject {
  const wrong = () =>
    new ConfirmKeyError("the passphrase is not this device's, or the confirm key file was changed");
  const key = deriveKey(passphrase, file.kdf);
  const data = Buffer.from(file.ciphertext, "base64url");
  let plain: Buffer;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(file.nonce, "base64url"));
    decipher.setAAD(aad(file));
    decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
    plain = Buffer.concat([
      decipher.update(data.subarray(0, data.length - TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw wrong();
  }
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey({ key: JSON.parse(plain.toString("utf8")), format: "jwk" });
  } catch {
    throw wrong();
  }
  const mine = publicJwkOf(privateKey);
  if (mine.x !== file.public_jwk.x || mine.y !== file.public_jwk.y) throw wrong();
  return privateKey;
}

/** Run in tests between sealing the key again and checking the file is as it was read. */
export const changePassphraseForTests: { beforeCheck?: () => void } = {};

/**
 * `batolin device passphrase`: the key unlocked with `old` and sealed again under `next`
 * (fresh salt and nonce; the key itself, and so its public key, unchanged). The file is
 * replaced only if it is as it was read.
 */
export function changePassphrase(home: string, old: string, next: string): void {
  const problem = passphraseProblem(next);
  if (problem !== null) throw new ConfirmKeyError(problem);
  const path = join(home, CONFIRM_KEY_FILE);
  const before = readOwnFile(path);
  if (before === null) throw new ConfirmKeyError("this device has no confirm key");
  const file = parseConfirmKey(before);
  if (file === null) throw new ConfirmKeyError(`${path} is not a confirm key file batolin can use`);
  const text = sealed(unlockConfirmKey(file, old), next);
  changePassphraseForTests.beforeCheck?.();
  if (readOwnFile(path) !== before) {
    throw new ConfirmKeyError("the confirm key file changed meanwhile: nothing was written");
  }
  replaceOwnFile(home, CONFIRM_KEY_FILE, text);
}

/** What a signature is over (5.11): confirming or rejecting a proposal. */
export type ConfirmKind = "confirm" | "reject";

const DOMAIN: Record<ConfirmKind, string> = {
  confirm: "batolin-lan-confirm-v1",
  reject: "batolin-lan-reject-v1",
};

/** A network id (5.10): 22 base64url characters, 16 bytes. */
const NETWORK_ID = /^[A-Za-z0-9_-]{22}$/;

/**
 * What a confirmation or rejection signs (5.11): the domain's UTF-8, 0x00, the network id's 16
 * bytes, the proposal content's SHA-256 (32 bytes, computed by the caller over the content as
 * the hub gave it, JCS) and the nonce's bytes. ES256 hashes it once itself (as hub.moved). The
 * network id and the nonce are decoded strictly: one spelling of each.
 */
export function confirmationPreimage(
  kind: ConfirmKind,
  networkId: string,
  contentHash: Buffer,
  nonce: string,
): Buffer {
  if (contentHash.length !== 32) throw new ConfirmKeyError("the content's hash is 32 bytes");
  if (!NETWORK_ID.test(networkId))
    throw new ConfirmKeyError("a network id is 22 base64url characters");
  let id: Buffer;
  let n: Buffer;
  try {
    id = b64url(networkId);
    n = b64url(nonce);
  } catch (e) {
    throw new ConfirmKeyError(`not base64url: ${(e as Error).message}`);
  }
  if (id.length !== 16) throw new ConfirmKeyError("a network id is 16 bytes");
  if (n.length === 0) throw new ConfirmKeyError("the nonce is empty");
  return Buffer.concat([Buffer.from(DOMAIN[kind], "utf8"), Buffer.from([0]), id, contentHash, n]);
}

/** The ES256 signature (r‖s, 64 bytes, base64url) of a confirmation or rejection. */
export function signConfirmation(
  privateKey: KeyObject,
  kind: ConfirmKind,
  networkId: string,
  contentHash: Buffer,
  nonce: string,
): string {
  const preimage = confirmationPreimage(kind, networkId, contentHash, nonce);
  return sign("sha256", preimage, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString(
    "base64url",
  );
}

/** The public key of a file, for checking a signature (tests, the hub's side). */
export function publicKeyOf(jwk: PublicJwk): KeyObject {
  return createPublicKey({ key: { ...jwk }, format: "jwk" });
}
