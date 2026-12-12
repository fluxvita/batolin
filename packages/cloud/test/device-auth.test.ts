// Devices' tokens and authentication (5.10): DPoP proofs checked part by part, opaque tokens
// bound to the device key, renewal with a device-signed assertion over HTTP, the connection's
// handshake and auth.renew, and connections ended when a device's user leaves the list.

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  ACCESS_TOKEN_MS,
  DeviceAuth,
  OFFLINE_LIMIT_MS,
} from "@fluxvita/batolin/src/hub/device/auth.ts";
import { canonicalUrl } from "@fluxvita/batolin/src/hub/device/dpop.ts";
import { openDatabase } from "@fluxvita/batolin/src/sqlite.ts";
import { FakeDevice } from "@fluxvita/batolin/test/hub/fake-device.ts";
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { AdmissionList, userAdmission } from "../src/admission.ts";
import { type Cloud, startCloud } from "../src/cloud.ts";
import { parseConfig } from "../src/config.ts";
import { CONTROL_MIGRATIONS } from "../src/storage.ts";
import { Accounts } from "../src/web/accounts.ts";

const ORIGIN = "https://batolin.example.com";
const CONNECT = "wss://batolin.example.com/v1/device";
const TOKEN = `${ORIGIN}/oauth/token`;
type T = { after: (fn: () => void | Promise<void>) => void };

async function rig(t: T) {
  const dir = mkdtempSync(join(tmpdir(), "bl-devauth-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "cloud.json");
  const write = (admission: unknown) => {
    writeFileSync(
      `${file}.tmp`,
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
        ...(admission === undefined ? {} : { admission }),
      }),
    );
    renameSync(`${file}.tmp`, file);
  };
  write(undefined);
  let now = Date.now();
  const clock = () => now;
  const cloud = await startCloud(parseConfig(readFileSync(file, "utf8"), file), {
    configFile: file,
    log: () => {},
    now: clock,
    secrets: new Map([["corp", "s"]]),
  });
  t.after(() => cloud.close());
  const accounts = new Accounts(cloud.stores.control, clock);
  const userId = accounts.login({
    issuer: "https://idp.example.com",
    subject: "u-1",
    provider: "corp",
    displayName: "Alice",
    email: null,
    emailVerified: false,
    orgs: [],
  });
  const device = await FakeDevice.create(clock);
  cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(device.id, userId, "laptop", new Date(now).toISOString());
  return { cloud, device, userId, write, file, clock, advance: (ms: number) => (now += ms) };
}

/** A handshake as the connection layer would make it, with the token and a proof. */
async function handshake(cloud: Cloud, token: string, proof: string | undefined) {
  return cloud.deviceAuth.authenticate({
    method: "GET",
    headersDistinct: {
      authorization: [`DPoP ${token}`],
      ...(proof === undefined ? {} : { dpop: [proof] }),
    },
  });
}

test("the canonical form htu is compared in", () => {
  assert.equal(
    canonicalUrl("HTTPS://Batolin.Example.com:443/v1/device?x=1#y"),
    "https://batolin.example.com/v1/device",
  );
  assert.equal(
    canonicalUrl("https://batolin.example.com:8443/v1/device"),
    "https://batolin.example.com:8443/v1/device",
  );
  assert.equal(
    canonicalUrl("WSS://Batolin.Example.com:443/v1/device"),
    "wss://batolin.example.com/v1/device",
  );
  assert.equal(canonicalUrl("wss://u:p@batolin.example.com/v1/device"), null, "credentials");
  assert.equal(canonicalUrl("wss://u@batolin.example.com/v1/device"), null, "a user name");
  assert.equal(canonicalUrl("ftp://batolin.example.com/x"), null);
  assert.equal(canonicalUrl("not a url"), null);
});

