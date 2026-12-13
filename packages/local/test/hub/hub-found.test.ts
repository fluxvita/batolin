// A device finding its LAN hub again (5.11 "地址变了"), with the real parts: a hub started in
// this process, a device's real cloud link (TLS, its pin) pinned to an address where nothing
// listens, the real observing connection and GET /lan/moved. Only the discovery is given (mDNS
// itself: mdns.test.ts; a test never sends to the LAN).

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import {
  certificateFingerprint,
  readCloudFile,
  writeCloudFile,
} from "../../src/cloud/cloud-file.ts";
import { CloudLink } from "../../src/cloud/cloud-link.ts";
import { observeHub } from "../../src/cloud/pinned.ts";
import { DEVICE_KEY_FILE } from "../../src/device-key.ts";
import { makeCertificate } from "../../src/hub/lan/certificate.ts";
import { signMoved } from "../../src/hub/lan/moved.ts";
import { Sandbox } from "../helpers.ts";
import { LOOPBACK_TOO, type Member, NETWORK, rig } from "./lan-rig.ts";

async function until(f: () => boolean, ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
  return f();
}

/** A port nothing listens on now. */
async function deadPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const port = (s.address() as { port: number }).port;
  await new Promise((r) => s.close(r));
  return port;
}

/** `m`'s device: its key, a cloud.json pinning `pin` at a dead address, its real link. */
async function lostDevice(
  t: TestContext,
  r: Awaited<ReturnType<typeof rig>>,
  m: Member,
  pin: { der: Buffer; epoch: number },
) {
  const sb = new Sandbox(t);
  const { kty, crv, x, y, d } = m.device.privateJwk as Record<string, string>;
  writeFileSync(join(sb.home, DEVICE_KEY_FILE), `${JSON.stringify({ kty, crv, x, y, d })}\n`, {
    mode: 0o600,
  });
  writeCloudFile(sb.home, {
    origin: `https://127.0.0.1:${await deadPort()}`,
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
    movedAddress: LOOPBACK_TOO,
    findHub: {
      discover: async () => [
        { address: "127.0.0.1", port, networkId: NETWORK, fingerprint10: "x".repeat(10) },
      ],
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
