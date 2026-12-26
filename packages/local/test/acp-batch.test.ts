// One batch of a session of a host that speaks ACP (adapters/acp/batch.ts, decision 0027), against
// a fake agent (fake-acp.ts). No real host is ever run.

import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import {
  type BatchOptions,
  type Progress,
  refusal,
  runBatch,
  tooDeep,
  turnError,
} from "../src/adapters/acp/batch.ts";
import { fakeAcp, type Scenario } from "./fake-acp.ts";
import { alive, until } from "./helpers.ts";

function rig(t: TestContext, scenario: Scenario = {}) {
  const f = fakeAcp(t, scenario);
  const batch = (over: Partial<BatchOptions> = {}) =>
    runBatch({
      ...{ exe: f.exe, args: f.args, cwd: f.dir, resume: null, prompt: "the batch" },
      env: { PATH: process.env["PATH"] ?? "", MARK: "seat-env" },
      ...{ version: "0.0.0", timeoutMs: 20_000, killGraceMs: 300 },
      ...over,
    });
  return { f, batch };
}

// Fails if the agent is told it may use batolin's files or terminal, is given anything in argv, or
// its process stays; or the turn's end is not told.
test("a first batch: a new session, the turn, and the process gone", async (t) => {
  const { f, batch } = rig(t);
  const read: string[] = [];
  const r = await batch({ onRead: (id) => read.push(id) });
  assert.deepEqual(f.methods(), ["initialize", "session/new", "session/prompt"]);
  const [hello, made, prompt] = f.sent();
  assert.deepEqual(hello?.params?.["clientCapabilities"], {});
  assert.deepEqual(made?.params, { cwd: f.dir, mcpServers: [] });
  assert.deepEqual(prompt?.params?.["prompt"], [{ type: "text", text: "the batch" }]);
  assert.deepEqual(f.starts(), [{ argv: ["acp"], cwd: f.dir, mark: "seat-env" }]);
  assert.deepEqual(read, [r.sessionId]);
  assert.match(String(r.sessionId), /^ses_/);
  assert.deepEqual([r.entered, r.failure, r.stop, r.exit], ["yes", null, "end_turn", 0]);
  assert.deepEqual([r.error, turnError(r)], [null, null]);
});

// Fails if the prompt goes before the session is known to batolin: a command run in the turn would
// be asked who it is too early.
test("the session is told before the prompt, which waits for it", async (t) => {
  const { f, batch } = rig(t);
  let before: string[] = [];
  const r = await batch({
    onSession: async (id) => {
      assert.match(id, /^ses_/);
      await new Promise((done) => setTimeout(done, 100));
      before = f.methods();
    },
  });
  assert.deepEqual(before, ["initialize", "session/new"]);
  assert.equal(r.stop, "end_turn");
  const c = new AbortController();
  const stopped = await batch({ signal: c.signal, onSession: () => c.abort() });
  assert.deepEqual([stopped.entered, stopped.failure], ["no", "not_started"]);
  const refused = await batch({ onSession: () => Promise.reject(new Error("no such launch")) });
  assert.deepEqual([refused.entered, refused.error], ["no", "no such launch"]);
  assert.equal(f.turns().length, 1);
});

// Fails if a batch whose session is told to batolin, and never answered for, holds its seat for ever:
// the agent gone meanwhile, the time run out (its own, or that before a turn), or the batch stopped.
test("waiting for onSession ends with the batch", { timeout: 20_000 }, async (t) => {
  const never = () => new Promise<void>(() => {});
  const hung = async (scenario: Scenario, over: Partial<BatchOptions>, error: string) => {
    const { f, batch } = rig(t, scenario);
    const r = await batch({ onSession: never, ...over });
    assert.deepEqual([r.entered, r.failure, r.error], ["no", "not_started", error]);
    assert.deepEqual(f.turns(), []);
    return r;
  };
  await hung({ exits: "opened" }, {}, "the agent exited");
  assert.equal((await hung({}, { timeoutMs: 1_000 }, "timed out")).timedOut, true);
  const limits = { setupMs: 1_000 };
  assert.equal((await hung({}, { limits }, "timed out before its turn")).timedOut, true);
  const c = new AbortController();
  const onSession = () => {
    setTimeout(() => c.abort(), 50);
    return never();
  };
  await hung({}, { signal: c.signal, onSession }, "stopped");
  // Answered for once the agent has gone: no prompt is sent to nobody.
  const slow = () => new Promise<void>((done) => setTimeout(done, 500));
  await hung({ exits: "opened" }, { onSession: slow }, "the agent exited");
});

