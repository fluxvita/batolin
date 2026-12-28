// A LAN hub's `hub.moved` (5.11 "移交中枢", decision 0026): signed by the old hub with its
// certificate's private key, it tells each device where the network went and which certificate
// to pin there. Its content is `{v, network_id, epoch, address, fingerprint, certificate, at,
// exp}` in its RFC 8785 (JCS) form; `certificate` the new hub's certificate DER in base64url,
// `fingerprint` its SHA-256, `epoch` the old one plus one, `at` and `exp` Unix seconds (`exp` 7
// days after `at`). The signature is ES256 over the preimage
//
//   "batolin-hub-moved-v1" (UTF-8) || 0x00 || the content's JCS bytes
//
// hashed once inside the signature (not hashed first), as the 64 bytes r||s in base64url. It
// travels as `{content, signature}` (5.10 hub.moved), `content` the very JCS bytes signed in
// base64url: a device checks the signature over them first, then parses them, and takes them
// only in their JCS form.
//
// The key is the TLS certificate's: the same private key also signs the hub's TLS handshakes,
// TLS 1.3 only (the hub takes no other version), in CertificateVerify, whose signed content
// begins with 64 bytes of 0x20 and the context string "TLS 1.3, server CertificateVerify" (RFC
// 8446 4.4.3). Ours begins with "batolin-hub-moved-v1" and a 0x00: neither can be read as the
// other, so a handshake signature is never a hub.moved and a hub.moved never a handshake's.

import { createHash, createPrivateKey, sign, verify, X509Certificate } from "node:crypto";
import { BlockList } from "node:net";
import { canonicalize } from "../proposals/jcs.ts";
import { certificateProblem } from "./certificate.ts";

/** The domain of a hub.moved signature (5.11). */
export const MOVED_DOMAIN = "batolin-hub-moved-v1";

/** How long a hub.moved holds (5.11: initial value 7 days), in seconds. */
export const MOVED_S = 7 * 24 * 3600;

/** The most a device takes a hub.moved's `at` ahead of its own clock, in seconds. */
export const MOVED_AHEAD_S = 10 * 60;

/** The longest a hub.moved a device takes may hold (`exp` - `at`), in seconds. */
export const MOVED_LONGEST_S = 30 * 24 * 3600;

/**
 * Addresses no other device reaches a new hub at: unspecified, loopback, multicast, broadcast,
 * link-local (IPv4-mapped IPv6 ones as their IPv4).
 */
const NOT_A_HUB = (() => {
  const b = new BlockList();
  b.addSubnet("0.0.0.0", 8, "ipv4");
  b.addSubnet("127.0.0.0", 8, "ipv4");
  b.addSubnet("169.254.0.0", 16, "ipv4");
  b.addSubnet("224.0.0.0", 4, "ipv4");
  b.addAddress("255.255.255.255", "ipv4");
  b.addAddress("::", "ipv6");
  b.addAddress("::1", "ipv6");
  b.addSubnet("fe80::", 10, "ipv6");
  b.addSubnet("ff00::", 8, "ipv6");
  return b;
})();

export interface MovedContent {
  v: 1;
  network_id: string;
  epoch: number;
  /** https://<IP>[:<port>] */
  address: string;
  fingerprint: string;
  certificate: string;
  at: number;
  exp: number;
}

/**
 * A hub.moved as it travels (5.10): `content` the JCS bytes signed, `signature` r||s, both in
 * base64url.
 */
export interface Moved {
  content: string;
  signature: string;
}

/** The bytes signed: the domain, 0x00, the content's JCS bytes. */
export function movedPreimage(content: Buffer): Buffer {
  return Buffer.concat([Buffer.from(MOVED_DOMAIN, "utf8"), Buffer.from([0]), content]);
}

/** Signs `content` with the old hub's certificate key (PKCS#8 PEM). */
export function signMoved(keyPem: string, content: MovedContent): Moved {
  const bytes = Buffer.from(canonicalize(content as unknown as Record<string, unknown>), "utf8");
  const signature = sign("sha256", movedPreimage(bytes), {
    key: createPrivateKey(keyPem),
    dsaEncoding: "ieee-p1363",
  });
  return { content: bytes.toString("base64url"), signature: signature.toString("base64url") };
}

/** `text` decoded as base64url without padding, only in its one written form; or null. */
function b64urlBytes(text: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const bytes = Buffer.from(text, "base64url");
  return bytes.toString("base64url") === text ? bytes : null;
}

/**
 * Why `address` is not a new hub's address to hand over to or follow, or null (movedAddressProblem
 * by default). Another is given only where the hub or the local process is made in-process
 * (tests on one machine, whose hubs are on loopback); no command line or file reaches it.
 */
export type AddressCheck = (address: unknown) => string | null;

/** A hub.moved's address: https://<IPv4>[:<port>] or https://[<IPv6>][:<port>], nothing more. */
export function movedAddressProblem(address: unknown): string | null {
  if (typeof address !== "string") return "the address is not a string";
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return "the address is not a URL";
  }
  if (url.protocol !== "https:") return "the address is not https";
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return "the address has more than a host and a port";
  }
  if (url.pathname !== "/" || address.endsWith("/")) return "the address has a path";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const v4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
  const v6 = url.hostname.startsWith("[");
  if (!v4 && !v6) return "the address is not an IP address";
  if (url.origin !== address) return "the address is not written in its normal form";
  if (NOT_A_HUB.check(host, v4 ? "ipv4" : "ipv6")) {
    return "the address is not one other devices reach (unspecified, loopback, multicast, broadcast or link-local)";
  }
  return null;
}

