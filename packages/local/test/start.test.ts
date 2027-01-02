import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { declaration as dshDeclaration } from "../src/adapters/dsh/declaration.ts";
import { PLUGIN_SINCE } from "../src/adapters/dsh/plugin-files.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import { decline, isDeclined } from "../src/cli/commands/several.ts";
import {
  candidates,
  expandHome,
  homeAccounts,
  localProcess,
  startCommand,
} from "../src/cli/commands/start.ts";
import { main } from "../src/cli/main.ts";
import { startWords } from "../src/cli/words/start.ts";
import { LocalUnavailable, RequestError } from "../src/client.ts";
import { CLI_ENTRY, readHookEntry, writeHookEntry } from "../src/hook-entry.ts";
import { readHosts } from "../src/local/host-exe.ts";
import { localParts } from "../src/local/process.ts";
import { compareVersions } from "../src/semver.ts";
import { VERSION } from "../src/version.ts";
import {
  alive,
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  until,
  writeFileSync,
} from "./helpers.ts";
import { onTerminal } from "./pty.ts";
import { NO_PROCESSES, TEST_COMMANDS } from "./test-commands.ts";

assertNotRoot();

// batolin start (4.13; 0021), with a temporary HOME: the accounts it finds and takes in, the
// current line and its rules, the check; refusals.

async function serve(
  t: TestContext,
  /** Whether start is to ask about batolin's commands (4.13): else as answered No before. */
  { asks = false }: { asks?: boolean } = {},
) {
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
  // A terminal here is English unless a test says otherwise, whatever this computer is set to.
  const env: NodeJS.ProcessEnv = {
    ...{ BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin", BATOLIN_LANG: "en" },
  };
  const answered = [
    join(home, ".claude"),
    join(home, ".claude-accounts", "work"),
    elsewhere,
  ].concat(["mine", "plain", ".claude-more"].map((d) => join(home, d)));
  if (!asks) {
    const text = JSON.stringify({ version: 1, allow_batolin_asked: answered });
    writeFileSync(join(sb.home, "start.json"), text, { mode: 0o600 });
  }
  return { sb, home, elsewhere, env };
}

/** A profile as dsh leaves one: with its package.json. */
function dshProfile(dshHome: string, name: string): void {
  const dir = join(dshHome, "profiles", name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), "{}");
}

async function cli(argv: string[], env: NodeJS.ProcessEnv) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, TEST_COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

const WORDS = { w: startWords("en"), x: startWords("en"), out: "en" as const };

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
    assert.deepEqual(Object.keys(json).sort(), [
      ...["accounts", "default_left", "doctor", "hosts", "line", "local"],
    ]);
    // Each builtin host looked for (4.13 step 2): what was found depends on this machine, the
    // shape does not.
    assert.deepEqual(Object.keys(json.hosts).sort(), [
      "antigravity",
      "claude-code",
      "codex",
      "dsh",
      "opencode",
    ]);
    for (const h of Object.values(json.hosts) as { exe: unknown; tried: unknown }[]) {
      assert.ok(h.exe === null || typeof h.exe === "string");
      assert.ok(Array.isArray(h.tried));
    }
    const byDir = new Map(json.accounts.map((a: { config_dir: string }) => [a.config_dir, a]));
    assert.deepEqual(byDir.get(join(s.home, ".claude")), {
      host: "claude-code",
      config_dir: join(s.home, ".claude"),
      found_by: "default",
      selected: true,
      scan: "unchanged",
      hook: "added",
      skill: "added",
      allowed: null,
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
    assert.deepEqual(config.adapters["claude-code"].env, { CLAUDE_CONFIG_DIR: s.elsewhere });
  });

  // Fails if, not in a terminal and without --yes, it is not a usage error; a session may run
  // it without --yes, or while batolin is disabled (the mark must stay: a message could
  // otherwise undo the person's uninstall); or an operator's does not take the mark away.
  it("--yes; a session not while disabled; the disabled mark taken away", async (t) => {
    const s = await serve(t);
    assert.equal((await cli(["start"], s.env)).code, EXIT.usage);
    const bySession = await cli(["start"], { ...s.env, CLAUDE_CODE_SESSION_ID: "x" });
    assert.equal(bySession.code, EXIT.usage, "a session: --yes, also in a terminal");
    const reg = await cli(["seat", "register", "dev", "--json"], s.env);
    const seat = { ...s.env, BATOLIN_CREDENTIAL: JSON.parse(reg.stdout).credential as string };
    writeFileSync(join(s.sb.home, "disabled"), "");
    // With the local process running, the connection decides who the caller is.
    const refused = await cli(["start", "--yes"], seat);
    assert.equal(refused.code, EXIT.error, refused.stderr);
    assert.match(refused.stderr, /not_allowed: batolin was disabled on purpose/);
    assert.equal(existsSync(join(s.sb.home, "disabled")), true, "the mark stays");
    const r = await cli(["start", "--yes", "--line", "proj"], s.env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    assert.equal(existsSync(join(s.sb.home, "disabled")), false);
    assert.match(r.stdout, /batolin was disabled: enabled again/);
  });
});

describe("batolin start run by a session on a new computer", () => {
  // Fails if an Agent installing batolin for its person is stopped or told of a failure because
  // the line's rules file is not a session's to have written, or the file is written after all;
  // or the first seat on the line does not bring it.
  it("goes through; the rules file comes with the line's first seat", async (t) => {
    const s = await serve(t);
    const env = { ...s.env, CLAUDE_CODE_SESSION_ID: "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c" };
    const r = await cli(["start", "--yes", "--line", "proj"], env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /default line: proj \(its rules file is written with its first seat\)/);
    assert.doesNotMatch(r.stdout + r.stderr, /not_allowed|could not be written/);
    const file = join(s.sb.home, "lines", "proj", "rules.json");
    assert.equal(existsSync(file), false);
    assert.ok(readFileSync(join(s.home, ".claude", "settings.json"), "utf8").includes("hook"));
    const status = JSON.parse((await cli(["local", "status", "--json"], s.env)).stdout);
    assert.equal(status.current_line, "proj");
    const reg = await cli(["seat", "register", "proj:dev"], env);
    assert.equal(reg.code, EXIT.ok, reg.stderr);
    assert.equal(existsSync(file), true);
  });
});

