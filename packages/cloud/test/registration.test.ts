// Registering devices end to end (5.1, 5.10): device_authorization with a proof by the device's
// own key, the user code entered at /device (counted and locked when wrong), the device.approve
// page with its check code, first trust, the token by grant_type device_code (pending, slow_down,
// once), revival, and the join key grant (taken once, its bound name, its user admitted).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { OFFLINE_LIMIT_MS } from "@fluxvita/batolin/src/hub/device/auth.ts";
import { checkCode, USER_CODE_ALPHABET } from "@fluxvita/batolin/src/hub/device/register.ts";
import { FakeDevice } from "@fluxvita/batolin/test/hub/fake-device.ts";
import type { Cloud } from "../src/cloud.ts";
import { sessionHash } from "../src/web/accounts.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import { FakeAuthenticator } from "./fake-authenticator.ts";
import { confirm, get, ORIGIN, post, rig } from "./proposal-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;
const AUTHORIZE = `${ORIGIN}/oauth/device_authorization`;
const TOKEN = `${ORIGIN}/oauth/token`;
const DEVICE_CODE = "urn:ietf:params:oauth:grant-type:device_code";
const JOIN_KEY = "urn:batolin:params:oauth:grant-type:join_key";

async function oauth(
  cloud: Cloud,
  path: string,
  fields: Record<string, string>,
  dpop: string | null,
  headers: Record<string, string> = {},
) {
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(dpop === null ? {} : { dpop }),
      ...headers,
    },
    body: new URLSearchParams(fields),
  });
  return {
    status: res.status,
    headers: res.headers,
    body: (await res.json()) as Record<string, unknown>,
  };
}

/** device_authorization for a fake device, with a proof by its key (or `signer`'s). */
async function authorize(
  r: Rig,
  d: FakeDevice,
  name = "laptop",
  o: {
    signer?: FakeDevice;
    fields?: Record<string, string>;
    headers?: Record<string, string>;
  } = {},
) {
  return oauth(
    r.cloud,
    "/oauth/device_authorization",
    { client_id: "batolin", device_jwk: JSON.stringify(d.jwk), device_name: name, ...o.fields },
    await (o.signer ?? d).proof({ htm: "POST", htu: AUTHORIZE }),
    o.headers,
  );
}

async function poll(r: Rig, d: FakeDevice, deviceCode: string) {
  return oauth(
    r.cloud,
    "/oauth/token",
    { grant_type: DEVICE_CODE, device_code: deviceCode, client_id: "batolin" },
    await d.proof({ htm: "POST", htu: TOKEN }),
  );
}

