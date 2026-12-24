// The Antigravity hook (adapters/antigravity/hook.ts) with an in-memory exchange: what it asks
// the local process for each event, and what it prints for the host (4.11 "Antigravity").

import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { runAntigravityHook, STOP_OUTPUT } from "../src/adapters/antigravity/hook.ts";
import type { HookPlan } from "../src/adapters/claude-code/hook/plan.ts";
import type { Reply } from "../src/adapters/claude-code/hook/run.ts";

const C1 = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const IN_CONVERSATION = { ANTIGRAVITY_CONVERSATION_ID: C1 };

/** Runs the hook once; `answer` gives the replies (and caller) the exchange returns. */
async function run(
  event: string,
  input: unknown,
  env: Record<string, string>,
  answer: (plan: HookPlan) => Reply[] & { caller?: unknown } = () => [],
) {
  const plans: HookPlan[] = [];
  const out = await runAntigravityHook({
    event,
    stdin: Readable.from([Buffer.from(JSON.stringify(input))]) as never,
    env,
    pid: 4242,
    startedAt: 1_765_000_000_000,
    elapsedMs: () => 0,
    exchange: async (plan) => {
      plans.push(plan);
      return answer(plan);
    },
    command: "batolin",
  });
  return { out: JSON.parse(out) as Record<string, unknown>, raw: out, plans };
}

const inject = (text: string | null) => ({
  injectSteps: text === null ? [] : [{ userMessage: text }],
  terminationBehavior: "",
});

// Fails if a conversation start brings anything in (this host's SessionStart injections do not
// reach the conversation: the hint comes as the claimed notice instead, 4.6, 4.11), or says so
// other than explicitly, or connects for a conversation that is not a declared seat.
test("SessionStart: nothing brought in; only a declared seat connects", async () => {
  for (const env of [{}, IN_CONVERSATION]) {
    const r = await run("SessionStart", { conversationId: C1 }, env);
    assert.deepEqual(r.out, inject(null));
    assert.equal(r.plans.length, 0);
    assert.ok(!r.raw.includes("systemMessage"));
  }
});

// Fails if a conversation declared through BATOLIN_SEAT does not register itself, with its
// conversation as the session hint and its line, or brings anything in when it does.
test("SessionStart: a declared seat registers, and nothing is brought in", async () => {
  const r = await run(
    "SessionStart",
    { conversationId: C1 },
    { ...IN_CONVERSATION, BATOLIN_SEAT: "fe", BATOLIN_LINE: "ops" },
    () => [{ ok: true, result: {} } as Reply],
  );
  assert.deepEqual(r.plans[0]?.requests, [{ op: "seat.register", name: "fe", via: "env" }]);
  assert.deepEqual(r.plans[0]?.hello.session_hint, { host: "antigravity", session_id: C1 });
  assert.equal(r.plans[0]?.hello.line, "ops");
  assert.deepEqual(r.out, inject(null));
});

// Fails if a hook in a subagent's conversation says anything to the local process: the process it is
// in would be taken to run that conversation, and the main one's `join` be refused; or a seat
// declared for the main one be registered for it. Or if the main one's own says nothing.
test("a subagent's conversation: nothing is said for it, nor taken", async () => {
  const C2 = "7a1d3c5e-2b4f-4a6c-8e9d-1f0a2b3c4d5e";
  const env = { ...IN_CONVERSATION, BATOLIN_SEAT: "fe", BATOLIN_LINE: "ops" };
  for (const event of ["SessionStart", "PreInvocation", "Stop"]) {
    const input = { conversationId: C2, rootConversationId: C1, invocationNum: 0, fullyIdle: true };
    const sub = await run(event, input, env);
    assert.equal(sub.plans.length, 0, event);
    assert.deepEqual(sub.out, event === "Stop" ? JSON.parse(STOP_OUTPUT) : inject(null));
    const main = await run(event, { ...input, conversationId: C1 }, env);
    assert.deepEqual(main.plans[0]?.hello.session_hint?.session_id, C1, event);
  }
});

