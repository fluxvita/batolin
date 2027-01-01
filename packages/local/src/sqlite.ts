// Opening a SQLite database in a checked data directory (decision 0002, "local storage"; the
// cloud's databases the same way, decision 0009): through node:sqlite, in WAL mode with
// synchronous=FULL, plus fullfsync on macOS (fsync there does not flush the drive's cache);
// every setting read back, and the schema migrated by PRAGMA user_version. A database newer
// than the code, a setting that did not take or a file that fails its check is a refusal to
// start.

import { type BigIntStats, lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createOwnFile } from "./files.ts";
import { UnsafeHomeError } from "./home.ts";

/** How long a write waits for another connection's write lock before it fails. */
export const BUSY_TIMEOUT_MS = 5000;

/** The database cannot be used: a refusal to start, with the reason. */
export class StoreError extends UnsafeHomeError {}

export interface OpenDatabaseOptions {
  /** The schema, as an ordered list of migrations: user_version counts those applied. */
  migrations: readonly string[];
  /** macOS fullfsync (default on); off only to measure what it costs. */
  fullfsync?: boolean;
  /** Test-only: runs between checking the files and opening them. */
  afterCheck?: () => void;
  /** Test-only: runs inside a migration's transaction, after its statements, before COMMIT. */
  midMigration?: (version: number) => void;
  /**
   * Runs once the database is open and checked, before its migrations: a schema of another
   * shape converted to this one's (the cloud's single migration chain, decision 0028).
   */
  beforeMigrate?: (db: DatabaseSync) => void;
  /** Runs right after the migration to `version`, in its transaction: what SQL cannot do of it. */
  withMigration?: (db: DatabaseSync, version: number) => void;
}

/**
 * Opens (creating if needed) the database at `path`, checks its files, sets and reads back its
 * pragmas, confirms the file opened is the one checked, and migrates it. Throws StoreError
 * with the reason.
 */
export function openDatabase(path: string, options: OpenDatabaseOptions): DatabaseSync {
  const checked = checkFiles(path);
  options.afterCheck?.();
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path);
  } catch (err) {
    throw new StoreError(`cannot open ${path}: ${(err as Error).message}`);
  }
  try {
    const file = (
      db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]
    ).find((d) => d.name === "main")?.file;
    const opened = file === undefined || file === "" ? null : lstatSync(file, { bigint: true });
    if (opened === null || opened.dev !== checked.dev || opened.ino !== checked.ino) {
      throw new StoreError(`the store opened is not ${path} as checked (${file ?? "no file"})`);
    }
    const macos = process.platform === "darwin";
    const fullfsync = macos && options.fullfsync !== false;
    // First, for the next takes a lock too: another process at it (the cloud's administrator
    // commands beside the running cloud, hub status as the hub starts) is waited for, a few
    // seconds, instead of failing at once with "database is locked".
    setPragma(db, "busy_timeout", String(BUSY_TIMEOUT_MS), BUSY_TIMEOUT_MS);
    setPragma(db, "journal_mode", "WAL", "wal");
    setPragma(db, "synchronous", "FULL", 2);
    setPragma(db, "foreign_keys", "ON", 1);
    if (macos) {
      setPragma(db, "fullfsync", fullfsync ? "ON" : "OFF", fullfsync ? 1 : 0);
      setPragma(db, "checkpoint_fullfsync", fullfsync ? "ON" : "OFF", fullfsync ? 1 : 0);
    }
    options.beforeMigrate?.(db);
    migrate(db, path, options.migrations, (version) => {
      options.withMigration?.(db, version);
      options.midMigration?.(version);
    });
    // SQLite opened (or created) -wal and -shm itself, after the check: check them again
    // under the same rules, so one planted in between is not kept in use.
    checkExisting(path, ["-wal", "-shm"]);
  } catch (err) {
    db.close();
    throw err instanceof StoreError
      ? err
      : new StoreError(`cannot set up ${path}: ${(err as Error).message}`);
  }
  return db;
}

/** Test-only: what a pragma reads back is replaced, to check that a mismatch is refused. */
export const sqliteFaults: {
  readBack: ((name: string, value: unknown) => unknown) | null;
} = { readBack: null };

/** Sets a pragma and reads it back; throws StoreError if the value did not take. */
export function setPragma(
  db: DatabaseSync,
  name: string,
  value: string,
  expect: string | number,
): void {
  db.exec(`PRAGMA ${name} = ${value}`);
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
  const read = row === undefined ? undefined : Object.values(row)[0];
  const got = sqliteFaults.readBack === null ? read : sqliteFaults.readBack(name, read);
  if (got !== expect) {
    throw new StoreError(`PRAGMA ${name} is ${JSON.stringify(got)} after setting it to ${value}`);
  }
}

