import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { localParts } from "../src/local/process.ts";
import { IDLE_SETTLE_MS } from "../src/local/states.ts";
import type { Store, StoredMessage } from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";
import {
  AT_ONCE,
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  STAND_IN_PID,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { code, ok } from "./world.ts";

assertNotRoot();

// A seat gone from config.json (4.8 "席位从配置里删掉了", decision 0051): a real local process, its
// config.json changed as a person would, a test adapter playing the host.

const DEV = {
  line: "default",
  name: "dev",
  kind: "claude-code",
  run: "on_message",
  start: { argv: ["claude"], cwd: "/srv/app", prompt: "p" },
};
const MANUAL = { ...DEV, run: "manual" };
const CAPS = { push: ["now"], confirms: false };
const ACCOUNT = "CLAUDE_CONFIG_DIR";
const LISTED = [{ [ACCOUNT]: "" }];
/** Idle is believed once it has stayed so a little while. */
const IDLE_MS = IDLE_SETTLE_MS + 5000;

/** `keptMs`: how long a name taken out by hand keeps its queue; none, but for the tests of it. */
async function serve(t: TestContext, seats: unknown[], gather = AT_ONCE, keptMs = 0) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "default"), { recursive: true, mode: 0o700 });
  const file = join(sb.home, "config.json");
  const write = (now: unknown[]) =>
    writeFileSync(file, JSON.stringify({ version: 1, seats: now }), { mode: 0o600 });
  write(seats);
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  const run = async () => {
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      gather,
      undeclaredKeptMs: keptMs,
    }));
    await local.start(identity(sb.home));
    const conns: RawConn[] = [];
    t.after(() => {
      for (const c of conns) c.close();
    });
    const open = async (fields: Record<string, unknown> = {}) => {
      const conn = await sb.raw();
      conns.push(conn);
      const reply = await conn.helloReply(fields);
      assert.equal(reply["ok"], true, JSON.stringify(reply));
      return conn;
    };
    const op = await open();
    const store = local.store as Store;
    if (store.identities.seat("default", "orch") === null) {
      ok(await op.request("seat.register", { name: "orch" }));
    }
    const { credential } = store.identities.issueCredential("seat", "default", "orch");
    const orch = await open({ credential });
    const send = (body: string) => orch.request("msg.publish", { subject: "seat.dev", body });
    const adapter = async () => {
      const conn = await open({
        client: { kind: "adapter", version: "9.9" },
        adapter: testDeclaration("claude-code", {
          default_capabilities: { push: ["now"], take: [], confirms: false },
        }),
      });
      ok(await conn.request("adapter.attach"));
      let seq = Date.now();
      /** What the host says of dev's instance, `idle` or `busy` (or `waiting`: it asks). */
      const observed = async (instance: unknown, host_status: string) =>
        ok(
          await conn.request("seat.report", {
            ...{ line: "default", seat: "dev", instance, source: "adapter" },
            seq: Math.max(++seq, Date.now()),
            observed: { host_status, host_state: host_status === "waiting" ? "blocked" : null },
          }),
        );
      return { conn, observed };
    };
    /** Reads config.json as it is now, as any request does. */
    const reads = async () => ok(await op.request("local.status"));
    const seat = () => store.identities.seat("default", "dev");
    const expired = () =>
      store.events().filter((e) => e.type === "expired" && e.reason === "unregistered");
    return { local, store, open, op, orch, send, adapter, reads, seat, expired };
  };
  return { sb, write, file, run };
}

