import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ControlPlane, ControlView } from "@fluxvita/batolin/src/hub/control/plane.ts";
import type { DeliverPayload, QueueEvent } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { ulid } from "@fluxvita/batolin/src/ulid.ts";
import { A1, A2, env, NOW, rig } from "./relay-rig.ts";

// What leaves the relay's queues without being acknowledged (5.10): the items for a released
// name (its senders told `unregistered`), a revoked device's whole queue, and what is not
// acknowledged within the line's retention (`msg.expired` to its sender; notices silently).

const DAY = 24 * 60 * 60 * 1000;
type Rig = ReturnType<typeof rig>;

/** A connection of `device`'s, not ready (nothing pushed), for its acks and rejects. */
const linkOf = (r: Rig, device: string) => r.relay.connect(device, null, { push() {}, end() {} });

function send(r: Rig, over: Record<string, unknown> = {}): string {
  const id = ulid(NOW);
  assert.equal(r.relay.send(A1, env({ id, ...over })).accepted, true);
  return id;
}

/** What the relay has queued for `device`: kind, and what it says. */
function queued(r: Rig, device: string) {
  return r.items(device).map((i) => {
    const x = i as Record<string, unknown>;
    if (x["kind"] === "deliver") return ["deliver", (x as unknown as DeliverPayload).to];
    if (x["kind"] === "rejected") return ["rejected", x["seat"], x["reason"]];
    return ["expired", x["seats"]];
  });
}

describe("a released name (5.0, 5.10)", () => {
  // Fails if the items for a name unregistered, or held by a device that left the line, stay
  // queued; the item for several seats loses more than the released one; or the sender is
  // not told once per message and seat.
  it("its items go; each sender told unregistered", (t) => {
    const r = rig(t);
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "qa" });
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.a.>" });
    r.cp.subAdd(A2, { line: "team", seat: "qa", subject: "t.a.>" });
    const toOps = send(r);
    send(r, { subject: "t.a.x" });
    r.cp.nameUnregister(A2, { line: "team", kind: "seat", name: "ops" });
    assert.deepEqual(queued(r, "a2"), [["deliver", ["qa"]]], "qa keeps its part");
    assert.deepEqual(queued(r, "a1"), [
      ["rejected", "ops", "unregistered"],
      ["rejected", "ops", "unregistered"],
    ]);
    const ids = r
      .db()
      .prepare("SELECT message_id FROM items WHERE device = 'a1' ORDER BY seq")
      .all();
    assert.equal(ids[0]?.["message_id"], toOps);
    r.cp.setDeviceLines("a2", []);
    assert.deepEqual(queued(r, "a2"), [], "left the line: qa's item goes too");
    assert.equal(queued(r, "a1").length, 3);
  });

  // Fails if an item already pushed is reported to its sender as unregistered when its name
  // is released (the device may have taken it), or one never pushed is not.
  it("pushed already: cleared without a notice", (t) => {
    const r = rig(t);
    const a2 = r.relay.connect("a2", null, { push() {}, end() {} });
    r.relay.ready(a2);
    send(r);
    r.relay.disconnect(a2);
    const notPushed = send(r);
    r.cp.nameUnregister(A2, { line: "team", kind: "seat", name: "ops" });
    assert.deepEqual(queued(r, "a2"), []);
    assert.deepEqual(queued(r, "a1"), [["rejected", "ops", "unregistered"]]);
    const told = r.db().prepare("SELECT message_id FROM items WHERE device = 'a1'").get();
    assert.equal(told?.["message_id"], notPushed);
  });

  // Fails if releasing a name on one line clears what the same name holds on another line
  // (holder numbers count per line and name: both are 1 here).
  it("only on its own line", (t) => {
    const r = rig(t);
    r.cp.createLine("alice", { name: "side", rules: '{"version": 1}' });
    r.cp.setDeviceLines("a1", ["team", "side"]);
    r.cp.setDeviceLines("a2", ["team", "side"]);
    r.cp.nameRegister(A1, { line: "side", kind: "seat", name: "dev" });
    r.cp.nameRegister(A2, { line: "side", kind: "seat", name: "ops" });
    send(r, { line: "side" });
    r.cp.nameUnregister(A2, { line: "team", kind: "seat", name: "ops" });
    assert.deepEqual(queued(r, "a2"), [["deliver", ["ops"]]], "side's ops keeps its item");
  });

  // Fails if clearing a released name takes what a later holder of the name was sent (as it
  // would if the relay heard of the release late, after the name was registered again).
  it("only the old holder's: a later holder keeps its own", (t) => {
    const late: (() => void)[] = [];
    const deferred = (cp: ControlPlane): ControlView => ({
      snapshot: (l) => cp.snapshot(l),
      devicesOf: (l) => cp.devicesOf(l),
      deviceInfo: (d) => cp.deviceInfo(d),
      stableUser: (u) => cp.stableUser(u),
      ownerOf: (l) => cp.ownerOf(l),
      parties: (l) => cp.parties(l),
      onChange: (f) => cp.onChange(f),
      onReleased: (f) => cp.onReleased((l, rel) => late.push(() => f(l, rel))),
      onRevoked: (f) => cp.onRevoked(f),
      onCollaboratorRemoved: (f) => cp.onCollaboratorRemoved(f),
      onLineRemoved: (f) => cp.onLineRemoved(f),
    });
    const r = rig(t, { version: 1 }, { view: deferred });
    send(r);
    r.cp.nameUnregister(A2, { line: "team", kind: "seat", name: "ops" });
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "ops" });
    send(r);
    for (const f of late) f();
    assert.deepEqual(
      r.items("a2").map((i) => i.seq),
      [2],
      "the item for holder 2 stays",
    );
    assert.deepEqual(queued(r, "a1"), [["rejected", "ops", "unregistered"]]);
  });
});

