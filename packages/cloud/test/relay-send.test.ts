import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { DeliverPayload } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { openDatabase } from "@fluxvita/batolin/src/sqlite.ts";
import { ulid } from "@fluxvita/batolin/src/ulid.ts";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";
import { openStores, RELAY_MIGRATIONS } from "../src/storage.ts";
import { A1, A2, B1, env, NOW, reason, rig } from "./relay-rig.ts";

// The relay's msg.send (5.3, 5.10 上行): the envelope's checks, the sender's (taking part,
// owning the name, the holder number, the rules), the recipients (seat.<x>, a Thread's
// subscribers, users kept apart), the queue limits, and dedup written with the queue items.

describe("msg.send: accepted, once", () => {
  // Fails if an accepted message is not queued for the device holding the seat (with the
  // envelope as 4.14 defines it), a retry of the same id from the same device is queued again
  // or answered otherwise, or another device's message with that id is taken.
  it("queued for the holding device; the same id again: the first reply", (t) => {
    const r = rig(t);
    const e = env({ redelivered: true, extra: "dropped" });
    assert.deepEqual(r.relay.send(A1, e), { accepted: true });
    const items = r.items("a2");
    assert.equal(items.length, 1);
    const item = items[0] as unknown as { seq: number; kind: string } & DeliverPayload;
    assert.equal(item.seq, 1);
    assert.equal(item.kind, "deliver");
    assert.deepEqual(item.to, ["ops"]);
    const { redelivered: _r, extra: _x, ...expected } = e;
    assert.deepEqual(item.envelope, expected);
    const taken = r.db().prepare("SELECT accepted_at FROM items WHERE device = 'a2'").get();
    assert.equal(taken?.["accepted_at"], new Date(NOW).toISOString(), "the relay's time, not ts");
    assert.deepEqual(r.relay.send(A1, e), { accepted: true }, "a retry: the first reply");
    assert.equal(r.items("a2").length, 1, "and nothing queued again");
    assert.equal(
      reason(r.relay.send(A2, { ...e, from: { kind: "seat", name: "ops", instance: "1.1" } })),
      "duplicate_id",
    );
    // A refusal is the first reply too: the device dropped it; a retry is told the same.
    const refused = env({ subject: "seat.nobody" });
    assert.equal(reason(r.relay.send(A1, refused)), "not_allowed");
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "nobody" });
    assert.equal(reason(r.relay.send(A1, refused)), "not_allowed");
  });

  // Fails if a send that fails part-way leaves its items or its dedup record, so that the
  // retry is not taken (or is queued twice).
  it("a failure part-way writes nothing; the retry is taken", (t) => {
    const r = rig(t);
    r.db().exec(
      "CREATE TRIGGER fail_seat BEFORE INSERT ON item_seats BEGIN SELECT RAISE(ABORT, 'disk boom'); END",
    );
    const e = env();
    assert.throws(() => r.relay.send(A1, e), /disk boom/);
    assert.equal(r.db().isTransaction, false);
    r.db().exec("DROP TRIGGER fail_seat");
    assert.equal(r.items("a2").length, 0);
    assert.equal(r.db().prepare("SELECT count(*) AS n FROM sends").get()?.["n"], 0);
    assert.deepEqual(r.relay.send(A1, e), { accepted: true });
    assert.equal(r.items("a2").length, 1);
  });

  // Fails if a device's sequence numbers repeat, or start over after a restart.
  it("sequence numbers go on, also after a restart", (t) => {
    const r = rig(t);
    r.relay.send(A1, env({ id: ulid(NOW) }));
    r.relay.send(A1, env({ id: ulid(NOW) }));
    r.reopen();
    r.relay.send(A1, env({ id: ulid(NOW) }));
    assert.deepEqual(
      r.items("a2").map((i) => i.seq),
      [1, 2, 3],
    );
  });
});

