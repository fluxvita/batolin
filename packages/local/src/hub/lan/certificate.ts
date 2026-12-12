// The LAN hub's certificate (5.11, decision records 0024 and 0026): self-signed, P-256, made the
// first time the hub starts, its private key only in the hub's data directory. Devices pin it:
// they trust this one certificate (TLS `ca`) and compare its fingerprint, the SHA-256 of its DER;
// no certificate authority, no host name. So the certificate carries only what TLS needs: a
// version 3 certificate whose issuer and subject are the same name, valid from 2000 to the end of
// 9999 whatever the clocks say (it is never renewed: a new certificate comes with a hand-over or
// a restore, a new epoch, 5.11), with basicConstraints CA:FALSE and keyUsage digitalSignature
// (an ECDSA key signing the handshake).
//
// Written by hand in DER, with no dependency (decision 0014): node:crypto makes keys and
// signatures but not certificates.
//
// The self-signature is not what makes the hub trusted: OpenSSL does not check a trust anchor's
// own signature, and a device trusts this one certificate because it pinned it. The identity is
// the fingerprint (5.11: checked against the pairing code or the comparison code, then pinned).

import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  X509Certificate,
} from "node:crypto";

/**
 * The certificate's validity, the same for every hub: from 2000-01-01T00:00:00Z to
 * 9999-12-31T23:59:59Z (RFC 5280 4.1.2.5: no well-defined expiration). TLS still checks a pinned
 * certificate's dates; fixed ones keep a device whose clock is behind or ahead of the hub's from
 * refusing it, and it is never renewed (5.11 with 0026).
 */
export const NOT_BEFORE = new Date("2000-01-01T00:00:00Z");
export const NOT_AFTER = new Date("9999-12-31T23:59:59Z");

// --- DER (X.690), only what a certificate needs -------------------------------------------------

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, value: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), length(value.length), value]);
}

const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const octets = (value: Buffer) => tlv(0x04, value);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
/** A context-specific, constructed, explicit tag ([n]). */
const explicit = (n: number, value: Buffer) => tlv(0xa0 | n, value);
const TRUE = Buffer.from([0x01, 0x01, 0xff]);

/** A BIT STRING with no unused bits but the given count in the last byte. */
function bits(value: Buffer, unused = 0): Buffer {
  return tlv(0x03, Buffer.concat([Buffer.from([unused]), value]));
}

/** A non-negative INTEGER from big-endian bytes (a leading 0x00 when the top bit is set). */
function integer(bytes: Buffer): Buffer {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  const trimmed = bytes.subarray(start);
  const value =
    ((trimmed[0] as number) & 0x80) !== 0 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed;
  return tlv(0x02, value);
}

function oid(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const out: number[] = [40 * (parts[0] as number) + (parts[1] as number)];
  for (const p of parts.slice(2)) {
    const chunk: number[] = [p & 0x7f];
    for (let v = Math.floor(p / 128); v > 0; v = Math.floor(v / 128))
      chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

/** UTCTime before 2050, GeneralizedTime from then on (RFC 5280 4.1.2.5), whole seconds, UTC. */
function time(d: Date): Buffer {
  const iso = d.toISOString(); // YYYY-MM-DDTHH:MM:SS.sssZ
  const digits = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return d.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(digits.slice(2)))
    : tlv(0x18, Buffer.from(digits));
}

const ECDSA_WITH_SHA256 = "1.2.840.10045.4.3.2";
const COMMON_NAME = "2.5.4.3";
const BASIC_CONSTRAINTS = "2.5.29.19";
const KEY_USAGE = "2.5.29.15";

// --- the certificate ----------------------------------------------------------------------------

export interface HubCertificate {
  /** The certificate, DER. */
  der: Buffer;
  /** The private key, PKCS #8 PEM: only ever in the hub's data directory. */
  keyPem: string;
  /** SHA-256 of the DER, base64url (43 characters), as the device identifiers are written. */
  fingerprint: string;
}

/** The certificate's fingerprint: SHA-256 of its DER, base64url. */
export function fingerprintOf(der: Buffer): string {
  return createHash("sha256").update(der).digest("base64url");
}

/** The certificate as PEM (TLS options take it so). */
export function pemOf(der: Buffer): string {
  const b64 = der.toString("base64").replace(/.{64}/g, "$&\n").replace(/\n$/, "");
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

/**
 * A new self-signed certificate for a hub, named `batolin hub <name>` (its network's identifier,
 * so that two hubs' certificates are told apart when looked at), valid from NOT_BEFORE to
 * NOT_AFTER.
 */
export function makeCertificate(name: string): HubCertificate {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    ...certify(name, privateKey, publicKey),
    keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

/** The certificate for a key pair (tests: a fixed key). */
export function certify(
  name: string,
  privateKey: KeyObject,
  publicKey: KeyObject,
): { der: Buffer; fingerprint: string } {
  const algorithm = seq(oid(ECDSA_WITH_SHA256));
  const dn = seq(set(seq(oid(COMMON_NAME), utf8(`batolin hub ${name}`))));
  const extensions = explicit(
    3,
    seq(
      seq(oid(BASIC_CONSTRAINTS), TRUE, octets(seq())),
      // digitalSignature: bit 0 of a one-byte BIT STRING, the other seven unused.
      seq(oid(KEY_USAGE), TRUE, octets(bits(Buffer.from([0x80]), 7))),
    ),
  );
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(randomBytes(16)),
    algorithm,
    dn,
    seq(time(NOT_BEFORE), time(NOT_AFTER)),
    dn,
    publicKey.export({ type: "spki", format: "der" }),
    extensions,
  );
  const signature = sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" });
  const der = seq(tbs, algorithm, bits(signature));
  return { der, fingerprint: fingerprintOf(der) };
}

/** The private key from its PEM (the hub reading its data directory). */
export function keyFromPem(pem: string): KeyObject {
  return createPrivateKey(pem);
}

/**
 * Why `der` is not a hub's certificate as this hub makes them, or null: it parses (X.509), its
 * key is P-256, it is no CA, issued to itself (its subject is its issuer), and valid from
 * NOT_BEFORE to NOT_AFTER. What a device checks of a certificate it is to pin from a hub.moved
 * (5.11), and an old hub of the one a hand-over's target gives.
 */
export function certificateProblem(der: Buffer): string | null {
  let x: X509Certificate;
  try {
    x = new X509Certificate(der);
  } catch {
    return "not a certificate";
  }
  if (x.publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") return "not a P-256 key";
  if (x.ca) return "a CA certificate";
  if (x.subject !== x.issuer) return "not issued to itself";
  if (new Date(x.validFrom).getTime() !== NOT_BEFORE.getTime()) return "not valid from 2000";
  if (new Date(x.validTo).getTime() !== NOT_AFTER.getTime()) return "not valid to 9999";
  return null;
}
