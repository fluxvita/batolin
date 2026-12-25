// People in the relay (5.10 "人发出的消息与 person.<标识> 的路由与隔离", decision 0042): a person's
// message goes to a seat of their own only, on a device that reads envelope version 2; a seat's
// answer to every such device of its own user, for no seat; neither ever crosses users.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { DeliverPayload, QueueEvent } from "@fluxvita/batolin/src/hub/relay/relay.ts";
import { ulid } from "@fluxvita/batolin/src/ulid.ts";
import { INITIAL_LIMITS } from "@fluxvita/batolin-protocol/rules.ts";
import { A1, A2, B1, env, NOW, reason, rig as relayRig } from "./relay-rig.ts";

const ALICE = "person.corp_3aalice";
const BOB = "person.corp_3abob";
const OPEN = [
  { from: { match: ["dev"] }, to: { user: "corp:bob", match: ["bobs"] } },
  { from: { user: "corp:bob", match: ["bobs"] }, to: { match: ["dev", "ops"] } },
];
const NEW = [1, 2];
const PARTS = [1, 2, 3];

/** alice's a1 (dev) and a2 (ops), bob's b1 (bobs); each said in its hello what it reads. */
function rig(t: TestContext, reads: Record<string, number[] | undefined>, rules?: object) {
  const r = relayRig(t);
  r.control()
    .prepare("INSERT INTO user_ids (user_id, stable, name) VALUES ('alice', 'corp:alice', NULL)")
    .run();
  // Set once bob is a collaborator, as his grant needs.
  if (rules !== undefined) {
    const { rules_version: base } = r
      .control()
      .prepare("SELECT rules_version FROM lines WHERE name = 'team'")
      .get() as { rules_version: string };
    r.cp.inTransaction((ops) =>
      ops.changeRules("alice", { line: "team", base, rules: JSON.stringify(rules) }),
    );
  }
  const pushed: Record<string, QueueEvent[]> = {};
  const connect = (device: string, versions?: number[]) => {
    pushed[device] = [];
    const sink = { push: (e: QueueEvent) => pushed[device]?.push(e), end: () => {} };
    return r.relay.connect(device, null, sink, versions);
  };
  for (const [device, versions] of Object.entries(reads)) connect(device, versions);
  const person = (user: string, over: Record<string, unknown> = {}) =>
    env({ id: ulid(NOW), from: { kind: "person", user }, origin: "person", ...over });
  const answer = (over: Record<string, unknown> = {}) =>
    env({ id: ulid(NOW), subject: ALICE, ...over });
  const to = (device: string) => r.items(device).map((i) => (i as unknown as DeliverPayload).to);
  return { r, connect, pushed, person, answer, to };
}

