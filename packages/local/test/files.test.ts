import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  appendOwnFile,
  createOwnFile,
  openOwnFile,
  readOwnFile,
  UnsafeFileError,
} from "../src/files.ts";
import { assertNotRoot, removeTree } from "./helpers.ts";

assertNotRoot();

const PROBE = fileURLToPath(new URL("./fixtures/open-own-files.ts", import.meta.url));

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

  // Fails if a read ends with an error because its file is being removed or replaced just then, says
  // that there is none, or gives what was before though the new one has come; or if a file with a
  // second name, or a write to one that is going, passes with it. (How many links there are is
  // simulated: Linux shows none for a moment, others never.)
  it("a file being removed or replaced as it is read", (t) => {
    const f = join(scratch(t), "f");
    writeFileSync(f, "old");
    let looks = 0;
    const links = (of: (look: number) => number) => (fd: number) =>
      Object.assign(fstatSync(fd), { nlink: of(++looks) });
    assert.equal(
      readOwnFile(
        f,
        links(() => 0),
      ),
      "old",
      "still there after every try",
    );
    assert.ok(looks > 1, "tried again first");
    looks = 0;
    const replaced = links((look) => {
      if (look > 1) return 1;
      rmSync(f);
      writeFileSync(f, "new");
      return 0;
    });
    assert.equal(readOwnFile(f, replaced), "new");
    const removed = links(() => {
      rmSync(f);
      return 0;
    });
    assert.equal(readOwnFile(f, removed), null, "gone at the next try");
    writeFileSync(f, "x");
    unsafe(
      () =>
        readOwnFile(
          f,
          links(() => 2),
        ),
      /has 2 hard links/,
    );
    unsafe(
      () => openOwnFile(f, constants.O_WRONLY, 0o600, undefined, { stat: links(() => 0) }),
      /has 0 hard links/,
    );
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

  // Fails if a FIFO left in the data directory blocks the open (and the whole event loop)
  // instead of being refused at once. Each probe runs in a child process with a timeout, so a
  // blocking open is a killed child, not a hung test run.
  it("refuses a FIFO without blocking", (t) => {
    const dir = scratch(t);
    for (const name of ["local.pid", "local.log", "hook-settings.json"]) {
      const fifo = join(dir, name);
      execFileSync("mkfifo", [fifo]);
      const r = spawnSync(process.execPath, [PROBE, fifo], { encoding: "utf8", timeout: 5000 });
      assert.equal(r.signal, null, `${name}: the open blocked`);
      const out = JSON.parse(r.stdout) as Record<string, { ok?: unknown; error?: string }>;
      assert.match(out["read"]?.error ?? "", /is not a regular file/, `${name}: read`);
      assert.match(out["append"]?.error ?? "", /is not a regular file/, `${name}: append`);
      assert.deepEqual(out["create"], { ok: false }, `${name}: create does not open it`);
    }
  });
});
