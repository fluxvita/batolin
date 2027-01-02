// The on_message round trip end to end (v1-scope §4, the second step's acceptance): a message
// starts the seat; it receives the message, does the work, and is idle again, which a waiter
// sees; the instance is killed; the next message resumes the same session, is received, and the
// turn ends idle again. A real local process and a real Claude Code adapter; only the host is
// played (claude-code-rig.ts): no Claude Code runs, no real process is read.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ProcessSnapshots } from "../src/local/proctree.ts";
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
    // The host's processes as the local process reads them: the two session processes, and a
    // command (4300) run inside the first one (no real process is read).
    const uid = process.geteuid?.() ?? 0;
    const at = "Wed Dec  2 11:03:10 2026";
    const snapshots = new ProcessSnapshots({
      read: async () =>
        [
          `4242 1 ${uid} ${at} claude /opt/bin/claude --bg`,
          `4343 1 ${uid} ${at} claude /opt/bin/claude --bg`,
          `4300 4242 ${uid} ${at} node batolin send`,
        ].join("\n"),
    });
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
      { host, snapshots },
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
    ok(await r.op.request("seat.register", { name: "orch" }));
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

    // A command inside the session (`batolin send` from its turn) with the credential batolin
    // started it with: identified as the seat, and its message accepted (4.2, 4.14).
    const inside = await r.sb.raw();
    t.after(() => inside.close());
    const hello = await inside.helloReply({
      credential: host.lastStartEnv()["BATOLIN_CREDENTIAL"],
      pid: 4300,
    });
    assert.equal(hello["ok"], true, JSON.stringify(hello));
    ok(await inside.request("msg.publish", { subject: "seat.orch", body: "on it" }));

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

  // Fails if a message that waits for the hours without work to be over (0061) starts its seat all
  // the same, at night and at its user's cost; or if the seat is not started for it afterwards.
  it("none is started for what waits in the hours without work, but for it once they are over", async (t) => {
    const host = new FakeHost();
    const r = await claudeCodeRig(
      t,
      (home) => [
        {
          ...{ line: "default", name: "dev", kind: "claude-code", run: "on_message" },
          start: { argv: ["claude"], cwd: home },
        },
      ],
      { host, snapshots: new ProcessSnapshots({ read: async () => "" }) },
    );
    const code = async () =>
      ((await r.status("dev"))?.["launcher"] as { code: string } | null)?.["code"];
    const starts = () => host.commands.filter((c) => c.args.includes("--bg")).length;
    await until(async () => (await code()) === "waiting_for_message", 10_000);
    ok(await r.op.request("hours.set", { own_seats: true }));
    ok(await r.op.request("hours.now", { state: "closed" }));
    ok(await r.op.request("seat.register", { name: "orch" }));
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    const orch = await r.sb.raw();
    t.after(() => orch.close());
    await orch.hello({ credential });
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "work", deliver: "turn" }));
    r.local.launcher?.poke();
    await new Promise((res) => setTimeout(res, 1_000));
    assert.equal(starts(), 0);
    assert.equal(await code(), "waiting_for_message");
    ok(await r.op.request("hours.now", { state: "normal" }));
    await until(async () => starts() === 1, 10_000);
  });
});
