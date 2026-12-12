// Step 1's acceptance (5.11): on the hub's machine, its own local process reaches its own hub.
// The hub runs as its real process (hub/main.ts, started detached as hub start starts it) in
// `<data directory>/hub/`; the local process, in the same data directory, reads cloud.json
// (`mode` lan, the hub's certificate pinned, origin https://127.0.0.1:<port>), gets a token by
// renewal (aud lan:<network_id>), connects over wss and has its hello taken. Nothing outside
// the sandbox's temporary data directory is used.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { certificateFingerprint, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { deviceKey } from "../../src/device-key.ts";
import { prepareHome } from "../../src/home.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import { enableHub, hubDir, hubStatus, spawnHub, stopHub } from "../../src/hub/lan/control.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { processAlive } from "../../src/local/lock.ts";
import { localParts } from "../../src/local/process.ts";
import { ProcessSnapshots } from "../../src/local/proctree.ts";
import { identity, inProcessWithStore, Sandbox } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";

const NETWORK = "BBBBBBBBBBBBBBBBBBBBBB";

async function until(f: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
  return f();
}

describe("the hub's machine and its own hub (step 1)", () => {
  // Fails if the local process on the hub's machine cannot reach its own hub with the hub's
  // certificate pinned: TLS refusing the self-signed certificate, the renewal refused (its aud,
  // the device not the administrator's), the connection or its hello refused; or if, the hub
  // stopped, the local process does not take it for gone.
  it("its local process connects, hello taken; the hub stopped, it is offline", async (t) => {
    const sb = new Sandbox(t);
    const key = deviceKey(sb.home);
    // What hub start does on the first start (the confirmation key aside: #130's).
    const dir = hubDir(sb.home);
    prepareHome(dir, undefined, { socket: false });
    const loopback = {
      address: null,
      explicit: false,
      interface: null,
      network: null,
      gateway: null,
    };
    const hub = initHub(dir, { networkId: NETWORK, port: 0, listen: loopback });
    const s = openLanStores(dir);
    initNetwork(s.control, {
      admin: "julian",
      device: { id: key.thumbprint, name: "hub-box", confirmKey: confirmJwk() },
    });
    s.relay.close();
    s.control.close();
    enableHub(dir);
    const started = await spawnHub(sb.home);
    assert.ok(started.ok, started.ok ? "" : started.reason);
    t.after(async () => {
      if (processAlive(started.pid)) await stopHub(dir);
      if (processAlive(started.pid)) process.kill(started.pid, "SIGKILL");
    });
    const status = await hubStatus(dir);
    assert.ok(status?.running);
    writeCloudFile(sb.home, {
      origin: `https://127.0.0.1:${status.port}`,
      device_id: key.thumbprint,
      device_name: "hub-box",
      mode: "lan",
      certificate: hub.der.toString("base64url"),
      fingerprint: certificateFingerprint(hub.der),
      network_id: NETWORK,
      epoch: 1,
    });
    // The local process as it runs, its cloud link the real one.
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      snapshots: new ProcessSnapshots({ read: async () => "" }),
      envReader: async () => null,
    }));
    await local.start(identity(sb.home));
    const cloud = local.cloud;
    assert.ok(cloud !== null);
    assert.ok(
      await until(() => cloud.status().state === "connected", 15_000),
      JSON.stringify(cloud.status()),
    );
    assert.equal((await hubStatus(dir))?.online_devices, 1);
    assert.equal((await stopHub(dir)).state, "stopped");
    assert.ok(
      await until(() => cloud.status().state === "offline", 10_000),
      JSON.stringify(cloud.status()),
    );
  });
});
