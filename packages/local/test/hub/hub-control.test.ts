// The LAN hub's process from the command line (5.11 "中枢进程"): started detached (hub/main.ts),
// asked for its status, stopped. Real processes, each in a data directory of its own under the
// system's temporary directory; never the default data directory. A test that leaves a process
// running kills it after.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { EXIT } from "../../src/cli/command.ts";
import { COMMANDS, main } from "../../src/cli/main.ts";
import { HOME_ENV, prepareHome } from "../../src/home.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import { pemOf } from "../../src/hub/lan/certificate.ts";
import {
  ENABLED_FILE,
  enableHub,
  hubDir,
  hubStatus,
  runningHub,
  spawnHub,
  stopHub,
} from "../../src/hub/lan/control.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { processAlive } from "../../src/local/lock.ts";
import { FakeDevice } from "./fake-device.ts";

const NETWORK = "AAAAAAAAAAAAAAAAAAAAAA";
const BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";

/** A data directory with an initialized hub (as hub start leaves it), `device` its admin's. */
function hubHome(t: TestContext, device?: FakeDevice) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-hubhome-")));
  chmodSync(top, 0o700);
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
  const dir = hubDir(home);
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
    device: { id: device?.id ?? "d".repeat(43), name: "box" },
  });
  s.relay.close();
  s.control.close();
  enableHub(dir);
  return { home, dir, hub };
}

/** Starts the hub's process for `home`; killed after the test if it is still there. */
async function spawned(t: TestContext, home: string): Promise<number> {
  const r = await spawnHub(home);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  t.after(() => {
    if (processAlive(r.pid)) process.kill(r.pid, "SIGKILL");
  });
  return r.pid;
}

