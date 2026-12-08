// The passkey pages end to end over HTTP (5.1, 5.10), with the software authenticator: first
// trust (a first passkey with the login alone, only while there is none); the challenge bound
// to the web session, single use, short-lived; a reset that removes the passkeys and ends the
// web sessions, after which the first passkey needs the code; the administrator's command.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openDatabase } from "@fluxvita/batolin/src/sqlite.ts";
import { type Cloud, startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { CONTROL_MIGRATIONS } from "../src/storage.ts";
import { Accounts, sessionHash } from "../src/web/accounts.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";
import { RESET_CODE_MS, resetPasskeys } from "../src/web/passkey-reset.ts";
import { CHALLENGE_MS, PasskeyStore } from "../src/web/passkey-store.ts";
import { FakeAuthenticator, type Faults } from "./fake-authenticator.ts";

const ORIGIN = "https://batolin.example.com";
const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
type T = { after: (fn: () => void | Promise<void>) => void };

async function rig(t: T, admission: unknown = undefined) {
  const dir = mkdtempSync(join(tmpdir(), "bl-passkeys-"));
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
        { id: "gh", kind: "github", client_id: "Ov23li-test", client_secret_env: "S" },
      ],
      ...(admission === undefined ? {} : { admission }),
    }),
  );
  let now = Date.now();
  const logs: string[] = [];
  const cloud = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
    configFile: file,
    log: (l) => logs.push(l),
    now: () => now,
    secrets: new Map([
      ["corp", "s"],
      ["gh", "s"],
    ]),
  });
  t.after(() => cloud.close());
  const clock = () => now;
  const accounts = new Accounts(cloud.stores.control, clock);
  const store = new PasskeyStore(cloud.stores.control, clock);
  const user = (subject: string) =>
    accounts.login({
      issuer: "https://idp.example.com",
      subject,
      provider: "corp",
      displayName: `User ${subject}`,
      email: null,
      emailVerified: false,
      orgs: [],
    });
  return {
    cloud,
    file,
    dir,
    accounts,
    store,
    user,
    logs,
    clock,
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

/** Options, then the authenticator's answer to them: what the page's script does. */
async function begin(cloud: Cloud, session: string, extra: Record<string, unknown> = {}) {
  const o = await post(cloud, "/passkeys/register/options", extra, session);
  return o;
}

function answer(a: FakeAuthenticator, options: Record<string, unknown>, f: Faults = {}) {
  const rp = options["rp"] as { id: string };
  const user = options["user"] as { id: string };
  return a.create(
    { challenge: options["challenge"] as string, rpId: rp.id, origin: ORIGIN, userId: user.id },
    f,
  );
}

// Fails if a user with no passkey cannot register a first one with their login alone, if it is
// not recorded with a passkey.added notice, or if a second "first" one is let in.
test("first trust: a first passkey with the login alone, and only one", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const session = r.accounts.createSession(id);
  const page = await get(r.cloud, "/passkeys", session);
  assert.equal(page.status, 200);
  assert.match(page.body, /You have no passkey yet/);
  assert.match(page.body, /<form id="register-passkey">/);
  assert.doesNotMatch(page.body, /reset_code/, "no reset: no code asked");
  assert.match(page.body, /<script src="\/static\/webauthn\.js" defer><\/script>/);
  assert.doesNotMatch(page.body, /<script>/, "no inline script");
  const o = await begin(r.cloud, session);
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.equal((o.body["user"] as { id: string }).id, id, "the user handle is users.id");
  assert.equal((o.body["user"] as { name: string }).name, "User u-1");
  const a = new FakeAuthenticator();
  const done = await post(r.cloud, "/passkeys/register", { response: answer(a, o.body) }, session);
  assert.deepEqual(done, { status: 200, body: { ok: true } });
  assert.equal(r.store.count(id), 1);
  assert.deepEqual(
    r.store.notices(id).map((n) => n["event"]),
    ["passkey.added"],
  );
  const listed = await get(r.cloud, "/passkeys", session);
  assert.match(
    listed.body,
    /only on its device · model \(as it says\) 01234567-89ab-cdef-0123-456789abcdef/,
  );
  assert.doesNotMatch(listed.body, /register-passkey/);
  assert.equal(
    (await begin(r.cloud, session)).status,
    409,
    "a further one is added with an existing one",
  );
});

