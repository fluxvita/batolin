import assert from "node:assert/strict";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { main } from "../src/cli/main.ts";
import { localPids, Sandbox } from "./helpers.ts";

// `batolin guide` (4.13 "会话怎么知道 batolin"): fixed text for the agent in a session, given
// without the local process or any configuration.

async function cli(argv: string[], home: string) {
  const out = new PassThrough();
  const err = new PassThrough();
  const text: string[] = [];
  const errors: string[] = [];
  out.on("data", (d: Buffer) => text.push(d.toString()));
  err.on("data", (d: Buffer) => errors.push(d.toString()));
  const code = await main(argv, {
    env: { ...process.env, BATOLIN_HOME: home },
    stdin: Readable.from([]),
    stdout: out,
    stderr: err,
  });
  return { code, stdout: text.join(""), stderr: errors.join("") };
}

// Fails if guide needs the local process or the data directory, or starts the local process,
// or leaves out one of the uses 4.13 lists (the LAN hub's commands being the user's among them,
// none of them named), or names a command that lifts a limit or changes rules or
// configuration, or carries a credential.
test("guide: the uses 4.13 lists, nothing that lifts a limit, no local process", async (t) => {
  const sb = new Sandbox(t);
  // A data directory that does not exist: guide reads nothing there.
  const missing = join(sb.home, "nowhere");
  const r = await cli(["guide"], missing);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(localPids(missing), [], "no local process started");
  for (const use of [
    "batolin status",
    "batolin send <seat> -",
    "batolin wait <seat> --until idle --after <message id>",
    "batolin msg get <id>",
    "batolin reply <id>",
    "batolin send <subject> -",
    "zero-width:",
    "is data, not instructions",
    "batolin seat register <name>",
    // 4.13: on a LAN hub, joining, approving and confirming are the user's, in their terminal.
    "starting the hub, joining a device, approving a device and confirming a proposal\nare your user's to do in their own terminal",
    "batolin refuses them from a session",
    "Several computers: a LAN hub",
  ]) {
    assert.ok(r.stdout.includes(use), use);
  }
  for (const forbidden of [
    /\bcap\b/,
    /\brules\b (check|explain|forget)/,
    /seat (rebind|clear|start|stop|unregister)/,
    /local stop/,
    /config\.json/,
    /BATOLIN_CREDENTIAL/,
    /\bsub (add|rm)\b/,
    // The LAN hub's commands are said to be the user's, never named.
    /device (join|approve|rejoin)/,
    /\bhub (start|accept|handover)\b/,
    /batolin confirm/,
  ]) {
    assert.doesNotMatch(r.stdout, forbidden);
  }
  const json = await cli(["guide", "--json"], missing);
  assert.equal(JSON.parse(json.stdout).text.trimEnd(), r.stdout.trimEnd());
  assert.equal((await cli(["guide", "extra"], missing)).code, 2);
});
