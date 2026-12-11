// Logging in with an OIDC provider, end to end over HTTP against a fake provider on 127.0.0.1
// (5.10 "人那一侧"): PKCE and state bound to a cookie, single use, short-lived, for the provider
// it was started with; the ID token checked (signature by JWKS, iss, aud, exp, nonce); the
// admission list before any user is created; a web session after.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Cloud, startCloud } from "../src/cloud.ts";
import type { AdmissionEntry } from "../src/config.ts";
import { LOGIN_COOKIE, SESSION_COOKIE } from "../src/web/http.ts";
import { LOGIN_FLOW_MS } from "../src/web/login.ts";
import { FakeOidc, type FakeUser } from "./fake-oidc.ts";

const ORIGIN = "https://batolin.example.com";
type T = { after: (fn: () => void | Promise<void>) => void };

async function rig(
  t: T,
  admission: AdmissionEntry[] | null = null,
  two = false,
  providerTimeoutMs?: number,
) {
  const idp = new FakeOidc();
  await idp.start();
  t.after(() => idp.stop());
  const dir = mkdtempSync(join(tmpdir(), "bl-login-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = Date.now();
  const logs: string[] = [];
  const provider = (id: string) => ({
    id,
    kind: "oidc" as const,
    issuer: idp.issuer,
    clientId: idp.clientId,
    clientSecretEnv: "S",
    orgClaim: "groups",
  });
  const cloud = await startCloud(
    {
      dataDir: join(dir, "data"),
      host: "127.0.0.1",
      port: 0,
      origin: ORIGIN,
      providers: two ? [provider("corp"), provider("other")] : [provider("corp")],
      admission,
      clientIpHeader: null,
    },
    {
      log: (l) => logs.push(l),
      now: () => now,
      ...(providerTimeoutMs === undefined ? {} : { providerTimeoutMs }),
      secrets: new Map([
        ["corp", idp.clientSecret],
        ["other", idp.clientSecret],
      ]),
    },
  );
  t.after(() => cloud.close());
  return { idp, cloud, logs, advance: (ms: number) => (now += ms) };
}

const at = (cloud: Cloud, path: string) => `http://127.0.0.1:${cloud.port}${path}`;

/** Sets a login going as a browser would: the form's POST, then the provider's approval. */
async function begin(cloud: Cloud, provider = "corp", next = "/") {
  const start = await fetch(at(cloud, `/login/${provider}`), {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ next }),
    redirect: "manual",
  });
  assert.equal(start.status, 303, await start.text());
  const binding = /^__Host-batolin-login=([A-Za-z0-9_-]+);/.exec(
    start.headers.get("set-cookie") ?? "",
  )?.[1];
  assert.ok(binding, start.headers.get("set-cookie") ?? "no cookie");
  const approved = await fetch(start.headers.get("location") ?? "", { redirect: "manual" });
  const back = new URL(approved.headers.get("location") ?? "");
  assert.equal(back.origin + back.pathname, `${ORIGIN}/login/${provider}/callback`);
  return { binding, callback: `${back.pathname}${back.search}`, back };
}

/** The callback as the browser comes back to it, with the login cookie (or another). */
async function finish(cloud: Cloud, callback: string, cookie: string | null) {
  const res = await fetch(at(cloud, callback), {
    headers: cookie === null ? {} : { cookie: `${LOGIN_COOKIE}=${cookie}` },
    redirect: "manual",
  });
  const cookies = res.headers.getSetCookie();
  const session = cookies
    .map((c) => /^__Host-batolin-session=([A-Za-z0-9_-]+);/.exec(c)?.[1])
    .find(Boolean);
  return {
    status: res.status,
    location: res.headers.get("location"),
    cookies,
    session,
    body: await res.text(),
  };
}

const users = (cloud: Cloud) =>
  (cloud.stores.control.prepare("SELECT count(*) AS n FROM users").get() as { n: number }).n;

