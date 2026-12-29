import assert from "node:assert/strict";

import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import type { Launcher } from "../src/launcher/driver.ts";
import { Cleanup, EXPIRED_TYPE, type Retention } from "../src/local/cleanup.ts";
import { wakeSource } from "../src/local/delivery.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { CountedUsage, NO_USAGE_LIMITS } from "../src/local/usage.ts";
import type { Capabilities } from "../src/protocol/hello.ts";
import { assertNotRoot, testDeclaration, until, writeFileSync } from "./helpers.ts";
import { ok, world } from "./world.ts";

assertNotRoot();

// Cleanup (4.10 "队列里的消息有多久", 4.12): expiry of what did not finish within dedup_days,
// history limits on finished messages, dedup and run log retention; and the WakeSource the
// launcher asks for on_message seats (4.8).

const DAY = 24 * 60 * 60 * 1000;
// The day it is run on: the local process itself clears away by the real clock.
const NOW = Date.now();
const RETENTION: Retention = {
  dedup_days: 14,
  log_days: 14,
  history_messages: 200,
  history_days: 14,
};

const raw = (store: Store) => (store as unknown as { db: DatabaseSync }).db;
const age = (store: Store, id: unknown, days: number) =>
  raw(store)
    .prepare("UPDATE messages SET ts = ? WHERE id = ?")
    .run(new Date(NOW - days * DAY).toISOString(), id as string);
const stage = (store: Store, id: unknown, sql: string) =>
  raw(store)
    .prepare(`UPDATE deliveries SET ${sql} WHERE message_id = ?`)
    .run(id as string);

async function setup(t: Parameters<typeof world>[0], retention: Retention = RETENTION) {
  const w = await world(t);
  await w.seat("dev");
  const orch = await w.seat("orch");
  const messages = w.local.messages;
  assert.ok(messages);
  const cleanup = new Cleanup({
    store: w.store,
    messages,
    retention: () => retention,
    now: () => NOW,
  });
  const send = async (body = "x") =>
    ok(await orch.request("msg.publish", { subject: "seat.dev", body }))["id"] as string;
  return { w, cleanup, send };
}

describe("expiry (4.10)", () => {
  // Fails if a delivery unfinished past dedup_days survives, a finished or recent one goes, a
  // queued one's seat gets no expired notice, or another stage gets one.
  it("unfinished deliveries past dedup_days go; queued ones with a notice", async (t) => {
    const { w, cleanup, send } = await setup(t);
    const queued = await send("q");
    const unconfirmed = await send("u");
    const failed = await send("f");
    const awaiting = await send("a");
    const confirmed = await send("c");
    const recent = await send("r");
    for (const id of [queued, unconfirmed, failed, awaiting, confirmed]) age(w.store, id, 15);
    age(w.store, recent, 13);
    stage(w.store, unconfirmed, "stage = 'unconfirmed'");
    stage(w.store, failed, "stage = 'failed'");
    // Awaiting an ack is unfinished even with a turn seen.
    stage(w.store, awaiting, "stage = 'handed', awaits_ack = 1, turn_seen = 1");
    stage(w.store, confirmed, "stage = 'confirmed'");
    const r = cleanup.run();
    assert.equal(r.expired, 4);
    assert.equal(r.notices, 1);
    for (const id of [queued, unconfirmed, failed, awaiting]) {
      assert.equal(w.store.messaging.delivery(id, "dev"), null, id);
    }
    assert.equal(w.store.messaging.delivery(recent, "dev")?.stage, "queued");
    const notices = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .filter((d) => d.subject === "$sys.notice.dev")
      .map((d) => w.store.getMessage(d.messageId)?.body);
    assert.deepEqual(notices, [
      `message ${queued} expired before it was delivered and was dropped\n`,
    ]);
    const logged = w.store.events().filter((e) => e.type === EXPIRED_TYPE);
    assert.deepEqual(Object.fromEntries(logged.map((e) => [e.message_id, e.reason])), {
      [queued]: "queued",
      [unconfirmed]: "unconfirmed",
      [failed]: "failed",
      [awaiting]: "handed",
    });
    assert.ok(
      !w.store.events().some((e) => e.type === "failed"),
      "expiry is not a delivery failure",
    );
  });

  // Fails if a held delivery is not reported as hold, or its seat gets no notice (4.10: queued
  // and held alike).
  it("a held delivery expires as hold, with a notice", async (t) => {
    const { w, cleanup } = await setup(t);
    await w.seat("none", { push: [], take: [], confirms: false });
    const orch = await w.seat("orch2");
    const held = ok(await orch.request("msg.publish", { subject: "seat.none", body: "h" }))["id"];
    age(w.store, held, 15);
    const r = cleanup.run();
    assert.equal(r.notices, 1);
    const e = w.store.events().find((x) => x.type === EXPIRED_TYPE && x.message_id === held);
    assert.equal(e?.reason, "hold");
  });

  // Fails if an expiring system notice begets a notice about itself.
  it("an expiring notice gets no notice", async (t) => {
    const { w, cleanup, send } = await setup(t);
    const id = await send();
    age(w.store, id, 15);
    cleanup.run();
    const first = w.store.messaging
      .deliveriesIn("default", ["queued"])
      .filter((d) => d.sender === "system");
    assert.equal(first.length, 1);
    age(w.store, first[0]?.messageId, 15);
    const r = cleanup.run();
    assert.equal(r.expired, 1);
    assert.equal(r.notices, 0);
  });

  // Fails if dedup_days is not read from the retention setting.
  it("dedup_days decides the age", async (t) => {
    const { w, cleanup, send } = await setup(t, { ...RETENTION, dedup_days: 3 });
    const id = await send();
    age(w.store, id, 4);
    assert.equal(cleanup.run().expired, 1);
  });
});

