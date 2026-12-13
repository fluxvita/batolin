// Proposals started on the web and the kinds that need it (5.1, 5.10): a join key shown once on
// the result page and kept nowhere in the clear; adding a passkey (registered with a challenge
// bound to its reserved proposal, recorded only when confirmed with an existing one) and removing
// one (with another, never the last); the devices page and its forms.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { ControlError } from "@fluxvita/batolin/src/hub/control/errors.ts";
import { JOIN_KEY_DEFAULT_S } from "@fluxvita/batolin/src/hub/proposals/proposals.ts";
import type { Cloud } from "../src/cloud.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import { FakeAuthenticator } from "./fake-authenticator.ts";
import { assertion, confirm, get, ORIGIN, post, refusal, rig } from "./proposal-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;
type User = Awaited<ReturnType<Rig["user"]>>;

/** A form POST as a browser sends it, a field given twice if listed twice. */
async function form(
  cloud: Cloud,
  path: string,
  fields: [string, string][],
  session: string | null,
  origin: string | null = ORIGIN,
) {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (session !== null) headers["cookie"] = `${SESSION_COOKIE}=${session}`;
  if (origin !== null) headers["origin"] = origin;
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`, {
    method: "POST",
    headers,
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), body: await res.text() };
}

/** The proposal a form or a page led to, from its confirmation page's address. */
const idOf = (location: string | null) => {
  const m = /^\/confirm\/([A-Za-z0-9_-]{22})$/.exec(location ?? "");
  assert.ok(m, `not a confirmation page: ${location}`);
  return m[1] as string;
};

/**
 * Proposes adding a passkey from the passkeys page (options, a new credential, the proposal) and
 * returns its id, the new authenticator, and the new credential's id; not confirmed.
 */
async function proposeAdd(r: Rig, u: User) {
  const o = await post(r.cloud, "/passkeys/add/options", {}, u.session);
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const options = o.body as {
    challenge: string;
    rp: { id: string };
    user: { id: string };
    excludeCredentials: { id: string }[];
  };
  const fresh = new FakeAuthenticator();
  const response = fresh.create({
    challenge: options.challenge,
    rpId: options.rp.id,
    origin: ORIGIN,
    userId: options.user.id,
  });
  const made = await post(r.cloud, "/passkeys/add", { response }, u.session);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return {
    id: idOf(made.body["confirm_url"] as string),
    authenticator: fresh,
    credential: response.id,
    excluded: options.excludeCredentials.map((c) => c.id),
  };
}

/** Everything control.db holds, as text: to look for what must never be kept. */
function everything(cloud: Cloud): string {
  const db = cloud.stores.control;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
    name: string;
  }[];
  return tables
    .map((t) => JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all()))
    .join("\n");
}

// Fails if a join key is not issued on confirmation, is not 256 random bits with its prefix, is
// kept in the clear or reaches anything but the confirming answer (the device's proposal.get and
// proposal.decided, the logs, the database), or is cached; or if its record lacks what binds it.
test("join_key.issue: shown once on the result page, kept by its hash only", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  // From the web: the form, then its confirmation.
  const made = await form(
    r.cloud,
    "/join-keys/new",
    [
      ["device_name", " build-box "],
      ["expires_in", String(JOIN_KEY_DEFAULT_S)],
    ],
    alice.session,
  );
  assert.equal(made.status, 303, made.body);
  const id = idOf(made.location);
  const page = (await get(r.cloud, `/confirm/${id}`, alice.session)).body;
  assert.match(page, /Issue a join key/);
  assert.match(page, /“build-box”/);
  const content = r.cloud.proposals.get(id)?.content;
  assert.deepEqual(content?.initiator, { user: "corp:alice", device: null, device_name: null });
  const response = await assertion(r.cloud, id, alice.session, alice.authenticator);
  const res = await fetch(`http://127.0.0.1:${r.cloud.port}/confirm/${id}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE}=${alice.session}`,
      origin: ORIGIN,
    },
    body: JSON.stringify({ response }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = (await res.json()) as { state: string; join_key: string };
  assert.equal(body.state, "confirmed");
  assert.match(body.join_key, /^bjk_[A-Za-z0-9_-]{43}$/, "256 bits after its prefix");
  const row = r.cloud.stores.control
    .prepare("SELECT * FROM join_keys WHERE proposal_id = ?")
    .get(id) as Record<string, unknown>;
  assert.equal(row["key_hash"], createHash("sha256").update(body.join_key).digest("base64url"));
  assert.equal(row["user_id"], alice.id);
  assert.equal(row["device_name"], "build-box");
  assert.equal(row["expires"], r.clock() + JOIN_KEY_DEFAULT_S * 1000);
  assert.equal(row["used"], null);
  assert.ok(!everything(r.cloud).includes(body.join_key), "not in the database");
  assert.ok(!r.logs.join("\n").includes(body.join_key), "not in the logs");
  // Shown once: the page afterwards has it no more.
  assert.ok(!(await get(r.cloud, `/confirm/${id}`, alice.session)).body.includes(body.join_key));
  // From a device: it learns the state, never the key.
  const fromDevice = await r.submit(laptop, "join_key.issue", {
    device_name: null,
    expires_in: 600,
  });
  const second = await confirm(r.cloud, fromDevice.proposal_id, alice.session, alice.authenticator);
  const key = second.body["join_key"] as string;
  assert.match(key, /^bjk_/);
  assert.deepEqual(r.cloud.proposals.proposalState(laptop.id, fromDevice.proposal_id), {
    state: "confirmed",
  });
  assert.deepEqual(r.decided, [`laptop:${fromDevice.proposal_id}:confirmed`]);
  assert.ok(!r.decided.join("\n").includes(key) && !everything(r.cloud).includes(key));
  const bound = r.cloud.stores.control
    .prepare("SELECT device_name, expires FROM join_keys WHERE proposal_id = ?")
    .get(fromDevice.proposal_id) as { device_name: string | null; expires: number };
  assert.deepEqual({ ...bound }, { device_name: null, expires: r.clock() + 600_000 });
});

