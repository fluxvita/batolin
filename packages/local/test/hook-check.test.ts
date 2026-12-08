// `batolin doctor`'s look at the hooks installed in a Claude Code settings file (4.13 as of
// !268): the hook commands still there and runnable, the entry cli:install wrote still with its
// Node.js and checkout, and hooks bound to one Node.js pointed out. Temporary files only.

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
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { hookCommand } from "../src/adapters/claude-code/hook/command.ts";
import { hookSettings } from "../src/adapters/claude-code/launch.ts";
import {
  boundToNode,
  commandProblem,
  hookChecks,
  installedHooks,
  SHIM_MARKER,
  shWords,
} from "../src/cli/hook-check.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox } from "./helpers.ts";

assertNotRoot();

function tmp(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-hookcheck-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** An entry as cli:install writes it, running `node` and `main`. */
function shim(path: string, node: string, main: string): string {
  writeFileSync(
    path,
    `#!/bin/sh\n${SHIM_MARKER}\nnode='${node}'\nmain='${main}'\nexec "$node" "$main" "$@"\n`,
    { mode: 0o755 },
  );
  return path;
}

/** A settings file with batolin's hooks for `argv` (and the person's own hook). */
function settings(file: string, argv: string[], env: Record<string, string> = {}) {
  const hooks = hookSettings(hookCommand(argv), undefined, env);
  hooks["Stop"]?.unshift({ hooks: [{ type: "command", command: "say done", timeout: 5 }] });
  writeFileSync(file, JSON.stringify({ model: "opus", hooks }));
}

describe("reading hook commands", () => {
  // Fails if the marker doctor looks for is not the one cli:install writes.
  it("the shim's marker is cli:install's", () => {
    // Read as text: scripts/ is outside this package.
    const script = readFileSync(new URL("../../../scripts/cli-shim.ts", import.meta.url), "utf8");
    assert.ok(script.includes(`export const MARKER = ${JSON.stringify(SHIM_MARKER)};`));
  });

  // Fails if sh's simple words (quotes, an escaped character, '\'' ) are not split as sh does, or
  // a command with anything else is taken as one batolin wrote.
  it("shWords: as sh splits a simple command", () => {
    assert.deepEqual(shWords("A='x y' /b/batolin hook claude-code Stop"), [
      "A=x y",
      "/b/batolin",
      "hook",
      "claude-code",
      "Stop",
    ]);
    assert.deepEqual(shWords("'/a b'\\''c' x\\ y"), ["/a b'c", "x y"]);
    for (const bad of ['"x"', "$HOME/b", "a;b", "a|b", "`x`", "'open"]) {
      assert.equal(shWords(bad), null, bad);
    }
  });

  // Fails if batolin's entries are not found in every event (by their end), or the person's own
  // hooks are taken for batolin's, or a file that is not JSON gives anything.
  it("installedHooks: batolin's entries only", () => {
    const text = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ command: "say done" }, { command: "/x/batolin hook claude-code Stop" }] },
        ],
        SessionStart: [{ matcher: "*", hooks: [{ command: "/y hook claude-code SessionStart" }] }],
        Other: "nonsense",
      },
    });
    assert.deepEqual(installedHooks(text), [
      { event: "Stop", command: "/x/batolin hook claude-code Stop" },
      { event: "SessionStart", command: "/y hook claude-code SessionStart" },
    ]);
    assert.deepEqual(installedHooks("{ nope"), []);
  });

  // Fails if a command running a script under a particular Node.js (the form before !268) is
  // not told from one running the entry, with or without BATOLIN_HOME before it.
  it("boundToNode: a script given to the program", () => {
    assert.equal(boundToNode("/n/node /c/cli/main.ts hook claude-code Stop"), true);
    assert.equal(boundToNode("/b/batolin hook claude-code Stop"), false);
    assert.equal(boundToNode("BATOLIN_HOME=/h /b/batolin hook claude-code Stop"), false);
  });
});

