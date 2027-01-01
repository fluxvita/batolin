// Messages refused one after another for the same reason (4.6 `message_rejected`, #1153): what waits
// to be told to their sender is one notice, which counts them.

import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { notice, refusedIn } from "../src/local/format.ts";
import type { Store } from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";
import { ok, world } from "./world.ts";

async function rig(t: TestContext) {
  const w = await world(t);
  const dev = await w.seat("dev");
  const { messages, delivery } = w.local;
  assert.ok(messages && delivery);
  /** dev's message to `to` is refused there; its id. */
  const refused = (to = "far", reason = "queue_full", after = () => {}) => {
    const id = ulid();
    w.store.accept({
      ...{ id, line: "default", ts: new Date().toISOString(), subject: `seat.${to}`, body: "x" },
      ...{ from: { kind: "seat", name: "dev", instance: "1.1" }, origin: "session" },
      ...{ deliver: "turn", reply_to: null, refs: [], sig: null },
    } as NonNullable<ReturnType<Store["getMessage"]>>);
    w.store.transaction(() => {
      messages.relayReport("rejected", id, [to], reason);
      after();
    });
    return id;
  };
  const waiting = () =>
    w.store.messaging
      .queueOf("default", "dev", ["queued"])
      .map((d) => ({ ...d, body: w.store.getMessage(d.messageId)?.body ?? "" }));
  const take = async () =>
    (ok(await dev.request("inbox.take", { at: "turn_start" }))["batches"] as { text: string }[])
      .map((b) => b.text)
      .join("\n");
  return { w, messages, delivery, refused, waiting, take };
}

describe("messages refused for one reason", () => {
  // Fails if each is told of by itself, one is not counted, or the first or last is another; if what
  // is refused elsewhere or for something else is counted with them; if the run log leaves any out;
  // or if each that comes puts off the time the notice has waited since.
  it("are one notice while it waits, and a line each in the run log", async (t) => {
    const r = await rig(t);
    const first = r.refused();
    assert.equal(
      r.waiting()[0]?.body,
      `message ${first} was refused for seat far (queue_full); it will not be delivered there\n`,
    );
    const since = r.waiting()[0]?.queuedAt;
    await new Promise((res) => setTimeout(res, 5));
    let last = "";
    for (let n = 1; n < 200; n++) last = r.refused();
    const other = r.refused("near");
    const why = r.refused("far", "not_allowed");
    const [one, ...rest] = r.waiting();
    assert.equal(
      one?.body,
      `200 messages for seat far were refused (queue_full), the first ${first}, the last ${last}; ` +
        "they will not be delivered there, and are not sent again by themselves. batolin log has " +
        "each of them. Do not send them again one by one: wait, then put what still matters into " +
        "one message\n",
    );
    assert.equal(one?.queuedAt, since);
    assert.deepEqual(
      rest.map((d) => d.body.split(" ")[1]),
      [other, why],
    );
    const log = r.w.store.events().filter((e) => e.type === "rejected");
    assert.equal(new Set(log.map((e) => e.message_id)).size, 202);
  });

  // Fails if one refused just as the notice goes to the session is counted in that one, which the
  // session has without it; or in the next one together with those it was told of.
  it("one that comes as the notice goes out is told of in another, once", async (t) => {
    const r = await rig(t);
    r.refused();
    r.refused();
    const { reserved } = r.delivery as unknown as { reserved: Set<string> };
    const add = reserved.add.bind(reserved);
    let late = "";
    reserved.add = (k) => {
      const all = add(k);
      if (late === "") late = r.refused();
      return all;
    };
    const given = await r.take();
    assert.notEqual(late, "");
    assert.match(given, /2 messages for seat far were refused/);
    assert.ok(!given.includes(late));
    const next = await r.take();
    assert.match(next, new RegExp(`message ${late} was refused for seat far`));
    assert.doesNotMatch(next, /messages for seat/);
    r.refused();
    assert.match(r.waiting()[0]?.body ?? "", /^message /, "nothing of those told of already");
  });

  // Fails if a notice that did not get into the session at its first try is replaced: its tries are
  // counted by it, and it may be there after all.
  it("one tried already stays as it is, and what comes then is told of in another", async (t) => {
    const r = await rig(t);
    const first = r.refused();
    const { db } = r.w.store as unknown as { db: DatabaseSync };
    db.prepare("UPDATE deliveries SET attempts = 1 WHERE seat = 'dev'").run();
    const [tried] = r.waiting();
    r.refused();
    r.refused();
    const [one, other, ...more] = r.waiting();
    assert.deepEqual(one, tried);
    assert.match(one?.body ?? "", new RegExp(`^message ${first} `));
    assert.match(other?.body ?? "", /^2 messages /);
    assert.deepEqual(more, []);
  });

  // Fails if a process that ends between taking the one notice away and writing the other leaves
  // neither, or counts one that is then told of again.
  it("cut short: as it was, and counted once when it comes again", async (t) => {
    const r = await rig(t);
    r.refused();
    r.refused();
    const before = r.waiting();
    assert.throws(
      () =>
        r.refused("far", "queue_full", () => {
          throw new Error("cut short");
        }),
      /cut short/,
    );
    assert.deepEqual(r.waiting(), before);
    r.refused();
    assert.match(r.waiting()[0]?.body ?? "", /^3 messages /);
  });

  // Fails if what the relay itself refuses, naming no seat, is not counted together.
  it("refused by the hub itself: one notice as well", async (t) => {
    const r = await rig(t);
    for (const _ of [1, 2, 3]) {
      const id = r.refused("near", "not_joined");
      const message = r.w.store.getMessage(id);
      assert.ok(message);
      r.messages.relayOutcome({ kind: "rejected", message, reason: "queue_full" });
    }
    assert.deepEqual(
      r.waiting().map((d) => d.body.split(", the first")[0]),
      [
        "3 messages for seat near were refused (not_joined)",
        "3 messages were refused (queue_full)",
      ],
    );
  });

  // Fails if a notice is not read back as what it tells, or words of its own are taken for one.
  it("read back from the notice's own words", () => {
    const [id, last] = [ulid(), ulid()];
    const n = { kind: "message_rejected", seat: "dev", id, reason: "queue_full" } as const;
    const read = (more: object) => refusedIn(notice({ ...n, ...more }).body);
    const is = { count: 1, first: id, reason: "queue_full", recipient: undefined };
    assert.deepEqual(read({}), is);
    assert.deepEqual(read({ recipient: "qa" }), { ...is, recipient: "qa" });
    const more = { more: { count: 1200, last } };
    assert.deepEqual(read(more), { ...is, count: 1200 });
    assert.deepEqual(read({ ...more, recipient: "qa" }), { ...is, count: 1200, recipient: "qa" });
    // Without the advice that a full queue has after it.
    const other = { ...more, recipient: "qa", reason: "not_allowed" };
    assert.deepEqual(read(other), {
      ...is,
      ...{ count: 1200, recipient: "qa" },
      reason: "not_allowed",
    });
    for (const own of [
      { here: true },
      { recipient: "qa", reason: "unregistered" },
      { recipient: "qa", reason: "dropped" },
      { unopened: { line: "team", seat: "b-dev", user: "lan:b", waits: false } },
    ]) {
      assert.equal(read(own), null, JSON.stringify(own));
    }
  });
});
