import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { signConfirmation } from "../../src/confirm-key.ts";
import { ControlPlane } from "../../src/hub/control/plane.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import { currentConfirmKey, revokeConfirmKeysOfDevice } from "../../src/hub/lan/confirm-keys.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { type Channel, code, hashOf, NETWORK, result, rig } from "./lan-rig.ts";

// Confirming proposals on a LAN hub's devices (5.11 "人在场"): proposal.list, show, challenge,
// confirm and reject on the control channel, checked in 5.11's order, against a hub started in
// this process and devices that connect to it as the local process would.

describe("confirming proposals on a LAN hub's devices (5.11)", () => {
  // Fails if a confirmation as 5.11 says (shown, the hash computed on the device, a challenge,
  // the signature over the preimage) is not carried out, or the proposal is not listed and
  // shown to the account that may confirm it.
  it("listed, shown, challenged, confirmed: carried out", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const before = Date.now();
    const listed = result(await ch.ask("proposal.list")) as unknown as {
      proposal_id: string;
      kind: string;
      created: number;
      expires_at: number;
    }[];
    assert.deepEqual(
      listed.map((p) => [p.proposal_id, p.kind]),
      [[id, "device.revoke"]],
    );
    const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
    // Both Unix milliseconds (5.11); created is the signed content's seconds × 1000.
    const [one] = listed as [(typeof listed)[number]];
    const content = shown["content"] as { created: number; exp: number };
    assert.equal(one.created, content.created * 1000);
    assert.ok(Math.abs(one.created - before) < 60_000, `${one.created} near ${before}`);
    assert.ok(
      one.expires_at > before && one.expires_at <= before + 16 * 60_000,
      String(one.expires_at),
    );
    assert.equal(shown["state"], "pending");
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const signature = signConfirmation(
      r.members.admin.key as KeyObject,
      "confirm",
      NETWORK,
      hashOf(shown["content"]),
      nonce,
    );
    const done = result(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature }));
    assert.deepEqual(done, { state: "confirmed" });
    const db = r.reopen();
    const spare = db
      .prepare("SELECT revoked_at FROM devices WHERE id = ?")
      .get(r.members.spare.device.id) as {
      revoked_at: string | null;
    };
    assert.notEqual(spare.revoked_at, null, "the spare device is revoked");
    assert.equal(currentConfirmKey(db, r.members.spare.device.id), null, "its confirm key with it");
  });

  // Fails if a rejection signed as a rejection is not taken, or a rejection's signature is
  // taken for a confirmation (the preimages differ by their domain).
  it("rejected with a rejection's signature; a rejection's not taken as a confirmation", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const key = r.members.admin.key as KeyObject;
    let { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const asReject = signConfirmation(key, "reject", NETWORK, hashOf(content), nonce);
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature: asReject })),
      "bad_credential",
    );
    ({ nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    });
    const rejected = signConfirmation(key, "reject", NETWORK, hashOf(content), nonce);
    assert.deepEqual(
      result(await ch.ask("proposal.reject", { proposal_id: id, nonce, signature: rejected })),
      {
        state: "rejected",
      },
    );
  });

  // Fails if a nonce counts that is not this connection's for this proposal, unexpired and
  // unused: used twice, replaced by a newer one, made up, or another connection's (the device
  // connecting again replaces its connection: the challenge goes with the old one).
  it("the nonce: this connection's, this proposal's, once, the latest", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const key = r.members.admin.key as KeyObject;
    const sign = (nonce: string) =>
      signConfirmation(key, "confirm", NETWORK, hashOf(content), nonce);
    const challenge = async (c: Channel) =>
      (result(await c.ask("proposal.challenge", { proposal_id: id })) as { nonce: string }).nonce;
    const confirm = (c: Channel, nonce: string, signature = sign(nonce)) =>
      c.ask("proposal.confirm", { proposal_id: id, nonce, signature });
    const first = await challenge(ch);
    const second = await challenge(ch);
    assert.equal(code(await confirm(ch, first)), "bad_request", "replaced by a newer one");
    const made = randomBytes(32).toString("base64url");
    assert.equal(code(await confirm(ch, made)), "bad_request", "made up");
    // Used once, whatever came of it: a wrong signature spends it too.
    assert.equal(code(await confirm(ch, second, sign(made))), "bad_credential");
    assert.equal(code(await confirm(ch, second)), "bad_request", "used");
    const third = await challenge(ch);
    const elsewhere = await r.connect(r.members.admin);
    assert.equal(code(await confirm(elsewhere, third)), "bad_request", "another connection's");
  });

  // Fails if a device of another account may see or decide the proposal, a device with no
  // confirm key may decide it, or a key not the device's own in force is taken.
  it("who: the account that may confirm, with its device's key in force", async (t) => {
    const r = await rig(t, { noKey: ["spare"] });
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const other = await r.connect(r.members.other);
    assert.equal(code(await other.ask("proposal.show", { proposal_id: id })), "not_found");
    assert.equal(code(await other.ask("proposal.challenge", { proposal_id: id })), "not_found");
    assert.deepEqual(result(await other.ask("proposal.list")), []);
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const byOther = signConfirmation(
      r.members.other.key as KeyObject,
      "confirm",
      NETWORK,
      hashOf(content),
      nonce,
    );
    assert.equal(
      code(await other.ask("proposal.confirm", { proposal_id: id, nonce, signature: byOther })),
      "not_allowed",
    );
    // The admin's connection, signed with another device's key: not its key in force.
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature: byOther })),
      "bad_credential",
    );
    const spare = await r.connect(r.members.spare);
    const n2 = (
      result(await spare.ask("proposal.challenge", { proposal_id: id })) as { nonce: string }
    ).nonce;
    assert.equal(
      code(await spare.ask("proposal.confirm", { proposal_id: id, nonce: n2, signature: "AAAA" })),
      "not_allowed",
      "no key",
    );
  });

  // Fails if the hub takes a signature by a key that is not the connection's device's own in
  // force, even of a device of the same account.
  it("the connection's device's key only, not another device's of the same account", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const bySpare = signConfirmation(
      r.members.spare.key as KeyObject,
      "confirm",
      NETWORK,
      hashOf(content),
      nonce,
    );
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature: bySpare })),
      "bad_credential",
    );
  });

  // Fails if a nonce is taken past its 5 minutes.
  it("a nonce past its 5 minutes: bad_request", async (t) => {
    let ahead = 0;
    const r = await rig(t, { now: () => Date.now() + ahead });
    const ch = await r.connect(r.members.admin);
    const id = await r.propose(ch);
    const content = result(await ch.ask("proposal.show", { proposal_id: id }))["content"];
    const key = r.members.admin.key as KeyObject;
    const { nonce } = result(await ch.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    ahead = 5 * 60_000 + 1000;
    const signature = signConfirmation(key, "confirm", NETWORK, hashOf(content), nonce);
    assert.equal(
      code(await ch.ask("proposal.confirm", { proposal_id: id, nonce, signature })),
      "bad_request",
    );
    // A new one now is good: what failed was the time alone.
    const fresh = (
      result(await ch.ask("proposal.challenge", { proposal_id: id })) as { nonce: string }
    ).nonce;
    const again = signConfirmation(key, "confirm", NETWORK, hashOf(content), fresh);
    assert.deepEqual(
      result(await ch.ask("proposal.confirm", { proposal_id: id, nonce: fresh, signature: again })),
      {
        state: "confirmed",
      },
    );
  });
});

