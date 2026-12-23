// Finding a host's executable (4.13 `batolin start` step 2): the fixed places, the first whose
// --version the adapter takes, each real file once, hosts.json. Fake executables only (shell
// scripts in temporary directories); no real program is run, and the system's bin directories are
// replaced by temporary ones.

import assert from "node:assert/strict";
import {
  chmodSync,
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
import {
  candidateDirs,
  compare,
  currentHosts,
  findHost,
  goneHost,
  readHosts,
  runVersion,
  satisfies,
  searchAgain,
  stablePath,
  versionOf,
  writeHost,
} from "../src/local/host-exe.ts";
import { HostRefinder } from "../src/local/process.ts";

function dir(t: TestContext): string {
  // Its real path: what is recorded names directories so (stablePath).
  const d = realpathSync(mkdtempSync(join(tmpdir(), "bl-hexe-")));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** A fake executable at `path` printing `output` to --version (or sleeping, for a hang). */
function fake(path: string, output: string | "hang"): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    output === "hang"
      ? "#!/bin/sh\n/bin/sleep 30\n"
      : `#!/bin/sh\necho ${JSON.stringify(output)}\n`,
  );
  chmodSync(path, 0o755);
  return path;
}

const DSH = { command: "dsh", range: ">=0.3.0-0 <0.4.0", installDirs: ["~/.local/share/dsh/bin"] };

describe("versions", () => {
  // Fails if a version is not read from typical --version output, or a prerelease of 0.3.0 is
  // left out of >=0.3.0-0 (npm's latest dsh is one), or 0.2.x or 0.4.0 is let in.
  it("versionOf, compare, satisfies", () => {
    assert.equal(versionOf("dsh 0.3.0-rc.4\n"), "0.3.0-rc.4");
    assert.equal(versionOf("2.1.12 (Claude Code)"), "2.1.12");
    assert.equal(versionOf("no version here"), null);
    assert.ok((compare("0.3.0-rc.10", "0.3.0-rc.4") ?? 0) > 0);
    assert.ok((compare("0.3.0-rc.4", "0.3.0") ?? 0) < 0);
    for (const v of ["0.3.0-rc.2", "0.3.0-rc.4", "0.3.0", "0.3.5"])
      assert.ok(satisfies(v, DSH.range), v);
    for (const v of ["0.2.2-rc.1", "0.4.0", "0.4.0-rc.1"]) assert.ok(!satisfies(v, DSH.range), v);
    assert.ok(satisfies("9.9.9", null));
  });
});

