// What a store was before an upgrade changed its form (4.13; decision 0066): kept in
// before-upgrade/ in the data directory, so that `batolin local go-back` can put it back for the
// version before. Made before the first step; without it nothing is changed.
// about.json says of each part (this computer's, the hub's) which versions and when: they change
// their form in different versions, and one kept anew leaves the other as it is.

import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  mkdirSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import {
  checkOwnDir,
  createOwnFile,
  openOwnFile,
  readOwnFile,
  replaceOwnFile,
  syncDirectory,
} from "./files.ts";
import { BUSY_TIMEOUT_MS, checkDatabaseFiles, StoreError } from "./sqlite.ts";

export const BEFORE_UPGRADE = "before-upgrade";
/** Where what there was at a going back is put, for as long (go-back.ts). */
export const AFTER_UPGRADE = "after-upgrade";
const ABOUT = "about.json";
/** How long a copy is kept (initial value). */
export const COPY_KEPT_MS = 14 * 24 * 60 * 60 * 1000;
/** As much as this times what is to be written has to be free. */
const ROOM = 1.2;

export type Part = "local" | "hub";
export interface About {
  /** The version it was before, and the one that changed its form; null: not known. */
  from: string | null;
  to: string;
  /** RFC 3339. */
  at: string;
  /** Its person was told that it is there (batolin start). */
  told?: true;
  /**
   * Of what a going back put aside: it may be all there is of that hub (go-back.ts), so it is not
   * deleted by itself. `unfinished`: no hub was restored; `unclear`: not known; `elsewhere`: not
   * known, and this computer is of another network now.
   */
  left?: "unfinished" | "unclear" | "elsewhere";
}
const LEFT: readonly unknown[] = ["unfinished", "unclear", "elsewhere"];

/** No room for the copy: what `batolin start` says in its own words, with how much is missing. */
export class NoRoomError extends StoreError {
  readonly missing: number;
  constructor(missing: number) {
    super(`${NO_ROOM}${missing} more bytes are needed: make room, then run batolin start`);
    this.missing = missing;
  }
}
/** Refuses when there is not room for `size` bytes, and some over, at `dir`. */
export function roomFor(size: number, dir: string, free: (path: string) => number = bytesFree) {
  const missing = Math.ceil(size * ROOM - free(dir));
  if (missing > 0) throw new NoRoomError(missing);
}

/** What is said of `part`'s copy, now that it is there; of the other nothing changes. */
export function recordCopy(
  home: string,
  part: Part,
  about: About,
  dir: string = BEFORE_UPGRADE,
): void {
  const all = { ...aboutCopies(home, dir), [part]: about };
  replaceOwnFile(copyDir(home, dir), ABOUT, `${JSON.stringify(all, null, 2)}\n`);
}

const NO_ROOM = "nothing was changed: no room for a copy of the data before the upgrade, ";
/** How much was missing, from what a local process that did not start wrote; null: not that. */
export function missingRoom(said: string): number | null {
  const at = said.indexOf(NO_ROOM);
  const n = at < 0 ? null : /^(\d+) more bytes/.exec(said.slice(at + NO_ROOM.length));
  return n === null ? null : Number(n[1]);
}

/** Whether what a process that did not start wrote is that no copy could be made, for whatever cause. */
export const copyFailed = (said: string): boolean =>
  said.includes(NO_COPY) || missingRoom(said) !== null;
const NO_COPY = "could not be copied before the upgrade: ";

/** Until when a copy made `at` is kept: RFC 3339. */
export const keptUntil = (at: string): string =>
  new Date(Date.parse(at) + COPY_KEPT_MS).toISOString();

/** Which copies there are, by part. */
export function aboutCopies(
  home: string,
  dir: string = BEFORE_UPGRADE,
): Partial<Record<Part, About>> {
  const path = join(home, dir);
  if (!checkOwnDir(path)) return {};
  const v = parseJson(readOwnFile(join(path, ABOUT)) ?? "");
  if (!v.ok || typeof v.value !== "object" || v.value === null) return {};
  const out: Partial<Record<Part, About>> = {};
  for (const part of ["local", "hub"] as const) {
    const its = (v.value as Record<string, unknown>)[part] as Partial<About> | undefined;
    if (typeof its?.at === "string" && typeof its.to === "string")
      out[part] = {
        ...{ from: typeof its.from === "string" ? its.from : null, to: its.to, at: its.at },
        ...(its.told === true ? { told: true } : {}),
        ...(LEFT.includes(its.left) ? { left: its.left } : {}),
      };
  }
  return out;
}

export interface KeepOptions {
  home: string;
  part: Part;
  /** This version. */
  to: string;
  now?: () => number;
  /** Bytes free; tests say how many. */
  free?: (path: string) => number;
}

/**
 * Keeps the database at `path` as `name` of the copy, if this batolin is about to change its form:
 * when it has some of the `steps` and not all. Whether it did. In the place of the copy there was,
 * which goes once the new one is there. Page by page, by SQLite's own backup: what is written ahead
 * is in it, and nothing is numbered anew. Read back before it counts: it opens, it is whole, and has
 * the same steps. Throws, with nothing left behind, when there is no room or it does not come out.
 */
export async function keepBeforeSteps(
  path: string,
  name: string,
  steps: number,
  o: KeepOptions,
): Promise<boolean> {
  checkDatabaseFiles(path);
  if (!existsSync(path)) return false;
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const has = numberOf(db, "user_version");
    if (has === 0 || has >= steps) return false;
    const dir = copyDir(o.home);
    const size = numberOf(db, "page_count") * numberOf(db, "page_size");
    roomFor(size, dir, o.free);
    await copyDatabase(db, join(dir, name), has);
    const at = new Date((o.now ?? Date.now)()).toISOString();
    const from = versionOf(db, has);
    recordCopy(o.home, o.part, { from, to: o.to, at });
    return true;
  } catch (err) {
    if (err instanceof StoreError) throw err;
    throw new StoreError(`nothing was changed: the data ${NO_COPY}${(err as Error).message}`);
  } finally {
    db.close();
  }
}

