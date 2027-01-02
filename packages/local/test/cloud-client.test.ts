import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { CloudAddressError, cloudAddress } from "../src/cloud/address.ts";
import {
  ASSERTION_LIFETIME_S,
  canonicalUrl,
  dpopProof,
  proposalSubmission,
  renewalAssertion,
  SUBMISSION_MAX_S,
} from "../src/cloud/proofs.ts";
import { JWT_BEARER, MAX_REPLY_BYTES, TokenClient, tokenFrom } from "../src/cloud/token-client.ts";
import { type DeviceKey, thumbprint } from "../src/device-key.ts";

// What the device signs for the cloud and how it talks to the token endpoint (5.10). Signatures
// are checked here with node:crypto against the device's public key; the cloud's own verifiers
// check the same output in packages/cloud/test/local-cloud-client.test.ts.

// A fixed, fictional P-256 key (made for these tests; it is no device's).
const JWK = {
  kty: "EC" as const,
  crv: "P-256" as const,
  x: "QW5wm1ehYCFmqgMuoZFV_IyvaxanSkI4ODrXrV_i_2c",
  y: "v4oPWQlb5Y121Unu9GD7VY4Fu0vqFE5l9iiwr63JK4o",
  d: "sJQXSYcIE7agg6EqtjOaRDQWbHkkzmxNszicoyBbiwk",
};
const KEY: DeviceKey = { jwk: JWK, thumbprint: thumbprint(JWK) };
const ORIGIN = "https://batolin.example.com";
const ADDRESS = cloudAddress(ORIGIN);
const NOW = 1_800_000_000_000;

/** A compact JWS taken apart, its signature checked with the device's public key. */
function open(jws: string) {
  const [h, p, s] = jws.split(".") as [string, string, string];
  const pub = createPublicKey({
    key: { kty: "EC", crv: "P-256", x: JWK.x, y: JWK.y },
    format: "jwk",
  });
  const valid = verify(
    "sha256",
    Buffer.from(`${h}.${p}`),
    { key: pub, dsaEncoding: "ieee-p1363" },
    Buffer.from(s, "base64url"),
  );
  return {
    valid,
    header: JSON.parse(Buffer.from(h, "base64url").toString()) as Record<string, unknown>,
    payload: JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>,
  };
}

describe("the cloud's addresses", () => {
  // Fails if anything but https://host[:port] is taken (5.10: http:// refused), or the
  // endpoints are not those of the origin's normal form.
  it("https://host[:port] only; the endpoints hang off it", () => {
    assert.deepEqual(cloudAddress("HTTPS://Batolin.Example.com:443/"), {
      origin: ORIGIN,
      tokenEndpoint: `${ORIGIN}/oauth/token`,
      deviceAuthorization: `${ORIGIN}/oauth/device_authorization`,
      deviceSocket: "wss://batolin.example.com/v1/device",
    });
    assert.equal(
      cloudAddress("https://batolin.example.com:8443").deviceSocket,
      "wss://batolin.example.com:8443/v1/device",
    );
    for (const bad of [
      "http://batolin.example.com",
      "wss://batolin.example.com",
      "https://batolin.example.com/x",
      "https://batolin.example.com/?q=1",
      "https://batolin.example.com/#f",
      "https://u:p@batolin.example.com",
      "https://u@batolin.example.com",
      "not an address",
    ]) {
      assert.throws(() => cloudAddress(bad), CloudAddressError, bad);
    }
  });
});

describe("DPoP proofs", () => {
  // Fails if htu is not compared in the canonical form (query, fragment, case, default port).
  it("the canonical form of htu", () => {
    assert.equal(
      canonicalUrl("WSS://Batolin.Example.com:443/v1/device?x=1#y"),
      "wss://batolin.example.com/v1/device",
    );
    assert.equal(canonicalUrl("https://u@batolin.example.com/x"), null);
    assert.equal(canonicalUrl("ftp://batolin.example.com/x"), null);
  });

  // Fails if a proof is not signed by the device key with ES256 in JWS form, carries the private
  // part, or has htm, htu, iat, jti or ath other than 5.10 says; or two proofs share a jti.
  it("signed by the device key, every part as 5.10 says", () => {
    const token = "an-access-token";
    const a = open(
      dpopProof(KEY, {
        htm: "GET",
        htu: `${ADDRESS.deviceSocket}?q#f`,
        accessToken: token,
        now: NOW + 999,
      }),
    );
    assert.equal(a.valid, true);
    assert.deepEqual(a.header, {
      typ: "dpop+jwt",
      jwk: { kty: "EC", crv: "P-256", x: JWK.x, y: JWK.y },
      alg: "ES256",
    });
    assert.equal(a.payload["htm"], "GET");
    assert.equal(a.payload["htu"], "wss://batolin.example.com/v1/device");
    assert.equal(a.payload["iat"], NOW / 1000);
    assert.equal(a.payload["ath"], createHash("sha256").update(token).digest("base64url"));
    assert.match(a.payload["jti"] as string, /^[A-Za-z0-9_-]{22}$/);
    const b = open(dpopProof(KEY, { htm: "POST", htu: ADDRESS.tokenEndpoint, now: NOW }));
    assert.equal(b.valid, true);
    assert.equal("ath" in b.payload, false, "no ath without a token");
    assert.notEqual(a.payload["jti"], b.payload["jti"]);
    assert.throws(() => dpopProof(KEY, { htm: "GET", htu: "not an address", now: NOW }));
  });
});

