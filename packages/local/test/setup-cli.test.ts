import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { writeDirForTests } from "../src/adapters/claude-code/settings-write.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import { doctorReport } from "../src/cli/commands/doctor.ts";
import { hookInstall } from "../src/cli/commands/hook-setup.ts";
import { seatTarget } from "../src/cli/commands/seat-register.ts";
import { onCloud, startCommand } from "../src/cli/commands/start.ts";
import { main } from "../src/cli/main.ts";
import { inHostSession } from "../src/cli/session-env.ts";
import { NotRecorded, SetupRecorder } from "../src/cli/setup-run.ts";
import { type Client, LocalUnavailable, RequestError } from "../src/client.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { VERSION } from "../src/version.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";
import { NO_PROCESSES, TEST_COMMANDS } from "./test-commands.ts";

assertNotRoot();

// The setup commands run by a session (4.13 "接入命令", 0025): what a prompt in a message could
// make an agent run is refused with nothing written; what is allowed is recorded first.

async function cli(argv: string[], env: NodeJS.ProcessEnv, inHostSession = false) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const io = {
    env,
    stdin: Readable.from([]),
    stdout,
    stderr,
    inHostSession: async () => inHostSession,
  };
  const code = await main(argv, io, TEST_COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** Every entry under `root`: its kind, and a file's contents or a link's target. */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) out[path] = `link ${readlinkSync(path)}`;
      else if (st.isDirectory()) {
        out[path] = `dir ${st.mode & 0o777}`;
        walk(path);
      } else out[path] = `file ${st.mode & 0o777} ${readFileSync(path, "utf8")}`;
    }
  };
  walk(root);
  return out;
}

/**
 * A local process and a temporary HOME: ~/.claude and ~/.claude-work (accounts), ~/.ssh (not
 * one), and a project in a git working tree with an account-like .claude in it. `seat` is the
 * environment of a session registered as seat dev; `op` the operator's.
 */
async function serve(t: TestContext) {
  const sb = new Sandbox(t);
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-setuphome-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const before = process.env["HOME"];
  process.env["HOME"] = home;
  t.after(() => {
    process.env["HOME"] = before;
  });
  for (const d of [".claude", ".claude-work", "proj/.claude"]) {
    mkdirSync(join(home, d, "projects"), { recursive: true });
  }
  mkdirSync(join(home, ".ssh"));
  mkdirSync(join(home, "proj", ".git"));
  mkdirSync(join(home, "hgproj", ".claude", "projects"), { recursive: true });
  mkdirSync(join(home, "hgproj", ".hg"));
  const op: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" };
  const reg = await cli(["seat", "register", "dev", "--json"], op);
  const seat = { ...op, BATOLIN_CREDENTIAL: JSON.parse(reg.stdout).credential as string };
  const setups = () => local.store?.events().filter((e) => e.type === "setup") ?? [];
  const config = () => readFileSync(join(sb.home, "config.json"), "utf8");
  return { sb, home, op, seat, setups, config };
}

