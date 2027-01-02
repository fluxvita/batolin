// The LAN hub's people (5.11 "人"): local accounts named `lan:<name>` (provider `lan`), the first
// of them the network's administrator. There is no admission list: only accounts made on the
// hub get in. Recorded in the LAN chain's own table and, like a public deployment's logins, in
// the core's users and user_ids (decision 0028: the core names collaborators through user_ids).
//
// What the hub's first start records (initNetwork): the administrator, the hub machine's own
// device and its confirmation key (made on the device first, 5.11 "人在场"), in one
// transaction. The machine's owner does this on the machine itself (it is the hub's data
// directory's owner): that is the approval.

import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Providers } from "../control/plane.ts";
import type { Admission } from "../device/auth.ts";
import type { MetaChain } from "../storage.ts";
import { LAN_NAME } from "./account-name.ts";
import { addLanUser, LAN, LanAccountError, lanAdmin, lanUser } from "./account-rows.ts";
import { LAN_ADMISSIONS, LAN_OWN_ADMISSIONS } from "./admissions.ts";
import { addConfirmKey, LAN_CONFIRM_KEYS } from "./confirm-keys.ts";
import { LAN_DEVICE_SCHEMAS } from "./device-schemas.ts";
import { LAN_HANDOVERS } from "./handover.ts";
import { LAN_JOINS } from "./joining.ts";
import { knownToAll, LAN_OPENINGS } from "./openings.ts";
import { LAN_PAIR_CODES } from "./pairing.ts";
import { LAN_REJOINS } from "./rejoins.ts";
import { LAN_KEPT_NAMES } from "./removal.ts";
import { LAN_RESET_CODES } from "./reset-codes.ts";

export { addLanUser, LAN, LAN_NAME, LanAccountError, lanAdmin, lanUser };

/** The LAN chain's first step: the local accounts. The administrator is in meta (`lan_admin`). */
const LAN_ACCOUNTS = `
  CREATE TABLE lan_accounts (
    user_id TEXT PRIMARY KEY REFERENCES users (id),
    name    TEXT NOT NULL UNIQUE,
    created TEXT NOT NULL
  ) STRICT;
`;

/**
 * A LAN hub's own chain beside the core's (decision 0028, as the public deployment's web chain),
 * counted in meta's lan_schema.
 */
export const LAN_CHAIN: MetaChain = {
  key: "lan_schema",
  name: "LAN",
  steps: [
    LAN_ACCOUNTS,
    LAN_CONFIRM_KEYS,
    LAN_JOINS,
    LAN_HANDOVERS,
    LAN_REJOINS,
    LAN_DEVICE_SCHEMAS,
    LAN_PAIR_CODES,
    LAN_RESET_CODES,
    LAN_OPENINGS,
    LAN_KEPT_NAMES,
    LAN_ADMISSIONS,
    LAN_OWN_ADMISSIONS,
  ],
};

/**
 * Records device `id` (its key's thumbprint) of `user`, in the caller's transaction. Refuses a
 * device already recorded.
 */
export function addLanDevice(
  db: DatabaseSync,
  d: { id: string; user: string; name: string; now?: Date },
): void {
  if (db.prepare("SELECT 1 FROM devices WHERE id = ?").get(d.id) !== undefined) {
    throw new LanAccountError(`device ${d.id} is already recorded`);
  }
  db.prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)").run(
    d.id,
    d.user,
    d.name,
    (d.now ?? new Date()).toISOString(),
  );
}

/**
 * The hub's first start (5.11 "中枢进程"): the administrator `admin`, the hub machine's own
 * device and its confirmation key's public JWK (`confirmKey`, made on the device before: "先生成
 * 再登记"), in one transaction. Refuses a network already initialized, or a key addConfirmKey
 * refuses; then nothing of it stays.
 */
export function initNetwork(
  db: DatabaseSync,
  o: { admin: string; device: { id: string; name: string; confirmKey: unknown }; now?: Date },
): { user: string } {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (lanAdmin(db) !== null) throw new LanAccountError("the network is already initialized");
    const user = addLanUser(db, o.admin, o.now);
    db.prepare("INSERT INTO meta (key, value) VALUES ('lan_admin', ?)").run(user);
    const { confirmKey, ...device } = o.device;
    const now = o.now === undefined ? {} : { now: o.now };
    addLanDevice(db, { ...device, user, ...now });
    // After the device: a key is registered to a device recorded.
    addConfirmKey(db, { device: device.id, jwk: confirmKey, ...now });
    knownToAll(db, device.id);
    db.exec("COMMIT");
    return { user };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** Who gets in on a LAN hub (5.11: no admission list): every local account, and only those. */
export function lanAdmission(db: DatabaseSync): Admission {
  const member = db.prepare("SELECT 1 FROM lan_accounts WHERE user_id = ?");
  const admits = (user: string) => member.get(user) !== undefined;
  return { admits, snapshot: () => admits };
}

/** A LAN hub's identity sources: its own accounts only, nothing to record. */
export const lanProviders: Providers = {
  known: (id) => id === LAN,
  record: () => {},
};
