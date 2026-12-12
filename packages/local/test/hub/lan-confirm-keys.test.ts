import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { thumbprint } from "../../src/hub/jws.ts";
import { addLanDevice, initNetwork } from "../../src/hub/lan/accounts.ts";
import {
  addConfirmKey,
  ConfirmKeyRefused,
  currentConfirmKey,
  replaceConfirmKey,
} from "../../src/hub/lan/confirm-keys.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { confirmJwk } from "./confirm-jwk.ts";

// The confirm keys a LAN hub registers (5.11 "人在场", the LAN chain's second step): one public
// key in force per device, changed only by a reset, the revoked ones kept.

function hub(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-confirm-keys-")));
  chmodSync(dir, 0o700);
  const stores = openLanStores(dir);
  t.after(() => {
    stores.relay.close();
    stores.control.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = stores.control;
  // The first start registers the hub machine's device with its key; dev-1, recorded after it
  // for the same account, has none yet.
  const { user } = initNetwork(db, {
    admin: "julian",
    device: { id: "hub-box", name: "hub", confirmKey: confirmJwk() },
  });
  addLanDevice(db, { id: "dev-1", user, name: "box" });
  return db;
}

/** A fresh P-256 public JWK, its members in another order than the canonical one. */
function jwk(): Record<string, string> {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const j = publicKey.export({ format: "jwk" }) as Record<string, string>;
  return { y: j["y"] as string, x: j["x"] as string, crv: "P-256", kty: "EC" };
}

describe("confirm keys on a LAN hub (5.11)", () => {
  // Fails if a device's key is not registered with its RFC 7638 thumbprint and a canonical JWK,
  // or is not the one read back as in force.
  it("registered with its thumbprint; read back", (t) => {
    const db = hub(t);
    const key = jwk();
    const { thumbprint: tp } = addConfirmKey(db, { device: "dev-1", jwk: key });
    assert.equal(tp, thumbprint(key));
    assert.deepEqual(currentConfirmKey(db, "dev-1"), {
      thumbprint: tp,
      jwk: { kty: "EC", crv: "P-256", x: key["x"], y: key["y"] },
    });
    assert.equal(currentConfirmKey(db, "dev-2"), null);
    // Stored as checked: the canonical members, in their order, whatever order they came in.
    const stored = db.prepare("SELECT jwk FROM confirm_keys WHERE device = 'dev-1'").get() as {
      jwk: string;
    };
    assert.equal(stored.jwk, `{"kty":"EC","crv":"P-256","x":"${key["x"]}","y":"${key["y"]}"}`);
  });

  // Fails if anything but a P-256 public key is taken (a private member, another member, another
  // curve), a device not recorded or revoked gets a key, a device gets a second key in force
  // without a reset, or one key is registered twice.
  it("refused: not a public P-256 key, no live device, a second key, a key used before", (t) => {
    const db = hub(t);
    const key = jwk();
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const priv = privateKey.export({ format: "jwk" });
    const ed = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    for (const bad of [priv, { ...key, kid: "x" }, ed, { ...key, crv: "P-384" }, "jwk"]) {
      assert.throws(
        () => addConfirmKey(db, { device: "dev-1", jwk: bad }),
        ConfirmKeyRefused,
        JSON.stringify(bad).slice(0, 40),
      );
    }
    assert.throws(() => addConfirmKey(db, { device: "nope", jwk: key }), /there is no device/);
    addConfirmKey(db, { device: "dev-1", jwk: key });
    assert.throws(
      () => addConfirmKey(db, { device: "dev-1", jwk: jwk() }),
      /only a reset replaces it/,
    );
    db.prepare(
      "INSERT INTO devices (id, user, name, created) SELECT 'dev-2', user, 'b', created FROM devices WHERE id = 'dev-1'",
    ).run();
    assert.throws(() => addConfirmKey(db, { device: "dev-2", jwk: key }), /registered already/);
    db.prepare("UPDATE devices SET revoked_at = '2026-12-12T00:00:00Z' WHERE id = 'dev-2'").run();
    assert.throws(() => addConfirmKey(db, { device: "dev-2", jwk: jwk() }), /is revoked/);
  });

  // Fails if a reset does not revoke the key in force and register the new one together, keeps
  // the old one in force, drops its row, or lets an old key back in.
  it("a reset: the old key revoked and kept, the new one in force", (t) => {
    const db = hub(t);
    const first = jwk();
    const old = addConfirmKey(db, { device: "dev-1", jwk: first });
    const next = replaceConfirmKey(db, { device: "dev-1", jwk: jwk() });
    assert.equal(currentConfirmKey(db, "dev-1")?.thumbprint, next.thumbprint);
    const rows = db
      .prepare("SELECT thumbprint, revoked_at FROM confirm_keys WHERE device = 'dev-1' ORDER BY id")
      .all() as { thumbprint: string; revoked_at: string | null }[];
    assert.deepEqual(
      rows.map((r) => [r.thumbprint, r.revoked_at === null]),
      [
        [old.thumbprint, false],
        [next.thumbprint, true],
      ],
    );
    assert.throws(
      () => replaceConfirmKey(db, { device: "dev-1", jwk: first }),
      /registered already/,
    );
    assert.equal(currentConfirmKey(db, "dev-1")?.thumbprint, next.thumbprint, "nothing changed");
  });

  // Fails if the database itself lets a device have two keys in force (the partial unique index),
  // whatever the functions check.
  it("one key in force per device, also in the table itself", (t) => {
    const db = hub(t);
    addConfirmKey(db, { device: "dev-1", jwk: jwk() });
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO confirm_keys (device, thumbprint, jwk, created) VALUES ('dev-1', 'x', '{}', 'now')",
        )
        .run(),
    );
  });
});
