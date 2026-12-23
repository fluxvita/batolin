// batolin's status line command for Claude Code (adapters/claude-code/statusline.ts,
// cli/commands/statusline.ts): the person's own status line passed through, the context window
// and rate limits reported, and never held up. The CLI runs against a temporary account
// directory and a shell command written here; no real settings and no local process are touched.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
import { OUTPUT_MAX_BYTES, runShell } from "../src/cli/commands/statusline.ts";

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

// Fails if batolin's own command is not told apart from the person's (it would run itself),
// wherever in the command it is (wrapped by hand), or another program's `statusline run` is.
test("isBatolinStatusLine: this batolin's programs, anywhere in the command", () => {
  const entry = "/home/u/.batolin/bin/batolin";
  const mine = statusLineCommand(["/opt/my batolin/node", "/opt/batolin/cli.js"]);
  assert.equal(mine, "'/opt/my batolin/node' /opt/batolin/cli.js statusline run");
  assert.equal(isBatolinStatusLine(mine, ["/opt/batolin/cli.js"]), true);
  assert.equal(isBatolinStatusLine(`'${entry}' statusline run`, [entry]), true);
  assert.equal(isBatolinStatusLine(`'${entry}' statusline run 2>/dev/null`, [entry]), true);
  assert.equal(isBatolinStatusLine(`'${entry}' statusline run | cat`, [entry]), true);
  assert.equal(isBatolinStatusLine("mytool statusline run", [entry]), false);
  assert.equal(isBatolinStatusLine("~/bin/my-statusline.sh", [entry]), false);
  assert.equal(isBatolinStatusLine(`'${entry}' doctor`, [entry]), false);
  assert.throws(() => statusLineCommand([]));
});

