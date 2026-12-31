// A LAN hub handing itself over (5.11 "移交中枢", "移交时交出状态"), the old hub's side: the
// proposal and its two confirmations, the freeze, the transfer and its digest, the commit and
// hub.moved, what a late connection gets, the unfreezing at ten minutes, and the retiring at
// hub.moved's exp. Against a hub started in this process; the target is a device of the rig.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { connect as tlsConnect } from "node:tls";
import { pinnedTls } from "../../src/cloud/pinned.ts";
import { PROPOSALS_CHANGED_MIN_MS } from "../../src/hub/device/server.ts";
import { addLanDevice, addLanUser } from "../../src/hub/lan/accounts.ts";
import { certify, fingerprintOf, makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";
import { addConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { readHandedOver } from "../../src/hub/lan/handed-over.ts";
import { HANDED_OVER, Handover, TRANSFER_MS } from "../../src/hub/lan/handover.ts";
import { hubSchema } from "../../src/hub/lan/hub-schema.ts";
import { checkMoved, MOVED_S } from "../../src/hub/lan/moved.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";
import { canonicalize } from "../../src/hub/proposals/jcs.ts";
import type { Proposals } from "../../src/hub/proposals/proposals.ts";
import { FakeDevice } from "./fake-device.ts";
import { type Channel, code, NETWORK, result, rig } from "./lan-rig.ts";

/** A clock the test moves. */
function clock() {
  let offset = 0;
  return { now: () => Date.now() + offset, advance: (ms: number) => (offset += ms) };
}

/** The new hub's certificate and where it will listen, as hub accept gives them. */
function newHub() {
  const cert = makeCertificate("new-hub");
  return {
    address: "https://192.0.2.7:7443",
    certificate: cert.der.toString("base64url"),
    fingerprint: fingerprintOf(cert.der),
    der: cert.der,
  };
}

type Rig = Awaited<ReturnType<typeof rig>>;

/**
 * A hand-over of the hub to `target` (maria's `other` by default) confirmed by both accounts:
 * the channels and the proposal's id.
 */
async function moving(r: Rig, target: "other" | "spare" = "other") {
  const admin = await r.connect(r.members.admin);
  const by = await r.connect(r.members[target]);
  const submitted = await r.submit(admin, r.members.admin, "hub.handover", {
    device: r.members[target].device.id,
  });
  const id = result(submitted)["proposal_id"] as string;
  assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
  // Second, on the target device itself with its own confirm key (5.11): maria's `other`, or
  // joseph's `spare`.
  assert.deepEqual(result(await r.decide(by, r.members[target], id)), { state: "confirmed" });
  return { admin, target: by, id };
}

/** The transfer opened on `ch` and read to its end: its chunks and its last event. */
async function transfer(
  ch: Channel,
  id: string,
  hub = newHub(),
): Promise<{ chunks: Record<string, unknown>[]; done: Record<string, unknown> }> {
  const reply = await ch.ask("hub.transfer", {
    proposal_id: id,
    address: hub.address,
    fingerprint: hub.fingerprint,
    certificate: hub.certificate,
  });
  assert.equal(reply["ok"], true, JSON.stringify(reply));
  const stream = reply["id"];
  const done = await ch.event((f) => f["stream"] === stream && f["done"] === true, 10_000);
  assert.ok(done !== null, "the transfer ended");
  const chunks = ch.unasked.filter((f) => f["stream"] === stream && f["done"] !== true);
  return { chunks, done };
}

describe("hub.handover: proposed and confirmed twice (5.11)", () => {
  // Fails if the administrator's confirmation carries the hand-over out alone, or a second one by
  // the administrator stands for the target's account's; or the target's account is not told of
  // it (proposals.changed), cannot see and confirm it second; or it is not then moving (frozen: a change refused with hub_moving, the
  // other pending proposals cancelled with hub_moved; reading still answered).
  it("the administrator, then the target's account; then frozen", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const maria = await r.connect(r.members.other);
    const other = await r.propose(admin);
    const id = result(
      await r.submit(admin, r.members.admin, "hub.handover", { device: r.members.other.device.id }),
    )["proposal_id"] as string;
    assert.equal(code(await r.decide(maria, r.members.other, id)), "not_found", "not hers yet");
    assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
    // The target's account is told (5.11 proposals.changed): when it was proposed, and again
    // once it became the one to confirm (merged into one after the second, at most once a second).
    await new Promise((resolve) => setTimeout(resolve, PROPOSALS_CHANGED_MIN_MS + 300));
    assert.equal(
      maria.unasked.filter((f) => f["event"] === "proposals.changed").length,
      2,
      "the target's device told twice",
    );
    // The administrator again: not the account to confirm now (the target's is). It may still
    // withdraw it (a rejection, below), so the refusal is the decision's, not the challenge's.
    assert.equal(code(await r.decide(admin, r.members.admin, id)), "not_allowed");
    const listed = result(await maria.ask("proposal.list")) as unknown as { proposal_id: string }[];
    assert.deepEqual(
      listed.map((p) => p.proposal_id),
      [id],
    );
    assert.deepEqual(result(await r.decide(maria, r.members.other, id)), { state: "confirmed" });
    // Frozen: changes refused, reading answered; the other proposal cancelled (hub_moved).
    assert.equal(
      code(
        await r.submit(admin, r.members.admin, "device.revoke", {
          device: r.members.spare.device.id,
        }),
      ),
      "hub_moving",
    );
    assert.equal((await admin.ask("proposal.list"))["ok"], true);
    const voided = result(await admin.ask("proposal.show", { proposal_id: other }));
    assert.deepEqual([voided["state"], voided["reason"]], ["cancelled", "hub_moved"]);
    // A decision is a change too: refused before anything else is looked at.
    const decided = await admin.ask("proposal.confirm", {
      proposal_id: other,
      nonce: "n".repeat(43),
      signature: "s".repeat(86),
    });
    assert.equal(code(decided), "hub_moving");
    // Each request that would change what is handed over: hub_moving, before its parameters
    // are looked at.
    for (const op of [
      "msg.send",
      "msg.ack",
      "msg.reject",
      "name.register",
      "name.unregister",
      "sub.add",
      "sub.remove",
      "notice.ack",
      "device.withdraw",
      "join.reject",
      "join.claim",
      "invite.decline",
      // A leave (0035): the device's record is kept until the new hub has it.
      "device.lines.leave",
    ]) {
      assert.equal(code(await maria.ask(op, {})), "hub_moving", op);
    }
  });

  // Fails if an account that is neither the administrator nor the target's can see, be
  // challenged for, confirm or reject a hand-over, before the first confirmation or after it
  // (withdrawing is its initiator's alone).
  it("a third account: nothing, before the first confirmation or after", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const db = r.reopen();
    const ana = { device: await FakeDevice.create(), key: null as KeyObject | null };
    const k = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const j = k.publicKey.export({ format: "jwk" });
    addLanDevice(db, { id: ana.device.id, user: addLanUser(db, "ana"), name: "ana-box" });
    addConfirmKey(db, { device: ana.device.id, jwk: { kty: "EC", crv: "P-256", x: j.x, y: j.y } });
    ana.key = k.privateKey;
    const third = await r.connect(ana);
    const id = result(
      await r.submit(admin, r.members.admin, "hub.handover", { device: r.members.other.device.id }),
    )["proposal_id"] as string;
    const nothing = async (when: string) => {
      assert.equal(code(await third.ask("proposal.show", { proposal_id: id })), "not_found", when);
      assert.equal(
        code(await third.ask("proposal.challenge", { proposal_id: id })),
        "not_found",
        when,
      );
      for (const kind of ["confirm", "reject"] as const) {
        assert.equal(code(await r.decide(third, ana, id, kind)), "not_found", `${when} ${kind}`);
      }
    };
    await nothing("before");
    assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
    await nothing("after");
  });

  // Fails if the second confirmation may come from another device of the target's account than
  // the target itself (5.11): the hub would freeze with the target not taking it over. To a
  // device of the administrator's own account: the administrator's device may not confirm it
  // second (may_confirm false, not_allowed); the target device does, and the hub freezes.
  it("the second confirmation: the target device itself", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const spare = await r.connect(r.members.spare);
    const id = result(
      await r.submit(admin, r.members.admin, "hub.handover", { device_name: "spare" }),
    )["proposal_id"] as string;
    assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
    const listed = (await admin.ask("proposal.list")) as Record<string, unknown>;
    const mine = (
      result(listed) as unknown as { proposal_id: string; may_confirm: boolean }[]
    ).find((p) => p.proposal_id === id);
    assert.equal(mine?.may_confirm, false);
    assert.equal(code(await r.decide(admin, r.members.admin, id)), "not_allowed");
    assert.deepEqual(result(await r.decide(spare, r.members.spare, id)), { state: "confirmed" });
    assert.equal(
      code(
        await r.submit(admin, r.members.admin, "device.revoke", {
          device: r.members.other.device.id,
        }),
      ),
      "hub_moving",
    );
  });

  // Fails if a hand-over the administrator confirmed cannot be withdrawn before the target's
  // account confirms (5.11 "撤回": a signed rejection), or is left half-done: rejected, its
  // staged record gone, and the target's confirmation then finding nothing; nothing frozen.
  it("withdrawn by the administrator before the target confirms", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const maria = await r.connect(r.members.other);
    const id = result(
      await r.submit(admin, r.members.admin, "hub.handover", { device: r.members.other.device.id }),
    )["proposal_id"] as string;
    assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
    // Listed for both, each told whether it may confirm it now: the administrator may only
    // withdraw it, maria may confirm it.
    const mayConfirm = async (ch: typeof admin) =>
      (
        result(await ch.ask("proposal.list")) as unknown as {
          proposal_id: string;
          may_confirm: boolean;
        }[]
      )
        .filter((p) => p.proposal_id === id)
        .map((p) => p.may_confirm);
    assert.deepEqual(await mayConfirm(admin), [false]);
    assert.deepEqual(await mayConfirm(maria), [true]);
    assert.deepEqual(result(await r.decide(admin, r.members.admin, id, "reject")), {
      state: "rejected",
    });
    assert.equal(code(await r.decide(maria, r.members.other, id)), "not_found");
    const staged = r.reopen().prepare("SELECT count(*) AS n FROM lan_handovers").get() as {
      n: number;
    };
    assert.equal(staged.n, 0);
    // Nothing frozen: a change goes through.
    assert.equal(
      (
        await r.submit(admin, r.members.admin, "device.revoke", {
          device: r.members.spare.device.id,
        })
      )["ok"],
      true,
    );
  });

  // Fails if the target's account cannot turn the hand-over down (a signed rejection), or its
  // staged record is left; or if the administrator could withdraw once the target confirmed
  // (frozen: no going back).
  it("turned down by the target's account; after its confirmation, no withdrawing", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const maria = await r.connect(r.members.other);
    const submit = async () =>
      result(
        await r.submit(admin, r.members.admin, "hub.handover", {
          device: r.members.other.device.id,
        }),
      )["proposal_id"] as string;
    const first = await submit();
    assert.equal(result(await r.decide(admin, r.members.admin, first))["state"], "pending");
    assert.deepEqual(result(await r.decide(maria, r.members.other, first, "reject")), {
      state: "rejected",
    });
    assert.equal(
      (r.reopen().prepare("SELECT count(*) AS n FROM lan_handovers").get() as { n: number }).n,
      0,
    );
    const second = await submit();
    assert.equal(result(await r.decide(admin, r.members.admin, second))["state"], "pending");
    assert.deepEqual(result(await r.decide(maria, r.members.other, second)), {
      state: "confirmed",
    });
    // Confirmed by the target (frozen now): nothing left to decide, no challenge for it.
    assert.equal(code(await r.decide(admin, r.members.admin, second, "reject")), "not_found");
    const p = result(await admin.ask("proposal.show", { proposal_id: second }));
    assert.equal(p["state"], "confirmed");
  });

  // Fails if hub.handover does not take its target by name among the administrator's own
  // devices, or takes one of another account by name (a name means one's own), or takes both
  // or neither.
  it("the target by name: the administrator's own; another account's by id only", async (t) => {
    const r = await rig(t);
    const admin = await r.connect(r.members.admin);
    const submit = (params: Record<string, unknown>) =>
      r.submit(admin, r.members.admin, "hub.handover", params);
    const byName = result(await submit({ device_name: "spare" }));
    const shown = result(await admin.ask("proposal.show", { proposal_id: byName["proposal_id"] }));
    assert.equal(
      (shown["content"] as { params: { device: string } }).params.device,
      r.members.spare.device.id,
    );
    assert.equal(code(await submit({ device_name: "other" })), "not_found");
    assert.equal(code(await submit({})), "bad_request");
    assert.equal(
      code(await submit({ device: r.members.other.device.id, device_name: "other" })),
      "bad_request",
    );
  });

  // Fails if a hand-over to a device of the administrator's own account cannot be confirmed by
  // that account twice (two confirmations, each its own challenge).
  it("to the administrator's own device: the same account confirms twice", async (t) => {
    const r = await rig(t);
    const { admin } = await moving(r, "spare");
    assert.equal(
      code(
        await r.submit(admin, r.members.admin, "device.revoke", {
          device: r.members.other.device.id,
        }),
      ),
      "hub_moving",
    );
  });

  // Fails if a hand-over to a target revoked, or whose confirm key went, since the proposal was
  // made can still be confirmed second: the target device itself confirms it (5.11), and with
  // no key in force it cannot; nothing frozen.
  it("the target checked again at the second confirmation", async (t) => {
    for (const change of [
      "UPDATE devices SET revoked_at = '2026-12-13T00:00:00Z' WHERE id = ?",
      "UPDATE confirm_keys SET revoked_at = '2026-12-13T00:00:00Z' WHERE device = ?",
    ]) {
      const r = await rig(t);
      const admin = await r.connect(r.members.admin);
      const target = await r.connect(r.members.spare);
      const spare = r.members.spare.device.id;
      const id = result(await r.submit(admin, r.members.admin, "hub.handover", { device: spare }))[
        "proposal_id"
      ] as string;
      assert.equal(result(await r.decide(admin, r.members.admin, id))["state"], "pending");
      const db = r.reopen();
      db.prepare(change).run(spare);
      const second = await r.decide(target, r.members.spare, id);
      assert.notEqual(second["ok"], true, change);
      const after = await r.submit(admin, r.members.admin, "device.revoke", {
        device: r.members.other.device.id,
      });
      assert.notEqual(code(after), "hub_moving", "not frozen");
    }
  });

  // Fails if anyone but the administrator may hand the hub over, or to a device that is not
  // there, or one without a confirm key in force, or while one is under way.
  it("refused: not the administrator, no such device, no confirm key, one under way", async (t) => {
    const r = await rig(t, { noKey: ["spare"] });
    const maria = await r.connect(r.members.other);
    const admin = await r.connect(r.members.admin);
    const refused = (f: Record<string, unknown>) => code(f);
    assert.equal(
      refused(
        await r.submit(maria, r.members.other, "hub.handover", {
          device: r.members.admin.device.id,
        }),
      ),
      "not_allowed",
    );
    assert.equal(
      refused(await r.submit(admin, r.members.admin, "hub.handover", { device: "x".repeat(43) })),
      "not_found",
    );
    assert.equal(
      refused(
        await r.submit(admin, r.members.admin, "hub.handover", {
          device: r.members.spare.device.id,
        }),
      ),
      "not_allowed",
    );
    assert.equal(
      refused(
        await r.submit(admin, r.members.admin, "hub.handover", {
          device: r.members.other.device.id,
          extra: 1,
        }),
      ),
      "bad_request",
    );
  });
});