describe("a revoked device (5.10 设备被吊销之后)", () => {
  // Fails if a revoked device's queue stays, its connection is not ended as revoked, it is
  // still pushed to, or the senders of what was queued for its names are not told.
  it("its queue goes whole; nothing more pushed; senders told", (t) => {
    const r = rig(t);
    const got: QueueEvent[] = [];
    send(r);
    const ended: string[] = [];
    const a2 = r.relay.connect("a2", null, {
      push: (e) => got.push(e),
      end: (reason) => ended.push(reason),
    });
    r.relay.ready(a2);
    assert.equal(got.length, 1);
    r.relay.reject(a2, { message_id: send(r), seat: "ops", reason: "not_allowed" });
    // A notice for a2 itself: a message of ops's that dev would not take.
    const fromOps = ulid(NOW);
    const ops = { kind: "seat", name: "ops", instance: "1.1" };
    assert.equal(
      r.relay.send(A2, env({ id: fromOps, subject: "seat.dev", from: ops })).accepted,
      true,
    );
    r.relay.reject(linkOf(r, "a1"), { message_id: fromOps, seat: "dev", reason: "not_allowed" });
    assert.equal(queued(r, "a2").at(-1)?.[0], "rejected");
    const pushed = got.length;
    r.cp.revokeDevice("a2");
    assert.deepEqual(r.items("a2"), [], "its own notices too");
    send(r, { subject: "t.a.x" });
    assert.equal(got.length, pushed, "nothing pushed after the revocation");
    assert.deepEqual(ended, ["revoked"], "its connection ends as revoked");
    assert.deepEqual(
      queued(r, "a1")
        .filter((q) => q[0] === "rejected")
        .map((q) => q[2]),
      // The first was pushed already (no notice: a2 may have taken it); the second's ops
      // rejected it already (told once per message and seat).
      ["not_allowed"],
    );
  });
});

