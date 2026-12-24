import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { Client, LocalUnavailable, NotLetThroughError } from "../src/client.ts";
import { assertNotRoot, localPids, Sandbox } from "./helpers.ts";

assertNotRoot();

// A command in a host's sandbox (Antigravity's runs commands in one by itself): the system refuses
// it batolin's socket, or its data directory, while a local process may well be running outside.

/** A socket of this user's that answers nobody, in a data directory of the test's own. */
async function listening(t: TestContext) {
  const sb = new Sandbox(t);
  const server = createServer(() => {});
  t.after(() => server.close());
  await new Promise<void>((r) => server.listen(sb.paths.socket, r));
  return sb;
}

describe("refused by the system", () => {
  // Fails if a socket that may not be connected to is taken for a local process that is not
  // running: another would be started, and its not coming up be said instead of the cause.
  it("the socket: said so, and nothing started", async (t) => {
    const sb = await listening(t);
    chmodSync(sb.paths.socket, 0o000);
    for (const autospawn of [true, false]) {
      const e = await Client.connect({ client: { kind: "cli" }, home: sb.home, autospawn }).catch(
        (x: unknown) => x,
      );
      assert.ok(e instanceof NotLetThroughError, String(e));
      assert.match(e.message, /no permission to connect to .*\(EACCES\)/);
      assert.ok(e.message.includes(sb.paths.socket));
      assert.doesNotMatch(e.message, /sandbox/);
    }
    assert.equal(existsSync(sb.paths.spawnLock), false);
    assert.deepEqual(localPids(sb.home), []);
  });

  // Fails if a data directory that cannot be made where the person may not write is put down to a
  // sandbox: its path is what helps.
  it("an ordinary permission: said with its path, no word of a sandbox", async (t) => {
    const sb = new Sandbox(t);
    const above = join(sb.home, "above");
    mkdirSync(above, { mode: 0o500 });
    const home = join(above, "home");
    const e = await Client.connect({ client: { kind: "cli" }, home }).catch((x: unknown) => x);
    assert.match(String(e), /cannot create the data directory .*above\/home: EACCES/);
    assert.doesNotMatch(String(e), /sandbox/);
  });

  // Fails if a data directory that may not be looked at, the one above it being shut, is taken for
  // one that is not there: `local stop` would say that nothing runs.
  it("a data directory out of sight is not a missing one", async (t) => {
    const sb = new Sandbox(t);
    const above = join(sb.home, "above");
    const home = join(above, "home");
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const asked = () =>
      Client.connect({ client: { kind: "cli" }, home, autospawn: false }).catch((x: unknown) => x);
    assert.match(String(await asked()), /the local process is not running/);
    chmodSync(above, 0o000);
    const e = await asked();
    chmodSync(above, 0o700);
    assert.match(String(e), /cannot resolve the data directory .*EACCES/);
    assert.ok(!(e instanceof LocalUnavailable));
  });

  // Fails if a socket left behind by a local process that is gone (nobody answers: ECONNREFUSED) is
  // said to be a sandbox's doing instead of a new one being started.
  it("a socket left behind is no sandbox: a local process is started", async (t) => {
    const sb = new Sandbox(t);
    const left = spawnSync(process.execPath, [
      "-e",
      "require('node:net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))",
      sb.paths.socket,
    ]);
    assert.equal(left.signal, "SIGKILL");
    assert.ok(existsSync(sb.paths.socket));
    const client = await Client.connect({ client: { kind: "cli" }, home: sb.home });
    t.after(() => client.close());
    const { pid } = (await client.request("local.status")) as { pid: number };
    assert.equal(pid, sb.localPid());
  });

  // As on a real computer: the command as a process of its own in macOS's sandbox. Fails if what is
  // said depends on how much the sandbox shuts off, or takes the time of a start; if a session in
  // Antigravity is not told what the person can do; or if another host's is told Antigravity's way.
  it("in macOS's sandbox: the cause, and in Antigravity the way out", {
    skip: process.platform !== "darwin",
  }, async (t) => {
    const sb = await listening(t);
    const dir = `(subpath ${JSON.stringify(sb.home)})`;
    // Whatever goes wrong here, nothing of the person's is written: HOME is the test's own, and the
    // sandbox refuses their real one too.
    const real = `(deny file-write* (subpath ${JSON.stringify(userInfo().homedir)}))`;
    const main = new URL("../src/cli/main.ts", import.meta.url).pathname;
    const run = (rules: string, session: Record<string, string>, ...argv: string[]) =>
      spawnSync(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          `(version 1)(allow default)(deny network*)${real}${rules}`,
          process.execPath,
          main,
          ...(argv.length === 0 ? ["status"] : argv),
        ],
        {
          env: { PATH: "/usr/bin:/bin", HOME: sb.home, BATOLIN_HOME: sb.home, ...session },
          encoding: "utf8",
          timeout: 20_000,
        },
      );
    for (const rules of ["", `(deny file-write* ${dir})`, `(deny file-read* file-write* ${dir})`]) {
      const agy = run(rules, { ANTIGRAVITY_CONVERSATION_ID: "c1" });
      assert.equal(agy.status, 4, `${rules}: ${agy.stderr}`);
      assert.match(agy.stderr, /unreachable: .*\(EPERM\).*sandbox/, rules);
      assert.match(agy.stderr, /own check allows it\. Do not open the sandbox/, rules);
      // Such a rule lets a redirection through too: what batolin prints, written into any file.
      assert.doesNotMatch(agy.stderr, /command\(|unsandboxed\(|\/permissions/, rules);
      // Its socket named by BATOLIN_SOCKET: it is in there on purpose.
      const own = run(rules, {
        ANTIGRAVITY_CONVERSATION_ID: "c1",
        BATOLIN_SOCKET: sb.paths.socket,
      });
      assert.match(own.stderr, /unreachable: .*\(EPERM\).*sandbox/, rules);
      assert.doesNotMatch(own.stderr, /Antigravity/, rules);
      const other = run(rules, { CLAUDE_CODE_SESSION_ID: "s1" });
      assert.match(other.stderr, /unreachable: .*\(EPERM\).*sandbox/, rules);
      assert.doesNotMatch(other.stderr, /Antigravity/, rules);
      // Fails if what it cannot reach is taken for not running: stopped already, or free to be
      // taken away.
      for (const argv of [
        ["local", "stop"],
        ["uninstall", "--yes"],
      ]) {
        const r = run(rules, {}, ...argv);
        assert.equal(r.status, 4, `${argv.join(" ")} ${rules}: ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /\(EPERM\).*sandbox/, `${argv.join(" ")} ${rules}`);
        assert.doesNotMatch(r.stdout, /not running/);
      }
    }
    assert.deepEqual(localPids(sb.home), []);
    // None running: one started in the same sandbox cannot listen, for the same cause.
    const none = new Sandbox(t);
    const r = run("", { BATOLIN_HOME: none.home, HOME: none.home });
    assert.equal(r.status, 4);
    assert.match(r.stderr, /\(EPERM\).*sandbox/);
    assert.deepEqual(localPids(none.home), []);
  });
});
