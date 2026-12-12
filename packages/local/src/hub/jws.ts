// Compact JWS checked by hand with node:crypto (decision 0028): ES256 only, for the hub's DPoP
// proofs, renewal assertions and proposal submissions (5.10), and the JWK thumbprints that are
// device identifiers. No dependency: jose is kept as a development dependency, the tests'
// independent reference. What is checked, and why it is stricter than a general JWS library:
//
// - base64url decoded strictly: only A-Z a-z 0-9 - _, no padding, no white space, and the text
//   must be what the bytes encode back to (unused bits zero): one token has one spelling;
// - the header and the payload are JSON objects parsed strictly (a repeated member is refused);
// - `alg` exactly ES256; `typ` exactly the one expected (not in any case, not with an
//   `application/` prefix); `crit` refused; `kid`, `jku`, `x5u`, `x5c` refused (a key is never
//   looked up or fetched);
// - an embedded `jwk` only where one is expected (DPoP, proposals), and then exactly
//   {kty: EC, crv: P-256, x, y}: no private part, no other member, x and y each 32 bytes in their
//   canonical 43 characters (otherwise one private key could show many thumbprints, i.e. many
//   device identifiers: createPublicKey takes a coordinate whose unused bits are set);
// - the signature exactly 64 bytes, verified as r ‖ s (IEEE P1363), never as DER.
//
// The claims (exp, iat, aud, jti, …) are each caller's, as 5.10 says for its own kind of token;
// checkTimes is the common part.

import { createHash, createPublicKey, type KeyObject, verify } from "node:crypto";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";

/** A P-256 public key as a JWK: exactly these members. */
export interface PublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

/** Why a token was refused: its signature (or form), or its claims. */
export class JwsError extends Error {
  readonly part: "signature" | "claims";

  constructor(message: string, part: "signature" | "claims" = "signature") {
    super(message);
    this.part = part;
  }
}

const B64URL = /^[A-Za-z0-9_-]*$/;

/** base64url decoded strictly (RFC 7515 2, RFC 4648 5 without padding); throws JwsError. */
export function b64url(text: string): Buffer {
  if (!B64URL.test(text) || text.length % 4 === 1) {
    throw new JwsError("not base64url");
  }
  const bytes = Buffer.from(text, "base64url");
  // Unused bits must be zero: the text is the one spelling of these bytes.
  if (bytes.toString("base64url") !== text) throw new JwsError("not canonical base64url");
  return bytes;
}

function jsonObject(bytes: Buffer, what: string): Record<string, unknown> {
  const parsed = parseJson(bytes.toString("utf8"));
  if (!parsed.ok) throw new JwsError(`the ${what} is not strict JSON: ${parsed.error.message}`);
  const v = parsed.value;
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new JwsError(`the ${what} is not a JSON object`);
  }
  // Strict UTF-8 too: what was decoded is what was signed.
  if (!Buffer.from(bytes.toString("utf8"), "utf8").equals(bytes)) {
    throw new JwsError(`the ${what} is not UTF-8`);
  }
  return v as Record<string, unknown>;
}

/** A P-256 coordinate: 32 bytes in its canonical 43 characters. */
function coordinate(v: unknown, name: string): string {
  if (typeof v !== "string" || v.length !== 43) {
    throw new JwsError(`the key's ${name} is not 43 base64url characters`);
  }
  if (b64url(v).length !== 32) throw new JwsError(`the key's ${name} is not 32 bytes`);
  return v;
}

/**
 * A JWK checked as a P-256 public key: exactly kty, crv, x, y, canonical coordinates, a point on
 * the curve. Returns the key and the JWK as checked. Throws JwsError.
 */