/** A form POST of /device as a browser sends it. */
async function enter(
  cloud: Cloud,
  code: string,
  session: string,
  headers: Record<string, string> = {},
) {
  const res = await fetch(`http://127.0.0.1:${cloud.port}/device`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${SESSION_COOKIE}=${session}`,
      origin: ORIGIN,
      ...headers,
    },
    body: new URLSearchParams({ user_code: code }),
    redirect: "manual",
  });
  return { status: res.status, location: res.headers.get("location"), body: await res.text() };
}

const proposalOf = (location: string | null) => {
  const m = /^\/confirm\/([A-Za-z0-9_-]{22})$/.exec(location ?? "");
  assert.ok(m, `not a confirmation page: ${location}`);
  return m[1] as string;
};

// Fails if device_authorization does not answer as RFC 8628 and 5.10 give it, keeps the device
// code in the clear, or takes a request whose proof is not by device_jwk's key, another client,
// a key that is not a public P-256 one, a name that is blank, long or not all visible, or a key
// revoked or registered already.
test("device_authorization: the device's own proof; its answer; what it refuses", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const d = await FakeDevice.create(r.clock);
  const ok = await authorize(r, d);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const userCode = ok.body["user_code"] as string;
  assert.match(userCode, new RegExp(`^[${USER_CODE_ALPHABET}]{4}-[${USER_CODE_ALPHABET}]{4}$`));
  assert.equal(ok.body["verification_uri"], `${ORIGIN}/device`);
  assert.equal(ok.body["verification_uri_complete"], `${ORIGIN}/device?user_code=${userCode}`);
  assert.equal(ok.body["expires_in"], 600);
  assert.equal(ok.body["interval"], 5);
  const deviceCode = ok.body["device_code"] as string;
  assert.match(deviceCode, /^[A-Za-z0-9_-]{43}$/);
  const row = r.cloud.stores.control.prepare("SELECT * FROM device_authorizations").get() as Record<
    string,
    unknown
  >;
  assert.equal(
    row["device_code_hash"],
    createHash("sha256").update(deviceCode).digest("base64url"),
  );
  assert.equal(row["device"], d.id);
  assert.ok(!JSON.stringify(row).includes(deviceCode), "only its hash");
  const other = await FakeDevice.create(r.clock);
  const bad: [string, Promise<{ status: number; body: Record<string, unknown> }>, string][] = [
    ["a proof by another key", authorize(r, d, "laptop", { signer: other }), "invalid_dpop_proof"],
    ["another client", authorize(r, d, "laptop", { fields: { client_id: "x" } }), "invalid_client"],
    [
      "a private key",
      authorize(r, d, "laptop", { fields: { device_jwk: JSON.stringify(d.privateJwk) } }),
      "invalid_request",
    ],
    ["a blank name", authorize(r, d, "  "), "invalid_request"],
    ["65 bytes", authorize(r, d, "x".repeat(65)), "invalid_request"],
    ["an invisible character", authorize(r, d, "lap​top"), "invalid_request"],
  ];
  for (const [what, p, error] of bad) assert.equal((await p).body["error"], error, what);
  const noProof = await oauth(
    r.cloud,
    "/oauth/device_authorization",
    { client_id: "batolin", device_jwk: JSON.stringify(d.jwk), device_name: "x" },
    null,
  );
  assert.equal(noProof.body["error"], "invalid_dpop_proof");
  // A key registered and valid, or revoked: refused, saying which.
  const known = await r.device(alice.id, "known");
  r.cloud.deviceAuth.issue(known.id); // registered, and given a token
  assert.equal((await authorize(r, known)).body["batolin_error"], "not_allowed");
  r.cloud.control.revokeDevice(known.id);
  assert.equal((await authorize(r, known)).body["batolin_error"], "revoked");
});

// Fails if device_authorization is not limited per source address (the connection's, or the
// configured header's last value), or one address's flood limits another.
test("device_authorization: 10 a minute per source address (a guardrail)", async (t) => {
  const r = await rig(t, { clientIpHeader: "x-forwarded-for" });
  const from = (ip: string) => ({ "x-forwarded-for": `198.51.100.7, ${ip}` });
  for (let i = 0; i < 10; i++) {
    const d = await FakeDevice.create(r.clock);
    assert.equal(
      (await authorize(r, d, "x", { headers: from("203.0.113.1") })).status,
      200,
      `${i}`,
    );
  }
  const eleventh = await authorize(r, await FakeDevice.create(r.clock), "x", {
    headers: from("203.0.113.1"),
  });
  assert.equal(eleventh.status, 429);
  assert.equal(eleventh.body["error"], "temporarily_unavailable", "slow_down is the token's");
  assert.equal(eleventh.body["batolin_error"], "limit_reached");
  assert.equal(eleventh.headers.get("retry-after"), "60");
  // Another address (the last value counts, not the first), and the next minute.
  assert.equal(
    (await authorize(r, await FakeDevice.create(r.clock), "x", { headers: from("203.0.113.2") }))
      .status,
    200,
  );
  r.advance(60_000);
  assert.equal(
    (await authorize(r, await FakeDevice.create(r.clock), "x", { headers: from("203.0.113.1") }))
      .status,
    200,
  );
});

// Fails if a GET of the verification address makes anything, a right code does not lead to a
// device.approve proposal named as the device named itself (its page with the check code and the
// warning), or the device's token is not given once, after confirmation only, with pending and
// slow_down before; or if the user's other devices are not told and the new one is.
test("the device code flow: code entered, proposal confirmed, token given once", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const d = await FakeDevice.create(r.clock);
  const started = await authorize(r, d, "build-box");
  const userCode = started.body["user_code"] as string;
  const deviceCode = started.body["device_code"] as string;
  const prefilled = await get(
    r.cloud,
    `/device?user_code=${userCode.toLowerCase()}`,
    alice.session,
  );
  assert.equal(prefilled.status, 200);
  assert.ok(prefilled.body.includes(`value="${userCode}"`), "prefilled, as shown");
  assert.equal(
    (r.cloud.stores.control.prepare("SELECT count(*) AS n FROM proposals").get() as { n: number })
      .n,
    0,
    "a GET makes nothing",
  );
  assert.equal((await poll(r, d, deviceCode)).body["error"], "authorization_pending");
  // Polled again too soon: slow_down, and the interval grows.
  const fast = await poll(r, d, deviceCode);
  assert.equal(fast.body["error"], "slow_down");
  r.advance(10_000);
  // Entered (case and hyphen ignored): the proposal, then its page.
  const entered = await enter(r.cloud, userCode.replace("-", "").toLowerCase(), alice.session);
  assert.equal(entered.status, 303, entered.body);
  const id = proposalOf(entered.location);
  const content = r.cloud.proposals.get(id)?.content;
  assert.equal(content?.kind, "device.approve");
  assert.deepEqual(content?.initiator, {
    user: "corp:alice",
    device: d.id,
    device_name: "build-box",
  });
  assert.equal(content?.kind === "device.approve" && content.params.device, d.id);
  const row = r.cloud.stores.control.prepare("SELECT expires FROM device_authorizations").get() as {
    expires: number;
  };
  assert.equal(content?.exp, Math.floor(row.expires / 1000), "as long as the device code");
  const page = (await get(r.cloud, `/confirm/${id}`, alice.session)).body;
  assert.ok(page.includes(checkCode(d.id)), "the check code");
  assert.match(page, /If this device is not in front of you, refuse/);
  assert.equal((await poll(r, d, deviceCode)).body["error"], "authorization_pending");
  r.advance(10_000);
  // Entered again by the same user: the same proposal.
  assert.equal(proposalOf((await enter(r.cloud, userCode, alice.session)).location), id);
  assert.equal((await confirm(r.cloud, id, alice.session, alice.authenticator)).status, 200);
  const given = await poll(r, d, deviceCode);
  assert.equal(given.status, 200, JSON.stringify(given.body));
  assert.equal(given.body["token_type"], "DPoP");
  assert.equal(given.body["device_id"], d.id);
  assert.equal(given.body["server_time"], r.clock());
  const token = given.body["access_token"] as string;
  const hs = await r.cloud.deviceAuth.authenticate({
    method: "GET",
    headersDistinct: {
      authorization: [`DPoP ${token}`],
      dpop: [await d.proof({ htu: "wss://batolin.example.com/v1/device", accessToken: token })],
    },
  });
  assert.deepEqual(hs.ok && [hs.device, hs.user], [d.id, alice.id], "the token works");
  r.advance(10_000);
  assert.equal((await poll(r, d, deviceCode)).body["error"], "invalid_grant", "once");
  // Recorded with its name; the user's other devices told, not itself.
  const recorded = r.cloud.stores.control
    .prepare("SELECT user, name FROM devices WHERE id = ?")
    .get(d.id);
  assert.deepEqual({ ...recorded }, { user: alice.id, name: "build-box" });
  const told = r.cloud.notices.noticesFor(laptop.id).at(-1);
  assert.deepEqual(
    [told?.["event"], told?.["device_name"], told?.["method"]],
    ["device.added", "build-box", "device_code"],
  );
  assert.deepEqual(r.cloud.notices.noticesFor(d.id), [], "not its own device.added");
  // Another key's proof for this code: refused.
  const imposter = await FakeDevice.create(r.clock);
  assert.equal((await poll(r, imposter, deviceCode)).body["error"], "invalid_dpop_proof");
});

// Fails if a refused or expired authorization still gives a token, or a code entered by one user
// can be taken over by another.
test("the device code flow: refused, expired, another user's code", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const d = await FakeDevice.create(r.clock);
  const started = await authorize(r, d);
  const code = started.body["user_code"] as string;
  const id = proposalOf((await enter(r.cloud, code, alice.session)).location);
  // Entered by bob after alice: a wrong code to him.
  assert.equal((await enter(r.cloud, code, bob.session)).status, 400);
  assert.equal((await post(r.cloud, `/confirm/${id}/reject`, {}, alice.session)).status, 200);
  assert.equal(
    (await poll(r, d, started.body["device_code"] as string)).body["error"],
    "access_denied",
  );
  const late = await FakeDevice.create(r.clock);
  const second = await authorize(r, late);
  r.advance(600_000);
  assert.equal(
    (await poll(r, late, second.body["device_code"] as string)).body["error"],
    "expired_token",
  );
  assert.equal(
    (await enter(r.cloud, second.body["user_code"] as string, alice.session)).status,
    400,
  );
});

// Fails if wrong user codes are not counted per user, per web session and per source address,
// each locked after 5 for 15 minutes; a new web session of the same user escaping the lock most
// of all.
test("wrong user codes: locked by user, session and source (a guardrail)", async (t) => {
  const r = await rig(t, { clientIpHeader: "x-forwarded-for" });
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const d = await FakeDevice.create(r.clock);
  const code = (await authorize(r, d)).body["user_code"] as string;
  const at = (ip: string) => ({ "x-forwarded-for": ip });
  for (let i = 0; i < 5; i++) {
    assert.equal((await enter(r.cloud, "BBBB-BBBB", alice.session, at("192.0.2.1"))).status, 400);
  }
  // The web session has its own lock too (it would hold one user's sessions apart from the user).
  const sessionLock = r.cloud.stores.control
    .prepare("SELECT locked_until FROM code_failures WHERE scope = 'session' AND key = ?")
    .get(sessionHash(alice.session)) as { locked_until: number } | undefined;
  assert.ok((sessionLock?.locked_until ?? 0) > r.clock(), "the session itself is locked");
  // Locked: the right code is not taken now, from a new session or another address either.
  assert.equal((await enter(r.cloud, code, alice.session, at("192.0.2.1"))).status, 429);
  const fresh = r.accounts.createSession(alice.id);
  assert.equal((await enter(r.cloud, code, fresh, at("192.0.2.9"))).status, 429, "a new session");
  // The address is locked too: bob from it waits; bob from elsewhere does not.
  assert.equal(
    (await enter(r.cloud, code, bob.session, at("192.0.2.1"))).status,
    429,
    "the address",
  );
  assert.equal((await enter(r.cloud, "CCCC-CCCC", bob.session, at("192.0.2.2"))).status, 400);
  // Still locked a minute short of a quarter of an hour; then alice may again.
  r.advance(14 * 60_000);
  assert.equal((await enter(r.cloud, code, alice.session, at("192.0.2.1"))).status, 429);
  r.advance(60_000);
  const later = await FakeDevice.create(r.clock);
  const again = (await authorize(r, later)).body["user_code"] as string;
  assert.equal((await enter(r.cloud, again, alice.session, at("192.0.2.1"))).status, 303);
});

// Fails if a user with no passkey cannot register the first one on the device.approve page and
// confirm with it (first trust).
test("first trust: the first passkey registered on the device's page, then confirmed", async (t) => {
  const r = await rig(t);
  const userId = r.accounts.login({
    issuer: "https://idp.example.com",
    subject: "carol",
    provider: "corp",
    displayName: "Carol",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const session = r.accounts.createSession(userId);
  const d = await FakeDevice.create(r.clock);
  const started = await authorize(r, d);
  const id = proposalOf(
    (await enter(r.cloud, started.body["user_code"] as string, session)).location,
  );
  const page = (await get(r.cloud, `/confirm/${id}`, session)).body;
  assert.match(page, /id="register-passkey"/, "register the first one here");
  assert.doesNotMatch(page, /id="confirm-proposal"/);
  const o = await post(r.cloud, "/passkeys/register/options", {}, session);
  const options = o.body as { challenge: string; rp: { id: string }; user: { id: string } };
  const a = new FakeAuthenticator();
  const response = a.create({
    challenge: options.challenge,
    rpId: options.rp.id,
    origin: ORIGIN,
    userId: options.user.id,
  });
  assert.equal((await post(r.cloud, "/passkeys/register", { response }, session)).status, 200);
  assert.match((await get(r.cloud, `/confirm/${id}`, session)).body, /id="confirm-proposal"/);
  assert.equal((await confirm(r.cloud, id, session, a)).status, 200);
  r.advance(5_000);
  assert.equal((await poll(r, d, started.body["device_code"] as string)).status, 200);
});

// Fails if a device offline past the limit is not revived for the same user (the same record,
// its lines kept), or is moved to another user.
test("revival: the same user gets the same record back; another user does not", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const d = await r.device(alice.id, "old-box");
  r.cloud.deviceAuth.issue(d.id); // registered, and given a token
  r.cloud.control.createLine(alice.id, { name: "team", rules: JSON.stringify({ version: 1 }) });
  r.cloud.control.setDeviceLines(d.id, ["team"]);
  r.advance(OFFLINE_LIMIT_MS + 1);
  const b2 = r.accounts.createSession(bob.id);
  // To bob: refused when performed, the record left alone.
  const toBob = await authorize(r, d, "new-name");
  const bobs = proposalOf((await enter(r.cloud, toBob.body["user_code"] as string, b2)).location);
  const refused = await confirm(r.cloud, bobs, b2, bob.authenticator);
  assert.equal(refused.status, 409);
  assert.equal(refused.body["reason"], "not_allowed");
  // The device polling learns why.
  const told = await poll(r, d, toBob.body["device_code"] as string);
  assert.deepEqual(
    [told.body["error"], told.body["batolin_error"]],
    ["access_denied", "not_allowed"],
  );
  // Revoked after it asked, before it is confirmed: refused when performed.
  const gone = await r.device(alice.id, "gone");
  r.cloud.deviceAuth.issue(gone.id); // registered, and given a token
  r.advance(OFFLINE_LIMIT_MS + 1);
  const a3 = r.accounts.createSession(alice.id);
  const asked = await authorize(r, gone, "gone");
  assert.equal(asked.status, 200, "offline past the limit: it may ask");
  r.cloud.control.revokeDevice(gone.id);
  const goneId = proposalOf((await enter(r.cloud, asked.body["user_code"] as string, a3)).location);
  const revoked = await confirm(r.cloud, goneId, a3, alice.authenticator);
  assert.equal(revoked.status, 409);
  assert.equal(revoked.body["reason"], "not_allowed");
  // To alice: revived, its name and lines as they were. Approved too late for its code first:
  // it is not taken for valid before it gets a token, so it may ask again.
  r.advance(5_000);
  const tooLate = await authorize(r, d, "new-name");
  const lateId = proposalOf(
    (await enter(r.cloud, tooLate.body["user_code"] as string, a3)).location,
  );
  assert.equal((await confirm(r.cloud, lateId, a3, alice.authenticator)).status, 200);
  r.advance(600_000);
  assert.equal(
    (await poll(r, d, tooLate.body["device_code"] as string)).body["error"],
    "expired_token",
  );
  const back = await authorize(r, d, "new-name");
  assert.equal(back.status, 200, "revived, no token yet: it may ask again");
  const id = proposalOf((await enter(r.cloud, back.body["user_code"] as string, a3)).location);
  assert.equal((await confirm(r.cloud, id, a3, alice.authenticator)).status, 200);
  assert.equal((await poll(r, d, back.body["device_code"] as string)).status, 200);
  const row = r.cloud.stores.control
    .prepare("SELECT user, name FROM devices WHERE id = ?")
    .get(d.id);
  assert.deepEqual({ ...row }, { user: alice.id, name: "old-box" });
  const notice = r.cloud.notices.pollNotices(0).notices.at(-1)?.notice;
  assert.equal(notice?.["device_name"], "old-box", "the notice gives the name it keeps");
  assert.deepEqual(r.cloud.control.linesOf(d.id), ["team"]);
});

/** A join key for alice, issued through the web and confirmed: the key. */
async function joinKey(r: Rig, u: Awaited<ReturnType<Rig["user"]>>, deviceName = "") {
  const res = await fetch(`http://127.0.0.1:${r.cloud.port}/join-keys/new`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${SESSION_COOKIE}=${u.session}`,
      origin: ORIGIN,
    },
    body: new URLSearchParams({ device_name: deviceName, expires_in: "3600" }),
    redirect: "manual",
  });
  const id = proposalOf(res.headers.get("location"));
  return (await confirm(r.cloud, id, u.session, u.authenticator)).body["join_key"] as string;
}

