// Users and web sessions as the store keeps them (5.1, 5.10): one user per identity, refreshed
// at each login; sessions by the hash of their cookie, 12 hours, ended by logging out or voided.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStores } from "../src/storage.ts";
import { Accounts, type LoginIdentity, WEB_SESSION_MS } from "../src/web/accounts.ts";

function store(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "bl-acc-"));
  const data = join(dir, "data");
  mkdirSync(data, { mode: 0o700 });
  const stores = openStores(data);
  t.after(() => {
    stores.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let now = 1_800_000_000_000;
  const accounts = new Accounts(stores.control, () => now);
  return { stores, accounts, advance: (ms: number) => (now += ms) };
}

const alice: LoginIdentity = {
  issuer: "https://idp.example.com",
  subject: "u-1",
  provider: "corp",
  displayName: "Alice Example",
  email: "alice@example.com",
  emailVerified: true,
  orgs: ["eng"],
};

// Fails if a second login of the same identity makes another user, what the provider says at
// a login does not replace what it said before, or the same subject at another issuer is taken
// for the same person (5.1: never merged).
test("one user per identity, refreshed at each login", (t) => {
  const s = store(t);
  const id = s.accounts.login(alice);
  assert.equal(
    s.accounts.login({ ...alice, displayName: "Alice E.", orgs: ["ops"], emailVerified: false }),
    id,
  );
  assert.deepEqual(s.accounts.account(id), {
    ...alice,
    userId: id,
    displayName: "Alice E.",
    orgs: ["ops"],
    emailVerified: false,
  });
  const other = s.accounts.login({ ...alice, issuer: "https://github.com", provider: "gh" });
  assert.notEqual(other, id);
  const users = s.stores.control.prepare("SELECT count(*) AS n FROM users").get() as { n: number };
  assert.equal(users.n, 2);
  assert.equal(s.accounts.account("nobody"), null);
});

// Fails if the cookie's value is stored (the database alone would log someone in), a session
// outlives 12 hours, logging out leaves it valid, or voiding the user's sessions leaves an old one
// valid or a new one void.
test("web sessions: the hash only, 12 hours, logout, voided", (t) => {
  const s = store(t);
  const id = s.accounts.login(alice);
  const value = s.accounts.createSession(id);
  assert.match(value, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(s.accounts.sessionUser(value), id);
  const rows = JSON.stringify(s.stores.control.prepare("SELECT * FROM web_sessions").all());
  assert.ok(!rows.includes(value), "only the hash is kept");
  assert.equal(s.accounts.sessionUser("not-a-session"), null);
  s.advance(WEB_SESSION_MS - 1);
  assert.equal(s.accounts.sessionUser(value), id);
  s.advance(1);
  assert.equal(s.accounts.sessionUser(value), null, "12 hours later");
  const second = s.accounts.createSession(id);
  s.accounts.endSession(second);
  assert.equal(s.accounts.sessionUser(second), null, "logged out");
  const old = s.accounts.createSession(id);
  s.accounts.voidSessions(id);
  assert.equal(s.accounts.sessionUser(old), null, "voided");
  s.advance(5);
  const fresh = s.accounts.createSession(id);
  assert.equal(s.accounts.sessionUser(fresh), id, "a session after it is valid");
  assert.equal(WEB_SESSION_MS, 12 * 3600 * 1000);
});
