import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { CloudInbox, MAX_FAILURES, MAX_WAITING, RETRY_FIRST_MS } from "../src/cloud/inbox.ts";
import type { StoredMessage } from "../src/local/store/store.ts";
import { until } from "./helpers.ts";
import { world } from "./world.ts";

// What the relay sends down (5.10 "中继队列" 下行, 5.3 as of !242): taken in order, judged per
// seat, deduplicated by (id, seat) across replays and realigned queues, refusals told to the
// relay before the cursor moves, the cursor made durable with what it covers, then msg.ack.

const ME = "A".repeat(43);
const DAY = 24 * 60 * 60 * 1000;
let n = 0;

function envelope(over: Partial<StoredMessage> = {}): StoredMessage {
  n++;
  return {
    id: `01JG${String(n).padStart(22, "0")}`,
    line: "default",
    ts: new Date().toISOString(),
    subject: "t.a.b",
    from: { kind: "seat", name: "far", instance: "1.9" },
    origin: "session",
    deliver: "turn",
    reply_to: null,
    refs: [],
    body: "hi",
    sig: null,
    ...over,
  };
}

/** Timers that fire only when advanced. */
function manual() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      setTimeout(fn: () => void, ms: number) {
        const id = next++;
        due.set(id, { at: now + ms, fn });
        return id;
      },
      clearTimeout(h: unknown) {
        due.delete(h as number);
      },
    },
    advance(ms: number) {
      now += ms;
      for (const [id, d] of [...due.entries()].sort((a, b) => a[1].at - b[1].at)) {
        if (d.at > now) continue;
        due.delete(id);
        d.fn();
      }
    },
    pending: () => due.size,
  };
}

async function rig(
  t: TestContext,
  rules: Record<string, unknown> = { version: 1 },
  answer: (op: string, p: Record<string, unknown>) => Record<string, unknown> | Error = () => ({
    id: "1",
    ok: true,
  }),
  /** The lines on the cloud this device is leaving (0035). */
  leaving: Set<string> = new Set(),
) {
  const w = await world(t, rules);
  w.store.cloudLines.claim("https://batolin.example.com", ME);
  w.store.cloudLines.setJoined(["default"]);
  w.store.cloudLines.put({
    line: "default",
    version: 1,
    retention_days: 14,
    rulesText: JSON.stringify(rules),
    rulesProblem: null,
    names: [],
    subscriptions: [],
  });
  await w.seat("dev");
  await w.seat("dev2");
  const held = new Set(["dev", "dev2"]);
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  const ensured: unknown[] = [];
  let pullable = true;
  let reconnects = 0;
  const reconnectDelays: number[] = [];
  const timers = manual();
  const inbox = new CloudInbox({
    lines: w.store.cloudLines,
    leaving: (line) => leaving.has(line),
    deviceId: () => ME,
    request: async (op, params) => {
      sent.push({ op, params });
      const a = answer(op, params);
      if (a instanceof Error) throw a;
      return a;
    },
    ensureVersion: async (line, version) => {
      ensured.push(version);
      // As CloudSync's: no cache row for the line (left), never there.
      return pullable && w.store.cloudLines.get(line) !== null;
    },
    holds: (_line, seat) => held.has(seat),
    transaction: (fn) => w.store.transaction(fn),
    reconnect: (afterMs) => {
      reconnects++;
      reconnectDelays.push(afterMs);
    },
    log: () => {},
    timers: timers.timers,
  });
  inbox.messages = w.local.messages;
  const deliver = (
    m: StoredMessage,
    to: string[],
    seq: number,
    over: Record<string, unknown> = {},
  ) =>
    inbox.event({
      event: "msg.deliver",
      queue: { id: "q1", seq },
      line_version: 1,
      accepted_at: new Date().toISOString(),
      to,
      envelope: m,
      ...over,
    });
  const acks = () =>
    sent.filter((s) => s.op === "msg.ack").map((s) => (s.params["queue"] as { seq: number }).seq);
  const queued = (seat: string) =>
    w.store.messaging.queueOf("default", seat, ["queued"]).map((d) => d.messageId);
  return {
    w,
    inbox,
    sent,
    ensured,
    held,
    deliver,
    acks,
    queued,
    timers,
    reconnects: () => reconnects,
    reconnectDelays,
    setPullable: (v: boolean) => {
      pullable = v;
    },
  };
}

