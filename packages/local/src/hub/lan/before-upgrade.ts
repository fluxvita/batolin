// What this computer's hub was before an upgrade changes the form of its storage (4.13, decision
// 0066): kept in before-upgrade/hub/, so that the version before can restore it (hub restore, given
// the directory). What a restore reads and nothing else: hub.json, the certificate, its key and
// control.db. What waits in relay.db is not brought back by a restore, and is not kept.

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  copyDatabase,
  copyDir,
  dropCopy,
  type KeepOptions,
  numberOf,
  recordCopy,
  roomFor,
} from "../../before-upgrade.ts";
import { createOwnFile, readOwnFile, syncDirectory } from "../../files.ts";
import { BUSY_TIMEOUT_MS, checkDatabaseFiles, StoreError } from "../../sqlite.ts";
import { CERT_FILE, HUB_FILE, KEY_FILE, readHub } from "./hub-data.ts";
import { type HubSchema, hubSchema } from "./hub-schema.ts";

const NAME = "hub";
const CONTROL = "control.db";

/** The steps a hub's storage has had taken; null: there is no storage yet, or a part of it. */
export function stepsTaken(dir: string): HubSchema | null {
  const [control, relay] = [join(dir, CONTROL), join(dir, "relay.db")];
  if (!existsSync(control) || !existsSync(relay)) return null;
  const open = (path: string) => {
    checkDatabaseFiles(path);
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    return db;
  };
  const [c, r] = [open(control), open(relay)];
  try {
    const core = numberOf(c, "user_version");
    if (core === 0) return null;
    return { core, lan: lanSteps(c), relay: numberOf(r, "user_version") };
  } finally {
    r.close();
    c.close();
  }
}

const lanSteps = (db: DatabaseSync): number => {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'lan_schema'").get() as
    | { value: string }
    | undefined;
  return Number(row?.value ?? 0);
};

const PARTS = ["core", "lan", "relay"] as const;

/**
 * Keeps the hub in `dir`, whose lock the caller holds, if this batolin is about to change the form
 * of its storage. Whether it did. In the place of the copy there was, which goes once the new one is
 * whole. Throws, with nothing changed, when there is no room or it does not come out.
 */
export async function keepHubBefore(
  dir: string,
  /** `without`: its person does without a copy; what is there is of a version before that. */
  o: Omit<KeepOptions, "part"> & { steps?: HubSchema; without?: boolean },
): Promise<boolean> {
  const [has, wants] = [stepsTaken(dir), o.steps ?? hubSchema()];
  // One of a later batolin is left to be refused as it is opened.
  if (has === null || !PARTS.some((p) => has[p] < wants[p])) return false;
  if (o.without === true) {
    dropCopy(o.home, "hub");
    return false;
  }
  const into = copyDir(o.home);
  const temp = join(into, `${NAME}.${process.pid}.new`);
  try {
    // What one cut short left behind.
    for (const f of readdirSync(into)) {
      if (/^hub\.\d+\.(?:new|old)$/.test(f)) rmSync(join(into, f), { recursive: true });
    }
    const wal = statSync(join(dir, `${CONTROL}-wal`), { throwIfNoEntry: false })?.size ?? 0;
    roomFor(statSync(join(dir, CONTROL)).size + wal, into, o.free);
    mkdirSync(temp, { mode: 0o700 });
    for (const name of [HUB_FILE, CERT_FILE, KEY_FILE]) {
      const text = readOwnFile(join(dir, name));
      if (text === null) throw new Error(`${name} is missing`);
      createOwnFile(join(temp, name), text);
    }
    const db = new DatabaseSync(join(dir, CONTROL));
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      await copyDatabase(db, join(temp, CONTROL), has.core);
    } finally {
      db.close();
    }
    checkCopy(temp, has);
    const [to, old] = [join(into, NAME), join(into, `${NAME}.${process.pid}.old`)];
    if (existsSync(to)) renameSync(to, old);
    renameSync(temp, to);
    syncDirectory(into);
    const at = new Date((o.now ?? Date.now)()).toISOString();
    const from = HUB_STEPS[PARTS.map((p) => has[p]).join(".")] ?? null;
    recordCopy(o.home, "hub", { from, to: o.to, at });
    rmSync(old, { recursive: true, force: true });
    return true;
  } catch (err) {
    rmSync(temp, { recursive: true, force: true });
    if (err instanceof StoreError) throw err;
    throw new StoreError(
      `nothing was changed: the hub could not be copied before the upgrade: ${(err as Error).message}`,
    );
  }
}

/** Read back as a restore reads it: its files belong together, its storage has the same steps. */
function checkCopy(dir: string, has: HubSchema): void {
  if (readHub(dir) === null) throw new Error("the copy has no hub");
  const db = new DatabaseSync(join(dir, CONTROL), { readOnly: true });
  try {
    if (lanSteps(db) !== has.lan) throw new Error("the copy has another number of steps");
  } finally {
    db.close();
  }
}

/**
 * Which version a hub's storage is of, by its steps (core, lan, relay): it does not write it down.
 * Of several with the same the latest, as each of them opens it. From each release's own code.
 */
const HUB_STEPS: Readonly<Record<string, string>> = {
  ...{ "14.5.5": "0.2.0", "14.6.5": "0.2.3", "16.6.5": "0.2.4", "17.6.6": "0.3.0" },
  ...{ "18.6.6": "0.4.2", "20.10.6": "0.6.1", "20.11.6": "0.7.3" },
};
