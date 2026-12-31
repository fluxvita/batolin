import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT } from "../../src/cli/command.ts";
import { renewHub } from "../../src/cli/hub-renew.ts";
import { main } from "../../src/cli/main.ts";
import { HANDOVER_FILE, writeAcceptRecord } from "../../src/hub/lan/accept-record.ts";
import { hubPutAside } from "../../src/hub/lan/backup.ts";
import {
  type HubStatus,
  hubDir,
  hubEnabled,
  hubStatus,
  killHubProcess,
  spawnHub,
  stopHubProcess,
} from "../../src/hub/lan/control.ts";
import { type Hub, readHub } from "../../src/hub/lan/hub-data.ts";
import { readKeptMoved } from "../../src/hub/lan/kept-moved.ts";
import { installRestored, restoreHub } from "../../src/hub/lan/restore.ts";
import { lookForOthers } from "../../src/hub/lan/superseded.ts";
import { LOCK_FILE } from "../../src/hub/process.ts";
import { processAlive } from "../../src/local/lock.ts";
import { VERSION } from "../../src/version.ts";
import { assertNotRoot, writeFileSync } from "../helpers.ts";
import { TEST_COMMANDS } from "../test-commands.ts";
import { type Computer, computer, freePort, joinTo, until } from "./lan-network.ts";

assertNotRoot();

// A hub that runs another version than the command line (4.13 start, 5.11 hub status): an older
// one restarted as it was, any other left. Real hub processes on loopback; the older ones are the
// same hub made to say another version (other-version.mjs).

const OTHER = fileURLToPath(new URL("./other-version.mjs", import.meta.url));

/** `c`'s hub started, then run as `version` ("unsaid": it does not say). */
async function hubOf(t: TestContext, version: string): Promise<{ c: Computer; port: number }> {
  const c = await computer(t, "box");
  const port = await freePort();
  const listen = ["--listen", `127.0.0.1:${port}`, "--admin", "joseph", "--same-user"];
  const r = await c.cli(["hub", "start", ...listen, "--passphrase-file", c.passFile]);
  assert.equal(r.code, EXIT.ok, r.stderr);
  await runAs(c, version);
  await c.request("device.connect");
  assert.ok(await c.connected(30_000), c.cloudState());
  return { c, port };
}

async function runAs(c: Computer, version: string): Promise<void> {
  assert.equal((await stopHubProcess(hubDir(c.home))).state, "stopped");
  const env = { ...process.env, NODE_OPTIONS: `--import ${OTHER}`, BL_TEST_VERSION: version };
  const s = await spawnHub(c.home, env);
  assert.ok(s.ok, JSON.stringify(s));
  await c.noteHub();
}

/** `c`'s hub, stopped, run as 0.0.9; `stop`: how it does not end (other-version.mjs). */
async function runOld(c: Computer, stop?: "never" | "stuck" | "fades"): Promise<void> {
  const more = stop === undefined ? {} : { BL_TEST_STOP: stop };
  const e = { NODE_OPTIONS: `--import ${OTHER}`, BL_TEST_VERSION: "0.0.9", ...more };
  const r = await spawnHub(c.home, { ...process.env, ...e });
  assert.ok(r.ok, JSON.stringify(r));
  await c.noteHub();
}

/** renewHub, the hub it leaves running noted, to be stopped whatever becomes of the test. */
async function renew(c: Computer, e: NodeJS.ProcessEnv, waitMs?: number) {
  const r = await renewHub(c.home, e, waitMs);
  await c.noteHub();
  return r;
}

const PATH = "/usr/bin:/bin";
const env = { PATH };
const status = async (c: Computer) => (await hubStatus(hubDir(c.home))) as HubStatus;
/** What stays as it was over a restart. */
const same = (s: HubStatus) => [s.port, s.fingerprint, s.network_id, s.epoch, s.enabled];

