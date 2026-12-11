import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// account.add and account.remove (4.14, 4.13 "batolin account"; 0021): config.json's
// adapters.<host>.scan changed by the local process, and nothing else; and the commands.

/** A local process as runLocalProcess wires it; `config` written first (none: no config.json). */
async function serve(t: TestContext, config?: Record<string, unknown>) {
  const sb = new Sandbox(t, { config: config !== undefined });
  if (config !== undefined) {
    writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  }
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const op = await sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply())["ok"], true);
  const accounts = realpathSync(mkdtempSync(join(tmpdir(), "bl-acct-")));
  t.after(() => rmSync(accounts, { recursive: true, force: true }));
  return { sb, local, op, accounts };
}

const result = (r: Record<string, unknown>) => {
  assert.equal(r["ok"], true, JSON.stringify(r));
  return r["result"] as Record<string, unknown>;
};
const code = (r: Record<string, unknown>) => (r["error"] as Record<string, unknown>)?.["code"];
const env = (dir: string) => ({ host: "claude-code", env: { CLAUDE_CONFIG_DIR: dir } });
const fileOf = (home: string) => JSON.parse(readFileSync(join(home, "config.json"), "utf8"));

describe("account.add and account.remove", () => {
  // Fails if, with no config.json ever adopted, add does not create one with the entry (no
  // backup) and adopt it; or the same account (by real path, through a link) is added twice.
  it("no config.json: created with the entry; the same account once", async (t) => {
    const s = await serve(t);
    const work = join(s.accounts, "work");
    mkdirSync(work);
    assert.deepEqual(result(await s.op.request("account.add", env(work))), {
      changed: true,
      backup: null,
    });
    assert.deepEqual(fileOf(s.sb.home), {
      version: 1,
      adapters: { "claude-code": { scan: [{ CLAUDE_CONFIG_DIR: work }] } },
    });
    const status = result(await s.op.request("local.status"));
    assert.deepEqual(status["configured_accounts"], [
      { host: "claude-code", env: {} },
      { host: "claude-code", env: { CLAUDE_CONFIG_DIR: work } },
    ]);
    const link = join(s.accounts, "link");
    symlinkSync(work, link);
    assert.deepEqual(result(await s.op.request("account.add", env(link))), {
      changed: false,
      backup: null,
    });
  });

  // Fails if a valid config.json is not changed in scan alone (the rest, $comment included,
  // kept), backed up first; remove does not take the entry out (by real path); removing one not
  // there is not changed false; or the default account can be removed or is added to scan.
  it("a valid config.json: only scan changed, backed up; remove; the default stays", async (t) => {
    const original = {
      version: 1,
      $comment: "mine",
      seats: [],
      adapters: { "claude-code": { builtin: true, scan: [] } },
    };
    const s = await serve(t, original);
    const work = join(s.accounts, "work");
    mkdirSync(work);
    const added = result(await s.op.request("account.add", env(work)));
    assert.deepEqual(added, { changed: true, backup: join(s.sb.home, "config.json.bak") });
    assert.deepEqual(
      JSON.parse(readFileSync(join(s.sb.home, "config.json.bak"), "utf8")),
      original,
    );
    assert.deepEqual(fileOf(s.sb.home), {
      ...original,
      adapters: { "claude-code": { builtin: true, scan: [{ CLAUDE_CONFIG_DIR: work }] } },
    });
    const dflt = env(join(homedir(), ".claude"));
    assert.deepEqual(result(await s.op.request("account.add", dflt)), {
      changed: false,
      backup: null,
    });
    assert.equal(code(await s.op.request("account.remove", dflt)), "bad_request");
    assert.deepEqual(result(await s.op.request("account.remove", env(`${work}/`))), {
      changed: true,
      backup: join(s.sb.home, "config.json.bak"),
    });
    assert.deepEqual(fileOf(s.sb.home).adapters, { "claude-code": { builtin: true } });
    assert.deepEqual(result(await s.op.request("account.remove", env(work))), {
      changed: false,
      backup: null,
    });
  });

  // Fails if an invalid config.json is changed (it must be fixed first), a variable that is not
  // an account variable is taken, or a session may change accounts.
  it("refused: an invalid config.json, another variable, a session", async (t) => {
    const s = await serve(t, { version: 1, nope: 1 });
    const work = join(s.accounts, "work");
    mkdirSync(work);
    assert.equal(code(await s.op.request("account.add", env(work))), "bad_request");
    assert.deepEqual(fileOf(s.sb.home), { version: 1, nope: 1 }, "left as it was");
    const fine = await serve(t, { version: 1 });
    assert.equal(
      code(await fine.op.request("account.add", { host: "claude-code", env: { PATH: work } })),
      "bad_request",
    );
    const session = await fine.sb.raw();
    t.after(() => session.close());
    await session.helloReply({ pid: 999_999_999 });
    assert.equal(code(await session.request("account.add", env(work))), "not_allowed");
  });
});

describe("batolin account", () => {
  async function cli(argv: string[], e: NodeJS.ProcessEnv) {
    const out: string[] = [];
    const err: string[] = [];
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    stderr.on("data", (d: Buffer) => err.push(d.toString()));
    const c = await main(argv, { env: e, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
    await new Promise((r) => setImmediate(r));
    return { code: c, stdout: out.join(""), stderr: err.join("") };
  }

  // Fails if account add does not take the directory in (its real path into scan) and install
  // its hook, account ls does not list it with its hook, or account rm does not take it out.
  it("add (scan and hook), ls, rm", async (t) => {
    const s = await serve(t, { version: 1 });
    const home = join(s.accounts, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    const bin = join(home, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "batolin"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const e = { BATOLIN_HOME: s.sb.home, HOME: home, PATH: `${bin}:/usr/bin:/bin` };
    const work = join(s.accounts, "work");
    mkdirSync(work);
    const added = await cli(["account", "add", work, "--yes"], e);
    assert.equal(added.code, EXIT.ok, added.stderr);
    assert.match(added.stdout, new RegExp(`batolin looks for sessions in ${work} now`));
    assert.deepEqual(fileOf(s.sb.home).adapters["claude-code"].scan, [{ CLAUDE_CONFIG_DIR: work }]);
    assert.ok(readFileSync(join(work, "settings.json"), "utf8").includes("hook claude-code"));
    const ls = await cli(["account", "ls"], e);
    assert.equal(ls.code, EXIT.ok, ls.stderr);
    assert.match(ls.stdout, new RegExp(`${work} +installed +listed`));
    assert.match(ls.stdout, /\.claude +default +not installed/);
    const rm = await cli(["account", "rm", work, "--yes"], e);
    assert.equal(rm.code, EXIT.ok, rm.stderr);
    assert.equal(fileOf(s.sb.home).adapters["claude-code"].scan, undefined);
    assert.ok(
      !readFileSync(join(work, "settings.json"), "utf8").includes("hook claude-code"),
      "its hook taken out",
    );
  });
});
