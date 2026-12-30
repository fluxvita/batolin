import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keepName } from "../../src/hub/lan/removal.ts";
import { DESK, type Row, waiting } from "./admission-rig.ts";
import { code, result } from "./lan-rig.ts";

// Letting somebody in who asked with an invitation (5.11 "一段话加入", decision 0063): claimed and
// confirmed by the administrator, done all of it or none, and waiting still when it was not.

const NOTHING = {
  ...{ accounts: 0, devices: 0, collaborators: 0, invites: 0, open: 0, admitted: 0 },
};

describe("letting in who asked with an invitation (5.11, 0063)", () => {
  // Fails if what the administrator signs lacks what they compare, or being let in is not all of
  // it: the account, the device on the line, the one name opened both ways, told to its device.
  it("the account, its computer on the line, and the one name opened", async (t) => {
    const h = await waiting(t);
    const claimed = await h.claim();
    const p = await h.show(claimed);
    assert.deepEqual(
      { ...p, rules_version: "", created: "" },
      {
        ...{ join: h.indexes[0], invite: h.id, name: "bob", line: "team", prefix: "bob-" },
        ...{ open: DESK, rules_version: "", created: "", device_name: "laptop" },
        ...{ device: h.a.device.id, check_code: h.a.revealed["check_code"], source: "192.0.2.1" },
        ...{ asked: { device_name: "box", by_session: false, seat: null }, others: [] },
      },
    );
    assert.deepEqual(h.made(), NOTHING, "claiming lets nobody in");
    assert.equal((await h.confirm(claimed))["state"], "confirmed");
    assert.deepEqual(h.made(), {
      ...{ accounts: 1, devices: 1, collaborators: 1, invites: 1, open: 2, admitted: 1 },
    });
    const theirs = { user: "lan:bob", match: ["bob-desk"] };
    const ours = { match: ["main-desk"] };
    assert.deepEqual(h.rules().open, [
      { from: ours, to: theirs, deliver: "turn" },
      { from: theirs, to: ours, deliver: "turn" },
    ]);
    assert.deepEqual(await h.joins(), []);
    assert.deepEqual(await h.list(), []);
    const got = await h.token(h.a);
    assert.equal(got["account"], "lan:bob");
    assert.deepEqual(got["admitted"], {
      ...{ name: "bob", line: "team", prefix: "bob-", open: DESK, devices: 1 },
    });
    const bob = await h.r.connect({ device: h.a.device, key: null });
    const seat = { line: "team", kind: "seat", name: "bob-desk" };
    result(await bob.ask("name.register", seat));
    const outside = { ...seat, name: "main-qa" };
    assert.equal((await bob.ask("name.register", outside))["ok"], false, "within the prefix only");
    assert.equal(h.told("joseph", "invite.accepted").length, 1);
    const known = h.db.prepare("SELECT owner FROM lan_known_devices WHERE device = ?");
    assert.deepEqual(
      known.all(h.a.device.id).map((r) => ({ ...r })),
      [{ owner: h.user("joseph") }],
      "compared by this owner, for this owner",
    );
  });

  // Fails if anything in the way leaves a part of it done, ends the join, changes its check code,
  // or keeps it from being let in the next time.
  it("not done: nothing of it stays, the join waits, and the next time does it", async (t) => {
    const h = await waiting(t);
    const first = await h.claim();
    const rules = { ...h.rules(), $comment: "changed since" };
    result(
      await h.decide(
        h.admin,
        await h.ask(h.admin, "line.rules", {
          ...{ line: "team", base: h.base(), rules: JSON.stringify(rules) },
        }),
      ),
    );
    const failed = await h.confirm(first);
    assert.deepEqual([failed["state"], failed["reason"]], ["failed", "rules_changed"]);
    assert.deepEqual(h.made(), NOTHING);
    h.later(31_000);
    assert.equal((await h.poll(h.a)).error, "authorization_pending");
    const [row] = await h.joins();
    assert.equal(row?.["check_code"], h.a.revealed["check_code"]);
    const second = await h.claim();
    assert.notEqual(result(second)["proposal_id"], result(first)["proposal_id"]);
    assert.equal((await h.confirm(second))["state"], "confirmed");
    assert.equal((await h.token(h.a))["account"], "lan:bob");
  });

  // Fails if a failure late in it, once the account and all are there, leaves them.
  it("a prefix taken meanwhile: name_taken, and no account is left", async (t) => {
    const h = await waiting(t);
    const claimed = await h.claim();
    result(await h.ch.ask("name.register", { line: "team", kind: "seat", name: "bob-x" }));
    const failed = await h.confirm(claimed);
    assert.deepEqual([failed["state"], failed["reason"]], ["failed", "name_taken"]);
    assert.deepEqual(h.made(), NOTHING);
    assert.equal((await h.joins()).length, 1);
  });

  // Fails if a refusal, or a proposal left to run out, ends the join as it does for the usual kind.
  it("refused, or left: it waits, and can be claimed again", async (t) => {
    const h = await waiting(t);
    const id = result(await h.claim())["proposal_id"] as string;
    const refused = await h.r.decide(h.ch, h.admin.m as never, id, "reject");
    assert.equal(result(refused)["state"], "rejected");
    result(await h.claim());
    h.later(16 * 60_000);
    assert.equal((await h.poll(h.a)).error, "authorization_pending");
    assert.equal((await h.confirm(await h.claim()))["state"], "confirmed");
  });

  // Fails if two proposals of one join can both be confirmed: what was compared for the first is
  // not of the second.
  it("claimed again: the one before is void", async (t) => {
    const h = await waiting(t);
    const first = await h.claim();
    const second = await h.claim({ name: "robert" });
    assert.equal((await h.decide(h.admin, first))["ok"], false);
    assert.deepEqual(h.made(), NOTHING);
    assert.equal((await h.show(second))["name"], "robert");
    assert.equal((await h.confirm(second))["state"], "confirmed");
    assert.equal((await h.token(h.a))["account"], "lan:robert");
  });

  // Fails if the administrator cannot choose otherwise, or what they choose is not looked at.
  it("another name or opening chosen: looked at as at first", async (t) => {
    const h = await waiting(t);
    assert.equal(code(await h.claim({ name: "maria" })), "name_taken");
    const wide = { match: ["main-desk"], to: "bob-qa", wake: true };
    assert.equal(code(await h.claim({ open: wide })), "bad_request");
    const open = { match: [{ prefix: "qa-" }], to: "bob-desk", wake: false };
    const claimed = await h.claim({ open });
    assert.deepEqual((await h.show(claimed))["open"], open);
    assert.equal((await h.confirm(claimed))["state"], "confirmed");
    assert.deepEqual(h.rules().open?.[1], {
      from: { user: "lan:bob", match: ["bob-desk"] },
      ...{ to: { match: [{ prefix: "qa-" }] }, deliver: "passive" },
    });
  });

  // Fails if another who asked with it is let in too, is not told why, or is not on the page.
  it("several asking: each on the page, one let in, the others done", async (t) => {
    const h = await waiting(t, 3);
    const other = await h.claim({}, h.indexes[1]);
    const claimed = await h.claim();
    const { others } = (await h.show(claimed)) as { others: Row[] };
    assert.deepEqual(
      others.map((o) => [o["address"], o["check_code"]]),
      h.all.slice(1).map((a, i) => [`192.0.2.${i + 2}`, a.revealed["check_code"]]),
    );
    assert.equal((await h.confirm(claimed))["state"], "confirmed");
    h.later(31_000);
    for (const a of h.all.slice(1)) {
      assert.deepEqual(await h.poll(a), { error: "access_denied", why: "another_admitted" });
    }
    const { proposal_id } = result(other);
    const voided = result(await h.ch.ask("proposal.show", { proposal_id }));
    assert.deepEqual([voided["state"], voided["reason"]], ["cancelled", "superseded"]);
    assert.equal((await h.decide(h.admin, other))["ok"], false);
    assert.equal(h.made().accounts, 1);
  });

  // Fails if somebody cleared, or whose invitation was cancelled, comes in by a proposal made
  // before.
  it("cleared or cancelled after it was claimed: not let in", async (t) => {
    for (const end of ["join.reject", "admission.cancel"]) {
      const h = await waiting(t);
      const claimed = await h.claim();
      result(await h.ch.ask(end, { index: h.indexes[0], invite: h.id }));
      const done = await h.decide(h.admin, claimed);
      const state = done["ok"] === true ? result(done)["state"] : code(done);
      assert.notEqual(state, "confirmed", end);
      assert.deepEqual(h.made(), NOTHING, end);
    }
  });

  // Fails if carrying it out takes what was signed at its word: whatever a proposal that is pending
  // says, the join, the name and what is opened are looked at once more.
  it("looked at again as it is carried out", async (t) => {
    const content = "SET content = json_set(content, '$.params.open.to', 'bob-qa')";
    const cases: [string, string, (h: Awaited<ReturnType<typeof waiting>>) => void][] = [
      ["the name kept since", "name_taken", (h) => keepName(h.db, "bob", h.now())],
      [
        "opened to another name",
        "not_allowed",
        (h) => h.db.prepare(`UPDATE proposals ${content} WHERE state = 'pending'`).run(),
      ],
      [
        "the join over",
        "invite_invalid",
        (h) => h.db.prepare("UPDATE lan_joins SET voided = 1").run(),
      ],
      [
        "another proposal made of it since",
        "invite_invalid",
        (h) => h.db.prepare("UPDATE device_authorizations SET proposal_id = 'another'").run(),
      ],
    ];
    for (const [what, reason, change] of cases) {
      const h = await waiting(t);
      const claimed = await h.claim();
      change(h);
      const done = await h.confirm(claimed);
      assert.deepEqual([done["state"], done["reason"]], ["failed", reason], what);
      assert.deepEqual(h.made(), NOTHING, what);
    }
  });

  // Fails if a device submits one of its own making.
  it("never submitted by a device", async (t) => {
    const h = await waiting(t);
    const params = await h.show(await h.claim());
    assert.equal(code(await h.ask(h.admin, "user.admit", params)), "not_allowed");
  });

  // Fails if an answer lost cannot be asked for again, the token before it is good still, or it is
  // given to a computer that has connected.
  it("the token fetched again until the computer has connected", async (t) => {
    const h = await waiting(t);
    await h.confirm(await h.claim());
    const first = (await h.token(h.a))["access_token"] as string;
    const second = await h.token(h.a);
    assert.equal(typeof second["access_token"], "string");
    assert.notEqual(second["access_token"], first);
    assert.equal((second["admitted"] as Row)["devices"], 1);
    const { n } = h.db
      .prepare("SELECT count(*) AS n FROM access_tokens WHERE device = ?")
      .get(h.a.device.id) as { n: number };
    assert.equal(n, 1);
    await h.r.connect({ device: h.a.device, key: null });
    assert.equal((await h.token(h.a))["error"], "invalid_grant");
  });

  // Fails if a computer let in and then kept out, before it ever connected, still gets a token with
  // the device code it has: taken in by the answer it may ask for again.
  it("revoked, or its account removed, before it connected: no other token", async (t) => {
    const ends = {
      revoked: async (h: Awaited<ReturnType<typeof waiting>>) => {
        h.db
          .prepare("UPDATE devices SET revoked_at = ? WHERE id = ?")
          .run(new Date().toISOString(), h.a.device.id);
      },
      "account removed": async (h: Awaited<ReturnType<typeof waiting>>) => {
        await h.done(h.admin, "user.remove", { name: "bob" });
      },
    };
    for (const [what, end] of Object.entries(ends)) {
      const h = await waiting(t);
      await h.confirm(await h.claim());
      // Before the clock is moved, which a proposal made here does not follow.
      await end(h);
      const got = await h.token(h.a);
      assert.deepEqual([got["error"], got["access_token"]], ["access_denied", undefined], what);
      assert.equal(got["batolin_error"], "revoked", what);
    }
    const h = await waiting(t);
    await h.confirm(await h.claim());
    assert.equal(typeof (await h.token(h.a))["access_token"], "string", "had one already");
    await ends.revoked(h);
    assert.equal((await h.token(h.a))["error"], "access_denied");
  });
});