// Fails if a handshake is taken with a proof that is wrong in any part 5.10 names (htm, htu, iat,
// jti, typ, ath, its key), used twice, or by another key than the token's; or if the answer does
// not say why with the server's time.
test("the handshake: the token and a DPoP proof checked part by part", async (t) => {
  const r = await rig(t);
  const { token, expiresAt } = r.cloud.deviceAuth.issue(r.device.id);
  const good = await r.device.proof({ htu: CONNECT, accessToken: token });
  const ok = await handshake(r.cloud, token, good);
  assert.deepEqual(ok, { ok: true, device: r.device.id, user: r.userId, expiresAt });
  const again = await handshake(r.cloud, token, good);
  assert.equal(!again.ok && again.body.batolin_error, "bad_credential", "the same proof twice");
  const other = await FakeDevice.create(r.clock);
  const now = Math.floor(r.clock() / 1000);
  const bad: [string, Promise<string>][] = [
    ["htm", r.device.proof({ htm: "POST", htu: CONNECT, accessToken: token })],
    ["htu path", r.device.proof({ htu: `${ORIGIN}/v1/other`, accessToken: token })],
    ["htu host", r.device.proof({ htu: "wss://evil.example/v1/device", accessToken: token })],
    ["htu https, not wss", r.device.proof({ htu: `${ORIGIN}/v1/device`, accessToken: token })],
    [
      "htu with a user name",
      r.device.proof({ htu: "wss://u:p@batolin.example.com/v1/device", accessToken: token }),
    ],
    ["iat ahead", r.device.proof({ htu: CONNECT, accessToken: token, iat: now + 61 })],
    ["iat behind", r.device.proof({ htu: CONNECT, accessToken: token, iat: now - 61 })],
    ["no jti", r.device.proof({ htu: CONNECT, accessToken: token, jti: null })],
    ["typ", r.device.proof({ htu: CONNECT, accessToken: token, typ: "JWT" })],
    ["no ath", r.device.proof({ htu: CONNECT })],
    ["wrong ath", r.device.proof({ htu: CONNECT, accessToken: token, ath: "eA" })],
    [
      "a private jwk",
      r.device.proof({ htu: CONNECT, accessToken: token, jwk: r.device.privateJwk }),
    ],
    ["signed by another key", r.device.proof({ htu: CONNECT, accessToken: token, signer: other })],
    ["another device's key", other.proof({ htu: CONNECT, accessToken: token })],
  ];
  for (const [what, proof] of bad) {
    const res = await handshake(r.cloud, token, await proof);
    assert.equal(res.ok, false, what);
    if (!res.ok) {
      assert.equal(res.status, 401, what);
      assert.equal(res.body.batolin_error, "bad_credential", what);
      assert.match(res.wwwAuthenticate, /^DPoP error="[a-z_]+", algs="ES256"$/, what);
      assert.equal(res.body.server_time, r.clock(), what);
    }
  }
  const missing = await handshake(r.cloud, token, undefined);
  assert.equal(!missing.ok && missing.body.batolin_error, "bad_credential");
  const unknown = await handshake(
    r.cloud,
    "A".repeat(43),
    await r.device.proof({ htu: CONNECT, accessToken: "A".repeat(43) }),
  );
  assert.equal(!unknown.ok && unknown.body.batolin_error, "bad_credential", "an unknown token");
});

// Fails if an expired token, a revoked device, or a user off the list is let through, or the
// refusal does not say which.
test("the handshake: token_expired, revoked, not_admitted", async (t) => {
  const r = await rig(t);
  const { token } = r.cloud.deviceAuth.issue(r.device.id);
  r.write([{ provider: "corp", account: "someone-else" }]);
  const out = await handshake(
    r.cloud,
    token,
    await r.device.proof({ htu: CONNECT, accessToken: token }),
  );
  assert.equal(!out.ok && out.body.batolin_error, "not_admitted");
  r.write(undefined);
  assert.ok(
    (await handshake(r.cloud, token, await r.device.proof({ htu: CONNECT, accessToken: token })))
      .ok,
    "admitted again",
  );
  r.advance(ACCESS_TOKEN_MS);
  const expired = await handshake(
    r.cloud,
    token,
    await r.device.proof({ htu: CONNECT, accessToken: token }),
  );
  assert.equal(!expired.ok && expired.body.batolin_error, "token_expired");
  const fresh = r.cloud.deviceAuth.issue(r.device.id);
  r.cloud.stores.control
    .prepare("UPDATE devices SET revoked_at = ? WHERE id = ?")
    .run("2026-12-05T00:00:00.000Z", r.device.id);
  const revoked = await handshake(
    r.cloud,
    fresh.token,
    await r.device.proof({ htu: CONNECT, accessToken: fresh.token }),
  );
  assert.equal(!revoked.ok && revoked.body.batolin_error, "revoked");
});

