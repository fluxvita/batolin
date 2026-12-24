import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { Client, NotLetThroughError } from "../src/client.ts";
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
      assert.match(e.message, /\(EACCES\).*sandbox/);
    }
    assert.equal(existsSync(sb.paths.spawnLock), false);
    assert.deepEqual(localPids(sb.home), []);
  });

  // As on a real computer: the command as a process of its own in macOS's sandbox. Fails if what is
  // said depends on how much the sandbox shuts off, or takes the time of a start; if a session in
  // Antigravity is not told what the person can do; or if another host's is told Antigravity's way.
  it("in macOS's sandbox: the cause, and in Antigravity the way out", {
    skip: process.platform !== "darwin",
  }, async (t) => {
    const sb = await listening(t);
    const dir = `(subpath ${JSON.stringify(sb.home)})`;
    const main = new URL("../src/cli/main.ts", import.meta.url).pathname;
    const run = (rules: string, session: Record<string, string>) =>
      spawnSync(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          `(version 1)(allow default)(deny network*)${rules}`,
          process.execPath,
          main,
          "status",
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
      assert.match(agy.stderr, /outside the sandbox.*command\(batolin\) with \/permissions/, rules);
      const other = run(rules, { CLAUDE_CODE_SESSION_ID: "s1" });
      assert.match(other.stderr, /unreachable: .*\(EPERM\).*sandbox/, rules);
      assert.doesNotMatch(other.stderr, /Antigravity/, rules);
    }
    assert.deepEqual(localPids(sb.home), []);
  });
});
