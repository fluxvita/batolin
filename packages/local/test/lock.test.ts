import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { describe, it, type TestContext } from "node:test";
import { stopLocalProcess } from "../src/local/stop.ts";
import { alive, deadPid, LOCAL_MAIN, localPids, Sandbox, until } from "./helpers.ts";

/** Starts the local process in the foreground (as a person would by hand). */
function runLocal(t: TestContext, sb: Sandbox): ChildProcess {
  const child = spawn(process.execPath, [LOCAL_MAIN], { env: sb.env(), stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  return child;
}

/** Resolves with the exit code, or fails after `ms` (killing the process). */
function exitOf(child: ChildProcess, ms = 5000): Promise<number | null> {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`the local process did not exit within ${ms} ms`));
    }, ms);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/** A live process that is not a local process, standing in for a lock holder or a reused pid. */
function bystander(t: TestContext): number {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  return child.pid as number;
}

function setAge(path: string, ms: number): void {
  const when = new Date(Date.now() - ms);
  utimesSync(path, when, when);
}

function killLater(t: TestContext, pid: number): void {
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  });
}

describe("one local process per data directory", () => {
  // Fails if a process starts (unlinking the socket, opening state) while another one holds
  // the lock but is not listening yet.
  it("a process that finds the lock held leaves the directory alone", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    await sb.killLocal("SIGKILL");
    // State of a process that took the lock a moment ago and is still starting up:
    // a live pid in a fresh pid file, no socket answering yet.
    const holder = bystander(t);
    writeFileSync(sb.paths.pid, `${holder}\n`);
    const before = readdirSync(sb.home).sort();
    assert.equal(await exitOf(runLocal(t, sb)), 0);
    assert.deepEqual(readdirSync(sb.home).sort(), before, "nothing created or removed");
    assert.deepEqual(localPids(sb.home), []);
    assert.equal(sb.localPid(), holder, "the holder's pid file stays");
  });

  // Fails if a process that wins the lock but finds another one already answering (one that
  // lost its pid file) unlinks that process's socket.
  it("a process that gets the lock but finds the socket answering gives way", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    const running = sb.localPid();
    killLater(t, running);
    rmSync(sb.paths.pid);
    assert.equal(await exitOf(runLocal(t, sb)), 0);
    assert.equal(existsSync(sb.paths.pid), false, "the newcomer removes the lock it took");
    const conn = await sb.raw();
    await conn.hello();
    assert.ok(alive(running), "the old process still runs");
    assert.deepEqual(localPids(sb.home), [running], "and is the only one");
    conn.close();
  });

  // Fails if stopping hangs on a process that accepts connections but never answers: asking
  // it for its pid must time out and fall back to the pid file.
  it("stop does not hang on a stuck process", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    const stuck = sb.localPid();
    process.kill(stuck, "SIGSTOP");
    killLater(t, stuck);
    const started = Date.now();
    assert.deepEqual(await stopLocalProcess(sb.home), {
      stopped: false,
      pid: stuck,
      reason: "timeout",
    });
    assert.ok(Date.now() - started < 8000, "stop returned in time");
    process.kill(stuck, "SIGCONT"); // the SIGTERM it was sent is delivered now
    await until(() => localPids(sb.home).length === 0);
  });

  // Fails if stopping trusts a stale pid file: one an hour old naming a live, unrelated
  // process (a reused pid) while nothing answers on the socket.
  it("stop does not signal the process named by a stale pid file", async (t) => {
    const sb = new Sandbox(t);
    const other = bystander(t);
    writeFileSync(sb.paths.pid, `${other}\n`);
    setAge(sb.paths.pid, 3_600_000);
    assert.deepEqual(await stopLocalProcess(sb.home), {
      stopped: false,
      pid: null,
      reason: "not_running",
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(alive(other), "the unrelated process was not signalled");
  });

  // Fails if a lock file that is a symbolic link is followed (written through, or trusted)
  // instead of refusing to start with the reason.
  it("refuses to start on a lock that is a symbolic link", async (t) => {
    const sb = new Sandbox(t);
    const outside = `${sb.home}-outside`;
    writeFileSync(outside, "1\n");
    t.after(() => rmSync(outside, { force: true }));
    symlinkSync(outside, sb.paths.pid);
    const run = spawn(process.execPath, [LOCAL_MAIN], {
      env: sb.env(),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    run.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    assert.equal(await exitOf(run), 1);
    assert.match(stderr, /refusing to start: .*local\.pid is a symbolic link/);
    assert.equal(readFileSync(outside, "utf8"), "1\n");
    assert.equal(existsSync(sb.paths.socket), false);
  });

  // Fails if an empty lock (one just created, its pid not yet written) is taken over at once
  // instead of counting as held for LOCK_STALE_MS. That is the window the exclusive create
  // opens, compared with agentline's link(2).
  it("an empty lock counts as held for 30 s, then is taken over", async (t) => {
    const sb = new Sandbox(t);
    writeFileSync(sb.paths.pid, "");
    assert.equal(await exitOf(runLocal(t, sb)), 0);
    assert.equal(existsSync(sb.paths.socket), false, "did not start while the lock is fresh");
    assert.equal(readFileSync(sb.paths.pid, "utf8"), "", "the lock was not touched");
    setAge(sb.paths.pid, 31_000);
    await sb.hello();
    assert.deepEqual(localPids(sb.home), [sb.localPid()]);
  });

  // Fails if a FIFO at local.pid blocks the local process (it would hang in open) instead of
  // a refusal to start, or a FIFO at local.log keeps it from starting.
  it("a FIFO at the lock is refused, one at the log is skipped, neither blocks", async (t) => {
    const sb = new Sandbox(t);
    execFileSync("mkfifo", [sb.paths.pid]);
    const run = spawn(process.execPath, [LOCAL_MAIN], {
      env: sb.env(),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    run.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    assert.equal(await exitOf(run, 5000), 1);
    assert.match(stderr, /refusing to start: .*local\.pid is not a regular file/);
    rmSync(sb.paths.pid);
    execFileSync("mkfifo", [sb.paths.log]);
    await sb.hello();
    assert.ok(alive(sb.localPid()), "started; the log is skipped");
  });

  // Fails if a pid file left by a process that died blocks the next one.
  it("a stale pid file from a dead process is taken over", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    await sb.killLocal("SIGKILL");
    const dead = await deadPid();
    writeFileSync(sb.paths.pid, `${dead}\n`); // no such process
    await sb.hello();
    assert.notEqual(sb.localPid(), dead);
    assert.deepEqual(localPids(sb.home), [sb.localPid()]);
  });

  // Fails if a reused pid (a live process that is not a local process) blocks it forever.
  it("an old pid file naming a live unrelated process is taken over", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    await sb.killLocal("SIGKILL");
    const other = bystander(t);
    writeFileSync(sb.paths.pid, `${other}\n`);
    setAge(sb.paths.pid, 120_000);
    await sb.hello();
    assert.notEqual(sb.localPid(), other);
    assert.ok(statSync(sb.paths.socket).isSocket());
  });

  // Fails if a process removes a stale lock while another one is in the middle of taking it
  // over (holding local.pid.takeover): only the mutex holder may remove the lock.
  it("a takeover in progress elsewhere is not interfered with", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    await sb.killLocal("SIGKILL");
    const stale = `${await deadPid()}\n`;
    writeFileSync(sb.paths.pid, stale);
    // Someone is at it: alive, though stalled longer than an unreadable mutex may live.
    writeFileSync(`${sb.paths.pid}.takeover`, `${bystander(t)}\n`);
    setAge(`${sb.paths.pid}.takeover`, 10_000);
    assert.equal(await exitOf(runLocal(t, sb)), 0);
    assert.equal(readFileSync(sb.paths.pid, "utf8"), stale, "the lock was not touched");
    assert.deepEqual(localPids(sb.home), []);
  });

  // Fails if a takeover mutex left by a crash blocks every later process.
  it("a takeover mutex left by a crash is cleared", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    await sb.killLocal("SIGKILL");
    writeFileSync(sb.paths.pid, `${await deadPid()}\n`);
    // Its holder is gone: cleared at once.
    writeFileSync(`${sb.paths.pid}.takeover`, `${await deadPid()}\n`);
    await sb.hello();
    assert.deepEqual(localPids(sb.home), [sb.localPid()]);
  });

  // Fails if a mutex whose holder is alive but stuck (over 60 s) blocks every later process.
  it("a takeover mutex held over 60 s by a live process is cleared", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    await sb.killLocal("SIGKILL");
    writeFileSync(sb.paths.pid, `${await deadPid()}\n`);
    writeFileSync(`${sb.paths.pid}.takeover`, `${bystander(t)}\n`);
    setAge(`${sb.paths.pid}.takeover`, 61_000);
    await sb.hello();
    assert.deepEqual(localPids(sb.home), [sb.localPid()]);
  });

  // Regression guard (the race window is too narrow to hit reliably, so this also passes
  // without the lock): two processes started together leave exactly one running.
  it("of two processes started together, exactly one keeps running", async (t) => {
    for (let i = 0; i < 3; i++) {
      const sb = new Sandbox(t);
      const a = runLocal(t, sb);
      const b = runLocal(t, sb);
      const survivor = await Promise.race([
        exitOf(a, 60000).then(() => b),
        exitOf(b, 60000).then(() => a),
      ]);
      await until(() => sb.localPidOrNull() === survivor.pid);
      await until(() => statSync(sb.paths.socket, { throwIfNoEntry: false })?.isSocket() === true);
      assert.deepEqual(
        localPids(sb.home),
        [survivor.pid],
        `run ${i}: one process, the one in local.pid`,
      );
      const conn = await sb.raw();
      await conn.hello();
      assert.ok(alive(survivor.pid as number), `run ${i}: survivor serves`);
      conn.close();
    }
  });
});
