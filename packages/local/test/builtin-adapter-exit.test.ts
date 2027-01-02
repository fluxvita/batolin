import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { CLAUDE_CODE_MAIN } from "../src/local/builtin-adapters.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import {
  alive,
  identity,
  inProcessWithStore,
  removeTree,
  Sandbox,
  TEST_HOME,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";

// The adapter that comes with batolin never outlives the local process that started it (4.13):
// started with --builtin=<pid>, it speaks on the connection inherited on fd 3 and stops when
// that connection ends, when it is refused `taken`, and when its parent is no longer that pid.
// Real adapter processes, with no `claude` on PATH and an empty Claude configuration directory,
// so nothing reaches the user's own host sessions.

/** An environment for a real adapter: the sandbox's data directory, no host to reach. */
function adapterEnv(t: TestContext, home: string): NodeJS.ProcessEnv {
  const empty = mkdtempSync(join(tmpdir(), "bl-cc-"));
  t.after(() => removeTree(empty));
  return {
    PATH: dirname(process.execPath),
    HOME: TEST_HOME,
    CLAUDE_CONFIG_DIR: empty,
    BATOLIN_HOME: home,
  };
}

/** A real builtin adapter started by this process, its inherited connection on fd 3. */
function startAdapter(t: TestContext, home: string) {
  const child = spawn(process.execPath, [CLAUDE_CODE_MAIN, `--builtin=${process.pid}`], {
    env: adapterEnv(t, home),
    stdio: ["ignore", "ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  let err = "";
  child.stderr?.on("data", (d) => {
    err += String(d);
  });
  return { child, connection: child.stdio[3] as Socket, stderr: () => err };
}

/**
 * Resolves with the exit code, the signal that ended it (`signal SIGTERM`), or "still running"
 * after `ms`: a failure then says which.
 */
function exitWithin(child: ChildProcess, ms: number): Promise<number | string> {
  return Promise.race([
    new Promise<number | string>((r) =>
      child.once("exit", (code, signal) => r(code ?? `signal ${signal ?? "?"}`)),
    ),
    new Promise<number | string>((r) =>
      setTimeout(() => {
        if (child.exitCode !== null || child.signalCode !== null) {
          r(child.exitCode ?? `signal ${child.signalCode ?? "?"}`);
        } else {
          r("still running");
        }
      }, ms).unref(),
    ),
  ]);
}

// Fails if a builtin adapter whose parent was killed keeps running while its inherited
// connection stays open (another process holds the far end here): the parent check alone.
test("its parent killed: the builtin adapter stops", async (t) => {
  const sb = new Sandbox(t);
  // The parent passes its own fd 3 on: the far end stays with this test process.
  const parent = spawn(
    process.execPath,
    [
      "-e",
      `const c = require("node:child_process").spawn(process.execPath, [${JSON.stringify(CLAUDE_CODE_MAIN)}, "--builtin=" + process.pid], { stdio: ["ignore", "ignore", "ignore", 3] }); console.log(c.pid); setInterval(() => {}, 1000);`,
    ],
    { env: adapterEnv(t, sb.home), stdio: ["ignore", "pipe", "ignore", "pipe"] },
  );
  t.after(() => parent.kill("SIGKILL"));
  let out = "";
  parent.stdout?.on("data", (d) => {
    out += String(d);
  });
  await until(() => /^\d+\n/.test(out), 10_000);
  const adapter = Number.parseInt(out, 10);
  t.after(() => {
    try {
      process.kill(adapter, "SIGKILL");
    } catch {
      // Gone, as it should be.
    }
  });
  // Long enough to have loaded and started watching its parent.
  await new Promise((r) => setTimeout(r, 1_500));
  assert.ok(alive(adapter), "the adapter runs while its parent does");
  parent.kill("SIGKILL");
  await until(() => !alive(adapter), 10_000);
});

// Fails if a builtin adapter keeps running once its inherited connection ends (the local
// process gone, or closing it), instead of stopping.
test("its inherited connection ended: the builtin adapter stops", async (t) => {
  const sb = new Sandbox(t);
  const a = startAdapter(t, sb.home);
  // Long enough for it to have started and sent its hello on fd 3.
  await new Promise((r) => setTimeout(r, 1_500));
  assert.equal(a.child.exitCode, null, `still running before: ${a.stderr()}`);
  a.connection.destroy();
  assert.equal(await exitWithin(a.child, 15_000), 0, a.stderr());
  assert.match(a.stderr(), /inherited from the local process is gone/);
});

// Fails if a builtin adapter refused `taken` on its inherited connection connects again
// instead of stopping.
test("refused taken: the builtin adapter stops", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  // builtin false: an external adapter holds the host, so the inherited one is refused taken.
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({ version: 1, adapters: { "claude-code": { builtin: false } } }),
    { mode: 0o600 },
  );
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots: new ProcessSnapshots({ read: async () => "" }),
  }));
  await local.start(identity(sb.home));
  const external = await sb.raw();
  t.after(() => external.close());
  const held = await external.helloReply({
    client: { kind: "adapter", version: "9.9" },
    adapter: testDeclaration("claude-code"),
  });
  assert.equal(held["ok"], true, JSON.stringify(held));
  const a = startAdapter(t, sb.home);
  local.adoptBuiltin("claude-code", a.connection);
  assert.equal(await exitWithin(a.child, 15_000), 0, a.stderr());
  assert.match(a.stderr(), /refused taken/);
});

// Fails if a builtin adapter whose stop is held up (here a host command that ignores SIGTERM)
// keeps running past 10 s after SIGTERM: the local process's SIGKILL may never come.
test("its stop held up: the builtin adapter is gone 10 s after SIGTERM", async (t) => {
  const sb = new Sandbox(t);
  // A `claude` that ignores SIGTERM and sleeps: `claude --version` at start never returns.
  const bin = mkdtempSync(join(tmpdir(), "bl-bin-"));
  t.after(() => removeTree(bin));
  const pidFile = join(bin, "pid");
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh\necho $$ > ${pidFile}\ntrap '' TERM\nexec sleep 20\n`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  let fake = 0;
  t.after(() => {
    try {
      if (fake > 0) process.kill(fake, "SIGKILL");
    } catch {
      // Gone.
    }
  });
  const env = {
    ...adapterEnv(t, sb.home),
    PATH: `${bin}:${dirname(process.execPath)}:/bin:/usr/bin`,
  };
  const child = spawn(process.execPath, [CLAUDE_CODE_MAIN, `--builtin=${process.pid}`], {
    env,
    stdio: ["ignore", "ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  await until(() => {
    try {
      fake = Number.parseInt(readFileSync(pidFile, "utf8"), 10) || 0;
    } catch {
      // Not yet.
    }
    return fake > 0;
  }, 10_000);
  const sent = Date.now();
  child.kill("SIGTERM");
  assert.equal(await exitWithin(child, 15_000), 1);
  const took = Date.now() - sent;
  assert.ok(took >= 9_000, `gone after ${took} ms, not by the hard limit`);
});
