import assert from "node:assert/strict";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { checkCode } from "../../src/hub/device/register.ts";
import { addLanDevice, addLanUser, lanUser } from "../../src/hub/lan/accounts.ts";
import { addConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import { sweepInvites } from "../../src/hub/lan/invites.ts";
import { approvedBy, devicesFor, forgetKnown } from "../../src/hub/lan/openings.ts";
import { PAIR_CODE_GRANT } from "../../src/hub/lan/pair-grant.ts";
import { readSecretCode } from "../../src/hub/lan/secret-code.ts";
import { FakeDevice } from "./fake-device.ts";
import { code, result, rig } from "./lan-rig.ts";

// What an invitation opens on a LAN hub, and whose computer it is first (5.11 "放开", decision 0053):
// julian, the administrator, owns the line team; whoever has got hold of somebody's pairing code
// must reach none of his seats until he has confirmed a page with that computer on it.

const WEEK_S = 7 * 24 * 3600;
const RULES = '{"version": 1}';
const OPEN = { match: ["api", { prefix: "qa-" }], wake: false };
const HERS = { user: "lan:alice", match: [{ prefix: "alice-" }] };

async function hub(t: TestContext) {
  const r = await rig(t);
  const db = r.reopen();
  type Who = { device: FakeDevice; key: KeyObject | null };
  type Channel = Awaited<ReturnType<typeof r.connect>>;
  const admin = { m: r.members.admin as Who, ch: await r.connect(r.members.admin) };
  type Side = { m: Who; ch: Channel };
  const ask = (by: Side, kind: string, params: object) =>
    r.submit(by.ch, by.m as never, kind, { ...params });
  const decide = async (by: Side, submitted: Record<string, unknown>) =>
    r.decide(by.ch, by.m as never, result(submitted)["proposal_id"] as string);
  const done = async (by: Side, kind: string, params: object) =>
    result(await decide(by, await ask(by, kind, params)));
  const content = async (by: Side, submitted: Record<string, unknown>) => {
    const id = result(submitted)["proposal_id"];
    const shown = result(await by.ch.ask("proposal.show", { proposal_id: id }));
    return (shown["content"] as Record<string, unknown>)["params"] as Record<string, unknown>;
  };
  await done(admin, "line.create", { name: "team", rules: RULES });
  /** A device of `user`'s recorded as if it had been there from before, connected. */
  const device = async (user: string, name: string): Promise<Side> => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    const m = { device: await FakeDevice.create(), key: privateKey };
    addLanDevice(db, { id: m.device.id, user, name });
    addConfirmKey(db, { device: m.device.id, jwk: { kty, crv, x, y } as never });
    return { m, ch: await r.connect(m as never) };
  };
  const added = async (name: string) =>
    (await done(admin, "user.add", { name }))["pair_code"] as string;
  /** Whoever has the code comes in with it. */
  const pair = async (text: string, name: string) => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
    const own = await FakeDevice.create();
    const got = await r.post(
      "/oauth/token",
      {
        grant_type: PAIR_CODE_GRANT,
        pair_key: readSecretCode(text)?.secret ?? "",
        device_jwk: JSON.stringify(own.jwk),
        confirm_jwk: JSON.stringify({ kty, crv, x, y }),
        device_name: name,
      },
      own,
    );
    const m = { device: own, key: privateKey };
    return {
      ...{ status: got.status, json: got.json, m },
      side: async (): Promise<Side> => ({ m, ch: await r.connect(m as never) }),
    };
  };
  const invite = (over: object = {}) => ({
    ...{ line: "team", prefix: "alice-", bind: "lan:alice", expires_in: WEEK_S, open: OPEN },
    ...over,
  });
  const rules = (line = "team") =>
    JSON.parse(
      (db.prepare("SELECT text FROM line_rules WHERE line = ?").get(line) as { text: string }).text,
    ) as { version: number; open?: { from: object; to: object; deliver: string }[] };
  const told = (name: string, event: string) =>
    (
      db
        .prepare(
          "SELECT n.event FROM user_notices n JOIN lan_accounts a USING (user_id) WHERE a.name = ? ORDER BY n.seq",
        )
        .all(name) as { event: string }[]
    )
      .map((n) => JSON.parse(n.event) as Record<string, unknown>)
      .filter((n) => n["event"] === event);
  const opening = async (by: Side) =>
    result(await by.ch.ask("invite.list"))["opening"] as Record<string, unknown>[];
  const base = (line = "team") =>
    (
      db.prepare("SELECT rules_version FROM lines WHERE name = ?").get(line) as {
        rules_version: string;
      }
    ).rules_version;
  const user = (name: string) => lanUser(db, name) as string;
  return {
    ...{ r, db, admin, ask, decide, done, content, device, added, pair, invite, rules, told },
    ...{ opening, base, user },
  };
}
type Hub = Awaited<ReturnType<typeof hub>>;

