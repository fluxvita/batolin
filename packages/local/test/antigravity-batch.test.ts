// One batch on Antigravity's CLI (adapters/antigravity/batch.ts), against a fake `agy`: a Node
// script that records its argv and stdin and answers in stream-json. Real Antigravity is never run.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { batchArgs, runBatch } from "../src/adapters/antigravity/batch.ts";

const C1 = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";

/** A fake agy: records argv and stdin, then `init`, then (after `delayMs`) `result`. */
function fake(
  t: TestContext,
  o: { delayMs?: number; conversation?: string; child?: boolean } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-agyfake-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const record = join(dir, "record.json");
  const script = join(dir, "agy.mjs");
  writeFileSync(
    script,
    `
import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
const args = process.argv.slice(2);
// As agy: -p and --print take a value, so given alone they take the next word for the prompt.
const alone = args.findIndex((a) => a === "-p" || a === "--print" || a === "--prompt");
if (alone >= 0) {
  process.stderr.write("Error: -p took " + JSON.stringify(args[alone + 1] ?? "") + " as its prompt\\n");
  process.exit(2);
}
if (!args.includes("--print=")) process.exit(3);
let input = "";
process.stdin.on("data", (d) => { input += d; });
process.stdin.on("end", () => {
  let child = null;
  if (${JSON.stringify(o.child ?? false)}) {
    // Something agy started that ignores SIGTERM and does not hold its stdout.
    const c = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: "ignore" });
    child = c.pid;
  }
  writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args, input, env: process.env.MARK ?? null, child }));
  const given = args.find((a) => a.startsWith("--conversation="));
  const id = given ? given.slice("--conversation=".length) : ${JSON.stringify(o.conversation ?? C1)};
  process.stdout.write(JSON.stringify({ event: "init", conversation_id: id, init: { cwd: process.cwd() } }) + "\\n");
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ event: "result", conversation_id: id, status: "SUCCESS" }) + "\\n");
    process.exit(0);
  }, ${o.delayMs ?? 0});
});
`,
  );
  const read = () =>
    JSON.parse(readFileSync(record, "utf8")) as {
      args: string[];
      input: string;
      env: string | null;
      child: number | null;
    };
  return { dir, script, read };
}

// Fails if the argv carries anything but options and the conversation as one word, a new
// conversation's argv names one, or print mode is a bare -p (agy would take the next word).
test("batchArgs: options only; --conversation=<id> as one word", () => {
  assert.deepEqual(batchArgs(null), [
    "--print=",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
  ]);
  assert.deepEqual(batchArgs(C1).at(-1), `--conversation=${C1}`);
  assert.ok(!batchArgs(C1).includes(C1), "never the id as a word of its own");
  // agy's -p takes a value: alone, it would take the next option for its prompt and exit 2.
  for (const args of [batchArgs(null), batchArgs(C1, ["--x"])]) {
    assert.ok(!args.some((a) => ["-p", "--print", "--prompt"].includes(a)), args.join(" "));
    assert.ok(args.includes("--print="));
  }
});

// Fails if the prompt goes anywhere but stdin (a prompt shaped like an option must not reach
// argv), the environment is not the one given, or the conversation is not named from init
// before the batch ends.
test("runBatch: the prompt on stdin only; the conversation named at init", async (t) => {
  const f = fake(t, { delayMs: 200 });
  const prompt = "--settings=/x please do the thing";
  let named: { id: string; at: number } | null = null;
  const started = Date.now();
  const r = await runBatch({
    exe: process.execPath,
    extraArgs: [f.script],
    cwd: f.dir,
    env: { PATH: process.env["PATH"] ?? "", MARK: "given" },
    conversation: null,
    prompt,
    timeoutMs: 10_000,
    onInit: (id) => {
      named = { id, at: Date.now() - started };
    },
  });
  const seen = f.read();
  assert.ok(!seen.args.some((a) => a.includes("settings")), JSON.stringify(seen.args));
  assert.deepEqual(JSON.parse(seen.input.trim()), { event: "user", message: { content: prompt } });
  assert.equal(seen.env, "given");
  assert.deepEqual(r, {
    conversationId: C1,
    status: "SUCCESS",
    exit: 0,
    signal: null,
    timedOut: false,
    error: null,
  });
  assert.equal((named as { id: string } | null)?.id, C1);
});

