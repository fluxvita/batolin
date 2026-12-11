// The command installed from a checkout (scripts/cli-shim.ts, decision record 0015), run as a
// person would: `node scripts/cli-install.ts` and `cli-uninstall.ts` with a temporary home, and
// the shim they write run by sh. Nothing touches the real ~/.local/bin or ~/.batolin.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CLI_MAIN, install, MARKER, nodeTooOld, REPO, renderShim, SHIM_GONE } from "../cli-shim.ts";

type T = { after: (fn: () => void) => void };

/** A temporary home, its default bin directory, and the scripts run with it. */
function sandbox(t: T) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-cli-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, ".local", "bin");
  /** A PATH with the system directories (sh, ls) and `extra` before them. */
  const path = (...extra: string[]) => [...extra, "/usr/bin", "/bin"].join(":");
  const run = (script: string, args: string[] = [], pathValue = path()) =>
    spawnSync(process.execPath, [join(REPO, "scripts", script), ...args], {
      encoding: "utf8",
      env: { HOME: home, PATH: pathValue, BATOLIN_HOME: join(home, "data") },
      timeout: 60_000,
    });
  return { home, bin, path, run };
}

// Fails if the default install does not write an executable shim in ~/.local/bin (made when
// missing) that runs this checkout's command line with this Node.js, or does not say how to put
// the directory on PATH when it is not.
test("install: the shim in ~/.local/bin, runnable, with the PATH hint", (t) => {
  const s = sandbox(t);
  const r = s.run("cli-install.ts");
  assert.equal(r.status, 0, r.stderr);
  const shim = join(s.bin, "batolin");
  assert.equal(statSync(shim).mode & 0o777, 0o755);
  const text = readFileSync(shim, "utf8");
  assert.ok(text.startsWith("#!/bin/sh\n"));
  assert.ok(text.split("\n").includes(MARKER));
  assert.ok(text.includes(process.execPath) && text.includes(CLI_MAIN));
  assert.match(r.stdout, /is not on your PATH/);
  assert.ok(r.stdout.includes(`export PATH='${s.bin}':"$PATH"`));
  assert.match(r.stdout, /run `batolin start`: it replaces/, "the upgrade note");
  // btl, the short name: the same shim beside it.
  const short = join(s.bin, "btl");
  assert.equal(statSync(short).mode & 0o777, 0o755);
  assert.equal(readFileSync(short, "utf8"), text);
  assert.ok(r.stdout.includes(`installed ${short}, the short name`));
  // Run by sh as any caller would, with nothing but the system directories on PATH.
  const help = spawnSync(shim, ["help"], {
    encoding: "utf8",
    env: { HOME: s.home, PATH: s.path(), BATOLIN_HOME: join(s.home, "data") },
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(`${help.stdout}${help.stderr}`, /usage: batolin/);
});

// Fails if the bin directory on PATH still gets the hint, or another batolin first on PATH is
// not pointed out.
test("install: on PATH, no hint; another batolin first on PATH, said", (t) => {
  const s = sandbox(t);
  const quiet = s.run("cli-install.ts", [], s.path(s.bin));
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.doesNotMatch(quiet.stdout, /is not on your PATH|comes first/);
  const other = join(s.home, "other");
  mkdirSync(other);
  writeFileSync(join(other, "batolin"), "#!/bin/sh\n", { mode: 0o755 });
  const shadowed = s.run("cli-install.ts", [], s.path(other, s.bin));
  assert.equal(shadowed.status, 0, shadowed.stderr);
  assert.ok(shadowed.stdout.includes(`Another batolin comes first on your PATH: ${other}`));
  // Another btl first on PATH (another program's command of that name): said, batolin unaffected.
  rmSync(join(other, "batolin"));
  writeFileSync(join(other, "btl"), "#!/bin/sh\n", { mode: 0o755 });
  const shortShadowed = s.run("cli-install.ts", [], s.path(other, s.bin));
  assert.equal(shortShadowed.status, 0, shortShadowed.stderr);
  assert.ok(shortShadowed.stdout.includes(`Another btl comes first on your PATH: ${other}`));
  assert.doesNotMatch(shortShadowed.stdout, /Another batolin/);
});

// Fails if a btl this script did not write is replaced or removed, or stops batolin being
// installed or removed, or is not said.
test("someone else's btl: left as it is and said; batolin installed and removed", (t) => {
  const s = sandbox(t);
  mkdirSync(s.bin, { recursive: true });
  const short = join(s.bin, "btl");
  writeFileSync(short, "#!/bin/sh\necho theirs\n", { mode: 0o755 });
  const r = s.run("cli-install.ts");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`${short} exists and was not written by this script`));
  assert.match(r.stdout, /btl, the short name, is not installed \(batolin is\)/);
  assert.equal(readFileSync(short, "utf8"), "#!/bin/sh\necho theirs\n");
  assert.ok(readFileSync(join(s.bin, "batolin"), "utf8").split("\n").includes(MARKER));
  const u = s.run("cli-uninstall.ts");
  assert.equal(u.status, 0, u.stderr);
  assert.ok(u.stdout.includes(`${short} was not written by this script`));
  assert.match(u.stdout, /`batolin uninstall`\s+does that, before this/, "the uninstall note");
  assert.equal(existsSync(join(s.bin, "batolin")), false);
  assert.equal(readFileSync(short, "utf8"), "#!/bin/sh\necho theirs\n");
  // A link to a shim of ours is not ours either.
  rmSync(short);
  const real = join(s.home, "real");
  assert.equal(s.run("cli-install.ts", ["--bin-dir", real]).status, 0);
  symlinkSync(join(real, "btl"), short);
  assert.equal(s.run("cli-install.ts").status, 0);
  assert.equal(s.run("cli-uninstall.ts").status, 0);
  assert.ok(existsSync(short));
});

