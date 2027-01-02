// A device finding its LAN hub again (5.11 "地址变了"), with the real parts: a hub started in
// this process, a device's real cloud link (TLS, its pin) pinned to an address where nothing
// listens, the real observing connection and GET /lan/moved. Only the discovery is given (mDNS
// itself: mdns.test.ts; a test never sends to the LAN).

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  certificateFingerprint,
  readCloudFile,
  writeCloudFile,
} from "../../src/cloud/cloud-file.ts";
import { CloudLink, SEEK_AFTER } from "../../src/cloud/cloud-link.ts";
import { DEVICE_KEY_FILE } from "../../src/device-key.ts";
import { makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";
import { signMoved } from "../../src/hub/lan/moved.ts";
import { observeHub } from "../../src/hub/lan/observe.ts";
import { Sandbox } from "../helpers.ts";
import { LOOPBACK_TOO, type Member, NETWORK, rig } from "./lan-rig.ts";
import { freePort } from "./ports.ts";

async function until(f: () => boolean, ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return f();
}

/** A port nothing listens on now, off the ephemeral range (ports.ts): none is given it meanwhile. */
function deadPort(): Promise<number> {
  return freePort("127.0.0.1");
}

/** `m`'s device: its key, a cloud.json pinning `pin` at a dead address, its real link. */
async function lostDevice(
  t: TestContext,
  r: Awaited<ReturnType<typeof rig>>,
  m: Member,
  pin: { der: Buffer; epoch: number },
  /** Where it has the hub (nothing listens there by default), and what its look by mDNS finds. */
  o: { port?: number; found?: () => "hub" | "nothing" } = {},
) {
  const sb = new Sandbox(t);
  const { kty, crv, x, y, d } = m.device.privateJwk as Record<string, string>;
  writeFileSync(join(sb.home, DEVICE_KEY_FILE), `${JSON.stringify({ kty, crv, x, y, d })}\n`, {
    mode: 0o600,
  });
  writeCloudFile(sb.home, {
    // A name for this machine, not 127.0.0.1 (that address a device never changes: the hub's
    // own machine's): refused at once, then looked for.
    origin: `https://localhost:${o.port ?? (await deadPort())}`,
    device_id: m.device.id,
    device_name: "box",
    mode: "lan",
    certificate: pin.der.toString("base64url"),
    fingerprint: certificateFingerprint(pin.der),
    network_id: NETWORK,
    epoch: pin.epoch,
  });
  const logs: string[] = [];
  const port = Number(new URL(r.origin).port);
  const link = new CloudLink({
    home: sb.home,
    version: "0.0.0-test",
    log: (l) => logs.push(l),
    followAfterMs: 0,
    // The name stands for an address other devices reach.
    movedAddress: (a) =>
      typeof a === "string" && a.startsWith("https://localhost:") ? null : LOOPBACK_TOO(a),
    findHub: {
      discover: async () =>
        o.found?.() === "nothing"
          ? []
          : [{ address: "127.0.0.1", port, networkId: NETWORK, fingerprint10: "x".repeat(10) }],
    },
  });
  link.start();
  t.after(() => link.stop());
  const file = () => {
    const f = readCloudFile(sb.home);
    return f.kind === "present" ? f.file : null;
  };
  return { link, logs, file, origin: r.origin };
}

describe("a device finding its LAN hub again (5.11 地址变了)", () => {
  // Fails if a device whose pinned hub is now at another address does not find it there after
  // its failures (its address alone changed) and connect, pinned as before.
  it("the pinned hub at another address: found, connected", async (t) => {
    const r = await rig(t);
    const d = await lostDevice(t, r, r.members.admin, { der: r.hub.der, epoch: 1 });
    assert.ok(
      await until(() => d.file()?.origin === d.origin && d.link.status().state === "connected"),
      d.logs.join("\n"),
    );
    assert.equal(d.file()?.fingerprint, r.fingerprint);
  });

  // Fails if a device pinned to an old hub does not take the new hub's own hub.moved (GET
  // /lan/moved on the observing connection, signed by the old hub's key) and pin the new hub,
  // its epoch; or connects to it otherwise.
  it("a new hub with its hub.moved: pinned, connected", async (t) => {
    const r = await rig(t);
    const old = makeCertificate("the-hub-before");
    const at = Math.floor(Date.now() / 1000);
    writeFileSync(
      join(r.dir, "moved.json"),
      `${JSON.stringify(
        signMoved(old.keyPem, {
          v: 1,
          network_id: NETWORK,
          epoch: 2,
          address: r.origin,
          fingerprint: r.fingerprint,
          certificate: r.hub.der.toString("base64url"),
          at,
          exp: at + 3600,
        }),
      )}\n`,
      { mode: 0o600 },
    );
    const d = await lostDevice(t, r, r.members.admin, { der: old.der, epoch: 1 });
    assert.ok(
      await until(
        () => d.file()?.fingerprint === r.fingerprint && d.link.status().state === "connected",
      ),
      d.logs.join("\n"),
    );
    assert.deepEqual([d.file()?.origin, d.file()?.epoch], [d.origin, 2]);
  });

  // Fails if a hub that is back at the address the device has, with another certificate, is not
  // looked at there by itself where mDNS finds nothing (multicast does not pass); or is taken
  // without a hub.moved the pinned one signed.
  it("the hub back at its old address, no mDNS: followed by its hub.moved alone", async (t) => {
    for (const signed of [true, false]) {
      const r = await rig(t);
      const old = makeCertificate("the-hub-before");
      const at = Math.floor(Date.now() / 1000);
      const content = {
        ...{ v: 1 as const, network_id: NETWORK, epoch: 3, address: r.origin },
        ...{ fingerprint: r.fingerprint, certificate: r.hub.der.toString("base64url") },
        ...{ at, exp: at + 3600 },
      };
      // The hub in between signed it; the first one too, in `also`.
      const by = (key: string) => signMoved(key, content);
      const also = [by(signed ? old.keyPem : makeCertificate("a stranger").keyPem)];
      const moved = { ...by(makeCertificate("in between").keyPem), also };
      writeFileSync(join(r.dir, "moved.json"), JSON.stringify(moved), { mode: 0o600 });
      const pin = { der: old.der, epoch: 1 };
      let looks = 0;
      const d = await lostDevice(t, r, r.members.admin, pin, {
        port: Number(new URL(r.origin).port),
        found: () => {
          looks++;
          return "nothing";
        },
      });
      const its = () => [d.file()?.fingerprint, d.file()?.epoch];
      if (signed) {
        assert.ok(await until(() => d.file()?.epoch === 3), d.logs.join("\n"));
        assert.deepEqual([...its(), looks], [r.fingerprint, 3, 0], "not by mDNS");
      } else {
        assert.ok(await until(() => looks > 0), "then looked for by mDNS");
        assert.deepEqual(its(), [certificateFingerprint(old.der), 1]);
        assert.match(d.logs.join("\n"), /not followed: the signature is not the pinned hub's/);
      }
      d.link.stop();
    }
  });

  // Fails if a device whose pinned hub answers where it was, though it does not get through, looks
  // for another: one made from a backup of the hub's would be found, and followed (0052).
  it("the pinned hub still at its address: nothing followed, none looked for", async (t) => {
    const r = await rig(t);
    let looks = 0;
    const d = await lostDevice(
      t,
      r,
      r.members.admin,
      { der: r.hub.der, epoch: 1 },
      {
        port: Number(new URL(r.origin).port),
        found: () => {
          looks++;
          return "nothing";
        },
      },
    );
    const before = d.file();
    const failed = () => d.logs.filter((l) => /renewal failed|cannot connect/.test(l)).length;
    assert.ok(await until(() => failed() >= SEEK_AFTER + 1), d.logs.join("\n"));
    assert.equal(looks, 0);
    assert.deepEqual(d.file(), before);
    assert.doesNotMatch(d.logs.join("\n"), /: following/);
  });

  // Fails if the signatures by an earlier certificate are shown past the content's exp, or not
  // shown before it.
  it("GET /lan/moved: `also` until its exp", async (t) => {
    const r = await rig(t);
    const old = makeCertificate("the-hub-before");
    const shown = async (exp: number) => {
      const content = {
        v: 1 as const,
        network_id: NETWORK,
        epoch: 2,
        address: r.origin,
        fingerprint: r.fingerprint,
        certificate: r.hub.der.toString("base64url"),
        at: exp - 3600,
        exp,
      };
      const m = signMoved(old.keyPem, content);
      writeFileSync(join(r.dir, "moved.json"), JSON.stringify({ ...m, also: [m] }), {
        mode: 0o600,
      });
      const seen = await observeHub(r.origin);
      t.after(() => seen.close());
      return Object.keys((await seen.moved()) as object).sort();
    };
    const now = Math.floor(Date.now() / 1000);
    assert.deepEqual(await shown(now + 600), ["also", "content", "signature"]);
    assert.deepEqual(await shown(now - 1), ["content", "signature"]);
  });

  // Fails if a hub with no hub.moved of its own answers GET /lan/moved with anything but 404
  // (null), or the observed connection does not give the certificate presented.
  it("GET /lan/moved: none, 404; the certificate observed", async (t) => {
    const r = await rig(t);
    const seen = await observeHub(r.origin);
    t.after(() => seen.close());
    assert.equal(certificateFingerprint(seen.certificate), r.fingerprint);
    assert.equal(await seen.moved(), null);
  });
});

describe("the observing connection: bounded, one request (5.11)", () => {
  /** A TLS server with a hub-like certificate; `onRequest` sees each request (never answered). */
  async function tlsServer(t: TestContext, onRequest: (path: string) => void) {
    const cert = makeCertificate("a-peer");
    const server = createHttpsServer({ cert: pemOf(cert.der), key: cert.keyPem }, (req) => {
      onRequest(req.url ?? "");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    return `https://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  // Fails if a peer that takes the connection and never does TLS holds the observer beyond its
  // time.
  it("no TLS handshake: given up in time", async (t) => {
    let accepted: () => void = () => {};
    const connected = new Promise<void>((r) => {
      accepted = r;
    });
    const silent = createServer(() => accepted());
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
    t.after(() => silent.close());
    // Hold setTimeout so only advancing the 200 ms handshake timer can reject the connection.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let settled = false;
      const pending = observeHub(
        `https://127.0.0.1:${(silent.address() as { port: number }).port}`,
        undefined,
        200,
      );
      pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      const rejected = assert.rejects(pending, /no TLS handshake in time/);
      await connected;
      t.mock.timers.tick(199);
      await new Promise<void>((r) => setImmediate(r));
      assert.equal(settled, false, "not before 200 ms");
      t.mock.timers.tick(1);
      await rejected;
    } finally {
      t.mock.timers.reset();
    }
  });

  // Fails if the observing connection takes a peer speaking TLS 1.2 (a LAN hub speaks 1.3 only).
  it("TLS 1.2 only: refused", async (t) => {
    const cert = makeCertificate("old-tls");
    const server = createHttpsServer({
      cert: pemOf(cert.der),
      key: cert.keyPem,
      maxVersion: "TLSv1.2",
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    t.after(() => server.close());
    await assert.rejects(
      observeHub(
        `https://127.0.0.1:${(server.address() as { port: number }).port}`,
        undefined,
        2000,
      ),
    );
  });

  // Fails if a peer that does TLS but never answers GET /lan/moved holds it beyond its time.
  it("no answer to GET /lan/moved: given up in time", async (t) => {
    const origin = await tlsServer(t, () => {});
    const seen = await observeHub(origin, undefined, 200);
    t.after(() => seen.close());
    const started = Date.now();
    await assert.rejects(seen.moved());
    assert.ok(Date.now() - started < 3000);
  });

  // Fails if a second request can go on an observed connection (5.11: GET /lan/moved, once,
  // and nothing else), or the server sees more than the one.
  it("one request only: the second refused, the server saw one", async (t) => {
    const paths: string[] = [];
    const origin = await tlsServer(t, (p) => paths.push(p));
    const seen = await observeHub(origin, undefined, 300);
    t.after(() => seen.close());
    await assert.rejects(seen.moved());
    await assert.rejects(seen.moved(), /one request on an observed connection/);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(paths, ["/lan/moved"]);
  });
});
