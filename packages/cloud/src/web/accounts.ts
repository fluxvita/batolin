// Users as people's side of the cloud knows them (5.1, 5.10): an identity at a provider, created
// at the first login and refreshed at each, and web sessions. A web session's cookie holds a
// random value; only its SHA-256 is stored, so the database alone cannot be used to log in.

import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Identity } from "../admission.ts";
import type { ProviderConfig } from "../config.ts";
import { recordProviderId } from "../provider-ids.ts";

/** How long a web session lasts (5.10: initial value 12 hours). */
export const WEB_SESSION_MS = 12 * 60 * 60 * 1000;

/** What a login established: the identity, as the provider gave it. */
export interface LoginIdentity extends Identity {
  /** The provider's issuer (OIDC `iss`, or the fixed one of GitHub or Feishu). */
  issuer: string;
  displayName: string | null;
}

export interface Account extends LoginIdentity {
  userId: string;
}

const hash = (value: string) => createHash("sha256").update(value).digest("base64url");

/** How a web session is referred to elsewhere (a challenge bound to it): its cookie's hash. */
export const sessionHash = hash;

export class Accounts {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  private readonly providers: readonly ProviderConfig[];

  constructor(
    db: DatabaseSync,
    now: () => number = Date.now,
    providers: readonly ProviderConfig[] = [],
  ) {
    this.db = db;
    this.now = now;
    this.providers = providers;
  }

  /**
   * The user with this identity (issuer, subject), created at its first login; what the provider
   * said this time (name, email, organisations) replaces what it said before. Returns the user's
   * id.
   */
  login(identity: LoginIdentity): string {
    const now = this.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare("SELECT user_id FROM user_identities WHERE issuer = ? AND subject = ?")
        .get(identity.issuer, identity.subject) as { user_id: string } | undefined;
      const userId = row?.user_id ?? randomBytes(16).toString("base64url");
      if (row === undefined) {
        this.db
          .prepare("INSERT INTO users (id, created) VALUES (?, ?)")
          .run(userId, new Date(now).toISOString());
        // The provider is bound from its first user on (5.10 providers).
        recordProviderId(this.db, this.providers, identity.provider);
      }
      this.db
        .prepare(
          `INSERT INTO user_identities
             (user_id, issuer, subject, provider, display_name, email, email_verified, orgs, last_login)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET provider = excluded.provider,
             display_name = excluded.display_name, email = excluded.email,
             email_verified = excluded.email_verified, orgs = excluded.orgs,
             last_login = excluded.last_login`,
        )
        .run(
          userId,
          identity.issuer,
          identity.subject,
          identity.provider,
          identity.displayName,
          identity.email,
          identity.emailVerified ? 1 : 0,
          JSON.stringify(identity.orgs),
          now,
        );
      // Who the user is in the rules (the core's user_ids, decision 0028), with the same name. An
      // identifier already another user's is refused: the login fails, nothing is written over.
      const stable = `${identity.provider}:${identity.subject}`;
      const other = this.db
        .prepare("SELECT user_id FROM user_ids WHERE stable = ? AND user_id != ?")
        .get(stable, userId);
      if (other !== undefined) {
        throw new Error(`the identifier ${stable} already names another user`);
      }
      this.db
        .prepare(
          `INSERT INTO user_ids (user_id, stable, name) VALUES (?, ?, ?)
           ON CONFLICT (user_id) DO UPDATE SET stable = excluded.stable, name = excluded.name`,
        )
        .run(userId, stable, identity.displayName);
      this.db.exec("COMMIT");
      return userId;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** The user's identity as of their last login, or null. */
  account(userId: string): Account | null {
    const r = this.db.prepare("SELECT * FROM user_identities WHERE user_id = ?").get(userId) as
      | Record<string, string | number | null>
      | undefined;
    if (r === undefined) return null;
    return {
      userId,
      issuer: r["issuer"] as string,
      subject: r["subject"] as string,
      provider: r["provider"] as string,
      displayName: (r["display_name"] as string | null) ?? null,
      email: (r["email"] as string | null) ?? null,
      emailVerified: r["email_verified"] === 1,
      orgs: JSON.parse(r["orgs"] as string) as string[],
    };
  }

  /** A new web session for the user; returns the cookie's value (shown only here). */
  createSession(userId: string): string {
    const now = this.now();
    const value = randomBytes(32).toString("base64url");
    this.db.prepare("DELETE FROM web_sessions WHERE expires <= ?").run(now);
    this.db
      .prepare("INSERT INTO web_sessions (id_hash, user_id, created, expires) VALUES (?, ?, ?, ?)")
      .run(hash(value), userId, now, now + WEB_SESSION_MS);
    return value;
  }

  /**
   * The user of the session whose cookie holds `value`: not expired, not ended, and created after
   * the user's sessions were last voided. Null otherwise. Whether the user is still admitted is
   * the caller's to check (the list may change at any time).
   */
  sessionUser(value: string): string | null {
    const r = this.db
      .prepare(
        `SELECT s.user_id AS user_id FROM web_sessions s JOIN users u ON u.id = s.user_id
         WHERE s.id_hash = ? AND s.revoked = 0 AND s.expires > ?
           AND (u.sessions_valid_after IS NULL OR s.created >= u.sessions_valid_after)`,
      )
      .get(hash(value), this.now()) as { user_id: string } | undefined;
    return r?.user_id ?? null;
  }

  /** Ends the session whose cookie holds `value` (logging out). */
  endSession(value: string): void {
    this.db.prepare("UPDATE web_sessions SET revoked = 1 WHERE id_hash = ?").run(hash(value));
  }

  /**
   * Voids every web session the user has now (5.10: when their passkeys are reset); sessions
   * created from the next millisecond on are valid (one created in the same millisecond counts as
   * before: the safe side).
   */
  voidSessions(userId: string): void {
    this.db
      .prepare("UPDATE users SET sessions_valid_after = ? WHERE id = ?")
      .run(this.now() + 1, userId);
  }
}