// Fails if two first registrations started before either finished both get in (5.10: one does).
test("two first registrations at once: one gets in", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const s1 = r.accounts.createSession(id);
  const s2 = r.accounts.createSession(id);
  const o1 = await begin(r.cloud, s1);
  const o2 = await begin(r.cloud, s2);
  const first = await post(
    r.cloud,
    "/passkeys/register",
    { response: answer(new FakeAuthenticator(), o1.body) },
    s1,
  );
  const second = await post(
    r.cloud,
    "/passkeys/register",
    { response: answer(new FakeAuthenticator(), o2.body) },
    s2,
  );
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
  assert.equal(r.store.count(id), 1);
});

// Fails if a registration is taken with a challenge issued to another web session, a second
// time, after it expired, or when its WebAuthn checks fail; or if any of those records a passkey.
test("the challenge: this web session's, once, before it expires; the checks must pass", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const mine = r.accounts.createSession(id);
  const other = r.accounts.createSession(id);
  const a = new FakeAuthenticator();
  const o = await begin(r.cloud, mine);
  const signed = answer(a, o.body);
  assert.equal(
    (await post(r.cloud, "/passkeys/register", { response: signed }, other)).status,
    400,
    "another session",
  );
  const late = await begin(r.cloud, mine);
  r.advance(CHALLENGE_MS);
  assert.equal(
    (await post(r.cloud, "/passkeys/register", { response: answer(a, late.body) }, mine)).status,
    400,
    "expired",
  );
  const bad = await begin(r.cloud, mine);
  assert.equal(
    (
      await post(
        r.cloud,
        "/passkeys/register",
        { response: answer(a, bad.body, { origin: "https://evil.example" }) },
        mine,
      )
    ).status,
    400,
    "a check fails",
  );
  assert.ok(r.logs.some((l) => /passkey registration for .* refused/.test(l)));
  assert.equal(r.store.count(id), 0);
  const good = await begin(r.cloud, mine);
  const response = answer(a, good.body);
  assert.equal((await post(r.cloud, "/passkeys/register", { response }, mine)).status, 200);
  assert.equal((await post(r.cloud, "/passkeys/register", { response }, mine)).status, 400, "used");
});

// Fails if the passkey endpoints take a request without the cloud's own Origin, a login, or an
// admitted user, or the page is shown to someone not logged in.
test("only a logged-in, admitted user, from this origin", async (t) => {
  const r = await rig(t, [{ provider: "corp", account: "u-1" }]);
  const ok = r.accounts.createSession(r.user("u-1"));
  const out = r.accounts.createSession(r.user("u-2"));
  assert.equal(
    (await post(r.cloud, "/passkeys/register/options", {}, ok, null)).status,
    403,
    "no Origin",
  );
  assert.equal(
    (await post(r.cloud, "/passkeys/register/options", {}, ok, "https://evil.example")).status,
    403,
  );
  assert.equal((await post(r.cloud, "/passkeys/register/options", {}, null)).status, 401);
  assert.equal(
    (await post(r.cloud, "/passkeys/register/options", {}, out)).status,
    403,
    "not admitted",
  );
  assert.equal((await post(r.cloud, "/passkeys/register", {}, out)).status, 403);
  const anon = await get(r.cloud, "/passkeys", null);
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get("location"), "/login?next=/passkeys");
  assert.equal((await get(r.cloud, "/passkeys", out)).status, 403);
});

