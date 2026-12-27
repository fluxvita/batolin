// What a person wrote that did not get to a session (4.13, #993), out of the run log of a real
// local process: each way it ends, and what is not one of them.

import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { Cleanup } from "../src/local/cleanup.ts";
import {
  type NotDelivered,
  notDelivered,
  SAID_FOR_MS,
  whyNot,
} from "../src/local/store/not-delivered.ts";
import type { Store } from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";
import { ok, world } from "./world.ts";

const db = (store: Store) => (store as unknown as { db: DatabaseSync }).db;

async function mine(t: TestContext) {
  const w = await world(t);
  const op = await w.open();
  const write = async (seat: string, body: string) =>
    ok(await op.request("msg.publish", { subject: `seat.${seat}`, body }))["id"] as string;
  const said = async (conn = op) =>
    ok(await conn.request("local.status"))["not_delivered"] as
      | { count: number; messages: NotDelivered[] }
      | undefined;
  const why = async () => (await said())?.messages.map((m) => [m.body, m.seat, m.why]);
  return { w, op, write, said, why };
}

describe("messages a person wrote that did not get there", () => {
  // Fails if one that ended in one of these ways is not said, or not why; if one the person took out,
  // one that was in the session, one still waiting or another's is; or if it is told to a session.
  it("each way it ends here; not taken out, handed, waiting, or a seat's", async (t) => {
    const { w, op, write, said, why } = await mine(t);
    const dev = await w.seat("dev");
    for (const seat of ["old", "gone", "ops"]) await w.seat(seat);
    await w.seat("shut");
    assert.deepEqual(await said(), { count: 0, messages: [] });

    const taken = await write("ops", "taken out");
    ok(await op.request("queue.drop", { seat: "ops", message_ids: [taken] }));
    await write("ops", "still waiting");
    ok(await dev.request("msg.publish", { subject: "seat.gone", body: "a seat's" }));

    const old = await write("old", "too old");
    const day = 24 * 3600_000;
    db(w.store)
      .prepare("UPDATE messages SET ts = ? WHERE id = ?")
      .run(new Date(Date.now() - 15 * day).toISOString(), old);
    assert.ok(w.local.messages);
    new Cleanup({
      ...{ store: w.store, messages: w.local.messages, now: Date.now },
      retention: () => ({ dedup_days: 14, log_days: 14, history_messages: 200, history_days: 30 }),
    }).run();

    // As it is written when changed rules stop what is queued (Messages, on their being read).
    const stopped = await write("shut", "not allowed");
    w.store.appendEvent({
      ...{ ts: new Date().toISOString(), type: "rejected", line: "default", seat: "shut" },
      ...{ subject: "seat.shut", message_id: stopped },
      reason: "the rules no longer allow this seat to receive it",
    });

    const seen = await write("gone", "was in the session");
    const last = await write("gone", "never got there\nsecond line");
    w.store.appendEvent({
      ...{ ts: new Date().toISOString(), type: "handed", line: "default", seat: "gone" },
      ...{ subject: "seat.gone", message_id: seen },
    });
    ok(await op.request("seat.unregister", { seat: "gone" }));
    assert.deepEqual(await why(), [
      ["never got there\nsecond line", "gone", "seat_gone"],
      ["not allowed", "shut", "not_allowed"],
      ["too old", "old", "too_long"],
    ]);
    const first = (await said())?.messages[0];
    assert.deepEqual([first?.message_id, first?.line], [last, "default"]);
    assert.equal(await said(dev), undefined, "never to a session: not its to know");

    // A day from when it was given up, not from when it was written.
    const back = (ms: number) =>
      db(w.store)
        .prepare("UPDATE events SET ts = ? WHERE message_id = ? AND type = 'expired'")
        .run(new Date(Date.now() - ms).toISOString(), last);
    back(SAID_FOR_MS - 60_000);
    assert.equal((await said())?.count, 3);
    back(SAID_FOR_MS + 60_000);
    assert.equal((await said())?.count, 2);
  });

  // Fails if one to another computer is not said, or as something else than it was; if it is said
  // twice; or if another person's on this line is taken for this one's.
  it("to another computer: what the hub, that computer, or leaving came to", async (t) => {
    const { w, why, said } = await mine(t);
    const { messages } = w.local;
    assert.ok(messages);
    const put = (body: string, user: string | null = null) => {
      const message = {
        ...{ id: ulid(), line: "default", ts: new Date().toISOString(), body },
        subject: "seat.far",
        ...{ from: { kind: "person", user }, origin: "person", deliver: "turn" },
        ...{ reply_to: null, refs: [], sig: null },
      } as never as NonNullable<ReturnType<Store["getMessage"]>>;
      w.store.accept(message, []);
      return message;
    };
    const report = (body: string, kind: "expired" | "rejected", reason: string | null) => {
      const { id } = put(body);
      w.store.transaction(() => messages.relayReport(kind, id, ["far"], reason));
    };
    messages.relayOutcome({ kind: "rejected", message: put("refused"), reason: "queue_full" });
    messages.relayOutcome({ kind: "left", message: put("left"), why: "left_line" });
    messages.relayOutcome({ kind: "left", message: put("old hub"), why: "hub_unsupported" });
    messages.relayOutcome({ kind: "expired", message: put("not sent in time") });
    report("too long there", "expired", null);
    report("gone there", "rejected", "unregistered");
    report("not allowed there", "rejected", "not_allowed");
    report("full there", "rejected", "queue_full");
    const twice = put("twice");
    messages.relayOutcome({ kind: "rejected", message: twice, reason: "offline" });
    messages.relayOutcome({ kind: "expired", message: twice });
    assert.deepEqual(await why(), [
      ["twice", "far", "too_long"],
      ["full there", "far", "refused"],
      ["not allowed there", "far", "not_allowed"],
      ["gone there", "far", "seat_gone"],
      ["too long there", "far", "too_long"],
      ["not sent in time", "far", "too_long"],
      ["old hub", "far", "refused"],
      ["left", "far", "left"],
      ["refused", "far", "refused"],
    ]);
    // Not known whose this computer is: nobody's words are given as this person's.
    messages.relayOutcome({ kind: "expired", message: put("alice's, before", "lan:alice") });
    assert.equal((await said())?.count, 9);
    w.store.cloudLines.claim("https://hub.example.com", "A".repeat(43));
    w.store.cloudLines.setSelfUser("lan:bob");
    messages.relayOutcome({ kind: "expired", message: put("bob's", "lan:bob") });
    messages.relayOutcome({ kind: "expired", message: put("alice's", "lan:alice") });
    const now = await said();
    assert.deepEqual([now?.count, now?.messages[0]?.body], [10, "bob's"]);
  });

  // Fails if the run log is gone through once for each of them: asked for as often as status is, a
  // seat let go with its queue full would hold the local process up for seconds (review of #1009).
  it("a long run log, many given up: read twice, whatever there is", async (t) => {
    const { w, op, write } = await mine(t);
    await w.seat("full");
    for (let i = 0; i < 60; i++) await write("full", `n${i}`);
    ok(await op.request("seat.unregister", { seat: "full" }));
    const log = db(w.store);
    let reads = 0;
    const counted = new Proxy(log, {
      get: (d, k) =>
        k === "prepare"
          ? (sql: string) => {
              reads++;
              // Nor inside of one: a read of the run log for each row.
              const plan = log
                .prepare(`EXPLAIN QUERY PLAN ${sql}`)
                .all(...(sql.match(/\?/g) ?? []).map(() => null));
              const of = plan.filter((p) =>
                /(SCAN|SEARCH) (events|e|h)\b/.test(String(p["detail"])),
              );
              assert.equal(of.length, 1, JSON.stringify(plan));
              assert.doesNotMatch(JSON.stringify(plan), /CORRELATED/);
              return d.prepare(sql);
            }
          : Reflect.get(d, k),
    });
    const got = notDelivered(counted, Date.now(), null);
    assert.deepEqual([got.count, got.messages.length, reads], [60, 20, 2]);
  });

  // Fails if what the local process writes as a reason is not known here any more.
  it("a reason not known: that it was not taken", () => {
    assert.equal(whyNot("rejected", null), "refused");
    assert.equal(whyNot("rejected", "the receiving device refused it: later_code"), "refused");
    assert.equal(whyNot("expired", null), "too_long");
  });
});