describe("history (4.12)", () => {
  // Fails if finished messages beyond history_messages per subject or older than history_days
  // stay, unfinished ones go, or the count mixes subjects.
  it("finished messages only, by count per subject and by age", async (t) => {
    const { w, cleanup } = await setup(t, { ...RETENTION, history_messages: 3 });
    const store = w.store;
    const put = (id: string, subject: string, days: number, delivery: string | null) =>
      store.transaction(() => {
        store.acceptInTransaction(
          {
            id,
            line: "default",
            ts: new Date(NOW - days * DAY).toISOString(),
            subject,
            from: { kind: "system" },
            origin: "system",
            deliver: "now",
            reply_to: null,
            refs: [],
            sig: null,
            body: id,
          },
          delivery === null ? [] : [{ seat: "dev", sender: "seat:orch", bytes: 1, ceiling: "now" }],
        );
        if (delivery !== null) stage(store, id, delivery);
      });
    // Subject a: five finished messages, the oldest two beyond the count of 3.
    put("01K0000000000000000000000A", "t.a.x", 5, "stage = 'confirmed'");
    put("01K0000000000000000000000B", "t.a.x", 4, null);
    put("01K0000000000000000000000C", "t.a.x", 3, "stage = 'handed', turn_seen = 1");
    put("01K0000000000000000000000D", "t.a.x", 2, "stage = 'confirmed'");
    put("01K0000000000000000000000E", "t.a.x", 1, "stage = 'confirmed'");
    // An unfinished one beyond the count stays.
    put("01K0000000000000000000000F", "t.a.x", 6, "stage = 'queued'");
    // A handed delivery with no turn seen is not finished either.
    put("01K0000000000000000000000G", "t.a.x", 7, "stage = 'handed', turn_seen = 0");
    // Handed with a turn seen and no ack awaited is finished: past the count, it goes.
    put("01K0000000000000000000000J", "t.a.x", 4.5, "stage = 'handed', turn_seen = 1");
    // Subject b: one finished message, old.
    put("01K0000000000000000000000H", "t.b.x", 20, "stage = 'confirmed'");
    put("01K0000000000000000000000I", "t.b.x", 1, "stage = 'confirmed'");
    const r = cleanup.run();
    const left = (
      raw(store)
        .prepare("SELECT id FROM messages WHERE subject IN ('t.a.x', 't.b.x') ORDER BY id")
        .all() as { id: string }[]
    ).map((x) => x.id.slice(-1));
    assert.deepEqual(left, ["C", "D", "E", "F", "G", "I"]);
    assert.ok(r.messages >= 3);
    assert.equal(
      store.messaging.delivery("01K0000000000000000000000A", "dev"),
      null,
      "deliveries go too",
    );
  });
});

