// The LAN hub's self-signed certificate (5.11): what it says, that TLS takes it, and how a device
// pins it with Node. The pinning cases are measurements of Node's own behavior, kept as tests:
//
// - (a) a self-signed CA:FALSE certificate given as `ca` is a trust anchor: the handshake
//   completes, and checkServerIdentity is then called with it, where its fingerprint is compared;
// - (b) any other certificate fails the handshake (or checkServerIdentity) before the request is
//   written: the server never sees a byte of it;
// - (c) without `ca`, Node refuses a self-signed certificate (DEPTH_ZERO_SELF_SIGNED_CERT) and
//   never calls checkServerIdentity, also with rejectUnauthorized false: the first contact, when
//   the device has no certificate yet, reads the peer's certificate on a TLS connection that
//   sends nothing, and pins it only once it is checked otherwise (5.11, step 2).

import assert from "node:assert/strict";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { request as httpsRequest, createServer as httpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { type PeerCertificate, connect as tlsConnect } from "node:tls";
import {
  certify,
  fingerprintOf,
  type HubCertificate,
  makeCertificate,
  pemOf,
} from "../../src/hub/lan/certificate.ts";

/** An HTTPS server presenting `cert` on 127.0.0.1, counting requests and raw bytes received. */
async function serve(t: TestContext, cert: HubCertificate) {
  const seen = { requests: 0, bytes: 0 };
  const server = httpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, (_req, res) => {
    seen.requests++;
    res.end("ok");
  });
  server.on("secureConnection", (sock) => {
    sock.on("data", (d: Buffer) => {
      seen.bytes += d.length;
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port: (server.address() as AddressInfo).port, seen };
}

/** A request pinning `pinned` (its DER as the only `ca`, its fingerprint compared). */
function pinnedGet(
  port: number,
  pinned: { der: Buffer; fingerprint: string },
  extra: Record<string, unknown> = {},
): Promise<
  { ok: true; body: string; called: number } | { ok: false; error: Error; called: number }
> {
  let called = 0;
  return new Promise((resolve) => {
    const req = httpsRequest(
      {
        host: "127.0.0.1",
        port,
        path: "/secret-path",
        headers: { authorization: "DPoP secret-token" },
        ca: [pemOf(pinned.der)],
        checkServerIdentity: (_host: string, cert: PeerCertificate) => {
          called++;
          return fingerprintOf(cert.raw) === pinned.fingerprint
            ? undefined
            : new Error("not the pinned certificate");
        },
        agent: false,
        ...extra,
      },
      (res) => {
        let body = "";
        res.on("data", (d) => {
          body += d;
        });
        res.on("end", () => resolve({ ok: true, body, called }));
      },
    );
    req.on("error", (error) => resolve({ ok: false, error, called }));
    req.end();
  });
}

describe("the hub's certificate", () => {
  // Fails if the DER is not a certificate X509Certificate takes, or says something else than
  // 5.11 wants: self-signed P-256, its own name, not a CA, valid from 2000 to the end of 9999.
  it("parses, and says what it should", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { der, fingerprint } = certify("Ab3dEf9h", privateKey, publicKey);
    const x = new X509Certificate(der);
    assert.equal(x.subject, "CN=batolin hub Ab3dEf9h");
    assert.equal(x.issuer, x.subject);
    assert.equal(x.ca, false);
    // keyUsage digitalSignature, critical; basicConstraints CA:FALSE, critical (their DER).
    assert.ok(der.includes(Buffer.from("0603551d0f0101ff040403020780", "hex")));
    assert.ok(der.includes(Buffer.from("0603551d130101ff04023000", "hex")));
    assert.equal(new Date(x.validFrom).toISOString(), "2000-01-01T00:00:00.000Z");
    assert.equal(new Date(x.validTo).toISOString(), "9999-12-31T23:59:59.000Z");
    // Their DER: UTCTime for 2000 (RFC 5280: before 2050), GeneralizedTime for 9999.
    assert.ok(der.includes(Buffer.from("170d3030303130313030303030305a", "hex")));
    assert.ok(der.includes(Buffer.from("180f39393939313233313233353935395a", "hex")));
    assert.equal(x.publicKey.asymmetricKeyDetails?.namedCurve, "prime256v1");
    assert.ok(x.publicKey.equals(publicKey));
    assert.equal(x.verify(publicKey), true, "self-signed");
    // The fingerprint is the DER's SHA-256: Node's own, as base64url.
    assert.equal(
      fingerprint,
      Buffer.from(x.fingerprint256.replaceAll(":", ""), "hex").toString("base64url"),
    );
    assert.equal(fingerprintOf(Buffer.from(x.raw)), fingerprint, "stable for the same DER");
    assert.equal(fingerprint.length, 43);
  });

  // Fails if a serial number is encoded as a negative INTEGER (RFC 5280 4.1.2.2: positive): a
  // random first byte of 0x80 or more needs a leading 0x00, about one certificate in two.
  it("the serial number is a positive INTEGER", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    // After the version, [0] { INTEGER 2 }: the serial's tag, length, first content byte.
    const version = Buffer.from("a003020102", "hex");
    let padded = 0;
    for (let i = 0; i < 64; i++) {
      const { der } = certify("s", privateKey, publicKey);
      const at = der.indexOf(version) + version.length;
      assert.equal(der[at], 0x02, "an INTEGER");
      const len = der[at + 1] as number;
      const first = der[at + 2] as number;
      assert.ok(first < 0x80, `serial ${der.subarray(at + 2, at + 2 + len).toString("hex")}`);
      if (first === 0 && len === 17) padded++;
    }
    assert.ok(padded > 0, "some needed the leading zero (64 tries)");
  });

  // Fails if two certificates share a serial number or a key (each hub's own).
  it("a new key and serial each time", () => {
    const a = new X509Certificate(makeCertificate("a").der);
    const b = new X509Certificate(makeCertificate("a").der);
    assert.notEqual(a.serialNumber, b.serialNumber);
    assert.ok(!a.publicKey.equals(b.publicKey));
  });
});

describe("pinning it with Node (measured)", () => {
  // (a) Fails if a self-signed CA:FALSE certificate as the only `ca` is not a trust anchor (the
  // handshake fails), or checkServerIdentity is not then called with it.
  it("(a) the pinned certificate as the only ca: the handshake completes, the fingerprint is compared", async (t) => {
    const cert = makeCertificate("hub");
    const s = await serve(t, cert);
    const r = await pinnedGet(s.port, cert);
    assert.equal(r.ok, true, r.ok ? "" : r.error.message);
    assert.equal(r.called, 1, "checkServerIdentity ran");
    assert.equal(s.seen.requests, 1);
    // The byte count works (so (b)'s "0 bytes" means something).
    assert.ok(s.seen.bytes > 0);
  });

  // Fails if the certificate's dates depend on when it is made: two made apart have other dates,
  // and a device whose clock is behind (or ahead of) the hub's would refuse it (TLS checks a
  // pinned certificate's dates).
  it("the same dates whenever it is made", (t) => {
    const first = new X509Certificate(makeCertificate("one").der);
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2031-05-06T07:08:09Z").getTime() });
    const later = new X509Certificate(makeCertificate("two").der);
    t.mock.timers.reset();
    assert.equal(later.validFrom, first.validFrom);
    assert.equal(later.validTo, first.validTo);
  });

  // (b) Fails if, against a server presenting another certificate, anything of the request (its
  // path, its token) reaches the server.
  it("(b) another certificate: refused before a byte of the request is written", async (t) => {
    const pinned = makeCertificate("pinned");
    const other = makeCertificate("other");
    const s = await serve(t, other);
    const r = await pinnedGet(s.port, pinned);
    assert.equal(r.ok, false);
    assert.equal(r.called, 0, "the chain fails first: the other certificate is not the anchor");
    // The same, when the chain would pass (the other certificate also among the ca) but the
    // fingerprint is not the pinned one: checkServerIdentity refuses it.
    const both = await pinnedGet(s.port, pinned, { ca: [pemOf(pinned.der), pemOf(other.der)] });
    assert.equal(both.ok, false);
    assert.equal(both.called, 1);
    assert.match((both as { error: Error }).error.message, /not the pinned certificate/);
    await new Promise((res) => setTimeout(res, 50));
    assert.deepEqual(s.seen, { requests: 0, bytes: 0 }, "nothing of either request arrived");
  });

  // (c) Fails if Node takes a self-signed certificate without it as ca (no pinning would be
  // needed), or calls checkServerIdentity then; or the first contact cannot read the peer's
  // certificate without sending anything.
  it("(c) without ca: refused, checkServerIdentity not called; the first contact reads it", async (t) => {
    const cert = makeCertificate("hub");
    const s = await serve(t, cert);
    const strict = await pinnedGet(s.port, cert, { ca: undefined });
    assert.equal(strict.ok, false);
    assert.equal(
      (strict as { error: NodeJS.ErrnoException }).error.code,
      "DEPTH_ZERO_SELF_SIGNED_CERT",
    );
    assert.equal(strict.called, 0);
    // rejectUnauthorized false: checkServerIdentity is not called either (the chain failed).
    const loose = await pinnedGet(s.port, makeCertificate("x"), {
      ca: undefined,
      rejectUnauthorized: false,
    });
    assert.equal(loose.called, 0, "no fingerprint check at all: never for requests");
    // The first contact: a TLS connection that sends nothing, its peer's certificate read.
    const raw = await new Promise<Buffer>((resolve, reject) => {
      const sock = tlsConnect(
        { host: "127.0.0.1", port: s.port, rejectUnauthorized: false },
        () => {
          const der = sock.getPeerCertificate(false).raw;
          sock.destroy();
          resolve(der);
        },
      );
      sock.on("error", reject);
    });
    assert.equal(fingerprintOf(raw), cert.fingerprint);
  });
});
