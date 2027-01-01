// A short hold on something two processes read, change and write back: the command line and the local
// process, say. SQLite's own lock on an empty file of the data directory: the system keeps it, and a
// process that dies, however it dies, holds nothing any more. So nobody judges whether a lock was
// left behind, by a pid that may be another's by now.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createOwnFile, readOwnFile } from "./files.ts";

/** Waited for this long (initial value): what is done under it takes milliseconds. */
export const HELD_MS = 2000;

/**
 * Runs `fn` while nobody else holds `name` of the data directory; throws when it cannot be had.
 * `fn` is not to wait for anything.
 */
export function whileHeld<T>(home: string, name: string, fn: () => T, ms = HELD_MS): T {
  const path = join(home, name);
  // Ours, and no link (4.2): SQLite would follow one.
  if (!createOwnFile(path, "")) readOwnFile(path);
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = ${ms}`);
    try {
      db.exec("BEGIN IMMEDIATE");
    } catch (err) {
      throw new Error(`${path} is held by another process: ${(err as Error).message}`);
    }
    return fn();
  } finally {
    // Ends the transaction, in which nothing was written.
    db.close();
  }
}