const BOTH = (deliver: string) => [
  { from: { match: OPEN.match }, to: HERS, deliver },
  { from: HERS, to: { match: OPEN.match }, deliver },
];
/** alice's account with a computer from before, which nobody compared. */
async function withLaptop(h: Hub) {
  addLanUser(h.db, "alice");
  return h.device(h.user("alice"), "laptop");
}

describe("opened as the invitation is accepted", () => {
  // Fails if it is opened before she accepts, opens more than was chosen, or wakes without being
  // asked for; or if the owner is not shown whose computer he has not compared.
  it("her computers on the owner's page: both ways, once she accepts", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    const asked = await h.ask(h.admin, "invite.create", h.invite());
    const page = await h.content(h.admin, asked);
    const [device] = page["devices"] as Record<string, unknown>[];
    assert.deepEqual([page["open"], device?.["name"], device?.["known"]], [OPEN, "laptop", false]);
    result(await h.decide(h.admin, asked));
    assert.equal(h.rules().open, undefined, "not before she accepts");
    const accept = await h.ask(alice, "invite.accept", { line: "team", join: true });
    assert.deepEqual((await h.content(alice, accept))["open"], { ...OPEN, at_once: true });
    result(await h.decide(alice, accept));
    assert.deepEqual([h.rules().version, h.rules().open], [3, BOTH("passive")]);
    const [told] = h.told("julian", "invite.accepted");
    assert.deepEqual([told?.["opens"], told?.["devices"]], ["now", undefined]);
    assert.deepEqual(await h.opening(h.admin), []);
  });

  it("with waking: at most turn; the rules' own entries stay", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    const text = '{"version": 2, "limits": {"seat_hour": 5}}';
    await h.done(h.admin, "line.rules", { line: "team", base: h.base(), rules: text });
    await h.done(h.admin, "invite.create", h.invite({ open: { ...OPEN, wake: true } }));
    await h.done(alice, "invite.accept", { line: "team", join: false });
    const { open, version, ...rest } = h.rules();
    assert.deepEqual([version, open], [3, BOTH("turn")]);
    assert.deepEqual(rest, { limits: { seat_hour: 5 } });
  });

  it("nothing chosen: nothing opened, and nobody's computer taken for compared", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    const asked = await h.ask(h.admin, "invite.create", h.invite({ open: undefined }));
    assert.equal((await h.content(h.admin, asked))["devices"], undefined);
    result(await h.decide(h.admin, asked));
    await h.done(alice, "invite.accept", { line: "team", join: true });
    assert.equal(h.rules().open, undefined);
    assert.equal(h.told("julian", "invite.accepted")[0]?.["opens"], "none");
    assert.equal(devicesFor(h.db, h.user("julian"), h.user("alice"))[0]?.known, false);
  });

  // Fails if what cannot be opened is taken now and found out only when she accepts.
  it("what does not fit the rules: refused as it is asked for", async (t) => {
    const h = await hub(t);
    await withLaptop(h);
    for (const open of [
      { match: [], wake: false },
      { match: ["api"] },
      { match: ["a b"], wake: false },
      { match: ["alice-x"], wake: false },
      { match: ["qa-*"], wake: false },
      { match: [{ prefix: "" }], wake: false },
      { match: [{ prefix: "al" }], wake: false },
      { match: [1], wake: false },
      { match: ["api"], wake: false, deliver: "now" },
    ])
      assert.equal(
        code(await h.ask(h.admin, "invite.create", h.invite({ open }))),
        "bad_request",
        JSON.stringify(open),
      );
  });

  // Fails if half of it is done: she takes part, and what the owner chose is left out unsaid.
  it("no place in the rules any more: failed, nothing changed", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    await h.done(h.admin, "invite.create", h.invite({ open: { match: ["bob-x"], wake: false } }));
    addLanUser(h.db, "bob");
    const bob = await h.device(h.user("bob"), "bobs");
    await h.done(h.admin, "invite.create", {
      ...h.invite({ open: undefined }),
      ...{ prefix: "bob-", bind: "lan:bob" },
    });
    await h.done(bob, "invite.accept", { line: "team", join: false });
    const accept = await h.ask(alice, "invite.accept", { line: "team", join: true });
    assert.match(JSON.stringify(await h.decide(alice, accept)), /rules_changed/);
    assert.equal(h.rules().open, undefined);
    const list = h.db.prepare("SELECT user_id FROM collaborators").all();
    assert.equal(list.length, 1, "bob alone");
  });
});

