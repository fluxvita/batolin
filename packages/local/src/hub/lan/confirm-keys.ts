// The confirm keys a LAN hub has registered (5.11 "人在场"): one P-256 public key per device at a
// time, the key a person signs confirmations with. The hub keeps public keys only; the private
// key stays on the device, under its owner's passphrase (confirm-key.json).
//
// A device's key is registered with the device (the hub's own at its first start, a joining
// device at its approval), in the same transaction; it is changed only by a reset (5.11 "忘了口
// 令"), which revokes the old key and registers the new one at once. A revoked key stays as a
// row, revoked_at set: what it signed and the hub has not carried out is void with it. The
// account a key is for is its device's (devices.user), not kept twice.

import type { DatabaseSync } from "node:sqlite";
import { addNotice } from "../device/notices.ts";
import { JwsError, type PublicJwk, publicKey, thumbprint } from "../jws.ts";

/**
 * Tells all the devices of `device`'s account that its confirm key was registered or revoked
 * (5.11: confirm_key.added, confirm_key.revoked), in the caller's transaction.
 */
function tell(
  db: DatabaseSync,
  device: string,
  event: string,
  now: Date,
  by: string | null,
  more: Record<string, unknown> = {},
): void {
  const d = db.prepare("SELECT user, name FROM devices WHERE id = ?").get(device) as
    | { user: string; name: string }
    | undefined;
  if (d === undefined) return;
  addNotice(db, d.user, { event, device_name: d.name, by, ...more }, now.getTime());
}

/** The LAN chain's second step: the confirm keys, at most one in force per device. */
export const LAN_CONFIRM_KEYS = `
  CREATE TABLE confirm_keys (
    id         INTEGER PRIMARY KEY,
    device     TEXT NOT NULL REFERENCES devices (id),
    thumbprint TEXT NOT NULL UNIQUE,
    jwk        TEXT NOT NULL,
    created    TEXT NOT NULL,
    revoked_at TEXT
  ) STRICT;
  CREATE UNIQUE INDEX confirm_keys_current ON confirm_keys (device) WHERE revoked_at IS NULL;
`;

/** A confirm key that cannot be registered: what is wrong, in words for a person. */
export class ConfirmKeyRefused extends Error {}

/** The checked JWK and its RFC 7638 thumbprint (the key must be a P-256 public key). */
function checked(jwk: unknown): { jwk: PublicJwk; thumbprint: string } {
  try {
    const { jwk: clean } = publicKey(jwk);
    return { jwk: clean, thumbprint: thumbprint(clean) };
  } catch (e) {
    if (e instanceof JwsError) throw new ConfirmKeyRefused(`not a confirm key: ${e.message}`);
    throw e;
  }
}

/** The device must be recorded and not revoked. */
function liveDevice(db: DatabaseSync, device: string): void {
  const r = db.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(device) as
    | { revoked_at: string | null }
    | undefined;
  if (r === undefined) throw new ConfirmKeyRefused(`there is no device ${device}`);
  if (r.revoked_at !== null) throw new ConfirmKeyRefused(`device ${device} is revoked`);
}

/** A key registered before (any device's, revoked or not) is not taken again. */
function unused(db: DatabaseSync, key: { thumbprint: string }): void {
  if (db.prepare("SELECT 1 FROM confirm_keys WHERE thumbprint = ?").get(key.thumbprint)) {
    throw new ConfirmKeyRefused("this confirm key is registered already (a key is one device's)");
  }
}

function insert(
  db: DatabaseSync,
  device: string,
  key: { jwk: PublicJwk; thumbprint: string },
  now: Date,
  by: string | null,
  said: { how?: string; restored?: true } = {},
): void {
  const before = db.prepare("SELECT 1 FROM confirm_keys WHERE device = ?").get(device);
  db.prepare("INSERT INTO confirm_keys (device, thumbprint, jwk, created) VALUES (?, ?, ?, ?)").run(
    device,
    key.thumbprint,
    JSON.stringify(key.jwk),
    now.toISOString(),
  );
  // Which device's, which key, and whether it is its first: the device that has just made it need
  // not be warned of it (5.11).
  const more = {
    device_id: device,
    key: key.thumbprint,
    first: before === undefined,
    ...said,
  };
  tell(db, device, "confirm_key.added", now, by, more);
}