// Fails if a join key is proposed with a lifetime outside the range, a name that is blank or too
// long, or parameters 5.10 does not list.
test("join_key.issue: its parameters checked", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const bad: [string, unknown][] = [
    ["59 s", { device_name: null, expires_in: 59 }],
    ["a day and a second", { device_name: null, expires_in: 86_401 }],
    ["not whole seconds", { device_name: null, expires_in: 90.5 }],
    ["seconds as text", { device_name: null, expires_in: "600" }],
    ["a blank name", { device_name: "  ", expires_in: 600 }],
    ["a name of 65 bytes", { device_name: `${"é".repeat(32)}x`, expires_in: 600 }],
    ["no name given", { expires_in: 600 }],
    ["more", { device_name: null, expires_in: 600, uses: 2 }],
  ];
  for (const [what, params] of bad) {
    assert.equal(await refusal(r.submit(laptop, "join_key.issue", params)), "bad_request", what);
  }
  // The edges: 60 s and a day, a name of 64 bytes.
  assert.ok(
    await r.submit(laptop, "join_key.issue", { device_name: "é".repeat(32), expires_in: 60 }),
  );
  assert.ok(await r.submit(laptop, "join_key.issue", { device_name: null, expires_in: 86_400 }));
});

// Fails if a further passkey is recorded before its proposal is confirmed, can confirm anything
// (its own proposal among them) before that, is not registered with excludeCredentials, or its
// users' devices are not told; or if the first passkey can be added by a proposal.
test("passkey.add: registered, proposed, recorded only when confirmed with an existing one", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const added = await proposeAdd(r, alice);
  assert.deepEqual(added.excluded, [alice.authenticator.credentials[0]?.id.toString("base64url")]);
  const content = r.cloud.proposals.get(added.id)?.content;
  assert.equal(content?.kind, "passkey.add");
  assert.equal(content?.kind === "passkey.add" && content.params.credential_id, added.credential);
  assert.equal(r.store.get(added.credential), null, "not recorded yet");
  // The proposal is the one reserved for the registration's challenge (5.10's order).
  const reserved = r.cloud.stores.control
    .prepare("SELECT proposal_id FROM webauthn_challenges WHERE purpose = 'register' AND used = 1")
    .all() as { proposal_id: string | null }[];
  assert.ok(
    reserved.some((c) => c.proposal_id === added.id),
    "registered with the challenge bound to it",
  );
  // The new one cannot confirm: neither its own proposal nor another.
  const own = await post(
    r.cloud,
    `/confirm/${added.id}`,
    { response: await assertion(r.cloud, added.id, alice.session, added.authenticator) },
    alice.session,
  );
  assert.equal(own.status, 400, "its own proposal");
  const other = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [], base: [] });
  const byNew = await confirm(r.cloud, other.proposal_id, alice.session, added.authenticator);
  assert.equal(byNew.status, 400, "another proposal");
  // Confirmed with the existing one: recorded, told, and usable from then on.
  const done = await confirm(r.cloud, added.id, alice.session, alice.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(r.store.get(added.credential)?.userId, alice.id);
  assert.deepEqual(
    r.store.notices(alice.id).map((n) => n["event"]),
    ["passkey.added", "passkey.added"],
  );
  assert.equal(
    (await confirm(r.cloud, other.proposal_id, alice.session, added.authenticator)).status,
    200,
  );
  // A user with no passkey adds none by a proposal: the first is first trust.
  const bob = r.accounts.createSession(
    r.accounts.login({
      issuer: "https://idp.example.com",
      subject: "bob",
      provider: "corp",
      displayName: "Bob",
      email: null,
      emailVerified: false,
      orgs: [],
    }),
  );
  assert.equal((await post(r.cloud, "/passkeys/add/options", {}, bob)).status, 409);
  const bobId = r.accounts.sessionUser(bob) as string;
  const asIf = r.cloud.proposals.get(added.id)?.content;
  assert.ok(asIf?.kind === "passkey.add");
  assert.throws(
    () =>
      r.cloud.proposals.create(
        { kind: "passkey.add", params: { ...asIf.params, credential_id: "AAAA" } },
        { user: bobId, device: null },
      ),
    (err: unknown) => err instanceof ControlError && err.code === "not_allowed",
    "not the first one",
  );
});

