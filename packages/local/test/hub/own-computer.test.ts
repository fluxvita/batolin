import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { LAN_CHAIN } from "../../src/hub/lan/accounts.ts";
import { ADMISSIONS_PER_LINE, admitCheckCode } from "../../src/protocol/admission.ts";
import { LATEST, released, withoutTag } from "../e2e/release.ts";
import { removeTree } from "../helpers.ts";
import { DESK, DEVICE_CODE, type H, hub, type Row } from "./admission-rig.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { code, result } from "./lan-rig.ts";

// An invitation for another computer of the administrator's own (5.11 "自己的另一台电脑", 0069), and
// that computer let in: with a real hub.

const BECAUSE = [
  { kind: "seat", name: "helper" },
  { kind: "person", name: "lan:joseph" },
];
const ask = (h: H, over: object = {}) =>
  h.ch.ask("admission.create", { kind: "own", line: "team", ...over });
const bySeat = { by_session: true, seat: "main-desk" };

async function asking(t: TestContext, n = 1, over: object = {}) {
  const h = await hub(t);
  const invite = result(await ask(h, over))["id"] as string;
  const all: Awaited<ReturnType<H["asked"]>>[] = [];
  for (let i = 0; i < n; i++) all.push(await h.asked(invite, `192.0.2.${i + 1}`));
  const indexes = (await h.joins()).map((j) => j["index"] as number);
  const claim = (given: object = {}, index = indexes[0]) =>
    h.ch.ask("join.claim", { index, ...given });
  const content = async (claimed: Row) =>
    result(await h.ch.ask("proposal.show", { proposal_id: result(claimed)["proposal_id"] }))[
      "content"
    ] as { kind: string; params: Row };
  const token = async (a = all[0] as (typeof all)[0]) => {
    h.later(31_000);
    const form = { grant_type: DEVICE_CODE, client_id: "batolin", device_code: a.deviceCode };
    return (await h.r.post("/oauth/token", form, a.device)).json;
  };
  const device = (a = all[0] as (typeof all)[0]) =>
    h.db.prepare("SELECT user, name FROM devices WHERE id = ?").get(a.device.id) as Row | undefined;
  return {
    ...h,
    invite,
    all,
    a: all[0] as (typeof all)[0],
    indexes,
    claim,
    content,
    token,
    device,
  };
}

describe("asked for", () => {
  // Fails if it is good for longer than an hour, says less or more than that computer needs, is
  // to be had by another member or for a line that is not theirs, or has anything of an account in it.
  it("the administrator's, for a line of theirs, for an hour", async (t) => {
    const h = await hub(t);
    const made = result(await ask(h));
    assert.deepEqual(Object.keys(made).sort(), [
      "expires",
      "fingerprint",
      "from",
      "id",
      "kind",
      "line",
    ]);
    assert.deepEqual([made["kind"], made["from"], made["line"]], ["own", "joseph", "team"]);
    const left = (made["expires"] as number) - h.now();
    assert.ok(left > 3590_000 && left <= 3600_000, String(left));
    const [listed] = await h.list();
    assert.deepEqual(
      [listed?.["kind"], listed?.["name"], listed?.["seat"]],
      ["own", "joseph", null],
    );
    assert.equal(
      code(
        await (await h.r.connect(h.r.members.other)).ask("admission.create", {
          kind: "own",
          line: "team",
        }),
      ),
      "not_allowed",
    );
    for (const [over, why] of [
      [{ line: "nowhere" }, "not_allowed"],
      [{ kind: "person" }, "bad_request"],
      [{ name: "bob" }, "bad_request"],
      [{ prefix: "x-" }, "bad_request"],
      [{ because: BECAUSE }, "bad_request"],
      [{ by_session: true }, "bad_request"],
      [{ ...bySeat, because: [{ kind: "seat", name: "a b" }] }, "bad_request"],
      [{ ...bySeat, because: Array(6).fill(BECAUSE[0]) }, "bad_request"],
    ] as const) {
      assert.equal(code(await ask(h, over)), why, JSON.stringify(over));
    }
  });

  // Fails if there are two at a time; if a session takes one away that a computer asks with, whose
  // code is on its screen; or if it stands in the way of somebody else's invitation, or that of it.
  it("one at a time; a session leaves one alone that is asked with", async (t) => {
    const h = await hub(t);
    const first = result(await ask(h, bySeat))["id"] as string;
    const second = result(await ask(h, bySeat))["id"] as string;
    const good = async () =>
      (await h.list()).filter((a) => a["kind"] === "own").map((a) => a["id"]);
    assert.deepEqual(await good(), [second]);
    assert.notEqual((await h.commit(first)).status, 200);
    result(await h.create());
    assert.equal((await h.list()).length, 2);
    await h.asked(second, "192.0.2.1");
    assert.equal(code(await ask(h, bySeat)), "not_allowed");
    assert.deepEqual(await good(), [second]);
    const third = result(await ask(h))["id"];
    assert.deepEqual(await good(), [third], "a person's to do");
    // Nor does it take one of the ten places a line has for others: bob's is the first.
    for (let i = 1; i < ADMISSIONS_PER_LINE; i++) result(await h.create({ name: `n${i}x` }));
    assert.equal(code(await h.create({ name: "one-more" })), "limit_reached");
  });
});

