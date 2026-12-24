// The LAN hub's own files in its data directory (5.11 "中枢进程"), beside its databases:
// hub.json (the network's identifier, its epoch, the port and the address it listens on, with
// the interface, network and gateway chosen), cert.pem and key.pem (the certificate, the private
// key). Only the owner may read or write them (4.2): written to a
// temporary file then renamed, read as the owner's.

import { X509Certificate } from "node:crypto";
import { join } from "node:path";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { listenProblem } from "./addresses.ts";
import { fingerprintOf, makeCertificate, pemOf } from "./certificate.ts";
import { isNetworkId } from "./network-id.ts";

export const HUB_FILE = "hub.json";
export const CERT_FILE = "cert.pem";
export const KEY_FILE = "key.pem";
/** A new certificate made, and not yet all in place (rekey.ts). */
export const REKEY_FILE = "rekey.json";

/** rekey.json: the hub's next certificate, for the proposal that asked for it. */
export interface Rekeyed {
  v: 1;
  proposal_id: string;
  /** Confirmed, the files being replaced: the hub is this one already. */
  applying: boolean;
  epoch: number;
  fingerprint: string;
  /** The certificate's DER, base64url. */
  certificate: string;
  /** Its private key, PEM. */
  key: string;
  moved: { content: string; signature: string };
}

/** rekey.json in `dir`; null when none, or not of its form. */
export function readRekeyed(dir: string): Rekeyed | null {
  try {
    const r = JSON.parse(readOwnFile(join(dir, REKEY_FILE)) ?? "null") as Rekeyed | null;
    return r?.v === 1 &&
      typeof r.proposal_id === "string" &&
      Number.isSafeInteger(r.epoch) &&
      typeof r.key === "string" &&
      typeof r.moved?.content === "string" &&
      fingerprintOf(Buffer.from(r.certificate, "base64url")) === r.fingerprint
      ? r
      : null;
  } catch {
    return null;
  }
}

export function writeRekeyed(dir: string, r: Rekeyed): void {
  replaceOwnFile(dir, REKEY_FILE, `${JSON.stringify(r)}\n`);
}

/** Where the hub listens: an address chosen (or written with --listen), and its network. */
export interface Listen {
  /** The LAN address, or null while it listens on 127.0.0.1 only (5.11: an address gone). */
  address: string | null;
  /** Written with --listen: not followed when it changes (5.11). */
  explicit: boolean;
  interface: string | null;
  /** CIDR, e.g. 192.168.1.0/24. */
  network: string | null;
  gateway: string | null;
  /**
   * The LAN address it stopped listening on (gone from this machine, or from its network), while
   * it listens on 127.0.0.1 only: what doctor reports (5.11). Never there for a hub on loopback
   * from the start (--listen 127.0.0.1, or no LAN then); gone once it listens on a LAN again.
   */
  lost?: string;
}

export interface HubFile {
  version: 1;
  /** 128 random bits, base64url (5.11). */
  network_id: string;
  /** From 1, never down (5.11). */
  epoch: number;
  port: number;
  listen: Listen;
  certificate: {
    /**
     * SHA-256 of the DER, base64url. It is never renewed: a new one comes with a hand-over, a
     * restore or a rekey, at a new epoch.
     */
    fingerprint: string;
  };
  created: string;
  /**
   * `hub start --allow-idle-sleep` (5.11 "睡眠"): no request not to sleep while idle. Written by
   * every `hub start` as that start says (the latest holds), followed when the hub is started
   * alongside the local process; absent (an earlier hub.json): false, the request made.
   */
  allow_idle_sleep?: boolean;
}

export interface Hub {
  file: HubFile;
  /** The certificate's DER. */
  der: Buffer;
  keyPem: string;
}

/** Thrown when the hub's files are missing, unreadable or do not agree. */
export class HubDataError extends Error {}

/**
 * Initializes the hub's files in `dir` (the hub's data directory, already checked): a new
 * certificate, network identifier and epoch 1. Refuses when hub.json is already there.
 */