describe("what counts as finished (4.14)", () => {
  // Fails if a delivery stopped at failed counts as finished: it must stay out of the history
  // count and never be removed by it.
  it("stopped at failed is not finished", async (t) => {
    const { w, cleanup, send } = await setup(t, { ...RETENTION, history_messages: 0 });
    const id = await send();
    age(w.store, id, 5);
    stage(w.store, id, "stage = 'failed'");
    cleanup.run();
    assert.equal(w.store.messaging.delivery(id, "dev")?.stage, "failed");
    assert.notEqual(w.store.getMessage(id), null);
  });

  // Fails if an unconfirmed (or held) delivery read by its recipient does not finish, so the
  // history can remove it.
  it("an unconfirmed delivery read by the recipient is finished", async (t) => {
    const { w, cleanup, send } = await setup(t, { ...RETENTION, history_messages: 0 });
    const dev = await w.open({
      credential: w.store.identities.issueCredential("seat", "default", "dev").credential,
    });
    const id = await send();
    age(w.store, id, 5);
    stage(w.store, id, "stage = 'unconfirmed'");
    cleanup.run();
    assert.notEqual(w.store.getMessage(id), null, "unconfirmed: kept");
    ok(await dev.request("msg.get", { message_id: id }));
    cleanup.run();
    assert.equal(w.store.getMessage(id), null, "read: finished, and past the count");
  });
});

describe("retention of dedup records and the run log (4.15)", () => {
  // Fails if log_days or dedup_days from the retention setting are not applied.
  it("log_days and dedup_days", async (t) => {
    const w = await world(t);
    writeFileSync(
      join(w.sb.home, "config.json"),
      JSON.stringify({ version: 1, retention: { log_days: 2, dedup_days: 3 } }),
      { mode: 0o600 },
    );
    w.store.appendEvent({
      ts: new Date(Date.now() - 3 * DAY).toISOString(),
      type: "state",
      line: "default",
    });
    const r = w.local.cleanup?.run();
    assert.ok((r?.events ?? 0) >= 1);
    assert.equal(w.store.retention().dedupMs, 3 * DAY);
    assert.equal(w.store.retention().eventsMs, 2 * DAY);
  });

  // Fails if start() does not run a pass at once, the local process does not start it, or the
  // timer stays after stop.
  it("start runs a pass at once; the local process starts it", async (t) => {
    const { w, cleanup, send } = await setup(t);
    const id = await send();
    age(w.store, id, 15);
    cleanup.start();
    t.after(() => cleanup.stop());
    assert.equal(w.store.messaging.delivery(id, "dev"), null);
    const timer = () => (w.local.cleanup as unknown as { timer: unknown }).timer;
    assert.notEqual(timer(), null);
    w.local.cleanup?.stop();
    assert.equal(timer(), null);
  });

  // Fails if the dedup window ignores dedup_days.
  it("the dedup window follows dedup_days", async (t) => {
    const w = await world(t, { version: 1, sources: { gh: { publish: ["t.gh.>"] } } });
    writeFileSync(
      join(w.sb.home, "config.json"),
      JSON.stringify({ version: 1, retention: { dedup_days: 3 } }),
      { mode: 0o600 },
    );
    const gh = await w.source("gh");
    const first = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "k" }),
    );
    raw(w.store)
      .prepare("UPDATE dedup SET ts = ?")
      .run(new Date(Date.now() - 4 * DAY).toISOString());
    raw(w.store)
      .prepare("UPDATE seen_ids SET ts = ?")
      .run(new Date(Date.now() - 4 * DAY).toISOString());
    const again = ok(
      await gh.request("msg.publish", { subject: "t.gh.a.b", body: "x", dedup_key: "k" }),
    );
    assert.equal(again["duplicate"], false, "past a 3-day window");
    assert.notEqual(again["id"], first["id"]);
  });
});

