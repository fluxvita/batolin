import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { parseNotice } from "../../src/cloud/notices.ts";
import { checkCode } from "../../src/hub/device/register.ts";
import { currentConfirmKey, revokeConfirmKeysOfDevice } from "../../src/hub/lan/confirm-keys.ts";
import { type Row, waiting } from "./admission-rig.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { code, result } from "./lan-rig.ts";

// The first confirm key of somebody let in with an invitation (5.11, decision 0063), and what
// becomes of the invitations once this hub goes on as another.

/** bob let in and connected, with no confirm key. */
async function letIn(t: TestContext) {
  const h = await waiting(t);
  // Before the hub's clock is moved: their computer's own is not.
  const other = await h.r.connect(h.r.members.other);
  await h.confirm(await h.claim());
  await h.token(h.a);
  const bob = await h.r.connect({ device: h.a.device, key: null });
  const first = (jwk: unknown, by = bob) => by.ask("confirm_key.first", { confirm_jwk: jwk });
  const inForce = () => currentConfirmKey(h.db, h.a.device.id)?.thumbprint ?? null;
  return { ...h, bob, maria: other, first, inForce };
}

describe("confirm_key.first (5.11, 0063)", () => {
  // Fails if it is not registered, an answer lost cannot be asked for again, or another key takes
  // its place; or if the person, the administrator who owns the line, is not told of it.
  it("one key, from the computer they were let in with; told", async (t) => {
    const h = await letIn(t);
    const key = confirmJwk();
    assert.deepEqual(result(await h.first(key)), {});
    const registered = h.inForce();
    assert.notEqual(registered, null);
    assert.deepEqual(result(await h.first(key)), {}, "the same again");
    assert.equal(code(await h.first(confirmJwk())), "not_allowed");
    assert.equal(h.inForce(), registered);
    const own = h.told("bob", "confirm_key.added");
    assert.deepEqual([own.length, own[0]?.["how"], own[0]?.["first"]], [1, "first", true]);
    const theirs = h.told("joseph", "confirm_key.added").filter((n) => n["how"] === "first");
    assert.deepEqual(theirs, [], "not as if it were theirs");
    assert.deepEqual(
      h
        .told("joseph", "confirm_key.first")
        .map((n) => [n["account"], n["device_name"], n["check_code"], n["admin"]]),
      [["lan:bob", "laptop", checkCode(h.a.device.id), true]],
      "once, being both",
    );
  });

  // Fails if a key once there and revoked leaves room for another first one: whoever has the
  // device's key would bring theirs after a reset.
  it("never again once there was one, though it is revoked", async (t) => {
    const h = await letIn(t);
    result(await h.first(confirmJwk()));
    revokeConfirmKeysOfDevice(h.db, h.a.device.id, new Date());
    assert.equal(h.inForce(), null);
    assert.equal(code(await h.first(confirmJwk())), "not_allowed");
  });

  // Fails if a computer that came in any other way brings one: it has another way to.
  it("from no other computer, nor with a key that is none, or somebody's", async (t) => {
    const h = await letIn(t);
    const other = h.maria;
    assert.equal(code(await h.first(confirmJwk(), other)), "not_allowed");
    h.db.prepare("DELETE FROM confirm_keys WHERE device = ?").run(h.r.members.other.device.id);
    assert.equal(code(await h.first(confirmJwk(), other)), "not_allowed", "not let in so");
    assert.equal(code(await h.first({ kty: "EC" })), "bad_request");
    const { jwk } = h.db
      .prepare("SELECT jwk FROM confirm_keys WHERE device = ?")
      .get(h.admin.m.device.id) as { jwk: string };
    assert.equal(code(await h.first(JSON.parse(jwk))), "not_allowed");
    assert.equal(h.inForce(), null);
  });
});

describe("the invitations of a hub that goes on as another (5.11, 0063)", () => {
  // Fails if one that waits is let wait for a hub whose certificate it does not have.
  it("handed over: over, and so are those who ask with them", async (t) => {
    const h = await waiting(t);
    const target = { m: h.r.members.other, ch: await h.r.connect(h.r.members.other) } as never;
    const asked = await h.ask(h.admin, "hub.handover", { device: h.r.members.other.device.id });
    result(await h.decide(h.admin, asked));
    assert.equal((await h.list()).length, 1, "not before it is confirmed by both");
    result(await h.decide(target, asked));
    assert.deepEqual(await h.list(), []);
    assert.deepEqual(await h.joins(), []);
    const row = h.db.prepare("SELECT ended FROM lan_joins").get() as Row;
    assert.equal(row["ended"], "hub_changed");
    assert.equal(code(await h.create({ name: "cora" })), "hub_moving");
  });

  // Fails if what would have let somebody in stays to be confirmed once their invitation is gone.
  it("cancelled, or asked for anew: the proposal goes with it", async (t) => {
    for (const again of [false, true]) {
      const h = await waiting(t);
      result(await h.claim());
      const open = async () => (result(await h.ch.ask("proposal.list")) as unknown as Row[]).length;
      assert.equal(await open(), 1);
      result(await (again ? h.create() : h.ch.ask("admission.cancel", { invite: h.id })));
      assert.equal(await open(), 0, again ? "asked for anew" : "cancelled");
    }
  });
});

describe("the notices of them, as a device takes them in (5.10, 5.11)", () => {
  // Fails if what a hub says is kept with a name or a code that is none: a person reads it, and is
  // given a command with it.
  it("each part looked at", () => {
    const about = { seq: 1, at: 1_800_000_000 };
    const asked = { ...about, event: "admission.asked", name: "bob", line: "team" };
    const kept = parseNotice(asked);
    assert.ok(typeof kept !== "string");
    assert.deepEqual(kept.invite, { line: "team", account: "lan:bob" });
    for (const bad of [{ name: "bob; rm" }, { name: undefined }, { line: "a line" }]) {
      assert.equal(typeof parseNotice({ ...asked, ...bad }), "string", JSON.stringify(bad));
      const crowded = { ...asked, event: "admission.crowded", ...bad };
      assert.equal(typeof parseNotice(crowded), "string", JSON.stringify(bad));
    }
    const first = {
      ...{ ...about, event: "confirm_key.first", account: "lan:bob", device_name: "laptop" },
      ...{ check_code: "7KQ2M-9XTRB", admin: true },
    };
    const said = parseNotice(first);
    assert.ok(typeof said !== "string");
    const pairing = { account: "lan:bob", check_code: "7KQ2M-9XTRB" };
    assert.deepEqual(said.pairing, { ...pairing, admin: true });
    const owner = parseNotice({ ...first, admin: "yes" });
    assert.ok(typeof owner !== "string");
    assert.deepEqual(owner.pairing, pairing);
    for (const bad of [{ account: "bob" }, { check_code: "1" }, { device_name: "a\nb" }]) {
      assert.equal(typeof parseNotice({ ...first, ...bad }), "string", JSON.stringify(bad));
    }
  });
});
