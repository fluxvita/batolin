// The LAN hub (5.11, decisions 0026 and 0028), step 1: the address it listens on, its files,
// its accounts, and the hub's process on 127.0.0.1 over TLS with its own certificate, which a
// device reaches with the certificate pinned. No real network: the interface tables are
// written by hand, and the hub listens on 127.0.0.1 only.

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { NetworkInterfaceInfo } from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import type { PeerCertificate } from "node:tls";
import { WebSocket } from "ws";
import { DeviceAuth } from "../../src/hub/device/auth.ts";
import {
  addLanDevice,
  initNetwork,
  LAN_CHAIN,
  LanAccountError,
  lanAdmin,
  lanAdmission,
  lanUser,
} from "../../src/hub/lan/accounts.ts";
import { candidates, networkOf, parseListen } from "../../src/hub/lan/addresses.ts";
import { fingerprintOf, pemOf } from "../../src/hub/lan/certificate.ts";
import { ConfirmKeyRefused, currentConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import {
  CERT_FILE,
  HubDataError,
  initHub,
  KEY_FILE,
  readHub,
  writeHubFile,
} from "../../src/hub/lan/hub-data.ts";
import { openLanStores, startHooks, startLanHub } from "../../src/hub/lan/start.ts";
import { holderAuthorization, holderMac } from "../../src/hub/process.ts";
import { confirmJwk } from "./confirm-jwk.ts";
import { FakeDevice } from "./fake-device.ts";

const iface = (
  address: string,
  netmask = "255.255.255.0",
  extra: Partial<NetworkInterfaceInfo> = {},
) =>
  ({
    address,
    netmask,
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal: false,
    cidr: null,
    ...extra,
  }) as NetworkInterfaceInfo;

describe("the address the hub listens on", () => {
  // Fails if a candidate is missed (a private address on a physical Ethernet or wireless
  // interface: macOS en*, Linux eth*, en*, wl*), or one that is not is taken: loopback,
  // link-local, carrier-grade NAT, IPv6, a public one, the edges of 172.16.0.0/12; or any address
  // on another interface, a container's, a virtual machine's, a VPN's or a tunnel's (5.11: an
  // allow-list).
  it("candidates: private IPv4 on physical interfaces only", () => {
    const virtual = {
      docker0: [iface("172.17.0.1", "255.255.0.0")],
      "br-1a2b3c": [iface("172.18.0.1", "255.255.0.0")],
      bridge100: [iface("192.168.64.1")],
      vboxnet0: [iface("192.168.56.1")],
      vmnet8: [iface("192.168.150.1")],
      utun3: [iface("10.9.0.1")],
      tailscale0: [iface("100.100.1.1")],
      wg0: [iface("192.168.50.1")],
      tap1: [iface("192.168.60.1")],
      ZT7: [iface("10.147.17.1")],
    };
    const mac = candidates(
      {
        lo0: [
          iface("127.0.0.1", "255.0.0.0", { internal: true }),
          iface("10.200.0.1", "255.255.255.0", { internal: true }),
        ],
        en0: [
          iface("192.168.1.20"),
          { ...iface("fe80::1"), family: "IPv6" } as NetworkInterfaceInfo,
          iface("169.254.3.4", "255.255.0.0"),
        ],
        en1: [iface("10.2.3.4", "255.0.0.0"), iface("172.31.0.9", "255.255.0.0")],
        en2: [iface("172.15.0.1"), iface("172.32.0.1"), iface("100.64.1.2", "255.192.0.0")],
        en3: [iface("8.8.8.8")],
        eth0: [iface("192.168.9.9")],
        ...virtual,
      },
      "darwin",
    );
    assert.deepEqual(mac, [
      { address: "192.168.1.20", interface: "en0", network: "192.168.1.0/24" },
      { address: "10.2.3.4", interface: "en1", network: "10.0.0.0/8" },
      { address: "172.31.0.9", interface: "en1", network: "172.31.0.0/16" },
    ]);
    const linux = candidates(
      {
        eth0: [iface("192.168.1.2")],
        enp3s0: [iface("10.0.0.2", "255.0.0.0")],
        wlan0: [iface("192.168.2.3")],
        wlp2s0: [iface("192.168.3.4")],
        ...virtual,
      },
      "linux",
    );
    assert.deepEqual(
      linux.map((c) => c.interface),
      ["eth0", "enp3s0", "wlan0", "wlp2s0"],
    );
    assert.deepEqual(candidates({ en0: [iface("192.168.1.20")] }, "win32"), []);
    assert.deepEqual(candidates({}), []);
    assert.equal(networkOf("10.1.2.3", "255.255.240.0"), "10.1.0.0/20");
  });

  // Fails if --listen takes something that is not an address, a port out of range, or loses
  // the default port 7443 or port 0 (the system picks one, 5.11); or takes an address that is not
  // one machine's: unspecified (it would listen on every interface), multicast, broadcast, or an
  // IPv4 address with a leading zero (010.0.0.1 may be read as octal, 8.0.0.1).
  it("--listen", () => {
    assert.deepEqual(parseListen("10.0.0.5:0"), { address: "10.0.0.5", port: 0 });
    // Written, a public address is used (5.11).
    assert.deepEqual(parseListen("8.8.8.8"), { address: "8.8.8.8", port: 7443 });
    assert.deepEqual(parseListen("192.168.1.20"), { address: "192.168.1.20", port: 7443 });
    assert.deepEqual(parseListen("10.0.0.5:8443"), { address: "10.0.0.5", port: 8443 });
    assert.deepEqual(parseListen("[fd00::1]:9000"), { address: "fd00::1", port: 9000 });
    assert.deepEqual(parseListen("fd00::1"), { address: "fd00::1", port: 7443 });
    for (const bad of [
      "",
      "host.example",
      "10.0.0.5:70000",
      "0.0.0.0",
      "0.0.0.0:7443",
      "[::]:7443",
      "::",
      "[::ffff:0.0.0.0]:1",
      "[0:0:0:0:0:0:0:0]",
      "010.0.0.1",
      "10.0.0.01",
      "224.0.0.251",
      "255.255.255.255",
      "[ff02::1]:7443",
      "10.0.0.256",
      "10.0.0.5:x",
    ]) {
      assert.equal(parseListen(bad), null, bad);
    }
  });
});

/** A hub data directory of its own (0700), removed after. */
function hubDir(t: TestContext): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-hub-")));
  chmodSync(dir, 0o700);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const LOOPBACK_ONLY = {
  address: null,
  explicit: false,
  interface: null,
  network: null,
  gateway: null,
};

describe("the hub's files", () => {
  // Fails if the files are not the owner's only, hub.json does not name the certificate written,
  // or does not say epoch 1; or reading them back gives anything else.
  it("initialized once, read back", async (t) => {
    const dir = hubDir(t);
    const hub = initHub(dir, {
      networkId: "IiIiIiIiIiIiIiIiIiIiIg",
      port: 7443,
      listen: LOOPBACK_ONLY,
    });
    for (const f of ["hub.json", CERT_FILE, KEY_FILE]) {
      assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f);
    }
    assert.equal(hub.file.epoch, 1);
    assert.equal(hub.file.certificate.fingerprint, fingerprintOf(hub.der));
    const back = readHub(dir);
    assert.deepEqual(back?.file, hub.file);
    assert.ok(back?.der.equals(hub.der));
    assert.throws(
      () => initHub(dir, { networkId: "MzMzMzMzMzMzMzMzMzMzMw", port: 1, listen: LOOPBACK_ONLY }),
      HubDataError,
    );
    // A network id's one spelling only: here the last character's unused bits are set.
    assert.throws(
      () =>
        initHub(hubDir(t), { networkId: "CCCCCCCCCCCCCCCCCCCCCC", port: 1, listen: LOOPBACK_ONLY }),
      /not|one spelling/,
    );
    writeHubFile(dir, { ...hub.file, network_id: "CCCCCCCCCCCCCCCCCCCCCC" });
    assert.throws(() => readHub(dir), /network_id "CCCCCCCCCCCCCCCCCCCCCC" is not a network id/);
    // The hub does not start on it, and says why.
    await assert.rejects(startLanHub(dir, { log: () => {} }), /is not a network id/);
    assert.equal(readHub(hubDir(t)), null, "not initialized");
  });

  // Fails if a certificate that is not the one hub.json names is taken (swapped on disk).
  it("a swapped certificate is refused", (t) => {
    const dir = hubDir(t);
    initHub(dir, { networkId: "RERERERERERERERERERERA", port: 7443, listen: LOOPBACK_ONLY });
    const other = hubDir(t);
    const second = initHub(other, {
      networkId: "VVVVVVVVVVVVVVVVVVVVVQ",
      port: 7443,
      listen: LOOPBACK_ONLY,
    });
    rmSync(join(dir, CERT_FILE));
    writeFileSync(join(dir, CERT_FILE), pemOf(second.der), { mode: 0o600 });
    assert.throws(() => readHub(dir), /not the certificate hub.json names/);
    const hub = readHub(other);
    assert.ok(hub);
    writeHubFile(other, { ...hub.file, epoch: 0 });
    assert.throws(() => readHub(other), /not a hub file/);
  });
});

