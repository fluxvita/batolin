// The on_message round trip end to end (v1-scope §4, the second step's acceptance): a message
// starts the seat; it receives the message, does the work, and is idle again, which a waiter
// sees; the instance is killed; the next message resumes the same session, is received, and the
// turn ends idle again. A real local process and a real Claude Code adapter; only the host is
// played (claude-code-rig.ts): no Claude Code runs, no real process is read.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bgSession, claudeCodeRig, FakeHost } from "./claude-code-rig.ts";
import { assertNotRoot, until } from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

const SESSION = "6b0f3d2a-91c4-4e57-b8a3-2f1d7c9e4a60";

describe("an on_message seat, message to idle and back (4.8, 4.14)", () => {
  // Fails at the first leg that does not hold: the seat starts on a message, the message goes
  // into its session, the session's turn ending is seen as idle by seat.wait after the message,
  // the killed instance is resumed by the next message, which goes into the resumed session,
  // and its turn ends idle as well.
  it("a message starts it, it works and goes idle; killed, the next message resumes it", async (t) => {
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
    const state = async () => (await r.status("dev"))?.["state"];
    const starts = () => host.commands.filter((c) => c.args.includes("--bg"));
    /** The adapter scans until the seat's state is `want`. */
    const scanUntil = (want: string) =>
      until(async () => {
        await r.adapter.scanOnce();
        return (await state()) === want;
      }, 10_000);
    /** The session's turn ends: the host lists it idle, done. */
    const turnEnds = (pid: number) => {
      const s = host.sessions.find((x) => x.pid === pid);
      assert.ok(s, `session ${pid} listed`);
      s.status = "idle";
      s.state = "done";
    };
    /**
     * seat.wait for idle after `id` (4.14): what `batolin wait dev --until idle --after <id>`
     * asks. On a connection of its own (a test connection reads one reply at a time).
     */
    const waitIdle = async (id: string) => {
      const conn = await r.sb.raw();
      t.after(() => conn.close());
      await conn.hello();
      return conn.request("seat.wait", { seat: "dev", until: ["idle"], after: id });
    };

    await until(async () => (await launcher()) === "waiting_for_message", 10_000);
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    const orch = await r.sb.raw();
    t.after(() => orch.close());
    await orch.hello({ credential });

    // 1. A message starts it.
    host.next = bgSession(SESSION, 4242, "default:dev", "busy");
    const first = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "first task" }),
    )["id"] as string;
    await until(() => r.instance("dev")?.sessionId === SESSION, 10_000);
    assert.equal(starts().length, 1);

    // 2. It receives it: pushed into the session it started.
    await scanUntil("working");
    await until(() => host.writes.some((w) => w.text.includes("first task")), 10_000);
    assert.equal(host.writes.find((w) => w.text.includes("first task"))?.pid, 4242);

    // 3. It does the work and goes idle; a waiter sees it.
    const waiting = waitIdle(first);
    turnEnds(4242);
    await scanUntil("idle");
    const done = ok(await waiting);
    assert.equal(done["state"], "idle");
    assert.equal(r.store.messaging.delivery(first, "dev")?.turnSeen, true, "finished");

    // 4. The instance is killed: gone from the host's list, the adapter reports it exited.
    host.sessions = [];
    await r.adapter.scanOnce();
    await until(() => r.instance("dev")?.ended !== null, 10_000);

    // 5. The next message resumes the same session.
    host.next = bgSession(SESSION, 4343, "default:dev", "busy");
    const second = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "second task" }),
    )["id"] as string;
    await until(() => {
      const i = r.instance("dev");
      return i !== null && i.ended === null && i.hostPid === 4343;
    }, 10_000);
    const resume = starts()[1]?.args ?? [];
    assert.deepEqual(resume.slice(resume.indexOf("--resume"), resume.indexOf("--resume") + 2), [
      "--resume",
      SESSION,
    ]);

    // 6. The second message goes into the resumed session.
    await scanUntil("working");
    await until(() => host.writes.some((w) => w.text.includes("second task")), 10_000);
    assert.equal(host.writes.find((w) => w.text.includes("second task"))?.pid, 4343);

    // 7. Its turn ends: idle again, and a waiter after the second message sees it.
    const again = waitIdle(second);
    turnEnds(4343);
    await scanUntil("idle");
    assert.equal(ok(await again)["state"], "idle");
    assert.equal(r.store.messaging.delivery(second, "dev")?.turnSeen, true, "finished");
  });
});