describe("whose computer it is, first", () => {
  // Fails if whoever used the code reaches the owner's seats before he confirmed that computer.
  it("no computer yet: opened only by invite.open", async (t) => {
    const h = await hub(t);
    const text = await h.added("alice");
    await h.done(h.admin, "invite.create", h.invite());
    const alice = await (await h.pair(text, "laptop")).side();
    const accept = await h.ask(alice, "invite.accept", { line: "team", join: true });
    assert.deepEqual((await h.content(alice, accept))["open"], { ...OPEN, at_once: false });
    result(await h.decide(alice, accept));
    assert.equal(h.rules().open, undefined);
    const shown = checkCode(alice.m.device.id);
    const devices = [{ device_name: "laptop", check_code: shown }];
    const [told] = h.told("julian", "invite.accepted");
    assert.deepEqual([told?.["opens"], told?.["devices"]], ["waiting", devices]);
    // Both see that it waits; her side is given no code to go by.
    const [own] = await h.opening(h.admin);
    assert.deepEqual(
      [own?.["role"], own?.["user"], own?.["devices"]],
      ["owner", "lan:alice", devices],
    );
    const [hers] = await h.opening(alice);
    assert.deepEqual([hers?.["role"], hers?.["user"]], ["invited", "lan:julian"]);
    assert.ok(!JSON.stringify(hers).includes(shown));
    // Hers to ask for it is not.
    assert.notEqual(
      (await h.ask(alice, "invite.open", { line: "team", user: "lan:alice" }))["ok"],
      true,
    );
    const open = await h.ask(h.admin, "invite.open", { line: "team", user: "lan:alice" });
    const page = await h.content(h.admin, open);
    assert.deepEqual(
      (page["devices"] as Record<string, unknown>[]).map((d) => [d["name"], d["known"]]),
      [["laptop", false]],
    );
    result(await h.decide(h.admin, open));
    assert.deepEqual(h.rules().open, BOTH("passive"));
    assert.equal(h.told("alice", "invite.opened").length, 1);
    assert.deepEqual(await h.opening(h.admin), []);
    assert.equal(
      code(await h.ask(h.admin, "invite.open", { line: "team", user: "lan:alice" })),
      "not_found",
    );
  });

  // Fails if one that came in while the owner read the page, whose code nobody saw, is let in.
  it("a computer that was not on the page: waits; not on invite.open's: failed", async (t) => {
    const h = await hub(t);
    const text = await h.added("alice");
    const asked = await h.ask(h.admin, "invite.create", h.invite());
    assert.deepEqual((await h.content(h.admin, asked))["devices"], []);
    const alice = await (await h.pair(text, "laptop")).side();
    result(await h.decide(h.admin, asked));
    await h.done(alice, "invite.accept", { line: "team", join: true });
    assert.equal(h.rules().open, undefined);
    const open = await h.ask(h.admin, "invite.open", { line: "team", user: "lan:alice" });
    await h.device(h.user("alice"), "another");
    assert.match(JSON.stringify(await h.decide(h.admin, open)), /devices_changed/);
    assert.equal(h.rules().open, undefined);
    assert.equal((await h.opening(h.admin)).length, 1, "still waits");
  });

  it("past the invitation's time, or she has left: not opened any more", async (t) => {
    const h = await hub(t);
    const text = await h.added("alice");
    await h.done(h.admin, "invite.create", h.invite());
    const alice = await (await h.pair(text, "laptop")).side();
    await h.done(alice, "invite.accept", { line: "team", join: true });
    const open = await h.ask(h.admin, "invite.open", { line: "team", user: "lan:alice" });
    await h.done(alice, "collaborator.remove", { line: "team", user: "lan:alice" });
    assert.match(JSON.stringify(await h.decide(h.admin, open)), /invite_invalid/);
    assert.deepEqual(await h.opening(h.admin), []);
    // Invited again with nothing to open: what waited then does not come back.
    await h.done(h.admin, "invite.create", h.invite({ open: undefined }));
    await h.done(alice, "invite.accept", { line: "team", join: true });
    assert.deepEqual(await h.opening(h.admin), []);
    sweepInvites(h.db, Date.now() + 2 * WEEK_S * 1000);
    assert.equal(h.db.prepare("SELECT count(*) AS n FROM lan_invite_opens").get()?.["n"], 0);
  });

  // Fails if one owner's word stands for all: whoever has the code would vouch for themselves with
  // another account, and the next owner would never be shown the check code.
  it("compared by one owner: unknown to the next", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    addLanUser(h.db, "carol");
    const carol = await h.device(h.user("carol"), "carols");
    await h.done(carol, "line.create", { name: "hers", rules: RULES });
    await h.done(carol, "invite.create", h.invite({ line: "hers" }));
    await h.done(alice, "invite.accept", { line: "hers", join: false });
    const known = (owner: string) => devicesFor(h.db, h.user(owner), h.user("alice"))[0]?.known;
    assert.deepEqual([known("carol"), known("julian")], [true, false]);
    const asked = await h.ask(h.admin, "invite.create", h.invite());
    const [device] = (await h.content(h.admin, asked))["devices"] as Record<string, unknown>[];
    assert.equal(device?.["known"], false);
  });

  // Fails if a computer approved from one nobody compared passes for compared, or one approved from
  // a compared one does not, for the same owners and no others, however many steps on.
  it("approved from a compared one: compared, for the same owners", async (t) => {
    const h = await hub(t);
    const laptop = await withLaptop(h);
    const { id } = laptop.m.device;
    const [a, j] = [h.user("alice"), h.user("julian")];
    const second = (await h.device(a, "second")).m.device.id;
    const third = (await h.device(a, "third")).m.device.id;
    const known = (owner: string) =>
      devicesFor(h.db, owner, a)
        .filter((d) => d.known)
        .map((d) => d.name);
    approvedBy(h.db, second, "laptop");
    assert.deepEqual(known(j), []);
    h.db.prepare("INSERT INTO lan_known_devices (owner, device) VALUES (?, ?)").run(j, id);
    approvedBy(h.db, second, "laptop");
    approvedBy(h.db, third, "second");
    assert.deepEqual([known(j), known("another")], [["laptop", "second", "third"], []]);
    // By no device of hers, or a name two of hers have: nobody's word.
    approvedBy(h.db, third, "box");
    assert.deepEqual(known(j), ["laptop", "second"]);
    h.db.prepare("UPDATE devices SET name = 'laptop' WHERE id = ?").run(second);
    approvedBy(h.db, third, "laptop");
    assert.equal(known(j).length, 2);
    h.db.prepare("UPDATE devices SET name = 'second' WHERE id = ?").run(second);
    forgetKnown(h.db, second);
    assert.deepEqual(known(j), ["laptop"]);
    // The administrator's, from hub start: everybody's; the one there from before, nobody's.
    const own = devicesFor(h.db, a, j).map((d) => [d.name, d.known]);
    assert.deepEqual(own, [
      ["box", true],
      ["spare", false],
    ]);
  });
});