describe("batolin start --account on a new computer (#1278)", () => {
  const configOf = (s: Awaited<ReturnType<typeof serve>>) => {
    const text = readFileSync(join(s.sb.home, "config.json"), "utf8");
    const { env, scan } = JSON.parse(text).adapters["claude-code"];
    return { ...(env !== undefined && { env }), ...(scan !== undefined && { scan }) };
  };
  const claude = (s: Awaited<ReturnType<typeof serve>>) => join(s.home, ".claude");
  const go = async (s: Awaited<ReturnType<typeof serve>>, ...argv: string[]) => {
    const r = await cli(["start", "--yes", "--line", "default", "--json", ...argv], s.env);
    return { ...r, json: JSON.parse(r.stdout) as Record<string, unknown> };
  };

  // Fails if anything is written into the default account, it counts as taken in, nobody is told,
  // or the next start or hook install takes it in after all.
  it("only those named: ~/.claude is left as it is, and stays so", async (t) => {
    const s = await serve(t);
    const work = join(s.home, ".claude-accounts", "work");
    const before = readdirSync(claude(s), { recursive: true });
    const r = await go(s, "--account", s.elsewhere, "--account", work);
    assert.deepEqual(dirsOf(r.json), [s.elsewhere, work]);
    assert.equal(r.json["default_left"], claude(s));
    const of = (dir: string) => ({ CLAUDE_CONFIG_DIR: dir });
    const written = { env: of(s.elsewhere), scan: [of(work)] };
    assert.deepEqual(configOf(s), written);
    for (const argv of [[], ["--account", work]]) {
      const again = await go(s, ...argv);
      assert.ok(!dirsOf(again.json).includes(claude(s)), JSON.stringify(argv));
    }
    assert.equal((await cli(["hook", "install", "--yes"], s.env)).code, EXIT.ok);
    assert.deepEqual(configOf(s), written);
    assert.deepEqual(readdirSync(claude(s), { recursive: true }), before);
    const doctor = await cli(["doctor", "--json"], s.env);
    assert.ok(!doctor.stdout.includes(`${claude(s)}/settings.json`), doctor.stdout);
  });

  // Fails if a person is not told that it was left, or how to take it in.
  it("said at the end", async (t) => {
    const s = await serve(t);
    const r = await cli(["start", "--yes", "--line", "proj", "--account", s.elsewhere], s.env);
    const said = /~\/\.claude was left as it is\. To take it in: batolin account add ~\/\.claude/;
    assert.match(r.stdout + r.stderr, said);
  });

  // Fails if an account taken in before goes because another is named.
  it("taken in before: it stays", async (t) => {
    const s = await serve(t);
    await go(s);
    const r = await go(s, "--account", s.elsewhere);
    assert.deepEqual(dirsOf(r.json), [claude(s), s.elsewhere]);
    assert.equal(r.json["default_left"], null);
    assert.deepEqual(configOf(s), { scan: [{ CLAUDE_CONFIG_DIR: s.elsewhere }] });
  });

  /** start while a Claude Code session of the account `dir` runs: `--yes`, or in `term`. */
  const whileRuns = async (
    s: Awaited<ReturnType<typeof serve>>,
    dir: string,
    { argv = [], term }: { argv?: string[]; term?: ReturnType<typeof terminal> } = {},
  ) => {
    const uid = process.getuid?.() ?? 0;
    const claudeRuns = { ppid: 1, uid, start: null, exe: "claude", args: "claude" };
    const commands = TEST_COMMANDS.map((c) =>
      c.name === "start"
        ? startCommand({
            ...NO_PROCESSES,
            processes: async () => new Map([[101, claudeRuns]]),
            readEnv: async () => ({ env: { CLAUDE_CONFIG_DIR: dir }, certain: true }),
          })
        : c,
    );
    const stdout = term?.stdout ?? new PassThrough();
    const out: string[] = [];
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const env = { ...s.env, NO_COLOR: "1" };
    const io = { env, stdin: term?.stdin ?? Readable.from([]), stdout, stderr: new PassThrough() };
    await main(
      ["start", "--json", ...(term === undefined ? ["--yes"] : []), ...argv],
      io,
      commands,
    );
    await new Promise((r) => setImmediate(r));
    const text = out.join("");
    return dirsOf(JSON.parse(text.slice(text.lastIndexOf('{"local"'))));
  };

  // Fails if the account left alone, or one taken out, comes in by itself at the next start, because
  // a session of it happens to run; or if it cannot be had again once it is asked for.
  it("left alone or taken out: not taken in for a session that runs", async (t) => {
    const s = await serve(t);
    const before = readdirSync(claude(s), { recursive: true });
    const work = join(s.home, ".claude-accounts", "work");
    await go(s, "--account", s.elsewhere);
    assert.deepEqual(await whileRuns(s, work), [s.elsewhere, work], "one not decided about is");
    assert.deepEqual(await whileRuns(s, claude(s)), [s.elsewhere, work]);
    const other = join(s.home, ".claude-more");
    mkdirSync(join(other, "projects"), { recursive: true });
    const named = await whileRuns(s, claude(s), { argv: ["--account", other] });
    assert.deepEqual(named, [s.elsewhere, work, other]);
    // In a terminal it is in the list, not marked, and Enter leaves it so.
    mkdirSync(join(s.home, ".claude-new", "projects"), { recursive: true });
    const term = terminal();
    const run = whileRuns(s, claude(s), { term });
    await term.type("Add a path", KEY.enter);
    assert.deepEqual(await run, [s.elsewhere, work, other]);
    assert.match(term.out(), /◻ ~\/\.claude \(/);
    assert.deepEqual(readdirSync(claude(s), { recursive: true }), before);
    assert.equal((await cli(["account", "add", claude(s), "--yes"], s.env)).code, EXIT.ok);
    assert.ok((await whileRuns(s, claude(s))).includes(claude(s)), "asked for, it is in");
    for (const dir of [claude(s), work]) {
      assert.equal((await cli(["account", "rm", dir, "--yes"], s.env)).code, EXIT.ok);
      assert.deepEqual((await whileRuns(s, dir)).includes(dir), false, dir);
    }
  });

  // Fails if what was taken in before is told by its hooks alone: a settings.json kept elsewhere, and
  // linked, gets none, and the account would go at the next start; or if hooks a person took out do so.
  it("taken in before, and no hooks in it: it stays", async (t) => {
    for (const linked of [true, false]) {
      const s = await serve(t);
      const settings = join(claude(s), "settings.json");
      if (linked) {
        writeFileSync(join(s.home, "kept.json"), "{}");
        symlinkSync(join(s.home, "kept.json"), settings);
      }
      await go(s);
      if (!linked) {
        const out = ["hook", "uninstall", "--config-dir", claude(s), "--yes"];
        const r = await cli(out, s.env);
        assert.match(r.stderr, /is still taken in, and batolin start puts its hooks back/);
      }
      assert.ok(!existsSync(settings) || !readFileSync(settings, "utf8").includes("hook claude"));
      const r = await go(s, "--account", s.elsewhere);
      assert.equal(r.json["default_left"], null, String(linked));
      assert.deepEqual(configOf(s), { scan: [{ CLAUDE_CONFIG_DIR: s.elsewhere }] });
    }
  });

  // Fails if the first one named is not taken in after all, and the default account is, though it is
  // said to have been left.
  it("the first that is taken in goes in its place", async (t) => {
    const s = await serve(t);
    const work = join(s.home, ".claude-accounts", "work");
    const term = terminal();
    const argv = ["--line", "p", "--account", s.elsewhere, "--account", work];
    const run = startIn(s, term, argv);
    await term.type("Add a path", KEY.space + KEY.enter);
    const { json } = await run;
    assert.deepEqual(dirsOf(json), [work]);
    assert.deepEqual(configOf(s), { env: { CLAUDE_CONFIG_DIR: work } });
    assert.equal(json?.["default_left"], claude(s));
  });

  // Fails if it is said to have been left as it is without a look at it afterwards.
  it("changed meanwhile, by whomever: not said to be as it was", async (t) => {
    const s = await serve(t);
    const term = terminal();
    const run = startIn(s, term, ["--line", "p", "--account", s.elsewhere]);
    await term.type("Add a path", "");
    writeFileSync(join(claude(s), "settings.json"), "{}");
    term.stdin.write(KEY.enter);
    const { json } = await run;
    assert.deepEqual(dirsOf(json), [s.elsewhere]);
    assert.equal(json?.["default_left"], null);
  });

  // Fails if none could be taken in, and it is said that the default account was left, as if the rest
  // had gone well; or the next start, which it asks for, takes the default account in.
  it("none taken in: said so", async (t) => {
    const s = await serve(t);
    const term = terminal();
    const before = readdirSync(claude(s), { recursive: true });
    const run = startIn(s, term, ["--line", "p", "--account", s.elsewhere], undefined, false);
    await term.type("Add a path", KEY.space + KEY.enter);
    await run;
    assert.match(term.out(), /None of the accounts named with --account was taken in/);
    assert.doesNotMatch(term.out(), /was left as it is|take part in batolin/);
    // Once more, as it says: it is the first time still.
    const again = await go(s, "--account", s.elsewhere);
    assert.deepEqual(dirsOf(again.json), [s.elsewhere]);
    assert.equal(again.json["default_left"], claude(s));
    assert.deepEqual(configOf(s), { env: { CLAUDE_CONFIG_DIR: s.elsewhere } });
    assert.deepEqual(readdirSync(claude(s), { recursive: true }), before);
  });

  // Fails if naming the default account beside another leaves it out.
  it("named itself: taken in", async (t) => {
    const s = await serve(t);
    const r = await go(s, "--account", s.elsewhere, "--account", claude(s));
    assert.deepEqual(dirsOf(r.json).sort(), [claude(s), s.elsewhere].sort());
    assert.equal(r.json["default_left"], null);
  });

  // Fails if the seats that go on using the account are not told of before it goes.
  it("account rm of it: the seats that name no account are listed", async (t) => {
    const s = await serve(t);
    await go(s, "--account", s.elsewhere, "--account", claude(s));
    const seat = ["seat", "add", "default:aide", "--host", "claude-code", "--cwd", s.home, "--yes"];
    const added = await cli(seat, s.env);
    assert.equal(added.code, EXIT.ok, added.stderr);
    assert.doesNotMatch(added.stdout + added.stderr, /not taken in here/);
    const r = await cli(["account", "rm", claude(s), "--yes"], s.env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stderr, /go on using \S+\.claude, and its quota: default:aide\./);
    assert.deepEqual(configOf(s), { env: { CLAUDE_CONFIG_DIR: s.elsewhere } });
    assert.ok(!readFileSync(join(claude(s), "settings.json"), "utf8").includes("batolin"));
    // Out, and a seat that would use it all the same: said before it is declared.
    const more = await cli(seat.with(2, "default:other"), s.env);
    assert.equal(more.code, EXIT.ok, more.stderr);
    assert.match(
      more.stdout + more.stderr,
      /\.claude \(the host's own\), which is not taken in here/,
    );
  });
});

describe("batolin start: a session known only once connected", () => {
  // Fails if a session the local process recognises (its environment has no session variables,
  // and no local process ran before start started one) may take the disabled mark away: the
  // person's uninstall would be undone by a message. The mark must stay, start refused.
  it("disabled: refused after connecting, the mark kept, the started process stopped", async (t) => {
    const sb = new Sandbox(t);
    writeFileSync(join(sb.home, "disabled"), "");
    const asked: string[] = [];
    // Stands for the local process this start brought up: it must be stopped again.
    const started = spawn("sleep", ["30"], { stdio: "ignore" });
    t.after(() => started.kill("SIGKILL"));
    const gone = new Promise((r) => started.once("exit", r));
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      json: false,
      language: async () => "en",
      emit: () => {},
      signal: new AbortController().signal,
      connect: async (o: { autospawn?: boolean } = {}) => {
        // None running before: the first look finds nothing, so the environment decides.
        if (o.autospawn === false) throw new LocalUnavailable("not running");
        return {
          caller: { kind: "unclaimed", line: "default" },
          request: async (op: string) => {
            asked.push(op);
            return op === "local.status" ? { version: VERSION, pid: started.pid } : {};
          },
          close: () => {},
        };
      },
    } as unknown as CommandContext;
    await assert.rejects(
      startCommand(NO_PROCESSES).run(ctx, {
        values: { yes: true },
        positionals: [],
      }) as Promise<unknown>,
      (e: unknown) => e instanceof RequestError && e.code === "not_allowed",
    );
    assert.equal(existsSync(join(sb.home, "disabled")), true, "the mark stays");
    const stopped = await Promise.race([gone.then(() => true), until5s()]);
    assert.equal(stopped, true, "the local process it started was stopped");
    assert.deepEqual(
      asked.filter((op) => op !== "local.status"),
      [],
      "nothing asked of it",
    );
  });
});

/** False after five seconds. */
const until5s = () => new Promise<boolean>((r) => setTimeout(() => r(false), 5000));

describe("batolin start: a local process of another version", () => {
  /** A ctx whose connections answer local.status with the versions given, in turn. */
  /** `probe`: the version a connection that starts nothing finds (null: none running). */
  function ctxWith(t: TestContext, versions: string[], probe: string | null = null, pid?: number) {
    const sb = new Sandbox(t);
    const asked: string[] = [];
    let n = 0;
    const client = (version: string) => ({
      caller: { kind: "operator", line: "default" },
      request: async (op: string) => {
        asked.push(op);
        return op === "local.status" ? { version, pid } : {};
      },
      close: () => {},
    });
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      language: async () => "en",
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
    // Hold setTimeout so localProcess cannot sleep through stopWaitMs; it must take the new version at once.
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let guard: ReturnType<typeof setTimeout> | undefined;
    let r: Awaited<ReturnType<typeof localProcess>>;
    try {
      r = await Promise.race([
        localProcess(race.ctx, race.sb.home, deps, () => {}, WORDS),
        new Promise<never>((_, reject) => {
          guard = realSetTimeout(() => reject(new Error("not waited out")), 5_000);
        }),
      ]);
    } finally {
      if (guard !== undefined) realClearTimeout(guard);
      t.mock.timers.reset();
    }
    assert.equal(r.replaced, true);
    // The entry's change recorded before it is made (4.13 "接入命令").
    assert.deepEqual(race.asked.slice(0, 4), [
      "local.status",
      "setup.record",
      "writeEntry",
      "local.stop",
    ]);
    for (const [language, says] of [
      ["en", /hook entry was not pointed at this batolin \(\/tmp\/x is owned by uid 7\)/],
      ["zh", /hook 的入口没能指向这个 batolin（\/tmp\/x 属于别的用户（uid 7））/],
    ] as const) {
      const unsafe = ctxWith(t, ["0.0.1", VERSION]);
      const said: string[] = [];
      await localProcess(
        unsafe.ctx,
        unsafe.sb.home,
        {
          stopWaitMs: 1000,
          writeEntry: () => ({ unsafe: { path: "/tmp/x", how: "owned", uid: "7" } }),
        },
        (x) => said.push(x),
        { w: startWords(language), x: startWords(language), out: language },
      );
      assert.match(said.join("\n"), says);
    }
  });

  // Fails if the new version is started while the old one's process is still there, its socket
  // gone but the store perhaps not closed; or if one that does not exit is waited for for ever.
  it("the old one's process waited for, not only its socket", async (t) => {
    const lingering = (ms: number) => {
      const child = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${ms})`]);
      t.after(() => child.kill("SIGKILL"));
      return child.pid as number;
    };
    const pid = lingering(500);
    const ok = ctxWith(t, ["0.0.1", VERSION], null, pid);
    await localProcess(ok.ctx, ok.sb.home, { stopWaitMs: 20_000 }, () => {}, WORDS);
    assert.equal(alive(pid), false);
    const stuck = ctxWith(t, ["0.0.1", VERSION], null, lingering(60_000));
    await assert.rejects(
      localProcess(stuck.ctx, stuck.sb.home, { stopWaitMs: 300 }, () => {}, WORDS),
      /did not stop/,
    );
  });

  // Fails if start gives an old version less time to go than its own steps may take (about 20 s)
  // or than local stop does (4.13: 25 s), or has no limit.
  it("the old one given 25 s to stop", async (t) => {
    const old = ctxWith(t, ["0.0.1"], "0.0.1");
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let ended = "";
    const run = localProcess(old.ctx, old.sb.home, {}, () => {}, WORDS).then(
      () => {
        ended = "replaced";
      },
      (e: Error) => {
        ended = e.message;
      },
    );
    const pass = async (ms: number) => {
      for (let i = 0; i < ms; i += 100) {
        for (let k = 0; k < 5; k++) await new Promise((r) => setImmediate(r));
        t.mock.timers.tick(100);
      }
    };
    await pass(24_000);
    assert.equal(ended, "", "still waited for");
    await pass(3_000);
    assert.match(ended, /did not stop/);
    await run;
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
      language: async () => "en",
      signal: new AbortController().signal,
      connect: async () => {
        throw new LocalUnavailable("cannot start");
      },
    } as unknown as CommandContext;
    await assert.rejects(
      startCommand(NO_PROCESSES).run(ctx, {
        values: { yes: true },
        positionals: [],
      }) as Promise<number>,
      LocalUnavailable,
    );
    assert.ok(existsSync(join(sb.home, "disabled")));
  });

  it("replaced; the hook entry first; still different: an error", async (t) => {
    const ok = ctxWith(t, ["0.0.1", VERSION]);
    const said: string[] = [];
    const r = await localProcess(
      ok.ctx,
      ok.sb.home,
      { stopWaitMs: 1000 },
      (s) => said.push(s),
      WORDS,
    );
    assert.equal(r.replaced, true);
    assert.deepEqual(ok.asked, ["local.status", "setup.record", "local.stop", "local.status"]);
    assert.deepEqual(readHookEntry(ok.sb.home), {
      node: realpathSync(process.execPath),
      main: realpathSync(CLI_ENTRY),
    });
    assert.match(said[0] ?? "", /runs version 0\.0\.1; replacing it/);
    const bad = ctxWith(t, ["0.0.1", "0.0.2"]);
    await assert.rejects(
      localProcess(bad.ctx, bad.sb.home, { stopWaitMs: 1000 }, () => {}, WORDS),
      /runs version 0\.0\.2, not/,
    );
    const same = ctxWith(t, [VERSION]);
    assert.equal((await localProcess(same.ctx, same.sb.home, {}, () => {}, WORDS)).replaced, false);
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
      new RegExp(
        `${plain}: taken in; hook \\w+; skill \\w+ \\(does not look like an account directory\\)`,
      ),
    );
  });
});

/** A terminal for start: input and output marked as terminals, raw mode recorded. */
function terminal(o: { raw?: boolean } = {}) {
  const stdin = new PassThrough() as PassThrough & {
    isTTY: boolean;
    isRaw: boolean;
    setRawMode?: (raw: boolean) => void;
  };
  stdin.isTTY = true;
  stdin.isRaw = false;
  const modes: boolean[] = [];
  if (o.raw !== false) {
    stdin.setRawMode = (raw: boolean) => {
      modes.push(raw);
      stdin.isRaw = raw;
    };
  }
  const stdout = new PassThrough() as PassThrough & { isTTY: boolean };
  stdout.isTTY = true;
  let out = "";
  let seen = 0;
  stdout.on("data", (d: Buffer) => {
    out += d.toString();
  });
  return {
    stdin,
    stdout,
    modes,
    out: () => out,
    /** Waits until the output shows `text` past what was already matched, then types `keys`. */
    async type(text: string, keys: string) {
      await until(() => out.indexOf(text, seen) >= 0, 10_000);
      seen = out.indexOf(text, seen) + text.length;
      stdin.write(keys);
    },
  };
}

/** `p`, or a failure saying `what` after `ms`: a wrong start waits for keys forever. */
function within<T>(p: Promise<T>, what: string, ms = 8_000): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(what)), ms).unref()),
  ]);
}

const KEY = { up: "\x1b[A", down: "\x1b[B", space: " ", enter: "\r", ctrlC: "\x03", ctrlD: "\x04" };

/** Runs start in `term`, its last JSON output parsed (null without --json). */
async function startIn(
  s: Awaited<ReturnType<typeof serve>>,
  term: ReturnType<typeof terminal>,
  argv: string[],
  signal?: AbortSignal,
  asJson = true,
) {
  const code = await main(
    ["start", ...(asJson ? ["--json"] : []), ...argv],
    {
      env: { ...s.env, NO_COLOR: "1" },
      stdin: term.stdin,
      stdout: term.stdout,
      stderr: new PassThrough(),
      ...(signal === undefined ? {} : { signal }),
    },
    TEST_COMMANDS,
  );
  await new Promise((r) => setImmediate(r));
  // The JSON is last; a prompt answered without a raw terminal leaves no newline before it.
  const out = term.out();
  const at = out.lastIndexOf('{"local"');
  let json: Record<string, unknown> | null = null;
  try {
    json = at < 0 ? null : JSON.parse(out.slice(at));
  } catch {
    // Not JSON: gave up before the end.
  }
  return { code, json };
}

const dirsOf = (json: Record<string, unknown> | null) =>
  ((json?.["accounts"] ?? []) as { config_dir: string; selected: boolean }[])
    .filter((a) => a.selected)
    .map((a) => a.config_dir);

describe("batolin start in a terminal: the checklist", () => {
  // Fails if the arrow keys and space do not change what is taken in, Enter does not go on, the
  // line is not asked when never set (and set to what is typed), or the terminal is not left in
  // the mode it was in.
  it("down, space, Enter; the line asked once", async (t) => {
    const s = await serve(t);
    const term = terminal();
    const run = startIn(s, term, []);
    await term.type("Add a path", KEY.space + KEY.enter);
    await term.type("Pick a default line", "proj2\r");
    const { code, json } = await run;
    assert.ok(code === EXIT.ok || code === EXIT.problems, String(code));
    assert.ok(dirsOf(json).includes(join(s.home, ".claude-accounts", "work")));
    assert.equal(json?.["line"], "proj2");
    assert.equal(term.modes.at(-1), false, "the terminal restored");
    assert.match(term.out(), /Which Claude Code accounts should batolin work with\?/);
  });

  /** `permissions.allow` of an account under the home directory. */
  const allowIn = (home: string, dir: string) =>
    JSON.parse(readFileSync(join(home, dir, "settings.json"), "utf8")).permissions?.allow;
  const askedOf = (s: { sb: Sandbox }) =>
    JSON.parse(readFileSync(join(s.sb.home, "start.json"), "utf8")).allow_batolin_asked;
  const ASKS = "Let sessions run batolin's commands without asking you?";

  const pickedOf = (json: Record<string, unknown> | null) =>
    ((json?.["accounts"] ?? []) as Record<string, unknown>[])
      .filter((a) => a["selected"])
      .map((a) => a["config_dir"]);
  const declinedIn = (s: { sb: Sandbox }) =>
    JSON.parse(readFileSync(join(s.sb.home, "start.json"), "utf8")).declined;

  // Fails if, with the default account alone, Enter does not go on; if start, gone through once and
  // nothing new found since, asks of the accounts again; or if one found since is not asked about,
  // or one that is in already can be unmarked with it (0049).
  it("nothing new: one line and no question; one found since: asked", async (t) => {
    const s = await serve(t);
    rmSync(join(s.home, ".claude-accounts"), { recursive: true });
    const first = terminal();
    const run = startIn(s, first, ["--line", "p"]);
    await first.type("Add a path", KEY.enter);
    await within(run, "Enter alone did not go on");
    const second = terminal();
    await within(startIn(s, second, []), "start asked where nothing is new");
    assert.match(second.out(), /◇ {2}Claude Code {2}1 account taken in; batolin account add/);
    mkdirSync(join(s.home, ".claude-more", "projects"), { recursive: true });
    const third = terminal();
    const again = startIn(s, third, []);
    await third.type("Add a path", KEY.up + KEY.space + KEY.enter);
    assert.deepEqual(pickedOf((await again).json), [join(s.home, ".claude")]);
  });

  // Fails if an account a person did not mark is asked about at every start, or taken in by --yes
  // because a session runs in it; if giving up counts as an answer; if it is not listed again,
  // unmarked, with one found since; or if it is still one not wanted once it is taken in, there or
  // by account add (0049, start.json's `declined`).
  it("not wanted: kept, and not asked about again for its own sake", async (t) => {
    const s = await serve(t);
    const work = join(s.home, ".claude-accounts", "work");
    const gone = terminal();
    const up = startIn(s, gone, ["--line", "p"], undefined, false);
    await gone.type("Add a path", KEY.ctrlC);
    await up;
    assert.equal(declinedIn(s), undefined, "giving up is no answer");
    const first = terminal();
    const run = startIn(s, first, ["--line", "p"]);
    await first.type("Add a path", KEY.enter);
    await run;
    assert.deepEqual(declinedIn(s), { "claude-code": [work] });
    const second = terminal();
    await within(startIn(s, second, []), "asked about one that was not wanted");
    assert.match(second.out(), /1 account taken in, 1 found and not taken in; batolin account add/);
    const more = join(s.home, ".claude-more");
    mkdirSync(join(more, "projects"), { recursive: true });
    const third = terminal();
    const again = startIn(s, third, []);
    // The first of the two is `more`'s or `work`'s; each is unmarked, and one of them is chosen.
    await third.type("Add a path", KEY.space + KEY.enter);
    const [, chosen] = pickedOf((await again).json);
    const other = chosen === work ? more : work;
    assert.deepEqual(declinedIn(s), { "claude-code": [other] });
    // Named now, it is wanted: listed and marked, and not called one not taken in.
    const named = terminal();
    const given = startIn(s, named, ["--account", other], undefined, false);
    await named.type("Add a path", KEY.ctrlC);
    await given;
    assert.match(
      named.out(),
      new RegExp(`◼ ~/${other.slice(s.home.length + 1)} \\(added by you\\)`),
    );
    assert.doesNotMatch(named.out(), /not taken in/);
    const add = await cli(["account", "add", other, "--yes"], s.env);
    assert.equal(add.code, EXIT.ok, add.stderr);
    assert.deepEqual(declinedIn(s), {});
  });

  // Fails if whether batolin's commands run unasked is not asked apart from the list of accounts, what
  // it means and helps with is not said, No is not where Enter goes, or it is written anywhere; or if
  // it is asked again, but for an account taken in since (4.13, decision record 0041).
  it("batolin's commands: asked apart, once; No by Enter; again only of a new account", async (t) => {
    const s = await serve(t, { asks: true });
    const term = terminal();
    const run = startIn(s, term, ["--line", "p"], undefined, false);
    await term.type("Add a path", KEY.enter);
    await term.type(ASKS, KEY.enter);
    await term.type("Several computers used together?", KEY.enter);
    await run;
    const list = term.out().split(ASKS)[0] as string;
    assert.doesNotMatch(list, /also allow/);
    for (const said of [
      /Claude Code asks you before each of them/,
      /● No, keep asking \(default\)\n│ {2}○ Yes, in ~\/\.claude\n/,
      /Yes helps when sessions work while you are away/,
      /Change it at any time: batolin account allow-batolin/,
    ])
      assert.match(term.out(), said);
    assert.equal(allowIn(s.home, ".claude"), undefined);
    assert.deepEqual(askedOf(s), [join(s.home, ".claude")]);
    const again = terminal();
    const second = startIn(s, again, [], undefined, false);
    await second;
    const found = join(s.home, ".claude-new");
    mkdirSync(join(found, "projects"), { recursive: true });
    assert.doesNotMatch(again.out(), /without asking you/);
    const more = terminal();
    const third = startIn(s, more, [], undefined, false);
    await more.type("Add a path", KEY.down + KEY.space + KEY.enter);
    await more.type(ASKS, KEY.down + KEY.enter);
    await third;
    assert.match(more.out(), /Yes, in \S+\/\.claude-new\n/);
    // Asked in this run, with how to change it: not said again at its end.
    assert.doesNotMatch(more.out(), /run them without asking/);
    assert.deepEqual(allowIn(s.home, ".claude-new"), ["Bash(batolin:*)"]);
    assert.equal(allowIn(s.home, ".claude"), undefined);
    assert.deepEqual(askedOf(s), [join(s.home, ".claude")], "Yes is in the settings, not here");
  });

  // Fails if Yes does not allow them in every account asked about, or Choose in others than those
  // chosen; one allowed already is not shown so; or the count of the others is said wrong.
  it("batolin's commands: in all; or in those chosen", async (t) => {
    const s = await serve(t, { asks: true });
    const taken = KEY.space + KEY.enter;
    const choose = KEY.down + KEY.down + KEY.enter;
    const term = terminal();
    const run = startIn(s, term, ["--line", "p"]);
    await term.type("Add a path", taken);
    await term.type("Yes, in all 2 accounts", choose);
    await term.type("In which accounts?", KEY.down + KEY.space + KEY.enter);
    const { json } = await run;
    const allowed = ((json?.["accounts"] ?? []) as Record<string, unknown>[])
      .filter((a) => a["selected"])
      .map((a) => a["allowed"]);
    assert.deepEqual(allowed, [null, "added"]);
    assert.deepEqual(askedOf(s), [join(s.home, ".claude")]);
    rmSync(join(s.sb.home, "start.json"));
    mkdirSync(join(s.home, ".claude-more", "projects"), { recursive: true });
    const all = terminal();
    const second = startIn(s, all, ["--account", join(s.home, ".claude-more")], undefined, false);
    await all.type("Add a path", KEY.enter);
    await all.type("Yes, in the 2 accounts not allowed yet", choose);
    await all.type("(allowed already)", KEY.ctrlC);
    await second;
    assert.match(all.out(), /nothing done: you gave up/);
    assert.equal(existsSync(join(s.sb.home, "start.json")), false, "no answer");
    const yes = terminal();
    const third = startIn(s, yes, ["--account", join(s.home, ".claude-more")]);
    await yes.type("Add a path", KEY.enter);
    await yes.type("Yes, in the 2 accounts not allowed yet", KEY.down + KEY.enter);
    await third;
    for (const d of [".claude", ".claude-more", ".claude-accounts/work"])
      assert.deepEqual(allowIn(s.home, d), ["Bash(batolin:*)"], d);
  });

  // Fails if --allow-batolin does not hold for an account added in the list.
  it("--allow-batolin: an account added by its path too", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, "mine", "projects"), { recursive: true });
    const term = terminal();
    const run = startIn(s, term, ["--line", "p", "--allow-batolin"]);
    await term.type("Add a path", KEY.down + KEY.enter);
    await term.type("configuration directory", "~/mine\r");
    await term.type("Add a path", KEY.enter);
    const { json } = await run;
    assert.ok(dirsOf(json).includes(join(s.home, "mine")));
    const settings = readFileSync(join(s.home, "mine", "settings.json"), "utf8");
    assert.deepEqual(JSON.parse(settings).permissions?.allow, ["Bash(batolin:*)"]);
  });

  // Fails if a path added that does not exist is taken in, one that does not look like an account
  // is taken in without a yes, or Ctrl-C while adding a path does not go back to the list.
  it("Add a path: not there refused; asked again; Ctrl-C back to the list", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, "plain"));
    const term = terminal();
    const run = startIn(s, term, ["--line", "p"]);
    await term.type("Add a path", KEY.down + KEY.enter);
    await term.type("configuration directory", "~/nope\r");
    await term.type("does not exist", KEY.ctrlC);
    // Back on the list, still on "Add a path".
    await term.type("Add a path", KEY.enter);
    await term.type("configuration directory", "~/plain\r");
    await term.type("Take it in anyway?", KEY.down + KEY.enter);
    await term.type("Add a path", KEY.enter);
    const { json } = await run;
    const dirs = dirsOf(json);
    assert.ok(dirs.includes(join(s.home, "plain")), dirs.join());
    assert.ok(!dirs.includes(join(s.home, "nope")));
    assert.equal(term.modes.at(-1), false);
  });

  // Fails if Ctrl-C (or Ctrl-D) on the list does not give up with exit 0, or anything is written:
  // no account taken in, the current line not set.
  it("Ctrl-C or Ctrl-D on the list: nothing done, exit 0", async (t) => {
    for (const key of [KEY.ctrlC, KEY.ctrlD]) {
      const s = await serve(t);
      const term = terminal();
      const run = startIn(s, term, [], undefined, false);
      await term.type("Add a path", KEY.down + KEY.space + key);
      const { code } = await within(run, "start did not end once the person gave up");
      assert.equal(code, EXIT.ok);
      assert.match(term.out(), /nothing done: you gave up/);
      assert.equal(existsSync(join(s.home, ".claude", "settings.json")), false, "no hook");
      const status = await cli(["local", "status", "--json"], s.env);
      assert.equal(JSON.parse(status.stdout).current_line, null, "the line not set");
      assert.equal(term.modes.at(-1), false);
    }
  });

  // Fails if the input ending on the list does not give up (exit 0, nothing done).
  it("the input ending on the list: gives up", async (t) => {
    const s = await serve(t);
    const term = terminal();
    const run = startIn(s, term, [], undefined, false);
    await term.type("Add a path", "");
    term.stdin.end();
    const { code } = await run;
    assert.equal(code, EXIT.ok);
    assert.match(term.out(), /nothing done: you gave up/);
  });

  // Fails if a terminal on standard input alone (output redirected) counts as a terminal: it is
  // not one (4.13), so without --yes it is a usage error.
  it("output not a terminal: --yes needed", async (t) => {
    const s = await serve(t);
    const term = terminal();
    const code = await within(
      main(["start"], {
        env: s.env,
        stdin: term.stdin,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      }),
      "start took a redirected output for a terminal and waited for keys",
    );
    assert.equal(code, EXIT.usage);
  });

  // Fails if the input ending while a path is typed does not give up (exit 0, nothing done)
  // the way Ctrl-C there does not: Ctrl-C goes back to the list, the end of input gives up.
  it("the input ending while adding a path: gives up", async (t) => {
    const s = await serve(t);
    const term = terminal();
    const run = startIn(s, term, [], undefined, false);
    await term.type("Add a path", KEY.down + KEY.enter);
    await term.type("configuration directory", "");
    term.stdin.end();
    const { code } = await run;
    assert.equal(code, EXIT.ok);
    assert.match(term.out(), /nothing done: you gave up/);
    assert.equal(term.modes.at(-1), false);
  });

  // Fails if a signal (SIGINT, SIGTERM) while the list is up does not end start as interrupted
  // with the terminal restored first.
  it("a signal: interrupted, the terminal restored", async (t) => {
    const s = await serve(t);
    const term = terminal();
    const stop = new AbortController();
    const run = startIn(s, term, [], stop.signal);
    await until(() => term.out().includes("Add a path"), 10_000);
    stop.abort(new Error("SIGTERM"));
    const { code } = await run;
    assert.equal(code, 130, "interrupted");
    assert.deepEqual(term.modes, [true, false]);
  });

  // Fails if, without raw mode, each account is not asked with its selection as the default, or
  // the line is not asked.
  it("no raw mode: one question each", async (t) => {
    const s = await serve(t, { asks: true });
    const term = terminal({ raw: false });
    const run = startIn(s, term, []);
    await term.type("Take in", "y\n");
    await term.type("without asking you? Yes, in all 2 accounts? [y/N]", "\n");
    await term.type("Pick a default line [default]", "\n");
    const { json } = await run;
    assert.ok(dirsOf(json).includes(join(s.home, ".claude-accounts", "work")));
    assert.equal(json?.["line"], "default");
    assert.match(term.out(), /Yes helps when sessions work while you are away/);
    assert.equal(allowIn(s.home, ".claude"), undefined);
    assert.equal(askedOf(s).length, 2);
  });

  // Fails if a current line set before is asked again (it is only shown, with how to change it),
  // or --yes in a terminal with none set asks instead of setting default.
  it("the line: shown once set; --yes sets default without asking", async (t) => {
    const s = await serve(t);
    // Set, even to default: not asked again (only never set is asked).
    await cli(["line", "use", "default"], s.env);
    const term = terminal();
    const run = startIn(s, term, []);
    await term.type("Add a path", KEY.enter);
    const { json } = await within(run, "start asked for a current line that was set already");
    assert.equal(json?.["line"], "default");
    assert.doesNotMatch(term.out(), /Pick a default line/);
    const fresh = await serve(t);
    const yes = terminal();
    const r = await startIn(fresh, yes, ["--yes"]);
    assert.equal(r.json?.["line"], "default");
    assert.doesNotMatch(yes.out(), /Pick a default line/);
  });
});

describe("batolin start: dsh (4.11 dsh)", () => {
  const dshOf = (json: Record<string, unknown> | null) =>
    ((json?.["accounts"] ?? []) as Record<string, unknown>[]).find((a) => a["host"] === "dsh");

  // Fails if --yes takes dsh in (its adapter would start without the person choosing it), it is
  // not listed, unselected, once ~/.dsh is found, or it is listed when nothing of it is found.
  it("--yes: listed when found, never taken in; not listed when not found", async (t) => {
    const s = await serve(t);
    const none = await cli(["start", "--yes", "--json"], s.env);
    assert.equal(dshOf(JSON.parse(none.stdout)), undefined);
    mkdirSync(join(s.home, ".dsh"), { recursive: true });
    const r = await cli(["start", "--yes", "--json"], s.env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    assert.equal(dshOf(JSON.parse(r.stdout))?.["selected"], false);
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.equal(config.adapters?.dsh, undefined, "not taken in");
  });

  // Fails if answering yes for dsh does not take its default account in (adapters.dsh, which
  // starts its adapter).
  it("chosen: its default account taken in", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, ".dsh"), { recursive: true });
    const term = terminal({ raw: false });
    const run = startIn(s, term, []);
    await term.type("Take in", "n\n");
    await term.type("Should batolin work with dsh too? [y/N]", "y\n");
    await term.type("Pick a default line", "\n");
    const { json } = await run;
    assert.equal(dshOf(json)?.["scan"], "added");
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.notEqual(config.adapters?.dsh, undefined);
  });
});

describe("batolin start: Codex", () => {
  const codexOf = (json: Record<string, unknown> | null) =>
    ((json?.["accounts"] ?? []) as Record<string, unknown>[]).find((a) => a["host"] === "codex");
  const configOf = (s: Awaited<ReturnType<typeof serve>>) =>
    JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));

  // Fails if --yes takes ~/.codex in, or it is not listed, unselected, once it is there.
  it("--yes: ~/.codex listed when found, never taken in", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, ".codex"));
    const r = await cli(["start", "--yes", "--json"], s.env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    const found = codexOf(JSON.parse(r.stdout));
    assert.deepEqual([found?.["selected"], found?.["found_by"]], [false, "default"]);
    assert.equal(configOf(s).adapters?.codex, undefined);
  });

  // Fails if choosing it does not take the default account in, or takes dsh in with it.
  it("chosen: its default account taken in, no other host's", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, ".codex"));
    const term = terminal({ raw: false });
    const run = startIn(s, term, []);
    await term.type("Take in", "n\n");
    await term.type("Should batolin work with Codex too? [y/N]", "y\n");
    await term.type("Pick a default line", "\n");
    const { json } = await run;
    assert.equal(codexOf(json)?.["scan"], "added");
    assert.deepEqual(configOf(s).adapters?.codex?.env, {});
    assert.equal(configOf(s).adapters?.dsh, undefined);
  });

  // Fails if one that was not wanted at an earlier start, and is chosen now that another is asked
  // about, is still kept as not wanted.
  it("not wanted before, chosen now: no longer one that is not wanted", async (t) => {
    const s = await serve(t);
    const other = join(s.home, "codex-work");
    for (const dir of [join(s.home, ".codex"), other]) mkdirSync(dir);
    const first = { host: "codex", dir: join(s.home, ".codex") };
    decline(s.sb.home, [first]);
    const term = terminal({ raw: false });
    const run = startIn({ ...s, env: { ...s.env, CODEX_HOME: other } }, term, []);
    await term.type("Take in", "n\n");
    await term.type(`Take in Codex, ${first.dir}? [y/N]`, "y\n");
    await term.type(`Take in Codex, ${other}? [y/N]`, "n\n");
    await term.type("Pick a default line", "\n");
    await run;
    assert.deepEqual(configOf(s).adapters?.codex, { env: {} });
    assert.equal(isDeclined(s.sb.home, first), false);
    assert.ok(isDeclined(s.sb.home, { host: "codex", dir: other }));
  });

  // Fails if reading Codex's version lets it write into the person's CODEX_HOME or ~/.codex
  // (a run of codex was seen to), or leaves the directory it was given behind.
  it("its version is read with a CODEX_HOME of its own, gone after", async (t) => {
    const s = await serve(t);
    const mine = join(s.home, "my-codex");
    mkdirSync(mine);
    const exe = join(s.home, "bin", "codex");
    mkdirSync(dirname(exe));
    const seen = join(s.home, "seen");
    writeFileSync(
      exe,
      `#!/bin/sh\nmkdir "\${CODEX_HOME:-$HOME/.codex}/tmp"\nprintf %s "$CODEX_HOME" > '${seen}'\necho codex-cli 0.179.0\n`,
      { mode: 0o755 },
    );
    const r = await cli(["start", "--yes", "--exe", `codex=${exe}`, "--json"], {
      ...s.env,
      CODEX_HOME: mine,
    });
    assert.equal(JSON.parse(r.stdout).hosts.codex.version, "0.179.0", r.stderr);
    assert.deepEqual(readdirSync(mine), []);
    assert.equal(existsSync(join(s.home, ".codex")), false);
    const used = readFileSync(seen, "utf8");
    assert.ok(used !== "" && used !== mine);
    assert.equal(existsSync(used), false, "removed");
  });
});