describe("what is wrong with a hook command", () => {
  // Fails if a program gone, one that cannot be run, or a bare name not on PATH is not a
  // problem, or a runnable one (after an assignment, or found on PATH) is.
  it("the program: there and runnable", (t) => {
    const dir = tmp(t);
    const ok = join(dir, "batolin");
    writeFileSync(ok, "#!/bin/sh\n", { mode: 0o755 });
    assert.equal(commandProblem(`BATOLIN_HOME=/h ${ok} hook claude-code Stop`, ""), null);
    assert.equal(commandProblem("batolin hook claude-code Stop", dir), null);
    assert.match(
      commandProblem(`${join(dir, "gone")} hook claude-code Stop`, "") ?? "",
      /is not there or cannot be run: run pnpm cli:install/,
    );
    chmodSync(ok, 0o644);
    assert.match(commandProblem(`${ok} hook claude-code Stop`, "") ?? "", /cannot be run/);
    assert.match(
      commandProblem("batolin hook claude-code Stop", "/nowhere") ?? "",
      /batolin is not found on PATH/,
    );
  });

  // Fails if an entry of cli:install's whose Node.js or checkout is gone is not a problem (it is
  // there and runnable, and still cannot run the hook), or one with both is.
  it("cli:install's entry: its Node.js and its checkout", (t) => {
    const dir = tmp(t);
    const main = join(dir, "main.ts");
    writeFileSync(main, "");
    const good = shim(join(dir, "good"), process.execPath, main);
    assert.equal(commandProblem(`${good} hook claude-code Stop`, ""), null);
    const noNode = shim(join(dir, "no-node"), join(dir, "node-gone"), main);
    assert.match(
      commandProblem(`${noNode} hook claude-code Stop`, "") ?? "",
      /runs a Node\.js that is gone .*: run pnpm cli:install again/,
    );
    const noMain = shim(join(dir, "no-main"), process.execPath, join(dir, "moved.ts"));
    assert.match(
      commandProblem(`${noMain} hook claude-code Stop`, "") ?? "",
      /runs a checkout that is gone/,
    );
  });

  // Fails if a directory that is not there gives warnings; no file, a file without batolin's
  // hooks, or one missing an event is not one hook_missing naming the missing events; broken
  // hooks are not one warning per problem naming their events; or hooks bound to one Node.js are
  // not pointed out (while working).
  it("hookChecks: missing events, then one warning per problem, with its events", (t) => {
    const dir = tmp(t);
    const file = join(dir, "settings.json");
    assert.deepEqual(hookChecks(join(dir, "nowhere"), ""), [], "no directory, nothing to say");
    const none = hookChecks(dir, "");
    assert.deepEqual(
      none.map((w) => w.kind),
      ["hook_missing"],
    );
    assert.match(
      none[0]?.message ?? "",
      /hook for SessionStart, UserPromptSubmit, Stop, StopFailure is not in .*settings\.json.*batolin hook install/,
    );
    writeFileSync(file, '{"hooks": {"Stop": [{"hooks": [{"command": "say"}]}]}}');
    assert.deepEqual(
      hookChecks(dir, "").map((w) => w.kind),
      ["hook_missing"],
    );
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const entry = join(bin, "batolin");
    writeFileSync(entry, "#!/bin/sh\n", { mode: 0o755 });
    settings(file, [entry], { BATOLIN_HOME: "/h" });
    assert.deepEqual(hookChecks(dir, ""), [], "all well");
    // One event's hook taken out by hand: that event alone is missing.
    const partial = JSON.parse(readFileSync(file, "utf8"));
    delete partial.hooks.StopFailure;
    writeFileSync(file, JSON.stringify(partial));
    const one = hookChecks(dir, "");
    assert.equal(one.length, 1);
    assert.match(one[0]?.message ?? "", /hook for StopFailure is not in/);
    settings(file, [entry], { BATOLIN_HOME: "/h" });
    rmSync(entry);
    const broken = hookChecks(dir, "");
    assert.equal(broken.length, 1);
    assert.equal(broken[0]?.kind, "hook_broken");
    assert.match(
      broken[0]?.message ?? "",
      /hook for SessionStart, UserPromptSubmit, Stop, StopFailure in .*settings\.json cannot run/,
    );
    settings(file, [process.execPath, join(dir, "cli", "main.ts")]);
    const bound = hookChecks(dir, "");
    assert.deepEqual(
      bound.map((w) => w.kind),
      ["hook_node_bound"],
    );
    assert.match(bound[0]?.message ?? "", /runs a particular Node\.js.*batolin hook install again/);
  });
});

