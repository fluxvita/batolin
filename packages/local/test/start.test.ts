import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import {
  candidates,
  expandHome,
  homeAccounts,
  localProcess,
  startCommand,
} from "../src/cli/commands/start.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { LocalUnavailable } from "../src/client.ts";
import { CLI_ENTRY, readHookEntry } from "../src/hook-entry.ts";
import { localParts } from "../src/local/process.ts";
import { VERSION } from "../src/version.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// batolin start (4.13; 0021), with a temporary HOME: the accounts it finds and takes in, the
// current line and its rules, the check; refusals.

async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-starthome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // The in-process local process takes the default account from its own home directory
  // (4.14 config_dir): the same throwaway one as the command line's here.
  const before = process.env["HOME"];
  process.env["HOME"] = home;
  t.after(() => {
    process.env["HOME"] = before;
  });
  mkdirSync(join(home, ".claude", "projects"), { recursive: true });
  // A second account in a usual place (found, not taken in by default) and one elsewhere.
  mkdirSync(join(home, ".claude-accounts", "work", "projects"), { recursive: true });
  mkdirSync(join(home, ".claude-notes"), { recursive: true });
  // Links to account-like directories: never followed.
  const linked = join(home, "linked-account");
  mkdirSync(join(linked, "projects"), { recursive: true });
  symlinkSync(linked, join(home, ".claude-link"));
  symlinkSync(linked, join(home, ".claude-accounts", "via-link"));
  const elsewhere = join(home, "accounts", "side");
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(elsewhere, ".claude.json"), "{}");
  const env: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" };
  return { sb, home, elsewhere, env };
}

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