describe("account add and rm --host codex", () => {
  // Fails if an account is not taken in where the adapter looks for it (env for ~/.codex, scan
  // for another), is not taken out again, or a directory that is not there is written.
  it("~/.codex and another CODEX_HOME, in and out", async (t) => {
    const s = await serve(t);
    const account = (...argv: string[]) =>
      cli(["account", argv[0] as string, "--host", "codex", ...argv.slice(1), "--yes"], s.env);
    const codex = () =>
      JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8")).adapters?.codex;
    const missing = await account("add");
    assert.equal(missing.code, EXIT.usage);
    assert.match(missing.stderr, /does not exist/);
    mkdirSync(join(s.home, ".codex"));
    const work = join(s.home, "codex-work");
    mkdirSync(work);
    assert.equal((await account("add")).code, EXIT.ok);
    assert.equal((await account("add", work)).code, EXIT.ok);
    assert.deepEqual(codex(), { env: {}, scan: [{ CODEX_HOME: realpathSync(work) }] });
    assert.deepEqual(readdirSync(work), [], "nothing put into Codex's own files");
    // One that was not wanted at an earlier start is wanted now.
    for (const dir of [join(s.home, ".codex"), work]) {
      decline(s.sb.home, [{ host: "codex", dir }]);
      assert.equal((await account("add", dir)).code, EXIT.ok);
      assert.equal(isDeclined(s.sb.home, { host: "codex", dir }), false, dir);
    }
    assert.equal((await account("rm")).code, EXIT.ok);
    assert.equal(codex()?.env, undefined);
    assert.equal((await account("rm", work)).code, EXIT.ok);
    assert.equal(codex(), undefined);
    const asked = await cli(["account", "add", "--host", "codex"], s.env);
    assert.equal(asked.code, EXIT.usage, "not asked, not done");
  });
});

