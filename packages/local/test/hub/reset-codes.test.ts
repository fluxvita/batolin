import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { confirmPage } from "../../src/cli/confirm-page.ts";
import { checkCode } from "../../src/hub/device/register.ts";
import { addLanDevice } from "../../src/hub/lan/accounts.ts";
import { currentConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { RESET_CODE_MS } from "../../src/hub/lan/reset-codes.ts";
import { readSecretCode, writeSecretCode } from "../../src/hub/lan/secret-code.ts";
import { FakeDevice } from "./fake-device.ts";
import { code, result, rig } from "./lan-rig.ts";

// Reset codes on a LAN hub (5.11 "忘了口令", decision 0053): the administrator gives a person who
// forgot every passphrase a code; one of the person's devices hands it over with a new confirm key.

const NEVER = Buffer.alloc(16, 7).toString("base64url");

function newKey() {
  const { kty, crv, x, y } = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
    format: "jwk",
  });
  return { kty, crv, x, y };
}

async function hub(t: TestContext) {
  let clock = Date.now();
  const r = await rig(t, { now: () => clock });
  const db = r.reopen();
  const admin = await r.connect(r.members.admin);
  const { other } = r.members;
  const ask = (name: unknown, m = r.members.admin, ch = admin) =>
    r.submit(ch, m, "user.reset", { name });
  /** maria's account reset: the confirmation's reply. */
  const reset = async () => {
    const id = result(await ask("maria"))["proposal_id"] as string;
    return result(await r.decide(admin, r.members.admin, id));
  };
  const maria = await r.connect(other);
  /** A second device of maria's, connected. */
  const second = async () => {
    const device = await FakeDevice.create(() => clock);
    const user = db.prepare("SELECT user FROM devices WHERE id = ?").get(other.device.id)?.["user"];
    addLanDevice(db, { id: device.id, user: user as string, name: "spare" });
    return { device, channel: await r.connect({ device, key: null }) };
  };
  const give = (text: string, jwk: unknown = newKey(), ch = maria) =>
    ch.ask("confirm_key.reset", {
      reset_key: readSecretCode(text)?.secret ?? text,
      confirm_jwk: jwk,
    });
  const told = (name: string) =>
    (
      db
        .prepare(
          "SELECT n.event FROM user_notices n JOIN lan_accounts a USING (user_id) WHERE a.name = ? ORDER BY n.seq",
        )
        .all(name) as { event: string }[]
    ).map((n) => JSON.parse(n.event) as Record<string, unknown>);
  const key = (id = other.device.id) => currentConfirmKey(db, id)?.jwk ?? null;
  return {
    r,
    db,
    admin,
    maria,
    ask,
    reset,
    second,
    give,
    told,
    key,
    later: (ms: number) => (clock += ms),
  };
}

const codeOf = (r: Record<string, unknown>) => r["reset_code"] as string;
const message = (f: Record<string, unknown>) =>
  String((f["error"] as { message?: unknown } | undefined)?.message);

