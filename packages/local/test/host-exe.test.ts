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
  findHost,
  readHosts,
  runVersion,
  satisfies,
  versionOf,
  writeHost,
} from "../src/local/host-exe.ts";

function dir(t: TestContext): string {
  const d = mkdtempSync(join(tmpdir(), "bl-hexe-"));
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