// Fails if two proposals adding the same credential can both be performed: the uniqueness is
// checked again in the confirming transaction.
test("passkey.add: the same credential twice, one is recorded", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const first = await proposeAdd(r, alice);
  const params = r.cloud.proposals.get(first.id)?.content;
  assert.ok(params?.kind === "passkey.add");
  const twin = r.cloud.proposals.create(
    { kind: "passkey.add", params: params.params },
    { user: alice.id, device: null },
  );
  assert.deepEqual(r.cloud.proposals.confirm(alice.id, first.id), { ok: true });
  const second = r.cloud.proposals.confirm(alice.id, twin.proposal_id);
  assert.equal(second.ok, false);
  assert.equal(!second.ok && second.state === "failed" && second.reason, "not_allowed");
  assert.equal(r.store.count(alice.id), 2);
  // Once recorded, the same credential is not proposed again at all.
  assert.throws(
    () =>
      r.cloud.proposals.create(
        { kind: "passkey.add", params: params.params },
        { user: alice.id, device: null },
      ),
    (err: unknown) => err instanceof ControlError && err.code === "not_allowed",
  );
});

// Fails if a passkey can be removed with itself, the last one at all (proposed or performed),
// another user's, or the devices are not told.
test("passkey.remove: with another passkey, never the last", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const added = await proposeAdd(r, alice);
  await confirm(r.cloud, added.id, alice.session, alice.authenticator);
  const first = alice.authenticator.credentials[0]?.id.toString("base64url") as string;
  const list = (await get(r.cloud, "/passkeys", alice.session)).body;
  assert.equal(list.match(/action="\/passkeys\/remove"/g)?.length, 2, "each can be removed");
  // Remove the new one: it is not offered, and confirming with it is refused.
  const made = await form(
    r.cloud,
    "/passkeys/remove",
    [["credential_id", added.credential]],
    alice.session,
  );
  assert.equal(made.status, 303, made.body);
  const id = idOf(made.location);
  const o = await post(r.cloud, `/confirm/${id}/options`, {}, alice.session);
  assert.deepEqual(
    (o.body["allowCredentials"] as { id: string }[]).map((c) => c.id),
    [first],
    "the one to remove is not offered",
  );
  const withItself = await post(
    r.cloud,
    `/confirm/${id}`,
    {
      response: added.authenticator.get({
        challenge: o.body["challenge"] as string,
        rpId: "batolin.example.com",
        origin: ORIGIN,
      }),
    },
    alice.session,
  );
  assert.equal(withItself.status, 400, "not with itself");
  assert.equal((await confirm(r.cloud, id, alice.session, alice.authenticator)).status, 200);
  assert.equal(r.store.get(added.credential), null);
  assert.equal(r.store.notices(alice.id).at(-1)?.["event"], "passkey.removed");
  // The last one: not proposed.
  const last = await form(r.cloud, "/passkeys/remove", [["credential_id", first]], alice.session);
  assert.equal(last.status, 400);
  assert.match(last.body, /the last passkey cannot be removed/);
  assert.doesNotMatch((await get(r.cloud, "/passkeys", alice.session)).body, /\/passkeys\/remove/);
  // From another site: refused.
  assert.equal(
    (await form(r.cloud, "/passkeys/remove", [["credential_id", first]], alice.session, null))
      .status,
    403,
  );
  // Another user's: not found.
  const bob = await r.user("bob");
  const theirs = bob.authenticator.credentials[0]?.id.toString("base64url") as string;
  assert.equal(
    (await form(r.cloud, "/passkeys/remove", [["credential_id", theirs]], alice.session)).status,
    404,
  );
});