describe("msg.send: the envelope (5.10)", () => {
  // Fails if an envelope outside 5.10 and 4.14 is taken: $sys subjects, system, origin not
  // matching from.kind, a malformed id, instance or field; or a body over the limit is not
  // body_too_large.
  it("refused: bad_request, body_too_large", (t) => {
    const r = rig(t);
    const cases: [Record<string, unknown>, string][] = [
      [{ id: "nope" }, "bad_request"],
      [{ id: undefined }, "bad_request"],
      [{ subject: "$sys.seat.ops" }, "bad_request"],
      [{ subject: "not a subject" }, "bad_request"],
      [{ from: { kind: "system" }, origin: "system" }, "bad_request"],
      [{ origin: "system" }, "bad_request"],
      [{ origin: "external" }, "bad_request"],
      [{ from: { kind: "seat", name: "dev" } }, "bad_request"],
      [{ from: { kind: "seat", name: "dev", instance: "x.1" } }, "bad_request"],
      [{ from: { kind: "seat", name: "dev", instance: "0.1" } }, "bad_request"],
      [{ from: { kind: "seat", name: "Not A Name", instance: "1.1" } }, "bad_request"],
      [{ from: "dev" }, "bad_request"],
      [{ line: "Not A Name" }, "bad_request"],
      [{ ts: "yesterday" }, "bad_request"],
      [{ ts: "2026-12-05" }, "bad_request"],
      [{ ts: "2026-02-30T10:00:00.000Z" }, "bad_request"],
      [{ ts: "2026-12-05T24:00:00.000Z" }, "bad_request"],
      [{ ts: "2026-12-05T09:59:00.000+25:00" }, "bad_request"],
      [
        { from: { kind: "system", name: "dev" }, origin: "external", dedup_key: "k" },
        "bad_request",
      ],
      [{ deliver: "loud" }, "bad_request"],
      [{ reply_to: "nope" }, "bad_request"],
      [{ refs: "x" }, "bad_request"],
      [{ dedup_key: "k" }, "bad_request"],
      [{ sig: 1 }, "bad_request"],
      [{ body: 5 }, "bad_request"],
      [{ body: "x".repeat(LIMITS.body + 1) }, "body_too_large"],
    ];
    for (const [over, want] of cases) {
      assert.equal(
        reason(r.relay.send(A1, env({ id: ulid(NOW), ...over }))),
        want,
        JSON.stringify(over).slice(0, 80),
      );
    }
    assert.equal(reason(r.relay.send(A1, null)), "bad_request");
    assert.equal(r.items("a2").length, 0);
  });
});

describe("msg.send: the sender (5.3, 5.10)", () => {
  // Fails if a device sends on a line it does not take part in, as a name not its own (or of
  // another kind), with a holder number not the current one, what the rules do not allow, or
  // a message older than the line's retention.
  it("not_joined, not_owner, stale_holder, not_allowed, expired", (t) => {
    const r = rig(t, {
      version: 1,
      seats: [{ match: ["dev"], publish: { deny: ["t.secret.>"] } }],
    });
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    const send = (over: Record<string, unknown>, c = A1) =>
      reason(r.relay.send(c, env({ id: ulid(NOW), ...over })));
    assert.equal(send({ line: "side" }), "not_joined");
    assert.equal(send({ line: "nowhere" }), "not_joined");
    assert.equal(send({ from: { kind: "seat", name: "ops", instance: "1.1" } }), "not_owner");
    assert.equal(send({ from: { kind: "seat", name: "ghost", instance: "1.1" } }), "not_owner");
    assert.equal(
      send({ from: { kind: "source", name: "dev" }, origin: "external", dedup_key: "k" }),
      "not_owner",
    );
    assert.equal(send({ from: { kind: "seat", name: "dev", instance: "2.1" } }), "stale_holder");
    assert.equal(send({ subject: "t.secret.x" }), "not_allowed");
    assert.equal(send({ ts: "2026-11-01T00:00:00.000Z" }), "expired");
    assert.equal(send({ ts: "2026-11-25T00:00:00.000Z" }), "accepted");
    // Registered again, the name counts on: the old instance's messages are stale.
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    assert.equal(send({ from: { kind: "seat", name: "dev", instance: "1.3" } }), "stale_holder");
    assert.equal(send({ from: { kind: "seat", name: "dev", instance: "2.1" } }), "accepted");
  });
});

