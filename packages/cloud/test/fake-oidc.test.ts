// The fake OIDC provider the login tests use: what it serves and checks, so a login test that
// passes against it is not passing because the fake is lax.

import assert from "node:assert/strict";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { test } from "node:test";
import { FakeOidc } from "./fake-oidc.ts";

async function authorize(p: FakeOidc, extra: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: "https://batolin.example.com/login/corp/callback",
    state: "st",
    nonce: "nn",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...extra,
  });
  const res = await fetch(`${p.issuer}/authorize?${q}`, { redirect: "manual" });
  const back = new URL(res.headers.get("location") ?? "");
  return {
    code: back.searchParams.get("code") ?? "",
    state: back.searchParams.get("state"),
    verifier,
  };
}

async function token(p: FakeOidc, code: string, verifier: string, secret = p.clientSecret) {
  const res = await fetch(`${p.issuer}/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${Buffer.from(`${p.clientId}:${secret}`).toString("base64")}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: "https://batolin.example.com/login/corp/callback",
      code_verifier: verifier,
    }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

test("the fake provider: discovery, an ID token its JWKS verifies, PKCE and the client checked", async (t) => {
  const p = new FakeOidc();
  await p.start();
  t.after(() => p.stop());
  const disco = (await (
    await fetch(`${p.issuer}/.well-known/openid-configuration`)
  ).json()) as Record<string, string>;
  assert.equal(disco["issuer"], p.issuer);
  const a = await authorize(p);
  assert.equal(a.state, "st");
  const ok = await token(p, a.code, a.verifier);
  assert.equal(ok.status, 200);
  const [h, b, s] = (ok.body["id_token"] ?? "").split(".");
  const header = JSON.parse(Buffer.from(h ?? "", "base64url").toString());
  const claims = JSON.parse(Buffer.from(b ?? "", "base64url").toString());
  assert.equal(claims.iss, p.issuer);
  assert.equal(claims.aud, p.clientId);
  assert.equal(claims.nonce, "nn");
  assert.equal(claims.sub, "u-1");
  const jwks = (await (await fetch(`${p.issuer}/jwks`)).json()) as {
    keys: Record<string, unknown>[];
  };
  const jwk = jwks.keys.find((k) => k["kid"] === header.kid);
  assert.ok(jwk);
  const key = createPublicKey({ key: jwk as never, format: "jwk" });
  assert.ok(
    verify(
      "sha256",
      Buffer.from(`${h}.${b}`),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(s ?? "", "base64url"),
    ),
  );
  // Codes are single use; PKCE and the client secret are checked.
  assert.equal((await token(p, a.code, a.verifier)).status, 400, "a code used twice");
  const wrongVerifier = await authorize(p);
  assert.equal((await token(p, wrongVerifier.code, "x".repeat(43))).status, 400, "PKCE");
  const wrongSecret = await authorize(p);
  assert.equal((await token(p, wrongSecret.code, wrongSecret.verifier, "nope")).status, 401);
});

test("the fake provider's faults", async (t) => {
  const p = new FakeOidc();
  await p.start();
  t.after(() => p.stop());
  const claimsWith = async (fault: FakeOidc["fault"]) => {
    p.fault = fault;
    const a = await authorize(p);
    const idToken = (await token(p, a.code, a.verifier)).body["id_token"] ?? "";
    const [h, b, s] = idToken.split(".");
    return {
      header: JSON.parse(Buffer.from(h ?? "", "base64url").toString()),
      claims: JSON.parse(Buffer.from(b ?? "", "base64url").toString()),
      signature: s,
    };
  };
  assert.equal((await claimsWith("alg_none")).header.alg, "none");
  assert.equal((await claimsWith("alg_none")).signature, "");
  assert.notEqual((await claimsWith("wrong_iss")).claims.iss, p.issuer);
  assert.notEqual((await claimsWith("wrong_aud")).claims.aud, p.clientId);
  assert.ok((await claimsWith("expired")).claims.exp < Date.now() / 1000);
  assert.notEqual((await claimsWith("wrong_nonce")).claims.nonce, "nn");
  assert.equal((await claimsWith("unknown_kid")).header.kid, "no-such-kid");
  p.fault = "none";
  const before = (await claimsWith("none")).header.kid;
  p.rotate();
  const after = (await claimsWith("none")).header.kid;
  assert.notEqual(after, before);
  const jwks = (await (await fetch(`${p.issuer}/jwks`)).json()) as { keys: { kid: string }[] };
  assert.deepEqual(jwks.keys.map((k) => k.kid).sort(), [before, after].sort());
});
