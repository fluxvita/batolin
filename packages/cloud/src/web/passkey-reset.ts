// Resetting a user's passkeys when all are lost (5.1, 5.10): an administrator on the cloud's
// machine runs a command; it removes all of the user's passkeys (an attacker's too), voids their
// web sessions, and prints a code (256 bits) that, with a login, lets them register a first
// passkey again. Only the code's hash is kept; it is single use, lasts an hour, and is void after
// 5 wrong tries. The user's pending proposals, started on the web or by any device, are cancelled
// (passkey_reset): a passkey.add proposed before, by whoever held the session, never goes through.
// The user's devices are told (`passkey.reset`).
//
// The command runs in another process than the cloud: the running cloud learns of the cancelled
// proposals by polling (Proposals.announceDecided) and tells their devices then.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { PasskeyStore } from "./passkey-store.ts";

/** How long a reset code lasts (5.10: initial value 1 hour). */
export const RESET_CODE_MS = 60 * 60 * 1000;
/** Wrong tries after which a reset code is void (5.10: initial value 5). */
export const RESET_MAX_FAILURES = 5;

const hash = (code: string) => createHash("sha256").update(code).digest();

/**
 * Resets the user's passkeys, in one transaction: removes them all, voids the user's web
 * sessions, cancels the user's pending proposals, replaces any earlier reset with a new one, and
 * records the notice. Returns the code (shown only here).
 */
export function resetPasskeys(
  db: DatabaseSync,
  userId: string,
  now: () => number = Date.now,
): string {
  const code = randomBytes(32).toString("base64url");
  db.exec("BEGIN IMMEDIATE");
  try {
    // The time is taken once the write lock is held: no session made meanwhile is left valid.
    const at = now();
    db.prepare("DELETE FROM passkeys WHERE user_id = ?").run(userId);
    // Challenges issued before the reset are not used after it.
    db.prepare("DELETE FROM webauthn_challenges WHERE user_id = ?").run(userId);
    // Sessions created before the next millisecond are void: one created in the same millisecond
    // as the reset counts as before it (the safe side).
    db.prepare("UPDATE users SET sessions_valid_after = ? WHERE id = ?").run(at + 1, userId);
    // Every pending proposal of the user, whoever started it (5.10).
    db.prepare(
      `UPDATE proposals SET state = 'cancelled', reason = 'passkey_reset', decided = ?
       WHERE user_id = ? AND state = 'pending'`,
    ).run(at, userId);
    db.prepare(
      `INSERT INTO passkey_resets (user_id, code_hash, created, expires) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET code_hash = excluded.code_hash,
         created = excluded.created, expires = excluded.expires, failures = 0, used = 0`,
    ).run(userId, hash(code).toString("base64url"), at, at + RESET_CODE_MS);
    new PasskeyStore(db, now).notify(userId, { event: "passkey.reset" });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return code;
}

/** Whether the user has ever been reset (their first passkey then needs a valid code). */
export function hasReset(db: DatabaseSync, userId: string): boolean {
  return db.prepare("SELECT 1 FROM passkey_resets WHERE user_id = ?").get(userId) !== undefined;
}

/**
 * Checks `code` against the user's reset, counting a wrong one; with `consume`, a right one is
 * used up (in the caller's transaction, with the passkey it lets in). True only for a right code
 * of a reset not used, not expired, not void.
 */
export function checkResetCode(
  db: DatabaseSync,
  userId: string,
  code: string,
  options: { consume: boolean; now?: () => number },
): boolean {
  const at = (options.now ?? Date.now)();
  const r = db
    .prepare(
      `SELECT code_hash FROM passkey_resets
       WHERE user_id = ? AND used = 0 AND expires > ? AND failures < ?`,
    )
    .get(userId, at, RESET_MAX_FAILURES) as { code_hash: string } | undefined;
  if (r === undefined) return false;
  const expected = Buffer.from(r.code_hash, "base64url");
  // A code copied with a line break or spaces around it is the same code.
  const given = hash(code.trim());
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    db.prepare("UPDATE passkey_resets SET failures = failures + 1 WHERE user_id = ?").run(userId);
    return false;
  }
  if (options.consume) {
    const used = db
      .prepare("UPDATE passkey_resets SET used = 1 WHERE user_id = ? AND used = 0")
      .run(userId);
    return Number(used.changes) === 1;
  }
  return true;
}
