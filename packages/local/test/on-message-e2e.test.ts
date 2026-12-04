// An on_message seat end to end (4.8, 4.6): a message starts it through a real Claude Code
// adapter, the hook takes the message into the session's turn, the session exits, and the next
// message resumes the same session. Against a real local process; only the host is played.

import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { type HookDeps, runHook } from "../src/adapters/claude-code/hook/run.ts";
import { clientExchange } from "../src/adapters/claude-code/wire.ts";
import { BACKOFF } from "../src/launcher/plan.ts";
import { bgSession, claudeCodeRig, FakeHost } from "./claude-code-rig.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

const SESSION = "6b0f3d2a-91c4-4e57-b8a3-2f1d7c9e4a60";

/** The hook at a turn's start, run with the environment batolin gave the instance (4.14). */
function turnStart(env: Record<string, string>, home: string): Promise<string> {
  const stdin = new PassThrough();
  stdin.end(
    JSON.stringify({
      session_id: SESSION,
      transcript_path: `/home/alice/.claude/projects/p/${SESSION}.jsonl`,
      cwd: "/home/alice/project",
      permission_mode: "default",
      hook_event_name: "UserPromptSubmit",
      prompt: "Go on.",
    }),
  );
  const deps: HookDeps = {
    event: "UserPromptSubmit",
    stdin,
    env: { ...env, CLAUDE_CODE_SESSION_ID: SESSION },
    pid: process.pid,
    startedAt: Date.now(),
    elapsedMs: () => 0,
    exchange: clientExchange({ home }),
  };
  return runHook(deps);
}

describe("an on_message seat through a real adapter (4.8)", () => {
  // Fails if the seat starts with no message, a message does not start it, the hook does not
  // bring the message into the session it started, the seat starts again after its session
  // exits with nothing queued, or the next message starts a fresh session instead of resuming.
  it("a message starts it; after it exits, the next message resumes its session", async (t) => {
    const host = new FakeHost();
    const r = await claudeCodeRig(
      t,
      (home) => [
        {
          line: "default",
          name: "dev",
          kind: "claude-code",
          run: "on_message",
          start: { argv: ["claude"], cwd: home },
        },
      ],
      { host },
    );
    const launcher = async () =>
      ((await r.status("dev"))?.["launcher"] as { code: string } | null)?.["code"];
    const starts = () => host.commands.filter((c) => c.args.includes("--bg"));

    // No message: it waits.
    await until(async () => (await launcher()) === "waiting_for_message", 10_000);
    assert.equal(starts().length, 0);

    // A message starts it afresh.
    host.next = bgSession(SESSION, 4242, "default:dev", "busy");
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    const orch = await r.sb.raw();
    t.after(() => orch.close());
    await orch.hello({ credential });
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "first task" }));
    await until(() => r.instance("dev")?.sessionId === SESSION, 10_000);
    assert.equal(starts().length, 1);
    assert.ok(!starts()[0]?.args.includes("--resume"), "a fresh start");

    // The message goes into the session it started through the adapter (4.14 `deliver`: push
    // now and turn), once its adapter has reported it out of starting (4.7); its hook, with the
    // instance's credential, finds nothing left to take: what was pushed is not taken again.
    await until(async () => {
      await r.adapter.scanOnce();
      return host.writes.some((w) => w.text.includes("first task"));
    }, 10_000);
    assert.equal(host.writes.find((w) => w.text.includes("first task"))?.pid, 4242);
    const env = host.lastStartEnv();
    assert.ok(env["BATOLIN_CREDENTIAL"], "the instance runs with its credential");
    assert.equal(await turnStart(env, r.sb.home), "", "nothing left for the hook");

    // The session exits on its own; nothing is queued: the seat waits, it does not start again.
    host.sessions = [];
    await r.adapter.scanOnce();
    await until(() => r.instance("dev")?.ended !== null, 10_000);
    await until(async () => (await launcher()) === "waiting_for_message", 10_000);
    // Past the backoff after an exit (BACKOFF.initialMs), when a start would have come.
    await new Promise((resolve) => setTimeout(resolve, BACKOFF.initialMs + 200));
    assert.equal(starts().length, 1);
    assert.equal(await launcher(), "waiting_for_message");

    // The next message resumes the same session.
    host.next = bgSession(SESSION, 4343, "default:dev", "busy");
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "second task" }));
    await until(() => {
      const i = r.instance("dev");
      return i !== null && i.ended === null && i.hostPid === 4343;
    }, 10_000);
    assert.equal(starts().length, 2);
    const resume = starts()[1]?.args ?? [];
    assert.deepEqual(resume.slice(resume.indexOf("--resume"), resume.indexOf("--resume") + 2), [
      "--resume",
      SESSION,
    ]);
    assert.equal(r.instance("dev")?.sessionId, SESSION);
    // The resumed session reads the settings file of its first start again (first_launch),
    // which the adapter rewrote with the resume's new credential; the session's earlier one is
    // revoked once the resumed run is bound (4.2 item 1).
    assert.equal(resume.includes("--settings"), false);
    const resumed = host.lastStartEnv(host.firstSettings());
    const renewed = resumed["BATOLIN_CREDENTIAL"] ?? "";
    assert.notEqual(renewed, env["BATOLIN_CREDENTIAL"]);
    assert.notEqual(r.store.identities.verifyCredential(renewed), null);
    assert.equal(r.store.identities.verifyCredential(env["BATOLIN_CREDENTIAL"] ?? ""), null);
    assert.equal(starts()[1]?.env["BATOLIN_CREDENTIAL"], undefined, "not in the command");
  });

  // The message reaching the session it woke by push (4.6 "推"), not only at the hook's next
  // turn start.
  it("the message that woke the seat is pushed into its session", {
    todo: "needs the push delivery through the adapter",
  });
});
