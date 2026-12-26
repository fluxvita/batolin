// One batch of a dsh session (adapters/dsh/batch.ts), against a fake dsh: a Node script that
// speaks the sdk app's JSON-RPC on stdio, records what it was sent, and behaves as a scenario
// says. Real dsh is never run.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { runBatch, SESSION_ID } from "../src/adapters/dsh/batch.ts";

const S1 = "session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";

interface Scenario {
  /** initialize answers this error message instead of succeeding. */
  initError?: string;
  /** session/resume answers this error message. */
  resumeError?: string;
  /** Sends an approval/request during the turn and records the answer. */
  approval?: boolean;
  /** The turn's end reason. */
  turnEnd?: string;
  /** What it says of an `error`. */
  turnError?: Record<string, unknown>;
  /** Never answers session/wait (a turn that hangs). */
  hang?: boolean;
  /** Ignores shutdown and stays (it must be ended by the batch). */
  stay?: boolean;
}

function fake(t: TestContext, s: Scenario = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-dshfake-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const record = join(dir, "record.jsonl");
  const script = join(dir, "dsh.mjs");
  writeFileSync(
    script,
    `
import { appendFileSync } from "node:fs";
const s = ${JSON.stringify(s)};
const rec = (o) => appendFileSync(${JSON.stringify(record)}, JSON.stringify(o) + "\\n");
rec({ argv: process.argv.slice(2), cwd: process.cwd(), mark: process.env.MARK ?? null });
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
const event = (type, data = {}) => send({ method: "session.event", params: { event: { type, data } } });
let buf = "";
let waitId = null;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  for (let nl = buf.indexOf("\\n"); nl >= 0; nl = buf.indexOf("\\n")) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    const m = JSON.parse(line);
    rec({ in: m });
    if (m.method === undefined) {
      // The answer to an approval: the turn goes on and ends.
      if (m.id === "req-1" && waitId !== null) {
        event("turn/end", { turn: 1, reason: { kind: "completed" } });
        send({ id: waitId, result: {} });
      }
      continue;
    }
    const ok = (result) => send({ id: m.id, result });
    const fail = (message) => send({ id: m.id, error: { code: -32603, message } });
    switch (m.method) {
      case "initialize": s.initError ? fail(s.initError) : ok({ serverInfo: {} }); break;
      case "session/query": ok({ kind: "command" }); break;
      case "session/resume": s.resumeError ? fail(s.resumeError) : ok({}); break;
      case "session/prompt":
        ok({ messageId: "m1" });
        event("turn/start");
        if (s.approval) send({ id: "req-1", method: "approval/request", params: { toolName: "write", callId: "c1" } });
        break;
      case "session/wait":
        if (s.hang) break;
        // A turn waiting on an approval ends only once it is answered.
        if (s.approval) { waitId = m.id; break; }
        setTimeout(() => { event("turn/end", { turn: 1, reason: { kind: s.turnEnd ?? "completed", ...(s.turnError ? { error: s.turnError } : {}) } }); ok({}); }, 20);
        break;
      case "shutdown": if (!s.stay) { ok({}); setTimeout(() => process.exit(0), 5); } break;
    }
  }
});
setInterval(() => {}, 1000);
`,
  );
  const read = () =>
    readFileSync(record, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  const sent = () =>
    read()
      .map(
        (r) => r["in"] as { method?: string; params?: Record<string, unknown>; result?: unknown },
      )
      .filter((m) => m !== undefined);
  return { exe: process.execPath, extraArgs: [script, "--profile", "batolin"], dir, read, sent };
}

const base = (f: ReturnType<typeof fake>) => ({
  exe: f.exe,
  extraArgs: f.extraArgs,
  cwd: f.dir,
  env: { PATH: process.env["PATH"] ?? "", MARK: "seat-env" },
  sessionId: S1,
  provider: "opencode-go",
  model: "deepseek-v4.1-flash",
  permissionMode: null,
  prompt: "the batch",
  timeoutMs: 10_000,
  killGraceMs: 200,
});

test("a first batch: initialize, the permission preset, the prompt, wait, shutdown", async (t) => {
  const f = fake(t);
  let started: number | null = null;
  const events: string[] = [];
  const r = await runBatch({
    ...base(f),
    first: true,
    permissionMode: "read-only",
    onStarted: (pid) => {
      started = pid;
    },
    onEvent: (type) => events.push(type),
  });
  assert.deepEqual(
    { read: r.read, failure: r.failure, turnEnd: r.turnEnd, timedOut: r.timedOut, exit: r.exit },
    { read: true, failure: null, turnEnd: "completed", timedOut: false, exit: 0 },
  );
  assert.ok(typeof started === "number");
  const methods = f.sent().map((m) => m.method);
  assert.deepEqual(methods, [
    "initialize",
    "session/query",
    "session/prompt",
    "session/wait",
    "shutdown",
  ]);
  const sent = f.sent();
  assert.deepEqual(sent[0]?.params, {
    cwd: f.dir,
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
  });
  assert.deepEqual(sent[1]?.params, {
    sessionId: S1,
    contentBlocks: [{ type: "text", text: "/permission read-only" }],
  });
  assert.deepEqual(sent[2]?.params, {
    sessionId: S1,
    contentBlocks: [{ type: "text", text: "the batch" }],
  });
  // Nothing from outside in argv; the seat's environment reaches the process.
  const first = f.read()[0];
  assert.deepEqual(first?.["argv"], ["--profile", "batolin"]);
  assert.equal(first?.["mark"], "seat-env");
  assert.deepEqual(events, ["turn/start", "turn/end"]);
});

test("a later batch resumes, and sends no permission command", async (t) => {
  const f = fake(t);
  const r = await runBatch({ ...base(f), first: false, permissionMode: "read-only" });
  assert.equal(r.read, true);
  assert.deepEqual(
    f.sent().map((m) => m.method),
    ["initialize", "session/resume", "session/prompt", "session/wait", "shutdown"],
  );
  assert.deepEqual(f.sent()[1]?.params, { sessionId: S1 });
});

test("a session open elsewhere is still_running; another resume failure is bad_resume", async (t) => {
  const open = fake(t, {
    resumeError: `session "${S1}" is already owned by an active write handle`,
  });
  const r1 = await runBatch({ ...base(open), first: false });
  assert.deepEqual([r1.read, r1.failure], [false, "still_running"]);
  assert.ok(!open.sent().some((m) => m.method === "session/prompt"), "the batch is not sent");
  const gone = fake(t, { resumeError: "session not found" });
  const r2 = await runBatch({ ...base(gone), first: false });
  assert.deepEqual([r2.read, r2.failure], [false, "bad_resume"]);
});

test("initialize refused is bad_start; a process that cannot start is not_started", async (t) => {
  const f = fake(t, { initError: 'no adapter registered for provider "x"' });
  const r = await runBatch({ ...base(f), first: true });
  assert.deepEqual([r.read, r.failure], [false, "bad_start"]);
  const missing = await runBatch({
    ...base(f),
    exe: join(f.dir, "no-such-dsh"),
    extraArgs: [],
    first: true,
  });
  assert.deepEqual([missing.read, missing.failure], [false, "not_started"]);
});

test("an approval request is answered rejected, never allowed", async (t) => {
  const f = fake(t, { approval: true });
  const r = await runBatch({ ...base(f), first: true });
  assert.equal(r.read, true);
  const answer = f.sent().find((m) => (m as { id?: unknown }).id === "req-1");
  assert.deepEqual(answer?.result, { outcome: "rejected" });
});

test("the turn's error reason is kept", async (t) => {
  const f = fake(t, { turnEnd: "error" });
  const r = await runBatch({ ...base(f), first: true });
  assert.equal(r.turnEnd, "error");
});

test("a turn that never ends is ended at the time limit; a process ignoring shutdown is ended", async (t) => {
  const f = fake(t, { hang: true, stay: true });
  const begun = Date.now();
  const r = await runBatch({ ...base(f), first: true, timeoutMs: 3_000 });
  // The limit is of the whole batch, the start of the stand-in (a Node process) within it.
  assert.equal(r.timedOut, true);
  assert.equal(r.read, true, "dsh took the batch before it hung");
  assert.ok(Date.now() - begun < 10_000);
  assert.ok(r.signal !== null || r.exit !== 0, "ended, not exited by itself");
});

test("an id not shaped as dsh's is refused before anything runs", async (t) => {
  const f = fake(t);
  const r = await runBatch({ ...base(f), sessionId: "--profile x", first: false });
  assert.deepEqual([r.read, r.failure], [false, "bad_resume"]);
  assert.equal(SESSION_ID.test(S1), true);
  // A batch resumes only batolin's own (headless) sessions: a TUI's bare UUID is not one.
  const tui = await runBatch({
    ...base(f),
    sessionId: "d22d5137-3018-4e1f-a8de-8febb1874966",
    first: false,
  });
  assert.deepEqual([tui.read, tui.failure], [false, "bad_resume"]);
  assert.equal(
    SESSION_ID.test("d22d5137-3018-4e1f-a8de-8febb1874966"),
    true,
    "but a dsh session id",
  );
  assert.throws(() => f.read(), /ENOENT/, "the process was never started");
});

test("with approvals: asked for, reported waiting, rejected only after the time limit", async (t) => {
  const f = fake(t, { approval: true });
  const seen: unknown[] = [];
  const begun = Date.now();
  const r = await runBatch({
    ...base(f),
    first: true,
    approvals: { timeoutMs: 150 },
    onApproval: (p) => seen.push(p),
  });
  assert.equal(r.read, true);
  assert.equal(f.sent()[0]?.params?.["approvalRequests"], true);
  assert.deepEqual(seen, [{ tool: "write", toolUseId: "c1" }, null]);
  const answer = f.sent().find((m) => (m as { id?: unknown }).id === "req-1");
  assert.deepEqual(answer?.result, { outcome: "rejected" }, "rejected, never allowed");
  assert.ok(Date.now() - begun >= 140, "not before the time limit");
});

test("without approvals initialize does not ask for them", async (t) => {
  const f = fake(t);
  await runBatch({ ...base(f), first: true });
  assert.equal("approvalRequests" in (f.sent()[0]?.params ?? {}), false);
});

// Fails if the process is signalled after it is gone: once it exits, the pending SIGKILL is
// cleared and nothing more is sent (its pid, or its group's, may be another process's by then).
test("no signal after the process is gone", async (t) => {
  const f = fake(t, { hang: true });
  const sent: [number, string | number | undefined][] = [];
  const real = process.kill;
  process.kill = ((pid: number, sig?: string | number) => {
    sent.push([pid, sig]);
    return real(pid, sig as NodeJS.Signals);
  }) as typeof process.kill;
  t.after(() => {
    process.kill = real;
  });
  const r = await runBatch({ ...base(f), first: true, timeoutMs: 2_000, killGraceMs: 150 });
  assert.equal(r.timedOut, true);
  const after = sent.length;
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(sent.length, after, "no SIGKILL once it exited");
  assert.ok(!sent.some(([, s]) => s === "SIGKILL"), "it went on SIGTERM");
});

test("the error a turn ended in comes with its code; one without a code, with none", async (t) => {
  const given = { code: "MISSING_CREDENTIAL", message: "refused: sk-made-up" };
  const f = fake(t, { turnEnd: "error", turnError: given });
  const r = await runBatch({ ...base(f), first: true });
  assert.deepEqual(r.turnError, { code: "MISSING_CREDENTIAL" });
  const bare = await runBatch({ ...base(fake(t, { turnEnd: "error" })), first: true });
  assert.deepEqual(bare.turnError, { code: "" });
  assert.equal((await runBatch({ ...base(fake(t)), first: true })).turnError, null);
});
