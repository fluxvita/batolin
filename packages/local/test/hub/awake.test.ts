// The LAN hub's request not to sleep while idle (5.11 "睡眠", decision 0026): which helper, with
// which arguments, found where; nothing when allowed; a helper that cannot run or exits at once
// (busybox's tail has no --pid) leaves the request unavailable, with the reason, and the hub
// running; the helper ended when the hub stops. One test runs the real helper where there is one.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it } from "node:test";
import { awakeCommand, keepAwake } from "../../src/hub/lan/awake.ts";
import { hubStatus } from "../../src/hub/lan/control.ts";
import { initHub } from "../../src/hub/lan/hub-data.ts";
import { openLanStores, startLanHub } from "../../src/hub/lan/start.ts";
import { processAlive } from "../../src/local/lock.ts";

/** A helper process stand-in: exits when told, or when killed. */
class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly stderr = new PassThrough();
  readonly pid = 4242;
  killed: string[] = [];
  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.killed.push(signal);
    this.exit(null, signal);
    return true;
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.stderr.end();
    this.emit("exit", code, signal);
  }
}

const tick = () => new Promise((r) => setImmediate(r));

describe("which helper, with what", () => {
  // Fails if macOS's helper is not /usr/bin/caffeinate holding off idle sleep only (-i) for as
  // long as the hub's pid lives (-w), or Linux's is not systemd-inhibit holding off idle only,
  // blocking, around GNU tail waiting for the hub's pid, both from /usr/bin or /bin (never PATH).
  it("macOS caffeinate -i -w; Linux systemd-inhibit --what=idle around tail --pid", () => {
    const all = () => true;
    assert.deepEqual(awakeCommand("darwin", 77, all), {
      file: "/usr/bin/caffeinate",
      args: ["-i", "-w", "77"],
    });
    assert.deepEqual(awakeCommand("linux", 77, all), {
      file: "/usr/bin/systemd-inhibit",
      args: [
        "--what=idle",
        "--mode=block",
        "--who=batolin",
        "--why=batolin LAN hub",
        "/usr/bin/tail",
        "--pid=77",
        "-f",
        "/dev/null",
      ],
    });
    // Found in /bin when not in /usr/bin; nowhere else.
    const inBin = (p: string) => p.startsWith("/bin/");
    const linux = awakeCommand("linux", 77, inBin);
    assert.ok("file" in linux && linux.file === "/bin/systemd-inhibit");
    assert.ok("file" in linux && linux.args.includes("/bin/tail"));
    assert.deepEqual(
      awakeCommand("linux", 77, (p) => p === "/usr/bin/systemd-inhibit"),
      {
        none: "no tail in /usr/bin or /bin",
      },
    );
    assert.deepEqual(
      awakeCommand("linux", 77, (p) => p === "/usr/local/bin/systemd-inhibit"),
      {
        none: "no systemd-inhibit in /usr/bin or /bin",
      },
    );
    assert.deepEqual(
      awakeCommand("darwin", 77, () => false),
      {
        none: "/usr/bin/caffeinate is not there",
      },
    );
    assert.deepEqual(awakeCommand("win32", 77, all), { none: "nothing to ask on win32" });
  });
});