describe("a device's revocation takes its confirm key in the same transaction (5.11)", () => {
  // Fails if the confirm key is revoked after the device's revocation is committed (a failure
  // between them leaves the key in force), or a failure in it does not undo the revocation.
  it("both or neither", (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-revoke-")));
    chmodSync(dir, 0o700);
    const stores = openLanStores(dir);
    t.after(() => {
      stores.relay.close();
      stores.control.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const db = stores.control;
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const j = publicKey.export({ format: "jwk" });
    initNetwork(db, {
      admin: "julian",
      device: { id: "dev-1", name: "box", confirmKey: { kty: "EC", crv: "P-256", x: j.x, y: j.y } },
    });
    const revoked = () =>
      (
        db.prepare("SELECT revoked_at FROM devices WHERE id = 'dev-1'").get() as {
          revoked_at: string | null;
        }
      ).revoked_at !== null;
    const failing = new ControlPlane({
      db,
      log: () => {},
      revokingIn: () => {
        throw new Error("the key could not be revoked");
      },
    });
    assert.throws(
      () => failing.inTransaction((ops) => ops.revokeDevice("dev-1")),
      /could not be revoked/,
    );
    assert.equal(revoked(), false, "the device's revocation undone");
    assert.notEqual(currentConfirmKey(db, "dev-1"), null);
    const plane = new ControlPlane({
      db,
      log: () => {},
      revokingIn: (d) => revokeConfirmKeysOfDevice(db, d),
    });
    plane.inTransaction((ops) => ops.revokeDevice("dev-1"));
    assert.equal(revoked(), true);
    assert.equal(currentConfirmKey(db, "dev-1"), null, "with its key");
  });
});

describe("kinds a LAN hub does not take (5.11)", () => {
  // Fails if a LAN hub takes a join key or an invitation proposal: confirmed, it would make a
  // secret nobody gets or nobody can redeem. The public deployment's are tested in proposals.
  it("join_key.issue, invite.create, invite.revoke, invite.accept: not_allowed at submission", async (t) => {
    const r = await rig(t);
    const ch = await r.connect(r.members.admin);
    for (const kind of ["join_key.issue", "invite.create", "invite.revoke", "invite.accept"]) {
      const iat = Math.floor(Date.now() / 1000);
      const proposal = await r.members.admin.device.submission({
        kind,
        params: {},
        aud: `lan:${NETWORK}`,
        iat,
        exp: iat + 60,
        jti: randomBytes(16).toString("base64url"),
      });
      const reply = await ch.ask("proposal.submit", { proposal });
      assert.equal(code(reply), "not_allowed", kind);
      assert.match((reply["error"] as { message: string }).message, /LAN hub/, kind);
    }
    assert.deepEqual(result(await ch.ask("proposal.list")), [], "none recorded");
  });
});