// Fails if a session taking in a dsh home is judged by Claude Code's marks (a dsh home that
// dsh has run with, profiles/ in it, refused; 4.13 per host), or a directory without dsh's mark
// is taken in; or if the refusal does not say what a dsh home has.
it("account add --host dsh from a session: a dsh home by profiles/", async (t) => {
  const s = await serve(t);
  const fresh = join(s.home, "dsh-new");
  mkdirSync(fresh, { recursive: true });
  const refused = await cli(["account", "add", "--host", "dsh", fresh, "--yes"], s.seat);
  assert.equal(refused.code, EXIT.error, refused.stderr);
  assert.match(refused.stderr, /does not look like a dsh home \(no profiles\//);
  const home = join(s.home, "dsh-used");
  mkdirSync(join(home, "profiles", "web"), { recursive: true });
  const taken = await cli(["account", "add", "--host", "dsh", home, "--yes"], s.seat);
  assert.equal(taken.code, EXIT.ok, taken.stderr);
  assert.match(taken.stdout, /batolin takes in .*dsh-used now/);
});

describe("a session's setup commands: injected directories (4.13)", () => {
  // Fails if a session may write a project's .claude (in a git working tree: committed with the
  // project) or a directory that is no account (~/.ssh), through any of the three commands that
  // take one in, or anything is written or recorded when refused.
  it("hook install, account add, start --account: not_allowed, nothing written", async (t) => {
    const s = await serve(t);
    const project = join(s.home, "proj", ".claude");
    const hg = join(s.home, "hgproj", ".claude");
    const ssh = join(s.home, ".ssh");
    const config = s.config();
    const before = tree(s.home);
    for (const argv of [
      ["hook", "install", "--config-dir", project, "--yes"],
      ["hook", "install", "--config-dir", hg, "--yes"],
      ["hook", "install", "--config-dir", ssh, "--yes"],
      ["account", "add", project, "--yes"],
      ["account", "add", hg, "--yes"],
      ["account", "add", ssh, "--yes"],
      ["start", "--account", ssh, "--yes"],
      ["start", "--account", project, "--yes"],
    ]) {
      const r = await cli(argv, s.seat);
      assert.equal(r.code, EXIT.error, `${argv.join(" ")}: ${r.stderr}`);
      assert.match(
        r.stderr,
        /not_allowed: .*(version-controlled working tree|does not look like)/,
        argv.join(" "),
      );
    }
    assert.deepEqual(tree(s.home), before, "HOME's whole tree as it was");
    assert.equal(s.config(), config, "config.json as it was");
    assert.deepEqual(s.setups(), [], "nothing recorded: nothing was to be changed");
    assert.equal(existsSync(join(s.home, ".claude", "settings.json")), false, "start stopped");
  });

  // Fails if the operator is refused the same (only a session is: 4.13), or a session's allowed
  // change is not recorded first with its account, under the command that ran it.
  it("an operator may; a session's account add is recorded, its hook under account add", async (t) => {
    const s = await serve(t);
    const project = join(s.home, "proj", ".claude");
    const byOperator = await cli(["account", "add", project, "--yes"], s.op);
    assert.equal(byOperator.code, EXIT.ok, byOperator.stderr);
    assert.ok(existsSync(join(project, "settings.json")));
    const work = join(s.home, ".claude-work");
    const r = await cli(["account", "add", work, "--yes"], s.seat);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const mine = s.setups().filter((e) => typeof e.caller === "object");
    assert.deepEqual(
      mine.map((e) => [e.caller, e.command, e.files, e.accounts]),
      [
        [
          { seat: "dev", line: "default" },
          "account add",
          [join(s.sb.home, "config.json")],
          [{ host: "claude-code", config_dir: work, action: "add" }],
        ],
        [{ seat: "dev", line: "default" }, "account add", [join(work, "settings.json")], undefined],
        [
          { seat: "dev", line: "default" },
          "account add",
          [join(work, "skills", "batolin", "SKILL.md")],
          undefined,
        ],
      ],
    );
  });
});

describe("the record first (4.13, 4.14 setup.record)", () => {
  const ctx = { signal: new AbortController().signal } as CommandContext;
  const failing = {
    request: async () => Promise.reject(new Error("unknown op")),
  } as unknown as Client;

  // Fails if a session's change that could not be recorded is not refused (with what was changed
  // already), or an operator's is held up by its record.
  it("a session stops; an operator goes on", async () => {
    const session = new SetupRecorder(ctx, failing, true, "hook install");
    session.changed("/a/settings.json");
    await assert.rejects(
      session.before(["/b/settings.json"]),
      (e: unknown) =>
        e instanceof NotRecorded &&
        /not changed, it could not be recorded first .*\/b\/settings\.json; changed already: \/a\/settings\.json/.test(
          e.message,
        ),
    );
    await assert.rejects(new SetupRecorder(ctx, null, true, "x").before([]), NotRecorded);
    await new SetupRecorder(ctx, failing, false, "x").before(["/b"]);
    await new SetupRecorder(ctx, null, false, "x").before(["/b"]);
    await new SetupRecorder(ctx, failing, true, "x").failed(["/b"], "it failed");
  });
});

describe("start: line.init's refusal (4.13 step 3)", () => {
  // Fails if a refusal other than a line on the cloud's is taken as one (nothing said, nothing
  // counted as failed), or a line on the cloud's is counted as failed.
  it("not_allowed is the cloud's only when the rules say cloud", async () => {
    const ctx = { signal: new AbortController().signal } as CommandContext;
    const shown = (source: string | Error) =>
      ({
        request: async () => (source instanceof Error ? Promise.reject(source) : { source }),
      }) as unknown as Client;
    const refused = new RequestError({ code: "not_allowed", message: "no" });
    for (const source of ["cloud", "view", "stale"]) {
      assert.equal(await onCloud(ctx, shown(source), "net", refused), true, source);
    }
    for (const source of ["file", "default", "invalid", new Error("unknown_name")]) {
      assert.equal(await onCloud(ctx, shown(source), "net", refused), false, String(source));
    }
    const other = new RequestError({ code: "internal", message: "disk" });
    assert.equal(await onCloud(ctx, shown("cloud"), "net", other), false);
  });
});

describe("batolin seat register [<line>:]<name> (4.13)", () => {
  // Fails if <line>:<name> is not split at its colon, a bad line or a second colon is taken, or
  // another line by --line or BATOLIN_LINE is not a usage error.
  it("the line written; a conflict is a usage error", async (t) => {
    assert.deepEqual(seatTarget("dev"), { line: null, name: "dev" });
    assert.deepEqual(seatTarget("proj:dev"), { line: "proj", name: "dev" });
    for (const bad of ["Proj:dev", ":dev", "a:b:c"]) assert.throws(() => seatTarget(bad), bad);
    const s = await serve(t);
    const env = { ...s.op, BATOLIN_CREDENTIAL: undefined };
    for (const argv of [
      ["--line", "other", "seat", "register", "proj:dev2"],
      ["seat", "register", "proj:dev2", "--line", "other"],
    ]) {
      assert.equal((await cli(argv, env)).code, EXIT.usage, argv.join(" "));
    }
    const viaEnv = await cli(["seat", "register", "proj:dev2"], { ...env, BATOLIN_LINE: "other" });
    assert.equal(viaEnv.code, EXIT.usage);
    const r = await cli(["seat", "register", "proj:dev2", "--new-line", "--json"], {
      ...env,
      BATOLIN_LINE: "proj",
    });
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.equal(JSON.parse(r.stdout).seat, "dev2");
  });
});

describe("a session's setup commands: what is recorded (4.13)", () => {
  // Fails if a session's account rm or line use changes anything unrecorded, or the copy of a
  // settings file hook install keeps is not named in its record.
  it("account rm, line use, and a backup are recorded", async (t) => {
    const s = await serve(t);
    const work = join(s.home, ".claude-work");
    assert.equal((await cli(["account", "add", work, "--yes"], s.op)).code, EXIT.ok);
    const rm = await cli(["account", "rm", work, "--yes"], s.seat);
    assert.equal(rm.code, EXIT.ok, rm.stderr);
    const use = await cli(["line", "use", "proj"], s.seat);
    assert.equal(use.code, EXIT.ok, use.stderr);
    writeFileSync(join(s.home, ".claude", "settings.json"), '{"model": "opus"}\n');
    const dir = join(s.home, ".claude");
    const install = await cli(["hook", "install", "--config-dir", dir, "--yes"], s.seat);
    assert.equal(install.code, EXIT.ok, install.stderr);
    const mine = s.setups().filter((e) => typeof e.caller === "object");
    assert.deepEqual(
      mine.map((e) => [e.command, e.accounts?.[0]?.action ?? null]),
      [
        ["account rm", "remove"],
        ["account rm", null],
        ["account rm", null],
        ["line use", null],
        ["hook install", null],
        ["hook install", null],
      ],
    );
    assert.deepEqual(mine[2]?.files, [join(work, "skills", "batolin", "SKILL.md")], "the skill");
    const files = mine.at(-2)?.files ?? [];
    assert.equal(files[0], join(dir, "settings.json"));
    assert.match(files[1] ?? "", /settings\.json\.batolin-backup-/);
    assert.ok(existsSync(files[1] ?? ""), "the copy named is the one kept");
  });

  // Fails if start's own accounts (found, not named) get the session's directory check: a
  // ~/.claude kept in a dotfiles repository would stop start halfway.
  it("start: accounts it finds are not checked as named ones", async (t) => {
    const s = await serve(t);
    mkdirSync(join(s.home, ".claude", ".git"));
    const r = await cli(["start", "--yes"], s.seat);
    assert.ok(r.code === EXIT.ok || r.code === EXIT.problems, r.stderr);
    assert.ok(existsSync(join(s.home, ".claude", "settings.json")));
  });
});

describe("the record before the change (4.13)", () => {
  // Fails if hook install writes before its record, or writes when a session's record fails.
  it("hook install: a session's failed record, nothing written", async (t) => {
    const sb = new Sandbox(t);
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bl-recordhome-")));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const dir = join(home, ".claude");
    mkdirSync(join(dir, "projects"), { recursive: true });
    const asked: string[] = [];
    const ctx = {
      env: { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      json: true,
      emit: () => {},
      signal: new AbortController().signal,
      connect: async () => ({
        caller: { kind: "seat", line: "default", name: "dev", instance: "1.1" },
        request: async (op: string) => {
          asked.push(op);
          if (op === "setup.record") throw new Error("not recorded");
          return {};
        },
        close: () => {},
      }),
    } as unknown as CommandContext;
    await assert.rejects(
      hookInstall.run(ctx, {
        values: { "config-dir": [dir], yes: true },
        positionals: [],
      }) as Promise<unknown>,
      NotRecorded,
    );
    assert.ok(asked.includes("setup.record"));
    assert.equal(existsSync(join(dir, "settings.json")), false);
  });
});

describe("a session known by its process tree only (4.2, 4.13)", () => {
  function ctxOf(t: TestContext, caller: string) {
    const sb = new Sandbox(t);
    writeFileSync(join(sb.home, "disabled"), "");
    const connects: { autospawn?: boolean }[] = [];
    const ctx = {
      env: { BATOLIN_HOME: sb.home },
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      json: false,
      language: async () => "en",
      emit: () => {},
      signal: new AbortController().signal,
      inHostSession: async () => true,
      connect: async (o: { autospawn?: boolean } = {}) => {
        connects.push(o);
        if (o.autospawn === false) throw new LocalUnavailable("not running");
        return {
          caller: { kind: caller, line: "default" },
          request: async (op: string) =>
            op === "local.status" ? { version: VERSION, pid: 0 } : {},
          close: () => {},
        };
      },
    } as unknown as CommandContext;
    return { sb, ctx, connects };
  }

  // Fails if, with no local process and no session variables, a session found by its process
  // tree may start a disabled batolin (the first check, before anything is started).
  it("start: refused before anything is started, the mark kept", async (t) => {
    const { sb, ctx, connects } = ctxOf(t, "operator");
    await assert.rejects(
      startCommand(NO_PROCESSES).run(ctx, {
        values: { yes: true },
        positionals: [],
      }) as Promise<unknown>,
      (e: unknown) => e instanceof RequestError && e.code === "not_allowed",
    );
    assert.equal(existsSync(join(sb.home, "disabled")), true);
    assert.deepEqual(connects, [{ autospawn: false, ignoreDisabled: true }], "nothing started");
  });

  // Fails if doctor run by such a session starts the local process while disabled (it could
  // then install the hooks back).
  it("doctor: does not start the local process while disabled", async (t) => {
    const { ctx, connects } = ctxOf(t, "unclaimed");
    await assert.rejects(doctorReport("en", ctx, false), LocalUnavailable);
    assert.ok(connects.length > 0 && connects.every((o) => o.autospawn === false));
  });
});

describe("a session the local process takes for an operator (4.2, 4.13)", () => {
  // Fails if, with the local process running and naming the caller an operator (a session the
  // adapter does not list, its variables cleared), the process tree is not asked: such a
  // session could write a project's .claude.
  it("its process tree says session: the session's checks", async (t) => {
    const s = await serve(t);
    const project = join(s.home, "proj", ".claude");
    const before = tree(s.home);
    const r = await cli(["hook", "install", "--config-dir", project, "--yes"], s.op, true);
    assert.equal(r.code, EXIT.error, r.stderr);
    assert.match(r.stderr, /not_allowed: .*version-controlled working tree/);
    assert.deepEqual(tree(s.home), before);
    const asked = await cli(["hook", "install", "--config-dir", project], s.op, true);
    assert.equal(asked.code, EXIT.usage, "--yes, as any session");
  });
});

describe("hook install: the directory switched between the check and the write (4.13)", () => {
  // Fails if a directory replaced by a link after the session's checks (here to a project's
  // .claude) is written through: the write must fail, the project untouched.
  it("failed, nothing written through the link", async (t) => {
    const s = await serve(t);
    const work = join(s.home, ".claude-work");
    const project = join(s.home, "proj", ".claude");
    writeDirForTests.beforeWrite = (dir) => {
      if (dir !== work) return;
      renameSync(work, `${work}.moved`);
      symlinkSync(project, work);
    };
    t.after(() => {
      delete writeDirForTests.beforeWrite;
    });
    const r = await cli(["hook", "install", "--config-dir", work, "--yes", "--json"], s.seat);
    assert.equal(r.code, EXIT.error, r.stderr);
    const [item] = JSON.parse(r.stdout) as { result: string; message: string }[];
    assert.deepEqual(
      [item?.result, item?.message],
      ["failed", "the directory changed while this ran; run it again"],
    );
    assert.deepEqual(readdirSync(project), ["projects"], "the project's .claude as it was");
  });
});

describe("the process tree (4.2)", () => {
  const snapshots = (text: string | null) =>
    new ProcessSnapshots({
      read: async () => (text === null ? Promise.reject(new Error("ps failed")) : text),
    });
  const me = process.getuid?.() ?? 0;
  const row = (pid: number, ppid: number, comm: string, args: string) =>
    `${pid} ${ppid} ${me} Mon Dec 14 10:00:00 2026 ${comm} ${args}`;

  // Fails if a process table that cannot be read, or one without this process, is taken as an
  // operator's (4.2 fails closed), a host session process among the ancestors is missed, or its
  // own resident processes (not sessions) are taken as one.
  it("an ancestor that looks like a session; unreadable is a session", async () => {
    assert.equal(await inHostSession(300, snapshots(null)), true, "ps failed");
    assert.equal(await inHostSession(300, snapshots(row(1, 0, "launchd", "launchd"))), true);
    const shell = (ancestor: string, args: string) =>
      [
        row(1, 0, "launchd", "launchd"),
        row(200, 1, ancestor, args),
        row(300, 200, "zsh", "zsh"),
      ].join("\n");
    assert.equal(await inHostSession(300, snapshots(shell("claude", "claude"))), true);
    assert.equal(await inHostSession(300, snapshots(shell("Terminal", "Terminal"))), false);
    assert.equal(
      await inHostSession(300, snapshots(shell("claude", "claude daemon run"))),
      false,
      "the host's resident process is no session",
    );
  });
});

describe("hook install: a directory whose hooks failed gets no skill (4.13)", () => {
  // Fails if the skill is still written in a directory whose settings file changed while this
  // ran (its hooks failed): the directory gets nothing more this time.
  it("the settings changed meanwhile: hooks failed, no skill", async (t) => {
    const s = await serve(t);
    const work = join(s.home, ".claude-work");
    writeDirForTests.beforeWrite = (dir) => {
      if (dir === work) writeFileSync(join(work, "settings.json"), '{"model": "opus"}\n');
    };
    t.after(() => {
      delete writeDirForTests.beforeWrite;
    });
    const r = await cli(["hook", "install", "--config-dir", work, "--yes", "--json"], s.seat);
    const [item] = JSON.parse(r.stdout) as { result: string; skill: string }[];
    assert.deepEqual([item?.result, item?.skill], ["failed", "skipped"]);
    assert.equal(existsSync(join(work, "skills")), false);
  });
});
