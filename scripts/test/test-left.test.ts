import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { fileURLToPath } from "node:url";

// test-left.ts, run as `pnpm test` runs it: over a test file that starts a process like a hub's.

const PRELOAD = fileURLToPath(new URL("../test-stdout.ts", import.meta.url));

/**
 * A run of one test that starts `<dir>/hub/main.js` detached, its data directory in a directory
 * the test makes (`home` instead when given), then does `then`; the pid it had.
 */
function run(t: TestContext, then: string, home?: string) {
  const dir = mkdtempSync(join(tmpdir(), "bl-left-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "hub"));
  const [hub, pidFile, file] = [
    join(dir, "hub", "main.js"),
    join(dir, "pid"),
    join(dir, "a.test.mjs"),
  ];
  writeFileSync(hub, "setInterval(() => {}, 1e9);\n");
  writeFileSync(
    file,
    `import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
test("passes", async () => {
  const made = mkdtempSync(join(tmpdir(), "bl-made-"));
  const env = { PATH: process.env.PATH, BATOLIN_HOME: ${home === undefined ? 'join(made, "home")' : JSON.stringify(home)} };
  const p = spawn(process.execPath, [${JSON.stringify(hub)}], { detached: true, stdio: "ignore", env });
  p.unref();
  writeFileSync(${JSON.stringify(pidFile)}, String(p.pid));
  await new Promise((r) => p.once("spawn", r));
  rmSync(made, { recursive: true });
  ${then}
});
`,
  );
  const env = { ...process.env };
  delete env["NODE_TEST_CONTEXT"];
  const args = ["--test", "--import", PRELOAD, "--test-force-exit", file];
  const r = spawnSync(process.execPath, args, { encoding: "utf8", env, timeout: 25_000 });
  const pid = Number(readFileSync(pidFile, "utf8"));
  t.after(() => {
    if (alive(pid)) process.kill(pid, "SIGKILL");
  });
  return { code: r.status, text: r.stdout + r.stderr, pid };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether `pid` goes within `ms`: one sent SIGKILL may be there for a moment more. */
async function goes(pid: number, ms = 10_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return !alive(pid);
}

// Fails if a file whose tests pass, and leave a hub running with its directory deleted, passes; or
// if that hub runs on, or is not named.
test("a hub left running: the file fails, the hub is stopped", async (t) => {
  const r = run(t, "");
  assert.notEqual(r.code, 0, r.text);
  assert.match(r.text, new RegExp(`hub/main\\.js \\(pid ${r.pid}, .*still ran`));
  assert.equal(await goes(r.pid), true);
});

// Fails if one stopped by its test fails the file, or one that takes a moment to go does.
test("stopped, at once or a moment later: the file passes", (t) => {
  assert.equal(run(t, "p.kill();").code, 0);
  const later =
    "spawn('/bin/sh', ['-c', `sleep 1; kill ${p.pid}`], { detached: true, stdio: 'ignore' }).unref();";
  const r = run(t, later);
  assert.equal(r.code, 0, r.text);
});

// Fails if a process with a data directory the test did not make is stopped, or fails the file.
test("another's hub: left alone", (t) => {
  const r = run(t, "", join(tmpdir(), "somebody-elses", "home"));
  assert.equal(r.code, 0, r.text);
  assert.equal(alive(r.pid), true);
});
