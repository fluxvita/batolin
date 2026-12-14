import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { A1, A2, B1, env, reason, rig } from "./relay-rig.ts";

// A message to a name under a held prefix (5.10 name.hold, "发给持有前缀下的新名字"; 4.8 wildcard
// seats): the relay registers the name for the holding device, then queues it as for any seat;
// past the holder's max_names, refused with nothing registered. The control plane's database is
// not the relay's: a send failing after the registration leaves the name registered, the retry
// delivered, and the count under the prefix right.

const send = (r: ReturnType<typeof rig>, subject: string) =>
  r.relay.send(A1, env({ subject, id: nextId() }));

let n = 0;
/** A fresh ULID for each send (the rig's env reuses one). */
function nextId(): string {
  n++;
  return `01JF${String(n).padStart(22, "0")}`;
}

const owner = (r: ReturnType<typeof rig>, name: string) =>
  (
    r.control().prepare("SELECT device FROM names WHERE line = 'team' AND name = ?").get(name) as
      | { device: string }
      | undefined
  )?.device;

describe("msg.send to a name under a held prefix (5.10 name.hold)", () => {
  // Fails if the name is not registered for the holding device and the message queued for it,
  // a name past max_names is taken (or registered), or a name under no prefix is anything but
  // not_allowed.
  it("registered for the holder, then queued; max_names; no prefix", (t) => {
    const r = rig(t);
    r.cp.nameHold(A2, { line: "team", prefix: "wk", max_names: 1 });
    assert.equal(reason(send(r, "seat.wk001")), "accepted");
    assert.equal(owner(r, "wk001"), "a2");
    const items = r.items("a2");
    assert.deepEqual((items.at(-1) as { to?: string[] }).to, ["wk001"]);
    assert.equal(reason(send(r, "seat.wk002")), "limit_reached");
    assert.equal(owner(r, "wk002"), undefined, "nothing registered");
    assert.equal(reason(send(r, "seat.zz001")), "not_allowed");
  });

  // Fails if a send failing after the registration takes the name back (the two databases are
  // apart), its retry is not delivered, or the name is not counted under the prefix after.
  it("the send failing after the registration: the name stays, the retry delivered", (t) => {
    const r = rig(t);
    r.cp.nameHold(A2, { line: "team", prefix: "wk", max_names: 1 });
    r.db().exec(
      "CREATE TRIGGER fail_seat BEFORE INSERT ON item_seats BEGIN SELECT RAISE(ABORT, 'disk boom'); END",
    );
    const e = env({ subject: "seat.wk001", id: nextId() });
    assert.throws(() => r.relay.send(A1, e), /disk boom/);
    assert.equal(owner(r, "wk001"), "a2", "registered, and left so");
    assert.equal(r.items("a2").length, 0, "nothing queued");
    r.db().exec("DROP TRIGGER fail_seat");
    assert.equal(reason(r.relay.send(A1, e)), "accepted", "the retry");
    assert.deepEqual((r.items("a2").at(-1) as { to?: string[] }).to, ["wk001"]);
    // Counted once under the prefix: its max_names of 1 is reached.
    assert.equal(reason(send(r, "seat.wk002")), "limit_reached");
  });

  // Fails if a sender that may not reach the name (another user's seat, nothing opened to it,
  // 6.2) gets it registered for the holder before being refused: refused first, nothing made.
  it("a sender that may not reach it: refused, nothing registered", (t) => {
    const r = rig(t);
    r.cp.nameHold(A2, { line: "team", prefix: "wk", max_names: 8 });
    const fromBob = env({
      subject: "seat.wk001",
      id: nextId(),
      from: { kind: "seat", name: "bobs", instance: "1.1" },
    });
    assert.equal(reason(r.relay.send(B1, fromBob)), "not_allowed");
    assert.equal(owner(r, "wk001"), undefined, "nothing registered for alice's a2");
  });
});