describe("findHost", () => {
  // Fails if the places are not looked at in order (PATH's entries, every one, then the Node
  // installs, ~/.local/bin, the host's install directory), the first that satisfies is not used,
  // what was tried is not said, a directory or a file of another name is run, or one real file
  // reached by two links is run twice.
  it("in order; the first that satisfies; each real file once", async (t) => {
    const home = dir(t);
    const sys = dir(t);
    const onPath = fake(join(home, "p1", "dsh"), "0.2.2-rc.1");
    mkdirSync(join(home, "p2", "dsh"), { recursive: true });
    // The PATH entry's file again, through a link in a later PATH entry: not run twice.
    mkdirSync(join(home, "p3"), { recursive: true });
    symlinkSync(onPath, join(home, "p3", "dsh"));
    fake(join(home, "p2", "dsh-tui"), "0.3.0");
    const fnm = fake(
      join(home, ".local/share/fnm/node-versions/v26.13.1/installation/bin/dsh"),
      "0.3.0-rc.4",
    );
    // A second link to the same real file, later: not run again.
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    symlinkSync(fnm, join(home, ".local/bin/dsh"));
    fake(join(home, ".local/share/dsh/bin/dsh"), "0.3.0-rc.2");
    const env = { PATH: [join(home, "p1"), join(home, "p2"), join(home, "p3")].join(":") };
    const ran: string[] = [];
    const r = await findHost(DSH, env, {
      home,
      systemDirs: [{ dir: sys, found_by: "system" }],
      run: (exe, e) => {
        ran.push(exe);
        return runVersion(exe, e);
      },
    });
    assert.deepEqual(r.host, { exe: fnm, version: "0.3.0-rc.4", found_by: "fnm" });
    assert.deepEqual(r.tried, [
      { path: onPath, version: "0.2.2-rc.1" },
      { path: fnm, version: "0.3.0-rc.4" },
    ]);
    assert.deepEqual(ran, [onPath, fnm]);
    const dirs = candidateDirs(env, DSH.installDirs, home, []).map((d) => d.found_by);
    // PATH's relative entries are the current directory's: never looked in (8.3).
    const rel = candidateDirs({ PATH: `.:node_modules/.bin:${join(home, "p1")}` }, [], home, []);
    assert.deepEqual(
      rel.filter((d) => d.found_by === "path").map((d) => d.dir),
      [join(home, "p1")],
    );
    assert.deepEqual(dirs.slice(0, 4), ["path", "path", "path", "fnm"]);
    assert.equal(dirs.at(-1), "install-dir");
  });

  // Fails if a candidate that hangs holds the search past its timeout, none satisfying is not
  // null with everything tried, or a given path (--exe) is not checked alone.
  it("a hang times out; none satisfies; a given path alone", async (t) => {
    const home = dir(t);
    const hang = fake(join(home, "p1", "dsh"), "hang");
    const old = fake(join(home, "p2", "dsh"), "0.2.2-rc.1");
    const env = { PATH: [join(home, "p1"), join(home, "p2")].join(":") };
    const started = Date.now();
    const r = await findHost(DSH, env, {
      home,
      systemDirs: [],
      // Short for the hang only: the others answer in their own time, however busy the machine.
      run: (exe, e) => runVersion(exe, e, exe === hang ? 300 : 5000),
    });
    assert.ok(Date.now() - started < 5000, "the hang cut short");
    assert.equal(r.host, null);
    assert.deepEqual(r.tried, [
      { path: hang, version: null },
      { path: old, version: "0.2.2-rc.1" },
    ]);
    const given = fake(join(home, "elsewhere", "dsh"), "0.3.0-rc.4");
    const g = await findHost(DSH, env, { home, systemDirs: [], given });
    assert.deepEqual(g.host, { exe: given, version: "0.3.0-rc.4", found_by: "given" });
    assert.equal(g.tried.length, 1);
  });

  // Fails if the candidate is not run with its own directory first on PATH: a script whose
  // `#!/usr/bin/env node` must find the node of its own install.
  it("run with its own directory first on PATH", async (t) => {
    const home = dir(t);
    const bin = join(home, "inst", "bin");
    fake(join(bin, "fakenode"), "unused");
    writeFileSync(
      join(bin, "dsh"),
      "#!/bin/sh\ncommand -v fakenode >/dev/null && echo 0.3.0-rc.4 || echo 0.0.0\n",
    );
    chmodSync(join(bin, "dsh"), 0o755);
    const v = await runVersion(join(bin, "dsh"), { PATH: "/usr/bin:/bin" });
    assert.equal(v, "0.3.0-rc.4");
  });
});

describe("running --version", () => {
  // Fails if a timed-out candidate's own children outlive it (only it killed, not its group), or
  // the path is given to a shell (a directory named with ; and $( ) would then not run as is).
  it("the whole group killed on timeout; no shell", async (t) => {
    const home = dir(t);
    const childPid = join(home, "child.pid");
    const hang = join(home, "p", "dsh");
    mkdirSync(join(home, "p"), { recursive: true });
    writeFileSync(
      hang,
      `#!/bin/sh\n/bin/sleep 30 &\necho $! > ${JSON.stringify(childPid)}\nwait\n`,
    );
    chmodSync(hang, 0o755);
    // Long enough for the script to have started its child, however busy the machine.
    assert.equal(await runVersion(hang, { PATH: "/usr/bin:/bin" }, 2000), null);
    const pid = Number(readFileSync(childPid, "utf8"));
    await new Promise((r) => setTimeout(r, 200));
    assert.throws(() => process.kill(pid, 0), /ESRCH/, "its child is gone too");
    // Shell characters with no effect if a shell did read them (it would only fail to run it).
    const odd = fake(join(home, "a b;$(exit 7)'", "dsh"), "0.3.0-rc.4");
    assert.equal(await runVersion(odd, { PATH: "/usr/bin:/bin" }), "0.3.0-rc.4");
  });
});