describe("the request", () => {
  // Fails if --allow-idle-sleep still starts a helper.
  it("allowed: no helper", () => {
    let spawned = 0;
    const a = keepAwake({
      allow: true,
      log: () => {},
      spawn: () => {
        spawned++;
        return new FakeChild() as unknown as ChildProcess;
      },
    });
    assert.deepEqual(a.status(), { state: "allowed" });
    assert.equal(spawned, 0);
  });

  // Fails if a helper that exits at once (busybox's tail: no --pid) is taken for a request held,
  // or its reason (its stderr) is not given, or the hub is kept from going on.
  it("a helper exiting at once: unavailable, with why", async () => {
    const child = new FakeChild();
    const logs: string[] = [];
    const a = keepAwake({
      allow: false,
      pid: 77,
      platform: "linux",
      exists: () => true,
      log: (l) => logs.push(l),
      spawn: () => child as unknown as ChildProcess,
    });
    assert.deepEqual(a.status(), { state: "requested" });
    child.stderr.write("tail: unrecognized option '--pid=77'\n");
    child.exit(1);
    await tick();
    const s = a.status();
    assert.equal(s.state, "unavailable");
    assert.match(s.state === "unavailable" ? s.reason : "", /exited \(1\).*unrecognized option/);
    assert.match(logs.join("\n"), /not held off/);
  });

  // Fails if a helper that cannot be started at all is not unavailable with why.
  it("a helper that cannot start: unavailable", async () => {
    const child = new FakeChild();
    const a = keepAwake({
      allow: false,
      pid: 77,
      platform: "darwin",
      exists: () => true,
      log: () => {},
      spawn: () => child as unknown as ChildProcess,
    });
    child.emit("error", new Error("spawn EACCES"));
    await tick();
    assert.match(JSON.stringify(a.status()), /could not start \(spawn EACCES\)/);
  });

  // Fails if the helper is started with anything of the hub's environment, with its stdin or
  // stdout open, or out of the hub's process group (detached).
  it("started with an empty environment, stdin and stdout closed, not detached", () => {
    let options: unknown = null;
    keepAwake({
      allow: false,
      pid: 77,
      platform: "darwin",
      exists: () => true,
      log: () => {},
      spawn: (_f, _a, o) => {
        options = o;
        return new FakeChild() as unknown as ChildProcess;
      },
    });
    assert.deepEqual(options, { env: {}, stdio: ["ignore", "ignore", "pipe"], detached: false });
  });

  // Fails if stopping does not end the helper, or its exit then is taken for a failure.
  it("stopped: the helper ended, still requested until then", async () => {
    const child = new FakeChild();
    const a = keepAwake({
      allow: false,
      pid: 77,
      platform: "darwin",
      exists: () => true,
      log: () => {},
      spawn: () => child as unknown as ChildProcess,
    });
    a.stop();
    await tick();
    assert.deepEqual(child.killed, ["SIGTERM"]);
    assert.deepEqual(a.status(), { state: "requested" });
  });

  // Fails if a handed-over hub still spawns a sleep helper, logs `--allow-idle-sleep`, or fails
  // to release a running helper cleanly when handed over mid-run (#1311).
  it("notNeeded and release: no helper when handed over, no --allow-idle-sleep mislabel (#1311)", async () => {
    let spawned = 0;
    const logs: string[] = [];
    const idle = keepAwake({
      allow: false,
      notNeeded: "hub handed over",
      log: (l) => logs.push(l),
      spawn: () => {
        spawned++;
        return new FakeChild() as unknown as ChildProcess;
      },
    });
    assert.equal(spawned, 0);
    assert.deepEqual(idle.status(), { state: "allowed" });
    assert.equal(idle.helperPid(), null);
    assert.deepEqual(logs, ["idle sleep: not held off (hub handed over)"]);
    assert.doesNotMatch(logs.join("\n"), /--allow-idle-sleep/);

    // Mid-run transition to moved: release stops the helper and moves status to allowed.
    const child = new FakeChild();
    const runLogs: string[] = [];
    const active = keepAwake({
      allow: false,
      pid: 77,
      platform: "darwin",
      exists: () => true,
      log: (l) => runLogs.push(l),
      spawn: () => child as unknown as ChildProcess,
    });
    assert.equal(active.helperPid(), 4242);
    active.release("hub handed over");
    active.release("hub handed over");
    await tick();
    assert.deepEqual(child.killed, ["SIGTERM"]);
    assert.deepEqual(active.status(), { state: "allowed" });
    assert.equal(active.helperPid(), null);
    assert.equal(runLogs.filter((l) => l === "idle sleep: released (hub handed over)").length, 1);
    assert.doesNotMatch(runLogs.join("\n"), /--allow-idle-sleep|not held off:/);

    // Unavailable helper released cleanly too.
    const unavailLogs: string[] = [];
    const unavail = keepAwake({
      allow: false,
      pid: 77,
      platform: "win32",
      log: (l) => unavailLogs.push(l),
    });
    assert.equal(unavail.status().state, "unavailable");
    unavail.release("hub handed over");
    assert.deepEqual(unavail.status(), { state: "allowed" });
    assert.ok(unavailLogs.includes("idle sleep: released (hub handed over)"));
  });

  // Fails if startLanHub on a hub already in `moved` state holds off idle sleep or rewrites
  // `allow_idle_sleep` in hub.json (#1311).
  it("startLanHub with state=moved skips keepAwake without marking allow_idle_sleep (#1311)", async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "batolin-awake-moved-")));
    chmodSync(dir, 0o700);
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    initHub(dir, {
      networkId: "KioqKioqKioqKioqKioqKg",
      port: 0,
      listen: { address: null, explicit: true, interface: null, network: null, gateway: null },
    });
    const stores = openLanStores(dir);
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    stores.control
      .prepare(
        `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at, started_at, exp)
         VALUES ('p1', 'target-dev', 'u1', 'moved', 1, 2, ?)`,
      )
      .run(futureExp);
    stores.control.close();
    stores.relay.close();

    const logs: string[] = [];
    const running = await startLanHub(dir, { log: (l) => logs.push(l) });
    t.after(() => running.close());
    assert.ok(
      logs.includes("idle sleep: not held off (hub handed over)"),
      `expected handed-over log, got: ${logs.join("\n")}`,
    );
    assert.doesNotMatch(logs.join("\n"), /idle sleep: held off|--allow-idle-sleep/);
    const s = await hubStatus(dir);
    assert.equal(s?.allow_idle_sleep, false);
    assert.deepEqual(s?.idle_sleep, { state: "allowed" });
  });

  // Fails if, on a machine with the real helper, it is not started with these arguments (and,
  // where the system shows it, an empty environment), does not keep running, or is still there
  // once stopped. Skipped where there is none (CI's Linux without systemd); Linux with one may
  // still refuse (no system bus): then unavailable, with why.
  it("the real helper, where there is one", async (t) => {
    const tool = process.platform === "darwin" ? "/usr/bin/caffeinate" : "/usr/bin/systemd-inhibit";
    if (!existsSync(tool)) return t.skip(`no ${tool} here`);
    const a = keepAwake({ allow: false, log: () => {} });
    t.after(() => a.stop());
    await new Promise((r) => setTimeout(r, 300));
    const pid = a.helperPid();
    assert.ok(pid !== null);
    const s = a.status();
    if (process.platform === "linux" && s.state === "unavailable") {
      assert.match(s.reason, /systemd-inhibit/);
      return;
    }
    assert.deepEqual(s, { state: "requested" });
    const args = execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
    if (process.platform === "darwin") assert.match(args, new RegExp(`-i -w ${process.pid}`));
    else assert.match(args, new RegExp(`--pid=${process.pid}`));
    // An empty environment, read back where the system shows it (Linux; macOS's ps does not show
    // a system binary's): nothing of the hub's is handed on.
    if (process.platform === "linux") {
      assert.doesNotMatch(readFileSync(`/proc/${pid}/environ`, "utf8"), /\bPATH=|\bHOME=/);
    }
    a.stop();
    for (let i = 0; i < 40 && processAlive(pid); i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(processAlive(pid), false, "the helper ended");
  });
});
