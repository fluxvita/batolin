// The passkeys' records (5.10): the passkey-add challenge as 5.10 builds it; challenges single
// use, bound to a purpose, a user and a web session, short-lived; a first passkey recorded only
// while the user has none; credential ids unique across the deployment; notices for a user.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStores } from "../src/storage.ts";
import { CHALLENGE_MS, PasskeyStore, passkeyAddChallenge } from "../src/web/passkey-store.ts";

function store(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "bl-pk-"));
  const data = join(dir, "data");
  mkdirSync(data, { mode: 0o700 });
  const stores = openStores(data);
  t.after(() => {
    stores.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const id of ["alice", "bob"]) {
    stores.control
      .prepare("INSERT INTO users (id, created) VALUES (?, ?)")
      .run(id, "2026-12-05T00:00:00.000Z");
  }
  let now = 1_800_000_000_000;
  return {
    stores,
    s: new PasskeyStore(stores.control, () => now),
    advance: (ms: number) => (now += ms),
  };
}

const passkey = (credentialId: string, userId: string) => ({
  credentialId,
  userId,
  publicKey: new Uint8Array([1, 2, 3]),
  alg: -7,
  signCount: 0,
  aaguid: "00000000-0000-0000-0000-000000000000",
  backupEligible: false,
  backupState: false,
  transports: ["internal"],
});

// Fails if the passkey-add challenge is not SHA-256("batolin-passkey-add-v1" ‖ 0x00 ‖
// proposal_id ‖ nonce) as 5.10 writes it.
test("the passkey-add challenge, as 5.10 builds it", () => {
  const expected = createHash("sha256")
    .update(
      Buffer.concat([
        Buffer.from("batolin-passkey-add-v1"),
        Buffer.from([0]),
        Buffer.from("p-1"),
        Buffer.from("n-1"),
      ]),
    )
    .digest("base64url");
  assert.equal(passkeyAddChallenge("p-1", "n-1"), expected);
  assert.notEqual(passkeyAddChallenge("p-1", "n-2"), expected);
  assert.notEqual(passkeyAddChallenge("p-2", "n-1"), expected);
});

// Fails if a challenge is taken twice, for another purpose, user or web session, or after it
// expired; or if a reserved proposal's challenge is not the passkey-add one.
test("challenges: once, for their purpose, user and web session, before they expire", (t) => {
  const { s, advance } = store(t);
  const c = s.issueChallenge({ purpose: "register", userId: "alice", sessionHash: "sess-a" });
  assert.equal(s.consumeChallenge(c, "assert", "alice", "sess-a"), null, "another purpose");
  assert.equal(s.consumeChallenge(c, "register", "bob", "sess-a"), null, "another user");
  assert.equal(s.consumeChallenge(c, "register", "alice", "sess-b"), null, "another web session");
  assert.ok(s.consumeChallenge(c, "register", "alice", "sess-a"));
  assert.equal(s.consumeChallenge(c, "register", "alice", "sess-a"), null, "used");
  const late = s.issueChallenge({ purpose: "assert", userId: "alice", sessionHash: "sess-a" });
  advance(CHALLENGE_MS);
  assert.equal(s.consumeChallenge(late, "assert", "alice", "sess-a"), null, "expired");
  const add = s.issueChallenge({
    purpose: "register",
    userId: "alice",
    sessionHash: "sess-a",
    proposalId: "p-9",
  });
  const taken = s.consumeChallenge(add, "register", "alice", "sess-a");
  assert.equal(taken?.proposalId, "p-9");
  assert.equal(add, passkeyAddChallenge("p-9", taken?.nonce ?? ""));
  assert.equal(CHALLENGE_MS, 5 * 60 * 1000);
});

