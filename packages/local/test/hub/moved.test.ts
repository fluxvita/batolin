// hub.moved (5.11 "移交中枢"): the vectors of docs/zh-CN/research/lan-hub-test-vectors.md, and
// what a device refuses: anything not signed by the pinned hub's key, another network's, not a
// later epoch, expired, an address not an IP's, a certificate not one a hub makes or not its
// fingerprint's, a content not base64url in its one form or with other members, a signature not
// 64 bytes. The content travels as the bytes signed, in base64url, and is read only once its
// signature is checked, then taken only in its JCS form (5.10).

import assert from "node:assert/strict";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from "node:crypto";
import { describe, it } from "node:test";
import { certify, fingerprintOf } from "../../src/hub/lan/certificate.ts";
import {
  checkMoved,
  type MovedContent,
  movedPreimage,
  signMoved,
} from "../../src/hub/lan/moved.ts";

const OLD_KEY = {
  kty: "EC",
  crv: "P-256",
  x: "MABhM-DznPgP4GHR3hA7eiL-mSqqAiLrRjXW6IjHJ40",
  y: "fOmpGIPk-PyPa-vsQo1_vSBVnssuKYzS3VSnx_I4iKk",
  d: "JLaIP8TveBVjUU3ucWm7Ju6vXScuq1FU6aN41VaOpQU",
};
const OLD_CERT = Buffer.from(
  "MIIBXzCCAQWgAwIBAgIRAM7ioEwAH9WbPThw4jV4Tt8wCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwUYmF0b2xpbiBodWIgS1Zyc1NOcDkwIBcNMDAwMTAxMDAwMDAwWhgPOTk5OTEyMzEyMzU5NTlaMB8xHTAbBgNVBAMMFGJhdG9saW4gaHViIEtWcnNTTnA5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEMABhM-DznPgP4GHR3hA7eiL-mSqqAiLrRjXW6IjHJ4186akYg-T4_I9r6-xCjX-9IFWeyy4pjNLdVKfH8jiIqaMgMB4wDAYDVR0TAQH_BAIwADAOBgNVHQ8BAf8EBAMCB4AwCgYIKoZIzj0EAwIDSAAwRQIhANhKgopnXskTZJg7srZrE5A4OJ9IgWmOXsgVuzfZ5rmVAiBKTMcamPcNbPJTG71EDzM7WSHTofdRqrOz-Bj7XfCLlQ",
  "base64url",
);
const CONTENT =
  '{"address":"https://192.0.2.7:7443","at":1797000000,"certificate":"MIIBXzCCAQWgAwIBAgIRAImFuSBebKhc7aYswRNo1OgwCgYIKoZIzj0EAwIwHzEdMBsGA1UEAwwUYmF0b2xpbiBodWIgS1Zyc1NOcDkwIBcNMDAwMTAxMDAwMDAwWhgPOTk5OTEyMzEyMzU5NTlaMB8xHTAbBgNVBAMMFGJhdG9saW4gaHViIEtWcnNTTnA5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEicIsHmBb1MHAIgIrxECFxOT8IsEKfBQ0cGVBsPhN1LtZx8moRUh1HhUKsdwa_set80LI6oQD42s-Mvxdwu0lLqMgMB4wDAYDVR0TAQH_BAIwADAOBgNVHQ8BAf8EBAMCB4AwCgYIKoZIzj0EAwIDSAAwRQIhAJlpEWvisRWPXfWwyzagMR6ox4TOgVxKYz0VrXrIaIsjAiALUBETvpgzLdEqRb8IqIEgqamP0wbfl1IGnZCK6TlZtQ","epoch":2,"exp":1797604800,"fingerprint":"h631DDadc1xM7cRh3NUXuXLYftWYq0PgFUqSVqZttJg","network_id":"KVrsSNp9NlJ0DwjypEVtbA","v":1}';