describe("user.reset", () => {
  // Fails if the code is given anywhere but in the confirmation's reply, or kept as it is; the keys
  // of the account stay in force; or its devices are not told, and by whom.
  it("the account's keys void, the code in the reply alone, its devices told", async (t) => {
    const h = await hub(t);
    assert.notEqual(h.key(), null);
    const text = codeOf(await h.reset());
    const read = readSecretCode(text);
    assert.equal(read?.fingerprint, h.r.fingerprint);
    assert.equal(h.key(), null);
    const kept = JSON.stringify(
      ["lan_reset_codes", "proposals", "user_notices"].map((x) =>
        h.db.prepare(`SELECT * FROM ${x}`).all(),
      ),
    );
    assert.ok(!kept.includes(read?.secret as string));
    const by = h.db
      .prepare("SELECT name FROM devices WHERE id = ?")
      .get(h.r.members.admin.device.id);
    const said = h.told("maria").filter((n) => n["event"] !== "device.added");
    assert.deepEqual(
      said.slice(-2).map((n) => [n["event"], n["by"]]),
      [
        ["confirm_key.revoked", null],
        ["user.reset", by?.["name"]],
      ],
    );
  });

  // Fails if anybody but the administrator resets, or an account is that has no use for a code: the
  // administrator's own, one with no device left, none at all.
  it("the administrator's alone; not their own account, nor one without a device", async (t) => {
    const h = await hub(t);
    const theirs = await h.ask("maria", h.r.members.other, h.maria);
    assert.equal(code(theirs), "not_allowed");
    assert.match(message(theirs), /only the administrator/);
    const own = await h.ask("joseph");
    assert.equal(code(own), "not_allowed");
    assert.match(message(own), /--local/);
    assert.equal(code(await h.ask("nobody")), "not_found");
    assert.equal(code(await h.ask("Maria")), "bad_request");
    h.db
      .prepare("UPDATE devices SET revoked_at = 'x' WHERE id = ?")
      .run(h.r.members.other.device.id);
    const none = await h.ask("maria");
    assert.equal(code(none), "not_allowed");
    assert.match(message(none), /batolin hub user remove maria, then batolin hub user add/);
  });

  // Fails if the page does not say what the code is good for, or where it can be used; or another
  // device than those it listed is there when it is confirmed.
  it("the page: what it gives, their devices; one more since: failed", async (t) => {
    const h = await hub(t);
    const id = result(await h.ask("maria"))["proposal_id"] as string;
    const shown = result(await h.admin.ask("proposal.show", { proposal_id: id }));
    const lines = confirmPage(shown["content"] as Record<string, unknown>, "en");
    const at = lines.findIndex((l) => l.startsWith("  ") && l.includes("lan:maria"));
    assert.match(
      lines[at] ?? "",
      /whoever uses the code can confirm everything in lan:maria's name/,
    );
    assert.ok(lines.includes(`  its check code: ${checkCode(h.r.members.other.device.id)}`));
    await h.second();
    const done = result(await h.r.decide(h.admin, h.r.members.admin, id));
    assert.deepEqual([done["state"], done["reset_code"]], ["failed", undefined]);
    assert.notEqual(h.key(), null, "nothing changed");
  });
});