async function cli(argv: string[], home: string, session = false) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const io = {
    env: { [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
    stdin: Readable.from([]),
    stdout,
    stderr,
    inHostSession: async () => session,
  };
  const code = await main(argv, io, COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("the hub's process", () => {
  // Fails if the process does not start detached and answer, its status does not show what
  // hub.json, the database and the process say, or hub stop does not end it, remove the enabled
  // mark, and end each device connection with `shutdown` (5.11).
  it("started, its status, stopped", async (t) => {
    const device = await FakeDevice.create();
    const h = hubHome(t, device);
    const pid = await spawned(t, h.home);
    assert.equal(await runningHub(h.dir), pid);
    const before = await hubStatus(h.dir);
    assert.ok(before !== null);
    assert.equal(before.running, true);
    assert.equal(before.pid, pid);
    assert.equal(before.enabled, true);
    assert.deepEqual(before.listen, [`127.0.0.1:${before.port}`]);
    assert.notEqual(before.port, 0, "the port the system picked");
    assert.equal(before.fingerprint, h.hub.file.certificate.fingerprint);
    assert.equal(before.network_id, NETWORK);
    assert.equal(before.epoch, 1);
    assert.equal(before.admin, "lan:julian");
    assert.equal(before.online_devices, 0);
    // A device connected: counted, then told `shutdown` when the hub stops.
    const origin = `https://127.0.0.1:${before.port}`;
    const token = await tokenOf(origin, h.hub.der, device);
    const url = `wss://127.0.0.1:${before.port}/v1/device`;
    const ws = new WebSocket(url, {
      headers: {
        authorization: `DPoP ${token}`,
        dpop: await device.proof({ htu: url, accessToken: token }),
      },
      ca: [pemOf(h.hub.der)],
      checkServerIdentity: () => undefined,
    } as unknown as ConstructorParameters<typeof WebSocket>[2]);
    const frames: Record<string, unknown>[] = [];
    ws.on("message", (d) => frames.push(JSON.parse(String(d))));
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(
      JSON.stringify({ id: "1", op: "hello", v: 1, device: { version: "0.1.0" }, queue: null }),
    );
    const end = Date.now() + 5000;
    let counted = 0;
    while (Date.now() < end && counted !== 1) {
      counted = (await hubStatus(h.dir))?.online_devices ?? -1;
      if (counted !== 1) await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(counted, 1, `${JSON.stringify(frames)}`);
    const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
    const stopped = await stopHub(h.dir);
    assert.deepEqual(stopped, { state: "stopped", pid });
    await closed;
    assert.ok(
      frames.some((f) => (f["error"] as { code?: string } | undefined)?.code === "shutdown"),
      JSON.stringify(frames),
    );
    assert.equal(processAlive(pid), false);
    assert.equal(existsSync(join(h.dir, ENABLED_FILE)), false, "the enabled mark is removed");
    const after = await hubStatus(h.dir);
    assert.equal(after?.running, false);
    assert.equal(after?.online_devices, null);
    assert.equal(after?.admin, "lan:julian");
    // Stopping again: not running, exit 0, the mark still gone.
    assert.deepEqual(await stopHub(h.dir), { state: "not_running" });
  });

  // Fails if a process that cannot start (no hub.json here) is taken for started, or its reason
  // does not reach the command that started it.
  it("a refusal to start comes back with its reason", async (t) => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-hubhome-")));
    chmodSync(top, 0o700);
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
    const r = await spawnHub(home);
    assert.equal(r.ok, false);
    assert.match(r.ok ? "" : r.reason, /no hub/);
    assert.equal(await hubStatus(hubDir(home)), null);
  });

  // Fails if the status endpoint answers without the recorded token, or with another one.
  it("its status endpoint: the recorded token only", async (t) => {
    const h = hubHome(t);
    await spawned(t, h.home);
    const s = await hubStatus(h.dir);
    assert.ok(s !== null);
    const { request } = await import("node:https");
    const ask = (authorization?: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port: s.port,
            path: "/v1/hub/status",
            headers: authorization === undefined ? {} : { authorization },
            ca: [pemOf(h.hub.der)],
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
    assert.equal(await ask(), 401);
    assert.equal(await ask(`Bearer ${"0".repeat(32)}`), 401);
    await stopHub(h.dir);
  });
});

describe("hub stop and hub status on the command line", () => {
  // Fails if a session may stop the hub or read its status (only an operator, 5.11), or an
  // operator's status is not the hub's.
  it("an operator only", async (t) => {
    const h = hubHome(t);
    const pid = await spawned(t, h.home);
    for (const argv of [
      ["hub", "stop"],
      ["hub", "status"],
    ]) {
      const r = await cli(argv, h.home, true);
      assert.equal(r.code, EXIT.error, argv.join(" "));
      assert.match(r.stderr, /for an operator/);
    }
    assert.equal(processAlive(pid), true, "a session's stop did nothing");
    assert.equal(existsSync(join(h.dir, ENABLED_FILE)), true);
    const status = await cli(["--json", "hub", "status"], h.home);
    assert.equal(status.code, EXIT.ok, status.stderr);
    assert.equal(JSON.parse(status.stdout).pid, pid);
    const stop = await cli(["hub", "stop"], h.home);
    assert.equal(stop.code, EXIT.ok, stop.stderr);
    assert.match(stop.stdout, new RegExp(`stopped the hub \\(pid ${pid}\\)`));
  });
});

/** An access token for `device` by renewal, the hub's certificate pinned. */
async function tokenOf(origin: string, der: Buffer, device: FakeDevice): Promise<string> {
  const { request } = await import("node:https");
  const endpoint = `${origin}/oauth/token`;
  const body = new URLSearchParams({
    grant_type: BEARER,
    assertion: await device.assertion({ aud: `lan:${NETWORK}` }),
  }).toString();
  const dpop = await device.proof({ htm: "POST", htu: endpoint });
  const url = new URL(endpoint);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: url.hostname,
        port: url.port,
        method: "POST",
        path: url.pathname,
        headers: { "content-type": "application/x-www-form-urlencoded", dpop },
        ca: [pemOf(der)],
        checkServerIdentity: () => undefined,
        agent: false,
      },
      (res) => {
        let text = "";
        res.on("data", (d) => {
          text += d;
        });
        res.on("end", () => resolve(JSON.parse(text)["access_token"] as string));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