// Fails if a login does not use PKCE S256, state and a nonce, or does not end in a web session
// for the user whose identity is (iss, sub), sent back to where the login was started from.
// Fails too if the login's record (its return address among it) is kept after the callback.
test("a login: PKCE, state and nonce; a user and a web session", async (t) => {
  const r = await rig(t);
  r.idp.user = {
    sub: "u-1",
    name: "Alice Example",
    email: "alice@example.com",
    email_verified: true,
  };
  const b = await begin(r.cloud, "corp", "/devices");
  const q = r.idp.authorizeRequests.at(-1) as URLSearchParams;
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.match(q.get("scope") ?? "", /\bopenid\b/);
  assert.ok((q.get("state") ?? "").length >= 43 && (q.get("nonce") ?? "").length >= 43);
  assert.equal(q.get("redirect_uri"), `${ORIGIN}/login/corp/callback`);
  const done = await finish(r.cloud, b.callback, b.binding);
  assert.equal(done.status, 303, done.body);
  assert.equal(done.location, "/devices");
  assert.equal(
    r.cloud.stores.control.prepare("SELECT count(*) AS n FROM login_flows").get()?.["n"],
    0,
    "gone once taken back",
  );
  assert.ok(
    done.cookies.some((c) => c.startsWith(`${LOGIN_COOKIE}=; Path=/; Max-Age=0;`)),
    "login cookie cleared",
  );
  assert.ok(done.session);
  assert.ok(
    done.cookies.some((c) =>
      /^__Host-batolin-session=[^;]+; Path=\/; Max-Age=43200; Secure; HttpOnly; SameSite=Lax$/.test(
        c,
      ),
    ),
  );
  // The token request carried the verifier whose S256 is the challenge sent.
  const verifier = r.idp.tokenRequests.at(-1)?.get("code_verifier") ?? "";
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), q.get("code_challenge"));
  const home = await fetch(at(r.cloud, "/"), {
    headers: { cookie: `${SESSION_COOKIE}=${done.session}` },
  });
  assert.match(await home.text(), /<h1>Logged in as Alice Example<\/h1>/);
  const row = r.cloud.stores.control
    .prepare("SELECT issuer, subject, provider FROM user_identities")
    .get();
  assert.deepEqual({ ...row }, { issuer: r.idp.issuer, subject: "u-1", provider: "corp" });
  // Where the login goes back to stays on this origin.
  const evil = await begin(r.cloud, "corp", "//evil.example/x");
  assert.equal((await finish(r.cloud, evil.callback, evil.binding)).location, "/");
});

// Fails if the callback is taken without the cookie the login was started with, a second time,
// after it expired, without state, or at another provider than it was started with.
test("state: bound to the login's cookie, once, before it expires, for its provider", async (t) => {
  const r = await rig(t, null, true);
  const expired = (res: Awaited<ReturnType<typeof finish>>) => {
    assert.equal(res.status, 400, res.body);
    assert.match(res.body, /no longer valid/);
    assert.equal(res.session, undefined);
  };
  const a = await begin(r.cloud);
  expired(await finish(r.cloud, a.callback, null));
  expired(await finish(r.cloud, a.callback, randomBytes(32).toString("base64url")));
  const b = await begin(r.cloud);
  assert.equal((await finish(r.cloud, b.callback, b.binding)).status, 303);
  expired(await finish(r.cloud, b.callback, b.binding));
  const c = await begin(r.cloud);
  r.advance(LOGIN_FLOW_MS + 1);
  expired(await finish(r.cloud, c.callback, c.binding));
  const d = await begin(r.cloud);
  const noState = new URL(d.back);
  noState.searchParams.delete("state");
  expired(await finish(r.cloud, `${noState.pathname}${noState.search}`, d.binding));
  const e = await begin(r.cloud, "corp");
  expired(await finish(r.cloud, e.callback.replace("/login/corp/", "/login/other/"), e.binding));
  assert.equal(users(r.cloud), 1, "only the one login that succeeded");
});

// Fails if a login can be started without a POST from the cloud's own origin, or for an
// unknown provider.
test("starting a login: a POST from this origin; known providers only", async (t) => {
  const r = await rig(t);
  const post = (path: string, origin?: string) =>
    fetch(at(r.cloud, path), {
      method: "POST",
      headers: origin ? { origin } : {},
      redirect: "manual",
    });
  assert.equal((await post("/login/corp")).status, 403);
  assert.equal((await post("/login/corp", "https://evil.example")).status, 403);
  assert.equal((await fetch(at(r.cloud, "/login/corp"), { redirect: "manual" })).status, 405);
  assert.equal((await post("/login/nope", ORIGIN)).status, 404);
  const choose = await fetch(at(r.cloud, "/login?next=//evil.example"));
  const body = await choose.text();
  assert.match(body, /<form method="post" action="\/login\/corp">/);
  assert.match(body, /name="next" value="\/"/, "next kept on this origin");
  assert.equal(r.idp.authorizeRequests.length, 0);
});

