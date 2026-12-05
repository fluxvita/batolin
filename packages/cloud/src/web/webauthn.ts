// WebAuthn for passkeys (5.10), through @simplewebauthn/server (decision 0012). We make the
// options the browser gets, and give every check its expected value explicitly: the challenge
// (ours, single use), the origin (the configured one), the relying party id (its host),
// the ceremony's type, user presence and verification, the algorithms (ES256, RS256). What a
// challenge is bound to (a proposal, first trust, a reset) is the caller's.
//
// Attestation is "none" and not verified (0012): the AAGUID is what the authenticator says, may
// be zeros, and anything done with it is a guardrail.
//
// The sign count follows 5.10, not the library: when either the stored or the reported count is
// 0 they are not compared (the authenticator does not count); when both are not 0 and the new
// one is not higher, the assertion is refused and the caller notifies the user's devices. The
// library would also refuse a reported 0 after a stored count, so it is given a stored count of 0
// and the comparison is done here.

import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import {
  decodeAttestationObject,
  decodeCredentialPublicKey,
  isoBase64URL,
} from "@simplewebauthn/server/helpers";
import type { StoredPasskey } from "./passkey-store.ts";

/** The algorithms a passkey may use (5.10): ES256, RS256. */
export const PASSKEY_ALGS = [-7, -257] as const;

export interface RelyingParty {
  /** The configured origin, exactly; clientDataJSON's origin must equal it. */
  origin: string;
  /** Its host: the relying party id, whose SHA-256 is the authenticator data's rpIdHash. */
  rpId: string;
}

export function relyingParty(origin: string): RelyingParty {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin) {
    throw new Error(`the relying party's origin must be an https origin, not ${origin}`);
  }
  return { origin, rpId: url.hostname };
}

/** The transports a passkey may report (WebAuthn's list); anything else is dropped. */
const TRANSPORTS = new Set(["usb", "nfc", "ble", "internal", "hybrid", "smart-card"]);

/** The longest credential id WebAuthn allows (bytes). */
const MAX_CREDENTIAL_ID_BYTES = 1023;

/**
 * The client data's own checks the library leaves out: a ceremony in a frame of another site
 * (`crossOrigin` true, or a `topOrigin`) is refused, at registration and assertion alike, so a
 * page that embeds the cloud's cannot get a passkey added or a confirmation made under its own
 * screen. Returns why not, or null.
 */
function crossOriginRefusal(response: unknown): string | null {
  const data = (response as { response?: { clientDataJSON?: unknown } } | null)?.response
    ?.clientDataJSON;
  if (typeof data !== "string") return "no client data";
  let client: Record<string, unknown>;
  try {
    client = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return "client data is not JSON";
  }
  if (client["crossOrigin"] === true || client["topOrigin"] !== undefined) {
    return "the ceremony ran in a frame of another site";
  }
  return null;
}

/** The user as WebAuthn knows them (!153): the internal user id, and a name to show. */
export interface PasskeyUser {
  /** users.id: random, base64url, nothing personal. */
  id: string;
  name: string;
}

/** The options for navigator.credentials.create() (JSON, as the page passes them on). */
export function registrationOptions(
  rp: RelyingParty,
  user: PasskeyUser,
  challenge: string,
  existing: readonly StoredPasskey[],
) {
  return {
    rp: { id: rp.rpId, name: "batolin" },
    user: { id: user.id, name: user.name, displayName: user.name },
    challenge,
    pubKeyCredParams: PASSKEY_ALGS.map((alg) => ({ type: "public-key" as const, alg })),
    timeout: 300_000,
    attestation: "none" as const,
    excludeCredentials: existing.map((p) => ({ type: "public-key" as const, id: p.credentialId })),
    authenticatorSelection: {
      residentKey: "preferred" as const,
      userVerification: "required" as const,
    },
  };
}

/** The options for navigator.credentials.get() with one of `allowed`. */
export function assertionOptions(
  rp: RelyingParty,
  challenge: string,
  allowed: readonly StoredPasskey[],
) {
  return {
    rpId: rp.rpId,
    challenge,
    timeout: 300_000,
    allowCredentials: allowed.map((p) => ({ type: "public-key" as const, id: p.credentialId })),
    userVerification: "required" as const,
  };
}

/** A passkey a registration established, ready to be stored for the user. */
export type NewPasskey = Omit<StoredPasskey, "userId" | "created" | "lastUsed">;