// Fails if two removals made while there were two passkeys can both be performed, leaving none:
// the count is checked in the confirming transaction, and the second fails.
test("passkey.remove: two at once, one fails", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const added = await proposeAdd(r, alice);
  await confirm(r.cloud, added.id, alice.session, alice.authenticator);
  const first = alice.authenticator.credentials[0]?.id.toString("base64url") as string;
  const a = r.cloud.proposals.create(
    { kind: "passkey.remove", params: { credential_id: first } },
    { user: alice.id, device: null },
  );
  const b = r.cloud.proposals.create(
    { kind: "passkey.remove", params: { credential_id: added.credential } },
    { user: alice.id, device: null },
  );
  assert.deepEqual(r.cloud.proposals.confirm(alice.id, a.proposal_id), { ok: true });
  assert.deepEqual(r.cloud.proposals.confirm(alice.id, b.proposal_id), {
    ok: false,
    state: "failed",
    reason: "not_allowed",
    message: "the last passkey cannot be removed",
  });
  assert.equal(r.store.count(alice.id), 1);
});

// Fails if a device can propose adding or removing a passkey (the web only).
test("passkeys: never proposed by a device", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  // Two passkeys: removing one would be allowed from the web.
  const added = await proposeAdd(r, alice);
  await confirm(r.cloud, added.id, alice.session, alice.authenticator);
  const first = alice.authenticator.credentials[0]?.id.toString("base64url") as string;
  assert.equal(
    await refusal(r.submit(laptop, "passkey.remove", { credential_id: first })),
    "not_allowed",
  );
  assert.throws(
    () =>
      r.cloud.proposals.create(
        { kind: "passkey.remove", params: { credential_id: first } },
        { user: alice.id, device: laptop.id },
      ),
    (err: unknown) => err instanceof ControlError && err.code === "not_allowed",
  );
});

// Fails if the devices page or its forms work without a login, for someone not admitted, from
// another site; if a form changes anything itself instead of proposing; or if the proposal's
// initiator is not the user alone, or its parameters not the form's.
test("the devices page: forms that propose, from this site, by an admitted user", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  r.cloud.control.createLine(alice.id, { name: "beta", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.createLine(alice.id, { name: "alpha", rules: JSON.stringify({ version: 1 }) });
  const page = await get(r.cloud, "/devices", alice.session);
  assert.equal(page.status, 200);
  assert.match(page.body, /“laptop”/);
  assert.match(page.body, /name="lines" value="alpha"/);
  assert.match(page.body, /action="\/join-keys\/new"/);
  assert.equal((await get(r.cloud, "/devices", null)).status, 303);
  // Lines: proposed, sorted, the device named; nothing changed yet.
  const lines = await form(
    r.cloud,
    "/devices/lines",
    [
      ["device", laptop.id],
      ["lines", "beta"],
      ["lines", "alpha"],
    ],
    alice.session,
  );
  assert.equal(lines.status, 303, lines.body);
  const content = r.cloud.proposals.get(idOf(lines.location))?.content;
  assert.deepEqual(content?.initiator, { user: "corp:alice", device: null, device_name: null });
  assert.deepEqual(content?.params, {
    device: laptop.id,
    device_name: "laptop",
    lines: ["alpha", "beta"],
    base: [],
  });
  assert.deepEqual(r.cloud.control.linesOf(laptop.id), [], "proposed, not done");
  // Revoke and a new line.
  const revoke = await form(r.cloud, "/devices/revoke", [["device", laptop.id]], alice.session);
  assert.equal(r.cloud.proposals.get(idOf(revoke.location))?.content.kind, "device.revoke");
  const line = await form(
    r.cloud,
    "/lines/new",
    [
      ["name", "gamma"],
      ["rules", '{"version": 1}'],
    ],
    alice.session,
  );
  assert.equal(r.cloud.proposals.get(idOf(line.location))?.content.kind, "line.create");
  // Refused: a name in use (its code shown), a field given twice, another site, no login.
  const taken = await form(
    r.cloud,
    "/lines/new",
    [
      ["name", "alpha"],
      ["rules", '{"version": 1}'],
    ],
    alice.session,
  );
  assert.equal(taken.status, 400);
  assert.match(taken.body, /line_taken/);
  const twice = await form(
    r.cloud,
    "/devices/revoke",
    [
      ["device", laptop.id],
      ["device", laptop.id],
    ],
    alice.session,
  );
  assert.equal(twice.status, 400);
  assert.equal(
    (await form(r.cloud, "/devices/revoke", [["device", laptop.id]], alice.session, null)).status,
    403,
  );
  assert.equal(
    (
      await form(
        r.cloud,
        "/devices/revoke",
        [["device", laptop.id]],
        alice.session,
        "https://evil.example",
      )
    ).status,
    403,
  );
  assert.equal((await form(r.cloud, "/devices/revoke", [["device", laptop.id]], null)).status, 401);
  // Not admitted: every form and the page refuse, 403.
  r.admit([{ provider: "corp", account: "someone-else" }]);
  assert.equal((await get(r.cloud, "/devices", alice.session)).status, 403);
  for (const path of ["/devices/revoke", "/devices/lines", "/lines/new", "/join-keys/new"]) {
    assert.equal(
      (await form(r.cloud, path, [["device", laptop.id]], alice.session)).status,
      403,
      path,
    );
  }
  assert.equal(
    (await form(r.cloud, "/passkeys/remove", [["credential_id", "x"]], alice.session)).status,
    403,
  );
  assert.equal((await post(r.cloud, "/passkeys/add/options", {}, alice.session)).status, 403);
  assert.equal(r.cloud.control.linesOf(laptop.id).length, 0);
});

// Fails if a join key's bound name is kept otherwise than it will be compared (untrimmed from a
// device, or with characters the page does not show), or a decided join_key.issue does not say
// the key was shown once.
test("join_key.issue: the bound name as it will be compared; shown once, said so", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  for (const name of ["build-box​", "build‮box", "a­b", "x\u{e0041}"]) {
    assert.equal(
      await refusal(r.submit(laptop, "join_key.issue", { device_name: name, expires_in: 600 })),
      "bad_request",
      JSON.stringify(name),
    );
  }
  const made = await r.submit(laptop, "join_key.issue", {
    device_name: "  build-box ",
    expires_in: 600,
  });
  const content = r.cloud.proposals.get(made.proposal_id)?.content;
  assert.deepEqual(content?.params, { device_name: "build-box", expires_in: 600 }, "trimmed");
  await confirm(r.cloud, made.proposal_id, alice.session, alice.authenticator);
  const page = (await get(r.cloud, `/confirm/${made.proposal_id}`, alice.session)).body;
  assert.match(page, /id="join-key-once"/);
  assert.match(page, /propose a new one/);
});

