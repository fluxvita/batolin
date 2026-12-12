// The hub's hand-written JWS checks (packages/local/src/hub/jws.ts, decision 0028) against jose,
// kept as a development dependency for this: the same vectors through both. Good ones pass both;
// tampered ones fail both. Where the hand-written checks are stricter than jose on purpose (the
// list in 0028), jose takes the vector and they do not, each named below.

import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { describe, it } from "node:test";
import { JwsError, thumbprint, verifyJws } from "@fluxvita/batolin/src/hub/jws.ts";
import {
  calculateJwkThumbprint,
  EmbeddedJWK,
  exportJWK,
  generateKeyPair,
  importJWK,
  type JWK,
  jwtVerify,
  SignJWT,
} from "jose";

const MAX = 64 * 1024;

async function device() {
  const { publicKey, privateKey } = await generateKeyPair("ES256", { extractable: true });
  const jwk = await exportJWK(publicKey);
  return { publicKey, privateKey, jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } as JWK };
}

type Device = Awaited<ReturnType<typeof device>>;

/** The three kinds of token the hub takes (5.10), signed by jose. */
async function vectors(d: Device) {
  const now = Math.floor(Date.now() / 1000);
  return {
    dpop: {
      typ: "dpop+jwt",
      embedded: true,
      token: await new SignJWT({
        htm: "POST",
        htu: "https://hub/oauth/token",
        iat: now,
        jti: "j".repeat(22),
      })
        .setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk: d.jwk })
        .sign(d.privateKey),
    },
    assertion: {
      typ: "JWT",
      embedded: false,
      token: await new SignJWT({ jti: "a".repeat(22) })
        .setProtectedHeader({ alg: "ES256", typ: "JWT" })
        .setIssuer("dev")
        .setSubject("dev")
        .setAudience("https://hub/oauth/token")
        .setIssuedAt(now)
        .setExpirationTime(now + 30)
        .sign(d.privateKey),
    },
    proposal: {
      typ: "batolin-proposal+jwt",
      embedded: true,
      token: await new SignJWT({
        kind: "line.rules",
        params: {},
        aud: "x",
        iat: now,
        exp: now + 60,
        jti: "p".repeat(22),
      })
        .setProtectedHeader({ alg: "ES256", typ: "batolin-proposal+jwt", jwk: d.jwk })
        .sign(d.privateKey),
    },
  };
}

type Vector = Awaited<ReturnType<typeof vectors>>["dpop"];

/** Whether ours takes the vector. */
function ours(v: Vector, d: Device): boolean {
  try {
    verifyJws(v.token, {
      typ: v.typ,
      key: v.embedded ? "embedded" : createPublicKey({ key: d.jwk as never, format: "jwk" }),
      maxBytes: MAX,
    });
    return true;
  } catch (e) {
    if (!(e instanceof JwsError)) throw e;
    return false;
  }
}

/** Whether jose takes it, configured as the hub was before (ES256, typ, the key). */
async function theirs(v: Vector, d: Device): Promise<boolean> {
  try {
    const key = v.embedded ? EmbeddedJWK : await importJWK(d.jwk, "ES256");
    await jwtVerify(v.token, key as never, { algorithms: ["ES256"], typ: v.typ });
    return true;
  } catch {
    return false;
  }
}

/** The token with one part changed. */
function swap(token: string, i: 0 | 1 | 2, value: string): string {
  const parts = token.split(".");
  parts[i] = value;
  return parts.join(".");
}

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

