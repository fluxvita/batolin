// Proposals end to end (5.1, 5.10): a device's signed submission, the content fixed in RFC 8785
// form, the confirmation page seen only by who may confirm it, the passkey challenge bound to the
// content, the proposal and the web session, the state changed once together with the operation,
// a failed operation rejected, a revoked device's proposals void, expiry, and refusal.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@batolin/local/src/sqlite.ts";
import { type Cloud, startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { ControlError } from "../src/control/errors.ts";
import { ControlPlane } from "../src/control/plane.ts";
import { canonicalize } from "../src/proposals/jcs.ts";
import { DECIDED_KEEP_MS, PROPOSAL_MS, Proposals } from "../src/proposals/proposals.ts";
import { CONTROL_MIGRATIONS } from "../src/storage.ts";
import { Accounts, sessionHash } from "../src/web/accounts.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import { CHALLENGE_MS, PasskeyStore } from "../src/web/passkey-store.ts";
import { FakeAuthenticator, type Faults } from "./fake-authenticator.ts";
import { FakeDevice } from "./fake-device.ts";

const ORIGIN = "https://batolin.example.com";
type T = { after: (fn: () => void | Promise<void>) => void };

async function rig(t: T) {
  const dir = mkdtempSync(join(tmpdir(), "bl-proposals-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      data_dir: join(dir, "data"),
      listen: { host: "127.0.0.1", port: 0 },
      origin: ORIGIN,
      providers: [
        {
          id: "corp",
          kind: "oidc",
          issuer: "https://idp.example.com",
          client_id: "c",
          client_secret_env: "S",
        },
      ],
    }),
  );
  let now = Date.now();
  const logs: string[] = [];
  const cloud = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
    configFile: file,
    log: (l) => logs.push(l),
    now: () => now,
    secrets: new Map([["corp", "s"]]),
  });
  t.after(() => cloud.close());
  const clock = () => now;
  const accounts = new Accounts(cloud.stores.control, clock);
  const store = new PasskeyStore(cloud.stores.control, clock);
  const decided: string[] = [];
  const devices = new Map<string, string>();
  const tag = (device: string) => devices.get(device) ?? device;
  cloud.proposals.onDecided((device, id, d) =>
    decided.push(`${tag(device)}:${id}:${d.state}${d.reason === undefined ? "" : `:${d.reason}`}`),
  );
  /** A user with a session and a registered passkey. */
  const user = async (subject: string) => {
    const id = accounts.login({
      issuer: "https://idp.example.com",
      subject,
      provider: "corp",
      displayName: `User ${subject}`,
      email: null,
      emailVerified: false,
      orgs: [],
    });
    const session = accounts.createSession(id);
    const authenticator = new FakeAuthenticator();
    const o = await post(cloud, "/passkeys/register/options", {}, session);
    const options = o.body as { challenge: string; rp: { id: string }; user: { id: string } };
    const response = authenticator.create({
      challenge: options.challenge,
      rpId: options.rp.id,
      origin: ORIGIN,
      userId: options.user.id,
    });
    const done = await post(cloud, "/passkeys/register", { response }, session);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return { id, session, authenticator };
  };
  /** A device of the user, by a fake device's key. */
  const device = async (userId: string, name: string) => {
    const d = await FakeDevice.create(clock);
    cloud.control.addDevice({ id: d.id, user: userId, name });
    devices.set(d.id, name);
    return d;
  };
  /** A submission's payload with the claims 5.10 asks for, for `kind` and `params`. */
  const payload = (kind: string, params: unknown, extra: Record<string, unknown> = {}) => {
    const iat = Math.floor(now / 1000);
    return {
      kind,
      params,
      aud: ORIGIN,
      iat,
      exp: iat + 900,
      jti: createHash("sha256").update(`${Math.random()}`).digest("base64url"),
      ...extra,
    };
  };
  const submit = async (d: FakeDevice, kind: string, params: unknown) =>
    cloud.proposals.submitProposal(d.id, await d.submission(payload(kind, params)));
  return {
    cloud,
    dir,
    accounts,
    store,
    logs,
    clock,
    decided,
    user,
    device,
    payload,
    submit,
    advance: (ms: number) => (now += ms),
  };
}

