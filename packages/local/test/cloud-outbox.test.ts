import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  CloudOutbox,
  envelopeOf,
  type OutboxOutcome,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
} from "../src/cloud/outbox.ts";
import { Store, type StoredMessage } from "../src/local/store/store.ts";
import { removeTree } from "./helpers.ts";

// The messages accepted here for the relay (5.3 "本机待发出", 5.10 msg.send): sent in the order
// of their ts; accepted, refused for good, or tried again later; expired past the retention.

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-12-09T00:00:00.000Z");

function open(t: TestContext): Store {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "blout-")));
  t.after(() => removeTree(dir));
  const store = Store.open(join(dir, "local.db"));
  t.after(() => store.close());
  return store;
}

/** Manual timers: fire when advanced. */
function clock() {
  let now = T0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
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

type Answer = Record<string, unknown> | Error;

function rig(t: TestContext, answer: (id: string) => Answer | Promise<Answer>, retentionDays = 14) {
  const store = open(t);
  store.cloudLines.setJoined(["ops"]);
  store.cloudLines.put({
    line: "ops",
    version: 1,
    retention_days: retentionDays,
    rulesText: JSON.stringify({ version: 1 }),
    rulesProblem: null,
    names: [],
    subscriptions: [],
  });
  const c = clock();
  let up = true;
  let takes = true;
  const sent: string[] = [];
  const outcomes: OutboxOutcome[] = [];
  const logs: string[] = [];
  const outbox = new CloudOutbox({
    lines: store.cloudLines,
    message: (id) => store.getMessage(id),
    request: async (op, params) => {
      assert.equal(op, "msg.send");
      const id = (params["envelope"] as { id: string }).id;
      sent.push(id);
      const a = await answer(id);
      if (a instanceof Error) throw a;
      return a;
    },
    connected: () => up,
    takesParts: () => takes,
    log: (l) => logs.push(l),
    now: c.now,
    timers: c.timers,
  });
  outbox.onOutcome = (o) => outcomes.push(o);
  // This connection's step 6 has run (nothing waits yet): sending is allowed.
  void outbox.ready();
  let n = 0;
  /** A message accepted at `at` for the relay. */
  const put = (at = c.now(), over: Partial<StoredMessage> = {}) => {
    n++;
    const m: StoredMessage = {
      id: `01JF${String(n).padStart(22, "0")}`,
      line: "ops",
      ts: new Date(at).toISOString(),
      subject: "t.a.b",
      from: { kind: "seat", name: "dev", instance: "1.1" },
      origin: "session",
      deliver: "turn",
      reply_to: null,
      refs: [],
      body: `m${n}`,
      sig: null,
      ...over,
    };
    store.accept(m, [], [], () => store.cloudLines.outboxAdd(m.id, "ops", m.ts));
    return m.id;
  };
  return {
    store,
    outbox,
    c,
    sent,
    outcomes,
    logs,
    put,
    setUp: (v: boolean) => {
      up = v;
    },
    setTakes: (v: boolean) => {
      takes = v;
    },
  };
}

const ACCEPTED = { id: "1", ok: true, result: { accepted: true } };

describe("a message with quotes or files, for a hub that takes none (0059)", () => {
  // Fails if it is sent all the same, where an earlier hub would drop the parts and say nothing;
  // if it is sent without them; or if the messages behind it wait for it.
  it("written before the hub went back to an earlier batolin: not sent, and said", async (t) => {
    const r = rig(t, () => ACCEPTED);
    r.setUp(false);
    const parts = [{ kind: "file" as const, name: "a", text: "x" }];
    const from = { kind: "person" as const, user: "corp:alice" };
    const person = { from, origin: "person", subject: "seat.far" };
    const withParts = r.put(undefined, { ...person, parts });
    const plain = r.put(undefined, { ...person, also_to: ["qa"] });
    r.setTakes(false);
    r.setUp(true);
    await r.outbox.ready();
    assert.deepEqual(r.sent, [plain]);
    assert.deepEqual(
      r.outcomes.map((o) => [o.kind, o.message.id, (o as { why?: string }).why]),
      [["left", withParts, "hub_unsupported"]],
    );
    assert.deepEqual(r.store.cloudLines.outbox(), []);
    r.setTakes(true);
    const later = r.put(undefined, { ...person, parts });
    await r.outbox.send();
    assert.deepEqual(r.sent, [plain, later]);
  });
});

describe("a line left while a message of it is out for the relay (0035)", () => {
  // Fails if a message whose line is left while it is out is not marked as out (a leave would
  // drop it), or its acceptance after the leave is overridden by a not_sent.
  it("taken by the relay after the leave: taken, not left", async (t) => {
    let seenOut = false;
    let r: ReturnType<typeof rig> | null = null;
    r = rig(t, (id) => {
      seenOut = r?.outbox.sending(id) === true;
      r?.store.cloudLines.setJoined([]);
      return ACCEPTED;
    });
    const id = r.put();
    await r.outbox.send();
    assert.equal(seenOut, true, "out while its answer is awaited");
    assert.equal(r.outbox.sending(id), false, "not once answered");
    assert.deepEqual(ids(r.store), []);
    assert.deepEqual(
      r.outcomes.map((o) => o.kind),
      [],
      "taken: no not_sent",
    );
  });

  // Fails if one whose line was left while it was out, and that got no answer, stays to be sent
  // again to a line no longer taken part in, or goes without its sender being told left_line.
  it("no answer, its line left meanwhile: goes, left_line", async (t) => {
    let r: ReturnType<typeof rig> | null = null;
    r = rig(t, () => {
      r?.store.cloudLines.setJoined([]);
      return new ProtocolError("offline", "the connection went");
    });
    r.put();
    await r.outbox.send();
    assert.deepEqual(ids(r.store), []);
    assert.deepEqual(
      r.outcomes.map((o) => [o.kind, o.kind === "left" ? o.why : null]),
      [["left", "left_line"]],
    );
  });

  // Fails if one of a line no longer taken part in is sent to the relay, or kept.
  it("waiting, its line no longer taken part in: not sent, goes, left_line", async (t) => {
    const r = rig(t, () => ACCEPTED);
    r.setUp(false);
    r.put();
    r.store.cloudLines.sending = () => true; // kept by the leave, as one out would be
    r.store.cloudLines.setJoined([]);
    r.setUp(true);
    await r.outbox.send();
    assert.deepEqual(r.sent, []);
    assert.deepEqual(ids(r.store), []);
    assert.deepEqual(
      r.outcomes.map((o) => [o.kind, o.kind === "left" ? o.why : null]),
      [["left", "left_line"]],
    );
  });
});
const ids = (s: Store) => s.cloudLines.outbox().map((i) => i.messageId);

describe("sent in order; what the relay answers", () => {
  // Fails if messages are not sent in the order of their ts, the envelope is not the message
  // (without redelivered), or an accepted one stays in the outbox.
  it("in ts order; accepted: out of the outbox", async (t) => {
    const r = rig(t, () => ACCEPTED);
    const late = r.put(T0 + 2000);
    const early = r.put(T0 + 1000);
    await r.outbox.send();
    assert.deepEqual(r.sent, [early, late]);
    assert.deepEqual(ids(r.store), []);
    assert.deepEqual(r.outcomes, []);
    const m = r.store.getMessage(early) as StoredMessage;
    assert.deepEqual(envelopeOf({ ...m, redelivered: true }), m);
  });

  // Fails if what was delivered here of a message (a Thread while offline) is not kept from when
  // the relay takes it: the relay may send it back for its retention from then.
  it("accepted: the records of what was delivered here kept from now", async (t) => {
    const r = rig(t, () => ACCEPTED);
    const id = r.put(T0 - 10 * DAY);
    r.store.cloudLines.markDelivered(id, "dev2", "ops", T0 - 10 * DAY);
    await r.outbox.send();
    r.store.cloudLines.pruneDelivered(T0 + 13 * DAY, DAY);
    assert.notEqual(r.store.cloudLines.delivered(id, "dev2"), null);
  });

  // Fails if a refusal for good is not taken out and told with its reason, or the limited
  // recipients of an accepted one are not told.
  it("refused for good: out, told; limited: told", async (t) => {
    const r = rig(t, (id) =>
      id.endsWith("1")
        ? { ok: true, result: { accepted: false, reason: "queue_full" } }
        : { ok: true, result: { accepted: true, limited: ["qa", "ops"] } },
    );
    const a = r.put(T0 + 1);
    const b = r.put(T0 + 2);
    await r.outbox.send();
    assert.deepEqual(ids(r.store), []);
    assert.deepEqual(
      r.outcomes.map((o) => [
        o.kind,
        o.message.id,
        "reason" in o ? o.reason : o.kind === "limited" ? o.seats : null,
      ]),
      [
        ["rejected", a, "queue_full"],
        ["limited", b, ["qa", "ops"]],
      ],
    );
  });

  // Fails if an error reply is not kept and tried again later on this connection (backing
  // off, up to the most), or holds up the messages after it.
  it("an error reply: kept, backing off; the others go on", async (t) => {
    let refuse = true;
    const r = rig(t, (id) =>
      refuse && id.endsWith("1") ? { ok: false, error: { code: "limit_reached" } } : ACCEPTED,
    );
    const stuck = r.put(T0 + 1);
    const next = r.put(T0 + 2);
    await r.outbox.send();
    assert.deepEqual(r.sent, [stuck, next]);
    assert.deepEqual(ids(r.store), [stuck]);
    const item = () => r.store.cloudLines.outbox()[0];
    assert.equal(item()?.attempts, 1);
    assert.equal(item()?.nextAt, T0 + RETRY_FIRST_MS);
    assert.equal(r.c.pending(), 1, "a timer for it");
    await r.outbox.send();
    assert.deepEqual(r.sent, [stuck, next], "backing off: not sent again before its time");
    // Doubling, up to the most.
    for (let i = 0; i < 12; i++) {
      r.c.advance((item()?.nextAt ?? 0) - r.c.now());
      await new Promise((res) => setImmediate(res));
    }
    assert.equal((item()?.nextAt ?? 0) - r.c.now(), RETRY_MAX_MS);
    refuse = false;
    r.c.advance(RETRY_MAX_MS);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(ids(r.store), []);
  });

  // Fails if messages refused with hub_moving while a LAN hub hands over (5.10, 5.11) are not kept
  // here, or are not sent again once the device is on the new hub (its next connection's ready),
  // or are sent there more than once each (taken once).
  it("hub_moving: kept; on the new hub, sent again, each taken once", async (t) => {
    let moving = true;
    const r = rig(t, () => (moving ? { ok: false, error: { code: "hub_moving" } } : ACCEPTED));
    const a = r.put(T0 + 1);
    const b = r.put(T0 + 2);
    await r.outbox.send();
    assert.deepEqual(ids(r.store), [a, b], "kept while the hub hands over");
    // The hub moved: this connection goes, the next one (the new hub's) comes ready.
    r.outbox.state("offline");
    moving = false;
    r.sent.length = 0;
    r.outbox.state("connected");
    await r.outbox.ready();
    assert.deepEqual(r.sent, [a, b], "each once, in order");
    assert.deepEqual(ids(r.store), [], "taken");
    await r.outbox.send();
    assert.deepEqual(r.sent, [a, b], "not again");
  });

  // Fails if no connection (or no reply) does not stop the round with everything kept, leaves a
  // timer running while offline, or the next connection's ready does not send them all again
  // whatever their back-off.
  it("offline: stops, no timer; ready: all again", async (t) => {
    let mode: "error" | "offline" | "ok" = "error";
    const r = rig(t, () =>
      mode === "error"
        ? { ok: false, error: { code: "internal" } }
        : mode === "offline"
          ? new ProtocolError("offline", "gone", { sent: true })
          : ACCEPTED,
    );
    const a = r.put(T0 + 1);
    const b = r.put(T0 + 2);
    await r.outbox.send();
    assert.equal(r.c.pending(), 1);
    r.outbox.state("offline");
    assert.equal(r.c.pending(), 0, "no timer while offline");
    mode = "offline";
    r.sent.length = 0;
    await r.outbox.ready();
    assert.deepEqual(r.sent, [a], "stopped at the first");
    assert.deepEqual(ids(r.store), [a, b]);
    r.setUp(false);
    r.sent.length = 0;
    await r.outbox.ready();
    assert.deepEqual(r.sent, [], "not connected: nothing sent");
    assert.equal(r.c.pending(), 0);
    r.setUp(true);
    mode = "ok";
    await r.outbox.ready();
    assert.deepEqual(r.sent, [a, b], "all again, back-off or not");
    assert.deepEqual(ids(r.store), []);
  });

  // Fails if a message older than its line's retention is sent instead of dropped and told.
  it("past the line's retention: dropped, told", async (t) => {
    const r = rig(t, () => ACCEPTED);
    const old = r.put(T0 - 15 * DAY);
    const fresh = r.put(T0 - 13 * DAY);
    r.setUp(false);
    await r.outbox.send();
    assert.deepEqual(ids(r.store), [fresh], "dropped even offline");
    assert.deepEqual(
      r.outcomes.map((o) => [o.kind, o.message.id]),
      [["expired", old]],
    );
  });
});

describe("when sending is allowed (5.10 step 6)", () => {
  // Fails if anything is sent on a connection before its step 6 (ready), or after it went.
  it("not before this connection's ready; not after it went", async (t) => {
    const r = rig(t, () => ACCEPTED);
    await r.outbox.ready();
    r.outbox.state("offline");
    r.put();
    await r.outbox.send();
    assert.deepEqual(r.sent, [], "the connection went: not before the next ready");
    await r.outbox.ready();
    assert.equal(r.sent.length, 1);
  });

  // Fails if a ready asked while a round runs does not send everything (back-off or not) in
  // the next round.
  it("ready during a round: the next round sends everything", async (t) => {
    let release!: () => void;
    let hold = false;
    let fail = true;
    const r = rig(t, (id) => {
      if (hold && id.endsWith("2")) {
        return new Promise<Answer>((res) => {
          release = () => res(ACCEPTED);
        });
      }
      return fail && id.endsWith("1") ? { ok: false, error: { code: "limit_reached" } } : ACCEPTED;
    });
    await r.outbox.ready();
    const stuck = r.put(T0 + 1);
    await r.outbox.send();
    assert.equal(r.store.cloudLines.outbox()[0]?.attempts, 1, "backing off");
    fail = false;
    hold = true;
    r.put(T0 + 2);
    const round = r.outbox.send();
    await new Promise((res) => setImmediate(res));
    const again = r.outbox.ready();
    release();
    await round;
    await again;
    assert.deepEqual(ids(r.store), [], "the one backing off sent too");
    assert.ok(r.sent.filter((x) => x === stuck).length >= 2);
  });

  // Fails if a failure of the store or an unexpected request error escapes a round (an
  // unhandled rejection ends the local process) instead of being logged.
  it("a failure in a round: logged, not thrown", async (t) => {
    const r = rig(t, () => {
      throw new Error("disk full");
    });
    await r.outbox.ready();
    r.put();
    await r.outbox.send();
    assert.match(r.logs.join("\n"), /sending to the relay failed: Error: disk full/);
  });

  // Fails if the back-off is not counted afresh on a new connection (its first error waits
  // from 1 s again, not on from the last connection's).
  it("a new connection counts the back-off afresh", async (t) => {
    const r = rig(t, () => ({ ok: false, error: { code: "internal" } }));
    await r.outbox.ready();
    r.put();
    await r.outbox.send();
    r.c.advance(RETRY_FIRST_MS);
    await new Promise((res) => setImmediate(res));
    assert.equal(r.store.cloudLines.outbox()[0]?.attempts, 2);
    r.outbox.state("offline");
    await r.outbox.ready();
    const item = r.store.cloudLines.outbox()[0];
    assert.equal(item?.attempts, 1);
    assert.equal(item?.nextAt, r.c.now() + RETRY_FIRST_MS);
  });

  // Fails if the retention is not the line's own (a line keeping 30 days drops at 14).
  it("the line's own retention", async (t) => {
    const r = rig(t, () => ACCEPTED, 30);
    await r.outbox.ready();
    r.setUp(false);
    r.put(T0 - 20 * DAY);
    r.put(T0 - 31 * DAY);
    await r.outbox.send();
    assert.equal(ids(r.store).length, 1);
    assert.deepEqual(
      r.outcomes.map((o) => o.kind),
      ["expired"],
    );
  });
});
