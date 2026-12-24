import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { checkCode } from "../../src/hub/device/register.ts";
import { thumbprint } from "../../src/hub/jws.ts";
import { PAIR_CODE_GRANT } from "../../src/hub/lan/pair-grant.ts";
import { PAIR_CODE_MS } from "../../src/hub/lan/pairing.ts";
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
  const pair = async (text: string, device: FakeDevice, name = "alice-laptop") => {
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    const confirm = { kty, crv, x, y } as { kty: "EC"; crv: "P-256"; x: string; y: string };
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
  return { r, db, admin, add, added, pair, notices, device, later: (ms: number) => (clock += ms) };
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

  // Fails if an account that has devices is given a code, by which another person could come in.
  it("not for an account that has had a device", async (t) => {
    const h = await hub(t);
    const { pair_code } = await h.added("alice");
    assert.equal((await h.pair(pair_code as string, await h.device())).status, 200);
    assert.equal(code(await h.add("alice")), "not_allowed");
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
});