describe("hub.transfer (5.11)", () => {
  // Fails if a transfer is opened for anyone but the target, or twice; or its chunks are not
  // every table handed over (in order, an empty one too), each row as stored; or its digest is
  // not SHA-256 over each chunk's 4-byte length and JCS bytes.
  it("the target's, once: every table, chunks and digest", async (t) => {
    const r = await rig(t);
    const m = await moving(r);
    const hub = newHub();
    const notTarget = await m.admin.ask("hub.transfer", {
      proposal_id: m.id,
      address: hub.address,
      fingerprint: hub.fingerprint,
      certificate: hub.certificate,
    });
    assert.equal(code(notTarget), "not_allowed");
    const { chunks, done } = await transfer(m.target, m.id, hub);
    assert.deepEqual(
      [...new Set(chunks.map((c) => c["table"]))],
      HANDED_OVER.map((h) => h.table),
    );
    assert.deepEqual(
      chunks.map((c) => c["seq"]),
      chunks.map((_c, i) => i + 1),
    );
    // Computed here as 5.11 writes it (not with the hub's own helper): each chunk's 4-byte
    // big-endian length, then its {seq, table, rows} in JCS.
    const hash = createHash("sha256");
    for (const c of chunks) {
      const body = Buffer.from(
        canonicalize({ seq: c["seq"], table: c["table"], rows: c["rows"] }),
        "utf8",
      );
      const length = Buffer.alloc(4);
      length.writeUInt32BE(body.length);
      hash.update(length);
      hash.update(body);
    }
    assert.equal(done["digest"], hash.digest("base64url"));
    const db = r.reopen();
    const devices = chunks.find((c) => c["table"] === "devices")?.["rows"];
    assert.deepEqual(
      devices,
      db
        .prepare("SELECT * FROM devices ORDER BY rowid")
        .all()
        .map((x) => ({ ...x })),
    );
    const meta = chunks.find((c) => c["table"] === "meta")?.["rows"] as { key: string }[];
    assert.deepEqual(
      meta.map((x) => x.key),
      ["lan_admin"],
    );
    const again = await m.target.ask("hub.transfer", {
      proposal_id: m.id,
      address: hub.address,
      fingerprint: hub.fingerprint,
      certificate: hub.certificate,
    });
    assert.equal(code(again), "not_allowed", "once per proposal");
  });

  // Fails if a new hub's fingerprint not its certificate's, a certificate a hub does not make, or
  // an address not an IP's is taken; or refusing one of them uses up the proposal's one stream.
  it("the new hub checked: bad_request, and the stream still to be opened", async (t) => {
    const r = await rig(t);
    const m = await moving(r);
    const hub = newHub();
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-384" });
    const p384 = certify("odd", privateKey, publicKey).der;
    const bad: Record<string, unknown>[] = [
      { ...hub, fingerprint: fingerprintOf(makeCertificate("x").der) },
      { ...hub, certificate: p384.toString("base64url"), fingerprint: fingerprintOf(p384) },
      { ...hub, address: "https://hub.example.com:7443" },
      { ...hub, address: "https://192.0.2.7:7443/path" },
      { ...hub, address: "http://192.0.2.7:7443" },
    ];
    for (const b of bad) {
      const f = await m.target.ask("hub.transfer", {
        proposal_id: m.id,
        address: b["address"],
        fingerprint: b["fingerprint"],
        certificate: b["certificate"],
      });
      assert.equal(code(f), "bad_request", JSON.stringify(b["address"]));
    }
    const { done } = await transfer(m.target, m.id, hub);
    assert.equal(typeof done["digest"], "string");
  });
});

