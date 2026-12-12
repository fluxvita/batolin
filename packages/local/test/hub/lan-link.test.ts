// A device's local process reaching a LAN hub through cloud.json (4.15, 5.11): realLink pins the
// certificate cloud.json names for both the token request and the device connection. Against a
// LAN hub started here on 127.0.0.1, with the device recorded as its administrator's.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { type CloudFile, certificateFingerprint } from "../../src/cloud/cloud-file.ts";
import { realLink } from "../../src/cloud/cloud-link.ts";
import type { ConnectionState } from "../../src/cloud/connection.ts";
import { deviceKey } from "../../src/device-key.ts";
import { prepareHome } from "../../src/home.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import { makeCertificate } from "../../src/hub/lan/certificate.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";
import { confirmJwk } from "./confirm-jwk.ts";

function tempDir(t: TestContext, prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const NETWORK = "AAAAAAAAAAAAAAAAAAAAAA";

/** A LAN hub with a device recorded, the device's key, and its cloud.json pinning `pinned`. */
async function setup(t: TestContext, pinOther = false) {
  const home = prepareHome(join(tempDir(t, "bl-dev-"), "home"), undefined, { socket: false }).path;
  const key = deviceKey(home);
  const dir = tempDir(t, "bl-hub-");
  const loopback = {
    address: null,
    explicit: false,
    interface: null,
    network: null,
    gateway: null,
  };
  const hub = initHub(dir, { networkId: NETWORK, port: 0, listen: loopback });
  const stores = openLanStores(dir);
  initNetwork(stores.control, {
    admin: "julian",
    device: { id: key.thumbprint, name: "box", confirmKey: confirmJwk() },
  });
  stores.relay.close();
  stores.control.close();
  const running = await startLanHub(dir, { log: () => {} });
  t.after(() => running.close());
  const der = pinOther ? makeCertificate("other").der : hub.der;
  const file: CloudFile = {
    origin: `https://127.0.0.1:${running.port}`,
    device_id: key.thumbprint,
    device_name: "box",
    mode: "lan",
    certificate: der.toString("base64url"),
    fingerprint: certificateFingerprint(der),
    network_id: NETWORK,
    epoch: 1,
  };
  const states: ConnectionState[] = [];
  const logs: string[] = [];
  const link = realLink({
    key,
    file,
    version: "0.0.0-test",
    log: (l) => logs.push(l),
    handlers: [{ state: (s) => states.push(s) }],
  });
  t.after(() => link.stop());
  return { link, states, logs };
}

/** Waits until `states` has `state`, or `ms` pass. */
async function until(states: ConnectionState[], state: ConnectionState, ms: number) {
  const end = Date.now() + ms;
  while (!states.includes(state) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return states.includes(state);
}

describe("a device's link to a LAN hub", () => {
  // Fails if realLink does not pin cloud.json's certificate for both steps (the token request or
  // the device connection would refuse the hub's self-signed certificate), or the hub does not
  // take the recorded device.
  it("cloud.json's certificate pinned: connected", async (t) => {
    const s = await setup(t);
    s.link.start();
    assert.ok(await until(s.states, "connected", 10_000), `${s.states} ${s.logs.join("\n")}`);
  });

  // Fails if a cloud.json pinning another certificate than the hub's still connects.
  it("another certificate pinned: never connected", async (t) => {
    const s = await setup(t, true);
    s.link.start();
    assert.equal(await until(s.states, "connected", 1_500), false);
    assert.ok(s.states.includes("offline"), String(s.states));
  });
});
