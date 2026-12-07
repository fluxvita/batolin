import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { commandEnv } from "../src/adapters/claude-code/launch.ts";
import { main } from "../src/cli/main.ts";
import {
  adapterPidsWhere,
  environmentOf,
  localPids,
  removeTree,
  Sandbox,
  sleep,
  TEST_CLAUDE_CONFIG_DIR,
  TEST_HOME,
  until,
} from "./helpers.ts";

// The tests never reach the user's own host sessions through the adapter that comes with batolin
// (4.13): a local process a command autospawns in a Sandbox starts no adapter (config.json has
// builtin false), and where one is started anyway (no config.json) it sees only an empty Claude
// configuration directory.

/** Runs the CLI in-process, as a person would; a local process is autospawned for `home`. */
async function cli(argv: string[], home: string) {
  const out = new PassThrough();
  const err = new PassThrough();
  const text: string[] = [];
  out.on("data", (d: Buffer) => text.push(d.toString()));
  err.on("data", (d: Buffer) => text.push(d.toString()));
  const code = await main(argv, {
    env: { ...process.env, BATOLIN_HOME: home },
    stdin: Readable.from([]),
    stdout: out,
    stderr: err,
  });
  return { code, text: text.join("") };
}

// Fails if a local process the CLI autospawns in a Sandbox starts the Claude Code adapter.
test("autospawned by the CLI in a Sandbox: no adapter started", async (t) => {
  const sb = new Sandbox(t);
  const r = await cli(["line", "ls"], sb.home);
  assert.equal(r.code, 0, r.text);
  await until(() => localPids(sb.home).length === 1, 10_000);
  // Long enough for a started adapter to show up in the process table.
  await sleep(1_500);
  assert.deepEqual(
    adapterPidsWhere((h) => h === sb.home),
    [],
  );
  assert.match(readFileSync(sb.paths.log, "utf8"), /adapter claude-code: builtin is false/);
});

// Fails if an adapter started without config.json (the default, builtin true) can see the
// user's Claude sessions: its environment must point at the empty directories, and the host
// lists nothing there.
test("no config.json: the adapter started sees only an empty Claude directory", async (t) => {
  const sb = new Sandbox(t, { config: false });
  // A `claude` first on PATH for the local process autospawned below, so the adapter is started
  // whether or not this machine has Claude Code (it is not started while `claude` is missing).
  // It answers the version and an empty list; the check at the end uses the real one.
  const realPath = process.env["PATH"] ?? "";
  const bin = mkdtempSync(join(tmpdir(), "bl-bin-"));
  t.after(() => removeTree(bin));
  writeFileSync(
    join(bin, "claude"),
    '#!/bin/sh\ncase "$1" in --version) echo "2.1.330 (Claude Code)";; *) echo "[]";; esac\n',
  );
  chmodSync(join(bin, "claude"), 0o755);
  process.env["PATH"] = `${bin}:${realPath}`;
  t.after(() => {
    process.env["PATH"] = realPath;
  });
  const r = await cli(["line", "ls"], sb.home);
  assert.equal(r.code, 0, r.text);
  await until(() => adapterPidsWhere((h) => h === sb.home).length === 1, 15_000);
  const [pid] = adapterPidsWhere((h) => h === sb.home);
  const env = new Map(
    environmentOf(pid as number).map((e) => [
      e.slice(0, e.indexOf("=")),
      e.slice(e.indexOf("=") + 1),
    ]),
  );
  assert.equal(env.get("CLAUDE_CONFIG_DIR"), TEST_CLAUDE_CONFIG_DIR);
  assert.equal(env.get("HOME"), TEST_HOME);
  // The environment the adapter runs its host commands with for the default account: its own
  // base variables only (CLAUDE_CONFIG_DIR is an account variable, left out for the default),
  // so HOME is what keeps it off the user's sessions.
  const own: Record<string, string> = {};
  for (const [k, v] of env) if (k !== "CLAUDE_CONFIG_DIR") own[k] = v;
  const hostEnv = commandEnv(own);
  assert.equal(hostEnv["HOME"], TEST_HOME);
  assert.equal(hostEnv["CLAUDE_CONFIG_DIR"], undefined);
  // What the host lists in that environment, as the adapter asks it: nothing.
  let listed: unknown = [];
  try {
    listed = JSON.parse(
      execFileSync("claude", ["agents", "--json", "--all"], {
        // The real claude, if this machine has one.
        env: { ...hostEnv, PATH: realPath },
        encoding: "utf8",
        timeout: 30_000,
      }),
    );
  } catch (error) {
    // No claude on this machine: nothing to list.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  assert.deepEqual(listed, []);
});