// Fails if adding a passkey tells why it was not proposed (whether a credential id exists in the
// deployment), or a removal form with the credential twice is taken.
test("passkeys: a neutral refusal; one credential per removal form", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const recorded = alice.authenticator.credentials[0];
  assert.ok(recorded);
  const o = await post(r.cloud, "/passkeys/add/options", {}, alice.session);
  const options = o.body as { challenge: string; rp: { id: string }; user: { id: string } };
  // The recorded credential registered again (excludeCredentials is the browser's to honour).
  const again = alice.authenticator.create({
    challenge: options.challenge,
    rpId: options.rp.id,
    origin: ORIGIN,
    userId: options.user.id,
    reuse: recorded,
  });
  const refused = await post(r.cloud, "/passkeys/add", { response: again }, alice.session);
  assert.equal(refused.status, 409);
  assert.doesNotMatch(JSON.stringify(refused.body), /recorded|already|exists/);
  assert.ok(
    r.logs.some((l) => l.includes("recorded already")),
    "the reason is logged",
  );
  // Two passkeys, so that removing one would otherwise be proposed.
  const second = await proposeAdd(r, alice);
  await confirm(r.cloud, second.id, alice.session, alice.authenticator);
  const twice = await form(
    r.cloud,
    "/passkeys/remove",
    [
      ["credential_id", recorded.id.toString("base64url")],
      ["credential_id", recorded.id.toString("base64url")],
    ],
    alice.session,
  );
  assert.equal(twice.status, 400);
});