describe("hub.transfer.commit and hub.moved (5.11)", () => {
  // Fails if a commit is taken with another digest, or from anyone but the target; or the
  // hub.moved it answers does not check against the old certificate (the network, the next
  // epoch, the address, fingerprint and certificate given, 7 days); or a second commit signs
  // anew; or every other device is not told, its connection then ended; or a device connecting
  // later gets anything but hub.moved before its connection ends with hub_moving.
  it("taken once, signed by the old hub, told to every device and every late one", async (t) => {
    const r = await rig(t);
    const m = await moving(r);
    const spare = await r.connect(r.members.spare);
    const hub = newHub();
    const { done } = await transfer(m.target, m.id, hub);
    const digest = done["digest"] as string;
    assert.equal(
      code(
        await m.target.ask("hub.transfer.commit", { proposal_id: m.id, digest: "x".repeat(43) }),
      ),
      "bad_request",
    );
    assert.equal(
      code(await m.admin.ask("hub.transfer.commit", { proposal_id: m.id, digest })),
      "transfer_failed",
    );
    const committed = result(
      await m.target.ask("hub.transfer.commit", { proposal_id: m.id, digest }),
    );
    const moved = committed["moved"] as { content: string; signature: string };
    const now = Math.floor(Date.now() / 1000);
    const c = checkMoved(moved, { certificate: r.hub.der, network_id: NETWORK, epoch: 1 }, now);
    assert.ok(typeof c !== "string", String(c));
    assert.deepEqual(
      [c.epoch, c.address, c.fingerprint, c.certificate, c.exp - c.at],
      [2, hub.address, hub.fingerprint, hub.certificate, MOVED_S],
    );
    // Every connection told, then ended with hub_moving.
    for (const ch of [spare, m.admin]) {
      const told = await ch.event((f) => f["event"] === "hub.moved");
      assert.deepEqual(told?.["moved"], moved);
      await ch.closed;
    }
    // A commit again (its reply lost, say): the same hub.moved, not signed anew.
    const late = await r.connect(r.members.other).catch(() => null);
    assert.equal(late, null, "a late connection gets no hello taken");
    // A late connection: hub.moved before anything, then the end.
    const raw = await rawConnection(r, "other");
    const first = await raw.event((f) => f["event"] === "hub.moved");
    assert.deepEqual(first?.["moved"], moved);
    const end = await raw.event((f) => f["id"] === null && f["ok"] === false);
    assert.equal((end?.["error"] as { code?: string })?.code, "hub_moving");
  });

  // Fails if a commit sent again for the same proposal by its target (its first reply lost)
  // signs anew rather than giving the hub.moved recorded, or the push goes out again.
  it("a second commit: the same hub.moved, recorded once, pushed once", async (t) => {
    const r = await rig(t);
    const db = r.reopen();
    const relay = openLanStores(r.dir).relay;
    t.after(() => relay.close());
    const [pushed, dropped]: [unknown[], string[]] = [[], []];
    const h = new Handover({
      db,
      ownSide: () => ({ device_name: "box", version: "0.2.0", hub_schema: hubSchema() }),
      relayDb: relay,
      proposals: { cancelPending: () => 0 } as unknown as Proposals,
      networkId: NETWORK,
      epoch: 1,
      keyPem: readFileSync(join(r.dir, "key.pem"), "utf8"),
      movedAll: (e) => pushed.push(e),
      moved: () => dropped.push("copy"),
      resume: () => {},
      retire: () => {},
    });
    const hub = newHub();
    const id = "p".repeat(22);
    db.prepare(
      `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at,
         started_at, stream_opened, address, fingerprint, certificate, digest)
       VALUES (?, ?, 'u', 'moving', 0, ?, 1, ?, ?, ?, 'd')`,
    ).run(id, "dev-t", Date.now(), hub.address, hub.fingerprint, hub.certificate);
    const target = { device: "dev-t", user: "u" } as never;
    const port = { open: () => assert.fail("no stream") } as never;
    const first = h.handle(target, "hub.transfer.commit", { proposal_id: id, digest: "d" }, port);
    const second = h.handle(target, "hub.transfer.commit", { proposal_id: id, digest: "d" }, port);
    assert.deepEqual(second, first);
    await new Promise((res) => setImmediate(res));
    assert.equal(pushed.length, 1, "pushed once");
    assert.deepEqual(dropped, ["copy"], "what was kept for going back goes with it (#1226)");
  });
});