describe("a person's message", () => {
  // Fails if it does not reach the person's own seat on another device as theirs, urgent kept.
  it("to their own seat, on a device that reads it", (t) => {
    const s = rig(t, { a1: NEW, a2: NEW });
    const sent = s.person("corp:alice", { urgent: true });
    assert.deepEqual(s.r.relay.send(A1, sent), { accepted: true });
    const [item] = s.r.items("a2") as unknown as DeliverPayload[];
    assert.deepEqual(item?.to, ["ops"]);
    assert.deepEqual(item?.envelope.from, { kind: "person", user: "corp:alice" });
    assert.equal(item?.envelope.urgent, true);
  });

  // Fails if a device sends in another user's name; if a person's message crosses users, also where
  // the rules open the seats to each other (a boundary); or if the refusal tells a seat that is
  // another user's from one that is not there.
  it("never in another's name, never to another's seat", (t) => {
    const s = rig(
      t,
      { a1: NEW, a2: NEW, b1: NEW },
      {
        version: 3,
        grants: [{ user: "corp:bob" }],
        open: OPEN,
      },
    );
    assert.equal(reason(s.r.relay.send(B1, s.person("corp:alice"))), "not_allowed");
    const crossed = s.r.relay.send(B1, s.person("corp:bob", { subject: "seat.dev" }));
    assert.equal(reason(crossed), "not_allowed");
    const none = s.r.relay.send(B1, s.person("corp:bob", { subject: "seat.nobody" }));
    const text = (x: unknown) => (x as { message: string }).message;
    assert.equal(text(crossed).replace("dev", "x"), text(none).replace("nobody", "x"));
    assert.equal(
      reason(s.r.relay.send(A1, s.person("corp:alice", { subject: "seat.bobs" }))),
      "not_allowed",
    );
    assert.equal(
      reason(s.r.relay.send(B1, s.person("corp:bob", { subject: "seat.bobs" }))),
      "accepted",
    );
    assert.deepEqual([s.to("a1"), s.to("a2"), s.to("b1")], [[], [], [["bobs"]]]);
  });

  // Fails if it goes to a Thread or a person, or without who it is from.
  it("to a seat only, and well formed", (t) => {
    const s = rig(t, { a1: NEW, a2: NEW });
    for (const over of [
      { subject: "t.gh.x" },
      { subject: ALICE },
      { from: { kind: "person", user: null } },
      { from: { kind: "person", user: "alice" } },
      { origin: "session" },
      { dedup_key: "k" },
    ]) {
      const r = s.r.relay.send(A1, s.person("corp:alice", over));
      assert.equal(reason(r), "bad_request", JSON.stringify(over));
    }
  });

  // Fails if a device that has not said it reads version 2 is sent one (it would refuse it), said
  // nothing, or is forgotten when the hub starts again; or if one that said so is then refused
  // because it is not connected.
  it("a device of an earlier batolin: unsupported_target; remembered over a restart", (t) => {
    const s = rig(t, { a1: NEW, a2: undefined });
    const send = () => reason(s.r.relay.send(A1, s.person("corp:alice")));
    assert.equal(send(), "unsupported_target");
    s.connect("a2", [1]);
    assert.equal(send(), "unsupported_target");
    s.connect("a2", NEW);
    assert.equal(send(), "accepted");
    s.r.reopen();
    assert.equal(send(), "accepted", "asked of what its last hello said");
    assert.equal(s.to("a2").length, 2);
  });

  // Fails if a name a wildcard seat would take is registered for a device that then cannot be given
  // the message, or is not where it can.
  it("a new name of a wildcard seat: registered only where it can be taken", (t) => {
    const s = rig(t, { a1: NEW, a2: [1] });
    s.r.cp.nameHold(A2, { line: "team", prefix: "wk", max_names: 4 });
    const send = () => reason(s.r.relay.send(A1, s.person("corp:alice", { subject: "seat.wk1" })));
    const named = () => s.r.cp.snapshot("team")?.names.some((n) => n.name === "wk1");
    assert.deepEqual([send(), named()], ["unsupported_target", false]);
    s.connect("a2", NEW);
    assert.deepEqual([send(), named()], ["accepted", true]);
    assert.deepEqual(s.to("a2"), [["wk1"]]);
  });

  // Fails if one queued is pushed to a device whose batolin went back to an earlier one since.
  it("checked again before the push", (t) => {
    const s = rig(t, { a1: NEW, a2: NEW });
    const sent = s.person("corp:alice");
    assert.equal(reason(s.r.relay.send(A1, sent)), "accepted");
    s.r.relay.ready(s.connect("a2", [1]));
    assert.deepEqual(s.pushed["a2"], []);
    s.r.relay.ready(s.connect("a1", NEW));
    const [told] = s.pushed["a1"] as Extract<QueueEvent, { event: "msg.rejected" }>[];
    assert.deepEqual(
      [told?.event, told?.message_id, told?.seat, told?.reason],
      ["msg.rejected", sent["id"], "ops", "unsupported_target"],
    );
  });

  // Fails if one with quotes or files goes to a device that would drop them and say nothing
  // (0059): when it is taken, for a new name of a wildcard seat, or once the device went back to an
  // earlier batolin with it waiting; or if one without them no longer goes there.
  it("with parts: only to a device that reads version 3, looked at both times", (t) => {
    const s = rig(t, { a1: PARTS, a2: NEW });
    const parts = [{ kind: "file", name: "a", text: "x" }];
    const send = (over: Record<string, unknown> = {}) =>
      s.r.relay.send(A1, s.person("corp:alice", { parts, ...over }));
    const refused = send();
    assert.equal(reason(refused), "unsupported_target");
    assert.match((refused as { message: string }).message, /does not take quotes and files yet/);
    assert.equal(reason(send({ parts: undefined, also_to: ["dev"] })), "accepted");
    s.r.cp.nameHold(A2, { line: "team", prefix: "wk", max_names: 4 });
    assert.equal(reason(send({ subject: "seat.wk1" })), "unsupported_target");
    const named = () => s.r.cp.snapshot("team")?.names.some((n) => n.name === "wk1");
    assert.equal(named(), false, "no name is taken for what cannot be delivered");
    s.connect("a2", PARTS);
    assert.equal(reason(send({ subject: "seat.wk1" })), "accepted");
    assert.equal(reason(send()), "accepted");
    const items = s.r.items("a2") as unknown as DeliverPayload[];
    assert.deepEqual(items.at(-1)?.envelope.parts, parts);
    s.r.relay.ready(s.connect("a2", NEW));
    const got = (s.pushed["a2"] ?? []).filter((e) => e.event === "msg.deliver");
    assert.equal(got.length, 1, "the one without parts");
    s.r.relay.ready(s.connect("a1", PARTS));
    const told = s.pushed["a1"] as Extract<QueueEvent, { event: "msg.rejected" }>[];
    assert.deepEqual(
      told.map((e) => [e.event, e.reason]),
      Array(2).fill(["msg.rejected", "unsupported_target"]),
    );
  });

  // Fails if the hub leaves the parts' limits to the devices (5.10: a boundary).
  it("with parts that are not as they must be: refused by the hub", (t) => {
    const s = rig(t, { a1: PARTS, a2: PARTS });
    const file = { kind: "file", name: "a", text: "x" };
    const send = (over: Record<string, unknown>) =>
      reason(s.r.relay.send(A1, s.person("corp:alice", over)));
    assert.equal(send({ parts: [{ ...file, name: "a/b" }] }), "bad_request");
    assert.equal(send({ parts: Array(9).fill(file) }), "bad_request");
    assert.equal(send({ parts: [{ ...file, text: "x".repeat(64 * 1024 + 1) }] }), "body_too_large");
    assert.equal(reason(s.r.relay.send(A1, env({ parts: [file] }))), "bad_request");
  });

  // Fails if whoever is not among the collaborators is taken for the owner, who may do the most: bob
  // removed with a message of his waiting, or no longer the seat's, nothing of it is pushed.
  it("one who is neither the owner nor a collaborator: nobody's", (t) => {
    const s = rig(t, { a1: NEW, b1: NEW });
    const own = { subject: "seat.bobs" };
    assert.equal(reason(s.r.relay.send(B1, s.person("corp:bob", own))), "accepted");
    // As if he were removed and the rest of it had not come yet: his seat reads as the owner's.
    s.r.control().prepare("DELETE FROM collaborators").run();
    assert.equal(reason(s.r.relay.send(B1, s.person("corp:bob", own))), "not_allowed");
    s.r.relay.ready(s.connect("b1", NEW));
    const got = (s.pushed["b1"] ?? []).filter((e) => e.event === "msg.deliver");
    assert.deepEqual([got, s.to("b1").filter((x) => x !== undefined)], [[], []]);
    assert.equal(s.r.cp.ownerOf("team"), "corp:alice");
  });

  // Fails if a person's messages fill a seat's queue beyond their share, as any sender's.
  it("counted in the seat's queue", (t) => {
    const s = rig(t, { a1: NEW, a2: NEW }, { version: 1, limits: { queue_messages: 4 } });
    const send = () => reason(s.r.relay.send(A1, s.person("corp:alice")));
    assert.deepEqual([send(), send(), send()], ["accepted", "accepted", "queue_full"]);
  });
});