describe("the renewal assertion", () => {
  // Fails if iss, sub, aud, the lifetime or the jti are not 5.10's, or it is not signed.
  it("iss and sub the device, aud the token endpoint, 30 s", () => {
    const a = open(renewalAssertion(KEY, ADDRESS.tokenEndpoint, NOW + 500));
    assert.equal(a.valid, true);
    assert.deepEqual(a.header, { typ: "JWT", alg: "ES256" });
    const { jti, ...rest } = a.payload;
    assert.deepEqual(rest, {
      iss: KEY.thumbprint,
      sub: KEY.thumbprint,
      aud: ADDRESS.tokenEndpoint,
      iat: NOW / 1000,
      exp: NOW / 1000 + ASSERTION_LIFETIME_S,
    });
    assert.ok(ASSERTION_LIFETIME_S <= 60);
    assert.match(jti as string, /^[A-Za-z0-9_-]{22}$/);
  });
});

describe("the proposal submission", () => {
  // Fails if typ, the header key, aud, iat, exp or jti are not 5.10's, or a lifetime over 15
  // minutes (or under 1 s) is signed.
  it("typ batolin-proposal+jwt, aud the origin, exp at most 15 minutes on", () => {
    const params = { device: "d-1" };
    const a = open(
      proposalSubmission(KEY, {
        kind: "device.revoke",
        params: params as never,
        origin: ORIGIN,
        now: NOW,
      }),
    );
    assert.equal(a.valid, true);
    assert.deepEqual(a.header, {
      typ: "batolin-proposal+jwt",
      jwk: { kty: "EC", crv: "P-256", x: JWK.x, y: JWK.y },
      alg: "ES256",
    });
    const { jti, ...rest } = a.payload;
    assert.deepEqual(rest, {
      kind: "device.revoke",
      params,
      aud: ORIGIN,
      iat: NOW / 1000,
      exp: NOW / 1000 + SUBMISSION_MAX_S,
    });
    assert.match(jti as string, /^[A-Za-z0-9_-]{22}$/);
    const short = open(
      proposalSubmission(KEY, {
        kind: "k",
        params: {} as never,
        origin: ORIGIN,
        now: NOW,
        lifetimeS: 60,
      }),
    );
    assert.equal(short.payload["exp"], NOW / 1000 + 60);
    for (const lifetimeS of [0, SUBMISSION_MAX_S + 1, 1.5]) {
      assert.throws(() =>
        proposalSubmission(KEY, {
          kind: "k",
          params: {} as never,
          origin: ORIGIN,
          now: NOW,
          lifetimeS,
        }),
      );
    }
  });
});

/** What the fake token endpoint saw of one request. */
interface Seen {
  method: string | undefined;
  url: string | undefined;
  contentType: string | undefined;
  dpop: string | undefined;
  form: URLSearchParams;
}

/**
 * A token endpoint on a loopback address answering as `answer` says, and a TokenClient whose
 * fetch sends the cloud's https addresses there.
 */