// Fails if the first model call of a turn does not report the turn's start (with take for
// passive) and take what waits, or brings it in as anything but the batches' own text
// in user messages; or if a later call of the same turn does anything.
test("PreInvocation: the turn's first call takes and brings in; later ones nothing", async () => {
  const batch = "batolin 01J from orch\nreply: batolin reply 01J\n\nplease review\n";
  const r = await run(
    "PreInvocation",
    { conversationId: C1, invocationNum: 0 },
    IN_CONVERSATION,
    () => [
      { ok: true, result: null },
      { ok: true, result: { batches: [{ ids: ["01J"], mode: "passive", text: batch }] } },
    ],
  );
  assert.deepEqual(r.plans[0]?.hello.session_hint, { host: "antigravity", session_id: C1 });
  assert.deepEqual(r.plans[0]?.requests, [
    {
      op: "seat.report",
      seq: 1_765_000_000_000,
      observed: { turn: "start" },
      capabilities: { take: ["passive"] },
    },
    { op: "inbox.take", at: "turn_start", max_bytes: 9_500 },
  ]);
  assert.deepEqual(r.out, inject(batch));
  assert.ok(!r.raw.includes("systemMessage"));
  // No invocationNum (another version, a broken input): not known to start a turn, nothing taken.
  for (const input of [{ conversationId: C1 }, { conversationId: C1, invocationNum: "0" }]) {
    const unknown = await run("PreInvocation", input, IN_CONVERSATION);
    assert.deepEqual(unknown.out, inject(null), JSON.stringify(input));
    assert.equal(unknown.plans.length, 0, JSON.stringify(input));
  }
  const later = await run(
    "PreInvocation",
    { conversationId: C1, invocationNum: 1 },
    IN_CONVERSATION,
  );
  assert.deepEqual(later.out, inject(null));
  assert.equal(later.plans.length, 0);
  const nothing = await run(
    "PreInvocation",
    { conversationId: C1, invocationNum: 0 },
    IN_CONVERSATION,
    () => [
      { ok: true, result: null },
      { ok: true, result: { batches: [] } },
    ],
  );
  assert.deepEqual(nothing.out, inject(null));
});

// Fails if the turn's end is not reported, with background work from fullyIdle, or the output
// leaves the decision to the host's handling of a missing field.
test("Stop: the turn's end reported; decision stop, explicit", async () => {
  for (const [fullyIdle, tasks] of [
    [true, 0],
    [false, 1],
  ] as const) {
    const r = await run("Stop", { conversationId: C1, fullyIdle }, IN_CONVERSATION, () => [
      { ok: true, result: null },
    ]);
    assert.deepEqual(r.plans[0]?.requests, [
      {
        op: "seat.report",
        seq: 1_765_000_000_000,
        observed: { turn: "end", background_tasks: tasks },
      },
      // Whether to remind it that it waits no more (4.11); no answer here: nothing said.
      { op: "seat.listen", due: true },
    ]);
    assert.equal(r.raw, STOP_OUTPUT);
    assert.deepEqual(r.out, { decision: "stop" });
  }
});

// Fails if a failure (the local process not there, a refused hello), a hook outside any
// conversation, or an event it does not know gives anything but the explicit "nothing to do".
test("failures and strangers: the explicit nothing, never a throw", async () => {
  const fail = () => {
    throw new Error("connect ECONNREFUSED");
  };
  assert.deepEqual(
    (await run("PreInvocation", { invocationNum: 0 }, IN_CONVERSATION, fail)).out,
    inject(null),
  );
  assert.deepEqual((await run("Stop", {}, IN_CONVERSATION, fail)).out, { decision: "stop" });
  assert.deepEqual(
    (await run("SessionStart", {}, { ...IN_CONVERSATION, BATOLIN_SEAT: "fe" }, fail)).out,
    inject(null),
  );
  const outside = await run("PreInvocation", { invocationNum: 0 }, {});
  assert.deepEqual(outside.out, inject(null));
  assert.equal(outside.plans.length, 0);
  assert.deepEqual((await run("PreToolUse", {}, IN_CONVERSATION)).out, inject(null));
});
