import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sandboxChecks } from "../src/cli/doctor-sandbox.ts";
import { validateConfig } from "../src/protocol/config.ts";
import "./helpers.ts";

// Fails if a dsh seat that may write the home directory, batolin's data directory or program, dsh's
// program or its own account is not named (the directory above, a link to it, a directory inside; the mode not written, or in its environment), or one
// that may not is: a project beside them, a mode whose sandbox writes nothing, another host; or if
// such a mode, given by the environment alone, is not said to be passed over from 0.3.0 on.
test("a dsh seat whose sandbox covers batolin's own files", (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-cover-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const data = join(home, ".batolin");
  const program = join(dir, "opt", "batolin");
  for (const d of [
    join(data, "lines"),
    join(home, "project"),
    join(home, ".batolin-notes"),
    program,
  ])
    mkdirSync(d, { recursive: true });
  symlinkSync(home, join(dir, "link"));
  // dsh by a link, as npm installs it, the node beside the link; the account in the home directory.
  const bin = join(dir, "node", "bin");
  const pkg = join(dir, "node", "lib", "dsh");
  for (const d of [bin, pkg, join(home, ".dsh", "worktrees", "w"), join(dir, "acct", "sessions")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(pkg, "bin.js"), "");
  writeFileSync(join(bin, "node"), "");
  symlinkSync(join(pkg, "bin.js"), join(bin, "dsh"));
  // The modules batolin runs: in its package, and its protocol package's beside it.
  const modules = [join(program, "dist"), join(dir, "opt", "protocol", "dist")];
  for (const d of modules) mkdirSync(join(d, "cli"), { recursive: true });
  /** Where the home directory is: elsewhere, but where a case is about it. */
  let HOME = join(dir, "elsewhere");
  const said = (
    cwd: string,
    mode?: string,
    env: Record<string, string> = {},
    kind = "dsh",
    exe = "dsh",
    env_pass: string[] = [],
  ) => {
    const start = {
      ...{ argv: [exe], cwd, env, env_pass, options: { provider: "p", model: "m" } },
      ...(mode === undefined ? {} : { permission_mode: mode }),
    };
    const seats = [{ line: "team", name: "dev", kind, run: "manual", start }];
    const { config } = validateConfig(JSON.stringify({ version: 1, seats }));
    assert.ok(config);
    const found = sandboxChecks(config, {
      ...{ dataDir: data, env: { HOME, PATH: bin }, dsh: null, program: [program], modules },
    });
    assert.ok(found.every((f) => f.code === "sandbox_covers_batolin" && f.level === "warning"));
    return found.map((f) => f.message).join("\n");
  };
  assert.equal(
    said(home),
    `seat team:dev works in ${home}, which contains batolin's data directory (${data}): its sandbox does not keep it from changing batolin. From 0.3.0 on batolin will not start such a seat. Give it another start.cwd, for example the project's own directory.`,
  );
  assert.match(said(join(dir, "link")), /\/link, which contains batolin's data directory/);
  assert.match(said("/"), /works in \/, which contains your home directory/);
  assert.match(said(data), /which is batolin's data directory/);
  assert.match(said(join(data, "lines")), /which is inside batolin's data directory/);
  assert.match(said(join(data, "not-there")), /which is inside batolin's data directory/);
  assert.match(said(join(dir, "opt")), /which contains batolin's own program/);
  assert.match(said(pkg), /which contains dsh's own program \(.*bin\.js\).*changing that/);
  assert.match(said(bin), /which contains dsh's own program \(.*bin\/node\)/);
  assert.equal(said(join(pkg, "docs")), "", "inside its package: 0.3.0 does not look");
  assert.equal(said(join(program, "docs")), "", "in its package, beside what it runs");
  for (const d of modules) {
    assert.match(said(d), /which is batolin's own program/);
    assert.match(said(join(d, "cli")), /which is inside batolin's own program .* changing batolin/);
  }
  const acct = { DSH_HOME: join(dir, "acct") };
  const settings = /dsh's settings and sessions \(.*acct\)/;
  assert.match(said(acct.DSH_HOME, undefined, acct), settings);
  assert.match(said(join(dir, "acct", "sessions"), undefined, acct), settings);
  assert.equal(said(acct.DSH_HOME), "", "another seat's account");
  // Relative: from the seat's working directory, not from where doctor runs.
  assert.match(said(join(dir, "acct"), undefined, { DSH_HOME: "../acct/sessions" }), /sessions\)/);
  assert.match(said(pkg, undefined, {}, "dsh", "./bin.js"), /contains dsh's own program/);
  HOME = "/none";
  assert.match(said(dir), /contains batolin's own program/, "the outermost of several");
  // The home directory alone, when it is among them; its account is ~/.dsh then.
  HOME = home;
  const mine = /which (is|contains) your home directory, which holds the hosts' settings and hooks/;
  assert.match(said(home), mine);
  assert.match(said(dir), mine);
  assert.match(said(join(home, ".dsh")), /which is dsh's settings and sessions/);
  assert.match(said(join(home, ".dsh", "worktrees")), /is inside dsh's settings/);
  assert.equal(said(join(home, ".dsh", "worktrees", "w")), "", "where dsh puts its worktrees");
  HOME = join(dir, "elsewhere");
  assert.notEqual(said(home, "workspace-write"), "");
  assert.notEqual(said(home, undefined, { DSH_PERMISSION_MODE: "workspace-write" }), "");
  assert.notEqual(said(home, "workspace-write", { DSH_PERMISSION_MODE: "read-only" }), "");
  for (const mode of ["read-only", "danger-full-access"])
    assert.equal(
      said(home, undefined, { DSH_PERMISSION_MODE: mode }),
      `seat team:dev gives its mode only as DSH_PERMISSION_MODE. From 0.3.0 on batolin looks at start.permission_mode alone and will not start this seat, as it works in ${home}, which contains batolin's data directory (${data}). Write the mode as start.permission_mode, or give it another start.cwd.`,
    );
  // Passed on from the local process: whatever its value; not when the mode is written.
  const passed = (mode?: string) => said(home, mode, {}, "dsh", "dsh", ["DSH_PERMISSION_MODE"]);
  assert.match(passed(), /gives its mode only as DSH_PERMISSION_MODE/);
  assert.match(passed("workspace-write"), /its sandbox does not keep/);
  assert.equal(passed("read-only"), "");
  for (const none of [
    said(join(home, "project")),
    said(join(home, ".batolin-notes")),
    said(home, "read-only"),
    said(home, "danger-full-access"),
    said(join(home, "project"), undefined, { DSH_PERMISSION_MODE: "read-only" }),
    said(home, "read-only", { DSH_PERMISSION_MODE: "danger-full-access" }),
    said(home, undefined, {}, "claude-code"),
    sandboxChecks(null, { dataDir: data, env: {}, dsh: null }).join(""),
  ])
    assert.equal(none, "");
});

// Fails if the program is not that of the batolin that runs.
test("its own program: this package, and the Node.js that runs it", () => {
  const seat = (cwd: string) => {
    const start = { argv: ["dsh"], cwd, options: { provider: "p", model: "m" } };
    const seats = [{ line: "team", name: "dev", kind: "dsh", run: "manual", start }];
    return validateConfig(JSON.stringify({ version: 1, seats })).config ?? null;
  };
  const root = realpathSync(new URL("..", import.meta.url));
  const node = join(realpathSync(process.execPath), "..");
  const o = { dataDir: "/nowhere", env: { HOME: "/none" }, dsh: null };
  assert.match(sandboxChecks(seat(root), o)[0]?.message ?? "", /which is batolin's own/);
  assert.match(sandboxChecks(seat(node), o)[0]?.message ?? "", /contains batolin's own/);
  // dsh as batolin start found it, not on PATH.
  const dsh = join(root, "package.json");
  const its = sandboxChecks(seat(root), { ...o, dsh, program: [], modules: [] })[0]?.message ?? "";
  assert.match(its, /contains dsh's own program/);
});

// Fails if the running batolin's own modules are not where the check looks: from a checkout, the
// `src` of both packages, which is what these tests run.
test("the modules of this batolin: a seat in either package's source", () => {
  const own = realpathSync(join(import.meta.dirname, "..", "src", "cli"));
  const protocol = realpathSync(join(import.meta.dirname, "..", "..", "protocol", "src"));
  for (const cwd of [own, protocol]) {
    const start = { argv: ["dsh"], cwd, options: { provider: "p", model: "m" } };
    const seats = [{ line: "team", name: "dev", kind: "dsh", run: "manual", start }];
    const { config } = validateConfig(JSON.stringify({ version: 1, seats }));
    const o = { dataDir: "/none/data", env: { HOME: "/none/home" }, dsh: null };
    assert.match(sandboxChecks(config, o)[0]?.message ?? "", /batolin's own program/, cwd);
  }
});
