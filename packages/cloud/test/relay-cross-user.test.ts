// Across users (6.2, decision 0019), the relay's and the control plane's side: a message reaches
// another user's seat only where `open` lets it, for `seat.<x>` and Threads alike; fallback
// subscriptions are worked out for each user apart, after the publisher's own seat and the
// seats it cannot reach are taken out; a collaborator's names publish by their grants entry; the
// check before a push looks at all of this again; and a user sees another user's seat (its
// status, its follows, `$sys.seat.<x>`) only where they may (the owner every one).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import type { DeliverPayload, QueueEvent } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { ulid } from "@fluxvita/batolin/src/ulid.ts";
import { A1, A2, B1, env, NOW, reason, rig } from "./relay-rig.ts";

type Rig = ReturnType<typeof rig>;

/** team's rules replaced, as a confirmed line.rules would (the checks included). */
function setRules(r: Rig, rules: object): void {
  const base = (
    r.control().prepare("SELECT rules_version FROM lines WHERE name = 'team'").get() as {
      rules_version: string;
    }
  ).rules_version;
  r.cp.inTransaction((ops) =>
    ops.changeRules("alice", { line: "team", base, rules: JSON.stringify(rules) }),
  );
}

/** bob's grant: his seats publish to seats and to t.b.> (the default is seat.* only). */
const BOB = { user: "corp:bob", publish: { allow: ["seat.*", "t.b.>", "t.c.>"] } };
/** dev may reach bobs, and bobs may reach dev. */
const OPEN = [
  { from: { match: ["dev"] }, to: { user: "corp:bob", match: ["bobs"] } },
  { from: { user: "corp:bob", match: ["bobs"] }, to: { match: ["dev"] } },
];

const send = (r: Rig, over: Record<string, unknown>, c = A1) =>
  r.relay.send(c, env({ id: ulid(NOW), ...over }));
const fromBob = { from: { kind: "seat", name: "bobs", instance: "1.1" } };
const to = (r: Rig, device: string) =>
  r.items(device).map((i) => (i as unknown as DeliverPayload).to);

/** The ControlError's message `f` throws. */
const message = (f: () => unknown) => {
  try {
    f();
  } catch (err) {
    if (err instanceof ControlError) return err.message;
    throw err;
  }
  assert.fail("no error");
};

const code = (f: () => unknown) => {
  try {
    f();
  } catch (err) {
    if (err instanceof ControlError) return err.code;
    throw err;
  }
  assert.fail("no error");
};

