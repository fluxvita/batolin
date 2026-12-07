import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LocalLog } from "../src/log.ts";
import { removeTree } from "./helpers.ts";

// The operational logs (the local process's, a builtin adapter's, 4.13): rotated past 1 MiB,
// one generation kept.

// Fails if a log past 1 MiB is not moved to .1 before the next write, or more than one
// generation is kept, or writeRaw changes the text it is given.
test("rotated past 1 MiB, one generation kept; writeRaw writes as given", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-log-")));
  t.after(() => removeTree(dir));
  const path = join(dir, "adapter-claude-code.log");
  const log = new LocalLog(path);
  const line = `${"x".repeat(1023)}\n`;
  for (let i = 0; i < 1025; i++) log.writeRaw(line);
  assert.ok(lstatSync(path).size > 1024 * 1024);
  assert.equal(existsSync(`${path}.1`), false, "not before it is past 1 MiB");
  log.writeRaw("after\n");
  assert.equal(readFileSync(path, "utf8"), "after\n", "the next write starts a new file");
  assert.ok(lstatSync(`${path}.1`).size > 1024 * 1024);
  for (let i = 0; i < 1025; i++) log.writeRaw(line);
  log.writeRaw("again\n");
  assert.equal(readFileSync(`${path}.1`, "utf8").startsWith("after\n"), true, "one kept");
  assert.equal(existsSync(`${path}.2`), false);
});