describe("msg.send: the recipients (5.3, 6.2)", () => {
  // Fails if seat.<x> reaches a seat not registered or another user's (or says which), a
  // message goes back to the seat that sent it, or a Thread does not go to its subscribers'
  // devices (another seat on the sender's own device included), reaches another user's seats,
  // or ignores fallbacks.
  it("seat.<x> by its holder; a Thread by the subscription table; users apart", (t) => {
    const r = rig(t);
    const send = (over: Record<string, unknown>, c = A1) =>
      r.relay.send(c, env({ id: ulid(NOW), ...over }));
    assert.equal(reason(send({ subject: "seat.nobody" })), "not_allowed");
    assert.equal(reason(send({ subject: "seat.bobs" })), "not_allowed");
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev2" });
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "t.a.>" });
    r.cp.subAdd(A1, { line: "team", seat: "dev2", subject: "t.a.>" });
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.a.>" });
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "t.a.>" });
    assert.deepEqual(send({ subject: "t.a.x" }), { accepted: true });
    const to = (device: string) => r.items(device).map((i) => (i as unknown as DeliverPayload).to);
    assert.deepEqual(to("a1"), [["dev2"]], "the sender's own device: its other seat, not dev");
    assert.deepEqual(to("a2"), [["ops"]]);
    assert.deepEqual(to("b1"), [], "another user's seat: not reached");
    // To itself: accepted, nowhere (as the local process does).
    assert.deepEqual(send({ subject: "seat.dev" }), { accepted: true });
    assert.deepEqual(to("a1"), [["dev2"]]);
    // A fallback only when no normal subscription (but the publisher's own) matches; and
    // another user's normal subscription does not count (6.2).
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.b.>", fallback: true });
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "t.b.>" });
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "t.b.>" });
    send({ subject: "t.b.x" });
    assert.deepEqual(to("a2"), [["ops"], ["ops"]]);
    assert.deepEqual(to("b1"), []);
    // Two seats on one device: one item for both.
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "qa" });
    r.cp.subAdd(A2, { line: "team", seat: "qa", subject: "t.a.>" });
    send({ subject: "t.a.y" });
    assert.deepEqual(to("a2").at(-1), ["ops", "qa"]);
    // No subscriber: accepted, nothing queued.
    const before = r.db().prepare("SELECT count(*) AS n FROM items").get()?.["n"];
    assert.deepEqual(send({ subject: "t.none.x" }), { accepted: true });
    assert.equal(r.db().prepare("SELECT count(*) AS n FROM items").get()?.["n"], before);
  });
});

describe("msg.send: static subscriptions (4.15, 5.10 sync.pull as of !223)", () => {
  // Fails if the relay does not route by the rules' static subscriptions (they are the line's
  // subscriptions as much as sub.add's), or a static one keeps a fallback from taking it.
  it("a Thread goes to a static subscriber", (t) => {
    const r = rig(t);
    r.control()
      .prepare("UPDATE line_rules SET text = ? WHERE line = 'team'")
      .run(JSON.stringify({ version: 1, subscriptions: [{ seat: "ops", subject: "t.s.>" }] }));
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev2" });
    r.cp.subAdd(A1, { line: "team", seat: "dev2", subject: "t.s.>", fallback: true });
    const to = (device: string) => r.items(device).map((i) => (i as unknown as DeliverPayload).to);
    assert.deepEqual(r.relay.send(A1, env({ id: ulid(NOW), subject: "t.s.x" })), {
      accepted: true,
    });
    assert.deepEqual(to("a2"), [["ops"]]);
    assert.deepEqual(to("a1"), [], "a normal (static) subscription matched: no fallback");
  });
});