async function redeem(r: Rig, d: FakeDevice, key: string, name = "unattended") {
  return oauth(
    r.cloud,
    "/oauth/token",
    { grant_type: JOIN_KEY, join_key: key, device_jwk: JSON.stringify(d.jwk), device_name: name },
    await d.proof({ htm: "POST", htu: TOKEN }),
  );
}

// Fails if a join key does not register the device as its issuer's with a token, can be taken
// twice (two at once among them), or is spent by a refusal: a name other than the bound one, its
// user no longer admitted, a revoked key.
test("join_key: taken once, by the bound name, for an admitted user", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const key = await joinKey(r, alice);
  const [d1, d2] = [await FakeDevice.create(r.clock), await FakeDevice.create(r.clock)];
  const both = await Promise.all([redeem(r, d1, key), redeem(r, d2, key)]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 400], "two at once: one");
  const winner = both[0]?.status === 200 ? d1 : d2;
  const row = r.cloud.stores.control
    .prepare("SELECT user, name FROM devices WHERE id = ?")
    .get(winner.id);
  assert.deepEqual({ ...row }, { user: alice.id, name: "unattended" });
  const told = r.cloud.notices.noticesFor(laptop.id).at(-1);
  assert.deepEqual([told?.["event"], told?.["method"]], ["device.added", "join_key"]);
  assert.equal(
    (await redeem(r, await FakeDevice.create(r.clock), key)).body["error"],
    "invalid_grant",
  );
  // Bound to a name: another name is refused, and the key is not spent by it.
  const bound = await joinKey(r, alice, "ci-runner");
  const runner = await FakeDevice.create(r.clock);
  assert.equal((await redeem(r, runner, bound, "other")).body["error"], "invalid_grant");
  assert.equal((await redeem(r, runner, bound, " ci-runner ")).status, 200, "then the right one");
  // Not admitted: refused, the key left for later.
  const later = await joinKey(r, alice);
  r.admit([{ provider: "corp", account: "someone-else" }]);
  const box = await FakeDevice.create(r.clock);
  const refused = await redeem(r, box, later);
  assert.equal(refused.body["batolin_error"], "not_admitted");
  r.admit(undefined);
  // A revoked key: refused, the key not spent either.
  r.cloud.control.revokeDevice(laptop.id);
  assert.equal(
    (await redeem(r, laptop, later)).body["batolin_error"],
    "revoked",
    "as device_authorization",
  );
  assert.equal((await redeem(r, box, later)).status, 200, "the key was left");
  // A device of hers still valid: not registered twice, the key not spent.
  const twice = await joinKey(r, alice);
  const desk = await r.device(alice.id, "desk");
  r.cloud.deviceAuth.issue(desk.id); // registered, and given a token
  assert.equal((await redeem(r, desk, twice)).body["batolin_error"], "not_allowed");
  assert.equal((await redeem(r, await FakeDevice.create(r.clock), twice)).status, 200);
  // Past its hour: refused.
  const old = await joinKey(r, alice);
  r.advance(3_600_000);
  assert.equal(
    (await redeem(r, await FakeDevice.create(r.clock), old)).body["error"],
    "invalid_grant",
  );
});

