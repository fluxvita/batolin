import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT } from "../../src/cli/command.ts";
import { hubStopHooks } from "../../src/cli/commands/hub.ts";
import { hubMachineChecks } from "../../src/cli/doctor-lan.ts";
import { renewHub } from "../../src/cli/hub-renew.ts";
import { main } from "../../src/cli/main.ts";
import { HOME_ENV, prepareHome } from "../../src/home.ts";
import { initNetwork } from "../../src/hub/lan/accounts.ts";
import {
  enableHub,
  type HubStatus,
  hubDir,
  hubEnabled,
  hubStatus,
  spawnHub,
  stopHub,
} from "../../src/hub/lan/control.ts";
import { lockHolder } from "../../src/hub/lan/holder.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores } from "../../src/hub/lan/start.ts";
import { startHubAlong } from "../../src/hub/lan/start-along.ts";
import { processAlive } from "../../src/local/lock.ts";
import { assertNotRoot, writeFileSync } from "../helpers.ts";
import { TEST_COMMANDS } from "../test-commands.ts";
import { confirmJwk } from "./confirm-jwk.ts";

assertNotRoot();

// Who holds the hub's lock when it does not answer (5.11 hub status, hub stop). Real hub processes
// on loopback; one that is stuck is one paused (SIGSTOP), which takes no SIGTERM either.

const OTHER_VERSION = fileURLToPath(new URL("./other-version.mjs", import.meta.url));

/** A data directory with a hub, as hub start leaves it. */
function hubHome(t: TestContext) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "bl-holder-")));
  chmodSync(top, 0o700);
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const home = prepareHome(join(top, "home"), undefined, { socket: false }).path;
  const dir = hubDir(home);
  prepareHome(dir, undefined, { socket: false });
  const listen = { address: null, explicit: false, interface: null, network: null, gateway: null };
  initHub(dir, { networkId: `${"N".repeat(21)}A`, port: 0, listen });
  const s = openLanStores(dir);
  initNetwork(s.control, {
    admin: "julian",
    device: { id: "d".repeat(43), name: "box", confirmKey: confirmJwk() },
  });
  s.relay.close();
  s.control.close();
  enableHub(dir);
  return { home, dir, lock: join(dir, "cloud.pid") };
}

/** Its process, ended after the test whatever became of it. */
async function hub(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const h = hubHome(t);
  const r = await spawnHub(h.home, { ...process.env, ...env });
  assert.ok(r.ok, r.ok ? "" : r.reason);
  t.after(() => {
    if (processAlive(r.pid)) process.kill(r.pid, "SIGKILL");
  });
  return { ...h, pid: r.pid };
}

/** Another program of this user's. */
function other(t: TestContext): number {
  const p: ChildProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e9)"], {
    stdio: "ignore",
  });
  t.after(() => p.kill("SIGKILL"));
  return p.pid as number;
}

/** The command line; `answers`: in a terminal, what the person says to each question. */
async function cli(t: TestContext, home: string, argv: string[], answers?: boolean[]) {
  const tty = { isTTY: answers !== undefined };
  const [stdout, stderr] = [Object.assign(new PassThrough(), tty), new PassThrough()];
  let text = "";
  for (const s of [stdout, stderr]) {
    s.on("data", (d: Buffer) => {
      text += d.toString();
    });
  }
  const asked: string[] = [];
  const was = { ...hubStopHooks };
  hubStopHooks.waitMs = 300;
  hubStopHooks.ask = async (_ctx, question) => {
    asked.push(question);
    return answers?.shift() ?? assert.fail(`asked: ${question}`);
  };
  t.after(() => Object.assign(hubStopHooks, was));
  const io = {
    env: { [HOME_ENV]: home, PATH: process.env["PATH"] ?? "" },
    stdin: Object.assign(Readable.from([]), tty),
    stdout,
    stderr,
    inHostSession: async () => false,
  };
  const code = await main(argv, io, TEST_COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, text, asked };
}

const status = async (dir: string) => (await hubStatus(dir)) as HubStatus;
/** The lock as an older batolin writes it: the pid alone. */
const olderLock = (lock: string, pid: number) => writeFileSync(lock, `${pid}\n`, { mode: 0o600 });