// Fails if opening a session has no time limit of its own.
test("a session that never opens: ended", { timeout: 15_000 }, async (t) => {
  const r = await rig(t, { mute: true }).batch({ limits: { setupMs: 1_000 } });
  assert.deepEqual([r.entered, r.failure, r.timedOut], ["no", "not_started", true]);
  assert.equal(r.error, "timed out before its turn");
});

// Fails if what a turn needs is only waited for once the session is open: an agent that waits for a
// session's servers itself would hold it back, and have given them up by then.
test("what a turn needs, not there: the session is not waited for", {
  timeout: 15_000,
}, async (t) => {
  for (const scenario of [{ mute: true }, {}]) {
    const { f, batch } = rig(t, scenario);
    const ready = async () => {
      await new Promise((r) => setTimeout(r, 200));
      throw new Error("no tool in time");
    };
    const r = await batch({ ready });
    assert.deepEqual([r.entered, r.failure, r.error], ["no", "not_started", "no tool in time"]);
    assert.deepEqual([r.timedOut, f.turns()], [false, []]);
  }
});

// Fails if what a callback throws, at once or later, gets out: it would end the local process.
test("a callback that throws: told, and the turn goes on", async (t) => {
  const busy = () => {
    throw new Error("the store is busy");
  };
  const asks = { asks: ["reject_once"] };
  for (const over of [{ onRead: busy }, { onRefused: busy }, { onRead: async () => busy() }]) {
    const r = await rig(t, asks).batch(over);
    assert.deepEqual([r.entered, r.stop, r.refused], ["yes", "end_turn", 1]);
    assert.equal(r.error, "the store is busy");
  }
});

// Fails if a later batch begins anew, or what is replayed passes for its turn.
test("a later batch goes on with the session, resumed or loaded", async (t) => {
  for (const goesOn of ["resume", "load"] as const) {
    const { f, batch } = rig(t, { goesOn });
    const first = await batch({ prompt: "one" });
    const second = await batch({ prompt: "two", resume: first.sessionId });
    assert.equal(second.stop, "end_turn");
    assert.equal(second.sessionId, first.sessionId);
    assert.ok(f.methods().includes(`session/${goesOn}`));
    assert.deepEqual(
      f.turns().map((x) => [x.before, x.text]),
      [
        ["", "one"],
        ["one|", "two"],
      ],
      goesOn,
    );
  }
  // Replayed, and then gone before its own turn was told of: not known, not `yes`.
  const { f, batch } = rig(t, { goesOn: "load" });
  const first = await batch();
  f.set({ goesOn: "load", exits: "silent" });
  assert.equal((await batch({ resume: first.sessionId })).entered, "unknown");
});

// Fails if anything is ever allowed, or the turn stops for being refused.
test("a permission request is refused, and the turn goes on", async (t) => {
  const kinds: string[] = [];
  const { f, batch } = rig(t, { asks: ["allow_once", "allow_always", "reject_once"] });
  const r = await batch({ onRefused: (k) => kinds.push(k) });
  const answer = f.sent().find((m) => m.id === "ask-1");
  assert.deepEqual(answer?.result, {
    outcome: { outcome: "selected", optionId: "o-reject_once" },
  });
  assert.deepEqual([r.stop, r.refused, kinds], ["end_turn", 1, ["execute"]]);
  assert.ok(!f.methods().includes("session/cancel"));
});

// Fails if, with nothing to refuse by, it is allowed or left waiting.
test("with no way to refuse: the turn is cancelled", async (t) => {
  const { f, batch } = rig(t, { asks: ["allow_once", "allow_always"], asksAgain: true });
  const r = await batch();
  assert.ok(f.methods().includes("session/cancel"));
  // One that comes after the cancel too, whatever it offers (ACP).
  for (const id of ["ask-1", "ask-2"]) {
    const answer = f.sent().find((m) => m.id === id);
    assert.deepEqual(answer?.result, { outcome: { outcome: "cancelled" } }, id);
  }
  assert.deepEqual([r.stop, turnError(r)], ["cancelled", "unknown"]);
});