// Fails if a passkey removed while an assertion with it was being checked is taken for a sign
// count that went back (a false passkey.counter_regressed) or the assertion passes.
test("an assertion by a passkey removed meanwhile: refused, nothing notified", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const { assert: ceremonyAssert } = await import("../src/web/ceremony.ts");
  const { relyingParty } = await import("../src/web/webauthn.ts");
  const { sessionHash } = await import("../src/web/accounts.ts");
  const session = sessionHash(alice.session);
  const challenge = r.store.issueChallenge({
    purpose: "assert",
    userId: alice.id,
    sessionHash: session,
  });
  const response = alice.authenticator.get({
    challenge,
    rpId: "batolin.example.com",
    origin: ORIGIN,
  });
  const id = response.id;
  // The passkey goes after it was looked up, before the sign count is recorded.
  const racing = new Proxy(r.store, {
    get(target, prop, receiver) {
      if (prop === "used") {
        return (credentialId: string, count: number) => {
          r.cloud.stores.control.prepare("DELETE FROM passkeys WHERE credential_id = ?").run(id);
          return target.used(credentialId, count);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const out = await ceremonyAssert(racing, relyingParty(ORIGIN), response, {
    userId: alice.id,
    sessionHash: session,
  });
  assert.deepEqual(out, {
    ok: false,
    reason: "this passkey was removed meanwhile",
    regressed: false,
  });
  assert.ok(!r.store.notices(alice.id).some((n) => n["event"] === "passkey.counter_regressed"));
});

// Fails if a user can propose, from the web, revoking another user's device or choosing its lines.
test("the devices page: another user's devices are not found", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const laptop = await r.device(alice.id, "laptop");
  const revoke = await form(r.cloud, "/devices/revoke", [["device", laptop.id]], bob.session);
  assert.equal(revoke.status, 404, revoke.body);
  const lines = await form(r.cloud, "/devices/lines", [["device", laptop.id]], bob.session);
  assert.equal(lines.status, 404, lines.body);
  assert.equal(
    (r.cloud.stores.control.prepare("SELECT count(*) AS n FROM proposals").get() as { n: number })
      .n,
    0,
  );
  assert.ok(!(await get(r.cloud, "/devices", bob.session)).body.includes(laptop.id));
});

// Fails if a passkey reset (the administrator's command, on another connection to control.db)
// leaves any of the user's pending proposals confirmable (a passkey.add proposed before it, by
// whoever held the session, most of all), does not record them cancelled for passkey_reset, or
// touches another user's.
test("a passkey reset cancels the user's pending proposals", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const laptop = await r.device(alice.id, "laptop");
  const bobs = await r.device(bob.id, "bobs");
  const added = await proposeAdd(r, alice);
  const fromDevice = await r.submit(laptop, "device.lines", {
    device: laptop.id,
    lines: [],
    base: [],
  });
  const fromWeb = await form(r.cloud, "/devices/revoke", [["device", laptop.id]], alice.session);
  const theirs = await r.submit(bobs, "device.lines", { device: bobs.id, lines: [], base: [] });
  const { openDatabase } = await import("@fluxvita/batolin/src/sqlite.ts");
  const { CONTROL_MIGRATIONS } = await import("../src/storage.ts");
  const { resetPasskeys } = await import("../src/web/passkey-reset.ts");
  const other = openDatabase(join(r.cloud.dataDir, "control.db"), {
    migrations: CONTROL_MIGRATIONS,
  });
  let code: string;
  try {
    code = resetPasskeys(other, alice.id, r.clock);
  } finally {
    other.close();
  }
  for (const id of [added.id, fromDevice.proposal_id, idOf(fromWeb.location)]) {
    const p = r.cloud.proposals.get(id);
    assert.deepEqual([p?.state, p?.reason], ["cancelled", "passkey_reset"], id);
  }
  assert.deepEqual(r.cloud.proposals.proposalState(laptop.id, fromDevice.proposal_id), {
    state: "cancelled",
    reason: "passkey_reset",
  });
  assert.equal(r.cloud.proposals.get(theirs.proposal_id)?.state, "pending", "bob's untouched");
  // Decided in another process: the device is told when the cloud polls, once. The web's
  // proposals have no device to tell.
  r.decided.length = 0;
  r.cloud.proposals.announceDecided();
  assert.deepEqual(r.decided, [`laptop:${fromDevice.proposal_id}:cancelled:passkey_reset`]);
  r.cloud.proposals.announceDecided();
  assert.equal(r.decided.length, 1, "once");
  // A first passkey again, with the code: it cannot confirm what was proposed before the reset.
  r.advance(1);
  const session = r.accounts.createSession(alice.id);
  const o = await post(r.cloud, "/passkeys/register/options", { reset_code: code }, session);
  const options = o.body as { challenge: string; rp: { id: string }; user: { id: string } };
  const fresh = new FakeAuthenticator();
  const response = fresh.create({
    challenge: options.challenge,
    rpId: options.rp.id,
    origin: ORIGIN,
    userId: options.user.id,
  });
  const registered = await post(
    r.cloud,
    "/passkeys/register",
    { response, reset_code: code },
    session,
  );
  assert.equal(registered.status, 200, JSON.stringify(registered.body));
  assert.equal((await post(r.cloud, `/confirm/${added.id}/options`, {}, session)).status, 404);
  assert.deepEqual(r.cloud.proposals.confirm(alice.id, added.id), {
    ok: false,
    state: "not_pending",
  });
  assert.equal(r.store.get(added.credential), null, "the passkey proposed before is not recorded");
  const page = (await get(r.cloud, `/confirm/${added.id}`, session)).body;
  assert.match(page, /data-state="cancelled"/);
  assert.match(page, /passkey_reset/);
});

// Fails if a decision made in the cloud's process is told again by the polling, or one made by
// another process is not told by the cloud's own timer within a few seconds.
test("proposal.decided: told once, decided here or in another process", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const here = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [], base: [] });
  assert.equal(
    (await post(r.cloud, `/confirm/${here.proposal_id}/reject`, {}, alice.session)).status,
    200,
  );
  assert.deepEqual(r.decided, [`laptop:${here.proposal_id}:rejected`]);
  // Every kind of decision made here: confirmed, failed, expired, cancelled by a revocation.
  const ok = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [], base: [] });
  await confirm(r.cloud, ok.proposal_id, alice.session, alice.authenticator);
  const rules = JSON.stringify({ version: 1 });
  const taken = await r.submit(laptop, "line.create", { name: "taken", rules });
  r.cloud.control.createLine(alice.id, { name: "taken", rules });
  await confirm(r.cloud, taken.proposal_id, alice.session, alice.authenticator);
  const late = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [], base: [] });
  const phone = await r.device(alice.id, "phone");
  const fromPhone = await r.submit(phone, "device.lines", {
    device: phone.id,
    lines: [],
    base: [],
  });
  r.cloud.control.revokeDevice(phone.id);
  r.advance(15 * 60_000);
  r.cloud.proposals.sweep();
  const told = r.decided.length;
  assert.equal(told, 5, r.decided.join("\n"));
  assert.ok(r.decided.some((d) => d.startsWith(`laptop:${late.proposal_id}:expired`)));
  assert.ok(r.decided.some((d) => d.startsWith(`phone:${fromPhone.proposal_id}:cancelled`)));
  r.cloud.proposals.announceDecided();
  assert.equal(r.decided.length, told, "none told again");
  // Another process decides (a direct write, as the reset command makes): the timer tells it.
  const there = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [], base: [] });
  const { openDatabase } = await import("@fluxvita/batolin/src/sqlite.ts");
  const { CONTROL_MIGRATIONS } = await import("../src/storage.ts");
  const other = openDatabase(join(r.cloud.dataDir, "control.db"), {
    migrations: CONTROL_MIGRATIONS,
  });
  other
    .prepare(
      "UPDATE proposals SET state = 'cancelled', reason = 'passkey_reset', decided = ? WHERE id = ?",
    )
    .run(r.clock(), there.proposal_id);
  other.close();
  const expected = `laptop:${there.proposal_id}:cancelled:passkey_reset`;
  for (let i = 0; i < 50 && !r.decided.includes(expected); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(r.decided.includes(expected), "told by the cloud's own polling");
  assert.equal(r.decided.filter((d) => d === expected).length, 1);
});