// Fails if a first passkey is recorded while the user already has one (two first registrations
// at once: one succeeds), or a credential id is recorded twice, for any user.
test("a first passkey only while there is none; credential ids unique across users", (t) => {
  const { s } = store(t);
  assert.ok(s.add(passkey("cred-1", "alice"), { onlyIfFirst: true }));
  assert.equal(s.add(passkey("cred-2", "alice"), { onlyIfFirst: true }), false, "not the first");
  assert.ok(s.add(passkey("cred-2", "alice")), "a further one, without onlyIfFirst");
  assert.equal(s.add(passkey("cred-1", "bob")), false, "taken by another user");
  assert.equal(s.add(passkey("cred-1", "alice")), false, "taken by the same user");
  assert.equal(s.count("alice"), 2);
  assert.equal(s.count("bob"), 0);
  assert.deepEqual(
    s.list("alice").map((p) => p.credentialId),
    ["cred-1", "cred-2"],
  );
  s.used("cred-1", 7);
  assert.equal(s.get("cred-1")?.signCount, 7);
  assert.ok(s.get("cred-1")?.lastUsed);
  assert.deepEqual(s.get("cred-1")?.publicKey, new Uint8Array([1, 2, 3]));
});

test("notices for a user's devices, in order, with when", (t) => {
  const { s } = store(t);
  s.notify("alice", { event: "passkey.added" });
  s.notify("alice", { event: "passkey.counter_regressed" });
  s.notify("bob", { event: "passkey.reset" });
  assert.deepEqual(s.notices("alice"), [
    { event: "passkey.added", at: 1_800_000_000 },
    { event: "passkey.counter_regressed", at: 1_800_000_000 },
  ]);
});

// Fails if a reported 0 resets the stored count (a cloned authenticator could then go back
// unnoticed), two assertions with the same count both pass, or a lower count overwrites a higher
// one (5.10; S1, S2 of the review).
test("the sign count: one conditional write; it never goes down", (t) => {
  const { s } = store(t);
  s.add(passkey("cred-1", "alice"));
  assert.ok(s.used("cred-1", 5));
  assert.ok(s.used("cred-1", 0), "a reported 0 is not compared");
  assert.equal(s.get("cred-1")?.signCount, 5, "and does not reset the stored count");
  assert.equal(s.used("cred-1", 3), false, "3 after 5: went back");
  assert.ok(s.used("cred-1", 9));
  assert.equal(s.used("cred-1", 9), false, "the same count twice: the second went back");
  assert.ok(s.used("cred-1", 11));
  assert.equal(s.used("cred-1", 10), false);
  assert.equal(s.get("cred-1")?.signCount, 11);
  s.add(passkey("cred-0", "alice"));
  assert.ok(s.used("cred-0", 0), "an authenticator that does not count");
  assert.ok(s.used("cred-0", 0));
});

// Fails if a random challenge is short, a challenge is stored as it is, a challenge for another
// proposal is taken, a fixed challenge under 128 bits is issued, or an error other than a taken
// credential id is swallowed.
test("challenges: 256 bits, kept by hash, for their proposal; errors are not swallowed", (t) => {
  const { s, stores } = store(t);
  const c = s.issueChallenge({ purpose: "assert", userId: "alice", sessionHash: "x" });
  assert.equal(Buffer.from(c, "base64url").length, 32);
  assert.ok(
    !JSON.stringify(stores.control.prepare("SELECT * FROM webauthn_challenges").all()).includes(c),
  );
  const add = s.issueChallenge({
    purpose: "register",
    userId: "alice",
    sessionHash: "x",
    proposalId: "p-1",
  });
  assert.equal(s.consumeChallenge(add, "register", "alice", "x", "p-2"), null, "another proposal");
  assert.equal(s.consumeChallenge(add, "register", "alice", "x", "p-1"), null, "and it is used up");
  assert.throws(
    () =>
      s.issueChallenge({
        purpose: "assert",
        userId: "alice",
        sessionHash: "x",
        fixed: { challenge: "c2hvcnQ", nonce: "bm9uY2Utbm9uY2Utbm9uY2U" },
      }),
    /128 bits/,
  );
  assert.throws(() => s.add(passkey("cred-9", "nobody")), /FOREIGN KEY/, "not a taken id: thrown");
});