describe("the hand-over's clock (5.11)", () => {
  // Fails if a hand-over not committed in ten minutes stays frozen, is not recorded failed
  // (transfer_failed), or a commit after that is taken; or a moved hub is ever unfrozen.
  it("ten minutes: unfrozen and failed; a commit then refused", async (t) => {
    const k = clock();
    const r = await rig(t, { now: k.now, sweepMs: 20 });
    const m = await moving(r);
    const { done } = await transfer(m.target, m.id);
    k.advance(TRANSFER_MS + 1000);
    await new Promise((res) => setTimeout(res, 200));
    const shown = result(await m.admin.ask("proposal.show", { proposal_id: m.id }));
    assert.deepEqual([shown["state"], shown["reason"]], ["failed", "transfer_failed"]);
    const after = await r.submit(m.admin, r.members.admin, "device.revoke", {
      device: r.members.spare.device.id,
    });
    assert.equal(after["ok"], true, "unfrozen");
    assert.equal(
      code(
        await m.target.ask("hub.transfer.commit", { proposal_id: m.id, digest: done["digest"] }),
      ),
      "transfer_failed",
    );
  });

  // Fails if a hub restarted while moving is not moving still (frozen), or times its ten minutes
  // from the restart rather than from when the hand-over started.
  it("restarted while moving: still moving, timed from its start", async (t) => {
    const k = clock();
    const r = await rig(t, { now: k.now, sweepMs: 20 });
    const m = await moving(r);
    await r.cloud.close();
    k.advance(TRANSFER_MS / 2);
    const again = await startLanHub(r.dir, { log: () => {}, now: k.now, sweepMs: 20 });
    t.after(() => again.close());
    const state = () =>
      (
        again.control
          .prepare("SELECT state FROM lan_handovers WHERE proposal_id = ?")
          .get(m.id) as {
          state: string;
        }
      ).state;
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(state(), "moving");
    // Ten minutes after the start (five after the restart): unfrozen.
    k.advance(TRANSFER_MS / 2 + 1000);
    for (let i = 0; i < 50 && state() === "moving"; i++) {
      await new Promise((res) => setTimeout(res, 20));
    }
    assert.equal(state(), "failed");
  });

  // Fails if a commit past the hand-over's ten minutes is taken because the sweep has not come
  // to it yet (it decides for itself).
  it("a commit past ten minutes: refused, whatever the sweep", async (t) => {
    const k = clock();
    const r = await rig(t, { now: k.now, sweepMs: 3_600_000 });
    const m = await moving(r);
    const { done } = await transfer(m.target, m.id);
    k.advance(TRANSFER_MS);
    assert.equal(
      code(
        await m.target.ask("hub.transfer.commit", { proposal_id: m.id, digest: done["digest"] }),
      ),
      "transfer_failed",
    );
  });

  // Fails if a moved hub is unfrozen when ten minutes have passed (it never is), or does not
  // retire at hub.moved's exp: its key and state removed, the hub stopped, the record of the
  // hand-over left (handed-over.json: whom it went to, where, at which epoch, when).
  it("moved: never unfrozen; retired at exp", async (t) => {
    const k = clock();
    let retired = false;
    const r = await rig(t, { now: k.now, sweepMs: 20, onRetired: () => (retired = true) });
    const m = await moving(r);
    // This hub took the network over itself once (hub accept): that record goes with it, so the
    // machine may take a hub over again.
    writeFileSync(join(r.dir, "handover.json"), "{}", { mode: 0o600 });
    writeFileSync(join(r.dir, "moved.json"), "{}", { mode: 0o600 });
    const { done } = await transfer(m.target, m.id);
    result(
      await m.target.ask("hub.transfer.commit", { proposal_id: m.id, digest: done["digest"] }),
    );
    k.advance(TRANSFER_MS + 1000);
    await new Promise((res) => setTimeout(res, 200));
    const state = () =>
      (
        r.reopen().prepare("SELECT state FROM lan_handovers WHERE proposal_id = ?").get(m.id) as {
          state: string;
        }
      ).state;
    assert.equal(state(), "moved", "never unfrozen");
    k.advance(MOVED_S * 1000);
    for (let i = 0; i < 100 && !retired; i++) await new Promise((res) => setTimeout(res, 20));
    assert.equal(retired, true);
    for (const f of [
      "key.pem",
      "hub.json",
      "control.db",
      "relay.db",
      "handover.json",
      "moved.json",
    ]) {
      assert.equal(existsSync(join(r.dir, f)), false, f);
    }
    const record = readHandedOver(r.dir);
    assert.equal(record?.network_id, NETWORK);
    assert.equal(record?.epoch, 2);
    assert.equal(record?.to.device_name, "other");
    assert.equal(typeof record?.to.fingerprint, "string");
    assert.ok((record?.exp ?? 0) > (record?.at ?? Infinity));
  });

  // Fails if a hub whose hand-over passed its exp while it was stopped (the machine off) starts
  // again, listening, rather than retiring at once: its key and state removed, the record left,
  // the start refused; or one restarted before its exp is retired (it still points late devices
  // to the new hub until then).
  it("past its exp while stopped: retired at its next start, nothing listened on", async (t) => {
    const k = clock();
    const r = await rig(t, { now: k.now, sweepMs: 60_000 });
    const m = await moving(r);
    const { done } = await transfer(m.target, m.id);
    result(
      await m.target.ask("hub.transfer.commit", { proposal_id: m.id, digest: done["digest"] }),
    );
    await r.cloud.close();
    k.advance(3600 * 1000);
    const before = await startLanHub(r.dir, { log: () => {}, now: k.now, sweepMs: 60_000 }).catch(
      (e: unknown) => e as Error,
    );
    assert.ok(!(before instanceof Error), `before its exp, started: ${String(before)}`);
    assert.ok(existsSync(join(r.dir, "key.pem")), "before its exp: its key kept");
    await before.close();
    k.advance(MOVED_S * 1000 + 1000);
    await assert.rejects(startLanHub(r.dir, { log: () => {}, now: k.now }), /retired/);
    for (const f of ["key.pem", "hub.json", "control.db", "relay.db"]) {
      assert.equal(existsSync(join(r.dir, f)), false, f);
    }
    assert.equal(readHandedOver(r.dir)?.to.device_name, "other");
  });
});