/** As it travels (5.10): the JCS bytes signed, in base64url. */
const CONTENT_B64 = Buffer.from(CONTENT, "utf8").toString("base64url");
const SIGNATURE =
  "CB5UCyYWbvY1LR45LtXZZvKk64HTi4VEqVDlR47v3s_8G1i9twJk-QW-l46IqCjah4Ggge8t6Q63ZvX1hoEzfQ";
const PINNED = { certificate: OLD_CERT, network_id: "KVrsSNp9NlJ0DwjypEVtbA", epoch: 1 };
const AT = 1797000000;

const oldPem = createPrivateKey({ key: OLD_KEY, format: "jwk" })
  .export({ format: "pem", type: "pkcs8" })
  .toString();

describe("hub.moved's vectors", () => {
  // Fails if the preimage is not the domain, 0x00 and the content's JCS bytes, or the vector's
  // signature does not verify with the old certificate's key, or the device refuses it.
  it("the preimage, the signature, accepted", () => {
    const pre = movedPreimage(Buffer.from(CONTENT, "utf8"));
    assert.equal(pre.subarray(0, 21).toString("hex"), "6261746f6c696e2d6875622d6d6f7665642d763100");
    assert.equal(
      createHash("sha256").update(pre).digest("hex"),
      "368873a86b14bf7463d03c19008ec282be7c25414071de10d48b4b81af0fd2e4",
    );
    const key = createPublicKey({ key: OLD_KEY, format: "jwk" });
    assert.ok(
      verify(
        "sha256",
        pre,
        { key, dsaEncoding: "ieee-p1363" },
        Buffer.from(SIGNATURE, "base64url"),
      ),
    );
    const c = checkMoved({ content: CONTENT_B64, signature: SIGNATURE }, PINNED, AT + 1);
    assert.ok(typeof c !== "string", String(c));
    // Signed here too: the same content, a signature that verifies (ECDSA's is new each time).
    const mine = signMoved(oldPem, JSON.parse(CONTENT) as MovedContent);
    assert.equal(mine.content, CONTENT_B64);
    assert.ok(typeof checkMoved(mine, PINNED, AT + 1) !== "string");
  });
});

describe("what a device refuses", () => {
  const base = JSON.parse(CONTENT) as MovedContent;
  const refused = (moved: unknown, why: RegExp, pinned = PINNED, now = AT + 1) => {
    const r = checkMoved(moved, pinned, now);
    assert.equal(typeof r, "string", String(why));
    assert.match(r as string, why);
  };
  // Fails if any of these is followed: each would pin a certificate the old hub did not hand
  // over to, or follow a hub.moved meant for another network or overtaken.
  it("not the pinned hub's, another network's, not later, expired", () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
    refused(
      signMoved(other.export({ format: "pem", type: "pkcs8" }).toString(), base),
      /not the pinned/,
    );
    refused(
      {
        content: Buffer.from(CONTENT.replace('"epoch":2', '"epoch":3')).toString("base64url"),
        signature: SIGNATURE,
      },
      /not the pinned/,
    );
    refused(
      signMoved(oldPem, { ...base, network_id: "AAAAAAAAAAAAAAAAAAAAAA" }),
      /another network/,
    );
    refused({ content: CONTENT_B64, signature: SIGNATURE }, /not a later epoch/, {
      ...PINNED,
      epoch: 2,
    });
    refused({ content: CONTENT_B64, signature: SIGNATURE }, /expired/, PINNED, base.exp);
  });

  // Fails if an address that is not an IP's, a certificate a hub does not make or not the
  // fingerprint's, a content not in JCS or with other members, or a signature not of 64 bytes,
  // is taken.
  it("its address, its certificate, its form", () => {
    refused(signMoved(oldPem, { ...base, address: "https://hub.example.com:7443" }), /not an IP/);
    refused(signMoved(oldPem, { ...base, address: "https://192.0.2.7:7443/x" }), /path/);
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-384" });
    const p384 = certify("x", privateKey, publicKey).der;
    refused(
      signMoved(oldPem, {
        ...base,
        certificate: p384.toString("base64url"),
        fingerprint: fingerprintOf(p384),
      }),
      /P-256/,
    );
    refused(signMoved(oldPem, { ...base, fingerprint: "A".repeat(43) }), /fingerprint/);
    // The content in another base64 spelling (padded): the same bytes, but not its one form.
    refused({ content: `${CONTENT_B64}=`, signature: SIGNATURE }, /not base64url/);
    // One spelling only: a space more, signed by the pinned hub, is not its JCS form (5.10).
    const spaced = Buffer.from(`${CONTENT.slice(0, -1)} }`, "utf8");
    const spacedSigned = {
      content: spaced.toString("base64url"),
      signature: sign("sha256", movedPreimage(spaced), {
        key: createPrivateKey(oldPem),
        dsaEncoding: "ieee-p1363",
      }).toString("base64url"),
    };
    refused(spacedSigned, /JCS form/);
    // Members in another order: the same JSON, not its JCS form.
    const shuffled = Buffer.from(
      JSON.stringify(Object.fromEntries(Object.entries(base).reverse())),
      "utf8",
    );
    refused(
      {
        content: shuffled.toString("base64url"),
        signature: sign("sha256", movedPreimage(shuffled), {
          key: createPrivateKey(oldPem),
          dsaEncoding: "ieee-p1363",
        }).toString("base64url"),
      },
      /JCS form/,
    );
    const signed = signMoved(oldPem, base);
    refused(signMoved(oldPem, { ...base, extra: 1 } as unknown as MovedContent), /members/);
    refused({ content: signed.content, signature: signed.signature.slice(0, 40) }, /64 bytes/);
  });
});

