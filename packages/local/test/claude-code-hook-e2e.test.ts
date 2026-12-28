// The Claude Code hook end to end (specification 4.6, 4.11, 4.14 "取"): runHook with the real
// protocol client (wire.ts clientExchange) against a real local process. Run in-process, with the
// hook's time budget held still: the budget counts from the hook process's start, and a node cold
// start on a busy machine would make a subprocess test flaky (scripts/hook-coldstart.ts measures
// that start). The state's test runs a real Claude Code adapter beside the hook, with the host
// played (claude-code-rig.ts).

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type HookDeps, runHook } from "../src/adapters/claude-code/hook/run.ts";
import { clientExchange } from "../src/adapters/claude-code/wire.ts";
import { DEFAULT_SEAT_CAPABILITIES } from "../src/local/callers.ts";
import { MAX_PENDING_BATCHES } from "../src/local/delivery.ts";
import { claudeCodeRig } from "./claude-code-rig.ts";
import { Sandbox, STAND_IN_PID, until } from "./helpers.ts";
import { ok, world } from "./world.ts";

const SESSION = "37e39487-0594-427d-901d-fde89620dd6d";

type Event = "SessionStart" | "UserPromptSubmit" | "Stop" | "StopFailure";

function input(event: Event, session: string, prompt: string): Record<string, unknown> {
  const common = {
    session_id: session,
    transcript_path: `/home/alice/.claude/projects/p/${session}.jsonl`,
    cwd: "/home/alice/project",
    permission_mode: "default",
    hook_event_name: event,
  };
  if (event === "UserPromptSubmit") return { ...common, prompt };
  if (event === "SessionStart") return { ...common, source: "startup" };
  // A turn an API error ended (§12.1): an error class, the last message, no task list.
  if (event === "StopFailure") {
    return { ...common, error: "server_error", last_assistant_message: "API Error: refused" };
  }
  return { ...common, stop_hook_active: false, background_tasks: [] };
}