// Fails if a line.create proposal does not carry devices_shown (each bound device's name and
// whether it is revoked, when proposed), its page does not list what the rules give by name with
// the bound device's name and check code (an unbound source as the inbound channels'), or a
// bound device revoked before the confirmation does not make it fail with not_allowed.
test("line.create: devices_shown, the page lists what is given by name, rechecked at confirmation", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const rules = JSON.stringify({
    version: 2,
    sources: { gh: { publish: ["t.gh.>"] }, hook: { publish: ["t.hook.>"] } },
    star: { hub: "orch" },
    devices: [{ device: phone.id, match: ["orch", "gh"] }],
  });
  const made = await r.submit(laptop, "line.create", { name: "team", rules });
  const content = r.cloud.proposals.get(made.proposal_id)?.content;
  assert.equal(content?.kind, "line.create");
  assert.deepEqual((content?.params as { devices_shown?: unknown } | undefined)?.devices_shown, [
    { device: phone.id, name: "phone", revoked: false },
  ]);
  const page = (await get(r.cloud, `/confirm/${made.proposal_id}`, alice.session)).body;
  const { checkCode } = await import("@fluxvita/batolin/src/hub/device/register.ts");
  assert.match(page, /The hub <code>orch<\/code>; bound to “phone”/);
  assert.match(
    page,
    /The source <code>gh<\/code> publishes to <code>t\.gh\.&gt;<\/code>; bound to “phone”/,
  );
  assert.match(page, /The source <code>hook<\/code>.*only an inbound channel can use it/);
  assert.ok(page.includes(checkCode(phone.id)), "the bound device's check code");
  // The bound device revoked before the confirmation: it fails, nothing created.
  r.cloud.control.revokeDevice(phone.id);
  const done = await confirm(r.cloud, made.proposal_id, alice.session, alice.authenticator);
  assert.equal(done.status, 409, "confirmed, but it could not be done");
  assert.deepEqual(
    {
      state: r.cloud.proposals.get(made.proposal_id)?.state,
      reason: r.cloud.proposals.get(made.proposal_id)?.reason,
    },
    { state: "failed", reason: "not_allowed" },
  );
  assert.equal(r.cloud.control.snapshot("team"), null);
});