/** batolin start --yes on `c`, with a home directory of its own; what it said. */
async function start(
  t: TestContext,
  c: Computer,
  session = false,
  more: NodeJS.ProcessEnv = {},
  /** At a terminal instead, given up (Ctrl-C) at its first question, about an account. */
  givesUp = false,
) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-hubver-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const [stdout, stderr] = [new PassThrough(), new PassThrough()];
  const terminal = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} });
  let text = "";
  if (givesUp) {
    mkdirSync(join(home, ".claude", "projects"), { recursive: true });
    Object.assign(stdout, { isTTY: true });
    const look = setInterval(() => {
      if (text.includes("Add a path")) terminal.write("\u0003");
    }, 200);
    t.after(() => clearInterval(look));
  }
  for (const s of [stdout, stderr]) {
    s.on("data", (d: Buffer) => {
      text += d.toString();
    });
  }
  const io = {
    env: { BATOLIN_HOME: c.home, HOME: home, PATH, ...more },
    stdin: givesUp ? terminal : Readable.from([]),
    stdout,
    stderr,
    inHostSession: async () => session,
  };
  const code = await main(givesUp ? ["start"] : ["start", "--yes"], io, TEST_COMMANDS);
  await c.noteHub();
  return { code, text };
}

/** One that may not be stopped now is not said to be to stop, nor to work as ever (#1145). */
async function notToStop(t: TestContext, c: Computer): Promise<void> {
  const said = [(await start(t, c)).text];
  for (const command of [["hub", "status"], ["doctor"]]) said.push((await c.cli(command)).stdout);
  for (const text of said) assert.doesNotMatch(text, /batolin hub stop|goes on working/);
}