describe("who holds the hub's lock", () => {
  // Fails if the hub's own process is not known by its lock; if one of an older batolin's lock is
  // taken for certain, or one whose start is not what the lock says (the clock changed) for another
  // process; or if another program is taken for the hub.
  it("the hub, for certain or not; another process", async (t) => {
    const h = await hub(t);
    const lock = readFileSync(h.lock, "utf8");
    assert.match(lock, /^\d+\n\d+\n$/);
    assert.deepEqual(await lockHolder(h.dir), { pid: h.pid, is: "hub", sure: true, lock });
    olderLock(h.lock, h.pid);
    const older = await lockHolder(h.dir);
    assert.deepEqual([older?.is, older?.sure], ["hub", false]);
    const started = Number(lock.split("\n")[1]);
    writeFileSync(h.lock, `${h.pid}\n${started - 60}\n`, { mode: 0o600 });
    const moved = await lockHolder(h.dir);
    assert.deepEqual([moved?.is, moved?.sure], ["hub", false], "started at another time");
    const pid = other(t);
    olderLock(h.lock, pid);
    assert.equal((await lockHolder(h.dir))?.is, "other", "another program");
    rmSync(h.lock);
    assert.equal(await lockHolder(h.dir), null);
  });

  // Fails if a lock that names another process keeps hub stop from saying that the hub does not
  // run, is left there, or has that process signalled.
  it("a lock left behind, its pid another's: taken away, that process left alone", async (t) => {
    const h = hubHome(t);
    const pid = other(t);
    olderLock(h.lock, pid);
    const s = await status(h.dir);
    assert.deepEqual([s.running, s.not_answering], [false, null]);
    assert.deepEqual(await stopHub(h.dir, 300), { state: "not_running" });
    assert.equal(existsSync(h.lock), false);
    assert.equal(processAlive(pid), true);
  });
});

describe("the ps it is told by", () => {
  // Fails if a ps put first in PATH is the one run: what is signalled goes by it (4.2).
  it("the system's own, never PATH's", async (t) => {
    const h = await hub(t);
    const bin = mkdtempSync(join(tmpdir(), "bl-ps-"));
    const was = process.env["PATH"];
    t.after(() => {
      process.env["PATH"] = was;
      rmSync(bin, { recursive: true, force: true });
    });
    writeFileSync(join(bin, "ps"), "#!/bin/sh\necho nothing\n", { mode: 0o755 });
    process.env["PATH"] = `${bin}:${was}`;
    assert.equal((await lockHolder(h.dir))?.sure, true);
  });
});