/** A LAN hub's stores in a new directory. */
function lanStores(t: TestContext) {
  const stores = openLanStores(hubDir(t));
  t.after(() => {
    stores.relay.close();
    stores.control.close();
  });
  return stores;
}

describe("the hub's accounts", () => {
  // Fails if the first start does not record the administrator, the hub machine's device and its
  // confirmation key together (users, the LAN chain's account, the core's user_ids, the device,
  // its key in force), or can happen twice, or leaves anything when it fails (at the device, or
  // at a key not a public P-256 JWK); or a name off the syntax is taken.
  it("the network initialized: administrator, device, confirmation key", (t) => {
    const db = lanStores(t).control;
    assert.equal(
      (db.prepare("SELECT value FROM meta WHERE key = ?").get(LAN_CHAIN.key) as { value: string })
        .value,
      String(LAN_CHAIN.steps.length),
    );
    const key = confirmJwk();
    const { user } = initNetwork(db, {
      admin: "julian",
      device: { id: "dev-1", name: "box", confirmKey: key },
    });
    assert.equal(lanAdmin(db), user);
    assert.deepEqual(currentConfirmKey(db, "dev-1")?.jwk, key);
    assert.equal(lanUser(db, "julian"), user);
    assert.deepEqual(
      {
        ...(db.prepare("SELECT stable, name FROM user_ids WHERE user_id = ?").get(user) as object),
      },
      { stable: "lan:julian", name: "julian" },
    );
    assert.equal(
      (db.prepare("SELECT user FROM devices WHERE id = 'dev-1'").get() as { user: string }).user,
      user,
    );
    assert.equal(lanAdmission(db).admits(user), true);
    assert.throws(
      () =>
        initNetwork(db, {
          admin: "other",
          device: { id: "dev-2", name: "b", confirmKey: confirmJwk() },
        }),
      /already initialized/,
    );
    assert.equal(lanUser(db, "other"), null, "nothing of the refused one stays");
    assert.throws(() => addLanDevice(db, { id: "dev-1", user, name: "c" }), /already recorded/);
    const fresh = lanStores(t).control;
    // Failing at its last step (the device, here already there), the first start leaves nothing.
    fresh.prepare("INSERT INTO users (id, created) VALUES ('u0', '2026-12-12T00:00:00Z')").run();
    fresh
      .prepare("INSERT INTO devices (id, user, name, created) VALUES ('d', 'u0', 'n', 'x')")
      .run();
    assert.throws(
      () =>
        initNetwork(fresh, {
          admin: "julian",
          device: { id: "d", name: "n", confirmKey: confirmJwk() },
        }),
      LanAccountError,
    );
    assert.equal(lanUser(fresh, "julian"), null);
    assert.equal(lanAdmin(fresh), null);
    assert.equal(fresh.prepare("SELECT 1 FROM user_ids").get(), undefined);
    // Failing at the key (its private part given), nothing stays either: no account, no device.
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    assert.throws(
      () =>
        initNetwork(fresh, {
          admin: "julian",
          device: { id: "d2", name: "n", confirmKey: privateKey.export({ format: "jwk" }) },
        }),
      ConfirmKeyRefused,
    );
    assert.equal(lanAdmin(fresh), null);
    assert.equal(fresh.prepare("SELECT 1 FROM devices WHERE id = 'd2'").get(), undefined);
    assert.equal(fresh.prepare("SELECT 1 FROM confirm_keys").get(), undefined);
    for (const name of ["", "Julian", "-a", "a b", "x".repeat(33), "lan:julian"]) {
      assert.throws(
        () =>
          initNetwork(fresh, {
            admin: name,
            device: { id: "d2", name: "n", confirmKey: confirmJwk() },
          }),
        /not an account name/,
        name,
      );
    }
  });
});