/** A device connection whose hello is not sent: what the hub says first. */
async function rawConnection(r: Rig, who: "admin" | "spare" | "other"): Promise<Channel> {
  return r.connectRaw(r.members[who]);
}

describe("what the snapshot and a moved hub take", () => {
  // Fails if what is handed over is read after the transfer's reply rather than before it: a
  // row written right after the reply would then go with it.
  it("the state as it was at the reply", async (t) => {
    const r = await rig(t);
    const m = await moving(r);
    const hub = newHub();
    const reply = await m.target.ask("hub.transfer", {
      proposal_id: m.id,
      address: hub.address,
      fingerprint: hub.fingerprint,
      certificate: hub.certificate,
    });
    r.reopen().prepare("INSERT INTO users (id, created) VALUES ('late', 'now')").run();
    const done = await m.target.event((f) => f["stream"] === reply["id"] && f["done"] === true);
    assert.ok(done !== null);
    const users = m.target.unasked
      .filter((f) => f["stream"] === reply["id"] && f["table"] === "users")
      .flatMap((f) => f["rows"] as { id: string }[]);
    assert.equal(
      users.some((u) => u.id === "late"),
      false,
    );
  });

  // Fails if the snapshot is read when the stream opens (after the reply) rather than before the
  // reply: here the stream is opened only once a row has been written meanwhile.
  it("read before the reply, not when the stream opens", async (t) => {
    const r = await rig(t);
    const db = r.reopen();
    const relay = openLanStores(r.dir).relay;
    t.after(() => relay.close());
    const h = new Handover({
      db,
      ownSide: () => ({ device_name: "box", version: "0.2.0", hub_schema: hubSchema() }),
      relayDb: relay,
      proposals: { cancelPending: () => 0 } as unknown as Proposals,
      networkId: NETWORK,
      epoch: 1,
      keyPem: readFileSync(join(r.dir, "key.pem"), "utf8"),
      movedAll: () => {},
      resume: () => {},
      retire: () => {},
    });
    const id = "q".repeat(22);
    db.prepare(
      `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at,
         started_at) VALUES (?, 'dev-t', 'u', 'moving', 0, ?)`,
    ).run(id, Date.now());
    let open!: () => void;
    const frames: Record<string, unknown>[] = [];
    const port = {
      open: () => ({
        id: "s",
        opened: new Promise<void>((resolve) => {
          open = resolve;
        }),
        emit: async (f: Record<string, unknown>) => {
          frames.push(f);
          return true;
        },
        end: (f: Record<string, unknown>) => frames.push(f),
      }),
    } as never;
    const hub = newHub();
    h.handle(
      { device: "dev-t", user: "u" } as never,
      "hub.transfer",
      { proposal_id: id, ...hub },
      port,
    );
    db.prepare("INSERT INTO users (id, created) VALUES ('late', 'now')").run();
    open();
    for (let i = 0; i < 100 && !frames.some((f) => f["done"] === true); i++) {
      await new Promise((res) => setTimeout(res, 5));
    }
    const users = frames
      .filter((f) => f["table"] === "users")
      .flatMap((f) => f["rows"] as { id: string }[]);
    assert.ok(users.length > 0);
    assert.equal(
      users.some((u) => u.id === "late"),
      false,
    );
  });

  // Fails if a moved hub answers anything that came packed in with the upgrade (a hello and
  // requests in the same write): it must say hub.moved first and end, never answer them.
  it("a hello and requests packed with the upgrade: hub.moved, the end, nothing answered", async (t) => {
    const r = await rig(t);
    const m = await moving(r);
    const { done } = await transfer(m.target, m.id);
    result(
      await m.target.ask("hub.transfer.commit", { proposal_id: m.id, digest: done["digest"] }),
    );
    await new Promise((res) => setTimeout(res, 50));
    const spare = r.members.spare;
    const token = await r.tokenOf(spare);
    const port = r.cloud.port;
    const url = `wss://127.0.0.1:${port}/v1/device`;
    const dpop = await spare.device.proof({ htu: url, accessToken: token });
    const head =
      `GET /v1/device HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\n` +
      `Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n` +
      `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n` +
      `Authorization: DPoP ${token}\r\nDPoP: ${dpop}\r\n\r\n`;
    const frames = [
      { op: "hello", v: 1, device: { version: "0.2.0" }, queue: null },
      { id: "r1", op: "proposal.list" },
      { id: "r2", op: "sync.pull", lines: [] },
    ].map((f) => masked(JSON.stringify(f)));
    const got = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const s = tlsConnect(
        { host: "127.0.0.1", port, ca: [pemOf(r.hub.der)], checkServerIdentity: () => undefined },
        () => s.write(Buffer.concat([Buffer.from(head), ...frames])),
      );
      s.on("data", (d: Buffer) => chunks.push(d));
      s.on("close", () => resolve(Buffer.concat(chunks)));
      s.on("error", reject);
      setTimeout(() => s.destroy(), 3000);
    });
    const texts = serverTexts(got.subarray(got.indexOf("\r\n\r\n") + 4));
    assert.equal(JSON.parse(texts[0] as string)["event"], "hub.moved");
    assert.equal(
      (JSON.parse(texts[1] as string) as { error?: { code?: string } }).error?.code,
      "hub_moving",
    );
    assert.equal(texts.length, 2, "nothing answered");
  });
});

