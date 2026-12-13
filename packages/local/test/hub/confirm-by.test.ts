import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { ControlPlane } from "../../src/hub/control/plane.ts";
import { Proposals } from "../../src/hub/proposals/proposals.ts";
import { NETWORK, result, rig } from "./lan-rig.ts";

// proposal.submit's confirm_by on a LAN hub (5.11): who confirms the proposal to the end, for
// the command that submitted it to say.

describe("proposal.submit's confirm_by (5.11)", () => {
  // Fails if a LAN hub's reply does not say who confirms it now: the submitting device's account,
  // on any of its devices; a hub.handover's administrator too (the target's turn comes later).
  it("its account, on any of its devices, a hand-over's too", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const submit = async (kind: string, params: Record<string, unknown>) => {
      const iat = Math.floor(Date.now() / 1000);
      const proposal = await r.members.admin.device.submission({
        kind,
        params,
        aud: `lan:${NETWORK}`,
        iat,
        exp: iat + 15 * 60,
        jti: randomBytes(16).toString("base64url"),
      });
      return result(await ch.ask("proposal.submit", { proposal }));
    };
    const line = await submit("line.create", { name: "team", rules: '{"version": 1}' });
    assert.deepEqual(line["confirm_by"], { account: "lan:julian", device_name: null });
    assert.equal(line["confirm_url"], null);
    const handover = await submit("hub.handover", { device: r.members.other.device.id });
    // The administrator confirms first: the target device's turn comes with that reply.
    assert.deepEqual(handover["confirm_by"], { account: "lan:julian", device_name: null });
  });
});

describe("confirm_by goes by the proposal's confirmer (5.11)", () => {
  // Fails if confirm_by is the submitter's account rather than the one confirmable lets confirm:
  // the stored confirmer made another account's, both follow it.
  it("the same account as confirmable", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const iat = Math.floor(Date.now() / 1000);
    const proposal = await r.members.admin.device.submission({
      kind: "line.create",
      params: { name: "team", rules: '{"version": 1}' },
      aud: `lan:${NETWORK}`,
      iat,
      exp: iat + 15 * 60,
      jti: randomBytes(16).toString("base64url"),
    });
    const { proposal_id: id } = result(await ch.ask("proposal.submit", { proposal })) as {
      proposal_id: string;
    };
    const db = r.reopen();
    const maria = (
      db.prepare("SELECT user_id FROM lan_accounts WHERE name = 'maria'").get() as {
        user_id: string;
      }
    ).user_id;
    db.prepare("UPDATE proposals SET user_id = ? WHERE id = ?").run(maria, id);
    const proposals = new Proposals({
      db,
      origin: `lan:${NETWORK}`,
      control: new ControlPlane({ db, log: () => {} }),
    });
    t.after(() => proposals.close());
    assert.deepEqual(proposals.confirmBy(id), { account: "lan:maria", device_name: null });
    assert.ok(proposals.confirmable(maria, id));
    // A confirmer with no local account: confirm_by not said (never lan:undefined).
    db.prepare(
      "INSERT INTO users (id, created) VALUES ('nobody', '2026-12-13T00:00:00.000Z')",
    ).run();
    db.prepare("UPDATE proposals SET user_id = 'nobody' WHERE id = ?").run(id);
    assert.equal(proposals.confirmBy(id), null);
  });
});

describe("proposal.confirm's confirm_by while another confirmation is to come (5.11)", () => {
  // Fails if a hub.handover's first confirmation does not name the target's account and the
  // target device as who confirms next (maria's other; julian's own spare).
  it("a hand-over's first confirmation: the target device", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    for (const [target, account] of [
      ["other", "lan:maria"],
      ["spare", "lan:julian"],
    ] as const) {
      const submitted = await r.submit(admin, r.members.admin, "hub.handover", {
        device: r.members[target].device.id,
      });
      const id = result(submitted)["proposal_id"] as string;
      assert.deepEqual(result(await r.decide(admin, r.members.admin, id)), {
        state: "pending",
        confirm_by: { account, device_name: target },
      });
      // Withdrawn, so the next one may be made.
      assert.equal(
        result(await r.decide(admin, r.members.admin, id, "reject"))["state"],
        "rejected",
      );
    }
  });
});
