// The check code a device joining a LAN hub shows, and the hub with it (5.11 "设备加入"; test
// vectors in docs/zh-CN/research/lan-hub-test-vectors.md): SHA-256 of the domain's UTF-8, 0x00,
// the device's thumbprint, the confirm key's thumbprint, the hub certificate's fingerprint, n_d
// and n_h, each its 32 raw bytes; its first 50 bits in Crockford base32, as two groups of 5. One
// copy, for the command line that joins and the hub that answers: the two cannot drift apart.

import { createHash } from "node:crypto";
import { b64url } from "../jws.ts";

const DOMAIN = "batolin-lan-pair-v1";
const DEVICE_DOMAIN = "batolin-lan-device-v1";

/** Crockford's base32 (as 5.10's check code). */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A check code that cannot be made: an input not of its form. */
export class CheckCodeError extends Error {}

/** What goes into a join's check code, each 32 bytes in base64url (decoded strictly). */
export interface JoinCheckInputs {
  /** The device key's JWK thumbprint (its device id). */
  device: string;
  /** The confirm key's JWK thumbprint. */
  confirmKey: string;
  /** The hub certificate's DER SHA-256 (cloud.json's `fingerprint`). */
  certificate: string;
  /** The device's random value, revealed after the hub's. */
  nD: string;
  /** The hub's random value. */
  nH: string;
}

function bytes32(name: string, value: string): Buffer {
  let b: Buffer;
  try {
    b = b64url(value);
  } catch (e) {
    throw new CheckCodeError(`${name} is not base64url: ${(e as Error).message}`);
  }
  if (b.length !== 32) throw new CheckCodeError(`${name} is 32 bytes`);
  return b;
}

/** The SHA-256 the check code is the start of. Throws CheckCodeError. */
export function joinCheckDigest(i: JoinCheckInputs): Buffer {
  return createHash("sha256")
    .update(
      Buffer.concat([
        Buffer.from(DOMAIN, "utf8"),
        Buffer.from([0]),
        bytes32("the device thumbprint", i.device),
        bytes32("the confirm key thumbprint", i.confirmKey),
        bytes32("the certificate fingerprint", i.certificate),
        bytes32("n_d", i.nD),
        bytes32("n_h", i.nH),
      ]),
    )
    .digest();
}

/** The first 50 bits of `digest`, from the first byte's highest bit, as XXXXX-XXXXX. */
export function crockford50(digest: Buffer): string {
  let out = "";
  for (let i = 0; i < 10; i++) {
    let v = 0;
    for (let k = 0; k < 5; k++) {
      const bit = i * 5 + k;
      v = (v << 1) | (((digest[bit >> 3] as number) >> (7 - (bit & 7))) & 1);
    }
    out += CROCKFORD[v];
  }
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

/**
 * The check code of a device that is in (5.11, decision 0053): the same at any time, on the device
 * and on another, from what each has: the device's key, its confirm key and the hub's certificate.
 * For telling whose device it is; a join's own code, with both sides' random values, is what keeps
 * a hub in the middle out. Throws CheckCodeError.
 */
export function deviceCheckCode(i: Omit<JoinCheckInputs, "nD" | "nH">): string {
  return crockford50(
    createHash("sha256")
      .update(
        Buffer.concat([
          Buffer.from(DEVICE_DOMAIN, "utf8"),
          Buffer.from([0]),
          bytes32("the device thumbprint", i.device),
          bytes32("the confirm key thumbprint", i.confirmKey),
          bytes32("the certificate fingerprint", i.certificate),
        ]),
      )
      .digest(),
  );
}

/** The check code of a join (5.11). Throws CheckCodeError. */
export function joinCheckCode(i: JoinCheckInputs): string {
  return crockford50(joinCheckDigest(i));
}
