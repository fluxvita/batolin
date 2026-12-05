// A ceremony as one step (5.10): the challenge read from the client data, taken back once for
// its purpose, user, web session and proposal, and that same string checked; an assertion's count
// recorded by a write that compares again, a count that went back refused with a notice.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStores } from "../src/storage.ts";
import { assert as assertWith, register } from "../src/web/ceremony.ts";
import { PasskeyStore } from "../src/web/passkey-store.ts";
import { relyingParty } from "../src/web/webauthn.ts";
import { FakeAuthenticator } from "./fake-authenticator.ts";

const rp = relyingParty("https://batolin.example.com");

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "bl-cer-"));
  const data = join(dir, "data");
  mkdirSync(data, { mode: 0o700 });
  const stores = openStores(data);
  t.after(() => {
    stores.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const id of ["dXNlci1hbGljZQ", "dXNlci1ib2I"]) {
    stores.control
      .prepare("INSERT INTO users (id, created) VALUES (?, ?)")
      .run(id, "2026-12-05T00:00:00.000Z");
  }
  return new PasskeyStore(stores.control);
}

const ALICE = "dXNlci1hbGljZQ";
const BOB = "dXNlci1ib2I";

async function enrolled(s: PasskeyStore, a: FakeAuthenticator, userId: string) {
  const challenge = s.issueChallenge({
    purpose: "register",
    userId,
    sessionHash: "sess",
    proposalId: "p-1",
  });
  const res = a.create({ challenge, rpId: rp.rpId, origin: rp.origin, userId });
  const r = await register(s, rp, res, { userId, sessionHash: "sess", expectedProposalId: "p-1" });
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(r.proposalId, "p-1");
  assert.ok(s.add({ ...r.passkey, userId }));
}

// Fails if a registration's challenge is taken for another web session or proposal, or once more.
test("registration: the challenge of this session and proposal, once", async (t) => {
  const s = setup(t);
  const a = new FakeAuthenticator();
  const challenge = s.issueChallenge({
    purpose: "register",
    userId: ALICE,
    sessionHash: "sess",
    proposalId: "p-1",
  });
  const res = a.create({ challenge, rpId: rp.rpId, origin: rp.origin, userId: ALICE });
  assert.equal((await register(s, rp, res, { userId: ALICE, sessionHash: "other" })).ok, false);
  const again = s.issueChallenge({
    purpose: "register",
    userId: ALICE,
    sessionHash: "sess",
    proposalId: "p-1",
  });
  const res2 = a.create({ challenge: again, rpId: rp.rpId, origin: rp.origin, userId: ALICE });
  assert.equal(
    (await register(s, rp, res2, { userId: ALICE, sessionHash: "sess", expectedProposalId: "p-2" }))
      .ok,
    false,
  );
  const ok = s.issueChallenge({ purpose: "register", userId: ALICE, sessionHash: "sess" });
  const res3 = a.create({ challenge: ok, rpId: rp.rpId, origin: rp.origin, userId: ALICE });
  assert.ok((await register(s, rp, res3, { userId: ALICE, sessionHash: "sess" })).ok);
  assert.equal(
    (await register(s, rp, res3, { userId: ALICE, sessionHash: "sess" })).ok,
    false,
    "once",
  );
});

// Fails if an assertion with another user's passkey is taken, or a count that went back (after a
// reported 0) is taken or not notified (S1 of the review, end to end).
test("assertion: the user's own passkey; a count that went back refused and notified", async (t) => {
  const s = setup(t);
  const a = new FakeAuthenticator();
  await enrolled(s, a, ALICE);
  const once = async (signCount: number, userId = ALICE) => {
    const challenge = s.issueChallenge({ purpose: "assert", userId, sessionHash: "sess" });
    const res = a.get({ challenge, rpId: rp.rpId, origin: rp.origin }, { signCount });
    return assertWith(s, rp, res, { userId, sessionHash: "sess" });
  };
  assert.ok((await once(5)).ok);
  assert.ok((await once(0)).ok, "a reported 0 is not compared");
  const back = await once(3);
  assert.equal(back.ok, false);
  assert.equal(!back.ok && back.regressed, true);
  assert.deepEqual(
    s.notices(ALICE).map((n) => n["event"]),
    ["passkey.counter_regressed"],
  );
  assert.equal((await once(6, BOB)).ok, false, "another user's passkey");
  assert.equal(s.get(Buffer.from(a.credentials[0]?.id ?? []).toString("base64url"))?.signCount, 5);
});
