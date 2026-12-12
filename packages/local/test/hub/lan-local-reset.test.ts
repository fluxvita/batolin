import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { request } from "node:https";
import { describe, it } from "node:test";
import { signConfirmation } from "../../src/confirm-key.ts";
import { isLoopbackPeer } from "../../src/hub/device/server.ts";
import { thumbprint } from "../../src/hub/jws.ts";
import { pemOf } from "../../src/hub/lan/certificate.ts";
import { currentConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { userResetViaHub } from "../../src/hub/lan/control.ts";
import { HUB_USER_RESET_PATH } from "../../src/hub/lan/start.ts";
import { holderAuthorization } from "../../src/hub/process.ts";
import { hashOf, NETWORK, result, rig } from "./lan-rig.ts";

// The administrator's confirm key reset on the hub's machine (5.11 "忘了口令", step 2), through
// the running hub's own route on 127.0.0.1 (the holder's request): refused unless the name is
// the administrator's and the device theirs, connected from this machine; then every confirm key
// of the account revoked, the new one registered, and the account's devices told.

function newJwk() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
  return {
    privateKey,
    jwk: { kty: kty as string, crv: crv as string, x: x as string, y: y as string },
  };
}

/** The notices recorded for julian (the administrator), their events in order. */
function noticesOf(db: ReturnType<Awaited<ReturnType<typeof rig>>["reopen"]>): string[] {
  return (
    db
      .prepare(
        `SELECT n.event FROM user_notices n JOIN lan_accounts a ON a.user_id = n.user_id
         WHERE a.name = 'julian' ORDER BY n.id`,
      )
      .all() as { event: string }[]
  ).map((r) => (JSON.parse(r.event) as { event: string }).event);
}

describe("the administrator's confirm key reset on the hub's machine (5.11)", () => {
  // Fails if the reset does not revoke every confirm key of the account, register the new one
  // for that device (which then confirms with it), or tell the account's devices.
  it("reset: every key of the account revoked, the new one registered, the devices told", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const before = noticesOf(r.reopen()).length;
    const k = newJwk();
    const answer = await userResetViaHub(r.dir, {
      name: "julian",
      device_id: r.members.admin.device.id,
      public_jwk: k.jwk,
    });
    assert.equal(answer?.status, 200, JSON.stringify(answer?.body));
    assert.deepEqual(answer?.body, { revoked: 2 });
    const db = r.reopen();
    assert.equal(currentConfirmKey(db, r.members.admin.device.id)?.thumbprint, thumbprint(k.jwk));
    assert.equal(currentConfirmKey(db, r.members.spare.device.id), null, "the account's others");
    assert.notEqual(currentConfirmKey(db, r.members.other.device.id), null, "another account's");
    assert.deepEqual(noticesOf(db).slice(before), [
      "confirm_key.revoked",
      "confirm_key.revoked",
      "confirm_key.added",
      "user.reset",
    ]);
    // The new key confirms; the old one no longer does.
    const id = await r.propose(admin);
    const content = result(await admin.ask("proposal.show", { proposal_id: id }))["content"];
    const challenge = async () =>
      (result(await admin.ask("proposal.challenge", { proposal_id: id })) as { nonce: string })
        .nonce;
    const n1 = await challenge();
    const old = signConfirmation(
      r.members.admin.key as KeyObject,
      "confirm",
      NETWORK,
      hashOf(content),
      n1,
    );
    const refused = await admin.ask("proposal.confirm", {
      proposal_id: id,
      nonce: n1,
      signature: old,
    });
    assert.equal((refused["error"] as { code: string }).code, "bad_credential");
    const n2 = await challenge();
    const fresh = signConfirmation(k.privateKey, "confirm", NETWORK, hashOf(content), n2);
    assert.deepEqual(
      result(await admin.ask("proposal.confirm", { proposal_id: id, nonce: n2, signature: fresh })),
      { state: "confirmed" },
    );
  });

  // Fails if the reset is done for another account than the administrator's, for a device not
  // theirs, or for one not connected from this machine; each leaves every key as it was.
  it("refused: not the administrator, not their device, not connected here", async (t) => {
    const r = await rig(t);
    await r.connect(r.members.admin);
    await r.connect(r.members.other);
    const k = newJwk();
    for (const [what, body, code] of [
      ["another account", { name: "maria", device_id: r.members.other.device.id }, "not_admin"],
      ["no such account", { name: "nobody", device_id: r.members.admin.device.id }, "not_admin"],
      [
        "another account's device",
        { name: "julian", device_id: r.members.other.device.id },
        "not_their_device",
      ],
      [
        "not connected",
        { name: "julian", device_id: r.members.spare.device.id },
        "not_on_this_machine",
      ],
    ] as const) {
      const answer = await userResetViaHub(r.dir, { ...body, public_jwk: k.jwk });
      assert.equal(answer?.status, 409, what);
      assert.equal(answer?.body["error"], code, what);
    }
    const db = r.reopen();
    for (const m of [r.members.admin, r.members.spare, r.members.other]) {
      assert.notEqual(currentConfirmKey(db, m.device.id), null, "every key as it was");
    }
  });
});