describe("hookChecks: what fixes a missing hook", () => {
  // Fails if a missing hook in a settings.json that is a symbolic link points at hook install
  // (which skips it) rather than hook print, or in one install cannot read (not JSON, hooks not
  // shaped as the host's) at hook install rather than at fixing the file first.
  it("a symbolic link: hook print; a file install cannot read: fix it first", (t) => {
    const dir = tmp(t);
    const file = join(dir, "settings.json");
    const target = join(dir, "elsewhere.json");
    writeFileSync(target, "{}");
    symlinkSync(target, file);
    const linked = hookChecks(dir, "");
    assert.equal(linked[0]?.kind, "hook_missing");
    assert.match(linked[0]?.message ?? "", /symbolic link.*batolin hook print/);
    rmSync(file);
    for (const text of ["{ not json", '{"hooks": []}']) {
      writeFileSync(file, text);
      const broken = hookChecks(dir, "");
      assert.equal(broken[0]?.kind, "hook_missing", text);
      assert.match(broken[0]?.message ?? "", /cannot read it .*fix the file first/, text);
    }
    writeFileSync(file, "{}");
    assert.match(hookChecks(dir, "")[0]?.message ?? "", /; run batolin hook install$/);
  });
});

// Fails if doctor does not report a broken installed hook, or reads anything but the
// configuration directory named by the command's own environment.
it("doctor: a broken installed hook is a warning", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "rules"), { mode: 0o700 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const home = tmp(t);
  mkdirSync(join(home, ".claude"));
  settings(join(home, ".claude", "settings.json"), [join(home, "gone", "batolin")]);
  const stdout = new PassThrough();
  const out: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  await main(
    ["doctor", "--json"],
    {
      env: { BATOLIN_HOME: sb.home, HOME: home },
      stdin: Readable.from([]),
      stdout,
      stderr: new PassThrough(),
    },
    COMMANDS,
  );
  const json = JSON.parse(out.join(""));
  const hooks = json.warnings.filter((w: { kind: string }) => w.kind === "hook_broken");
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].host, "claude-code");
});

// Fails if doctor looks only at the command's own configuration directory and not also at the
// accounts config.json lists (adapters.claude-code env and scan), reports a listed directory
// that is not there, or reports the same directory twice when two entries name it.
it("doctor: every account config.json lists, each once; one not there, not reported", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "rules"), { mode: 0o700 });
  const home = tmp(t);
  const own = join(home, ".claude");
  const work = join(home, ".claude-work");
  mkdirSync(own);
  mkdirSync(work);
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({
      version: 1,
      adapters: {
        "claude-code": {
          builtin: false,
          env: { CLAUDE_CONFIG_DIR: work },
          scan: [
            { CLAUDE_CONFIG_DIR: work },
            { CLAUDE_CONFIG_DIR: join(home, ".claude-gone") },
            {},
          ],
        },
      },
    }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const bin = join(home, "bin");
  mkdirSync(bin);
  const entry = join(bin, "batolin");
  writeFileSync(entry, "#!/bin/sh\n", { mode: 0o755 });
  settings(join(own, "settings.json"), [entry]);
  const stdout = new PassThrough();
  const out: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  await main(
    ["doctor", "--json"],
    {
      env: { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout,
      stderr: new PassThrough(),
    },
    COMMANDS,
  );
  const json = JSON.parse(out.join(""));
  const hooks = json.warnings.filter((w: { kind: string }) => w.kind.startsWith("hook_"));
  assert.deepEqual(
    hooks.map((w: { kind: string }) => w.kind),
    ["hook_missing"],
    JSON.stringify(hooks),
  );
  assert.ok(hooks[0].message.includes(join(work, "settings.json")));
});
