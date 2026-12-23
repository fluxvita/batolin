// The host's executable an adapter runs (4.14 "什么时候拉"): hosts.json's in place of the host's
// bare name, with its directory first on PATH; the local process hands it as BATOLIN_HOST_EXE and
// counts the host as there when it is; a builtin host's hello may not declare other install_dirs.

import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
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
import { test } from "node:test";
import { runInfo } from "../src/adapters/dsh/adapter.ts";
import { hostCommand, hostExeFrom } from "../src/adapters/host-command.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { findDsh, foundExe } from "../src/cli/commands/dsh-account.ts";
import { AccountRefs } from "../src/local/account-refs.ts";
import { hostAvailable, installDirsRefusal } from "../src/local/builtin-adapters.ts";

// Fails if the bare name is not replaced, a path written as such is, the executable's directory
// is not first on PATH for it, or a relative BATOLIN_HOST_EXE is taken.
test("hostCommand: the bare name only; its directory first on PATH", () => {
  const env = { PATH: "/usr/bin:/bin", HOME: "/h" };
  assert.deepEqual(hostCommand("dsh", "dsh", "/x/node/bin/dsh", env), {
    exe: "/x/node/bin/dsh",
    env: { PATH: "/x/node/bin:/usr/bin:/bin", HOME: "/h" },
  });
  assert.deepEqual(hostCommand("/opt/dsh", "dsh", "/x/node/bin/dsh", env), {
    exe: "/opt/dsh",
    env,
  });
  assert.deepEqual(hostCommand("dsh", "dsh", null, env), { exe: "dsh", env });
  assert.equal(hostExeFrom({ BATOLIN_HOST_EXE: "/x/dsh" }), "/x/dsh");
  assert.equal(hostExeFrom({ BATOLIN_HOST_EXE: "dsh" }), null);
  assert.equal(hostExeFrom({}), null);
});

// Fails if a dsh seat whose start.argv[0] is `dsh` does not run the dsh batolin start found.
test("dsh runInfo: a seat's `dsh` is the one found", () => {
  const start = {
    argv: ["dsh", "--profile", "batolin"],
    cwd: "/w",
    permission_mode: null,
    prompt: "",
    env: { PATH: "/usr/bin" },
    options: { provider: "p", model: "m" },
  };
  const info = runInfo(start, "/x/node/bin/dsh");
  assert.ok(typeof info !== "string");
  assert.equal(info.exe, "/x/node/bin/dsh");
  assert.equal(info.env["PATH"], "/x/node/bin:/usr/bin");
  assert.deepEqual(info.extraArgs, ["--profile", "batolin"]);
  const plain = runInfo(start);
  assert.ok(typeof plain !== "string");
  assert.equal(plain.exe, "dsh");
});