test("which option refuses", () => {
  const o = (...kinds: unknown[]) => kinds.map((kind, i) => ({ optionId: `o${i}`, kind }));
  assert.equal(refusal(o("allow_once", "reject_always", "reject_once")), "o2");
  assert.equal(refusal(o("allow_once", "reject_always")), "o1");
  assert.equal(refusal(o("allow_once", "other", undefined)), null);
  assert.equal(refusal([null, "reject_once", { kind: "reject_once" }]), null);
  assert.equal(refusal(undefined), null);
});

// Fails if a method batolin does not have is left without an answer, or done.
test("another request of the agent's: not supported", async (t) => {
  const { f, batch } = rig(t, { calls: "fs/write_text_file" });
  assert.equal((await batch()).stop, "end_turn");
  assert.equal(f.sent().find((m) => m.id === "call-1")?.error?.code, -32601);
});

// Fails if a batch that was sent, and of which nothing was heard, passes for one that is in the
// session, or for one that can be sent again.
test("whether the batch is in the session: yes, no, or not known", async (t) => {
  const seen = rig(t, { exits: "seen" });
  const a = await seen.batch();
  assert.deepEqual([a.entered, a.failure, a.stop, turnError(a)], ["yes", null, null, "unknown"]);
  // Nor for what it says before it is prompted (come after that, it cannot be told from the turn).
  const silent = rig(t, { exits: "silent", early: true });
  const read: string[] = [];
  const b = await silent.batch({
    onSession: () => new Promise((done) => setTimeout(done, 300)),
    onRead: (id) => read.push(id),
  });
  assert.deepEqual([b.entered, b.failure, b.stop, read], ["unknown", null, null, []]);
  // Nor for what it says of another session.
  const other = rig(t, { exits: "silent", elsewhere: true });
  assert.equal((await other.batch()).entered, "unknown");
  // Stopped before anything was seen of the turn: the answer to that tells nothing.
  const still = rig(t, { hangs: "heeds", silent: true });
  const c = new AbortController();
  const stopping = still.batch({ signal: c.signal });
  await until(() => still.f.turns().length === 1);
  c.abort();
  const d = await stopping;
  assert.deepEqual([d.entered, d.failure, d.stop], ["unknown", null, "cancelled"]);
  // Its answer tells, where nothing before it did.
  const quiet = rig(t, { silent: true });
  assert.equal((await quiet.batch()).entered, "yes");
  const data = { errorName: "ProviderError" };
  const failed = async (code: number) => {
    const error = { method: "session/prompt", code, message: "x", data };
    const r = await rig(t, { error }).batch();
    assert.deepEqual(r.promptError, { code, data });
    return [r.entered, r.failure];
  };
  assert.deepEqual(await failed(-32603), ["unknown", null]);
  // An error that says it was never taken up.
  assert.deepEqual(await failed(-32000), ["no", "not_logged_in"]);
  assert.deepEqual(await failed(-32602), ["no", "bad_start"]);
});

// Fails if a batch that never got to its prompt is told as another failure than it was.
test("not started: why", async (t) => {
  const why = async (scenario: Scenario, over: Partial<BatchOptions> = {}) => {
    const r = await rig(t, scenario).batch(over);
    assert.deepEqual([r.entered, r.stop], ["no", null], JSON.stringify(scenario));
    return [r.failure, r.error];
  };
  const auth = { code: -32000, message: "Authentication required" };
  // Nothing of its stderr, which may have secrets in it.
  assert.deepEqual(await why({ dies: true }), ["not_started", "the agent exited"]);
  assert.deepEqual(await why({ error: { method: "session/new", ...auth } }), [
    ...["not_logged_in", "Authentication required"],
  ]);
  assert.deepEqual(await why({}, { resume: "ses_gone" }), ["bad_resume", "no such session"]);
  assert.deepEqual(await why({}, { resume: "a\nb" }), ["bad_resume", "not a session id"]);
  assert.equal((await why({ protocolVersion: 2 }))[0], "bad_start");
  assert.equal((await why({ goesOn: "none" }))[0], "bad_start");
  assert.equal((await why({}, { exe: "/nonexistent/agent" }))[0], "not_started");
  assert.equal((await why({}, { signal: AbortSignal.abort() }))[0], "not_started");
});

// Fails if a turn that did not do its work passes for one that did.
test("how the turn ended", async (t) => {
  for (const [stopReason, error] of [
    ["end_turn", null],
    ["max_tokens", "request"],
    ["max_turn_requests", "request"],
    ["refusal", "request"],
    ["something_new", "unknown"],
  ] as const) {
    const r = await rig(t, { stopReason }).batch();
    assert.deepEqual([r.entered, turnError(r)], ["yes", error], stopReason);
  }
  const auth = { method: "session/prompt", code: -32000, message: "log in" };
  assert.equal(turnError(await rig(t, { error: auth }).batch()), "account");
});

