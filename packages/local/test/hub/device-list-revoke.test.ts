import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { confirmPage } from "../../src/cli/confirm-page.ts";
import { checkCode } from "../../src/hub/device/register.ts";
import { code, result, rig } from "./lan-rig.ts";

// device.list and device.revoke on a LAN hub (5.10, #231): this account's devices listed, revoked
// ones too; device.revoke by {device} or {device_name} (a name only among this account's), and
// never the administrator's last device not revoked.

interface Listed {
  device: string;
  name: string;
  check_code: string;
  self: boolean;
  last_seen: number | null;
  revoked: boolean;
}

describe("device.list (5.10)", () => {
  // Fails if another account's device is listed, a field is missing or wrong (the check code,
  // self, revoked), or last_seen is not when a connection was accepted (null before any).
  it("this account's devices: check code, self, last seen, revoked", async (t) => {
    const r = await rig(t);
    const { admin, spare, other } = r.members;
    const before = Date.now();
    const ch = await r.connect(admin);
    const first = result(await ch.ask("device.list", {})) as unknown as Listed[];
    assert.deepEqual(
      first.map((d) => [d.name, d.self, d.revoked, d.check_code]),
      [
        ["box", true, false, checkCode(admin.device.id)],
        ["spare", false, false, checkCode(spare.device.id)],
      ],
    );
    assert.ok(!first.some((d) => d.device === other.device.id), "not maria's");
    const box = first.find((d) => d.self) as Listed;
    assert.ok(typeof box.last_seen === "number" && box.last_seen >= before, "box: just now");
    assert.equal(first.find((d) => d.name === "spare")?.last_seen, null, "spare: never");
    // spare connects, then is revoked: listed still, revoked, its last connection kept.
    await r.connect(spare);
    const revoke = result(await r.submit(ch, admin, "device.revoke", { device_name: "spare" }));
    assert.deepEqual(result(await r.decide(ch, admin, revoke["proposal_id"] as string)), {
      state: "confirmed",
    });
    const after = result(await ch.ask("device.list", {})) as unknown as Listed[];
    const sp = after.find((d) => d.name === "spare") as Listed;
    assert.equal(sp.revoked, true);
    assert.equal(typeof sp.last_seen, "number");
  });
});

describe("device.list's last_seen, best effort (5.10)", () => {
  // Fails if a connection is refused or ended because recording when it was accepted failed (a
  // full disk, say): last_seen is best effort, the connection goes on as before it was kept.
  it("its write failing: the device connects all the same", async (t) => {
    const r = await rig(t);
    r.reopen().exec(`CREATE TRIGGER no_last_seen BEFORE UPDATE OF last_seen ON devices
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;`);
    const ch = await r.connect(r.members.admin);
    const listed = result(await ch.ask("device.list", {})) as unknown as Listed[];
    assert.equal(listed.find((d) => d.self)?.last_seen, null, "not recorded, connected");
  });
});

describe("device.revoke's params and the administrator's last device (5.10, 5.11)", () => {
  // Fails if the answer says whether another person has that computer: a name mistyped, an id there
  // is none of and another person's are answered alike, to the administrator and to anyone else; or
  // if the administrator is not told what to do about another person's.
  it("none of one's own: the same answer whatever there is, by who asks", async (t) => {
    const r = await rig(t);
    const { admin, other } = r.members;
    const asked = async (by: typeof admin, params: Record<string, unknown>) =>
      JSON.stringify((await r.submit(await r.connect(by), by, "device.revoke", params))["error"]);
    const answers = async (by: typeof admin, theirs: typeof admin) =>
      new Set([
        await asked(by, { device: theirs.device.id }),
        await asked(by, { device: "N".repeat(43) }),
        await asked(by, { device_name: "no-such" }),
        await asked(by, { device_name: "box".concat(by === admin ? "2" : "") }),
      ]);
    const [toAdmin, more] = await answers(admin, other);
    const [toOther, moreToo] = await answers(other as typeof admin, admin);
    assert.deepEqual([more, moreToo], [undefined, undefined], "one answer each");
    assert.match(
      toAdmin ?? "",
      /you have no such device\. .*theirs to revoke; .*hub user remove <name>/,
    );
    assert.match(toOther ?? "", /"message":"you have no such device"/);
  });

  // Fails if both or neither of device and device_name are taken, another account's device or a
  // name not of this account is anything but not_found, or the content does not hold the
  // device's id and its name then.
  it("{device} or {device_name}; another's or none: not_found", async (t) => {
    const r = await rig(t);
    const { admin, spare, other } = r.members;
    const ch = await r.connect(admin);
    for (const params of [{}, { device: spare.device.id, device_name: "spare" }]) {
      assert.equal(code(await r.submit(ch, admin, "device.revoke", params)), "bad_request");
    }
    for (const params of [
      { device: other.device.id },
      { device_name: "other" },
      { device_name: "nope" },
    ]) {
      assert.equal(code(await r.submit(ch, admin, "device.revoke", params)), "not_found");
    }
    const made = result(await r.submit(ch, admin, "device.revoke", { device_name: "spare" }));
    const shown = result(await ch.ask("proposal.show", { proposal_id: made["proposal_id"] }));
    const content = shown["content"] as { params: Record<string, unknown> };
    assert.deepEqual(content.params, { device: spare.device.id, device_name: "spare" });
    // What the page says the revocation does.
    const page = confirmPage(shown["content"] as Record<string, unknown>, "en").join("\n");
    assert.match(page, /names on every line released/);
    assert.match(page, /confirm key void/);
    assert.match(page, /joins anew/);
  });

  // Fails if the administrator's last device not revoked can be revoked: refused when submitted,
  // and when performed (both submitted while two were left, the second one confirmed fails).
  it("never the administrator's last device: at submission, and when performed", async (t) => {
    const r = await rig(t);
    const { admin } = r.members;
    const ch = await r.connect(admin);
    const spare = result(await r.submit(ch, admin, "device.revoke", { device_name: "spare" }));
    const box = result(await r.submit(ch, admin, "device.revoke", { device_name: "box" }));
    assert.deepEqual(result(await r.decide(ch, admin, spare["proposal_id"] as string)), {
      state: "confirmed",
    });
    const late = result(await r.decide(ch, admin, box["proposal_id"] as string));
    assert.deepEqual(late, { state: "failed", reason: "not_allowed" });
    assert.equal(
      code(await r.submit(ch, admin, "device.revoke", { device_name: "box" })),
      "not_allowed",
    );
  });
});
