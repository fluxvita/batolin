// The device key (5.1): the key pair a device is known by once it joins, a P-256 key (ES256 in
// JWS). Its private part is kept in the data directory as a JWK, `device-key.json`, mode 0600,
// opened as 4.2 says (files.ts). It is made the first time it is needed and replaced only by
// `batolin device reset-key` (5.10): a new key is a new device. A file that is not as it should
// be (its mode, its links, its contents) is refused, not made again; `batolin doctor` reports it.
//
// Kept in clear: within one operating system user that is a guardrail, not a boundary (8.1,
// premise 1); anything running as the user can read it.

import { createHash, createPrivateKey, generateKeyPairSync, type JsonWebKey } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { openOwnFile, replaceOwnFile } from "./files.ts";
import { UnsafeHomeError } from "./home.ts";

/** The device key's file in the data directory. */
export const DEVICE_KEY_FILE = "device-key.json";

const { O_CREAT, O_EXCL, O_RDONLY, O_WRONLY } = constants;

/** The private key as kept (a P-256 JWK with its private part). */
export interface DeviceJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
  d: string;
}

/** A usable device key: the key, and its public key's thumbprint (RFC 7638). */
export interface DeviceKey {
  jwk: DeviceJwk;
  thumbprint: string;
}

/** What the data directory holds: a usable key, none yet, or a file that is refused. */
export type DeviceKeyState =
  | { kind: "present"; key: DeviceKey }
  | { kind: "absent" }
  | { kind: "unusable"; reason: string };

/** The device key's file is refused: it is not made again (that would be another device). */
export class DeviceKeyError extends UnsafeHomeError {}

/**
 * The JWK thumbprint of a P-256 public key (RFC 7638): SHA-256 over the members crv, kty, x, y,
 * in that (lexicographic) order, with no whitespace; base64url without padding.
 */
export function thumbprint(key: Pick<DeviceJwk, "crv" | "kty" | "x" | "y">): string {
  const canonical = JSON.stringify({ crv: key.crv, kty: key.kty, x: key.x, y: key.y });
  return createHash("sha256").update(canonical).digest("base64url");
}

/** The device key in the checked data directory `home`, as it is: present, absent or refused. */
export function readDeviceKey(home: string): DeviceKeyState {
  const path = join(home, DEVICE_KEY_FILE);
  let fd: number;
  try {
    fd = openOwnFile(path, O_RDONLY);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "unusable", reason: (err as Error).message };
  }
  let text: string;
  try {
    const mode = fstatSync(fd).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      return {
        kind: "unusable",
        reason: `${path} has mode ${mode.toString(8)}; expected 600 (it holds a private key)`,
      };
    }
    text = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const jwk = parseJwk(text);
  if (typeof jwk === "string") return { kind: "unusable", reason: `${path}: ${jwk}` };
  return { kind: "present", key: { jwk, thumbprint: thumbprint(jwk) } };
}

/**
 * The device key in the checked data directory `home`, made if there is none yet. Never
 * replaces a key: if another process made one meanwhile, that one is used. Throws
 * DeviceKeyError if the file is there and refused.
 */
export function deviceKey(home: string): DeviceKey {
  const state = readDeviceKey(home);
  if (state.kind === "present") return state.key;
  if (state.kind === "unusable") throw new DeviceKeyError(state.reason);
  createOnce(home, DEVICE_KEY_FILE, `${JSON.stringify(newJwk())}\n`);
  const after = readDeviceKey(home);
  if (after.kind !== "present") {
    throw new DeviceKeyError(
      after.kind === "unusable" ? after.reason : `${DEVICE_KEY_FILE} was not written`,
    );
  }
  return after.key;
}

/**
 * Replaces the device key in the checked data directory `home` with a new one, whatever was
 * there (a key, a refused file, nothing): `batolin device reset-key` (5.10), once the old device
 * is revoked or was never joined. Atomic (replaceOwnFile): a reader sees the old key or the new,
 * never a mix. Returns the new key, read back.
 */
export function replaceDeviceKey(home: string): DeviceKey {
  const jwk = newJwk();
  replaceOwnFile(home, DEVICE_KEY_FILE, `${JSON.stringify(jwk)}\n`);
  const after = readDeviceKey(home);
  if (after.kind !== "present" || after.key.jwk.d !== jwk.d) {
    throw new DeviceKeyError(
      after.kind === "unusable" ? after.reason : `${DEVICE_KEY_FILE} does not hold the new key`,
    );
  }
  return after.key;
}

/** A new P-256 private key, as kept. */
function newJwk(): DeviceJwk {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const made = privateKey.export({ format: "jwk" }) as JsonWebKey;
  return { kty: "EC", crv: "P-256", x: made.x as string, y: made.y as string, d: made.d as string };
}

/**
 * Writes `dir/name` holding `data` if it does not exist yet: into a temporary file of our own,
 * flushed, then linked to `name` (a link fails if `name` exists, so nothing is ever replaced and
 * no reader sees it half written), then the temporary name removed.
 */
function createOnce(dir: string, name: string, data: string): void {
  const tmp = join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
  const fd = openOwnFile(tmp, O_WRONLY | O_CREAT | O_EXCL, 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(tmp, join(dir, name));
  } catch (err) {
    // Made by another process meanwhile: that one is the device's.
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  } finally {
    unlinkSync(tmp);
  }
}

/** A P-256 private JWK from the file's text, or why it is refused. */
function parseJwk(text: string): DeviceJwk | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "not valid JSON";
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return "not a JSON object";
  }
  const o = value as Record<string, unknown>;
  if (o["kty"] !== "EC" || o["crv"] !== "P-256") return "not a P-256 key (kty EC, crv P-256)";
  for (const k of ["x", "y", "d"] as const) {
    if (typeof o[k] !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(o[k] as string)) {
      return `${k} is not a P-256 coordinate in base64url`;
    }
  }
  const jwk: DeviceJwk = {
    kty: "EC",
    crv: "P-256",
    x: o["x"] as string,
    y: o["y"] as string,
    d: o["d"] as string,
  };
  // A key node:crypto takes: it also refuses x and y that are not the public key of d.
  try {
    createPrivateKey({ key: { ...jwk } as JsonWebKey, format: "jwk" });
  } catch {
    return "not a usable P-256 private key (x and y must be the public key of d)";
  }
  return jwk;
}
