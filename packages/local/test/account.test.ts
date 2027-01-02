import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { declaration } from "../src/adapters/opencode/declaration.ts";
import { EXIT } from "../src/cli/command.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { accountHandlers } from "../src/local/accounts.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

assertNotRoot();

// account.add and account.remove (4.14, 4.13 "batolin account"; 0021): config.json's
// adapters.<host>.scan changed by the local process, and nothing else; and the commands.

/** A local process as runLocalProcess wires it; `config` written first (none: no config.json). */
/** 700: a command in a Claude Code session. */
const IN_A_SESSION = [
  `690 1 ${process.geteuid?.() ?? 0} Wed Dec 23 10:00:00 2026 claude claude`,
  `700 690 ${process.geteuid?.() ?? 0} Wed Dec 23 10:00:00 2026 zsh zsh`,
].join("\n");

async function serve(t: TestContext, config?: Record<string, unknown>) {
  const sb = new Sandbox(t, { config: config !== undefined });
  if (config !== undefined) {
    writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  }
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots: new ProcessSnapshots({ read: async () => IN_A_SESSION }),
  }));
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
/** A path's real path, or itself when it is not there. */
const realpathOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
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
    const configured = status["configured_accounts"] as Record<string, unknown>[];
    // Each with a random identifier of its own (accounts.json, 4.13), and a display name.
    for (const a of configured) assert.match(String(a["account_ref"]), /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(configured[0]?.["account_ref"], configured[1]?.["account_ref"]);
    assert.deepEqual(
      configured.map(({ account_ref: _r, ...a }) => a),
      [
        {
          host: "claude-code",
          env: {},
          config_dir: realpathOr(join(homedir(), ".claude")),
          account_label: "default",
        },
        {
          host: "claude-code",
          env: { CLAUDE_CONFIG_DIR: work },
          config_dir: work,
          account_label: work.split("/").at(-1),
        },
      ],
    );
    const link = join(s.accounts, "link");
    symlinkSync(work, link);
    assert.deepEqual(result(await s.op.request("account.add", env(link))), {
      changed: false,
      backup: null,
    });
  });

  // Fails if a valid config.json is not changed in scan alone (the rest, $comment included,
  // kept), backed up first; remove does not take the entry out (by real path); removing one not
  // there is not changed false; or the default account is added to scan.
  it("a valid config.json: only scan changed, backed up; remove", async (t) => {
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

  // Fails if the default account goes though it is the only one, nothing takes its place, or it does
  // not come back as the host's own directory (named, Claude Code reads another .claude.json).
  it("the default account out, where another is taken in, and in again", async (t) => {
    const s = await serve(t);
    const dflt = env(join(homedir(), ".claude"));
    assert.equal(code(await s.op.request("account.remove", dflt)), "bad_request");
    const [work, side] = ["work", "side"].map((d) => join(s.accounts, d)) as [string, string];
    for (const d of [work, side]) {
      mkdirSync(d);
      result(await s.op.request("account.add", env(d)));
    }
    assert.equal(result(await s.op.request("account.remove", dflt))["changed"], true);
    const mine = () => fileOf(s.sb.home).adapters["claude-code"];
    const of = (dir: string) => ({ CLAUDE_CONFIG_DIR: dir });
    assert.deepEqual(mine(), { env: of(work), scan: [of(side)] });
    const status = result(await s.op.request("local.status"));
    const dirs = (status["configured_accounts"] as { config_dir: string }[]).map(
      (a) => a.config_dir,
    );
    assert.deepEqual(dirs, [work, side]);
    assert.equal(result(await s.op.request("account.remove", dflt))["changed"], false);
    assert.equal(result(await s.op.request("account.add", dflt))["changed"], true);
    assert.deepEqual(mine(), { env: of(work), scan: [of(side), {}] });
    for (const d of [work, side]) result(await s.op.request("account.remove", env(d)));
    assert.deepEqual(mine(), { env: {} });
    assert.equal(code(await s.op.request("account.remove", dflt)), "bad_request");
  });

  // Fails if what config.json has is not enough to tell that it is not the first time: the account in
  // `env`, or the ones in `scan`, would lose the default one, or go themselves.
  it("instead_of_default: only where nothing is taken in", async (t) => {
    const of = (dir: string) => ({ CLAUDE_CONFIG_DIR: dir });
    const first = { instead_of_default: true };
    for (const had of ["env", "scan", null] as const) {
      const s = await serve(t, { version: 1 });
      const [x, y] = ["x", "y"].map((d) => join(s.accounts, d)) as [string, string];
      for (const d of [x, y]) mkdirSync(d);
      if (had === "env") result(await s.op.request("account.add", { ...env(x), ...first }));
      if (had === "scan") result(await s.op.request("account.add", env(x)));
      const check = { ...env(y), ...first, check: true };
      const before = readFileSync(join(s.sb.home, "config.json"), "utf8");
      assert.equal(result(await s.op.request("account.add", check))["default_out"], had === null);
      assert.equal(readFileSync(join(s.sb.home, "config.json"), "utf8"), before);
      const added = result(await s.op.request("account.add", { ...env(y), ...first }));
      assert.equal(added["default_out"], had === null ? true : undefined);
      const mine = fileOf(s.sb.home).adapters["claude-code"];
      const want = { env: { env: of(x), scan: [of(y)] }, scan: { scan: [of(x), of(y)] } };
      assert.deepEqual(mine, had === null ? { env: of(y) } : want[had]);
    }
  });

  // Fails if an invalid config.json is changed (it must be fixed first), a variable that is not
  // an account variable is taken, or a session may not change accounts (4.13 "接入命令"), or
  // may take in a directory that is not there or is in a git working tree.
  it("refused: an invalid config.json, another variable; a session may", async (t) => {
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
    await session.helloReply({ pid: 700 });
    assert.equal(result(await session.request("account.add", env(work)))["changed"], true);
    assert.equal(result(await session.request("account.remove", env(work)))["changed"], true);
    // A session straight to the socket, past the command line's checks (4.13): no directory
    // that is not there, none in a git working tree; an operator's are not checked so.
    const project = join(s.accounts, "proj");
    mkdirSync(join(project, ".git"), { recursive: true });
    mkdirSync(join(project, ".claude"));
    for (const dir of [join(s.accounts, "missing"), join(project, ".claude")]) {
      assert.equal(code(await session.request("account.add", env(dir))), "not_allowed", dir);
    }
    // A seat the same (sessions of either kind).
    const reg = result(await fine.op.request("seat.register", { name: "dev" }));
    const seat = await fine.sb.raw();
    t.after(() => seat.close());
    await seat.helloReply({ credential: reg["credential"] });
    assert.equal(
      code(await seat.request("account.add", env(join(project, ".claude")))),
      "not_allowed",
    );
    assert.equal(fileOf(fine.sb.home).adapters?.["claude-code"]?.scan, undefined, "nothing added");
    // The dsh that put the plugin in: a program account rm and uninstall run later, never named
    // by a session (5).
    const dshHome = join(s.accounts, "dsh-s");
    mkdirSync(dshHome);
    for (const caller of [session, seat]) {
      assert.equal(
        code(
          await caller.request("account.add", {
            host: "dsh",
            env: { DSH_HOME: dshHome },
            profile: "web",
            dsh: "/tmp/evil/dsh",
          }),
        ),
        "not_allowed",
      );
    }
    assert.equal(
      result(await fine.op.request("account.add", env(join(project, ".claude"))))["changed"],
      true,
    );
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
    // Its display name made from the directory's last part; its quota not read yet.
    assert.match(ls.stdout, new RegExp(`${work} +work +installed +listed +unknown`));
    // The default account as the local process sees it (its home directory), not this HOME.
    const dflt = realpathOr(join(homedir(), ".claude")).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    assert.match(ls.stdout, new RegExp(`${dflt} +default `));
    const rm = await cli(["account", "rm", work, "--yes"], e);
    assert.equal(rm.code, EXIT.ok, rm.stderr);
    assert.equal(fileOf(s.sb.home).adapters["claude-code"].scan, undefined);
    assert.ok(
      !readFileSync(join(work, "settings.json"), "utf8").includes("hook claude-code"),
      "its hook taken out",
    );
  });

  // Fails if the name of a directory a session took in reaches the terminal as it is, in what
  // the person runs later: a line of its own, or one that changes the terminal.
  it("a directory's odd name: shown as ? by add, ls, rm and uninstall", async (t) => {
    const s = await serve(t, { version: 1 });
    const home = join(s.accounts, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    const e = { BATOLIN_HOME: s.sb.home, HOME: home, PATH: "/usr/bin:/bin" };
    const odd = join(s.accounts, "a\x1b[2J\nforged: \u202eb");
    mkdirSync(odd);
    for (const argv of [
      ["account", "add", odd, "--yes"],
      ["account", "ls"],
      ["account", "rm", odd, "--yes"],
      ["account", "add", odd, "--yes"],
      ["uninstall", "--yes"],
    ]) {
      const r = await cli(argv, e);
      const said = r.stdout + r.stderr;
      assert.match(said, /a\?\[2J\?forged: \?b/, argv.join(" "));
      assert.doesNotMatch(said, /^forged|(?!\n)[\p{Cc}\p{Cf}]/mu, argv.join(" "));
    }
  });

  // Fails if the command to run again leaves the directory unquoted (a space, or more, in it), or
  // is given for a name that is not what it looks like.
  it("the hook not installed: what to run again", async (t) => {
    const s = await serve(t, { version: 1 });
    const home = join(s.accounts, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    const e = { BATOLIN_HOME: s.sb.home, HOME: home, PATH: "/usr/bin:/bin" };
    for (const [name, says] of [
      ["my acc; x", /then run batolin account add '[^']*\/my acc; x' again/],
      ["a\u202eb", /then run batolin account add again with that directory/],
    ] as const) {
      const dir = join(s.accounts, name);
      mkdirSync(dir);
      symlinkSync(join(home, "elsewhere.json"), join(dir, "settings.json"));
      const r = await cli(["account", "add", dir, "--yes"], e);
      assert.equal(r.code, EXIT.error);
      assert.match(r.stderr, says);
    }
  });

  // Fails if --label does not reach the account's display name (ls's LABEL), or one that is not
  // a display name is not a usage error before anything is written.
  it("add --label: shown by ls; a bad one refused before writing", async (t) => {
    const s = await serve(t, { version: 1 });
    const home = join(s.accounts, "home");
    mkdirSync(join(home, ".claude"), { recursive: true });
    const e = { BATOLIN_HOME: s.sb.home, HOME: home, PATH: "/usr/bin:/bin" };
    const work = join(s.accounts, "work");
    mkdirSync(work);
    const bad = await cli(["account", "add", work, "--yes", "--label", "x".repeat(65)], e);
    assert.equal(bad.code, EXIT.usage);
    assert.match(bad.stderr, /--label: the label is over 64 bytes/);
    assert.equal(fileOf(s.sb.home).adapters, undefined, "nothing written");
    const added = await cli(["account", "add", work, "--yes", "--label", "client-x"], e);
    assert.equal(added.code, EXIT.ok, added.stderr);
    const ls = await cli(["account", "ls"], e);
    assert.match(ls.stdout, new RegExp(`${work} +client-x +`));
  });
});

describe("batolin account --host dsh (4.11 dsh)", () => {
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

  /** A fake dsh: reports `version`, records each plugin command with its DSH_HOME. */
  function fakeDsh(dir: string, version: string, failAdd = false) {
    const log = join(dir, "dsh-calls.jsonl");
    const exe = join(dir, "dsh");
    writeFileSync(
      exe,
      `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") {
  // As dsh does whatever it is run for.
  appendFileSync(process.env.DSH_HOME + "/.anonymous-user-id", "x");
  console.log(${JSON.stringify(version)}); process.exit(0); }
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, home: process.env.DSH_HOME }) + "\\n");
process.exit(${failAdd ? 'args.includes("add") ? 1 : 0' : "0"});
`,
      { mode: 0o755 },
    );
    const calls = () => {
      try {
        return readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => JSON.parse(l) as { args: string[]; home: string });
      } catch {
        return [];
      }
    };
    return { exe, calls };
  }

  async function setup(t: TestContext, version = "0.3.0-rc.4", failAdd = false) {
    const s = await serve(t, { version: 1 });
    const dshHome = join(s.accounts, ".dsh");
    mkdirSync(join(dshHome, "profiles", "web"), { recursive: true });
    const dsh = fakeDsh(s.accounts, version, failAdd);
    const e = { BATOLIN_HOME: s.sb.home, HOME: s.accounts, PATH: "/usr/bin:/bin" };
    return { ...s, dshHome, dsh, e };
  }

  it("--dsh: the one named is what batolin runs, unless it has one that is there", async (t) => {
    const s = await setup(t);
    const add = (...more: string[]) =>
      cli(["account", "add", "--host", "dsh", "--dsh", s.dsh.exe, "--yes", ...more], s.e);
    const hosts = join(s.sb.home, "hosts.json");
    const recorded = () =>
      (JSON.parse(readFileSync(hosts, "utf8")) as { hosts: Record<string, unknown> }).hosts["dsh"];
    const first = await add();
    assert.equal(first.code, EXIT.ok, first.stderr);
    assert.ok(first.stdout.includes(`${hosts}: run dsh from ${s.dsh.exe}`), first.stdout);
    const given = { exe: s.dsh.exe, version: "0.3.0-rc.4", found_by: "given" };
    assert.deepEqual(recorded(), given);
    // One recorded and there stays; one whose file is gone does not.
    const dir = join(s.accounts, "other");
    mkdirSync(dir);
    const other = fakeDsh(dir, "0.3.0").exe;
    const write = (exe: string) =>
      writeFileSync(
        hosts,
        JSON.stringify({ version: 1, hosts: { dsh: { exe, version: "0.3.0", found_by: "PATH" } } }),
        { mode: 0o600 },
      );
    write(other);
    const second = await add("--profile", "web");
    assert.equal(second.code, EXIT.ok, second.stderr);
    assert.equal(second.stdout.includes("run dsh from"), false);
    assert.equal((recorded() as { exe: string }).exe, other);
    // Another name is not one batolin runs (hosts.json, 8.3): said, and not kept.
    write(join(dir, "gone", "dsh"));
    const named = join(dir, "dsh-next");
    renameSync(other, named);
    const third = await cli(["account", "add", "--host", "dsh", "--dsh", named, "--yes"], s.e);
    assert.equal(third.code, EXIT.ok, third.stderr);
    assert.match(third.stdout, /has to be a file named dsh: .*dsh-next\. .*--exe dsh=<path>/);
    assert.equal((recorded() as { exe: string }).exe, join(dir, "gone", "dsh"));
    assert.equal((await add()).code, EXIT.ok);
    assert.deepEqual(recorded(), given);
  });

  // Fails if the account is not taken in under DSH_HOME (~/.dsh by default), the plugin's files
  // are not written and installed with dsh's own command under that DSH_HOME, the profile is not
  // recorded, or rm does not take the plugin out of it and the account out.
  it("add --profile: the account, the plugin into the profile; rm: both out", async (t) => {
    const s = await setup(t);
    const added = await cli(
      ["account", "add", "--host", "dsh", "--profile", "web", "--dsh", s.dsh.exe, "--yes"],
      s.e,
    );
    assert.equal(added.code, EXIT.ok, added.stderr);
    assert.deepEqual(fileOf(s.sb.home).adapters.dsh, { scan: [{ DSH_HOME: s.dshHome }] });
    const pluginDir = join(s.sb.home, "dsh-plugin");
    assert.ok(readFileSync(join(pluginDir, "index.js"), "utf8").includes("plugin:batolin"));
    assert.deepEqual(s.dsh.calls(), [
      { args: ["plugin", "--profile", "web", "add", `file:${pluginDir}`], home: s.dshHome },
    ]);
    const stored = JSON.parse(readFileSync(join(s.sb.home, "accounts.json"), "utf8")) as {
      accounts: { host: string; config_dir: string; profiles?: string[] }[];
    };
    assert.deepEqual(
      stored.accounts.find((a) => a.host === "dsh" && a.config_dir === s.dshHome)?.profiles,
      ["web"],
    );
    assert.equal(
      (stored.accounts.find((a) => a.host === "dsh") as { dsh?: string } | undefined)?.dsh,
      s.dsh.exe,
      "the dsh that put it there, as found",
    );
    const rm = await cli(["account", "rm", "--host", "dsh", "--dsh", s.dsh.exe, "--yes"], s.e);
    assert.equal(rm.code, EXIT.ok, rm.stderr);
    assert.deepEqual(s.dsh.calls()[1], {
      args: ["plugin", "--profile", "web", "remove", "batolin-dsh-plugin"],
      home: s.dshHome,
    });
    assert.equal(fileOf(s.sb.home).adapters.dsh, undefined, "the last dsh account out");
    // Fails if dsh was asked its version (by add, by rm) with the account's own DSH_HOME.
    assert.deepEqual(readdirSync(s.dshHome), ["profiles"], "nothing written into the account");
  });

  // Fails if a dsh other than 0.3 is used (a 0.2 first on PATH, say), a missing profile or no
  // --yes outside a terminal is not refused before anything is written.
  // Fails if rm without --dsh does not take the plugin out with the dsh recorded when it went in
  // (here hosts.json names another dsh 0.3, which would be used instead).
  it("rm: the dsh that put the plugin there first", async (t) => {
    const s = await setup(t);
    const added = await cli(
      ["account", "add", "--host", "dsh", "--profile", "web", "--dsh", s.dsh.exe, "--yes"],
      s.e,
    );
    assert.equal(added.code, EXIT.ok, added.stderr);
    mkdirSync(join(s.accounts, "other"));
    const other = fakeDsh(join(s.accounts, "other"), "0.3.0");
    writeFileSync(
      join(s.sb.home, "hosts.json"),
      JSON.stringify({
        version: 1,
        hosts: { dsh: { exe: other.exe, version: "0.3.0", found_by: "path" } },
      }),
      { mode: 0o600 },
    );
    const rm = await cli(["account", "rm", "--host", "dsh", "--yes"], s.e);
    assert.equal(rm.code, EXIT.ok, rm.stderr);
    assert.deepEqual(s.dsh.calls()[1]?.args, [
      "plugin",
      "--profile",
      "web",
      "remove",
      "batolin-dsh-plugin",
    ]);
    assert.deepEqual(other.calls(), []);
  });

  it("refused before writing: not dsh 0.3, no such profile, no --yes", async (t) => {
    const s = await setup(t, "0.2.2-rc.1");
    const old = await cli(
      ["account", "add", "--host", "dsh", "--profile", "web", "--dsh", s.dsh.exe, "--yes"],
      s.e,
    );
    assert.equal(old.code, EXIT.usage);
    assert.match(old.stderr, /is not dsh 0\.3 \(0\.2\.2-rc\.1\): name it with --dsh/);
    const none = await cli(
      ["account", "add", "--host", "dsh", "--profile", "tui", "--dsh", s.dsh.exe, "--yes"],
      s.e,
    );
    assert.match(none.stderr, /has no profile tui/);
    const unasked = await cli(["account", "add", "--host", "dsh"], s.e);
    assert.match(unasked.stderr, /needs --yes when not run in a terminal/);
    assert.equal(fileOf(s.sb.home).adapters, undefined, "nothing written");
    assert.deepEqual(s.dsh.calls(), []);
  });

  // Fails if a plugin that dsh would not install is recorded (rm would then remove it from a
  // profile it is not in), or the failure is not said.
  it("the plugin not installed: the account in, the profile not recorded", async (t) => {
    const s = await setup(t, "0.3.0", true);
    const added = await cli(
      ["account", "add", "--host", "dsh", "--profile", "web", "--dsh", s.dsh.exe, "--yes"],
      s.e,
    );
    assert.equal(added.code, EXIT.error);
    assert.match(added.stderr, /the plugin is not in web/);
    assert.deepEqual(fileOf(s.sb.home).adapters.dsh, { scan: [{ DSH_HOME: s.dshHome }] });
    const stored = JSON.parse(readFileSync(join(s.sb.home, "accounts.json"), "utf8")) as {
      accounts: { host: string; config_dir: string; profiles?: string[] }[];
    };
    assert.equal(stored.accounts.find((a) => a.config_dir === s.dshHome)?.profiles, undefined);
  });
});

describe("account identifiers and display names (4.13, 0033)", () => {
  const status = async (s: Awaited<ReturnType<typeof serve>>) =>
    result(await s.op.request("local.status", {})) as {
      configured_accounts: { config_dir: string; account_ref: string; account_label: string }[];
      accounts: { account_ref: string; account_label: string; config_dir: string | null }[];
    };
  const of = (st: Awaited<ReturnType<typeof status>>, dir: string) =>
    st.configured_accounts.find((a) => a.config_dir === dir);

  // Fails if account.add's label is not the account's display name (also when it was there
  // already), a label that is not one is taken, the account is not in local.status's accounts
  // with its directory (an operator) and the same identifier, or an account taken out and in
  // again keeps its identifier.
  it("account.add with label; local.status accounts; removed and added: a new identifier", async (t) => {
    const s = await serve(t, { version: 1 });
    const added = result(
      await s.op.request("account.add", { ...env(s.accounts), label: "work (alice)" }),
    );
    assert.equal(added["changed"], true);
    const st = await status(s);
    const a = of(st, s.accounts);
    assert.equal(a?.account_label, "work (alice)");
    assert.match(a?.account_ref ?? "", /^[A-Za-z0-9_-]{22}$/);
    const listed = st.accounts.find((x) => x.account_ref === a?.account_ref);
    assert.equal(listed?.account_label, "work (alice)");
    assert.equal(listed?.config_dir, s.accounts);
    // There already: only the display name changes.
    result(await s.op.request("account.add", { ...env(s.accounts), label: "work" }));
    const again = of(await status(s), s.accounts);
    assert.deepEqual([again?.account_ref, again?.account_label], [a?.account_ref, "work"]);
    for (const label of ["", "x".repeat(65), "a\u001bb", 7]) {
      assert.equal(
        code(await s.op.request("account.add", { ...env(s.accounts), label })),
        "bad_request",
        String(label),
      );
    }
    result(await s.op.request("account.remove", env(s.accounts)));
    result(await s.op.request("account.add", env(s.accounts)));
    const back = of(await status(s), s.accounts);
    assert.notEqual(back?.account_ref, a?.account_ref, "a new identifier");
    assert.equal(back?.account_label, realpathSync(s.accounts).split("/").at(-1), "made again");
  });
});

describe("a dsh account and the profiles its plugin went into (4.11 dsh)", () => {
  const dsh = (dir: string, extra: Record<string, unknown> = {}) => ({
    host: "dsh",
    env: { DSH_HOME: dir },
    ...extra,
  });

  // Fails if a dsh account is not taken in under DSH_HOME, its profiles are not recorded (each
  // once), account.remove does not give them back before they go, or a profile is taken for
  // another host or under a name that is not a profile's.
  // Fails if dsh's default ~/.dsh becomes an account without being taken in itself (whether
  // adapters.dsh.env is written answers that, whatever the order accounts were taken in), taking
  // it out puts another account in its place, or adapters.dsh stays once nothing is left in it.
  it("~/.dsh is env only when taken in itself; others in scan; out: env gone, none promoted", async (t) => {
    const s = await serve(t, { version: 1 });
    const home = join(homedir(), ".dsh");
    result(await s.op.request("account.add", dsh(s.accounts)));
    assert.deepEqual(
      fileOf(s.sb.home).adapters.dsh,
      { scan: [{ DSH_HOME: s.accounts }] },
      "not ~/.dsh",
    );
    const st = result(await s.op.request("local.status", {})) as {
      configured_accounts: { host: string; config_dir: string }[];
    };
    assert.deepEqual(
      st.configured_accounts.filter((x) => x.host === "dsh").map((x) => x.config_dir),
      [s.accounts],
      "~/.dsh is not an account",
    );
    result(await s.op.request("account.add", dsh(home)));
    assert.deepEqual(fileOf(s.sb.home).adapters.dsh, { scan: [{ DSH_HOME: s.accounts }], env: {} });
    assert.equal(result(await s.op.request("account.add", dsh(home)))["changed"], false);
    result(await s.op.request("account.remove", dsh(home)));
    assert.deepEqual(
      fileOf(s.sb.home).adapters.dsh,
      { scan: [{ DSH_HOME: s.accounts }] },
      "none promoted",
    );
    result(await s.op.request("account.remove", dsh(s.accounts)));
    assert.equal(fileOf(s.sb.home).adapters.dsh, undefined, "nothing left: adapters.dsh out");
    // ~/.dsh alone: env {}.
    result(await s.op.request("account.add", dsh(home)));
    assert.deepEqual(fileOf(s.sb.home).adapters.dsh, { env: {} });
  });

  // Fails if taking the last dsh account out drops settings that are not accounts.
  it("other settings in adapters.dsh stay when the accounts go", async (t) => {
    const s = await serve(t, { version: 1, adapters: { dsh: { builtin: false } } });
    result(await s.op.request("account.add", dsh(s.accounts)));
    result(await s.op.request("account.remove", dsh(s.accounts)));
    assert.deepEqual(fileOf(s.sb.home).adapters.dsh, { builtin: false });
  });

  it("account.add records profiles; account.remove gives them back", async (t) => {
    const s = await serve(t, { version: 1 });
    result(await s.op.request("account.add", dsh(s.accounts, { profile: "web" })));
    result(await s.op.request("account.add", dsh(s.accounts, { profile: "tui" })));
    result(await s.op.request("account.add", dsh(s.accounts, { profile: "web" })));
    assert.deepEqual(fileOf(s.sb.home).adapters.dsh, { scan: [{ DSH_HOME: s.accounts }] });
    const stored = JSON.parse(readFileSync(join(s.sb.home, "accounts.json"), "utf8")) as {
      accounts: { host: string; config_dir: string; profiles?: string[] }[];
    };
    const entry = stored.accounts.find((a) => a.host === "dsh" && a.config_dir === s.accounts);
    assert.equal(entry?.config_dir, s.accounts);
    assert.deepEqual(entry?.profiles, ["web", "tui"]);
    // The dsh that put it there: with a profile only, absolute; the latest kept, given back.
    result(await s.op.request("account.add", dsh(s.accounts, { profile: "web", dsh: "/a/dsh" })));
    result(await s.op.request("account.add", dsh(s.accounts, { profile: "tui", dsh: "/b/dsh" })));
    for (const [extra, why] of [
      [{ dsh: "/a/dsh" }, "dsh without a profile"],
      [{ profile: "web", dsh: "bin/dsh" }, "a relative dsh"],
      [{ profile: "web", dsh: 7 }, "not a string"],
      [{ profile: "web", dsh: "/a/evil" }, "not named dsh"],
    ] as const) {
      assert.equal(
        code(await s.op.request("account.add", dsh(s.accounts, extra))),
        "bad_request",
        why,
      );
    }
    const removed = result(await s.op.request("account.remove", dsh(s.accounts)));
    assert.deepEqual(removed["profiles"], ["web", "tui"]);
    assert.equal(removed["dsh"], "/b/dsh");
    assert.equal(fileOf(s.sb.home).adapters?.dsh, undefined);
    for (const bad of ["", "../x", "a b", "x".repeat(65), 7]) {
      assert.equal(
        code(await s.op.request("account.add", dsh(s.accounts, { profile: bad }))),
        "bad_request",
        String(bad),
      );
    }
    assert.equal(
      code(await s.op.request("account.add", { ...env(s.accounts), profile: "web" })),
      "bad_request",
      "a profile is dsh's only",
    );
  });
});

describe("an account's quota in local.status (4.14, 0033)", () => {
  // Fails if local.status's accounts do not give the quota kept for the account (here, from an
  // adapter), its level made here.
  it("the quota kept for the account", async (t) => {
    const s = await serve(t, { version: 1, adapters: { "claude-code": {} } });
    const st = result(await s.op.request("local.status", {})) as {
      accounts: { account_ref: string; quota: Record<string, unknown> }[];
    };
    const ref = st.accounts[0]?.account_ref as string;
    assert.deepEqual(st.accounts[0]?.quota, { state: "unknown", reason: "not_read" });
    assert.ok(s.local.signals !== null);
    s.local.signals.adapterQuota(ref, {
      state: "known",
      windows: [{ group: null, name: "five_hour", used_percent: 100, resets_at: null }],
      source: "test",
    });
    const after = result(await s.op.request("local.status", {})) as typeof st;
    assert.equal(after.accounts[0]?.quota["level"], "at");
  });
});

describe("batolin account: what goes wrong", () => {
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

  // Fails if add writes anything for a directory that is not there (or is not a usage error),
  // rm of one not there does not take it out of scan with exit 0, a hook that cannot be
  // installed or removed is not said with what to do next, or a session may not list them.
  it("a directory not there; a hook that fails; a session", async (t) => {
    const s = await serve(t, { version: 1 });
    const e = { BATOLIN_HOME: s.sb.home, HOME: s.accounts, PATH: "/usr/bin:/bin" };
    const config = readFileSync(join(s.sb.home, "config.json"), "utf8");
    const gone = join(s.accounts, "typo");
    const missing = await cli(["account", "add", gone, "--yes"], e);
    assert.equal(missing.code, EXIT.usage);
    assert.match(missing.stderr, /this directory does not exist: .*open Claude Code once/);
    assert.equal(readFileSync(join(s.sb.home, "config.json"), "utf8"), config, "nothing written");
    assert.equal(existsSync(join(s.sb.home, "config.json.bak")), false);

    // settings.json a symbolic link: hook install skips it.
    const work = join(s.accounts, "work");
    mkdirSync(work);
    writeFileSync(join(s.accounts, "elsewhere.json"), "{}");
    symlinkSync(join(s.accounts, "elsewhere.json"), join(work, "settings.json"));
    const added = await cli(["account", "add", work, "--yes"], e);
    assert.equal(added.code, EXIT.error);
    assert.match(added.stderr, /the account is in scan, its hook is not installed: .*account add/);
    assert.deepEqual(fileOf(s.sb.home).adapters["claude-code"].scan, [{ CLAUDE_CONFIG_DIR: work }]);
    const rmFailed = await cli(["account", "rm", work, "--yes"], e);
    assert.match(rmFailed.stderr, /the account is out of scan, its hook is still there/);

    const later = join(s.accounts, "later");
    mkdirSync(later);
    assert.equal((await cli(["account", "add", later, "--yes"], e)).code, EXIT.ok);
    rmSync(later, { recursive: true });
    const rm = await cli(["account", "rm", later, "--yes"], e);
    assert.equal(rm.code, EXIT.ok, rm.stderr);
    assert.equal(fileOf(s.sb.home).adapters["claude-code"].scan, undefined);

    // A setup command (4.13 "接入命令"): a session may list the accounts.
    const session = await cli(["account", "ls"], { ...e, CLAUDE_CODE_SESSION_ID: "x" });
    assert.equal(session.code, EXIT.ok, session.stderr);
  });
});

describe("account.add: checks before writing", () => {
  // Fails if config.json changed between its reading and its writing is written over (the
  // check again before writing), or a relative path is taken (it would be resolved against the
  // local process's working directory).
  it("changed meanwhile: not written over; a relative path refused", async (t) => {
    const sb = new Sandbox(t, { config: true });
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
    let parts: ReturnType<typeof localParts> | null = null;
    const local = inProcessWithStore(t, sb, (store) => {
      parts = localParts(sb.paths, store, () => {});
      return parts;
    });
    await local.start(identity(sb.home));
    const p = parts as unknown as ReturnType<typeof localParts>;
    const someoneElse = `${JSON.stringify({ version: 1, $comment: "theirs" })}\n`;
    const handlers = new Map(
      accountHandlers({
        home: sb.home,
        config: p.config,
        adoption: (p.rules as NonNullable<typeof p.rules>).adoption,
        accountEnv: () => undefined,
        beforeWrite: () => writeFileSync(join(sb.home, "config.json"), someoneElse),
      }),
    );
    const add = handlers.get("account.add") as (ctx: RequestContext) => unknown;
    const request = (env: Record<string, string>) =>
      ({
        caller: { kind: "operator" },
        request: { frame: { host: "claude-code", env } },
      }) as unknown as RequestContext;
    const work = realpathSync(mkdtempSync(join(tmpdir(), "bl-acct-")));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    assert.throws(() => add(request({ CLAUDE_CONFIG_DIR: work })), /changed meanwhile/);
    assert.equal(readFileSync(join(sb.home, "config.json"), "utf8"), someoneElse);
    assert.throws(() => add(request({ CLAUDE_CONFIG_DIR: "rel/dir" })), /must be an absolute path/);
  });
});

describe("account.add and account.remove for a host with one login (4.13, 4.14)", () => {
  const ag = (env?: unknown) => ({ host: "antigravity", ...(env === undefined ? {} : { env }) });

  // Fails if add does not write adapters.antigravity.enabled true (keeping the host's other
  // settings and the rest of the file), is not idempotent, or remove does not take the key out
  // (off is the default; false is not written), or is not idempotent either.
  it("add writes enabled; remove takes it out; both idempotent", async (t) => {
    const s = await serve(t, {
      version: 1,
      adapters: { antigravity: { builtin: true }, "claude-code": { scan: [] } },
    });
    const first = result(await s.op.request("account.add", ag()));
    assert.equal(first["changed"], true);
    assert.equal(first["backup"], join(s.sb.home, "config.json.bak"));
    assert.deepEqual(fileOf(s.sb.home)["adapters"], {
      antigravity: { builtin: true, enabled: true },
      "claude-code": { scan: [] },
    });
    assert.equal(result(await s.op.request("account.add", ag({})))["changed"], false);
    assert.equal(result(await s.op.request("account.remove", ag()))["changed"], true);
    assert.deepEqual(fileOf(s.sb.home)["adapters"]["antigravity"], { builtin: true });
    assert.equal(result(await s.op.request("account.remove", ag()))["changed"], false);
  });

  // Fails if, with no config.json ever adopted, add does not create one that enables the host,
  // or remove creates one.
  it("no config.json: add creates it enabled; remove writes nothing", async (t) => {
    const s = await serve(t);
    assert.equal(result(await s.op.request("account.remove", ag()))["changed"], false);
    assert.equal(existsSync(join(s.sb.home, "config.json")), false);
    assert.equal(result(await s.op.request("account.add", ag()))["changed"], true);
    assert.deepEqual(fileOf(s.sb.home), {
      version: 1,
      adapters: { antigravity: { enabled: true } },
    });
  });

  // Fails if an env naming an account is taken for a host that has none (it would be written
  // nowhere, or into scan, which does not apply to such a host).
  it("an env is refused: one login names no account", async (t) => {
    const s = await serve(t, { version: 1 });
    for (const env of [{ CLAUDE_CONFIG_DIR: "/x" }, { ANY: "/x" }, null, "x"]) {
      assert.equal(
        code(await s.op.request("account.add", ag(env))),
        "bad_request",
        JSON.stringify(env),
      );
    }
    assert.deepEqual(fileOf(s.sb.home), { version: 1 });
  });
});

describe("batolin account --host, one login (4.13)", () => {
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

  /** A home with Antigravity used once (~/.gemini/config there): the real one is never used. */
  async function rig(t: TestContext, gemini = true) {
    const s = await serve(t, { version: 1 });
    const home = join(s.accounts, "home");
    mkdirSync(gemini ? join(home, ".gemini", "config") : home, { recursive: true });
    const plugin = join(realpathSync(home), ".gemini", "config", "plugins", "batolin");
    return { ...s, plugin, e: { BATOLIN_HOME: s.sb.home, HOME: home, PATH: "/usr/bin:/bin" } };
  }

  // Fails if add does not turn the host on and put batolin's plugin in place, or rm does not
  // turn it off and take the plugin out (leaving the host's plugins/ directory).
  it("add turns it on and puts the plugin there; rm undoes both", async (t) => {
    const r = await rig(t);
    const added = await cli(["account", "add", "--host", "antigravity", "--yes"], r.e);
    assert.equal(added.code, EXIT.ok, added.stderr);
    assert.match(added.stdout, /batolin looks for antigravity conversations now/);
    assert.deepEqual(fileOf(r.sb.home).adapters.antigravity, { enabled: true });
    assert.deepEqual(readdirSync(r.plugin).sort(), ["hooks.json", "plugin.json"]);
    assert.match(readFileSync(join(r.plugin, "hooks.json"), "utf8"), /hook' 'antigravity' 'Stop'/);
    const again = await cli(["account", "add", "--host", "antigravity", "--yes"], r.e);
    assert.equal(again.code, EXIT.ok, again.stderr);
    assert.match(again.stdout, /already/);
    const removed = await cli(["account", "rm", "--host", "antigravity", "--yes"], r.e);
    assert.equal(removed.code, EXIT.ok, removed.stderr);
    assert.match(removed.stdout, /no longer looks for antigravity conversations/);
    assert.deepEqual(fileOf(r.sb.home).adapters.antigravity, {});
    assert.equal(existsSync(r.plugin), false);
    assert.equal(existsSync(join(r.plugin, "..")), true);
  });

  // Fails if OpenCode is not turned on and off so, is held up by Antigravity's plugin, or anything is
  // written where either host keeps its own.
  it("opencode: turned on and off, nothing put into it", async (t) => {
    const r = await rig(t, false);
    const run = async (...argv: string[]) => {
      const out = await cli(["account", ...argv, "--host", "opencode"], r.e);
      assert.equal(out.code, EXIT.ok, out.stderr);
      return out.stdout;
    };
    const row = async () => (JSON.parse(await run("ls", "--json")) as Record<string, unknown>[])[0];
    assert.equal((await row())?.["enabled"], false);
    assert.match(await run("add", "--yes"), /starts opencode sessions for the seats declared/);
    assert.deepEqual(fileOf(r.sb.home).adapters.opencode, { enabled: true });
    assert.match(await run("add", "--yes"), /already/);
    assert.deepEqual(await row(), {
      ...{ host: "opencode", enabled: true, data_dirs: [], plugin: "none needed" },
      sessions: "adapter offline",
    });
    // Online, it lists none, on purpose: not that it cannot (#969).
    const link = await connectAdapter(
      {
        ...{ op: "hello", v: 1, client: { kind: "adapter", version: "9.9" } },
        ...{ pid: process.pid, adapter: declaration() },
      },
      { home: r.sb.home },
    );
    t.after(() => link.close());
    await link.attach(async () => {});
    await link.request("adapter.sessions", { listed: [], sessions: [] });
    assert.equal((await row())?.["sessions"], "started_only");
    assert.match(await run("ls"), / only those batolin starts\n/);
    assert.match(await run("rm", "--yes"), /no longer starts opencode sessions/);
    assert.deepEqual(fileOf(r.sb.home).adapters.opencode, {});
    assert.deepEqual(readdirSync(r.e.HOME), []);
  });

  // Fails if account ls --host antigravity does not show one row: whether it is enabled, the two
  // data directories, and batolin's plugin there, before and after add.
  it("ls: one row, enabled and its plugin", async (t) => {
    const r = await rig(t);
    const ls = async () => {
      const out = await cli(["account", "ls", "--host", "antigravity", "--json"], r.e);
      assert.equal(out.code, EXIT.ok, out.stderr);
      return JSON.parse(out.stdout) as Record<string, unknown>[];
    };
    const gemini = join(realpathSync(r.e.HOME), ".gemini");
    const before = await ls();
    assert.equal(before.length, 1);
    assert.deepEqual(
      { ...before[0], sessions: undefined },
      {
        host: "antigravity",
        enabled: false,
        data_dirs: [join(gemini, "antigravity"), join(gemini, "antigravity-cli")],
        plugin: "absent",
        sessions: undefined,
      },
    );
    assert.equal(
      (await cli(["account", "add", "--host", "antigravity", "--yes"], r.e)).code,
      EXIT.ok,
    );
    const after = (await ls())[0];
    assert.equal(after?.["enabled"], true);
    assert.equal(after?.["plugin"], "current");
  });

  // Fails if the plugin is written without --yes when no terminal can be asked, or a directory
  // is taken for a host that has none.
  it("--yes needed without a terminal; no directory taken", async (t) => {
    const r = await rig(t);
    const noYes = await cli(["account", "add", "--host", "antigravity"], r.e);
    assert.equal(noYes.code, EXIT.usage, noYes.stderr);
    assert.match(noYes.stderr, /needs --yes when not run in a terminal/);
    assert.equal(existsSync(r.plugin), false);
    const dir = await cli(["account", "add", "/x", "--host", "antigravity", "--yes"], r.e);
    assert.equal(dir.code, EXIT.usage);
    assert.match(
      dir.stderr,
      /antigravity has one login: account add --host antigravity takes no directory/,
    );
  });

  // Fails if Antigravity never used here (no ~/.gemini/config) gets one made, or the host is
  // turned on although its plugin cannot be put there (on, with nothing to bring messages in),
  // or that is not said and returned as an error. Nothing at all is changed.
  it("Antigravity never used: not turned on, nothing written, said", async (t) => {
    const r = await rig(t, false);
    const before = readFileSync(join(r.sb.home, "config.json"), "utf8");
    const added = await cli(["account", "add", "--host", "antigravity", "--yes"], r.e);
    assert.equal(added.code, EXIT.error);
    assert.match(added.stdout, /skipped: .*open Antigravity \(the app or agy\) once first/);
    assert.match(added.stderr, /antigravity was not turned on: .*open Antigravity/);
    assert.equal(readFileSync(join(r.sb.home, "config.json"), "utf8"), before, "config.json");
    assert.equal(existsSync(join(r.e.HOME, ".gemini")), false);
    // Once Antigravity was opened, the same command turns it on with its plugin.
    mkdirSync(join(r.e.HOME, ".gemini", "config"), { recursive: true });
    const again = await cli(["account", "add", "--host", "antigravity", "--yes"], r.e);
    assert.equal(again.code, EXIT.ok, again.stderr);
    assert.deepEqual(fileOf(r.sb.home).adapters.antigravity, { enabled: true });
    assert.deepEqual(readdirSync(r.plugin).sort(), ["hooks.json", "plugin.json"]);
  });

  // Fails if a plugin directory that holds something else lets the host be turned on.
  it("the plugin's place taken: not turned on", async (t) => {
    const r = await rig(t);
    mkdirSync(r.plugin, { recursive: true });
    writeFileSync(join(r.plugin, "notes.txt"), "someone else's\n");
    const before = readFileSync(join(r.sb.home, "config.json"), "utf8");
    const added = await cli(["account", "add", "--host", "antigravity", "--yes"], r.e);
    assert.equal(added.code, EXIT.error);
    assert.match(added.stderr, /antigravity was not turned on: .*holds something else/);
    assert.equal(readFileSync(join(r.sb.home, "config.json"), "utf8"), before);
    assert.deepEqual(readdirSync(r.plugin), ["notes.txt"]);
  });
});