/** Advances the manual retry timer until `expected` reconnects have fired. */
async function exhaustRetries(r: Awaited<ReturnType<typeof rig>>, expected: number) {
  for (let i = 0; i < MAX_FAILURES; i++) {
    await until(() => r.timers.pending() > 0 || r.reconnects() === expected);
    if (r.reconnects() === expected) break;
    r.timers.advance(60_000);
  }
  await until(() => r.reconnects() === expected);
}

describe("msg.deliver of a line being left (0035)", () => {
  // Fails if a message of a line on the cloud this device is leaving is delivered (here into the
  // line of that name on this device, which is not the cloud's), or refused but not as
  // not_joined; or one of a line merely not taken part in is anything but not_allowed.
  it("refused as not_joined, never into the local line of that name", async (t) => {
    const leaving = new Set<string>();
    const r = await rig(t, { version: 1 }, undefined, leaving);
    r.w.store.cloudLines.setJoined([]);
    leaving.add("default");
    const m = envelope();
    r.deliver(m, ["dev"], 1);
    await until(() => r.acks().length === 1);
    const rejects = () =>
      r.sent
        .filter((s) => s.op === "msg.reject")
        .map((s) => [s.params["seat"], s.params["reason"]]);
    assert.deepEqual(rejects(), [["dev", "not_joined"]]);
    assert.deepEqual(r.queued("dev"), [], "not delivered to the local line's dev");
    leaving.delete("default");
    r.deliver(envelope(), ["dev"], 2);
    await until(() => r.acks().length === 2);
    assert.deepEqual(rejects().at(-1), ["dev", "not_allowed"]);
  });
});