describe("msg.send: a source's dedup_key (4.6, 5.10 duplicate)", () => {
  // Fails if a source's message with a dedup_key seen within the retention (same line, source,
  // subject) is queued again instead of answered duplicate; or one with another subject or key
  // is taken for a duplicate; or a duplicate is judged before the sender's checks.
  it("seen again: duplicate, nothing queued; another subject or key: accepted", (t) => {
    const r = rig(t);
    r.control()
      .prepare("UPDATE line_rules SET text = ? WHERE line = 'team'")
      .run(JSON.stringify({ version: 1, sources: { gh: { publish: ["t.gh.>"] } } }));
    r.control()
      .prepare(
        "INSERT INTO names (line, name, kind, device, holder, registered) VALUES ('team', 'gh', 'source', 'a1', 1, 'x')",
      )
      .run();
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.gh.>" });
    const src = { from: { kind: "source", name: "gh" }, origin: "external" };
    const send = (over: Record<string, unknown>, c = A1) =>
      r.relay.send(c, env({ id: ulid(NOW), ...src, ...over }));
    const items = () => r.items("a2").length;
    assert.deepEqual(send({ subject: "t.gh.a", dedup_key: "k1" }), { accepted: true });
    assert.equal(items(), 1);
    assert.deepEqual(send({ subject: "t.gh.a", dedup_key: "k1" }), {
      accepted: true,
      duplicate: true,
    });
    assert.equal(items(), 1, "not queued again");
    assert.deepEqual(send({ subject: "t.gh.b", dedup_key: "k1" }), { accepted: true });
    assert.deepEqual(send({ subject: "t.gh.a", dedup_key: "k2" }), { accepted: true });
    assert.equal(items(), 3);
    // Another device sending as gh: refused for the sender, not answered duplicate.
    assert.equal(reason(send({ subject: "t.gh.a", dedup_key: "k1" }, A2)), "not_owner");
  });
});

