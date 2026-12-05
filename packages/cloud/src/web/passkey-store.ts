// The passkeys' records (5.1, 5.10): credentials, single-use WebAuthn challenges, and notices for
// a user's devices. The WebAuthn checks themselves are in webauthn.ts; this keeps what they need.

import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/** How long a WebAuthn challenge may be used for (5.10: initial value 5 minutes). */
export const CHALLENGE_MS = 5 * 60 * 1000;

/** What a challenge is for: registering a passkey, or an assertion with one. */
export type ChallengePurpose = "register" | "assert";

export interface StoredPasskey {
  credentialId: string;
  userId: string;
  publicKey: Uint8Array;
  alg: number;
  signCount: number;
  aaguid: string;
  backupEligible: boolean;
  backupState: boolean;
  transports: string[];
  created: number;
  lastUsed: number | null;
}

export interface StoredChallenge {
  purpose: ChallengePurpose;
  userId: string;
  proposalId: string | null;
  nonce: string;
}

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();
const bytes = (b64url: string) => Buffer.from(b64url, "base64url").length;
const hashOf = (challenge: string) => sha256(challenge).toString("base64url");

/**
 * The registration challenge of a passkey being added (5.10):
 * `SHA-256("batolin-passkey-add-v1" ‖ 0x00 ‖ proposal_id ‖ nonce)`, base64url. The first passkey
 * (first trust, or after a reset) uses it too.
 */
export function passkeyAddChallenge(proposalId: string, nonce: string): string {
  return sha256(
    Buffer.concat([
      Buffer.from("batolin-passkey-add-v1"),
      Buffer.from([0]),
      Buffer.from(proposalId),
      Buffer.from(nonce),
    ]),
  ).toString("base64url");
}