/**
 * Registers `jwk` as device `device`'s confirm key, in the caller's transaction (the device's own
 * registration). Refused: not a P-256 public key ({kty, crv, x, y} and nothing else), a device
 * not recorded or revoked, a device that has a key in force (a new one only by a reset:
 * replaceConfirmKey), a key registered before (any device's, revoked or not). Its thumbprint.
 */
export function addConfirmKey(
  db: DatabaseSync,
  o: { device: string; jwk: unknown; now?: Date; by?: string | null; how?: "first" },
): { thumbprint: string } {
  const key = checked(o.jwk);
  liveDevice(db, o.device);
  if (currentConfirmKey(db, o.device) !== null) {
    throw new ConfirmKeyRefused(
      `device ${o.device} has a confirm key already: only a reset replaces it`,
    );
  }
  unused(db, key);
  const said = o.how === undefined ? {} : { how: o.how };
  insert(db, o.device, key, o.now ?? new Date(), o.by ?? null, said);
  return { thumbprint: key.thumbprint };
}

/**
 * A reset's change of key (5.11 "忘了口令"), in the caller's transaction: the device's key in force
 * (if any) revoked and `jwk` registered. For the reset paths only. Refused as addConfirmKey,
 * except for the key in force. `how`, `restored` (as a hub was restored, decision 0052): said in
 * its notice. Its thumbprint.
 */
export function replaceConfirmKey(
  db: DatabaseSync,
  o: {
    device: string;
    jwk: unknown;
    now?: Date;
    by?: string | null;
    how?: "reset_code";
    restored?: true;
  },
): { thumbprint: string } {
  const key = checked(o.jwk);
  liveDevice(db, o.device);
  // Every check before anything changes: a refusal leaves the key in force in force.
  unused(db, key);
  const now = o.now ?? new Date();
  revokeConfirmKeysOfDevice(db, o.device, now, o.by ?? null);
  insert(db, o.device, key, now, o.by ?? null, {
    ...(o.how && { how: o.how }),
    ...(o.restored && { restored: true }),
  });
  return { thumbprint: key.thumbprint };
}

/** Device `device`'s confirm key in force, or null. */
export function currentConfirmKey(
  db: DatabaseSync,
  device: string,
): { thumbprint: string; jwk: PublicJwk } | null {
  const r = db
    .prepare("SELECT thumbprint, jwk FROM confirm_keys WHERE device = ? AND revoked_at IS NULL")
    .get(device) as { thumbprint: string; jwk: string } | undefined;
  return r === undefined ? null : { thumbprint: r.thumbprint, jwk: JSON.parse(r.jwk) as PublicJwk };
}

/**
 * Revokes device `device`'s key in force, in the caller's transaction: the device's revocation
 * (5.11: the confirm key goes with the device), where the control plane calls it inside the
 * transaction that revokes the device (ControlPlaneOptions.revokingIn). How many were revoked
 * (0 or 1).
 */
export function revokeConfirmKeysOfDevice(
  db: DatabaseSync,
  device: string,
  now = new Date(),
  by: string | null = null,
): number {
  const n = Number(
    db
      .prepare("UPDATE confirm_keys SET revoked_at = ? WHERE device = ? AND revoked_at IS NULL")
      .run(now.toISOString(), device).changes,
  );
  if (n > 0) tell(db, device, "confirm_key.revoked", now, by);
  return n;
}

/**
 * Revokes every key in force of account `user`'s devices (user.reset, 5.11 "忘了口令"), in the
 * caller's transaction. How many were revoked.
 */
export function revokeConfirmKeysOfUser(
  db: DatabaseSync,
  user: string,
  now = new Date(),
  by: string | null = null,
): number {
  const revoked = db
    .prepare(
      `UPDATE confirm_keys SET revoked_at = ?
       WHERE revoked_at IS NULL AND device IN (SELECT id FROM devices WHERE user = ?)
       RETURNING device`,
    )
    .all(now.toISOString(), user) as { device: string }[];
  for (const r of revoked) tell(db, r.device, "confirm_key.revoked", now, by);
  return revoked.length;
}