describe("expiry (5.10 到期)", () => {
  // Fails if a msg.deliver not acknowledged within the line's retention stays, its sender is
  // not told which seats it missed, a notice going is told to anyone, a revoked sender is
  // told, or anything goes before its time.
  it("msg.expired to the sender, with its seats; notices go silently", (t) => {
    const r = rig(t);
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "qa" });
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.a.>" });
    r.cp.subAdd(A2, { line: "team", seat: "qa", subject: "t.a.>" });
    const id = send(r, { subject: "t.a.x" });
    // ops rejected it (and its device never acked): not told again as expired.
    r.relay.reject(linkOf(r, "a2"), { message_id: id, seat: "ops", reason: "not_allowed" });
    r.at(NOW + 14 * DAY - 1);
    r.relay.sweep();
    assert.equal(r.items("a2").length, 1, "not yet");
    r.at(NOW + 14 * DAY);
    r.relay.sweep();
    assert.deepEqual(queued(r, "a2"), []);
    assert.deepEqual(queued(r, "a1"), [["expired", ["qa"]]], "the rejected notice went silently");
    const told = r.db().prepare("SELECT message_id FROM items WHERE device = 'a1'").get();
    assert.equal(told?.["message_id"], id);
    r.at(NOW + 28 * DAY);
    r.relay.sweep();
    assert.deepEqual(queued(r, "a1"), [], "the expired notice in turn, silently");
    // Its only seat rejected it: no expired notice at all.
    const only = send(r, { ts: new Date(NOW + 28 * DAY).toISOString() });
    r.relay.reject(linkOf(r, "a2"), { message_id: only, seat: "ops", reason: "full" });
    r.at(NOW + 42 * DAY);
    r.relay.sweep();
    assert.deepEqual(queued(r, "a1"), [], "its rejected notice gone too, and no expired one");
  });

  // Fails if a dedup record does not last the line's retention as it was when the message was
  // taken (longer than 14 days; not moved by a later change), counted from the later of then
  // and the message's ts.
  it("a dedup record's expiry: fixed when taken, from the later of then and ts", (t) => {
    const r = rig(t);
    const count = () => r.db().prepare("SELECT count(*) AS n FROM sends").get()?.["n"];
    send(r, { ts: new Date(NOW + 2 * DAY).toISOString() });
    r.control().prepare("UPDATE lines SET retention_days = 30 WHERE name = 'team'").run();
    r.at(NOW + 16 * DAY - 1);
    r.relay.sweep();
    assert.equal(count(), 1, "ts was 2 days ahead: kept until then plus 14 days");
    r.at(NOW + 16 * DAY);
    r.relay.sweep();
    assert.equal(count(), 0, "the later 30 days do not apply to it");
  });

  // Fails if a line kept longer than 14 days loses its dedup records at 14 days (a retry
  // then would be taken as new).
  it("dedup records follow the line's retention", (t) => {
    const r = rig(t);
    r.control().prepare("UPDATE lines SET retention_days = 30 WHERE name = 'team'").run();
    const id = send(r);
    r.at(NOW + 20 * DAY);
    r.relay.sweep();
    assert.equal(r.items("a2").length, 1, "not expired at 20 days");
    assert.equal(r.db().prepare("SELECT count(*) AS n FROM sends").get()?.["n"], 1);
    r.at(NOW + 30 * DAY);
    r.relay.sweep();
    assert.equal(r.db().prepare("SELECT count(*) AS n FROM sends").get()?.["n"], 0);
    assert.ok(id);
  });

  // Fails if the notices of a sweep or a release wait for some later push to reach a sending
  // device that is connected.
  it("notices reach a connected sender at once", (t) => {
    const r = rig(t);
    const got: QueueEvent[] = [];
    const a1 = r.relay.connect("a1", null, { push: (e) => got.push(e), end() {} });
    r.relay.ready(a1);
    send(r);
    r.cp.nameUnregister(A2, { line: "team", kind: "seat", name: "ops" });
    assert.deepEqual(
      got.map((e) => e.event),
      ["msg.rejected"],
    );
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "ops" });
    send(r, { from: { kind: "seat", name: "dev", instance: "1.3" } });
    r.at(NOW + 14 * DAY);
    r.relay.sweep();
    assert.deepEqual(
      got.map((e) => e.event),
      ["msg.rejected", "msg.expired"],
    );
  });

  // Fails if a revoked sender is told its message expired.
  it("a revoked sender: not told", (t) => {
    const r = rig(t);
    send(r);
    r.cp.revokeDevice("a1");
    r.at(NOW + 15 * DAY);
    r.relay.sweep();
    assert.deepEqual(r.items("a1"), []);
    assert.deepEqual(r.items("a2"), []);
  });

  // Fails if dedup records (and the rejections of their messages) are dropped before the
  // line's retention, or kept after it.
  it("dedup records kept for the retention, then dropped", (t) => {
    const r = rig(t);
    const id = send(r);
    r.relay.reject(linkOf(r, "a2"), { message_id: id, seat: "ops", reason: "not_allowed" });
    const count = (table: string) =>
      r.db().prepare(`SELECT count(*) AS n FROM ${table}`).get()?.["n"];
    r.at(NOW + 14 * DAY - 1);
    r.relay.sweep();
    assert.equal(count("sends"), 1);
    assert.equal(count("rejects"), 1);
    assert.deepEqual(r.relay.send(A1, env({ id })), { accepted: true }, "still the first reply");
    r.at(NOW + 14 * DAY);
    r.relay.sweep();
    assert.equal(count("sends"), 0);
    assert.equal(count("rejects"), 0);
  });
});