describe("jose and the hand-written checks agree", () => {
  // Fails if a token jose signs as the hub's devices do is refused by either.
  it("good vectors: both take them", async () => {
    const d = await device();
    for (const [kind, v] of Object.entries(await vectors(d))) {
      assert.equal(ours(v, d), true, `ours: ${kind}`);
      assert.equal(await theirs(v, d), true, `jose: ${kind}`);
    }
  });

  // Fails if a tampered vector is taken by either: a changed payload, a changed signature,
  // another key's signature, alg none, a truncated token, a header asking for another alg.
  it("tampered vectors: both refuse them", async () => {
    const d = await device();
    const other = await device();
    for (const [kind, v] of Object.entries(await vectors(d))) {
      const [h, p, s] = v.token.split(".") as [string, string, string];
      const otherSig = (await vectors(other))[
        kind as keyof Awaited<ReturnType<typeof vectors>>
      ].token.split(".")[2] as string;
      const header = JSON.parse(Buffer.from(h, "base64url").toString());
      const tampered: [string, string][] = [
        [
          "payload",
          swap(
            v.token,
            1,
            b64({ ...JSON.parse(Buffer.from(p, "base64url").toString()), extra: 1 }),
          ),
        ],
        [
          "signature",
          swap(v.token, 2, `${s.slice(0, -2)}${s.at(-2) === "A" ? "B" : "A"}${s.at(-1)}`),
        ],
        ["another key", swap(v.token, 2, otherSig)],
        ["alg none", `${b64({ ...header, alg: "none" })}.${p}.`],
        ["truncated", `${h}.${p}`],
        ["alg HS256", swap(v.token, 0, b64({ ...header, alg: "HS256" }))],
      ];
      for (const [what, token] of tampered) {
        const t = { ...v, token };
        assert.equal(ours(t, d), false, `ours: ${kind}, ${what}`);
        assert.equal(await theirs(t, d), false, `jose: ${kind}, ${what}`);
      }
    }
  });

  // Fails if a thumbprint differs from jose's for the same key.
  it("thumbprints: the same as jose's", async () => {
    for (let i = 0; i < 20; i++) {
      const { jwk } = await device();
      assert.equal(thumbprint(jwk), await calculateJwkThumbprint(jwk, "sha256"));
    }
  });
});

describe("stricter than jose, on purpose (0028)", () => {
  /** A DPoP token signed by jose with this header and payload. */
  async function dpop(
    d: Device,
    header: Record<string, unknown>,
    payload: Record<string, unknown> = { a: 1 },
  ) {
    return new SignJWT(payload)
      .setProtectedHeader({ alg: "ES256", ...header } as never)
      .sign(d.privateKey);
  }

  // Fails if any of these is taken by the hand-written checks (each jose takes): typ in another
  // case or with an application/ prefix; a key with its coordinate spelled loosely (another
  // thumbprint for the same key); a key with another member; a kid; a repeated payload member.
  it("jose takes these; the hub does not", async () => {
    const d = await device();
    const x = d.jwk.x as string;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const loose = {
      ...d.jwk,
      x: `${x.slice(0, -1)}${alphabet[alphabet.indexOf(x.at(-1) as string) ^ 1]}`,
    };
    const cases: [string, string][] = [
      ["typ in capitals", await dpop(d, { typ: "DPOP+JWT", jwk: d.jwk })],
      ["typ with application/", await dpop(d, { typ: "application/dpop+jwt", jwk: d.jwk })],
      ["a loosely spelled coordinate", await dpop(d, { typ: "dpop+jwt", jwk: loose })],
      [
        "a key with another member",
        await dpop(d, { typ: "dpop+jwt", jwk: { ...d.jwk, alg: "ES256" } }),
      ],
      ["a kid", await dpop(d, { typ: "dpop+jwt", jwk: d.jwk, kid: "k1" })],
    ];
    // A repeated member: written by hand (JSON.stringify cannot), signed by jose's key through
    // node:crypto's sign as jose would.
    const good = await dpop(d, { typ: "dpop+jwt", jwk: d.jwk });
    const [h] = good.split(".") as [string];
    const payload = Buffer.from('{"htm":"GET","htm":"POST"}').toString("base64url");
    const { sign } = await import("node:crypto");
    const sig = sign("sha256", Buffer.from(`${h}.${payload}`), {
      key: d.privateKey as never,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");
    cases.push(["a repeated payload member", `${h}.${payload}.${sig}`]);
    for (const [what, token] of cases) {
      const v = { typ: "dpop+jwt", embedded: true, token };
      assert.equal(await theirs(v, d), true, `jose takes: ${what}`);
      assert.equal(ours(v, d), false, `the hub refuses: ${what}`);
    }
  });
});
