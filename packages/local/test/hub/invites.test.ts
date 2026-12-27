import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { addLanDevice, addLanUser } from "../../src/hub/lan/accounts.ts";
import { addConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { sweepInvites } from "../../src/hub/lan/invites.ts";
import { PAIR_CODE_GRANT } from "../../src/hub/lan/pair-grant.ts";
import { readSecretCode } from "../../src/hub/lan/secret-code.ts";
import { FakeDevice } from "./fake-device.ts";
import { code, result, rig } from "./lan-rig.ts";

// Invitations on a LAN hub (5.11 "邀请", decision 0053): the administrator, julian, owns the line
// team and invites maria, who has a device of her own.

const WEEK_S = 7 * 24 * 3600;
const RULES = '{"version": 1}';

async function hub(t: TestContext) {
  const r = await rig(t);
  const db = r.reopen();
  const admin = await r.connect(r.members.admin);
  const maria = await r.connect(r.members.other);
  /** Submitted by the owner's device, or by maria's. */
  const ask = (kind: string, params: object, by: "admin" | "other" = "admin") =>
    r.submit(by === "admin" ? admin : maria, r.members[by], kind, { ...params });
  const decide = async (submitted: Record<string, unknown>, by: "admin" | "other" = "admin") =>
    r.decide(
      by === "admin" ? admin : maria,
      r.members[by],
      result(submitted)["proposal_id"] as string,
    );
  const line = async (name = "team", by: "admin" | "other" = "admin") =>
    result(await decide(await ask("line.create", { name, rules: RULES }, by), by));
  const create = (over: object = {}) =>
    ask("invite.create", {
      ...{ line: "team", prefix: "maria-", bind: "lan:maria", expires_in: WEEK_S },
      ...over,
    });
  const invited = async (over: object = {}) => result(await decide(await create(over)));
  const accept = (join: unknown = true, name = "team") =>
    ask("invite.accept", { line: name, join }, "other");
  const list = async (ch = maria) =>
    result(await ch.ask("invite.list")) as unknown as Record<
      "sent" | "received",
      Record<string, unknown>[]
    >;
  /** What an account's devices are told of the invitations. */
  const told = (name: string) =>
    (
      db
        .prepare(
          "SELECT n.event FROM user_notices n JOIN lan_accounts a USING (user_id) WHERE a.name = ? ORDER BY n.seq",
        )
        .all(name) as { event: string }[]
    )
      .map((n) => JSON.parse(n.event) as Record<string, unknown>)
      .filter((n) => String(n["event"]).startsWith("invite."));
  const content = async (submitted: Record<string, unknown>, ch = admin) => {
    const id = result(submitted)["proposal_id"];
    const shown = result(await ch.ask("proposal.show", { proposal_id: id }));
    return (shown["content"] as Record<string, unknown>)["params"] as Record<string, unknown>;
  };
  const takesPart = () =>
    db
      .prepare("SELECT line FROM device_lines WHERE device = ? ORDER BY line")
      .all(r.members.other.device.id)
      .map((x) => (x as { line: string }).line);
  const collaborators = () =>
    db
      .prepare("SELECT line, prefix FROM collaborators ORDER BY line")
      .all()
      .map((x) => ({ ...x }));
  return {
    ...{ r, db, admin, maria, ask, decide, line, create, invited, accept, list, told, content },
    ...{ takesPart, collaborators },
  };
}

describe("an invitation on a LAN hub", () => {
  // Fails if a link or its code is given (nobody could use it, and it would be one more secret), or
  // the invited person's devices are not told.
  it("made for an account; no link; they are told, and see it", async (t) => {
    const h = await hub(t);
    await h.line();
    const asked = await h.create();
    const params = await h.content(asked);
    assert.deepEqual([params["has_device"], params["replaces"]], [true, null]);
    assert.deepEqual(await h.decide(asked).then(result), { state: "confirmed" });
    const [told, ...more] = h.told("maria");
    assert.equal(more.length, 0);
    assert.deepEqual(
      [told?.["event"], told?.["line"], told?.["account"], told?.["prefix"]],
      ["invite.waiting", "team", "lan:julian", "maria-"],
    );
    const { sent, received } = await h.list();
    assert.deepEqual([sent, received.length], [[], 1]);
    assert.deepEqual(
      [received[0]?.["line"], received[0]?.["inviter"], received[0]?.["prefix"]],
      ["team", "lan:julian", "maria-"],
    );
    const own = await h.list(h.admin);
    assert.deepEqual(
      own.sent.map((i) => i["user"]),
      ["lan:maria"],
    );
    assert.deepEqual(own.received, []);
    assert.ok(!JSON.stringify([told, received, own]).includes("code"));
  });

  it("to an account that is there, not the owner's, by the owner, opening nothing", async (t) => {
    const h = await hub(t);
    await h.line();
    await h.line("hers", "other");
    for (const [over, why] of [
      [{ bind: null }, "bad_request"],
      [{ bind: "github:maria" }, "bad_request"],
      [{ bind: "lan:nobody" }, "not_found"],
      [{ bind: "lan:julian" }, "not_allowed"],
      [{ open: ["dev"] }, "bad_request"],
      [{ wake: true }, "bad_request"],
      [{ has_device: true }, "bad_request"],
      [{ replaces: null }, "bad_request"],
      [{ expires_in: 60 }, "bad_request"],
    ] as const)
      assert.equal(code(await h.create(over)), why, JSON.stringify(over));
    // Another's line: as for one that this device takes no part in.
    assert.equal(code(await h.create({ line: "hers" })), "not_joined");
    assert.deepEqual(h.told("maria"), []);
  });

  // Fails if the device does not join in the same step, or the owner is not told.
  it("accepted: a collaborator, this device on the line, the owner told once", async (t) => {
    const h = await hub(t);
    await h.line();
    await h.line("hers", "other");
    await h.invited();
    const asked = await h.accept();
    const params = await h.content(asked, h.maria);
    assert.deepEqual(params["inviter"], { user: "lan:julian", name: "julian" });
    assert.deepEqual(params["joining"], { device: h.r.members.other.device.id, name: "other" });
    assert.equal(params["prefix"], "maria-");
    // Hers to confirm, nobody else's.
    assert.notEqual((await h.decide(asked))["ok"], true);
    assert.deepEqual(h.collaborators(), []);
    assert.deepEqual(result(await h.decide(asked, "other")), { state: "confirmed" });
    assert.deepEqual(h.collaborators(), [{ line: "team", prefix: "maria-" }]);
    assert.deepEqual(h.takesPart(), ["hers", "team"], "besides the lines it was on");
    assert.deepEqual(
      h.told("julian").map((n) => [n["event"], n["line"], n["account"]]),
      [["invite.accepted", "team", "lan:maria"]],
    );
    assert.deepEqual((await h.list()).received, []);
    // Once is enough: neither again, nor another one for who is there.
    assert.equal(code(await h.accept()), "not_found");
    assert.equal(code(await h.create({ prefix: "m2-" })), "not_allowed");
  });

  // Fails if a device that has a line of that name joins all the same: what is on its own would go.
  it("accepted without this device: on the list only", async (t) => {
    const h = await hub(t);
    await h.line();
    await h.invited();
    const asked = await h.accept(false);
    assert.equal((await h.content(asked, h.maria))["joining"], null);
    result(await h.decide(asked, "other"));
    assert.deepEqual([h.collaborators().length, h.takesPart()], [1, []]);
  });

  // Fails if whoever is not invited learns that a line is there.
  it("no invitation: the same answer, whether there is such a line or not", async (t) => {
    const h = await hub(t);
    await h.line();
    const said = async (name: string) => {
      const answers = [
        await h.accept(true, name),
        await h.maria.ask("invite.decline", { line: name }),
      ];
      return JSON.stringify(answers.map((a) => a["error"])).replaceAll(name, "x");
    };
    assert.equal(await said("team"), await said("nowhere"));
    assert.match(await said("team"), /not_found/);
    for (const params of [{ line: "team" }, { line: "team", join: 1 }, { join: true }])
      assert.equal(code(await h.ask("invite.accept", params, "other")), "bad_request");
  });

  // Fails if two are open at a time, the prefix of the one before is in the way of the new one's, or
  // one asked to be accepted before that is accepted with the prefix it had.
  it("made again: in the place of the one before, which nobody can accept any more", async (t) => {
    const h = await hub(t);
    await h.line();
    await h.invited({ prefix: "m-" });
    const old = await h.accept();
    const again = await h.create({ prefix: "m-x-" });
    const { replaces } = (await h.content(again)) as { replaces: Record<string, unknown> };
    assert.equal(replaces["prefix"], "m-");
    assert.ok(Math.abs(Number(replaces["created"]) - Date.now() / 1000) < 60, "Unix seconds");
    result(await h.decide(again));
    assert.deepEqual(
      (await h.list()).received.map((i) => i["prefix"]),
      ["m-x-"],
    );
    const failed = await h.decide(old, "other");
    assert.match(JSON.stringify(failed), /invite_invalid/);
    assert.deepEqual([h.collaborators(), h.takesPart()], [[], []]);
    result(await h.decide(await h.accept(), "other"));
    assert.deepEqual(h.collaborators(), [{ line: "team", prefix: "m-x-" }]);
  });

  it("taken back by the owner; turned down by whom it is to, the owner told", async (t) => {
    const h = await hub(t);
    await h.line();
    const revoke = (user: unknown = "lan:maria") => h.ask("invite.revoke", { line: "team", user });
    assert.equal(code(await revoke()), "not_found");
    await h.invited();
    assert.notEqual(
      (await h.ask("invite.revoke", { line: "team", user: "lan:maria" }, "other"))["ok"],
      true,
    );
    assert.equal((await h.content(await revoke()))["user"], "lan:maria");
    result(await h.decide(await revoke()));
    assert.equal(code(await h.accept()), "not_found");
    assert.deepEqual(h.told("julian"), []);
    await h.invited();
    assert.deepEqual(result(await h.maria.ask("invite.decline", { line: "team" })), {});
    assert.equal(code(await h.maria.ask("invite.decline", { line: "team" })), "not_found");
    assert.deepEqual(
      h.told("julian").map((n) => [n["event"], n["account"]]),
      [["invite.declined", "lan:maria"]],
    );
  });

  // Fails if "done" is said where what was shown is no longer so: the owner would think the new one
  // taken back, or the invited person both in and out.
  it("changed before it was confirmed: failed, and nothing else done in its place", async (t) => {
    const h = await hub(t);
    await h.line();
    await h.invited({ prefix: "m-" });
    // Taken back, but made again meanwhile: the new one stands.
    const revoke = await h.ask("invite.revoke", { line: "team", user: "lan:maria" });
    await h.invited({ prefix: "m2-" });
    assert.match(JSON.stringify(await h.decide(revoke)), /invite_invalid/);
    const open = async () => (await h.list()).received.map((i) => i["prefix"]);
    assert.deepEqual(await open(), ["m2-"]);
    // Two asked for, the first confirmed: the second was shown nothing of it.
    const [one, two] = [await h.create({ prefix: "m3-" }), await h.create({ prefix: "m4-" })];
    result(await h.decide(one));
    assert.match(JSON.stringify(await h.decide(two)), /invite_invalid/);
    assert.deepEqual(await open(), ["m3-"]);
    // Accepted on one computer, turned down on another.
    const accepting = await h.accept();
    result(await h.maria.ask("invite.decline", { line: "team" }));
    assert.match(JSON.stringify(await h.decide(accepting, "other")), /invite_invalid/);
    assert.deepEqual([h.collaborators(), h.takesPart()], [[], []]);
    // Made again, but accepted meanwhile.
    await h.invited();
    const again = await h.create({ prefix: "m5-" });
    result(await h.decide(await h.accept(), "other"));
    assert.match(JSON.stringify(await h.decide(again)), /not_allowed/);
    assert.deepEqual([await open(), h.collaborators().length], [[], 1]);
  });

  // Fails if another computer of theirs may confirm that this one joins: only this one knows whether
  // it has a line of that name, whose seats would go.
  it("confirmed on the computer that joins, and on no other", async (t) => {
    const h = await hub(t);
    await h.line();
    await h.invited();
    const user = h.db
      .prepare("SELECT user FROM devices WHERE id = ?")
      .get(h.r.members.other.device.id)?.["user"] as string;
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    const second = { device: await FakeDevice.create(), key: privateKey };
    addLanDevice(h.db, { id: second.device.id, user, name: "second" });
    addConfirmKey(h.db, { device: second.device.id, jwk: { kty, crv, x, y } as never });
    const there = await h.r.connect(second);
    const asked = await h.accept();
    assert.deepEqual(result(asked)["confirm_by"], { account: "lan:maria", device_name: "other" });
    const id = result(asked)["proposal_id"] as string;
    const listed = result(await there.ask("proposal.list")) as unknown as Record<string, unknown>[];
    assert.deepEqual(
      listed.map((p) => [p["proposal_id"], p["may_confirm"]]),
      [[id, false]],
    );
    const refused = await h.r.decide(there, second, id);
    assert.equal(code(refused), "not_allowed");
    assert.match(JSON.stringify(refused), /confirm this on \\"other\\", the computer that is to/);
    // A device's name is whoever's made it: nothing in it passes for batolin's words.
    h.db
      .prepare("UPDATE devices SET name = ? WHERE id = ?")
      .run('x", here\u202e', h.r.members.other.device.id);
    const odd = result(await h.accept())["proposal_id"] as string;
    const said = (await h.r.decide(there, second, odd))["error"] as { message: string };
    assert.ok(said.message.startsWith('confirm this on "x\\", here'), said.message);
    assert.ok(!said.message.includes("\u202e"));
    assert.deepEqual(h.collaborators(), []);
    // Refused there, it goes all the same; and one with which no device joins is anywhere's.
    assert.deepEqual(result(await h.r.decide(there, second, id, "reject")), { state: "rejected" });
    const only = result(await h.accept(false));
    assert.deepEqual(only["confirm_by"], { account: "lan:maria", device_name: null });
    result(await h.r.decide(there, second, only["proposal_id"] as string));
    assert.deepEqual([h.collaborators().length, h.takesPart()], [1, []]);
  });

  // Fails if the owner is never told, or told at each sweep; or one still open is closed.
  it("not accepted in time: over, the owner told once", async (t) => {
    const h = await hub(t);
    await h.line();
    await h.line("other");
    await h.invited({ expires_in: 3600 });
    await h.invited({ line: "other" });
    const later = Date.now() + 3601_000;
    sweepInvites(h.db, Date.now());
    assert.deepEqual(h.told("julian"), []);
    for (let i = 0; i < 2; i++) sweepInvites(h.db, later);
    assert.deepEqual(
      h.told("julian").map((n) => [n["event"], n["line"]]),
      [["invite.expired", "team"]],
    );
    assert.deepEqual(
      (await h.list()).received.map((i) => i["line"]),
      ["other"],
    );
  });

  // Fails if whoever is invited before they have a computer on the hub never hears of it: a new
  // device is given no notice from before it.
  it("to an account without a device: told as its first one joins", async (t) => {
    const h = await hub(t);
    await h.line();
    const added = result(await h.decide(await h.ask("user.add", { name: "alice" })));
    const asked = await h.create({ prefix: "alice-", bind: "lan:alice" });
    assert.equal((await h.content(asked))["has_device"], false);
    result(await h.decide(asked));
    assert.deepEqual(h.told("alice"), []);
    const device = await FakeDevice.create();
    const { kty, crv, x, y } = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    }).publicKey.export({ format: "jwk" });
    const paired = await h.r.post(
      "/oauth/token",
      {
        grant_type: PAIR_CODE_GRANT,
        pair_key: readSecretCode(added["pair_code"] as string)?.secret ?? "",
        device_jwk: JSON.stringify(device.jwk),
        confirm_jwk: JSON.stringify({ kty, crv, x, y }),
        device_name: "alice-laptop",
      },
      device,
    );
    assert.equal(paired.status, 200, JSON.stringify(paired.json));
    assert.deepEqual(
      h.told("alice").map((n) => [n["event"], n["line"]]),
      [["invite.waiting", "team"]],
    );
    const ch = await h.r.connectRaw({ device, key: null });
    const { notices } = (await ch.hello()) as { notices: { event: string }[] };
    assert.ok(
      notices.some((n) => n.event === "invite.waiting"),
      JSON.stringify(notices),
    );
  });

  // Fails if an invitation is looked for by its line alone: another's would be shown or accepted.
  it("one person's is no other's", async (t) => {
    const h = await hub(t);
    await h.line();
    const bob = addLanUser(h.db, "bob");
    addLanDevice(h.db, { id: (await FakeDevice.create()).id, user: bob, name: "bobs" });
    await h.invited({ prefix: "bob-", bind: "lan:bob" });
    assert.deepEqual((await h.list()).received, []);
    assert.equal(code(await h.accept()), "not_found");
    assert.equal(code(await h.maria.ask("invite.decline", { line: "team" })), "not_found");
    assert.deepEqual(
      (await h.list(h.admin)).sent.map((i) => i["user"]),
      ["lan:bob"],
    );
    // Two to one line, each with a prefix of their own.
    assert.match(JSON.stringify(await h.decide(await h.create({ prefix: "bob-" }))), /name_taken/);
    await h.invited();
    assert.equal((await h.list(h.admin)).sent.length, 2);
  });
});

