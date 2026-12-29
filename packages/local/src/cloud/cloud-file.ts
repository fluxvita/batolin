// `<data directory>/cloud.json` (4.15 "云端登记"): which cloud this device joined,
// `{"version": 1, "origin": …, "device_id": …, "device_name": …, "mode": …}` (`mode` `cloud`, the
// public deployment, or `lan`, a LAN hub, 5.11; absent: `cloud`). A LAN hub's also has the pinned
// certificate (`certificate`, its DER in base64url) and its fingerprint (`fingerprint`, the DER's
// SHA-256 in base64url, which must be the certificate's), `network_id` and `epoch`; a public
// deployment's has none of them. `batolin device join`
// writes it once it has a token; the local process reads it, and connects once it is there.
// Only the owner may read or write it, it is opened as 4.2 says, and written to a temporary
// file then renamed. A session can change files in the data directory too: a guardrail (8.1,
// premise 1). No token is kept here or anywhere on disk.

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { openOwnFile, replaceOwnFile } from "../files.ts";
import { isNetworkId } from "../hub/lan/network-id.ts";
import { CloudAddressError, cloudAddress } from "./address.ts";

export const CLOUD_FILE = "cloud.json";
/** 5.10: a device name is at most 64 bytes. */
export const MAX_DEVICE_NAME_BYTES = 64;

const { O_RDONLY } = constants;

export interface CloudFile {
  /** The cloud's origin, in its normal form. */
  origin: string;
  /** The device id the cloud knows this device by (its key's thumbprint). */
  device_id: string;
  device_name: string;
  /** `cloud` (the public deployment) or `lan` (a LAN hub, 5.11); absent in the file: `cloud`. */
  mode?: "cloud" | "lan";
  /** A LAN hub's (and only there): the pinned certificate's DER SHA-256, base64url. */
  fingerprint?: string;
  /** A LAN hub's: the pinned certificate, its DER in base64url (no padding). */
  certificate?: string;
  /** A LAN hub's: its network's identifier, 128 bits in base64url. */
  network_id?: string;
  /** A LAN hub's: its epoch, from 1. */
  epoch?: number;
  /**
   * `none`: this device was let in without a confirm key (5.11 "一段话加入") and its person has set
   * none yet. It decides only which words are said, "not set yet" or "lost": nothing is allowed or
   * refused by it.
   */
  confirm_key?: "none";
}

/** The LAN hub's keys, all of them there in `lan` mode and none in `cloud` mode. */
const LAN_KEYS = ["fingerprint", "certificate", "network_id", "epoch"] as const;

/** A certificate's DER and the fingerprint written for it, as 4.15 writes them. */
export function certificateFingerprint(der: Buffer): string {
  return createHash("sha256").update(der).digest("base64url");
}

export type CloudFileState =
  | { kind: "present"; file: CloudFile }
  | { kind: "absent" }
  | { kind: "unusable"; reason: string };

/** cloud.json in the checked data directory `home`, as it is. */
export function readCloudFile(home: string): CloudFileState {
  const path = join(home, CLOUD_FILE);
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
      return { kind: "unusable", reason: `${path} has mode ${mode.toString(8)}; expected 600` };
    }
    text = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
  const file = parseCloudFile(text);
  if (typeof file === "string") return { kind: "unusable", reason: `${path}: ${file}` };
  return { kind: "present", file };
}

/** cloud.json's contents from its text, or why they are refused (strictly, as 4.15 is). */
export function parseCloudFile(text: string): CloudFile | string {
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
  const keys = [
    "version",
    "origin",
    "device_id",
    "device_name",
    "mode",
    "confirm_key",
    ...LAN_KEYS,
  ];
  const unknown = Object.keys(o).find((k) => !keys.includes(k));
  if (unknown !== undefined) return `unknown key ${JSON.stringify(unknown)}`;
  if (o["version"] !== 1) return "version must be 1";
  if (typeof o["origin"] !== "string") return "origin must be a string";
  let origin: string;
  try {
    origin = cloudAddress(o["origin"]).origin;
  } catch (err) {
    if (err instanceof CloudAddressError) return `origin: ${err.message}`;
    throw err;
  }
  const id = o["device_id"];
  // A JWK thumbprint (RFC 7638, SHA-256): 43 base64url characters.
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(id)) {
    return "device_id must be a key thumbprint (43 base64url characters)";
  }
  const name = o["device_name"];
  if (typeof name !== "string" || name === "" || Buffer.byteLength(name) > MAX_DEVICE_NAME_BYTES) {
    return `device_name must be a string of 1 to ${MAX_DEVICE_NAME_BYTES} bytes`;
  }
  const mode = o["mode"] ?? "cloud";
  if (mode !== "cloud" && mode !== "lan") return "mode must be cloud or lan";
  const base = { origin, device_id: id, device_name: name };
  if (mode === "cloud") {
    const lanKey = LAN_KEYS.find((k) => k in o);
    if (lanKey !== undefined) return `${lanKey} is only for mode lan`;
    if ("confirm_key" in o) return "confirm_key is only for mode lan";
    return base;
  }
  const missing = LAN_KEYS.find((k) => !(k in o));
  if (missing !== undefined) return `mode lan needs ${missing}`;
  const { fingerprint, certificate, network_id: network, epoch } = o;
  if (typeof fingerprint !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(fingerprint)) {
    return "fingerprint must be a SHA-256 in base64url (43 characters)";
  }
  if (typeof certificate !== "string" || !/^[A-Za-z0-9_-]+$/.test(certificate)) {
    return "certificate must be base64url without padding";
  }
  const der = Buffer.from(certificate, "base64url");
  // Only the canonical spelling: the same bytes written back give the same text.
  if (der.length === 0 || der.toString("base64url") !== certificate) {
    return "certificate must be base64url without padding";
  }
  if (certificateFingerprint(der) !== fingerprint) {
    return "fingerprint is not the certificate's SHA-256";
  }
  if (!isNetworkId(network)) {
    return "network_id must be 128 bits in base64url (22 characters, its one spelling)";
  }
  if (typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 1) {
    return "epoch must be a whole number from 1";
  }
  if ("confirm_key" in o && o["confirm_key"] !== "none") return "confirm_key must be none";
  const none = "confirm_key" in o ? { confirm_key: "none" as const } : {};
  return { ...base, mode, fingerprint, certificate, network_id: network, epoch, ...none };
}

/**
 * Writes cloud.json in the checked data directory `home` as 4.15 says, through replaceOwnFile
 * like the data directory's other files (a temporary file of our own, flushed, read back,
 * renamed; nothing left behind if the rename fails). For `batolin device join`. Throws if
 * `file` is not a valid cloud.json.
 */
export function writeCloudFile(home: string, file: CloudFile): void {
  const text = `${JSON.stringify({ version: 1, ...file }, null, 2)}\n`;
  const problem = parseCloudFile(text);
  if (typeof problem === "string") throw new Error(`not a valid cloud.json: ${problem}`);
  replaceOwnFile(home, CLOUD_FILE, text);
}

/**
 * Removes cloud.json from the checked data directory `home`, if it is there: for `batolin device
 * reset-key` (4.15). The local process sees it gone and stops connecting. Whatever is at the name
 * (a link included) is removed, never followed.
 */
export function removeCloudFile(home: string): void {
  try {
    unlinkSync(join(home, CLOUD_FILE));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}