describe("let in", () => {
  // Fails if it becomes anything but the administrator's own computer on that line: an account
  // made, something opened, no one told; if what is signed leaves out who asked and because of whom;
  // or if the invitation is good afterwards.
  it("theirs, on the line; who asked for it is in what is signed", async (t) => {
    const h = await asking(t, 1, { ...bySeat, because: BECAUSE });
    const [waits] = await h.joins();
    assert.deepEqual(waits?.["admission"], {
      id: h.invite,
      kind: "own",
      name: "joseph",
      line: "team",
    });
    const before = JSON.stringify(h.rules());
    const claimed = await h.claim();
    const { kind, params } = await h.content(claimed);
    assert.equal(kind, "device.admit");
    const { at, ...asked } = params["asked"] as Row;
    assert.ok(Math.abs((at as number) * 1000 - h.now()) < 60_000);
    assert.deepEqual(asked, { device_name: "box", ...bySeat, because: BECAUSE });
    assert.equal(params["check_code"], h.a.revealed["check_code"]);
    assert.equal(h.device(), undefined, "not before it is confirmed");
    assert.equal(result(await h.decide(h.admin, claimed))["state"], "confirmed");
    const joseph = h.db
      .prepare("SELECT user_id FROM lan_accounts WHERE name = 'joseph'")
      .get() as Row;
    assert.deepEqual({ ...h.device() }, { user: joseph["user_id"], name: "laptop" });
    const lines = h.db.prepare("SELECT line FROM device_lines WHERE device = ?").all(h.a.device.id);
    assert.deepEqual(
      lines.map((l) => (l as Row)["line"]),
      ["team"],
    );
    assert.equal(JSON.stringify(h.rules()), before);
    assert.equal(
      h.db.prepare("SELECT 1 FROM lan_admitted WHERE device = ?").get(h.a.device.id),
      undefined,
    );
    const token = await h.token();
    assert.equal(token["account"], "lan:joseph");
    assert.deepEqual(token["admitted"], { kind: "own", name: "joseph", line: "team" });
    assert.notEqual((await h.commit(h.invite)).status, 200, "used");
  });

  // Fails if the kind is anybody's to choose but who made the invitation's: one for a computer of
  // one's own makes somebody an account, or one for somebody makes their computer one's own; or if
  // the code of the one could be taken for the other's.
  it("never the other kind", async (t) => {
    const h = await asking(t);
    for (const given of [
      { name: "bob" },
      { open: { match: ["main-desk"], to: "bob-desk", wake: true } },
    ]) {
      assert.equal(code(await h.claim(given)), "bad_request");
    }
    const both = {
      ...{ device: h.a.device.id, invite: h.invite, certificate: h.r.fingerprint },
      ...{ nD: h.a.nD, nH: h.a.json["n_h"] as string },
    };
    assert.equal(h.a.revealed["check_code"], admitCheckCode(both, "own"));
    assert.notEqual(admitCheckCode(both, "own"), admitCheckCode(both, "person"));
    // What is carried out is looked at again: the invitation is another kind's by then.
    const claimed = await h.claim();
    h.db
      .prepare("UPDATE lan_admissions SET name = 'bob', open = 'null' WHERE id = ?")
      .run(h.invite);
    assert.equal(result(await h.decide(h.admin, claimed))["reason"], "invite_invalid");
    assert.equal(h.device(), undefined);

    const bob = result(await h.create())["id"] as string;
    await h.asked(bob, "192.0.2.9");
    const index = (await h.joins()).at(-1)?.["index"] as number;
    const made = await h.claim({}, index);
    assert.equal((await h.content(made)).kind, "user.admit");
    h.db.prepare("UPDATE lan_admissions SET name = ':own', open = '{}' WHERE id = ?").run(bob);
    assert.equal(result(await h.decide(h.admin, made))["reason"], "invite_invalid");
  });

  // Fails if it can be submitted by a device, or claimed, listed or cleared by another member.
  it("the administrator's alone", async (t) => {
    const h = await asking(t);
    const { params } = await h.content(await h.claim());
    assert.equal(code(await h.ask(h.admin, "device.admit", params)), "not_allowed");
    const maria = await h.r.connect(h.r.members.other);
    assert.deepEqual(await h.joins(maria), []);
    for (const op of ["join.claim", "join.reject"]) {
      assert.equal(code(await maria.ask(op, { index: h.indexes[0] })), "not_found", op);
    }
    assert.equal(h.device(), undefined);
  });
});