export function initHub(
  dir: string,
  o: { networkId: string; port: number; listen: Listen; now?: Date },
): Hub {
  if (readOwnFile(join(dir, HUB_FILE)) !== null) {
    throw new HubDataError(`${join(dir, HUB_FILE)} is already there: the hub is initialized`);
  }
  if (!isNetworkId(o.networkId)) {
    throw new HubDataError(
      "a network id is 128 bits in base64url (22 characters, its one spelling)",
    );
  }
  const now = o.now ?? new Date();
  const cert = makeCertificate(o.networkId.slice(0, 8));
  const file: HubFile = {
    version: 1,
    network_id: o.networkId,
    epoch: 1,
    port: o.port,
    listen: o.listen,
    certificate: { fingerprint: cert.fingerprint },
    created: now.toISOString(),
  };
  // The key first, hub.json last: hub.json there means the rest is.
  replaceOwnFile(dir, KEY_FILE, cert.keyPem);
  replaceOwnFile(dir, CERT_FILE, pemOf(cert.der));
  replaceOwnFile(dir, HUB_FILE, `${JSON.stringify(file, null, 2)}\n`);
  return { file, der: cert.der, keyPem: cert.keyPem };
}

/**
 * Records `hub start --allow-idle-sleep` as this start says (5.11: the latest start's holds);
 * whether it changed.
 */
export function setAllowIdleSleep(dir: string, allow: boolean): boolean {
  const hub = readHub(dir);
  if (hub === null) throw new HubDataError(`${dir} has no hub`);
  if ((hub.file.allow_idle_sleep ?? false) === allow) return false;
  writeHubFile(dir, { ...hub.file, allow_idle_sleep: allow });
  return true;
}

/** Rewrites hub.json (the address followed, say); the certificate is never rewritten here. */
export function writeHubFile(dir: string, file: HubFile): void {
  replaceOwnFile(dir, HUB_FILE, `${JSON.stringify(file, null, 2)}\n`);
}

/** hub.json alone, checked; null when the hub is not initialized. */
export function readHubFile(dir: string): HubFile | null {
  const text = readOwnFile(join(dir, HUB_FILE));
  if (text === null) return null;
  const parsed = parseJson(text);
  if (!parsed.ok) {
    throw new HubDataError(`${join(dir, HUB_FILE)} is not JSON: ${parsed.error.message}`);
  }
  const file = parsed.value as unknown as HubFile;
  if (
    file?.version !== 1 ||
    typeof file.network_id !== "string" ||
    !Number.isSafeInteger(file.epoch) ||
    file.epoch < 1 ||
    !Number.isInteger(file.port) ||
    typeof file.certificate?.fingerprint !== "string" ||
    (file.allow_idle_sleep !== undefined && typeof file.allow_idle_sleep !== "boolean")
  ) {
    throw new HubDataError(`${join(dir, HUB_FILE)} is not a hub file this version reads`);
  }
  // Said on its own: a hand-edited or old hub.json, the hub refusing to start because of it.
  if (!isNetworkId(file.network_id)) {
    throw new HubDataError(
      `${join(dir, HUB_FILE)}: network_id ${JSON.stringify(file.network_id)} is not a network id (128 bits in base64url, 22 characters, its one spelling)`,
    );
  }
  const address = file.listen?.address;
  if (address !== null && (typeof address !== "string" || listenProblem(address) !== null)) {
    const why = typeof address === "string" ? listenProblem(address) : "not a string";
    throw new HubDataError(
      `${join(dir, HUB_FILE)}: listen.address ${JSON.stringify(address)}: ${why}`,
    );
  }
  const lost = file.listen?.lost;
  if (lost !== undefined && (typeof lost !== "string" || listenProblem(lost) !== null)) {
    throw new HubDataError(
      `${join(dir, HUB_FILE)}: listen.lost ${JSON.stringify(lost)}: not an address`,
    );
  }
  return file;
}

/** The hub's files, read and checked against each other; null when it is not initialized. */
export function readHub(dir: string): Hub | null {
  const file = readHubFile(dir);
  if (file === null) return null;
  // Its files being replaced (rekey.ts): some of each, and this says what they come to.
  const next = readRekeyed(dir);
  if (next?.applying === true) {
    return {
      file: { ...file, epoch: next.epoch, certificate: { fingerprint: next.fingerprint } },
      der: Buffer.from(next.certificate, "base64url"),
      keyPem: next.key,
    };
  }
  const certPem = readOwnFile(join(dir, CERT_FILE));
  const keyPem = readOwnFile(join(dir, KEY_FILE));
  if (certPem === null || keyPem === null) {
    throw new HubDataError(`the hub's certificate or key is missing from ${dir}`);
  }
  let der: Buffer;
  try {
    der = Buffer.from(new X509Certificate(certPem).raw);
  } catch (err) {
    throw new HubDataError(`${join(dir, CERT_FILE)}: ${(err as Error).message}`);
  }
  if (fingerprintOf(der) !== file.certificate.fingerprint) {
    throw new HubDataError(`${join(dir, CERT_FILE)} is not the certificate hub.json names`);
  }
  return { file, der, keyPem };
}
