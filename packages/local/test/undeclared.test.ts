import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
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

async function serve(t: TestContext, seats: unknown[], gather = AT_ONCE) {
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
        ...{ launch: l.launch, session_id: "s1", pid: 4242 },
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
        ...{ line: "default", seat: "dev", session_id: "s1", pid: 4242 },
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
        ...{ line: "default", seat: "dev", session_id: "s1", pid: 4242 },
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
        ...{ launch: (await next)["launch"], session_id: "s1", pid: 4242, capabilities: CAPS },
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
      const session = { host: "claude-code", sessionId: "s1", hostPid: 4242, hostStart: null };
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