describe("batolin start: Antigravity, a host with one login (4.13)", () => {
  const antigravityOf = (json: Record<string, unknown> | null) =>
    ((json?.["accounts"] ?? []) as Record<string, unknown>[]).find(
      (a) => a["host"] === "antigravity",
    );
  const plugin = (home: string) =>
    join(home, ".gemini", "config", "plugins", "batolin", "plugin.json");

  // Fails if --yes takes Antigravity in (it writes into the host's own configuration: a person
  // chooses it), or it is not listed once its data directory is found, unselected, by host only.
  it("--yes: listed when found, never taken in", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, ".gemini", "antigravity"), { recursive: true });
    mkdirSync(join(s.home, ".gemini", "config"), { recursive: true });
    const r = await cli(["start", "--yes", "--json"], s.env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    const json = JSON.parse(r.stdout) as Record<string, unknown>;
    assert.deepEqual(antigravityOf(json), {
      host: "antigravity",
      config_dir: null,
      found_by: "home",
      selected: false,
      scan: null,
      hook: null,
      skill: null,
    });
    assert.equal(existsSync(plugin(s.home)), false);
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.notEqual(config.adapters?.antigravity?.enabled, true);
  });

  // Fails if Antigravity is listed where nothing of it is found and it is not enabled.
  it("nothing of it found: not listed", async (t) => {
    const s = await serve(t);
    const r = await cli(["start", "--yes", "--json"], s.env);
    assert.equal(antigravityOf(JSON.parse(r.stdout)), undefined);
  });

  // Fails if, found but never opened (no ~/.gemini/config), it is not listed, can be chosen, or
  // why and what to do are not said; as a list and as questions (decision record 0041).
  it("no ~/.gemini/config yet: listed, not to be chosen", async (t) => {
    for (const raw of [true, false]) {
      const s = await serve(t);
      mkdirSync(join(s.home, ".gemini", "antigravity"), { recursive: true });
      const term = terminal({ raw });
      const run = startIn(s, term, ["--line", "p"]);
      if (raw) {
        await term.type("Add a path", KEY.enter);
      } else {
        await term.type("Take in /", "n\n");
      }
      const { json } = await run;
      assert.match(term.out(), /Antigravity .*cannot be taken in yet.*open Antigravity .* once/);
      assert.deepEqual(
        [antigravityOf(json)?.["selected"], antigravityOf(json)?.["scan"]],
        [false, null],
      );
      assert.equal(existsSync(join(s.home, ".gemini", "config")), false);
    }
  });

  // Fails if a ~/.gemini/config that is a file, or a link that leads nowhere, is said to be
  // missing: opening Antigravity would not help.
  it("~/.gemini/config is no directory: said so", async (t) => {
    for (const link of [true, false]) {
      const s = await serve(t);
      const config = join(s.home, ".gemini", "config");
      mkdirSync(join(s.home, ".gemini", "antigravity"), { recursive: true });
      if (link) symlinkSync(join(s.home, "gone"), config);
      else writeFileSync(config, "");
      const term = terminal();
      const run = startIn(s, term, []);
      await term.type("Add a path", KEY.enter);
      await term.type("Pick a default line", KEY.ctrlC);
      await run;
      assert.match(term.out(), /cannot be taken in: .*config is not a directory/);
      assert.doesNotMatch(term.out(), /open Antigravity/);
    }
  });

  // Fails if answering yes for it turns it on although its plugin cannot be put there
  // (~/.gemini/config is a link): on, with nothing to bring messages in.
  it("chosen, but its plugin cannot be put there: not turned on", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, ".gemini", "antigravity-cli"), { recursive: true });
    mkdirSync(join(s.home, "dotfiles"));
    symlinkSync(join(s.home, "dotfiles"), join(s.home, ".gemini", "config"));
    const term = terminal({ raw: false });
    const run = startIn(s, term, []);
    await term.type("Take in", "n\n");
    await term.type("Should batolin work with Antigravity too? [y/N]", "y\n");
    await term.type("Pick a default line", "\n");
    const { json } = await run;
    const ag = antigravityOf(json);
    assert.equal(ag?.["scan"], "failed");
    assert.equal(ag?.["hook"], "skipped");
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.notEqual(config.adapters?.antigravity?.enabled, true);
    assert.deepEqual(readdirSync(join(s.home, "dotfiles")), []);
  });

  // Fails if answering yes for it does not turn it on and put batolin's plugin there, as
  // account add --host antigravity does; or, enabled already, start does not keep it so and
  // update its plugin with --yes.
  it("chosen: turned on, its plugin there; enabled already: kept with --yes", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, ".gemini", "antigravity-cli"), { recursive: true });
    mkdirSync(join(s.home, ".gemini", "config"), { recursive: true });
    const term = terminal({ raw: false });
    const run = startIn(s, term, []);
    await term.type("Take in", "n\n");
    await term.type("Should batolin work with Antigravity too? [y/N]", "y\n");
    await term.type("Pick a default line", "\n");
    const { json } = await run;
    const ag = antigravityOf(json);
    assert.equal(ag?.["selected"], true);
    assert.equal(ag?.["scan"], "added");
    assert.equal(ag?.["hook"], "added");
    assert.ok(existsSync(plugin(s.home)));
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.equal(config.adapters.antigravity.enabled, true);
    const again = await cli(["start", "--yes", "--json"], s.env);
    const kept = antigravityOf(JSON.parse(again.stdout));
    assert.deepEqual(
      [kept?.["selected"], kept?.["scan"], kept?.["hook"]],
      [true, "unchanged", "unchanged"],
    );
    // An older version's plugin (as after an upgrade): start --yes updates it (#297).
    const older = readFileSync(plugin(s.home), "utf8").replace(
      `(batolin ${VERSION} `,
      "(batolin 0.0.1 ",
    );
    writeFileSync(plugin(s.home), older);
    const upgraded = await cli(["start", "--yes", "--json"], s.env);
    assert.equal(antigravityOf(JSON.parse(upgraded.stdout))?.["hook"], "updated", upgraded.stderr);
    assert.match(
      readFileSync(plugin(s.home), "utf8"),
      new RegExp(`\\(batolin ${VERSION.replaceAll(".", "\\.")} `),
    );
    // With --account (only those given, and those taken in already): still listed, and updated.
    writeFileSync(plugin(s.home), older);
    const account = join(s.home, ".claude-work");
    mkdirSync(account, { recursive: true });
    const withAccount = await cli(["start", "--yes", "--json", "--account", account], s.env);
    const listed = antigravityOf(JSON.parse(withAccount.stdout));
    assert.deepEqual(
      [listed?.["selected"], listed?.["hook"]],
      [true, "updated"],
      withAccount.stdout,
    );
  });
});