async function rig(
  t: TestContext,
  answer: (res: ServerResponse, req: IncomingMessage) => void,
  o: { timeoutMs?: number; now?: () => number } = {},
) {
  const seen: Seen[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
    });
    req.on("end", () => {
      seen.push({
        method: req.method,
        url: req.url,
        contentType: req.headers["content-type"],
        dpop: req.headers["dpop"] as string | undefined,
        form: new URLSearchParams(body),
      });
      answer(res, req);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = (server.address() as AddressInfo).port;
  const loopback: typeof fetch = (input, init) =>
    fetch(String(input).replace(ORIGIN, `http://127.0.0.1:${port}`), init);
  const client = new TokenClient({
    key: KEY,
    address: ADDRESS,
    fetch: loopback,
    ...(o.now === undefined ? {} : { now: o.now }),
    ...(o.timeoutMs === undefined ? {} : { timeoutMs: o.timeoutMs }),
  });
  return { client, seen, port };
}

function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

describe("renewal at the token endpoint", () => {
  // Fails if the renewal is not a form-encoded POST to the token endpoint with grant_type
  // jwt-bearer, an assertion for that endpoint and a DPoP proof for POST to it; or the token is
  // not taken with its expiry by the device's clock.
  it("a form-encoded POST with an assertion and a proof; the token taken", async (t) => {
    const now = NOW;
    const r = await rig(
      t,
      (res) =>
        json(res, 200, {
          access_token: "tok-1",
          token_type: "DPoP",
          expires_in: 3600,
          device_id: KEY.thumbprint,
          server_time: now,
        }),
      { now: () => now },
    );
    const got = await r.client.renew();
    assert.deepEqual(got, {
      ok: true,
      token: { token: "tok-1", expiresAt: now + 3_600_000, deviceId: KEY.thumbprint },
    });
    const [s] = r.seen as [Seen];
    assert.equal(s.method, "POST");
    assert.equal(s.url, "/oauth/token");
    assert.equal(s.contentType, "application/x-www-form-urlencoded");
    assert.equal(s.form.get("grant_type"), JWT_BEARER);
    assert.equal(open(s.form.get("assertion") as string).payload["aud"], ADDRESS.tokenEndpoint);
    const proof = open(s.dpop as string);
    assert.equal(proof.valid, true);
    assert.equal(proof.payload["htm"], "POST");
    assert.equal(proof.payload["htu"], ADDRESS.tokenEndpoint);
    assert.equal(r.client.skew(), 0);
  });

  // Fails if a success body that is not a token for this device is taken as one.
  it("a success body that is not this device's token: not taken", () => {
    const good = {
      access_token: "t",
      token_type: "dpop",
      expires_in: 60,
      device_id: KEY.thumbprint,
    };
    assert.equal(typeof tokenFrom(good, KEY, NOW), "object", "token_type in any case");
    for (const [what, body] of [
      ["token_type", { ...good, token_type: "Bearer" }],
      ["no token", { ...good, access_token: "" }],
      ["expires_in 0", { ...good, expires_in: 0 }],
      ["expires_in 1.5", { ...good, expires_in: 1.5 }],
      ["another device", { ...good, device_id: "someone-else" }],
    ] as const) {
      assert.equal(typeof tokenFrom(body, KEY, NOW), "string", what);
    }
  });

  // Fails if a refusal does not give the OAuth error, batolin's reason, server_time and
  // Retry-After; or the clock difference is not taken from it.
  it("a refusal: the error, batolin's reason, the cloud's time, Retry-After", async (t) => {
    const r = await rig(
      t,
      (res) =>
        json(
          res,
          400,
          {
            error: "invalid_grant",
            error_description: "revoked",
            batolin_error: "revoked",
            server_time: NOW + 90_000,
          },
          { "retry-after": "7" },
        ),
      { now: () => NOW },
    );
    assert.deepEqual(await r.client.renew(), {
      ok: false,
      reply: {
        kind: "error",
        status: 400,
        error: "invalid_grant",
        description: "revoked",
        batolinError: "revoked",
        serverTime: NOW + 90_000,
        retryAfterS: 7,
      },
    });
    assert.equal(r.client.skew(), 90_000);
  });

  // Fails if an unreadable answer (not JSON, not an object, no OAuth error, a redirect, too long,
  // no answer in time, a token for another device) is taken as anything but unreachable.
  it("answers that cannot be read: unreachable", async (t) => {
    // A token this device would take: the redirect and the long body carry one, so only not
    // following and the cap make them unreachable.
    const token = {
      access_token: "t",
      token_type: "DPoP",
      expires_in: 60,
      device_id: KEY.thumbprint,
    };
    const cases: [string, (res: ServerResponse, req: IncomingMessage) => void][] = [
      ["not JSON", (res) => res.end("<html>")],
      ["not an object", (res) => json(res, 200, [1])],
      ["an error without error", (res) => json(res, 502, { message: "bad gateway" })],
      [
        "a redirect",
        (res, req) => {
          if (req.url === "/moved") return json(res, 200, token);
          res.writeHead(302, { location: `http://${req.headers.host}/moved` });
          res.end();
        },
      ],
      ["too long", (res) => json(res, 200, { ...token, pad: "x".repeat(MAX_REPLY_BYTES) })],
      [
        "another device",
        (res) =>
          json(res, 200, { access_token: "t", token_type: "DPoP", expires_in: 60, device_id: "x" }),
      ],
    ];
    for (const [what, answer] of cases) {
      const r = await rig(t, answer);
      const got = await r.client.renew();
      assert.equal(!got.ok && got.reply.kind, "unreachable", what);
    }
    const silent = await rig(t, () => {}, { timeoutMs: 100 });
    const got = await silent.client.renew();
    assert.equal(!got.ok && got.reply.kind, "unreachable", "no answer in time");
  });
});

describe("the token client's own checks", () => {
  // Fails if a token's expiry is counted from when the reply came instead of when the request
  // went (it would be estimated long).
  it("expiry counted from when the request went", async (t) => {
    let clock = NOW;
    const r = await rig(
      t,
      (res) => {
        // The answer takes a while.
        clock += 5_000;
        json(res, 200, {
          access_token: "t",
          token_type: "DPoP",
          expires_in: 3600,
          device_id: KEY.thumbprint,
        });
      },
      {
        now: () => {
          clock += 1_000;
          return clock;
        },
      },
    );
    const got = await r.client.renew();
    assert.ok(got.ok);
    // Counted from the reply, it would be at least 5 s later.
    assert.ok(got.token.expiresAt <= clock - 5_000 + 3_600_000, `${got.token.expiresAt - clock}`);
    assert.ok(got.token.expiresAt >= NOW + 3_600_000);
  });

  // Fails if a request goes anywhere but under the cloud's https origin, or a proof that cannot
  // be made rejects instead of answering unreachable.
  it("only under the cloud's origin; a proof that cannot be made: unreachable", async () => {
    let calls = 0;
    const counting: typeof fetch = async () => {
      calls++;
      return new Response("{}");
    };
    const client = new TokenClient({ key: KEY, address: ADDRESS, fetch: counting });
    for (const endpoint of [
      "https://evil.example/oauth/token",
      "http://batolin.example.com/oauth/token",
      "https://batolin.example.com.evil.example/oauth/token",
      "https://batolin.example.com",
    ]) {
      const got = await client.post(endpoint, { join_key: "secret" });
      assert.equal(got.kind, "unreachable", endpoint);
    }
    assert.equal(calls, 0, "nothing was sent");
    const broken = new TokenClient({
      key: { ...KEY, jwk: { ...KEY.jwk, d: "not-a-key" } },
      address: ADDRESS,
      fetch: counting,
    });
    assert.equal((await broken.post(ADDRESS.tokenEndpoint, {})).kind, "unreachable");
    assert.equal(calls, 0);
  });

  // Fails if a network failure says only "fetch failed", without what failed.
  it("a network failure says what failed", async () => {
    const failing: typeof fetch = async () => {
      throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED 192.0.2.1") });
    };
    const client = new TokenClient({ key: KEY, address: ADDRESS, fetch: failing });
    const got = await client.post(ADDRESS.tokenEndpoint, {});
    assert.equal(got.kind, "unreachable");
    assert.match(
      got.kind === "unreachable" ? got.reason : "",
      /fetch failed: connect ECONNREFUSED/,
    );
  });

  // Fails if a reply of exactly MAX_REPLY_BYTES is refused, or one byte more is taken.
  it("a reply of exactly the limit is read; one byte more is not", async (t) => {
    const sized = (n: number) => {
      const base = {
        access_token: "t",
        token_type: "DPoP",
        expires_in: 60,
        device_id: KEY.thumbprint,
      };
      const empty = JSON.stringify({ ...base, pad: "" }).length;
      return JSON.stringify({ ...base, pad: "x".repeat(n - empty) });
    };
    assert.equal(sized(MAX_REPLY_BYTES).length, MAX_REPLY_BYTES);
    const exact = await rig(t, (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(sized(MAX_REPLY_BYTES));
    });
    assert.equal((await exact.client.renew()).ok, true);
    const over = await rig(t, (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(sized(MAX_REPLY_BYTES + 1));
    });
    const got = await over.client.renew();
    assert.equal(!got.ok && got.reply.kind, "unreachable");
  });
});
