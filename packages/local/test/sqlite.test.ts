import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { openDatabase } from "../src/sqlite.ts";

// Opening a database another process is at (sqlite.ts).

/** Another process that locks the database at `path` for `ms`; resolves once it has it. */
function locked(path: string, ms: number): Promise<{ done: Promise<unknown> }> {
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1]);
    db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS held (x)");
    process.stdout.write("held");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.argv[2]));
    db.exec("COMMIT");
    db.close();`;
  const child = spawn(process.execPath, ["-e", script, path, String(ms)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const done = new Promise((r) => child.on("exit", r));
  return new Promise((resolve, reject) => {
    child.stdout.on("data", () => resolve({ done }));
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`exited ${code} without the lock`)));
  });
}

// Fails if a database another process has locked for a moment (hub status looking as the hub
// starts) is refused with "database is locked" instead of waited for: the hub would not start.
it("locked by another process for a moment: waited for", async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-sqlite-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "x.db");
  const migrations = ["CREATE TABLE a (x)"];
  openDatabase(path, { migrations }).close();
  const { done } = await locked(path, 700);
  const from = Date.now();
  let opened: string | null = null;
  try {
    openDatabase(path, { migrations }).close();
  } catch (e) {
    opened = (e as Error).message;
  }
  assert.equal(opened, null);
  assert.ok(Date.now() - from >= 300, "it was locked");
  await done;
});