describe("WakeSource (4.8 on_message)", () => {
  const ALL: Capabilities = { push: ["now", "turn"], take: ["passive"], confirms: false };

  // Fails if a seat with only passive or held messages counts as wakeable, a queued now/turn
  // one does not, a handed one still does, or the usage limits are ignored.
  it("a queued message that can wake the seat", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const orch = await w.seat("orch");
    const wake = wakeSource(w.store, { capabilities: () => ALL });
    assert.equal(wake.canWake("default", "dev"), false);
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "p", deliver: "passive" }));
    assert.equal(wake.canWake("default", "dev"), false);
    const now = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "n" }));
    assert.equal(wake.canWake("default", "dev"), true);
    stage(w.store, now["id"], "stage = 'handed'");
    assert.equal(wake.canWake("default", "dev"), false);
    const limited = wakeSource(w.store, {
      capabilities: () => ALL,
      usage: { ...NO_USAGE_LIMITS, limitedBy: () => "seat_hour" },
    });
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "t", deliver: "turn" }));
    // Not running is idle: also where the host's version cannot be handed it as `turn` (#1115).
    const older: Capabilities = { push: ["now"], take: ["passive"], confirms: false };
    const seen = wakeSource(w.store, { capabilities: () => older });
    assert.equal(seen.canWake("default", "dev"), true);
    assert.equal(wake.canWake("default", "dev"), true);
    assert.equal(limited.canWake("default", "dev"), false, "the usage limits apply");
  });

  // Fails if a seat is woken for a message its host cannot deliver by now or turn; or if, no adapter
  // of its host having ever said what it can (its program not here, say), it is said to wait for a
  // message with one there (#924). It is not started for that: only an adapter online starts it,
  // which has said so (launcher-plan.test.ts, `no_adapter`).
  it("the host's default capabilities decide", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const orch = await w.seat("orch");
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "n" }));
    const passiveOnly: Capabilities = { push: [], take: ["passive"], confirms: false };
    assert.equal(
      wakeSource(w.store, { capabilities: () => passiveOnly }).canWake("default", "dev"),
      false,
    );
    assert.equal(
      wakeSource(w.store, { capabilities: () => undefined }).canWake("default", "dev"),
      true,
    );
    await w.seat("quiet");
    ok(await orch.request("msg.publish", { subject: "seat.quiet", body: "p", deliver: "passive" }));
    assert.equal(
      wakeSource(w.store, { capabilities: () => undefined }).canWake("default", "quiet"),
      false,
      "by the message's own ceiling",
    );
  });

  // Fails if the launcher's WakeSource does not read the declared seat's host kind and that
  // host's declared defaults from the adapters' hellos, or uses other usage limits than
  // delivery (one source for both).
  it("the launcher's WakeSource: declared kind, recorded defaults, shared usage", async (t) => {
    const w = await world(t);
    const orch = await w.seat("orch");
    const sb = w.sb;
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({
        version: 1,
        seats: [
          {
            line: "default",
            name: "ondemand",
            kind: "claude-code",
            run: "on_message",
            start: { argv: ["claude"], cwd: sb.home },
          },
        ],
      }),
      { mode: 0o600 },
    );
    ok(await orch.request("msg.publish", { subject: "seat.ondemand", body: "n" }));
    const parts = localParts(sb.paths, w.store, () => {});
    t.after(() => parts.launcher.stop());
    const wake = (
      parts.launcher as unknown as { o: { wake: { canWake(l: string, s: string): boolean } } }
    ).o.wake;
    // No adapter has said hello yet: by the message, and then what is missing is the adapter.
    assert.equal(wake.canWake("default", "ondemand"), true);
    parts.declarations.record(testDeclaration("claude-code", { default_capabilities: ALL }));
    assert.equal(wake.canWake("default", "ondemand"), true);
    parts.declarations.record(
      testDeclaration("claude-code", {
        default_capabilities: { push: [], take: ["passive"], confirms: false },
      }),
    );
    assert.equal(wake.canWake("default", "ondemand"), false);
    // One usage source: what delivery is handed is what the launcher charges.
    assert.ok(parts.usage instanceof CountedUsage, "the limits are counted");
    assert.equal(
      (parts.launcher as unknown as { o: { usage: unknown } }).o.usage,
      parts.usage,
      "the one usage source the parts hand out",
    );
  });

  // Fails if an adapter's hello does not reach the declarations the WakeSource reads.
  it("an adapter's hello records its declaration", async (t) => {
    const w = await world(t);
    await w.open({
      client: { kind: "adapter" },
      adapter: testDeclaration("h", { default_capabilities: ALL }),
    });
    assert.deepEqual(w.local.declarations.defaultCapabilities("h"), ALL);
  });

  // Fails if a new delivery does not poke the launcher (an on_message seat may start for it).
  it("new deliveries poke the launcher", async (t) => {
    let pokes = 0;
    const nothing = () => {};
    const launcher = {
      ...{ start: nothing, stop: nothing, useSeatAccess: nothing },
      poke: () => pokes++,
    } as unknown as Launcher;
    const w = await world(t, { version: 1 }, { launcher });
    await w.seat("dev");
    const orch = await w.seat("orch");
    const before = pokes;
    ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }));
    await until(() => pokes > before, 3000);
  });
});

