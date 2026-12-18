// batolin's status line command for Claude Code (adapters/claude-code/statusline.ts,
// cli/commands/statusline.ts): the person's own status line passed through, the context window
// and rate limits reported, and never held up. The CLI runs against a temporary account
// directory and a shell command written here; no real settings and no local process are touched.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { type TestContext, test } from "node:test";
import type { Exchange } from "../src/adapters/claude-code/hook/run.ts";
import {
  isBatolinStatusLine,
  OBSERVED_MAX_BYTES,
  observedOf,
  runStatusLine,
  STATUSLINE_BUDGET_MS,
  statusLineCommand,
  userStatusLine,
} from "../src/adapters/claude-code/statusline.ts";

const SESSION = "37e39487-0594-427d-901d-fde89620dd6d";
const INPUT = {
  session_id: SESSION,
  model: { display_name: "Opus" },
  context_window: { used_percentage: 42, context_window_size: 200000 },
  rate_limits: { five_hour: { used_percentage: 10, resets_at: 1797560000 } },
};

const stdinOf = (text: string) => {
  const s = new PassThrough();
  s.end(text);
  return s;
};

// Fails if batolin's own command is not told apart from the person's (it would run itself), or
// a quoted CLI path breaks the command.
test("statusLineCommand: batolin's own, told apart from the person's", () => {
  const mine = statusLineCommand(["/opt/my batolin/node", "/opt/batolin/cli.js"]);
  assert.equal(mine, "'/opt/my batolin/node' /opt/batolin/cli.js statusline run");
  assert.equal(isBatolinStatusLine(mine), true);
  assert.equal(isBatolinStatusLine("/home/u/.batolin/bin/batolin statusline run"), true);
  assert.equal(isBatolinStatusLine("~/bin/my-statusline.sh"), false);
  assert.equal(isBatolinStatusLine("echo statusline run now"), false);
  assert.throws(() => statusLineCommand([]));
});

// Fails if the person's command is not found in their settings, batolin's own is taken for it,
// or anything but a command is.
test("userStatusLine: the person's command, never batolin's", () => {
  const settings = (line: unknown) => JSON.stringify({ statusLine: line });
  assert.equal(userStatusLine(settings({ type: "command", command: "~/sl.sh" }), null), "~/sl.sh");
  assert.equal(
    userStatusLine(settings({ type: "command", command: "x statusline run" }), null),
    null,
  );
  assert.equal(
    userStatusLine(settings({ type: "command", command: "x statusline run" }), "~/was.sh"),
    "~/was.sh",
  );
  assert.equal(userStatusLine(settings({ type: "static", command: "x" }), null), null);
  assert.equal(userStatusLine("{ broken", null), null);
  assert.equal(userStatusLine(null, null), null);
  assert.equal(userStatusLine(JSON.stringify({}), null), null);
});

// Fails if anything but the two objects is reported, or one larger than the bound is.
test("observedOf: the two objects only, bounded", () => {
  assert.deepEqual(observedOf(INPUT), {
    context_window: INPUT.context_window,
    rate_limits: INPUT.rate_limits,
  });
  const big = { context_window: { blob: "x".repeat(OBSERVED_MAX_BYTES) }, rate_limits: [1] };
  assert.deepEqual(observedOf(big), {});
  assert.deepEqual(observedOf("nope"), {});
});

function exchangeRecorder(reply: () => Promise<never> | Promise<unknown[]> = async () => []) {
  const plans: Parameters<Exchange>[0][] = [];
  const exchange = (async (plan) => {
    plans.push(plan);
    return (await reply()) as never;
  }) as Exchange;
  return { plans, exchange };
}

