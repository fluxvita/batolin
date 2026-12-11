// Collaborators (6.1, 6.2, 5.10, decision 0019), the control plane's side: inviting (a link
// shown once, kept by its hash, bound or not), the invitation's pages, accepting, prefixes not
// overlapping, whose names a device may register, a collaborator's devices taking part, and the
// rules checks that depend on the collaborator list.

import assert from "node:assert/strict";
import { test } from "node:test";
import { inviteCodeHash } from "../src/control/plane.ts";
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

// Fails if a collaborator's device can be put on the line through a device.lines proposal, or
// the devices page offers it, before a collaborator's devices are given their view (sync.pull).
test("device.lines: not yet for a collaborator's devices", async (t) => {
  const s = await team(t);
  await join(s, await invite(s, "b-"));
  assert.equal(
    await refusal(s.r.submit(s.bobs, "device.lines", { device: s.bobs.id, lines: ["team"] })),
    "not_allowed",
  );
  const page = await get(s.r.cloud, "/devices", s.bob.session);
  assert.doesNotMatch(page.body, /name="lines" value="team"/);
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
