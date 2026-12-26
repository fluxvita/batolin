import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { confirmPage } from "../../src/cli/confirm-page.ts";
import { checkCode } from "../../src/hub/device/register.ts";
import { thumbprint } from "../../src/hub/jws.ts";
import { addLanDevice } from "../../src/hub/lan/accounts.ts";
import { PAIR_CODE_GRANT } from "../../src/hub/lan/pair-grant.ts";
import { PAIR_CODE_MS, PAIRS_PER_MINUTE } from "../../src/hub/lan/pairing.ts";
import { readSecretCode, writeSecretCode } from "../../src/hub/lan/secret-code.ts";
import { FakeDevice } from "./fake-device.ts";
import { code, result, rig } from "./lan-rig.ts";

// Accounts on a LAN hub and the pairing code that brings an account's first device in (5.11 "人",
// "配对码", decision 0053).

const b64 = (byte: number, n: number) => Buffer.alloc(n, byte).toString("base64url");

describe("a code to hand over", () => {
  // Fails if a code does not carry the secret and the whole fingerprint, cannot be read back as a
  // person may type it, or something that is not one is taken.
  it("77 characters, read back however it is typed", () => {
    for (const c of [
      { secret: b64(0, 16), fingerprint: b64(0, 32) },
      { secret: b64(255, 16), fingerprint: b64(255, 32) },
      { secret: "AAECAwQFBgcICQoLDA0ODw", fingerprint: b64(171, 32) },
    ]) {
      const text = writeSecretCode(c);
      assert.match(text, /^([0-9A-HJKMNP-TV-Z]{5}-){15}[0-9A-HJKMNP-TV-Z]{2}$/);
      const typed = text
        .toLowerCase()
        .replaceAll("-", " ")
        .replaceAll("0", "o")
        .replaceAll("1", "l");
      assert.deepEqual([readSecretCode(text), readSecretCode(` ${typed}\n`)], [c, c]);
    }
    const good = writeSecretCode({ secret: b64(1, 16), fingerprint: b64(2, 32) });
    for (const bad of [
      "",
      good.slice(0, -1),
      `${good}0`,
      good.replace(/^./, "U"),
      good.replace(/.$/, "1"),
    ]) {
      assert.equal(readSecretCode(bad), null, bad);
    }
  });
});

async function hub(t: TestContext) {
  let clock = Date.now();
  const r = await rig(t, { now: () => clock });
  const db = r.reopen();
  const admin = await r.connect(r.members.admin);
  const add = async (name: unknown, m = r.members.admin, ch = admin) =>
    r.submit(ch, m, "user.add", { name });
  /** An account added and confirmed: the reply of the confirmation. */
  const added = async (name: string) => {
    const id = result(await add(name))["proposal_id"] as string;
    return result(await r.decide(admin, r.members.admin, id));
  };
  /** `device` hands a code over, as device join --pair does. */
  const pair = async (
    text: string,
    device: FakeDevice,
    name = "alice-laptop",
    own?: { kty: "EC"; crv: "P-256"; x: string; y: string },
  ) => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    const confirm =
      own ?? ({ kty, crv, x, y } as { kty: "EC"; crv: "P-256"; x: string; y: string });
    const got = await r.post(
      "/oauth/token",
      {
        grant_type: PAIR_CODE_GRANT,
        pair_key: readSecretCode(text)?.secret ?? "",
        device_jwk: JSON.stringify(device.jwk),
        confirm_jwk: JSON.stringify(confirm),
        device_name: name,
      },
      device,
    );
    return { ...got, confirm };
  };
  const notices = (event: string) =>
    (
      db
        .prepare("SELECT a.name, n.event FROM user_notices n JOIN lan_accounts a USING (user_id)")
        .all() as {
        name: string;
        event: string;
      }[]
    )
      .map((n) => ({ to: n.name, ...(JSON.parse(n.event) as Record<string, unknown>) }))
      .filter((n) => (n as Record<string, unknown>)["event"] === event) as Record<
      string,
      unknown
    >[];
  /** A device whose clock is the hub's. */
  const device = () => FakeDevice.create(() => clock);
  /** As a device's hello taken records it. */
  const seen = (d: FakeDevice) =>
    db.prepare("UPDATE devices SET last_seen = 1 WHERE id = ?").run(d.id);
  return {
    r,
    db,
    admin,
    add,
    added,
    pair,
    notices,
    device,
    seen,
    later: (ms: number) => (clock += ms),
  };
}

