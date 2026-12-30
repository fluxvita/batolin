import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { describe, it, type TestContext } from "node:test";
import { Admissions } from "../../src/hub/lan/admissions.ts";
import { keepName } from "../../src/hub/lan/removal.ts";
import {
  ADMISSION_JOINS_MAX,
  ADMISSION_MS,
  ADMISSIONS_PER_LINE,
  admitCheckCode,
  readInvite,
  writeInvite,
} from "../../src/protocol/admission.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { FakeDevice } from "./fake-device.ts";
import { code, result } from "./lan-rig.ts";
import { type Hub, hub as people } from "./people.ts";

// Joining with one text on the hub (5.11 "一段话加入", decision 0063): the invitations, the joins
// that come with one, their places, and who may see and clear them. Letting one in is not here.

const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";
const DESK = { match: ["main-desk"], to: "bob-desk", wake: true };

type Row = Record<string, unknown>;

/** joseph's line team, with a seat of theirs for talking with others. */
async function hub(t: TestContext) {
  let ahead = 0;
  const now = () => Date.now() + ahead;
  const h = await people(t, { now });
  const ch = h.admin.ch;
  result(await ch.ask("name.register", { line: "team", kind: "seat", name: "main-desk" }));
  const create = (over: object = {}) =>
    ch.ask("admission.create", { name: "bob", line: "team", ...over });
  const list = async () => result(await ch.ask("admission.list")) as unknown as Row[];
  const joins = async (by = ch) => result(await by.ask("join.list")) as unknown as Row[];
  /** A computer asks with the invitation: committed, not revealed yet. */
  const commit = async (invite: string, over: Record<string, string> = {}, own?: FakeDevice) => {
    const device = own ?? (await FakeDevice.create(now));
    const nD = randomBytes(32);
    const form = {
      ...{ device_jwk: JSON.stringify(device.jwk), device_name: "laptop", invite },
      commit: createHash("sha256").update(nD).digest().toString("base64url"),
      ...over,
    };
    const got = await h.r.post("/lan/join/commit", form, device);
    return { device, nD: nD.toString("base64url"), ...got };
  };
  const reveal = (c: Awaited<ReturnType<typeof commit>>) =>
    h.r.post("/lan/join/reveal", { join_id: c.json["join_id"] as string, n_d: c.nD }, c.device);
  /** Asked: committed and revealed. `from`: as if it had come from there. */
  const asked = async (invite: string, from: string, own?: FakeDevice) => {
    const c = await commit(invite, {}, own);
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const v = await reveal(c);
    assert.equal(v.status, 200, JSON.stringify(v.json));
    h.db
      .prepare("UPDATE lan_joins SET source = ? WHERE join_id = ?")
      .run(...[from, c.json["join_id"] as string]);
    return { ...c, revealed: v.json, deviceCode: v.json["device_code"] as string };
  };
  const poll = async (a: { device: FakeDevice; deviceCode: string }) => {
    const form = { grant_type: DEVICE_CODE, client_id: "batolin", device_code: a.deviceCode };
    const { json } = await h.r.post("/oauth/token", form, a.device);
    return { error: json["error"], why: json["batolin_error"] };
  };
  const later = (ms: number) => {
    ahead += ms;
  };
  return { ...h, ch, create, list, joins, commit, reveal, asked, poll, later, now };
}
type H = Awaited<ReturnType<typeof hub>>;

const idOf = async (h: H, over: object = {}) => result(await h.create(over))["id"] as string;
/** `n` joins waiting with `invite`, written as the hub would, each from an address of its own. */
function fill(h: Hub, invite: string, n: number): void {
  for (let i = 0; i < n; i++) {
    h.db
      .prepare(
        `INSERT INTO lan_joins (join_id, device, confirm_jwk, confirm_key, device_name, source,
           commit_hash, n_h, created, expires, admission)
         VALUES (?, ?, '', '', 'x', ?, 'c', 'n', ?, ?, ?)`,
      )
      .run(
        ...[randomBytes(16).toString("base64url"), randomBytes(32).toString("base64url")],
        ...[`198.51.100.${i}`, Date.now(), Date.now() + 60_000, invite],
      );
  }
}