describe('an account and an invitation in one confirmation (5.11 "一次做完")', () => {
  const along = { line: "team", prefix: "alice-", expires_in: WEEK_S };
  const add = (h: Hub, invite: unknown, name = "alice") =>
    h.ask(h.admin, "user.add", { name, invite });
  const invitesOf = async (h: Hub) =>
    result(await h.admin.ch.ask("invite.list"))["sent"] as Record<string, unknown>[];

  it("both made; the code brings them in to an invitation that waits for the owner", async (t) => {
    const h = await hub(t);
    const asked = await add(h, { ...along, open: OPEN });
    const page = (await h.content(h.admin, asked))["invite"] as Record<string, unknown>;
    assert.deepEqual([page["replaces"], page["open"], page["devices"]], [null, OPEN, undefined]);
    const done = result(await h.decide(h.admin, asked));
    assert.deepEqual(Object.keys(done).sort(), ["pair_code", "state"]);
    assert.deepEqual(
      (await invitesOf(h)).map((i) => [i["line"], i["user"], i["prefix"]]),
      [["team", "lan:alice", "alice-"]],
    );
    const alice = await (await h.pair(done["pair_code"] as string, "laptop")).side();
    assert.equal(h.told("alice", "invite.waiting").length, 1);
    await h.done(alice, "invite.accept", { line: "team", join: true });
    assert.equal(h.rules().open, undefined);
    assert.equal((await h.opening(h.admin)).length, 1);
  });

  // Fails if half of it is done: an account with a code and no invitation, or the other way round.
  it("one that cannot be done: neither is", async (t) => {
    const h = await hub(t);
    const asked = await add(h, along);
    // Taken since: by another invitation with the same names.
    addLanUser(h.db, "bob");
    await h.done(h.admin, "invite.create", h.invite({ open: undefined, bind: "lan:bob" }));
    assert.match(JSON.stringify(await h.decide(h.admin, asked)), /name_taken/);
    assert.equal(lanUser(h.db, "alice"), null, "no account");
    assert.equal(h.db.prepare("SELECT count(*) AS n FROM lan_pair_codes").get()?.["n"], 0);
    // Another person's line, one that is not there, and what an invitation does not have.
    addLanUser(h.db, "carol");
    const carol = await h.device(h.user("carol"), "carols");
    await h.done(carol, "line.create", { name: "hers", rules: RULES });
    for (const [over, why] of [
      [{ line: "hers" }, "not_joined"],
      [{ line: "nowhere" }, "not_joined"],
      [{ bind: "lan:bob" }, "bad_request"],
      [{ prefix: "a b" }, "bad_request"],
      [{ expires_in: 1 }, "bad_request"],
      [{ open: { match: ["alice-x"], wake: false } }, "bad_request"],
    ] as const)
      assert.equal(code(await add(h, { ...along, ...over })), why, JSON.stringify(over));
    assert.notEqual((await h.ask(carol, "user.add", { name: "dan", invite: along }))["ok"], true);
  });

  // Fails if a computer that is let go in the same step counts as theirs: what was chosen would be
  // opened as they accept, on a computer nobody has compared.
  it("a computer that never connected: gone first, and what is opened waits", async (t) => {
    const h = await hub(t);
    const first = await h.pair(await h.added("alice"), "lost");
    assert.equal(first.status, 200);
    const asked = await add(h, { ...along, open: OPEN });
    const page = await h.content(h.admin, asked);
    assert.equal((page["never_connected"] as unknown[]).length, 1);
    assert.equal((page["invite"] as Record<string, unknown>)["devices"], undefined);
    const text = result(await h.decide(h.admin, asked))["pair_code"] as string;
    const alice = await (await h.pair(text, "laptop")).side();
    const accept = await h.ask(alice, "invite.accept", { line: "team", join: true });
    const { open } = (await h.content(alice, accept)) as { open: { at_once: boolean } };
    assert.equal(open.at_once, false);
  });

  it("a new code alone: the invitation from before is still there; with one, another", async (t) => {
    const h = await hub(t);
    result(await h.decide(h.admin, await add(h, along)));
    await h.added("alice");
    assert.deepEqual(
      (await invitesOf(h)).map((i) => i["prefix"]),
      ["alice-"],
    );
    const asked = await add(h, { ...along, prefix: "al-" });
    const page = (await h.content(h.admin, asked))["invite"] as Record<string, unknown>;
    assert.equal((page["replaces"] as Record<string, unknown>)["prefix"], "alice-");
    result(await h.decide(h.admin, asked));
    assert.deepEqual(
      (await invitesOf(h)).map((i) => i["prefix"]),
      ["al-"],
    );
  });
});