// Fails if a line.create submitted by a device does not say on its page that the device joins
// the line (5.10 joining), or one made on the page says a device does.
test("line.create's page: the device that submitted it joins", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const fromDevice = r.cloud.proposals.create(
    { kind: "line.create", params: { name: "team", rules: '{"version": 1}' } },
    { user: alice.id, device: laptop.id },
  );
  // A public deployment says nothing of who confirms (its page is the way): no confirm_by.
  assert.equal("confirm_by" in fromDevice, false);
  const page = (await get(r.cloud, `/confirm/${fromDevice.proposal_id}`, alice.session)).body;
  assert.match(page, /<dt>Joins it<\/dt>/);
  assert.match(page, /“laptop”/);
  const fromPage = r.cloud.proposals.create(
    { kind: "line.create", params: { name: "other", rules: '{"version": 1}' } },
    { user: alice.id, device: null },
  );
  const plain = (await get(r.cloud, `/confirm/${fromPage.proposal_id}`, alice.session)).body;
  assert.doesNotMatch(plain, /Joins it/);
});

// Fails if the joining device's name reaches the page unescaped: markup, or bidi controls that
// could reorder what the page says (5.10: names shown as they are, invisible characters visible).
test("line.create's page: a hostile device name in joining is escaped", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  // A device whose name is hostile: as the hub records it when the proposal is made.
  const evil = "<script>alert(1)</script>‮box";
  const laptop = await r.device(alice.id, evil);
  const made = r.cloud.proposals.create(
    { kind: "line.create", params: { name: "team", rules: '{"version": 1}' } },
    { user: alice.id, device: laptop.id },
  );
  const page = (await get(r.cloud, `/confirm/${made.proposal_id}`, alice.session)).body;
  const start = page.indexOf("<dt>Joins it</dt>");
  assert.ok(start >= 0);
  const row = page.slice(start, page.indexOf("</dd>", start));
  assert.doesNotMatch(row, /<script>/);
  assert.doesNotMatch(row, /‮/);
  assert.match(row, /&lt;script&gt;/);
});

// Fails if the devices page does not carry the device's lines as the page shows them (0029
// base), the form's proposal does not keep them, or its confirmation page does not say what the
// device joins and leaves (its names unregistered on a line it leaves).
test("device.lines from the page: its base; will join, will leave", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  for (const name of ["alpha", "beta", "gamma"]) {
    r.cloud.control.createLine(alice.id, { name, rules: JSON.stringify({ version: 1 }) });
  }
  r.cloud.control.setDeviceLines(laptop.id, ["alpha", "beta"]);
  const page = (await get(r.cloud, "/devices", alice.session)).body;
  assert.match(page, /name="base" value="alpha"/);
  assert.match(page, /name="base" value="beta"/);
  assert.doesNotMatch(page, /name="base" value="gamma"/);
  const made = await form(
    r.cloud,
    "/devices/lines",
    [
      ["device", laptop.id],
      ["lines", "alpha"],
      ["lines", "gamma"],
      ["base", "alpha"],
      ["base", "beta"],
    ],
    alice.session,
  );
  assert.equal(made.status, 303, made.body);
  const id = idOf(made.location);
  const params = r.cloud.proposals.get(id)?.content.params as Record<string, unknown>;
  assert.deepEqual(params["base"], ["alpha", "beta"]);
  const confirm = (await get(r.cloud, `/confirm/${id}`, alice.session)).body;
  assert.match(confirm, /<dt>Will join<\/dt><dd><ul><li><code>gamma<\/code><\/li><\/ul><\/dd>/);
  assert.match(confirm, /<dt>Will leave<\/dt><dd><ul><li><code>beta<\/code><\/li><\/ul>/);
  assert.match(confirm, /names are unregistered/);
});