describe("msg.deliver", () => {
  // Fails if a delivery is not made to its seat, the cursor not moved with it, or not
  // acknowledged; or the line not pulled first when its version is not the cached one.
  it("delivered, the cursor moved, acknowledged; another version pulled first", async (t) => {
    const r = await rig(t);
    const m = envelope({ subject: "seat.dev", urgent: true, mark: "question" });
    r.deliver(m, ["dev"], 1, { line_version: 2 });
    await until(() => r.acks().length === 1);
    assert.equal(r.w.store.getMessage(m.id)?.urgent, true, "as it was sent (4.6)");
    assert.equal(r.w.store.getMessage(m.id)?.mark, "question");
    assert.deepEqual(r.queued("dev"), [m.id]);
    assert.deepEqual(r.w.store.cloudLines.cursor(ME), { id: "q1", seq: 1 });
    assert.deepEqual(r.acks(), [1]);
    assert.deepEqual(r.ensured, [2]);
  });

  // Fails if the device drops, on the way in, what a person quoted and sent along (0059).
  it("a person's quotes and files are handed on, and whom else it was written to", async (t) => {
    const r = await rig(t);
    const given: StoredMessage[] = [];
    r.inbox.messages = {
      receiveRelayed: (m: StoredMessage) => {
        given.push(m);
        return [];
      },
    } as unknown as typeof r.inbox.messages;
    const parts = [{ kind: "file" as const, name: "a", text: "x" }];
    const m = envelope({
      subject: "seat.dev",
      from: { kind: "person", user: "corp:alice" },
      origin: "person",
      parts,
      also_to: ["dev2"],
    });
    r.deliver(m, ["dev"], 1);
    await until(() => r.acks().length === 1);
    assert.deepEqual(
      given.map((g) => [g.id, g.parts, g.also_to]),
      [[m.id, parts, ["dev2"]]],
    );
  });

  // Fails if an item sent again (the same queue, at or before the cursor) is delivered again
  // instead of only acknowledged, or one replayed in a realigned queue (a new id) is delivered
  // again (the records cover the retention).
  it("sent again, or replayed in a new queue: not delivered twice", async (t) => {
    const r = await rig(t);
    const m = envelope();
    r.deliver(m, ["dev"], 1);
    await until(() => r.acks().length === 1);
    r.deliver(m, ["dev"], 1);
    await until(() => r.acks().length === 2);
    r.deliver(m, ["dev"], 1, { queue: { id: "q2", seq: 1 } });
    await until(() => r.acks().length === 3);
    assert.equal(r.queued("dev").length, 1);
    assert.deepEqual(r.w.store.cloudLines.cursor(ME), { id: "q2", seq: 1 });
  });

  // Fails if a seat this device delivered to already (a Thread to the subscribers here while
  // offline, 4a) gets it again; or another seat here the relay adds (one this device's own
  // message reaches) is left out because the message is known.
  it("delivered here before: not again; another seat here: delivered", async (t) => {
    const r = await rig(t);
    const m = envelope({ from: { kind: "seat", name: "dev", instance: "1.1" } });
    // Sent from here while offline: delivered to dev2 here, recorded.
    r.w.store.accept(m, [], [], () =>
      r.w.store.cloudLines.markDelivered(m.id, "dev2", "default", Date.now()),
    );
    r.deliver(m, ["dev2"], 1);
    await until(() => r.acks().length === 1);
    assert.deepEqual(r.queued("dev2"), []);
    const n2 = envelope({ from: { kind: "seat", name: "dev", instance: "1.1" } });
    r.w.store.accept(n2);
    r.deliver(n2, ["dev2"], 2);
    await until(() => r.acks().length === 2);
    assert.deepEqual(r.queued("dev2"), [n2.id], "the message known, this seat never had it");
  });

  // Fails if a refused seat is not told to the relay (msg.reject with the reason) before the
  // cursor moves, or a refusal sent again is not told again; or a seat taken alongside one
  // refused is not delivered.
  it("refused: msg.reject first, then the cursor; again: rejected again", async (t) => {
    const r = await rig(t);
    r.held.delete("dev2");
    const m = envelope();
    r.deliver(m, ["dev", "dev2"], 1);
    await until(() => r.acks().length === 1);
    const rejects = () =>
      r.sent
        .filter((s) => s.op === "msg.reject")
        .map((s) => [s.params["seat"], s.params["reason"]]);
    assert.deepEqual(rejects(), [["dev2", "not_allowed"]]);
    assert.deepEqual(r.queued("dev"), [m.id]);
    const order = r.sent.map((s) => s.op);
    assert.ok(order.indexOf("msg.reject") < order.indexOf("msg.ack"));
    r.deliver(m, ["dev2"], 2);
    await until(() => r.acks().length === 2);
    assert.deepEqual(rejects(), [
      ["dev2", "not_allowed"],
      ["dev2", "not_allowed"],
    ]);
  });

  // Fails if a msg.reject the relay does not answer moves the cursor or is acknowledged.
  it("msg.reject unanswered: the cursor stays, nothing acknowledged", async (t) => {
    const r = await rig(t, { version: 1 }, (op) =>
      op === "msg.reject"
        ? { id: "1", ok: false, error: { code: "limit_reached" } }
        : { id: "1", ok: true },
    );
    r.held.delete("dev");
    r.deliver(envelope(), ["dev"], 1);
    await until(() => r.sent.some((s) => s.op === "msg.reject") && r.timers.pending() === 1);
    assert.deepEqual(r.acks(), []);
    assert.equal(r.w.store.cloudLines.cursor(ME), null);
  });

  // Fails if the receiving checks (5.3 as of !242, 4.6, 4.10) do not refuse with their reason:
  // the sender not allowed the subject (not_allowed), accepted longer ago than the window
  // (expired), the queue full (queue_full).
  it("the sender not allowed, too old, the queue full: refused with the reason", async (t) => {
    const r = await rig(t, {
      version: 1,
      seats: [{ match: ["far"], publish: { deny: ["t.no.>"] } }],
      limits: { queue_messages: 1 },
    });
    r.deliver(envelope({ subject: "t.no.x" }), ["dev"], 1);
    r.deliver(envelope(), ["dev"], 2, {
      accepted_at: new Date(Date.now() - 20 * DAY).toISOString(),
    });
    r.deliver(envelope(), ["dev"], 3);
    r.deliver(envelope(), ["dev"], 4);
    await until(() => r.acks().length === 4);
    assert.deepEqual(
      r.sent.filter((s) => s.op === "msg.reject").map((s) => s.params["reason"]),
      ["not_allowed", "expired", "queue_full"],
    );
  });
});

