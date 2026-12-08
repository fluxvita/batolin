// `batolin --version` (4.13): the command line's own version, a global option taken wherever it
// is before `--`, never connecting to or starting the local process.

import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { VERSION } from "../src/version.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

async function run(argv: string[], home: string) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(
    argv,
    { env: { BATOLIN_HOME: home }, stdin: Readable.from([]), stdout, stderr },
    COMMANDS,
  );
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

// Fails if --version does not print the command line's version and exit 0, is not taken after a
// command (as a global option) or in JSON with --json, or starts or reaches the local process:
// with none running, the data directory must be left as it was (no socket, no lock, no log).
test("--version: the command line's own, without the local process", async (t) => {
  const sb = new Sandbox(t);
  const before = readdirSync(sb.home).sort();
  const plain = await run(["--version"], sb.home);
  assert.deepEqual(plain, { code: EXIT.ok, stdout: `batolin ${VERSION}\n`, stderr: "" });
  const after = await run(["status", "--version"], sb.home);
  assert.equal(after.code, EXIT.ok);
  assert.equal(after.stdout, `batolin ${VERSION}\n`, "a global option, after a command too");
  const json = await run(["--version", "--json"], sb.home);
  assert.deepEqual(JSON.parse(json.stdout), { version: VERSION });
  assert.deepEqual(readdirSync(sb.home).sort(), before, "the local process never started");
});