describe("a seat's answer to its person", () => {
  // Fails if it does not go to every device of the user that reads it, for no seat; goes to one
  // that does not, or to another user's; or is not pushed.
  it("to each of the user's devices that reads it", (t) => {
    const s = rig(t, { a1: NEW, a2: NEW, b1: NEW });
    assert.deepEqual(s.r.relay.send(A1, s.answer()), { accepted: true });
    assert.deepEqual([s.to("a1"), s.to("a2"), s.to("b1")], [[[]], [[]], []]);
    s.r.relay.ready(s.connect("a2", NEW));
    const [e] = s.pushed["a2"] as Extract<QueueEvent, { event: "msg.deliver" }>[];
    assert.deepEqual([e?.event, e?.to, e?.envelope.subject], ["msg.deliver", [], ALICE]);
    const old = rig(t, { a1: NEW, a2: [1] });
    assert.deepEqual(old.r.relay.send(A1, old.answer()), { accepted: true });
    assert.deepEqual([old.to("a1"), old.to("a2")], [[[]], []]);
  });

  // Fails if a seat writes to another user, opened to it or not (a boundary), or to nobody's name.
  it("only its own user", (t) => {
    const s = rig(
      t,
      { a1: NEW, b1: NEW },
      {
        version: 3,
        grants: [{ user: "corp:bob" }],
        open: OPEN,
      },
    );
    for (const subject of [BOB, "person.local", "person.corp_3anobody"]) {
      assert.equal(reason(s.r.relay.send(A1, s.answer({ subject }))), "not_allowed", subject);
    }
    const bobs = { from: { kind: "seat", name: "bobs", instance: "1.1" } };
    assert.equal(reason(s.r.relay.send(B1, s.answer(bobs))), "not_allowed");
    assert.equal(reason(s.r.relay.send(B1, s.answer({ ...bobs, subject: BOB }))), "accepted");
    assert.deepEqual([s.to("a1"), s.to("b1")], [[], [[]]]);
  });

  // Fails if the rules that keep a seat from answering are not the relay's to hold it to.
  it("not where the rules do not let it", (t) => {
    const deny = { seats: [{ match: ["dev"], publish: { deny: ["person.*"] } }] };
    const s = rig(t, { a1: NEW }, { version: 4, ...deny });
    assert.equal(reason(s.r.relay.send(A1, s.answer())), "not_allowed");
  });

  // Fails if nobody would get it and the sender is told it was taken.
  it("no device that reads it: unsupported_target", (t) => {
    const s = rig(t, { a1: [1], a2: [1] });
    assert.equal(reason(s.r.relay.send(A1, s.answer())), "unsupported_target");
  });

  // Fails if a full device is not skipped and named, a device that is not full goes without, all of
  // them full is taken, or these count in a seat's queue.
  it("a full queue: that device skipped and said; every one full: queue_full", (t) => {
    const s = rig(t, { a1: NEW, a2: NEW });
    const fill = (device: string) => {
      const add = s.r.db().prepare(
        `INSERT INTO items (device, seq, kind, line, message_id, sender_device, accepted_at, expires_at, payload)
         VALUES (?, ?, 'deliver', 'team', ?, 'a1', 'x', 'z', '{"to":[]}')`,
      );
      for (let i = 0; i < INITIAL_LIMITS.queue_messages; i++) add.run(device, 1000 + i, `m${i}`);
    };
    fill("a2");
    assert.deepEqual(s.r.relay.send(A1, s.answer()), {
      accepted: true,
      limited_devices: [{ device: "desktop", limited_by: "queue_messages" }],
    });
    assert.deepEqual(s.to("a1"), [[]]);
    assert.equal(reason(s.r.relay.send(A1, env({ id: ulid(NOW) }))), "accepted", "a seat's: apart");
    fill("a1");
    assert.equal(reason(s.r.relay.send(A1, s.answer())), "queue_full");
  });

  // Fails if one waiting is still pushed to a device that left the line, or that no longer reads it.
  it("checked again before the push", (t) => {
    const s = rig(t, { a1: NEW, a2: NEW });
    assert.equal(
      reason(
        s.r.relay.send(
          A2,
          s.answer({
            from: { kind: "seat", name: "ops", instance: "1.1" },
          }),
        ),
      ),
      "accepted",
    );
    s.r.relay.ready(s.connect("a1", [1]));
    assert.deepEqual([s.pushed["a1"], s.to("a1")], [[], []]);
    s.r.cp.setDeviceLines("a2", []);
    s.r.relay.ready(s.connect("a2", NEW));
    assert.deepEqual([s.pushed["a2"], s.to("a2")], [[], []]);
  });
});