describe("no way in past it", () => {
  const letIn = () =>
    JSON.stringify({ version: 3, open: [{ from: HERS, to: { match: ["api"] }, deliver: "turn" }] });
  const revokeAll = (h: Hub) =>
    h.db
      .prepare("UPDATE devices SET revoked_at = 'x', last_seen = NULL WHERE user = ?")
      .run(h.user("alice"));

  // Fails if a new code is given for somebody a line lets in: who uses it is in at once.
  it("let in by a line's rules: no new pairing code; what was to open at once waits", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    await h.done(h.admin, "line.create", { name: "other", rules: RULES });
    await h.done(h.admin, "invite.create", h.invite());
    await h.done(alice, "invite.accept", { line: "team", join: false });
    await h.done(h.admin, "invite.create", h.invite({ line: "other" }));
    revokeAll(h);
    const refused = await h.ask(h.admin, "user.add", { name: "alice" });
    assert.equal(code(refused), "not_allowed");
    assert.match(JSON.stringify(refused), /lan:alice is let through in the rules of: team\. /);
    // Out of the rules: a code again, and the other line's invitation waits for its owner now.
    await h.done(h.admin, "line.rules", { line: "team", base: h.base(), rules: RULES });
    const text = await h.added("alice");
    const back = await (await h.pair(text, "new")).side();
    await h.done(back, "invite.accept", { line: "other", join: false });
    assert.equal(h.rules("other").open, undefined);
    assert.equal((await h.opening(h.admin)).length, 1);
  });

  // Fails if a code given before, and used by nobody yet, is good after she is let in.
  it("let in by rules: with a computer to compare, and every unused code void", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    await h.done(h.admin, "invite.create", h.invite({ open: undefined }));
    await h.done(alice, "invite.accept", { line: "team", join: false });
    revokeAll(h);
    const text = await h.added("alice");
    const none = await h.ask(h.admin, "line.rules", {
      ...{ line: "team", base: h.base(), rules: letIn() },
    });
    assert.equal(code(none), "not_allowed");
    assert.match(JSON.stringify(none), /lan:alice has no computer on this hub yet/);
    await h.device(h.user("alice"), "found");
    const asked = await h.ask(h.admin, "line.rules", {
      ...{ line: "team", base: h.base(), rules: letIn() },
    });
    const shown = (await h.content(h.admin, asked))["unknown_devices_shown"];
    assert.deepEqual(
      (shown as Record<string, unknown>[]).map((d) => [d["user"], d["name"]]),
      [["lan:alice", "found"]],
    );
    result(await h.decide(h.admin, asked));
    const late = await h.pair(text, "somebody");
    assert.notEqual(late.status, 200);
    assert.match(JSON.stringify(late.json), /pair_code_expired/);
  });

  // Fails if a code that waits is still good once her seats are let in, by either way.
  for (const at of ["accepting", "invite.open"] as const)
    it(`opened by ${at}: a code nobody used is void`, async (t) => {
      const h = await hub(t);
      const first = at === "accepting" ? null : await h.added("alice");
      const before = first === null ? await withLaptop(h) : null;
      await h.done(h.admin, "invite.create", h.invite());
      const alice = before ?? (await (await h.pair(first ?? "", "laptop")).side());
      // As one given while she had no computer, by whichever order things happened in.
      h.db
        .prepare(
          "INSERT INTO lan_pair_codes (key_hash, user_id, created, expires, fingerprint) VALUES ('h', ?, 0, ?, 'f')",
        )
        .run(h.user("alice"), Date.now() + 3600_000);
      const good = () =>
        h.db
          .prepare("SELECT 1 FROM lan_pair_codes WHERE key_hash = 'h' AND replaced IS NULL")
          .get() !== undefined;
      await h.done(alice, "invite.accept", { line: "team", join: true });
      assert.equal(good(), at === "invite.open", "good for as long as nothing is opened");
      if (at === "invite.open")
        await h.done(h.admin, "invite.open", { line: "team", user: "lan:alice" });
      assert.notEqual(h.rules().open, undefined);
      assert.equal(good(), false);
    });

  // Fails if whoever was in the rules already is never asked about: from before this was kept.
  it("in the rules already, a computer nobody compared: listed at the next change", async (t) => {
    const h = await hub(t);
    const alice = await withLaptop(h);
    await h.done(h.admin, "invite.create", h.invite());
    await h.done(alice, "invite.accept", { line: "team", join: false });
    h.db.prepare("DELETE FROM lan_known_devices WHERE owner = ?").run(h.user("julian"));
    const change = (n: number) =>
      h.ask(h.admin, "line.rules", {
        ...{ line: "team", base: h.base() },
        rules: JSON.stringify({ ...h.rules(), limits: { seat_hour: n } }),
      });
    const asked = await change(5);
    const listed = async (x: Record<string, unknown>) =>
      ((await h.content(h.admin, x))["unknown_devices_shown"] as unknown[]).length;
    assert.equal(await listed(asked), 1);
    // One more since the page: not taken for seen.
    const more = await h.device(h.user("alice"), "more");
    assert.match(JSON.stringify(await h.decide(h.admin, asked)), /devices_changed/);
    forgetKnown(h.db, more.m.device.id);
    const again = await change(5);
    assert.equal(await listed(again), 2);
    result(await h.decide(h.admin, again));
    assert.equal(await listed(await change(6)), 0, "asked once");
  });
});