describe("a seat gone from config.json (4.8, 0051)", () => {
  // Fails if a seat with nothing running keeps its name or its queue, a message to it is taken for
  // it, its sender is not told of the one given up; or if one declared by the name again has the
  // pause of the one before.
  it("nothing running: gone at once, its queue given up and said", async (t) => {
    const s = await serve(t, [DEV]);
    const p = await s.run();
    ok(await p.op.request("seat.stop", { seat: "dev" }));
    ok(await p.send("one"));
    assert.equal(p.store.launcher.seat("default", "dev").paused, true);
    s.write([]);
    assert.equal(code(await p.send("two")), "unknown_name");
    await until(() => p.expired().length === 1);
    assert.equal(p.store.messaging.queueOf("default", "dev", ["queued"]).length, 0);
    assert.deepEqual(p.store.declaredNames.all(), []);
    const told = p.store.messaging.queueOf("default", "orch", ["queued", "handed"]);
    assert.equal(told.length, 1, "orch is told");
    const notice = p.store.getMessage(told[0]?.messageId ?? "");
    assert.match(notice?.body ?? "", /not delivered: seat dev is no longer there \(unregistered\)/);
    s.write([DEV]);
    ok(await p.send("three"));
    assert.equal(p.store.launcher.seat("default", "dev").paused, false);
  });

  // Fails if an instance batolin started is stopped in the middle of its turn, is handed anything
  // more, or cannot answer as the seat; or if it is not stopped at its next idle, or the name stays
  // once it is.
  it("batolin's instance: its turn to the end, then stopped, then gone", async (t) => {
    // What comes while it works waits; once it is idle it would go at once.
    const s = await serve(t, [DEV], { idle: 0, busy: 60_000 });
    const p = await s.run();
    const a = await p.adapter();
    const next = a.conn.next((f) => f["event"] === "launch");
    ok(await p.send("one"));
    const l = (await next) as { launch: string; start: { env: Record<string, string> } };
    const { instance } = ok(
      await a.conn.request("adapter.started", {
        ...{ launch: l.launch, session_id: "s1", pid: STAND_IN_PID },
        capabilities: CAPS,
      }),
    );
    await a.observed(instance, "busy");
    ok(await p.send("two"));
    ok(await p.send("again"));
    const credential = l.start.env["BATOLIN_CREDENTIAL"];
    const dev = await p.open({ credential });
    const waiting = () => p.store.messaging.queueOf("default", "dev", ["queued"]).length;
    const had = waiting();
    assert.ok(had >= 2, String(had));
    s.write([]);
    assert.equal(code(await p.send("three")), "unknown_name");
    // From another device, by the hub, which has the name until it has stopped: refused, and why.
    const relayed: StoredMessage = {
      ...{ id: ulid(), line: "default", ts: new Date().toISOString(), subject: "seat.dev" },
      from: { kind: "seat", name: "orch", instance: "1.1" },
      ...{ origin: "session", deliver: "now", body: "four", reply_to: null, refs: [], sig: null },
    };
    const refused = p.local.messages?.receiveRelayed(relayed, ["dev"], Date.now(), () => true);
    assert.deepEqual(refused, [{ seat: "dev", reason: "unregistered" }]);
    ok(await dev.request("msg.publish", { subject: "seat.orch", body: "the answer" }));
    // Nor by its own hook, which takes what waits.
    p.store.identities.updateCapabilities(p.seat()?.instance?.seq as number, { take: ["turn"] });
    const taken = ok(await dev.request("inbox.take", { at: "turn_start" }));
    assert.deepEqual(taken["batches"], []);
    await a.observed(instance, "waiting");
    await p.reads();
    await new Promise((r) => setTimeout(r, 100));
    assert.notEqual(p.seat(), null, "not in the middle of its turn, nor while it asks");
    const stop = a.conn.next((f) => f["event"] === "stop", IDLE_MS);
    await a.observed(instance, "idle");
    assert.equal((await stop)["instance"], instance);
    assert.equal(waiting(), had, "nothing more is handed to it");
    assert.notEqual(p.seat(), null, "until it has stopped");
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "dev", instance }));
    await until(() => p.seat() === null);
    assert.equal(code(await dev.next((f) => f["id"] === null, 3000)), "caller_changed");
    assert.ok(p.expired().length >= had);
  });

  // Fails if a session a person opened loses the seat in the middle of its turn, or keeps it once
  // idle; or if batolin stops it.
  it("a person's session: gives the seat up once idle, and goes on", async (t) => {
    const s = await serve(t, [MANUAL]);
    const p = await s.run();
    const a = await p.adapter();
    const { instance } = ok(
      await a.conn.request("adapter.claim", {
        ...{ line: "default", seat: "dev", session_id: "s1", pid: STAND_IN_PID },
        host_env: LISTED[0],
        capabilities: CAPS,
      }),
    );
    await a.observed(instance, "busy");
    s.write([]);
    assert.equal(code(await p.send("one")), "unknown_name");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(p.seat()?.instance?.instance, instance);
    let stopped = false;
    void a.conn
      .next((f) => f["event"] === "stop", IDLE_MS)
      .then(
        () => {
          stopped = true;
        },
        () => {},
      );
    await a.observed(instance, "idle");
    await until(() => p.seat() === null, IDLE_MS);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(stopped, false);
  });

  // Fails if one declared again before its instance has stopped is treated as gone.
  it("declared again meanwhile: as if it had never gone", async (t) => {
    const s = await serve(t, [MANUAL]);
    const p = await s.run();
    const a = await p.adapter();
    const { instance } = ok(
      await a.conn.request("adapter.claim", {
        ...{ line: "default", seat: "dev", session_id: "s1", pid: STAND_IN_PID },
        host_env: LISTED[0],
        capabilities: CAPS,
      }),
    );
    await a.observed(instance, "busy");
    s.write([]);
    assert.equal(code(await p.send("one")), "unknown_name");
    s.write([MANUAL]);
    ok(await p.send("two"));
    await a.observed(instance, "idle");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(p.seat()?.instance?.instance, instance);
    assert.equal(p.expired().length, 0);
  });

  // Fails if a seat registered before it was declared goes with its declaration, or is not again
  // whose it was.
  it("registered besides: only its declaration goes", async (t) => {
    const s = await serve(t, []);
    const p = await s.run();
    ok(await p.op.request("seat.register", { name: "dev" }));
    s.write([MANUAL]);
    await p.reads();
    await until(() => p.store.declaredNames.get("default", "dev") !== null);
    s.write([]);
    ok(await p.send("one"));
    await until(() => p.store.declaredNames.all().length === 0);
    ok(await p.send("two"));
    assert.equal(p.seat()?.registeredBy, "operator");
    assert.equal(p.expired().length, 0);
  });

  // Fails if what batolin started for a seat that stays goes on for ever, is stopped in the middle of
  // its turn, or takes the seat with it when it stops.
  it("registered besides, batolin's instance in it: that one stops, the seat stays", async (t) => {
    const s = await serve(t, []);
    const p = await s.run();
    ok(await p.op.request("seat.register", { name: "dev" }));
    p.store.identities.endInstance(p.seat()?.instance?.seq as number);
    const a = await p.adapter();
    s.write([DEV]);
    await p.reads();
    await until(() => p.store.declaredNames.get("default", "dev") !== null);
    const next = a.conn.next((f) => f["event"] === "launch");
    ok(await p.send("one"));
    const { instance } = ok(
      await a.conn.request("adapter.started", {
        ...{
          launch: (await next)["launch"],
          session_id: "s1",
          pid: STAND_IN_PID,
          capabilities: CAPS,
        },
      }),
    );
    await a.observed(instance, "busy");
    const stop = a.conn.next((f) => f["event"] === "stop", IDLE_MS);
    s.write([]);
    ok(await p.send("two"));
    await until(() => p.store.declaredNames.all().length === 0);
    assert.equal(p.seat()?.instance?.instance, instance, "to the end of its turn");
    await a.observed(instance, "idle");
    assert.equal((await stop)["instance"], instance);
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "dev", instance }));
    await until(() => p.seat()?.instance?.ended !== null);
    assert.equal(p.seat()?.registeredBy, "operator");
    ok(await p.send("three"));
  });

  // Fails if a seat a session joined by itself goes with its declaration, while the session has it
  // or while it is closed and comes back to it.
  it("joined by itself: only its declaration goes", async (t) => {
    for (const open of [true, false]) {
      const s = await serve(t, [MANUAL]);
      const p = await s.run();
      const session = {
        host: "claude-code",
        sessionId: "s1",
        hostPid: STAND_IN_PID,
        hostStart: null,
      };
      const caps = { push: [], take: [], confirms: false };
      const { identities, joins } = p.store;
      const i = identities.newInstance("default", "dev", "declared", caps, session);
      identities.setBecame(i.seq, { by: "registered", name: "notes" });
      if (!open) {
        joins.put({
          ...{ host: "claude-code", account: "{}", sessionId: "s1", line: "default", seat: "dev" },
          ...{ by: "session", name: "notes", since: null, seen: 1, supersededBy: null },
          ...{ pid: null, pidStart: null },
        });
        identities.endInstance(i.seq);
      }
      s.write([]);
      ok(await p.send("one"));
      await until(() => p.store.declaredNames.all().length === 0);
      ok(await p.send("two"));
      assert.equal(p.seat()?.registeredBy, "session");
    }
  });

  // Fails if, with no valid config.json at all, a seat it had declared is taken for gone: what is
  // declared is not known then, so its messages are taken as before.
  it("no valid config.json: messages to the seat still taken", async (t) => {
    const s = await serve(t, [MANUAL]);
    const first = await s.run();
    const caps = { push: [], take: [], confirms: false };
    const session = { host: "claude-code", sessionId: "s1", hostPid: null, hostStart: null };
    const { identities } = first.store;
    identities.endInstance(identities.newInstance("default", "dev", "declared", caps, session).seq);
    await until(() => first.store.declaredNames.get("default", "dev") !== null);
    first.local.stop();
    writeFileSync(s.file, "{ not JSON", { mode: 0o600 });
    const again = await s.run();
    assert.equal(again.local.undeclared?.withdrawn("default", "dev"), false);
    ok(await again.send("one"));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(again.store.messaging.queueOf("default", "dev", ["queued"]).length, 1);
    s.write([MANUAL]);
    ok(await again.send("two"));
    assert.equal(again.expired().length, 0);
  });

  // Fails if what waits for a seat taken out by hand is given up at once, or taken meanwhile; if it is
  // not said; if put back within the time it is not as it was; or if the time does not end.
  it("by hand: its messages kept for a while, and that is said", async (t) => {
    const s = await serve(t, [DEV], AT_ONCE, 1500);
    const p = await s.run();
    ok(await p.op.request("seat.stop", { seat: "dev" }));
    ok(await p.send("one"));
    const queued = () => p.store.messaging.queueOf("default", "dev", ["queued"]).length;
    const said = async () => (await p.reads())["undeclared_seats"] as Record<string, unknown>[];
    assert.deepEqual(await said(), []);
    const before = Date.now();
    s.write([]);
    assert.equal(code(await p.send("two")), "unknown_name");
    await until(() => p.store.declaredNames.get("default", "dev")?.gone_at != null);
    const [its] = await said();
    assert.deepEqual([its?.["line"], its?.["seat"], its?.["queued"]], ["default", "dev", 1]);
    const at = its?.["drops_at"] as number;
    assert.ok(at >= before + 1500 && at <= Date.now() + 1500, String(at - before));
    const orch = await p.open({
      credential: p.store.identities.issueCredential("seat", "default", "orch").credential,
    });
    assert.equal("undeclared_seats" in ok(await orch.request("local.status")), false);
    s.write([DEV]);
    await p.reads();
    await until(() => p.store.declaredNames.get("default", "dev")?.gone_at === null);
    assert.deepEqual([queued(), p.store.launcher.seat("default", "dev").paused], [1, true]);
    assert.deepEqual(await said(), []);
    s.write([]);
    await p.reads();
    await until(() => p.expired().length === 1);
    assert.ok(Date.now() >= before + 1500);
    assert.equal(queued(), 0);
    assert.deepEqual(await said(), []);
  });

  // Fails if a restart gives it the whole time again; if a clock put back keeps it for longer; or if
  // what batolin started for it is not stopped at its next idle, but only once the time is over.
  it("by hand: counted from when it was first seen gone; its instance not kept", async (t) => {
    const s = await serve(t, [DEV], AT_ONCE, 60_000);
    const p = await s.run();
    const a = await p.adapter();
    const next = a.conn.next((f) => f["event"] === "launch");
    ok(await p.send("one"));
    const { instance } = ok(
      await a.conn.request("adapter.started", {
        ...{
          launch: (await next)["launch"],
          session_id: "s1",
          pid: STAND_IN_PID,
          capabilities: CAPS,
        },
      }),
    );
    await a.observed(instance, "busy");
    const stop = a.conn.next((f) => f["event"] === "stop", IDLE_MS);
    s.write([]);
    await p.reads();
    await a.observed(instance, "idle");
    assert.equal((await stop)["instance"], instance);
    ok(await a.conn.request("adapter.exited", { line: "default", seat: "dev", instance }));
    await until(() => p.seat()?.instance?.ended !== null);
    assert.notEqual(p.seat(), null, "its name is kept");
    const { declaredNames } = p.store;
    const gone = declaredNames.get("default", "dev")?.gone_at as number;
    assert.ok(gone > 0);
    declaredNames.setGone("default", "dev", gone - 30_000);
    p.local.stop();
    const again = await s.run();
    const at = () => again.store.declaredNames.get("default", "dev")?.gone_at;
    assert.equal(at(), gone - 30_000, "not begun anew");
    again.store.declaredNames.setGone("default", "dev", Date.now() + 3_600_000);
    again.local.undeclared?.look();
    assert.ok((at() ?? 0) <= Date.now(), "a clock put back");
    again.store.declaredNames.setGone("default", "dev", Date.now() - 60_001);
    again.local.undeclared?.look();
    assert.equal(again.seat(), null);
  });

  // Fails if seat.remove does not take a name gone from the file already, writes the file for it, or
  // makes it wait; or if one it took out itself waits.
  it("seat.remove: at once, also for one gone by hand", async (t) => {
    const s = await serve(t, [DEV], AT_ONCE, 60_000);
    const p = await s.run();
    ok(await p.op.request("seat.stop", { seat: "dev" }));
    ok(await p.send("one"));
    const rm = (more: object) => p.op.request("seat.remove", { name: "dev", ...more });
    s.write([]);
    await p.reads();
    await until(() => p.store.declaredNames.get("default", "dev")?.gone_at != null);
    const text = readFileSync(s.file, "utf8");
    const look = ok(await rm({ check: true }));
    assert.deepEqual([look["changed"], look["queued"]], [false, 1]);
    assert.ok((look["drops_at"] as number) > Date.now());
    assert.equal(p.expired().length, 0);
    ok(await rm({ sha256: look["sha256"] }));
    await until(() => p.expired().length === 1);
    assert.equal(readFileSync(s.file, "utf8"), text);
    assert.equal(code(await rm({})), "not_found");
    s.write([DEV]);
    ok(await p.send("two"));
    const own = ok(await rm({ check: true }));
    assert.equal(own["drops_at"], null);
    ok(await rm({ sha256: own["sha256"] }));
    await until(() => p.expired().length === 2);
  });

  // Fails if what batolin started for it is idle already when it goes, and is stopped only once the
  // launcher looks by itself.
  it("its instance idle already: stopped at once", async (t) => {
    const s = await serve(t, [DEV], AT_ONCE, 60_000);
    const p = await s.run();
    const a = await p.adapter();
    const next = a.conn.next((f) => f["event"] === "launch");
    ok(await p.send("one"));
    const { instance } = ok(
      await a.conn.request("adapter.started", {
        ...{
          launch: (await next)["launch"],
          session_id: "s1",
          pid: STAND_IN_PID,
          capabilities: CAPS,
        },
      }),
    );
    await a.observed(instance, "idle");
    await until(() => p.local.states?.isIdle("default", "dev") === true, IDLE_MS);
    await new Promise((r) => setTimeout(r, 100));
    const stop = a.conn.next((f) => f["event"] === "stop", 3000);
    s.write([]);
    await p.reads();
    assert.equal((await stop)["instance"], instance);
  });

  // Fails if a session that comes to the seat while its name is kept gets none of its messages.
  it("by hand: a session that comes to it meanwhile has it", async (t) => {
    const s = await serve(t, [MANUAL], AT_ONCE, 60_000);
    const p = await s.run();
    ok(await p.send("one"));
    s.write([]);
    await p.reads();
    await until(() => p.store.declaredNames.get("default", "dev")?.gone_at != null);
    await new Promise((r) => setTimeout(r, 5));
    const a = await p.adapter();
    ok(
      await a.conn.request("adapter.claim", {
        ...{ line: "default", seat: "dev", session_id: "s1", pid: STAND_IN_PID },
        host_env: LISTED[0],
        capabilities: CAPS,
      }),
    );
    await until(() => p.store.declaredNames.all().length === 0);
    assert.equal(p.seat()?.registeredBy, "session");
    ok(await p.send("two"));
  });

  // Fails if a declaration taken out while no local process ran leaves the name behind; or if
  // anything goes while config.json is not valid.
  it("taken out while nothing ran; and nothing while config.json is invalid", async (t) => {
    const s = await serve(t, [DEV]);
    const first = await s.run();
    ok(await first.op.request("seat.stop", { seat: "dev" }));
    ok(await first.send("one"));
    writeFileSync(s.file, "{ not JSON", { mode: 0o600 });
    await first.reads();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(first.store.messaging.queueOf("default", "dev", ["queued"]).length, 1);
    first.local.stop();
    s.write([]);
    const again = await s.run();
    await until(() => again.expired().length === 1);
    assert.equal(code(await again.send("two")), "unknown_name");
  });
});
