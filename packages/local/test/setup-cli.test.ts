import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import type { CommandContext } from "../src/cli/command.ts";
import { EXIT } from "../src/cli/command.ts";
import { seatTarget } from "../src/cli/commands/seat-register.ts";
import { onCloud } from "../src/cli/commands/start.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { gitWorkTreeOf, NotRecorded, SetupRecorder } from "../src/cli/setup-run.ts";
import { type Client, RequestError } from "../src/client.ts";
import { localParts } from "../src/local/process.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// The setup commands run by a session (4.13 "接入命令", 0025): what a prompt in a message could
// make an agent run is refused with nothing written; what is allowed is recorded first.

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
  const op: NodeJS.ProcessEnv = { BATOLIN_HOME: sb.home, HOME: home, PATH: "/usr/bin:/bin" };
  const reg = await cli(["seat", "register", "dev", "--json"], op);
  const seat = { ...op, BATOLIN_CREDENTIAL: JSON.parse(reg.stdout).credential as string };
  const setups = () => local.store?.events().filter((e) => e.type === "setup") ?? [];
  const config = () => readFileSync(join(sb.home, "config.json"), "utf8");
  return { sb, home, op, seat, setups, config };
}

describe("a session's setup commands: injected directories (4.13)", () => {
  // Fails if a session may write a project's .claude (in a git working tree: committed with the
  // project) or a directory that is no account (~/.ssh), through any of the three commands that
  // take one in, or anything is written or recorded when refused.
  it("hook install, account add, start --account: not_allowed, nothing written", async (t) => {
    const s = await serve(t);
    const project = join(s.home, "proj", ".claude");
    const ssh = join(s.home, ".ssh");
    const config = s.config();
    for (const argv of [
      ["hook", "install", "--config-dir", project, "--yes"],
      ["hook", "install", "--config-dir", ssh, "--yes"],
      ["account", "add", project, "--yes"],
      ["account", "add", ssh, "--yes"],
      ["start", "--account", ssh, "--yes"],
      ["start", "--account", project, "--yes"],
    ]) {
      const r = await cli(argv, s.seat);
      assert.equal(r.code, EXIT.error, `${argv.join(" ")}: ${r.stderr}`);
      assert.match(
        r.stderr,
        /not_allowed: .*(git working tree|does not look like)/,
        argv.join(" "),
      );
    }
    for (const d of [project, ssh]) assert.equal(existsSync(join(d, "settings.json")), false, d);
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
      ],
    );
  });
});

describe("the git working tree check", () => {
  // Fails if a .git file (a worktree, a submodule) is not taken as a working tree, one above is
  // missed, or a directory outside any is taken as in one.
  it("a .git directory or file, anywhere up to the root", (t) => {
    const root = realpathSync(new Sandbox(t).home);
    mkdirSync(join(root, "a", "b", "c"), { recursive: true });
    assert.equal(gitWorkTreeOf(join(root, "a", "b", "c")), null);
    writeFileSync(join(root, "a", ".git"), "gitdir: /elsewhere\n");
    assert.equal(gitWorkTreeOf(join(root, "a", "b", "c")), join(root, "a"));
    mkdirSync(join(root, "a", "b", ".git"));
    assert.equal(gitWorkTreeOf(join(root, "a", "b", "c")), join(root, "a", "b"));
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
    const r = await cli(["seat", "register", "proj:dev2", "--json"], {
      ...env,
      BATOLIN_LINE: "proj",
    });
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.equal(JSON.parse(r.stdout).seat, "dev2");
  });
});
