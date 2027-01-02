// An account removed from a LAN hub (5.11 "删除账号", decision 0053): alice, whom joseph, the
// administrator, removes. She owns docs, where maria takes part, and notes, alone; she takes part in
// joseph's team and maria's ops.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { checkCode } from "../../src/hub/device/register.ts";
import { addLanDevice, addLanUser, lanUser } from "../../src/hub/lan/accounts.ts";
import { markKnown } from "../../src/hub/lan/openings.ts";
import { nameKept } from "../../src/hub/lan/removal.ts";
import { ABOUT_ACCOUNT, PROPOSAL_KINDS } from "../../src/hub/proposals/proposals.ts";
import { code, result } from "./lan-rig.ts";
import { type Hub, hub, RULES, WEEK_S } from "./people.ts";

/** Not on the hub's own computer, as the hub sees it. */
const AWAY = { peerAddress: "192.168.1.20" };
type Side = Awaited<ReturnType<Hub["device"]>>;

const invited = async (h: Hub, by: Side, to: Side, line: string, name: string) => {
  const params = { line, prefix: `${name}-`, bind: `lan:${name}`, expires_in: WEEK_S };
  await h.done(by, "invite.create", params);
  await h.done(to, "invite.accept", { line, join: true });
};

async function people(t: TestContext) {
  const h = await hub(t, AWAY);
  addLanUser(h.db, "alice");
  const alice = await h.device(h.user("alice"), "laptop");
  const maria = { m: h.r.members.other as never, ch: await h.r.connect(h.r.members.other) } as Side;
  await h.done(alice, "line.create", { name: "docs", rules: RULES });
  await h.done(alice, "line.create", { name: "notes", rules: RULES });
  await h.done(maria, "line.create", { name: "ops", rules: RULES });
  await invited(h, alice, maria, "docs", "maria");
  await invited(h, h.admin, alice, "team", "alice");
  await invited(h, maria, alice, "ops", "alice");
  const remove = () => h.ask(h.admin, "user.remove", { name: "alice" });
  const count = (table: string, where = "1") =>
    Number(
      (h.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get() as { n: number }).n,
    );
  return { ...h, alice, maria, remove, count };
}
/** What the connection was told, by name. */
const events = (s: Side) => s.ch.unasked.map((f) => f["event"] ?? f["type"]);