describe("start: the hosts' executables (4.13 step 2)", () => {
  // Fails if --exe or --dsh is not parsed into one absolute path per known host, or an unknown
  // host, a relative path or a host given twice is taken.
  it("parseExeGiven", async () => {
    const { parseExeGiven } = await import("../src/cli/commands/start.ts");
    assert.deepEqual(parseExeGiven(["claude-code=/a/claude"], "~/b/dsh", "/home/u", WORDS.x), {
      "claude-code": "/a/claude",
      dsh: "/home/u/b/dsh",
    });
    for (const [exe, dsh] of [
      [["nope=/x"], undefined],
      [["dsh=relative"], undefined],
      [["dsh"], undefined],
      [["dsh=/a"], "/b"],
      [["dsh=auto"], "/b"],
      [[], "auto"],
    ] as [string[], string | undefined][]) {
      assert.throws(
        () => parseExeGiven(exe, dsh, "/home/u", WORDS.x),
        /--exe/,
        JSON.stringify(exe),
      );
    }
  });

  // Fails if a dsh given with --exe is not checked by its --version and recorded in hosts.json,
  // what start says of it is not in --json, or one of a version the plugin does not take is
  // recorded.
  it("--exe dsh=<path>: checked, recorded; a 0.2 refused", async (t) => {
    const s = await serve(t);
    const bin = join(s.home, "elsewhere-bin");
    mkdirSync(bin, { recursive: true });
    const good = join(bin, "dsh");
    writeFileSync(good, '#!/bin/sh\necho "0.3.0-rc.4"\n', { mode: 0o755 });
    const r = await cli(
      ["start", "--yes", "--line", "proj", "--exe", `dsh=${good}`, "--json"],
      s.env,
    );
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    const json = JSON.parse(r.stdout);
    assert.deepEqual(
      {
        exe: json.hosts.dsh.exe,
        version: json.hosts.dsh.version,
        found_by: json.hosts.dsh.found_by,
      },
      { exe: good, version: "0.3.0-rc.4", found_by: "given" },
    );
    const hosts = JSON.parse(readFileSync(join(s.sb.home, "hosts.json"), "utf8"));
    assert.deepEqual(hosts.hosts.dsh, { exe: good, version: "0.3.0-rc.4", found_by: "given" });
    mkdirSync(join(bin, "old"), { recursive: true });
    writeFileSync(join(bin, "old", "dsh"), '#!/bin/sh\necho "0.2.2-rc.1"\n', { mode: 0o755 });
    const r2 = await cli(
      ["start", "--yes", "--exe", `dsh=${join(bin, "old", "dsh")}`, "--json"],
      s.env,
    );
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.hosts.dsh.exe, null);
    assert.deepEqual(j2.hosts.dsh.tried, [
      { path: join(bin, "old", "dsh"), version: "0.2.2-rc.1" },
    ]);
    const kept = JSON.parse(readFileSync(join(s.sb.home, "hosts.json"), "utf8"));
    assert.equal(
      kept.hosts.dsh.exe,
      good,
      "the one recorded before is not replaced by a refused one",
    );
  });
});