describe("confirm_key.reset", () => {
  // Fails if the key is not registered for the device that gave the code; the person's devices are
  // not told it came by a code, or the administrator not on which device; or it does not confirm.
  it("the device's new key; its person and the administrator told", async (t) => {
    const h = await hub(t);
    const text = codeOf(await h.reset());
    const jwk = newKey();
    assert.deepEqual(result(await h.give(text, jwk)), {});
    assert.deepEqual(h.key(), jwk);
    const mine = h.told("maria").at(-1);
    assert.deepEqual([mine?.["event"], mine?.["how"]], ["confirm_key.added", "reset_code"]);
    const theirs = h.told("joseph").at(-1);
    assert.deepEqual(
      [theirs?.["event"], theirs?.["account"], theirs?.["check_code"]],
      ["reset_code.used", "lan:maria", checkCode(h.r.members.other.device.id)],
    );
  });

  // Fails if the person whose answer was lost is refused with the key they handed over, out of the
  // code's time too; or anything changes, or is told, a second time.
  it("the same key again, an hour later too: as the first time", async (t) => {
    const h = await hub(t);
    const text = codeOf(await h.reset());
    const jwk = newKey();
    result(await h.give(text, jwk));
    const before = [h.told("maria").length, h.told("joseph").length];
    h.later(RESET_CODE_MS + 1);
    assert.deepEqual(result(await h.give(text, jwk)), {});
    assert.deepEqual([h.told("maria").length, h.told("joseph").length], before);
    assert.deepEqual(h.key(), jwk);
  });

  // Fails if a key that was registered and is void since is taken again, spends the code, or is
  // refused in a way the command cannot tell from any other.
  it("a key void since: taken, and the code still good for another", async (t) => {
    const h = await hub(t);
    const jwk = newKey();
    result(await h.give(codeOf(await h.reset()), jwk));
    const text = codeOf(await h.reset());
    assert.equal(h.key(), null);
    assert.equal(code(await h.give(text, jwk)), "taken");
    const other = newKey();
    assert.deepEqual(result(await h.give(text, other)), {});
    assert.deepEqual(h.key(), other);
  });

  // Fails if a code is taken twice: with another key on the same device, or on another device; or
  // who comes second is not told where it was used.
  it("another key, or another device: used already", async (t) => {
    const h = await hub(t);
    const spare = await h.second();
    const text = codeOf(await h.reset());
    const jwk = newKey();
    result(await h.give(text, jwk));
    const again = await h.give(text);
    assert.equal(code(again), "not_allowed");
    assert.match(message(again), /USED ALREADY, on this device/);
    const other = await h.give(text, newKey(), spare.channel);
    assert.equal(code(other), "not_allowed");
    assert.match(message(other), /USED ALREADY, on your device ".+"/);
    assert.deepEqual([h.key(), h.key(spare.device.id)], [jwk, null]);
  });

  // Fails if wrong codes can be tried without end, the administrator is not told of it, or a new
  // code is no good after it.
  it("five wrong ones: void, the administrator told; a new one is good", async (t) => {
    const h = await hub(t);
    const text = codeOf(await h.reset());
    for (const left of ["4 more tries", "3 more tries", "2 more tries", "1 more try", "last try"]) {
      const no = await h.give(NEVER);
      assert.equal(code(no), "bad_credential");
      assert.ok(message(no).includes(left), message(no));
    }
    assert.equal(h.told("joseph").at(-1)?.["event"], "reset_code.spoilt");
    const spoilt = h.told("joseph").length;
    assert.equal(code(await h.give(text)), "not_allowed");
    assert.equal(code(await h.give(NEVER)), "bad_credential");
    assert.equal(h.told("joseph").length, spoilt, "told once");
    assert.equal(h.key(), null);
    const next = codeOf(await h.reset());
    assert.equal(code(await h.give(text)), "not_allowed", "the one before stays void");
    assert.deepEqual(result(await h.give(next)), {});
  });

  // Fails if another account's device can use a code, spoil it, or learn that it is one.
  it("another account's device: not one of theirs, and not counted", async (t) => {
    const h = await hub(t);
    const text = codeOf(await h.reset());
    for (let i = 0; i < 6; i++) {
      const no = await h.give(text, newKey(), h.admin);
      assert.equal(code(no), "bad_credential");
      assert.equal(message(no), "not a reset code of your account");
    }
    assert.deepEqual(result(await h.give(text)), {});
  });

  // Fails if a code is good after its hour, after a newer one, or after the hub's certificate
  // changed; or a key is taken that is the device's own, or no key.
  it("late, replaced, of another certificate; a key that is none", async (t) => {
    const h = await hub(t);
    const first = codeOf(await h.reset());
    const text = codeOf(await h.reset());
    assert.match(message(await h.give(first)), /a newer reset code replaced this one/);
    for (const jwk of [{ kty: "EC" }, null, h.r.members.other.device.jwk]) {
      assert.equal(code(await h.give(text, jwk)), "bad_request");
    }
    const was = h.db.prepare("SELECT fingerprint FROM lan_reset_codes LIMIT 1").get()?.[
      "fingerprint"
    ];
    h.db.prepare("UPDATE lan_reset_codes SET fingerprint = 'x'").run();
    assert.equal(code(await h.give(text)), "not_allowed");
    h.db.prepare("UPDATE lan_reset_codes SET fingerprint = ?").run(was as string);
    h.later(RESET_CODE_MS);
    assert.match(message(await h.give(text)), /no longer valid/);
    assert.equal(h.key(), null);
    assert.ok(writeSecretCode(readSecretCode(text) as never) === text);
  });
});