// Fails if the cloud starts without saying client_ip_header is not set (the limits per address
// are then global behind a proxy), or says it when it is.
test("a warning at start without client_ip_header", async (t) => {
  const plain = await rig(t);
  assert.ok(plain.logs.some((l) => /warning: client_ip_header is not set/.test(l)));
  const configured = await rig(t, { clientIpHeader: "x-forwarded-for" });
  assert.ok(!configured.logs.some((l) => /client_ip_header/.test(l)));
});

// Fails if the check code is not the first 10 characters of the thumbprint's bytes in Crockford
// base32, as two groups of 5 (vectors computed apart from this code), or user codes are read
// otherwise than case, hyphens and spaces ignored.
test("the check code and the user code", async () => {
  const { readUserCode, showUserCode } = await import(
    "@fluxvita/batolin/src/hub/device/register.ts"
  );
  assert.equal(checkCode("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"), "000G4-0R40M");
  assert.equal(checkCode("__________________________________________8"), "ZZZZZ-ZZZZZ");
  assert.equal(checkCode("3ExETK_6Yg0_EP3s4mqsWqWIQs0kXT7vw9BdhKIRyWE"), "VH648-K5FZ9");
  assert.equal(readUserCode(" bcdf-ghjk "), "BCDFGHJK");
  assert.equal(readUserCode("BCDF GHJK"), "BCDFGHJK");
  assert.equal(readUserCode("BCDF-GHJA"), null, "a vowel is not in the alphabet");
  assert.equal(readUserCode("BCDF-GHJ"), null);
  assert.equal(showUserCode("BCDFGHJK"), "BCDF-GHJK");
});