describe("deliveries known by (id, seat)", () => {
  // Fails if a delivery made before the records were kept (a version without them) is made
  // again; or a delivery whose row was since cleaned up is made again when the relay replays it
  // (the record outlives the delivery, for the retention).
  it("known from the deliveries, or from the record once they are gone", async (t) => {
    const r = await rig(t);
    const old = envelope();
    r.w.store.accept(old, [{ seat: "dev", sender: "seat:far", bytes: 2, ceiling: "turn" }]);
    r.deliver(old, ["dev"], 1);
    await until(() => r.acks().length === 1);
    assert.equal(r.queued("dev").filter((id) => id === old.id).length, 1, "not twice");
    const m = envelope();
    r.deliver(m, ["dev"], 2);
    await until(() => r.acks().length === 2);
    r.w.store.messaging.dropDeliveries([{ messageId: m.id, seat: "dev" }]);
    r.deliver(m, ["dev"], 1, { queue: { id: "q2", seq: 1 } });
    await until(() => r.acks().length === 3);
    assert.deepEqual(
      r.queued("dev").filter((id) => id === m.id),
      [],
      "the record says it was delivered",
    );
  });
});

describe("the records' window", () => {
  // Fails if a Thread delivered here while offline, taken by the relay days later and replayed
  // after the record's first window, is delivered again: the record must be kept from when the
  // relay may still send it (its take, each time it is seen again).
  it("kept from the relay's take; seen again: kept on", async (t) => {
    const r = await rig(t);
    const lines = r.w.store.cloudLines;
    const now = Date.now();
    const m = envelope();
    lines.markDelivered(m.id, "dev", "default", now - 15 * DAY);
    lines.touchDelivered(m.id, null, now - 5 * DAY);
    lines.pruneDelivered(now, DAY);
    assert.notEqual(lines.delivered(m.id, "dev"), null, "taken 5 days ago: kept");
    r.deliver(m, ["dev"], 1, { accepted_at: new Date(now - 5 * DAY).toISOString() });
    await until(() => r.acks().length === 1);
    assert.deepEqual(r.queued("dev"), [], "not again");
    // Seen again: kept from then.
    lines.pruneDelivered(now + 12 * DAY, DAY);
    assert.notEqual(lines.delivered(m.id, "dev"), null);
  });

  // Fails if the records of deliveries are pruned before the longer of the dedup window and
  // the line's retention (a replay within it would be delivered again), or kept after it; or
  // the receiving check of age uses another window than the pruning.
  it("kept for the longer of the dedup window and the retention, as the age check", async (t) => {
    const r = await rig(t);
    const lines = r.w.store.cloudLines;
    const now = Date.now();
    lines.markDelivered("01JGKEEP0000000000000000AA", "dev", "default", now - 13 * DAY);
    lines.markDelivered("01JGGONE0000000000000000AA", "dev", "default", now - 15 * DAY);
    lines.pruneDelivered(now, DAY);
    assert.notEqual(lines.delivered("01JGKEEP0000000000000000AA", "dev"), null);
    assert.equal(lines.delivered("01JGGONE0000000000000000AA", "dev"), null);
    assert.equal(lines.deliveredWindow("default", DAY), 14 * DAY);
    assert.equal(lines.deliveredWindow("default", 30 * DAY), 30 * DAY);
    // The age check refuses past the same window (15 days: expired; 13: delivered).
    r.deliver(envelope(), ["dev"], 1, { accepted_at: new Date(now - 13 * DAY).toISOString() });
    r.deliver(envelope(), ["dev"], 2, { accepted_at: new Date(now - 15 * DAY).toISOString() });
    await until(() => r.acks().length === 2);
    assert.deepEqual(
      r.sent.filter((x) => x.op === "msg.reject").map((x) => x.params["reason"]),
      ["expired"],
    );
  });
});