describe("user.remove (5.11)", () => {
  // Fails if the administrator does not see what goes with her; or any of it stays; or what is
  // another's goes beyond that.
  it("the page, then all of it at once", async (t) => {
    const h = await people(t);
    for (const name of ["alice-qa", "alice-dev"]) {
      result(await h.alice.ch.ask("name.register", { line: "ops", kind: "seat", name }));
    }
    result(await h.maria.ch.ask("name.register", { line: "docs", kind: "seat", name: "maria-x" }));
    const asked = await h.remove();
    const device = h.alice.m.device.id;
    assert.deepEqual(await h.content(h.admin, asked), {
      name: "alice",
      devices: [{ device, check_code: checkCode(device) }],
      owns: [
        { line: "docs", collaborators: [{ user: "lan:maria", name: "maria", devices: 1 }] },
        { line: "notes", collaborators: [] },
      ],
      takes_part: [
        { line: "ops", owner: "lan:maria" },
        { line: "team", owner: "lan:joseph" },
      ],
      name_kept: true,
    });
    const user = h.user("alice");
    const done = result(await h.decide(h.admin, asked));
    assert.deepEqual(done, {
      state: "confirmed",
      removed: { devices: 1, owned: ["docs", "notes"], left: ["ops", "team"] },
    });
    assert.equal(lanUser(h.db, "alice"), null);
    assert.equal(h.count("devices", `user = '${user}' AND revoked_at IS NULL`), 0);
    assert.equal(h.count("confirm_keys", `device = '${device}' AND revoked_at IS NULL`), 0);
    for (const table of ["collaborators", "user_notices", "user_ids", "lan_pair_codes"]) {
      assert.equal(h.count(table, `user_id = '${user}'`), 0, table);
    }
    assert.equal(h.count("lines", `owner = '${user}'`), 0);
    assert.equal(h.count("lines", "name IN ('team', 'ops')"), 2, "others' stay");
    assert.equal(h.count("names", "line = 'ops' AND name LIKE 'alice-%'"), 0);
    assert.equal(h.count("devices", `user = '${h.user("maria")}' AND revoked_at IS NULL`), 1);
    // Who is told, and of what.
    const gone = { event: "user.removed", account: "lan:alice" };
    const without = (n: Record<string, unknown> | undefined) => ({ ...n, at: undefined });
    assert.deepEqual(h.told("joseph", "user.removed").map(without), [
      { ...gone, lines: null, by: "box", at: undefined },
    ]);
    assert.deepEqual(h.told("maria", "user.removed").map(without), [
      { ...gone, lines: ["ops"], by: null, at: undefined },
    ]);
    const [removed, ...more] = h.told("maria", "line.removed");
    assert.deepEqual(
      [
        removed?.["line"],
        removed?.["because"],
        removed?.["account"],
        removed?.["owner"],
        more.length,
      ],
      ["docs", "user_removed", "lan:alice", false, 0],
    );
    assert.deepEqual(h.told("joseph", "line.removed"), []);
    // Once: not that she left ops and team too, as when a person is taken off a line alone (#984).
    // Of hers nothing is left to be told (user_notices, above).
    for (const who of ["joseph", "maria"]) {
      for (const event of ["collaborator.left", "collaborator.removed"]) {
        assert.deepEqual(h.told(who, event), [], `${who}: ${event}`);
      }
    }
  });

  // Fails if her computers are told that her lines were removed: they would clear their seats and
  // messages a week later. They are to see that they were revoked, and nothing before it.
  it("her computers are told of nothing but that they are revoked", async (t) => {
    const h = await people(t);
    const asked = await h.remove();
    // Not that it was asked for, either.
    assert.deepEqual(result(await h.alice.ch.ask("proposal.list")), []);
    const id = result(asked)["proposal_id"];
    assert.equal(code(await h.alice.ch.ask("proposal.show", { proposal_id: id })), "not_found");
    const before = h.alice.ch.unasked.length;
    result(await h.decide(h.admin, asked));
    await h.alice.ch.closed;
    const told = h.alice.ch.unasked.slice(before);
    const text = JSON.stringify(told);
    assert.doesNotMatch(text, /line\.removed|lines\.changed|proposals\.changed|user\.removed/);
    assert.match(text, /revoked/);
    // Another's computer on her line is told, as ever.
    for (let i = 0; i < 100 && !events(h.maria).includes("lines.changed"); i++) {
      await new Promise((x) => setTimeout(x, 10));
    }
    assert.ok(events(h.maria).includes("lines.changed"));
  });

  // Fails if she can keep herself from being removed: by a computer more, one less, an empty line.
  it("what she changes meanwhile goes along, and is said", async (t) => {
    const h = await people(t);
    const asked = await h.remove();
    addLanDevice(h.db, { id: "Z".repeat(43), user: h.user("alice"), name: "more" });
    await h.done(h.alice, "line.create", { name: "empty", rules: RULES });
    await h.done(h.alice, "line.remove", { line: "notes" });
    assert.deepEqual(result(await h.decide(h.admin, asked))["removed"], {
      devices: 2,
      owned: ["docs", "empty"],
      left: ["ops", "team"],
    });
  });

  // Fails if more of other people's goes than the page showed; or some of it is done all the same.
  it("more of another's: not done, and nothing is", async (t) => {
    const h = await people(t);
    const refused = async (change: () => Promise<unknown> | unknown) => {
      const asked = await h.remove();
      await change();
      const r = await h.decide(h.admin, asked);
      assert.match(JSON.stringify(r), /"failed".*"lines_changed"/);
      assert.notEqual(lanUser(h.db, "alice"), null);
      assert.equal(h.count("devices", `user = '${h.user("alice")}' AND revoked_at IS NOT NULL`), 0);
      assert.equal(h.count("lines", "name IN ('docs', 'notes')"), 2);
      assert.equal(h.count("collaborators", "line IN ('ops', 'team')"), 2);
    };
    // One more who takes part, in a line shown as empty.
    await refused(async () => {
      const prefix = { prefix: "maria-", bind: "lan:maria", expires_in: WEEK_S };
      await h.done(h.alice, "invite.create", { line: "notes", ...prefix });
      await h.done(h.maria, "invite.accept", { line: "notes", join: false });
    });
    // A computer more of somebody who was shown.
    await refused(() => {
      addLanDevice(h.db, { id: "Y".repeat(43), user: h.user("maria"), name: "second" });
      h.db
        .prepare("INSERT INTO device_lines (device, line) VALUES (?, 'docs')")
        .run("Y".repeat(43));
    });
    // Fewer than shown is less, not more.
    const asked = await h.remove();
    await h.done(h.maria, "collaborator.remove", { line: "docs", user: "lan:maria" });
    assert.equal(result(await h.decide(h.admin, asked))["state"], "confirmed");
  });

  it("who cannot be removed, and who may ask", async (t) => {
    const h = await people(t);
    const as = async (by: Side, name: unknown, more = {}) =>
      code(await h.ask(by, "user.remove", { name, ...more }));
    assert.equal(await as(h.admin, "joseph"), "not_allowed", "the administrator");
    assert.equal(await as(h.admin, "nobody"), "not_found");
    assert.equal(await as(h.admin, "A b"), "bad_request");
    assert.equal(await as(h.admin, "alice", { devices: [] }), "bad_request");
    assert.equal(await as(h.maria, "alice"), "not_allowed");
    assert.equal(await as(h.alice, "alice"), "not_allowed");
  });

  // Fails if the hub is left running on a computer whose person is no more on it.
  it("not while the hub runs on her computer", async (t) => {
    const h = await hub(t);
    addLanUser(h.db, "alice");
    const alice = await h.device(h.user("alice"), "laptop");
    const asked = await h.ask(h.admin, "user.remove", { name: "alice" });
    assert.equal(code(asked), "not_allowed");
    assert.match(JSON.stringify(asked), /runs on a computer of lan:alice: hand it over first/);
    alice.ch.close();
  });
});

