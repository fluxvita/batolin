import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sandboxChecks } from "../src/cli/doctor-sandbox.ts";
import { validateConfig } from "../src/protocol/config.ts";
import "./helpers.ts";

// Fails if a dsh seat that may write batolin's data directory or program is not named (its home
// directory, a link to it, a directory inside; the mode not written, or in its environment), or one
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
  const said = (cwd: string, mode?: string, env: Record<string, string> = {}, kind = "dsh") => {
    const start = {
      ...{ argv: ["dsh"], cwd, env, options: { provider: "p", model: "m" } },
      ...(mode === undefined ? {} : { permission_mode: mode }),
    };
    const seats = [{ line: "team", name: "dev", kind, run: "manual", start }];
    const { config } = validateConfig(JSON.stringify({ version: 1, seats }));
    assert.ok(config);
    const found = sandboxChecks(config, data, [program, join(dir, "node", "bin", "node")]);
    assert.ok(found.every((f) => f.code === "sandbox_covers_batolin" && f.level === "warning"));
    return found.map((f) => f.message).join("\n");
  };
  assert.equal(
    said(home),
    `seat team:dev works in ${home}, which contains batolin's data directory (${data}): its sandbox does not keep it from changing batolin. From 0.3.0 on batolin will not start such a seat. Give it another start.cwd, for example the project's own directory instead of your home directory.`,
  );
  assert.match(said(join(dir, "link")), /\/link, which contains batolin's data directory/);
  assert.match(said("/"), /works in \/, which contains batolin's data directory/);
  assert.match(said(data), /which is batolin's data directory/);
  assert.match(said(join(data, "lines")), /which is inside batolin's data directory/);
  assert.match(said(join(data, "not-there")), /which is inside batolin's data directory/);
  assert.match(said(join(dir, "opt")), /which contains batolin's own program/);
  assert.match(said(join(dir, "node")), /which contains batolin's own program .*bin\/node/);
  assert.notEqual(said(home, "workspace-write"), "");
  assert.notEqual(said(home, undefined, { DSH_PERMISSION_MODE: "workspace-write" }), "");
  assert.notEqual(said(home, "workspace-write", { DSH_PERMISSION_MODE: "read-only" }), "");
  for (const mode of ["read-only", "danger-full-access"])
    assert.equal(
      said(home, undefined, { DSH_PERMISSION_MODE: mode }),
      `seat team:dev gives its mode only as DSH_PERMISSION_MODE. From 0.3.0 on batolin looks at start.permission_mode alone and will not start this seat, as it works in ${home}, which contains batolin's data directory (${data}). Write the mode as start.permission_mode, or give it another start.cwd.`,
    );
  for (const none of [
    said(join(home, "project")),
    said(join(home, ".batolin-notes")),
    said(home, "read-only"),
    said(home, "danger-full-access"),
    said(join(home, "project"), undefined, { DSH_PERMISSION_MODE: "read-only" }),
    said(home, "read-only", { DSH_PERMISSION_MODE: "danger-full-access" }),
    said(home, undefined, {}, "claude-code"),
    sandboxChecks(null, data).join(""),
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
  assert.match(sandboxChecks(seat(root), "/nowhere")[0]?.message ?? "", /which is batolin's own/);
  const node = join(realpathSync(process.execPath), "..");
  assert.match(sandboxChecks(seat(node), "/nowhere")[0]?.message ?? "", /contains batolin's own/);
});