describe("an item not taken stays first (5.10: contiguous)", () => {
  // Fails if an item whose msg.reject the relay does not take is passed over (the next item
  // acknowledged, the cursor past it), or not tried again (rejected again) before the next;
  // or, failing on and on, the connection is not made again.
  it("tried again before the next; the cursor never passes it; then a new connection", async (t) => {
    let refuse = true;
    const r = await rig(t, { version: 1 }, (op) =>
      op === "msg.reject" && refuse
        ? { id: "1", ok: false, error: { code: "limit_reached" } }
        : { id: "1", ok: true },
    );
    r.held.delete("dev");
    const first = envelope();
    const second = envelope();
    r.deliver(first, ["dev"], 1);
    r.deliver(second, ["dev2"], 2);
    await until(() => r.sent.some((s) => s.op === "msg.reject") && r.timers.pending() === 1);
    assert.deepEqual(r.acks(), [], "not the second before the first");
    assert.equal(r.w.store.cloudLines.cursor(ME), null);
    refuse = false;
    r.timers.advance(RETRY_FIRST_MS);
    await until(() => r.acks().length === 2);
    assert.deepEqual(r.acks(), [1, 2]);
    assert.equal(r.sent.filter((x) => x.op === "msg.reject").length, 2, "rejected again");
    assert.deepEqual(r.queued("dev2"), [second.id]);
    // Failing on and on: the connection made again.
    refuse = true;
    r.deliver(envelope(), ["dev"], 3);
    await exhaustRetries(r, 1);
    assert.deepEqual(r.w.store.cloudLines.cursor(ME), { id: "q1", seq: 2 });
  });

  // Fails if a delivery is judged by a cache the pull could not bring to its line_version (a
  // seat just registered, rules just widened would be refused for good), instead of waiting.
  it("its line not pulled to the version: waits, then judged by the new one", async (t) => {
    const r = await rig(t);
    r.setPullable(false);
    const m = envelope();
    r.deliver(m, ["dev"], 1, { line_version: 9 });
    await until(() => r.timers.pending() === 1);
    assert.deepEqual(r.acks(), []);
    assert.deepEqual(
      r.sent.filter((x) => x.op === "msg.reject"),
      [],
    );
    r.setPullable(true);
    r.timers.advance(RETRY_FIRST_MS);
    await until(() => r.acks().length === 1);
    assert.deepEqual(r.queued("dev"), [m.id]);
  });

  // Fails if more items than MAX_WAITING are kept by dropping one (the cursor would pass it)
  // instead of making the connection again.
  it("too many waiting: a new connection, none dropped alone", async (t) => {
    const r = await rig(t);
    const messages = r.inbox.messages;
    r.inbox.messages = null;
    for (let i = 0; i <= MAX_WAITING; i++) r.deliver(envelope(), ["dev"], i + 1);
    assert.equal(r.reconnects(), 1);
    r.inbox.messages = messages;
    await new Promise((res) => setTimeout(res, 30));
    assert.deepEqual(r.acks(), [], "what waited went with the connection");
  });
});

