// Whether the LAN hub in this data directory is still one to run (5.11 "这台设备已经属于别的中枢，
// 或者留着以前的中枢"): hub start, the hub started along with the local process, batolin start and
// doctor go by the same answer. A hub left from before, whose network this device is no longer
// in, would run with nobody connected to it.

import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Language } from "../cli/words/catalogue.ts";
import { sharedWords } from "../cli/words/shared.ts";
import { theRegistration, usableRegistrations } from "../cloud/registrations.ts";
import { readDeviceKey } from "../device-key.ts";
import { HUB_LOG, hubDir } from "../hub/lan/control.ts";
import { type Hub, readHub } from "../hub/lan/hub-data.ts";
import { BUSY_TIMEOUT_MS } from "../sqlite.ts";

/** A network this device is registered in. */
export interface Membership {
  /** Where its hub or cloud is, as registered (its origin). */
  origin: string;
  /** Null for the public cloud. */
  network_id: string | null;
  epoch: number | null;
}

/** What is in a hub's storage, for telling a person which hub it is. */
export interface HubContents {
  /** Devices registered and not revoked, this one included. */
  devices: number;
  /** How many of them are others than this device. */
  others: number;
  /** When one of the others last began a connection (Unix ms), or null: it may have stayed on. */
  others_seen: number | null;
  /** Whether this device's key is registered there and not revoked. */
  member: boolean;
  /** Whether it was handed over to another device, or is being. */
  handed_over: boolean;
}

export type Standing =
  /** No hub here. */
  | { state: "none" }
  /**
   * To be run. `member`: this device is one of its devices, so that it may connect to it; null
   * when that could not be read.
   */
  | { state: "ours"; member: boolean | null }
  /** Of another network than this device's, or an earlier epoch of it: not to be run. */
  | {
      state: "left";
      why: "network" | "epoch";
      network_id: string;
      last_run: number | null;
      contents: HubContents;
      joined: Membership;
    };

/** The networks this device is registered in, each registration that can be used (0043). */
export function memberships(home: string): Membership[] {
  return usableRegistrations(home).map(({ file: { origin, network_id, epoch } }) => ({
    origin,
    network_id: network_id ?? null,
    epoch: epoch ?? null,
  }));
}