/** A client's text frame, masked (RFC 6455 5.3). */
function masked(text: string): Buffer {
  const body = Buffer.from(text, "utf8");
  const mask = randomBytes(4);
  const head =
    body.length < 126
      ? Buffer.from([0x81, 0x80 | body.length])
      : Buffer.from([0x81, 0x80 | 126, body.length >> 8, body.length & 0xff]);
  const out = Buffer.from(body);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) ^ (mask[i % 4] as number);
  return Buffer.concat([head, mask, out]);
}

/** The server's text frames in `data` (unmasked; a close frame ends them). */
function serverTexts(data: Buffer): string[] {
  const out: string[] = [];
  let at = 0;
  while (at + 2 <= data.length) {
    const op = (data[at] as number) & 0x0f;
    let len = (data[at + 1] as number) & 0x7f;
    let off = at + 2;
    if (len === 126) {
      len = data.readUInt16BE(off);
      off += 2;
    } else if (len === 127) {
      len = Number(data.readBigUInt64BE(off));
      off += 8;
    }
    if (op === 0x8) break;
    if (op === 0x1) out.push(data.subarray(off, off + len).toString("utf8"));
    at = off + len;
  }
  return out;
}

describe("TLS 1.3 only (5.11)", () => {
  // Fails if the hub takes a TLS 1.2 handshake (only batolin's own clients connect, all 1.3),
  // or a device's pinned connection would offer less than 1.3.
  it("the hub refuses TLS 1.2; a device asks for 1.3", async (t) => {
    const r = await rig(t);
    const outcome = await new Promise<string>((resolve) => {
      const s = tlsConnect(
        {
          host: "127.0.0.1",
          port: r.cloud.port,
          ca: [pemOf(r.hub.der)],
          checkServerIdentity: () => undefined,
          maxVersion: "TLSv1.2",
        },
        () => {
          resolve("connected");
          s.end();
        },
      );
      s.on("error", (e) => resolve((e as NodeJS.ErrnoException).code ?? e.message));
    });
    assert.notEqual(outcome, "connected");
    const tls = pinnedTls({
      certificate: r.hub.der.toString("base64url"),
      fingerprint: r.fingerprint,
    });
    assert.equal(tls.minVersion, "TLSv1.3");
  });
});
