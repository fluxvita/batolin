// The host's executable an adapter runs (4.14 "什么时候拉"): hosts.json's in place of the host's
// bare name, with its directory first on PATH; the local process hands it as BATOLIN_HOST_EXE and
// counts the host as there when it is; a builtin host's hello may not declare other install_dirs.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInfo } from "../src/adapters/dsh/adapter.ts";
import { hostCommand, hostExeFrom } from "../src/adapters/host-command.ts";
import { foundExe } from "../src/cli/commands/dsh-account.ts";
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
  const d = mkdtempSync(join(tmpdir(), "bl-found-"));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  mkdirSync(join(d, "lib"));
  mkdirSync(join(d, "bin"));
  writeFileSync(join(d, "lib", "bin.js"), "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(join(d, "lib", "bin.js"), join(d, "bin", "dsh"));
  assert.equal(foundExe(join(d, "bin", "dsh"), undefined), join(d, "bin", "dsh"));
  assert.equal(foundExe("dsh", `/nonexistent:${join(d, "bin")}`), join(d, "bin", "dsh"));
  assert.equal(foundExe("dsh", "/nonexistent"), null);
});
