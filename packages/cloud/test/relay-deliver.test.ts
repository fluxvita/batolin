import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import type { ControlPlane, ControlView } from "@fluxvita/batolin/src/hub/control/plane.ts";
import type {
  DeliverPayload,
  Downlink,
  QueueEvent,
} from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { ulid } from "@fluxvita/batolin/src/ulid.ts";
import { A1, A2, env, NOW, rig } from "./relay-rig.ts";

// The relay's downward path (5.10 下行): a device's queue pushed in order with its queue id and
// sequence numbers once it is ready, where a reconnect goes on from, a new queue id realigning
// from the start, at most so many in flight, acks, a connection replaced or ended, a push or a
// check that fails, the check again before a push, and msg.reject.

type Rig = ReturnType<typeof rig>;

/**
 * `device` connected (and ready, unless told not to): what it is pushed, and whether the relay
 * ended the connection. `failNext` makes the next pushes throw, as a transport failing a frame.
 */
function connect(
  r: Rig,
  at: { id: string; seq: number } | null = null,
  device = "a2",
  o: { ready?: boolean } = {},
) {
  const got: QueueEvent[] = [];
  const ended: string[] = [];
  let fail = 0;
  const link = r.relay.connect(device, at, {
    push(e) {
      if (fail > 0) {
        fail--;
        throw new Error("frame failed");
      }
      got.push(e);
    },
    end: (reason) => ended.push(reason),
  });
  if (o.ready !== false) r.relay.ready(link);
  return {
    link,
    got,
    ended,
    queue: link.queue,
    seqs: () => got.map((e) => e.queue.seq),
    failNext(n = 1) {
      fail = n;
    },
  };
}

/** `n` messages from dev (to ops unless `over` says otherwise); their ids. */
function sendMany(r: Rig, n: number, over: Record<string, unknown> = {}): string[] {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = ulid(NOW);
    assert.equal(r.relay.send(A1, env({ id, body: `m${i}`, ...over })).accepted, true);
    ids.push(id);
  }
  return ids;
}

const code = (f: () => unknown): string => {
  try {
    f();
  } catch (err) {
    assert.ok(err instanceof ControlError, String(err));
    return err.code;
  }
  assert.fail("no error");
};

const rejectedOf = (got: QueueEvent[]) =>
  got.flatMap((e) => (e.event === "msg.rejected" ? [[e.seat, e.reason]] : []));

/** dev may no longer send to ops, nor ops take t.a: the team line's rules tighten. */
function tighten(r: Rig): void {
  r.control()
    .prepare("UPDATE line_rules SET text = ? WHERE line = 'team'")
    .run(
      JSON.stringify({
        version: 1,
        seats: [
          { match: ["ops"], subscribe: { deny: ["t.a.>"] } },
          { match: ["dev"], publish: { deny: ["seat.ops"] } },
        ],
      }),
    );
}

describe("pushed: in order, with the queue's position", () => {
  // Fails if a device is pushed before its sync.ready, is not pushed its queue in order, each
  // item without its queue id, sequence number, the line's version, the time accepted, its
  // seats and envelope; or an item queued while connected waits.
  it("from sync.ready on; msg.deliver as 5.10 gives it; new items pushed at once", (t) => {
    const r = rig(t);
    const [first] = sendMany(r, 2);
    const a2 = connect(r, null, "a2", { ready: false });
    assert.equal(a2.got.length, 0, "not before sync.ready");
    sendMany(r, 1);
    assert.equal(a2.got.length, 0, "nor when something new comes");
    r.relay.ready(a2.link);
    assert.equal(a2.got.length, 3);
    const e = a2.got[0] as Extract<QueueEvent, { event: "msg.deliver" }>;
    assert.equal(e.event, "msg.deliver");
    assert.deepEqual(e.queue, { id: a2.queue, seq: 1 });
    assert.equal(e.line_version, r.cp.snapshot("team")?.version);
    assert.equal(e.accepted_at, new Date(NOW).toISOString());
    assert.deepEqual(e.to, ["ops"]);
    assert.equal(e.envelope.id, first);
    assert.equal(e.envelope.body, "m0");
    sendMany(r, 1);
    assert.deepEqual(a2.seqs(), [1, 2, 3, 4]);
  });

  // Fails if anything is pushed while the relay is paused (a LAN hub handing over, 5.11), or
  // what waited is not pushed, in order, once it is resumed.
  it("paused: nothing pushed; resumed: all of it, in order", (t) => {
    let paused = true;
    const r = rig(t, { version: 1 }, { paused: () => paused });
    sendMany(r, 2);
    const a2 = connect(r);
    sendMany(r, 1);
    assert.equal(a2.got.length, 0, "nothing while paused");
    paused = false;
    r.relay.resume();
    assert.deepEqual(a2.seqs(), [1, 2, 3]);
  });

  // Fails if a device connecting with its queue position while the relay is paused (a LAN hub
  // handing over, 5.11) has what the position covers removed: its queue goes over as it is, and
  // the same position, given to the new hub, acknowledges it there.
  it("paused: a position given at connecting removes nothing", (t) => {
    let paused = false;
    const r = rig(t, { version: 1 }, { paused: () => paused });
    sendMany(r, 2);
    const first = connect(r);
    assert.deepEqual(first.seqs(), [1, 2]);
    paused = true;
    connect(r, { id: first.queue, seq: 2 });
    assert.deepEqual(
      r.items("a2").map((i) => i.seq),
      [1, 2],
      "kept while paused",
    );
    paused = false;
    connect(r, { id: first.queue, seq: 2 });
    assert.deepEqual(r.items("a2"), [], "removed once not paused");
  });

  // Fails if more than the cap are in flight, or an ack does not let more go.
  it("at most the cap in flight; an ack lets more go", (t) => {
    const r = rig(t, { version: 1 }, { inflight: 3 });
    sendMany(r, 5);
    const a2 = connect(r);
    assert.deepEqual(a2.seqs(), [1, 2, 3]);
    r.relay.ack(a2.link, { id: a2.queue, seq: 2 });
    assert.deepEqual(a2.seqs(), [1, 2, 3, 4, 5]);
  });
});

