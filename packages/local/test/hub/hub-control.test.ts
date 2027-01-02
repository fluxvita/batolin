// The LAN hub's process from the command line (5.11 "中枢进程"): started detached (hub/main.ts),
// asked for its status, stopped. Real processes, each in a data directory of its own under the
// system's temporary directory; never the default data directory. A test that leaves a process
// running kills it after.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { EXIT } from "../../src/cli/command.ts";
import { joinCommand } from "../../src/cli/commands/hub.ts";
import { COMMANDS, main } from "../../src/cli/main.ts";
import { writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { createConfirmKey } from "../../src/confirm-key.ts";
import { deviceKey } from "../../src/device-key.ts";
import { DISABLED_FILE, HOME_ENV, prepareHome } from "../../src/home.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import { makeCertificate, pemOf } from "../../src/hub/lan/certificate.ts";
import { currentConfirmKey } from "../../src/hub/lan/confirm-keys.ts";
import {
  disableHub,
  ENABLED_FILE,
  enableHub,
  hubDir,
  hubStatus,
  runningHub,
  spawnHub,
  stopHub,
} from "../../src/hub/lan/control.ts";
import { initHub, readHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { startHubAlong } from "../../src/hub/lan/start-along.ts";
import {
  holderAnswers,
  holderAuthorization,
  holderConfirmed,
  holderMac,
} from "../../src/hub/process.ts";
import { processAlive } from "../../src/local/lock.ts";
import { runLocalProcess } from "../../src/local/process.ts";
import { LAN_PIN, localPids, SANDBOX_CONFIG } from "../helpers.ts";
import { confirmJwk } from "./confirm-jwk.ts";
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
    admin: "joseph",
    device: { id: device?.id ?? "d".repeat(43), name: "box", confirmKey: confirmJwk() },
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

async function cli(
  argv: string[],
  home: string,
  session = false,
  stdinText?: string,
  /** At a terminal of a person's that is Chinese. */
  chinese = false,
) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const io = {
    env: {
      ...{ [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
      ...(chinese ? { BATOLIN_LANG: "zh", NO_COLOR: "1" } : {}),
    },
    stdin: Object.assign(
      Readable.from(stdinText === undefined ? [] : [stdinText]),
      chinese && stdinText !== undefined ? { isTTY: true } : {},
    ),
    stdout,
    stderr,
    inHostSession: async () => session,
  };
  if (chinese) for (const s of [stdout, stderr]) Object.assign(s, { isTTY: true });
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
    assert.equal(before.admin, "lan:joseph");
    assert.equal(before.online_devices, 0);
    // Its log: written by the process once started (its stderr is read no more).
    assert.equal(before.log, join(h.dir, "hub.log"));
    assert.match(readFileSync(before.log, "utf8"), /listening on https:\/\/127\.0\.0\.1:/);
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
    assert.match(readFileSync(before.log, "utf8"), /stopping/);
    const after = await hubStatus(h.dir);
    assert.equal(after?.running, false);
    assert.equal(after?.online_devices, null);
    assert.equal(after?.admin, "lan:joseph");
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

  // Fails if the status endpoint answers a request not authorized under the recorded key: none,
  // a bearer token, another key, a ts too old or too far ahead, a nonce used again, the MAC of
  // another path or method, or not in the form exactly; or refuses the holder's own.
  it("its status endpoint: the holder's request only", async (t) => {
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
    const key = JSON.parse(readFileSync(join(h.dir, "cloud.addr"), "utf8")).key as string;
    const path = "/v1/hub/status";
    assert.equal(await ask(holderAuthorization(key, "GET", path)), 200);
    const once = holderAuthorization(key, "GET", path);
    assert.equal(await ask(once), 200);
    assert.equal(await ask(once), 401, "a nonce used again");
    const refused = [
      undefined,
      `Bearer ${key}`,
      holderAuthorization("x".repeat(43), "GET", path),
      holderAuthorization(key, "GET", path, Date.now() - 60_000),
      holderAuthorization(key, "GET", path, Date.now() + 60_000),
      holderAuthorization(key, "GET", "/v1/hub/other"),
      holderAuthorization(key, "POST", path),
      holderAuthorization(key, "GET", path).replace(", ", ","),
      holderAuthorization(key, "GET", path).replace(/ts=\d+/, (m) => `ts=0${m.slice(3)}`),
    ];
    for (const authorization of refused) {
      assert.equal(await ask(authorization), 401, String(authorization));
    }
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

/** The local process hub start started for `home` stopped, if any. */
async function stopLocal(home: string): Promise<void> {
  for (const pid of localPids(home)) {
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 100 && processAlive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    if (processAlive(pid)) process.kill(pid, "SIGKILL");
  }
}

/**
 * A data directory of its own, with only the tests' config.json (as before the first hub start).
 * After the test, the local process and whatever hub it runs are stopped first, then the
 * directory removed (in one hook: the hooks run in the order registered, and a hub whose
 * directory is gone cannot be found).
 */
function emptyHome(t: TestContext): string {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-hubhome-")));
  chmodSync(top, 0o700);
  const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
  writeFileSync(join(home, "config.json"), `${JSON.stringify(SANDBOX_CONFIG)}\n`, { mode: 0o600 });
  t.after(async () => {
    await stopLocal(home);
    const pid = await runningHub(hubDir(home));
    if (pid !== null) {
      await stopHub(hubDir(home));
      if (processAlive(pid)) process.kill(pid, "SIGKILL");
    }
    rmSync(top, { recursive: true, force: true });
  });
  return home;
}

/** A passphrase file only the owner can read (4.2), in `home`'s parent. */
function passphraseFile(home: string, text = "correct horse battery staple\n"): string {
  const path = join(home, "..", "passphrase.txt");
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}

describe("hub start, status and stop at a Chinese terminal (0054)", () => {
  const HAN = /\p{Script=Han}/u;
  const at = (home: string, argv: string[], typed?: string) => cli(argv, home, false, typed, true);
  /** Each line of what it said, but for those of a command alone. */
  const lines = (text: string) => text.split("\n").filter((l) => l.trim() !== "");

  // Fails if part of what one of them says is English there, or a value is left out of it.
  it("the first start, again, its status, stopped", async (t) => {
    const home = emptyHome(t);
    const first = await at(home, [
      ...["hub", "start", "--listen", "127.0.0.1:0", "--admin", "alice", "--same-user"],
      ...["--passphrase-file", passphraseFile(home)],
    ]);
    assert.equal(first.code, EXIT.ok, first.stderr);
    const s = await hubStatus(hubDir(home));
    assert.match(
      first.stdout,
      new RegExp(`^中枢启动了（pid ${s?.pid}），监听 127\\.0\\.0\\.1:${s?.port}\n`),
    );
    assert.match(first.stdout, /\n只监听 127\.0\.0\.1：别的电脑加入不了/);
    const again = await at(home, ["hub", "start"]);
    assert.match(again.stdout, /^中枢已经在运行（pid \d+）\n/);
    const status = await at(home, ["hub", "status"]);
    assert.match(status.stdout, /^正在运行（pid \d+），版本 /);
    assert.match(status.stdout, /\n管理员：lan:alice\n/);
    const other = await at(home, ["hub", "start", "--listen", "127.0.0.1:0"]);
    assert.match(
      other.stderr,
      /^batolin: 中枢正在运行（pid \d+）。先 batolin hub stop.*\n错误码：not_allowed$/m,
    );
    const stopped = await at(home, ["hub", "stop"]);
    assert.match(stopped.stdout, /^中枢已停下（pid \d+）\n$/);
    const off = await at(home, ["hub", "stop"]);
    assert.match(off.stdout, /^中枢没有在运行；/);
    for (const r of [first, again, status, other, stopped, off]) {
      for (const l of lines(r.stdout + r.stderr)) assert.match(l, HAN, l);
    }
    const json = await at(home, ["hub", "status", "--json"]);
    assert.doesNotMatch(json.stdout + json.stderr, HAN);
    await stopLocal(home);
  });

  // Fails if what sessions could do to the hub without the person is not said before they are
  // asked, or anything but a yes goes on; or the refusals are English there.
  it("what is asked first, and refused", async (t) => {
    const home = emptyHome(t);
    for (const typed of ["\n", "n\n", "是\n"]) {
      const asked = await at(
        home,
        ["hub", "start", "--listen", "127.0.0.1:0", "--admin", "alice"],
        typed,
      );
      assert.equal(asked.code, EXIT.ok, asked.stderr);
      assert.match(
        asked.stderr,
        /^这个系统用户名下的会话，不用你确认就能直接改中枢的数据：批准电脑、改规则。/,
      );
      assert.match(asked.stderr, /要继续吗？ \[y\/N\] /);
      assert.match(asked.stderr, /batolin: 什么都没有变\n$/);
      assert.equal(await hubStatus(hubDir(home)), null, JSON.stringify(typed));
    }
    const said = async (...argv: string[]) => (await at(home, ["hub", ...argv])).stderr;
    assert.match(
      await said("start", "x"),
      /^batolin: 用法不对：多了一个参数：x\n用法：batolin hub start /,
    );
    assert.match(await said("start"), /仍要继续，加上 --same-user。\n/);
    assert.match(
      await said("start", "--same-user", "--listen", "0.0.0.0"),
      /不是这台电脑上能监听的地址/,
    );
    assert.match(
      await said("start", "--same-user", "--listen", "127.0.0.1:0", "--admin", "Al ice"),
      /用法不对："Al ice" 不能当账号名：/,
    );
    assert.match(
      (await at(home, ["hub", "status"])).stdout,
      /^这台电脑上没有中枢，要建一个：batolin hub start\n$/,
    );
    // The mistake most often made there: a passphrase too short, or too long. Nothing is made.
    const start = ["start", "--same-user", "--listen", "127.0.0.1:0", "--admin", "alice"];
    for (const [text, want] of [
      ["short\n", "口令至少 12 个字符"],
      [`${"x".repeat(1025)}\n`, "口令最多 1024 个字符"],
    ] as const) {
      const wrong = await said(...start, "--passphrase-file", passphraseFile(home, text));
      assert.ok(wrong.startsWith(`batolin: 用法不对：${want}\n用法：`), wrong);
      assert.equal(await hubStatus(hubDir(home)), null, "no hub made");
    }
  });

  // Fails if hub accept asks in English what it shares with hub start (whether to go on with a hub
  // that sessions can change, which address), or what is its own (0054, 4).
  it("hub accept: Chinese throughout", async (t) => {
    const home = emptyHome(t);
    writeCloudFile(home, {
      origin: "https://127.0.0.1:7443",
      device_id: deviceKey(home).thumbprint,
      device_name: "box",
      ...LAN_PIN,
    });
    const asked = await at(home, ["hub", "accept", "--listen", "127.0.0.1:7443"], "n\n");
    assert.match(asked.stderr, /^这个系统用户名下的会话，不用你确认就能直接改中枢的数据：/);
    assert.match(asked.stderr, /要继续吗？ \[y\/N\] /);
    const other = await at(home, ["hub", "accept", "--same-user", "--listen", "0.0.0.0"]);
    assert.match(other.stderr, /不是这台电脑上能监听的地址/);
    const ids = await at(home, ["hub", "accept", "one", "two"]);
    assert.match(ids.stderr, /用法不对：最多写一个提案编号/);
    const to = await at(home, ["hub", "handover"]);
    assert.match(to.stderr, /用法不对：写明移交给哪台电脑：/);
  });
});

describe("hub start", () => {
  // Fails if the local process is not started when it is not running (the next command, device
  // approve, would find this computer offline), by the first start, or with the hub running
  // already; if hub start returns before it is connected; or if one that cannot be started
  // (disabled) is not said, or fails the start of a hub that runs.
  it("this computer's local process: started, and connected when it returns", async (t) => {
    const home = emptyHome(t);
    const first = await cli(
      [
        ...["hub", "start", "--listen", "127.0.0.1:0", "--admin", "joseph", "--same-user"],
        ...["--passphrase-file", passphraseFile(home)],
      ],
      home,
    );
    assert.equal(first.code, EXIT.ok, first.stderr);
    // Nor is the key it has just registered warned of, now or by the next command.
    assert.equal(first.stderr, "");
    assert.equal(localPids(home).length, 1, "started");
    assert.equal((await hubStatus(hubDir(home)))?.online_devices, 1, "connected already");
    await stopLocal(home);
    assert.equal(localPids(home).length, 0);
    const again = await cli(["hub", "start"], home);
    assert.match(again.stdout, /running already/);
    assert.equal(again.stderr, "");
    const logged = await cli(["log", "--json"], home);
    assert.equal(logged.stderr, "");
    assert.match(logged.stdout, /confirm_key\.added/, "in the run log all the same");
    assert.equal((await hubStatus(hubDir(home)))?.online_devices, 1, "the hub running already");
    await stopLocal(home);
    writeFileSync(join(home, DISABLED_FILE), "");
    const off = await cli(["hub", "start"], home);
    assert.equal(off.code, EXIT.ok);
    assert.match(off.stderr, /not connected to its hub: batolin is disabled/);
    assert.equal(localPids(home).length, 0, "disabled: never started");
  });

  // Fails if the first start does not make the hub (hub.json, its certificate, network_id of 22
  // characters, epoch 1), its administrator, this device's confirm key, the enabled mark, start
  // the process, and write cloud.json pinning the hub's certificate at 127.0.0.1 and the port
  // listened on; or a second start does anything but say it runs; or a start after a stop does
  // not start it again as it was.
  it("the first start sets it up; later starts only start it", async (t) => {
    const home = emptyHome(t);
    const argv = [
      "--json",
      "hub",
      "start",
      "--listen",
      "127.0.0.1:0",
      "--admin",
      "joseph",
      "--same-user",
      "--passphrase-file",
      passphraseFile(home),
    ];
    // A hub handed over from here before, retired (5.11): a new network removes its record.
    mkdirSync(hubDir(home), { recursive: true, mode: 0o700 });
    writeFileSync(join(hubDir(home), "handed-over.json"), "{}\n", { mode: 0o600 });
    const first = await cli(argv, home);
    assert.equal(first.code, EXIT.ok, first.stderr);
    assert.equal(existsSync(join(hubDir(home), "handed-over.json")), false, "the old record gone");
    const out = JSON.parse(first.stdout);
    assert.equal(out.state, "started");
    assert.equal(out.join_command, null, "127.0.0.1 only: nothing to join");
    const dir = hubDir(home);
    const s = await hubStatus(dir);
    assert.ok(s !== null);
    assert.equal(s.running, true);
    assert.equal(s.admin, "lan:joseph");
    assert.equal(s.epoch, 1);
    assert.match(s.network_id, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(s.enabled, true);
    assert.ok(existsSync(join(home, "confirm-key.json")), "this device's confirm key");
    // Registered with the hub: the key the device made, for this device.
    const made = JSON.parse(readFileSync(join(home, "confirm-key.json"), "utf8")).public_jwk;
    const stores = openLanStores(dir);
    try {
      const me = JSON.parse(readFileSync(join(home, "cloud.json"), "utf8")).device_id as string;
      assert.deepEqual(currentConfirmKey(stores.control, me)?.jwk, made);
    } finally {
      stores.relay.close();
      stores.control.close();
    }
    const cloud = JSON.parse(readFileSync(join(home, "cloud.json"), "utf8"));
    assert.equal(cloud.mode, "lan");
    assert.equal(cloud.origin, `https://127.0.0.1:${s.port}`);
    assert.equal(cloud.fingerprint, s.fingerprint);
    assert.equal(cloud.network_id, s.network_id);
    const again = await cli(["--json", "hub", "start"], home);
    assert.equal(again.code, EXIT.ok, again.stderr);
    assert.deepEqual(JSON.parse(again.stdout), {
      state: "running",
      pid: s.pid,
      allow_idle_sleep: false,
    });
    await stopHub(dir);
    const restarted = await cli(["--json", "hub", "start"], home);
    assert.equal(restarted.code, EXIT.ok, restarted.stderr);
    const after = await hubStatus(dir);
    assert.ok(after?.running);
    assert.equal(after.network_id, s.network_id, "the same network, not a new one");
    assert.equal(after.fingerprint, s.fingerprint);
    // Port 0 was picked once and kept (5.11): the same port after the restart, in hub.json too.
    assert.equal(after.port, s.port);
    assert.equal(readHub(dir)?.file.port, s.port);
    // Options of the first start, given again: a usage error, never ignored silently (--listen
    // moves a stopped hub: relisten.test.ts).
    for (const extra of [["--admin", "other"]]) {
      const r = await cli(["hub", "start", ...extra], home);
      assert.equal(r.code, EXIT.usage, extra.join(" "));
      assert.match(r.stderr, /set up already/);
    }
    assert.equal((await hubStatus(dir))?.admin, "lan:joseph");
  });

  // Fails if "no" to going on starts a hub that was never set up (it said the hub did not start:
  // no hub here), fails, or leaves anything made.
  it("declined: nothing set up, nothing started", async (t) => {
    const home = emptyHome(t);
    const tty = { isTTY: true };
    const said: string[] = [];
    const out = () => {
      const s = Object.assign(new PassThrough(), tty);
      s.on("data", (d: Buffer) => said.push(d.toString()));
      return s;
    };
    const argv = ["hub", "start", "--listen", "127.0.0.1:0", "--admin", "joseph"];
    const io = {
      env: { [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
      stdin: Object.assign(Readable.from(["n\n"]), tty),
      stdout: out(),
      stderr: out(),
      inHostSession: async () => false,
    };
    const code = await main(argv, io, COMMANDS);
    await new Promise((r) => setImmediate(r));
    assert.equal(code, EXIT.ok, said.join(""));
    assert.match(said.join(""), /Go on\? \[y\/N\] .*nothing changed/s);
    assert.doesNotMatch(said.join(""), /did not start|no hub/);
    assert.equal(existsSync(join(hubDir(home), "hub.json")), false);
  });

  // Fails if a first start goes ahead without what it needs off a terminal (--admin, the
  // passphrase file), with an account name or a --listen address that is not one, on a device
  // joined elsewhere, or for a session; each leaving nothing made.
  it("refusals leave nothing made", async (t) => {
    const home = emptyHome(t);
    const file = passphraseFile(home);
    const base = ["hub", "start", "--listen", "127.0.0.1:0", "--same-user"];
    const cases: [string[], number, RegExp, boolean?][] = [
      [[...base, "--passphrase-file", file], EXIT.usage, /--admin/],
      [[...base, "--admin", "joseph"], EXIT.usage, /--passphrase-file/],
      [
        [...base, "--admin", "Joseph", "--passphrase-file", file],
        EXIT.usage,
        /not an account name/,
      ],
      [
        [
          "hub",
          "start",
          "--listen",
          "0.0.0.0",
          "--admin",
          "joseph",
          "--same-user",
          "--passphrase-file",
          file,
        ],
        EXIT.usage,
        /not an address/,
      ],
      [
        [...base, "--admin", "joseph", "--passphrase-file", file],
        EXIT.error,
        /for an operator/,
        true,
      ],
    ];
    for (const [argv, code, why, session] of cases) {
      const r = await cli(argv, home, session === true);
      assert.equal(r.code, code, `${argv.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, why, argv.join(" "));
      assert.equal(existsSync(join(hubDir(home), "hub.json")), false, argv.join(" "));
      assert.equal(existsSync(join(home, "confirm-key.json")), false, argv.join(" "));
    }
    // A confirm key there already (this device joined a LAN hub before): refused as such, before
    // anything is asked or made.
    createConfirmKey(home, "another passphrase, long enough");
    const keyed = await cli([...base, "--admin", "joseph", "--passphrase-file", file], home);
    assert.equal(keyed.code, EXIT.error, keyed.stderr);
    assert.match(keyed.stderr, /has a confirm key already.*reset-key/);
    assert.equal(existsSync(join(hubDir(home), "hub.json")), false);
    rmSync(join(home, "confirm-key.json"));
    // Without --same-user, off a terminal, and no local process to say whether a host account is
    // attached: taken as attached, so a usage error naming --same-user; nothing made.
    const sameUser = await cli(
      ["hub", "start", "--listen", "127.0.0.1:0", "--admin", "joseph", "--passphrase-file", file],
      home,
    );
    assert.equal(sameUser.code, EXIT.usage, sameUser.stderr);
    assert.match(sameUser.stderr, /--same-user/);
    assert.equal(existsSync(join(hubDir(home), "hub.json")), false);
    assert.equal(existsSync(join(home, "confirm-key.json")), false);
    // Failing once the confirm key is made (the hub's database cannot be opened: a directory in
    // its place): the key, registered nowhere, and hub.json are removed again.
    mkdirSync(join(hubDir(home), "control.db"), { recursive: true });
    const broken = await cli([...base, "--admin", "joseph", "--passphrase-file", file], home);
    assert.notEqual(broken.code, EXIT.ok);
    assert.equal(existsSync(join(hubDir(home), "hub.json")), false);
    assert.equal(existsSync(join(home, "confirm-key.json")), false, "the unregistered key is gone");
    rmSync(join(hubDir(home), "control.db"), { recursive: true });
    // Failing after the database's transaction committed (the enabled mark cannot be written: a
    // directory in its place): the hub's directory as before, so the next first start works
    // rather than finding a network already initialized with no hub.json.
    mkdirSync(join(hubDir(home), "enabled"));
    const late = await cli([...base, "--admin", "joseph", "--passphrase-file", file], home);
    assert.notEqual(late.code, EXIT.ok);
    for (const f of ["hub.json", "cert.pem", "key.pem", "control.db", "relay.db"]) {
      assert.equal(existsSync(join(hubDir(home), f)), false, f);
    }
    assert.equal(existsSync(join(home, "confirm-key.json")), false);
    rmSync(join(hubDir(home), "enabled"), { recursive: true });
    const retried = await cli([...base, "--admin", "joseph", "--passphrase-file", file], home);
    assert.equal(retried.code, EXIT.ok, retried.stderr);
    await stopHub(hubDir(home));
    // Back to before the first start, for the case that follows.
    rmSync(hubDir(home), { recursive: true });
    rmSync(join(home, "confirm-key.json"));
    rmSync(join(home, "cloud.json"));
    // Joined elsewhere (one cloud per device, 5.10).
    writeFileSync(
      join(home, "cloud.json"),
      JSON.stringify({
        version: 1,
        origin: "https://batolin.example.com",
        device_id: "A".repeat(43),
        device_name: "laptop",
      }),
      { mode: 0o600 },
    );
    const joined = await cli([...base, "--admin", "joseph", "--passphrase-file", file], home);
    assert.equal(joined.code, EXIT.error);
    assert.match(
      joined.stderr,
      /belongs to the cloud at https:\/\/batolin\.example\.com.*\n.*reset-key/,
    );
    assert.equal(existsSync(join(hubDir(home), "hub.json")), false);
  });
});

/** The environment of process `pid`, as `NAME=value` strings (Linux /proc, macOS ps -E). */
function environOf(pid: number): string {
  if (process.platform === "linux") {
    return readFileSync(`/proc/${pid}/environ`, "utf8").replaceAll("\0", "\n");
  }
  return execFileSync("ps", ["-E", "-ww", "-p", String(pid), "-o", "command="], {
    encoding: "utf8",
  });
}

describe("what is started, and what is stopped", () => {
  // Fails if the hub's process keeps the calling session's variables (4.14: it is no part of
  // that session) or batolin's integration variables.
  it("the hub's process: without the session's variables", async (t) => {
    const h = hubHome(t);
    const r = await spawnHub(h.home, {
      ...process.env,
      CLAUDE_CODE_SESSION_ID: "a-session-of-the-caller",
      BATOLIN_CREDENTIAL: "a-credential-of-the-caller",
    });
    assert.ok(r.ok, r.ok ? "" : r.reason);
    t.after(() => {
      if (processAlive(r.pid)) process.kill(r.pid, "SIGKILL");
    });
    const env = environOf(r.pid);
    assert.match(env, /BATOLIN_HOME=/, "read the environment at all");
    assert.doesNotMatch(env, /a-session-of-the-caller/);
    assert.doesNotMatch(env, /a-credential-of-the-caller/);
    await stopHub(h.dir);
  });

  // Fails if hub stop sends its signal to a process it has not confirmed as the hub: a lock file
  // naming another process, and at the recorded address something that does not answer, answers
  // garbage, or answers exactly as the hub would (that pid, its MAC) but over TLS with another
  // certificate than the hub's.
  it("hub stop never signals a process not confirmed as the hub", async (t) => {
    const h = hubHome(t);
    const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], {
      stdio: "ignore",
    });
    t.after(() => {
      if (victim.pid !== undefined && processAlive(victim.pid)) victim.kill("SIGKILL");
    });
    const pid = victim.pid as number;
    const key = "k".repeat(43);
    const impostor = makeCertificate("impostor");
    const servers = {
      silent: createNetServer(() => {}),
      garbage: createNetServer((s) => s.end("HTTP/1.1 200 OK\r\n\r\nnot json")),
      impostor: createHttpsServer({ cert: pemOf(impostor.der), key: impostor.keyPem }, (q, r) => {
        // Even with the right MAC (as if it had the key): another certificate than the hub's.
        const nonce = new URL(q.url ?? "/", "https://x").searchParams.get("nonce") ?? "";
        r.setHeader("content-type", "application/json");
        r.end(JSON.stringify({ ok: true, pid, mac: holderMac(key, nonce, pid) }));
      }),
    };
    for (const [kind, server] of Object.entries(servers)) {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      t.after(() => server.close());
      const port = (server.address() as AddressInfo).port;
      writeFileSync(join(h.dir, "cloud.pid"), `${pid}\n`, { mode: 0o600 });
      writeFileSync(
        join(h.dir, "cloud.addr"),
        JSON.stringify({ pid, host: "127.0.0.1", port, key, tls: true }),
        { mode: 0o600 },
      );
      assert.deepEqual(await stopHub(h.dir, 500), { state: "not_running" }, kind);
      assert.equal(processAlive(pid), true, `${kind}: the other process was not signalled`);
    }
  });
});

describe("the join command hub start prints", () => {
  // Fails if it is not `device join --lan` (5.11, #169: never guessed from a certificate), shows
  // the port 7443 or leaves out another, or is given when only 127.0.0.1 is listened on.
  it("--lan, the LAN address, the port unless 7443", () => {
    assert.equal(
      joinCommand(["127.0.0.1:7443", "192.168.1.20:7443"], 7443),
      "batolin device join --lan 192.168.1.20",
    );
    assert.equal(
      joinCommand(["127.0.0.1:8443", "192.168.1.20:8443"], 8443),
      "batolin device join --lan 192.168.1.20:8443",
    );
    assert.equal(
      joinCommand(["127.0.0.1:7443", "[fd00::1]:7443"], 7443),
      "batolin device join --lan [fd00::1]",
    );
    assert.equal(joinCommand(["127.0.0.1:7443"], 7443), null);
  });

  // Fails if a started hub listening beside 127.0.0.1 (here ::1, standing in for a LAN address)
  // does not print its join command with the address and port it listens on.
  it("printed by a real start", async (t) => {
    const home = emptyHome(t);
    const r = await cli(
      [
        "--json",
        "hub",
        "start",
        "--listen",
        "[::1]:0",
        "--admin",
        "joseph",
        "--same-user",
        "--passphrase-file",
        passphraseFile(home),
      ],
      home,
    );
    if (r.code !== EXIT.ok && /EADDRNOTAVAIL|EAFNOSUPPORT/.test(r.stderr)) return t.skip("no ::1");
    assert.equal(r.code, EXIT.ok, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.join_command, `batolin device join --lan [::1]:${out.port}`);
  });
});

describe("a relayed answer", () => {
  // Fails if a machine whose hub was handed over and retired (5.11) says only that there is no
  // hub, not to whom and when it went and that it is a member now (handed-over.json), in words or
  // under --json.
  it("a hub handed over from here and retired: said from its record", async (t) => {
    const home = emptyHome(t);
    mkdirSync(hubDir(home), { recursive: true, mode: 0o700 });
    const record = {
      network_id: "N".repeat(22),
      epoch: 2,
      to: { device_name: "tablet", address: "192.168.1.30:7443", fingerprint: "F" },
      at: 1_800_000_000,
      exp: 1_800_604_800,
    };
    writeFileSync(join(hubDir(home), "handed-over.json"), JSON.stringify(record), { mode: 0o600 });
    const text = await cli(["hub", "status"], home);
    assert.equal(text.code, EXIT.ok, text.stderr);
    assert.match(text.stdout, /handed over to device "tablet" at 192\.168\.1\.30:7443/);
    assert.match(text.stdout, /this device is now a member of that hub/);
    const json = await cli(["--json", "hub", "status"], home);
    assert.deepEqual(JSON.parse(json.stdout), { initialized: false, handed_over: record });
  });

  // Fails if an answer relayed from the running hub (something at the recorded port, with the
  // hub's certificate, passing the nonce on to the hub and its answer back) is taken for anything
  // but what it is: the hub, by its own pid, running; or is still taken once the hub is gone.
  // Why such a relay is no impersonation: only the process with the key can answer a fresh nonce,
  // the key is in no request and no answer, and the MAC covers that process's own pid; a relay
  // can only hand back the truth, "this pid is the holder and it runs" (process.ts).
  it("tells the truth while the hub runs, nothing once it is gone", async (t) => {
    const h = hubHome(t);
    const pid = await spawned(t, h.home);
    const real = JSON.parse(readFileSync(join(h.dir, "cloud.addr"), "utf8"));
    const keyPem = readFileSync(join(h.dir, "key.pem"), "utf8");
    const { request } = await import("node:https");
    const relay = createHttpsServer({ cert: pemOf(h.hub.der), key: keyPem }, (q, r) => {
      const up = request(
        {
          host: "127.0.0.1",
          port: real.port,
          path: q.url,
          ca: [pemOf(h.hub.der)],
          checkServerIdentity: () => undefined,
          agent: false,
        },
        (res) => {
          r.writeHead(res.statusCode ?? 502, res.headers);
          res.pipe(r);
        },
      );
      up.on("error", () => {
        r.writeHead(502);
        r.end();
      });
      up.end();
    });
    await new Promise<void>((r) => relay.listen(0, "127.0.0.1", () => r()));
    t.after(() => relay.close());
    const relayPort = (relay.address() as AddressInfo).port;
    writeFileSync(join(h.dir, "cloud.addr"), JSON.stringify({ ...real, port: relayPort }), {
      mode: 0o600,
    });
    assert.equal(await runningHub(h.dir), pid, "the hub, by its own pid");
    // A relay that also names another process (a victim) in the lock, the address and the
    // answer's pid: the MAC covers the hub's own pid, so no signal goes to the victim.
    const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], {
      stdio: "ignore",
    });
    t.after(() => {
      if (victim.pid !== undefined && processAlive(victim.pid)) victim.kill("SIGKILL");
    });
    const lying = createHttpsServer({ cert: pemOf(h.hub.der), key: keyPem }, (q, r) => {
      const up = request(
        {
          host: "127.0.0.1",
          port: real.port,
          path: q.url,
          ca: [pemOf(h.hub.der)],
          checkServerIdentity: () => undefined,
          agent: false,
        },
        (res) => {
          let body = "";
          res.on("data", (d) => {
            body += d;
          });
          res.on("end", () => {
            r.setHeader("content-type", "application/json");
            r.end(JSON.stringify({ ...JSON.parse(body), pid: victim.pid }));
          });
        },
      );
      up.end();
    });
    await new Promise<void>((r) => lying.listen(0, "127.0.0.1", () => r()));
    t.after(() => lying.close());
    const lyingPort = (lying.address() as AddressInfo).port;
    writeFileSync(join(h.dir, "cloud.pid"), `${victim.pid}\n`, { mode: 0o600 });
    writeFileSync(
      join(h.dir, "cloud.addr"),
      JSON.stringify({ ...real, pid: victim.pid, port: lyingPort }),
      { mode: 0o600 },
    );
    assert.deepEqual(await stopHub(h.dir, 500), { state: "not_running" });
    assert.equal(processAlive(victim.pid as number), true, "the victim was not signalled");
    // Back to the relay for the hub's own pid.
    writeFileSync(join(h.dir, "cloud.pid"), `${pid}\n`, { mode: 0o600 });
    writeFileSync(join(h.dir, "cloud.addr"), JSON.stringify({ ...real, port: relayPort }), {
      mode: 0o600,
    });
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 100 && processAlive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(await runningHub(h.dir), null, "nothing answers a fresh nonce any more");
  });
});

describe("an earlier batolin's recorded address", () => {
  // Fails if an address recorded by an earlier batolin (a token, no key) is taken as confirmed:
  // only judging the lock may still go by it (until 0.3.0), never a signal or "running".
  it("judges the lock only, never confirms", async (t) => {
    const h = hubHome(t);
    const victim = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], {
      stdio: "ignore",
    });
    t.after(() => {
      if (victim.pid !== undefined && processAlive(victim.pid)) victim.kill("SIGKILL");
    });
    const pid = victim.pid as number;
    const older = createHttpServer((_q, r) => {
      r.setHeader("content-type", "application/json");
      r.end(JSON.stringify({ ok: true, pid, token: "recorded" }));
    });
    await new Promise<void>((r) => older.listen(0, "127.0.0.1", () => r()));
    t.after(() => older.close());
    const port = (older.address() as AddressInfo).port;
    writeFileSync(join(h.dir, "cloud.pid"), `${pid}\n`, { mode: 0o600 });
    writeFileSync(
      join(h.dir, "cloud.addr"),
      JSON.stringify({ pid, host: "127.0.0.1", port, token: "recorded" }),
      { mode: 0o600 },
    );
    assert.equal(await holderAnswers(h.dir, pid), true, "the lock: still told apart");
    assert.equal(await holderConfirmed(h.dir, pid, null), false, "never confirmed");
    assert.deepEqual(await stopHub(h.dir, 500), { state: "not_running" });
    assert.equal(processAlive(pid), true);
  });
});

describe("idle sleep, as hub start says", () => {
  // Fails if hub start does not record --allow-idle-sleep in hub.json as that start says (the
  // latest holds: given, then not given), or the hub started does not follow it (no request when
  // allowed; a request, or why not, otherwise), or hub status does not show which.
  it("recorded by each start, followed by the hub, shown", async (t) => {
    const home = emptyHome(t);
    const first = await cli(
      [
        "--json",
        "hub",
        "start",
        "--listen",
        "127.0.0.1:0",
        "--admin",
        "joseph",
        "--same-user",
        "--allow-idle-sleep",
        "--passphrase-file",
        passphraseFile(home),
      ],
      home,
    );
    assert.equal(first.code, EXIT.ok, first.stderr);
    const dir = hubDir(home);
    assert.equal(readHub(dir)?.file.allow_idle_sleep, true);
    assert.deepEqual((await hubStatus(dir))?.idle_sleep, { state: "allowed" });
    const text = await cli(["hub", "status"], home);
    assert.match(text.stdout, /idle sleep: allowed \(--allow-idle-sleep\)/);
    // Started again without it (not running): the latest start's holds, the request made.
    await stopHub(dir);
    const again = await cli(["hub", "start"], home);
    assert.equal(again.code, EXIT.ok, again.stderr);
    assert.equal(readHub(dir)?.file.allow_idle_sleep, false);
    const live = (await hubStatus(dir))?.idle_sleep;
    if (process.platform === "darwin") assert.deepEqual(live, { state: "requested" });
    else assert.notDeepEqual(live, { state: "allowed" }, "requested, or why not");
    assert.match(readFileSync(join(dir, "hub.log"), "utf8"), /idle sleep: (held off|not)/);
    // Running: recorded for its next start, and said so.
    const running = await cli(["hub", "start", "--allow-idle-sleep"], home);
    assert.equal(running.code, EXIT.ok, running.stderr);
    assert.match(running.stdout, /allowed from its next start/);
    assert.equal(readHub(dir)?.file.allow_idle_sleep, true);
  });

  // Fails if a hub.json from before the field (none) is not read as the request made, or one
  // with something else than a boolean there is read at all.
  it("hub.json: absent is false; not a boolean is refused", (t) => {
    const h = hubHome(t);
    const file = readHub(h.dir)?.file;
    assert.ok(file !== undefined);
    assert.equal("allow_idle_sleep" in file, false);
    writeFileSync(join(h.dir, "hub.json"), JSON.stringify({ ...file, allow_idle_sleep: "yes" }), {
      mode: 0o600,
    });
    assert.throws(() => readHub(h.dir), /not a hub file/);
  });
});

describe("the hub started along with the local process (5.11)", () => {
  // Fails if an enabled hub not running is not started along, is started again while it runs,
  // or is started with the disabled mark or without the enabled mark.
  it("enabled, not running: started; running: not again; disabled or not enabled: never", async (t) => {
    const { home, dir } = hubHome(t);
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    const never: typeof spawnHub = async () => {
      throw new Error("not to be started");
    };
    writeFileSync(join(home, DISABLED_FILE), "");
    assert.equal(await startHubAlong(home, { log, spawn: never }), "disabled");
    rmSync(join(home, DISABLED_FILE));
    disableHub(dir);
    assert.equal(await startHubAlong(home, { log, spawn: never }), "not_enabled");
    enableHub(dir);
    assert.equal(await startHubAlong(home, { log }), "started");
    const pid = await runningHub(dir);
    assert.ok(pid !== null, lines.join("\n"));
    t.after(() => {
      if (processAlive(pid)) process.kill(pid, "SIGKILL");
    });
    assert.equal(await startHubAlong(home, { log, spawn: never }), "running");
    assert.equal(await runningHub(dir), pid, "the same hub");
  });

  // Fails if starting the local process (runLocalProcess, what a command or hook starts) does
  // not start an enabled hub that is not running, as after the machine started again.
  it("the local process started: the hub is back", async (t) => {
    const { home, dir } = hubHome(t);
    writeFileSync(join(home, "config.json"), `${JSON.stringify(SANDBOX_CONFIG)}\n`, {
      mode: 0o600,
    });
    assert.equal(await runningHub(dir), null);
    const local = await runLocalProcess(home);
    assert.ok(local !== null);
    t.after(() => local.stop());
    let pid: number | null = null;
    for (let i = 0; i < 200 && pid === null; i++) {
      pid = await runningHub(dir);
      if (pid === null) await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(pid !== null, "the hub started along");
    t.after(() => {
      if (pid !== null && processAlive(pid)) process.kill(pid, "SIGKILL");
    });
  });
});
