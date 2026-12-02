import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Client, LocalUnavailable, RequestError } from "../src/client.ts";
import { checkOwnSocket, UnsafeFileError } from "../src/files.ts";
import { stopLocalProcess } from "../src/local/stop.ts";
import { MAX_FRAME_BYTES } from "../src/protocol/frame.ts";
import {
  alive,
  environmentOf,
  LOCAL_MAIN,
  localPids,
  PING,
  ps,
  Sandbox,
  sleep,
  until,
} from "./helpers.ts";

describe("local process and client", () => {
  // Fails if a client does not start the local process, or the directory / socket are not owner-only.
  it("the first client starts the local process; 0700 directory, 0600 socket", async (t) => {
    const sb = new Sandbox(t);
    const reply = await sb.ping();
    assert.equal(reply["ok"], true);
    assert.equal(reply["pid"], sb.localPid());
    assert.ok(alive(sb.localPid()));
    assert.equal(statSync(sb.home).mode & 0o777, 0o700);
    assert.equal(statSync(sb.paths.socket).mode & 0o777, 0o600);
  });

  // Fails if concurrent clients race into more than one local process, or any client errors.
  it("20 concurrent clients start exactly one local process", async (t) => {
    const sb = new Sandbox(t);
    const results = await Promise.all(Array.from({ length: 20 }, () => sb.spawn(PING).done));
    for (const r of results) assert.equal(r.code, 0, r.stderr);
    await sleep(200); // let any losing process finish exiting
    assert.deepEqual(localPids(sb.home), [sb.localPid()]);
  });

  // Fails if replies are not paired with their requests, or an error reply resolves.
  it("pairs replies with requests and rejects error replies", async (t) => {
    const sb = new Sandbox(t);
    const client = await Client.connect(sb.home);
    t.after(() => client.close());
    const [a, b, c] = await Promise.allSettled([
      client.request("ping"),
      client.request("no-such-request"),
      client.request("ping"),
    ]);
    assert.equal(a.status === "fulfilled" && a.value["pid"], sb.localPid());
    assert.ok(b.status === "rejected" && b.reason instanceof RequestError);
    assert.equal(b.status === "rejected" && (b.reason as RequestError).code, "bad_request");
    assert.equal(c.status === "fulfilled" && c.value["ok"], true);
  });

  // Fails if a client told not to start the local process starts one anyway.
  it("does not start the local process when autospawn is off", async (t) => {
    const sb = new Sandbox(t);
    await assert.rejects(Client.connect(sb.home, { autospawn: false }), LocalUnavailable);
    assert.equal(sb.localPidOrNull(), null);
  });

  // Fails if pending requests hang when the local process goes away.
  it("pending requests fail when the connection drops", async (t) => {
    const sb = new Sandbox(t);
    const client = await Client.connect(sb.home);
    await sb.killLocal("SIGKILL");
    await assert.rejects(client.request("ping"), LocalUnavailable);
  });

  // Fails if any malformed input gets the wrong code, crashes the local process, or disturbs
  // other connections.
  it("malformed frames get stable error codes without hurting other connections", async (t) => {
    const sb = new Sandbox(t);
    await sb.ping();
    const bystander = await sb.raw();
    await bystander.hello();

    const noHello = await sb.raw();
    assert.equal((await noHello.request("ping"))["code"], "bad_request");

    const badVersion = await sb.raw();
    assert.equal((await badVersion.request("hello", { v: 99 }))["code"], "unsupported_version");
    await until(() => badVersion.closed);

    const notJson = await sb.raw();
    notJson.write("this is not json\n");
    assert.equal((await notJson.next())["code"], "bad_request");

    const huge = await sb.raw();
    huge.write(`{"type":"hello","pad":"${"x".repeat(MAX_FRAME_BYTES + 16)}"}\n`);
    assert.equal((await huge.next())["code"], "frame_too_large");
    await until(() => huge.closed);

    assert.equal((await bystander.request("ping"))["ok"], true);
    assert.ok(alive(sb.localPid()));
    for (const c of [bystander, noHello, notJson]) c.close();
  });

  // Fails if SIGTERM leaves the socket or the lock behind.
  it("stops cleanly on SIGTERM", async (t) => {
    const sb = new Sandbox(t);
    await sb.ping();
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
    const session = Object.fromEntries(cleared.map((name) => [name, "from-session"]));
    const user = { CLAUDE_CONFIG_DIR: "/cfg", CLAUDE_CODE_USE_BEDROCK: "1" };
    const r = await sb.spawn(PING, { ...session, ...user }).done;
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
    await assert.rejects(Client.connect(sb.home), (err: unknown) => {
      return (
        err instanceof LocalUnavailable &&
        /did not start: .*batolin-test-preload/s.test(err.message)
      );
    });
    assert.ok(Date.now() - started < 4000, "reported before the spawn timeout");
  });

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
        Client.connect(sb.home, { autospawn }),
        (err: unknown) => err instanceof UnsafeFileError && /is a symbolic link/.test(err.message),
      );
    }
    const r = await sb.spawn(LOCAL_MAIN).done;
    assert.equal(r.code, 1, "refuses to start rather than giving way");
    assert.match(r.stderr, /refusing to start: .*batolin\.sock is a symbolic link/);
    await assert.rejects(stopLocalProcess(sb.home), UnsafeFileError);
    assert.equal(accepted, 0, "nothing connected to the foreign socket");
  });

  // Fails if a socket owned by someone else is accepted (simulated with another euid), or a
  // regular file is taken for a socket.
  it("refuses a socket that is not ours", async (t) => {
    const sb = new Sandbox(t);
    await sb.ping();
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
    await assert.rejects(Client.connect(sb.home), /has 2 hard links/);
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