/** Checks a registration against the challenge we issued; the passkey, or why not. */
export async function verifyRegistration(
  rp: RelyingParty,
  response: unknown,
  expectedChallenge: string,
): Promise<{ ok: true; passkey: NewPasskey } | { ok: false; reason: string }> {
  const refusal = crossOriginRefusal(response);
  if (refusal !== null) return { ok: false, reason: refusal };
  // Attestation "none" only, before the library sees it: the formats it would verify (ASN.1,
  // X.509) are then never reached with what a client sends (0012).
  const att = (response as { response?: { attestationObject?: unknown } } | null)?.response
    ?.attestationObject;
  if (typeof att !== "string") return { ok: false, reason: "no attestation object" };
  try {
    const fmt = decodeAttestationObject(isoBase64URL.toBuffer(att)).get("fmt");
    if (fmt !== "none") return { ok: false, reason: `attestation format ${fmt} is not none` };
  } catch {
    return { ok: false, reason: "the attestation object does not decode" };
  }
  let result: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    result = await verifyRegistrationResponse({
      response: response as RegistrationResponseJSON,
      expectedChallenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpId,
      expectedType: "webauthn.create",
      requireUserPresence: true,
      requireUserVerification: true,
      supportedAlgorithmIDs: [...PASSKEY_ALGS],
    });
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
  if (!result.verified) return { ok: false, reason: "not verified" };
  const info = result.registrationInfo;
  const r = response as RegistrationResponseJSON;
  if (r.id !== info.credential.id || r.rawId !== info.credential.id) {
    return { ok: false, reason: "the response's id is not the credential's" };
  }
  if (isoBase64URL.toBuffer(info.credential.id).length > MAX_CREDENTIAL_ID_BYTES) {
    return { ok: false, reason: "the credential id is too long" };
  }
  const alg = decodeCredentialPublicKey(info.credential.publicKey).get(3);
  if (typeof alg !== "number" || !(PASSKEY_ALGS as readonly number[]).includes(alg)) {
    return { ok: false, reason: `algorithm ${String(alg)} is not accepted` };
  }
  return {
    ok: true,
    passkey: {
      credentialId: info.credential.id,
      publicKey: info.credential.publicKey,
      alg,
      signCount: info.credential.counter,
      aaguid: info.aaguid,
      backupEligible: info.credentialDeviceType === "multiDevice",
      backupState: info.credentialBackedUp,
      // From the client: known names only, each once.
      transports: [...new Set((info.credential.transports ?? []).filter((t) => TRANSPORTS.has(t)))],
    },
  };
}

/**
 * Checks an assertion with `stored` against the challenge we issued, for `expectedUserId`: the
 * stored passkey must be that user's, the response must name its credential id, and a user handle
 * in the response must be that user's. `regressed`: the sign count went back; the caller
 * refuses and notifies the user's devices (5.10). The count is recorded by PasskeyStore.used(),
 * which compares again as it writes.
 */
export async function verifyAssertion(
  rp: RelyingParty,
  response: unknown,
  expectedChallenge: string,
  stored: StoredPasskey,
  expectedUserId: string,
): Promise<{ ok: true; signCount: number } | { ok: false; reason: string; regressed: boolean }> {
  const r = response as AuthenticationResponseJSON;
  if (stored.userId !== expectedUserId) {
    return { ok: false, reason: "the passkey is another user's", regressed: false };
  }
  if (r?.id !== stored.credentialId) {
    return { ok: false, reason: "the response is for another credential", regressed: false };
  }
  const handle = r.response?.userHandle;
  if (handle !== undefined && handle !== expectedUserId) {
    return { ok: false, reason: "the response's user handle is another user's", regressed: false };
  }
  const refusal = crossOriginRefusal(response);
  if (refusal !== null) return { ok: false, reason: refusal, regressed: false };
  let result: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    result = await verifyAuthenticationResponse({
      response: r,
      expectedChallenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpId,
      expectedType: "webauthn.get",
      requireUserVerification: true,
      credential: {
        id: stored.credentialId,
        publicKey: new Uint8Array(stored.publicKey),
        // The library's own comparison is off: 5.10's rule is applied below.
        counter: 0,
      },
    });
  } catch (err) {
    return { ok: false, reason: (err as Error).message, regressed: false };
  }
  if (!result.verified) return { ok: false, reason: "not verified", regressed: false };
  const count = result.authenticationInfo.newCounter;
  if (count !== 0 && stored.signCount !== 0 && count <= stored.signCount) {
    return {
      ok: false,
      reason: `sign count ${count} is not above ${stored.signCount}`,
      regressed: true,
    };
  }
  return { ok: true, signCount: count };
}