describe("user.add", () => {
  // Fails if the code is not given to who confirmed, is given anywhere else or kept as it is, or
  // does not carry this hub's certificate.
  it("the code in the confirmation's reply alone, its hash kept", async (t) => {
    const h = await hub(t);
    const got = await h.added("alice");
    const read = readSecretCode(got["pair_code"] as string);
    assert.equal(read?.fingerprint, h.r.fingerprint);
    const kept = JSON.stringify(
      ["lan_pair_codes", "proposals", "user_notices"].map((x) =>
        h.db.prepare(`SELECT * FROM ${x}`).all(),
      ),
    );
    assert.ok(kept.includes("alice"));
    assert.ok(!kept.includes(read?.secret as string));
    assert.ok(!JSON.stringify(h.admin.unasked).includes(got["pair_code"] as string));
  });

  // Fails if the accounts are shown to anybody but the administrator, or not as they are.
  it("user.list", async (t) => {
    const h = await hub(t);
    const { pair_code } = await h.added("alice");
    const list = async () =>
      (result(await h.admin.ask("user.list")) as unknown as Record<string, unknown>[]).map((u) => [
        u["name"],
        u["admin"],
        u["devices"],
        u["pairing_until"] !== null,
      ]);
    const julian = ["julian", true, 2, false];
    const maria = ["maria", false, 1, false];
    assert.deepEqual(await list(), [["alice", false, 0, true], julian, maria]);
    await h.pair(pair_code as string, await h.device());
    assert.deepEqual(await list(), [["alice", false, 1, false], julian, maria]);
    const other = await h.r.connect(h.r.members.other);
    assert.equal(code(await other.ask("user.list")), "not_allowed");
  });

  // Fails if anybody but the administrator adds accounts, or a name is taken that is not one.
  it("the administrator's alone; names checked", async (t) => {
    const h = await hub(t);
    const other = await h.r.connect(h.r.members.other);
    assert.equal(code(await h.add("alice", h.r.members.other, other)), "not_allowed");
    for (const name of ["", "Alice", "a b", "lan:alice", 7]) {
      assert.equal(code(await h.add(name)), "bad_request", String(name));
    }
  });

  // Fails if an account a device of which has been in is given a code, by which another person could
  // come in; or the administrator is, whose device is the hub's own.
  it("not for an account that has had a device, nor the administrator", async (t) => {
    const h = await hub(t);
    const { pair_code } = await h.added("alice");
    const device = await h.device();
    assert.equal((await h.pair(pair_code as string, device)).status, 200);
    h.seen(device);
    // How many of theirs are on the hub, for the command to say.
    const inUse = async () => {
      const { error } = (await h.add("alice")) as { error?: Record<string, unknown> };
      return [error?.["code"], error?.["in_use"]];
    };
    assert.deepEqual(await inUse(), ["not_allowed", 1]);
    h.db.prepare("UPDATE devices SET revoked_at = 'x' WHERE id = ?").run(device.id);
    assert.deepEqual(await inUse(), ["not_allowed", 0], "revoked since, too");
    // Also when no device of theirs has connected yet, as right after hub start.
    h.db.prepare("UPDATE devices SET last_seen = NULL").run();
    assert.equal(code(await h.add("julian")), "not_allowed");
  });

  // Fails if a device that never connected keeps its person out: its record stays or is revoked (a
  // revoked key never comes in again); its token goes on; or the administrator is not shown it.
  it("a device that never connected: named, let go, in again with the new code", async (t) => {
    const h = await hub(t);
    const device = await h.device();
    const before = (await h.added("alice"))["pair_code"] as string;
    const first = await h.pair(before, device);
    assert.equal(first.status, 200);
    const id = result(await h.add("alice"))["proposal_id"] as string;
    const shown = result(await h.admin.ask("proposal.show", { proposal_id: id }));
    const content = shown["content"] as { params: Record<string, unknown> };
    assert.deepEqual(content.params["never_connected"], [
      { device: device.id, device_name: "alice-laptop" },
    ]);
    const said = confirmPage(content, "en");
    const at = said.findIndex((l) => l.includes("never connected"));
    assert.deepEqual(said.slice(at + 1, at + 4), [
      "  device name:",
      '  │ "alice-laptop"',
      `  its check code: ${checkCode(device.id)}`,
    ]);
    const got = result(await h.r.decide(h.admin, h.r.members.admin, id));
    const rows = (table: string, by: string) =>
      h.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${by} = ?`).get(device.id)?.["n"];
    assert.deepEqual([rows("devices", "id"), rows("access_tokens", "device")], [0, 0]);
    // The first code, tried once more: replaced, not used by somebody.
    const old = await h.pair(before, device);
    assert.equal(old.json["batolin_error"], "pair_code_expired");
    assert.equal((await h.pair(got["pair_code"] as string, device)).status, 200);
  });
});

describe("a device by a pairing code", () => {
  // Fails if it is not the account's, with its confirm key, and told what it checks; or the
  // administrator is not told at once, with a check code the device works out for itself.
  it("the account's first device; the administrator told", async (t) => {
    const h = await hub(t);
    const { pair_code } = await h.added("alice");
    const device = await h.device();
    const got = await h.pair(pair_code as string, device);
    assert.equal(got.status, 200, JSON.stringify(got.json));
    assert.deepEqual(
      [got.json["account"], got.json["fingerprint"]],
      ["lan:alice", h.r.fingerprint],
    );
    const [told, ...more] = h.notices("pair_code.used");
    assert.deepEqual(more, []);
    assert.deepEqual(
      [told?.["to"], told?.["account"], told?.["device_name"], told?.["check_code"]],
      ["julian", "lan:alice", "alice-laptop", checkCode(device.id)],
    );
    const key = h.db.prepare("SELECT thumbprint FROM confirm_keys WHERE device = ?").get(device.id);
    assert.deepEqual({ ...key }, { thumbprint: thumbprint(got.confirm) });
  });

  // Fails if a code lets a second device in, or who comes with it later is not told that somebody
  // used it before them.
  it("once; used already is said", async (t) => {
    const h = await hub(t);
    const { pair_code } = await h.added("alice");
    assert.equal((await h.pair(pair_code as string, await h.device())).status, 200);
    const late = await h.device();
    // Another device of the account's, that never connected either: not the one that took it.
    const { user } = h.db.prepare("SELECT user FROM devices WHERE name = 'alice-laptop'").get() as {
      user: string;
    };
    const second = await h.device();
    addLanDevice(h.db, { id: second.id, user, name: "second" });
    assert.equal(
      (await h.pair(pair_code as string, second)).json["batolin_error"],
      "pair_code_used",
    );
    const again = await h.pair(pair_code as string, late);
    assert.deepEqual([again.status, again.json["batolin_error"]], [400, "pair_code_used"]);
    assert.equal(h.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(late.id), undefined);
    assert.equal(h.notices("pair_code.used").length, 1);
  });

  // Fails if a code goes on past its time or once another was given, or a made-up one is taken.
  it("expired, replaced or unknown: refused", async (t) => {
    const h = await hub(t);
    const first = (await h.added("alice"))["pair_code"] as string;
    const second = (await h.added("alice"))["pair_code"] as string;
    const device = await h.device();
    assert.equal((await h.pair(first, device)).json["batolin_error"], "pair_code_expired");
    const unknown = writeSecretCode({ secret: b64(9, 16), fingerprint: h.r.fingerprint });
    assert.equal((await h.pair(unknown, device)).json["error"], "invalid_grant");
    h.later(PAIR_CODE_MS);
    assert.equal((await h.pair(second, device)).json["batolin_error"], "pair_code_expired");
    assert.equal(h.db.prepare("SELECT 1 FROM devices WHERE id = ?").get(device.id), undefined);
  });

  // Fails if a device whose answer was lost on the way cannot come again with the same code, by when
  // its person has made another confirm key; the administrator is told twice; or it can once it has
  // connected, or another device can.
  it("the answer lost: the same device again, until it has connected", async (t) => {
    const h = await hub(t);
    const pair_code = (await h.added("alice"))["pair_code"] as string;
    const device = await h.device();
    assert.equal((await h.pair(pair_code, device)).status, 200, "and its answer lost");
    h.later(5000);
    const again = await h.pair(pair_code, device, "alice-air");
    assert.equal(again.status, 200, JSON.stringify(again.json));
    const row = h.db
      .prepare(
        `SELECT d.name, k.thumbprint FROM devices d JOIN confirm_keys k ON k.device = d.id
         WHERE d.id = ? AND k.revoked_at IS NULL`,
      )
      .all(device.id);
    assert.deepEqual(
      row.map((x) => ({ ...x })),
      [{ name: "alice-air", thumbprint: thumbprint(again.confirm) }],
    );
    assert.equal(h.notices("pair_code.used").length, 1);
    h.seen(device);
    const why = async () => (await h.pair(pair_code, device)).json["batolin_error"];
    assert.equal(await why(), "pair_code_used", "it is in: no way back by it");
    h.later(PAIR_CODE_MS);
    assert.equal(await why(), "pair_code_used", "nor later");
  });

  // Fails if one who comes again when the code's time is over gets in, or is told that somebody has
  // used it, or not that it is over: a new code is what they are to ask for.
  it("the answer lost, and too late: expired, not used", async (t) => {
    const h = await hub(t);
    const pair_code = (await h.added("alice"))["pair_code"] as string;
    const device = await h.device();
    assert.equal((await h.pair(pair_code, device)).status, 200, "and its answer lost");
    h.later(PAIR_CODE_MS);
    const late = await h.pair(pair_code, device);
    assert.deepEqual([late.status, late.json["batolin_error"]], [400, "pair_code_expired"]);
  });

  // Fails if a key that was revoked, never connected as it was, comes in again: by the code it had,
  // or its record gone with a new one (5.10: never again).
  it("revoked: not by the same code, nor by a new one", async (t) => {
    const h = await hub(t);
    const pair_code = (await h.added("alice"))["pair_code"] as string;
    const device = await h.device();
    assert.equal((await h.pair(pair_code, device)).status, 200);
    h.db.prepare("UPDATE devices SET revoked_at = 'x' WHERE id = ?").run(device.id);
    const why = async (c: string) => (await h.pair(c, device)).json["batolin_error"];
    assert.equal(await why(pair_code), "revoked");
    const id = result(await h.add("alice"))["proposal_id"] as string;
    const shown = result(await h.admin.ask("proposal.show", { proposal_id: id }));
    const { params } = shown["content"] as { params: Record<string, unknown> };
    assert.deepEqual(params, { name: "alice" }, "not among those let go");
    const got = result(await h.r.decide(h.admin, h.r.members.admin, id));
    assert.equal(await why(got["pair_code"] as string), "revoked");
    const other = await h.device();
    assert.equal((await h.pair(got["pair_code"] as string, other)).status, 200, "another one does");
  });

  // Fails if an account that got a device while the administrator was asked is given a code still.
  it("looked at again when it is confirmed", async (t) => {
    const h = await hub(t);
    let again = "";
    const pair_code = (await h.added("alice"))["pair_code"] as string;
    for (const connected of [false, true]) {
      const id = result(await h.add("alice"))["proposal_id"] as string;
      const device = await h.device();
      const by = connected ? again : pair_code;
      assert.equal((await h.pair(by, device)).status, 200);
      if (connected) h.seen(device);
      const got = result(await h.r.decide(h.admin, h.r.members.admin, id));
      assert.deepEqual(
        [got["state"], got["reason"], got["pair_code"]],
        ["failed", "not_allowed", undefined],
      );
      if (!connected) again = (await h.added("alice"))["pair_code"] as string;
    }
  });

  // Fails if a device is recorded on a hub that is handing its state over, where it would stay behind;
  // or the device key is taken for the confirm key, which would leave the passphrase guarding nothing.
  it("not while the hub is handed over; two keys", async (t) => {
    const h = await hub(t);
    const pair_code = (await h.added("alice"))["pair_code"] as string;
    const device = await h.device();
    const { kty, crv, x, y } = device.jwk as { kty: "EC"; crv: "P-256"; x: string; y: string };
    const one = await h.pair(pair_code, device, "laptop", { kty, crv, x, y });
    assert.deepEqual([one.status, one.json["error"]], [400, "invalid_request"]);
    h.db
      .prepare(
        `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at, started_at)
         VALUES ('p', 'd', 'u', 'moving', 0, ?)`,
      )
      .run(Date.now());
    const moving = await h.pair(pair_code, device);
    assert.deepEqual([moving.status, moving.json["batolin_error"]], [503, "hub_moving"]);
    h.db.prepare("DELETE FROM lan_handovers").run();
    assert.equal((await h.pair(pair_code, device)).status, 200, "the code is as it was");
  });

  // Fails if codes can be tried from one address without end.
  it("so many a minute from one address", async (t) => {
    const h = await hub(t);
    const wrong = writeSecretCode({ secret: b64(9, 16), fingerprint: h.r.fingerprint });
    const device = await h.device();
    const got: number[] = [];
    for (let i = 0; i <= PAIRS_PER_MINUTE; i++) got.push((await h.pair(wrong, device)).status);
    assert.deepEqual(got, [...Array(PAIRS_PER_MINUTE).fill(400), 429]);
  });

  // Fails if a code made with a certificate the hub no longer has is still said to be waiting.
  it("a code of an earlier certificate: not waiting", async (t) => {
    const h = await hub(t);
    await h.added("alice");
    h.db.prepare("UPDATE lan_pair_codes SET fingerprint = ?").run(b64(1, 32));
    const made = (await h.added("alice"))["pair_code"] as string;
    h.db.prepare("UPDATE lan_pair_codes SET fingerprint = ?").run(b64(1, 32));
    assert.equal((await h.pair(made, await h.device())).json["batolin_error"], "pair_code_expired");
    const [alice] = result(await h.admin.ask("user.list")) as unknown as Record<string, unknown>[];
    assert.deepEqual([alice?.["name"], alice?.["pairing_until"]], ["alice", null]);
  });
});
