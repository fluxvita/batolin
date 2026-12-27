// The local accounts' rows (5.11 "人"): looked up and recorded. Apart from accounts.ts, which has
// the LAN chain's steps, those of what uses these among them.

import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { LAN_NAME } from "./account-name.ts";

/** The provider id of local accounts (4.15 `grants`: `lan:<name>`). */
export const LAN = "lan";

/** A refusal: what is wrong, in words for a person. */
export class LanAccountError extends Error {}

/** The user id of local account `name`, or null. */
export function lanUser(db: DatabaseSync, name: string): string | null {
  const r = db.prepare("SELECT user_id FROM lan_accounts WHERE name = ?").get(name) as
    | { user_id: string }
    | undefined;
  return r?.user_id ?? null;
}

/** The administrator's user id, or null before the network is initialized. */
export function lanAdmin(db: DatabaseSync): string | null {
  const r = db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
    | { value: string }
    | undefined;
  return r?.value ?? null;
}

/**
 * Records local account `name` (in the caller's transaction); refuses a name not of the syntax,
 * or taken. Its user id.
 */
export function addLanUser(db: DatabaseSync, name: string, now: Date = new Date()): string {
  if (!LAN_NAME.test(name)) {
    throw new LanAccountError(
      `${JSON.stringify(name)} is not an account name: 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first`,
    );
  }
  if (lanUser(db, name) !== null) throw new LanAccountError(`account ${name} is already there`);
  const id = randomBytes(16).toString("base64url");
  const created = now.toISOString();
  db.prepare("INSERT INTO users (id, created) VALUES (?, ?)").run(id, created);
  db.prepare("INSERT INTO lan_accounts (user_id, name, created) VALUES (?, ?, ?)").run(
    id,
    name,
    created,
  );
  db.prepare("INSERT INTO user_ids (user_id, stable, name) VALUES (?, ?, ?)").run(
    id,
    `${LAN}:${name}`,
    name,
  );
  return id;
}