// Fails if a stopped batch is killed without its turn being asked to end; or one that does not
// heed that, or what it started, stays.
test("stopped: the turn is cancelled, and the process ended if it does not go", async (t) => {
  const stopped = async (scenario: Scenario) => {
    const { f, batch } = rig(t, scenario);
    const c = new AbortController();
    const r = await batch({ signal: c.signal, onRead: () => c.abort() });
    assert.ok(f.methods().includes("session/cancel"));
    assert.equal(r.error, "stopped");
    return { f, r };
  };
  const { r } = await stopped({ hangs: "heeds" });
  assert.deepEqual([r.stop, r.exit, r.signal], ["cancelled", 0, null]);
  const hard = await stopped({ hangs: "ignores", stays: true, child: true });
  assert.deepEqual([hard.r.stop, hard.r.signal], [null, "SIGKILL"]);
  assert.notEqual(hard.f.child(), 0);
  await until(() => !alive(hard.f.child()));
  // The agent gone by itself, what it started has to go too.
  const left = await stopped({ hangs: "ignores", child: true });
  assert.equal(left.r.signal, "SIGTERM");
  await until(() => !alive(left.f.child()));
  const { batch } = rig(t, { hangs: "heeds" });
  const late = await batch({ timeoutMs: 1_500 });
  assert.deepEqual([late.timedOut, late.error], [true, "timed out"]);
});

// Fails if an agent that does not go when its input ends is waited for without end.
test("one that stays after its turn is ended", { timeout: 15_000 }, async (t) => {
  const r = await rig(t, { stays: true }).batch({ timeoutMs: 50_000 });
  assert.deepEqual([r.stop, r.signal, r.error], ["end_turn", "SIGKILL", null]);
});

// Fails if what the agent writes has no bound: a line's length or depth, how many updates, how much
// is replayed; or what is not ACP ends a turn.
test("limits on what the agent writes", async (t) => {
  const ended = async (scenario: Scenario, limits: BatchOptions["limits"], what: RegExp) => {
    const r = await rig(t, { hangs: "ignores", ...scenario }).batch({ limits: limits ?? {} });
    assert.match(String(r.error), what);
    // What came before it is not lost: at least that the batch was sent.
    assert.equal(r.stop, null);
    assert.notEqual(r.entered, "no");
  };
  await ended({ raw: "x".repeat(5_000) }, { lineBytes: 4_096 }, /line is too long/);
  await ended({ raw: "[".repeat(65) }, {}, /nested too deep/);
  await ended({ updates: 60 }, { updates: 50 }, /too many updates/);
  await ended({ raw: "x".repeat(5_000) }, { windowBytes: 4_096 }, /writes too much/);
  const { f, batch } = rig(t, { goesOn: "load" });
  const { sessionId } = await batch();
  f.set({ goesOn: "load", updates: 60 });
  const over = { resume: sessionId, limits: { updates: 50, windowBytes: 6_000 } };
  assert.equal((await batch(over)).stop, "end_turn", "a replay is not counted");
  const big = await batch({ ...over, limits: { replayBytes: 1_000 } });
  assert.deepEqual([big.failure, big.entered], ["not_started", "no"]);
  assert.match(String(big.error), /replays too much/);
  assert.equal((await rig(t, { raw: "a plain line" }).batch()).stop, "end_turn");
  // Too much once its turn has ended: the turn is not told as one that went wrong.
  const parting = rig(t, { parting: "x".repeat(5_000) });
  const r = await parting.batch({ limits: { lineBytes: 4_096 } });
  assert.deepEqual([r.stop, r.error], ["end_turn", null]);
});

test("how deep JSON is", () => {
  assert.equal(tooDeep('{"a":[{"b":1}]}', 3), false);
  assert.equal(tooDeep('{"a":[{"b":1}]}', 2), true);
  assert.equal(tooDeep('["[[[[", "\\"[[[["]', 1), false);
  assert.equal(tooDeep("[][][][]", 1), false);
});

