// Compact JWS signed with the device key (5.10): ES256 over P-256, the signature as the raw
// r ‖ s pair JWS uses (RFC 7518 3.4), not DER. Only signing: the device verifies nothing it gets
// from the cloud this way.

import { createPrivateKey, randomBytes, sign } from "node:crypto";
import type { DeviceJwk } from "../device-key.ts";

/** A P-256 public JWK: the device key without its private part. */
export interface PublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

/** The public part of the device key, members in the canonical order. */
export function publicJwk(jwk: DeviceJwk): PublicJwk {
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
}

/** A fresh jti: 16 random bytes in base64url (22 characters; the cloud takes 16 to 256). */
export function newJti(): string {
  return randomBytes(16).toString("base64url");
}

/** `header` and `payload` signed with `jwk` as a compact JWS; `alg` is set to ES256 here. */
export function signEs256(
  header: Record<string, unknown>,
  payload: Record<string, unknown>,
  jwk: DeviceJwk,
): string {
  const input = `${part({ ...header, alg: "ES256" })}.${part(payload)}`;
  const key = createPrivateKey({ key: { ...jwk }, format: "jwk" });
  const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
  return `${input}.${signature.toString("base64url")}`;
}

function part(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