describe("an invitation of joining with one text (5.11, 0063)", () => {
  // Fails if what the hub answers does not make an invitation the other side reads, the default is
  // anything but the owner's -desk seats with one name, or it lasts other than a day.
  it("made without a proposal: the owner's -desk seats, one name, for a day", async (t) => {
    const h = await hub(t);
    result(await h.ch.ask("name.register", { line: "team", kind: "seat", name: "api" }));
    const before = Date.now();
    const made = result(await h.create());
    const text = writeInvite({ ...made, origin: "https://192.168.1.5:7443" } as never);
    const read = readInvite(text);
    assert.deepEqual(read.open, DESK);
    assert.deepEqual(
      [read.name, read.line, read.prefix, read.from],
      [...["bob", "team", "bob-", "joseph"]],
    );
    assert.equal(read.fingerprint, h.r.fingerprint);
    assert.ok(read.expires >= before + ADMISSION_MS && read.expires <= Date.now() + ADMISSION_MS);
    assert.deepEqual(result(await h.ch.ask("proposal.list")), []);
    const [row, ...more] = await h.list();
    assert.equal(more.length, 0);
    assert.deepEqual(
      { ...row, created: 0 },
      {
        ...{ id: made["id"], name: "bob", line: "team", created: 0, expires: read.expires },
        ...{ by_session: false, seat: null, device_name: "box", asking: 0 },
      },
    );
  });

  // Fails if anyone but the administrator, on a line they own that this computer takes part in, may
  // make, see or cancel one.
  it("the administrator's alone, for a line of theirs", async (t) => {
    const h = await hub(t);
    const id = await idOf(h);
    const maria = { m: h.r.members.other, ch: await h.r.connect(h.r.members.other) } as never;
    const ch = (maria as { ch: typeof h.ch }).ch;
    await h.done(maria, "line.create", { name: "docs", rules: '{"version": 1}' });
    for (const [op, params] of [
      ["admission.create", { name: "cora", line: "docs" }],
      ["admission.list", {}],
      ["admission.cancel", { invite: id }],
    ] as const) {
      assert.equal(code(await ch.ask(op, params)), "not_allowed", op);
    }
    assert.equal(code(await h.create({ name: "cora", line: "docs" })), "not_allowed", "maria's");
    assert.equal(code(await h.create({ name: "cora", line: "none" })), "not_allowed", "no line");
    const spare = await h.r.connect(h.r.members.spare);
    const there = await spare.ask("admission.create", { name: "cora", line: "team" });
    assert.equal(code(there), "not_allowed", "a computer of theirs not on the line");
    assert.equal((await h.list()).length, 1);
  });

  // Fails if a name is taken for new that an account has, that was one's, or that rules have; or
  // which of the two it is, an account to be invited or a name to be changed, is not said.
  it("the name is a new one", async (t) => {
    const h = await hub(t);
    const why = async (over: object) => {
      const { code, why } = (await h.create(over))["error"] as Row;
      return [code, why];
    };
    assert.deepEqual(await why({ name: "maria" }), ["name_taken", "has_account"]);
    keepName(h.db, "ann", Date.now());
    assert.deepEqual(await why({ name: "ann" }), ["name_taken", "name_used"]);
    const open = [{ from: { user: "lan:cora", match: ["x"] }, to: { match: ["api"] } }];
    h.db
      .prepare("UPDATE line_rules SET text = ? WHERE line = 'team'")
      .run(JSON.stringify({ version: 3, open }));
    // Rules written keep the names in them (0053): without that, the rules themselves are looked
    // at.
    h.db.prepare("DELETE FROM lan_kept_names WHERE stable = 'lan:cora'").run();
    assert.deepEqual(await why({ name: "cora" }), ["name_taken", "name_used"]);
    const said = (await h.create({ name: "cora" }))["error"] as Row;
    assert.doesNotMatch(String(said["message"]), /team/, "not which line: it may be another's");
    assert.deepEqual(await h.list(), []);
  });

  // Fails if a session gets more than the default, or what it asked for is not marked so.
  it("a session gets the default, marked as asked for by one", async (t) => {
    const h = await hub(t);
    const open = { match: [{ prefix: "a" }], to: "bob-desk", wake: true };
    for (const wider of [{ open }, { prefix: "bob-x-" }]) {
      assert.equal(
        code(await h.create({ by_session: true, seat: "dev", ...wider })),
        "not_allowed",
      );
    }
    result(await h.create({ by_session: true, seat: "dev" }));
    assert.deepEqual(
      (await h.list()).map((r) => [r["by_session"], r["seat"]]),
      [[true, "dev"]],
    );
  });

  // Fails if a session ends an invitation, and who waits on it, by asking for one of that name: a
  // person's, or a session's.
  it("a session does not replace one that is good; a person does", async (t) => {
    const h = await hub(t);
    const session = { by_session: true, seat: "dev" };
    const id = await idOf(h);
    const waits = await h.asked(id, "192.0.2.1");
    const refused = await h.create(session);
    assert.equal(code(refused), "not_allowed");
    assert.equal((refused["error"] as Row)["why"], "invited");
    assert.deepEqual(
      (await h.list()).map((r) => [r["id"], r["asking"]]),
      [[id, 1]],
    );
    assert.equal((await h.poll(waits)).error, "authorization_pending");
    result(await h.create());
    h.later(31_000);
    assert.equal((await h.poll(waits)).why, "invite_cancelled");
    result(await h.ch.ask("admission.cancel", { invite: (await h.list())[0]?.["id"] }));
    result(await h.create(session));
    assert.equal(code(await h.create(session)), "not_allowed", "a session's own too");
  });

  // Fails if what a person chose is not kept, or more than the one name on the other side is.
  it("what a person chose: only to the one name", async (t) => {
    const h = await hub(t);
    const open = { match: ["api", { prefix: "qa-" }], to: "bb-desk", wake: false };
    const made = result(await h.create({ prefix: "bb-", open }));
    assert.deepEqual([made["prefix"], made["open"]], ["bb-", open]);
    for (const bad of [
      { open: { ...DESK, to: "bob-qa" } },
      { open: { ...DESK, to: { prefix: "bob-" } } },
      { open: { ...DESK, match: [] } },
      { open: { ...DESK, more: 1 } },
      { prefix: "Bob" },
      { by_session: "yes" },
      { by_session: true },
      { by_session: true, seat: "a seat of theirs" },
      { seat: "dev" },
      { other: 1 },
    ]) {
      assert.equal(code(await h.create(bad)), "bad_request", JSON.stringify(bad));
    }
  });

  it("no seat that ends in -desk: refused, with why", async (t) => {
    const h = await hub(t);
    result(await h.ch.ask("name.unregister", { line: "team", kind: "seat", name: "main-desk" }));
    const refused = await h.create();
    assert.equal(code(refused), "bad_request");
    assert.equal((refused["error"] as Row)["why"], "no_desk");
  });

  // Fails if one is given for a hub on an address the other computer would refuse.
  it("a hub on a public address: refused, with why", async (t) => {
    const h = await hub(t);
    const parts = { db: h.db, fingerprint: h.r.fingerprint, changed: () => {} };
    const elsewhere = new Admissions({ ...parts, reachable: () => false });
    const by = { user: h.user("joseph"), device: h.r.members.admin.device.id } as never;
    assert.throws(
      () => elsewhere.handle(by, "admission.create", { name: "bob", line: "team" }),
      (err: { code?: string; extra?: Row }) =>
        err.code === "not_allowed" && err.extra?.["why"] === "address",
    );
  });

  // Fails if a prefix that is somebody's, or was given to another invited so, is given again.
  it("a prefix nobody has, those invited so included", async (t) => {
    const h = await hub(t);
    assert.equal(code(await h.create({ prefix: "main-" })), "name_taken");
    result(await h.create());
    assert.equal(code(await h.create({ name: "bobby", prefix: "bob-x-" })), "name_taken");
    result(await h.create({ name: "bobby", prefix: "bobby-" }));
  });

  // Fails if the one before is good still, a line has more than its number, or one whose time is
  // over keeps a place.
  it("one for a name, ten for a line, gone after a day", async (t) => {
    const h = await hub(t);
    const first = await idOf(h);
    const second = await idOf(h);
    assert.deepEqual(
      (await h.list()).map((r) => r["id"]),
      [second],
    );
    assert.equal((await h.commit(first)).json["error"], "invalid_grant");
    for (let i = 1; i < ADMISSIONS_PER_LINE; i++) result(await h.create({ name: `p${i}` }));
    assert.equal(code(await h.create({ name: "one-more" })), "limit_reached");
    result(await h.create());
    h.later(ADMISSION_MS + 1);
    assert.deepEqual(await h.list(), []);
    result(await h.create({ name: "one-more" }));
  });
});