// Fails if installing again does not replace the shim in place (the same content, said so), or
// --bin-dir is not where it goes.
test("install again: replaced; --bin-dir", (t) => {
  const s = sandbox(t);
  assert.equal(s.run("cli-install.ts").status, 0);
  const first = readFileSync(join(s.bin, "batolin"), "utf8");
  const again = s.run("cli-install.ts");
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^replaced /);
  assert.equal(readFileSync(join(s.bin, "batolin"), "utf8"), first);
  const elsewhere = join(s.home, "tools", "bin");
  const r = s.run("cli-install.ts", ["--bin-dir", elsewhere]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(elsewhere, "batolin")));
});

// Fails if a file or a link at the shim's path that this script did not write is replaced or
// removed, by install or by uninstall.
test("someone else's batolin: neither replaced nor removed", (t) => {
  const s = sandbox(t);
  mkdirSync(s.bin, { recursive: true });
  const target = join(s.bin, "batolin");
  writeFileSync(target, "#!/bin/sh\necho mine\n", { mode: 0o755 });
  const r = s.run("cli-install.ts");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /was not written by this script/);
  assert.equal(readFileSync(target, "utf8"), "#!/bin/sh\necho mine\n");
  assert.equal(existsSync(join(s.bin, "btl")), false, "nothing written when batolin is not ours");
  const u = s.run("cli-uninstall.ts");
  assert.equal(u.status, 1);
  assert.equal(readFileSync(target, "utf8"), "#!/bin/sh\necho mine\n");
  // A link to a shim of ours is not ours either: what it points at could change.
  rmSync(target);
  const real = join(s.home, "real");
  assert.equal(s.run("cli-install.ts", ["--bin-dir", real]).status, 0);
  symlinkSync(join(real, "batolin"), target);
  assert.equal(s.run("cli-install.ts").status, 1);
  assert.equal(s.run("cli-uninstall.ts").status, 1);
  assert.ok(existsSync(target));
});

// Fails if uninstall does not remove the shim it wrote, or fails when there is none.
test("uninstall: ours removed; none, nothing to do", (t) => {
  const s = sandbox(t);
  assert.equal(s.run("cli-install.ts").status, 0);
  const u = s.run("cli-uninstall.ts");
  assert.equal(u.status, 0, u.stderr);
  assert.equal(existsSync(join(s.bin, "batolin")), false);
  assert.equal(existsSync(join(s.bin, "btl")), false);
  // A btl of ours left alone (batolin removed by hand): still removed.
  assert.equal(s.run("cli-install.ts").status, 0);
  rmSync(join(s.bin, "batolin"));
  const leftover = s.run("cli-uninstall.ts");
  assert.equal(leftover.status, 0, leftover.stderr);
  assert.equal(existsSync(join(s.bin, "btl")), false);
  const again = s.run("cli-uninstall.ts");
  assert.equal(again.status, 0);
  assert.match(again.stdout, /nothing to remove/);
});