// Fails if the device.approve page calls the device asking the user's (it names itself what it
// likes: "Alice's MacBook"), against the warning to refuse a device not at hand.
test("the device.approve page never calls the device yours", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const d = await FakeDevice.create(r.clock);
  const started = await authorize(r, d, "Alice's MacBook");
  const id = proposalOf(
    (await enter(r.cloud, started.body["user_code"] as string, alice.session)).location,
  );
  const page = (await get(r.cloud, `/confirm/${id}`, alice.session)).body;
  assert.doesNotMatch(page, /your device/i);
  assert.match(page, /Asked by the device below; it is not registered yet/);
  assert.match(page, /If this device was registered before, the lines it took part in are kept/);
});

// Fails if an expired device code stops answering expired_token because another device asked
// meanwhile, the device code grant takes a request without its client_id, a poll after
// slow_down is taken before the longer interval, or a proof is taken twice at
// device_authorization.
test("the device code: expired_token kept a while; client_id; the longer interval; replay", async (t) => {
  const r = await rig(t);
  const d = await FakeDevice.create(r.clock);
  const started = await authorize(r, d);
  const code = started.body["device_code"] as string;
  const noClient = await oauth(
    r.cloud,
    "/oauth/token",
    { grant_type: DEVICE_CODE, device_code: code },
    await d.proof({ htm: "POST", htu: TOKEN }),
  );
  assert.equal(noClient.body["error"], "invalid_client");
  assert.equal((await poll(r, d, code)).body["error"], "authorization_pending");
  assert.equal((await poll(r, d, code)).body["error"], "slow_down", "too soon");
  r.advance(6_000);
  assert.equal((await poll(r, d, code)).body["error"], "slow_down", "the interval is 10 s now");
  r.advance(15_000);
  assert.equal((await poll(r, d, code)).body["error"], "authorization_pending");
  r.advance(600_000);
  await authorize(r, await FakeDevice.create(r.clock));
  assert.equal(
    (await poll(r, d, code)).body["error"],
    "expired_token",
    "still, after another asked",
  );
  // The same proof twice at device_authorization.
  const e = await FakeDevice.create(r.clock);
  const proof = await e.proof({ htm: "POST", htu: AUTHORIZE });
  const fields = { client_id: "batolin", device_jwk: JSON.stringify(e.jwk), device_name: "e" };
  assert.equal((await oauth(r.cloud, "/oauth/device_authorization", fields, proof)).status, 200);
  assert.equal(
    (await oauth(r.cloud, "/oauth/device_authorization", fields, proof)).body["error"],
    "invalid_dpop_proof",
  );
});