describe("msg.send: the queue limits (4.10, 5.10)", () => {
  // Fails if a seat's queue in the relay takes more than its count limit, a sender more than
  // half of it, or a Thread is refused while some recipient has room (or accepted when none
  // has), or the full ones are not listed as limited.
  it("by count: the queue, a sender's half; a Thread limited, refused only when all full", (t) => {
    const r = rig(t, { version: 1, limits: { queue_messages: 4 } });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev2" });
    const send = (over: Record<string, unknown>) =>
      r.relay.send(A1, env({ id: ulid(NOW), ...over }));
    const dev2 = { from: { kind: "seat", name: "dev2", instance: "1.1" } };
    assert.equal(reason(send({})), "accepted");
    assert.equal(reason(send({})), "accepted");
    assert.equal(reason(send({})), "queue_full", "dev already holds half of ops's queue");
    assert.equal(reason(send(dev2)), "accepted");
    assert.equal(reason(send(dev2)), "accepted");
    assert.equal(reason(send(dev2)), "queue_full", "dev2 holds half too");
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev3" });
    const dev3 = { from: { kind: "seat", name: "dev3", instance: "1.1" } };
    assert.equal(reason(send(dev3)), "queue_full", "ops's queue is full");
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.a.>" });
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "qa" });
    r.cp.subAdd(A2, { line: "team", seat: "qa", subject: "t.a.>" });
    assert.deepEqual(send({ subject: "t.a.x" }), { accepted: true, limited: ["ops"] });
    const last = r.items("a2").at(-1) as unknown as DeliverPayload;
    assert.deepEqual(last.to, ["qa"]);
    assert.deepEqual(send({ subject: "t.a.x" }), { accepted: true, limited: ["ops"] });
    assert.equal(reason(send({ subject: "t.a.x" })), "queue_full", "qa: dev's half too");
  });

  // Fails if the byte limit (the envelope's bytes) or a sender's half of it is not applied.
  it("by bytes: the envelope's", (t) => {
    const r = rig(t, { version: 1, limits: { queue_bytes: 2000 } });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev2" });
    const send = (over: Record<string, unknown>) =>
      reason(r.relay.send(A1, env({ id: ulid(NOW), body: "x".repeat(700), ...over })));
    assert.equal(send({}), "accepted");
    assert.equal(send({}), "accepted", "dev under its half (1000 bytes) before this one");
    assert.equal(send({}), "queue_full", "dev past its half");
    assert.equal(send({ from: { kind: "seat", name: "dev2", instance: "1.1" } }), "accepted");
    assert.equal(
      send({ from: { kind: "seat", name: "dev2", instance: "1.1" } }),
      "queue_full",
      "the queue past its limit",
    );
  });

  // Fails if the bytes counted are the body's only, not the envelope's (5.10).
  it("the envelope's bytes, not only the body's", (t) => {
    const r = rig(t, { version: 1, limits: { queue_bytes: 20000 } });
    const refs = Array.from({ length: 9 }, (_, i) => `${i}`.padEnd(1000, "r"));
    const send = () => reason(r.relay.send(A1, env({ id: ulid(NOW), body: "x", refs })));
    assert.equal(send(), "accepted");
    assert.equal(send(), "accepted");
    assert.equal(send(), "queue_full", "dev's half is taken by its envelopes' refs");
  });

  // Fails if the queues of two lines are counted together, or a name registered again starts
  // with its earlier holder's share.
  it("by line; by holder", (t) => {
    const r = rig(t, { version: 1, limits: { queue_messages: 4 } });
    r.cp.createLine("alice", {
      name: "side",
      rules: JSON.stringify({ version: 1, limits: { queue_messages: 4 } }),
    });
    r.cp.setDeviceLines("a1", ["team", "side"]);
    r.cp.setDeviceLines("a2", ["team", "side"]);
    r.cp.nameRegister(A1, { line: "side", kind: "seat", name: "dev" });
    r.cp.nameRegister(A2, { line: "side", kind: "seat", name: "ops" });
    const send = (over: Record<string, unknown> = {}) =>
      reason(r.relay.send(A1, env({ id: ulid(NOW), ...over })));
    assert.equal(send(), "accepted");
    assert.equal(send(), "accepted");
    assert.equal(send(), "queue_full");
    assert.equal(send({ line: "side" }), "accepted", "ops on side: its own queue");
    r.cp.nameUnregister(A1, { line: "team", kind: "seat", name: "dev" });
    r.cp.nameRegister(A1, { line: "team", kind: "seat", name: "dev" });
    const dev2 = { from: { kind: "seat", name: "dev", instance: "2.1" } };
    assert.equal(send(dev2), "accepted", "the new holder of dev has its own share");
  });
});

describe("relay.db's migrations", () => {
  // Fails if upgrading relay.db loses the records of earlier sends (the table they move to) or
  // queue items, marks an item queued before it as pushed, or leaves an earlier record of a
  // send without its expiry (the initial 14 days).
  it("the records of sends and the queues survive the upgrade", (t) => {
    const dir = mkdtempSync(join(tmpdir(), "bl-relay-mig-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const old = openDatabase(join(dir, "relay.db"), { migrations: RELAY_MIGRATIONS.slice(0, 2) });
    old
      .prepare(
        "INSERT INTO accepted (sender_device, id, line, result, accepted_at) VALUES ('a1', 'X', 'team', '{}', '2026-12-01T00:00:00.000Z')",
      )
      .run();
    old
      .prepare(
        `INSERT INTO items (device, seq, kind, line, message_id, sender_device, accepted_at,
           expires_at, payload) VALUES ('a2', 1, 'deliver', 'team', 'X', 'a1', 't', 't', '{}')`,
      )
      .run();
    old.close();
    const stores = openStores(dir);
    t.after(() => stores.close());
    assert.deepEqual(
      { ...(stores.relay.prepare("SELECT * FROM sends").get() as object) },
      {
        id: "X",
        sender_device: "a1",
        line: "team",
        result: "{}",
        accepted_at: "2026-12-01T00:00:00.000Z",
        expires_at: "2026-12-15T00:00:00.000Z",
      },
    );
    const item = stores.relay.prepare("SELECT seq, kind, pushed_version FROM items").get();
    assert.deepEqual({ ...(item as object) }, { seq: 1, kind: "deliver", pushed_version: null });
  });
});
