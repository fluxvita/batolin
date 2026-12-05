// The cloud's pages for people, end to end over HTTP (5.10 "人那一侧"): who is logged in, shown as
// data; logging out only by a POST from the cloud's own origin; a user the admission list no
// longer admits refused at once, and admitted again once the list says so.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { type Cloud, startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { Accounts } from "../src/web/accounts.ts";
import { SESSION_COOKIE } from "../src/web/http.ts";

const ORIGIN = "https://batolin.example.com";
const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

type T = { after: (fn: () => void | Promise<void>) => void };

/** A cloud started from a configuration file it keeps looking at; with a logged-in user. */
async function rig(t: T, admission: unknown, logs: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "bl-pages-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  const write = (list: unknown) => {
    const doc = {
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
      ...(list === undefined ? {} : { admission: list }),
    };
    writeFileSync(`${file}.tmp`, JSON.stringify(doc));
    renameSync(`${file}.tmp`, file);
  };
  write(admission);
  const cloud = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
    configFile: file,
    log: (l) => logs.push(l),
    secrets: new Map([["corp", "fake-secret"]]),
  });
  t.after(() => cloud.close());
  const accounts = new Accounts(cloud.stores.control);
  const userId = accounts.login({
    issuer: "https://idp.example.com",
    subject: "u-1",
    provider: "corp",
    displayName: "Alice <b>‮Example</b>",
    email: "alice@example.com",
    emailVerified: false,
    orgs: [],
  });
  const session = accounts.createSession(userId);
  return { cloud, accounts, userId, session, write, file };
}

async function request(
  cloud: Cloud,
  path: string,
  init: { method?: string; cookie?: string; origin?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (init.cookie !== undefined) headers["cookie"] = `${SESSION_COOKIE}=${init.cookie}`;
  if (init.origin !== undefined) headers["origin"] = init.origin;
  const res = await fetch(`http://127.0.0.1:${cloud.port}${path}`, {
    method: init.method ?? "GET",
    headers,
    redirect: "manual",
  });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

// Fails if the logged-in account is not shown, is shown with markup or direction characters
// that came from the provider, or the page lacks the headers every page carries.
test("who is logged in, shown as data, on a page that is not cached or framed", async (t) => {
  const r = await rig(t, undefined);
  const anon = await request(r.cloud, "/");
  assert.equal(anon.status, 200);
  assert.match(anon.body, /<a href="\/login">Log in<\/a>/);
  const home = await request(r.cloud, "/", { cookie: r.session });
  assert.equal(home.status, 200);
  assert.match(home.body, /<h1>Logged in as Alice &lt;b&gt;Example&lt;\/b&gt;<\/h1>/);
  assert.doesNotMatch(home.body, /‮/);
  assert.match(home.body, /corp account u-1 · alice@example\.com \(unverified\)/);
  assert.equal(home.headers.get("cache-control"), "no-store");
  assert.match(home.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.match(home.headers.get("content-type") ?? "", /^text\/html/);
  assert.equal(
    (await request(r.cloud, "/", { cookie: "forged" })).body.includes("Logged in"),
    false,
  );
});

// Fails if logging out works without a POST from the cloud's own origin (a link or form on
// another site could end it), or leaves the session valid.
test("logging out: a POST from this origin only", async (t) => {
  const r = await rig(t, undefined);
  for (const origin of [undefined, "https://evil.example"]) {
    const refused = await request(r.cloud, "/logout", {
      method: "POST",
      cookie: r.session,
      ...(origin ? { origin } : {}),
    });
    assert.equal(refused.status, 403, String(origin));
    assert.equal(r.accounts.sessionUser(r.session), r.userId, "still logged in");
  }
  assert.equal(
    (await request(r.cloud, "/logout", { cookie: r.session })).status,
    405,
    "GET changes nothing",
  );
  assert.equal(r.accounts.sessionUser(r.session), r.userId);
  assert.equal((await request(r.cloud, "/", { method: "POST", origin: ORIGIN })).status, 405);
  const out = await request(r.cloud, "/logout", {
    method: "POST",
    cookie: r.session,
    origin: ORIGIN,
  });
  assert.equal(out.status, 303);
  assert.equal(out.headers.get("location"), "/");
  assert.match(
    out.headers.get("set-cookie") ?? "",
    /^__Host-batolin-session=; Path=\/; Max-Age=0; Secure; HttpOnly; SameSite=Lax$/,
  );
  assert.equal(r.accounts.sessionUser(r.session), null);
  assert.doesNotMatch((await request(r.cloud, "/", { cookie: r.session })).body, /Logged in/);
});

// Fails if a user the list no longer admits keeps using their web session until a restart (the
// list is a boundary, checked on every use), or is not admitted again once the list says so.
test("the admission list, checked on every use of a web session", async (t) => {
  const r = await rig(t, [{ provider: "corp", account: "u-1" }]);
  assert.equal((await request(r.cloud, "/", { cookie: r.session })).status, 200);
  r.write([{ provider: "corp", account: "u-2" }]);
  const refused = await request(r.cloud, "/", { cookie: r.session });
  assert.equal(refused.status, 403);
  assert.match(refused.body, /The corp account u-1 is not on this deployment's admission list/);
  r.write([{ provider: "corp", account: "u-1" }]);
  assert.equal((await request(r.cloud, "/", { cookie: r.session })).status, 200, "added back");
  r.accounts.voidSessions(r.userId);
  assert.doesNotMatch(
    (await request(r.cloud, "/", { cookie: r.session })).body,
    /Logged in/,
    "voided",
  );
});

test("a warning at start when there is no admission list", async (t) => {
  const logs: string[] = [];
  await rig(t, undefined, logs);
  assert.ok(
    logs.some((l) => /warning: no admission list: anyone/.test(l)),
    logs.join("\n"),
  );
  const quiet: string[] = [];
  await rig(t, [{ provider: "corp", account: "u-1" }], quiet);
  assert.ok(!quiet.some((l) => /warning: no admission list/.test(l)), quiet.join("\n"));
});

// Fails if the command line starts with a provider whose client secret is not in its environment
// variable.
test("the command line refuses to start without a provider's client secret", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-pages-"));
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
          client_secret_env: "BL_TEST_UNSET_SECRET",
        },
      ],
    }),
  );
  const env = { ...process.env };
  delete env["BL_TEST_UNSET_SECRET"];
  const child = spawn(process.execPath, [MAIN, "--config", file], { stdio: "pipe", env });
  t.after(() => {
    child.kill("SIGKILL");
  });
  let stderr = "";
  child.stderr.on("data", (c) => {
    stderr += c;
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  const code = await new Promise((resolve) => child.once("exit", resolve));
  clearTimeout(timer);
  assert.equal(code, 1, stderr);
  assert.match(
    stderr,
    /refusing to start: provider corp: the environment variable BL_TEST_UNSET_SECRET/,
  );
});