// Fails if the session's tools are not named again for a later batch, or are kept from the host.
test("the servers given are named for a new session, and each time it is gone on with", async (t) => {
  for (const goesOn of ["resume", "load"] as const) {
    const { f, batch } = rig(t, { goesOn });
    const mcpServers = [{ name: "batolin", command: "/bin/tool", args: ["--at", "x"], env: [] }];
    const first = await batch({ mcpServers });
    await batch({ mcpServers, resume: first.sessionId });
    const opened = f.sent().filter((m) => /^session\/(new|resume|load)$/.test(m.method ?? ""));
    assert.deepEqual(
      opened.map((m) => m.params?.["mcpServers"]),
      [mcpServers, mcpServers],
    );
  }
});

// Fails if a batch such a host has kept is sent to it again: the session would do it twice.
test("a host that keeps the prompt: in the session once sent, whatever is answered", async (t) => {
  const error = { method: "session/prompt", code: -32000, message: "log in" };
  const read: string[] = [];
  const r = await rig(t, { error }).batch({ keepsPrompt: true, onRead: (id) => read.push(id) });
  assert.deepEqual([r.entered, r.failure, turnError(r)], ["yes", null, "account"]);
  assert.equal(read.length, 1);
  const silent = await rig(t, { exits: "silent" }).batch({ keepsPrompt: true });
  assert.equal(silent.entered, "yes");
  // One that was not sent is not in it.
  const never = await rig(t, { mute: true }).batch({ keepsPrompt: true, limits: { setupMs: 500 } });
  assert.equal(never.entered, "no");
});

const call = (toolCallId: string, status: string) => ({
  ...{ sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update" },
  ...{ toolCallId, status },
});
const thought = { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } };
const again = { sessionUpdate: "session_info_update", _meta: { retry: 1 } };
const isRetry = (u: Readonly<Record<string, unknown>>) => u["_meta"] !== undefined;

// Fails if a turn that has gone silent holds its seat until its time runs out.
test("no sign of the turn going on: cancelled, and said", { timeout: 15_000 }, async (t) => {
  const { f, batch } = rig(t, { hangs: "heeds" });
  const r = await batch({ quietMs: 400 });
  assert.deepEqual([r.quiet, r.timedOut, r.stop, r.entered], [true, false, "cancelled", "yes"]);
  assert.equal(r.error, "no sign of the turn going on");
  assert.ok(f.methods().includes("session/cancel"));
  const deaf = await rig(t, { hangs: "ignores" }).batch({ quietMs: 400 });
  assert.deepEqual([deaf.quiet, deaf.stop, turnError(deaf)], [true, null, "unknown"]);
});

// Fails if a turn that does go on is cancelled: by what it thinks, or by a tool that runs for long.
test("a turn that shows signs, or runs a tool, is let go on", { timeout: 15_000 }, async (t) => {
  const thinks = Array.from({ length: 5 }, () => ({ after: 250, update: thought }));
  const r = await rig(t, { paced: thinks }).batch({ quietMs: 600 });
  assert.deepEqual([r.quiet, r.stop], [false, "end_turn"]);
  const seen: Progress[] = [];
  const paced = [
    { after: 10, update: call("a", "pending") },
    { after: 10, update: call("b", "pending") },
    { after: 10, update: call("a", "in_progress") },
    { after: 10, update: call("b", "failed") },
    { after: 1_200, update: call("a", "completed") },
  ];
  const long = await rig(t, { paced }).batch({ quietMs: 600, onProgress: (p) => seen.push(p) });
  assert.deepEqual([long.quiet, long.stop], [false, "end_turn"]);
  assert.deepEqual(
    seen.map((p) => p.toolSince !== null),
    [true, false],
  );
  // Once it is over, silence counts again.
  const after = await rig(t, { paced, hangs: "heeds" }).batch({ quietMs: 600 });
  assert.equal(after.quiet, true);
});

// Fails if asking the model's service again passes for going on: with no network that may last.
test("asking again is told, and is no sign of going on", { timeout: 15_000 }, async (t) => {
  const seen: boolean[] = [];
  const onProgress = (p: Progress) => void seen.push(p.retrying);
  const often = Array.from({ length: 30 }, () => ({ after: 100, update: again }));
  const r = await rig(t, { paced: often }).batch({ quietMs: 700, isRetry, onProgress });
  assert.equal(r.quiet, true);
  assert.deepEqual(seen, [true]);
  const works = [again, again, thought].map((update) => ({ after: 50, update }));
  seen.length = 0;
  const fine = await rig(t, { paced: works }).batch({ quietMs: 5_000, isRetry, onProgress });
  assert.deepEqual([fine.quiet, fine.stop, seen], [false, "end_turn", [true, false]]);
});