describe("the reset route's guard", () => {
  // Fails if the route takes a request not authorized with the holder's key (any process of
  // another user, or none), or from another address than 127.0.0.1.
  it("the holder's request only", async (t) => {
    const r = await rig(t);
    await r.connect(r.members.admin);
    const k = newJwk();
    const payload = JSON.stringify({
      name: "julian",
      device_id: r.members.admin.device.id,
      public_jwk: k.jwk,
    });
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: r.cloud.port,
          path: HUB_USER_RESET_PATH,
          method: "POST",
          headers: {
            // A key that is not the holder's.
            authorization: holderAuthorization("A".repeat(43), "POST", HUB_USER_RESET_PATH),
            "content-type": "application/json",
          },
          ca: [pemOf(r.hub.der)],
          checkServerIdentity: () => undefined,
          agent: false,
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end(payload);
    });
    assert.equal(status, 401);
    assert.equal(
      currentConfirmKey(r.reopen(), r.members.admin.device.id)?.thumbprint !== thumbprint(k.jwk),
      true,
    );
  });
});

describe("the confirm key notices (5.11)", () => {
  // Fails if a device revoked by a confirmed device.revoke does not have its confirm key's
  // revocation told to the account's devices (through the control plane's revokingIn).
  it("revoked when a device is revoked", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const before = noticesOf(r.reopen()).length;
    // The spare device revoked by the administrator's confirmed proposal.
    const id = await r.propose(admin);
    const content = result(await admin.ask("proposal.show", { proposal_id: id }))["content"];
    const { nonce } = result(await admin.ask("proposal.challenge", { proposal_id: id })) as {
      nonce: string;
    };
    const signature = signConfirmation(
      r.members.admin.key as KeyObject,
      "confirm",
      NETWORK,
      hashOf(content),
      nonce,
    );
    result(await admin.ask("proposal.confirm", { proposal_id: id, nonce, signature }));
    const after = noticesOf(r.reopen()).slice(before);
    assert.ok(after.includes("confirm_key.revoked"), after.join(", "));
  });
});

describe("a peer on this machine (5.11: connected over 127.0.0.1)", () => {
  // Fails if an address that is not the loopback's counts as this machine.
  it("127.0.0.1, ::1, 127.0.0.1 IPv4-mapped; nothing else", () => {
    for (const a of ["127.0.0.1", "::1", "::ffff:127.0.0.1", "::FFFF:127.0.0.1"]) {
      assert.ok(isLoopbackPeer(a), a);
    }
    for (const a of [
      "192.168.1.20",
      "10.0.0.1",
      "::ffff:192.168.1.20",
      "127.0.0.2",
      "fe80::1",
      "",
      "127.0.0.1 ",
    ]) {
      assert.ok(!isLoopbackPeer(a), JSON.stringify(a));
    }
  });
});
