import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../../src/cli/command.ts";
import { hubRemoveHooks } from "../../src/cli/commands/hub-remove.ts";
import { hubMachineChecks } from "../../src/cli/doctor-lan.ts";
import { renewHub } from "../../src/cli/hub-renew.ts";
import { main } from "../../src/cli/main.ts";
import { type CloudFile, readCloudFile, writeCloudFile } from "../../src/cloud/cloud-file.ts";
import { DEVICE_KEY_FILE, deviceKey } from "../../src/device-key.ts";
import { HOME_ENV, prepareHome } from "../../src/home.ts";
import { type AcceptStage, writeAcceptRecord } from "../../src/hub/lan/accept-record.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import {
  enableHub,
  hubDir,
  hubStatus,
  lockPid,
  runningHub,
  spawnHub,
  stopHub,
} from "../../src/hub/lan/control.ts";
import { readHandedOver } from "../../src/hub/lan/handed-over.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { hubStanding } from "../../src/local/hub-standing.ts";
import { processAlive } from "../../src/local/lock.ts";
import { runLocalProcess } from "../../src/local/process.ts";
import { assertNotRoot, SANDBOX_CONFIG, until, writeFileSync } from "../helpers.ts";
import { TEST_COMMANDS } from "../test-commands.ts";
import { confirmJwk } from "./confirm-jwk.ts";

assertNotRoot();

// A hub left from before in this data directory (5.11): not run by mistake, and put aside by hub
// remove. Hubs on loopback; nothing here connects to one.

const NET = `${"N".repeat(21)}A`;
const OTHER_NET = `${"M".repeat(21)}A`;
const DAY = 24 * 3600_000;

/** A data directory with a hub, this computer its administrator's device, registered as `cloud`. */
function hubHome(t: TestContext, cloud?: Partial<CloudFile> | "none") {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-left-")));
  chmodSync(top, 0o700);
  const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
  const dir = hubDir(home);
  // The local process a command starts here runs no adapter (helpers.ts).
  writeFileSync(join(home, "config.json"), JSON.stringify(SANDBOX_CONFIG), { mode: 0o600 });
  // The processes first, told by their locks in it; then the directory.
  t.after(async () => {
    const local = existsSync(join(home, "local.pid"))
      ? Number.parseInt(readFileSync(join(home, "local.pid"), "utf8"), 10)
      : null;
    // Not this process, which runs one of its own in a test here.
    const pids = [lockPid(dir), local].filter((p) => p !== null && p !== process.pid) as number[];
    for (const pid of pids) if (processAlive(pid)) process.kill(pid, "SIGKILL");
    await until(() => !pids.some(processAlive), 10_000);
    rmSync(top, { recursive: true, force: true });
  });
  prepareHome(dir, undefined, { socket: false });
  const listen = { address: null, explicit: false, interface: null, network: null, gateway: null };
  const hub = initHub(dir, { networkId: NET, port: 0, listen });
  const me = deviceKey(home).thumbprint;
  const s = openLanStores(dir);
  initNetwork(s.control, {
    admin: "joseph",
    device: { id: me, name: "box", confirmKey: confirmJwk() },
  });
  s.relay.close();
  s.control.close();
  enableHub(dir);
  if (cloud !== "none") {
    writeCloudFile(home, {
      origin: "https://192.168.1.9:7443",
      device_id: me,
      device_name: "box",
      mode: "lan",
      certificate: hub.der.toString("base64url"),
      fingerprint: hub.file.certificate.fingerprint,
      network_id: NET,
      epoch: 1,
      ...cloud,
    });
  }
  return { home, dir };
}

const sql = (dir: string, text: string, ...args: (string | number)[]) => {
  const db = new DatabaseSync(join(dir, "control.db"));
  try {
    db.prepare(text).run(...args);
  } finally {
    db.close();
  }
};
/** Another device of the same person, last connected `ago` ms before now. */
const another = (dir: string, ago: number) =>
  sql(
    dir,
    "INSERT INTO devices (id, user, name, created, last_seen) SELECT ?, user, 'desk', created, ? FROM devices LIMIT 1",
    "e".repeat(43),
    Date.now() - ago,
  );