// Fails if the shim does not pass its arguments on as they are, or breaks on a path with a
// space or a quote in it.
test("the shim: arguments as given; paths quoted", (t) => {
  const s = sandbox(t);
  const dir = join(s.home, "a dir's place");
  mkdirSync(dir);
  const main = join(dir, "main.ts");
  writeFileSync(main, "console.log(JSON.stringify(process.argv.slice(2)));\n");
  const shim = join(s.home, "shim");
  writeFileSync(shim, renderShim(process.execPath, main, dir), { mode: 0o755 });
  const args = ["a b", "it's", "$HOME", "`x`", ""];
  const r = spawnSync(shim, args, { encoding: "utf8", env: { PATH: s.path() } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), args);
});

// Fails if what the shim runs does not see the shim's own absolute path in BATOLIN_ENTRY (4.13
// as of !268: a hook names it as the command a session should use), however the shim was
// called: by its absolute path, by its name on PATH, by a relative path; or a BATOLIN_ENTRY
// the caller had is passed on instead.
test("the shim: BATOLIN_ENTRY is its own absolute path", (t) => {
  const s = sandbox(t);
  const dir = join(s.home, "a dir's place");
  mkdirSync(dir);
  const main = join(dir, "main.ts");
  writeFileSync(main, "console.log(process.env.BATOLIN_ENTRY);\n");
  const bin = join(s.home, "bin");
  mkdirSync(bin);
  const shim = join(bin, "batolin");
  writeFileSync(shim, renderShim(process.execPath, main, dir), { mode: 0o755 });
  const entry = (command: string, cwd: string, inherited = true) => {
    const r = spawnSync(command, [], {
      encoding: "utf8",
      cwd,
      env: { PATH: s.path(bin), ...(inherited ? { BATOLIN_ENTRY: "/somewhere/else" } : {}) },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  assert.equal(entry(shim, s.home), shim, "by its absolute path");
  assert.equal(entry("batolin", s.home), shim, "by its name on PATH");
  assert.equal(entry("batolin", s.home, false), shim, "exported, not only set");
  assert.equal(entry("./batolin", bin), `${bin}/./batolin`, "by a relative path: made absolute");
});

// Fails if the shim, its Node.js or its checkout gone, does not say which and how to fix it
// (and exit with its own status), or runs anything.
test("the shim: its Node.js or its checkout gone, said", (t) => {
  const s = sandbox(t);
  const noNode = join(s.home, "no-node");
  writeFileSync(noNode, renderShim(join(s.home, "gone", "node"), CLI_MAIN, REPO), {
    mode: 0o755,
  });
  const a = spawnSync(noNode, ["help"], { encoding: "utf8", env: { PATH: s.path() } });
  assert.equal(a.status, SHIM_GONE);
  assert.match(a.stderr, /the Node\.js this command was installed with is gone/);
  assert.ok(a.stderr.includes(`run 'pnpm cli:install' in ${REPO} again`));
  const noMain = join(s.home, "no-main");
  writeFileSync(noMain, renderShim(process.execPath, join(s.home, "moved", "main.ts"), REPO), {
    mode: 0o755,
  });
  const b = spawnSync(noMain, ["help"], { encoding: "utf8", env: { PATH: s.path() } });
  assert.equal(b.status, SHIM_GONE);
  assert.match(b.stderr, /the checkout this command was installed from is gone/);
});

// Fails if a Node.js older than 24 is taken, or 24 and later refused.
test("Node.js 24 or later", () => {
  assert.match(nodeTooOld("22.11.0") ?? "", /needs Node\.js 24 or later; this is 22\.11\.0/);
  assert.equal(nodeTooOld("24.0.0"), null);
  assert.equal(nodeTooOld("26.13.1"), null);
  assert.notEqual(nodeTooOld("x"), null);
});

// Fails if an install whose shim does not run (`batolin help` failing) is reported as done.
test("install: the shim not working, not done", (t) => {
  const s = sandbox(t);
  const main = join(s.home, "broken.ts");
  writeFileSync(main, "console.error('broken'); process.exit(3);\n");
  const r = install({
    binDir: s.bin,
    node: process.execPath,
    nodeVersion: process.versions.node,
    main,
    repo: s.home,
    path: s.path(s.bin),
  });
  assert.equal(r.ok, false);
  assert.ok(r.lines.some((l) => l.includes("help` failed (3)")));
  assert.ok(r.lines.includes("broken"));
});