/** Applies the migrations not yet applied; refuses a database newer than this code. */
export function migrate(
  db: DatabaseSync,
  path: string,
  migrations: readonly string[],
  midMigration?: (version: number) => void,
): void {
  runSteps(db, path, {
    steps: migrations,
    count: () => {
      const version = Number(
        (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
      );
      if (version > migrations.length) {
        throw new StoreError(
          `${path} has schema version ${version}, newer than this batolin knows (${migrations.length}); ` +
            "it was written by a newer version",
        );
      }
      return version;
    },
    ran: (version) => {
      midMigration?.(version);
      db.exec(`PRAGMA user_version = ${version}`);
    },
    named: "version",
  });
}

/**
 * Runs the steps of a migration chain from its count on, all of them in one transaction: they are
 * done together or the database stays as it was. One commit also means one wait for the disk
 * instead of one for each step (a new store took seconds on a slow disk, #607). So no step may
 * hold what a transaction cannot: VACUUM, a transaction of its own, PRAGMA foreign_keys.
 */
export function runSteps(
  db: DatabaseSync,
  path: string,
  chain: {
    steps: readonly string[];
    /** How many have run; throws StoreError for a count this code does not know. */
    count: () => number;
    /** Right after a step: writes down that `version` of them have run. */
    ran: (version: number) => void;
    /** For the message of a step that fails: "version", "LAN version". */
    named: string;
  },
): void {
  if (chain.count() === chain.steps.length) return;
  let next: number | null = null;
  db.exec("BEGIN IMMEDIATE");
  try {
    // Read again under the lock: another process may have run them while this one waited for it.
    for (let v = chain.count(); v < chain.steps.length; v++) {
      next = v + 1;
      db.exec(chain.steps[v] as string);
      chain.ran(next);
    }
    db.exec("COMMIT");
  } catch (err) {
    // SQLite ends the transaction itself after some errors (a full disk).
    if (db.isTransaction) db.exec("ROLLBACK");
    if (next === null) throw err;
    throw new StoreError(
      `migrating ${path} to ${chain.named} ${next} failed: ${(err as Error).message}`,
    );
  }
}

const SIDE_FILES = ["", "-wal", "-shm"] as const;

/** Checks the files of a database there may be, as before opening it (openDatabase). */
export function checkDatabaseFiles(path: string): void {
  checkExisting(path, SIDE_FILES);
}

/**
 * Checks a database's files before SQLite opens them. node:sqlite opens by path and takes no
 * descriptor, so the open itself cannot use O_NOFOLLOW: instead each file that exists must be
 * a regular file owned by the effective user with one link (no symbolic link, FIFO or hard
 * link left there), and a missing database is created first with createOwnFile. Between this
 * check and the open only the same user can change the files (the directory passed its 4.2
 * check): a guardrail, not a boundary. Returns the database file's identity.
 */
function checkFiles(path: string): { dev: bigint; ino: bigint } {
  checkExisting(path, SIDE_FILES);
  try {
    createOwnFile(path, ""); // an empty file is an empty SQLite database
  } catch (err) {
    throw new StoreError(`cannot create ${path}: ${(err as Error).message}`);
  }
  try {
    const st = lstatSync(path, { bigint: true });
    return { dev: st.dev, ino: st.ino };
  } catch (err) {
    throw new StoreError(`cannot inspect ${path}: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
}

/**
 * Each of `path` + suffix that exists must be a regular file (not a symbolic link, FIFO, …)
 * owned by the effective user, with one link.
 */
function checkExisting(path: string, suffixes: readonly string[]): void {
  const euid = process.geteuid?.() ?? -1;
  for (const suffix of suffixes) {
    const file = `${path}${suffix}`;
    let st: BigIntStats;
    try {
      st = lstatSync(file, { bigint: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new StoreError(`cannot inspect ${file}: ${(err as NodeJS.ErrnoException).code ?? err}`);
    }
    if (!st.isFile()) throw new StoreError(`${file} is not a regular file`);
    if (st.uid !== BigInt(euid))
      throw new StoreError(`${file} is owned by uid ${st.uid}, not by uid ${euid}`);
    if (st.nlink !== 1n) throw new StoreError(`${file} has ${st.nlink} hard links; expected 1`);
  }
}