// Fails if the person's output is not passed through as it came, the input does not reach their
// command as it came, or the two objects are not reported with the instance's credential and
// the session it is.
test("runStatusLine: the person's output as it came; the two objects reported", async () => {
  const { plans, exchange } = exchangeRecorder();
  const seen: { command: string; input: string }[] = [];
  const text = JSON.stringify(INPUT);
  const out = await runStatusLine({
    stdin: stdinOf(text),
    env: { BATOLIN: "1", BATOLIN_CREDENTIAL: "bt1.example" },
    pid: 4242,
    startedAt: 1797550000000,
    elapsedMs: () => 0,
    exchange,
    userCommand: "~/sl.sh",
    run: async (command, input) => {
      seen.push({ command, input });
      return "\x1b[32mOpus\x1b[0m 42%\n";
    },
  });
  assert.equal(out, "\x1b[32mOpus\x1b[0m 42%\n");
  assert.deepEqual(seen, [{ command: "~/sl.sh", input: text }]);
  assert.equal(plans.length, 1);
  const plan = plans[0] as unknown as {
    hello: Record<string, unknown>;
    requests: Record<string, unknown>[];
  };
  assert.equal(plan.hello["credential"], "bt1.example");
  assert.deepEqual(plan.hello["session_hint"], { host: "claude-code", session_id: SESSION });
  assert.deepEqual(plan.requests, [
    {
      op: "seat.report",
      seq: 1797550000000,
      observed: { context_window: INPUT.context_window, rate_limits: INPUT.rate_limits },
    },
  ]);
});

// Fails if a session that is no seat and has no session marker connects at all, or no output
// is given when the person has no status line of their own.
test("runStatusLine: no identity, nothing sent; no command of theirs, nothing shown", async () => {
  const { plans, exchange } = exchangeRecorder();
  const out = await runStatusLine({
    stdin: stdinOf(JSON.stringify(INPUT)),
    env: {},
    pid: 1,
    startedAt: Date.now(),
    elapsedMs: () => 0,
    exchange,
    userCommand: null,
    run: async () => "never",
  });
  assert.equal(out, "");
  assert.equal(plans.length, 0);
});

// Fails if a local process that does not answer holds up the person's status line past the
// time limit.
test("runStatusLine: a report that hangs does not hold the output up", async () => {
  const { exchange } = exchangeRecorder(() => new Promise<never>(() => {}));
  const t0 = performance.now();
  const out = await runStatusLine({
    stdin: stdinOf(JSON.stringify(INPUT)),
    env: { BATOLIN: "1", BATOLIN_CREDENTIAL: "bt1.example" },
    pid: 1,
    startedAt: Date.now(),
    elapsedMs: () => performance.now() - t0,
    exchange,
    userCommand: "x",
    run: async () => "shown",
  });
  assert.equal(out, "shown");
  assert.ok(performance.now() - t0 < STATUSLINE_BUDGET_MS + 500);
});

/** A temporary account directory whose settings run `command` as the status line. */
function account(t: TestContext, command: string | null) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-sl-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (command !== null) {
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ statusLine: { type: "command", command } }),
    );
  }
  return dir;
}

const CLI = new URL("../src/cli/main.ts", import.meta.url).pathname;

function cli(env: Record<string, string>, input: string) {
  return new Promise<{ code: number | null; out: string; ms: number }>((resolve) => {
    const t0 = performance.now();
    const child = spawn(process.execPath, [CLI, "statusline", "run"], {
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (c: string) => {
      out += c;
    });
    child.on("close", (code) => resolve({ code, out, ms: performance.now() - t0 }));
    child.stdin.end(input);
  });
}

// Fails if the CLI does not run the person's own command from the account's settings with the
// input as it came, or prints anything of its own.
test("statusline run: the account's own status line, as it came", async (t) => {
  const dir = account(t, `printf 'mine:'; wc -c | tr -d ' '`);
  const input = JSON.stringify(INPUT);
  const r = await cli({ PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: dir }, input);
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), `mine:${Buffer.byteLength(input)}`);
});

// Fails if a person's command that does not end holds the status line up past the limit, its
// output so far is not shown, or it is left running (its process group is ended).
test("statusline run: a slow command is cut at the limit, its output so far shown", async (t) => {
  const dir = account(t, null);
  const pidFile = join(dir, "sleeper.pid");
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      statusLine: {
        type: "command",
        command: `printf 'partial'; sleep 30 & echo $! > '${pidFile}'; wait`,
      },
    }),
  );
  const r = await cli({ PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: dir }, "{}");
  assert.equal(r.code, 0);
  assert.equal(r.out, "partial");
  assert.ok(r.ms < STATUSLINE_BUDGET_MS + 1500, `${r.ms} ms`);
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  let alive = true;
  for (let i = 0; i < 50 && alive; i++) {
    try {
      process.kill(pid, 0);
      await new Promise((res) => setTimeout(res, 20));
    } catch {
      alive = false;
    }
  }
  if (alive) process.kill(pid, "SIGKILL");
  assert.equal(alive, false, "the command's process group was ended");
});