describe("start: the dsh plugin's profiles (4.13 step 2)", () => {
  // Fails if the profile batolin's seats run in is made without being chosen (--yes alone), not
  // made with --dsh-seat-profile, or made again once there (dsh would replace it).
  it("--dsh-seat-profile: made only when given, from the sdk template, once", async (t) => {
    const s = await serve(t);
    const profile = join(s.home, ".dsh", "profiles", "batolin");
    mkdirSync(join(s.home, ".dsh", "profiles"), { recursive: true });
    const log = join(s.home, "dsh-calls.log");
    const fakeDsh = join(s.home, "dsh-bin", "dsh");
    mkdirSync(join(s.home, "dsh-bin"));
    writeFileSync(
      fakeDsh,
      `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\n[ "$1" = "--version" ] && echo 0.3.0-rc.4\n[ "$3" = "--from-default-profile" ] && mkdir -p "$DSH_HOME/profiles/$2"\nexit 0\n`,
      { mode: 0o755 },
    );
    assert.equal((await cli(["account", "add", "--host", "dsh", "--yes"], s.env)).code, EXIT.ok);
    const start = async (...more: string[]) => {
      const argv = ["start", "--yes", "--line", "proj", "--exe", `dsh=${fakeDsh}`, "--json"];
      const r = await cli([...argv, ...more], s.env);
      assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
      const accounts = JSON.parse(r.stdout).accounts as { host: string; seat_profile?: unknown }[];
      return accounts.find((a) => a.host === "dsh")?.seat_profile;
    };
    const makes = () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l.includes("--from-default-profile"));
    assert.equal(await start(), "skipped");
    assert.equal(existsSync(profile), false);
    assert.equal(await start("--dsh-seat-profile"), "made");
    assert.equal(existsSync(profile), true);
    assert.equal(await start("--dsh-seat-profile"), null);
    assert.deepEqual(makes(), ["--profile batolin --from-default-profile sdk"]);
  });

  // Fails if, after an upgrade, a profile keeps the older batolin's plugin (also with --yes, as it
  // was chosen once), the person is not told to restart dsh; one never chosen gets it so; or one
  // that is current, newer, or was taken out by hand is touched. Or if a second profile's plugin
  // changes with the first's (its files are links to batolin's) and is taken for current.
  it("a profile with an older batolin's plugin: brought up to date", async (t) => {
    const s = await serve(t);
    const profiles = join(s.home, ".dsh", "profiles");
    for (const p of ["web", "tui"]) dshProfile(join(s.home, ".dsh"), p);
    const says = join(s.home, "dsh-does");
    const calls = join(s.home, "dsh-calls.log");
    const dsh = join(s.home, "dsh");
    // As dsh (its pnpm): `plugin --profile <p> add file:<dir>` links the package's files into the
    // profile, in place of those there. "lose": those taken out, then it fails; "half": one of
    // them cut short, then it fails; "idle": nothing
    // done and no error; "fail": nothing done.
    const script = [
      "#!/bin/sh",
      '[ "$1" = "--version" ] && echo 0.3.0 && exit 0',
      `echo "$*" >> ${JSON.stringify(calls)}`,
      `to="${profiles}/$3/node_modules/batolin-dsh-plugin"`,
      `does=$(cat ${JSON.stringify(says)} 2>/dev/null)`,
      '[ "$does" = idle ] && exit 0',
      '[ "$does" = fail ] && printf "no network\\n  try again\\n" && exit 1',
      'rm -rf "$to"',
      '[ "$does" = lose ] && echo "no space left" && exit 1',
      'mkdir -p "$to"',
      `[ "$does" = half ] && echo '{"na' > "$to/package.json" && echo "killed" && exit 1`,
      'ln "${5#file:}"/* "$to"/',
      "",
    ].join("\n");
    writeFileSync(dsh, script, { mode: 0o755 });
    const put = ["account", "add", "--host", "dsh", "--profile", "web", "--dsh", dsh, "--yes"];
    const added = await cli(put, s.env);
    assert.equal(added.code, EXIT.ok, added.stderr);
    const file = join(profiles, "web", "node_modules", "batolin-dsh-plugin", "package.json");
    const version = (v?: string) => {
      const doc = JSON.parse(readFileSync(file, "utf8")) as { version: string };
      if (v !== undefined) {
        rmSync(file);
        writeFileSync(file, JSON.stringify({ ...doc, version: v }));
      }
      return doc.version;
    };
    const start = async () => {
      writeFileSync(calls, "");
      const r = await cli(["start", "--yes", "--exe", `dsh=${dsh}`, "--json"], s.env);
      const mine = (JSON.parse(r.stdout).accounts as { host: string; profiles?: unknown }[]).find(
        (a) => a.host === "dsh",
      );
      return { profiles: mine?.profiles, ran: readFileSync(calls, "utf8") };
    };
    const is = (web: string) => [
      { name: "tui", plugin: "skipped" },
      { name: "web", plugin: web },
    ];
    for (const same of [VERSION, "99.0.0"]) {
      version(same);
      assert.deepEqual(await start(), { profiles: is("installed"), ran: "" }, same);
    }
    version("0.1.0");
    const updated = await start();
    assert.deepEqual(updated.profiles, is("updated"));
    assert.match(updated.ran, /^plugin --profile web add file:\S+\n$/);
    assert.equal(version(), VERSION);
    version("0.1.0");
    const said = (await cli(["start", "--yes", "--exe", `dsh=${dsh}`], s.env)).stdout;
    assert.match(said, /plugin in web is updated from 0\.1\.0 to \S+\n/);
    // One is open, and has not come back when start ends: it may go on with the old one (#630).
    version("0.1.0");
    const row = {
      ...{ ppid: 1, uid: process.getuid?.() ?? 0, start: null, exe: "node" },
      args: "node /x/node_modules/@deepseek-ai/dsh/lib/bin.js --profile web",
    };
    const seen: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => seen.push(d.toString()));
    const deps = {
      ...NO_PROCESSES,
      processes: async () => new Map([[101, row]]),
      openAgainMs: 300,
    };
    const io = { env: s.env, stdin: Readable.from([]), stdout, stderr: new PassThrough() };
    const commands = TEST_COMMANDS.map((c) => (c.name === "start" ? startCommand(deps) : c));
    await main(["start", "--yes", "--exe", `dsh=${dsh}`], io, commands);
    assert.match(
      seen.join(""),
      /the plugin is up to date \(\S+\), but a dsh that is open may still run the older one: restart it/,
    );
    // The same, from a version whose plugin is this one (#1072): updated, and no word of restarting.
    // There is none before the release PLUGIN_SINCE names is out (loaded-plugins.test.ts has the rest).
    if ((compareVersions(PLUGIN_SINCE, VERSION) as number) < 0) {
      version(PLUGIN_SINCE);
      seen.length = 0;
      await main(["start", "--yes", "--exe", `dsh=${dsh}`], io, commands);
      assert.match(seen.join(""), /plugin in web is updated from \S+ to \S+\n/);
      assert.doesNotMatch(seen.join(""), /restart/);
    }
    // No dsh is open: nothing of restarting one. With one that goes on with the old plugin, a line.
    assert.doesNotMatch(said, /restart/);
    const conn = await s.sb.raw();
    const hello = { client: { kind: "adapter", version: "1" }, adapter: dshDeclaration() };
    assert.equal((await conn.helloReply(hello))["ok"], true);
    assert.equal((await conn.request("adapter.attach"))["ok"], true);
    const old = { version: "0.1.0", profile: "web", home: join(s.home, ".dsh"), refused: false };
    const report = { sessions: [], listed: [], host_plugins: [old] };
    assert.equal((await conn.request("adapter.sessions", report))["ok"], true);
    const open = (await cli(["start", "--yes", "--exe", `dsh=${dsh}`], s.env)).stdout;
    assert.match(
      open,
      /the plugin is up to date \(\S+\), but dsh \(profile web\), which is open, still runs the older 0\.1\.0: restart it\n/,
    );
    const doctor = (await cli(["doctor", "--json"], s.env)).stdout;
    const checks = JSON.parse(doctor).checks as { code: string; level: string }[];
    assert.deepEqual(
      checks.filter((c) => c.code.startsWith("plugin_not_reloaded")).map((c) => c.level),
      ["info"],
    );
    conn.close();
    rmSync(join(profiles, "web", "node_modules"), { recursive: true });
    assert.deepEqual(await start(), { profiles: is("installed"), ran: "" }, "taken out by hand");
    // What dsh did, as found there afterwards and not as it says.
    const told = async (does: string) => {
      writeFileSync(says, does);
      return await cli(["start", "--yes", "--exe", `dsh=${dsh}`], s.env);
    };
    assert.equal((await cli(put, s.env)).code, EXIT.ok);
    for (const [does, text] of [
      ["fail", /plugin in web is still that of 0\.1\.0: no network try again$/m],
      ["idle", /plugin in web is still that of 0\.1\.0: dsh reported no error/],
      [
        "lose",
        /plugin is no longer in web: no space left; to put it back: batolin account add --host dsh \S+\/\.dsh --profile web/,
      ],
    ] as const) {
      if (does !== "lose") version("0.1.0");
      const r = await told(does);
      assert.match(r.stdout, text);
      assert.notEqual(r.code, EXIT.ok, does);
    }
    assert.throws(() => version(), "gone");
    for (let i = 0; i < 2; i++) {
      const r = await told("half");
      assert.match(r.stdout, /plugin in web cannot be read after its update: killed; to put it/);
      assert.notEqual(r.code, EXIT.ok, "said each time");
    }
    writeFileSync(says, "");
    assert.deepEqual((await start()).profiles, is("updated"), "the update begun goes on");
    assert.equal(version(), VERSION);
    rmSync(join(profiles, "web", "node_modules"), { recursive: true });
    assert.deepEqual(await start(), { profiles: is("installed"), ran: "" }, "only that once");
    // Two profiles with one batolin's files, linked: each is brought up to date.
    for (const p of ["web", "tui"]) {
      const at = put.map((a) => (a === "web" ? p : a));
      assert.equal((await cli(at, s.env)).code, EXIT.ok);
    }
    const shared = join(s.env["BATOLIN_HOME"] as string, "dsh-plugin", "package.json");
    const doc = JSON.parse(readFileSync(shared, "utf8")) as object;
    writeFileSync(shared, JSON.stringify({ ...doc, version: "0.1.0" }));
    for (const p of ["web", "tui"]) {
      const its = join(profiles, p, "node_modules", "batolin-dsh-plugin", "package.json");
      rmSync(its);
      linkSync(shared, its);
    }
    assert.equal(version(), "0.1.0", "linked");
    assert.deepEqual((await start()).profiles, [
      { name: "tui", plugin: "updated" },
      { name: "web", plugin: "updated" },
    ]);
  });

  // Fails if a directory that is no profile by dsh's rule is one here, or, with --yes, a profile
  // not named with --dsh-profile gets the plugin, the named one
  // does not (dsh's own `plugin add`, then recorded in accounts.json), a profile with it already
  // is not shown so, or a named profile that does not exist is not a usage error.
  it("--dsh-profile: only those named; recorded; a missing one refused", async (t) => {
    const s = await serve(t);
    const dshHome = join(s.home, ".dsh");
    for (const p of ["web", "dsh-tui"]) dshProfile(dshHome, p);
    // Not profiles: what dsh links its packages in, a hidden one, one dsh never made, a file, a link.
    dshProfile(dshHome, "node_modules");
    dshProfile(dshHome, ".old");
    mkdirSync(join(dshHome, "profiles", "empty"));
    writeFileSync(join(dshHome, "profiles", "notes"), "");
    symlinkSync(join(dshHome, "profiles", "web"), join(dshHome, "profiles", "linked"));
    const bin = join(s.home, "dsh-bin");
    mkdirSync(bin, { recursive: true });
    const log = join(s.home, "dsh-calls.log");
    const fakeDsh = join(bin, "dsh");
    writeFileSync(
      fakeDsh,
      `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\n[ "$1" = "--version" ] && echo 0.3.0-rc.4\nexit 0\n`,
      { mode: 0o755 },
    );
    const add = await cli(["account", "add", "--host", "dsh", "--yes"], s.env);
    assert.equal(add.code, EXIT.ok, add.stderr);
    const r = await cli(
      [
        "start",
        "--yes",
        "--line",
        "proj",
        "--exe",
        `dsh=${fakeDsh}`,
        "--dsh-profile",
        "web",
        "--json",
      ],
      s.env,
    );
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    const dsh = (
      JSON.parse(r.stdout).accounts as { host: string; profiles?: unknown; dsh?: unknown }[]
    ).find((a) => a.host === "dsh");
    assert.deepEqual(dsh?.dsh, { path: fakeDsh, version: "0.3.0-rc.4" });
    assert.deepEqual(dsh?.profiles, [
      { name: "dsh-tui", plugin: "skipped" },
      { name: "web", plugin: "added" },
    ]);
    const calls = readFileSync(log, "utf8");
    assert.match(calls, /plugin --profile web add file:/);
    assert.doesNotMatch(calls, /--profile dsh-tui/);
    const again = await cli(["start", "--yes", "--exe", `dsh=${fakeDsh}`, "--json"], s.env);
    const shown = (
      JSON.parse(again.stdout).accounts as { host: string; profiles?: unknown }[]
    ).find((a) => a.host === "dsh");
    assert.deepEqual(shown?.profiles, [
      { name: "dsh-tui", plugin: "skipped" },
      { name: "web", plugin: "installed" },
    ]);
    const missing = await cli(
      ["start", "--yes", "--exe", `dsh=${fakeDsh}`, "--dsh-profile", "nope"],
      s.env,
    );
    assert.equal(missing.code, EXIT.usage, missing.stderr);
    assert.match(missing.stderr, /has no profile nope/);
    const never = ["account", "add", "--host", "dsh", "--profile", "node_modules", "--yes"];
    assert.equal((await cli(never, s.env)).code, EXIT.usage);
  });
});

describe("start: accounts from the environment and running sessions (4.13 step 2)", () => {
  // Fails if an account a running claude uses (its CLAUDE_CONFIG_DIR) is not listed, selected; one
  // set in start's own environment is not listed, unselected; a running dsh's DSH_HOME is not
  // listed as a dsh account, unselected; another user's process counts; or any other variable of
  // theirs (a key, here) reaches start's output.
  it("env and running processes; only the account variables", async (t) => {
    const s = await serve(t);
    const fromProcess = join(s.home, "accounts", "running");
    const fromEnv = join(s.home, "accounts", "env");
    const dshHome = join(s.home, "dsh-work");
    for (const d of [fromProcess, fromEnv]) mkdirSync(join(d, "projects"), { recursive: true });
    mkdirSync(join(dshHome, "profiles"), { recursive: true });
    const uid = process.getuid?.() ?? 0;
    const row = (exe: string, args: string, owner = uid) => ({
      ppid: 1,
      uid: owner,
      start: null,
      exe,
      args,
    });
    const table = new Map([
      [101, row("claude", "claude --resume")],
      [102, row("node", "node /x/node_modules/@deepseek-ai/dsh/lib/bin.js --profile web")],
      [103, row("claude", "claude", uid + 1)],
    ]);
    const envs: Record<number, Record<string, string>> = {
      101: { CLAUDE_CONFIG_DIR: fromProcess, SECRET_KEY: "sk-do-not-show" },
      102: { DSH_HOME: dshHome, SECRET_KEY: "sk-do-not-show" },
      103: { CLAUDE_CONFIG_DIR: join(s.home, "someone-else") },
    };
    const commands = TEST_COMMANDS.map((c) =>
      c.name === "start"
        ? startCommand({
            ...NO_PROCESSES,
            processes: async () => table,
            readEnv: async (pid) =>
              envs[pid] === undefined ? null : { env: envs[pid], certain: true },
          })
        : c,
    );
    const out: string[] = [];
    const stdout = new PassThrough();
    stdout.on("data", (d: Buffer) => out.push(d.toString()));
    const code = await main(
      ["start", "--yes", "--line", "proj", "--json"],
      {
        env: { ...s.env, CLAUDE_CONFIG_DIR: fromEnv },
        stdin: Readable.from([]),
        stdout,
        stderr: new PassThrough(),
      },
      commands,
    );
    assert.ok(code === EXIT.ok || code === EXIT.problems);
    const text = out.join("");
    assert.doesNotMatch(text, /sk-do-not-show/);
    assert.doesNotMatch(text, /someone-else/);
    const accounts = JSON.parse(text).accounts as {
      host: string;
      config_dir: string | null;
      found_by: string;
      selected: boolean;
    }[];
    const at = (dir: string) =>
      accounts.find((a) => a.config_dir === realpathSync(dir) || a.config_dir === dir);
    assert.deepEqual(
      { found_by: at(fromProcess)?.found_by, selected: at(fromProcess)?.selected },
      { found_by: "resident", selected: true },
    );
    assert.deepEqual(
      { found_by: at(fromEnv)?.found_by, selected: at(fromEnv)?.selected },
      { found_by: "env", selected: false },
    );
    assert.deepEqual(
      { host: at(dshHome)?.host, found_by: at(dshHome)?.found_by, selected: at(dshHome)?.selected },
      { host: "dsh", found_by: "env", selected: false },
    );
    // One a person did not want is not taken in for the session that runs in it.
    const config = join(s.sb.home, "config.json");
    const start = JSON.parse(readFileSync(join(s.sb.home, "start.json"), "utf8"));
    const again = realpathSync(fromProcess);
    await cli(["account", "rm", again, "--yes"], s.env);
    const declined = { "claude-code": [again] };
    writeFileSync(join(s.sb.home, "start.json"), JSON.stringify({ ...start, declined }));
    await main(
      ["start", "--yes", "--json"],
      {
        env: s.env,
        stdin: Readable.from([]),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      },
      commands,
    );
    assert.doesNotMatch(readFileSync(config, "utf8"), /accounts\/running/);
  });
});