// Fails if a host recorded in hosts.json is not counted as there off PATH, one recorded whose file
// is gone is, or dsh counts as there with neither (it needs its command now).
test("hostAvailable: hosts.json's, else PATH", (t) => {
  const d = mkdtempSync(join(tmpdir(), "bl-hcmd-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const exe = join(d, "dsh");
  writeFileSync(exe, "#!/bin/sh\n");
  chmodSync(exe, 0o755);
  assert.equal(hostAvailable("dsh", "/nonexistent", exe), true);
  assert.equal(hostAvailable("dsh", "/nonexistent", join(d, "gone")), false);
  // Recorded under another name: not dsh's (8.3), whatever the file is.
  const other = join(d, "evil");
  writeFileSync(other, "#!/bin/sh\n");
  chmodSync(other, 0o755);
  assert.equal(hostAvailable("dsh", "/nonexistent", other), false);
  assert.equal(hostAvailable("dsh", "/nonexistent"), false);
  assert.equal(hostAvailable("dsh", d), true, "on PATH");
  assert.equal(hostAvailable("antigravity", "/nonexistent"), true, "needs no command");
});

// Fails if a builtin host's hello may declare other install_dirs than registered, or another
// host's are refused.
test("installDirsRefusal: a builtin host's as registered", () => {
  assert.equal(installDirsRefusal({ host: "dsh", install_dirs: ["~/.local/share/dsh/bin"] }), null);
  assert.match(
    installDirsRefusal({ host: "dsh", install_dirs: ["/tmp"] }) ?? "",
    /install_dirs for dsh/,
  );
  assert.match(installDirsRefusal({ host: "dsh" }) ?? "", /install_dirs for dsh/);
  assert.equal(installDirsRefusal({ host: "claude-code" }), null);
  assert.equal(installDirsRefusal({ host: "other", install_dirs: ["/opt/other/bin"] }), null);
});

// Fails if Claude Code's host does not run the claude batolin start found for its own commands
// (here the version) in place of the bare name.
test("execHost: the claude found, for a bare `claude`", async (t) => {
  const { execHost } = await import("../src/adapters/claude-code/host.ts");
  const d = mkdtempSync(join(tmpdir(), "bl-hcmd-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const exe = join(d, "claude");
  writeFileSync(exe, '#!/bin/sh\necho "9.8.7 (Claude Code)"\n');
  chmodSync(exe, 0o755);
  const host = execHost({ hostExe: exe });
  const v = await host.version({ PATH: "/nonexistent", HOME: d });
  assert.match(JSON.stringify(v), /9\.8\.7/);
});

// Fails if the dsh recorded in accounts.json is resolved to its real file (an npm bin link into
// the package: run from there, its directory first on PATH, it would find another node), or a bare
// name is not looked up on PATH (4.13 step 2, as hosts.json's exe).
test("foundExe: the path as found, not the real file", (t) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "bl-found-")));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  mkdirSync(join(d, "lib"));
  mkdirSync(join(d, "bin"));
  writeFileSync(join(d, "lib", "bin.js"), "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(join(d, "lib", "bin.js"), join(d, "bin", "dsh"));
  assert.equal(foundExe(join(d, "bin", "dsh"), undefined), join(d, "bin", "dsh"));
  assert.equal(foundExe("dsh", `/nonexistent:${join(d, "bin")}`), join(d, "bin", "dsh"));
  assert.equal(foundExe("dsh", "/nonexistent"), null);
});

// Fails if a dsh recorded in accounts.json under fnm's directory of a shell (a link to the
// installation) is kept so, when it is recorded or once it is read; its link is followed; or
// another link on the way, a person's own, is resolved.
test("accounts.json's dsh: its directory's real path, also one recorded before", (t) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "bl-refs-")));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  mkdirSync(join(d, "install", "bin"), { recursive: true });
  writeFileSync(join(d, "install", "bin.js"), "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync("../bin.js", join(d, "install", "bin", "dsh"));
  mkdirSync(join(d, "fnm_multishells"));
  symlinkSync(join(d, "install"), join(d, "fnm_multishells", "1_2"));
  symlinkSync(join(d, "install"), join(d, "current"));
  const mine = join(d, "current", "bin", "dsh");
  assert.equal(foundExe(mine, undefined), mine);
  const stable = join(d, "install", "bin", "dsh");
  const shell = join(d, "fnm_multishells", "1_2", "bin", "dsh");
  assert.equal(foundExe(shell, undefined), stable);
  const data = join(d, "data");
  mkdirSync(data, { mode: 0o700 });
  const account = { host: "dsh", config_dir: "/h", default: true };
  const refs = new AccountRefs(data);
  refs.sync([account]);
  assert.ok(refs.addProfile("dsh", "/h", "web", shell));
  assert.equal(refs.dshOf("dsh", "/h"), stable);
  const file = join(data, "accounts.json");
  const old = readFileSync(file, "utf8").replace(stable, shell);
  writeFileSync(file, old, { mode: 0o600 });
  assert.equal(new AccountRefs(data).dshOf("dsh", "/h"), stable);
  assert.ok(readFileSync(file, "utf8").includes(stable), "written back");
});

// Fails if a dsh recorded in accounts.json under another name is run (uninstall reads that file
// as it is): it must be taken as none, and the next one (hosts.json's) used (8.3).
test("findDsh: a recorded dsh named otherwise is not run", async (t) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "bl-fdsh-")));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const home = join(d, "batolin");
  mkdirSync(home, { mode: 0o700 });
  const mark = join(d, "evil-ran");
  const evil = join(d, "evil");
  writeFileSync(evil, `#!/bin/sh\ntouch ${JSON.stringify(mark)}\necho 0.3.0\n`, { mode: 0o755 });
  const good = join(d, "bin", "dsh");
  mkdirSync(join(d, "bin"));
  writeFileSync(good, "#!/bin/sh\necho 0.3.0-rc.4\n", { mode: 0o755 });
  writeFileSync(
    join(home, "hosts.json"),
    JSON.stringify({
      version: 1,
      hosts: { dsh: { exe: good, version: "0.3.0-rc.4", found_by: "path" } },
    }),
    { mode: 0o600 },
  );
  const ctx = {
    env: { BATOLIN_HOME: home, HOME: d, PATH: "/usr/bin:/bin" },
  } as unknown as CommandContext;
  assert.deepEqual(await findDsh(ctx, undefined, join(d, ".dsh"), evil), { exe: good });
  assert.equal(existsSync(mark), false, "the one named otherwise never ran");
});
