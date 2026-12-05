// Passkeys' WebAuthn checks (5.10), against the software authenticator: each check 5.10 names
// gets an input that fails it. Registration: type, challenge, origin, rpIdHash, UP and UV, the
// algorithm. Assertion: type, challenge, origin, rpIdHash, UP and UV, the signature against the
// stored key, the credential; the sign count as 5.10 compares it.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredPasskey } from "../src/web/passkey-store.ts";
import {
  assertionOptions,
  registrationOptions,
  relyingParty,
  verifyAssertion,
  verifyRegistration,
} from "../src/web/webauthn.ts";
import { FakeAuthenticator, type Faults } from "./fake-authenticator.ts";

const rp = relyingParty("https://batolin.example.com");
const user = { id: "dXNlci0xMjM0NTY3OA", name: "Alice Example" };
const CHALLENGE = "Y2hhbGxlbmdlLW9uZS10d28tdGhyZWUtZm91cg";

async function registered(alg: -7 | -257 = -7) {
  const a = new FakeAuthenticator();
  const res = a.create({
    challenge: CHALLENGE,
    rpId: rp.rpId,
    origin: rp.origin,
    userId: user.id,
    alg,
  });
  const v = await verifyRegistration(rp, res, CHALLENGE);
  assert.ok(v.ok, v.ok ? "" : v.reason);
  const stored: StoredPasskey = { ...v.passkey, userId: user.id, created: 0, lastUsed: null };
  return { a, stored };
}

test("the options the browser gets: user verification required, attestation none, ES256 and RS256", () => {
  const existing = [{ credentialId: "Y3JlZC0x" } as StoredPasskey];
  const reg = registrationOptions(rp, user, CHALLENGE, existing);
  assert.equal(reg.rp.id, "batolin.example.com");
  assert.equal(reg.user.id, user.id);
  assert.deepEqual(
    reg.pubKeyCredParams.map((p) => p.alg),
    [-7, -257],
  );
  assert.equal(reg.attestation, "none");
  assert.equal(reg.authenticatorSelection.userVerification, "required");
  assert.deepEqual(reg.excludeCredentials, [{ type: "public-key", id: "Y3JlZC0x" }]);
  const get = assertionOptions(rp, CHALLENGE, existing);
  assert.equal(get.rpId, "batolin.example.com");
  assert.equal(get.userVerification, "required");
  assert.deepEqual(get.allowCredentials, [{ type: "public-key", id: "Y3JlZC0x" }]);
});

// Fails if a registration is accepted with the wrong type, challenge, origin or relying party,
// without user presence or verification, or with an algorithm 5.10 does not accept.
test("registration: every check 5.10 names", async () => {
  for (const alg of [-7, -257] as const) {
    const { stored, a } = await registered(alg);
    assert.equal(stored.alg, alg);
    assert.equal(stored.aaguid, "01234567-89ab-cdef-0123-456789abcdef");
    assert.equal(
      stored.credentialId,
      Buffer.from(a.credentials[0]?.id ?? []).toString("base64url"),
    );
  }
  const refused: [string, Faults][] = [
    ["type", { type: "webauthn.get" }],
    ["challenge", { challenge: "b3RoZXItY2hhbGxlbmdl" }],
    ["origin", { origin: "https://evil.example" }],
    ["origin's port", { origin: "https://batolin.example.com:8443" }],
    ["origin's scheme", { origin: "http://batolin.example.com" }],
    ["a subdomain", { origin: "https://sub.batolin.example.com" }],
    ["rpIdHash", { rpId: "evil.example" }],
    ["UP", { up: false }],
    ["UV", { uv: false }],
  ];
  for (const [what, f] of refused) {
    const a = new FakeAuthenticator();
    const res = a.create(
      { challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin, userId: user.id },
      f,
    );
    const v = await verifyRegistration(rp, res, CHALLENGE);
    assert.equal(v.ok, false, what);
  }
  const ed = new FakeAuthenticator();
  const res = ed.create({
    challenge: CHALLENGE,
    rpId: rp.rpId,
    origin: rp.origin,
    userId: user.id,
    alg: -8,
  });
  assert.equal((await verifyRegistration(rp, res, CHALLENGE)).ok, false, "EdDSA is not accepted");
  assert.equal(
    (await verifyRegistration(rp, { garbage: true }, CHALLENGE)).ok,
    false,
    "not a response",
  );
});