describe("a person off a line: who is told (5.10, #984)", () => {
  /** maria, on julian's line team, is off it: asked for by `by`. What each account was told of it. */
  const off = async (t: TestContext, by: "admin" | "other") => {
    const h = await hub(t);
    await h.line();
    assert.deepEqual(await h.invited(), { state: "confirmed" });
    assert.deepEqual(result(await h.decide(await h.accept(), "other")), { state: "confirmed" });
    const asked = await h.ask("collaborator.remove", { line: "team", user: "lan:maria" }, by);
    assert.deepEqual(result(await h.decide(asked, by)), { state: "confirmed" });
    const version = h.db.prepare("SELECT version FROM lines WHERE name = 'team'").get()?.[
      "version"
    ];
    const all = h.db
      .prepare(
        "SELECT a.name, n.event FROM user_notices n LEFT JOIN lan_accounts a USING (user_id) ORDER BY a.name, n.seq",
      )
      .all() as { name: string; event: string }[];
    const told = all
      .map((n) => {
        const { at: _, ...event } = JSON.parse(n.event) as Record<string, unknown>;
        return { to: n.name, ...event };
      })
      .filter((n) => String((n as Record<string, unknown>)["event"]).startsWith("collaborator."));
    return { told, version, device: h.r.members.other.device.id };
  };

  // Fails if the owner, who did it, is told; if she is not, on which computers and by which version
  // of the line; or if anybody else is.
  it("taken off by the owner: she is told", async (t) => {
    const { told, version, device } = await off(t, "admin");
    assert.deepEqual(told, [
      {
        ...{ to: "maria", event: "collaborator.removed", line: "team", version },
        ...{ account: "lan:julian", self: false, devices: [device], asked_on: null },
      },
    ]);
  });

  // Fails if the owner is not told, or of more than who and which line; or if the computer she asked
  // it on is not named, so that it says it once more.
  it("left by herself: the owner is told, and her other computers", async (t) => {
    const { told, version, device } = await off(t, "other");
    assert.deepEqual(told, [
      { to: "julian", event: "collaborator.left", line: "team", account: "lan:maria" },
      {
        ...{ to: "maria", event: "collaborator.removed", line: "team", version },
        ...{ account: "lan:julian", self: true, devices: [device], asked_on: device },
      },
    ]);
  });
});
