import assert from "node:assert/strict";
import {
  closeSync,
  constants,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  appendOwnFile,
  createOwnFile,
  openOwnFile,
  readOwnFile,
  UnsafeFileError,
} from "../src/files.ts";
import { assertNotRoot, removeTree } from "./helpers.ts";

assertNotRoot();

function scratch(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-f-")));
  t.after(() => removeTree(dir));
  return dir;
}

function unsafe(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (err: unknown) => err instanceof UnsafeFileError && pattern.test(err.message));
}

describe("files in the data directory", () => {
  // Fails if a plain own file cannot be created, appended to and read.
  it("creates, appends to and reads its own files", (t) => {
    const f = join(scratch(t), "f");
    assert.equal(readOwnFile(f), null);
    assert.equal(createOwnFile(f, "a"), true);
    assert.equal(createOwnFile(f, "b"), false, "exclusive");
    appendOwnFile(f, "c");
    assert.equal(readOwnFile(f), "ac");
  });

  // Fails if a symbolic link is followed when reading, appending or creating.
  it("never follows a symbolic link", (t) => {
    const dir = scratch(t);
    const target = join(dir, "elsewhere");
    writeFileSync(target, "secret");
    symlinkSync(target, join(dir, "f"));
    unsafe(() => readOwnFile(join(dir, "f")), /is a symbolic link/);
    unsafe(() => appendOwnFile(join(dir, "f"), "x"), /is a symbolic link/);
    assert.equal(createOwnFile(join(dir, "f"), "x"), false);
    symlinkSync(join(dir, "nowhere"), join(dir, "dangling"));
    assert.equal(createOwnFile(join(dir, "dangling"), "x"), false, "not created through it");
    assert.equal(readFileSync(target, "utf8"), "secret");
  });

  // Fails if a file with a second hard link (it may be someone else's name for it) is accepted.
  it("refuses a file with more than one hard link", (t) => {
    const dir = scratch(t);
    writeFileSync(join(dir, "f"), "x");
    linkSync(join(dir, "f"), join(dir, "g"));
    unsafe(() => readOwnFile(join(dir, "f")), /has 2 hard links/);
    unsafe(() => appendOwnFile(join(dir, "f"), "y"), /has 2 hard links/);
  });

  // Fails if a file owned by another user is accepted (simulated with another euid).
  it("refuses a file owned by another user", (t) => {
    const f = join(scratch(t), "f");
    writeFileSync(f, "x");
    const euid = process.geteuid?.() ?? 0;
    unsafe(() => openOwnFile(f, constants.O_RDONLY, 0o600, euid + 1), /is owned by uid/);
    closeSync(openOwnFile(f, constants.O_RDONLY));
  });

  // Fails if a directory in the file's place is accepted.
  it("refuses something that is not a regular file", (t) => {
    const d = join(scratch(t), "d");
    mkdirSync(d);
    unsafe(() => readOwnFile(d), /is not a regular file/);
  });
});
