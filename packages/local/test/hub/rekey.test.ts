import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";
import {
  CERT_FILE,
  KEY_FILE,
  REKEY_FILE,
  readHub,
  readRekeyed,
  writeRekeyed,
} from "../../src/hub/lan/hub-data.ts";
import { readKeptMoved } from "../../src/hub/lan/kept-moved.ts";
import { checkMoved } from "../../src/hub/lan/moved.ts";
import { settleRekey } from "../../src/hub/lan/rekey.ts";
import { startLanHub } from "../../src/hub/lan/start.ts";
import { writeFileSync } from "../helpers.ts";
import { newHubPlace } from "./lan-network.ts";
import { code, LOOPBACK_TOO, NETWORK, result, rig } from "./lan-rig.ts";

// hub.rekey (5.11, decision 0052) on the hub's side: who may, what is replaced, what is told, and
// a hub cut short in the middle of it. The devices' side, by processes: ../e2e/hub-restored.test.ts.

async function hub(t: TestContext) {
  const { address } = await newHubPlace();
  let again = 0;
  const r = await rig(t, {
    lanAddress: address,
    addressCheck: LOOPBACK_TOO,
    onRekeyed: () => again++,
  });
  const admin = await r.connect(r.members.admin);
  const submitted = async () =>
    result(await r.submit(admin, r.members.admin, "hub.rekey", {}))["proposal_id"] as string;
  /** Started anew after `r.cloud` is closed: the hub as its files are then. */
  const anew = async () => {
    const h = await startLanHub(r.dir, { log: () => {}, addressCheck: LOOPBACK_TOO });
    t.after(() => h.close());
    return h;
  };
  /** Whether the old private key is in any file of the hub's directory. */
  const oldKeyLeft = () => {
    const secret = r.hub.keyPem.split("\n")[1] as string;
    return readdirSync(r.dir).filter((f) => readFileSync(join(r.dir, f)).includes(secret));
  };
  const pinned = { certificate: r.hub.der, network_id: NETWORK, epoch: r.hub.file.epoch };
  const followable = () => {
    const c = checkMoved(readKeptMoved(r.dir), pinned, Date.now() / 1000, LOOPBACK_TOO);
    assert.ok(typeof c !== "string", String(c));
    return c;
  };
  return { ...r, admin, submitted, anew, oldKeyLeft, followable, again: () => again };
}

