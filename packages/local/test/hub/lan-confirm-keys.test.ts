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
  revokeConfirmKeysOfDevice,
  revokeConfirmKeysOfUser,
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

  // Fails if revoking by device touches another device's key, or by account leaves one of the
  // account's devices' keys in force or touches another account's; or a revoked key is dropped.
  it("revoked by device, and by account (user.reset)", (t) => {
    const db = hub(t);
    const user = (
      db.prepare("SELECT user FROM devices WHERE id = 'dev-1'").get() as { user: string }
    ).user;
    db.prepare("INSERT INTO devices (id, user, name, created) VALUES ('dev-2', ?, 'b', 'now')").run(
      user,
    );
    db.prepare("INSERT INTO users (id, created) VALUES ('u-2', 'now')").run();
    db.prepare(
      "INSERT INTO devices (id, user, name, created) VALUES ('dev-3', 'u-2', 'c', 'now')",
    ).run();
    for (const d of ["dev-1", "dev-2", "dev-3"]) addConfirmKey(db, { device: d, jwk: jwk() });
    assert.equal(revokeConfirmKeysOfDevice(db, "dev-2"), 1);
    assert.equal(currentConfirmKey(db, "dev-2"), null);
    assert.notEqual(currentConfirmKey(db, "dev-1"), null, "another device's left");
    assert.equal(revokeConfirmKeysOfDevice(db, "dev-2"), 0, "none in force any more");
    // The account's devices still in force: dev-1 and the hub machine's (its first start's key).
    assert.equal(revokeConfirmKeysOfUser(db, user), 2);
    assert.equal(currentConfirmKey(db, "dev-1"), null);
    assert.equal(currentConfirmKey(db, "hub-box"), null);
    assert.notEqual(currentConfirmKey(db, "dev-3"), null, "another account's left");
    assert.equal(
      (db.prepare("SELECT count(*) AS n FROM confirm_keys").get() as { n: number }).n,
      4,
      "kept as rows",
    );
  });
});

describe("the confirm key notices (5.11: confirm_key.added, confirm_key.revoked)", () => {
  /** The account's notices' events after the hub's first start, in order, with device names. */
  const told = (db: ReturnType<typeof hub>, user: string, from: number) =>
    (
      db
        .prepare("SELECT event FROM user_notices WHERE user_id = ? AND id > ? ORDER BY id")
        .all(user, from) as { event: string }[]
    ).map((r) => {
      const e = JSON.parse(r.event) as { event: string; device_name: string };
      return `${e.event} ${e.device_name}`;
    });
  const last = (db: ReturnType<typeof hub>) =>
    (db.prepare("SELECT coalesce(max(id), 0) AS id FROM user_notices").get() as { id: number }).id;
  const userOf = (db: ReturnType<typeof hub>) =>
    (db.prepare("SELECT user FROM devices WHERE id = 'dev-1'").get() as { user: string }).user;

  // Fails if registering a key, revoking a device's, revoking an account's, or a reset's change
  // of key does not tell the account's devices, naming the device.
  it("added, revoked by device, revoked by account, replaced", (t) => {
    const db = hub(t);
    const user = userOf(db);
    let from = last(db);
    addConfirmKey(db, { device: "dev-1", jwk: confirmJwk(), by: "phone" });
    assert.deepEqual(told(db, user, from), ["confirm_key.added box"]);
    const lastBy = () =>
      (
        JSON.parse(
          (
            db.prepare("SELECT event FROM user_notices ORDER BY id DESC LIMIT 1").get() as {
              event: string;
            }
          ).event,
        ) as { by: unknown }
      ).by;
    assert.equal(lastBy(), "phone", "by: the device it was confirmed on");
    // Which device's, which key, and whether it is the first: what lets that device not warn.
    const about = () => {
      const { event } = db
        .prepare("SELECT event FROM user_notices ORDER BY id DESC LIMIT 1")
        .get() as { event: string };
      const { device_id, key, first } = JSON.parse(event) as Record<string, unknown>;
      return [device_id, key, first];
    };
    assert.deepEqual(about(), ["dev-1", currentConfirmKey(db, "dev-1")?.thumbprint, true]);
    from = last(db);
    replaceConfirmKey(db, { device: "dev-1", jwk: confirmJwk() });
    assert.deepEqual(told(db, user, from), ["confirm_key.revoked box", "confirm_key.added box"]);
    const next = currentConfirmKey(db, "dev-1")?.thumbprint;
    assert.deepEqual(about(), ["dev-1", next, false], "a reset's is not the first");
    from = last(db);
    revokeConfirmKeysOfDevice(db, "dev-1");
    assert.deepEqual(told(db, user, from), ["confirm_key.revoked box"]);
    assert.equal(lastBy(), null, "by none: null");
    from = last(db);
    assert.equal(revokeConfirmKeysOfDevice(db, "dev-1"), 0);
    assert.deepEqual(told(db, user, from), [], "nothing revoked, nothing told");
    addConfirmKey(db, { device: "dev-1", jwk: confirmJwk() });
    from = last(db);
    revokeConfirmKeysOfUser(db, user);
    // The hub machine's device (its key from the first start) and dev-1.
    assert.equal(told(db, user, from).length, 2);
    assert.ok(told(db, user, from).every((e) => e.startsWith("confirm_key.revoked ")));
  });
});