// Fails if /device takes a POST from another site or from a user not admitted, or the login
// from the verification address forgets the user code.
test("/device: Origin, admission, the code kept through the login", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const d = await FakeDevice.create(r.clock);
  const code = (await authorize(r, d)).body["user_code"] as string;
  const anon = await get(r.cloud, `/device?user_code=${code}`, null);
  assert.equal(anon.status, 303);
  assert.equal(
    anon.headers.get("location"),
    `/login?next=${encodeURIComponent(`/device?user_code=${code}`)}`,
  );
  const foreign = await fetch(`http://127.0.0.1:${r.cloud.port}/device`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: `${SESSION_COOKIE}=${alice.session}`,
    },
    body: new URLSearchParams({ user_code: code }),
    redirect: "manual",
  });
  assert.equal(foreign.status, 403, "no Origin");
  r.admit([{ provider: "corp", account: "someone-else" }]);
  assert.equal((await enter(r.cloud, code, alice.session)).status, 403, "not admitted");
  r.admit(undefined);
  assert.equal((await enter(r.cloud, code, alice.session)).status, 303);
});

// Fails if IPv6 addresses are counted one by one (a host has a whole /64 to pick from) rather
// than by their /64.
test("source addresses: an IPv6 /64 counts as one", async (t) => {
  const r = await rig(t, { clientIpHeader: "x-forwarded-for" });
  for (let i = 0; i < 10; i++) {
    const ip = `2001:db8:7:9::${(i + 1).toString(16)}`;
    const ok = await authorize(r, await FakeDevice.create(r.clock), "x", {
      headers: { "x-forwarded-for": ip },
    });
    assert.equal(ok.status, 200, ip);
  }
  const same64 = await authorize(r, await FakeDevice.create(r.clock), "x", {
    headers: { "x-forwarded-for": "2001:db8:7:9:ffff::1" },
  });
  assert.equal(same64.status, 429, "the same /64");
  const other64 = await authorize(r, await FakeDevice.create(r.clock), "x", {
    headers: { "x-forwarded-for": "2001:db8:7:a::1" },
  });
  assert.equal(other64.status, 200, "another /64");
});

