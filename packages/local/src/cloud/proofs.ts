// What the device signs for the cloud (5.10), each with the device key:
//
// - a DPoP proof (RFC 9449) on every token request, the connection's handshake and auth.renew:
//   the public key in the header, htm and htu the request's (htu in the canonical form), iat,
//   a fresh jti, and ath when it goes with an access token;
// - a renewal assertion (jwt-bearer): iss and sub the device id, aud the token endpoint, valid
//   for 60 s, the most the cloud takes: the cloud checks exp with no leeway, so a shorter life
//   would fail a device whose clock is behind by less than the 60 s a proof is allowed;
// - a proposal submission (proposal.submit): typ batolin-proposal+jwt, the public key in the
//   header, {kind, params, aud, iat, exp, jti} with aud the cloud's origin and exp at most 15
//   minutes after iat.
//
// Times are Unix seconds from the device's clock: a clock off by more than 60 s is refused by
// the cloud, whose reply carries server_time (token-client.ts reports the difference).

import { accessTokenHash, canonicalUrl } from "@fluxvita/batolin-protocol/dpop.ts";
import type { DeviceKey } from "../device-key.ts";
import { newJti, publicJwk, signEs256 } from "./jws.ts";
import type { Outgoing } from "./line-names.ts";

/** How long a renewal assertion is valid, in seconds (5.10: at most 60; see above). */
export const ASSERTION_LIFETIME_S = 60;
/** The longest a proposal submission may be valid, in seconds (5.10: 15 minutes). */
export const SUBMISSION_MAX_S = 15 * 60;
/** The typ of a proposal submission (5.10). */
export const SUBMISSION_TYP = "batolin-proposal+jwt";

export { accessTokenHash, canonicalUrl };

export interface ProofRequest {
  /** The request's method, e.g. POST, or GET for the connection's handshake and auth.renew. */
  htm: string;
  /** The request's address; made canonical here. */
  htu: string;
  /** The access token the proof goes with (the handshake, auth.renew). */
  accessToken?: string;
  /** The device's clock, Unix milliseconds. */
  now: number;
}

/** A DPoP proof for one request. Throws if `htu` is not an address. */
export function dpopProof(key: DeviceKey, r: ProofRequest): string {
  const htu = canonicalUrl(r.htu);
  if (htu === null) throw new Error(`not an address for a DPoP proof: ${r.htu}`);
  const payload: Record<string, unknown> = {
    htm: r.htm,
    htu,
    iat: seconds(r.now),
    jti: newJti(),
  };
  if (r.accessToken !== undefined) payload["ath"] = accessTokenHash(r.accessToken);
  return signEs256({ typ: "dpop+jwt", jwk: publicJwk(key.jwk) }, payload, key.jwk);
}

/**
 * A renewal assertion for `audience`: the token endpoint's exact address, or a LAN hub's
 * `lan:<network_id>` (5.11).
 */
export function renewalAssertion(key: DeviceKey, audience: string, now: number): string {
  const iat = seconds(now);
  return signEs256(
    { typ: "JWT" },
    {
      iss: key.thumbprint,
      sub: key.thumbprint,
      aud: audience,
      iat,
      exp: iat + ASSERTION_LIFETIME_S,
      jti: newJti(),
    },
    key.jwk,
  );
}

export interface Submission {
  kind: string;
  /** Naming lines as the hub does (line-names.ts): this is what is signed. */
  params: Outgoing;
  /** The cloud's origin (the proposal's aud). */
  origin: string;
  /** The device's clock, Unix milliseconds. */
  now: number;
  /** How long it may be confirmed, in seconds; at most SUBMISSION_MAX_S (the default). */
  lifetimeS?: number;
}

/** A proposal submission, signed. Throws if the lifetime is not 1 to SUBMISSION_MAX_S seconds. */
export function proposalSubmission(key: DeviceKey, s: Submission): string {
  const lifetime = s.lifetimeS ?? SUBMISSION_MAX_S;
  if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > SUBMISSION_MAX_S) {
    throw new Error(`a proposal's lifetime is 1 to ${SUBMISSION_MAX_S} seconds, not ${lifetime}`);
  }
  const iat = seconds(s.now);
  return signEs256(
    { typ: SUBMISSION_TYP, jwk: publicJwk(key.jwk) },
    { kind: s.kind, params: s.params, aud: s.origin, iat, exp: iat + lifetime, jti: newJti() },
    key.jwk,
  );
}

function seconds(ms: number): number {
  return Math.floor(ms / 1000);
}
