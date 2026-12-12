// The hub's hand-written JWS checks (decision 0028): every item of the checklist, each with
// tokens made by hand here (node:crypto), so that each part can be made wrong on its own. The
// cross-check with jose as an independent reference is the cloud package's (jws-cross).

import assert from "node:assert/strict";
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from "node:crypto";
import { describe, it } from "node:test";
import {
  b64url,
  checkTimes,
  JwsError,
  publicKey,
  thumbprint,
  verifyJws,
} from "../../src/hub/jws.ts";

const enc = (v: unknown) =>
  Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

function keyPair() {
  const { privateKey, publicKey: pub } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = pub.export({ format: "jwk" }) as { kty: string; crv: string; x: string; y: string };
  return { privateKey, publicKey: pub, jwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y } };
}

/** A compact JWS from raw header and payload texts, signed r ‖ s unless `sig` says otherwise. */
function token(
  header: unknown,
  payload: unknown,
  key: KeyObject,
  o: { sig?: (s: Buffer) => Buffer; encoding?: "ieee-p1363" | "der" } = {},
): string {
  const input = `${enc(header)}.${enc(payload)}`;
  const s = sign("sha256", Buffer.from(input), { key, dsaEncoding: o.encoding ?? "ieee-p1363" });
  return `${input}.${(o.sig ?? ((x) => x))(s).toString("base64url")}`;
}

const MAX = 8192;
const DPOP = { typ: "dpop+jwt", key: "embedded" as const, maxBytes: MAX };

function refused(f: () => unknown, re: RegExp, why: string): void {
  assert.throws(f, (e: unknown) => e instanceof JwsError && re.test(e.message), why);
}

/** A coordinate with its last character's unused bits set: the same 32 bytes, another text. */
function looseSpelling(c: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet.indexOf(c.at(-1) as string);
  // 43 characters hold 258 bits for 256: the last character's two low bits are unused.
  return `${c.slice(0, -1)}${alphabet[last ^ 1]}`;
}

describe("base64url", () => {
  // Fails if anything but the one canonical spelling is taken: padding, +, /, white space, a
  // length that cannot be, unused bits set.
  it("strict", () => {
    assert.deepEqual([...b64url("AQID")], [1, 2, 3]);
    assert.deepEqual([...b64url("")], []);
    for (const bad of ["AQID=", "AQ==", "A+B/", "AQ ID", "AQ\nID", "A", "AQJ"]) {
      assert.throws(() => b64url(bad), JwsError, bad);
    }
  });
});

describe("the key", () => {
  // Fails if a key other than a bare P-256 public JWK is taken: another curve or type, a
  // private part, another member, a coordinate not 32 bytes or not canonical, a point off the
  // curve.
  it("exactly a P-256 public key, canonical", () => {
    const { jwk, privateKey } = keyPair();
    assert.equal(publicKey(jwk).jwk.x, jwk.x);
    const priv = privateKey.export({ format: "jwk" });
    for (const [bad, why] of [
      [{ ...jwk, crv: "P-384" }, "curve"],
      [{ ...jwk, kty: "RSA" }, "type"],
      [priv, "private part"],
      [{ ...jwk, alg: "ES256" }, "another member"],
      [{ ...jwk, x: jwk.x.slice(1) }, "42 characters"],
      [{ ...jwk, x: `${jwk.x}A` }, "44 characters"],
      [{ ...jwk, x: "A".repeat(43) }, "off the curve"],
      [null, "not an object"],
      [[jwk], "an array"],
    ] as const) {
      assert.throws(() => publicKey(bad), JwsError, why);
    }
  });

  // Fails if a coordinate with its unused bits set is taken: node:crypto takes it (shown here)
  // and the signature holds, but the thumbprint changes: one private key, another device id.
  it("a coordinate spelled loosely: refused, though node:crypto takes it", () => {
    const { jwk, privateKey } = keyPair();
    const loose = { ...jwk, x: looseSpelling(jwk.x) };
    const key = createPublicKey({ key: loose, format: "jwk" });
    assert.ok(key.equals(createPublicKey({ key: jwk, format: "jwk" })), "the same key to Node");
    refused(() => publicKey(loose), /canonical/, "x");
    refused(() => publicKey({ ...jwk, y: looseSpelling(jwk.y) }), /canonical/, "y");
    const t = token({ alg: "ES256", typ: "dpop+jwt", jwk: loose }, { a: 1 }, privateKey);
    refused(() => verifyJws(t, DPOP), /canonical/, "in a token's header");
  });

  // Fails if the thumbprint is not RFC 7638's for EC keys (the four members in order).
  it("thumbprint", () => {
    const { jwk } = keyPair();
    const expected = sha256(`{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`);
    assert.equal(thumbprint(jwk), expected);
    assert.equal(
      thumbprint({ y: jwk.y, x: jwk.x, crv: "P-256", kty: "EC" }),
      expected,
      "any order",
    );
  });
});

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("base64url");
}