// Fails if a device that never got a token (approved too late for its code, its answer lost)
// cannot be approved again by the same user, may be by another, or if a device that got one can
// ask again; or if approving it again skips device.added or its notice cursor.
test("a device that never got a token is approved again by the same user only", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const laptop = await r.device(alice.id, "laptop");
  const d = await FakeDevice.create(r.clock);
  const first = await authorize(r, d, "late-box");
  const id = proposalOf(
    (await enter(r.cloud, first.body["user_code"] as string, alice.session)).location,
  );
  r.advance(596_000);
  assert.equal((await confirm(r.cloud, id, alice.session, alice.authenticator)).status, 200);
  r.advance(5_000);
  assert.equal(
    (await poll(r, d, first.body["device_code"] as string)).body["error"],
    "expired_token",
  );
  // Recorded, never given a token: it may ask again; another user approving is refused.
  const toBob = await authorize(r, d, "late-box");
  assert.equal(toBob.status, 200, JSON.stringify(toBob.body));
  const bobs = proposalOf(
    (await enter(r.cloud, toBob.body["user_code"] as string, bob.session)).location,
  );
  const refused = await confirm(r.cloud, bobs, bob.session, bob.authenticator);
  assert.equal(refused.body["reason"], "not_allowed");
  // Alice approves it again: overwritten, told, and its token given.
  const told = r.cloud.notices.noticesFor(laptop.id).length;
  r.advance(5_000);
  const again = await authorize(r, d, "late-box 2");
  const id2 = proposalOf(
    (await enter(r.cloud, again.body["user_code"] as string, alice.session)).location,
  );
  assert.equal((await confirm(r.cloud, id2, alice.session, alice.authenticator)).status, 200);
  const given = await poll(r, d, again.body["device_code"] as string);
  assert.equal(given.status, 200, JSON.stringify(given.body));
  const row = r.cloud.stores.control
    .prepare("SELECT user, name FROM devices WHERE id = ?")
    .get(d.id);
  assert.deepEqual({ ...row }, { user: alice.id, name: "late-box 2" }, "overwritten");
  assert.equal(r.cloud.notices.noticesFor(laptop.id).length, told + 1, "device.added again");
  assert.deepEqual(r.cloud.notices.noticesFor(d.id), [], "its cursor after its own notice");
  // It got a token now: asking again is refused.
  r.advance(5_000);
  assert.equal((await authorize(r, d, "late-box")).body["batolin_error"], "not_allowed");
});