export function publicKey(jwk: unknown): { key: KeyObject; jwk: PublicJwk } {
  if (typeof jwk !== "object" || jwk === null || Array.isArray(jwk)) {
    throw new JwsError("the key is not a JWK");
  }
  const j = jwk as Record<string, unknown>;
  const members = Object.keys(j).sort().join(",");
  if (members !== "crv,kty,x,y") {
    throw new JwsError("the key is not a P-256 public key ({kty, crv, x, y} and nothing else)");
  }
  if (j["kty"] !== "EC" || j["crv"] !== "P-256") {
    throw new JwsError("the key is not a P-256 public key");
  }
  const clean: PublicJwk = {
    kty: "EC",
    crv: "P-256",
    x: coordinate(j["x"], "x"),
    y: coordinate(j["y"], "y"),
  };
  let key: KeyObject;
  try {
    key = createPublicKey({ key: { ...clean }, format: "jwk" });
  } catch {
    throw new JwsError("the key is not a point on P-256");
  }
  return { key, jwk: clean };
}

/** The RFC 7638 thumbprint (SHA-256, base64url) of a P-256 public JWK, checked first. */
export function thumbprint(jwk: unknown): string {
  const { jwk: k } = publicKey(jwk);
  const canonical = `{"crv":"P-256","kty":"EC","x":"${k.x}","y":"${k.y}"}`;
  return createHash("sha256").update(canonical).digest("base64url");
}

export interface Verified {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  /** The embedded key and its thumbprint (embedded keys only). */
  jwk?: PublicJwk;
  jkt?: string;
}

/** Header members never taken: a key is never looked up or fetched, nothing is critical. */
const REFUSED_HEADER = ["crit", "kid", "jku", "x5u", "x5c"];

/**
 * A compact JWS checked as this file's head says: `typ` exactly `o.typ`; the key embedded in the
 * header (`"embedded"`, which must be there) or given (and then no `jwk` in the header); at most
 * `o.maxBytes` long. Throws JwsError (part "signature").
 */
export function verifyJws(
  token: unknown,
  o: { typ: string; key: "embedded" | KeyObject; maxBytes: number },
): Verified {
  if (typeof token !== "string" || token.length > o.maxBytes) {
    throw new JwsError(`not a JWS of at most ${o.maxBytes} bytes`);
  }
  const parts = token.split(".");
  if (parts.length !== 3) throw new JwsError("not a compact JWS");
  const [h, p, s] = parts as [string, string, string];
  const header = jsonObject(b64url(h), "header");
  if (header["alg"] !== "ES256") throw new JwsError("alg is not ES256");
  if (header["typ"] !== o.typ) throw new JwsError(`typ is not ${o.typ}`);
  for (const name of REFUSED_HEADER) {
    if (name in header) throw new JwsError(`the header has ${name}`);
  }
  let key: KeyObject;
  let jwk: PublicJwk | undefined;
  if (o.key === "embedded") {
    if (!("jwk" in header)) throw new JwsError("the header has no jwk");
    ({ key, jwk } = publicKey(header["jwk"]));
  } else {
    if ("jwk" in header) throw new JwsError("the header has a jwk where none is taken");
    key = o.key;
  }
  const signature = b64url(s);
  if (signature.length !== 64) throw new JwsError("the signature is not 64 bytes (r ‖ s)");
  const ok = verify(
    "sha256",
    Buffer.from(`${h}.${p}`, "ascii"),
    { key, dsaEncoding: "ieee-p1363" },
    signature,
  );
  if (!ok) throw new JwsError("the signature does not verify");
  const payload = jsonObject(b64url(p), "payload");
  return jwk === undefined ? { header, payload } : { header, payload, jwk, jkt: thumbprint(jwk) };
}

/**
 * The time claims as a JWT library checks them (RFC 7519 4.1): when present, `exp`, `nbf`, `iat`
 * are numbers; `exp` is after now, `nbf` not after now (seconds, no tolerance). Throws JwsError
 * (part "claims"). Which claims are required, and how far apart they may be, is the caller's.
 */
export function checkTimes(payload: Record<string, unknown>, nowMs: number): void {
  const now = Math.floor(nowMs / 1000);
  for (const name of ["exp", "nbf", "iat"]) {
    const v = payload[name];
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v))) {
      throw new JwsError(`${name} is not a number`, "claims");
    }
  }
  if (typeof payload["exp"] === "number" && payload["exp"] <= now) {
    throw new JwsError("the token has expired", "claims");
  }
  if (typeof payload["nbf"] === "number" && payload["nbf"] > now) {
    throw new JwsError("the token is not valid yet", "claims");
  }
}