describe("acks and reconnects (5.10)", () => {
  // Fails if an ack does not remove what it covers, an ack for another queue id or past what
  // was pushed removes anything, or a reconnect at the acked position replays what was acked
  // or skips what was not.
  it("an ack removes up to its seq; a reconnect goes on after it", (t) => {
    const r = rig(t);
    sendMany(r, 4);
    const a2 = connect(r);
    r.relay.ack(a2.link, { id: "other.1", seq: 4 });
    r.relay.ack(a2.link, { id: a2.queue, seq: 9 });
    assert.equal(r.items("a2").length, 4, "ignored whole");
    r.relay.ack(a2.link, { id: a2.queue, seq: 2 });
    assert.deepEqual(
      r.items("a2").map((i) => i.seq),
      [3, 4],
    );
    r.relay.disconnect(a2.link);
    const again = connect(r, { id: a2.queue, seq: 3 });
    assert.equal(again.queue, a2.queue, "the same queue");
    assert.deepEqual(again.seqs(), [4], "after what it acknowledged");
    assert.deepEqual(
      r.items("a2").map((i) => i.seq),
      [4],
      "the position it came back with counts as an ack",
    );
  });

  // Fails if a reconnect with another queue id, a seq past the highest given, or none goes on
  // in the old queue instead of a new id from the start; or a restart keeps the queue id.
  it("another id, past the highest, none, a restart: a new id, from the start", (t) => {
    const r = rig(t);
    sendMany(r, 3);
    const a2 = connect(r);
    r.relay.ack(a2.link, { id: a2.queue, seq: 1 });
    const ids = new Set([a2.queue]);
    for (const at of [{ id: a2.queue, seq: 99 }, { id: "e9.1", seq: 1 }, null]) {
      const c = connect(r, at);
      assert.equal(ids.has(c.queue), false, `a new id for ${JSON.stringify(at)}`);
      ids.add(c.queue);
      assert.deepEqual(c.seqs(), [2, 3], "from the start of what is left");
    }
    const last = [...ids].at(-1) as string;
    r.reopen();
    const after = connect(r, { id: last, seq: 2 });
    assert.notEqual(after.queue, last);
    assert.deepEqual(after.seqs(), [2, 3], "not acked: pushed again");
  });

  // Fails if a reconnect at a seq past what was pushed under the queue id (though not past
  // the highest given) goes on there, taking items never pushed as acknowledged.
  it("past what was pushed: a new id; nothing taken as acknowledged", (t) => {
    const r = rig(t, { version: 1 }, { inflight: 1 });
    sendMany(r, 3);
    const a2 = connect(r);
    assert.deepEqual(a2.seqs(), [1]);
    const again = connect(r, { id: a2.queue, seq: 3 });
    assert.notEqual(again.queue, a2.queue);
    assert.deepEqual(again.seqs(), [1]);
    assert.equal(r.items("a2").length, 3);
  });

  // Fails if what was pushed under an earlier queue id lets a reconnect resume under a new one.
  it("a new id: nothing pushed under it yet", (t) => {
    const r = rig(t);
    sendMany(r, 3);
    const a2 = connect(r);
    const fresh = connect(r, null, "a2", { ready: false });
    const again = connect(r, { id: fresh.queue, seq: 2 });
    assert.notEqual(again.queue, fresh.queue);
    assert.deepEqual(again.seqs(), [1, 2, 3]);
    assert.ok(a2.queue);
  });

  // Fails if pushing to a connection replaced by a newer one goes on, or what arrives late on
  // the old one (an ack, a reject, a disconnect) acts on the new one, even under the same
  // queue id.
  it("one connection per device: the newer takes over; the older's frames dropped", (t) => {
    const r = rig(t);
    const [, id] = sendMany(r, 3);
    const a1 = connect(r, null, "a1");
    const old = connect(r);
    r.relay.ack(old.link, { id: old.queue, seq: 1 });
    const fresh = connect(r, { id: old.queue, seq: 1 });
    assert.equal(fresh.queue, old.queue, "resumed: the same queue id");
    r.relay.ack(old.link, { id: old.queue, seq: 3 });
    assert.equal(r.items("a2").length, 2, "the old connection's ack: dropped");
    assert.equal(r.relay.reject(old.link, { message_id: id, seat: "ops", reason: "x" }), null);
    assert.deepEqual(rejectedOf(a1.got), [], "the old connection's reject: dropped");
    r.relay.disconnect(old.link);
    sendMany(r, 1);
    assert.deepEqual(fresh.seqs(), [2, 3, 4]);
    assert.equal(old.got.length, 3, "nothing more on the old one");
    r.relay.disconnect(fresh.link);
    sendMany(r, 1);
    assert.equal(fresh.got.length, 3, "disconnected: nothing pushed");
  });

  // Fails if the older connection is not ended as replaced, or a queue id this start never
  // gave (its generation 0) resumes.
  it("the older ends as replaced; an id never given does not resume", (t) => {
    const r = rig(t);
    sendMany(r, 1);
    const never = connect(r, { id: "e1.0", seq: 0 });
    assert.notEqual(never.queue, "e1.0");
    const newer = connect(r, { id: never.queue, seq: 1 });
    assert.deepEqual(never.ended, ["replaced"]);
    assert.deepEqual(newer.ended, []);
  });

  // Fails if a sink acking from inside its push stalls the queue (the ack taken as past what
  // was pushed), pushes the same item again, or is pushed to from a second loop inside the
  // first (pushes nested in pushes: the stack grows with the queue).
  it("a sink acking from inside its push: everything once, in order", (t) => {
    for (const [lag, inflight] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      const r = rig(t, { version: 1 }, { inflight });
      sendMany(r, 4);
      const seqs: number[] = [];
      let depth = 0;
      let deepest = 0;
      let link: Downlink | null = null;
      link = r.relay.connect("a2", null, {
        push(e) {
          deepest = Math.max(deepest, ++depth);
          seqs.push(e.queue.seq);
          // Ack this item, or the one before it.
          const seq = e.queue.seq - lag;
          if (link !== null && seq > 0) r.relay.ack(link, { id: e.queue.id, seq });
          depth--;
        },
        end() {},
      });
      r.relay.ready(link);
      assert.deepEqual(seqs, [1, 2, 3, 4], `acking ${lag} behind, ${inflight} in flight`);
      assert.equal(deepest, 1, "no push inside a push");
    }
  });

  // Fails if a newer connection made ready from inside the older's push is not pushed to
  // (held up by the older's push loop).
  it("a newer connection made ready inside the older's push: pushed to", (t) => {
    const r = rig(t);
    sendMany(r, 2);
    const fresh: QueueEvent[] = [];
    let done = false;
    const old = r.relay.connect("a2", null, {
      push() {
        if (done) return;
        done = true;
        const link = r.relay.connect("a2", null, { push: (e) => fresh.push(e), end() {} });
        r.relay.ready(link);
      },
      end() {},
    });
    r.relay.ready(old);
    assert.deepEqual(
      fresh.map((e) => e.queue.seq),
      [1, 2],
    );
  });

  // Fails if a connection replaced from inside a push keeps being pushed to.
  it("replaced while pushing: the older stops at once", (t) => {
    const r = rig(t);
    sendMany(r, 3);
    let newer: Downlink | null = null;
    const old: QueueEvent[] = [];
    const link = r.relay.connect("a2", null, {
      push(e) {
        old.push(e);
        if (newer === null) newer = r.relay.connect("a2", null, { push() {}, end() {} });
      },
      end() {},
    });
    r.relay.ready(link);
    assert.equal(old.length, 1);
  });
});

