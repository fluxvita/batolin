import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  type Stats,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";
import { main } from "../src/cli/main.ts";
import { slowStart } from "../src/cli/notices.ts";
import { LocalUnavailable } from "../src/client.ts";
import { checkOwnSocket, UnsafeFileError } from "../src/files.ts";
import { stopLocalProcess } from "../src/local/stop.ts";
import {
  alive,
  connect,
  environmentOf,
  HELLO,
  LOCAL_MAIN,
  localPids,
  ps,
  Sandbox,
  sleep,
} from "./helpers.ts";

describe("local process and client", () => {
  // Fails if a client does not start the local process, or the directory / socket are not
  // owner-only.
  it("the first client starts the local process; 0700 directory, 0600 socket", async (t) => {
    const sb = new Sandbox(t);
    const reply = await sb.hello();
    assert.deepEqual(reply["caller"], { kind: "operator", line: "default" });
    assert.ok(alive(sb.localPid()));
    assert.equal(statSync(sb.home).mode & 0o777, 0o700);
    assert.equal(statSync(sb.paths.socket).mode & 0o777, 0o600);
  });

  // Fails if concurrent clients race into more than one local process, or any client errors.
  it("20 concurrent clients start exactly one local process", async (t) => {
    const sb = new Sandbox(t);
    const results = await Promise.all(Array.from({ length: 20 }, () => sb.spawn(HELLO).done));
    for (const r of results) assert.equal(r.code, 0, r.stderr);
    await sleep(200); // let any losing process finish exiting
    assert.deepEqual(localPids(sb.home), [sb.localPid()]);
  });

  // Fails if a client told not to start the local process starts one anyway.
  it("does not start the local process when autospawn is off", async (t) => {
    const sb = new Sandbox(t);
    await assert.rejects(connect(sb.home, { autospawn: false }), LocalUnavailable);
    assert.equal(sb.localPidOrNull(), null);
  });

  // Fails if pending requests hang when the local process goes away.
  it("pending requests fail when the connection drops", async (t) => {
    const sb = new Sandbox(t);
    const client = await connect(sb.home);
    await sb.killLocal("SIGKILL");
    await assert.rejects(client.request("status.get"), LocalUnavailable);
  });

  // Fails if SIGTERM leaves the socket or the lock behind.
  it("stops cleanly on SIGTERM", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    await sb.killLocal("SIGTERM");
    assert.equal(statSync(sb.paths.socket, { throwIfNoEntry: false }), undefined);
    assert.equal(sb.localPidOrNull(), null);
  });

  // Fails if the local process started by a client inherits the client's per-session host
  // variables or batolin integration variables (an instance's credential), loses variables
  // the user set (never cleared by prefix), or stays in the caller's process group.
  it("the started process is detached and does not inherit the caller's session", async (t) => {
    const sb = new Sandbox(t);
    // Written out here, not taken from env.ts, so a name dropped there is caught.
    const cleared = [
      "CLAUDECODE",
      "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_CODE_SESSION_ATTENDED",
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_PID",
      "CLAUDE_CODE_MESSAGING_SOCKET",
      "CLAUDE_CODE_MESSAGING_TOKEN",
      "CLAUDE_JOB_DIR",
      "CLAUDE_CODE_CHILD_NOTES_DIR",
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_CODE_EXECPATH",
      "CLAUDE_EFFORT",
      "AI_AGENT",
      "BATOLIN",
      "BATOLIN_LINE",
      "BATOLIN_SEAT",
      "BATOLIN_SOCKET",
      "BATOLIN_CREDENTIAL",
    ];
    assert.equal(cleared.length, 18);
    const session: Record<string, string> = Object.fromEntries(
      cleared.map((name) => [name, "from-session"]),
    );
    // The client finds the endpoint through BATOLIN_SOCKET, so give it a real one; the
    // started process must still not inherit it.
    session["BATOLIN_SOCKET"] = sb.paths.socket;
    const user = { CLAUDE_CONFIG_DIR: "/cfg", CLAUDE_CODE_USE_BEDROCK: "1" };
    const r = await sb.spawn(HELLO, { ...session, ...user }).done;
    assert.equal(r.code, 0, r.stderr);
    const pid = sb.localPid();
    const env = environmentOf(pid);
    for (const name of cleared) {
      assert.ok(!env.some((e) => e.startsWith(`${name}=`)), `${name} was inherited`);
    }
    assert.ok(env.includes("CLAUDE_CONFIG_DIR=/cfg"));
    assert.ok(env.includes("CLAUDE_CODE_USE_BEDROCK=1"));
    assert.ok(env.includes(`BATOLIN_HOME=${sb.home}`), "BATOLIN_HOME is kept");
    const pgid = Number.parseInt(ps(["-o", "pgid=", "-p", String(pid)]).trim(), 10);
    assert.equal(pgid, pid, "leads its own process group (setsid), apart from the caller's");
  });

  // Fails if a started process that cannot start leaves the client waiting out its full
  // timeout without the reason.
  it("a client reports why the started process did not start", async (t) => {
    const sb = new Sandbox(t);
    const saved = process.env["NODE_OPTIONS"];
    process.env["NODE_OPTIONS"] = "--require=/nonexistent/batolin-test-preload.cjs";
    t.after(() => {
      if (saved === undefined) delete process.env["NODE_OPTIONS"];
      else process.env["NODE_OPTIONS"] = saved;
    });
    const started = Date.now();
    await assert.rejects(connect(sb.home), (err: unknown) => {
      return (
        err instanceof LocalUnavailable &&
        /did not start: .*batolin-test-preload/s.test(err.message)
      );
    });
    assert.ok(Date.now() - started < 4000, "reported before the spawn timeout");
  });

  // Fails if a client that waited long enough does not say what to do: the process it (or here,
  // another client) started goes on coming up, and the same command then works.
  it("a local process long in coming up: the client says to run the command again", async (t) => {
    const sb = new Sandbox(t);
    // Another client is at starting one.
    writeFileSync(sb.paths.spawnLock, `${process.pid}\n`, { mode: 0o600 });
    await assert.rejects(
      connect(sb.home, { startWait: { ms: 20, aliveMs: 100 } }),
      (err: Error) =>
        err instanceof LocalUnavailable &&
        err.message.endsWith("it may still be starting: run the command again"),
    );
  });

  // Fails if there is no end to the wait: what holds the local process's lock lives on, and never
  // answers.
  it("waits no longer than its limit, whatever is alive", { timeout: 15_000 }, async (t) => {
    const sb = new Sandbox(t);
    writeFileSync(sb.paths.pid, `${process.pid}\n`, { mode: 0o600 });
    const connecting = connect(sb.home, { startWait: { ms: 20, aliveMs: 500 } });
    await assert.rejects(connecting, /did not come up within/);
  });

  /** Has every process started from here on run `code` first, if it is a local process. */
  const first = (t: TestContext, sb: Sandbox, code: string) => {
    const file = join(sb.home, "first.cjs");
    writeFileSync(file, `if (process.argv[1] === ${JSON.stringify(LOCAL_MAIN)}) { ${code} }`);
    const saved = process.env["NODE_OPTIONS"];
    process.env["NODE_OPTIONS"] = `${saved ?? ""} --require=${file}`;
    t.after(() => {
      if (saved === undefined) delete process.env["NODE_OPTIONS"];
      else process.env["NODE_OPTIONS"] = saved;
    });
  };
  /** Far past `ms` in each test below; a test that waits for `aliveMs` runs out of time. */
  const startWait = { ms: 50, aliveMs: 600_000 };

  // Fails if a client gives up on the process it started while that one is alive and starting.
  it("waits longer while the process it started is alive", async (t) => {
    const sb = new Sandbox(t);
    first(t, sb, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);");
    const told: number[] = [];
    const onSlowStart = (ms: number) => told.push(ms);
    (await connect(sb.home, { startWait, onSlowStart })).close();
    assert.equal(told.length, 1, "told once that it waits on");
    assert.ok((told[0] ?? 0) <= startWait.aliveMs - startWait.ms);
    // In time: nothing to tell.
    (await connect(sb.home, { startWait, onSlowStart })).close();
    assert.equal(told.length, 1);
  });

  // Fails if a person at a terminal is not told that it waits on, or a session, a pipe or a
  // program (--json) is.
  it("a wait that goes on is said at a terminal only", async () => {
    const said = async (isTTY: boolean, json: boolean) => {
      const out: string[] = [];
      const stderr = Object.assign(new PassThrough(), { isTTY });
      stderr.on("data", (d: Buffer) => out.push(d.toString()));
      slowStart(stderr, json).onSlowStart?.(14_980);
      await new Promise((r) => setImmediate(r));
      stderr.read();
      return out.join("");
    };
    assert.equal(
      await said(true, false),
      "batolin is still starting; waiting for it, 15 seconds more at most\n",
    );
    assert.equal(await said(false, false), "");
    assert.equal(await said(true, true), "");
  });

  // Fails if the command line does not pass it on. It takes the 5 seconds the wait is.
  it("a command at a terminal says that it waits on", async (t) => {
    const sb = new Sandbox(t);
    // Another client is at starting one, and does not get there.
    writeFileSync(sb.paths.spawnLock, `${process.pid}\n`, { mode: 0o600 });
    const stop = new AbortController();
    const stderr = Object.assign(new PassThrough(), { isTTY: true });
    let said = "";
    stderr.on("data", (d: Buffer) => {
      said += d.toString();
      stop.abort();
    });
    const io = { env: { BATOLIN_HOME: sb.home }, stdin: Readable.from([]), stderr };
    await main(["status"], { ...io, stdout: new PassThrough(), signal: stop.signal });
    assert.match(said, /^batolin is still starting; waiting for it, 15 seconds more at most\n/);
  });

  // Fails if a client waits on for a process it started that is gone without a word: its own
  // spawn lock, or anything else, taken for a start under way.
  // Sooner than the spawn lock counts as left over, which would end the wait as well.
  it("does not wait longer once the process it started is gone", { timeout: 15_000 }, async (t) => {
    const sb = new Sandbox(t);
    first(t, sb, "process.exit(0);");
    await assert.rejects(connect(sb.home, { startWait }), /did not come up within/);
  });

  // Fails if a client gives up while another client is at starting one (its lock), or while a
  // process holds the local process's lock and does not answer yet.
  for (const lock of ["spawnLock", "pid"] as const) {
    it(`waits longer while another start is seen (${lock})`, async (t) => {
      const sb = new Sandbox(t);
      writeFileSync(sb.paths[lock], `${process.pid}\n`, { mode: 0o600 });
      // The process that start is of, answering hello once it is up.
      const reply = { id: null, ok: true, v: 1, caller: { kind: "operator" }, limits: LIMITS };
      const up = createServer((c) => {
        c.on("error", () => {});
        c.once("data", () => c.write(`${JSON.stringify(reply)}\n`));
      });
      t.after(() => up.close());
      const later = setTimeout(() => up.listen(sb.paths.socket), 1000);
      t.after(() => clearTimeout(later));
      (await connect(sb.home, { startWait })).close();
    });
  }

  // Fails if a client connects through a symbolic link at batolin.sock (left by someone else
  // while the directory was looser), or the local process gives way to what answers there.
  it("refuses a symbolic link in place of the socket", async (t) => {
    const sb = new Sandbox(t);
    const other = realpathSync(mkdtempSync(join(tmpdir(), "bl-o-")));
    t.after(() => rmSync(other, { recursive: true, force: true }));
    let accepted = 0;
    const fake = createServer((s) => {
      accepted++;
      s.end(`${JSON.stringify({ rid: 1, ok: true, pid: 999999 })}\n`);
    });
    await new Promise<void>((resolve) => fake.listen(join(other, "s"), resolve));
    t.after(() => fake.close());
    symlinkSync(join(other, "s"), sb.paths.socket);
    for (const autospawn of [true, false]) {
      await assert.rejects(
        connect(sb.home, { autospawn }),
        (err: unknown) => err instanceof UnsafeFileError && /is a symbolic link/.test(err.message),
      );
    }
    const r = await sb.spawn(LOCAL_MAIN).done;
    assert.equal(r.code, 1, "refuses to start rather than giving way");
    assert.match(r.stderr, /refusing to start: .*batolin\.sock is a symbolic link/);
    // stop goes by the lock file only and never connects: nothing to stop here.
    assert.deepEqual(await stopLocalProcess(sb.home), {
      stopped: false,
      pid: null,
      reason: "not_running",
    });
    assert.equal(accepted, 0, "nothing connected to the foreign socket");
  });

  // Fails if a socket owned by someone else is accepted (simulated with another euid), or a
  // regular file is taken for a socket.
  it("refuses a socket that is not ours", async (t) => {
    const sb = new Sandbox(t);
    await sb.hello();
    const euid = process.geteuid?.() ?? 0;
    assert.equal(checkOwnSocket(sb.paths.socket), true);
    assert.throws(
      () => checkOwnSocket(sb.paths.socket, euid + 1),
      /is owned by uid .*refusing to connect/,
    );
    assert.equal(checkOwnSocket(join(sb.home, "nothing")), false);
    assert.throws(() => checkOwnSocket(sb.paths.log), /is not a socket/);
    linkSync(sb.paths.socket, join(sb.home, "second"));
    assert.throws(() => checkOwnSocket(sb.paths.socket), /has 2 hard links; refusing to connect/);
    await assert.rejects(connect(sb.home), /has 2 hard links/);
  });

  // Fails if a socket with no link left (being removed or renamed into place while a local
  // process starts or stops) is refused instead of read as "nothing usable here yet": a client
  // polling for a starting local process would then fail. More links stay refused.
  it("a socket with no link left is nothing usable yet; two links are still refused", () => {
    const euid = process.geteuid?.() ?? 0;
    const socket = (nlink: number) => () =>
      ({ isSymbolicLink: () => false, isSocket: () => true, uid: euid, nlink }) as unknown as Stats;
    assert.equal(checkOwnSocket("/x", euid, socket(0)), false);
    assert.equal(checkOwnSocket("/x", euid, socket(1)), true);
    assert.throws(
      () => checkOwnSocket("/x", euid, socket(2)),
      /has 2 hard links; refusing to connect/,
    );
  });

  // Fails if stop signals the pid reported over a socket in a directory that fails its check.
  it("stop refuses an unsafe data directory", async (t) => {
    const sb = new Sandbox(t);
    let accepted = 0;
    const fake = createServer((s) => {
      accepted++;
      s.end(`${JSON.stringify({ rid: 2, ok: true, pid: 999999 })}\n`);
    });
    await new Promise<void>((resolve) => fake.listen(sb.paths.socket, resolve));
    t.after(() => fake.close());
    chmodSync(sb.home, 0o777);
    await assert.rejects(stopLocalProcess(sb.home), /has mode 0777/);
    chmodSync(sb.home, 0o700);
    assert.equal(accepted, 0);
  });
});
