// A device's pinned connection to a LAN hub (4.15 cloud.json "已经钉住的连接", 5.11): the token
// requests (HTTPS, pinnedFetch) and the device connection (wss, dial with pinnedTls) trust only
// the pinned certificate and compare its fingerprint. Against a server presenting another
// certificate, nothing of the request (its path, its headers, a token) reaches the server.

import assert from "node:assert/strict";
import { createServer as httpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { certificateFingerprint } from "../../src/cloud/cloud-file.ts";
import { observingFetch, type Pin, pinnedFetch, pinnedTls } from "../../src/cloud/pinned.ts";
import { dial } from "../../src/cloud/websocket.ts";
import { type HubCertificate, makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";

const pinOf = (c: HubCertificate): Pin => ({
  certificate: c.der.toString("base64url"),
  fingerprint: certificateFingerprint(c.der),
});

/**
 * An HTTPS server presenting `cert` on 127.0.0.1: answers a request 200, an upgrade 403 (enough
 * to tell it reached the server), and counts both and the raw bytes of what it received.
 */
async function serve(t: TestContext, cert: HubCertificate) {
  const seen = { requests: 0, upgrades: 0, bytes: 0, connections: 0, headers: [] as string[] };
  const server = httpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, (req, res) => {
    seen.requests++;
    seen.headers.push(String(req.headers["dpop"]));
    res.setHeader("content-type", "application/json");
    res.end('{"ok":true}');
  });
  server.on("upgrade", (req, socket) => {
    seen.upgrades++;
    seen.headers.push(String(req.headers["authorization"]));
    socket.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 2\r\nconnection: close\r\n\r\nno");
  });
  server.on("secureConnection", (sock) => {
    seen.connections++;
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

const hub = makeCertificate("pinned-hub");
const other = makeCertificate("other-hub");

/** The token request a device makes: a POST carrying a proof. */
const post = (f: typeof fetch, port: number) =>
  f(`https://127.0.0.1:${port}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", dpop: "secret-proof" },
    body: "grant_type=x",
  });

/** The device connection's handshake, with `tls`. */
const connect = (port: number, tls: ReturnType<typeof pinnedTls>) =>
  dial({
    url: `wss://127.0.0.1:${port}/v1/device`,
    headers: { authorization: "DPoP secret-token" },
    handlers: { message: () => {}, ping: () => {}, close: () => {} },
    tls,
  });

describe("HTTPS (the token endpoint), pinned", () => {
  // Fails if a pinned request to the hub presenting the pinned certificate does not go through.
  it("the pinned certificate: answered", async (t) => {
    const s = await serve(t, hub);
    const res = await post(pinnedFetch(pinOf(hub)), s.port);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.deepEqual(s.seen.headers, ["secret-proof"]);
  });

  // Fails if, against a server presenting another certificate, the request is answered or any of
  // it reaches the server.
  it("another certificate: refused, nothing sent", async (t) => {
    const s = await serve(t, other);
    await assert.rejects(post(pinnedFetch(pinOf(hub)), s.port));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([s.seen.requests, s.seen.bytes], [0, 0]);
  });

  // Fails if only the trust anchor decides: with the other certificate also among the anchors
  // (the chain then passes), the fingerprint must still refuse it before anything is sent.
  it("both certificates as anchors: the fingerprint refuses the other", async (t) => {
    const s = await serve(t, other);
    const tls = pinnedTls(pinOf(hub));
    let error: Error | null = null;
    await new Promise<void>((resolve) => {
      import("node:https").then(({ request }) => {
        const req = request(
          {
            ...tls,
            ca: [pemOf(hub.der), pemOf(other.der)],
            host: "127.0.0.1",
            port: s.port,
            method: "POST",
            path: "/oauth/token",
            headers: { dpop: "secret-proof" },
            agent: false,
          },
          () => resolve(),
        );
        req.on("error", (e) => {
          error = e;
          resolve();
        });
        req.end("grant_type=x");
      });
    });
    assert.match(String(error), /another certificate than the pinned one/);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([s.seen.requests, s.seen.bytes], [0, 0]);
  });
});

describe("wss (the device connection), pinned", () => {
  // Fails if a pinned handshake to the hub presenting the pinned certificate does not reach it.
  it("the pinned certificate: the handshake reaches the hub", async (t) => {
    const s = await serve(t, hub);
    const r = await connect(s.port, pinnedTls(pinOf(hub)));
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.kind === "refused" ? r.status : 0, 403);
    assert.deepEqual(s.seen.headers, ["DPoP secret-token"]);
  });

  // Fails if, against a server presenting another certificate, the handshake (with its token)
  // reaches the server.
  it("another certificate: refused, nothing sent", async (t) => {
    const s = await serve(t, other);
    const r = await connect(s.port, pinnedTls(pinOf(hub)));
    assert.equal(r.ok === false && r.kind, "failed");
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([s.seen.upgrades, s.seen.bytes], [0, 0]);
  });

  // Fails if the fingerprint is not compared when the chain passes (both certificates anchors).
  it("both certificates as anchors: the fingerprint refuses the other", async (t) => {
    const s = await serve(t, other);
    const r = await connect(s.port, {
      ...pinnedTls(pinOf(hub)),
      ca: [pemOf(hub.der), pemOf(other.der)],
    });
    assert.equal(r.ok === false && r.kind, "failed");
    assert.match(r.ok === false && r.kind === "failed" ? r.reason : "", /pinned/);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([s.seen.upgrades, s.seen.bytes], [0, 0]);
  });

  // Fails if a device connection to a public deployment (no pin) would take the hub's
  // self-signed certificate: unpinned, TLS refuses it.
  it("unpinned: the self-signed certificate is refused", async (t) => {
    const s = await serve(t, hub);
    const r = await dial({
      url: `wss://127.0.0.1:${s.port}/v1/device`,
      headers: {},
      handlers: { message: () => {}, ping: () => {}, close: () => {} },
    });
    assert.equal(r.ok === false && r.kind, "failed");
    assert.equal(s.seen.upgrades, 0);
  });
});

describe("a join's connections, before a pin (4.15, 5.11)", () => {
  // Fails if the first connection does not record the certificate the hub presents, or a later
  // one is not held to it: another certificate must fail before a byte of the request reaches
  // that server.
  it("the first records the certificate; a later one presenting another gets nothing", async (t) => {
    const a = await serve(t, hub);
    const b = await serve(t, other);
    const o = observingFetch();
    assert.equal(o.pin(), null);
    assert.equal((await post(o.fetch, a.port)).status, 200);
    assert.equal(o.pin()?.fingerprint, certificateFingerprint(hub.der));
    // The request went over the connection whose certificate was recorded, not another.
    assert.equal(a.seen.connections, 1);
    assert.equal((await post(o.fetch, a.port)).status, 200, "the same certificate again");
    assert.equal(a.seen.requests, 2);
    await assert.rejects(post(o.fetch, b.port));
    assert.equal(b.seen.requests, 0);
    assert.equal(b.seen.bytes, 0, "nothing of the request reached it");
    assert.equal(o.pin()?.fingerprint, certificateFingerprint(hub.der), "still the first one");
  });

  // Fails if one join's record is another's: each join observes its own.
  it("each join its own record", async (t) => {
    const a = await serve(t, hub);
    const b = await serve(t, other);
    const one = observingFetch();
    const two = observingFetch();
    await post(one.fetch, a.port);
    await post(two.fetch, b.port);
    assert.equal(one.pin()?.fingerprint, certificateFingerprint(hub.der));
    assert.equal(two.pin()?.fingerprint, certificateFingerprint(other.der));
  });
});
