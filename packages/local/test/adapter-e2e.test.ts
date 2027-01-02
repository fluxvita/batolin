import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ClaudeCodeAdapter } from "../src/adapters/claude-code/adapter.ts";
import { connectAdapter, settingsWriter } from "../src/adapters/claude-code/wire.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { bgSession, claudeCodeRig, FakeHost } from "./claude-code-rig.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  STAND_IN_PID,
  until,
  writeFileSync,
} from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

// The Claude Code adapter's own loop against a real local process (4.8, 4.14 "适配器"): the
// launcher starts a declared seat through it, a session a person opened is claimed, the launcher
// stops the instance and the adapter reports it exited. Only the host is played (FakeHost):
// `claude --bg` adds a session to its list, `claude stop` removes it.

/**
 * A local process with declared seat dev (run always), and Claude Code adapter loops against it
 * that scan only when the test asks: `adapter()` starts one (again, after a stop).
 */
async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  const write = (path: string, doc: unknown) =>
    writeFileSync(join(sb.home, path), JSON.stringify(doc), { mode: 0o600 });
  write("lines/default/rules.json", { version: 1 });
  write("config.json", {
    version: 1,
    seats: [
      {
        line: "default",
        name: "dev",
        kind: "claude-code",
        run: "always",
        start: { argv: ["claude"], cwd: sb.home },
      },
    ],
  });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const host = new FakeHost();
  host.next = {
    sessionId: "s-dev",
    pid: STAND_IN_PID,
    kind: "background",
    name: "default:dev",
    status: "idle",
    state: "idle",
    shortId: "abc12345",
  };
  const adapter = () => {
    const a = new ClaudeCodeAdapter({
      connect: (hello) => connectAdapter(hello, { home: sb.home }),
      host,
      writeSettings: settingsWriter(sb.home),
      home: sb.home,
      batolinArgv: [process.execPath, "/opt/batolin/cli.js"],
      env: { HOME: sb.home, PATH: "/usr/bin" },
      version: "0.0.0",
      pid: process.pid,
      scanIntervalMs: 3_600_000,
      fullReportMs: 0,
      pollIntervalMs: 10,
      launchBudgetMs: 10_000,
      backoffMinMs: 10,
      backoffMaxMs: 50,
      timers: {
        setInterval: (fn, ms) => setInterval(fn, ms).unref(),
        clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
      },
    });
    const running = a.run();
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      a.stop();
      await running;
    };
    t.after(stop);
    return { a, stop };
  };
  const op = await sb.raw();
  t.after(() => op.close());
  await op.hello();
  const state = async () =>
    (
      ok(await op.request("status.get", { seat: "dev" })) as unknown as Record<string, unknown>[]
    )[0]?.["state"];
  const orch = async () => {
    const { credential } = store.identities.issueCredential("seat", "default", "orch");
    const conn = await sb.raw();
    t.after(() => conn.close());
    await conn.hello({ credential });
    return conn;
  };
  return { sb, local, store, host, adapter, state, orch };
}