describe("a hub of another version (4.13, 5.11)", () => {
  // Fails if batolin start leaves an older hub running, or changes its address, certificate,
  // network, epoch or enabled mark; if another device does not come back by itself; if a message
  // sent while the hub is away is lost or comes twice; or if a second start does or says anything
  // of the hub.
  for (const version of ["0.0.9", "unsaid"]) {
    it(`older (${version}): start restarts it, the devices come back, no message lost`, {
      timeout: 120_000,
    }, async (t) => {
      const { c, port } = await hubOf(t, version);
      const d = await computer(t, "desk");
      await joinTo(c, d, port, "desk");
      mkdirSync(join(c.home, "lines", "team"), { recursive: true, mode: 0o700 });
      writeFileSync(join(c.home, "lines", "team", "rules.json"), '{"version": 1}', { mode: 0o600 });
      const pass = (x: Computer) => ["--passphrase-file", x.passFile];
      assert.equal((await c.cli(["line", "share", "team", ...pass(c)])).code, EXIT.ok);
      assert.equal((await d.cli(["device", "lines", "add", "team", ...pass(d)])).code, EXIT.ok);
      const [ops, qa] = [await c.seat("team", "ops"), await d.seat("team", "qa")];
      // Until it is taken, and never again then (until asks once more at its end).
      const sent = async (body: string) => {
        for (let n = 0; n < 200; n++) {
          const r = await qa.send("ops", body).catch(() => ({}) as Record<string, unknown>);
          if (r["id"] !== undefined) return;
          await new Promise((r2) => setTimeout(r2, 100));
        }
        assert.fail(`${body}: never taken`);
      };
      await sent("before");
      const before = await status(c);
      assert.equal(before.version, version === "unsaid" ? null : version);
      const going = start(t, c);
      for (let i = 0; i < 10; i++) {
        await sent(`meanwhile ${i}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      const r = await going;
      assert.match(r.text, new RegExp(`hub: from .* to ${VERSION.replaceAll(".", "\\.")} `));
      // This computer was back on it before the check at the end.
      assert.doesNotMatch(r.text, /is not online/);
      const after = await status(c);
      assert.equal(after.version, VERSION);
      assert.notEqual(after.pid, before.pid);
      assert.deepEqual(same(after), same(before));
      assert.ok(await d.connected(60_000), d.cloudState());
      await sent("after");
      const want = ["before", ...Array.from({ length: 10 }, (_, i) => `meanwhile ${i}`), "after"];
      let got: string[] = [];
      await until(async () => {
        got = await ops.queued();
        return want.every((b) => got.includes(b));
      }, 60_000).catch(() => {});
      assert.deepEqual(
        want.map((b) => got.filter((x) => x === b).length),
        want.map(() => 1),
      );
      const again = await start(t, c);
      assert.doesNotMatch(again.text, /^hub:|this computer's hub|hub_version/m);
      assert.equal((await status(c)).pid, after.pid);
    });
  }

  // Fails if a newer hub, or one whose data this version would refuse to open, is stopped: the
  // network would be left without one.
  it("newer, or its data newer: left as it is", { timeout: 60_000 }, async (t) => {
    const { c } = await hubOf(t, "99.0.0");
    const { pid } = await status(c);
    const newer = { state: "newer", version: "99.0.0", opens: true } as const;
    assert.deepEqual(await renew(c, env), { ...newer, start: "batolin hub start" });
    // Allowed to sleep: what is said keeps it so (hub start does not remember it).
    const file = join(hubDir(c.home), "hub.json");
    const its = JSON.parse(readFileSync(file, "utf8")) as object;
    writeFileSync(file, JSON.stringify({ ...its, allow_idle_sleep: true }), { mode: 0o600 });
    assert.equal((await status(c)).allow_idle_sleep, true);
    assert.equal((await status(c)).pid, pid);
    const said = await start(t, c);
    // What this version could run is not said to be beyond it (#1145).
    assert.match(
      said.text,
      /still runs the newer version 99\.0\.0: it was left as it is, .*To have .* hub stop, then batolin hub start --allow-idle-sleep;/,
    );
    // Once, and doctor the same where it is asked by itself.
    assert.doesNotMatch(said.text, /update batolin here|it runs the newer/);
    const found = await c.cli(["doctor"]);
    assert.match(
      found.stdout,
      /it runs the newer version 99\.0\.0, .* hub start --allow-idle-sleep;/,
    );
    assert.doesNotMatch(found.stdout, /update batolin here/);
    assert.equal((await status(c)).pid, pid);
    await runAs(c, "0.0.9");
    const old = await status(c);
    for (const [file, sql] of [
      ["relay.db", "PRAGMA user_version = 999"],
      ["control.db", "UPDATE meta SET value = '999' WHERE key = 'lan_schema'"],
    ] as const) {
      const db = new DatabaseSync(join(hubDir(c.home), file));
      const was = (db.prepare("PRAGMA user_version").get() as { user_version: number })
        .user_version;
      const lan =
        file === "control.db"
          ? db.prepare("SELECT value FROM meta WHERE key = 'lan_schema'").get()
          : null;
      db.exec(sql);
      assert.equal((await renew(c, env)).state, "newer", file);
      db.exec(
        lan === null
          ? `PRAGMA user_version = ${was}`
          : `UPDATE meta SET value = '${(lan as { value: string }).value}' WHERE key = 'lan_schema'`,
      );
      db.close();
    }
    assert.equal((await status(c)).pid, old.pid);
  });

  // Fails if a hub that would not start again before a person answers (0052) is stopped for its
  // version, or its person is told to stop it, a newer one: the network would be left without one.
  for (const version of ["0.0.9", "99.0.0"])
    it(`${version} waits for an answer about another hub: left running, and said`, {
      timeout: 60_000,
    }, async (t) => {
      const { c } = await hubOf(t, version);
      const { pid } = await status(c);
      const dir = hubDir(c.home);
      const hub = readHub(dir) as Hub;
      const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-hubother-")));
      t.after(() => rmSync(home, { recursive: true, force: true }));
      const { listen } = hub.file;
      const address = "192.168.1.30";
      restoreHub(home, hubPutAside(dir), { listen: { ...listen, address }, port: 7443 });
      const other = readHub(installRestored(home)) as Hub;
      await lookForOthers(dir, hub, {
        discover: async () => [
          {
            ...{ address, port: 7443, networkId: hub.file.network_id },
            fingerprint10: other.file.certificate.fingerprint.slice(0, 10),
          },
        ],
        observe: async () => ({
          ...{ certificate: other.der, moved: async () => readKeptMoved(hubDir(home)) },
          close: () => {},
        }),
      });
      assert.deepEqual(await renew(c, env), { state: "waits", works: true });
      const said = await start(t, c);
      assert.match(
        said.text,
        /waits for your answer, it goes on meanwhile.*batolin hub superseded/,
      );
      await notToStop(t, c);
      assert.equal((await status(c)).pid, pid);
      // Started anew it waits, and is there; answered, the same process goes on, its device with it.
      await runAs(c, VERSION);
      const waits = await status(c);
      assert.deepEqual([waits.running, waits.waiting], [true, true]);
      assert.deepEqual(await renew(c, env), { state: "waits", works: false });
      const r = await c.cli(["hub", "superseded", "--not-me"]);
      assert.equal(r.code, EXIT.ok, r.stderr);
      const on = await status(c);
      assert.deepEqual([on.running, on.waiting, on.pid], [true, false, waits.pid]);
      await c.request("device.connect");
      assert.ok(await c.connected(30_000), c.cloudState());
    });

  // Fails if a hub is restarted while it is handed over, or while one is taken over here (at any
  // stage before it runs), or start or doctor says to stop a newer one then; or if one that only
  // points the way, handed over, is not restarted.
  for (const version of ["0.0.9", "99.0.0"])
    it(`${version}, a hand-over under way: left; handed over, pointing the way: restarted`, {
      timeout: 60_000,
    }, async (t) => {
      const { c } = await hubOf(t, version);
      const { pid } = await status(c);
      const state = (s: string) => {
        const db = new DatabaseSync(join(hubDir(c.home), "control.db"));
        db.exec("DELETE FROM lan_handovers");
        const device = (db.prepare("SELECT id FROM devices LIMIT 1").get() as { id: string }).id;
        const cols = (
          db.prepare("PRAGMA table_info(lan_handovers)").all() as {
            name: string;
            type: string;
            notnull: number;
            dflt_value: unknown;
          }[]
        ).filter((x) => x.notnull === 1 && x.dflt_value === null);
        const value = (x: { name: string; type: string }) =>
          x.name === "state"
            ? s
            : x.name === "target_device"
              ? device
              : x.type === "INTEGER"
                ? 1
                : "x";
        db.prepare(
          `INSERT INTO lan_handovers (${cols.map((x) => x.name).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
        ).run(...cols.map(value));
        db.close();
      };
      state("moving");
      assert.deepEqual(await renew(c, env), {
        state: "busy",
        version,
        what: "moving",
      });
      await notToStop(t, c);
      assert.equal((await status(c)).pid, pid);
      const db = new DatabaseSync(join(hubDir(c.home), "control.db"));
      db.exec("DELETE FROM lan_handovers");
      db.close();
      for (const stage of ["initialized", "transferred", "committing", "committed"] as const) {
        writeAcceptRecord(hubDir(c.home), {
          v: 1,
          proposal_id: "p",
          stage,
          address: "127.0.0.1",
          fingerprint: "f",
          port: 1,
          old_certificate: "c",
          old_epoch: 1,
        });
        assert.deepEqual(await renew(c, env), { state: "busy", version, what: "accepting" }, stage);
      }
      assert.equal((await status(c)).pid, pid);
      await notToStop(t, c);
      rmSync(join(hubDir(c.home), HANDOVER_FILE));
      state("moved");
      const r = await renew(c, env);
      await c.noteHub();
      assert.equal(r.state, version === "0.0.9" ? "restarted" : "newer");
    });

  // Fails if a hub that cannot be started again is not said to be stopped, with why and what to
  // do, is taken off what is started along (its enabled mark), or start ends as if all were well.
  it("does not start again: said, still enabled", {
    timeout: 90_000,
  }, async (t) => {
    const { c } = await hubOf(t, "0.0.9");
    const broken = { PATH, NODE_OPTIONS: "--import data:text/javascript,process.exit(7)" };
    const r = await renew(c, broken);
    assert.equal(r.state, "not_started", JSON.stringify(r));
    assert.equal((await status(c)).running, false);
    assert.equal(hubEnabled(hubDir(c.home)), true);
    await runOld(c);
    // From batolin start: the last thing said is that no hub runs, and what to do (#1249).
    const left = await start(t, c, false, broken);
    assert.equal(left.code, EXIT.error);
    assert.match(
      left.text.trimEnd().split("\n").at(-1) ?? "",
      /hub is not running now, so the other computers cannot connect\. Run: batolin hub start$/,
    );
    assert.equal(hubEnabled(hubDir(c.home)), true);
    // Not running since: the next start brings it back, though nothing else would before the
    // computer is started again.
    const back = await start(t, c);
    assert.match(back.text, /^hub: was not running, started \(pid \d+\)$/m);
    assert.doesNotMatch(back.text, /is not online|cannot connect/);
    assert.equal((await status(c)).version, VERSION);
    // Stopped by the person: left so.
    assert.equal((await c.cli(["hub", "stop"])).code, EXIT.ok);
    assert.deepEqual(await renew(c, env), { state: "none" });
    assert.doesNotMatch((await start(t, c)).text, /cannot connect/);
  });

  // Fails if an old hub that never ends (#1249) keeps the new one from starting, or its person is
  // not told what was done; or if this computer is not back on the network, or a message is lost.
  it("told to stop and does not: ended, the new one started", { timeout: 90_000 }, async (t) => {
    const { c } = await hubOf(t, "0.0.9");
    assert.equal((await stopHubProcess(hubDir(c.home))).state, "stopped");
    await runOld(c, "never");
    await c.request("device.connect");
    assert.ok(await c.connected(30_000), c.cloudState());
    const old = await status(c);
    const { text } = await start(t, c);
    assert.match(
      text,
      new RegExp(
        `^hub: the old one \\(pid ${old.pid}\\) did not stop by itself and was ended`,
        "m",
      ),
    );
    assert.match(text, /^hub: from version 0\.0\.9 to /m);
    assert.doesNotMatch(text, /cannot connect/);
    assert.equal(processAlive(old.pid as number), false);
    const now = await status(c);
    assert.deepEqual([now.version, ...same(now)], [VERSION, ...same(old)]);
    assert.ok(await c.connected(30_000), c.cloudState());
  });

  // Fails if a process that is not certainly the hub's is ended with nobody asked (its lock says that
  // it started at another time); or if its person, who gives up at a question after that, is not told,
  // last, that no other computer connects, or the exit code says that all is well.
  it("does not stop, and may be another's process: not ended, said last, also given up", {
    timeout: 90_000,
  }, async (t) => {
    const { c } = await hubOf(t, "0.0.9");
    assert.equal((await stopHubProcess(hubDir(c.home))).state, "stopped");
    await runOld(c, "never");
    const pid = (await status(c)).pid as number;
    const lock = join(hubDir(c.home), LOCK_FILE);
    const own = readFileSync(lock, "utf8");
    writeFileSync(lock, `${pid}\n1000\n`, { mode: 0o600 });
    const { code, text } = await start(t, c, false, { NO_COLOR: "1" }, true);
    assert.equal(code, EXIT.error, text);
    assert.match(text, /told to stop and has not yet: waiting 22 more seconds at most/);
    assert.match(text, /nothing done: you gave up/);
    assert.match(
      text.trimEnd().split("\n").at(-1) ?? "",
      new RegExp(
        `hub \\(pid ${pid}\\) has not stopped .* Run: batolin hub stop, then batolin hub start$`,
      ),
    );
    assert.equal(processAlive(pid), true);
    writeFileSync(lock, own, { mode: 0o600 });
    assert.equal(await killHubProcess(hubDir(c.home), pid, false), true);
  });

  // Fails if a hub that was never told to stop (it could not be made sure of just then) is ended, or
  // is said to take no connections.
  it("not certain to be the hub when it is to stop: left, and said", {
    timeout: 60_000,
  }, async (t) => {
    const { c } = await hubOf(t, "0.0.9");
    assert.equal((await stopHubProcess(hubDir(c.home))).state, "stopped");
    await runOld(c, "fades");
    const pid = (await status(c)).pid as number;
    const lock = join(hubDir(c.home), LOCK_FILE);
    const own = readFileSync(lock, "utf8");
    writeFileSync(lock, `${pid}\n1000\n`, { mode: 0o600 });
    writeFileSync(join(hubDir(c.home), "fade"), "", { mode: 0o600 });
    const file = join(hubDir(c.home), "hub.json");
    const hub = { ...JSON.parse(readFileSync(file, "utf8")), allow_idle_sleep: true };
    writeFileSync(file, JSON.stringify(hub), { mode: 0o600 });
    const { code, text } = await start(t, c);
    assert.equal(code, EXIT.error, text);
    assert.match(text, new RegExp(`not certain that process ${pid} is this computer's hub`));
    assert.match(text, /hub stop, then batolin hub start --allow-idle-sleep$/m);
    assert.doesNotMatch(text, /has not stopped|has not yet|was ended/);
    // Nor is it said to have been told.
    const told = () => assert.fail("nothing was sent to it");
    assert.equal((await stopHubProcess(hubDir(c.home), 0, undefined, told)).state, "unsure");
    assert.equal(processAlive(pid), true);
    writeFileSync(lock, own, { mode: 0o600 });
    assert.equal(await killHubProcess(hubDir(c.home), pid, false), true);
  });

  // Fails if a hub waits for good on something it closes, whatever that is, and an update with it.
  it("something it closes never closes: gone all the same", { timeout: 60_000 }, async (t) => {
    const { c } = await hubOf(t, "0.0.9");
    assert.equal((await stopHubProcess(hubDir(c.home))).state, "stopped");
    await runOld(c, "stuck");
    assert.equal((await stopHubProcess(hubDir(c.home), 15_000)).state, "stopped");
  });

  // Fails if a hub that runs and does not say how it stands is taken for an older one (restarted
  // for nothing, or a newer one put back), or one that hangs for a stopped one; or if one slow to
  // answer after its start is said to be stopped.
  it("no word from it: left; slow to answer: said so", { timeout: 120_000 }, async (t) => {
    const { c } = await hubOf(t, "silent");
    const { pid } = await status(c);
    assert.deepEqual(await renew(c, env), { state: "unanswered", pid });
    assert.equal((await status(c)).pid, pid);
    assert.doesNotMatch((await c.cli(["hub", "status"])).stdout, /^ +it runs|an older/m);
    process.kill(pid as number, "SIGSTOP");
    try {
      assert.deepEqual(await renew(c, env), { state: "unanswered", pid });
    } finally {
      process.kill(pid as number, "SIGCONT");
    }
    assert.equal((await stopHubProcess(hubDir(c.home))).state, "stopped");
    const slow = "data:text/javascript,await%20new%20Promise((r)=>setTimeout(r,14000))";
    const r = await renew(c, { PATH, NODE_OPTIONS: `--import ${slow}` });
    // Whatever it was taken for: no process of this test's is left.
    t.after(() => {
      const left = "pid" in r ? r.pid : null;
      if (left !== null && processAlive(left)) process.kill(left, "SIGKILL");
    });
    assert.equal(r.state, "not_answering", JSON.stringify(r));
    assert.ok(await until(async () => (await status(c)).running, 20_000));
    await c.noteHub();
    assert.equal((await status(c)).pid, (r as { pid: number }).pid);
  });

  // Fails if a session has the hub restarted (it is a person's), or hub status and doctor do not
  // say an older hub's version and what to do, or say anything of a current one.
  it("a session does not; hub status and doctor say it", { timeout: 60_000 }, async (t) => {
    const { c } = await hubOf(t, "0.0.9");
    const { pid } = await status(c);
    await start(t, c, true);
    assert.equal((await status(c)).pid, pid);
    const shown = await c.cli(["hub", "status"]);
    assert.match(
      shown.stdout,
      /running \(pid \d+\), version 0\.0\.9\n +it runs version 0\.0\.9, .*batolin start restarts it/,
    );
    const doctor = async () =>
      (
        JSON.parse((await c.cli(["doctor", "--json"])).stdout) as {
          checks: { code: string; level: string; message: string }[];
        }
      ).checks.filter((x) => x.code === "hub_version");
    assert.deepEqual(
      (await doctor()).map((x) => x.level),
      ["warning"],
    );
    assert.equal((await renew(c, env)).state, "restarted");
    await c.noteHub();
    assert.deepEqual(await doctor(), []);
    assert.doesNotMatch((await c.cli(["hub", "status"])).stdout, /it runs/);
    assert.ok(
      existsSync(join(hubDir(c.home), "hub.log")) &&
        readFileSync(join(hubDir(c.home), "hub.log")).length > 0,
    );
  });
});