// Fails if a key with two codes, both approved, gets a token for each: the second, made before
// the device got its token, gives none.
test("two codes for one key, both approved: one token", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const d = await FakeDevice.create(r.clock);
  const a = await authorize(r, d, "box");
  r.advance(1_000);
  const b = await authorize(r, d, "box");
  for (const started of [a, b]) {
    const id = proposalOf(
      (await enter(r.cloud, started.body["user_code"] as string, alice.session)).location,
    );
    assert.equal((await confirm(r.cloud, id, alice.session, alice.authenticator)).status, 200);
  }
  r.advance(5_000);
  assert.equal((await poll(r, d, b.body["device_code"] as string)).status, 200);
  r.advance(1_000);
  assert.equal((await poll(r, d, a.body["device_code"] as string)).body["error"], "invalid_grant");
});

// Fails if device_authorization takes a parameter given twice, or counts an IPv4-mapped address
// apart from the IPv4 address it is.
test("device_authorization: a parameter twice; IPv4-mapped counted as IPv4", async (t) => {
  const r = await rig(t, { clientIpHeader: "x-forwarded-for" });
  const d = await FakeDevice.create(r.clock);
  const res = await fetch(`http://127.0.0.1:${r.cloud.port}/oauth/device_authorization`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      dpop: await d.proof({ htm: "POST", htu: AUTHORIZE }),
    },
    body: `client_id=batolin&client_id=batolin&device_jwk=${encodeURIComponent(JSON.stringify(d.jwk))}&device_name=x`,
  });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as Record<string, unknown>)["error"], "invalid_request");
  for (let i = 0; i < 10; i++) {
    const ip = i % 2 === 0 ? "203.0.113.5" : "::ffff:203.0.113.5";
    const ok = await authorize(r, await FakeDevice.create(r.clock), "x", {
      headers: { "x-forwarded-for": ip },
    });
    assert.equal(ok.status, 200, `${i}`);
  }
  const eleventh = await authorize(r, await FakeDevice.create(r.clock), "x", {
    headers: { "x-forwarded-for": "::ffff:203.0.113.5" },
  });
  assert.equal(eleventh.status, 429, "one address, however written");
});

// Fails if a device_jwk that is not exactly a P-256 public key in its canonical spelling is
// taken (0028, as a DPoP proof's header): a coordinate whose unused bits are set (the same key
// to node:crypto, another thumbprint) or another member; refused as the request's own
// (invalid_request), not later as the proof's.
test("device_authorization: device_jwk exactly a canonical public key", async (t) => {
  const r = await rig(t);
  const d = await FakeDevice.create(r.clock);
  for (const [what, jwk] of [
    ["a loosely spelled x", { ...d.jwk, x: loose(d.jwk.x as string) }],
    ["a loosely spelled y", { ...d.jwk, y: loose(d.jwk.y as string) }],
    ["another member", { ...d.jwk, use: "sig" }],
  ] as const) {
    const res = await authorize(r, d, "laptop", { fields: { device_jwk: JSON.stringify(jwk) } });
    assert.equal(res.status, 400, what);
    assert.equal(res.body["error"], "invalid_request", what);
  }
});

/** A coordinate with its last character's unused bits set: the same bytes, another spelling. */
function loose(c: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return `${c.slice(0, -1)}${alphabet[alphabet.indexOf(c.at(-1) as string) ^ 1]}`;
}