describe("with no confirm key", () => {
  // Fails if that computer confirms anything, or can bring a key of its own as somebody new may: it
  // would let others in, and whoever was let in by mistake with it.
  it("it confirms nothing, and brings no first key", async (t) => {
    const h = await asking(t);
    result(await h.decide(h.admin, await h.claim()));
    await h.token();
    const ch = await h.r.connect({ device: h.a.device, key: null } as never);
    const first = await ch.ask("confirm_key.first", { confirm_jwk: confirmJwk() });
    assert.equal(code(first), "not_allowed");
    const made = result(
      await h.r.submit(ch, { device: h.a.device, key: null } as never, "user.add", { name: "eve" }),
    );
    const { nonce } = result(
      await ch.ask("proposal.challenge", { proposal_id: made["proposal_id"] }),
    );
    const signature = Buffer.alloc(64).toString("base64url");
    for (const op of ["proposal.confirm", "proposal.reject"]) {
      const r = await ch.ask(op, { proposal_id: made["proposal_id"], nonce, signature });
      assert.equal(code(r), "not_allowed", op);
    }
  });
});

describe("turned away", () => {
  // Fails if whoever has the text may ask again and again, one code in three being right; if the
  // first mistake ends it already; or if somebody else's invitation ends so.
  it("a second time ends the invitation", async (t) => {
    const h = await asking(t);
    result(await h.ch.ask("join.reject", { index: h.indexes[0] }));
    assert.deepEqual(await h.poll(h.a), { error: "access_denied", why: "not_them" });
    const again = await h.asked(h.invite, "192.0.2.5");
    result(await h.ch.ask("join.reject", { index: (await h.joins())[0]?.["index"] }));
    assert.deepEqual(await h.poll(again), { error: "access_denied", why: "not_them" });
    assert.notEqual((await h.commit(h.invite)).status, 200, "over");
    assert.deepEqual(await h.list(), []);

    const bob = result(await h.create())["id"] as string;
    for (const from of ["192.0.2.6", "192.0.2.7", "192.0.2.8"]) {
      await h.asked(bob, from);
      result(await h.ch.ask("join.reject", { index: (await h.joins())[0]?.["index"] }));
    }
    assert.equal((await h.list()).length, 1);
  });

  // Fails if a join can be turned away and not counted: whoever asks has one more try.
  it("counted as it is turned away, or neither", async (t) => {
    const h = await asking(t);
    h.db.exec(`CREATE TRIGGER no BEFORE UPDATE OF open ON lan_admissions
      BEGIN SELECT RAISE(ABORT, 'no room'); END`);
    await h.ch.ask("join.reject", { index: h.indexes[0] });
    assert.equal((await h.joins()).length, 1, "it waits still");
    h.db.exec("DROP TRIGGER no");
    result(await h.ch.ask("join.reject", { index: h.indexes[0] }));
    assert.equal((await h.joins()).length, 0);
  });

  // Fails if asking alone uses it up: anybody on the network could take it away from its computer.
  it("asking does not use it: another is let in, those waiting are done", async (t) => {
    const h = await asking(t, 2);
    const claimed = await h.claim({}, h.indexes[1]);
    assert.equal(((await h.content(claimed)).params["others"] as Row[]).length, 1);
    result(await h.decide(h.admin, claimed));
    assert.equal(h.device(), undefined);
    assert.ok(h.device(h.all[1]));
    assert.deepEqual(await h.poll(h.a), { error: "access_denied", why: "another_admitted" });
  });
});

describe("read by the release before", () => {
  // Fails if that one, gone back to within the hour, lets that computer in as somebody, whatever
  // name and opening are given; or if its storage is another's than that release knows.
  it("nobody is let in with it", { skip: withoutTag(LATEST) }, async (t) => {
    const h = await asking(t);
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bl-then-")));
    t.after(() => removeTree(root));
    const src = released(root, LATEST);
    await import(`${src}hub/lan/start.ts`);
    const { LAN_CHAIN: then } = await import(`${src}hub/lan/accounts.ts`);
    assert.equal(LAN_CHAIN.steps.length, then.steps.length);
    const { admitAsked } = await import(`${src}hub/lan/admitting.ts`);
    const [join_] = await h.joins();
    const row = h.db
      .prepare("SELECT * FROM lan_joins WHERE id = ?")
      .get(join_?.["index"] as number);
    const user = (h.db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as Row)[
      "value"
    ];
    const waits = { ...row, index: join_?.["index"] };
    for (const given of [{}, { name: "bob" }, { name: "bob", open: DESK }]) {
      assert.throws(() => admitAsked(h.db, user, waits, [], given, h.now()), {
        code: "bad_request",
      });
    }
  });
});