async function renew(
  r: Awaited<ReturnType<typeof rig>>,
  form: Record<string, string>,
  proof: string | null,
) {
  const res = await fetch(`http://127.0.0.1:${r.cloud.port}/oauth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(proof === null ? {} : { dpop: proof }),
    },
    body: new URLSearchParams(form),
  });
  return {
    status: res.status,
    headers: res.headers,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

// Fails if a renewal is given without a proof by the device's key, with an assertion that is
// not the device's, for another audience, valid too long, expired or used twice; or if its answer
// lacks what 5.10 lists, or the new token does not work.
test("renewal: a device-signed assertion and a proof by the same key", async (t) => {
  const r = await rig(t);
  const post = (assertion: string, proof: string | null) =>
    renew(r, { grant_type: BEARER, assertion }, proof);
  const proof = () => r.device.proof({ htm: "POST", htu: TOKEN });
  const ok = await post(await r.device.assertion({ aud: TOKEN }), await proof());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body["token_type"], "DPoP");
  assert.equal(ok.body["expires_in"], 3600);
  assert.equal(ok.body["device_id"], r.device.id);
  assert.equal(ok.body["server_time"], r.clock(), "Unix milliseconds");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const token = ok.body["access_token"] as string;
  assert.ok(
    (await handshake(r.cloud, token, await r.device.proof({ htu: CONNECT, accessToken: token })))
      .ok,
  );
  const row = r.cloud.stores.control
    .prepare("SELECT last_renewed FROM devices WHERE id = ?")
    .get(r.device.id) as { last_renewed: number };
  assert.equal(row.last_renewed, r.clock());
  const other = await FakeDevice.create(r.clock);
  const reused = await r.device.assertion({ aud: TOKEN, jti: "the-same-assertion-jti" });
  assert.equal((await post(reused, await proof())).status, 200);
  const cases: [string, Promise<string>, Promise<string> | null, string][] = [
    ["no proof", r.device.assertion({ aud: TOKEN }), null, "invalid_dpop_proof"],
    [
      "proof for GET",
      r.device.assertion({ aud: TOKEN }),
      r.device.proof({ htm: "GET", htu: TOKEN }),
      "invalid_dpop_proof",
    ],
    ["another device's assertion", other.assertion({ aud: TOKEN }), proof(), "invalid_grant"],
    [
      "iss not the device",
      r.device.assertion({ aud: TOKEN, iss: other.id }),
      proof(),
      "invalid_grant",
    ],
    [
      "sub not the device",
      r.device.assertion({ aud: TOKEN, sub: other.id }),
      proof(),
      "invalid_grant",
    ],
    [
      "another audience",
      r.device.assertion({ aud: `${ORIGIN}/elsewhere` }),
      proof(),
      "invalid_grant",
    ],
    ["valid too long", r.device.assertion({ aud: TOKEN, lifetime: 120 }), proof(), "invalid_grant"],
    [
      "expired",
      r.device.assertion({ aud: TOKEN, iat: Math.floor(r.clock() / 1000) - 600 }),
      proof(),
      "invalid_grant",
    ],
    ["used twice", Promise.resolve(reused), proof(), "invalid_grant"],
  ];
  for (const [what, assertion, p, error] of cases) {
    const res = await post(await assertion, p === null ? null : await p);
    assert.equal(res.status, 400, what);
    assert.equal(res.body["error"], error, what);
    assert.equal(res.body["server_time"], r.clock(), what);
  }
  assert.equal(
    (await renew(r, { grant_type: "password" }, null)).body["error"],
    "unsupported_grant_type",
  );
  assert.equal((await fetch(`http://127.0.0.1:${r.cloud.port}/oauth/token`)).status, 405);
});

// Fails if a revoked device, one offline past the limit, or one whose user is off the list
// renews, or the answer does not say which (batolin_error).
// Fails if an assertion without one of the claims 5.10 requires (iss, sub, aud, exp, iat, jti)
// is taken: without exp, say, nothing bounds how long it is valid; or a DPoP proof carrying an
// exp already past is (a JWT's time claims hold where present).
test("renewal: every required claim; a proof's exp", async (t) => {
  const r = await rig(t);
  const proof = () => r.device.proof({ htm: "POST", htu: TOKEN });
  for (const name of ["iss", "sub", "aud", "exp", "iat", "jti"] as const) {
    const assertion = await r.device.assertion({ aud: TOKEN, omit: [name] });
    const res = await renew(r, { grant_type: BEARER, assertion }, await proof());
    assert.equal(res.status, 400, name);
    assert.equal(res.body["error"], "invalid_grant", name);
  }
  const past = Math.floor(r.clock() / 1000) - 1;
  const res = await renew(
    r,
    { grant_type: BEARER, assertion: await r.device.assertion({ aud: TOKEN }) },
    await r.device.proof({ htm: "POST", htu: TOKEN, exp: past }),
  );
  assert.equal(res.body["error"], "invalid_dpop_proof", "an expired proof");
});

