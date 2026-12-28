// Collaborators (6.1, 6.2, 5.10, decision 0019), the control plane's side: inviting (a link
// shown once, kept by its hash, bound or not), the invitation's pages, accepting, prefixes not
// overlapping, whose names a device may register, a collaborator's devices taking part, and the
// rules checks that depend on the collaborator list.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { test } from "node:test";
import { partiesOf } from "@fluxvita/batolin/src/hub/control/collaborators.ts";
import { ControlPlane, inviteCodeHash } from "@fluxvita/batolin/src/hub/control/plane.ts";
import { byPrefix } from "@fluxvita/batolin-protocol/rules.ts";
import { CloudStartError, startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { openStores } from "../src/storage.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import { confirm, get, ORIGIN, refusal, rig } from "./proposal-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

/** alice owns line team (rules `rules`) with her laptop on it; bob and carol have a device each. */
async function team(t: Parameters<typeof rig>[0], rules: object = { version: 3 }) {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const carol = await r.user("carol");
  const laptop = await r.device(alice.id, "laptop");
  const bobs = await r.device(bob.id, "bobs");
  const carols = await r.device(carol.id, "carols");
  r.cloud.control.createLine(alice.id, { name: "team", rules: JSON.stringify(rules) });
  r.cloud.control.setDeviceLines(laptop.id, ["team"]);
  return { r, alice, bob, carol, laptop, bobs, carols };
}

/** An invitation alice makes from her laptop and confirms: its link's code. */
async function invite(
  s: Awaited<ReturnType<typeof team>>,
  prefix: string,
  bind: string | null = null,
): Promise<string> {
  const made = await s.r.submit(s.laptop, "invite.create", {
    line: "team",
    prefix,
    bind,
    expires_in: 3600,
  });
  const done = await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const url = done.body["invite_url"] as string;
  assert.ok(url.startsWith(`${ORIGIN}/invite/`), url);
  return url.slice(`${ORIGIN}/invite/`.length);
}

/** A user presses Accept on the invitation's page: where it leads. */
async function accept(r: Rig, code: string, session: string) {
  const res = await fetch(`http://127.0.0.1:${r.cloud.port}/invite/${code}/accept`, {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${session}`, origin: ORIGIN },
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), body: await res.text() };
}

/** bob accepts an invitation and confirms it. */
async function join(s: Awaited<ReturnType<typeof team>>, code: string, who = s.bob) {
  const a = await accept(s.r, code, who.session);
  assert.equal(a.status, 303, a.body);
  const id = (a.location as string).slice("/confirm/".length);
  return confirm(s.r.cloud, id, who.session, who.authenticator);
}

const collaborators = (r: Rig) =>
  (
    r.cloud.stores.control
      .prepare("SELECT user_id, prefix FROM collaborators WHERE line = 'team' ORDER BY added")
      .all() as { user_id: string; prefix: string }[]
  ).map((x) => ({ ...x }));

// Fails if the invitation's code is shown other than once on the result page, kept in the clear,
// or its page (opened as a chat preview would) changes anything; if the page leaks the code by a
// referrer; or if accepting does not make the user a collaborator with the prefix, the invitation
// used, the line's version on.
test("invite, open the link, accept: a collaborator", async (t) => {
  const s = await team(t);
  const code = await invite(s, "b-");
  const db = s.r.cloud.stores.control;
  const row = db.prepare("SELECT code_hash, state FROM invites").get() as {
    code_hash: string;
    state: string;
  };
  assert.deepEqual({ ...row }, { code_hash: inviteCodeHash(code), state: "open" });
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM proposals").all()).includes(code));
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM invites").all()).includes(code));
  const anonymous = await get(s.r.cloud, `/invite/${code}`, null);
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.get("location"), "/login?next=/invite");
  const shown = await get(s.r.cloud, `/invite/${code}`, s.bob.session);
  assert.equal(shown.status, 200);
  assert.equal(shown.headers.get("referrer-policy"), "no-referrer");
  assert.match(shown.body, /User alice.*corp:alice/s);
  assert.match(shown.body, /<code>b-<\/code>/);
  assert.equal(
    (db.prepare("SELECT state FROM invites").get() as { state: string }).state,
    "open",
    "opening the link uses nothing",
  );
  const version = s.r.cloud.control.snapshot("team")?.version as number;
  const done = await join(s, code);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(collaborators(s.r), [{ user_id: s.bob.id, prefix: "b-" }]);
  assert.equal((db.prepare("SELECT state FROM invites").get() as { state: string }).state, "used");
  assert.ok((s.r.cloud.control.snapshot("team")?.version as number) > version);
  // Used: the page says only that it is not valid.
  assert.match((await get(s.r.cloud, `/invite/${code}`, s.carol.session)).body, /not valid/);
});

// Fails if a wrong, used or revoked code is told apart from another; if an invitation bound to
// one account can be accepted by another (a boundary); or the owner or a collaborator gets an
// Accept button.
test("invalid codes all alike; a bound invitation only for its account", async (t) => {
  const s = await team(t);
  const wrong = await get(s.r.cloud, "/invite/AAAAAAAAAAAAAAAAAAAAAA", s.bob.session);
  const bound = await invite(s, "c-", "corp:carol");
  const byBob = await join(s, bound, s.bob);
  assert.equal(byBob.status, 409);
  assert.equal(byBob.body["reason"], "not_allowed");
  assert.deepEqual(collaborators(s.r), []);
  const byCarol = await join(s, bound, s.carol);
  assert.equal(byCarol.status, 200, JSON.stringify(byCarol.body));
  const used = await get(s.r.cloud, `/invite/${bound}`, s.bob.session);
  assert.equal(used.body, wrong.body, "used and wrong look the same");
  const own = await get(s.r.cloud, `/invite/${await invite(s, "d-")}`, s.alice.session);
  assert.match(own.body, /take part in this line already/);
  assert.doesNotMatch(own.body, /Accept/);
});

// Fails if a prefix overlapping a registered name, another collaborator's prefix, an open
// invitation's prefix or a name the owner's rules refer to can be invited (failed, name_taken);
// or a prefix that overlaps nothing cannot.
test("prefixes do not overlap", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  r.cloud.control.createLine(alice.id, {
    name: "team",
    rules: JSON.stringify({
      version: 3,
      seats: [{ match: ["orch"], publish: { deny: ["seat.ops"] } }],
    }),
  });
  r.cloud.control.setDeviceLines(laptop.id, ["team"]);
  r.cloud.control.nameRegister(
    { device: laptop.id, user: alice.id, rulesVersions: [1, 2, 3] },
    { line: "team", kind: "seat", name: "dev" },
  );
  const tryPrefix = async (prefix: string) => {
    const made = await r.submit(laptop, "invite.create", {
      line: "team",
      prefix,
      bind: null,
      expires_in: 3600,
    });
    const done = await confirm(r.cloud, made.proposal_id, alice.session, alice.authenticator);
    return done.status === 200 ? "ok" : (done.body["reason"] as string);
  };
  assert.equal(await tryPrefix("de"), "name_taken", "a registered name");
  assert.equal(await tryPrefix("or"), "name_taken", "a name the owner's seats entry matches");
  assert.equal(await tryPrefix("op"), "name_taken", "a seat named in the owner's subjects");
  assert.equal(await tryPrefix("x-"), "ok");
  assert.equal(await tryPrefix("x-1"), "name_taken", "an open invitation's prefix");
});

// Fails if, on a line with a collaborator, a device registers a name that is not its user's (the
// collaborator's outside their prefix, the owner's inside it), is told why (a collaborator must
// not learn the owner's names that way), or a collaborator's device cannot take part in the line
// and register within its prefix.
test("name.register: whose the name is first; a collaborator's device on the line", async (t) => {
  const s = await team(t);
  await join(s, await invite(s, "b-"));
  s.r.cloud.control.setDeviceLines(s.bobs.id, ["team"]);
  const as = (d: { id: string }, user: string) => ({
    device: d.id,
    user,
    rulesVersions: [1, 2, 3],
  });
  const reg = (d: { id: string }, user: string, name: string) =>
    refusal(
      Promise.resolve().then(() =>
        s.r.cloud.control.nameRegister(as(d, user), { line: "team", kind: "seat", name }),
      ),
    );
  assert.equal(
    s.r.cloud.control.nameRegister(as(s.bobs, s.bob.id), {
      line: "team",
      kind: "seat",
      name: "b-dev",
    }).holder,
    1,
  );
  assert.equal(await reg(s.bobs, s.bob.id, "orch"), "not_allowed");
  assert.equal(await reg(s.laptop, s.alice.id, "b-qa"), "not_allowed");
  assert.equal(await reg(s.laptop, s.alice.id, "b-dev"), "not_allowed", "before name_taken");
  try {
    s.r.cloud.control.nameRegister(as(s.bobs, s.bob.id), {
      line: "team",
      kind: "seat",
      name: "orch",
    });
  } catch (err) {
    assert.doesNotMatch((err as Error).message, /owner|prefix|rules/);
  }
  assert.equal(
    await refusal(
      Promise.resolve().then(() => s.r.cloud.control.setDeviceLines(s.carols.id, ["team"])),
    ),
    "not_allowed",
    "carol is neither owner nor collaborator",
  );
});

// Fails if rules naming a collaborator are refused when they are right, or taken when a grants or
// open user is not a collaborator, a collaborator's name in them is outside their prefix, or the
// owner's keys refer to a collaborator's name; or if a rules change proposed before someone
// accepts an invitation, and naming their names in the owner's keys, still goes through when
// confirmed after (failed, not_allowed).
test("rules that depend on the collaborator list", async (t) => {
  const s = await team(t);
  await join(s, await invite(s, "b-"));
  const rv = () =>
    (
      s.r.cloud.stores.control
        .prepare("SELECT rules_version FROM lines WHERE name = 'team'")
        .get() as {
        rules_version: string;
      }
    ).rules_version;
  const submit = (rules: object) =>
    refusal(
      s.r.submit(s.laptop, "line.rules", {
        line: "team",
        base: rv(),
        rules: JSON.stringify(rules),
      }),
    );
  assert.equal(await submit({ version: 3, grants: [{ user: "corp:carol" }] }), "bad_request");
  assert.equal(
    await submit({
      version: 3,
      open: [{ from: { match: ["orch"] }, to: { user: "corp:bob", match: ["x"] } }],
    }),
    "bad_request",
    "outside bob's prefix",
  );
  assert.equal(await submit({ version: 3, names: ["b-x"] }), "bad_request", "the owner's keys");
  const good = {
    version: 3,
    grants: [{ user: "corp:bob", publish: { allow: ["seat.*", "t.b.>"] } }],
    open: [{ from: { match: ["orch"] }, to: { user: "corp:bob", match: [{ prefix: "b-" }] } }],
  };
  const made = await s.r.submit(s.laptop, "line.rules", {
    line: "team",
    base: rv(),
    rules: JSON.stringify(good),
  });
  const ok = await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  // Proposed now, confirmed after carol joins with prefix c-: its names entry is hers then.
  const later = await s.r.submit(s.laptop, "line.rules", {
    line: "team",
    base: rv(),
    rules: JSON.stringify({ ...good, names: ["c-x"] }),
  });
  await join(s, await invite(s, "c-"), s.carol);
  const done = await confirm(s.r.cloud, later.proposal_id, s.alice.session, s.alice.authenticator);
  assert.equal(done.status, 409);
  assert.equal(done.body["reason"], "not_allowed");
});

// Fails if an invitation can be accepted while the line's owner is off the admission list (6.1:
// suspended is not removed; invite_invalid), or stays unusable once the owner is back on it.
test("a suspended owner's invitation is not accepted meanwhile", async (t) => {
  const s = await team(t);
  const code = await invite(s, "b-");
  s.r.admit([
    { provider: "corp", account: "bob" },
    { provider: "corp", account: "carol" },
  ]);
  const meanwhile = await join(s, code);
  assert.equal(meanwhile.status, 409, JSON.stringify(meanwhile.body));
  assert.equal(meanwhile.body["reason"], "invite_invalid");
  assert.deepEqual(collaborators(s.r), []);
  s.r.admit(undefined);
  const back = await join(s, code);
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.deepEqual(collaborators(s.r), [{ user_id: s.bob.id, prefix: "b-" }]);
});

// Fails if a line with collaborators gives a device its rules below version 3 (one reading only
// 1 and 2 would judge a collaborator's names by the owner's keys), or a line without them stops
// being given the version the device reads.
test("a line with collaborators: its rules at version 3 for every device", async (t) => {
  const s = await team(t, { version: 1, names: ["dev"] });
  const pull = (rulesVersions: number[]) =>
    (
      s.r.cloud.control.syncPull(
        { device: s.laptop.id, user: s.alice.id, rulesVersions },
        { lines: ["team"] },
      ).snapshots[0] as { rules: { version: number } }
    ).rules.version;
  assert.equal(pull([1, 2]), 1);
  await join(s, await invite(s, "b-"));
  assert.equal(pull([1, 2]), 3);
  assert.equal(pull([1]), 3);
});

// Fails if accepting does not check again, when confirmed, that the user is not a collaborator
// already (two invitations accepted one after the other: not_allowed), or that the prefix still
// overlaps nothing (a name the owner registered after the invitation: name_taken).
test("accepting checks again when confirmed", async (t) => {
  const s = await team(t);
  const first = await invite(s, "b-");
  const second = await invite(s, "c-");
  const pending = await accept(s.r, second, s.bob.session);
  assert.equal(pending.status, 303, pending.body);
  assert.equal((await join(s, first)).status, 200);
  const twice = await confirm(
    s.r.cloud,
    (pending.location as string).slice("/confirm/".length),
    s.bob.session,
    s.bob.authenticator,
  );
  assert.equal(twice.status, 409);
  assert.equal(twice.body["reason"], "not_allowed");
  assert.deepEqual(collaborators(s.r), [{ user_id: s.bob.id, prefix: "b-" }]);
  const third = await invite(s, "d-");
  s.r.cloud.control.nameRegister(
    { device: s.laptop.id, user: s.alice.id, rulesVersions: [1, 2, 3] },
    { line: "team", kind: "seat", name: "d-x" },
  );
  const taken = await join(s, third, s.carol);
  assert.equal(taken.status, 409);
  assert.equal(taken.body["reason"], "name_taken");
});

/** rules_version of team now. */
const rulesVersion = (r: Rig) =>
  (
    r.cloud.stores.control.prepare("SELECT rules_version FROM lines WHERE name = 'team'").get() as {
      rules_version: string;
    }
  ).rules_version;

/** alice's rules on team, with bob (prefix b-) joined and his device on the line with b-dev. */
async function withBob(t: Parameters<typeof rig>[0]) {
  const s = await team(t);
  await join(s, await invite(s, "b-"));
  s.r.cloud.control.setDeviceLines(s.bobs.id, ["team"]);
  s.r.cloud.control.nameRegister(
    { device: s.bobs.id, user: s.bob.id, rulesVersions: [1, 2, 3] },
    { line: "team", kind: "seat", name: "b-dev" },
  );
  const rules = {
    version: 3,
    grants: [{ user: "corp:bob", publish: { allow: ["seat.*", "t.b.>"] } }],
    open: [{ from: { match: ["orch"] }, to: { user: "corp:bob", match: [{ prefix: "b-" }] } }],
  };
  const made = await s.r.submit(s.laptop, "line.rules", {
    line: "team",
    base: rulesVersion(s.r),
    rules: JSON.stringify(rules),
  });
  const ok = await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  return s;
}

// Fails if a removal can be proposed by someone who is neither the owner nor the one leaving, or
// if that someone can tell a collaborator from a non-collaborator by the answer (both
// not_allowed); if the owner removing a non-collaborator is not told not_found; or if a device
// not on the line is not told not_joined first.
test("collaborator.remove: who may propose it, in that order", async (t) => {
  const s = await withBob(t);
  s.r.cloud.control.setDeviceLines(s.carols.id, []);
  const dave = await s.r.user("dave");
  const daves = await s.r.device(dave.id, "daves");
  await join(s, await invite(s, "d-"), dave);
  s.r.cloud.control.setDeviceLines(daves.id, ["team"]);
  const ask = (d: { id: string }, user: string) =>
    refusal(s.r.submit(d as never, "collaborator.remove", { line: "team", user }));
  assert.equal(await ask(daves, "corp:bob"), "not_allowed", "a collaborator, someone else");
  assert.equal(await ask(daves, "corp:carol"), "not_allowed", "a non-collaborator: the same");
  assert.equal(await ask(s.laptop, "corp:carol"), "not_found");
  assert.equal(await ask(s.carols, "corp:bob"), "not_joined");
  assert.equal(await ask(s.laptop, "carol"), "bad_request");
  const leaving = await s.r.submit(s.bobs, "collaborator.remove", {
    line: "team",
    user: "corp:bob",
  });
  assert.ok(leaving.proposal_id);
});

// Fails if removing a collaborator leaves them on the list, their devices on the line, their
// names registered, the rules' grants and open entries for them in place (rules_version kept),
// the line's version unmoved, or his seats' subscriptions; if the device names released are shown
// to the owner (6.2); or if what any device of theirs sent (one that left the line before too) and
// is still queued unpushed is kept, or what was pushed is dropped.
test("collaborator.remove: what it takes away", async (t) => {
  const s = await withBob(t);
  const relay = s.r.cloud.stores.relay;
  const item = relay.prepare(
    `INSERT INTO items (device, seq, kind, line, message_id, sender_device, accepted_at,
       expires_at, payload, pushed_version) VALUES (?, ?, 'deliver', 'team', ?, ?, 't', 't', '{"to":[]}', ?)`,
  );
  item.run(s.laptop.id, 9001, "UNPUSHED", s.bobs.id, null);
  item.run(s.laptop.id, 9002, "PUSHED", s.bobs.id, 1);
  item.run(s.laptop.id, 9003, "MINE", s.laptop.id, null);
  // Sent by a device of bob's that left the line before he is removed.
  const old = await s.r.device(s.bob.id, "bobs-old");
  item.run(s.laptop.id, 9004, "FROM-OLD", old.id, null);
  s.r.cloud.control.subAdd(
    { device: s.bobs.id, user: s.bob.id, rulesVersions: [1, 2, 3] },
    { line: "team", seat: "b-dev", subject: "seat.b-dev" },
  );
  const rv = rulesVersion(s.r);
  const version = s.r.cloud.control.snapshot("team")?.version as number;
  const made = await s.r.submit(s.laptop, "collaborator.remove", {
    line: "team",
    user: "corp:bob",
  });
  const content = JSON.parse(
    (
      s.r.cloud.stores.control
        .prepare("SELECT content FROM proposals WHERE id = ?")
        .get(made.proposal_id) as { content: string }
    ).content,
  ) as { params: Record<string, unknown> };
  assert.deepEqual(content.params, {
    line: "team",
    user: "corp:bob",
    name: "User bob",
    prefix: "b-",
    owner: "corp:alice",
    names_released: [{ name: "b-dev", kind: "seat", device_name: null }],
  });
  const done = await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const db = s.r.cloud.stores.control;
  assert.deepEqual(collaborators(s.r), []);
  assert.equal(db.prepare("SELECT 1 FROM device_lines WHERE device = ?").get(s.bobs.id), undefined);
  assert.equal(db.prepare("SELECT 1 FROM names WHERE name = 'b-dev'").get(), undefined);
  assert.equal(
    db.prepare("SELECT 1 FROM subscriptions WHERE seat = 'b-dev'").get(),
    undefined,
    "his seats' subscriptions gone with them",
  );
  const rules = JSON.parse(
    (db.prepare("SELECT text FROM line_rules WHERE line = 'team'").get() as { text: string }).text,
  );
  assert.deepEqual(rules, { version: 3, grants: [], open: [] });
  assert.notEqual(rulesVersion(s.r), rv);
  assert.ok((s.r.cloud.control.snapshot("team")?.version as number) > version);
  const left = (
    relay.prepare("SELECT message_id FROM items ORDER BY seq").all() as {
      message_id: string;
    }[]
  ).map((i) => i.message_id);
  assert.deepEqual(left, ["PUSHED", "MINE"]);
});

// Fails if leaving (the collaborator confirms their own removal) does not work, or the device
// names released are hidden from the one whose devices they are.
test("collaborator.remove: leaving", async (t) => {
  const s = await withBob(t);
  const made = await s.r.submit(s.bobs, "collaborator.remove", { line: "team", user: "corp:bob" });
  const page = await get(s.r.cloud, `/confirm/${made.proposal_id}`, s.bob.session);
  assert.match(page.body, /b-dev<\/code> of “bobs”/);
  const done = await confirm(s.r.cloud, made.proposal_id, s.bob.session, s.bob.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(collaborators(s.r), []);
});

// Fails if a removal whose rewritten rules do not pass the checks changes anything (it fails
// with internal), or does not say so loudly in the log.
test("collaborator.remove: rewritten rules that do not pass change nothing", async (t) => {
  const s = await withBob(t);
  const db = s.r.cloud.stores.control;
  // What should never be: rules that no longer pass 4.15, here with a key it does not have.
  const broken = JSON.stringify({
    version: 3,
    nonsense: true,
    grants: [{ user: "corp:bob" }],
  });
  db.prepare("UPDATE line_rules SET text = ? WHERE line = 'team'").run(broken);
  const rv = rulesVersion(s.r);
  const made = await s.r.submit(s.laptop, "collaborator.remove", {
    line: "team",
    user: "corp:bob",
  });
  const done = await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator);
  assert.equal(done.status, 409);
  assert.equal(done.body["reason"], "internal");
  assert.deepEqual(collaborators(s.r), [{ user_id: s.bob.id, prefix: "b-" }]);
  assert.ok(db.prepare("SELECT 1 FROM device_lines WHERE device = ?").get(s.bobs.id));
  assert.equal(
    (db.prepare("SELECT text FROM line_rules WHERE line = 'team'").get() as { text: string }).text,
    broken,
  );
  assert.equal(rulesVersion(s.r), rv);
  assert.ok(s.r.logs.some((l) => l.includes("INTERNAL") && l.includes("corp:bob")));
});

// Fails if a grant changed is not listed as one that may give more, or an opening only taken back
// is, and not with the other changes (5.10, #987); each with the users it is about: the owner's side as such, a collaborator by name and identifier,
// the name as it was when proposed (users_shown), not looked up when the page is drawn; or if a
// device may give users_shown itself.
test("line.rules page: grants and open changes, with whom", async (t) => {
  const s = await withBob(t);
  assert.equal(
    await refusal(
      s.r.submit(s.laptop, "line.rules", {
        line: "team",
        base: rulesVersion(s.r),
        rules: JSON.stringify({ version: 3 }),
        users_shown: [],
      }),
    ),
    "bad_request",
  );
  const made = await s.r.submit(s.laptop, "line.rules", {
    line: "team",
    base: rulesVersion(s.r),
    rules: JSON.stringify({ version: 3, grants: [{ user: "corp:bob" }], open: [] }),
  });
  assert.deepEqual(
    (s.r.cloud.proposals.get(made.proposal_id)?.content.params as { users_shown?: unknown })
      ?.users_shown,
    [{ user: "corp:bob", name: "User bob" }],
  );
  s.r.cloud.stores.control
    // Where a name is read now (user_ids, decision 0028): renamed after the proposal was made.
    .prepare("UPDATE user_ids SET name = 'Robert' WHERE stable = 'corp:bob'")
    .run();
  const page = await get(s.r.cloud, `/confirm/${made.proposal_id}`, s.alice.session);
  assert.doesNotMatch(page.body, /Robert/);
  const [more, others] = ["May give more than before", "Other changes"].map((h) =>
    page.body.indexOf(h),
  ) as [number, number];
  assert.ok(more >= 0 && others > more);
  const raising = page.body.slice(more, others);
  const other = page.body.slice(others, page.body.indexOf("New rules", others));
  assert.match(raising, /a grant changed: “User bob” <code>corp:bob<\/code>/);
  assert.doesNotMatch(raising, /an opening removed/);
  assert.match(other, /an opening removed: the owner → “User bob” <code>corp:bob<\/code>/);
});

// Fails if the control plane carries out a removal confirmed by someone who is neither the
// owner nor the one leaving (the proposal step checks it first; this is the second line).
test("collaborator.remove: carried out only for the owner or the one leaving", async (t) => {
  const s = await withBob(t);
  const remove = (by: string) =>
    refusal(
      Promise.resolve().then(() =>
        s.r.cloud.control.inTransaction((ops) =>
          ops.removeCollaborator(by, { line: "team", user: "corp:bob" }),
        ),
      ),
    );
  assert.equal(await remove(s.carol.id), "not_allowed");
  assert.deepEqual(collaborators(s.r), [{ user_id: s.bob.id, prefix: "b-" }]);
});

/** What a device of `user` is given by sync.pull for team, its pages put together. */
function pulled(s: Awaited<ReturnType<typeof team>>, device: { id: string }, user: string) {
  const part = s.r.cloud.control.syncPull(
    { device: device.id, user, rulesVersions: [1, 2, 3] },
    { lines: ["team"] },
  ).snapshots[0] as unknown as Record<string, unknown>;
  return part;
}

// Fails if the owner's devices are not given view owner, the owner's identifier, the full rules,
// every collaborator and every name (6.2: whatever open says); if a collaborator's are given more than their view (6.2: version,
// limits, their grant, the open entries naming them), anyone else on the list, or names they do
// not see; or if a name of another user comes with its device, or without its user.
test("sync.pull: the owner's view and a collaborator's", async (t) => {
  const s = await withBob(t);
  await join(s, await invite(s, "c-"), s.carol);
  s.r.cloud.control.setDeviceLines(s.carols.id, ["team"]);
  const reg = (d: { id: string }, user: string, name: string) =>
    s.r.cloud.control.nameRegister(
      { device: d.id, user, rulesVersions: [1, 2, 3] },
      { line: "team", kind: "seat", name },
    );
  reg(s.laptop, s.alice.id, "orch");
  reg(s.laptop, s.alice.id, "hidden");
  reg(s.carols, s.carol.id, "c-dev");
  const owner = pulled(s, s.laptop, s.alice.id);
  assert.equal(owner["view"], "owner");
  assert.equal(owner["owner"], "corp:alice");
  assert.deepEqual(owner["collaborators"], [
    { user: "corp:bob", name: "User bob", prefix: "b-" },
    { user: "corp:carol", name: "User carol", prefix: "c-" },
  ]);
  assert.deepEqual((owner["rules"] as { grants: unknown[] }).grants.length, 1);
  assert.deepEqual(owner["names"], [
    { kind: "seat", name: "b-dev", device: null, holder: 1, user: "corp:bob" },
    { kind: "seat", name: "c-dev", device: null, holder: 1, user: "corp:carol" },
    { kind: "seat", name: "hidden", device: s.laptop.id, holder: 1, user: "corp:alice" },
    { kind: "seat", name: "orch", device: s.laptop.id, holder: 1, user: "corp:alice" },
  ]);
  const bobs = pulled(s, s.bobs, s.bob.id);
  assert.equal(bobs["view"], "collaborator");
  assert.equal(bobs["owner"], "corp:alice");
  assert.deepEqual(bobs["collaborators"], [{ user: "corp:bob", name: "User bob", prefix: "b-" }]);
  assert.deepEqual(bobs["rules"], {
    version: 3,
    grants: [{ user: "corp:bob", publish: { allow: ["seat.*", "t.b.>"] } }],
    open: [{ from: { match: ["orch"] }, to: { user: "corp:bob", match: [{ prefix: "b-" }] } }],
  });
  assert.deepEqual(bobs["names"], [
    { kind: "seat", name: "b-dev", device: s.bobs.id, holder: 1, user: "corp:bob" },
    { kind: "seat", name: "orch", device: null, holder: 1, user: "corp:alice" },
  ]);
  const carols = pulled(s, s.carols, s.carol.id);
  assert.deepEqual(carols["rules"], { version: 3, grants: [], open: [] });
  assert.deepEqual(carols["names"], [
    { kind: "seat", name: "c-dev", device: s.carols.id, holder: 1, user: "corp:carol" },
  ]);
});

// Fails if view, owner or collaborators come on a page other than a line's first, or are
// missing from it.
test("sync.pull: view, owner and collaborators on a line's first page only", async (t) => {
  const s = await withBob(t);
  for (let i = 0; i < 30; i++) {
    s.r.cloud.control.nameRegister(
      { device: s.laptop.id, user: s.alice.id, rulesVersions: [1, 2, 3] },
      { line: "team", kind: "seat", name: `seat-${String(i).padStart(2, "0")}` },
    );
  }
  const small = new ControlPlane({ db: s.r.cloud.stores.control, frameLimit: 2600 });
  const caller = { device: s.laptop.id, user: s.alice.id, rulesVersions: [1, 2, 3] };
  const parts: Record<string, unknown>[] = [];
  let next: string | undefined;
  do {
    const page = small.syncPull(caller, next === undefined ? { lines: ["team"] } : { next });
    parts.push(...(page.snapshots as unknown as Record<string, unknown>[]));
    next = page.next;
  } while (next !== undefined);
  assert.ok(parts.length > 1, "paged");
  for (const [i, part] of parts.entries()) {
    for (const key of ["view", "owner", "collaborators"]) {
      assert.equal(key in part, i === 0, `${key} in part ${i}`);
    }
  }
});

// Fails if a provider id is not recorded (kind, issuer, and the client id for OIDC) when its
// first user is created; if a recorded id changed in the configuration (issuer, client id, kind,
// or gone) does not keep the cloud from starting, saying which; or if a deployment with users
// and no records refuses to start instead of recording them as configured.
test("provider ids: recorded when first used, checked at startup", async (t) => {
  const s = await team(t);
  const db = s.r.cloud.stores.control;
  const recorded = () =>
    (db.prepare("SELECT id, kind, issuer, client_id FROM provider_ids").all() as object[]).map(
      (r) => ({ ...r }),
    );
  const corp = { id: "corp", kind: "oidc", issuer: "https://idp.example.com", client_id: "c" };
  assert.deepEqual(recorded(), [corp]);
  const file = joinPath(s.r.dir, "cloud.json");
  const original = readFileSync(file, "utf8");
  await s.r.cloud.close();
  const startWith = async (change: (p: Record<string, unknown>) => void) => {
    const doc = JSON.parse(original) as { providers: Record<string, unknown>[] };
    change(doc.providers[0] as Record<string, unknown>);
    writeFileSync(file, JSON.stringify(doc));
    try {
      const c = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
        configFile: file,
        log: () => {},
        secrets: new Map([
          ["corp", "s"],
          ["other", "s"],
        ]),
      });
      await c.close();
      return "started";
    } catch (err) {
      assert.ok(err instanceof CloudStartError, String(err));
      return err.message;
    }
  };
  assert.match(await startWith((p) => (p["issuer"] = "https://idp.example.org")), /corp: issuer/);
  assert.match(await startWith((p) => (p["client_id"] = "d")), /corp: client_id/);
  assert.match(await startWith((p) => (p["id"] = "other")), /corp has been used and is no longer/);
  assert.equal(await startWith(() => {}), "started");
  // Users and no records yet: recorded as configured, then started.
  const again = openStores(joinPath(s.r.dir, "data"));
  again.control.exec("DELETE FROM provider_ids");
  again.close();
  assert.equal(await startWith(() => {}), "started");
  const after = openStores(joinPath(s.r.dir, "data"));
  t.after(() => after.close());
  assert.deepEqual(
    (
      after.control
        .prepare("SELECT id, kind, issuer, client_id FROM provider_ids")
        .all() as object[]
    ).map((r) => ({ ...r })),
    [corp],
  );
  // Records kept, and an id used without one (not configured when the records were made, and
  // configured now, perhaps as another identity source): refused, never recorded as it is now.
  after.control.exec(
    `UPDATE user_identities SET provider = 'other', issuer = 'https://elsewhere.example'
     WHERE subject = 'carol'`,
  );
  const doc = JSON.parse(original) as { providers: Record<string, unknown>[] };
  doc.providers.push({
    ...(doc.providers[0] as object),
    id: "other",
    issuer: "https://elsewhere.example",
  });
  writeFileSync(file, JSON.stringify(doc));
  const start = () =>
    startCloud(parseConfig(readFileSync(file, "utf8"), file), {
      configFile: file,
      log: () => {},
      secrets: new Map([
        ["corp", "s"],
        ["other", "s"],
      ]),
    });
  await assert.rejects(start(), /the provider other has been used and has no record/);
  // The first time (no records yet), an id used and not configured: refused too.
  after.control.exec("DELETE FROM provider_ids");
  writeFileSync(file, original);
  await assert.rejects(start(), /the provider other has been used and is not configured/);
});

// Fails if a collaborator's seat is judged by the owner's keys for subscribing (here no
// subscriptions key: any subject) instead of its grants entry (t.b.> only); or if rules taking a
// subscription away from a collaborator's seat leave it in place.
test("sub.add: a collaborator's seat by its grants entry", async (t) => {
  const s = await team(t);
  await join(s, await invite(s, "b-"));
  s.r.cloud.control.setDeviceLines(s.bobs.id, ["team"]);
  const bob = { device: s.bobs.id, user: s.bob.id, rulesVersions: [1, 2, 3] };
  s.r.cloud.control.nameRegister(bob, { line: "team", kind: "seat", name: "b-dev" });
  const rv = () =>
    (
      s.r.cloud.stores.control
        .prepare("SELECT rules_version FROM lines WHERE name = 'team'")
        .get() as { rules_version: string }
    ).rules_version;
  const setRules = async (rules: object) => {
    const made = await s.r.submit(s.laptop, "line.rules", {
      line: "team",
      base: rv(),
      rules: JSON.stringify(rules),
    });
    const ok = await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  };
  await setRules({ version: 3, grants: [{ user: "corp:bob", subscribe: { allow: ["t.b.>"] } }] });
  const add = (subject: string) =>
    refusal(
      Promise.resolve().then(() =>
        s.r.cloud.control.subAdd(bob, { line: "team", seat: "b-dev", subject }),
      ),
    );
  assert.equal(await add("t.secret.>"), "not_allowed");
  s.r.cloud.control.subAdd(bob, { line: "team", seat: "b-dev", subject: "t.b.x" });
  await setRules({ version: 3, grants: [{ user: "corp:bob", subscribe: { allow: ["t.c.>"] } }] });
  assert.deepEqual(
    s.r.cloud.stores.control
      .prepare("SELECT pattern FROM subscriptions WHERE seat = 'b-dev'")
      .all(),
    [],
    "taken away with the rules",
  );
});

// Fails if a collaborator's device cannot be put on the line through a device.lines proposal
// they confirm, or the devices page does not offer the line; if then sync.pull does not give that
// device their view; or if a user neither owner nor collaborator can put a device on the line.
test("device.lines: a collaborator's device, through the proposal", async (t) => {
  const s = await team(t);
  await join(s, await invite(s, "b-"));
  const page = await get(s.r.cloud, "/devices", s.bob.session);
  assert.match(page.body, /name="lines" value="team"/);
  const made = await s.r.submit(s.bobs, "device.lines", {
    device: s.bobs.id,
    lines: ["team"],
    base: [],
  });
  const done = await confirm(s.r.cloud, made.proposal_id, s.bob.session, s.bob.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const part = pulled(s, s.bobs, s.bob.id);
  assert.equal(part["view"], "collaborator");
  assert.deepEqual(part["rules"], { version: 3, grants: [], open: [] });
  assert.equal(
    await refusal(
      s.r.submit(s.carols, "device.lines", { device: s.carols.id, lines: ["team"], base: [] }),
    ),
    "not_allowed",
  );
});

// Fails if an invitation's code is shorter than 128 bits; if logging in on the way to an
// invitation puts its code in the login's return address (kept by the cloud) rather than a
// cookie of the browser's; or if coming back from the login does not lead to the invitation and
// clear that cookie.
test("the invitation's code: 128 bits, through the login in a cookie only", async (t) => {
  const s = await team(t);
  const code = await invite(s, "b-");
  assert.ok(Buffer.from(code, "base64url").length >= 16, code);
  const anonymous = await get(s.r.cloud, `/invite/${code}`, null);
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.get("location"), "/login?next=/invite");
  const cookie = anonymous.headers.get("set-cookie") ?? "";
  assert.match(cookie, new RegExp(`^__Host-batolin-invite=${code};`));
  const back = await fetch(`http://127.0.0.1:${s.r.cloud.port}/invite`, {
    headers: { cookie: `${SESSION_COOKIE}=${s.bob.session}; __Host-batolin-invite=${code}` },
    redirect: "manual",
  });
  assert.equal(back.status, 303);
  assert.equal(back.headers.get("location"), `/invite/${code}`);
  assert.match(back.headers.get("set-cookie") ?? "", /^__Host-batolin-invite=; .*Max-Age=0/);
});