describe("cleanup in the local process", () => {
  // Fails if the dedup window waits for a cleanup run to follow config.json.
  it("the dedup window follows config.json at once", async (t) => {
    const w = await world(t);
    assert.equal(w.store.retention().dedupMs, 14 * DAY);
    writeFileSync(
      join(w.sb.home, "config.json"),
      JSON.stringify({ version: 1, retention: { dedup_days: 2, log_days: 5 } }),
      { mode: 0o600 },
    );
    assert.equal(w.store.retention().dedupMs, 2 * DAY);
    assert.equal(w.store.retention().eventsMs, 5 * DAY);
  });

  // Fails if config.json's retention does not reach the local process's cleanup.
  it("config.json's retention reaches the cleanup", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const orch = await w.seat("orch");
    writeFileSync(
      join(w.sb.home, "config.json"),
      JSON.stringify({ version: 1, retention: { dedup_days: 3 } }),
      { mode: 0o600 },
    );
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }))["id"];
    raw(w.store)
      .prepare("UPDATE messages SET ts = ? WHERE id = ?")
      .run(new Date(Date.now() - 4 * DAY).toISOString(), id as string);
    w.local.cleanup?.run();
    assert.equal(w.store.messaging.delivery(id as string, "dev"), null);
  });

  // Fails if a failing cleanup says nothing.
  it("a failing pass is logged", async (t) => {
    const { w } = await setup(t);
    const lines: string[] = [];
    const messages = w.local.messages;
    assert.ok(messages);
    const broken = new Cleanup({
      store: w.store,
      messages,
      log: (l) => lines.push(l),
      now: () => NOW,
    });
    (w.store.messaging as unknown as { unfinishedBefore: () => never }).unfinishedBefore = () => {
      throw new Error("disk on fire");
    };
    broken.start();
    broken.stop();
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? "", /^cleanup failed: .*disk on fire/);
  });

  // Fails if LocalProcess.stop() leaves the cleanup timer running.
  it("the local process stops its cleanup", async (t) => {
    const w = await world(t);
    const timer = () => (w.local.cleanup as unknown as { timer: unknown }).timer;
    assert.notEqual(timer(), null);
    w.local.stop();
    assert.equal(timer(), null);
  });

  // Fails if a delivery in a take reply not yet written is expired (the session gets it
  // while its row is gone and its seat told it expired).
  it("a delivery being handed over does not expire", async (t) => {
    const w = await world(t);
    await w.seat("dev");
    const orch = await w.seat("orch");
    const id = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "x" }))[
      "id"
    ] as string;
    raw(w.store)
      .prepare("UPDATE messages SET ts = ? WHERE id = ?")
      .run(new Date(Date.now() - 15 * DAY).toISOString(), id);
    const reserved = (w.local.delivery as unknown as { reserved: Set<string> }).reserved;
    reserved.add(`${id}\u0000dev`);
    w.local.cleanup?.run();
    assert.equal(w.store.messaging.delivery(id, "dev")?.stage, "queued");
    reserved.clear();
    w.local.cleanup?.run();
    assert.equal(w.store.messaging.delivery(id, "dev"), null);
  });

  // Fails if expiry tells the delivery side once per notice instead of once per line.
  it("expiry tells each line once", async (t) => {
    const { w, cleanup, send } = await setup(t);
    await w.seat("ops");
    const orch = await w.seat("orch2");
    const toOps = async () =>
      ok(await orch.request("msg.publish", { subject: "seat.ops", body: "x" }))["id"] as string;
    // Two seats on the same line, several notices each.
    const ids = [await send(), await send(), await toOps(), await toOps()];
    for (const id of ids) age(w.store, id, 15);
    const messages = w.local.messages;
    assert.ok(messages);
    const calls: string[][] = [];
    const before = messages.onQueued;
    messages.onQueued = (line, seats) => calls.push([line, ...seats]);
    t.after(() => {
      messages.onQueued = before;
    });
    assert.equal(cleanup.run().notices, 4);
    assert.equal(calls.length, 1, "one call for the line, not one per seat or per notice");
    assert.deepEqual(calls[0]?.slice(1).sort(), ["dev", "ops"]);
  });

  // Fails if unfinished messages take places in a subject's history count.
  it("the history count is of finished messages only", async (t) => {
    const { w, cleanup } = await setup(t, { ...RETENTION, history_messages: 3 });
    const store = w.store;
    let n = 0;
    const put = (days: number, delivery: string) => {
      const id = `01K${String(n++).padStart(23, "0")}`;
      store.transaction(() => {
        store.acceptInTransaction(
          {
            id,
            line: "default",
            ts: new Date(NOW - days * DAY).toISOString(),
            subject: "t.busy.x",
            from: { kind: "system" },
            origin: "system",
            deliver: "now",
            reply_to: null,
            refs: [],
            sig: null,
            body: id,
          },
          [{ seat: "dev", sender: "seat:orch", bytes: 1, ceiling: "now" }],
        );
        stage(store, id, delivery);
      });
      return id;
    };
    const finished = [
      put(5, "stage = 'confirmed'"),
      put(4, "stage = 'confirmed'"),
      put(3, "stage = 'confirmed'"),
      put(2, "stage = 'confirmed'"),
    ];
    for (let k = 0; k < 10; k++) put(1, "stage = 'queued'");
    cleanup.run();
    const left = (
      raw(store).prepare("SELECT id FROM messages WHERE subject = 't.busy.x'").all() as {
        id: string;
      }[]
    ).map((x) => x.id);
    assert.equal(left.length, 13, "ten unfinished and the three newest finished");
    assert.ok(!left.includes(finished[0] as string));
    for (const id of finished.slice(1)) assert.ok(left.includes(id));
  });

  // Fails if an ack batch holding one delivery that expired meanwhile refuses the rest.
  it("an ack with one expired delivery confirms the rest", async (t) => {
    const w = await world(t);
    const dev = await w.seat("dev", { push: [], take: ["turn"], confirms: true });
    const orch = await w.seat("orch");
    const a = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "a" }))[
      "id"
    ] as string;
    const b = ok(await orch.request("msg.publish", { subject: "seat.dev", body: "b" }))[
      "id"
    ] as string;
    ok(await dev.request("inbox.take", { at: "turn_start" }));
    await until(() => w.store.messaging.delivery(b, "dev")?.stage === "handed", 3000);
    raw(w.store)
      .prepare("UPDATE messages SET ts = ? WHERE id = ?")
      .run(new Date(Date.now() - 15 * DAY).toISOString(), a);
    w.local.cleanup?.run();
    assert.equal(w.store.messaging.delivery(a, "dev"), null, "expired while awaiting its ack");
    assert.deepEqual(ok(await dev.request("inbox.ack", { ids: [a, b], stage: "confirmed" })), {
      unknown: [a],
    });
    assert.equal(w.store.messaging.delivery(b, "dev")?.stage, "confirmed");
  });
});
