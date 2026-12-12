// Resetting the administrator's confirm key on the hub's machine (5.11 "忘了口令", the
// administrator who forgot every passphrase, step 2): no confirmation and no reset code, since
// whoever can run commands as the hub's data directory's owner can change all of its storage
// anyway. The member device on that machine made a new key (batolin device confirm-key reset
// --local); its public half comes here with the device's id. Refused unless the name is the
// administrator's and the device is theirs, not revoked, and connected now over 127.0.0.1 (the
// running hub checks that, server.ts fromLoopback). Then, in one transaction: every confirm key
// of the account revoked, the new one registered for that device, and user.reset told to the
// account's devices (with confirm_key.revoked and confirm_key.added, from confirm-keys.ts).

import type { DatabaseSync } from "node:sqlite";
import { addNotice } from "../device/notices.ts";
import type { PublicJwk } from "../jws.ts";
import { lanAdmin, lanUser } from "./accounts.ts";
import { addConfirmKey, ConfirmKeyRefused, revokeConfirmKeysOfUser } from "./confirm-keys.ts";

/** A local reset refused: why, as a code and words for a person. */
export class LocalResetRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * The reset (step 2) in one transaction; how many keys were revoked. Throws LocalResetRefused:
 * not_admin, not_their_device, not_on_this_machine (`onThisMachine` false), refused (the key).
 */
export function resetAdminLocally(
  db: DatabaseSync,
  o: {
    name: string;
    device: string;
    jwk: PublicJwk;
    /** Whether the device is connected now over 127.0.0.1 (the hub's own check). */
    onThisMachine: (device: string) => boolean;
    now?: Date;
  },
): { revoked: number } {
  const now = o.now ?? new Date();
  db.exec("BEGIN IMMEDIATE");
  try {
    const admin = lanAdmin(db);
    const user = lanUser(db, o.name);
    if (admin === null || user !== admin) {
      throw new LocalResetRefused("not_admin", `${o.name} is not this hub's administrator`);
    }
    const d = db.prepare("SELECT user, revoked_at FROM devices WHERE id = ?").get(o.device) as
      | { user: string; revoked_at: string | null }
      | undefined;
    if (d === undefined || d.user !== admin || d.revoked_at !== null) {
      throw new LocalResetRefused(
        "not_their_device",
        `the device in the reset file is not one of ${o.name}'s devices in force`,
      );
    }
    if (!o.onThisMachine(o.device)) {
      throw new LocalResetRefused(
        "not_on_this_machine",
        "the device in the reset file is not connected to the hub from this machine (127.0.0.1): start its local process (batolin local start) and run this again",
      );
    }
    const revoked = revokeConfirmKeysOfUser(db, admin, now);
    try {
      addConfirmKey(db, { device: o.device, jwk: o.jwk, now });
    } catch (e) {
      if (e instanceof ConfirmKeyRefused) throw new LocalResetRefused("refused", e.message);
      throw e;
    }
    // By no device: done on the hub's machine, not confirmed on one (5.11).
    addNotice(db, admin, { event: "user.reset", by: null }, now.getTime());
    db.exec("COMMIT");
    return { revoked };
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}
