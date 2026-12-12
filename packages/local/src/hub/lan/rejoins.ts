// A device marked to join again (5.11 "移交中枢": a device that was offline through a hand-over
// and came back after its hub.moved expired, or one locked out by a hub.moved it cannot follow).
// device.rejoin, confirmed by the account that submitted it (the device's own, or the
// administrator's for another account's device), marks the device for 24 hours (a guardrail:
// the mark lets whoever holds the device key go through a join again, which a person still has
// to approve). While marked, the device may commit a join with `rejoin` (joining.ts): its key and
// its confirm key must be the ones the hub has for it, and the approval keeps its record as it
// is (its name, lines, subscriptions and confirm key), the mark cleared.

import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";
import { currentConfirmKey } from "./confirm-keys.ts";

/** The LAN chain's fifth step: devices marked for rejoining; joins that are rejoins. */
export const LAN_REJOINS = `
  CREATE TABLE lan_rejoins (
    device      TEXT PRIMARY KEY,
    proposal_id TEXT NOT NULL,
    marked_at   INTEGER NOT NULL,
    expires     INTEGER NOT NULL
  ) STRICT;
  ALTER TABLE lan_joins ADD COLUMN rejoin INTEGER NOT NULL DEFAULT 0;
`;

/** How long a mark lasts (5.11: initial value 24 hours, a guardrail). */
export const REJOIN_MARK_MS = 24 * 3600_000;

/** device.rejoin's parameters as the content holds them. */
export interface RejoinParams {
  device: string;
  /** Its name then, and its account (lan:<name>): what the confirmation page shows. */
  device_name: string;
  account: string;
}

const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

interface DeviceRow {
  id: string;
  user: string;
  name: string;
  revoked_at: string | null;
}

/** The administrator's user id (meta lan_admin; accounts.ts lanAdmin, not imported: a cycle). */
function adminOf(db: DatabaseSync): string | null {
  const r = db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
    | { value: string }
    | undefined;
  return r?.value ?? null;
}

/** The account name of user id `user` as lan:<name>, or null. */
function accountOf(db: DatabaseSync, user: string): string | null {
  const r = db.prepare("SELECT name FROM lan_accounts WHERE user_id = ?").get(user) as
    | { name: string }
    | undefined;
  return r === undefined ? null : `lan:${r.name}`;
}

/**
 * device.rejoin's parameters submitted by `by`, checked: exactly one of `device` (its id) or
 * `device_name` (a device of the submitter's own account); the device not revoked, with a confirm
 * key in force (the key a rejoin is checked against); submitted by its own account or by the
 * administrator (who names another account's device by its id only). Throws ControlError.
 */
export function checkRejoin(
  db: DatabaseSync,
  by: { user: string; device: string | null },
  params: Record<string, unknown>,
): RejoinParams {
  const keys = Object.keys(params);
  const byId = keys.length === 1 && keys[0] === "device" && typeof params["device"] === "string";
  const byName =
    keys.length === 1 && keys[0] === "device_name" && typeof params["device_name"] === "string";
  if (!byId && !byName) {
    throw new ControlError("bad_request", "device.rejoin takes {device} or {device_name}");
  }
  let d: DeviceRow | undefined;
  if (byId) {
    const id = params["device"] as string;
    if (!DEVICE_ID.test(id)) throw new ControlError("bad_request", "params.device is a device id");
    d = db.prepare("SELECT id, user, name, revoked_at FROM devices WHERE id = ?").get(id) as
      | DeviceRow
      | undefined;
  } else {
    // A name is the submitter's own account's: unique there among the devices not revoked.
    d = db
      .prepare(
        "SELECT id, user, name, revoked_at FROM devices WHERE user = ? AND name = ? AND revoked_at IS NULL",
      )
      .get(by.user, params["device_name"] as string) as DeviceRow | undefined;
  }
  const admin = adminOf(db) === by.user;
  // Not there, revoked, or another account's for anyone but the administrator: all alike, so
  // that a member cannot find out which ids are devices of others.
  if (d === undefined || d.revoked_at !== null || (d.user !== by.user && !admin)) {
    throw new ControlError("not_found", "no such device of yours");
  }
  // The administrator on another account's behalf only when that account has no other device
  // to submit it from (5.11).
  if (d.user !== by.user) {
    const others = db
      .prepare("SELECT 1 FROM devices WHERE user = ? AND id != ? AND revoked_at IS NULL")
      .get(d.user, d.id);
    if (others !== undefined) {
      throw new ControlError(
        "not_allowed",
        "that account has another device: have its person submit this from it",
      );
    }
  }
  if (currentConfirmKey(db, d.id) === null) {
    throw new ControlError(
      "not_allowed",
      "the device has no confirm key in force: it joins anew (batolin device join --lan)",
    );
  }
  const account = accountOf(db, d.user);
  if (account === null) throw new ControlError("not_found", "the device's account");
  return { device: d.id, device_name: d.name, account };
}

/** A confirmed device.rejoin carried out, in the confirmation's transaction: the device marked. */
export function markRejoin(
  db: DatabaseSync,
  proposalId: string,
  params: RejoinParams,
  now: number,
): void {
  const d = db.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(params.device) as
    | { revoked_at: string | null }
    | undefined;
  if (d === undefined || d.revoked_at !== null) {
    throw new ControlError("not_allowed", "the device is gone (or revoked)");
  }
  db.prepare(
    `INSERT INTO lan_rejoins (device, proposal_id, marked_at, expires) VALUES (?, ?, ?, ?)
     ON CONFLICT (device) DO UPDATE SET proposal_id = excluded.proposal_id,
       marked_at = excluded.marked_at, expires = excluded.expires`,
  ).run(params.device, proposalId, now, now + REJOIN_MARK_MS);
}

/**
 * Whether `device` is marked for rejoining now (unexpired, the device not revoked). Expired marks
 * are removed first.
 */
export function rejoinMarked(db: DatabaseSync, device: string, now: number): boolean {
  db.prepare("DELETE FROM lan_rejoins WHERE expires <= ?").run(now);
  return (
    db
      .prepare(
        `SELECT 1 FROM lan_rejoins r JOIN devices d ON d.id = r.device
         WHERE r.device = ? AND d.revoked_at IS NULL`,
      )
      .get(device) !== undefined
  );
}

/**
 * A rejoin's approval carried out, in the confirmation's transaction: the device still marked
 * (else the proposal fails), its mark cleared. Nothing else changes: its record, name, lines and
 * confirm key are as they were.
 */
export function rejoined(db: DatabaseSync, device: string, now: number): void {
  if (!rejoinMarked(db, device, now)) {
    throw new ControlError("not_allowed", "the device is not marked for rejoining (or not now)");
  }
  db.prepare("DELETE FROM lan_rejoins WHERE device = ?").run(device);
}

/** `device`'s mark removed (it is revoked), in the caller's transaction. */
export function clearRejoin(db: DatabaseSync, device: string): void {
  db.prepare("DELETE FROM lan_rejoins WHERE device = ?").run(device);
}

/** The account (user id) that owns `device`, for join.claim's check; null when there is none. */
export function ownerOf(db: DatabaseSync, device: string): string | null {
  const r = db.prepare("SELECT user FROM devices WHERE id = ?").get(device) as
    | { user: string }
    | undefined;
  return r?.user ?? null;
}