test("renewal: revoked, reregister_required, not_admitted", async (t) => {
  const r = await rig(t);
  const attempt = async () =>
    renew(
      r,
      { grant_type: BEARER, assertion: await r.device.assertion({ aud: TOKEN }) },
      await r.device.proof({ htm: "POST", htu: TOKEN }),
    );
  r.write([{ provider: "corp", account: "someone-else" }]);
  assert.equal((await attempt()).body["batolin_error"], "not_admitted");
  r.write(undefined);
  r.advance(OFFLINE_LIMIT_MS + 1);
  assert.equal(
    (await attempt()).body["batolin_error"],
    "reregister_required",
    "never renewed: from created",
  );
  r.cloud.stores.control
    .prepare("UPDATE devices SET last_renewed = ? WHERE id = ?")
    .run(r.clock(), r.device.id);
  assert.equal((await attempt()).status, 200);
  r.advance(OFFLINE_LIMIT_MS + 1);
  assert.equal(
    (await attempt()).body["batolin_error"],
    "reregister_required",
    "from the last renewal",
  );
  r.cloud.stores.control
    .prepare("UPDATE devices SET last_renewed = ?, revoked_at = ? WHERE id = ?")
    .run(r.clock(), "x", r.device.id);
  assert.equal((await attempt()).body["batolin_error"], "revoked");
  const stranger = await FakeDevice.create(r.clock);
  const unknown = await renew(
    r,
    { grant_type: BEARER, assertion: await stranger.assertion({ aud: TOKEN }) },
    await stranger.proof({ htm: "POST", htu: TOKEN }),
  );
  assert.equal(unknown.body["batolin_error"], "bad_credential", "no such device");
});

// Fails if auth.renew takes a token or proof of another device than the connection's.
test("auth.renew on a connection: the connection's device only", async (t) => {
  const r = await rig(t);
  const fresh = r.cloud.deviceAuth.issue(r.device.id);
  const ok = await r.cloud.deviceAuth.renew(
    { device: r.device.id },
    {
      access_token: fresh.token,
      dpop: await r.device.proof({ htu: CONNECT, accessToken: fresh.token }),
    },
  );
  assert.deepEqual(ok, { ok: true, expiresAt: fresh.expiresAt });
  const other = await FakeDevice.create(r.clock);
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(other.id, r.userId, "phone", new Date(r.clock()).toISOString());
  const theirs = r.cloud.deviceAuth.issue(other.id);
  const swapped = await r.cloud.deviceAuth.renew(
    { device: r.device.id },
    {
      access_token: theirs.token,
      dpop: await other.proof({ htu: CONNECT, accessToken: theirs.token }),
    },
  );
  assert.deepEqual(swapped, { ok: false, code: "bad_credential" });
  const wrongHtu = await r.cloud.deviceAuth.renew(
    { device: r.device.id },
    {
      access_token: fresh.token,
      dpop: await r.device.proof({ htu: TOKEN, accessToken: fresh.token }),
    },
  );
  assert.deepEqual(wrongHtu, { ok: false, code: "bad_credential" });
  assert.deepEqual(
    await r.cloud.deviceAuth.renew({ device: r.device.id }, { access_token: 5, dpop: "x" }),
    { ok: false, code: "bad_credential" },
  );
});

// Fails if a device whose user leaves the list is not ended (once, until admitted again).
test("connections ended: a user off the list, once until admitted again", async (t) => {
  const r = await rig(t);
  const ended: string[] = [];
  r.cloud.deviceAuth.onEnded((device, code) =>
    ended.push(`${device === r.device.id ? "dev" : device}:${code}`),
  );
  r.cloud.deviceAuth.sweep();
  assert.deepEqual(ended, []);
  r.write([{ provider: "corp", account: "someone-else" }]);
  r.cloud.deviceAuth.sweep();
  r.cloud.deviceAuth.sweep();
  assert.deepEqual(ended, ["dev:not_admitted"], "once");
  r.write(undefined);
  r.cloud.deviceAuth.sweep();
  r.write([]);
  r.cloud.deviceAuth.sweep();
  assert.deepEqual(ended, ["dev:not_admitted", "dev:not_admitted"], "again after being admitted");
});