test("registration: whether it can be and is backed up (BE, BS)", async () => {
  const a = new FakeAuthenticator();
  const res = a.create(
    { challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin, userId: user.id },
    { be: true, bs: true },
  );
  const v = await verifyRegistration(rp, res, CHALLENGE);
  assert.ok(v.ok);
  assert.equal(v.passkey.backupEligible, true);
  assert.equal(v.passkey.backupState, true);
  const plain = await registered();
  assert.equal(plain.stored.backupEligible, false);
  assert.equal(plain.stored.backupState, false);
});

// Fails if an assertion is accepted with the wrong type, challenge, origin or relying party,
// without user presence or verification, with a signature that does not check out against the
// stored key, or for another credential than the stored one.
test("assertion: every check 5.10 names", async () => {
  const { a, stored } = await registered();
  const get = (f: Faults = {}) =>
    a.get({ challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin }, f);
  const ok = await verifyAssertion(rp, get(), CHALLENGE, stored, user.id);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
  const refused: [string, Faults][] = [
    ["type", { type: "webauthn.create" }],
    ["challenge", { challenge: "b3RoZXItY2hhbGxlbmdl" }],
    ["origin", { origin: "https://evil.example" }],
    ["rpIdHash", { rpId: "evil.example" }],
    ["UP", { up: false }],
    ["UV", { uv: false }],
    ["signature", { badSignature: true }],
  ];
  for (const [what, f] of refused) {
    const v = await verifyAssertion(rp, get(f), CHALLENGE, stored, user.id);
    assert.equal(v.ok, false, what);
    assert.equal(!v.ok && v.regressed, false, what);
  }
  const other = await registered();
  assert.equal(
    (await verifyAssertion(rp, get(), CHALLENGE, other.stored, user.id)).ok,
    false,
    "another credential",
  );
  // The same key under another credential id: only the id tells them apart.
  const otherIdSameKey = { ...stored, credentialId: other.stored.credentialId };
  assert.equal(
    (await verifyAssertion(rp, get(), CHALLENGE, otherIdSameKey, user.id)).ok,
    false,
    "another id",
  );
  const sameIdOtherKey = { ...stored, publicKey: other.stored.publicKey };
  assert.equal(
    (await verifyAssertion(rp, get(), CHALLENGE, sameIdOtherKey, user.id)).ok,
    false,
    "another key",
  );
});

// Fails if the sign count is not compared as 5.10 says: not when either side is 0 (an
// authenticator that does not count, even after a stored count), refused when it does not go up.
test("assertion: the sign count, as 5.10 compares it", async () => {
  const { a, stored } = await registered();
  const at = (count: number, storedCount: number) =>
    verifyAssertion(
      rp,
      a.get({ challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin }, { signCount: count }),
      CHALLENGE,
      {
        ...stored,
        signCount: storedCount,
      },
      user.id,
    );
  assert.deepEqual(await at(5, 0), { ok: true, signCount: 5 }, "stored 0: not compared");
  assert.deepEqual(await at(0, 5), { ok: true, signCount: 0 }, "reported 0: not compared");
  assert.deepEqual(await at(6, 5), { ok: true, signCount: 6 });
  for (const count of [5, 3]) {
    const v = await at(count, 5);
    assert.equal(v.ok, false, String(count));
    assert.equal(!v.ok && v.regressed, true, String(count));
  }
});