async function post(
  cloud: Cloud,
  path: string,
  body: unknown,
  session: string | null,
  origin: string | null = ORIGIN,
) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (session !== null) headers["cookie"] = `${SESSION_COOKIE}=${session}`;
  if (origin !== null) headers["origin"] = origin;
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function get(cloud: Cloud, path: string, session: string | null) {
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`, {
    headers: session === null ? {} : { cookie: `${SESSION_COOKIE}=${session}` },
    redirect: "manual",
  });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

/** The page's script: options, then the authenticator's assertion over them. */
async function assertion(
  cloud: Cloud,
  id: string,
  session: string,
  a: FakeAuthenticator,
  f: Faults = {},
) {
  const o = await post(cloud, `/confirm/${id}/options`, {}, session);
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const options = o.body as { challenge: string; rpId: string };
  return a.get({ challenge: options.challenge, rpId: options.rpId, origin: ORIGIN }, f);
}

async function confirm(
  cloud: Cloud,
  id: string,
  session: string,
  a: FakeAuthenticator,
  f: Faults = {},
) {
  const response = await assertion(cloud, id, session, a, f);
  return post(cloud, `/confirm/${id}`, { response }, session);
}

const revokedAt = (cloud: Cloud, device: string) =>
  (
    cloud.stores.control.prepare("SELECT revoked_at FROM devices WHERE id = ?").get(device) as {
      revoked_at: string | null;
    }
  ).revoked_at;

/** The ControlError a submission was refused with, by its code. */
async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ControlError) return err.code;
    throw err;
  }
  return "accepted";
}

// Fails if the content is not the proposal object of 5.10 in RFC 8785 form, fixed, with its
// hash; or the answer lacks the id and the page's address.
test("a device's submission: the content fixed as 5.10's object", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const made = await r.submit(laptop, "device.revoke", { device: phone.id });
  assert.match(made.proposal_id, /^[A-Za-z0-9_-]{22}$/, "128 random bits");
  assert.equal(made.confirm_url, `${ORIGIN}/confirm/${made.proposal_id}`);
  const row = r.cloud.stores.control
    .prepare("SELECT content, user_id, state FROM proposals WHERE id = ?")
    .get(made.proposal_id) as Record<string, string>;
  const content = JSON.parse(row["content"] as string);
  const created = Math.floor(r.clock() / 1000);
  assert.deepEqual(content, {
    v: 1,
    proposal_id: made.proposal_id,
    kind: "device.revoke",
    params: { device: phone.id, device_name: "phone" },
    initiator: { user: alice.id, device: laptop.id, device_name: "laptop" },
    created,
    exp: Math.floor((r.clock() + PROPOSAL_MS) / 1000),
    origin: ORIGIN,
  });
  assert.equal(row["content"], canonicalize(content), "RFC 8785 form");
  assert.equal(
    r.cloud.proposals.get(made.proposal_id)?.contentHash,
    createHash("sha256")
      .update(row["content"] as string)
      .digest("base64url"),
    "the hash is the content's",
  );
  assert.equal(row["user_id"], alice.id);
  assert.equal(row["state"], "pending");
  assert.deepEqual(r.cloud.proposals.proposalState(laptop.id, made.proposal_id), {
    state: "pending",
  });
  // A submission valid for less than 15 minutes: the proposal no longer than it (5.10).
  const short = await r.cloud.proposals.submitProposal(
    laptop.id,
    await laptop.submission(
      r.payload("device.lines", { device: phone.id, lines: [] }, { exp: created + 120 }),
    ),
  );
  const shortContent = JSON.parse(
    (
      r.cloud.stores.control
        .prepare("SELECT content FROM proposals WHERE id = ?")
        .get(short.proposal_id) as { content: string }
    ).content,
  );
  assert.equal(shortContent.exp, created + 120);
  r.advance(120_000);
  assert.equal(r.cloud.proposals.proposalState(laptop.id, short.proposal_id).state, "expired");
  assert.equal(r.cloud.proposals.proposalState(laptop.id, made.proposal_id).state, "pending");
});

// Fails if a submission is taken that is not signed with ES256 by the connection's device key,
// is for another cloud, lives too long or has expired, repeats a jti, or asks for what a device
// may not; or if the refusal's code is not the one 5.10 gives.
test("a device's submission: the JWS and its payload checked", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const bobs = await r.device(bob.id, "bobs");
  const revoke = { device: phone.id };
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const p = r.payload("device.revoke", revoke);
  const none = `${b64({ alg: "none", typ: "batolin-proposal+jwt", jwk: laptop.jwk })}.${b64(p)}.`;
  const { SignJWT } = await import("jose");
  const hs256 = await new SignJWT(r.payload("device.revoke", revoke))
    .setProtectedHeader({ alg: "HS256", typ: "batolin-proposal+jwt", jwk: laptop.jwk })
    .sign(new Uint8Array(32).fill(1));
  const cases: [string, () => Promise<unknown>, string][] = [
    ["alg none", async () => r.cloud.proposals.submitProposal(laptop.id, none), "bad_credential"],
    ["HS256", async () => r.cloud.proposals.submitProposal(laptop.id, hs256), "bad_credential"],
    [
      "typ JWT",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await laptop.submission(r.payload("device.revoke", revoke), { typ: "JWT" }),
        ),
      "bad_credential",
    ],
    [
      "no typ",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await laptop.submission(r.payload("device.revoke", revoke), { typ: null }),
        ),
      "bad_credential",
    ],
    [
      "typ in capitals with application/ (jose would take it)",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await laptop.submission(r.payload("device.revoke", revoke), {
            typ: "APPLICATION/BATOLIN-PROPOSAL+JWT",
          }),
        ),
      "bad_credential",
    ],
    [
      "typ dpop+jwt (another JWT the device signs)",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await laptop.submission(r.payload("device.revoke", revoke), { typ: "dpop+jwt" }),
        ),
      "bad_credential",
    ],
    [
      "another device's key, valid itself",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await phone.submission(r.payload("device.revoke", revoke)),
        ),
      "bad_credential",
    ],
    [
      "the device's key in the header, signed by another",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await phone.submission(r.payload("device.revoke", revoke), { jwk: laptop.jwk }),
        ),
      "bad_credential",
    ],
    [
      "aud another cloud",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await laptop.submission(
            r.payload("device.revoke", revoke, { aud: "https://other.example" }),
          ),
        ),
      "bad_request",
    ],
    [
      "exp more than 15 minutes after iat",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await laptop.submission(
            r.payload("device.revoke", revoke, { exp: Math.floor(r.clock() / 1000) + 901 }),
          ),
        ),
      "bad_request",
    ],
    [
      "expired",
      async () =>
        r.cloud.proposals.submitProposal(
          laptop.id,
          await laptop.submission(
            r.payload("device.revoke", revoke, {
              iat: Math.floor(r.clock() / 1000) - 600,
              exp: Math.floor(r.clock() / 1000) - 1,
            }),
          ),
        ),
      "bad_request",
    ],
    ["passkey.add from a device", async () => r.submit(laptop, "passkey.add", {}), "not_allowed"],
    [
      "device.approve from a device",
      async () => r.submit(laptop, "device.approve", {}),
      "not_allowed",
    ],
    ["join_key.issue: not yet", async () => r.submit(laptop, "join_key.issue", {}), "bad_request"],
    [
      "an unknown param",
      async () => r.submit(laptop, "device.revoke", { ...revoke, x: 1 }),
      "bad_request",
    ],
    [
      "another user's device",
      async () => r.submit(laptop, "device.revoke", { device: bobs.id }),
      "not_found",
    ],
    [
      "first rules that give more",
      async () =>
        r.submit(laptop, "line.create", {
          name: "team",
          rules: JSON.stringify({ version: 1, star: { hub: "orch" } }),
        }),
      "not_allowed",
    ],
    [
      "a line not the user's",
      async () => r.submit(laptop, "device.lines", { ...revoke, lines: ["nope"] }),
      "not_allowed",
    ],
  ];
  for (const [what, attempt, code] of cases) assert.equal(await refusal(attempt()), code, what);
  // iat more than 60 s ahead: it would keep its jti for longer than 15 minutes.
  assert.equal(
    await refusal(
      r.cloud.proposals.submitProposal(
        laptop.id,
        await laptop.submission(
          r.payload("device.revoke", revoke, {
            iat: Math.floor(r.clock() / 1000) + 61,
            exp: Math.floor(r.clock() / 1000) + 61 + 300,
          }),
        ),
      ),
    ),
    "bad_request",
  );
  // Rules with a lone surrogate: valid JSON, not valid Unicode, so never canonical. Refused,
  // and its jti not spent on it.
  const lone = await laptop.submission(
    r.payload("line.create", {
      name: "odd",
      rules: `{"version":1,"$comment":"x${String.fromCharCode(0xd800)}y"}`,
    }),
  );
  for (const attempt of ["first", "again"]) {
    try {
      await r.cloud.proposals.submitProposal(laptop.id, lone);
      assert.fail("taken");
    } catch (err) {
      assert.ok(err instanceof ControlError, String(err));
      assert.equal(err.code, "bad_request", attempt);
      assert.doesNotMatch(err.message, /submitted already/, attempt);
    }
  }
  // A jti once: the same submission again is refused.
  const once = await laptop.submission(r.payload("device.revoke", revoke));
  await r.cloud.proposals.submitProposal(laptop.id, once);
  assert.equal(await refusal(r.cloud.proposals.submitProposal(laptop.id, once)), "bad_request");
  // A line name in use, whose not said.
  r.cloud.control.createLine(bob.id, { name: "taken", rules: JSON.stringify({ version: 1 }) });
  assert.equal(
    await refusal(
      r.submit(laptop, "line.create", { name: "taken", rules: JSON.stringify({ version: 1 }) }),
    ),
    "line_taken",
  );
  // A line that is someone else's.
  assert.equal(
    await refusal(r.submit(laptop, "device.lines", { device: laptop.id, lines: ["taken"] })),
    "not_allowed",
  );
  // A revoked device submits nothing.
  r.cloud.control.revokeDevice(phone.id);
  assert.equal(
    await refusal(r.submit(phone, "device.lines", { device: phone.id, lines: [] })),
    "bad_credential",
  );
});

// Fails if proposal.get answers for another device's proposal, or a proposal past its time is
// still pending to it.
test("proposal.get: the device's own, expired when past its time", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const made = await r.submit(laptop, "device.lines", { device: phone.id, lines: [] });
  const state = (d: FakeDevice, id: unknown) => {
    try {
      return r.cloud.proposals.proposalState(d.id, id).state;
    } catch (err) {
      return (err as ControlError).code;
    }
  };
  assert.equal(state(laptop, made.proposal_id), "pending");
  assert.equal(state(phone, made.proposal_id), "not_found", "another device's");
  assert.equal(state(laptop, "A".repeat(22)), "not_found");
  assert.equal(state(laptop, 5), "not_found");
  r.advance(PROPOSAL_MS);
  assert.equal(state(laptop, made.proposal_id), "expired", "not yet swept");
  r.cloud.proposals.sweep();
  assert.ok(r.decided.includes(`laptop:${made.proposal_id}:expired`));
});

// Fails if anyone but the proposal's user sees anything of it, if the answer to them is not 404,
// if a decided or expired proposal can still be acted on or is not shown to its user with its
// state; or if text from the initiator is not shown as escaped data, the rules as they are.
test("the page: only the proposal's user; 404 to anyone else; decided, read only", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const laptop = await r.device(alice.id, "laptop");
  const rules = JSON.stringify(
    { version: 1, $comment: "<script>alert(1)</script>\u202eevil\u200bx" },
    null,
    2,
  );
  const made = await r.submit(laptop, "line.create", { name: "team", rules });
  const path = `/confirm/${made.proposal_id}`;
  const own = await get(r.cloud, path, alice.session);
  assert.equal(own.status, 200);
  assert.match(own.body, /Create a line/);
  assert.match(own.body, /class="proposal-data"/);
  assert.ok(!own.body.includes("<script>alert"), "escaped");
  assert.ok(own.body.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!own.body.includes("\u202e"), "no direction override as such");
  assert.ok(
    own.body.includes('<span class="esc">\\u202e</span>evil<span class="esc">\\u200b</span>x'),
    "shown as visible escapes, not removed",
  );
  assert.ok(own.body.includes("{\n  &quot;version&quot;: 1,"), "line feeds kept in the rules");
  assert.match(own.body, /id="confirm-proposal"/);
  assert.match(own.body, /Logged in as User alice/);
  const other = await get(r.cloud, path, bob.session);
  assert.equal(other.status, 404, "another user");
  assert.ok(!other.body.includes("team"));
  assert.equal((await post(r.cloud, `${path}/options`, {}, bob.session)).status, 404);
  assert.equal((await post(r.cloud, `${path}/reject`, {}, bob.session)).status, 404);
  const anon = await get(r.cloud, path, null);
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get("location"), `/login?next=${encodeURIComponent(path)}`);
  assert.equal((await get(r.cloud, "/confirm/<x>", alice.session)).status, 404);
  assert.equal((await post(r.cloud, `${path}/options`, {}, alice.session, null)).status, 403);
  // Decided: its user sees its state, read only; anyone else still nothing.
  assert.equal((await post(r.cloud, `${path}/reject`, {}, alice.session)).status, 200);
  const decided = await get(r.cloud, path, alice.session);
  assert.equal(decided.status, 200, "decided: shown to its user");
  assert.match(decided.body, /data-state="rejected"/);
  assert.match(decided.body, /Refused: nothing was done/);
  assert.doesNotMatch(decided.body, /id="confirm-proposal"|id="reject-proposal"|confirm\.js/);
  assert.equal((await post(r.cloud, `${path}/reject`, {}, alice.session)).status, 404);
  assert.equal((await post(r.cloud, `${path}/options`, {}, alice.session)).status, 404);
  assert.equal((await get(r.cloud, path, bob.session)).status, 404, "decided, another user");
  assert.ok(r.decided.includes(`laptop:${made.proposal_id}:rejected`));
  // Expired (not yet swept): shown as expired, read only.
  const later = await r.submit(laptop, "line.create", { name: "later", rules });
  r.advance(PROPOSAL_MS);
  const expired = await get(r.cloud, `/confirm/${later.proposal_id}`, alice.session);
  assert.equal(expired.status, 200);
  assert.match(expired.body, /data-state="expired"/);
  assert.doesNotMatch(expired.body, /id="confirm-proposal"/);
});

// Fails if a confirmation does not perform the operation, does it twice, or tells the device
// otherwise than once.
test("confirming: performed once, the device told", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const made = await r.submit(laptop, "device.revoke", { device: phone.id });
  const done = await confirm(r.cloud, made.proposal_id, alice.session, alice.authenticator);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body, { state: "confirmed" });
  assert.notEqual(revokedAt(r.cloud, phone.id), null, "performed");
  assert.deepEqual(r.decided, [`laptop:${made.proposal_id}:confirmed`]);
  assert.equal(r.cloud.proposals.proposalState(laptop.id, made.proposal_id).state, "confirmed");
  assert.equal(
    (await post(r.cloud, `/confirm/${made.proposal_id}/options`, {}, alice.session)).status,
    404,
    "once",
  );
  // device.lines and line.create, performed.
  r.cloud.control.createLine(alice.id, { name: "team", rules: JSON.stringify({ version: 1 }) });
  const lines = await r.submit(laptop, "device.lines", { device: laptop.id, lines: ["team"] });
  assert.equal(
    (await confirm(r.cloud, lines.proposal_id, alice.session, alice.authenticator)).status,
    200,
  );
  assert.deepEqual(r.cloud.control.linesOf(laptop.id), ["team"]);
  const line = await r.submit(laptop, "line.create", {
    name: "made",
    rules: JSON.stringify({ version: 1 }),
  });
  assert.equal(
    (await confirm(r.cloud, line.proposal_id, alice.session, alice.authenticator)).status,
    200,
  );
  const owner = r.cloud.stores.control
    .prepare("SELECT owner FROM lines WHERE name = 'made'")
    .get() as {
    owner: string;
  };
  assert.equal(owner.owner, alice.id);
});

// Fails if the confirmation's challenge can be used from another web session, twice, after five
// minutes, or for another proposal.
test("the challenge: bound to the proposal and the web session, once, five minutes", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const lines = () => r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  const other = r.accounts.createSession(alice.id);
  const a = await lines();
  const fromOther = await assertion(r.cloud, a.proposal_id, alice.session, alice.authenticator);
  const res = await post(r.cloud, `/confirm/${a.proposal_id}`, { response: fromOther }, other);
  assert.equal(res.status, 400, "another web session");
  // Used once: refused the first time (a bad signature), it does not count again.
  const twice = await assertion(r.cloud, a.proposal_id, alice.session, alice.authenticator, {
    badSignature: true,
  });
  assert.equal(
    (await post(r.cloud, `/confirm/${a.proposal_id}`, { response: twice }, alice.session)).status,
    400,
  );
  const good = alice.authenticator.get({
    challenge: JSON.parse(Buffer.from(twice.response.clientDataJSON, "base64url").toString())
      .challenge,
    rpId: "batolin.example.com",
    origin: ORIGIN,
  });
  assert.equal(
    (await post(r.cloud, `/confirm/${a.proposal_id}`, { response: good }, alice.session)).status,
    400,
    "used",
  );
  // Five minutes.
  const late = await assertion(r.cloud, a.proposal_id, alice.session, alice.authenticator);
  r.advance(CHALLENGE_MS);
  assert.equal(
    (await post(r.cloud, `/confirm/${a.proposal_id}`, { response: late }, alice.session)).status,
    400,
    "expired",
  );
  // Another proposal's challenge.
  const b = await lines();
  const forB = await assertion(r.cloud, b.proposal_id, alice.session, alice.authenticator);
  assert.equal(
    (await post(r.cloud, `/confirm/${a.proposal_id}`, { response: forB }, alice.session)).status,
    400,
    "another proposal",
  );
  // A challenge bound to this proposal and session, but not made from its content.
  const stray = r.store.issueChallenge({
    purpose: "assert",
    userId: alice.id,
    sessionHash: sessionHash(alice.session),
    proposalId: a.proposal_id,
    fixed: {
      challenge: randomBytes(32).toString("base64url"),
      nonce: randomBytes(32).toString("base64url"),
    },
  });
  const unbound = alice.authenticator.get({
    challenge: stray,
    rpId: "batolin.example.com",
    origin: ORIGIN,
  });
  assert.equal(
    (await post(r.cloud, `/confirm/${a.proposal_id}`, { response: unbound }, alice.session)).status,
    400,
    "not the content's challenge",
  );
  assert.equal(r.cloud.proposals.proposalState(laptop.id, a.proposal_id).state, "pending");
  assert.equal(
    (await confirm(r.cloud, a.proposal_id, alice.session, alice.authenticator)).status,
    200,
  );
});

// Fails if two confirmations on two database connections both perform the proposal, or a
// proposal past its time (not yet swept) can be confirmed.
test("once: two connections confirming; expired and not yet swept", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const made = await r.submit(laptop, "device.revoke", { device: phone.id });
  const second = openDatabase(join(r.cloud.dataDir, "control.db"), {
    migrations: CONTROL_MIGRATIONS,
  });
  t.after(() => second.close());
  const revoked: string[] = [];
  const control2 = new ControlPlane({ db: second, now: r.clock, log: () => {} });
  control2.onRevoked((d) => revoked.push(d));
  r.cloud.control.onRevoked((d) => revoked.push(d));
  const other = new Proposals({ db: second, origin: ORIGIN, control: control2, now: r.clock });
  t.after(() => other.close());
  const outcomes = [
    r.cloud.proposals.confirm(alice.id, made.proposal_id),
    other.confirm(alice.id, made.proposal_id),
  ];
  assert.deepEqual(outcomes, [{ ok: true }, { ok: false, state: "not_pending" }]);
  assert.deepEqual(revoked, [phone.id], "performed once");
  const late = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  r.advance(PROPOSAL_MS);
  assert.deepEqual(r.cloud.proposals.confirm(alice.id, late.proposal_id), {
    ok: false,
    state: "not_pending",
  });
  // Another user cannot confirm it either.
  const bob = await r.user("bob");
  const fresh = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  assert.deepEqual(r.cloud.proposals.confirm(bob.id, fresh.proposal_id), {
    ok: false,
    state: "not_pending",
  });
});

// Fails if an operation that fails when confirmed leaves the proposal confirmed, changes
// anything, or is not told as failed with its reason.
test("confirmed but it fails: failed with the reason, nothing changed", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const bob = await r.user("bob");
  const laptop = await r.device(alice.id, "laptop");
  const rules = JSON.stringify({ version: 1 });
  const made = await r.submit(laptop, "line.create", { name: "team", rules });
  // Taken in the meantime.
  r.cloud.control.createLine(bob.id, { name: "team", rules });
  const res = await confirm(r.cloud, made.proposal_id, alice.session, alice.authenticator);
  assert.equal(res.status, 409);
  assert.equal(res.body["state"], "failed");
  assert.equal(res.body["reason"], "line_taken");
  const row = r.cloud.stores.control
    .prepare("SELECT state, reason FROM proposals WHERE id = ?")
    .get(made.proposal_id) as { state: string; reason: string };
  assert.deepEqual({ ...row }, { state: "failed", reason: "line_taken" });
  assert.deepEqual(r.decided, [`laptop:${made.proposal_id}:failed:line_taken`]);
  assert.deepEqual(r.cloud.proposals.proposalState(laptop.id, made.proposal_id), {
    state: "failed",
    reason: "line_taken",
  });
  const failedPage = await get(r.cloud, `/confirm/${made.proposal_id}`, alice.session);
  assert.match(failedPage.body, /data-state="failed"/);
  assert.match(failedPage.body, /Reason: <code>line_taken<\/code>/, "the reason on the page");
  const team = r.cloud.stores.control.prepare("SELECT owner FROM lines WHERE name = 'team'").all();
  assert.deepEqual(
    team.map((x) => ({ ...x })),
    [{ owner: bob.id }],
    "not created for alice",
  );
  // device.lines with a line the user no longer owns: rolled back, the device's lines as they were.
  r.cloud.control.createLine(alice.id, { name: "mine", rules });
  r.cloud.control.createLine(alice.id, { name: "other", rules });
  r.cloud.control.setDeviceLines(laptop.id, ["other"]);
  const lines = await r.submit(laptop, "device.lines", { device: laptop.id, lines: ["mine"] });
  r.cloud.stores.control.prepare("UPDATE lines SET owner = ? WHERE name = 'mine'").run(bob.id);
  const moved = await confirm(r.cloud, lines.proposal_id, alice.session, alice.authenticator);
  assert.equal(moved.status, 409, JSON.stringify(moved.body));
  assert.equal(moved.body["reason"], "not_allowed");
  assert.deepEqual(r.cloud.control.linesOf(laptop.id), ["other"], "nothing changed");
});

// Fails if a revoked device's pending proposals can still be confirmed, are not recorded as
// cancelled (initiator_revoked) in the revocation's transaction, or their device is not told.
test("a revoked device's proposals are void", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const fromPhone = await r.submit(phone, "device.lines", { device: phone.id, lines: [] });
  const revoke = await r.submit(laptop, "device.revoke", { device: phone.id });
  assert.equal(
    (await confirm(r.cloud, revoke.proposal_id, alice.session, alice.authenticator)).status,
    200,
  );
  const row = r.cloud.stores.control
    .prepare("SELECT state, reason FROM proposals WHERE id = ?")
    .get(fromPhone.proposal_id) as { state: string; reason: string };
  assert.deepEqual({ ...row }, { state: "cancelled", reason: "initiator_revoked" });
  assert.ok(r.decided.includes(`phone:${fromPhone.proposal_id}:cancelled:initiator_revoked`));
  assert.deepEqual(r.cloud.proposals.proposalState(phone.id, fromPhone.proposal_id), {
    state: "cancelled",
    reason: "initiator_revoked",
  });
  const phonePage = await get(r.cloud, `/confirm/${fromPhone.proposal_id}`, alice.session);
  assert.match(phonePage.body, /data-state="cancelled"/);
  assert.doesNotMatch(phonePage.body, /id="confirm-proposal"/);
  // Revoked by any path: from the commit on it cannot be confirmed, before it is recorded.
  const tablet = await r.device(alice.id, "tablet");
  const fromTablet = await r.submit(tablet, "device.lines", { device: tablet.id, lines: [] });
  r.cloud.stores.control
    .prepare("UPDATE devices SET revoked_at = ? WHERE id = ?")
    .run(new Date(r.clock()).toISOString(), tablet.id);
  const tabletPage = await get(r.cloud, `/confirm/${fromTablet.proposal_id}`, alice.session);
  assert.equal(tabletPage.status, 200);
  assert.match(tabletPage.body, /data-state="cancelled"/, "shown as cancelled at once");
  assert.match(tabletPage.body, /initiator_revoked/);
  assert.doesNotMatch(tabletPage.body, /id="confirm-proposal"/);
  assert.deepEqual(r.cloud.proposals.confirm(alice.id, fromTablet.proposal_id), {
    ok: false,
    state: "not_pending",
  });
  // Cancelled in the revocation's own transaction, not only by a listener after it: a control
  // plane no one listens to, and proposals that do not listen either.
  const quiet = new ControlPlane({ db: r.cloud.stores.control, now: r.clock, log: () => {} });
  const deaf = new Proposals({
    db: r.cloud.stores.control,
    origin: ORIGIN,
    control: { inTransaction: (fn) => quiet.inTransaction(fn), onRevoked: () => () => {} },
    now: r.clock,
  });
  const pen = await r.device(alice.id, "pen");
  const fromPen = await r.submit(pen, "device.lines", { device: pen.id, lines: [] });
  const revokePen = await r.submit(laptop, "device.revoke", { device: pen.id });
  assert.deepEqual(deaf.confirm(alice.id, revokePen.proposal_id), { ok: true });
  assert.equal(deaf.get(fromPen.proposal_id)?.state, "cancelled");
  // And the control plane's own revocation records it.
  const watch = await r.device(alice.id, "watch");
  const fromWatch = await r.submit(watch, "device.lines", { device: watch.id, lines: [] });
  r.cloud.control.revokeDevice(watch.id);
  assert.ok(r.decided.includes(`watch:${fromWatch.proposal_id}:cancelled:initiator_revoked`));
});

// Fails if a submission signed with another algorithm than ES256 is taken, even by a key a
// device is recorded with (so only the algorithm and key checks stand in its way).
test("a device's submission: ES256 only, even from a recorded key", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } = await import("jose");
  for (const alg of ["RS256", "ES384", "PS256"] as const) {
    const pair = await generateKeyPair(alg, { extractable: true });
    const jwk = await exportJWK(pair.publicKey);
    const id = await calculateJwkThumbprint(jwk, "sha256");
    r.cloud.control.addDevice({ id, user: alice.id, name: `probe-${alg}` });
    const jws = await new SignJWT(r.payload("device.lines", { device: id, lines: [] }))
      .setProtectedHeader({ alg, typ: "batolin-proposal+jwt", jwk })
      .sign(pair.privateKey);
    assert.equal(await refusal(r.cloud.proposals.submitProposal(id, jws)), "bad_credential", alg);
  }
  assert.equal(
    r.cloud.stores.control.prepare("SELECT count(*) AS n FROM proposals").get()?.["n"],
    0,
  );
});

// Fails if an operation that fails after it has written something leaves what it wrote, or the
// proposal is not recorded as failed in the same transaction (the savepoint, 5.10).
test("failed after writing: the savepoint undoes the operation alone", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const quiet = new ControlPlane({ db: r.cloud.stores.control, now: r.clock, log: () => {} });
  const broken = new Proposals({
    db: r.cloud.stores.control,
    origin: ORIGIN,
    control: {
      inTransaction: (fn) =>
        quiet.inTransaction((ops) =>
          fn({
            ...ops,
            createLine: (user, line) => {
              ops.createLine(user, line);
              throw new ControlError("not_allowed", "fails after writing");
            },
          }),
        ),
      onRevoked: () => () => {},
    },
    now: r.clock,
  });
  const made = await r.submit(laptop, "line.create", {
    name: "half",
    rules: JSON.stringify({ version: 1 }),
  });
  assert.deepEqual(broken.confirm(alice.id, made.proposal_id), {
    ok: false,
    state: "failed",
    reason: "not_allowed",
    message: "fails after writing",
  });
  assert.equal(
    r.cloud.stores.control.prepare("SELECT 1 FROM lines WHERE name = 'half'").get(),
    undefined,
    "what it wrote is undone",
  );
  assert.equal(broken.get(made.proposal_id)?.state, "failed");
});

// Fails if a device can have more than 10 proposals pending at once, if the count is not made
// with the insert (a second connection passing it), if a refused submission spends its jti, or
// if decided or expired proposals still count.
test("at most 10 pending per device (a guardrail)", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "phone");
  const ask = () => r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  const made: string[] = [];
  for (let i = 0; i < 9; i++) made.push((await ask()).proposal_id);
  // The tenth from another connection to control.db, the eleventh back on the first.
  const second = openDatabase(join(r.cloud.dataDir, "control.db"), {
    migrations: CONTROL_MIGRATIONS,
  });
  t.after(() => second.close());
  const control2 = new ControlPlane({ db: second, now: r.clock, log: () => {} });
  const other = new Proposals({ db: second, origin: ORIGIN, control: control2, now: r.clock });
  t.after(() => other.close());
  const tenth = await laptop.submission(
    r.payload("device.lines", { device: laptop.id, lines: [] }),
  );
  made.push((await other.submitProposal(laptop.id, tenth)).proposal_id);
  const eleventh = await laptop.submission(
    r.payload("device.lines", { device: laptop.id, lines: [] }),
  );
  assert.equal(
    await refusal(r.cloud.proposals.submitProposal(laptop.id, eleventh)),
    "limit_reached",
  );
  assert.equal(
    await refusal(other.submitProposal(laptop.id, eleventh)),
    "limit_reached",
    "on either connection",
  );
  // Another device has its own ten.
  assert.ok((await r.submit(phone, "device.lines", { device: phone.id, lines: [] })).proposal_id);
  // One decided: room again, and the refused submission's jti was not spent.
  assert.equal((await post(r.cloud, `/confirm/${made[0]}/reject`, {}, alice.session)).status, 200);
  assert.ok((await r.cloud.proposals.submitProposal(laptop.id, eleventh)).proposal_id);
  assert.equal(await refusal(ask()), "limit_reached");
  // Past their time (not yet swept), they do not count.
  r.advance(PROPOSAL_MS);
  assert.ok((await ask()).proposal_id);
});

// Fails if decided proposals are kept past 30 days, or anything younger, or pending, goes.
test("decided proposals go after 30 days (a guardrail)", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const old = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  assert.equal(
    (await post(r.cloud, `/confirm/${old.proposal_id}/reject`, {}, alice.session)).status,
    200,
  );
  r.advance(DECIDED_KEEP_MS - 1000);
  const later = r.accounts.createSession(alice.id); // the first web session has long ended
  const young = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  assert.equal(
    (await post(r.cloud, `/confirm/${young.proposal_id}/reject`, {}, later)).status,
    200,
  );
  const waiting = await r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  r.cloud.proposals.sweep();
  assert.ok(r.cloud.proposals.get(old.proposal_id), "not yet 30 days");
  r.advance(1000);
  r.cloud.proposals.sweep();
  assert.equal(r.cloud.proposals.get(old.proposal_id), null, "30 days: gone");
  assert.ok(r.cloud.proposals.get(young.proposal_id), "younger: kept");
  assert.equal(r.cloud.proposals.get(waiting.proposal_id)?.state, "pending", "pending: kept");
});

// Fails if the page shows a device's name as it is now rather than as the content keeps it (the
// name when the proposal was made), or the name is not shown as data.
test("the page: devices named as they were when the proposal was made", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  const phone = await r.device(alice.id, "old <b>phone</b>");
  const made = await r.submit(laptop, "device.revoke", { device: phone.id });
  r.cloud.stores.control.prepare("UPDATE devices SET name = 'renamed' WHERE id = ?").run(phone.id);
  r.cloud.stores.control.prepare("UPDATE devices SET name = 'other' WHERE id = ?").run(laptop.id);
  const page = await get(r.cloud, `/confirm/${made.proposal_id}`, alice.session);
  assert.match(page.body, /Started by your device “laptop”/);
  assert.ok(page.body.includes("“old &lt;b&gt;phone&lt;/b&gt;”"), "the name then, as data");
  assert.ok(!page.body.includes("renamed") && !page.body.includes("“other”"));
});

// Fails if the pending count is read outside the insert's write transaction: another process
// holding the write lock adds the tenth proposal meanwhile; a count read before waiting for the
// lock would see nine and let an eleventh in.
test("the pending count and the insert in one transaction, across processes", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "laptop");
  for (let i = 0; i < 9; i++) {
    await r.submit(laptop, "device.lines", { device: laptop.id, lines: [] });
  }
  const sqlite = new URL("../../local/src/sqlite.ts", import.meta.url).href;
  const storage = new URL("../src/storage.ts", import.meta.url).href;
  const db = join(r.cloud.dataDir, "control.db");
  const row = [
    "concurrent-tenth-proposal",
    alice.id,
    laptop.id,
    r.clock(),
    r.clock() + PROPOSAL_MS,
  ];
  const script = `
    import { openDatabase } from ${JSON.stringify(sqlite)};
    import { CONTROL_MIGRATIONS } from ${JSON.stringify(storage)};
    const db = openDatabase(${JSON.stringify(db)}, { migrations: CONTROL_MIGRATIONS });
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("locked\\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    const [id, user, device, created, expires] = ${JSON.stringify(row)};
    db.prepare(
      "INSERT INTO proposals (id, kind, content, user_id, initiator_device, created, expires) " +
        "VALUES (?, 'device.lines', '{}', ?, ?, ?, ?)",
    ).run(id, user, device, created, expires);
    db.exec("COMMIT");
    db.close();
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    child.kill("SIGKILL");
  });
  let stderr = "";
  child.stderr.on("data", (c) => {
    stderr += c;
  });
  const jws = await laptop.submission(r.payload("device.lines", { device: laptop.id, lines: [] }));
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (c) => {
      if (String(c).includes("locked")) resolve();
    });
    child.once("exit", () => reject(new Error(`the child exited: ${stderr}`)));
  });
  assert.equal(await refusal(r.cloud.proposals.submitProposal(laptop.id, jws)), "limit_reached");
  const n = r.cloud.stores.control
    .prepare("SELECT count(*) AS n FROM proposals WHERE initiator_device = ?")
    .get(laptop.id) as { n: number };
  assert.equal(n.n, 10, "never eleven");
});