describe("asking with an invitation (5.11, 0063)", () => {
  // Fails if the check code is not of this join's own domain over what it saw, it does not wait as
  // long as the invitation is good, or the administrator is not told or shown it.
  it("waits as long as the invitation is good, shown to the administrator", async (t) => {
    const h = await hub(t);
    const id = await idOf(h);
    h.later(3600_000);
    const a = await h.asked(id, "192.0.2.1");
    const expected = admitCheckCode({
      ...{ device: a.device.id, certificate: h.r.fingerprint, invite: id },
      ...{ nD: a.nD, nH: a.json["n_h"] as string },
    });
    assert.equal(a.revealed["check_code"], expected);
    assert.equal(a.revealed["interval"], 30);
    const left = a.revealed["expires_in"] as number;
    assert.ok(left <= 23 * 3600 && left > 23 * 3600 - 60, String(left));
    const [row] = await h.joins();
    assert.deepEqual(row?.["admission"], { id, name: "bob", line: "team" });
    assert.equal(row?.["check_code"], expected);
    assert.equal((await h.list())[0]?.["asking"], 1);
    assert.deepEqual(
      h.told("joseph", "admission.asked").map(({ name, line }) => ({ name, line })),
      [{ name: "bob", line: "team" }],
    );
    // Hours later it waits still.
    h.later(20 * 3600_000);
    assert.equal((await h.poll(a)).error, "authorization_pending");
    h.later(4 * 3600_000);
    assert.equal((await h.poll(a)).error, "expired_token");
  });

  // Fails if a commit that is both of the kinds, or neither, is taken.
  it("either an invite or a confirm key, never with rejoin", async (t) => {
    const h = await hub(t);
    const id = await idOf(h);
    const both = await h.commit(id, { confirm_jwk: JSON.stringify(confirmJwk()) });
    const again = await h.commit(id, { rejoin: "false" });
    for (const c of [both, again]) {
      assert.deepEqual([c.status, c.json["error"]], [400, "invalid_request"]);
    }
    assert.equal((await h.commit("nope")).json["error"], "invalid_grant");
  });

  // Fails if one with an invitation is seen, cleared or claimed by another member, or claimed as a
  // device of whoever claims it: by its index, or by its user code.
  it("never another member's to see, clear or take for a device of theirs", async (t) => {
    const h = await hub(t);
    const a = await h.asked(await idOf(h), "192.0.2.1");
    const maria = await h.r.connect(h.r.members.other);
    assert.deepEqual(await h.joins(maria), []);
    const index = (await h.joins())[0]?.["index"];
    assert.equal(code(await maria.ask("join.reject", { index })), "not_found");
    for (const by of [maria, h.ch]) {
      assert.equal(code(await by.ask("join.claim", { index })), "not_found");
      const { user_code } = a.revealed;
      assert.equal(code(await by.ask("join.claim", { user_code })), "not_found");
    }
    assert.equal((await h.poll(a)).error, "authorization_pending");
  });

  // Fails if the one asking is not told which of the words it ended for, or another is told.
  it("ended: not them, or the invitation cancelled, in fixed words", async (t) => {
    const h = await hub(t);
    const id = await idOf(h);
    const [a, b] = [await h.asked(id, "192.0.2.1"), await h.asked(id, "192.0.2.2")];
    const index = (await h.joins())[0]?.["index"];
    result(await h.ch.ask("join.reject", { index }));
    assert.deepEqual(await h.poll(a), { error: "access_denied", why: "not_them" });
    assert.equal((await h.poll(b)).error, "authorization_pending");
    result(await h.ch.ask("admission.cancel", { invite: id }));
    h.later(31_000);
    assert.deepEqual(await h.poll(b), { error: "access_denied", why: "invite_cancelled" });
    // Only to who proves the device's key.
    assert.notEqual((await h.poll({ ...b, device: a.device })).why, "invite_cancelled");
    assert.deepEqual(await h.joins(), []);
    assert.equal(code(await h.ch.ask("admission.cancel", { invite: id })), "not_found");
  });

  // Fails if a commit made while the invitation was good still becomes a join after it is not.
  it("cancelled between commit and reveal: no join", async (t) => {
    const h = await hub(t);
    const id = await idOf(h);
    const c = await h.commit(id);
    result(await h.ch.ask("admission.cancel", { invite: id }));
    assert.equal((await h.reveal(c)).json["error"], "invalid_grant");
    assert.deepEqual(await h.joins(), []);
  });

  // Fails if one whose invitation runs out between the two goes on, as a join of the usual kind.
  it("the invitation's time over between commit and reveal: no join", async (t) => {
    const h = await hub(t);
    const id = await idOf(h);
    h.later(ADMISSION_MS - 20_000);
    const c = await h.commit(id);
    assert.equal(c.status, 200, JSON.stringify(c.json));
    h.later(30_000);
    assert.equal((await h.reveal(c)).json["error"], "invalid_grant");
    assert.deepEqual(await h.joins(), []);
  });

  // Fails if one address takes more than a place, an invitation has more than three, whoever is
  // turned away goes untold or is told of twice, or the same computer cannot ask again.
  it("one place for an address, three for an invitation; the same computer anew", async (t) => {
    const h = await hub(t);
    const id = await idOf(h);
    const first = await h.asked(id, "127.0.0.1");
    const full = await h.commit(id);
    assert.deepEqual([full.status, full.json["batolin_error"]], [429, "limit_reached"]);
    const again = await h.asked(id, "192.0.2.1", first.device);
    assert.equal((await h.poll(first)).error, "access_denied");
    assert.equal((await h.poll(again)).error, "authorization_pending");
    fill(h, id, 2);
    assert.equal((await h.commit(id)).status, 429);
    assert.equal(h.told("joseph", "admission.crowded").length, 1);
    assert.equal(h.told("joseph", "admission.asked").length, 1);
  });

  // Fails if these take the places of joins of the usual kind or theirs take these', or all of
  // them together have no limit.
  it("places of their own, and a limit over all of them", async (t) => {
    const h = await hub(t);
    const [id, other] = [await idOf(h), await idOf(h, { name: "cora" })];
    fill(h, other, ADMISSION_JOINS_MAX - 1);
    const usual = async () => {
      const device = await FakeDevice.create(h.now);
      const form = {
        ...{ device_jwk: JSON.stringify(device.jwk), device_name: "own" },
        confirm_jwk: JSON.stringify(confirmJwk()),
        commit: createHash("sha256").update("x").digest().toString("base64url"),
      };
      return (await h.r.post("/lan/join/commit", form, device)).status;
    };
    assert.deepEqual([await usual(), await usual()], [200, 200]);
    assert.equal(await usual(), 429, "their own two for an address");
    assert.equal((await h.commit(id)).status, 200, "one place left");
    h.db.prepare("UPDATE lan_joins SET source = '192.0.2.9' WHERE admission = ?").run(id);
    assert.equal((await h.commit(id)).status, 429, "all of them together");
  });
});
