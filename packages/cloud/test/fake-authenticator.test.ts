// The software authenticator the passkey tests use: its output checks out with node:crypto
// alone, so a passkey test that passes is not passing because the fake is malformed or lax.

import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { test } from "node:test";
import { cbor, FakeAuthenticator } from "./fake-authenticator.ts";

const o = {
  challenge: "Y2hhbGxlbmdl",
  rpId: "batolin.example.com",
  origin: "https://batolin.example.com",
  userId: "dXNlcg",
};

test("the CBOR encoder: integers, strings, bytes, maps", () => {
  assert.equal(cbor(10).toString("hex"), "0a");
  assert.equal(cbor(-7).toString("hex"), "26");
  assert.equal(cbor(-257).toString("hex"), "390100");
  assert.equal(cbor(500).toString("hex"), "1901f4");
  assert.equal(cbor("fmt").toString("hex"), "63666d74");
  assert.equal(cbor(new Uint8Array([1, 2])).toString("hex"), "420102");
  assert.equal(cbor(new Map([[1, 2]])).toString("hex"), "a10102");
});

test("registration and assertion: client data, authenticator data, a signature that verifies", () => {
  const a = new FakeAuthenticator();
  const reg = a.create(o);
  const client = JSON.parse(Buffer.from(reg.response.clientDataJSON, "base64url").toString());
  assert.deepEqual(client, {
    type: "webauthn.create",
    challenge: o.challenge,
    origin: o.origin,
    crossOrigin: false,
  });
  const att = Buffer.from(reg.response.attestationObject, "base64url");
  assert.equal(att[0], 0xa3, "a map of three: fmt, attStmt, authData");
  const asr = a.get({ challenge: "Y2hhbGxlbmdlMg", rpId: o.rpId, origin: o.origin });
  const authData = Buffer.from(asr.response.authenticatorData, "base64url");
  assert.deepEqual(authData.subarray(0, 32), createHash("sha256").update(o.rpId).digest());
  assert.equal(authData[32], 0x05, "UP and UV");
  assert.equal(authData.readUInt32BE(33), 1, "the count goes up");
  const clientData = Buffer.from(asr.response.clientDataJSON, "base64url");
  const signed = Buffer.concat([authData, createHash("sha256").update(clientData).digest()]);
  const key = createPublicKey(
    a.credentials[0]?.publicKey.export({ format: "pem", type: "spki" }) as string,
  );
  assert.ok(verify("sha256", signed, key, Buffer.from(asr.response.signature, "base64url")));
  const bad = a.get({ challenge: "eA", rpId: o.rpId, origin: o.origin }, { badSignature: true });
  const badData = Buffer.from(bad.response.authenticatorData, "base64url");
  const badClient = Buffer.from(bad.response.clientDataJSON, "base64url");
  assert.ok(
    !verify(
      "sha256",
      Buffer.concat([badData, createHash("sha256").update(badClient).digest()]),
      key,
      Buffer.from(bad.response.signature, "base64url"),
    ),
  );
});

test("faults: flags, counter, client data", () => {
  const a = new FakeAuthenticator();
  a.create(o, {});
  const asr = a.get(
    { ...o },
    {
      up: false,
      uv: false,
      be: true,
      bs: true,
      signCount: 0,
      type: "webauthn.create",
      origin: "https://evil.example",
    },
  );
  const authData = Buffer.from(asr.response.authenticatorData, "base64url");
  assert.equal(authData[32], 0x18, "BE and BS only");
  assert.equal(authData.readUInt32BE(33), 0);
  const client = JSON.parse(Buffer.from(asr.response.clientDataJSON, "base64url").toString());
  assert.equal(client.type, "webauthn.create");
  assert.equal(client.origin, "https://evil.example");
  const rsa = new FakeAuthenticator();
  rsa.create({ ...o, alg: -257 });
  assert.equal(rsa.credentials[0]?.alg, -257);
});