/** One run of the hook, as Claude Code runs it, against the local process of `home`. */
function hook(
  event: Event,
  env: Record<string, string>,
  home: string,
  session = SESSION,
  prompt = "Go on.",
): Promise<string> {
  const stdin = new PassThrough();
  stdin.end(JSON.stringify(input(event, session, prompt)));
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
  // Fails if the session-start hint does not name the seat the local process identified the
  // instance as (4.13 "会话怎么知道 batolin").
  it("SessionStart: the instance's seat and line, and batolin guide", async (t) => {
    const { w, env } = await instance(t);
    const out = await hook("SessionStart", env, w.sb.home);
    assert.equal(
      JSON.parse(out).hookSpecificOutput.additionalContext,
      "batolin: this session is seat dev on line default. For how to use batolin, run: batolin guide\n",
    );
  });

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
    // Each block's head line with its short id (0037).
    for (const m of [one, two]) {
      const short = w.store.shortId("default", String(m["id"]));
      assert.ok(context.includes(`From orch · reply: batolin reply ${short}\n`), context);
    }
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

  // An instance with a host session is synthesized from its adapter's host_status (4.11); the
  // hook's turn end says whether the host's idle is idle or still running (background tasks).
  // A session a person opened, claimed by its name: its hook carries no credential.
  // Fails if the adapter's host_status does not reach the state, the hook's turn end is not
  // taken (idle stays running), or a turn start does not keep an idle host running.
  it("seat.report: the adapter's host_status and the hook's turns make the seat's state", async (t) => {
    const { sb, store, host, adapter, instance: seat, status } = await claudeCodeRig(t, () => []);
    const session = {
      sessionId: SESSION,
      pid: STAND_IN_PID,
      kind: "interactive",
      name: "default:dev",
      status: "busy",
      state: null,
      shortId: null,
    };
    host.sessions = [session];
    const stateAfterScan = async () => {
      await adapter.scanOnce();
      return (await status("dev"))?.["state"];
    };
    await until(async () => {
      await adapter.scanOnce();
      return seat("dev")?.sessionId === SESSION;
    }, 10_000);
    await until(async () => (await stateAfterScan()) === "working", 10_000);

    // The turn starts; the host goes idle before the hook says the turn ended: running.
    await hook("UserPromptSubmit", {}, sb.home);
    host.sessions = [{ ...session, status: "idle" }];
    assert.equal(await stateAfterScan(), "running");
    // The turn ends with no background tasks: idle.
    await hook("Stop", {}, sb.home);
    assert.equal((await status("dev"))?.["state"], "idle");
    // The next turn: the host busy again.
    await hook("UserPromptSubmit", {}, sb.home);
    host.sessions = [session];
    assert.equal(await stateAfterScan(), "working");
    // An API error ends it: StopFailure instead of Stop. The turn did not finish its work, so
    // the seat is blocked, not idle (4.11, 4.16), with nothing it waits for.
    host.sessions = [{ ...session, status: "idle" }];
    assert.equal(await stateAfterScan(), "running");
    await hook("StopFailure", {}, sb.home);
    assert.equal((await status("dev"))?.["state"], "blocked");
    assert.equal(await stateAfterScan(), "blocked");
    // Blocked on a host error counts as idle for delivery (4.16): a passive message goes along
    // with the next one that wakes the session, in the same push.
    store.identities.newInstance("default", "orch", "operator", DEFAULT_SEAT_CAPABILITIES, {
      host: null,
      sessionId: null,
      hostPid: null,
      hostStart: null,
    });
    const orch = await sb.raw();
    t.after(() => orch.close());
    const { credential } = store.identities.issueCredential("seat", "default", "orch");
    assert.equal((await orch.helloReply({ credential }))["ok"], true);
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "fyi", deliver: "passive" }));
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "please retry" }));
    await until(() => host.writes.some((w) => w.text.includes("please retry")), 10_000);
    const pushed = host.writes.find((w) => w.text.includes("please retry"));
    assert.ok(pushed?.text.includes("fyi"), "the passive one went along");
    // A new turn clears it: working, then idle when it ends normally.
    await hook("UserPromptSubmit", {}, sb.home);
    host.sessions = [session];
    assert.equal(await stateAfterScan(), "working");
    host.sessions = [{ ...session, status: "idle" }];
    await hook("Stop", {}, sb.home);
    assert.equal(await stateAfterScan(), "idle");
  });

  // Fails if what the hook found in the prompt does not reach the deliveries in the local process
  // as it runs, or the rest counts as in with it (4.14 "结束" `entered`); or if there a session that
  // lost as many as may wait keeps them for good once its turn has ended.
  it("UserPromptSubmit: the pushed messages in the prompt are finished, no others", async (t) => {
    const rig = await claudeCodeRig(t, () => [], { fullMs: 100 });
    const { sb, store, host, adapter, instance: seat } = rig;
    const session = {
      ...{ sessionId: SESSION, pid: STAND_IN_PID, kind: "interactive", name: "default:dev" },
      ...{ status: "busy", state: null, shortId: null },
    };
    host.sessions = [session];
    await until(async () => {
      await adapter.scanOnce();
      return seat("dev")?.sessionId === SESSION;
    }, 10_000);
    await hook("UserPromptSubmit", {}, sb.home);
    store.identities.newInstance("default", "orch", "operator", DEFAULT_SEAT_CAPABILITIES, {
      ...{ host: null, sessionId: null, hostPid: null, hostStart: null },
    });
    const orch = await sb.raw();
    t.after(() => orch.close());
    const { credential } = store.identities.issueCredential("seat", "default", "orch");
    assert.equal((await orch.helloReply({ credential }))["ok"], true);
    const out = async (body: string) => {
      const r = ok(
        await orch.request("msg.publish", {
          ...{ subject: "seat.dev", body, deliver: "now", urgent: true },
        }),
      );
      const id = r["id"] as string;
      await until(() => store.messaging.delivery(id, "dev")?.stage === "handed", 10_000);
      return { id, text: host.writes.find((w) => w.text.includes(body))?.text as string };
    };
    const one = await out("the first of them");
    const two = await out("the second of them");
    const seen = () => [one, two].map((x) => store.messaging.delivery(x.id, "dev")?.turnSeen);
    await hook("UserPromptSubmit", {}, sb.home, SESSION, `A message:\n${one.text}\n`);
    assert.deepEqual(seen(), [true, false]);
    await hook("UserPromptSubmit", {}, sb.home, SESSION, `A message:\n${two.text}\n`);
    assert.deepEqual(seen(), [true, true]);
    const lost: string[] = [];
    for (let i = 0; i < MAX_PENDING_BATCHES; i++) lost.push((await out(`lost ${i}.`)).id);
    host.sessions = [{ ...session, status: "idle" }];
    await hook("Stop", {}, sb.home);
    await adapter.scanOnce();
    const stages = () => new Set(lost.map((id) => store.messaging.delivery(id, "dev")?.stage));
    await until(() => stages().has("unconfirmed"), 10_000);
    assert.deepEqual([...stages()], ["unconfirmed"]);
  });
});
