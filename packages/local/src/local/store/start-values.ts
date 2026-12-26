// The values of start.env that launches used to keep in the store (4.8, up to 0.4.0): taken out as
// the store is first opened by a version that keeps digests, and then cleared from the file, where
// SQLite leaves what was changed or deleted in free pages and in the log beside it.

import { randomBytes } from "node:crypto";
import { statfsSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type Digest,
  digestWith,
  specWithoutValues,
  withoutValues,
} from "../../launcher/start-env.ts";
import { StoreError } from "../../sqlite.ts";

/** Why the file still has old values: no room (so many MB are needed), or what SQLite said. */
export type NotCleared = { why: "space"; mb: number } | { why: "failed"; message: string };

type Text = string | null;

/**
 * Puts the digests in the place of the values, and makes the row with their salt: in the transaction
 * of the migration that brings the table. `isNew`: the store was made just now, and never had any.
 */
export function takeOutValues(db: DatabaseSync, isNew: boolean): void {
  const salt = randomBytes(32);
  const digest = digestWith(salt);
  const start = (v: Text) => (v === null ? null : withoutValues(v, digest));
  // What is written over goes from its page as well.
  db.exec("PRAGMA secure_delete = ON");
  const seat = db.prepare(
    "UPDATE launcher_seats SET last_start = ?, last_launch_start = ? WHERE rowid = ?",
  );
  const seats = db
    .prepare("SELECT rowid AS id, last_start AS a, last_launch_start AS b FROM launcher_seats")
    .all() as { id: number; a: Text; b: Text }[];
  for (const { id, a, b } of seats) seat.run(start(a), start(b), id);
  const launch = db.prepare("UPDATE launcher_launches SET start = ?, run_spec = ? WHERE rowid = ?");
  const launches = db
    .prepare("SELECT rowid AS id, start AS a, run_spec AS b FROM launcher_launches")
    .all() as { id: number; a: string; b: Text }[];
  for (const { id, a, b } of launches) {
    // Not to be read as a fingerprint: emptied, never left as it is (LauncherRecords).
    launch.run(start(a) ?? "", b === null ? null : specWithoutValues(b, a, digest), id);
  }
  const row = db.prepare("INSERT INTO start_values (id, salt, to_clear) VALUES (1, ?, ?)");
  row.run(salt, isNew ? 0 : 1);
}

export class StartValues {
  readonly digest: Digest;
  private readonly db: DatabaseSync;
  /** The last try did not clear them, and why. */
  private last: NotCleared | null = null;

  constructor(db: DatabaseSync) {
    this.db = db;
    const { salt } = this.row();
    this.digest = digestWith(salt);
  }

  private row(): { salt: Uint8Array; to_clear: number } {
    const row = this.db.prepare("SELECT salt, to_clear FROM start_values").get();
    if (row === undefined) throw new StoreError("the store has no salt for its launch records");
    return row as { salt: Uint8Array; to_clear: number };
  }

  /** Whether the file may still have old values in it. */
  get toClear(): boolean {
    return this.row().to_clear === 1;
  }

  /** Why they were not cleared at the last try; null when they were, or none was made. */
  get notCleared(): NotCleared | null {
    return this.last;
  }

  /** The size of the store, in bytes: how long clearing takes goes by it. */
  get bytes(): number {
    const one = (name: string) =>
      Number(Object.values(this.db.prepare(`PRAGMA ${name}`).get() as object)[0]);
    return one("page_count") * one("page_size");
  }

  /**
   * Writes the store anew without its free pages, and empties the log beside it. Everything waits
   * for it: about a second for 50 MB, three for 500. Not in a transaction.
   */
  clear(free: (dir: string) => number = freeBytes): NotCleared | null {
    if (!this.toClear) return null;
    this.last = this.tryClear(free);
    return this.last;
  }

  private tryClear(free: (dir: string) => number): NotCleared | null {
    const { db } = this;
    try {
      // Once in a temporary file and once in the log, before it takes the old one's place.
      const need = 2 * this.bytes;
      const path = db.location();
      if (path !== null && free(dirname(path)) < need) {
        return { why: "space", mb: Math.ceil(need / 1_000_000) };
      }
      db.exec("VACUUM");
      const log = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
      if (log.busy !== 0) return { why: "failed", message: "the store is in use" };
      db.exec("UPDATE start_values SET to_clear = 0");
      return null;
    } catch (error) {
      return { why: "failed", message: (error as Error).message };
    }
  }
}

function freeBytes(dir: string): number {
  const { bavail, bsize } = statfsSync(dir);
  return bavail * bsize;
}