// Fails if a character that is not seen as it is (a tag character, U+2028, a soft hyphen) is
// shown in the rules as itself or left out, if its escape looks the same as that escape written
// literally in the rules, or if a name keeps such characters.
test("the page: invisible characters in the rules shown as escapes, apart from text", async (t) => {
  const r = await rig(t);
  const alice = await r.user("alice");
  const laptop = await r.device(alice.id, "lap\u00adtop\u{e0041}");
  const tag = String.fromCodePoint(0xe0041);
  // The literal six characters \u202e (a JSON escape in the rules' text) and a real U+202E.
  const rules = `{"version":1,"$comment":"lit \\u202e real \u202e tag ${tag} ls \u2028 shy \u00ad filler \u3164"}`;
  const made = await r.submit(laptop, "line.create", { name: "odd", rules });
  const page = (await get(r.cloud, `/confirm/${made.proposal_id}`, alice.session)).body;
  assert.ok(page.includes('lit \\u202e real <span class="esc">\\u202e</span>'), "literal vs real");
  assert.ok(page.includes('<span class="esc">\\u{e0041}</span>'), "a tag character, by code point");
  assert.ok(page.includes('<span class="esc">\\u2028</span>'));
  assert.ok(page.includes('<span class="esc">\\u00ad</span>'));
  // A Hangul filler is a letter (Lo), invisible only by being default-ignorable.
  assert.ok(page.includes('<span class="esc">\\u3164</span>'));
  for (const c of ["\u202e", tag, "\u2028", "\u00ad", "\u3164"])
    assert.ok(!page.includes(c), "never as itself");
  assert.match(page, /Started by your device “laptop”/, "removed from a name");
});
