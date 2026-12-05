// Logging in with GitHub and Feishu, end to end over HTTP against fakes on 127.0.0.1 (5.1, 5.10):
// PKCE S256 said explicitly (Feishu's default is plain), the secret in the body, the identity by
// the stable identifiers (GitHub's numeric id, Feishu's tenant_key:open_id), organisations and
// tenants for the admission list, and emails only as verified as the provider says.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Cloud, startCloud } from "../src/cloud.ts";
import type { AdmissionEntry } from "../src/config.ts";
import { LOGIN_COOKIE } from "../src/web/http.ts";
import { FakeFeishu, FakeGitHub } from "./fake-oauth.ts";

const ORIGIN = "https://batolin.example.com";
type T = { after: (fn: () => void | Promise<void>) => void };

async function rig(t: T, admission: AdmissionEntry[] | null = null, providerTimeoutMs?: number) {
  const gh = new FakeGitHub();
  const fs = new FakeFeishu();
  await gh.start();
  await fs.start();
  t.after(() => gh.stop());
  t.after(() => fs.stop());
  const dir = mkdtempSync(join(tmpdir(), "bl-oauth-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const logs: string[] = [];
  const cloud = await startCloud(
    {
      dataDir: join(dir, "data"),
      host: "127.0.0.1",
      port: 0,
      origin: ORIGIN,
      providers: [
        {
          id: "gh",
          kind: "github",
          issuer: "https://github.com",
          clientId: gh.clientId,
          clientSecretEnv: "S",
          orgClaim: null,
        },
        {
          id: "fs",
          kind: "feishu",
          issuer: "https://open.feishu.cn",
          clientId: fs.clientId,
          clientSecretEnv: "S",
          orgClaim: null,
        },
      ],
      admission,
      clientIpHeader: null,
    },
    {
      log: (l) => logs.push(l),
      ...(providerTimeoutMs === undefined ? {} : { providerTimeoutMs }),
      secrets: new Map([
        ["gh", gh.clientSecret],
        ["fs", fs.clientSecret],
      ]),
      endpoints: new Map([
        ["gh", gh.endpoints()],
        ["fs", fs.endpoints()],
      ]),
    },
  );
  t.after(() => cloud.close());
  return { gh, fs, cloud, logs };
}

const at = (cloud: Cloud, path: string) => `http://127.0.0.1:${cloud.port}${path}`;

/** A whole login as a browser goes through it; the callback's answer. */
async function login(cloud: Cloud, provider: string) {
  const start = await fetch(at(cloud, `/login/${provider}`), {
    method: "POST",
    headers: { origin: ORIGIN },
    redirect: "manual",
  });
  assert.equal(start.status, 303, await start.text());
  const binding = /^__Host-batolin-login=([A-Za-z0-9_-]+);/.exec(
    start.headers.get("set-cookie") ?? "",
  )?.[1];
  const approved = await fetch(start.headers.get("location") ?? "", { redirect: "manual" });
  const back = new URL(approved.headers.get("location") ?? "");
  const res = await fetch(at(cloud, `${back.pathname}${back.search}`), {
    headers: { cookie: `${LOGIN_COOKIE}=${binding}` },
    redirect: "manual",
  });
  return {
    status: res.status,
    body: await res.text(),
    session: res.headers
      .getSetCookie()
      .some((c) => c.startsWith("__Host-batolin-session=") && !c.includes("Max-Age=0")),
  };
}

const identities = (cloud: Cloud) =>
  cloud.stores.control
    .prepare(
      "SELECT issuer, subject, provider, email, email_verified, orgs FROM user_identities ORDER BY subject",
    )
    .all()
    .map((r) => ({ ...r }));

// Fails if GitHub's identity is not its numeric id (a renamed login would be another user), the
// email is taken when not primary and verified, organisations are not their numeric ids, or the
// requests miss PKCE S256, the JSON Accept on the token request, or the API headers.
test("GitHub: the numeric id, verified primary email, organisation ids", async (t) => {
  const r = await rig(t);
  const first = await login(r.cloud, "gh");
  assert.equal(first.status, 303, first.body);
  assert.ok(first.session);
  const q = r.gh.authorizeRequests.at(-1) as URLSearchParams;
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.equal(q.get("scope"), "read:user user:email read:org");
  assert.match(r.gh.tokenRequests.at(-1)?.accept ?? "", /application\/json/);
  const h = r.gh.apiHeaders.at(-1) ?? {};
  assert.equal(h["x-github-api-version"], "2022-11-28");
  assert.equal(h["accept"], "application/vnd.github+json");
  assert.equal(h["user-agent"], "batolin");
  r.gh.user = {
    ...r.gh.user,
    login: "alice-renamed",
    emails: [
      { email: "old@example.com", primary: false, verified: true },
      { email: "alice@example.com", primary: true, verified: false },
    ],
  };
  assert.equal((await login(r.cloud, "gh")).status, 303);
  assert.deepEqual(identities(r.cloud), [
    {
      issuer: "https://github.com",
      subject: "1001",
      provider: "gh",
      email: "alice@example.com",
      email_verified: 0,
      orgs: '["67890"]',
    },
  ]);
});

// Fails if Feishu's identity is not tenant_key:open_id, its tenant is not what tenant entries
// match, its email is ever taken as verified (Feishu does not verify it), or PKCE S256 is not said.
test("Feishu: tenant_key:open_id, the tenant, an unverified email", async (t) => {
  const r = await rig(t);
  assert.equal((await login(r.cloud, "fs")).status, 303);
  const q = r.fs.authorizeRequests.at(-1) as URLSearchParams;
  assert.equal(q.get("code_challenge_method"), "S256", "Feishu's default is plain: S256 said");
  assert.equal(
    r.fs.tokenRequests.at(-1)?.form.get("client_secret"),
    r.fs.clientSecret,
    "the secret in the body",
  );
  assert.deepEqual(identities(r.cloud), [
    {
      issuer: "https://open.feishu.cn",
      subject: "t-1:ou_abc",
      provider: "fs",
      email: "bob@example.com",
      email_verified: 0,
      orgs: '["t-1"]',
    },
  ]);
  // The same open_id in another tenant is another person.
  r.fs.user = { ...r.fs.user, tenant_key: "t-2" };
  assert.equal((await login(r.cloud, "fs")).status, 303);
  assert.equal(identities(r.cloud).length, 2);
  // A failure Feishu reports with HTTP 200 and a non-zero code.
  r.fs.userInfoCode = 20021;
  const failed = await login(r.cloud, "fs");
  assert.equal(failed.status, 400);
  assert.ok(!failed.session);
  assert.ok(
    r.logs.some((l) => /user_info code 20021/.test(l)),
    r.logs.join("\n"),
  );
});

// Fails if the admission list does not see GitHub organisations by id, Feishu tenants by
// tenant_key, or lets a Feishu user in by an email entry.
test("the admission list: GitHub organisations, Feishu tenants, never a Feishu email", async (t) => {
  const r = await rig(t, [
    { provider: "gh", org: "67890" },
    { provider: "fs", tenant: "t-1" },
    { provider: null, email: "carol@example.com" },
  ]);
  assert.equal((await login(r.cloud, "gh")).status, 303);
  r.gh.user = { ...r.gh.user, id: 1002, orgs: [11111] };
  assert.equal((await login(r.cloud, "gh")).status, 403);
  assert.equal((await login(r.cloud, "fs")).status, 303);
  r.fs.user = {
    open_id: "ou_x",
    tenant_key: "t-9",
    name: "Carol",
    email: "carol@example.com",
    enterprise_email: "carol@example.com",
  };
  const refused = await login(r.cloud, "fs");
  assert.equal(refused.status, 403, "Feishu's email is never verified");
  assert.match(refused.body, /The fs account t-9:ou_x is not on this deployment's admission list/);
});

// Fails if a token endpoint that never answers holds the login for the HTTP client's minutes, or
// a refusal by GitHub or Feishu is not told apart in the log by its error code.
test("GitHub and Feishu: requests time out; a refusal logged by its code", async (t) => {
  const r = await rig(t, null, 300);
  r.gh.hangToken = true;
  const startedAt = Date.now();
  const hung = await login(r.cloud, "gh");
  assert.equal(hung.status, 400);
  assert.ok(Date.now() - startedAt < 5_000, "within the timeout");
  r.gh.hangToken = false;
  assert.equal((await login(r.cloud, "gh")).status, 303);
  const start = await fetch(at(r.cloud, "/login/fs"), {
    method: "POST",
    headers: { origin: ORIGIN },
    redirect: "manual",
  });
  const binding = /^__Host-batolin-login=([A-Za-z0-9_-]+);/.exec(
    start.headers.get("set-cookie") ?? "",
  )?.[1];
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
  const denied = await fetch(at(r.cloud, `/login/fs/callback?error=access_denied&state=${state}`), {
    headers: { cookie: `${LOGIN_COOKIE}=${binding}` },
    redirect: "manual",
  });
  assert.equal(denied.status, 400);
  assert.ok(
    r.logs.some((l) => /fs: the provider answered error=access_denied/.test(l)),
    r.logs.join("\n"),
  );
});

// Fails if a member of more than a page of organisations, admitted by one on a later page, is
// refused (the next pages not followed).
test("GitHub organisations: every page is read", async (t) => {
  const r = await rig(t, [{ provider: "gh", org: "70120" }]);
  r.gh.user = { ...r.gh.user, orgs: Array.from({ length: 150 }, (_, i) => 70000 + i) };
  assert.equal((await login(r.cloud, "gh")).status, 303, r.logs.join("\n"));
  const row = r.cloud.stores.control.prepare("SELECT orgs FROM user_identities").get() as {
    orgs: string;
  };
  assert.equal((JSON.parse(row.orgs) as string[]).length, 150);
});

// Fails if a token that may not read emails stops a login the account or organisation admits,
// or if an organisation id given as a string is taken.
test("GitHub: no email when that API fails; organisation ids only as numbers", async (t) => {
  const r = await rig(t, [
    { provider: "gh", account: "1001" },
    { provider: "gh", org: "55555" },
  ]);
  r.gh.emailsStatus = 403;
  assert.equal((await login(r.cloud, "gh")).status, 303, r.logs.join("\n"));
  assert.ok(
    r.logs.some((l) => /\/user\/emails.*HTTP 403; no email taken/.test(l)),
    r.logs.join("\n"),
  );
  const row = r.cloud.stores.control.prepare("SELECT email FROM user_identities").get() as {
    email: string | null;
  };
  assert.equal(row.email, null);
  r.gh.user = { ...r.gh.user, id: 1002 };
  r.gh.orgsBody = [{ id: "55555" }, { id: -1 }, { id: 1.5 }];
  assert.equal((await login(r.cloud, "gh")).status, 403, "a string id is not an organisation id");
});

// Fails if GET /user's id is taken when it is not a positive integer, or the user API's
// non-2xx, hang or redirect does not fail the login.
test("GitHub: the user API's id, status, timeout and redirects", async (t) => {
  const r = await rig(t, null, 300);
  for (const id of ["1001", 0, -5, 1.5]) {
    r.gh.userBody = { id, login: "alice" };
    assert.equal((await login(r.cloud, "gh")).status, 400, `id ${JSON.stringify(id)}`);
  }
  r.gh.userBody = null;
  r.gh.userStatus = 500;
  assert.equal((await login(r.cloud, "gh")).status, 400, "non-2xx");
  r.gh.userStatus = 200;
  r.gh.userRedirect = true;
  assert.equal((await login(r.cloud, "gh")).status, 400, "a redirect is not followed");
  r.gh.userRedirect = false;
  r.gh.userHang = true;
  const startedAt = Date.now();
  assert.equal((await login(r.cloud, "gh")).status, 400, "a hang times out");
  assert.ok(Date.now() - startedAt < 5_000);
  r.gh.userHang = false;
  assert.equal(
    await r.cloud.stores.control.prepare("SELECT count(*) AS n FROM users").get()?.["n"],
    0,
  );
});

// Fails if a Feishu user without a tenant_key (or with ":" in it or the open_id) is taken: the
// account would fall back to the open_id alone, which another enterprise may also have.
test("Feishu: tenant_key and open_id both required, without colons", async (t) => {
  const r = await rig(t);
  for (const user of [
    { open_id: "ou_abc", name: "Bob" },
    { open_id: "ou_abc", tenant_key: "t:1", name: "Bob" },
    { open_id: "ou:abc", tenant_key: "t-1", name: "Bob" },
  ]) {
    r.fs.user = user;
    assert.equal((await login(r.cloud, "fs")).status, 400, JSON.stringify(user));
  }
  assert.ok(r.logs.some((l) => /no usable open_id and tenant_key/.test(l)));
});

// Fails if a malformed error code from the provider reaches the log as it came.
test("a malformed error code is logged as such", async (t) => {
  const r = await rig(t);
  const start = await fetch(at(r.cloud, "/login/gh"), {
    method: "POST",
    headers: { origin: ORIGIN },
    redirect: "manual",
  });
  const binding = /^__Host-batolin-login=([A-Za-z0-9_-]+);/.exec(
    start.headers.get("set-cookie") ?? "",
  )?.[1];
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
  await fetch(at(r.cloud, `/login/gh/callback?error=a%0Ab&state=${state}`), {
    headers: { cookie: `${LOGIN_COOKIE}=${binding}` },
    redirect: "manual",
  });
  assert.ok(
    r.logs.some((l) => /gh: the provider answered error=\(malformed\)/.test(l)),
    r.logs.join("\n"),
  );
});