/**
 * A hub.moved's content checked as a device checks it before following it (5.11), against what
 * it has pinned: the signature by the pinned certificate's key; the network its own; the epoch
 * above the one it recorded; not expired at `now` (Unix seconds); the certificate one a hub
 * makes, its fingerprint its SHA-256; the address an IP's. The content, or why not.
 */
export function checkMoved(
  moved: unknown,
  pinned: { certificate: Buffer; network_id: string; epoch: number },
  now: number,
  addressCheck: AddressCheck = movedAddressProblem,
): MovedContent | string {
  const m = moved as Partial<Moved> | null;
  if (typeof m?.content !== "string" || typeof m.signature !== "string") {
    return "not a hub.moved ({content, signature})";
  }
  const signature = b64urlBytes(m.signature);
  if (signature === null || signature.length !== 64) {
    return "the signature is not 64 bytes in base64url";
  }
  const bytes = b64urlBytes(m.content);
  if (bytes === null) return "the content is not base64url";
  // The signature first, over the bytes as they came; only then are they read.
  let ok = false;
  try {
    const key = new X509Certificate(pinned.certificate).publicKey;
    ok = verify("sha256", movedPreimage(bytes), { key, dsaEncoding: "ieee-p1363" }, signature);
  } catch {
    ok = false;
  }
  if (!ok) return "the signature is not the pinned hub's";
  let c: MovedContent;
  try {
    c = JSON.parse(bytes.toString("utf8")) as MovedContent;
  } catch {
    return "the content is not JSON";
  }
  if (c === null || typeof c !== "object" || Array.isArray(c))
    return "the content is not an object";
  // One spelling only (as a network id's, a JWK's): the bytes signed are the content's JCS form.
  if (!Buffer.from(canonicalize(c as unknown as Record<string, unknown>), "utf8").equals(bytes)) {
    return "the content is not in its JCS form";
  }
  const keys = ["address", "at", "certificate", "epoch", "exp", "fingerprint", "network_id", "v"];
  if (Object.keys(c).sort().join(",") !== keys.join(",") || c.v !== 1) {
    return "the content's members are not hub.moved's";
  }
  if (c.network_id !== pinned.network_id) return "another network's";
  if (!Number.isSafeInteger(c.epoch) || c.epoch <= pinned.epoch) return "not a later epoch";
  if (!Number.isSafeInteger(c.at) || !Number.isSafeInteger(c.exp) || c.exp <= c.at) {
    return "its times are not Unix seconds, exp after at";
  }
  if (now >= c.exp) return "expired";
  if (c.at > now + MOVED_AHEAD_S) return "its at is ahead of this device's clock";
  if (c.exp - c.at > MOVED_LONGEST_S) return "it holds longer than 30 days";
  const address = addressCheck(c.address);
  if (address !== null) return address;
  if (typeof c.certificate !== "string" || !/^[A-Za-z0-9_-]+$/.test(c.certificate)) {
    return "the certificate is not base64url";
  }
  const der = Buffer.from(c.certificate, "base64url");
  if (der.toString("base64url") !== c.certificate) return "the certificate is not base64url";
  const problem = certificateProblem(der);
  if (problem !== null) return `the certificate: ${problem}`;
  if (createHash("sha256").update(der).digest("base64url") !== c.fingerprint) {
    return "the fingerprint is not the certificate's";
  }
  return c;
}

/**
 * What a GET /lan/moved shown by another hub says, when the key of `pinned` signed it (decision
 * 0052): a hub made from this one, or from its backup, whoever did it. Its time does not matter:
 * an expired one was signed all the same. Null for anything else.
 */
export function madeFrom(
  shown: unknown,
  pinned: { certificate: Buffer; network_id: string; epoch: number },
  addressCheck: AddressCheck = movedAddressProblem,
): MovedContent | null {
  const at = (() => {
    try {
      const content = (shown as Partial<Moved> | null)?.content ?? "";
      return (JSON.parse(Buffer.from(content, "base64url").toString()) as { at?: unknown }).at;
    } catch {
      return null;
    }
  })();
  if (typeof at !== "number") return null;
  const c = checkAnyMoved(shown, pinned, at, addressCheck);
  return typeof c === "string" ? null : c;
}

/** The most signatures of a GET /lan/moved's `also` a device tries. */
const ALSO_MOST = 8;

/**
 * A GET /lan/moved checked (5.11 "地址变了"): its own hub.moved, or the first of its `also` (the
 * same content signed by an earlier certificate) that holds, each by all of checkMoved's rules.
 */
export function checkAnyMoved(
  shown: unknown,
  pinned: { certificate: Buffer; network_id: string; epoch: number },
  now: number,
  addressCheck: AddressCheck = movedAddressProblem,
): MovedContent | string {
  const own = checkMoved(shown, pinned, now, addressCheck);
  if (typeof own !== "string") return own;
  const also = (shown as { also?: unknown } | null)?.also;
  for (const m of Array.isArray(also) ? also.slice(0, ALSO_MOST) : []) {
    const c = checkMoved(m, pinned, now, addressCheck);
    if (typeof c !== "string") return c;
  }
  return own;
}