export class PasskeyStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  // ---- challenges ----

  /**
   * A new challenge for `purpose`, bound to the user and the web session (by its cookie's
   * hash). With `proposalId`, it is the passkey-add challenge of that reserved proposal;
   * without, `fixed` (an assertion's challenge, made by the caller, at least 128 bits, as its
   * nonce) or a random one (256 bits). A challenge is kept by its hash: it is not a secret (a
   * passkey-add one can be computed again from the proposal id and the nonce), the hash only
   * keys it.
   */
  issueChallenge(o: {
    purpose: ChallengePurpose;
    userId: string;
    sessionHash: string;
    proposalId?: string;
    fixed?: { challenge: string; nonce: string };
  }): string {
    const now = this.now();
    if (o.fixed !== undefined && (bytes(o.fixed.challenge) < 16 || bytes(o.fixed.nonce) < 16)) {
      throw new Error("a fixed challenge and its nonce are at least 128 bits");
    }
    const nonce = o.fixed?.nonce ?? randomBytes(32).toString("base64url");
    const challenge =
      o.fixed?.challenge ??
      (o.proposalId === undefined
        ? randomBytes(32).toString("base64url")
        : passkeyAddChallenge(o.proposalId, nonce));
    this.db.prepare("DELETE FROM webauthn_challenges WHERE expires <= ?").run(now);
    this.db
      .prepare(
        `INSERT INTO webauthn_challenges
           (challenge_hash, purpose, user_id, web_session_hash, proposal_id, nonce, created, expires)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        hashOf(challenge),
        o.purpose,
        o.userId,
        o.sessionHash,
        o.proposalId ?? null,
        nonce,
        now,
        now + CHALLENGE_MS,
      );
    return challenge;
  }

  /**
   * Takes back the challenge the client says it signed, once: for the same purpose, user and web
   * session, before it expires. Null otherwise (also when it was already used).
   */
  consumeChallenge(
    challenge: string,
    purpose: ChallengePurpose,
    userId: string,
    sessionHash: string,
    expectedProposalId?: string,
  ): StoredChallenge | null {
    const r = this.db
      .prepare(
        `UPDATE webauthn_challenges SET used = 1
         WHERE challenge_hash = ? AND purpose = ? AND user_id = ? AND web_session_hash = ?
           AND used = 0 AND expires > ?
         RETURNING purpose, user_id, proposal_id, nonce`,
      )
      .get(hashOf(challenge), purpose, userId, sessionHash, this.now()) as
      | Record<string, string | null>
      | undefined;
    if (r === undefined) return null;
    // Used up either way: a challenge for another proposal is not this one's.
    if (expectedProposalId !== undefined && r["proposal_id"] !== expectedProposalId) return null;
    return {
      purpose: r["purpose"] as ChallengePurpose,
      userId: r["user_id"] as string,
      proposalId: r["proposal_id"] ?? null,
      nonce: r["nonce"] as string,
    };
  }

  // ---- passkeys ----

  /**
   * Records a passkey. With `onlyIfFirst`, only if the user has none at this moment (first trust,
   * 5.10: of two concurrent first registrations one succeeds). False when it was not recorded:
   * not the first, or its credential id is taken (by anyone).
   */
  add(
    p: Omit<StoredPasskey, "created" | "lastUsed">,
    options: { onlyIfFirst?: boolean } = {},
  ): boolean {
    const now = this.now();
    try {
      const result = this.db
        .prepare(
          `INSERT INTO passkeys (credential_id, user_id, public_key, alg, sign_count, aaguid,
             backup_eligible, backup_state, transports, created)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
           WHERE ? = 0 OR NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id = ?)`,
        )
        .run(
          p.credentialId,
          p.userId,
          p.publicKey,
          p.alg,
          p.signCount,
          p.aaguid,
          p.backupEligible ? 1 : 0,
          p.backupState ? 1 : 0,
          JSON.stringify(p.transports),
          now,
          options.onlyIfFirst === true ? 1 : 0,
          p.userId,
        );
      return Number(result.changes) === 1;
    } catch (err) {
      if (/UNIQUE constraint failed: passkeys\.credential_id/.test((err as Error).message))
        return false;
      throw err;
    }
  }

  get(credentialId: string): StoredPasskey | null {
    const r = this.db.prepare("SELECT * FROM passkeys WHERE credential_id = ?").get(credentialId) as
      | Record<string, unknown>
      | undefined;
    return r === undefined ? null : toPasskey(r);
  }

  list(userId: string): StoredPasskey[] {
    return (
      this.db
        .prepare("SELECT * FROM passkeys WHERE user_id = ? ORDER BY created")
        .all(userId) as Record<string, unknown>[]
    ).map(toPasskey);
  }

  count(userId: string): number {
    return Number(
      (
        this.db.prepare("SELECT count(*) AS n FROM passkeys WHERE user_id = ?").get(userId) as {
          n: number;
        }
      ).n,
    );
  }

  /**
   * After an assertion that checked out, records its sign count and when, as one conditional
   * write (5.10): when either the stored or the reported count is 0 they are not compared, and
   * otherwise the reported one must be higher. The stored count never goes down (a reported 0
   * leaves it), so a cloned authenticator that once reports 0 cannot reset the comparison; and
   * two assertions with the same count cannot both pass. False when not recorded: the count went
   * back, and the caller refuses the assertion and notifies (passkey.counter_regressed).
   */
  used(credentialId: string, signCount: number): boolean {
    const result = this.db
      .prepare(
        `UPDATE passkeys SET sign_count = max(sign_count, ?1), last_used = ?2
         WHERE credential_id = ?3 AND (sign_count = 0 OR ?1 = 0 OR sign_count < ?1)`,
      )
      .run(signCount, this.now(), credentialId);
    return Number(result.changes) === 1;
  }

  // ---- notices for a user's devices (5.10) ----

  /** Records a notice for all of the user's devices; the device connection delivers it. */
  notify(userId: string, event: Record<string, unknown> & { event: string }): void {
    const now = this.now();
    this.db
      .prepare("INSERT INTO user_notices (user_id, event, at) VALUES (?, ?, ?)")
      .run(userId, JSON.stringify({ ...event, at: Math.floor(now / 1000) }), now);
  }

  /** The user's notices, oldest first (for the tests and, later, delivery). */
  notices(userId: string): Record<string, unknown>[] {
    return (
      this.db
        .prepare("SELECT event FROM user_notices WHERE user_id = ? ORDER BY id")
        .all(userId) as {
        event: string;
      }[]
    ).map((r) => JSON.parse(r.event) as Record<string, unknown>);
  }
}

function toPasskey(r: Record<string, unknown>): StoredPasskey {
  return {
    credentialId: r["credential_id"] as string,
    userId: r["user_id"] as string,
    publicKey: new Uint8Array(r["public_key"] as Uint8Array),
    alg: Number(r["alg"]),
    signCount: Number(r["sign_count"]),
    aaguid: r["aaguid"] as string,
    backupEligible: r["backup_eligible"] === 1,
    backupState: r["backup_state"] === 1,
    transports: JSON.parse(r["transports"] as string) as string[],
    created: Number(r["created"]),
    lastUsed: r["last_used"] === null ? null : Number(r["last_used"]),
  };
}