/** A started LAN hub on 127.0.0.1 with `device` recorded as its administrator's. */
async function lanHub(t: TestContext, device: FakeDevice) {
  const dir = hubDir(t);
  const hub = initHub(dir, { networkId: "IiIiIiIiIiIiIiIiIiIiIg", port: 0, listen: LOOPBACK_ONLY });
  const stores = openLanStores(dir);
  initNetwork(stores.control, {
    admin: "julian",
    device: { id: device.id, name: "box", confirmKey: confirmJwk() },
  });
  stores.relay.close();
  stores.control.close();
  const cloud = await startLanHub(dir, { log: () => {} });
  t.after(() => cloud.close());
  return { dir, hub, cloud, origin: `https://127.0.0.1:${cloud.port}` };
}

/** An HTTPS request with the hub's certificate pinned. */
function pinned(
  port: number,
  der: Buffer,
  o: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      {
        host: "127.0.0.1",
        port,
        method: o.method ?? "GET",
        path: o.path,
        headers: o.headers ?? {},
        ca: [pemOf(der)],
        checkServerIdentity: (_h: string, c: PeerCertificate) =>
          fingerprintOf(c.raw) === fingerprintOf(der) ? undefined : new Error("not pinned"),
        agent: false,
      },
      (res) => {
        let body = "";
        res.on("data", (d) => {
          body += d;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

const BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

/** A renewal's aud on the hub lanHub() starts (5.11: its network, never an address). */
const NETWORK_AUD = "lan:IiIiIiIiIiIiIiIiIiIiIg";

/** An access token for `device` from the hub (renewal, its certificate pinned). */
async function tokenOf(
  h: { cloud: { port: number }; hub: { der: Buffer }; origin: string },
  device: FakeDevice,
): Promise<string> {
  const endpoint = `${h.origin}/oauth/token`;
  const reply = await pinned(h.cloud.port, h.hub.der, {
    method: "POST",
    path: "/oauth/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      dpop: await device.proof({ htm: "POST", htu: endpoint }),
    },
    body: new URLSearchParams({
      grant_type: BEARER,
      assertion: await device.assertion({ aud: NETWORK_AUD }),
    }).toString(),
  });
  return JSON.parse(reply.body)["access_token"] as string;
}

describe("the LAN hub's process", () => {
  // Fails if a hub.json naming an address that is not one machine's (0.0.0.0: every interface)
  // is listened on: refused when read, before anything listens, and nothing is left held.
  it("hub.json's address 0.0.0.0 or ::: refused, nothing held", async (t) => {
    for (const address of ["0.0.0.0", "::", "010.0.0.1"]) {
      const dir = hubDir(t);
      const hub = initHub(dir, {
        networkId: "IiIiIiIiIiIiIiIiIiIiIg",
        port: 0,
        listen: LOOPBACK_ONLY,
      });
      writeHubFile(dir, { ...hub.file, listen: { ...LOOPBACK_ONLY, address, explicit: true } });
      await assert.rejects(startLanHub(dir, { log: () => {} }), /listen\.address/, address);
      assert.equal(existsSync(join(dir, "cloud.pid")), false, "the lock is released");
    }
  });

  // Fails if a failure after the databases are open leaves the lock or the databases held: a
  // second start in the same directory must then succeed.
  it("a failure while it is put together: nothing held", async (t) => {
    const dir = hubDir(t);
    initHub(dir, { networkId: "IiIiIiIiIiIiIiIiIiIiIg", port: 0, listen: LOOPBACK_ONLY });
    startHooks.afterStores = () => {
      throw new Error("failed midway");
    };
    try {
      await assert.rejects(startLanHub(dir, { log: () => {} }), /failed midway/);
    } finally {
      startHooks.afterStores = () => {};
    }
    assert.equal(existsSync(join(dir, "cloud.pid")), false, "the lock is released");
    const again = await startLanHub(dir, { log: () => {} });
    await again.close();
  });

  // Fails if close() waits for connected devices to go (it ends them first, as the public
  // deployment does), or does not release the lock.
  it("close() with a device connected: returns, releases the lock", async (t) => {
    const device = await FakeDevice.create();
    const h = await lanHub(t, device);
    const token = await tokenOf(h, device);
    const url = `wss://127.0.0.1:${h.cloud.port}/v1/device`;
    const ws = new WebSocket(url, {
      headers: {
        authorization: `DPoP ${token}`,
        dpop: await device.proof({ htu: url, accessToken: token }),
      },
      ca: [pemOf(h.hub.der)],
      // The pinned certificate names no host: TLS's chain check is what is relied on here.
      checkServerIdentity: () => undefined,
    } as unknown as ConstructorParameters<typeof WebSocket>[2]);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    const closed = await Promise.race([
      h.cloud.close().then(() => "closed"),
      new Promise((r) => setTimeout(() => r("still waiting"), 5000)),
    ]);
    assert.equal(closed, "closed");
    assert.equal(existsSync(join(h.dir, "cloud.pid")), false);
    ws.terminate();
  });

  // Fails if the health check answers a nonce (the pid and the holder's MAC) on the other address
  // (the LAN's, here ::1 standing in for it), or gives anything but {ok} without one, or does not
  // answer it on 127.0.0.1 (the lock's judging needs it), or with a MAC not under the recorded
  // key; or the status endpoint is on the LAN address, or not on 127.0.0.1 to the holder's
  // request.
  it("the health check answers a nonce on 127.0.0.1 only", async (t) => {
    const dir = hubDir(t);
    const listen = { ...LOOPBACK_ONLY, address: "::1", explicit: true };
    const hub = initHub(dir, { networkId: "IiIiIiIiIiIiIiIiIiIiIg", port: 0, listen });
    let running: Awaited<ReturnType<typeof startLanHub>>;
    try {
      running = await startLanHub(dir, { log: () => {} });
    } catch (err) {
      if (/EADDRNOTAVAIL|EAFNOSUPPORT/.test(String(err))) return t.skip("no ::1 here");
      throw err;
    }
    t.after(() => running.close());
    const ask = (host: string, path = "/healthz") =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const req = httpsRequest(
          {
            host,
            port: running.port,
            path,
            ca: [pemOf(hub.der)],
            checkServerIdentity: () => undefined,
            agent: false,
          },
          (res) => {
            let body = "";
            res.on("data", (d) => {
              body += d;
            });
            res.on("end", () => resolve(JSON.parse(body)));
          },
        );
        req.on("error", reject);
        req.end();
      });
    const key = JSON.parse(readFileSync(join(dir, "cloud.addr"), "utf8")).key as string;
    const nonce = "N".repeat(43);
    assert.deepEqual(await ask("127.0.0.1", `/healthz?nonce=${nonce}`), {
      ok: true,
      pid: process.pid,
      mac: holderMac(key, nonce, process.pid),
    });
    assert.deepEqual(await ask("127.0.0.1"), { ok: true });
    assert.deepEqual(await ask("127.0.0.1", "/healthz?nonce=short"), { ok: true });
    assert.deepEqual(await ask("::1", `/healthz?nonce=${nonce}`), { ok: true });
    // The process's status: not on the LAN address at all; on 127.0.0.1 to the holder's request.
    const statusOn = (host: string) =>
      new Promise<number>((resolve, reject) => {
        const req = httpsRequest(
          {
            host,
            port: running.port,
            path: "/v1/hub/status",
            headers: { authorization: holderAuthorization(key, "GET", "/v1/hub/status") },
            ca: [pemOf(hub.der)],
            checkServerIdentity: () => undefined,
            agent: false,
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.end();
      });
    assert.equal(await statusOn("127.0.0.1"), 200);
    assert.equal(await statusOn("::1"), 404);
    // Bound to exactly these two, never to every interface (0.0.0.0, ::).
    assert.deepEqual(running.bound(), [`127.0.0.1:${running.port}`, `[::1]:${running.port}`]);
  });

  // Fails if a LAN chain count that is not a whole number (written by hand, say) is taken as
  // nothing to run rather than refused.
  it("a LAN chain count that is not a number: refused", (t) => {
    const dir = hubDir(t);
    const s = openLanStores(dir);
    s.control.prepare("UPDATE meta SET value = 'abc' WHERE key = ?").run(LAN_CHAIN.key);
    s.relay.close();
    s.control.close();
    assert.throws(() => openLanStores(dir), /not a count of steps/);
  });

  // Fails if the hub does not answer over TLS with its own certificate on 127.0.0.1, answers
  // plain HTTP, or serves the public deployment's pages (login, device authorization).
  it("TLS with its certificate; no pages", async (t) => {
    const device = await FakeDevice.create();
    const h = await lanHub(t, device);
    const health = await pinned(h.cloud.port, h.hub.der, { path: "/healthz" });
    assert.equal(health.status, 200);
    for (const path of ["/", "/login", "/device", "/oauth/device_authorization", "/passkeys"]) {
      const r = await pinned(h.cloud.port, h.hub.der, {
        path,
        method: path.startsWith("/oauth") ? "POST" : "GET",
      });
      assert.equal(r.status, 404, path);
    }
    const plain = await new Promise<string>((resolve) => {
      const req = httpRequest({ host: "127.0.0.1", port: h.cloud.port, path: "/healthz" }, () =>
        resolve("answered"),
      );
      req.on("error", (e) => resolve((e as NodeJS.ErrnoException).code ?? "error"));
      req.end();
    });
    assert.notEqual(plain, "answered", "no plain HTTP");
  });

  // Fails if the administrator's device recorded at the first start cannot get a token from the
  // hub (renewal, DPoP), a device not recorded can, or a proof naming an address the hub does
  // not listen on is taken.
  it("the recorded device gets a token; others do not", async (t) => {
    const device = await FakeDevice.create();
    const h = await lanHub(t, device);
    const endpoint = `${h.origin}/oauth/token`;
    const ask = async (d: FakeDevice, htu = endpoint, aud = NETWORK_AUD) =>
      pinned(h.cloud.port, h.hub.der, {
        method: "POST",
        path: "/oauth/token",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          dpop: await d.proof({ htm: "POST", htu }),
        },
        body: new URLSearchParams({
          grant_type: BEARER,
          assertion: await d.assertion({ aud }),
        }).toString(),
      });
    const ok = await ask(device);
    assert.equal(ok.status, 200, ok.body);
    assert.equal(typeof JSON.parse(ok.body)["access_token"], "string");
    const stranger = await FakeDevice.create();
    assert.equal((await ask(stranger)).status >= 400, true);
    // A device of an account that is not the hub's (from a public deployment's provider).
    const outsider = await FakeDevice.create();
    const db = h.cloud.control;
    db.prepare("INSERT INTO users (id, created) VALUES ('u-out', '2026-12-12T00:00:00Z')").run();
    db.prepare(
      "INSERT INTO user_ids (user_id, stable, name) VALUES ('u-out', 'corp:s', 's')",
    ).run();
    db.prepare(
      "INSERT INTO devices (id, user, name, created) VALUES (?, 'u-out', 'x', '2026-12-12T00:00:00Z')",
    ).run(outsider.id);
    assert.equal((await ask(outsider)).status >= 400, true, "not a LAN account");
    const elsewhere = `https://192.0.2.1:${h.cloud.port}/oauth/token`;
    assert.equal((await ask(device, elsewhere, elsewhere)).status, 400);
  });

  // Fails if the device connection (5.10, wss) does not open over TLS with the hub's pinned
  // certificate for the recorded device and its token, or opens with the certificate unpinned.
  it("the device connection over wss, pinned", async (t) => {
    const device = await FakeDevice.create();
    const h = await lanHub(t, device);
    const endpoint = `${h.origin}/oauth/token`;
    const tokenReply = await pinned(h.cloud.port, h.hub.der, {
      method: "POST",
      path: "/oauth/token",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        dpop: await device.proof({ htm: "POST", htu: endpoint }),
      },
      body: new URLSearchParams({
        grant_type: BEARER,
        assertion: await device.assertion({ aud: NETWORK_AUD }),
      }).toString(),
    });
    const token = JSON.parse(tokenReply.body)["access_token"] as string;
    const url = `wss://127.0.0.1:${h.cloud.port}/v1/device`;
    const headers = async () => ({
      authorization: `DPoP ${token}`,
      dpop: await device.proof({ htu: url, accessToken: token }),
    });
    /** Opens the connection; "open", or the error's code. */
    const open = (options: Record<string, unknown>) =>
      new Promise<string>((resolve) => {
        // checkServerIdentity returns an Error as TLS takes it (ws's types say boolean).
        const ws = new WebSocket(
          url,
          options as unknown as ConstructorParameters<typeof WebSocket>[2],
        );
        ws.once("open", () => {
          ws.close();
          resolve("open");
        });
        ws.once("error", (e) => resolve((e as NodeJS.ErrnoException).code ?? e.message));
      });
    const opened = await open({
      headers: await headers(),
      ca: [pemOf(h.hub.der)],
      checkServerIdentity: (_h: string, c: PeerCertificate) =>
        fingerprintOf(c.raw) === h.hub.file.certificate.fingerprint
          ? undefined
          : new Error("not pinned"),
    });
    assert.equal(opened, "open");
    const unpinned = await open({ headers: await headers() });
    assert.equal(unpinned, "DEPTH_ZERO_SELF_SIGNED_CERT");
  });

  // Fails if a LAN hub's device authentication takes only one of its addresses for a proof's
  // htu, or one it does not listen on; or takes a renewal whose aud is not its network's
  // `lan:<network_id>` (5.11): an address (two hubs may have the same one, so an assertion for
  // one would pass at the other), or another network's.
  it("proofs: every address it listens on; renewals: its network only", async (t) => {
    const device = await FakeDevice.create();
    const h = await lanHub(t, device);
    const db = h.cloud.control;
    const both = [`https://10.1.2.3:7443`, `https://127.0.0.1:7443`];
    const auth = new DeviceAuth({
      origin: both[1] as string,
      origins: () => both,
      audience: "lan:net-A",
      db,
      admission: lanAdmission(db),
    });
    const renew = async (htu: string, aud: string) =>
      auth.renewal(
        new URLSearchParams({ grant_type: BEARER, assertion: await device.assertion({ aud }) }),
        [await device.proof({ htm: "POST", htu })],
      );
    for (const origin of both) {
      const r = await renew(`${origin}/oauth/token`, "lan:net-A");
      assert.equal(r.status, 200, `${origin}: ${JSON.stringify(r.body)}`);
    }
    const elsewhere = await renew("https://10.9.9.9:7443/oauth/token", "lan:net-A");
    assert.equal(elsewhere.status, 400, "a proof for an address it does not listen on");
    for (const aud of [`${both[0]}/oauth/token`, `${both[1]}/oauth/token`, "lan:net-B"]) {
      const r = await renew(`${both[1]}/oauth/token`, aud);
      assert.equal(r.status, 400, aud);
      assert.match(JSON.stringify(r.body), /aud/, aud);
    }
  });
});