// Fails if an ID token is accepted with a bad signature, no signature, a key the JWKS does not
// have, another issuer or audience, an expired one, or another nonce; or if such a login creates
// a user or a session.
test("the ID token: signature by JWKS, iss, aud, exp, nonce", async (t) => {
  const r = await rig(t);
  for (const fault of [
    "bad_signature",
    "alg_none",
    "unknown_kid",
    "wrong_iss",
    "wrong_aud",
    "expired",
    "wrong_nonce",
  ] as const) {
    r.idp.fault = fault;
    const b = await begin(r.cloud);
    const res = await finish(r.cloud, b.callback, b.binding);
    assert.equal(res.status, 400, `${fault}: ${res.body}`);
    assert.match(res.body, /did not succeed/, fault);
    assert.equal(res.session, undefined, fault);
  }
  assert.equal(users(r.cloud), 0);
  assert.ok(r.logs.filter((l) => l.startsWith("login corp:")).length >= 7, r.logs.join("\n"));
});

// Fails if a key the provider rotated in is never found (the JWKS is cached), or if tokens with
// a key id it does not know make the cloud fetch the JWKS each time. The library fetches it again
// for an unknown key id once the copy it has is a minute old, and keeps a copy 5 minutes at most.
test("the JWKS: a key rotated in is found once the cached copy is a minute old", async (t) => {
  const r = await rig(t);
  const login = async () => {
    const b = await begin(r.cloud);
    return finish(r.cloud, b.callback, b.binding);
  };
  assert.equal((await login()).status, 303, "the JWKS fetched and cached");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  r.idp.rotate();
  const soon = await login();
  assert.equal(soon.status, 400, "a new key id within the minute: not fetched again");
  t.mock.timers.tick(61_000);
  assert.equal((await login()).status, 303, r.logs.at(-1));
});

