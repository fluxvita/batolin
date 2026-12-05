// A WebAuthn ceremony from the browser's answer to its recorded end (5.10), as one step, so that
// the challenge checked is the one taken back: the challenge is read from the client data, taken
// back once (bound to the purpose, the user, the web session and, when given, the proposal), and
// that same string is what the response is checked against. An assertion's sign count is then
// recorded by a write that compares again; a count that went back refuses the assertion and
// notifies the user's devices (passkey.counter_regressed).

import type { PasskeyStore, StoredPasskey } from "./passkey-store.ts";
import {
  type NewPasskey,
  type RelyingParty,
  verifyAssertion,
  verifyRegistration,
} from "./webauthn.ts";

/** The challenge the browser says it signed (its client data's), or null. */
export function clientChallenge(response: unknown): string | null {
  const data = (response as { response?: { clientDataJSON?: unknown } } | null)?.response
    ?.clientDataJSON;
  if (typeof data !== "string") return null;
  try {
    const parsed = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as {
      challenge?: unknown;
    };
    return typeof parsed.challenge === "string" ? parsed.challenge : null;
  } catch {
    return null;
  }
}

export interface Bound {
  userId: string;
  sessionHash: string;
  /** A passkey-add challenge's reserved proposal: the one it must be. */
  expectedProposalId?: string;
}

/** A registration, from the challenge taken back to the passkey to record (not recorded here). */
export async function register(
  store: PasskeyStore,
  rp: RelyingParty,
  response: unknown,
  bound: Bound,
): Promise<
  { ok: true; passkey: NewPasskey; proposalId: string | null } | { ok: false; reason: string }
> {
  const challenge = clientChallenge(response);
  const taken =
    challenge === null
      ? null
      : store.consumeChallenge(
          challenge,
          "register",
          bound.userId,
          bound.sessionHash,
          bound.expectedProposalId,
        );
  if (challenge === null || taken === null)
    return { ok: false, reason: "the challenge is not valid" };
  const checked = await verifyRegistration(rp, response, challenge);
  if (!checked.ok) return checked;
  return { ok: true, passkey: checked.passkey, proposalId: taken.proposalId };
}

/** An assertion by one of the user's passkeys, its sign count recorded. */
export async function assert(
  store: PasskeyStore,
  rp: RelyingParty,
  response: unknown,
  bound: Bound,
): Promise<
  | { ok: true; passkey: StoredPasskey; challenge: string; nonce: string }
  | { ok: false; reason: string; regressed: boolean }
> {
  const challenge = clientChallenge(response);
  const taken =
    challenge === null
      ? null
      : store.consumeChallenge(
          challenge,
          "assert",
          bound.userId,
          bound.sessionHash,
          bound.expectedProposalId,
        );
  if (challenge === null || taken === null) {
    return { ok: false, reason: "the challenge is not valid", regressed: false };
  }
  const id = (response as { id?: unknown } | null)?.id;
  const stored = typeof id === "string" ? store.get(id) : null;
  if (stored === null || stored.userId !== bound.userId) {
    return { ok: false, reason: "not one of this user's passkeys", regressed: false };
  }
  const checked = await verifyAssertion(rp, response, challenge, stored, bound.userId);
  const recorded = checked.ok && store.used(stored.credentialId, checked.signCount);
  // Removed while this assertion was being checked: refused, and nothing went back.
  if (checked.ok && !recorded && store.get(stored.credentialId) === null) {
    return { ok: false, reason: "this passkey was removed meanwhile", regressed: false };
  }
  const regressed = (!checked.ok && checked.regressed) || (checked.ok && !recorded);
  if (regressed) {
    store.notify(bound.userId, { event: "passkey.counter_regressed" });
    return { ok: false, reason: "the sign count went back", regressed: true };
  }
  if (!checked.ok) return checked;
  // The challenge checked, and the nonce it was made with (a confirmation's binds the content).
  return { ok: true, passkey: stored, challenge, nonce: taken.nonce };
}