describe("where a hub.moved may send a device, and when", () => {
  const base = JSON.parse(CONTENT) as MovedContent;
  const verdict = (over: Partial<MovedContent>, now = AT + 1) =>
    checkMoved(signMoved(oldPem, { ...base, ...over }), PINNED, now);
  // Fails if an address no other device reaches a new hub at is followed (or taken by the old
  // hub's hub.transfer, the same function): unspecified, loopback, multicast, broadcast,
  // link-local, in IPv4, IPv6 and IPv4-mapped IPv6; or a LAN address is refused.
  it("addresses no other device reaches: refused; LAN ones taken", () => {
    for (const host of [
      "0.0.0.0",
      "127.0.0.1",
      "127.1.2.3",
      "169.254.1.1",
      "224.0.0.251",
      "239.1.1.1",
      "255.255.255.255",
      "[::]",
      "[::1]",
      "[fe80::1]",
      "[febf::1]",
      "[ff02::fb]",
      "[::ffff:7f00:1]",
      "[::ffff:a9fe:101]",
    ]) {
      const r = verdict({ address: `https://${host}:7443` });
      assert.equal(typeof r, "string", host);
      assert.match(r as string, /not one other devices reach/, host);
    }
    for (const host of ["192.168.1.20", "10.0.0.5", "172.16.3.4", "[fd00::5]", "[fec0::1]"]) {
      assert.equal(typeof verdict({ address: `https://${host}:7443` }), "object", host);
    }
  });

  // Fails if a hub.moved dated more than 10 minutes ahead of this device's clock, or holding
  // longer than 30 days, is followed; or one at the limits is refused.
  it("at at most 10 minutes ahead; exp at most 30 days after at", () => {
    const now = AT + 1;
    assert.match(String(verdict({ at: now + 601, exp: now + 3600 }, now)), /ahead/);
    assert.equal(typeof verdict({ at: now + 600, exp: now + 3600 }, now), "object");
    const month = 30 * 24 * 3600;
    assert.match(String(verdict({ at: AT, exp: AT + month + 1 }, now)), /30 days/);
    assert.equal(typeof verdict({ at: AT, exp: AT + month }, now), "object");
  });
});