describe("the header", () => {
  const { jwk, privateKey } = keyPair();
  const head = (extra: Record<string, unknown> = {}) => ({
    alg: "ES256",
    typ: "dpop+jwt",
    jwk,
    ...extra,
  });

  // Fails if a well-formed token is refused, or its key's thumbprint is not given.
  it("a good token", () => {
    const v = verifyJws(token(head(), { a: 1 }, privateKey), DPOP);
    assert.deepEqual(v.payload, { a: 1 });
    assert.equal(v.jkt, thumbprint(jwk));
  });

  // Fails if any alg but ES256 is taken (none, HMAC, another curve, missing, another case).
  it("alg exactly ES256", () => {
    for (const alg of ["none", "HS256", "ES384", "es256", undefined, ["ES256"]]) {
      refused(() => verifyJws(token(head({ alg }), {}, privateKey), DPOP), /alg/, String(alg));
    }
  });

  // Fails if typ is compared loosely (case, an application/ prefix) or may be missing.
  it("typ exactly the one expected", () => {
    for (const typ of ["DPOP+JWT", "application/dpop+jwt", "JWT", undefined]) {
      refused(() => verifyJws(token(head({ typ }), {}, privateKey), DPOP), /typ/, String(typ));
    }
  });

  // Fails if crit, or a member pointing at a key elsewhere (kid, jku, x5u, x5c), is taken.
  it("crit, kid, jku, x5u, x5c refused", () => {
    for (const name of ["crit", "kid", "jku", "x5u", "x5c"]) {
      refused(
        () => verifyJws(token(head({ [name]: ["x"] }), {}, privateKey), DPOP),
        new RegExp(name),
        name,
      );
    }
  });

  // Fails if an embedded key is not required where it is expected, or is taken where a key is
  // given (a renewal assertion is checked with the proof's key, never one in its own header).
  it("jwk only where expected", () => {
    const { alg, typ } = head();
    refused(() => verifyJws(token({ alg, typ }, {}, privateKey), DPOP), /no jwk/, "missing");
    const given = { typ: "JWT", key: createPublicKey({ key: jwk, format: "jwk" }), maxBytes: MAX };
    assert.deepEqual(verifyJws(token({ alg, typ: "JWT" }, { a: 1 }, privateKey), given).payload, {
      a: 1,
    });
    refused(
      () => verifyJws(token({ alg, typ: "JWT", jwk }, {}, privateKey), given),
      /jwk where none/,
      "present",
    );
  });

  // Fails if a header (or payload) with a repeated member is taken (two readers could see two
  // values), or one that is not a JSON object.
  it("strict JSON objects", () => {
    const dup = `{"alg":"ES256","alg":"none","typ":"dpop+jwt","jwk":${JSON.stringify(jwk)}}`;
    refused(() => verifyJws(token(dup, {}, privateKey), DPOP), /strict JSON/, "header");
    refused(
      () => verifyJws(token(head(), '{"a":1,"a":2}', privateKey), DPOP),
      /strict JSON/,
      "payload",
    );
    refused(
      () => verifyJws(token("[1]", {}, privateKey), DPOP),
      /not a JSON object/,
      "array header",
    );
    refused(
      () => verifyJws(token(head(), "1", privateKey), DPOP),
      /not a JSON object/,
      "number payload",
    );
  });
});

describe("the signature", () => {
  const { jwk, privateKey } = keyPair();
  const head = { alg: "ES256", typ: "dpop+jwt", jwk };

  // Fails if a signature not exactly 64 bytes, or DER-encoded, or by another key, is taken; or
  // a header or payload changed after signing.
  it("64 bytes r ‖ s, by the key, over what is there", () => {
    refused(
      () => verifyJws(token(head, {}, privateKey, { encoding: "der" }), DPOP),
      /64 bytes/,
      "DER",
    );
    refused(
      () => verifyJws(token(head, {}, privateKey, { sig: (s) => s.subarray(1) }), DPOP),
      /64 bytes/,
      "63",
    );
    refused(
      () =>
        verifyJws(
          token(head, {}, privateKey, { sig: (s) => Buffer.concat([s, Buffer.from([0])]) }),
          DPOP,
        ),
      /64 bytes/,
      "65",
    );
    const other = keyPair();
    refused(
      () => verifyJws(token(head, {}, other.privateKey), DPOP),
      /does not verify/,
      "another key",
    );
    const good = token(head, { a: 1 }, privateKey).split(".");
    refused(
      () => verifyJws(`${good[0]}.${enc({ a: 2 })}.${good[2]}`, DPOP),
      /does not verify/,
      "payload",
    );
    const zero = Buffer.alloc(64).toString("base64url");
    refused(() => verifyJws(`${good[0]}.${good[1]}.${zero}`, DPOP), /does not verify/, "zeros");
  });

  // Fails if a token of the wrong shape or over the size limit is looked at.
  it("shape and size", () => {
    const good = token(head, {}, privateKey);
    for (const bad of [good.split(".").slice(0, 2).join("."), `${good}.x`, "", 42, null]) {
      assert.throws(() => verifyJws(bad, DPOP), JwsError, String(bad).slice(0, 20));
    }
    refused(() => verifyJws(good, { ...DPOP, maxBytes: good.length - 1 }), /at most/, "too long");
  });
});

describe("the time claims", () => {
  const now = Date.parse("2026-12-13T00:00:00Z");
  const s = now / 1000;

  // Fails if an expired token (exp at now or before), one not valid yet (nbf after now), or a
  // time claim that is not a number is taken; or one without them refused (required ones are
  // each caller's).
  it("exp, nbf, iat", () => {
    checkTimes({}, now);
    checkTimes({ exp: s + 1, nbf: s, iat: s }, now);
    for (const [p, re] of [
      [{ exp: s }, /expired/],
      [{ exp: s - 1 }, /expired/],
      [{ nbf: s + 1 }, /not valid yet/],
      [{ iat: "1" }, /not a number/],
      [{ exp: Number.NaN }, /not a number/],
    ] as const) {
      assert.throws(
        () => checkTimes(p as Record<string, unknown>, now),
        (e: unknown) => e instanceof JwsError && e.part === "claims" && re.test(e.message),
      );
    }
  });
});