describe("refusals and failures that keep coming", () => {
  // Fails if a seat whose refusal the relay already has (the sender told) is judged afresh
  // when the item is tried again (another seat's reject having failed): it could then be
  // delivered after all, the sender told wrongly.
  it("a refusal the relay has is kept: refused again, never delivered", async (t) => {
    let refuseDev2 = true;
    const r = await rig(t, { version: 1 }, (op, p) =>
      op === "msg.reject" && p["seat"] === "dev2" && refuseDev2
        ? { id: "1", ok: false, error: { code: "limit_reached" } }
        : { id: "1", ok: true },
    );
    r.held.delete("dev");
    r.held.delete("dev2");
    const m = envelope();
    r.deliver(m, ["dev", "dev2"], 1);
    await until(
      () => r.sent.filter((x) => x.op === "msg.reject").length === 2 && r.timers.pending() === 1,
    );
    // dev is held here now: still refused, as the relay was told.
    r.held.add("dev");
    refuseDev2 = false;
    r.timers.advance(RETRY_FIRST_MS);
    await until(() => r.acks().length === 1);
    assert.deepEqual(
      r.sent
        .filter((x) => x.op === "msg.reject")
        .map((x) => [x.params["seat"], x.params["reason"]]),
      [
        ["dev", "not_allowed"],
        ["dev2", "not_allowed"],
        ["dev", "not_allowed"],
        ["dev2", "not_allowed"],
      ],
    );
    assert.deepEqual(r.queued("dev"), [], "not delivered after all");
  });

  // Fails if an item that always fails makes the connection again at once each time (a loop):
  // each time in a row, it is made again later.
  it("an item that always fails: the connection made again later each time", async (t) => {
    const r = await rig(t, { version: 1 }, (op) =>
      op === "msg.reject"
        ? { id: "1", ok: false, error: { code: "bad_request" } }
        : { id: "1", ok: true },
    );
    r.held.delete("dev");
    const m = envelope();
    for (let round = 0; round < 3; round++) {
      // The relay replays it on each new connection.
      r.inbox.hello();
      r.deliver(m, ["dev"], 1, { queue: { id: `q${round}`, seq: 1 } });
      await exhaustRetries(r, round + 1);
    }
    assert.deepEqual(r.reconnectDelays, [5_000, 10_000, 20_000]);
    // An item taken resets it: the next failing one waits from the first again.
    r.inbox.hello();
    r.deliver(envelope(), ["dev2"], 1, { queue: { id: "q9", seq: 1 } });
    await until(() => r.acks().length === 1);
    r.deliver(m, ["dev"], 2, { queue: { id: "q9", seq: 2 } });
    await exhaustRetries(r, 4);
    assert.equal(r.reconnectDelays[3], 5_000);
  });

  // Fails if a refusal after an item's report does not wake the sender (relayReport's notices
  // are written in the inbox's transaction; the wake comes after its commit).
  it("a report wakes the sender's seat", async (t) => {
    const r = await rig(t);
    const m = envelope({ from: { kind: "seat", name: "dev", instance: "1.1" } });
    r.w.store.accept(m);
    const woken: string[] = [];
    const messages = r.w.local.messages as NonNullable<typeof r.w.local.messages>;
    const before = messages.onQueued;
    messages.onQueued = (line, seats) => {
      woken.push(...seats);
      before(line, seats);
    };
    r.inbox.event({
      event: "msg.expired",
      queue: { id: "q1", seq: 1 },
      message_id: m.id,
      seats: ["far"],
    });
    await until(() => r.acks().length === 1);
    assert.deepEqual(woken, ["dev"]);
  });
});

describe("what the relay should not have sent (a guardrail, 5.10)", () => {
  // Fails if an item whose id the relay would not take for a msg.reject (not a ULID), or whose
  // seats are not names, is refused (never answered, holding up the rest) instead of passed.
  it("no id or seat to refuse by: passed over, the next taken", async (t) => {
    const r = await rig(t);
    r.deliver({ ...envelope(), id: "not-a-ulid" }, ["dev"], 1);
    r.deliver({ ...envelope(), origin: "system" }, ["Not A Name"], 2);
    const m = envelope();
    r.deliver(m, ["dev"], 3);
    await until(() => r.acks().length === 3);
    assert.deepEqual(
      r.sent.filter((x) => x.op === "msg.reject"),
      [],
    );
    assert.deepEqual(r.queued("dev"), [m.id]);
  });

  // Fails if a malformed envelope (a system origin, origin not matching from, an unknown
  // deliver, a bad id or instance or name, an oversize key) is stored instead of refused, or a
  // message for a line not taken part in is acknowledged quietly.
  it("malformed, or for a line not taken part in: refused, never stored", async (t) => {
    const r = await rig(t);
    const bad: Partial<StoredMessage>[] = [
      { origin: "system" },
      { origin: "external" },
      { deliver: "bogus" },
      { from: { kind: "seat", name: "../../etc", instance: "1.1" } },
      { from: { kind: "seat", name: "far", instance: "zz" } },
      { dedup_key: "k".repeat(300), from: { kind: "source", name: "gh" }, origin: "external" },
      { subject: "$sys.seat.dev" },
    ];
    let seq = 0;
    for (const over of bad) r.deliver(envelope(over), ["dev"], ++seq);
    const notJoined = envelope({ line: "elsewhere" });
    r.deliver(notJoined, ["dev"], ++seq);
    await until(() => r.acks().length === seq);
    const reasons = r.sent.filter((x) => x.op === "msg.reject").map((x) => x.params["reason"]);
    assert.deepEqual(reasons, [...bad.map(() => "bad_request"), "not_allowed"]);
    assert.deepEqual(r.queued("dev"), []);
  });

  // Fails if a seat may receive what its rules deny it, or another seat's inbox or notices,
  // or a seat held here but with no identity here gets it (5.3 as of !242).
  it("not the seat's to receive, or no such seat here: not_allowed", async (t) => {
    const r = await rig(t, {
      version: 1,
      seats: [{ match: ["dev"], subscribe: { deny: ["t.no.>"] } }],
    });
    r.held.add("ghost");
    r.deliver(envelope({ subject: "t.no.x" }), ["dev"], 1);
    r.deliver(envelope({ subject: "seat.dev2" }), ["dev"], 2);
    r.deliver(envelope({ subject: "$sys.notice.dev2" }), ["dev"], 3);
    r.deliver(envelope({ subject: "t.a.b" }), ["ghost"], 4);
    await until(() => r.acks().length === 4);
    assert.deepEqual(
      r.sent
        .filter((x) => x.op === "msg.reject")
        .map((x) => [x.params["seat"], x.params["reason"]]),
      [
        ["dev", "not_allowed"],
        ["dev", "not_allowed"],
        ["dev", "bad_request"],
        ["ghost", "not_allowed"],
      ],
      "a $sys subject is no envelope's (bad_request); the rest the receiving checks'",
    );
  });
});