describe("a push or a check that fails (5.10: nothing skipped)", () => {
  // Fails if an item whose push failed is skipped on that connection, so that a later ack
  // removes it unseen (the connection is to end, and the reconnect bring it again), or is
  // checked again then: it was marked as pushed before its push.
  it("a push fails: the connection ends; the item comes again", (t) => {
    const r = rig(t);
    const a2 = connect(r);
    a2.failNext();
    sendMany(r, 1);
    assert.deepEqual(a2.ended, ["internal"]);
    sendMany(r, 2);
    assert.deepEqual(a2.seqs(), [], "nothing more on the ended connection");
    r.relay.ack(a2.link, { id: a2.queue, seq: 3 });
    assert.equal(r.items("a2").length, 3, "its ack: dropped");
    const again = connect(r, { id: a2.queue, seq: 0 }, "a2", { ready: false });
    // The first was marked as pushed before its push failed: it goes again as it was (the
    // device checks it). The others were never pushed, so they are checked: the rules now
    // refuse them.
    tighten(r);
    r.relay.ready(again.link);
    assert.deepEqual(again.seqs(), [1]);
  });

  // Fails if an item whose check before the push failed (the control plane not answering) is
  // skipped.
  it("the check fails: the connection ends; the item comes again", (t) => {
    let boom = false;
    const flaky = (cp: ControlPlane): ControlView => ({
      snapshot: (l) => {
        if (boom) {
          boom = false;
          throw new Error("snapshot failed");
        }
        return cp.snapshot(l);
      },
      devicesOf: (l) => cp.devicesOf(l),
      deviceInfo: (d) => cp.deviceInfo(d),
      stableUser: (u) => cp.stableUser(u),
      ownerOf: (l) => cp.ownerOf(l),
      parties: (l) => cp.parties(l),
      onChange: (f) => cp.onChange(f),
      onReleased: (f) => cp.onReleased(f),
      onRevoked: (f) => cp.onRevoked(f),
      onCollaboratorRemoved: (f) => cp.onCollaboratorRemoved(f),
      onLineRemoved: (f) => cp.onLineRemoved(f),
    });
    const r = rig(t, { version: 1 }, { view: flaky });
    sendMany(r, 2);
    boom = true;
    const a2 = connect(r);
    assert.deepEqual(a2.ended, ["internal"]);
    assert.deepEqual(a2.seqs(), []);
    const again = connect(r, { id: a2.queue, seq: 0 });
    assert.deepEqual(again.seqs(), [1, 2]);
  });
});