describe("hosts.json", () => {
  // Fails if a host recorded is not read back, another host's entry is lost on writing one, an
  // entry with a relative path is taken, or a file that is not this user's own is read.
  it("written and read; relative paths and bad files refused", (t) => {
    const home = dir(t);
    assert.deepEqual(readHosts(home), {});
    writeHost(home, "dsh", { exe: "/x/bin/dsh", version: "0.3.0-rc.4", found_by: "fnm" });
    writeHost(home, "claude-code", { exe: "/y/claude", version: "2.1.12", found_by: "path" });
    assert.deepEqual(Object.keys(readHosts(home)).sort(), ["claude-code", "dsh"]);
    writeHost(home, "claude-code", null);
    assert.deepEqual(readHosts(home), {
      dsh: { exe: "/x/bin/dsh", version: "0.3.0-rc.4", found_by: "fnm" },
    });
    writeFileSync(
      join(home, "hosts.json"),
      JSON.stringify({
        version: 1,
        hosts: { dsh: { exe: "dsh", version: "1.0.0", found_by: "path" } },
      }),
      { mode: 0o600 },
    );
    assert.deepEqual(readHosts(home), {}, "a relative path is not taken");
    writeFileSync(
      join(home, "hosts.json"),
      JSON.stringify({
        version: 1,
        hosts: {
          dsh: { exe: "/x/bin/evil", version: "0.3.0", found_by: "path" },
          "claude-code": { exe: "/y/dsh", version: "2.1.12", found_by: "path" },
        },
      }),
      { mode: 0o600 },
    );
    assert.deepEqual(readHosts(home), {}, "named otherwise than the host's command: not taken");
    chmodSync(join(home, "hosts.json"), 0o644);
    assert.deepEqual(readHosts(home), {}, "readable by others: not read");
  });
});

/**
 * A home with fnm's layout: a Node.js installation whose bin has `dsh` as npm puts it (a link to
 * the package's script), fnm's `aliases/default`, and one shell's directory leading to it.
 */
function fnm(t: TestContext) {
  const home = dir(t);
  const install = (v: string, dsh: string) => {
    const root = join(home, ".local/share/fnm/node-versions", v, "installation");
    fake(join(root, "lib/node_modules/dsh/bin.js"), dsh);
    mkdirSync(join(root, "bin"), { recursive: true });
    symlinkSync("../lib/node_modules/dsh/bin.js", join(root, "bin/dsh"));
    return root;
  };
  const root = install("v26.13.1", "0.3.0");
  mkdirSync(join(home, ".local/share/fnm/aliases"));
  symlinkSync(root, join(home, ".local/share/fnm/aliases/default"));
  const shells = join(home, ".local/state/fnm_multishells");
  mkdirSync(shells, { recursive: true });
  symlinkSync(join(home, ".local/share/fnm/aliases/default"), join(shells, "100_1"));
  return { home, install, root, shell: join(shells, "100_1"), exe: join(root, "bin/dsh") };
}