describe("a hub's certificate renewed", () => {
  it("is the administrator's to ask, and not for a hub no other device reaches", async (t) => {
    const r = await hub(t);
    const other = await r.connect(r.members.other);
    assert.equal(code(await r.submit(other, r.members.other, "hub.rekey", {})), "not_allowed");
    const alone = await rig(t, { addressCheck: LOOPBACK_TOO });
    const ch = await alone.connect(alone.members.admin);
    const f = await alone.submit(ch, alone.members.admin, "hub.rekey", {});
    assert.equal(code(f), "not_allowed", JSON.stringify(f));
  });

  // Fails if the key stays, the epoch does not go up by one, a device pinning the old certificate
  // would not take the hub.moved, one connected is not told, or what waited is left waiting.
  it("confirmed: new files, every device told, what waited cancelled", async (t) => {
    const r = await hub(t);
    const waiting = await r.propose(r.admin);
    // An invitation, which has the old certificate in it (0063).
    r.reopen().exec(`INSERT INTO lan_admissions
      (id, name, line, prefix, open, user_id, device, by_session, created, expires)
      VALUES ('i', 'bob', 'team', 'bob-', '{}', 'u', 'd', 0, 0, ${Date.now() + 3_600_000})`);
    const other = await r.connect(r.members.other);
    const id = await r.submitted();
    assert.equal(readRekeyed(r.dir), null, "nothing made before it is confirmed");
    assert.deepEqual(result(await r.decide(r.admin, r.members.admin, id)), { state: "confirmed" });
    for (const ch of [r.admin, other]) {
      const e = await ch.event((f) => f["event"] === "hub.moved");
      assert.ok(e !== null, "told");
      await ch.closed;
    }
    assert.equal(r.again(), 1);
    const now = readHub(r.dir);
    assert.equal(now?.file.epoch, r.hub.file.epoch + 1);
    assert.notEqual(now?.file.certificate.fingerprint, r.hub.file.certificate.fingerprint);
    assert.equal(r.followable().fingerprint, now?.file.certificate.fingerprint);
    assert.equal(existsSync(join(r.dir, REKEY_FILE)), false);
    await r.cloud.close();
    assert.deepEqual(r.oldKeyLeft(), []);
    const h = await r.anew();
    assert.equal(h.proposals.get(waiting)?.state, "cancelled");
    const { ended } = r.reopen().prepare("SELECT ended FROM lan_admissions").get() as {
      ended: string | null;
    };
    assert.equal(ended, "hub_changed");
  });

  // Fails if a hub cut short after the confirmation comes back with the old certificate (the
  // administrator was told it was replaced), or one not confirmed with the new.
  it("cut short: carried through if it was confirmed, else as it was", async (t) => {
    for (const confirmed of [true, false]) {
      const r = await hub(t);
      const id = await r.submitted();
      await r.cloud.close();
      const { fingerprint } = r.hub.file.certificate;
      // As it is once its transaction is in, and nothing more: the record of a real one.
      const made = record();
      writeRekeyed(r.dir, { ...made, proposal_id: id });
      const db = new DatabaseSync(join(r.dir, "control.db"));
      if (confirmed) db.prepare("UPDATE proposals SET state = 'confirmed' WHERE id = ?").run(id);
      db.close();
      assert.equal(readHub(r.dir)?.file.certificate.fingerprint, fingerprint, "not yet");
      await (await r.anew()).close();
      const now = readHub(r.dir)?.file.certificate.fingerprint;
      assert.equal(now, confirmed ? made.fingerprint : fingerprint);
      assert.equal(existsSync(join(r.dir, REKEY_FILE)), false);
    }
  });

  // Fails if a hub cut between two of its files does not start again (its certificate and
  // hub.json do not agree), or anything reads it as damaged meanwhile.
  it("cut between two of the files: read as the new one, and finished", async (t) => {
    const made = record();
    for (const upTo of [0, 1, 2]) {
      const r = await hub(t);
      await r.cloud.close();
      writeRekeyed(r.dir, { ...made, applying: true });
      const parts: [string, string][] = [
        [KEY_FILE, made.key],
        [CERT_FILE, pemOf(Buffer.from(made.certificate, "base64url"))],
      ];
      for (const [name, text] of parts.slice(0, upTo)) {
        writeFileSync(join(r.dir, name), text, { mode: 0o600 });
      }
      assert.equal(readHub(r.dir)?.file.certificate.fingerprint, made.fingerprint);
      await (await r.anew()).close();
      assert.equal(readHub(r.dir)?.file.epoch, made.epoch);
      assert.equal(existsSync(join(r.dir, REKEY_FILE)), false);
      assert.deepEqual(r.oldKeyLeft(), []);
    }
  });
});

// Fails if another process (hub status) reads the hub as damaged while its files are replaced: that
// it goes on with the new one is written down before the first of them.
it("a rekey that stops half way: the hub is read as the new one", async (t) => {
  const made = record();
  const r = await hub(t);
  const id = await r.submitted();
  await r.cloud.close();
  const db = new DatabaseSync(join(r.dir, "control.db"));
  db.prepare("UPDATE proposals SET state = 'confirmed' WHERE id = ?").run(id);
  db.close();
  writeRekeyed(r.dir, { ...made, proposal_id: id });
  // The certificate cannot be replaced, so it stops after the key.
  rmSync(join(r.dir, CERT_FILE));
  mkdirSync(join(r.dir, CERT_FILE));
  assert.throws(() => settleRekey(r.dir, () => {}));
  assert.equal(readHub(r.dir)?.file.certificate.fingerprint, made.fingerprint);
});

/** A rekey's record, of a certificate made here. */
function record() {
  const c = makeCertificate("made");
  return {
    ...{ v: 1 as const, proposal_id: "P".repeat(22), applying: false, epoch: 2 },
    ...{ fingerprint: c.fingerprint, certificate: c.der.toString("base64url"), key: c.keyPem },
    moved: { content: "e30", signature: "e30" },
  };
}
