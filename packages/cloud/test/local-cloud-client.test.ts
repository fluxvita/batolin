// The local process's signing and token client (packages/local/src/cloud) against the cloud's
// own verifiers (5.10): its DPoP proofs pass verifyProof, its renewal gets a token at the real
// token endpoint and that token with its proof passes the connection's handshake, a refusal
// comes back with batolin's reason, and its proposal submissions are taken.

import assert from "node:assert/strict";
import { generateKeyPairSync, type JsonWebKey } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cloudAddress } from "@batolin/local/src/cloud/address.ts";
import { dpopProof, proposalSubmission } from "@batolin/local/src/cloud/proofs.ts";
import { TokenClient } from "@batolin/local/src/cloud/token-client.ts";
import { type DeviceJwk, type DeviceKey, thumbprint } from "@batolin/local/src/device-key.ts";
import { startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { verifyProof } from "../src/device/dpop.ts";
import { Accounts } from "../src/web/accounts.ts";

const ORIGIN = "https://batolin.example.com";
const ADDRESS = cloudAddress(ORIGIN);
type T = { after: (fn: () => void | Promise<void>) => void };

/** A device key as the local process keeps it (made here, fictional). */
function makeKey(): DeviceKey {
  const made = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    format: "jwk",
  }) as JsonWebKey;
  const jwk: DeviceJwk = {
    kty: "EC",
    crv: "P-256",
    x: made.x as string,
    y: made.y as string,
    d: made.d as string,
  };
  return { jwk, thumbprint: thumbprint(jwk) };
}

/** A cloud with one user and `key`'s device registered, and a TokenClient reaching it. */
async function rig(t: T) {
  const dir = mkdtempSync(join(tmpdir(), "bl-localclient-"));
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
      ],
    }),
  );
  const cloud = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
    configFile: file,
    log: () => {},
    secrets: new Map([["corp", "s"]]),
  });
  t.after(() => cloud.close());
  const user = new Accounts(cloud.stores.control).login({
    issuer: "https://idp.example.com",
    subject: "u-1",
    provider: "corp",
    displayName: "Alice",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const key = makeKey();
  cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(key.thumbprint, user, "laptop", new Date().toISOString());
  const loopback: typeof fetch = (input, init) =>
    fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${cloud.port}`), init);
  const client = new TokenClient({ key, address: ADDRESS, fetch: loopback });
  return { cloud, key, user, client };
}

// Fails if the local proofs are not what the cloud's verifier takes, for a token request and
// for the handshake with its token.
test("the local DPoP proofs pass the cloud's verifier", async () => {
  const key = makeKey();
  const now = Date.now();
  const post = await verifyProof(
    dpopProof(key, { htm: "POST", htu: ADDRESS.tokenEndpoint, now }),
    { htm: "POST", htu: ADDRESS.tokenEndpoint },
    now,
  );
  assert.equal(post.ok && post.jkt, key.thumbprint);
  const get = await verifyProof(
    dpopProof(key, { htm: "GET", htu: ADDRESS.deviceSocket, accessToken: "tok", now }),
    { htm: "GET", htu: ADDRESS.deviceSocket, accessToken: "tok" },
    now,
  );
  assert.equal(get.ok && get.jkt, key.thumbprint);
});

// Fails if the local renewal is not taken by the real token endpoint, or the token it gets
// does not pass the handshake with a local proof.
test("renewal at the real token endpoint; the token passes the handshake", async (t) => {
  const r = await rig(t);
  const got = await r.client.renew();
  assert.ok(got.ok, JSON.stringify(got));
  assert.equal(got.token.deviceId, r.key.thumbprint);
  const skew = r.client.skew();
  assert.ok(skew !== null && Math.abs(skew) < 5_000, `skew ${skew}`);
  const proof = dpopProof(r.key, {
    htm: "GET",
    htu: ADDRESS.deviceSocket,
    accessToken: got.token.token,
    now: Date.now(),
  });
  const shook = await r.cloud.deviceAuth.authenticate({
    method: "GET",
    headersDistinct: { authorization: [`DPoP ${got.token.token}`], dpop: [proof] },
  });
  assert.deepEqual(shook, {
    ok: true,
    device: r.key.thumbprint,
    user: r.user,
    expiresAt: shook.ok ? shook.expiresAt : 0,
  });
});

// Fails if a device whose clock is behind by less than the 60 s a proof is allowed cannot renew
// (an assertion valid for less than 60 s would have expired by the cloud's clock).
test("renewal with the device's clock 45 s behind", async (t) => {
  const r = await rig(t);
  const behind = new TokenClient({
    key: r.key,
    address: ADDRESS,
    fetch: (input, init) =>
      fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${r.cloud.port}`), init),
    now: () => Date.now() - 45_000,
  });
  const got = await behind.renew();
  assert.ok(got.ok, JSON.stringify(got));
});

// Fails if a proof for an address with a port other than the default does not pass.
test("a proof for an address with a non-default port", async () => {
  const key = makeKey();
  const address = cloudAddress("https://batolin.example.com:8443");
  const now = Date.now();
  const got = await verifyProof(
    dpopProof(key, { htm: "GET", htu: address.deviceSocket, accessToken: "tok", now }),
    { htm: "GET", htu: "wss://batolin.example.com:8443/v1/device", accessToken: "tok" },
    now,
  );
  assert.equal(got.ok && got.jkt, key.thumbprint);
});

// Fails if a revoked device's renewal does not come back with batolin's reason.
test("a revoked device's renewal: refused with revoked", async (t) => {
  const r = await rig(t);
  r.cloud.stores.control
    .prepare("UPDATE devices SET revoked_at = ? WHERE id = ?")
    .run(new Date().toISOString(), r.key.thumbprint);
  const got = await r.client.renew();
  assert.equal(!got.ok && got.reply.kind === "error" && got.reply.batolinError, "revoked");
});

// Fails if a local proposal submission is not taken by the cloud's proposals.
test("a local proposal submission is taken", async (t) => {
  const r = await rig(t);
  const made = await r.cloud.proposals.submitProposal(
    r.key.thumbprint,
    proposalSubmission(r.key, {
      kind: "device.revoke",
      params: { device: r.key.thumbprint },
      origin: ORIGIN,
      now: Date.now(),
    }),
  );
  assert.match(made.confirm_url, /^https:\/\/batolin\.example\.com\//);
});