// Fails if the person's command is not found in their settings, batolin's own is taken for it,
// or anything but a command is.
test("userStatusLine: the person's command, never batolin's", () => {
  const entry = "/home/u/.batolin/bin/batolin";
  const ours = `'${entry}' statusline run`;
  const settings = (line: unknown) => JSON.stringify({ statusLine: line });
  const user = (text: string | null, recorded: string | null) =>
    userStatusLine(text, recorded, [entry]);
  assert.equal(user(settings({ type: "command", command: "~/sl.sh" }), null), "~/sl.sh");
  assert.equal(user(settings({ type: "command", command: ours }), null), null);
  assert.equal(user(settings({ type: "command", command: ours }), "~/was.sh"), "~/was.sh");
  assert.equal(
    user(settings({ type: "command", command: "mytool statusline run" }), null),
    "mytool statusline run",
  );
  assert.equal(user(settings({ type: "static", command: "x" }), null), null);
  assert.equal(user("{ broken", null), null);
  assert.equal(user(null, null), null);
  assert.equal(user(JSON.stringify({}), null), null);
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

// Fails if the limit is raised: it is how long a person's status line may be held up (4.11).
test("the time limit: two seconds at most", () => {
  assert.ok(STATUSLINE_BUDGET_MS <= 2_000, `${STATUSLINE_BUDGET_MS} ms`);
});

// Fails if a local process that does not answer holds up the person's status line past the
// time limit.
test("runStatusLine: a report that hangs does not hold the output up", async () => {
  // The limit is reached once the report is under way.
  let over = false;
  const { plans, exchange } = exchangeRecorder(() => {
    over = true;
    return new Promise<never>(() => {});
  });
  const shown = runStatusLine({
    stdin: stdinOf(JSON.stringify(INPUT)),
    env: { BATOLIN: "1", BATOLIN_CREDENTIAL: "bt1.example" },
    pid: 1,
    startedAt: Date.now(),
    elapsedMs: () => (over ? STATUSLINE_BUDGET_MS : 0),
    exchange,
    userCommand: "x",
    run: async () => "shown",
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const held = new Promise<string>((res) => {
    timer = setTimeout(res, 20_000, "held up");
  });
  assert.equal(await Promise.race([shown, held]), "shown");
  clearTimeout(timer);
  assert.equal(plans.length, 1, "a report was under way");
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

const CLOCK = new URL("./statusline-clock.mjs", import.meta.url).href;

/**
 * Runs the CLI's status line for the account `dir`, its time limit reached once the file `once`
 * has something in it (none: not while it runs), and whether it was reached.
 */
async function cli(dir: string, input: string, once?: string) {
  const firedFile = join(dir, "fired");
  const child = spawn(process.execPath, ["--import", CLOCK, CLI, "statusline", "run"], {
    env: {
      PATH: process.env["PATH"] ?? "",
      CLAUDE_CONFIG_DIR: dir,
      BL_TEST_FIRED: firedFile,
      ...(once === undefined ? {} : { BL_TEST_LIMIT_ONCE: once }),
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (c: string) => {
    out += c;
  });
  const code = await new Promise<number | null>((resolve) => {
    child.on("close", resolve);
    child.stdin.end(input);
  });
  return { code, out, limit: existsSync(firedFile) };
}

// Fails if the CLI does not run the person's own command from the account's settings with the
// input as it came, or prints anything of its own.
test("statusline run: the account's own status line, as it came", async (t) => {
  const dir = account(t, `printf 'mine:'; wc -c | tr -d ' '`);
  const input = JSON.stringify(INPUT);
  const r = await cli(dir, input);
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), `mine:${Buffer.byteLength(input)}`);
  // Done when the person's command is: never held to the limit on every refresh.
  assert.equal(r.limit, false, "ended without its limit");
});

// Fails if a person's command that does not end holds the status line up past the limit, its
// output so far is not shown, or it is left running (its process group is ended).
test("statusline run: a slow command is cut at the limit, its output so far shown", async (t) => {
  const dir = account(t, null);
  const pidFile = join(dir, "sleeper.pid");
  const ended = join(dir, "ended");
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      statusLine: {
        type: "command",
        command: `printf 'partial'; sleep 30 & echo $! > '${pidFile}'; wait; echo > '${ended}'`,
      },
    }),
  );
  const r = await cli(dir, "{}", pidFile);
  assert.equal(r.code, 0);
  assert.equal(r.out, "partial");
  assert.equal(existsSync(ended), false, "cut before the command ended by itself");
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

// Fails if a person's command that runs batolin's status line again (through a path batolin does
// not know as its own) starts a chain of status lines (each a process group of its own) instead
// of the inner one doing nothing: `ran` is what the inner one prints when it goes on. Run with a
// limit of the test's own: the CLI's 2 s cover its own start-up too, and with the inner one's
// they were over on a loaded CI runner.
test("statusline run: run again inside the person's command, nothing (no chain)", async (t) => {
  const dir = account(t, "printf ran");
  const link = join(dir, "other-cli.ts");
  symlinkSync(CLI, link);
  const env = { PATH: process.env["PATH"] ?? "", CLAUDE_CONFIG_DIR: dir };
  const command = `'${process.execPath}' '${link}' statusline run; printf end`;
  assert.equal(await runShell(command, "{}", 25_000, env), "end");
});

// Fails if a process the person's command started in a session of its own (out of its process
// group, still holding the pipe) keeps the status line from ending at its limit.
test("statusline run: a process left in its own session does not hold it up", async (t) => {
  const dir = account(t, null);
  const pidFile = join(dir, "escaped.pid");
  const ended = join(dir, "ended");
  // It says its process id once it is in its own session, and when it ends by itself.
  const escaped =
    `POSIX::setsid(); open(F, ">", "${pidFile}"); print F $$; close(F); ` +
    `sleep 30; open(F, ">", "${ended}");`;
  writeFileSync(
    join(dir, "settings.json"),
    JSON.stringify({
      statusLine: {
        type: "command",
        command: `printf x; perl -MPOSIX -e '${escaped}' &`,
      },
    }),
  );
  const r = await cli(dir, "{}", pidFile);
  try {
    process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
  } catch {
    // Gone.
  }
  assert.equal(r.out, "x");
  assert.equal(existsSync(ended), false, "ended before the process left behind did");
});

// Fails if output past the bound loses a chunk in the middle and then goes on with later ones
// (what is shown must be a beginning of what the command printed).
test("statusline run: output past the bound is cut, never spliced", async (t) => {
  // 60000 bytes, then a chunk that does not fit, then a small one that would.
  const dir = account(
    t,
    `head -c 60000 /dev/zero | tr '\\0' a; sleep 0.2; head -c 10000 /dev/zero | tr '\\0' b; sleep 0.2; printf TAIL`,
  );
  const r = await cli(dir, "{}");
  assert.ok(Buffer.byteLength(r.out) <= OUTPUT_MAX_BYTES, `${Buffer.byteLength(r.out)}`);
  assert.equal(r.out, "a".repeat(60000), "a beginning of what it printed, nothing spliced");
});
