// The Claude Code hook end to end (specification 4.6, 4.11, 4.14 "取"): runHook with the real
// protocol client (wire.ts clientExchange) against a real local process. Run in-process, with the
// hook's time budget held still: the budget counts from the hook process's start, and a node cold
// start on a busy machine would make a subprocess test flaky (scripts/hook-coldstart.ts measures
// that start).

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type HookDeps, runHook } from "../src/adapters/claude-code/hook/run.ts";
import { clientExchange } from "../src/adapters/claude-code/wire.ts";
import { Sandbox } from "./helpers.ts";
import { ok, world } from "./world.ts";

const SESSION = "37e39487-0594-427d-901d-fde89620dd6d";

function input(event: "UserPromptSubmit" | "Stop", session: string): Record<string, unknown> {
  const common = {
    session_id: session,
    transcript_path: `/home/alice/.claude/projects/p/${session}.jsonl`,
    cwd: "/home/alice/project",
    permission_mode: "default",
    hook_event_name: event,
  };
  return event === "UserPromptSubmit"
    ? { ...common, prompt: "Go on." }
    : { ...common, stop_hook_active: false, background_tasks: [] };
}

/** One run of the hook, as Claude Code runs it, against the local process of `home`. */
function hook(
  event: "UserPromptSubmit" | "Stop",
  env: Record<string, string>,
  home: string,
  session = SESSION,
): Promise<string> {
  const stdin = new PassThrough();
  stdin.end(JSON.stringify(input(event, session)));
  const deps: HookDeps = {
    event,
    stdin,
    env: { CLAUDE_CODE_SESSION_ID: session, ...env },
    pid: process.pid,
    startedAt: Date.now(),
    elapsedMs: () => 0,
    exchange: clientExchange({ home }),
  };
  return runHook(deps);
}

/**
 * A seat batolin started, as the launcher and the adapter leave it: a launch credential
 * issued, then bound to the session the adapter reported. The hook runs with the environment
 * batolin gave that instance (4.14): the flag and the credential.
 */
async function instance(t: TestContext) {
  const w = await world(t);
  const orch = await w.seat("orch");
  const { credential, launch } = w.store.identities.issueLaunchCredential("default", "dev", null);
  assert.ok(credential);
  w.store.identities.bindStarted(launch, {
    host: "claude-code",
    sessionId: SESSION,
    pid: process.pid,
    capabilities: { push: [], take: ["passive"], confirms: false },
  });
  return { w, orch, env: { BATOLIN: "1", BATOLIN_CREDENTIAL: credential } };
}

describe("the hook against a real local process", () => {
  // Fails if the hook's take at turn start does not bring the queued messages into the turn as
  // 4.6 wraps them, takes them more than once, or brings in what was not taken.
  it("UserPromptSubmit: the queued messages come in as the turn's context, once", async (t) => {
    const { w, orch, env } = await instance(t);
    const one = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "first task" }));
    const two = ok(
      await orch.request("msg.publish", {
        subject: "seat.dev",
        body: "second task",
        deliver: "passive",
      }),
    );
    const out = await hook("UserPromptSubmit", env, w.sb.home);
    assert.notEqual(out, "", "the hook brought something in");
    const context = JSON.parse(out).hookSpecificOutput.additionalContext as string;
    assert.match(context, new RegExp(`batolin message ${String(one["id"])}`));
    assert.match(context, new RegExp(`batolin message ${String(two["id"])}`));
    assert.match(context, /first task/);
    assert.match(context, /second task/);
    assert.equal(await hook("UserPromptSubmit", env, w.sb.home), "", "nothing left to take");
  });

  // Fails if a turn with nothing queued prints anything, or Stop (a report only) prints anything.
  it("nothing queued, and Stop: the hook prints nothing", async (t) => {
    const { w, env } = await instance(t);
    assert.equal(await hook("UserPromptSubmit", env, w.sb.home), "");
    assert.equal(await hook("Stop", env, w.sb.home), "");
  });

  // Fails if the session an instance is bound to is not identified by its session id alone
  // (a claimed session's hook carries no credential, 4.11), so it would get nothing.
  it("without a credential, the instance's own session is identified by its session id", async (t) => {
    const { w, orch } = await instance(t);
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "for the session" }));
    const out = await hook("UserPromptSubmit", {}, w.sb.home);
    assert.match(JSON.parse(out).hookSpecificOutput.additionalContext, /for the session/);
  });

  // Fails if a session that is no seat (another session id, no credential: unclaimed) gets
  // anything, or the hook fails loudly instead of silently.
  it("an unclaimed session gets nothing, silently", async (t) => {
    const { w, orch } = await instance(t);
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "not for you" }));
    const other = "5d1f0c3e-2b7a-4c39-9e61-0a8f4b2d7c15";
    assert.equal(await hook("UserPromptSubmit", {}, w.sb.home, other), "");
    assert.equal(w.store.messaging.queueOf("default", "dev", ["queued"]).length, 1, "still queued");
  });

  // Fails if the hook starts a local process, or fails loudly, when none is running.
  it("no local process running: nothing, and none is started", async (t) => {
    const sb = new Sandbox(t);
    assert.equal(
      await hook("UserPromptSubmit", { BATOLIN: "1", BATOLIN_CREDENTIAL: "bt1.x.y" }, sb.home),
      "",
    );
    assert.equal(sb.localPidOrNull(), null);
  });

  // seat.report (the hook's `observed`: turn start and end, permission mode, background tasks,
  // and the `take` capability) is not served yet: the local process answers unknown_op, which
  // the hook ignores; once it is served, this checks the report reached the seat's state.
  it("seat.report: the turn start and end reach the seat's state", {
    todo: "the local process serves seat.report and status.get",
  }, async (t) => {
    const { w, env } = await instance(t);
    await hook("UserPromptSubmit", env, w.sb.home);
    const working = await (await w.open()).request("status.get", { seat: "dev" });
    assert.equal((ok(working) as unknown as { state: string }[])[0]?.state, "working");
    await hook("Stop", env, w.sb.home);
    const idle = await (await w.open()).request("status.get", { seat: "dev" });
    assert.equal((ok(idle) as unknown as { state: string }[])[0]?.state, "idle");
  });
});