// Fails if a reset leaves a passkey or a web session, sends no notice, or lets the first passkey
// after it in without the right code; or if a code is taken twice, after 5 wrong tries, or after
// an hour.
test("a reset: passkeys and web sessions gone; the first passkey after it needs the code", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const old = r.accounts.createSession(id);
  const a = new FakeAuthenticator();
  const o = await begin(r.cloud, old);
  await post(r.cloud, "/passkeys/register", { response: answer(a, o.body) }, old);
  assert.equal(r.store.count(id), 1);
  const code = resetPasskeys(r.cloud.stores.control, id, r.clock);
  assert.match(code, /^[A-Za-z0-9_-]{43}$/, "256 bits");
  assert.equal(r.store.count(id), 0);
  assert.doesNotMatch((await get(r.cloud, "/", old)).body, /Logged in/, "web sessions ended");
  assert.deepEqual(
    r.store.notices(id).map((n) => n["event"]),
    ["passkey.added", "passkey.reset"],
  );
  const stored = JSON.stringify(
    r.cloud.stores.control.prepare("SELECT * FROM passkey_resets").all(),
  );
  assert.ok(!stored.includes(code), "only the code's hash is kept");
  // A session from after the reset (one created in the same millisecond counts as before).
  r.advance(1);
  const session = r.accounts.createSession(id);
  assert.match((await get(r.cloud, "/passkeys", session)).body, /name="reset_code"/);
  assert.equal((await begin(r.cloud, session)).status, 403, "no code");
  assert.equal((await begin(r.cloud, session, { reset_code: "wrong" })).status, 403);
  const withCode = await begin(r.cloud, session, { reset_code: code });
  assert.equal(withCode.status, 200);
  const done = await post(
    r.cloud,
    "/passkeys/register",
    { response: answer(a, withCode.body), reset_code: code },
    session,
  );
  assert.equal(done.status, 200);
  assert.equal(r.store.count(id), 1);
  // Used: removed again by hand, the same code does not let another first passkey in.
  r.cloud.stores.control.prepare("DELETE FROM passkeys WHERE user_id = ?").run(id);
  assert.equal((await begin(r.cloud, session, { reset_code: code })).status, 403, "used");
  // Five wrong tries void a code; an hour expires one.
  const id2 = r.user("u-2");
  const code2 = resetPasskeys(r.cloud.stores.control, id2, r.clock);
  r.advance(1);
  const s2b = r.accounts.createSession(id2);
  for (let i = 0; i < 5; i++) await begin(r.cloud, s2b, { reset_code: `wrong-${i}` });
  assert.equal(
    (await begin(r.cloud, s2b, { reset_code: code2 })).status,
    403,
    "void after 5 wrong tries",
  );
  const id3 = r.user("u-3");
  const code3 = resetPasskeys(r.cloud.stores.control, id3, r.clock);
  r.advance(1);
  const s3 = r.accounts.createSession(id3);
  r.advance(RESET_CODE_MS);
  assert.equal((await begin(r.cloud, s3, { reset_code: code3 })).status, 403, "expired");
});

// Fails if the registration can skip the code the options asked for (the code checked again, and
// used up, with the passkey).
test("a reset: the code is checked again when the passkey is recorded", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const code = resetPasskeys(r.cloud.stores.control, id, r.clock);
  r.advance(1);
  const session = r.accounts.createSession(id);
  const o = await begin(r.cloud, session, { reset_code: code });
  const res = await post(
    r.cloud,
    "/passkeys/register",
    { response: answer(new FakeAuthenticator(), o.body) },
    session,
  );
  assert.equal(res.status, 403, "no code with the registration");
  assert.equal(r.store.count(id), 0);
  // Wrong codes at the registration count too: kept, not rolled back with the refusal.
  const failures = () =>
    (
      r.cloud.stores.control
        .prepare("SELECT failures FROM passkey_resets WHERE user_id = ?")
        .get(id) as { failures: number }
    ).failures;
  const before = failures();
  const o2 = await begin(r.cloud, session, { reset_code: code });
  await post(
    r.cloud,
    "/passkeys/register",
    { response: answer(new FakeAuthenticator(), o2.body), reset_code: "wrong" },
    session,
  );
  assert.equal(failures(), before + 1);
  // The code as copied, with a line break: the same code.
  const o3 = await begin(r.cloud, session, { reset_code: ` ${code}\n` });
  assert.equal(o3.status, 200);
  const done = await post(
    r.cloud,
    "/passkeys/register",
    { response: answer(new FakeAuthenticator(), o3.body), reset_code: `${code}\n` },
    session,
  );
  assert.equal(done.status, 200);
});

