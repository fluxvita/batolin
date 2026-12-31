// A LAN hub handed over and retired (5.11 "移交中枢", step 4): past its hub.moved's exp the old hub
// stops for good, its certificate's private key and its hub-only state are removed, and one record
// is left in the hub's data directory, `handed-over.json`: `{network_id, epoch, to: {device_name,
// address, fingerprint}, at, exp}`, so a person sees this machine was a hub and whom it went to.
// The machine's own device is a member of the new hub meanwhile. A hub start here later makes a
// new network, removing the record first.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readOwnFile, replaceOwnFile } from "../../files.ts";
import { readHub } from "./hub-data.ts";

export const HANDED_OVER_FILE = "handed-over.json";

export interface HandedOver {
  network_id: string;
  /** The new hub's epoch. */
  epoch: number;
  to: { device_name: string | null; address: string | null; fingerprint: string | null };
  /** hub.moved's `at` and `exp`, Unix seconds. */
  at: number;
  exp: number;
}

/** The record of this hub's hand-over, from control.db's moved row; null when not moved. */
export function handedOverRecord(db: DatabaseSync, networkId: string): HandedOver | null {
  const row = db
    .prepare(
      `SELECT d.name AS device_name, h.address AS address, h.fingerprint AS fingerprint,
              h.moved_content AS content, h.exp AS exp
       FROM lan_handovers h LEFT JOIN devices d ON d.id = h.target_device
       WHERE h.state = 'moved' ORDER BY h.started_at DESC LIMIT 1`,
    )
    .get() as
    | {
        device_name: string | null;
        address: string | null;
        fingerprint: string | null;
        content: string | null;
        exp: number | null;
      }
    | undefined;
  if (row === undefined || row.content === null || row.exp === null) return null;
  const moved = JSON.parse(Buffer.from(row.content, "base64url").toString()) as {
    epoch: number;
    at: number;
  };
  return {
    network_id: networkId,
    epoch: moved.epoch,
    to: { device_name: row.device_name, address: row.address, fingerprint: row.fingerprint },
    at: moved.at,
    exp: row.exp,
  };
}

/**
 * How the hub in `dir` stands with handing over: `moving`, under way; or whom it went to, its key
 * gone since or not; null: it is this computer's still, or there never was one. Only looked at: that
 * hub may be running, and of an earlier version. Throws when its storage cannot be read.
 */
export function handingOver(dir: string): "moving" | HandedOver | null {
  const hub = readHub(dir);
  if (hub === null || !existsSync(join(dir, "control.db"))) return readHandedOver(dir);
  const db = new DatabaseSync(join(dir, "control.db"), { readOnly: true, timeout: 5_000 });
  try {
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'lan_handovers'").get();
    if (has === undefined) return null;
    const moving = db.prepare("SELECT 1 FROM lan_handovers WHERE state = 'moving'").get();
    return moving === undefined ? handedOverRecord(db, hub.file.network_id) : "moving";
  } finally {
    db.close();
  }
}

/** Whether this hub's hand-over is past its exp (Unix ms `now`): it is to retire. */
export function pastExp(db: DatabaseSync, now: number): boolean {
  const row = db
    .prepare("SELECT exp FROM lan_handovers WHERE state = 'moved' AND exp IS NOT NULL LIMIT 1")
    .get() as { exp: number } | undefined;
  return row !== undefined && row.exp * 1000 <= now;
}

export function writeHandedOver(dir: string, record: HandedOver): void {
  replaceOwnFile(dir, HANDED_OVER_FILE, `${JSON.stringify(record, null, 2)}\n`);
}

/** The record left here, or null (none, or not one of this form). */
export function readHandedOver(dir: string): HandedOver | null {
  try {
    const text = readOwnFile(`${dir}/${HANDED_OVER_FILE}`);
    if (text === null) return null;
    const r = JSON.parse(text) as HandedOver;
    return typeof r.network_id === "string" &&
      typeof r.epoch === "number" &&
      typeof r.at === "number" &&
      typeof r.exp === "number" &&
      typeof r.to === "object" &&
      r.to !== null
      ? r
      : null;
  } catch {
    return null;
  }
}
