// The fixed hook entry `<data directory>/bin/batolin` (4.13): what it says, when it is written and
// when it is left as it is, the ownership check of the paths it runs, and doctor's look at it.
// Temporary files only: the Node.js and entry file it points at here are stand-ins.

import assert from "node:assert/strict";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  hookEntryPath,
  hookEntryProblems,
  hookEntryScript,
  inTemporaryPlace,
  isHookEntryFile,
  readHookEntry,
  unsafePath,
  writeHookEntry,
} from "../src/hook-entry.ts";
import { VERSION } from "../src/version.ts";
import { assertNotRoot, writeFileSync } from "./helpers.ts";

assertNotRoot();

function tmp(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-entry-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A data directory and stand-ins for a Node.js and an entry file of batolin `version`. */
function rig(t: TestContext, version = VERSION) {
  const root = tmp(t);
  const home = join(root, "data");
  mkdirSync(home, { mode: 0o700 });
  const pkg = join(root, "pkg");
  mkdirSync(join(pkg, "dist", "cli"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@fluxvita/batolin", version }));
  const main = join(pkg, "dist", "cli", "main.js");
  writeFileSync(main, "");
  const node = join(root, "node");
  writeFileSync(node, "", { mode: 0o755 });
  return { root, home, node, main };
}

const safe = () => null;

describe("the entry's text", () => {
  // Fails if the entry does not set BATOLIN_HOME and run the Node.js and entry file by absolute
  // paths in single quotes (a quote as '\''), or what it runs cannot be read back from it.
  it("BATOLIN_HOME, then exec node main; read back", (t) => {
    const r = rig(t);
    const text = hookEntryScript("/d a't", { node: "/n'n", main: "/m m" });
    assert.match(text, /^#!\/bin\/sh\n/);
    assert.ok(text.includes("BATOLIN_HOME='/d a'\\''t'\nexport BATOLIN_HOME\n"), text);
    assert.ok(text.includes(`exec '/n'\\''n' '/m m' "$@"\n`), text);
    writeHookEntry(r.home, r, undefined, safe);
    assert.deepEqual(readHookEntry(r.home), { node: r.node, main: r.main });
    assert.equal(isHookEntryFile(hookEntryPath(r.home)), true);
    assert.equal(isHookEntryFile(r.main), false);
  });
});

describe("writing the entry", () => {
  // Fails if the entry is not written executable, only by its owner, in a bin/ only its owner can
  // enter; is written again when nothing changed; or is not rewritten when its target changes.
  it("written once per change; bin/ and the entry the owner's alone", (t) => {
    const r = rig(t);
    assert.deepEqual(writeHookEntry(r.home, r, undefined, safe), { written: true, unsafe: null });
    assert.equal(statSync(join(r.home, "bin")).mode & 0o777, 0o700);
    assert.equal(statSync(hookEntryPath(r.home)).mode & 0o777, 0o700);
    assert.deepEqual(writeHookEntry(r.home, r, undefined, safe), { written: false, unsafe: null });
    const other = join(r.root, "node2");
    writeFileSync(other, "", { mode: 0o755 });
    assert.equal(writeHookEntry(r.home, { ...r, node: other }, undefined, safe).written, true);
    assert.equal(readHookEntry(r.home)?.node, other);
  });

  // Fails if a target that fails the ownership check replaces an entry that is there (it must be
  // kept as it was), or is not written when there is no entry yet (the hooks could not run at
  // all); or either case does not say why.
  it("an unsafe target: the entry kept; a first entry written all the same", (t) => {
    const r = rig(t);
    const unsafe = (path: string) => (path === r.node ? `${r.node} is writable by others` : null);
    const first = writeHookEntry(r.home, r, undefined, unsafe);
    assert.deepEqual(first, { written: true, unsafe: `${r.node} is writable by others` });
    const before = readFileSync(hookEntryPath(r.home), "utf8");
    const other = join(r.root, "node2");
    writeFileSync(other, "", { mode: 0o755 });
    const again = writeHookEntry(r.home, { ...r, node: other }, undefined, (p) =>
      p === other ? "bad" : null,
    );
    assert.deepEqual(again, { written: false, unsafe: "bad" });
    assert.equal(readFileSync(hookEntryPath(r.home), "utf8"), before, "kept as it was");
  });

  // Fails if a directory group or others may write, above the file, is not named; or a file not
  // there passes.
  it("unsafePath: the first path group or others may write", (t) => {
    const r = rig(t);
    const open = join(r.root, "open");
    mkdirSync(join(open, "in"), { recursive: true });
    chmodSync(open, 0o777);
    const file = join(open, "in", "node");
    writeFileSync(file, "");
    assert.match(unsafePath(file) ?? "", new RegExp(`^${open} is writable by group or other`));
    assert.match(unsafePath(join(r.root, "nowhere")) ?? "", /is not there/);
  });
});

describe("doctor's look at the entry", () => {
  // Fails if doctor says nothing when there is no entry, its Node.js or entry file is gone, it
  // runs another version than this command line, or it runs from a temporary place; each with
  // batolin start as what to do.
  it("missing, gone, another version, a temporary place: warnings naming batolin start", (t) => {
    const r = rig(t, "0.0.1-other");
    assert.match(hookEntryProblems(r.home).join("\n"), /no hook entry .*: run batolin start/);
    writeHookEntry(r.home, r, undefined, safe);
    const found = hookEntryProblems(r.home).join("\n");
    assert.match(found, /runs batolin 0\.0\.1-other, this command line is .*: run batolin start/);
    // The stand-ins are in the temporary directory: a session's npx batolin would be too.
    assert.match(found, /in a temporary place or a package runner's cache/);
    rmSync(r.node);
    assert.match(hookEntryProblems(r.home).join("\n"), /runs a Node\.js that is gone/);
  });

  // Fails if a path of a package runner's cache or of the temporary directory is not told apart
  // from an installed one.
  it("inTemporaryPlace: npx's cache and the temporary directory", () => {
    assert.equal(inTemporaryPlace("/home/a/.npm/_npx/1a2b/node_modules/x/cli/main.js"), true);
    assert.equal(inTemporaryPlace(join(tmpdir(), "x", "main.js")), true);
    assert.equal(
      inTemporaryPlace("/usr/local/lib/node_modules/@fluxvita/batolin/dist/cli/main.js"),
      false,
    );
    assert.equal(
      inTemporaryPlace("/home/a/.local/share/fnm/node-versions/v26.1.0/installation/bin/node"),
      false,
    );
  });
});
