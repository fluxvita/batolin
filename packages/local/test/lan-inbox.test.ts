import assert from "node:assert/strict";
import { it } from "node:test";
import { LanInbox } from "../src/cloud/lan-inbox.ts";

// The decision inbox's counts on a LAN hub (4.14 cloud.joins_waiting, cloud.inbox_rev; 5.11).

const settle = () => new Promise((r) => setImmediate(r));

// Fails if joins_waiting is not join.list's length (asked when connected and on joins.changed),
// inbox_rev is not bumped on each proposals.changed and joins.changed (proposals.changed left to
// the next handler), changes are not told, or either is given off a LAN hub.
it("joins_waiting from join.list; inbox_rev bumped; null off LAN", async () => {
  let lan = true;
  let joins = [{}, {}];
  let told = 0;
  const asked: string[] = [];
  const i = new LanInbox({
    request: async (op) => {
      asked.push(op);
      return { ok: true, result: joins };
    },
    lan: () => lan,
    log: () => {},
    changed: () => told++,
  });
  assert.deepEqual([i.joinsWaiting(), i.inboxRev()], [null, 0]);
  i.state("connected");
  await settle();
  assert.deepEqual([i.joinsWaiting(), i.inboxRev()], [2, 1]);
  assert.equal(i.event({ event: "proposals.changed" }), false, "left to Confirmable");
  assert.equal(i.inboxRev(), 2);
  joins = [{}];
  assert.equal(i.event({ event: "joins.changed" }), true);
  await settle();
  assert.deepEqual([i.joinsWaiting(), i.inboxRev()], [1, 3]);
  assert.deepEqual(asked, ["join.list", "join.list"]);
  assert.ok(told >= 4, String(told));
  i.state("offline");
  assert.equal(i.joinsWaiting(), null, "not known while not connected");
  lan = false;
  assert.deepEqual([i.joinsWaiting(), i.inboxRev()], [null, null]);
  assert.equal(i.event({ event: "something.else" }), false);
});