describe("a real adapter loop against the local process (4.8, 4.14)", () => {
  // Fails if any leg of launch, started, sessions, claim, stop and exited does not go through
  // between the adapter's loop and the local process.
  it("launch, started, claim, stop, exited", async (t) => {
    const prepared = new FakeHost();
    prepared.next = {
      ...bgSession("s-dev", STAND_IN_PID, "default:dev", "busy"),
      shortId: "abc12345",
    };
    const {
      local,
      store,
      host,
      adapter,
      logs,
      instance: seat,
      op,
      status,
    } = await claudeCodeRig(
      t,
      (home) => [
        {
          line: "default",
          name: "dev",
          kind: "claude-code",
          run: "always",
          start: { argv: ["claude"], cwd: home },
        },
      ],
      { host: prepared },
    );
    // The launcher starts dev through the adapter; adapter.started binds the instance.
    await until(() => seat("dev")?.sessionId === "s-dev", 10_000);
    const dev = seat("dev");
    assert.equal(dev?.hostPid, STAND_IN_PID);
    assert.equal(dev?.hostId, "abc12345");
    assert.ok(
      host.commands.some((c) => c.args.includes("--bg")),
      "started with --bg",
    );
    // Its sessions report reaches the seat's state.
    await until(async () => {
      await adapter.scanOnce();
      return (await status("dev"))?.["state"] === "working";
    }, 10_000);
    assert.equal(local.adapters?.byPid(STAND_IN_PID)?.claimed?.seat, "dev");

    // A session a person opened, named by the convention, is claimed.
    host.sessions.push({
      sessionId: "s-pal",
      pid: STAND_IN_PID + 1,
      kind: "interactive",
      name: "default:pal",
      status: "idle",
      state: null,
      shortId: null,
    });
    await until(async () => {
      await adapter.scanOnce();
      return seat("pal")?.sessionId === "s-pal";
    }, 10_000);
    assert.ok(store.events().some((e) => e.type === "claimed" && e.seat === "pal"));

    // The launcher stops dev; the adapter stops it with the host, and its next scan reports it
    // exited. One scan: one list missing it, not the two that would end it without the report.
    ok(await op.request("seat.stop", { seat: "dev" }));
    await until(() => host.commands.some((c) => c.args[0] === "stop"), 10_000);
    await adapter.scanOnce();
    assert.notEqual(seat("dev")?.ended, null, "ended by adapter.exited");
    assert.equal(seat("pal")?.ended, null, "no list judged anything");
    assert.ok(host.commands.some((c) => c.args[0] === "stop" && c.args[1] === "abc12345"));
    assert.ok(
      store.events().some((e) => e.type === "exited" && e.seat === "dev"),
      JSON.stringify(logs),
    );
  });

  // Fails if a now message pushed to an idle seat does not reach the session through the
  // adapter, or does not finish once the host starts the turn it woke.
  it("push now to an idle seat; the host's turn finishes it", async (t) => {
    const r = await rig(t);
    const { a } = r.adapter();
    await until(() => r.store.identities.seat("default", "dev")?.instance?.sessionId === "s-dev");
    await until(async () => {
      await a.scanOnce();
      return (await r.state()) === "idle";
    });
    const orch = await r.orch();
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "do it now" }))[
      "id"
    ] as string;
    await until(() => r.host.writes.some((w) => w.text.includes("do it now")));
    assert.equal(r.host.writes[0]?.mode, "now");
    assert.equal(r.host.writes[0]?.pid, STAND_IN_PID);
    await until(() => r.store.messaging.delivery(id, "dev")?.stage === "handed");
    // The host takes the turn it woke: busy in its list.
    const dev = r.host.sessions.find((x) => x.sessionId === "s-dev");
    assert.ok(dev);
    dev.status = "busy";
    dev.state = "working";
    await until(async () => {
      await a.scanOnce();
      return r.store.messaging.delivery(id, "dev")?.turnSeen === true;
    });
  });

  // Fails if a session that takes nothing for two seconds uses up a message's attempts (#550: the
  // three went within 20 ms), or gets it twice.
  it("the session's socket away for two seconds: the message gets there, once", async (t) => {
    const r = await rig(t);
    // Start the two-second outage on the first write attempt so setup time cannot expire it.
    let away: number | null = null;
    const tries: string[] = [];
    const write = r.host.writeInbox.bind(r.host);
    r.host.writeInbox = async (o) => {
      away ??= Date.now() + 2_000;
      const gone = Date.now() < away;
      tries.push(gone ? "gone" : "there");
      return gone ? { status: "failed", reason: "no_socket", detail: "gone" } : write(o);
    };
    const { a } = r.adapter();
    await until(() => r.store.identities.seat("default", "dev")?.instance?.sessionId === "s-dev");
    await until(async () => {
      await a.scanOnce();
      return (await r.state()) === "idle";
    });
    const orch = await r.orch();
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "once" }))[
      "id"
    ] as string;
    await until(() => r.host.writes.length > 0, 15_000);
    await until(() => r.store.messaging.delivery(id, "dev")?.stage === "handed");
    assert.deepEqual(tries, ["gone", "there"]);
    assert.equal(r.host.writes.length, 1);
  });

  // Fails if a message handed to an idle seat is not unconfirmed once the adapter goes away, or
  // stops being so when another adapter comes and the seat turns working.
  it("handed while idle, the adapter gone: unconfirmed, and so it stays", async (t) => {
    const r = await rig(t);
    const first = r.adapter();
    await until(() => r.store.identities.seat("default", "dev")?.instance?.sessionId === "s-dev");
    await until(async () => {
      await first.a.scanOnce();
      return (await r.state()) === "idle";
    });
    const orch = await r.orch();
    const id = ok(
      await orch.request("msg.publish", { subject: "seat.dev", body: "x", deliver: "turn" }),
    )["id"] as string;
    await until(() => r.store.messaging.delivery(id, "dev")?.stage === "handed");
    await first.stop();
    await until(() => r.store.messaging.delivery(id, "dev")?.stage === "unconfirmed");
    // Back, the seat idle and then in a turn: what would finish a delivery still handed.
    const dev = r.host.sessions.find((x) => x.sessionId === "s-dev");
    assert.ok(dev);
    const second = r.adapter();
    await until(async () => {
      await second.a.scanOnce();
      return (await r.state()) === "idle";
    });
    dev.status = "busy";
    dev.state = "working";
    await until(async () => {
      await second.a.scanOnce();
      return (await r.state()) === "working";
    });
    assert.equal(r.store.messaging.delivery(id, "dev")?.stage, "unconfirmed");
  });

  // Fails if a session that registered itself before its adapter listed it is not handed to the
  // adapter once listed (4.14): then a message to it does not go in through the adapter.
  it("a session registered by itself, then listed: pushed to through the adapter", async (t) => {
    const r = await claudeCodeRig(t, () => []);
    const u = await r.sb.raw();
    t.after(() => u.close());
    await u.hello({ session_hint: { host: "claude-code", session_id: "s-pal" } });
    const reg = ok(await u.request("seat.register", { name: "pal" }));
    assert.equal(r.instance("pal")?.hostEnv, null, "no adapter serves it yet");
    r.host.sessions.push({ ...bgSession("s-pal", STAND_IN_PID + 2, "pal", "idle"), state: "done" });
    await until(async () => {
      await r.adapter.scanOnce();
      return r.instance("pal")?.hostPid === STAND_IN_PID + 2;
    }, 10_000);
    await until(async () => {
      await r.adapter.scanOnce();
      return (await r.status("pal"))?.["state"] === "idle";
    }, 10_000);
    const orch = await r.sb.raw();
    t.after(() => orch.close());
    ok(await r.op.request("seat.register", { name: "orch" }));
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    await orch.hello({ credential });
    ok(await orch.request("msg.publish", { subject: "seat.pal", body: "over to you" }));
    await until(() => r.host.writes.some((w) => w.text.includes("over to you")), 10_000);
    assert.equal(r.host.writes.find((w) => w.text.includes("over to you"))?.pid, STAND_IN_PID + 2);
    // The session keeps its credential.
    const again = await r.sb.raw();
    t.after(() => again.close());
    await again.hello({ credential: reg["credential"] });
  });
});