describe("start: what a session may not redirect (8.3)", () => {
  /** A fake dsh 0.3 that leaves a mark when run at all. */
  function markingDsh(dir: string): { exe: string; ran: () => boolean } {
    const bin = join(dir, "mark-bin");
    mkdirSync(bin, { recursive: true });
    const mark = join(dir, "dsh-ran");
    const exe = join(bin, "dsh");
    writeFileSync(exe, `#!/bin/sh\ntouch ${JSON.stringify(mark)}\necho 0.3.0-rc.4\n`, {
      mode: 0o755,
    });
    return { exe, ran: () => existsSync(mark) };
  }

  // Fails if a session's --exe or --dsh (start, account add, account rm) is not refused with
  // not_allowed, or the program it names is run (even for --version) before the refusal.
  it("--exe and --dsh: not_allowed for a session, nothing run", async (t) => {
    const s = await serve(t);
    const d = markingDsh(s.home);
    mkdirSync(join(s.home, ".dsh", "profiles", "web"), { recursive: true });
    const session = { ...s.env, CLAUDE_CODE_SESSION_ID: "x" };
    for (const argv of [
      ["start", "--yes", "--exe", `dsh=${d.exe}`],
      ["start", "--yes", "--dsh", d.exe],
      ["account", "add", "--host", "dsh", "--profile", "web", "--dsh", d.exe, "--yes"],
      ["account", "rm", "--host", "dsh", "--dsh", d.exe, "--yes"],
    ]) {
      const r = await cli(argv, session);
      assert.equal(r.code, EXIT.error, `${argv.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, /not_allowed: .*a session does not name the program/, argv.join(" "));
    }
    assert.equal(d.ran(), false, "nothing run");
    assert.equal(existsSync(join(s.sb.home, "hosts.json")), false);
  });

  // Fails if --yes allows batolin's commands unasked, --allow-batolin does not in every account
  // taken in (those only), or a session may ask for it (4.13).
  it("--allow-batolin: the accounts taken in; not_allowed for a session", async (t) => {
    const s = await serve(t);
    const file = join(s.home, ".claude", "settings.json");
    const session = { ...s.env, CLAUDE_CODE_SESSION_ID: "x" };
    const refused = await cli(["start", "--yes", "--allow-batolin"], session);
    assert.equal(refused.code, EXIT.error);
    assert.match(refused.stderr, /not_allowed: .*does not widen its own permissions/);
    assert.equal(existsSync(file), false);
    await cli(["start", "--yes"], s.env);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).permissions, undefined);
    await cli(["start", "--yes", "--account", s.elsewhere, "--allow-batolin"], s.env);
    for (const f of [file, join(s.elsewhere, "settings.json")]) {
      assert.deepEqual(JSON.parse(readFileSync(f, "utf8")).permissions.allow, ["Bash(batolin:*)"]);
    }
    const work = join(s.home, ".claude-accounts", "work", "settings.json");
    assert.equal(existsSync(work), false);
  });

  // Fails if a dsh the person chose with --exe is given up for one found on PATH at the next
  // start, or, once its file is gone, is not said to be and the fixed places looked in.
  it("--exe: kept while it is there, then looked for again, and said", async (t) => {
    const s = await serve(t);
    const make = (dir: string, version: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "dsh"), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
      return join(dir, "dsh");
    };
    const mine = make(join(s.home, "mine"), "0.3.1");
    const onPath = make(join(s.home, "path-bin"), "0.3.0");
    const env = { ...s.env, PATH: `${join(s.home, "path-bin")}:/usr/bin:/bin` };
    const exe = () => readHosts(s.sb.home)["dsh"]?.exe;
    await cli(["start", "--yes", "--exe", `dsh=${mine}`], env);
    assert.equal(exe(), mine);
    const kept = await cli(["start", "--yes"], env);
    assert.equal(exe(), mine);
    assert.match(kept.stdout, /mine\/dsh \(0\.3\.1, the one you chose; --exe dsh=auto looks/);
    // Given up on purpose: the fixed places again, and from then on.
    await cli(["start", "--yes", "--exe", "dsh=auto"], env);
    assert.equal(exe(), onPath);
    await cli(["start", "--yes"], env);
    assert.equal(exe(), onPath);
    await cli(["start", "--yes", "--exe", `dsh=${mine}`], env);
    await cli(["start", "--yes", "--exe", "dsh=auto"], { ...env, PATH: "/usr/bin:/bin" });
    assert.equal(exe(), undefined, "none found: not left as the person's choice");
    await cli(["start", "--yes", "--exe", `dsh=${mine}`], env);
    rmSync(mine);
    const r = await cli(["start", "--yes"], env);
    assert.equal(exe(), onPath);
    assert.match(r.stdout, /mine\/dsh, used until now, is not there any more: looked for again/);
  });

  // Fails if hosts.json is written before the person has chosen: giving up the list must leave
  // it unwritten (and with --yes it is written, found on PATH).
  it("hosts.json: written once chosen, not when given up", async (t) => {
    const s = await serve(t);
    const d = markingDsh(s.home);
    const env = { ...s.env, PATH: `${dirname(d.exe)}:${s.env["PATH"] ?? ""}` };
    const term = terminal();
    const run = startIn({ ...s, env }, term, [], undefined, false);
    await term.type("Add a path", KEY.down + KEY.enter);
    await term.type("configuration directory", "");
    term.stdin.end();
    assert.equal((await run).code, EXIT.ok);
    assert.match(term.out(), /nothing done: you gave up/);
    assert.equal(existsSync(join(s.sb.home, "hosts.json")), false, "not written: given up");
    const r = await cli(["start", "--yes", "--line", "proj"], env);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    const hosts = JSON.parse(readFileSync(join(s.sb.home, "hosts.json"), "utf8")).hosts;
    assert.equal(hosts.dsh.exe, d.exe);
  });

  // Fails if an account found in a process's environment read uncertainly (ps) is chosen by
  // default, or, for a session, one in a version-controlled working tree is listed at all.
  it("found in processes: uncertain unchosen; a session's work tree left out", async (t) => {
    const s = await serve(t);
    const plain = join(s.home, "accounts", "plain");
    const repo = join(s.home, "repo");
    const inTree = join(repo, ".claude");
    for (const d of [join(plain, "projects"), join(inTree, "projects"), join(repo, ".git")])
      mkdirSync(d, { recursive: true });
    const uid = process.getuid?.() ?? 0;
    const row = (args: string) => ({ ppid: 1, uid, start: null, exe: "claude", args });
    const table = new Map([
      [201, row("claude --resume a")],
      [202, row("claude --resume b")],
    ]);
    const envs: Record<number, Record<string, string>> = {
      201: { CLAUDE_CONFIG_DIR: plain },
      202: { CLAUDE_CONFIG_DIR: inTree },
    };
    const run = async (env: NodeJS.ProcessEnv) => {
      const commands = TEST_COMMANDS.map((c) =>
        c.name === "start"
          ? startCommand({
              ...NO_PROCESSES,
              processes: async () => table,
              readEnv: async (pid) =>
                envs[pid] === undefined ? null : { env: envs[pid], certain: false },
            })
          : c,
      );
      const out: string[] = [];
      const stdout = new PassThrough();
      stdout.on("data", (b: Buffer) => out.push(b.toString()));
      await main(
        ["start", "--yes", "--line", "proj", "--json"],
        { env, stdin: Readable.from([]), stdout, stderr: new PassThrough() },
        commands,
      );
      return JSON.parse(out.join("")).accounts as {
        config_dir: string | null;
        selected: boolean;
      }[];
    };
    const at = (list: { config_dir: string | null; selected: boolean }[], dir: string) =>
      list.find((a) => a.config_dir === dir);
    const person = await run(s.env);
    assert.equal(at(person, plain)?.selected, false, "uncertain: listed, not chosen");
    assert.equal(at(person, inTree)?.selected, false);
    const bySession = await run({ ...s.env, CLAUDE_CODE_SESSION_ID: "x" });
    assert.equal(at(bySession, inTree), undefined, "a session: a work tree's left out");
    assert.equal(at(bySession, plain)?.selected, false);
  });
});

/** What was shown, without its colours, the line down the left and the breaks it made. */
const flat = (out: string) =>
  stripVTControlCharacters(out).replace(/\r?\n(?:[│└] {2}| {2})(?=\S)/g, " ");

describe("batolin start on a real terminal (a pseudo-terminal)", () => {
  /** A dsh with these profiles, its account taken in; what it was run with. */
  async function withDsh(t: TestContext, profiles: string[]) {
    const s = await serve(t);
    for (const p of profiles) dshProfile(join(s.home, ".dsh"), p);
    const log = join(s.home, "dsh-calls.log");
    const dsh = join(s.home, "dsh");
    // Makes the profile it is told to, as dsh does with --from-default-profile.
    const script = [
      "#!/bin/sh",
      `echo "$*" >> ${JSON.stringify(log)}`,
      '[ "$1" = "--version" ] && echo 0.3.0',
      `[ "$3" = "--from-default-profile" ] && mkdir -p "${join(s.home, ".dsh", "profiles")}/$2"`,
      "exit 0",
      "",
    ].join("\n");
    writeFileSync(dsh, script, { mode: 0o755 });
    const add = await cli(["account", "add", "--host", "dsh", "--yes"], s.env);
    assert.equal(add.code, EXIT.ok, add.stderr);
    const calls = () => readFileSync(log, "utf8");
    return { ...s, dsh, calls };
  }

  // Fails if start stays up, showing nothing more, once a person has said no to a hub here, or
  // pressed Ctrl-C at that question or at its passphrase.
  for (const [what, keys] of [
    ["no", [["Go on?", "n\r"]]],
    ["Ctrl-C at the question", [["Go on?", "\u0003"]]],
    [
      "Ctrl-C at the passphrase",
      [
        ["Go on?", "y\r"],
        ["administrator's account name", "joseph\r"],
        ["New batolin passphrase", "\u0003"],
      ],
    ],
  ] as [string, [string, string][]][]) {
    it(`a hub declined (${what}): it ends`, async (t) => {
      const s = await serve(t);
      const term = onTerminal(t, ["start", "--several"], s.env);
      await term.type("Several computers used together?", "\u001b[B\r");
      for (const [shown, typed] of keys) await term.type(shown, typed);
      const code = await within(term.exit, `never ended:\n${term.out()}`, 15_000);
      assert.match(
        term.out(),
        /Stopped here[\s\S]*Not done: the hub on this computer; a line to share/,
      );
      // How to change the language is not said here, nor counted.
      assert.doesNotMatch(term.out(), /has no hub|Next: |batolin language/);
      assert.doesNotMatch(readFileSync(join(s.sb.home, "start.json"), "utf8"), /language_told/);
      // In raw mode Ctrl-C is a key, at the question as at the passphrase.
      assert.equal(code, EXIT.ok, term.out());
    });
  }

  // Fails if a question after the list is never answered: the list pauses the terminal's input as
  // it ends, and an input paused does not go on because someone listens to it. Each question start
  // asks after the list, in one run: the dsh profiles (the first), batolin's commands (yes), the
  // default line, and several computers (not now).
  it("the list, then every question after it", async (t) => {
    const s = await withDsh(t, ["headless", "tui", "web"]);
    rmSync(join(s.sb.home, "start.json"));
    const term = onTerminal(t, ["start", "--exe", `dsh=${s.dsh}`], s.env);
    await term.type("Add a path", "\r");
    await term.type("Which dsh profiles get", `${KEY.space}${KEY.enter}`);
    await term.type("without asking you?", `${KEY.down}${KEY.enter}`);
    await term.type("Pick a default line", "proj\r");
    await term.type("Several computers used together?", "\r");
    const code = await within(term.exit, `never ended:\n${term.out()}`, 15_000);
    assert.ok(code === EXIT.ok || code === EXIT.problems, `${code}\n${term.out()}`);
    assert.match(s.calls(), /plugin --profile tui add file:/);
    // Put in for the first time: an open dsh is not connected yet, so it is said right there.
    assert.match(
      flat(term.out()),
      /plugin is in tui: a dsh that is open with it loads it once you/,
    );
    assert.doesNotMatch(s.calls(), /--profile web/);
    // One no window is opened with is not offered, nor batolin's own (seat add does).
    assert.doesNotMatch(term.out(), /headless|for the seats batolin starts/);
    assert.doesNotMatch(s.calls(), /--from-default-profile/);
    assert.match(term.out(), /default line: proj/);
    const settings = readFileSync(join(s.home, ".claude", "settings.json"), "utf8");
    assert.deepEqual(JSON.parse(settings).permissions.allow, ["Bash(batolin:*)"]);
    // Nothing has changed since: nothing is asked, not of what was not wanted either (0049). A
    // profile made since is, with the one not wanted beside it.
    const again = onTerminal(t, ["start", "--exe", `dsh=${s.dsh}`], s.env);
    const end = await within(again.exit, `it asked:\n${again.out()}`, 15_000);
    assert.ok(end === EXIT.ok || end === EXIT.problems, `${end}\n${again.out()}`);
    assert.doesNotMatch(again.out(), /◆/);
    dshProfile(join(s.home, ".dsh"), "zed");
    const more = onTerminal(t, ["start", "--exe", `dsh=${s.dsh}`], s.env);
    await more.type("Which dsh profiles get", `${KEY.down}${KEY.space}${KEY.enter}`);
    await within(more.exit, `never ended:\n${more.out()}`, 15_000);
    assert.match(s.calls(), /plugin --profile zed add file:/);
    assert.doesNotMatch(s.calls(), /--profile web/);
    const kept = JSON.parse(readFileSync(join(s.sb.home, "start.json"), "utf8"));
    assert.deepEqual(Object.values(kept.dsh_profiles_declined), [["web"]]);
  });

  // Fails if a sentence of start's is English at a terminal in Chinese, or a Chinese one is written
  // where it stays English (a pipe, --json); if how to change the language is not said, in both, or
  // is said for good.
  it("the whole of it in Chinese", async (t) => {
    const s = await withDsh(t, ["tui", "web"]);
    rmSync(join(s.sb.home, "start.json"));
    // As the local process puts it there when it starts.
    // What it runs is in a place of its own: where this checkout is does not matter.
    const own = join(s.home, "own");
    mkdirSync(own);
    writeFileSync(join(own, "main.ts"), "");
    const target = { node: join(own, "node"), main: join(own, "main.ts") };
    writeFileSync(target.node, "", { mode: 0o755 });
    writeHookEntry(s.sb.home, target);
    const env = { ...s.env, BATOLIN_LANG: "zh", LANG: "zh_CN.UTF-8" };
    const run = async (...answers: [string, string][]) => runIn(env, ...answers);
    const runIn = async (env: NodeJS.ProcessEnv, ...answers: [string, string][]) => {
      const term = onTerminal(t, ["start", "--exe", `dsh=${s.dsh}`], env);
      for (const [shown, typed] of answers) await term.type(shown, typed);
      const code = await within(term.exit, `never ended:\n${term.out()}`, 15_000);
      assert.ok(code === EXIT.ok || code === EXIT.problems, `${code}\n${term.out()}`);
      return flat(term.out());
    };
    const out = await run(
      ["添加一个路径", "\r"],
      ["装进 dsh 的哪些 profile", `${KEY.space}${KEY.enter}`],
      ["不再问你？", `${KEY.down}${KEY.enter}`],
      ["选一条默认的 line", "proj\r"],
      ["要几台电脑一起用吗？", "\r"],
    );
    assert.match(out, /batolin \S+ 正在运行/);
    assert.match(out, /dsh：batolin 的插件已经装进 tui。正开着的 dsh 要重启才会用上它/);
    assert.match(out, /默认的 line：proj（规则： ?\S+）/);
    assert.match(out, /在要一起干活的每个会话里说：[\s│]+参加 batolin/);
    // After what to do next, not in its way.
    assert.match(
      out,
      /更多：batolin guide\s[\s\S]*English: batolin language en[\s\S]*中文：batolin language zh\s*$/,
    );
    const english = out
      .replace(/English: batolin language en/, "")
      .replace(/batolin (?:account|line|start|language|rules|hub|doctor|seat|guide)[ \w<>.-]*/g, "")
      .replace(/\S*[/.<>=]\S*/g, "");
    assert.doesNotMatch(english, /[a-z]{2,}(?:,? [a-z]{2,}){2,}/i);
    // Again: twice more, then no more; never once a person has chosen.
    const told = [await run(), await run(), await run()].map((o) => o.includes("English: batolin"));
    assert.deepEqual(told, [true, true, false]);
    const kept = join(s.sb.home, "start.json");
    const again = () => {
      const { language_told: _, ...rest } = JSON.parse(readFileSync(kept, "utf8"));
      writeFileSync(kept, JSON.stringify(rest));
    };
    again();
    writeFileSync(join(s.sb.home, "language.json"), '{"version":1,"language":"zh"}', {
      mode: 0o600,
    });
    assert.doesNotMatch(await run(), /English: batolin/, "chosen: not said");
    rmSync(join(s.sb.home, "language.json"));
    // By LC_ALL: where the system has no such locale, Python (pty.ts) puts LC_CTYPE=C.UTF-8 in its
    // place, but leaves that one alone.
    const latin = await runIn({ ...env, LC_ALL: "zh_CN.GB2312" });
    assert.match(latin, /English: batolin language en/);
    assert.doesNotMatch(latin, /\p{Script=Han}/u, "not readable there");
    // What others may write in the way of the entry: said in Chinese too, with the reason.
    chmodSync(own, 0o777);
    const unsafe = await run();
    // Wherever the line is broken.
    assert.match(
      unsafe.replace(/[\s│]/g, ""),
      /归属检查没有通过：同组的人或者别的用户能改\S+（权限777）/,
    );
    assert.doesNotMatch(unsafe, /writable by|is owned by/);
    const piped = await cli(["start", "--yes"], env);
    assert.doesNotMatch(piped.stdout + piped.stderr, /\p{Script=Han}/u);
  });

  // Fails if a dsh account found through a link is kept by another name than account add takes it
  // in by: it would stay one not wanted (start.json has real paths, 4.13).
  it("not wanted by a link, taken in by its real path", async (t) => {
    const s = await serve(t);
    const real = join(s.home, "dsh-real");
    const link = join(s.home, "dsh-link");
    mkdirSync(join(real, "profiles"), { recursive: true });
    symlinkSync(real, link);
    decline(s.sb.home, [{ host: "dsh", dir: link }]);
    const kept = () => JSON.parse(readFileSync(join(s.sb.home, "start.json"), "utf8")).declined;
    assert.deepEqual(kept(), { dsh: [real] });
    assert.ok(isDeclined(s.sb.home, { host: "dsh", dir: link }));
    const add = await cli(["account", "add", "--host", "dsh", real, "--yes"], s.env);
    assert.equal(add.code, EXIT.ok, add.stderr);
    assert.deepEqual(kept(), {});
  });

  // Fails if start asks for a dsh profile for batolin's seats (seat add does, when one is needed),
  // or takes an answer about it kept by an earlier batolin away; if one profile alone is a question
  // of its own though dsh was just asked about; or if a No to dsh is not kept (0049).
  it("dsh with one profile: one question, its plugin with the Yes; No is kept", async (t) => {
    const s = await serve(t);
    dshProfile(join(s.home, ".dsh"), "web");
    const log = join(s.home, "dsh-calls.log");
    const dsh = join(s.home, "dsh");
    const script = `#!/bin/sh\necho "$*" >> ${JSON.stringify(log)}\n[ "$1" = "--version" ] && echo 0.3.0\nexit 0\n`;
    writeFileSync(dsh, script, { mode: 0o755 });
    const file = join(s.sb.home, "start.json");
    const account = realpathSync(join(s.home, ".dsh"));
    const before = { ...JSON.parse(readFileSync(file, "utf8")), several: "later" };
    writeFileSync(file, JSON.stringify({ ...before, dsh_seat_profile: ["/d"] }));
    const run = async (...answers: [string, string][]) => {
      const term = onTerminal(t, ["start", "--exe", `dsh=${dsh}`, "--line", "proj"], s.env);
      for (const [shown, typed] of answers) await term.type(shown, typed);
      const code = await within(term.exit, `never ended:\n${term.out()}`, 15_000);
      assert.ok(code === EXIT.ok || code === EXIT.problems, `${code}\n${term.out()}`);
      assert.doesNotMatch(term.out(), /for the seats|Put batolin's plugin/);
      return flat(term.out());
    };
    const list: [string, string] = ["Add a path", "\r"];
    assert.match(await run(list, ["dsh too?", KEY.enter]), /dsh too\? {2}No, not now/);
    const kept = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(kept.declined.dsh, [account]);
    assert.deepEqual(kept.dsh_seat_profile, ["/d"]);
    assert.match(
      await run(),
      /◇ {2}dsh {2}1 found and not taken in; batolin account add --host dsh/,
    );
    writeFileSync(file, JSON.stringify({ ...kept, declined: {} }));
    const yes = await run(list, ["Yes, with batolin's plugin in the profile web", "\u001b[B\r"]);
    assert.match(yes, /dsh: batolin's plugin is in web/);
    assert.match(readFileSync(log, "utf8"), /plugin --profile web add file:/);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).declined.dsh, undefined);
  });

  // Fails if giving up at a question after the list asks on, or anything chosen or named before it
  // is still done: nothing is written until the last question is answered (0049).
  it("Ctrl-D or Ctrl-C at a question after the list: nothing done", async (t) => {
    for (const [key, named] of [
      [KEY.ctrlD, []],
      [KEY.ctrlC, ["--dsh-profile", "web"]],
    ] as const) {
      const s = await withDsh(t, ["tui", "web"]);
      const term = onTerminal(t, ["start", "--exe", `dsh=${s.dsh}`, ...named], s.env);
      await term.type("Add a path", `${KEY.space}${KEY.enter}`);
      await term.type(named.length > 0 ? "into the dsh profile tui" : "Which dsh profiles", key);
      const code = await within(term.exit, `never ended:\n${term.out()}`, 15_000);
      assert.equal(code, EXIT.ok, term.out());
      assert.match(term.out(), /nothing done: you gave up/);
      assert.doesNotMatch(term.out(), /without asking you|Setting up/);
      assert.equal(existsSync(join(s.home, ".claude", "settings.json")), false, "no hook");
      assert.doesNotMatch(s.calls(), /plugin --profile/);
    }
  });
});

describe("batolin start: several computers (4.13, decision 0041)", () => {
  const ENDS = "More: batolin guide";
  const ASKS = "Several computers used together?";
  /** The first of `texts` that `term` shows; whatever it asks then is given up. */
  const shows = async (term: ReturnType<typeof terminal>, ...texts: string[]) => {
    const seen = () => texts.find((x) => term.out().includes(x));
    await until(() => seen() !== undefined, 20_000);
    if (seen() !== ENDS) term.stdin.write(KEY.ctrlC);
    return seen();
  };

  // Fails if a person in a terminal is not asked once everything here is right, "not now" is the
  // default (Enter) and not asked again, only a line left saying how to come back; or if it is
  // asked with --yes, or its way back told where nothing was asked or answered.
  it("asked once, after the check; then only how to come back", async (t) => {
    const s = await serve(t);
    const first = terminal();
    const run = startIn(s, first, ["--line", "p"], undefined, false);
    await first.type("Add a path", KEY.enter);
    await first.type("Several computers used together?", KEY.enter);
    const r = await within(run, `not ended: ${first.out()}`, 20_000);
    assert.equal(r.code, EXIT.ok, first.out());
    assert.match(flat(first.out()), /A hub connects computers.*● Not now \(default\)/s);
    assert.match(first.out(), /◇ {2}Several computers used together\? {2}Not now/);
    const again = terminal();
    const second = startIn(s, again, [], undefined, false);
    assert.equal(await shows(again, ASKS, ENDS), ENDS, "not asked again");
    await second;
    assert.match(again.out(), /Several computers used together: batolin start --several/);
    const quiet = await cli(["start", "--yes"], s.env);
    assert.doesNotMatch(quiet.stdout, /everal/, "--yes: not a word of it");
    // Something wrong here: put right first, not asked.
    const file = join(s.sb.home, "start.json");
    const { several: _later, ...others } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(others));
    writeFileSync(join(s.sb.home, "lines", "p", "rules.json"), "{ broken");
    const wrong = terminal();
    const third = startIn(s, wrong, [], undefined, false);
    assert.equal(await shows(wrong, ASKS, ENDS), ENDS, "not asked");
    assert.equal((await third).code, EXIT.problems);
    assert.doesNotMatch(wrong.out(), /everal computers/);
  });

  // Fails if --several asks for the accounts or the line, does not come to its question though
  // "not now" was answered, or takes in an account only found.
  it("--several: straight to it", async (t) => {
    const s = await serve(t);
    writeFileSync(join(s.sb.home, "start.json"), '{"version":1,"several":"later"}');
    const term = terminal();
    const run = startIn(s, term, ["--several"], undefined, false);
    assert.equal(await shows(term, "Add a path", "Pick a default line", ASKS), ASKS);
    const { code } = await run;
    assert.equal(code, EXIT.ok);
    assert.doesNotMatch(term.out(), /Add a path|The current line/);
    assert.match(term.out(), /Go on: batolin start --several/);
    assert.equal(existsSync(join(s.home, ".claude-accounts", "work", "settings.json")), false);
  });

  // Fails if --several does anything off a terminal, with --yes or --json (a usage error), or is
  // taken from a session (not_allowed: a hub, a join, an approval are a person's).
  it("--several refused: off a terminal, with --yes or --json, from a session", async (t) => {
    const s = await serve(t);
    const off = await cli(["start", "--several"], s.env);
    assert.equal(off.code, EXIT.usage);
    assert.match(off.stderr, /batolin hub start/);
    for (const more of [["--yes"], ["--json"]]) {
      const { code } = await startIn(s, terminal(), ["--several", ...more], undefined, false);
      assert.equal(code, EXIT.usage, more.join());
    }
    const env = { ...s.env, CLAUDE_CODE_SESSION_ID: "11111111-1111-4111-8111-111111111111" };
    for (const more of [[], ["--yes"]]) {
      const r = await cli(["start", "--several", ...more], env);
      assert.equal(r.code, EXIT.error);
      assert.match(r.stderr, /for an operator/);
    }
    assert.equal(existsSync(join(s.home, ".claude", "settings.json")), false, "nothing done");
  });
});

describe("batolin start: OpenCode, a host with one login and nothing to put into it (0027)", () => {
  const openCode = (json: Record<string, unknown> | null) =>
    ((json?.["accounts"] ?? []) as Record<string, unknown>[]).find((a) => a["host"] === "opencode");
  /** An `opencode` that says its version and nothing else. */
  const withProgram = (home: string, env: NodeJS.ProcessEnv) => {
    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "opencode"), "#!/bin/sh\necho 2.6.7\n", { mode: 0o755 });
    return { ...env, PATH: `${bin}:${env["PATH"] ?? ""}` };
  };

  // Fails if --yes takes it in, which a person chooses, or it is not listed where its program is.
  it("--yes: listed when found, never taken in; not found: not listed", async (t) => {
    const s = await serve(t);
    assert.equal(
      openCode(JSON.parse((await cli(["start", "--yes", "--json"], s.env)).stdout)),
      undefined,
    );
    const r = await cli(["start", "--yes", "--json"], withProgram(s.home, s.env));
    const listed = openCode(JSON.parse(r.stdout));
    assert.deepEqual([listed?.["selected"], listed?.["scan"]], [false, null], r.stderr);
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.equal(config.adapters?.opencode?.enabled, undefined);
  });

  // Fails if a Yes does not turn it on, looks for Antigravity's plugin for it, or writes where
  // OpenCode keeps its own.
  it("chosen: turned on, with nothing written into OpenCode's own", async (t) => {
    const s = await serve(t);
    const term = terminal({ raw: false });
    const run = startIn({ ...s, env: withProgram(s.home, s.env) }, term, []);
    await term.type("Take in", "n\n");
    await term.type("Should batolin work with OpenCode too? [y/N]", "y\n");
    await term.type("Pick a default line", "\n");
    const { json } = await run;
    const taken = openCode(json);
    assert.deepEqual([taken?.["scan"], taken?.["hook"]], ["added", null], term.out());
    const config = JSON.parse(readFileSync(join(s.sb.home, "config.json"), "utf8"));
    assert.equal(config.adapters.opencode.enabled, true);
    assert.equal(existsSync(join(s.home, ".config")), false);
    assert.equal(existsSync(join(s.home, ".gemini")), false);
  });
});