describe("checked again before a push (5.10)", () => {
  // Fails if an item for a name released and registered again (a new holder) is pushed to
  // the new holder, or one the rules no longer allow is pushed; or the sender is not told
  // (unregistered, not_allowed) once.
  it("a new holder, tighter rules: not pushed; the sender told", (t) => {
    const r = rig(t);
    sendMany(r, 1);
    r.cp.nameUnregister(A2, { line: "team", kind: "seat", name: "ops" });
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "ops" });
    sendMany(r, 1);
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.a.>" });
    sendMany(r, 1, { subject: "t.a.x" });
    tighten(r);
    const a1 = connect(r, null, "a1");
    const a2 = connect(r);
    assert.deepEqual(a2.got, [], "none is pushed");
    assert.deepEqual(r.items("a2"), [], "and all are gone");
    assert.deepEqual(rejectedOf(a1.got), [
      ["ops", "unregistered"],
      ["ops", "not_allowed"],
      ["ops", "not_allowed"],
    ]);
  });

  // Fails if what is left of an item after a seat is dropped is not kept, or the sender is
  // told twice for one message and seat (a device that rejects it before it is pushed, then
  // the check when it is).
  it("a seat dropped stays dropped; one notice per message and seat", (t) => {
    const r = rig(t);
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "qa" });
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.a.>" });
    r.cp.subAdd(A2, { line: "team", seat: "qa", subject: "t.a.>" });
    sendMany(r, 1, { subject: "t.a.x" });
    const [toOps] = sendMany(r, 1);
    const a1 = connect(r, null, "a1");
    const a2 = connect(r, null, "a2", { ready: false });
    assert.equal(r.relay.reject(a2.link, { message_id: toOps, seat: "ops", reason: "full" }), null);
    tighten(r);
    r.relay.ready(a2.link);
    const item = r.items("a2")[0] as unknown as DeliverPayload;
    assert.deepEqual(item.to, ["qa"], "kept without ops");
    const tos = (got: QueueEvent[]) => got.map((e) => (e.event === "msg.deliver" ? e.to : e.event));
    assert.deepEqual(tos(a2.got), [["qa"]]);
    assert.deepEqual(rejectedOf(a1.got), [
      ["ops", "full"],
      ["ops", "not_allowed"],
    ]);
  });

  // Fails if an item pushed once is checked again when pushed again (the device may hold it
  // with only its ack lost; it checks again itself, 5.3): it is to come as it was, with the
  // line version it was pushed at, and its sender told nothing; after a restart too.
  it("pushed once: pushed again as it was, also after a restart", (t) => {
    const r = rig(t);
    sendMany(r, 1);
    const a1 = connect(r, null, "a1");
    const a2 = connect(r);
    const first = a2.got[0] as Extract<QueueEvent, { event: "msg.deliver" }>;
    r.relay.disconnect(a2.link);
    tighten(r);
    r.control().prepare("UPDATE lines SET version = version + 1 WHERE name = 'team'").run();
    const again = connect(r, { id: a2.queue, seq: 0 });
    assert.deepEqual(again.got, [first]);
    r.reopen();
    const after = connect(r, { id: a2.queue, seq: 0 });
    const replay = after.got[0] as Extract<QueueEvent, { event: "msg.deliver" }>;
    assert.notEqual(after.queue, a2.queue, "a new queue id after the restart");
    assert.deepEqual({ ...replay, queue: first.queue }, first);
    assert.deepEqual(rejectedOf(a1.got), []);
  });
});

