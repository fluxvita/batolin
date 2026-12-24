// A LAN hub handed back to the machine it came from (5.11 "移回来"): the hub this machine handed
// over still tells the devices to come where the network went, until its hub.moved's exp. To take
// the network again, that hub is stopped and set aside (`hub/` renamed `hub.handed-over/`), so
// that the new one has `hub/`. Then either
//
//   - the hand-over fails or is given up: it is put back, and tells the devices again; or
//   - it is committed: with its own key it signs the very content the current hub signed, kept
//     with the new hub's hub.moved (`also`, GET /lan/moved), so that a device that still pins it
//     follows without joining again; then its key goes, and the rest.
//
// Each step looks at what is on the disk and may be done again with the same result (settle), so
// that one cut short is gone on with.

import { existsSync, lstatSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { checkOwnDir, readOwnFile, replaceOwnFile, syncDirectory } from "../../files.ts";
import { HANDOVER_FILE, readAcceptRecord } from "./accept-record.ts";
import { hubDir, lockPid, runningHub, stopHubProcess } from "./control.ts";
import {
  HANDED_OVER_FILE,
  type HandedOver,
  handedOverRecord,
  readHandedOver,
  writeHandedOver,
} from "./handed-over.ts";
import { HUB_FILE, KEY_FILE, readHub } from "./hub-data.ts";
import {
  atOf,
  expOf,
  type KeptMoved,
  keepMoved,
  MOVED_FILE,
  readKeptMoved,
  signSame,
} from "./kept-moved.ts";
import type { Moved } from "./moved.ts";
import { leaveRecord } from "./start.ts";

/** Where the hub handed over is set aside while this machine takes the network again (5.11). */
export const SET_ASIDE_DIR = "hub.handed-over";

export function setAsideDir(home: string): string {
  return join(home, SET_ASIDE_DIR);
}

/**
 * The hand-over of the hub in `dir`, when it was handed over; null when it was not. Only looked
 * at: that hub may be running. Throws when its storage cannot be read.
 */
export function handedOverHub(dir: string): HandedOver | null {
  if (!existsSync(join(dir, "control.db"))) return null;
  const hub = readHub(dir);
  if (hub === null) return null;
  const db = new DatabaseSync(join(dir, "control.db"), { readOnly: true, timeout: 5_000 });
  try {
    return handedOverRecord(db, hub.file.network_id);
  } finally {
    db.close();
  }
}

/** The devices the hub in `dir` has registered and not seen since `since` (Unix ms). */
export function notSeenSince(dir: string, since: number): { id: string; name: string }[] {
  const db = new DatabaseSync(join(dir, "control.db"), { readOnly: true, timeout: 5_000 });
  try {
    return db
      .prepare(
        `SELECT id, name FROM devices WHERE revoked_at IS NULL AND coalesce(last_seen, 0) < ?
         ORDER BY name, id`,
      )
      .all(since) as unknown as { id: string; name: string }[];
  } finally {
    db.close();
  }
}

/**
 * The hub handed over from here, and coming back for the second time in its hub.moved's life: the
 * devices off since before it first came back. They pin a certificate whose key is gone, and only
 * the record that goes with this hub brings them on: once it is gone, they join again.
 */
export function leftBehind(
  dir: string,
  now: number = Date.now(),
): { id: string; name: string; since: number }[] {
  const kept = readKeptMoved(dir);
  if (kept?.also === undefined || expOf(kept) * 1000 <= now) return [];
  const since = atOf(kept) * 1000;
  return notSeenSince(dir, since).map((d) => ({ ...d, since }));
}

/**
 * Whether what listens on `address`:`port` is the hub handed over from here, by its lock and its
 * answer, not by the port alone: set aside, it lets go of them, so they are not taken.
 */
export async function heldByHandedOver(
  home: string,
  address: string,
  port: number,
): Promise<boolean> {
  const dir = hubDir(home);
  const hub = readHub(dir);
  if (hub === null || hub.file.port !== port) return false;
  if (address !== "127.0.0.1" && address !== hub.file.listen.address) return false;
  return handedOverHub(dir) !== null && (await runningHub(dir)) !== null;
}

/** Whether there is a hub set aside in the data directory `home`. */
export function isSetAside(home: string): boolean {
  return checkOwnDir(setAsideDir(home));
}

/** `hub/` with no hub and no hand-over in it: nothing there to keep. */
function noHub(dir: string): boolean {
  return !existsSync(join(dir, HUB_FILE)) && !existsSync(join(dir, HANDOVER_FILE));
}

/**
 * Stops the hub handed over in `hub/` and sets it aside, with a record of its hand-over beside its
 * storage: until when its key may live is then known whatever comes of the storage. Done already:
 * nothing. Throws, with the hub where it was, when it does not stop.
 */
export async function setAside(
  home: string,
  stop: typeof stopHubProcess = stopHubProcess,
): Promise<void> {
  if (isSetAside(home)) return;
  const dir = hubDir(home);
  const stopped = await stop(dir);
  if (stopped.state === "timeout" || stopped.state === "unsure") {
    throw new Error(`the hub handed over from here did not stop (pid ${stopped.pid})`);
  }
  // Started again meanwhile (alongside a command): left alone, tried again by the person.
  if (lockPid(dir) !== null) throw new Error("the hub handed over from here was started again");
  const over = handedOverHub(dir);
  if (over === null) throw new Error("the hub here was not handed over");
  writeHandedOver(dir, over);
  renameSync(dir, setAsideDir(home));
  syncDirectory(home);
}

/**
 * Puts the hub set aside back in `hub/`, the new one's files being gone already. False when there
 * is none, or `hub/` has a hub or a hand-over in it.
 */
export function putBack(home: string): boolean {
  if (!isSetAside(home)) return false;
  const dir = hubDir(home);
  if (existsSync(dir)) {
    if (!noHub(dir) || lstatSync(dir).isSymbolicLink()) return false;
    // Only what an unfinished hand-over leaves: no hub was ever started in it.
    if (readdirSync(dir).length === 0) rmdirSync(dir);
    else rmSync(dir, { recursive: true });
  }
  renameSync(setAsideDir(home), dir);
  // A hub still there does not go by the record left when one is gone.
  if (existsSync(join(dir, HUB_FILE))) rmSync(join(dir, HANDED_OVER_FILE), { force: true });
  syncDirectory(home);
  return true;
}

/**
 * After the commit: the hub set aside signs the new hub's hub.moved (`moved`, checked), which is
 * kept with it before the key goes; then the key, then the rest. Past its exp it does not sign.
 */
function signAndRemove(home: string, moved: Moved, signs: boolean): void {
  const aside = setAsideDir(home);
  const dir = hubDir(home);
  keepMoved(dir, moved);
  const key = readOwnFile(join(aside, KEY_FILE));
  // No key: it signed, and was stopped before the rest was gone.
  if (key !== null && signs) {
    const kept = readKeptMoved(dir) as KeptMoved;
    // One signature by it is enough: signed again after a crash, it takes the earlier one's place.
    replaceOwnFile(
      dir,
      MOVED_FILE,
      `${JSON.stringify({ ...kept, also: [signSame(key, moved)] })}\n`,
    );
  }
  rmSync(join(aside, KEY_FILE), { force: true });
  syncDirectory(aside);
  rmSync(aside, { recursive: true, force: true });
  syncDirectory(home);
}

export type Settled = "none" | "waiting" | "put_back" | "signed" | "retired";

/**
 * Goes on with what is on the disk (5.11 "移回来", step 4), whatever was cut short: committed, the
 * hub set aside signs and goes; no hand-over in `hub/`, it is put back; one not yet committed, it
 * waits. Past its exp (Unix ms `now`), or when no exp can be read, it signs nothing and its key
 * goes, wherever it stands.
 */
export function settle(
  home: string,
  log: (line: string) => void = () => {},
  now: number = Date.now(),
): Settled {
  if (!isSetAside(home)) return "none";
  const dir = hubDir(home);
  const aside = setAsideDir(home);
  const over = readHandedOver(aside);
  const past = over === null || over.exp * 1000 <= now;
  // First, whatever keeps the rest from being done.
  if (past) rmSync(join(aside, KEY_FILE), { force: true });
  const record = readAcceptRecord(dir);
  if (
    record?.moved !== undefined &&
    (record.stage === "committed" || record.stage === "started") &&
    readHub(dir) !== null
  ) {
    signAndRemove(home, record.moved, !past);
    log("hub: the network is back here: the hub handed over from here is removed");
    return past ? "retired" : "signed";
  }
  if (past) leaveRecord(aside, over, log);
  if (putBack(home)) {
    log("hub: the network did not come back here: the hub handed over from here is as it was");
    return past ? "retired" : "put_back";
  }
  return past ? "retired" : "waiting";
}