describe("batolin start", () => {
  // Fails if the directories that look like accounts (~/.claude and below .claude*, with
  // projects/ or .claude.json) are not found, or others are.
  it("homeAccounts: what looks like an account", async (t) => {
    const s = await serve(t);
    assert.deepEqual(homeAccounts(s.home), [
      join(s.home, ".claude"),
      join(s.home, ".claude-accounts", "work"),
    ]);
  });

  // Fails if --yes does not take in the default account (its hook installed), leaves a guessed
  // one out, sets the line given as the current line with its default rules file, or --json is
  // not the shape 4.13 gives.
  it("--yes: the default account, the line, the check", async (t) => {
    const s = await serve(t);
    const r = await cli(["start", "--yes", "--line", "proj", "--json"], s.env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    const json = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(json).sort(), ["accounts", "doctor", "line", "local"]);
    const byDir = new Map(json.accounts.map((a: { config_dir: string }) => [a.config_dir, a]));
    assert.deepEqual(byDir.get(join(s.home, ".claude")), {
      host: "claude-code",
      config_dir: join(s.home, ".claude"),
      found_by: "default",
      selected: true,
      scan: "unchanged",
      hook: "added",
    });
    const work = byDir.get(join(s.home, ".claude-accounts", "work")) as Record<string, unknown>;
    assert.deepEqual([work["found_by"], work["selected"], work["hook"]], ["home", false, null]);
    assert.ok(
      readFileSync(join(s.home, ".claude", "settings.json"), "utf8").includes("hook claude-code"),
    );
    assert.equal(json.line, "proj");
    assert.ok(existsSync(join(s.sb.home, "lines", "proj", "rules.json")));
    const status = await cli(["local", "status", "--json"], s.env);
    assert.equal(
      JSON.parse(status.stdout).current_line,
      "proj",
      `${r.stdout}\n---\n${status.stdout}\n${status.stderr}`,
    );
  });

  // Fails if --account does not take that account in (scan and hook), or the accounts found are
  // still looked for then.
  it("--account: that one taken in, nothing more looked for", async (t) => {
    const s = await serve(t);
    const r = await cli(
      ["start", "--yes", "--account", s.elsewhere, "--line", "proj", "--json"],
      s.env,
    );
    const json = JSON.parse(r.stdout);
    const side = json.accounts.find((a: { config_dir: string }) => a.config_dir === s.elsewhere);
    assert.deepEqual(
      [side.found_by, side.selected, side.scan, side.hook],
      ["given", true, "added", "added"],
    );
    assert.ok(!json.accounts.some((a: { found_by: string }) => a.found_by === "home"));
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.deepEqual(config.adapters["claude-code"].scan, [{ CLAUDE_CONFIG_DIR: s.elsewhere }]);
  });

  // Fails if, not in a terminal and without --yes, it is not a usage error, or a session may
  // run it, or it does not take the disabled mark away.
  it("refused: no terminal without --yes, a session; the disabled mark taken away", async (t) => {
    const s = await serve(t);
    assert.equal((await cli(["start"], s.env)).code, EXIT.usage);
    const session = await cli(["start", "--yes"], { ...s.env, CLAUDE_CODE_SESSION_ID: "x" });
    assert.equal(session.code, EXIT.error);
    assert.match(session.stderr, /for operators, not sessions .*CLAUDE_CODE_SESSION_ID/);
    writeFileSync(join(s.sb.home, "disabled"), "");
    const r = await cli(["start", "--yes", "--line", "proj"], s.env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    assert.equal(existsSync(join(s.sb.home, "disabled")), false);
    assert.match(r.stdout, /batolin was disabled: enabled again/);
  });
});

describe("batolin start: a local process of another version", () => {
  /** A ctx whose connections answer local.status with the versions given, in turn. */
  /** `probe`: the version a connection that starts nothing finds (null: none running). */
  function ctxWith(t: TestContext, versions: string[], probe: string | null = null) {
    const sb = new Sandbox(t);
    const asked: string[] = [];
    let n = 0;
    const client = (version: string) => ({
      caller: { kind: "operator", line: "default" },
      request: async (op: string) => {
        asked.push(op);
        return op === "local.status" ? { version } : {};
      },
      close: () => {},
    });
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      signal: new AbortController().signal,
      connect: async (o: { autospawn?: boolean } = {}) => {
        if (o.autospawn === false) {
          if (probe === null) throw new LocalUnavailable("not running");
          return client(probe);
        }
        return client(versions[Math.min(n++, versions.length - 1)] as string);
      },
    } as unknown as CommandContext;
    return { sb, ctx, asked };
  }

  // Fails if one of another version is not stopped and started again from this command line,
  // the fixed hook entry not pointed at this command line before the stop, or a version still
  // different afterwards not an error.
  // Fails if the hook entry is pointed at this command line after local.stop rather than
  // before, a version a hook started meanwhile (through that entry) is waited out until the
  // deadline, or an entry left unpointed (unsafe) is not said.
  it("the entry before the stop; one a hook started meanwhile; an unsafe entry", async (t) => {
    const race = ctxWith(t, ["0.0.1"], VERSION);
    const deps = {
      stopWaitMs: 10_000,
      writeEntry: () => {
        race.asked.push("writeEntry");
        return { unsafe: null };
      },
    };
    const started = Date.now();
    const r = await localProcess(race.ctx, race.sb.home, deps, () => {});
    assert.equal(r.replaced, true);
    assert.ok(Date.now() - started < 5_000, "not waited out");
    assert.deepEqual(race.asked.slice(0, 3), ["local.status", "writeEntry", "local.stop"]);
    const unsafe = ctxWith(t, ["0.0.1", VERSION]);
    const said: string[] = [];
    await localProcess(
      unsafe.ctx,
      unsafe.sb.home,
      { stopWaitMs: 1000, writeEntry: () => ({ unsafe: "/tmp/x is writable by others" }) },
      (x) => said.push(x),
    );
    assert.ok(said.some((x) => /hook entry was not pointed at this batolin \(\/tmp\/x/.test(x)));
  });

  // Fails if the disabled mark is taken away before the local process is up: one that cannot
  // be started (exit 4) must leave batolin disabled.
  it("no local process: the disabled mark stays", async (t) => {
    const sb = new Sandbox(t);
    writeFileSync(join(sb.home, "disabled"), "");
    const ctx = {
      env: { BATOLIN_HOME: sb.home, HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      json: false,
      signal: new AbortController().signal,
      connect: async () => {
        throw new LocalUnavailable("cannot start");
      },
    } as unknown as CommandContext;
    await assert.rejects(
      startCommand().run(ctx, { values: { yes: true }, positionals: [] }) as Promise<number>,
      LocalUnavailable,
    );
    assert.ok(existsSync(join(sb.home, "disabled")));
  });

  it("replaced; the hook entry first; still different: an error", async (t) => {
    const ok = ctxWith(t, ["0.0.1", VERSION]);
    const said: string[] = [];
    const r = await localProcess(ok.ctx, ok.sb.home, { stopWaitMs: 1000 }, (s) => said.push(s));
    assert.equal(r.replaced, true);
    assert.deepEqual(ok.asked, ["local.status", "local.stop", "local.status"]);
    assert.deepEqual(readHookEntry(ok.sb.home), {
      node: realpathSync(process.execPath),
      main: realpathSync(CLI_ENTRY),
    });
    assert.match(said[0] ?? "", /runs version 0\.0\.1; replacing it/);
    const bad = ctxWith(t, ["0.0.1", "0.0.2"]);
    await assert.rejects(
      localProcess(bad.ctx, bad.sb.home, { stopWaitMs: 1000 }, () => {}),
      /runs version 0\.0\.2, not/,
    );
    const same = ctxWith(t, [VERSION]);
    assert.equal((await localProcess(same.ctx, same.sb.home, {}, () => {})).replaced, false);
  });
});

describe("batolin start in a terminal", () => {
  // Fails if, asked once, a number does not change whether that account is taken in, a path does
  // not add one, Enter does not go on, or the line answered is not the current line.
  it("numbers change the selection, a path adds one; the line asked for", async (t) => {
    const s = await serve(t);
    const stdin = new PassThrough();
    (stdin as unknown as { isTTY: boolean }).isTTY = true;
    // 2: the guessed .claude-accounts/work; then a path not found; Enter; the line.
    stdin.end(`2\n${s.elsewhere}\n\nproj2\n`);
    const out: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const code = await main(["start", "--json"], {
      env: s.env,
      stdin,
      stdout,
      stderr: new PassThrough(),
    });
    await new Promise((r) => setImmediate(r));
    assert.ok(code === EXIT.ok || code === EXIT.problems, String(code));
    const json = JSON.parse(out.join("").trim().split("\n").at(-1) as string);
    const pick = (dir: string) =>
      json.accounts.find((a: { config_dir: string }) => a.config_dir === dir) as Record<
        string,
        unknown
      >;
    assert.deepEqual(
      [pick(join(s.home, ".claude-accounts", "work"))["selected"], pick(s.elsewhere)["found_by"]],
      [true, "given"],
    );
    assert.equal(json.line, "proj2");
  });
});

describe("batolin start: the accounts listed", () => {
  // Fails if the accounts the resident processes run as are not selected by default, the
  // guessed ones are, --account does not replace looking, or ~ is not the home directory.
  it("resident selected, guessed not; --account instead; ~", async (t) => {
    const s = await serve(t);
    const resident = join(s.home, "elsewhere-resident");
    mkdirSync(resident);
    const status = {
      configured_accounts: [{ host: "claude-code", env: {} }],
      resident_processes: [{ host: "claude-code", host_env: { CLAUDE_CONFIG_DIR: resident } }],
    };
    const found = candidates(status, [], s.home).accounts.map((a) => [a.found_by, a.selected]);
    assert.deepEqual(found, [
      ["default", true],
      ["resident", true],
      ["home", false],
    ]);
    const given = candidates(status, [s.elsewhere], s.home).accounts.map((a) => a.found_by);
    assert.deepEqual(given, ["default", "given"]);
    // The default account is the local process's (config_dir), not this HOME's.
    const theirs = candidates(
      { configured_accounts: [{ host: "claude-code", env: {}, config_dir: s.elsewhere }] },
      [],
      s.home,
    ).accounts[0];
    assert.deepEqual([theirs?.found_by, theirs?.config_dir], ["default", s.elsewhere]);
    assert.equal(expandHome("~/x", "/h"), "/h/x");
    assert.equal(expandHome("a/~", "/h"), "a/~");
  });

  // Fails if --account takes in a directory that is not there (it must be a usage error with
  // nothing done), or one that does not look like an account is not marked.
  it("--account: not there refused; not account-like marked", async (t) => {
    const s = await serve(t);
    const r = await cli(
      ["start", "--yes", "--account", join(s.home, "typo"), "--line", "p"],
      s.env,
    );
    assert.equal(r.code, EXIT.usage);
    assert.match(r.stderr, /this directory does not exist/);
    const plain = join(s.home, "plain");
    mkdirSync(plain);
    const ok = await cli(["start", "--yes", "--account", "~/plain", "--line", "p"], s.env);
    assert.match(
      ok.stdout,
      new RegExp(`${plain}: taken in; hook \\w+ \\(does not look like an account directory\\)`),
    );
  });
});

describe("batolin start in a terminal: paths typed", () => {
  // Fails if a typed ~ is not the home directory, a directory not there is taken in, or one that
  // does not look like an account is taken in without a second yes (or refused with one).
  it("~ expanded; not there refused; not account-like asked again", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, "plain"));
    mkdirSync(join(s.home, "plain2"));
    const stdin = new PassThrough();
    (stdin as unknown as { isTTY: boolean }).isTTY = true;
    stdin.end("~/nope\n~/plain\ny\n~/plain2\n\n\nproj\n");
    const out: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    await main(["start", "--json"], { env: s.env, stdin, stdout, stderr: new PassThrough() });
    await new Promise((r) => setImmediate(r));
    const json = JSON.parse(out.join("").trim().split("\n").at(-1) as string);
    const dirs = json.accounts.map((a: { config_dir: string }) => a.config_dir);
    assert.ok(dirs.includes(join(s.home, "plain")), "taken in after a second yes");
    assert.ok(!dirs.includes(join(s.home, "plain2")), "not without it");
    assert.ok(!dirs.includes(join(s.home, "nope")), "not there");
  });
});