/** A POST to the token endpoint with headers as given, a repeated one sent twice. */
function rawPost(
  port: number,
  headers: [string, string][],
  body: string | Buffer,
): Promise<{ status: number; headers: Record<string, unknown>; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/oauth/token",
        // Headers as a list are sent as they are: Host and the length are not added for us.
        headers: [
          ["host", `127.0.0.1:${port}`],
          ["content-length", String(Buffer.byteLength(body))],
          ...headers,
        ].flat(),
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          text += c;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: JSON.parse(text) as Record<string, unknown>,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

const FORM: [string, string] = ["content-type", "application/x-www-form-urlencoded"];

// Fails if an Authorization or DPoP header given twice is taken (Node keeps only the first
// Authorization and joins DPoP headers), a handshake other than GET is, or a request with no
// credentials gets an error code (RFC 6750 3.1) or the header lacks the algorithm.
test("the handshake: one Authorization and one DPoP header, a GET", async (t) => {
  const r = await rig(t);
  const { token } = r.cloud.deviceAuth.issue(r.device.id);
  const proof = () => r.device.proof({ htu: CONNECT, accessToken: token });
  const auth = (headersDistinct: Record<string, string[]>, method = "GET") =>
    r.cloud.deviceAuth.authenticate({ method, headersDistinct });
  const cases: [string, Promise<Awaited<ReturnType<typeof auth>>>][] = [
    [
      "two Authorization",
      auth({ authorization: [`DPoP ${token}`, `DPoP ${token}`], dpop: [await proof()] }),
    ],
    ["two DPoP", auth({ authorization: [`DPoP ${token}`], dpop: [await proof(), await proof()] })],
    ["POST", auth({ authorization: [`DPoP ${token}`], dpop: [await proof()] }, "POST")],
  ];
  for (const [what, res] of cases) {
    const out = await res;
    assert.equal(out.ok, false, what);
    if (!out.ok) {
      assert.equal(out.wwwAuthenticate, 'DPoP error="invalid_request", algs="ES256"', what);
      assert.equal(out.body.batolin_error, "bad_credential", what);
    }
  }
  const none = await auth({});
  assert.equal(!none.ok && none.wwwAuthenticate, 'DPoP algs="ES256"', "no credentials: no code");
  const bearer = await auth({ authorization: [`Bearer ${token}`] });
  assert.equal(!bearer.ok && bearer.wwwAuthenticate, 'DPoP error="invalid_token", algs="ES256"');
  assert.ok((await auth({ authorization: [`DPoP ${token}`], dpop: [await proof()] })).ok);
});

// Fails if a proof with another algorithm than ES256 (none, HS256, RS256, ES384) is taken, even
// by a key a device and its token are recorded with (so only the algorithm and key checks stand
// between it and a connection).
test("the handshake: ES256 proofs only", async (t) => {
  const r = await rig(t);
  const now = Math.floor(r.clock() / 1000);
  /** Records a device under the key's thumbprint, with a token: a proof by the key then binds. */
  const enrol = async (jwk: JWK) => {
    const id = await calculateJwkThumbprint(jwk, "sha256");
    r.cloud.stores.control
      .prepare("INSERT OR IGNORE INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
      .run(id, r.userId, `probe-${id.slice(0, 6)}`, new Date(r.clock()).toISOString());
    return r.cloud.deviceAuth.issue(id).token;
  };
  const payload = (token: string) => ({
    htm: "GET",
    htu: CONNECT,
    iat: now,
    jti: randomBytes(16).toString("base64url"),
    ath: createHash("sha256").update(token).digest("base64url"),
  });
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const own = await enrol(r.device.jwk);
  const none = `${b64({ alg: "none", typ: "dpop+jwt", jwk: r.device.jwk })}.${b64(payload(own))}.`;
  const hs256 = await new SignJWT(payload(own))
    .setProtectedHeader({ alg: "HS256", typ: "dpop+jwt", jwk: r.device.jwk })
    .sign(new Uint8Array(32).fill(7));
  const probes: [string, string, string][] = [
    ["none", own, none],
    ["HS256", own, hs256],
  ];
  for (const alg of ["RS256", "ES384"] as const) {
    const pair = await generateKeyPair(alg, { extractable: true });
    const jwk = await exportJWK(pair.publicKey);
    const token = await enrol(jwk);
    const proof = await new SignJWT(payload(token))
      .setProtectedHeader({ alg, typ: "dpop+jwt", jwk })
      .sign(pair.privateKey);
    probes.push([alg, token, proof]);
  }
  for (const [what, token, proof] of probes) {
    const res = await handshake(r.cloud, token, proof);
    assert.equal(!res.ok && res.body.batolin_error, "bad_credential", what);
  }
});

// Fails if an iat exactly 60 s off, or a jti of 16 or 256 characters, is refused; one of 15 or
// 257 taken; or the replay record is keyed by the jti alone (two devices may pick the same one).
test("the handshake: the limits of iat and jti; replay is per key", async (t) => {
  const r = await rig(t);
  const { token } = r.cloud.deviceAuth.issue(r.device.id);
  const now = Math.floor(r.clock() / 1000);
  const try_ = async (parts: { iat?: number; jti?: string }) =>
    (
      await handshake(
        r.cloud,
        token,
        await r.device.proof({ htu: CONNECT, accessToken: token, ...parts }),
      )
    ).ok;
  assert.equal(await try_({ iat: now + 60 }), true, "iat +60");
  assert.equal(await try_({ iat: now - 60 }), true, "iat -60");
  assert.equal(await try_({ jti: "j".repeat(16) }), true, "16");
  assert.equal(await try_({ jti: "k".repeat(256) }), true, "256");
  assert.equal(await try_({ jti: "l".repeat(15) }), false, "15");
  assert.equal(await try_({ jti: "m".repeat(257) }), false, "257");
  const other = await FakeDevice.create(r.clock);
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(other.id, r.userId, "phone", new Date(r.clock()).toISOString());
  const theirs = r.cloud.deviceAuth.issue(other.id);
  const shared = "the-same-jti-for-both";
  assert.equal(await try_({ jti: shared }), true);
  const res = await handshake(
    r.cloud,
    theirs.token,
    await other.proof({ htu: CONNECT, accessToken: theirs.token, jti: shared }),
  );
  assert.ok(res.ok, "another key, the same jti");
});

// Fails if a proof made with the device's clock 60 s ahead can be used again when its record
// goes at 120 s (its iat still in the window), or if records stay after their time.
test("replay: a record lasts while its proof's iat is in the window", async (t) => {
  const r = await rig(t);
  const { token } = r.cloud.deviceAuth.issue(r.device.id);
  r.advance(1000 - (r.clock() % 1000)); // a whole second, so the window's edge is exact
  const ahead = Math.floor(r.clock() / 1000) + 60;
  const proof = await r.device.proof({ htu: CONNECT, accessToken: token, iat: ahead });
  assert.ok((await handshake(r.cloud, token, proof)).ok);
  r.advance(119_000);
  r.cloud.deviceAuth.sweep();
  const again = await handshake(r.cloud, token, proof);
  assert.equal(!again.ok && again.body.batolin_error, "bad_credential", "at 119 s");
  r.advance(1_000);
  r.cloud.deviceAuth.sweep();
  const late = await handshake(r.cloud, token, proof);
  assert.equal(!late.ok && late.body.batolin_error, "bad_credential", "at 120 s, iat +60");
  const count = () =>
    (r.cloud.stores.control.prepare("SELECT count(*) AS n FROM dpop_jti").get() as { n: number }).n;
  assert.equal(count(), 1);
  r.advance(1_000);
  r.cloud.deviceAuth.sweep();
  assert.equal(count(), 0, "gone once the iat left the window");
});

// Fails if a proof by a key that is no device's, or with a token that does not exist, adds to
// the replay table (anyone could fill it).
test("replay: unknown keys and tokens add nothing", async (t) => {
  const r = await rig(t);
  for (let i = 0; i < 5; i++) {
    const stranger = await FakeDevice.create(r.clock);
    const made = "B".repeat(43);
    await handshake(r.cloud, made, await stranger.proof({ htu: CONNECT, accessToken: made }));
    await renew(
      r,
      { grant_type: BEARER, assertion: await stranger.assertion({ aud: TOKEN }) },
      await stranger.proof({ htm: "POST", htu: TOKEN }),
    );
  }
  const n = (
    r.cloud.stores.control.prepare("SELECT count(*) AS n FROM dpop_jti").get() as {
      n: number;
    }
  ).n;
  assert.equal(n, 0);
});

// Fails if a token is taken whose record binds it to a key other than its device's (cnf.jkt is
// the device), or a token is kept in the clear, or is short.
test("tokens: bound to their device's key, kept by their hash", async (t) => {
  const r = await rig(t);
  const other = await FakeDevice.create(r.clock);
  r.cloud.stores.control
    .prepare("INSERT INTO devices (id, user, name, created) VALUES (?, ?, ?, ?)")
    .run(other.id, r.userId, "phone", new Date(r.clock()).toISOString());
  // A record for the other device whose jkt is this device's key: no token is ever issued so.
  const forged = "C".repeat(43);
  r.cloud.stores.control
    .prepare(
      "INSERT INTO access_tokens (token_hash, device, jkt, issued, expires) VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      createHash("sha256").update(forged).digest("base64url"),
      other.id,
      r.device.id,
      r.clock(),
      r.clock() + ACCESS_TOKEN_MS,
    );
  const res = await handshake(
    r.cloud,
    forged,
    await r.device.proof({ htu: CONNECT, accessToken: forged }),
  );
  assert.equal(!res.ok && res.body.batolin_error, "bad_credential");
  const a = r.cloud.deviceAuth.issue(r.device.id);
  const b = r.cloud.deviceAuth.issue(r.device.id);
  assert.match(a.token, /^[A-Za-z0-9_-]{43}$/, "256 bits");
  assert.notEqual(a.token, b.token);
  const rows = JSON.stringify(r.cloud.stores.control.prepare("SELECT * FROM access_tokens").all());
  assert.ok(!rows.includes(a.token) && !rows.includes(b.token), "only the hash is kept");
  assert.ok(rows.includes(createHash("sha256").update(b.token).digest("base64url")));
  // The newer token voids the earlier one (5.10).
  assert.ok(!rows.includes(createHash("sha256").update(a.token).digest("base64url")));
});

// Fails if a token given another way than a renewal (a registration, a revived record) leaves
// last_renewed as it was, so the device's first renewal would be refused as offline too long.
test("tokens: every issue counts as renewing", async (t) => {
  const r = await rig(t);
  r.advance(OFFLINE_LIMIT_MS + 1);
  r.cloud.deviceAuth.issue(r.device.id);
  const row = r.cloud.stores.control
    .prepare("SELECT last_renewed FROM devices WHERE id = ?")
    .get(r.device.id) as { last_renewed: number };
  assert.equal(row.last_renewed, r.clock());
  const res = await renew(
    r,
    { grant_type: BEARER, assertion: await r.device.assertion({ aud: TOKEN }) },
    await r.device.proof({ htm: "POST", htu: TOKEN }),
  );
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

// Fails if the token endpoint takes two DPoP headers, a parameter given twice, a proof with an
// ath and no token, an assertion whose aud is a list or whose iat is ahead, or a body over the
// limit in bytes; or the offline limit is off by one; or a 405 lacks server_time.
test("the token endpoint: one DPoP header, each parameter once, the edges", async (t) => {
  const r = await rig(t);
  const form = async (extra = "") =>
    `grant_type=${encodeURIComponent(BEARER)}&assertion=${await r.device.assertion({ aud: TOKEN })}${extra}`;
  const proof = () => r.device.proof({ htm: "POST", htu: TOKEN });
  const two = await rawPost(
    r.cloud.port,
    [FORM, ["dpop", await proof()], ["dpop", await proof()]],
    await form(),
  );
  assert.equal(two.status, 400);
  assert.equal(two.body["error"], "invalid_dpop_proof");
  const repeated = await rawPost(
    r.cloud.port,
    [FORM, ["dpop", await proof()]],
    await form("&assertion=x"),
  );
  assert.equal(repeated.body["error"], "invalid_request");
  const bytes = await rawPost(r.cloud.port, [FORM], Buffer.from(`assertion=${"é".repeat(9000)}`));
  assert.equal(bytes.body["error"], "invalid_request", "18 000 bytes, 9 010 characters");
  const post = async (assertion: string, p: string) =>
    renew(r, { grant_type: BEARER, assertion }, p);
  const ath = await post(
    await r.device.assertion({ aud: TOKEN }),
    await r.device.proof({ htm: "POST", htu: TOKEN, accessToken: "D".repeat(43) }),
  );
  assert.equal(ath.body["error"], "invalid_dpop_proof", "ath without a token");
  const list = await post(await r.device.assertion({ aud: [TOKEN, `${ORIGIN}/x`] }), await proof());
  assert.equal(list.body["error"], "invalid_grant", "aud a list");
  const now = Math.floor(r.clock() / 1000);
  const ahead = await post(await r.device.assertion({ aud: TOKEN, iat: now + 61 }), await proof());
  assert.equal(ahead.body["error"], "invalid_grant", "iat ahead");
  assert.equal(
    (await post(await r.device.assertion({ aud: TOKEN, iat: now + 60 }), await proof())).status,
    200,
    "iat 60 s ahead",
  );
  // Offline exactly the limit: still renews; a millisecond more does not.
  r.advance(OFFLINE_LIMIT_MS);
  assert.equal((await post(await r.device.assertion({ aud: TOKEN }), await proof())).status, 200);
  r.advance(OFFLINE_LIMIT_MS + 1);
  assert.equal(
    (await post(await r.device.assertion({ aud: TOKEN }), await proof())).body["batolin_error"],
    "reregister_required",
  );
  const get = await fetch(`http://127.0.0.1:${r.cloud.port}/oauth/token`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  assert.equal(((await get.json()) as Record<string, unknown>)["server_time"], r.clock());
});

// Fails if a renewal leaves the device's earlier token usable for a new handshake, or ends a
// connection the earlier token opened (it changes to the new token with auth.renew).
test("renewal voids the earlier token; a connection it opened goes on", async (t) => {
  const r = await rig(t);
  const first = r.cloud.deviceAuth.issue(r.device.id);
  const opened = await handshake(
    r.cloud,
    first.token,
    await r.device.proof({ htu: CONNECT, accessToken: first.token }),
  );
  assert.ok(opened.ok);
  const ended: string[] = [];
  r.cloud.deviceAuth.onEnded((d) => ended.push(d));
  const renewed = await renew(
    r,
    { grant_type: BEARER, assertion: await r.device.assertion({ aud: TOKEN }) },
    await r.device.proof({ htm: "POST", htu: TOKEN }),
  );
  assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
  const next = renewed.body["access_token"] as string;
  const old = await handshake(
    r.cloud,
    first.token,
    await r.device.proof({ htu: CONNECT, accessToken: first.token }),
  );
  assert.equal(!old.ok && old.body.batolin_error, "bad_credential", "the earlier token is void");
  assert.deepEqual(ended, [], "no connection is ended by it");
  const changed = await r.cloud.deviceAuth.renew(
    { device: r.device.id },
    { access_token: next, dpop: await r.device.proof({ htu: CONNECT, accessToken: next }) },
  );
  assert.equal(changed.ok, true, "the open connection takes the new token");
  assert.ok(
    (await handshake(r.cloud, next, await r.device.proof({ htu: CONNECT, accessToken: next }))).ok,
  );
});

// Fails if a device can renew more than 10 times a minute, renewals made through another
// connection to control.db (another process) not counting, or the limit outlasting its minute.
test("renewals: 10 a minute per device, counted across processes (flow control)", async (t) => {
  const r = await rig(t);
  const second = openDatabase(join(r.cloud.dataDir, "control.db"), {
    migrations: CONTROL_MIGRATIONS,
  });
  t.after(() => second.close());
  const config = parseConfig(readFileSync(r.file, "utf8"), r.file);
  const elsewhere = new DeviceAuth({
    origin: ORIGIN,
    db: second,
    admission: userAdmission(
      new Accounts(second, r.clock),
      new AdmissionList(config, r.file, () => {}),
    ),
    now: r.clock,
  });
  const form = async () =>
    new URLSearchParams({
      grant_type: BEARER,
      assertion: await r.device.assertion({ aud: TOKEN }),
    });
  const proof = () => r.device.proof({ htm: "POST", htu: TOKEN });
  for (let i = 0; i < 5; i++) {
    assert.equal(
      (await elsewhere.renewal(await form(), [await proof()])).status,
      200,
      `there ${i}`,
    );
    const here = await renew(
      r,
      { grant_type: BEARER, assertion: await r.device.assertion({ aud: TOKEN }) },
      await proof(),
    );
    assert.equal(here.status, 200, `here ${i}`);
  }
  const eleventh = await renew(
    r,
    { grant_type: BEARER, assertion: await r.device.assertion({ aud: TOKEN }) },
    await proof(),
  );
  assert.equal(eleventh.status, 400);
  assert.equal(eleventh.body["error"], "slow_down");
  assert.equal((await elsewhere.renewal(await form(), [await proof()])).body["error"], "slow_down");
  r.advance(60_000);
  const later = await renew(
    r,
    { grant_type: BEARER, assertion: await r.device.assertion({ aud: TOKEN }) },
    await proof(),
  );
  assert.equal(later.status, 200, "the next minute");
});
