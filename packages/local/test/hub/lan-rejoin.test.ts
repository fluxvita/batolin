// A device joining again (5.11 "移交中枢", rejoins.ts): device.rejoin marks it, confirmed by the
// account that submitted it (the device's own, or the administrator's); the marked device
// commits a join with rejoin, its key and its confirm key the ones the hub has; the rejoin is
// claimed by its account or the administrator, and approved without registering anything anew;
// the mark lasts 24 hours. Against a LAN hub started in this process (lan-rig).

import assert from "node:assert/strict";
import { createHash, createPublicKey, type KeyObject, randomBytes } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { addLanDevice } from "../../src/hub/lan/accounts.ts";
import { currentConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { REJOIN_MARK_MS } from "../../src/hub/lan/rejoins.ts";
import { type Channel, code, type Member, result, rig } from "./lan-rig.ts";

const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";

type Rig = Awaited<ReturnType<typeof rig>>;

function clock() {
  let offset = 0;
  return { now: () => Date.now() + offset, advance: (ms: number) => (offset += ms) };
}

/** `m`'s confirm key's public JWK (P-256, as joins send it). */
function confirmJwkOf(m: Member) {
  const j = createPublicKey(m.key as KeyObject).export({ format: "jwk" });
  return { kty: "EC", crv: "P-256", x: j.x as string, y: j.y as string };
}

/** `m`'s device commits a rejoin (with `confirm`, its own by default): the commit's reply. */
async function commitRejoin(r: Rig, m: Member, confirm = confirmJwkOf(m)) {
  const nD = randomBytes(32);
  const c = await r.post(
    "/lan/join/commit",
    {
      device_jwk: JSON.stringify(m.device.jwk),
      confirm_jwk: JSON.stringify(confirm),
      device_name: "ignored",
      commit: createHash("sha256").update(nD).digest().toString("base64url"),
      rejoin: "true",
    },
    m.device,
  );
  return { c, nD };
}

/** A rejoin committed and revealed by `m`'s device: the reveal's reply. */
async function rejoinRevealed(r: Rig, m: Member) {
  const { c, nD } = await commitRejoin(r, m);
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const v = await r.post(
    "/lan/join/reveal",
    { join_id: c.json["join_id"] as string, n_d: nD.toString("base64url") },
    m.device,
  );
  assert.equal(v.status, 200, JSON.stringify(v.json));
  return v.json;
}

/** `who` confirms proposal `id` on `ch` with its confirm key: the result. */
async function confirm(r: Rig, ch: Channel, who: Member, id: string) {
  return result(await r.decide(ch, who, id));
}

/** `by` (on `ch`) marks a device for rejoining, `params` as given, and confirms it. */
async function mark(r: Rig, ch: Channel, by: Member, params: Record<string, unknown>) {
  const id = result(await r.submit(ch, by, "device.rejoin", params))["proposal_id"] as string;
  assert.deepEqual(await confirm(r, ch, by, id), { state: "confirmed" });
  return id;
}

const marked = (r: Rig, device: string) =>
  r.reopen().prepare("SELECT 1 FROM lan_rejoins WHERE device = ?").get(device) !== undefined;

async function setup(t: TestContext, o: { noKey?: string[] } = {}) {
  const k = clock();
  const r = await rig(t, { now: k.now, ...(o.noKey === undefined ? {} : { noKey: o.noKey }) });
  // The devices' clocks with the hub's: their proofs are dated by them.
  for (const m of Object.values(r.members)) m.device.now = k.now;
  const admin = await r.connect(r.members.admin);
  return { k, r, admin };
}

describe("device.rejoin (5.11)", () => {
  // Fails if the whole rejoin does not hold: julian marks his `spare` by name; it commits a
  // rejoin with its own keys; join.list says it is a rejoin; julian claims it and the approval
  // says so with the account; once confirmed the device gets its token, its record, name and
  // confirm key as they were, its mark cleared.
  it("marked, committed, claimed, approved: the same device, its mark gone", async (t) => {
    const { r, admin } = await setup(t);
    const spare = r.members.spare;
    const before = r
      .reopen()
      .prepare("SELECT user, name, created FROM devices WHERE id = ?")
      .get(spare.device.id);
    const key = currentConfirmKey(r.reopen(), spare.device.id)?.thumbprint;
    await mark(r, admin, r.members.admin, { device_name: "spare" });
    assert.equal(marked(r, spare.device.id), true);
    const reveal = await rejoinRevealed(r, spare);
    const listed = result(await admin.ask("join.list", {})) as unknown as { rejoin: boolean }[];
    assert.deepEqual(
      listed.map((l) => l.rejoin),
      [true],
    );
    const { proposal_id: id } = result(
      await admin.ask("join.claim", { user_code: reveal["user_code"] }),
    ) as { proposal_id: string };
    const shown = result(await admin.ask("proposal.show", { proposal_id: id }));
    const params = (shown["content"] as { params: Record<string, unknown> }).params;
    assert.equal(params["rejoin"], true);
    assert.equal(params["account"], "lan:julian");
    // The name it registered with, not the one its commit said ("ignored").
    assert.equal(params["device_name"], "spare");
    assert.equal(params["on_behalf"], false, "julian approves his own device");
    assert.equal(params["device"], spare.device.id);
    assert.deepEqual(await confirm(r, admin, r.members.admin, id), { state: "confirmed" });
    const token = await r.post(
      "/oauth/token",
      {
        grant_type: DEVICE_CODE,
        client_id: "batolin",
        device_code: reveal["device_code"] as string,
      },
      spare.device,
    );
    assert.equal(token.status, 200, JSON.stringify(token.json));
    assert.equal(token.json["account"], "lan:julian");
    assert.deepEqual(
      r
        .reopen()
        .prepare("SELECT user, name, created FROM devices WHERE id = ?")
        .get(spare.device.id),
      before,
      "its record as it was",
    );
    assert.equal(currentConfirmKey(r.reopen(), spare.device.id)?.thumbprint, key);
    assert.equal(marked(r, spare.device.id), false);
  });

  // Fails if device.rejoin takes anything but exactly one of device or device_name; a name is
  // looked for outside the submitter's own account; another account's device may be marked by
  // anyone but the administrator; or a revoked device, or one with no confirm key, is marked.
  it("what it takes, and who may", async (t) => {
    const { r, admin } = await setup(t, { noKey: ["spare"] });
    const maria = await r.connect(r.members.other);
    const submit = (ch: Channel, by: Member, params: Record<string, unknown>) =>
      r.submit(ch, by, "device.rejoin", params);
    const { admin: a, other } = r.members;
    assert.equal(code(await submit(admin, a, {})), "bad_request");
    assert.equal(
      code(await submit(admin, a, { device: other.device.id, device_name: "other" })),
      "bad_request",
    );
    assert.equal(code(await submit(admin, a, { device: "short" })), "bad_request");
    // maria's `other` is not a device of julian's: by name, not found for him.
    assert.equal(code(await submit(admin, a, { device_name: "other" })), "not_found");
    // julian's box (with a confirm key), by maria: not hers, and she is not the administrator;
    // as a device that is not there (she learns nothing of others' ids).
    assert.equal(code(await submit(maria, other, { device: a.device.id })), "not_found");
    assert.equal(code(await submit(maria, other, { device: "Z".repeat(43) })), "not_found");
    // spare has no confirm key: it joins anew instead.
    assert.equal(code(await submit(admin, a, { device_name: "spare" })), "not_allowed");
    // The administrator, for maria's device, by its id: taken, maria's account shown.
    const made = await submit(admin, a, { device: other.device.id });
    const id = result(made)["proposal_id"] as string;
    const shown = result(await admin.ask("proposal.show", { proposal_id: id }));
    assert.deepEqual((shown["content"] as { params: unknown }).params, {
      device: other.device.id,
      device_name: "other",
      account: "lan:maria",
    });
  });

  // Fails if a rejoin is committed for a device not marked, marked over 24 hours ago, or with
  // another confirm key than the one it has; or if a join without rejoin by a device registered
  // and in use is taken.
  it("a rejoin's commit: marked, unexpired, its own confirm key", async (t) => {
    const { k, r, admin } = await setup(t);
    const spare = r.members.spare;
    const refused = async (why: string, confirmKey = confirmJwkOf(spare)) => {
      const { c } = await commitRejoin(r, spare, confirmKey);
      assert.equal(c.status, 400, why);
      assert.equal(c.json["error"], "invalid_grant", why);
    };
    await refused("not marked");
    await mark(r, admin, r.members.admin, { device_name: "spare" });
    await refused("another confirm key", confirmJwkOf(r.members.other));
    k.advance(REJOIN_MARK_MS);
    await refused("the mark expired");
    assert.equal(marked(r, spare.device.id), false, "an expired mark is removed");
  });

  // Fails if a rejoin may be claimed by another account than the device's (but the
  // administrator), or if its approval goes through once the mark is gone (expired meanwhile):
  // then it fails, and no token is given.
  it("claimed by its account or the administrator, by user code or index; approved only while marked", async (t) => {
    const { k, r, admin } = await setup(t);
    const maria = await r.connect(r.members.other);
    await mark(r, admin, r.members.admin, { device_name: "spare" });
    const reveal = await rejoinRevealed(r, r.members.spare);
    // maria: not her device, not the administrator; as a wrong code.
    assert.equal(
      code(await maria.ask("join.claim", { user_code: reveal["user_code"] })),
      "not_found",
    );
    // By join.list's index (#258): the same for maria; the administrator claims it so.
    const [waiting] = result(await admin.ask("join.list")) as unknown as [{ index: number }];
    assert.equal(code(await maria.ask("join.claim", { index: waiting.index })), "not_found");
    const { proposal_id: id } = result(await admin.ask("join.claim", { index: waiting.index })) as {
      proposal_id: string;
    };
    // The mark runs out before the approval is confirmed (the approval itself lasts as long as
    // the device code, much less than a day: the mark's end is set here).
    r.reopen()
      .prepare("UPDATE lan_rejoins SET expires = ? WHERE device = ?")
      .run(k.now() - 1, r.members.spare.device.id);
    assert.deepEqual(await confirm(r, admin, r.members.admin, id), {
      state: "failed",
      reason: "not_allowed",
    });
  });

  // Fails if a revoked device's mark is left (5.11: cleared when the device is revoked).
  it("revoked: its mark goes", async (t) => {
    const { r, admin } = await setup(t);
    const spare = r.members.spare;
    await mark(r, admin, r.members.admin, { device_name: "spare" });
    assert.equal(marked(r, spare.device.id), true);
    const id = result(
      await r.submit(admin, r.members.admin, "device.revoke", { device: spare.device.id }),
    )["proposal_id"] as string;
    assert.deepEqual(await confirm(r, admin, r.members.admin, id), { state: "confirmed" });
    assert.equal(marked(r, spare.device.id), false);
  });

  // Fails if the administrator marks another account's device while that account has another
  // device to do it from (5.11: then its person does).
  it("the administrator, for an account with another device: refused", async (t) => {
    const { r, admin } = await setup(t);
    const db = r.reopen();
    const maria = (
      db.prepare("SELECT user FROM devices WHERE id = ?").get(r.members.other.device.id) as {
        user: string;
      }
    ).user;
    addLanDevice(db, { id: "P".repeat(43), user: maria, name: "phone" });
    const made = await r.submit(admin, r.members.admin, "device.rejoin", {
      device: r.members.other.device.id,
    });
    assert.equal(code(made), "not_allowed");
    assert.match(JSON.stringify(made), /another device/);
  });

  // Fails if the administrator cannot mark and approve another account's device's rejoin on
  // its behalf, the approval naming that account and saying it is on its behalf.
  it("the administrator, on another account's behalf", async (t) => {
    const { r, admin } = await setup(t);
    const other = r.members.other;
    await mark(r, admin, r.members.admin, { device: other.device.id });
    const reveal = await rejoinRevealed(r, other);
    const { proposal_id: id } = result(
      await admin.ask("join.claim", { user_code: reveal["user_code"] }),
    ) as { proposal_id: string };
    const shown = result(await admin.ask("proposal.show", { proposal_id: id }));
    const p = (shown["content"] as { params: { account: string; on_behalf: boolean } }).params;
    assert.deepEqual([p.account, p.on_behalf], ["lan:maria", true]);
    assert.deepEqual(await confirm(r, admin, r.members.admin, id), { state: "confirmed" });
    assert.equal(marked(r, other.device.id), false);
  });
});