// Fails if the administrator's command does not reset the user named by provider and account, or
// does not refuse an unknown one.
test("the reset command: the user of the named provider only", async (t) => {
  const r = await rig(t);
  const corpUser = r.user("u-1");
  // The same account identifier at GitHub: another person (5.1), not to be reset.
  const ghUser = r.accounts.login({
    issuer: "https://github.com",
    subject: "u-1",
    provider: "gh",
    displayName: "Other",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const key = (credentialId: string, userId: string) =>
    r.store.add({
      credentialId,
      userId,
      publicKey: new Uint8Array([1]),
      alg: -7,
      signCount: 0,
      aaguid: "x",
      backupEligible: false,
      backupState: false,
      transports: [],
    });
  key("cred-corp", corpUser);
  key("cred-gh", ghUser);
  const run = (provider: string, account: string) =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        [MAIN, "reset-passkeys", "--config", r.file, "--provider", provider, "--account", account],
        { stdio: "pipe" },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c) => {
        stdout += c;
      });
      child.stderr.on("data", (c) => {
        stderr += c;
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
  const done = await run("gh", "u-1");
  assert.equal(done.code, 0, done.stderr);
  assert.ok(/\n([A-Za-z0-9_-]{43})\n$/.exec(done.stdout)?.[1], done.stdout);
  assert.equal(r.store.count(ghUser), 0, "the GitHub user reset");
  assert.equal(r.store.count(corpUser), 1, "the OIDC user with the same identifier untouched");
  const unknown = await run("corp", "nobody");
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /no user with the corp account nobody/);
});

// Fails if a write that meets another process's write lock (the administrator's command beside
// the running cloud) fails at once instead of waiting a few seconds for it.
test("a write waits for another process's write lock", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const sqlite = new URL("../../local/src/sqlite.ts", import.meta.url).href;
  const storage = new URL("../src/storage.ts", import.meta.url).href;
  const db = join(r.dir, "data", "control.db");
  const script = `
    import { openDatabase } from ${JSON.stringify(sqlite)};
    import { CONTROL_MIGRATIONS } from ${JSON.stringify(storage)};
    const db = openDatabase(${JSON.stringify(db)}, { migrations: CONTROL_MIGRATIONS });
    db.exec("BEGIN IMMEDIATE");
    process.stdout.write("locked\\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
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
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (c) => {
      if (String(c).includes("locked")) resolve();
    });
    child.once("exit", () => reject(new Error(`the child exited: ${stderr}`)));
  });
  const startedAt = Date.now();
  // A write on the cloud's own connection while the child holds the lock.
  r.store.issueChallenge({ purpose: "assert", userId: id, sessionHash: "s" });
  assert.ok(Date.now() - startedAt >= 200, "it waited for the lock");
});

test("the page's script: served from this origin, as JavaScript, under the CSP", async (t) => {
  const r = await rig(t);
  const js = await get(r.cloud, "/static/webauthn.js", null);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type") ?? "", /^text\/javascript/);
  assert.match(js.body, /navigator\.credentials\.create/);
  assert.match(js.headers.get("content-security-policy") ?? "", /script-src 'self';/);
});

// Fails if a first passkey is taken with a registration challenge that has no reserved proposal
// (5.10: the passkey-add challenge is bound to one).
test("a first passkey only with the passkey-add challenge of a reserved proposal", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const session = r.accounts.createSession(id);
  const challenge = r.store.issueChallenge({
    purpose: "register",
    userId: id,
    sessionHash: sessionHash(session),
  });
  const response = new FakeAuthenticator().create({
    challenge,
    rpId: "batolin.example.com",
    origin: ORIGIN,
    userId: id,
  });
  assert.equal((await post(r.cloud, "/passkeys/register", { response }, session)).status, 400);
  assert.equal(r.store.count(id), 0);
});

// Fails if the running cloud keeps anything of a user's web sessions or passkeys in memory: a
// reset made on another connection to control.db (as the administrator's command, another
// process, makes it) must be seen on the very next request.
test("a reset on another connection is seen by the running cloud at once", async (t) => {
  const r = await rig(t);
  const id = r.user("u-1");
  const old = r.accounts.createSession(id);
  const a = new FakeAuthenticator();
  const o = await begin(r.cloud, old);
  await post(r.cloud, "/passkeys/register", { response: answer(a, o.body) }, old);
  assert.match((await get(r.cloud, "/", old)).body, /Logged in/);
  assert.doesNotMatch((await get(r.cloud, "/passkeys", old)).body, /name="reset_code"/);
  const other = openDatabase(join(r.cloud.dataDir, "control.db"), {
    migrations: CONTROL_MIGRATIONS,
  });
  try {
    resetPasskeys(other, id, r.clock);
  } finally {
    other.close();
  }
  assert.doesNotMatch((await get(r.cloud, "/", old)).body, /Logged in/, "the session is void");
  r.advance(1);
  const fresh = r.accounts.createSession(id);
  assert.match((await get(r.cloud, "/passkeys", fresh)).body, /name="reset_code"/, "none left");
});