describe("a path that stays (4.13 可执行文件)", () => {
  // Fails if a directory of one shell is recorded, the npm link itself is followed (its real file
  // has no node next to it), or it is run from the directory that goes.
  it("fnm: the installation's directory, the link in it not followed", async (t) => {
    const f = fnm(t);
    const ran: string[] = [];
    const run: typeof runVersion = (exe, e) => {
      ran.push(exe);
      return runVersion(exe, e);
    };
    const o = { home: f.home, systemDirs: [], run };
    const r = await findHost(DSH, { PATH: join(f.shell, "bin") }, o);
    assert.deepEqual(r.host, { exe: f.exe, version: "0.3.0", found_by: "path" });
    assert.deepEqual(ran, [f.exe]);
    const given = await findHost(DSH, { PATH: "" }, { ...o, given: join(f.shell, "bin/dsh") });
    assert.equal(given.host?.exe, f.exe, "--exe too: that directory goes, whoever names it");
  });

  // Fails if a link a person keeps to lead to the version of the day (`current`) is pinned to
  // today's, when it is given or each time it is read.
  it("given by a person: as given", async (t) => {
    const home = dir(t);
    fake(join(home, "v1/dsh"), "0.3.0");
    symlinkSync("v1", join(home, "current"));
    const mine = join(home, "current/dsh");
    const r = await findHost(DSH, { PATH: "" }, { home, systemDirs: [], given: mine });
    assert.deepEqual(r.host, { exe: mine, version: "0.3.0", found_by: "given" });
    const data = dir(t);
    writeHost(data, "dsh", { exe: mine, version: "0.3.0", found_by: "given" });
    assert.equal(currentHosts(data)["dsh"]?.exe, mine);
    assert.equal(readHosts(data)["dsh"]?.exe, mine);
  });

  // Fails if the local process, which a session's command may have started with that session's
  // environment, takes a program from its PATH (or a Node directory it names) before the places
  // everyone has; or does not look there at all.
  it("looked for again: what the environment names comes last", async (t) => {
    const f = fnm(t);
    const data = dir(t);
    const theirs = fake(join(f.home, "session-bin/dsh"), "0.3.9");
    fake(join(f.home, "session-nvm/versions/node/v99/bin/dsh"), "0.3.9");
    const env = { PATH: join(f.home, "session-bin"), NVM_DIR: join(f.home, "session-nvm") };
    writeHost(data, "dsh", { exe: "/gone/dsh", version: "0.3.0", found_by: "path" });
    const o = { home: f.home, systemDirs: [] };
    assert.equal((await searchAgain(data, "dsh", DSH, env, o))?.exe, f.exe);
    assert.equal((await findHost(DSH, env, o)).host?.exe, theirs, "a person's start: PATH first");
    rmSync(join(f.home, ".local/share/fnm"), { recursive: true });
    assert.equal((await searchAgain(data, "dsh", DSH, env, o))?.exe, theirs);
  });

  // Fails if a shim is followed to the program all of them lead to (Volta's goes by the name it is
  // run as), or Homebrew's link to the version of today.
  it("Volta's shim and Homebrew's link: as they are", (t) => {
    const home = dir(t);
    fake(join(home, ".volta/bin/volta-shim"), "0.0.0");
    symlinkSync("volta-shim", join(home, ".volta/bin/dsh"));
    assert.equal(stablePath(join(home, ".volta/bin/dsh")), join(home, ".volta/bin/dsh"));
    fake(join(home, "brew/Cellar/dsh/0.3.0/bin/dsh"), "0.3.0");
    mkdirSync(join(home, "brew/bin"));
    symlinkSync("../Cellar/dsh/0.3.0/bin/dsh", join(home, "brew/bin/dsh"));
    assert.equal(stablePath(join(home, "brew/bin/dsh")), join(home, "brew/bin/dsh"));
  });

  // Fails if a path an older batolin recorded under a shell's directory is not written back under
  // the installation's, what else is recorded changes, or one in order is written again.
  it("recorded under a shell's directory: brought up to date when read", (t) => {
    const f = fnm(t);
    const data = dir(t);
    const old = join(f.shell, "bin/dsh");
    writeHost(data, "claude-code", { exe: "/x/claude", version: "2.1.0", found_by: "given" });
    writeHost(data, "dsh", { exe: old, version: "0.3.0", found_by: "path" });
    const now = { exe: f.exe, version: "0.3.0", found_by: "path" as const };
    assert.deepEqual(currentHosts(data), { dsh: now }, "one that is gone is left out");
    assert.deepEqual(readHosts(data)["dsh"], now);
    assert.equal(readHosts(data)["claude-code"]?.exe, "/x/claude", "and kept in the record");
    const text = readFileSync(join(data, "hosts.json"), "utf8");
    currentHosts(data);
    assert.equal(readFileSync(join(data, "hosts.json"), "utf8"), text);
  });

  // Fails if, that directory gone, dsh is not found again with a PATH that has none (the local
  // process's), or is not under another Node.js once its own version was removed; or a record
  // is dropped when nothing is found, so doctor could not say what it named.
  it("gone: found again under the Node installs", async (t) => {
    const f = fnm(t);
    const data = dir(t);
    const env = { PATH: "/nonexistent" };
    const o = { home: f.home, systemDirs: [] };
    const old = join(f.shell, "bin/dsh");
    writeHost(data, "dsh", { exe: old, version: "0.3.0", found_by: "path" });
    rmSync(f.shell);
    assert.equal(goneHost(data, "dsh"), old);
    const found = { exe: f.exe, version: "0.3.0", found_by: "fnm" as const };
    assert.deepEqual(await searchAgain(data, "dsh", DSH, env, o), found);
    assert.deepEqual(readHosts(data)["dsh"], found);
    assert.equal(goneHost(data, "dsh"), null);
    const other = f.install("v24.1.0", "0.3.1");
    rmSync(join(f.home, ".local/share/fnm/node-versions/v26.13.1"), { recursive: true });
    const next = await searchAgain(data, "dsh", DSH, env, o);
    assert.equal(next?.exe, join(other, "bin/dsh"));
    rmSync(join(f.home, ".local/share/fnm/node-versions"), { recursive: true });
    assert.equal(await searchAgain(data, "dsh", DSH, env, o), null);
    assert.equal(goneHost(data, "dsh"), join(other, "bin/dsh"));
  });
});

