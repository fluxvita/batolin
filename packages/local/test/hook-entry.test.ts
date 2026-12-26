// The fixed hook entry `<data directory>/bin/batolin` (4.13): what it says, when it is written and
// when it is left as it is, the ownership check of the paths it runs, and doctor's look at it.
// Temporary files only: the Node.js and entry file it points at here are stand-ins.

import assert from "node:assert/strict";
import {
  chmodSync,
  chownSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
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
  othersMayWrite,
  readHookEntry,
  type Unsafe,
  unsafePath,
  unsafeText,
  writeHookEntry,
} from "../src/hook-entry.ts";
import { localParts } from "../src/local/process.ts";
import { VERSION } from "../src/version.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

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

const why = (u: Unsafe | null) => (u === null ? "" : unsafeText(u, "en"));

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
    const bad = (path: string): Unsafe => ({ path, how: "writable", mode: "777" });
    const unsafe = (path: string) => (path === r.node ? bad(path) : null);
    const first = writeHookEntry(r.home, r, undefined, unsafe);
    assert.deepEqual(first, { written: true, unsafe: bad(r.node) });
    const before = readFileSync(hookEntryPath(r.home), "utf8");
    const other = join(r.root, "node2");
    writeFileSync(other, "", { mode: 0o755 });
    const again = writeHookEntry(r.home, { ...r, node: other }, undefined, (p) =>
      p === other ? bad(p) : null,
    );
    assert.deepEqual(again, { written: false, unsafe: bad(other) });
    assert.equal(readFileSync(hookEntryPath(r.home), "utf8"), before, "kept as it was");
  });

  // Fails if hooks whose Node.js or entry file is gone stay broken because the new target fails the
  // check (an upgrade of Node.js on such a computer); or if an entry that still runs, one that
  // cannot be looked at, or one whose new target is not there either, is touched.
  it("an unsafe target: written over an entry whose own is gone, and no other", (t) => {
    const r = rig(t);
    const bad = (path: string): Unsafe => ({ path, how: "writable", mode: "775" });
    const file = (name: string) => {
      const dir = join(r.root, name);
      mkdirSync(dir);
      writeFileSync(join(dir, "node"), "", { mode: 0o755 });
      return join(dir, "node");
    };
    const [old, next] = [file("26.1"), file("26.2")];
    const again = (node: string) => writeHookEntry(r.home, { ...r, node }, undefined, bad).written;
    writeHookEntry(r.home, { ...r, node: old }, undefined, bad);
    assert.equal(again(next), false, "the old one is there");
    chmodSync(join(r.root, "26.1"), 0o000);
    assert.equal(again(next), false, "it cannot be told that it is gone");
    chmodSync(join(r.root, "26.1"), 0o700);
    rmSync(join(r.root, "26.1"), { recursive: true });
    assert.equal(again(join(r.root, "26.2", "none")), false, "nothing to run there");
    const done = writeHookEntry(r.home, { ...r, node: next }, undefined, bad);
    assert.deepEqual(done, { written: true, unsafe: bad(next) }, "written, and said all the same");
    assert.equal(readHookEntry(r.home)?.node, next);
    // The entry file gone, the same.
    rmSync(r.main);
    const main = join(r.root, "main2.js");
    writeFileSync(main, "");
    assert.equal(writeHookEntry(r.home, { node: next, main }, undefined, bad).written, true);
  });

  // Fails if macOS's group admin, whose members can write anywhere by sudo, counts as others; or if
  // anything more is let through with it: others, another group, another system.
  it("othersMayWrite: all but macOS's group admin alone", () => {
    const may = (mode: number, gid: number, on: NodeJS.Platform) =>
      othersMayWrite({ mode: 0o40000 | mode, gid }, on);
    assert.equal(may(0o775, 80, "darwin"), false);
    assert.equal(may(0o755, 20, "darwin"), false);
    assert.equal(may(0o777, 80, "darwin"), true, "others too");
    assert.equal(may(0o757, 80, "darwin"), true, "others");
    assert.equal(may(0o775, 20, "darwin"), true, "another group");
    assert.equal(may(0o775, 80, "linux"), true, "another system");
  });

  // Fails if, with Homebrew's Node.js (its Cellar writable by the group admin), doctor warns, or the
  // entry stays at the Node.js of before an upgrade; or if what belongs to somebody else, or is
  // writable by all, passes for being in that group.
  it("Homebrew's Node.js upgraded: the entry follows, and doctor does not warn", (t) => {
    if (process.platform !== "darwin" || process.getgroups?.().includes(80) !== true) {
      t.skip("for a macOS account of the group admin");
      return;
    }
    const base = [tmpdir(), process.cwd()]
      .map((d) => realpathSync(d))
      .find((d) => unsafePath(d) === null);
    if (base === undefined) {
      t.skip("no directory here passes the ownership check by itself");
      return;
    }
    const root = realpathSync(mkdtempSync(join(base, ".bl-entry-brew-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const cellar = join(root, "Cellar");
    mkdirSync(cellar);
    chownSync(cellar, -1, 80);
    chmodSync(cellar, 0o775);
    const node = (version: string) => {
      mkdirSync(join(cellar, version));
      writeFileSync(join(cellar, version, "node"), "", { mode: 0o755 });
      return join(cellar, version, "node");
    };
    const main = join(root, "main.js");
    writeFileSync(main, "");
    const home = join(root, "data");
    mkdirSync(home, { mode: 0o700 });
    const [old, next] = [node("26.1"), node("26.2")];
    assert.deepEqual(writeHookEntry(home, { node: old, main }), { written: true, unsafe: null });
    assert.deepEqual(writeHookEntry(home, { node: next, main }), { written: true, unsafe: null });
    assert.equal(readHookEntry(home)?.node, next);
    assert.doesNotMatch(hookEntryProblems("en", home).join("\n"), /ownership check/);
    assert.match(why(unsafePath(next, 1)), /is owned by/, "whoever the group is");
    chmodSync(cellar, 0o777);
    assert.match(why(unsafePath(next)), /is writable by group or other \(mode 777\)/);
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
    assert.match(why(unsafePath(file)), new RegExp(`^${open} is writable by group or other`));
    assert.match(why(unsafePath(join(r.root, "nowhere"))), /is not there/);
  });

  // Fails if a file of another user's, who can change what the entry runs, passes. Seen from a user
  // that is not this one, this one's file is another's; root's never is.
  it("unsafePath: another user's", (t) => {
    const r = rig(t);
    const uid = process.getuid?.() ?? -1;
    const found = unsafePath(r.node, uid + 1);
    assert.deepEqual(found, { path: r.node, how: "owned", uid: String(uid) });
    assert.equal(why(found), `${r.node} is owned by uid ${uid}`);
    assert.equal(unsafeText(found as Unsafe, "zh"), `${r.node} 属于别的用户（uid ${uid}）`);
    assert.equal(unsafePath("/bin/sh", uid + 1), null, "root's");
  });
});

describe("doctor's look at the entry", () => {
  // Fails if doctor says nothing when there is no entry, its Node.js or entry file is gone, it
  // runs another version than this command line, or it runs from a temporary place; each with
  // batolin start as what to do.
  it("missing, gone, another version, a temporary place: warnings naming batolin start", (t) => {
    const r = rig(t, "0.0.1-other");
    assert.match(hookEntryProblems("en", r.home).join("\n"), /no hook entry .*: run batolin start/);
    writeHookEntry(r.home, r, undefined, safe);
    const found = hookEntryProblems("en", r.home).join("\n");
    assert.match(found, /runs batolin 0\.0\.1-other, this command line is .*: run batolin start/);
    // The stand-ins are in the temporary directory: a session's npx batolin would be too.
    assert.match(found, /in a temporary place or a package runner's cache/);
    rmSync(r.node);
    assert.match(hookEntryProblems("en", r.home).join("\n"), /runs a Node\.js that is gone/);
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

describe("after review: links, line breaks, atomic writes", () => {
  // Fails if a Node.js that is a symbolic link, in a safe directory, to a file in a directory
  // others may write passes the check (the entry runs that file).
  it("unsafePath: a link's target directories are checked too", (t) => {
    // The link must sit on a path that passes by itself, or that is what is reported: a base
    // that does (the temporary directory is 1777 on Linux, so it may not).
    const base = [tmpdir(), process.cwd()]
      .map((d) => realpathSync(d))
      .find((d) => unsafePath(d) === null);
    if (base === undefined) {
      t.skip("no directory here passes the ownership check by itself");
      return;
    }
    const root = realpathSync(mkdtempSync(join(base, ".bl-entry-link-")));
    chmodSync(root, 0o700);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const open = join(root, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const real = join(open, "node");
    writeFileSync(real, "", { mode: 0o755 });
    const link = join(root, "node-link");
    symlinkSync(real, link);
    assert.equal(unsafePath(root), null, "the link's own path passes");
    assert.match(why(unsafePath(link)), new RegExp(`^${open} is writable by group or other`));
  });

  // Fails if paths holding a line break cannot be read back from the entry (doctor, hook print
  // and hook install would say there is none).
  it("a path with a line break: read back", (t) => {
    const r = rig(t);
    const node = join(r.root, "no\nde");
    writeFileSync(node, "", { mode: 0o755 });
    writeHookEntry(r.home, { node, main: r.main }, undefined, safe);
    assert.deepEqual(readHookEntry(r.home), { node, main: r.main });
  });

  // Fails if the entry is written over in place rather than as a new file renamed over it (a hook
  // running meanwhile could read it half-written): its inode must change, no temporary is left.
  it("rewritten as a new file renamed over it", (t) => {
    const r = rig(t);
    writeHookEntry(r.home, r, undefined, safe);
    const before = statSync(hookEntryPath(r.home)).ino;
    const other = join(r.root, "node2");
    writeFileSync(other, "", { mode: 0o755 });
    writeHookEntry(r.home, { ...r, node: other }, undefined, safe);
    assert.notEqual(statSync(hookEntryPath(r.home)).ino, before);
    assert.deepEqual(
      readdirSync(join(r.home, "bin")).filter((n) => n !== "batolin"),
      [],
      "no temporary file left",
    );
  });

  // Fails if an entry that is a symbolic link or has another hard link is written through, or
  // doctor does not say to delete it (batolin start could not write over it either).
  it("an entry that is a link or hard-linked: not written over; doctor says delete it", (t) => {
    const r = rig(t);
    mkdirSync(join(r.home, "bin"), { mode: 0o700 });
    const elsewhere = join(r.root, "elsewhere");
    writeFileSync(elsewhere, "#!/bin/sh\n", { mode: 0o700 });
    symlinkSync(elsewhere, hookEntryPath(r.home));
    assert.throws(() => writeHookEntry(r.home, r, undefined, safe));
    assert.equal(readFileSync(elsewhere, "utf8"), "#!/bin/sh\n", "not written through");
    assert.match(
      hookEntryProblems("en", r.home).join("\n"),
      /is a symbolic link.*delete it, then run batolin start/,
    );
    rmSync(hookEntryPath(r.home));
    writeHookEntry(r.home, r, undefined, safe);
    linkSync(hookEntryPath(r.home), join(r.root, "second-name"));
    assert.match(hookEntryProblems("en", r.home).join("\n"), /has 2 hard links.*delete it/);
  });

  // Fails if the paths that fail the ownership check are not reported when other problems are
  // (another version here): 4.13 asks doctor to name the path.
  it("doctor names the unsafe path alongside other problems", (t) => {
    const r = rig(t, "0.0.1-other");
    writeHookEntry(r.home, r, undefined, safe);
    chmodSync(r.root, 0o777);
    const found = hookEntryProblems("en", r.home).join("\n");
    assert.match(found, /runs batolin 0\.0\.1-other/);
    assert.match(found, /does not pass the ownership check.*writable by group or other/);
    const chinese = hookEntryProblems("zh", r.home).join("\n");
    assert.match(chinese, /归属检查没有通过：同组的人或者别的用户能改 \S+（权限 777）/);
    assert.doesNotMatch(chinese, /writable|group/);
  });
});

describe("the local process and the entry (4.13 degraded hook_entry_unsafe)", () => {
  // Fails if a local process whose Node.js fails the ownership check, or whose entry is a link it
  // will not write over, does not record degraded hook_entry_unsafe; or one with nothing wrong
  // does.
  it("recorded when the target is unsafe or the entry cannot be written", async (t) => {
    const r = rig(t);
    const open = join(r.root, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const node = join(open, "node");
    writeFileSync(node, "", { mode: 0o755 });
    const start = async (target: { node: string; main: string }) => {
      const sb = new Sandbox(t);
      mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
      const local = inProcessWithStore(t, sb, (store) => ({
        ...localParts(sb.paths, store, () => {}),
        hookEntry: target,
      }));
      return { sb, local };
    };
    const unsafe = await start({ node, main: r.main });
    await unsafe.local.start(identity(unsafe.sb.home));
    const degraded = (l: typeof unsafe.local) =>
      l.store?.events().filter((e) => e.type === "degraded" && e.reason === "hook_entry_unsafe") ??
      [];
    assert.equal(degraded(unsafe.local).length, 1);
    assert.ok(readHookEntry(unsafe.sb.home), "a first entry written all the same");
    const linked = await start({ node: r.node, main: r.main });
    mkdirSync(join(linked.sb.home, "bin"), { mode: 0o700 });
    symlinkSync(join(r.root, "nowhere"), hookEntryPath(linked.sb.home));
    await linked.local.start(identity(linked.sb.home));
    assert.equal(degraded(linked.local).length, 1, "the link is not written over: recorded");
  });
});