// Fails if a new user, with no passkey yet, is not offered to register their first one on the
// page that confirms accepting an invitation (5.10 first trust).
test("accepting as a new user: first trust", async (t) => {
  const s = await team(t);
  const code = await invite(s, "n-");
  const id = s.r.accounts.login({
    issuer: "https://idp.example.com",
    subject: "newcomer",
    provider: "corp",
    displayName: "New",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const session = s.r.accounts.createSession(id);
  const a = await accept(s.r, code, session);
  assert.equal(a.status, 303, a.body);
  const page = await get(s.r.cloud, a.location as string, session);
  assert.match(page.body, /You have no passkey yet/);
});

// Fails if a provider id is not recorded when an invitation is bound to one of its users, or
// rules naming one of its users are adopted (each in that write's transaction); or if an
// invitation can be bound to a user of a provider that is not configured.
test("provider ids: recorded by a bound invitation and by rules naming users", async (t) => {
  const s = await team(t);
  const db = s.r.cloud.stores.control;
  const ids = () =>
    (db.prepare("SELECT id FROM provider_ids").all() as { id: string }[]).map((r) => r.id);
  db.exec("DELETE FROM provider_ids");
  await invite(s, "z-", "corp:zed");
  assert.deepEqual(ids(), ["corp"]);
  // Bound to a provider not configured: refused (it would keep the cloud from starting).
  const nowhere = await s.r.submit(s.laptop, "invite.create", {
    line: "team",
    prefix: "y-",
    bind: "nowhere:x",
    expires_in: 3600,
  });
  const refused = await confirm(
    s.r.cloud,
    nowhere.proposal_id,
    s.alice.session,
    s.alice.authenticator,
  );
  assert.equal(refused.body["reason"], "bad_request");
  assert.deepEqual(ids(), ["corp"]);
  await join(s, await invite(s, "b-"));
  db.exec("DELETE FROM provider_ids");
  const base = (
    db.prepare("SELECT rules_version FROM lines WHERE name = 'team'").get() as {
      rules_version: string;
    }
  ).rules_version;
  const made = await s.r.submit(s.laptop, "line.rules", {
    line: "team",
    base,
    rules: JSON.stringify({ version: 3, grants: [{ user: "corp:bob" }] }),
  });
  assert.equal(
    (await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator)).status,
    200,
  );
  assert.deepEqual(ids(), ["corp"]);
});

// Fails if a collaborator with a grants entry cannot leave, or be removed, while the rules still
// bind a device of the owner's that was revoked since (the rewrite is checked by 4.15 and the
// list only, not whether the bound devices qualify).
test("collaborator.remove: a revoked device left in the rules does not stop it", async (t) => {
  for (const by of ["owner", "collaborator"] as const) {
    const s = await withBob(t);
    const spare = await s.r.device(s.alice.id, "spare");
    const db = s.r.cloud.stores.control;
    const text = JSON.stringify({
      version: 3,
      devices: [{ device: spare.id, match: ["ops"] }],
      grants: [{ user: "corp:bob" }],
    });
    db.prepare("UPDATE line_rules SET text = ? WHERE line = 'team'").run(text);
    s.r.cloud.control.revokeDevice(spare.id);
    const [d, who] = by === "owner" ? [s.laptop, s.alice] : [s.bobs, s.bob];
    const made = await s.r.submit(d, "collaborator.remove", { line: "team", user: "corp:bob" });
    const done = await confirm(s.r.cloud, made.proposal_id, who.session, who.authenticator);
    assert.equal(done.status, 200, `${by}: ${JSON.stringify(done.body)}`);
    assert.deepEqual(collaborators(s.r), []);
    const rules = JSON.parse(
      (db.prepare("SELECT text FROM line_rules WHERE line = 'team'").get() as { text: string })
        .text,
    );
    assert.deepEqual(rules.grants, []);
    assert.deepEqual(rules.devices, [{ device: spare.id, match: ["ops"] }]);
  }
});

// Fails if a collaborator's view of the rules carries any of the owner's own keys (names, seats,
// devices, sources, star, subscriptions) or anything of the top-level limits but its numbers
// (a $comment there is the owner's).
test("sync.pull: a collaborator's view has none of the owner's keys", async (t) => {
  const s = await withBob(t);
  const owners = {
    version: 3,
    names: ["orch", "ops"],
    seats: [{ match: ["ops"], publish: { allow: ["t.ops.>"] } }],
    devices: [{ device: s.laptop.id, match: ["orch"] }],
    sources: { gh: { publish: ["t.gh.>"] } },
    star: { hub: "orch" },
    subscriptions: [{ seat: "ops", subject: "t.gh.x" }],
    limits: { $comment: "the owner's hub is secret-orch on alice-mbp", seat_hour: 5 },
    grants: [{ user: "corp:bob" }],
    open: [{ from: { match: ["orch"] }, to: { user: "corp:bob", match: [{ prefix: "b-" }] } }],
  };
  const made = await s.r.submit(s.laptop, "line.rules", {
    line: "team",
    base: rulesVersion(s.r),
    rules: JSON.stringify(owners),
  });
  const ok = await confirm(s.r.cloud, made.proposal_id, s.alice.session, s.alice.authenticator);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(pulled(s, s.bobs, s.bob.id)["rules"], {
    version: 3,
    limits: { seat_hour: 5 },
    grants: [{ user: "corp:bob" }],
    open: owners.open,
  });
});

// Fails if a login's user is created while recording their provider fails (the record is part
// of the login's own transaction, 5.10 providers).
test("provider ids: recorded in the login's transaction", async (t) => {
  const r = await rig(t);
  const db = r.cloud.stores.control;
  db.exec(
    `CREATE TRIGGER no_records BEFORE INSERT ON provider_ids
     BEGIN SELECT RAISE(ABORT, 'no records'); END`,
  );
  const users = () => (db.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n;
  const before = users();
  assert.throws(() =>
    r.accounts.login({
      issuer: "https://idp.example.com",
      subject: "someone",
      provider: "corp",
      displayName: null,
      email: null,
      emailVerified: false,
      orgs: [],
    }),
  );
  assert.equal(users(), before);
});

// Fails if the cloud's resolver of whose a name is (its one source, 6.1) says anything but what
// its collaborator list's prefixes say: the cloud's checks must not change with it.
test("partiesOf: whose a name is, by the list's prefixes", async (t) => {
  const s = await team(t);
  await join(s, await invite(s, "b-"));
  await join(s, await invite(s, "c-"), s.carol);
  const parties = partiesOf(s.r.cloud.stores.control, "team");
  assert.ok(parties.ownerOf !== undefined);
  const prefixes = byPrefix(parties.collaborators);
  for (const name of ["b-x", "c-1", "orch", "bc", "c"]) {
    assert.equal(parties.ownerOf(name), prefixes(name), name);
  }
  assert.equal(parties.ownerOf("b-x"), "corp:bob");
  assert.equal(parties.ownerOf("orch"), null);
});