describe("a hub that does not answer (5.11)", () => {
  // Fails if it is said not to run, by hub status or doctor; if start or the local process's start
  // begin another or take it for stopped; or if hub start does not say which process is in the way
  // and what ends it.
  it("not said to be stopped, nor started again", { timeout: 60_000 }, async (t) => {
    const h = await hub(t);
    assert.equal((await status(h.dir)).not_answering, null);
    process.kill(h.pid, "SIGSTOP");
    const s = await status(h.dir);
    assert.deepEqual([s.running, s.not_answering], [false, { pid: h.pid }]);
    const shown = await cli(t, h.home, ["hub", "status"]);
    assert.match(shown.text, new RegExp(`^not answering \\(pid ${h.pid}\\).*batolin hub stop`));
    const found = (await hubMachineChecks("en", h.home, [])).filter((c) =>
      /^hub_not_/.test(c.code),
    );
    assert.deepEqual(
      found.map((c) => [c.level, c.code]),
      [["warning", "hub_not_answering"]],
    );
    // Any process started for it would leave this file.
    const begun = join(h.home, "begun");
    const mark = `import("node:fs").then((f)=>f.writeFileSync(${JSON.stringify(begun)},"x"))`;
    const env = {
      PATH: process.env["PATH"],
      NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(mark)}`,
    };
    assert.deepEqual(await renewHub(h.home, env), { state: "unanswered", pid: h.pid });
    assert.equal(existsSync(begun), false, "none started");
    const spawned: string[] = [];
    const along = await startHubAlong(h.home, {
      log: () => {},
      spawn: async () => {
        spawned.push("again");
        return { ok: false, reason: "" };
      },
    });
    assert.deepEqual([along, spawned], ["running", []]);
    const again = await cli(t, h.home, ["hub", "start"]);
    assert.equal(again.code, EXIT.error);
    assert.match(again.text, new RegExp(`pid ${h.pid}\\).*batolin hub stop`));
    process.kill(h.pid, "SIGCONT");
    assert.equal((await status(h.dir)).running, true);
  });

  // Fails if hub stop gives up on it as not running; ends it by force unasked; does not, asked
  // and told to, or given --force; or leaves the enabled mark.
  for (const how of ["--force", "asked"] as const) {
    it(`stopped by force only when told: ${how}`, { timeout: 60_000 }, async (t) => {
      const h = await hub(t);
      process.kill(h.pid, "SIGSTOP");
      const no =
        how === "asked"
          ? await cli(t, h.home, ["hub", "stop"], [false])
          : await cli(t, h.home, ["hub", "stop"]);
      assert.equal(no.code, EXIT.error);
      assert.equal(no.asked.length, how === "asked" ? 1 : 0);
      assert.match(no.text, new RegExp(`pid ${h.pid}\\) has not exited.*hub stop --force`));
      assert.equal(processAlive(h.pid), true);
      assert.equal(hubEnabled(h.dir), false);
      const yes =
        how === "asked"
          ? await cli(t, h.home, ["hub", "stop"], [true])
          : await cli(t, h.home, ["hub", "stop", "--force"]);
      assert.equal(yes.code, EXIT.ok, yes.text);
      assert.match(yes.text, /by force/);
      assert.equal(processAlive(h.pid), false);
      // Its lock and storage are no obstacle to the next one.
      const next = await spawnHub(h.home);
      assert.ok(next.ok, next.ok ? "" : next.reason);
      assert.equal((await stopHub(h.dir)).state, "stopped");
    });
  }

  // Fails if a process whose start the lock does not show is sent anything without a person's word,
  // --force or not, or its lock is removed; or, with that word, it is not stopped, and ended by
  // force only after a second question.
  const locks = {
    "an older batolin's lock": (lock: string, pid: number) => olderLock(lock, pid),
    "the clock changed": (lock: string, pid: number) =>
      writeFileSync(lock, `${pid}\n${Math.floor(Date.now() / 1000) - 3600}\n`, { mode: 0o600 }),
  };
  for (const [what, write] of Object.entries(locks))
    it(`${what}: a person is asked, always`, {
      timeout: 60_000,
    }, async (t) => {
      const h = await hub(t);
      write(h.lock, h.pid);
      const lock = readFileSync(h.lock, "utf8");
      process.kill(h.pid, "SIGSTOP");
      const alone = await cli(t, h.home, ["hub", "stop", "--force"]);
      assert.equal(alone.code, EXIT.error);
      assert.match(alone.text, /nothing was sent to it/);
      assert.equal(readFileSync(h.lock, "utf8"), lock, "its lock stays");
      const no = await cli(t, h.home, ["hub", "stop", "--force"], [false]);
      assert.equal(no.code, EXIT.error);
      process.kill(h.pid, "SIGCONT");
      assert.equal((await status(h.dir)).running, true, "no SIGTERM was waiting for it");
      process.kill(h.pid, "SIGSTOP");
      const yes = await cli(t, h.home, ["hub", "stop", "--force"], [true, true]);
      assert.equal(yes.code, EXIT.ok, yes.text);
      assert.equal(yes.asked.length, 2);
      assert.equal(processAlive(h.pid), false);
    });
});

describe("the hub's storage locked", () => {
  // Fails if an older hub is restarted, or said to be a newer one, while it is not known whether
  // it is being handed over.
  it("an older hub is left as it is", { timeout: 60_000 }, async (t) => {
    const h = await hub(t, { BL_TEST_VERSION: "0.0.9", NODE_OPTIONS: `--import ${OTHER_VERSION}` });
    const file = join(h.dir, "control.db");
    chmodSync(file, 0o000);
    const r = await renewHub(h.home);
    chmodSync(file, 0o600);
    assert.deepEqual(r, { state: "busy", version: "0.0.9", what: "unread" });
    assert.equal((await status(h.dir)).pid, h.pid);
  });

  // Fails if a hand-over that cannot be read is said not to be there, or the hub is touched for it;
  // or if hub status waits for the lock once for each thing it reads.
  it("not known, said so", { timeout: 60_000 }, async (t) => {
    const h = hubHome(t);
    const db = new DatabaseSync(join(h.dir, "control.db"));
    t.after(() => db.close());
    db.exec("PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE");
    const s = await status(h.dir);
    assert.deepEqual([s.storage_unread, s.admin, s.moved_away], [true, null, null]);
    const shown = await cli(t, h.home, ["hub", "status"]);
    assert.match(shown.text, /administrator: not known\nits storage could not be read/);
    db.exec("ROLLBACK");
    const free = await status(h.dir);
    assert.deepEqual([free.storage_unread, free.admin], [false, "lan:julian"]);
  });
});