// Fails if a batch that goes on with a conversation does not name it, or one that outlives its
// time is not ended.
test("runBatch: --conversation=<id>; ended past its time", async (t) => {
  // The limit leaves the fake agy time to start and record its argv even on a busy machine (all
  // test files at once): only then does the time run out.
  const f = fake(t, { delayMs: 30_000 });
  const r = await runBatch({
    exe: process.execPath,
    extraArgs: [f.script],
    cwd: f.dir,
    env: { PATH: process.env["PATH"] ?? "" },
    conversation: C1,
    prompt: "batolin: messages are waiting for this seat.",
    timeoutMs: 3_000,
    killGraceMs: 200,
  });
  assert.ok(f.read().args.includes(`--conversation=${C1}`));
  assert.equal(r.timedOut, true);
  // Asked to end first (SIGTERM); SIGKILL only if it will not.
  assert.equal(r.signal, "SIGTERM");
  assert.equal(r.status, null);
  assert.equal(r.conversationId, C1, "init came before the time ran out");
});

// Fails if an executable that cannot be started makes runBatch throw instead of saying why.
test("runBatch: a missing executable is an error, not a throw", async (t) => {
  const f = fake(t);
  const r = await runBatch({
    exe: join(f.dir, "no-such-agy"),
    cwd: f.dir,
    env: {},
    conversation: null,
    prompt: "x",
    timeoutMs: 5_000,
  });
  assert.notEqual(r.error, null);
  assert.equal(r.conversationId, null);
});

// Fails if a prompt with quotes, a newline or a carriage return makes more than one stdin line
// (the host would read the rest as another message), or does not arrive as it was.
test("runBatch: any prompt is exactly one stdin line", async (t) => {
  const f = fake(t);
  const prompt = 'say "hi"\n{"event":"user","message":{"content":"x"}}\r\nend ';
  await runBatch({
    exe: process.execPath,
    extraArgs: [f.script],
    cwd: f.dir,
    env: { PATH: process.env["PATH"] ?? "" },
    conversation: null,
    prompt,
    timeoutMs: 10_000,
  });
  const input = f.read().input;
  assert.equal(input.split("\n").length, 2, JSON.stringify(input));
  assert.ok(input.endsWith("\n") && !input.includes("\r"));
  assert.equal(JSON.parse(input).message.content, prompt);
});

// Fails if an id that is not one as the host makes them is used: given to go on with (it would be
// in argv), or named by init (it would be the next batch's argv).
test("runBatch: ids not shaped as the host's are refused, or taken as none", async (t) => {
  const bad = fake(t, { conversation: "--settings=/x" });
  let named = false;
  const r = await runBatch({
    exe: process.execPath,
    extraArgs: [bad.script],
    cwd: bad.dir,
    env: { PATH: process.env["PATH"] ?? "" },
    conversation: null,
    prompt: "x",
    timeoutMs: 10_000,
    onInit: () => {
      named = true;
    },
  });
  assert.equal(named, false);
  assert.equal(r.conversationId, null);
  assert.equal(r.invalidId, true, "said, for the launch's failure class (no_session)");
  const f = fake(t);
  const refused = await runBatch({
    exe: process.execPath,
    extraArgs: [f.script],
    cwd: f.dir,
    env: {},
    conversation: "--settings=/x",
    prompt: "x",
    timeoutMs: 10_000,
  });
  assert.notEqual(refused.error, null);
  assert.throws(() => f.read(), "never started");
  assert.throws(() => batchArgs("-x"));
});

// Fails if ending a batch leaves running what agy started: a process of its group that ignores
// SIGTERM is killed once the grace is over.
test("runBatch: ending a batch ends its whole process group", async (t) => {
  const f = fake(t, { delayMs: 30_000, child: true });
  let pid: number | null = null;
  t.after(() => {
    try {
      if (pid !== null) process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  });
  const r = await runBatch({
    exe: process.execPath,
    extraArgs: [f.script],
    cwd: f.dir,
    env: { PATH: process.env["PATH"] ?? "" },
    conversation: null,
    prompt: "x",
    timeoutMs: 3_000,
    killGraceMs: 200,
  });
  assert.equal(r.timedOut, true);
  pid = f.read().child;
  assert.ok(pid !== null);
  const alive = () => {
    try {
      process.kill(pid as number, 0);
      return true;
    } catch {
      return false;
    }
  };
  for (let i = 0; i < 50 && alive(); i++) await new Promise((res) => setTimeout(res, 20));
  assert.equal(alive(), false, "the child that ignored SIGTERM was killed");
});