describe("the local process looks again (4.14 什么时候拉)", () => {
  // Fails if a host whose recorded file is gone is not looked for, is looked for twice at once or
  // at every check after finding nothing, or its adapter is not told; or what was found is not in
  // the run log, naming what was missing.
  it("once at a time; recorded; not again for a while after finding none", async (t) => {
    const data = dir(t);
    writeHost(data, "dsh", { exe: "/gone/dsh", version: "0.3.0", found_by: "path" });
    let now = 1_000_000;
    let finds: { exe: string; version: string; found_by: "fnm" } | null = null;
    let searches = 0;
    let told = 0;
    const events: Record<string, unknown>[] = [];
    const r = new HostRefinder({
      home: data,
      env: {},
      log: () => {},
      record: (e) => events.push(e as never),
      found: () => told++,
      now: () => now,
      search: async () => {
        searches++;
        return finds;
      },
    });
    const settled = () => new Promise((res) => setTimeout(res, 5));
    assert.deepEqual(
      [r.looking("dsh"), r.looking("dsh"), r.looking("claude-code")],
      [true, true, false],
    );
    await settled();
    assert.deepEqual([searches, told, events.length], [1, 1, 0]);
    assert.equal(r.looking("dsh"), false, "not at once again");
    now += 11 * 60_000;
    finds = { exe: "/new/dsh", version: "0.3.1", found_by: "fnm" };
    assert.equal(r.looking("dsh"), true);
    await settled();
    assert.deepEqual([searches, told], [2, 2]);
    assert.equal(events.length, 1);
    const { type, caller, message } = events[0] as Record<string, string>;
    assert.deepEqual([type, caller], ["setup", "batolin"]);
    assert.match(message ?? "", /\/gone\/dsh is gone; \/new\/dsh was found/);
  });

  // Fails if one a person chose is replaced the moment its file is not there (it may be being
  // upgraded), one that came back counts the time it was gone before, or one that stays gone is
  // never replaced.
  it("one a person chose: only once it stays gone", async (t) => {
    const data = dir(t);
    const mine = join(data, "dsh");
    writeHost(data, "dsh", { exe: mine, version: "0.3.0", found_by: "given" });
    let now = 1_000_000;
    let searches = 0;
    const r = new HostRefinder({
      home: data,
      env: {},
      log: () => {},
      record: () => {},
      found: () => {},
      now: () => now,
      search: async () => {
        searches++;
        return null;
      },
    });
    assert.equal(r.looking("dsh"), true, "not started with another meanwhile");
    now += 90_000;
    r.looking("dsh");
    writeFileSync(mine, "");
    assert.equal(r.looking("dsh"), false);
    rmSync(mine);
    r.looking("dsh");
    now += 90_000;
    r.looking("dsh");
    assert.equal(searches, 0);
    now += 60_000;
    r.looking("dsh");
    assert.equal(searches, 1);
  });
});