describe("what waits about an account that is removed", () => {
  // Fails if a kind is added and nobody said whether it is about one account.
  it("every kind is told apart", () => {
    assert.deepEqual(Object.keys(ABOUT_ACCOUNT).sort(), [...PROPOSAL_KINDS].sort());
  });

  // Fails if one stays in somebody's list, to be confirmed for nothing; or others' goes with it.
  it("void: hers to confirm, and those that name her or her computer", async (t) => {
    const h = await people(t);
    const line = { line: "team", prefix: "alice-" };
    await h.done(h.admin, "collaborator.remove", { line: "team", user: "lan:alice" });
    const id = (r: Record<string, unknown>) => result(r)["proposal_id"] as string;
    const about = [
      id(await h.ask(h.alice, "line.create", { name: "later", rules: RULES })),
      id(await h.ask(h.admin, "invite.create", { ...line, bind: "lan:alice", expires_in: WEEK_S })),
      id(await h.ask(h.maria, "collaborator.remove", { line: "ops", user: "lan:alice" })),
      id(await h.ask(h.admin, "user.reset", { name: "alice" })),
      id(await h.ask(h.admin, "device.rejoin", { device: h.alice.m.device.id })),
      id(await h.remove()),
    ];
    const others = [
      id(await h.ask(h.admin, "user.reset", { name: "maria" })),
      id(await h.ask(h.maria, "line.create", { name: "marias", rules: RULES })),
    ];
    result(await h.decide(h.admin, await h.remove()));
    const states = (ids: string[]) =>
      ids.map((i) => {
        const r = h.db.prepare("SELECT kind, state, reason FROM proposals WHERE id = ?").get(i);
        return `${r?.["kind"]} ${r?.["state"]}`;
      });
    assert.deepEqual(
      states(about).filter((s) => !s.endsWith(" cancelled")),
      [],
    );
    assert.deepEqual(states(others), ["user.reset pending", "line.create pending"]);
  });

  // Fails if whoever is let in later finds something of hers waiting for them.
  it("an invitation, a pairing code, what waits to be opened: gone", async (t) => {
    const h = await hub(t, AWAY);
    const text = await h.added("alice");
    const alice = await (await h.pair(text, "laptop")).side();
    await h.done(h.admin, "invite.create", h.invite());
    result(await h.decide(h.admin, await h.ask(h.admin, "user.remove", { name: "alice" })));
    await alice.ch.closed;
    for (const table of ["lan_invite_opens", "lan_pair_codes"]) {
      assert.equal(
        Number((h.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n),
        0,
        table,
      );
    }
    assert.deepEqual(result(await h.admin.ch.ask("invite.list"))["sent"], []);
    const late = JSON.stringify((await h.pair(text, "again")).json);
    assert.match(late, /access_denied|invalid_grant/);
    assert.doesNotMatch(late, /access_token/);
  });
});

describe("what the hub knew of her computers", () => {
  // Fails if it is still said of a computer that somebody knew it, or that she knew another's: she is
  // no owner any more, and it is nobody's.
  it("whose they are, compared by her and of hers: forgotten", async (t) => {
    const h = await people(t);
    const joseph = h.user("joseph");
    const [mine, theirs] = [h.alice.m.device.id, h.maria.m.device.id];
    markKnown(h.db, joseph, [mine, theirs]);
    markKnown(h.db, h.user("alice"), [theirs]);
    result(await h.decide(h.admin, await h.remove()));
    const left = h.db
      .prepare("SELECT owner, device FROM lan_known_devices WHERE owner != ''")
      .all()
      .map((r) => [r["owner"], r["device"]]);
    assert.deepEqual(left, [[joseph, theirs]], "what is of others stays");
  });

  // Fails if a computer she claimed, not approved yet, waits on until its time is over.
  it("one that waits to be approved by her: refused at once, no other", async (t) => {
    const h = await people(t);
    const join = (n: string, user: string) => {
      h.db
        .prepare(
          `INSERT INTO device_authorizations (device_code_hash, user_code, device, device_name,
             source, created, expires, interval_s, user_id) VALUES (?, ?, ?, 'new', 's', 1, ?, 5, ?)`,
        )
        .run(`hash-${n}`, `CODE-${n}`, n.repeat(43), Date.now() + 300_000, user);
      h.db
        .prepare(
          `INSERT INTO lan_joins (join_id, device, confirm_jwk, confirm_key, device_name, source,
             commit_hash, n_h, created, expires, device_code_hash)
           VALUES (?, ?, '{}', 'k', 'new', 's', 'c', 'n', 1, ?, ?)`,
        )
        .run(`join-${n}`, n.repeat(43), Date.now() + 300_000, `hash-${n}`);
    };
    join("P", h.user("alice"));
    join("Q", h.user("maria"));
    result(await h.decide(h.admin, await h.remove()));
    assert.equal(h.count("lan_joins", "join_id = 'join-P' AND voided IS NOT NULL"), 1);
    assert.equal(h.count("lan_joins", "join_id = 'join-Q' AND voided IS NULL"), 1);
  });

  // Fails if the other stays, to be confirmed for an account that is gone.
  it("asked for twice: carried out once, the other void", async (t) => {
    const h = await people(t);
    const [first, second] = [await h.remove(), await h.remove()];
    result(await h.decide(h.admin, first));
    const id = result(second)["proposal_id"] as string;
    const r = h.db.prepare("SELECT state, reason FROM proposals WHERE id = ?").get(id);
    assert.deepEqual([r?.["state"], r?.["reason"]], ["cancelled", "superseded"]);
  });
});

describe("names that are not given again", () => {
  const again = async (h: Hub, name: string) => h.ask(h.admin, "user.add", { name });

  // Fails if a new account may take the name of one that computers which are off still let in.
  it("let into rules once, though they were written anew since; or owner of a line", async (t) => {
    const h = await hub(t, AWAY);
    addLanUser(h.db, "alice");
    const alice = await h.device(h.user("alice"), "laptop");
    assert.equal(nameKept(h.db, "alice"), false);
    await h.done(h.admin, "invite.create", h.invite());
    assert.equal(nameKept(h.db, "alice"), false, "not until it is in the rules");
    await h.done(alice, "invite.accept", { line: "team", join: true });
    assert.equal(nameKept(h.db, "alice"), true);
    await h.done(h.admin, "line.rules", { line: "team", base: h.base(), rules: RULES });
    result(await h.decide(h.admin, await h.ask(h.admin, "user.remove", { name: "alice" })));
    const refused = await again(h, "alice");
    assert.equal(code(refused), "not_allowed");
    assert.match(JSON.stringify(refused), /Choose another name/);
    addLanUser(h.db, "bob");
    await h.done(await h.device(h.user("bob"), "b"), "line.create", { name: "bobs", rules: RULES });
    assert.equal(nameKept(h.db, "bob"), true);
  });

  // Fails if what the command says to an owner whose person has no computer left does not lead to a
  // code (#1246): no code as the account is, none under its name once removed, one under another.
  it("no computer left: removed, and in again under another name", async (t) => {
    const h = await hub(t, AWAY);
    addLanUser(h.db, "alice");
    const alice = await h.device(h.user("alice"), "laptop");
    await h.done(h.admin, "invite.create", h.invite());
    await h.done(alice, "invite.accept", { line: "team", join: true });
    h.db
      .prepare("UPDATE devices SET last_seen = 1, revoked_at = 'x' WHERE id = ?")
      .run(alice.m.device.id);
    const none = (await again(h, "alice")) as { error?: Record<string, unknown> };
    assert.deepEqual(
      [code(none), none.error?.["in_use"], none.error?.["lines"]],
      ["not_allowed", 0, []],
    );
    assert.doesNotMatch(String(none.error?.["message"]), /deletes the lines/);
    result(await h.decide(h.admin, await h.ask(h.admin, "user.remove", { name: "alice" })));
    assert.equal(code(await again(h, "alice")), "not_allowed");
    const added = result(await h.decide(h.admin, await again(h, "alice-new")));
    assert.equal(typeof added["pair_code"], "string");
  });

  // Fails if it is not said which lines go with the account, before how to remove it; or if what is
  // said to keep them does not, or costs something else than it says.
  it("no computer left, and lines of its own: named; another name keeps them", async (t) => {
    const h = await hub(t, AWAY);
    addLanUser(h.db, "bob");
    const bob = await h.device(h.user("bob"), "b");
    await h.done(bob, "line.create", { name: "bobs", rules: RULES });
    h.db
      .prepare("UPDATE devices SET last_seen = 1, revoked_at = 'x' WHERE id = ?")
      .run(bob.m.device.id);
    for (const refused of [
      await again(h, "bob"),
      await h.ask(h.admin, "user.reset", { name: "bob" }),
    ] as { error?: Record<string, unknown> }[]) {
      assert.deepEqual([code(refused), refused.error?.["lines"]], ["not_allowed", ["bobs"]]);
      assert.match(
        String(refused.error?.["message"]),
        /deletes the lines it owns \(bobs\).*cannot be undone: batolin hub user remove bob/,
      );
    }
    result(await h.decide(h.admin, await again(h, "bob-new")));
    assert.notEqual(h.db.prepare("SELECT 1 FROM lines WHERE name = 'bobs'").get(), undefined);
    // What it costs, as said: nobody is left who can let anyone into it, the new account neither.
    const anew = await h.device(h.user("bob-new"), "b2");
    const into = h.invite({ line: "bobs", bind: "lan:bob-new", prefix: "bob-" });
    for (const m of [h.admin, anew])
      assert.equal(code(await h.ask(m, "invite.create", into)), "not_joined");
    const add = { device: anew.m.device.id, lines: ["bobs"], base: [] };
    const joined = (await h.ask(anew, "device.lines", add)) as { error?: Record<string, unknown> };
    assert.equal(code(joined), "not_allowed");
    assert.match(
      String(joined.error?.["message"]),
      /neither owns nor collaborates on the line bobs/,
    );
  });

  // Fails if whoever got hold of a pairing code spoils the name for the person it was meant for; or
  // the new one inherits a seat, or a message, of the one before.
  it("any other is, and gets nothing of the one before", async (t) => {
    const h = await hub(t, AWAY);
    // Invited first: whoever uses the code is on no page the owner confirmed, and nothing is opened.
    const text = await h.added("alice");
    await h.done(h.admin, "invite.create", h.invite());
    const thief = await (await h.pair(text, "laptop")).side();
    await h.done(thief, "invite.accept", { line: "team", join: true });
    result(await thief.ch.ask("name.register", { line: "team", kind: "seat", name: "alice-qa" }));
    const holder = () =>
      h.db.prepare("SELECT last AS holder FROM name_holders WHERE name = 'alice-qa'").get()?.[
        "holder"
      ];
    const was = holder();
    const asked = await h.ask(h.admin, "user.remove", { name: "alice" });
    assert.equal((await h.content(h.admin, asked))["name_kept"], false);
    result(await h.decide(h.admin, asked));
    const alice = await (await h.pair(await h.added("alice"), "hers")).side();
    assert.deepEqual(result(await alice.ch.ask("invite.list"))["received"], []);
    await h.done(h.admin, "invite.create", h.invite());
    await h.done(alice, "invite.accept", { line: "team", join: true });
    assert.equal(Number(h.db.prepare("SELECT count(*) AS n FROM names").get()?.["n"]), 0);
    result(await alice.ch.ask("name.register", { line: "team", kind: "seat", name: "alice-qa" }));
    assert.ok(Number(holder()) > Number(was), "a new holder, never the old one's messages");
  });

  // Fails if the page said that the name can be given again and it cannot any more.
  it("kept since it was asked for: not done", async (t) => {
    const h = await hub(t, AWAY);
    addLanUser(h.db, "alice");
    const alice = await h.device(h.user("alice"), "laptop");
    const asked = await h.ask(h.admin, "user.remove", { name: "alice" });
    await h.done(alice, "line.create", { name: "hers", rules: RULES });
    assert.match(JSON.stringify(await h.decide(h.admin, asked)), /"name_kept"/);
    // Once only: asked again, it is on the page.
    const next = await h.ask(h.admin, "user.remove", { name: "alice" });
    assert.equal((await h.content(h.admin, next))["name_kept"], true);
    assert.equal(result(await h.decide(h.admin, next))["state"], "confirmed");
  });
});