/** The hub's storage looked into; null when it cannot be read. */
export function hubContents(home: string): HubContents | null {
  let db: DatabaseSync | null = null;
  try {
    // Only looked at: a key is made by what registers with it.
    const key = readDeviceKey(theRegistration(home).dir);
    const me = key.kind === "present" ? key.key.thumbprint : "";
    db = new DatabaseSync(join(hubDir(home), "control.db"), {
      readOnly: true,
      timeout: BUSY_TIMEOUT_MS,
    });
    const row = db
      .prepare(
        `SELECT count(*) AS devices, count(CASE WHEN id <> ?1 THEN 1 END) AS others,
                max(CASE WHEN id <> ?1 THEN last_seen END) AS others_seen,
                coalesce(max(id = ?1), 0) AS member
         FROM devices WHERE revoked_at IS NULL`,
      )
      .get(me) as Omit<HubContents, "member" | "handed_over"> & { member: number };
    const moved = db
      .prepare("SELECT 1 FROM lan_handovers WHERE state IN ('moving', 'moved') LIMIT 1")
      .get();
    return { ...row, member: row.member === 1, handed_over: moved !== undefined };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * Whether every non-revoked device recorded in the handed-over hub's storage is locally proven to
 * have moved to the new hub (`targetEpoch`, on `targetDevice`), with zero false positives (#1311):
 * - true only when control.db is readable, `targetDevice` is known, and every non-revoked device
 *   is either `targetDevice` (the successor hub's device) or a local registration of this computer
 *   already at `epoch >= targetEpoch` on `networkId`.
 * - false whenever another non-revoked device exists, this computer has not followed yet, or
 *   storage cannot be read.
 */
export function allDevicesFollowed(
  home: string,
  networkId: string,
  targetDevice: string | null | undefined,
  targetEpoch: number,
): boolean {
  if (typeof targetDevice !== "string" || targetDevice === "") return false;
  let db: DatabaseSync | null = null;
  let ids: string[];
  try {
    db = new DatabaseSync(join(hubDir(home), "control.db"), {
      readOnly: true,
      timeout: BUSY_TIMEOUT_MS,
    });
    ids = (
      db.prepare("SELECT id FROM devices WHERE revoked_at IS NULL").all() as { id: string }[]
    ).map((r) => r.id);
  } catch {
    return false;
  } finally {
    db?.close();
  }
  const followedHere = new Set<string>();
  for (const reg of usableRegistrations(home)) {
    if (reg.file.network_id !== networkId || (reg.file.epoch ?? 0) < targetEpoch) continue;
    if (typeof reg.file.device_id === "string" && reg.file.device_id !== "") {
      followedHere.add(reg.file.device_id);
    }
    const key = readDeviceKey(reg.dir);
    if (key.kind === "present") followedHere.add(key.key.thumbprint);
  }
  return ids.every((id) => id === targetDevice || followedHere.has(id));
}

/** Which devices take part in which lines, by the hub here; null when it cannot be read. */
export function linesTaken(home: string): { device: string; name: string; line: string }[] | null {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(join(hubDir(home), "control.db"), {
      readOnly: true,
      timeout: BUSY_TIMEOUT_MS,
    });
    return db
      .prepare(
        `SELECT d.id AS device, d.name AS name, l.line AS line
         FROM device_lines l JOIN devices d ON d.id = l.device
         WHERE d.revoked_at IS NULL ORDER BY d.name, l.line`,
      )
      .all() as unknown as { device: string; name: string; line: string }[];
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export function hubStanding(home: string): Standing {
  const dir = hubDir(home);
  let hub: Hub | null;
  try {
    hub = readHub(dir);
  } catch {
    // Its files do not agree: its own start says so.
    return { state: "ours", member: null };
  }
  if (hub === null) return { state: "none" };
  const { network_id, epoch } = hub.file;
  const joined = memberships(home);
  const here = joined.find((m) => m.network_id === network_id);
  if (here !== undefined && epoch >= (here.epoch ?? 0)) return { state: "ours", member: true };
  const contents = hubContents(home);
  const [other] = here === undefined ? joined : [here];
  if (other === undefined) return { state: "ours", member: contents?.member ?? null };
  // Handed over: it runs on until its hub.moved's exp, to tell the devices still to come. Its
  // storage not read (locked for a moment): not known to be left, so not kept from running.
  if (contents === null) return { state: "ours", member: null };
  if (contents.handed_over) return { state: "ours", member: false };
  return {
    state: "left",
    why: here === undefined ? "network" : "epoch",
    network_id,
    last_run: lastRun(dir),
    contents,
    joined: other,
  };
}

/** When the hub last ran, by what it last wrote (Unix ms); null when it has written nothing. */
export function lastRun(dir: string): number | null {
  const at = [HUB_LOG, ...["control.db", "relay.db"].flatMap((f) => [f, `${f}-wal`])].flatMap(
    (name) => {
      try {
        const s = statSync(join(dir, name));
        // Written to the -wal first; an empty one is made by whoever only looks into it.
        return name.endsWith("-wal") && s.size === 0 ? [] : [s.mtimeMs];
      } catch {
        return [];
      }
    },
  );
  return at.length === 0 ? null : Math.max(...at);
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** "1 device", "3 devices". */
export const devicesIn = (c: HubContents) => `${c.devices} device${c.devices === 1 ? "" : "s"}`;

/** What `s` is, in words: which hub was left here, and where this device belongs now. */
export function leftHub(s: Extract<Standing, { state: "left" }>, language: Language): string {
  const say = sharedWords(language);
  const devices = say("left_devices", { n: s.contents.devices });
  const known = s.last_run === null ? devices : say("left_ran", { date: day(s.last_run), devices });
  const its = { id: s.network_id, known, hub: s.joined.origin };
  return say(s.why === "network" ? "left_network" : "left_earlier", its);
}