describe("msg.reject (5.10)", () => {
  // Fails if a reject does not tell the sender (msg.rejected, with the seat and reason), tells
  // it twice for the same message and seat (also after a restart), takes a seat not the
  // device's, or tells anyone of a message not queued for that seat on that device (not one
  // of its recipients, unknown, or refused by the relay).
  it("the sender told once; not_owner; not queued for it: ok, no one told", (t) => {
    const r = rig(t);
    r.cp.nameRegister(A2, { line: "team", kind: "seat", name: "qa" });
    const [id] = sendMany(r, 1);
    const a1 = connect(r, null, "a1");
    const a2 = connect(r, null, "a2", { ready: false });
    const rej = { message_id: id, seat: "ops", reason: "not_allowed" };
    assert.equal(
      code(() => r.relay.reject(a1.link, rej)),
      "not_owner",
    );
    assert.equal(r.relay.reject(a2.link, { ...rej, seat: "qa" }), null);
    assert.equal(r.relay.reject(a2.link, rej), null);
    assert.equal(r.relay.reject(a2.link, rej), null);
    assert.deepEqual(rejectedOf(a1.got), [["ops", "not_allowed"]], "qa: not a recipient");
    r.reopen();
    const a2b = connect(r, null, "a2", { ready: false });
    assert.equal(r.relay.reject(a2b.link, rej), null);
    const after = connect(r, null, "a1");
    assert.equal(after.got.length, 1, "queued once, pushed again after the restart");
    assert.deepEqual(after.got[0], {
      event: "msg.rejected",
      queue: after.got[0]?.queue,
      message_id: id,
      seat: "ops",
      reason: "not_allowed",
    });
    assert.equal(r.relay.reject(a2b.link, { ...rej, message_id: ulid(NOW) }), null);
    const refused = ulid(NOW);
    assert.equal(r.relay.send(A1, env({ id: refused, subject: "seat.nobody" })).accepted, false);
    assert.equal(r.relay.reject(a2b.link, { ...rej, message_id: refused }), null);
    assert.equal(r.items("a1").length, 1, "unknown or refused messages: no one told");
    for (const bad of [
      { message_id: "x" },
      { seat: "Not A Name" },
      { reason: "" },
      { reason: 1 },
    ]) {
      assert.equal(
        code(() => r.relay.reject(a2b.link, { ...rej, ...bad })),
        "bad_request",
      );
    }
  });

  // Fails if a revoked sender is still told.
  it("a revoked sender: not told", (t) => {
    const r = rig(t);
    const [id] = sendMany(r, 1);
    const a2 = connect(r, null, "a2", { ready: false });
    r.cp.revokeDevice("a1");
    assert.equal(r.relay.reject(a2.link, { message_id: id, seat: "ops", reason: "x" }), null);
    assert.equal(r.items("a1").length, 0);
  });
});