describe("msg.expired, msg.rejected", () => {
  // Fails if what the relay says of a message this device sent is not told to its sender
  // (expired with the seats missed, message_rejected with the recipient), or told twice when
  // sent again; or the cursor does not move with it.
  it("told to the sender once; the cursor moves", async (t) => {
    const r = await rig(t);
    const m = envelope({ from: { kind: "seat", name: "dev", instance: "1.1" } });
    r.w.store.accept(m);
    const notices = () =>
      r.w.store.messaging
        .queueOf("default", "dev", ["queued"])
        .map((d) => r.w.store.getMessage(d.messageId)?.body ?? "")
        .filter((b) => b.includes(m.id));
    r.inbox.event({
      event: "msg.expired",
      queue: { id: "q1", seq: 1 },
      message_id: m.id,
      seats: ["far"],
    });
    r.inbox.event({
      event: "msg.rejected",
      queue: { id: "q1", seq: 2 },
      message_id: m.id,
      seat: "far",
      reason: "queue_full",
    });
    r.inbox.event({
      event: "msg.expired",
      queue: { id: "q2", seq: 1 },
      message_id: m.id,
      seats: ["far"],
    });
    // One naming no seats: told once, without them.
    r.inbox.event({
      event: "msg.expired",
      queue: { id: "q2", seq: 2 },
      message_id: m.id,
      seats: [],
    });
    r.inbox.event({
      event: "msg.expired",
      queue: { id: "q2", seq: 3 },
      message_id: m.id,
      seats: [],
    });
    await until(() => r.acks().length === 5);
    assert.equal(notices().length, 3);
    assert.match(notices()[2] ?? "", /expired before it was delivered and was dropped\n$/);
    assert.match(notices()[0] ?? "", /not delivered to far/);
    assert.match(notices()[1] ?? "", /refused for seat far \(queue_full\)/);
    assert.deepEqual(r.w.store.cloudLines.cursor(ME), { id: "q2", seq: 3 });
  });
});

describe("waiting and the connection", () => {
  // Fails if items wait past the connection (taken after it is gone), more than MAX_WAITING
  // wait, or anything is taken before Messages is set.
  it("dropped when the connection goes; bounded; nothing before Messages", async (t) => {
    const r = await rig(t);
    const messages = r.inbox.messages;
    r.inbox.messages = null;
    r.deliver(envelope(), ["dev"], 1);
    await new Promise((res) => setTimeout(res, 30));
    assert.deepEqual(r.acks(), []);
    r.inbox.state("offline");
    r.inbox.messages = messages;
    r.deliver(envelope(), ["dev"], 2);
    await until(() => r.acks().length === 1);
    assert.deepEqual(r.acks(), [2], "the one before the connection went is not taken");
    // Waiting while there is no Messages yet: taken once it is there, in order.
    r.inbox.messages = null;
    const later = envelope();
    r.deliver(later, ["dev"], 3);
    await new Promise((res) => setTimeout(res, 30));
    r.inbox.messages = messages;
    await until(() => r.acks().length === 2);
    assert.deepEqual(r.acks(), [2, 3], "taken once Messages is set, no other item needed");
    assert.ok(MAX_WAITING >= 256, "room for what the relay has in flight");
  });
});