describe("msg.send across users (6.2)", () => {
  // Fails if seat.<x> of another user is reached without an open entry from the sender to it, or
  // not reached with one; or if the refusal tells a seat not opened from one not registered.
  it("seat.<x>: only where open lets it", (t) => {
    const r = rig(t);
    setRules(r, { version: 3, grants: [BOB] });
    const closed = send(r, { subject: "seat.bobs" });
    assert.equal(reason(closed), "not_allowed");
    const none = send(r, { subject: "seat.nobody" });
    assert.equal(
      (closed as { message?: string }).message?.replace("bobs", "x"),
      (none as { message?: string }).message?.replace("nobody", "x"),
    );
    assert.equal(reason(send(r, { subject: "seat.dev", ...fromBob }, B1)), "not_allowed");
    setRules(r, { version: 3, grants: [BOB], open: OPEN });
    assert.equal(reason(send(r, { subject: "seat.bobs" })), "accepted");
    assert.deepEqual(to(r, "b1"), [["bobs"]]);
    assert.equal(reason(send(r, { subject: "seat.dev", ...fromBob }, B1)), "accepted");
    assert.deepEqual(to(r, "a1"), [["dev"]]);
    // ops is not opened to bob: still not reached.
    assert.equal(reason(send(r, { subject: "seat.ops", ...fromBob }, B1)), "not_allowed");
  });

  // Fails if a Thread reaches another user's subscriber without an open entry; if one user's
  // normal subscription keeps another user's fallback from getting it (each user apart); if the
  // publisher's own subscription counts as a normal one; or if a seat it cannot reach counts.
  it("a Thread: reached seats only, fallback for each user apart", (t) => {
    const r = rig(t);
    setRules(r, { version: 3, grants: [BOB] });
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.c.>" });
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "t.c.>", fallback: true });
    send(r, { subject: "t.c.x" });
    assert.deepEqual(to(r, "a2"), [["ops"]]);
    assert.deepEqual(to(r, "b1"), [], "not opened: bob's fallback does not get it");
    setRules(r, { version: 3, grants: [BOB], open: OPEN });
    send(r, { subject: "t.c.y" });
    assert.deepEqual(to(r, "a2").at(-1), ["ops"]);
    assert.deepEqual(to(r, "b1"), [["bobs"]], "alice's normal one does not take bob's fallback");
    // From bob: ops is not reached; dev is, but dev's normal subscription comes after; bob's own
    // seat never counts for itself.
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "t.b.>", fallback: true });
    r.cp.subAdd(A2, { line: "team", seat: "ops", subject: "t.b.>" });
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "t.b.>" });
    const a1 = to(r, "a1").length;
    const a2 = to(r, "a2").length;
    const b1 = to(r, "b1").length;
    assert.equal(reason(send(r, { subject: "t.b.x", ...fromBob }, B1)), "accepted");
    assert.deepEqual(to(r, "a1").slice(a1), [["dev"]], "ops not reachable: dev's fallback gets it");
    assert.equal(to(r, "a2").length, a2, "ops not opened to bob");
    assert.equal(to(r, "b1").length, b1, "not to bob's own seat");
  });

  // Fails if a collaborator's seat publishes to a Thread their grants entry does not list (the
  // owner's keys, here none, would let anything), or cannot to one it does.
  it("a collaborator's names publish by their grants entry", (t) => {
    const r = rig(t);
    setRules(r, { version: 3, grants: [{ user: "corp:bob" }] });
    assert.equal(reason(send(r, { subject: "t.b.x", ...fromBob }, B1)), "not_allowed");
    setRules(r, { version: 3, grants: [BOB] });
    assert.equal(reason(send(r, { subject: "t.b.x", ...fromBob }, B1)), "accepted");
  });

  // Fails if the check before a push does not look at open again: a message queued for bob while
  // dev was opened to him, and the opening taken away before it is pushed, still reaches him.
  it("before the push: open looked at again", (t) => {
    const r = rig(t);
    setRules(r, { version: 3, grants: [BOB], open: OPEN });
    assert.equal(reason(send(r, { subject: "seat.bobs" })), "accepted");
    setRules(r, { version: 3, grants: [BOB] });
    const got: QueueEvent[] = [];
    const link = r.relay.connect("b1", null, { push: (e) => got.push(e), end: () => {} });
    r.relay.ready(link);
    assert.deepEqual(
      got.filter((e) => e.event === "msg.deliver"),
      [],
      "not delivered",
    );
    assert.deepEqual(r.items("a1").at(-1)?.kind, "rejected", "the sender told");
  });
});

describe("what several of another user's hold of a queue (4.10, 5.10)", () => {
  // Fails if several seats of another user's together fill the queue of a seat whose computer is
  // off, so that neither its own user's seats nor their person get in; or if one's
  // own are counted with them.
  it("half at most, by count and by bytes; its own user's and their person get in", (t) => {
    const open = [
      { from: { user: "corp:bob", match: [{ prefix: "bobs" }] }, to: { match: ["dev"] } },
    ];
    for (const limits of [{ queue_messages: 8 }, { queue_bytes: 6000 }]) {
      const r = rig(t);
      setRules(r, { version: 3, grants: [BOB], open, limits });
      r.cp.nameRegister(B1, { line: "team", kind: "seat", name: "bobs2" });
      const body = "queue_bytes" in limits ? "x".repeat(400) : "x";
      const from = (name: string, c = B1) =>
        reason(
          send(r, { subject: "seat.dev", from: { kind: "seat", name, instance: "1.1" }, body }, c),
        );
      // One's own first: they take nothing of the half that is others'.
      assert.deepEqual([from("ops", A2), from("ops", A2)], ["accepted", "accepted"]);
      const one = [from("bobs"), from("bobs"), from("bobs")];
      const two = [from("bobs2"), from("bobs2"), from("bobs2")];
      assert.deepEqual(one, ["accepted", "accepted", "accepted"]);
      assert.equal(two.at(-1), "queue_full");
      const theirs = [...one, ...two].filter((x) => x === "accepted").length;
      assert.ok(theirs >= 4 && theirs < 6, String(theirs));
      assert.equal(from("bobs"), "queue_full");
      assert.equal(from("ops", A2), "accepted");
    }
  });
});