// Fails if a login the admission list refuses creates a user or a session, or the page does not
// name the account; or if an organisation from the provider's claim, or a verified email, does
// not admit, or an unverified one does.
test("the admission list, before any user is created", async (t) => {
  const r = await rig(t, [
    { provider: "corp", org: "eng" },
    { provider: null, email: "carol@example.com" },
  ]);
  const as = async (user: FakeUser) => {
    r.idp.user = user;
    const b = await begin(r.cloud);
    return finish(r.cloud, b.callback, b.binding);
  };
  const refused = await as({ sub: "u-2", claims: { groups: ["sales"] } });
  assert.equal(refused.status, 403);
  assert.match(refused.body, /The corp account u-2 is not on this deployment's admission list/);
  assert.equal(refused.session, undefined);
  assert.equal(users(r.cloud), 0, "no user for a refused login");
  assert.ok(r.logs.some((l) => /u-2 .* is not admitted/.test(l)));
  assert.equal((await as({ sub: "u-3", claims: { groups: ["eng", "ops"] } })).status, 303);
  assert.equal(
    (await as({ sub: "u-4", email: "carol@example.com", email_verified: true })).status,
    303,
  );
  assert.equal(
    (await as({ sub: "u-5", email: "carol@example.com", email_verified: false })).status,
    403,
  );
  assert.equal(users(r.cloud), 2);
});

// Fails if a discovery document whose issuer is not exactly the configured one (a trailing slash,
// another case) is used: the library compares the two as parsed URLs; the failure must be at
// discovery, said so in the log, not a misleading "not admitted" later.
test("the discovery document's issuer: exactly the configured one", async (t) => {
  const r = await rig(t);
  r.idp.issuerOverride = `${r.idp.issuer}/`;
  const start = await fetch(at(r.cloud, "/login/corp"), {
    method: "POST",
    headers: { origin: ORIGIN },
    redirect: "manual",
  });
  assert.equal(start.status, 502);
  assert.ok(
    r.logs.some((l) => /discovery document's issuer .* is not the configured/.test(l)),
    r.logs.join("\n"),
  );
  assert.equal(r.idp.authorizeRequests.length, 0);
  r.idp.issuerOverride = null;
  const b = await begin(r.cloud);
  assert.equal(
    (await finish(r.cloud, b.callback, b.binding)).status,
    303,
    "fetched again after the failure",
  );
});

// Fails if a provider that takes the connection and never answers holds the login (and every
// login after it, waiting on the same discovery) for the HTTP client's minutes-long default.
test("a provider that does not answer: refused in time, and the next login too", async (t) => {
  const r = await rig(t, null, false, 300);
  r.idp.hangDiscovery = true;
  const startedAt = Date.now();
  const post = () =>
    fetch(at(r.cloud, "/login/corp"), {
      method: "POST",
      headers: { origin: ORIGIN },
      redirect: "manual",
    });
  const [one, two] = await Promise.all([post(), post()]);
  assert.equal(one.status, 502);
  assert.equal(two.status, 502);
  assert.ok(Date.now() - startedAt < 5_000, "within the timeout, not minutes");
  r.idp.hangDiscovery = false;
  const b = await begin(r.cloud);
  assert.equal((await finish(r.cloud, b.callback, b.binding)).status, 303);
});

// Fails if the callback of one login is taken with the cookie of another (a fixed or shared
// cookie would let an attacker's code and state log a victim into the attacker's account).
test("the callback of one login with another login's cookie is refused", async (t) => {
  const r = await rig(t);
  const a = await begin(r.cloud);
  const b = await begin(r.cloud);
  assert.notEqual(a.binding, b.binding);
  assert.equal((await finish(r.cloud, a.callback, b.binding)).status, 400);
  assert.equal((await finish(r.cloud, b.callback, a.binding)).status, 400);
  assert.equal((await finish(r.cloud, a.callback, a.binding)).status, 303, "each still its own");
  assert.equal((await finish(r.cloud, b.callback, b.binding)).status, 303);
});

// Fails if an email the provider gives without email_verified counts as verified, an
// organisation claim given as a string is not taken, or a string claim is split.
test("email_verified absent is unverified; a string organisation claim, not split", async (t) => {
  const r = await rig(t, [
    { provider: null, email: "dan@example.com" },
    { provider: "corp", org: "eng" },
  ]);
  const as = async (user: FakeUser) => {
    r.idp.user = user;
    const b = await begin(r.cloud);
    return (await finish(r.cloud, b.callback, b.binding)).status;
  };
  assert.equal(
    await as({ sub: "u-6", email: "dan@example.com" }),
    403,
    "no email_verified: unverified",
  );
  assert.equal(await as({ sub: "u-7", claims: { groups: "eng" } }), 303, "a string claim");
  assert.equal(
    await as({ sub: "u-8", claims: { groups: "eng,sales" } }),
    403,
    "not split on commas",
  );
});

// Fails if the nonce is not new for each login.
test("a new nonce and state for each login", async (t) => {
  const r = await rig(t);
  await begin(r.cloud);
  await begin(r.cloud);
  const [x, y] = r.idp.authorizeRequests.slice(-2) as URLSearchParams[];
  assert.notEqual(x?.get("nonce"), y?.get("nonce"));
  assert.notEqual(x?.get("state"), y?.get("state"));
});

// Fails if the clock tolerance is not about a minute: an ID token 30 s past its exp is taken
// (clocks differ), 90 s past is not.
test("the ID token's exp, with a minute of tolerance", async (t) => {
  const r = await rig(t);
  const withExp = async (offset: number) => {
    r.idp.expOffsetS = offset;
    const b = await begin(r.cloud);
    return (await finish(r.cloud, b.callback, b.binding)).status;
  };
  assert.equal(await withExp(-30), 303);
  assert.equal(await withExp(-90), 400);
});

// Fails if the provider's refusal is not told apart in the log (its error code), or the login
// leaves the web session the browser already had valid.
test("the provider's refusal logged by its code; an earlier session ended by a login", async (t) => {
  const r = await rig(t);
  const b = await begin(r.cloud);
  const denied = await finish(
    r.cloud,
    `/login/corp/callback?error=access_denied&state=${b.back.searchParams.get("state")}`,
    b.binding,
  );
  assert.equal(denied.status, 400);
  assert.ok(
    r.logs.some((l) => /error=access_denied/.test(l)),
    r.logs.join("\n"),
  );
  const first = await begin(r.cloud);
  const old = (await finish(r.cloud, first.callback, first.binding)).session;
  r.idp.user = { sub: "u-9" };
  const second = await begin(r.cloud);
  const res = await fetch(at(r.cloud, second.callback), {
    headers: { cookie: `${LOGIN_COOKIE}=${second.binding}; __Host-batolin-session=${old}` },
    redirect: "manual",
  });
  assert.equal(res.status, 303);
  const home = await fetch(at(r.cloud, "/"), {
    headers: { cookie: `__Host-batolin-session=${old}` },
  });
  assert.doesNotMatch(await home.text(), /Logged in/, "the earlier session ended");
});