/** Handed over to that device: `moving`, or `moved` until `exp`. */
function handedOver(dir: string, state: "moving" | "moved") {
  another(dir, DAY);
  const now = Math.floor(Date.now() / 1000);
  const content = Buffer.from(JSON.stringify({ epoch: 2, at: now })).toString("base64url");
  sql(
    dir,
    `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at,
       started_at, moved_content, exp, address)
     SELECT 'p-1', id, user, ?, ?, ?, ?, ?, '192.168.1.9:7443' FROM devices WHERE name = 'desk'`,
    state,
    now,
    now,
    content,
    now + 3600,
  );
}

async function cli(t: TestContext, home: string, argv: string[], typed?: (string | null)[]) {
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  let text = "";
  for (const s of [stdout, stderr]) {
    s.on("data", (d: Buffer) => {
      text += d.toString();
    });
  }
  const { interactive, ask, yes } = hubRemoveHooks;
  t.after(() => Object.assign(hubRemoveHooks, { interactive, ask, yes }));
  hubRemoveHooks.interactive = () => typed !== undefined;
  hubRemoveHooks.ask = async (_ctx, q) => {
    text += q;
    return typed?.shift() ?? null;
  };
  hubRemoveHooks.yes = async (_ctx, q) => {
    text += q;
    return typed?.shift() === "y";
  };
  const io = {
    env: { [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
    stdin: Readable.from([]),
    stdout,
    stderr,
    inHostSession: async () => false,
  };
  const code = await main(argv, io, TEST_COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, text };
}

const ELSEWHERE = { network_id: OTHER_NET };

describe("a hub left from before is not run (5.11)", () => {
  // Fails if a hub of another network, or an earlier epoch of this one, is to be run; or one this
  // device belongs to, one handed over that points the way, or one with no registration here is not.
  it("which is to be run", (t) => {
    const of = (cloud: Partial<CloudFile> | "none", change?: (dir: string) => void) => {
      const h = hubHome(t, cloud);
      change?.(h.dir);
      const s = hubStanding(h.home);
      return s.state === "left" ? s.why : s.state === "ours" ? s.member : s.state;
    };
    assert.equal(of({}), true);
    assert.equal(of({ epoch: 2 }), "epoch");
    assert.equal(of(ELSEWHERE), "network");
    assert.equal(
      of({ epoch: 2 }, (d) => handedOver(d, "moved")),
      false,
    );
    const locked = hubHome(t, { epoch: 2 });
    handedOver(locked.dir, "moved");
    const db = new DatabaseSync(join(locked.dir, "control.db"));
    db.exec("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE");
    assert.deepEqual(hubStanding(locked.home), { state: "ours", member: null }, "not known");
    db.close();
    assert.equal(of("none"), true);
    const reset = (d: string) => rmSync(join(d, "..", DEVICE_KEY_FILE));
    assert.equal(of("none", reset), false, "its key replaced since");
    const revoked = (d: string) => sql(d, "UPDATE devices SET revoked_at = created");
    assert.equal(of("none", revoked), false);
    const h = hubHome(t);
    rmSync(join(h.home, DEVICE_KEY_FILE));
    writeCloudFile(h.home, {
      origin: "https://cloud.example.test",
      device_id: "d".repeat(43),
      device_name: "box",
    });
    assert.equal(hubStanding(h.home).state, "left", "in the public cloud");
    assert.equal(existsSync(join(h.home, DEVICE_KEY_FILE)), false, "no key made by looking");
  });

  // Fails if anything starts it: hub start, the local process's start, batolin start; or if hub
  // start and doctor do not say which it is and where this device belongs.
  it("not by hub start, nor along, nor by start; said why", async (t) => {
    const h = hubHome(t, ELSEWHERE);
    const r = await cli(t, h.home, ["hub", "start"]);
    assert.equal(r.code, EXIT.error);
    assert.match(r.text, new RegExp(`another network \\(${NET}\\).*1 device .*192\\.168\\.1\\.9`));
    assert.match(r.text, /batolin hub remove/);
    assert.deepEqual(await renewHub(h.home), { state: "none" });
    const codes = (await hubMachineChecks("en", h.home, [])).map((c) => [c.level, c.code]);
    assert.deepEqual(codes, [["warning", "hub_left"]]);
    const local = await runLocalProcess(h.home);
    t.after(() => local?.stop());
    const log = () => readFileSync(join(h.home, "local.log"), "utf8");
    await until(() => /hub: (enabled|started)/.test(log()), 20_000);
    assert.match(log(), /hub: enabled but not started: .*another network/);
    assert.equal(await runningHub(h.dir), null);
    // Running all the same, started by an older batolin say: said too.
    assert.ok((await spawnHub(h.home)).ok);
    const on = (await hubMachineChecks("en", h.home, [])).filter((c) => c.code === "hub_left");
    assert.match(on[0]?.message ?? "", /is running: .*hub stop, then batolin hub remove/);
  });

  // Fails if this device's registration is written for a hub that does not know it, or is not for
  // one that does; or if the hub does not run for the others.
  for (const known of [true, false]) {
    it(`no registration here, ${known ? "known" : "not known"} to it: it runs`, async (t) => {
      const h = hubHome(t, "none");
      // As after device reset-key: another key than the one registered there.
      if (!known) rmSync(join(h.home, DEVICE_KEY_FILE));
      const r = await cli(t, h.home, ["hub", "start"]);
      assert.equal(r.code, EXIT.ok, r.text);
      assert.notEqual(await runningHub(h.dir), null);
      assert.equal(readCloudFile(h.home).kind, known ? "present" : "absent");
      assert.equal(/device join --lan 127\.0\.0\.1:\d+/.test(r.text), !known);
    });
  }

  // Fails if a device of another hub sets up its own, or is not told how to have that one moved
  // here instead.
  it("a device of another hub, none here: how to move that one", async (t) => {
    const h = hubHome(t);
    rmSync(h.dir, { recursive: true });
    const r = await cli(t, h.home, ["hub", "start", "--admin", "ann", "--same-user"]);
    assert.equal(r.code, EXIT.error);
    assert.match(r.text, /192\.168\.1\.9.*\n.*hub handover[^\n]*hub accept[^\n]*\n.*reset-key/);
    assert.equal(existsSync(join(h.dir, "hub.json")), false);
  });
});

describe("hub remove (5.11)", () => {
  const aside = (home: string) => readdirSync(home).filter((f) => f.startsWith("hub.removed-"));

  // Fails if one that runs, or a hand-over under way from or to here, is touched.
  it("refused: running, being handed over, being taken over", async (t) => {
    const run = hubHome(t, ELSEWHERE);
    const r = await spawnHub(run.home);
    assert.ok(r.ok);
    const moving = hubHome(t, ELSEWHERE);
    handedOver(moving.dir, "moving");
    const stages: AcceptStage[] = ["initialized", "transferred", "committing", "committed"];
    const taking = stages.map((stage) => {
      const h = hubHome(t, ELSEWHERE);
      writeAcceptRecord(h.dir, {
        v: 1,
        proposal_id: "p-2",
        stage,
        address: "127.0.0.1",
        fingerprint: "f",
        port: 1,
        old_certificate: "c",
        old_epoch: 1,
      });
      return h;
    });
    for (const [h, why] of [
      [run, /the hub is running.*\n.*hub stop first/],
      [moving, /handed over to "desk".*\n.*hub accept/],
      ...taking.map((x) => [x, /taken over here.*\n.*hub accept/] as const),
    ] as const) {
      const got = await cli(t, h.home, ["hub", "remove", "--yes"], ["y", "y"]);
      assert.equal(got.code, EXIT.error, got.text);
      assert.match(got.text, why);
      assert.ok(existsSync(join(h.dir, "key.pem")));
      assert.deepEqual(aside(h.home), []);
    }
  });

  // Fails if one nobody uses goes without a word from the person, is deleted instead of put
  // aside, or is still taken for a hub.
  it("not used: asked, or --yes; put aside whole", async (t) => {
    const h = hubHome(t, ELSEWHERE);
    another(h.dir, DAY);
    hubRemoveHooks.now = () => Date.now() + 8 * DAY;
    t.after(() => {
      hubRemoveHooks.now = Date.now;
    });
    const mute = await cli(t, h.home, ["hub", "remove"]);
    assert.equal(mute.code, EXIT.usage, mute.text);
    const no = await cli(t, h.home, ["hub", "remove"], [""]);
    assert.match(
      no.text,
      /no hub any more\. .*2 computers registered.*\nNothing is deleted: .*nothing changed/s,
    );
    assert.ok(existsSync(join(h.dir, "key.pem")));
    const yes = await cli(t, h.home, ["hub", "remove", "--yes"]);
    assert.equal(yes.code, EXIT.ok, yes.text);
    const [name] = aside(h.home);
    assert.ok(name !== undefined && yes.text.includes(name), yes.text);
    const at = join(h.home, name);
    assert.deepEqual(
      readdirSync(at).filter((f) => /^(key\.pem|control\.db|cloud\.pid)$/.test(f)),
      ["control.db", "key.pem"],
    );
    assert.equal(statSync(at).mode & 0o777, 0o700);
    assert.equal(await hubStatus(h.dir), null);
    assert.equal(hubStanding(h.home).state, "none");
  });

  // Fails if one still used goes by --yes, or by anything but its network's id typed.
  for (const [what, cloud, ago] of [
    ["this device's own", {}, null],
    ["others were here lately", ELSEWHERE, DAY],
    ["others connected long ago, and it ran since", ELSEWHERE, 9 * DAY],
  ] as const) {
    it(`used, ${what}: its network's id typed`, async (t) => {
      const h = hubHome(t, cloud);
      if (ago !== null) another(h.dir, ago);
      const mute = await cli(t, h.home, ["hub", "remove", "--yes"]);
      assert.equal(mute.code, EXIT.error);
      assert.match(mute.text, /hub handover/);
      for (const wrong of ["y", "", "NNNN", null]) {
        const no = await cli(t, h.home, ["hub", "remove", "--yes"], [wrong]);
        assert.match(no.text, /nothing changed/);
        assert.deepEqual(aside(h.home), []);
      }
      const yes = await cli(t, h.home, ["hub", "remove"], [NET.slice(0, 8)]);
      assert.equal(yes.code, EXIT.ok, yes.text);
      assert.equal(aside(h.home).length, 1);
    });
  }

  // Fails if one handed over is not stopped, keeps its key or state, leaves a copy, or leaves no
  // word of where it went.
  it("handed over: stopped and deleted, its record left", async (t) => {
    const h = hubHome(t, { epoch: 2 });
    handedOver(h.dir, "moved");
    const r = await spawnHub(h.home);
    assert.ok(r.ok, r.ok ? "" : r.reason);
    const no = await cli(t, h.home, ["hub", "remove"], ["n"]);
    assert.match(no.text, /handed over to "desk".*join again/);
    assert.equal(processAlive(r.pid), true);
    const yes = await cli(t, h.home, ["hub", "remove"], ["y"]);
    assert.equal(yes.code, EXIT.ok, yes.text);
    assert.equal(processAlive(r.pid), false);
    for (const f of ["key.pem", "control.db", "relay.db", "hub.json"]) {
      assert.equal(existsSync(join(h.dir, f)), false, f);
    }
    assert.equal(readHandedOver(h.dir)?.to.device_name, "desk");
    assert.deepEqual(aside(h.home), []);
    assert.equal((await stopHub(h.dir)).state, "not_running");
  });
});