describe("seeing another user's seats (6.2)", () => {
  // Fails if the owner does not see a collaborator's seat; if a collaborator sees one of the
  // owner's without an open entry between them, or is told it exists; or does not see it with
  // one.
  it("status.get: the owner every seat, a collaborator theirs and what is opened", (t) => {
    const r = rig(t);
    setRules(r, { version: 3, grants: [BOB] });
    assert.equal(r.cp.statusGet(A1, { line: "team", seat: "bobs" }).state, "unknown");
    assert.equal(
      code(() => r.cp.statusGet(B1, { line: "team", seat: "dev" })),
      "not_found",
    );
    assert.equal(
      code(() => r.cp.statusGet(B1, { line: "team", seat: "nobody" })),
      "not_found",
    );
    // Said alike, but for the name asked about.
    assert.equal(
      message(() => r.cp.statusGet(B1, { line: "team", seat: "dev" })).replace("dev", "X"),
      message(() => r.cp.statusGet(B1, { line: "team", seat: "nobody" })).replace("nobody", "X"),
    );
    setRules(r, { version: 3, grants: [BOB], open: OPEN });
    assert.equal(r.cp.statusGet(B1, { line: "team", seat: "dev" }).state, "unknown");
    assert.equal(
      code(() => r.cp.statusGet(B1, { line: "team", seat: "ops" })),
      "not_found",
    );
  });

  // Fails if a follow of a seat the follower no longer sees (the opening taken away) goes on, or
  // ends otherwise than a released seat's (unknown, then released), telling it apart.
  it("status.follow: ended as if gone when no longer seen", (t) => {
    const r = rig(t);
    setRules(r, { version: 3, grants: [BOB], open: OPEN });
    const seen: string[] = [];
    r.cp.statusFollow(
      B1,
      { line: "team", seat: "dev" },
      { status: (s) => seen.push(s.state), end: (why) => seen.push(`end:${why}`) },
    );
    setRules(r, { version: 3, grants: [BOB] });
    assert.deepEqual(seen.slice(-2), ["unknown", "end:released"]);
  });

  // Fails if a collaborator subscribes to the state of a seat they do not see (not telling
  // whether it exists), or cannot to one they see or to a name in their own range, registered
  // or not (one may follow a seat before it is registered); or if the owner cannot to any.
  it("sub.add $sys.seat.<x>: seats the user sees, and their own names", (t) => {
    const r = rig(t);
    setRules(r, {
      version: 3,
      grants: [{ ...BOB, subscribe: { allow: ["$sys.seat.*"] } }],
    });
    const add = (c: typeof A1, seat: string, subject: string) =>
      code(() => r.cp.subAdd(c, { line: "team", seat, subject }));
    assert.equal(add(B1, "bobs", "$sys.seat.dev"), "not_allowed");
    assert.equal(add(B1, "bobs", "$sys.seat.nobody"), "not_allowed");
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "$sys.seat.bobs-2" });
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "$sys.seat.bobs" });
    r.cp.subAdd(A1, { line: "team", seat: "dev", subject: "$sys.seat.bobs-9" });
    assert.equal(add(B1, "bobs", "$sys.seat.dex"), "not_allowed");
    setRules(r, {
      version: 3,
      grants: [{ ...BOB, subscribe: { allow: ["$sys.seat.*"] } }],
      open: [...OPEN, { from: { user: "corp:bob", match: ["bobs"] }, to: { match: ["dex"] } }],
    });
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "$sys.seat.dev" });
    // Opened and not registered yet: followed ahead of it.
    r.cp.subAdd(B1, { line: "team", seat: "bobs", subject: "$sys.seat.dex" });
  });
});

describe("name.register: only the owner's and collaborators' devices (5.10)", () => {
  // Fails if a device on the line whose user is neither the owner nor a collaborator now (one
  // put there past device.lines, or a collaborator removed while still connected) registers a
  // name, any name: as the owner's, outside every prefix, or within their former prefix.
  it("anyone else registers nothing, told as any refusal", (t) => {
    const r = rig(t);
    r.cp.addUser("carol");
    r.cp.addDevice({ id: "c1", user: "carol", name: "carols" });
    r.control().prepare("INSERT INTO device_lines (device, line) VALUES ('c1', 'team')").run();
    const C1 = { device: "c1", user: "carol", rulesVersions: [1, 2, 3] };
    const reg = (c: typeof C1, name: string) =>
      code(() => r.cp.nameRegister(c, { line: "team", kind: "seat", name }));
    assert.equal(reg(C1, "carol-dev"), "not_allowed");
    // bob off the list, his device still on the line.
    r.control().prepare("DELETE FROM collaborators WHERE user_id = 'bob'").run();
    assert.equal(reg({ ...B1, rulesVersions: [1, 2, 3] }, "bobs-2"), "not_allowed");
    assert.equal(reg({ ...B1, rulesVersions: [1, 2, 3] }, "elsewhere"), "not_allowed");
  });
});