// Fails if a ceremony in a frame of another site (crossOrigin true, or a topOrigin) is taken: the
// library does not check it at registration, and at assertion only with a topOrigin.
test("a ceremony in a frame of another site is refused, registering or asserting", async () => {
  for (const f of [
    { crossOrigin: true },
    { crossOrigin: true, topOrigin: "https://evil.example" },
    { topOrigin: "https://evil.example" },
  ] as Faults[]) {
    const a = new FakeAuthenticator();
    const res = a.create(
      { challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin, userId: user.id },
      f,
    );
    assert.equal((await verifyRegistration(rp, res, CHALLENGE)).ok, false, JSON.stringify(f));
  }
  const { a, stored } = await registered();
  const framed = a.get(
    { challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin },
    { crossOrigin: true },
  );
  assert.equal((await verifyAssertion(rp, framed, CHALLENGE, stored, user.id)).ok, false);
});

// Fails if an attestation format other than none reaches the library (its ASN.1 and X.509 paths
// would then see what a client sends), or a response whose id is not the credential's is taken.
test("registration: attestation none only; the response's id is the credential's", async () => {
  for (const fmt of ["packed", "tpm", "fido-u2f", "android-key", "apple", "android-safetynet"]) {
    const a = new FakeAuthenticator();
    const res = a.create(
      { challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin, userId: user.id },
      { fmt },
    );
    const v = await verifyRegistration(rp, res, CHALLENGE);
    assert.equal(v.ok, false, fmt);
    assert.equal(!v.ok && v.reason, `attestation format ${fmt} is not none`, fmt);
  }
  const a = new FakeAuthenticator();
  const res = a.create({ challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin, userId: user.id });
  const renamed = { ...res, id: "b3RoZXItaWQ", rawId: "b3RoZXItaWQ" };
  assert.equal((await verifyRegistration(rp, renamed, CHALLENGE)).ok, false, "another id");
});

// Fails if the transports a client reports are stored as they came (anything, any size).
test("registration: only known transports, each once", async () => {
  const keep = async (transports: unknown) => {
    const a = new FakeAuthenticator();
    const res = a.create(
      { challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin, userId: user.id },
      { transports },
    );
    const v = await verifyRegistration(rp, res, CHALLENGE);
    assert.ok(v.ok, v.ok ? "" : v.reason);
    return v.passkey.transports;
  };
  assert.deepEqual(await keep(["internal", "bogus", "usb", "usb", "hybrid"]), [
    "internal",
    "usb",
    "hybrid",
  ]);
  assert.deepEqual(await keep(Array.from({ length: 5000 }, () => "x".repeat(20))), []);
});

// Fails if an assertion is taken for another user than the stored passkey's, or with a user
// handle that is another user's.
test("assertion: the passkey and the user handle are the expected user's", async () => {
  const { a, stored } = await registered();
  // Without a user handle (it may be left out), only the stored passkey's user tells.
  const credential = a.credentials[0];
  if (credential) credential.userHandle = null;
  const noHandle = a.get({ challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin });
  assert.equal(noHandle.response.userHandle, undefined);
  assert.equal((await verifyAssertion(rp, noHandle, CHALLENGE, stored, "someone-else")).ok, false);
  if (credential) credential.userHandle = Buffer.from(user.id, "base64url");
  const get = (f: Faults = {}) =>
    a.get({ challenge: CHALLENGE, rpId: rp.rpId, origin: rp.origin }, f);
  assert.equal(
    (await verifyAssertion(rp, get(), CHALLENGE, stored, "someone-else")).ok,
    false,
    "another user",
  );
  assert.equal(
    (await verifyAssertion(rp, get({ userHandle: "b3RoZXI" }), CHALLENGE, stored, user.id)).ok,
    false,
  );
  assert.throws(() => relyingParty("http://batolin.example.com"), /https origin/);
  assert.throws(() => relyingParty("https://batolin.example.com/x"), /https origin/);
});