/**
 * The database of `db` as the one file `to`, which counts once it is read back whole with `steps`
 * steps. Page by page: nothing in it is numbered anew.
 */
export async function copyDatabase(db: DatabaseSync, to: string, steps: number): Promise<void> {
  const temp = `${to}.${process.pid}.new`;
  const drop = () => {
    for (const side of ["", "-journal", "-wal", "-shm"]) rmSync(`${temp}${side}`, { force: true });
  };
  drop();
  try {
    // Made by this process alone, for its owner only, before SQLite writes into it.
    if (!createOwnFile(temp, "")) throw new Error(`${temp} is there already`);
    await backup(db, temp);
    const copy = new DatabaseSync(temp);
    try {
      if (numberOf(copy, "user_version") !== steps)
        throw new Error("it has another number of steps");
      const { quick_check } = copy.prepare("PRAGMA quick_check(1)").get() as {
        quick_check: string;
      };
      if (quick_check !== "ok") throw new Error(`it is not whole: ${quick_check}`);
      // One file, nothing beside it that would have to go along.
      copy.exec("PRAGMA journal_mode = DELETE");
    } finally {
      copy.close();
    }
    const fd = openOwnFile(temp, constants.O_RDWR);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, to);
    syncDirectory(dirname(to));
  } finally {
    drop();
  }
}

export const numberOf = (db: DatabaseSync, pragma: string) =>
  Number(Object.values(db.prepare(`PRAGMA ${pragma}`).get() as object)[0]);

/**
 * The version that last ran on this store: by its run log (from 0.7.0 on), or by its steps. Of
 * several with as many steps the latest: each of them opens it. Null: not known.
 */
function versionOf(db: DatabaseSync, steps: number): string | null {
  try {
    const r = db
      .prepare(
        "SELECT setup_json ->> 'message' AS v FROM events WHERE type = 'process_started' ORDER BY seq DESC LIMIT 1",
      )
      .get() as { v: unknown } | undefined;
    if (typeof r?.v === "string") return r.v;
  } catch {
    // Another store than this computer's, or one from before the run log had it.
  }
  return LOCAL_STEPS[steps] ?? null;
}

/** How many steps `local.db` has in the versions that do not write down which they are. */
const LOCAL_STEPS: Readonly<Record<number, string>> = {
  ...{ 37: "0.1.0", 42: "0.2.0", 43: "0.2.1", 48: "0.2.2", 52: "0.2.3", 55: "0.2.4" },
  ...{ 61: "0.3.0", 66: "0.4.0", 67: "0.4.2", 69: "0.5.1", 71: "0.6.1" },
};

/** The directory of the copies, made if it is not there. */
export function copyDir(home: string, dir: string = BEFORE_UPGRADE): string {
  const path = join(home, dir);
  if (!checkOwnDir(path)) {
    mkdirSync(path, { mode: 0o700 });
    syncDirectory(home);
  }
  return path;
}

function bytesFree(path: string): number {
  const { bavail, bsize } = statfsSync(path);
  return bavail * bsize;
}

/** What each part of a copy is made of, beside about.json. */
const MADE_OF: Record<Part, readonly string[]> = {
  local: ["local.db", "config.json"],
  // And what a going back made of it (hub/lan/go-back.ts).
  hub: ["hub", "hub-to-restore", "going-back.json"],
};

/** Takes out the parts kept for longer than COPY_KEPT_MS, but for what may be all there is. */
export function dropOldCopies(home: string, now: number = Date.now()): void {
  for (const dir of [BEFORE_UPGRADE, AFTER_UPGRADE]) {
    const all = aboutCopies(home, dir);
    const old = (["local", "hub"] as const).filter((p) => {
      if (all[p]?.left !== undefined) return false;
      const at = Date.parse(all[p]?.at ?? "");
      return Number.isFinite(at) && now - at >= COPY_KEPT_MS;
    });
    dropParts(home, dir, old);
  }
}

/** Takes out all of them: what somebody deleted is in them still (4.13). Whether there were any. */
export function dropCopies(home: string): boolean {
  const there = [BEFORE_UPGRADE, AFTER_UPGRADE].filter((dir) => checkOwnDir(join(home, dir)));
  for (const dir of there) rmSync(join(home, dir), { recursive: true });
  return there.length > 0;
}

/** Takes out `part` of what was put aside by a going back. */
export function dropAside(home: string, part: Part): void {
  if (checkOwnDir(join(home, AFTER_UPGRADE))) dropParts(home, AFTER_UPGRADE, [part]);
}

/** Takes out `part` of the copy: an upgrade without one leaves nothing to go back to. */
export function dropCopy(home: string, part: Part): void {
  if (aboutCopies(home)[part] !== undefined) dropParts(home, BEFORE_UPGRADE, [part]);
}

function dropParts(home: string, dir: string, parts: readonly Part[]): void {
  if (parts.length === 0) return;
  const path = join(home, dir);
  const left = aboutCopies(home, dir);
  for (const p of parts) delete left[p];
  if (Object.keys(left).length === 0) {
    rmSync(path, { recursive: true });
    return;
  }
  // First what it says: a copy without that is none.
  replaceOwnFile(path, ABOUT, `${JSON.stringify(left, null, 2)}\n`);
  for (const p of parts)
    for (const name of MADE_OF[p]) rmSync(join(path, name), { recursive: true, force: true });
}
