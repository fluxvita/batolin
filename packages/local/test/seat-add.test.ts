import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { runDsh } from "../src/cli/commands/dsh-account.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { accountHandlers } from "../src/local/accounts.ts";
import { configuredAccounts } from "../src/local/admin.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { defaultPrompt } from "../src/local/seat-defaults.ts";
import { asTakenIn } from "../src/local/seat-session.ts";
import { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  Sandbox,
  TEST_HOME,
  writeFileSync,
} from "./helpers.ts";

assertNotRoot();

// batolin seat add (4.13 "声明一个席位", decision 0041): a declared seat written into config.json
// from options, the way account add writes it; sessions kept from what decides what a seat's
// process may do unasked.

async function serve(t: TestContext) {
  const sb = new Sandbox(t, { config: true });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  return sb;
}

async function cli(argv: string[], env: NodeJS.ProcessEnv, stdin = "", session = false) {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(
    argv,
    { env, stdin: Readable.from([stdin]), stdout, stderr, inHostSession: async () => session },
    COMMANDS,
  );
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** A dsh in `home` that makes the profiles asked for; its calls written to the file `calls`. */
function fakeDsh(home: string) {
  const bin = join(home, "bin");
  mkdirSync(bin);
  const calls = join(home, "dsh-calls");
  writeFileSync(
    join(bin, "dsh"),
    `#!${process.execPath}
const { appendFileSync, mkdirSync } = require("node:fs");
const a = process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)}, a.join(" ") + "\\n");
if (a[0] === "--version") console.log("0.3.0-rc.4");
if (a[0] === "--profile" && a[2] === "--from-default-profile") {
  mkdirSync(process.env.DSH_HOME + "/profiles/" + a[1], { recursive: true });
}
`,
    { mode: 0o755 },
  );
  return { env: { BATOLIN_HOME: home, HOME: home, PATH: `${bin}:/usr/bin:/bin` }, calls };
}

const seatsOf = (home: string) =>
  (JSON.parse(readFileSync(join(home, "config.json"), "utf8")) as { seats?: unknown[] }).seats;

describe("batolin seat add", () => {
  // Fails if a seat added with only its host is not written with the defaults (on_message, this
  // directory, the host's argv, the prompt naming it), adopted at once; or one declared already is
  // written over without --replace, or not with it.
  it("the defaults written; declared twice only with --replace", async (t) => {
    const sb = await serve(t);
    const cwd = join(sb.home, "work");
    mkdirSync(cwd);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const r = await cli(
      ["seat", "add", "team:dev", "--host", "claude-code", "--cwd", cwd, "--yes"],
      env,
    );
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /declared team:dev: it starts when a message arrives for it/);
    assert.deepEqual(seatsOf(sb.home), [
      {
        line: "team",
        name: "dev",
        kind: "claude-code",
        run: "on_message",
        start: {
          argv: ["claude", "--allowedTools", "Bash(batolin:*)"],
          cwd,
          prompt: defaultPrompt("dev"),
        },
      },
    ]);
    const again = await cli(
      ["seat", "add", "team:dev", "--host", "antigravity", "--cwd", cwd, "--yes"],
      env,
    );
    assert.notEqual(again.code, EXIT.ok);
    assert.match(again.stderr, /is declared already \(--replace/);
    const replaced = await cli(
      [
        "seat",
        "add",
        "team:dev",
        "--host",
        "antigravity",
        "--cwd",
        cwd,
        "--run",
        "manual",
        "--replace",
        "--yes",
      ],
      env,
    );
    assert.equal(replaced.code, EXIT.ok, replaced.stderr);
    const [only] = seatsOf(sb.home) as Record<string, unknown>[];
    assert.equal(only?.["kind"], "antigravity");
    assert.deepEqual((only?.["start"] as { argv: string[] } | undefined)?.argv, ["agy"]);
    assert.equal((seatsOf(sb.home) ?? []).length, 1);
  });

  // Fails if an OpenCode seat is not written as its adapter takes it, what its mode means is not
  // said, or a session declares one before a person turned the host on, or one that writes.
  it("opencode: its command, its model and mode; a session only once it is on, and reading", async (t) => {
    const sb = await serve(t);
    const cwd = join(realpathSync(sb.home), "work");
    mkdirSync(cwd);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const add = (name: string, more: string[], session = false) =>
      cli(
        ["seat", "add", name, "--host", "opencode", "--cwd", cwd, "--yes", ...more],
        env,
        "",
        session,
      );
    const off = await add("one", [], true);
    assert.notEqual(off.code, EXIT.ok);
    assert.match(off.stderr, /own terminal/);
    assert.equal((await cli(["account", "add", "--host", "opencode", "--yes"], env)).code, EXIT.ok);
    const on = await add("one", [], true);
    assert.equal(on.code, EXIT.ok, on.stderr);
    assert.match(on.stderr, /reads any file you can read, and can send .* rules, not isolation/);
    const writes = await add("two", ["--permission-mode", "edit"], true);
    assert.notEqual(writes.code, EXIT.ok);
    const mine = await add("two", ["--permission-mode", "full", "--model", "acme/large"]);
    assert.equal(mine.code, EXIT.ok, mine.stderr);
    assert.match(mine.stderr, /runs commands, .* without asking, as you/);
    const starts = (seatsOf(sb.home) as { start: Record<string, unknown> }[]).map((s) => s.start);
    assert.deepEqual(
      starts.map((s) => [s["argv"], s["permission_mode"] ?? null, s["options"] ?? null]),
      [
        [["opencode"], null, null],
        [["opencode"], "full", { model: "acme/large" }],
      ],
    );
    const own = await add("three", ["--", "opencode", "--auto"]);
    assert.equal(own.code, EXIT.usage);
    assert.match(own.stderr, /opencode alone/);
  });

  // Fails if the name of the seat's directory or account starts another line of what is asked, or
  // changes the terminal: a session can name both.
  it("an odd directory and account: shown on their line", async (t) => {
    const sb = await serve(t);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const odd = join(realpathSync(sb.home), "a\x1b[2J\nforged \u202eb");
    const link = join(sb.home, "link\nforged");
    mkdirSync(odd);
    symlinkSync(odd, link);
    assert.equal((await cli(["account", "add", odd, "--yes"], env)).code, EXIT.ok);
    const r = await cli(
      ["seat", "add", "x", "--host", "claude-code", "--cwd", odd, "--account", link, "--yes"],
      env,
    );
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stderr, /its account .* is written as: /);
    assert.doesNotMatch(r.stderr, /^forged|(?!\n)[\p{Cc}\p{Cf}]/mu);
  });

  // Fails if a seat whose directory nobody has trusted with its account is declared without
  // saying that it cannot start yet and what to run, one that can start is said not to, or a
  // file of the host's that cannot be read stops the declaration.
  it("the directory not trusted yet: declared, and what to do first", async (t) => {
    const sb = await serve(t);
    const cwd = join(realpathSync(sb.home), "work");
    mkdirSync(cwd);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const trust = (accepted: boolean) =>
      writeFileSync(
        join(sb.home, ".claude.json"),
        JSON.stringify({ projects: { [cwd]: { hasTrustDialogAccepted: accepted } } }),
      );
    const add = (name: string) =>
      cli(["seat", "add", `team:${name}`, "--host", "claude-code", "--cwd", cwd, "--yes"], env);
    trust(false);
    const r = await add("one");
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /declared team:one/);
    assert.match(r.stderr, /it cannot start yet: Claude Code has not been trusted in .*work with/);
    assert.ok(r.stderr.includes(`run cd '${cwd}' && claude, accept the trust prompt`), r.stderr);
    trust(true);
    assert.doesNotMatch((await add("two")).stderr, /cannot start yet/);
    writeFileSync(join(sb.home, ".claude.json"), "{broken");
    const broken = await add("three");
    assert.equal(broken.code, EXIT.ok);
    assert.doesNotMatch(broken.stderr, /cannot start yet/);
  });

  // Fails if a dsh seat is written without its provider and model (off a terminal: a usage
  // error, nothing written), or without its profile in argv; or its profile, not there, is not
  // made with dsh's own command (--yes), or one there is made again.
  it("dsh: provider and model required; its profile made once", async (t) => {
    const sb = await serve(t);
    const { env, calls } = fakeDsh(sb.home);
    const dshHome = join(sb.home, ".dsh");
    mkdirSync(join(dshHome, "profiles"), { recursive: true });
    // Without a sandbox: a test's data directory is in a temporary one (4.8).
    const open = ["--permission-mode", "danger-full-access"];
    const add = (more: string[]) =>
      cli(
        ["seat", "add", "team:coder", "--host", "dsh", "--cwd", sb.home, "--yes", ...open, ...more],
        env,
      );
    const none = await add([]);
    assert.equal(none.code, EXIT.usage);
    assert.match(none.stderr, /needs --provider/);
    assert.equal(seatsOf(sb.home), undefined, "nothing written");
    const made = await add(["--provider", "deepseek", "--model", "deepseek-chat"]);
    assert.equal(made.code, EXIT.ok, made.stdout + made.stderr);
    // 4.8 "账号要先接入": declared, and both ways out said, as nobody took ~/.dsh in.
    assert.match(made.stderr, /seat coder on line team runs in dsh's default account/);
    assert.match(made.stderr, /which is not taken in, so it is not started \(none is\)/);
    assert.match(made.stderr, /run batolin account add --host dsh, or name an account/);
    const [seat] = seatsOf(sb.home) as { start: Record<string, unknown> }[];
    assert.deepEqual(seat?.start["argv"], ["dsh", "--profile", "batolin"]);
    assert.deepEqual(seat?.start["options"], { provider: "deepseek", model: "deepseek-chat" });
    assert.ok(existsSync(join(dshHome, "profiles", "batolin")));
    const makes = () =>
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((l) => l.includes("--from-default-profile"));
    assert.deepEqual(makes(), ["--profile batolin --from-default-profile sdk"]);
    const config = join(sb.home, "config.json");
    const taken = { ...JSON.parse(readFileSync(config, "utf8")), adapters: { dsh: { env: {} } } };
    writeFileSync(config, JSON.stringify(taken), { mode: 0o600 });
    const again = await add(["--provider", "deepseek", "--model", "deepseek-chat", "--replace"]);
    assert.doesNotMatch(again.stderr, /not taken in/);
    assert.equal(again.code, EXIT.ok, again.stdout + again.stderr);
    assert.doesNotMatch(again.stderr, /was not made/);
    assert.equal(makes().length, 1, "not made again");
  });

  // Fails if seat add writes without being asked off a terminal (--yes needed), or a seat that
  // config.json's checks refuse.
  it("off a terminal without --yes, or a seat config.json refuses: nothing written", async (t) => {
    const sb = await serve(t);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const asked = await cli(["seat", "add", "dev", "--host", "claude-code", "--cwd", sb.home], env);
    assert.equal(asked.code, EXIT.usage);
    const bad = await cli(["seat", "add", "Not A Name", "--host", "claude-code", "--yes"], env);
    assert.notEqual(bad.code, EXIT.ok);
    assert.equal(seatsOf(sb.home), undefined);
  });
});

/** A Claude Code seat's parameters as a session may give them all (4.14). */
const PLAIN = { line: "team", name: "dev", host: "claude-code", cwd: "/tmp/w" };

describe("seat.add from a session (4.13, 4.14; decision 0041)", () => {
  type Facts = NonNullable<Parameters<typeof accountHandlers>[0]["seatFacts"]>;
  interface Setup {
    before?: unknown[];
    adapters?: Record<string, unknown>;
    facts?: Facts;
    hostCheck?: () => string | null;
    /** Between config.json's being read and written. */
    beforeWrite?: (home: string) => void;
  }
  type Kind = "operator" | "unclaimed" | "seat";
  /**
   * A data directory set up as `o` says, and seat.add on it with `params` from a caller of
   * `kind`: its code (null: done), and the seats then.
   */
  function rig(t: TestContext, o: Setup = {}) {
    const sb = new Sandbox(t, { config: true });
    const seats = {
      ...(o.before === undefined ? {} : { seats: o.before }),
      ...(o.adapters === undefined ? {} : { adapters: o.adapters }),
    };
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, ...seats }), {
      mode: 0o600,
    });
    // The handler with the parts it uses, no local process started (each took seconds).
    const store = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => store.close());
    const p = localParts(sb.paths, store, () => {});
    const handler = new Map(
      accountHandlers({
        home: sb.home,
        config: p.config,
        adoption: (p.rules as NonNullable<typeof p.rules>).adoption,
        accountEnv: () => undefined,
        configured: () => configuredAccounts(p.config.view().config),
        beforeWrite: () => o.beforeWrite?.(sb.home),
        ...(o.facts === undefined ? {} : { seatFacts: o.facts }),
        ...(o.hostCheck === undefined ? {} : { hostCheck: o.hostCheck }),
      }),
    ).get("seat.add") as (ctx: RequestContext) => { changed: boolean; backup: string | null };
    return (kind: Kind, params: Record<string, unknown>) => {
      const ctx = { caller: { kind }, request: { frame: { id: "1", op: "seat.add", ...params } } };
      try {
        const r = handler(ctx as unknown as RequestContext);
        return { code: null, r, seats: seatsOf(sb.home), home: sb.home };
      } catch (e) {
        return {
          code: (e as { code?: string }).code,
          r: null,
          seats: seatsOf(sb.home),
          home: sb.home,
        };
      }
    };
  }
  /** seat.add on a data directory of its own. */
  const add = async (t: TestContext, kind: Kind, params: Record<string, unknown>, o: Setup = {}) =>
    rig(t, o)(kind, params);

  // Fails if a session (one claimed as a seat too) may give any one of what is not its to give,
  // everything else as it may: each alone, so that nothing but its own check refuses it. env
  // above all: it reaches the seat's process (PATH, NODE_OPTIONS, another account).
  it("refused, each on its own: nothing written", async (t) => {
    const refused: Record<string, Record<string, unknown>> = {
      env: { env: { NODE_OPTIONS: "--require /tmp/x.js" } },
      "the account through env": { env: { CLAUDE_CONFIG_DIR: "/tmp/other" } },
      "an empty env": { env: {} },
      env_pass: { env_pass: ["GITHUB_TOKEN"] },
      replace: { replace: true },
      "run always": { run: "always" },
      "a skipping mode": { permission_mode: "bypassPermissions" },
      "a mode asking less: auto": { permission_mode: "auto" },
      "a mode asking less: acceptEdits": { permission_mode: "acceptEdits" },
      "a mode asking less: dontAsk": { permission_mode: "dontAsk" },
      "an unknown mode": { permission_mode: "yolo" },
      "its own argv": { argv: ["sh", "-c", "anything"] },
      "--allowedTools": { argv: ["claude", "--allowedTools", "Bash(batolin:*)"] },
      "an option": { options: { provider: "p" } },
      "a prompt over 8 KiB": { prompt: "é".repeat(4 * 1024 + 1) },
    };
    const on = rig(t);
    for (const [what, more] of Object.entries(refused)) {
      for (const kind of ["unclaimed", "seat"] as const) {
        const r = on(kind, { ...PLAIN, ...more });
        assert.deepEqual([r.code, r.seats], ["not_allowed", undefined], `${what}, ${kind}`);
      }
    }
  });

  // Fails if a session may not declare a plain seat, or it is written with more than a session's
  // default: Claude Code's without --allowedTools; the largest prompt included.
  it("a plain one: written with a session's default command", async (t) => {
    const prompt = "é".repeat(4 * 1024);
    const r = await add(t, "unclaimed", { ...PLAIN, prompt, permission_mode: "plan" });
    assert.equal(r.code, null);
    assert.deepEqual(r.seats, [
      {
        line: "team",
        name: "dev",
        kind: "claude-code",
        run: "on_message",
        start: { argv: ["claude"], cwd: "/tmp/w", permission_mode: "plan", prompt },
      },
    ]);
  });

  // Fails if an operator is held to a session's limits, or gets a session's default command.
  it("an operator: all of it", async (t) => {
    const r = await add(t, "operator", {
      ...PLAIN,
      run: "always",
      permission_mode: "bypassPermissions",
      env: { A: "b" },
      env_pass: ["LANG"],
    });
    assert.equal(r.code, null);
    const [seat] = r.seats as { start: Record<string, unknown> }[];
    assert.deepEqual(seat?.start["argv"], ["claude", "--allowedTools", "Bash(batolin:*)"]);
    assert.deepEqual(seat?.start["env"], { A: "b" });
  });

  // Fails if a session's account is not written as the host's one account variable, as the
  // account taken in is written (the launcher compares them as they are; a link the session
  // named could be pointed elsewhere afterwards), or may be one not taken in (however much it
  // looks like one).
  it("the account: one taken in", async (t) => {
    const dirs = realpathSync(new Sandbox(t).home);
    const account = join(dirs, "account");
    const other = join(dirs, "other");
    for (const d of [account, other]) mkdirSync(join(d, "projects"), { recursive: true });
    symlinkSync(account, join(dirs, "link"));
    const taken = (written: string) => ({
      "claude-code": { scan: [{ CLAUDE_CONFIG_DIR: written }] },
    });
    const adapters = taken(account);
    const spellings = [account, `${account}/`, join(dirs, "link")];
    for (const written of spellings) {
      for (const given of spellings) {
        for (const kind of ["unclaimed", "operator"] as const) {
          const o = { adapters: taken(written) };
          const ok = await add(t, kind, { ...PLAIN, account: given }, o);
          const [seat] = (ok.seats ?? []) as { start: Record<string, unknown> }[];
          const what = `${kind}, ${given}: ${ok.code}`;
          assert.deepEqual(seat?.start["env"], { CLAUDE_CONFIG_DIR: written }, what);
        }
      }
    }
    // The default account, named: it is written nowhere, so no variable.
    const own = join(homedir(), ".claude");
    mkdirSync(own, { recursive: true });
    const byName = await add(t, "unclaimed", { ...PLAIN, account: own }, { adapters });
    const [seat] = (byName.seats ?? []) as { start: Record<string, unknown> }[];
    assert.deepEqual([byName.code, seat?.start["env"]], [null, undefined]);
    // adapters.<host>.env naming another does not change what no variable means: ~/.claude named
    // is written by none, taken in or not; the one `env` names is written out.
    const env = { CLAUDE_CONFIG_DIR: account };
    for (const [kind, scan] of [
      ["operator", []],
      ["operator", [{}]],
      ["unclaimed", [{}]],
    ] as const) {
      const o = { adapters: { "claude-code": { env, scan } } };
      const envOf = async (named: string) => {
        const r = await add(t, kind, { ...PLAIN, account: named }, o);
        const [x] = (r.seats ?? []) as { start: Record<string, unknown> }[];
        return [r.code, x?.start["env"]];
      };
      assert.deepEqual(await envOf(own), [null, undefined], kind);
      assert.deepEqual(await envOf(account), [null, env], kind);
    }
    // Its own directory written out by `env` or a scan entry: as that has it (an account that must
    // be taken in is compared as it is written).
    for (const written of [own, `${own}/`]) {
      const entry = { CLAUDE_CONFIG_DIR: written };
      for (const settings of [{ env: entry }, { env, scan: [entry] }]) {
        for (const kind of ["operator", "unclaimed"] as const) {
          const o = { adapters: { "claude-code": settings } };
          const r = await add(t, kind, { ...PLAIN, account: own }, o);
          const [x] = (r.seats ?? []) as { start: Record<string, unknown> }[];
          assert.deepEqual(x?.start["env"], entry, `${kind}, ${JSON.stringify(settings)}`);
        }
      }
    }
    for (const given of [other, join(dirs, "nowhere")]) {
      const r = await add(t, "unclaimed", { ...PLAIN, account: given }, { adapters });
      assert.deepEqual([r.code, r.seats], ["not_allowed", undefined], given);
    }
    // Another host's account is not this one's.
    const dsh = { dsh: { scan: [{ DSH_HOME: other }] } };
    const wrong = await add(t, "unclaimed", { ...PLAIN, account: other }, { adapters: dsh });
    assert.equal(wrong.code, "not_allowed");
    const person = await add(t, "operator", { ...PLAIN, account: other }, { adapters });
    assert.equal(person.code, null, "a person: any");
    const [any] = person.seats as { start: Record<string, unknown> }[];
    assert.deepEqual(any?.start["env"], { CLAUDE_CONFIG_DIR: other }, "as given");
  });

  // Fails if a session's seat without an account is taken on a host whose default account counts
  // only once taken in (dsh's ~/.dsh), when it was not; or is refused when it was.
  it("no account given: the default one, where it must be taken in", async (t) => {
    const facts = () => ({ account_env: ["DSH_HOME"], default_account: "explicit" as const });
    const dsh = { ...PLAIN, host: "dsh", options: { provider: "p", model: "m" }, check: true };
    const other = { dsh: { scan: [{ DSH_HOME: join(TEST_HOME, "elsewhere") }] } };
    for (const adapters of [{}, other]) {
      const r = await add(t, "unclaimed", dsh, { facts, adapters });
      assert.deepEqual([r.code, r.seats], ["not_allowed", undefined]);
    }
    const own = await add(t, "unclaimed", dsh, { adapters: { dsh: { env: {} } } });
    assert.equal(own.code, null, "taken in");
    assert.equal((await add(t, "operator", dsh)).code, null, "a person's: written");
  });

  // Fails if a session's seat without an account reaches the host's own directory while only
  // another is taken in (config.json's env names that one), or is refused once it is taken in; or
  // if an empty value in env is written out, or keeps the directory it means from counting.
  it("no account given, env naming another: refused until the host's own is taken in", async (t) => {
    const dirs = realpathSync(new Sandbox(t).home);
    const own = join(homedir(), ".claude");
    mkdirSync(own, { recursive: true });
    const env = { CLAUDE_CONFIG_DIR: dirs };
    const by = (kind: "operator" | "unclaimed", settings: object, more: object = {}) =>
      add(t, kind, { ...PLAIN, ...more }, { adapters: { "claude-code": settings } });
    const envOf = (r: { seats?: unknown }) =>
      ((r.seats ?? []) as { start: Record<string, unknown> }[])[0]?.start["env"];
    const refused = await by("unclaimed", { env });
    assert.deepEqual([refused.code, refused.seats], ["not_allowed", undefined]);
    assert.equal((await by("operator", { env })).code, null, "a person's: written");
    const empty = { CLAUDE_CONFIG_DIR: "" };
    for (const settings of [
      { env, scan: [{ CLAUDE_CONFIG_DIR: own }] },
      { env, scan: [{}] },
      { env, scan: [empty] },
      { env: empty },
      { scan: [env] },
    ]) {
      const r = await by("unclaimed", settings);
      assert.deepEqual([r.code, envOf(r)], [null, undefined], JSON.stringify(settings));
    }
    for (const kind of ["operator", "unclaimed"] as const) {
      const r = await by(kind, { env: empty }, { account: own });
      assert.deepEqual([r.code, envOf(r)], [null, undefined], `${kind}: an empty one is none`);
    }
    // Not a way around: a session gives no env, an empty account variable included.
    const around = await by("unclaimed", { env }, { env: empty });
    assert.deepEqual([around.code, around.seats], ["not_allowed", undefined]);
  });

  // Fails if a session may declare a name a person's wildcard seat covers (its own declaration
  // would come first), or not one beside it, or on another line.
  it("a name a wildcard seat covers: a person's only", async (t) => {
    const start = { argv: ["claude"], cwd: "/tmp/w", prompt: "p" };
    const name = { prefix: "dev" };
    const wild = { line: "team", name, kind: "claude-code", run: "on_message", start };
    const o = { before: [wild] };
    const covered = await add(t, "unclaimed", { ...PLAIN, name: "dev1" }, o);
    assert.deepEqual([covered.code, covered.seats], ["not_allowed", [wild]]);
    assert.equal((await add(t, "unclaimed", PLAIN, o)).code, null, "beside it");
    const elsewhere = { ...PLAIN, name: "dev1", line: "other" };
    assert.equal((await add(t, "unclaimed", elsewhere, o)).code, null, "another line");
    assert.equal((await add(t, "operator", { ...PLAIN, name: "dev1" }, o)).code, null);
  });

  // Fails if seat.add with `check` writes anything, or does not refuse what it would refuse
  // without; or if it wants the dsh profile there (it is made after the check).
  it("check: every refusal, nothing written", async (t) => {
    const ok = await add(t, "operator", { ...PLAIN, check: true });
    assert.deepEqual([ok.code, ok.seats], [null, undefined]);
    const { declaration, sha256, ...rest } = ok.r as Record<string, unknown>;
    assert.deepEqual(rest, { changed: false, backup: null });
    assert.deepEqual((declaration as { name: string }).name, "dev");
    assert.match(String(sha256), /^[0-9a-f]{64}$/);
    assert.equal(existsSync(join(ok.home, "config.json.bak")), false);
    const start = { argv: ["claude"], cwd: "/tmp/w", prompt: "old" };
    const before = [{ line: "team", name: "dev", kind: "claude-code", run: "manual", start }];
    const twice = await add(t, "operator", { ...PLAIN, check: true }, { before });
    assert.deepEqual([twice.code, twice.seats], ["bad_request", before]);
    const session = await add(t, "unclaimed", { ...PLAIN, run: "always", check: true });
    assert.equal(session.code, "not_allowed");
    const account = join(realpathSync(new Sandbox(t).home), "dsh");
    mkdirSync(account);
    const adapters = { dsh: { scan: [{ DSH_HOME: account }] } };
    const options = { provider: "p", model: "m" };
    const dsh = { ...PLAIN, host: "dsh", account, options };
    assert.equal((await add(t, "unclaimed", { ...dsh, check: true }, { adapters })).code, null);
    assert.equal((await add(t, "unclaimed", dsh, { adapters })).code, "not_allowed");
  });

  // Fails if a session's dsh seat may name a profile that is not there or not a name, start dsh
  // with anything more, or set an option besides its provider and model.
  it("dsh: a profile that is there; provider and model only", async (t) => {
    const account = join(realpathSync(new Sandbox(t).home), "dsh");
    const adapters = { dsh: { scan: [{ DSH_HOME: account }] } };
    mkdirSync(join(account, "profiles", "batolin"), { recursive: true });
    mkdirSync(join(account, "outside"));
    const options = { provider: "p", model: "m" };
    const params = { ...PLAIN, host: "dsh", account, options };
    assert.equal((await add(t, "unclaimed", params, { adapters })).code, null);
    const strict = { ...params, permission_mode: "read-only" };
    assert.equal((await add(t, "unclaimed", strict, { adapters })).code, null);
    const on = rig(t, { adapters });
    for (const more of [
      { argv: ["dsh", "--profile", "nope"] },
      { argv: ["dsh", "--profile", "../outside"] },
      { argv: ["dsh", "--profile", "batolin", "--yolo"] },
      { options: { ...options, approvals: "ask" } },
      { permission_mode: "workspace-write" },
      { permission_mode: "danger-full-access" },
    ]) {
      const r = on("unclaimed", { ...params, ...more });
      assert.deepEqual([r.code, r.seats], ["not_allowed", undefined], JSON.stringify(more));
    }
  });

  // Fails if a session may let a Codex seat, its own to be, send what it reads to other people's
  // seats (batolin_socket), give it another sandbox than read-only, or set it any other option.
  it("codex: a model only; whether it reaches batolin is a person's to say", async (t) => {
    const account = join(realpathSync(new Sandbox(t).home), "codex");
    mkdirSync(account);
    const on = rig(t, { adapters: { codex: { scan: [{ CODEX_HOME: account }] } } });
    const params = { ...PLAIN, host: "codex", account, options: { model: "m" } };
    assert.equal(on("unclaimed", params).code, null);
    for (const more of [
      { options: { batolin_socket: "allow" } },
      { options: { model: "m", batolin_socket: "deny" } },
      { permission_mode: "workspace-write" },
      { permission_mode: "danger-full-access" },
      { argv: ["codex", "--yolo"] },
    ]) {
      const r = on("unclaimed", { ...params, name: "other", ...more });
      assert.equal(r.code, "not_allowed", JSON.stringify(more));
    }
  });

  // Fails if what the host's adapter declared is not what a session's seat is judged by, or an
  // external host that has declared nothing is taken from a session.
  it("judged by the adapter's declaration; an external host without one refused", async (t) => {
    const params = { ...PLAIN, permission_mode: "wild" };
    const declares = (modes?: string[]) => () => ({
      account_env: ["CLAUDE_CONFIG_DIR"],
      ...(modes === undefined ? {} : { session_permission_modes: modes }),
    });
    assert.equal((await add(t, "unclaimed", params, { facts: declares(["wild"]) })).code, null);
    for (const facts of [declares([]), declares()]) {
      assert.equal((await add(t, "unclaimed", params, { facts })).code, "not_allowed");
      assert.equal((await add(t, "unclaimed", PLAIN, { facts })).code, null, "none given");
    }
    const external = await add(t, "unclaimed", { ...PLAIN, host: "other", argv: ["other"] });
    assert.equal(external.code, "not_allowed");
    const operator = await add(t, "operator", { ...PLAIN, host: "other", argv: ["other"] });
    assert.equal(operator.code, null);
  });

  // Fails if a seat the host's adapter would refuse is written; a parameter seat.add does not
  // know is ignored; or a seat written over leaves no backup of the file as it was.
  it("the host's checks, unknown parameters, the backup", async (t) => {
    const checked = await add(t, "operator", PLAIN, { hostCheck: () => "/seats/0: no" });
    assert.deepEqual([checked.code, checked.seats], ["bad_request", undefined]);
    const unknown = await add(t, "operator", { ...PLAIN, restart: "permanent" });
    assert.deepEqual([unknown.code, unknown.seats], ["bad_request", undefined]);
    const start = { argv: ["claude"], cwd: "/tmp/w", prompt: "old" };
    const before = [{ line: "team", name: "dev", kind: "claude-code", run: "manual", start }];
    const twice = await add(t, "operator", PLAIN, { before });
    assert.deepEqual([twice.code, twice.seats], ["bad_request", before]);
    const over = await add(t, "operator", { ...PLAIN, replace: true }, { before });
    assert.equal(over.seats?.length, 1);
    assert.notDeepEqual(over.seats, before);
    const backup = join(over.home, "config.json.bak");
    const { declaration, sha256: _, ...rest } = over.r as Record<string, unknown>;
    assert.deepEqual(rest, { changed: true, backup });
    assert.deepEqual(over.seats, [declaration], "what was written");
    assert.equal(existsSync(backup), true);
    assert.deepEqual(JSON.parse(readFileSync(backup, "utf8")).seats, before);
  });

  // Fails if an operator's connection that asks for a session's limits (the page, 0051) may declare
  // what a session may not; is not made to write the permission mode out where the host has one
  // that asks; writes without what the check gave; or if a session's is held to more by it.
  it("limited: as a session, the mode written out, what was seen", async (t) => {
    const cwd = realpathSync(new Sandbox(t).home);
    const page = { ...PLAIN, cwd, limited: true, permission_mode: "manual" };
    const no = async (params: Record<string, unknown>, code: string) => {
      const r = await add(t, "operator", { ...page, check: true, ...params });
      assert.deepEqual([r.code, r.seats], [code, undefined], JSON.stringify(params));
    };
    for (const more of [
      { run: "always" },
      { argv: ["claude", "--allowedTools", "Bash(batolin:*)"] },
      { env: { A: "b" } },
      { env_pass: ["A"] },
      { replace: true },
      { permission_mode: "auto" },
      { permission_mode: "bypassPermissions" },
      { account: "/tmp" },
    ]) {
      await no(more, "not_allowed");
    }
    await no({ permission_mode: undefined }, "bad_request");
    await no({ limited: "yes" }, "bad_request");
    writeFileSync(join(cwd, "file"), "");
    for (const bad of [join(cwd, "none"), join(cwd, "file"), "relative", undefined]) {
      await no({ cwd: bad }, "bad_request");
    }
    symlinkSync(cwd, join(cwd, "link"));
    const link = { ...page, cwd: join(cwd, "link"), check: true };
    assert.equal((await add(t, "operator", link)).code, null, "a link to one");
    await no({ sha256: "x" }, "bad_request");
    await no({ check: false }, "bad_request");
    const on = rig(t);
    const seen = on("operator", { ...page, check: true });
    assert.equal(seen.code, null);
    const { sha256, declaration } = seen.r as unknown as {
      sha256: string;
      declaration: object;
    };
    // Another seat than the one looked at.
    const other = on("operator", { ...page, prompt: "other", sha256 });
    assert.deepEqual([other.code, other.seats], ["file_changed", undefined]);
    const written = on("operator", { ...page, sha256 });
    assert.deepEqual([written.code, written.seats], [null, [declaration]]);
    assert.deepEqual((declaration as { start: { argv: string[] } }).start.argv, ["claude"]);
    // The same again: config.json is another by now, said before that it is declared.
    assert.equal(on("operator", { ...page, sha256 }).code, "file_changed");
    // A session's: the mode need not be written out, nor what was seen.
    assert.equal((await add(t, "unclaimed", PLAIN)).code, null);
    assert.equal((await add(t, "unclaimed", { ...PLAIN, limited: true })).code, null);
    assert.equal((await add(t, "operator", { ...PLAIN, run: "always" })).code, null);
  });

  // Fails if the page's dsh seat is taken at the check with a profile that is not there: nobody
  // makes it afterwards, as the command line does.
  it("limited: the dsh profile there at the check already", async (t) => {
    const account = join(realpathSync(new Sandbox(t).home), "dsh");
    const adapters = { dsh: { scan: [{ DSH_HOME: account }] } };
    mkdirSync(join(account, "profiles"), { recursive: true });
    const options = { provider: "p", model: "m" };
    const params = {
      ...PLAIN,
      cwd: account,
      host: "dsh",
      account,
      options,
      limited: true,
      check: true,
    };
    const none = await add(t, "operator", params, { adapters });
    assert.deepEqual([none.code, none.seats], ["not_allowed", undefined]);
    mkdirSync(join(account, "profiles", "batolin"));
    // dsh has no mode that asks: it need not be written out.
    assert.equal((await add(t, "operator", params, { adapters })).code, null);
  });

  // Fails if config.json changed after it was looked at is written over: changed before the
  // request, or between its being read and written.
  it("sha256: config.json changed since is left as it is", async (t) => {
    const on = rig(t);
    const looked = on("operator", { ...PLAIN, check: true });
    const file = join(looked.home, "config.json");
    const { sha256 } = looked.r as unknown as { sha256: string };
    const text = `${readFileSync(file, "utf8")}\n`;
    writeFileSync(file, text, { mode: 0o600 });
    assert.equal(on("operator", { ...PLAIN, sha256 }).code, "file_changed");
    assert.equal(readFileSync(file, "utf8"), text);
    // Between its being read and written: seen or not, not written over.
    const theirs = JSON.stringify({ version: 1, seats: [] });
    const beforeWrite = (home: string) => writeFileSync(join(home, "config.json"), theirs);
    for (const [seen, code] of [
      [true, "file_changed"],
      [false, "bad_request"],
    ] as const) {
      const racing = rig(t, { beforeWrite });
      const at = racing("operator", { ...PLAIN, check: true }).r as unknown as { sha256: string };
      const r = racing("operator", { ...PLAIN, ...(seen ? { sha256: at.sha256 } : {}) });
      assert.deepEqual([r.code, r.seats], [code, []]);
    }
  });

  // Fails if the local process as it runs does not hold a session's connection to this (the
  // caller as it recognised it, not as the command line says).
  it("over the socket: a session's connection held to it, an operator's not", async (t) => {
    const sb = new Sandbox(t, { config: true });
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
    // 400: a command in a Claude Code session.
    const row = (pid: number, ppid: number, name: string) =>
      `${pid} ${ppid} ${process.geteuid?.() ?? 0} Wed Dec 23 10:00:00 2026 ${name} ${name}`;
    const table = `${row(390, 1, "claude")}\n${row(400, 390, "zsh")}`;
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      snapshots: new ProcessSnapshots({ read: async () => table }),
    }));
    await local.start(identity(sb.home));
    const session = await sb.raw();
    t.after(() => session.close());
    const hello = await session.hello({ pid: 400 });
    assert.equal((hello["caller"] as { kind?: string }).kind, "unclaimed");
    const refused = await session.request("seat.add", { ...PLAIN, env: { PATH: "/tmp" } });
    assert.equal((refused["error"] as { code?: string } | undefined)?.code, "not_allowed");
    assert.equal(seatsOf(sb.home), undefined);
    assert.equal((await session.request("seat.add", PLAIN))["ok"], true);
    const operator = await sb.raw();
    t.after(() => operator.close());
    await operator.hello();
    const more = { ...PLAIN, name: "ops", env: { A: "b" } };
    assert.equal((await operator.request("seat.add", more))["ok"], true);
    assert.equal(seatsOf(sb.home)?.length, 2);
  });
});

describe("how an account named is written", () => {
  // Fails if one not taken in is not told apart from the default one (a session is refused then,
  // also when a link was pointed elsewhere since it was checked).
  it("asTakenIn: taken in or not, and how", (t) => {
    const dir = realpathSync(new Sandbox(t).home);
    const at = (accounts: Parameters<typeof asTakenIn>[3], own: string | null = null) => {
      const r = asTakenIn("h", dir, "V", accounts, own);
      return [r.taken, r.written];
    };
    assert.deepEqual(at([]), [false, dir]);
    assert.deepEqual(at([], dir), [false, null], "the host's own, not taken in");
    assert.deepEqual(at([{ host: "other", config_dir: dir, env: {} }]), [false, dir]);
    assert.deepEqual(at([{ host: "h", config_dir: dir, env: {} }], dir), [true, null]);
    assert.deepEqual(at([{ host: "h", config_dir: dir, env: { V: "as" } }], dir), [true, "as"]);
  });

  // Fails if a session's account, one taken in when it was checked and another by the time it is
  // written, is written as the session named it.
  it("a link pointed elsewhere between the two looks: refused", async (t) => {
    const dirs = realpathSync(new Sandbox(t).home);
    const [taken, other, link] = ["taken", "other", "link"].map((n) => join(dirs, n)) as [
      string,
      string,
      string,
    ];
    mkdirSync(taken);
    mkdirSync(other);
    symlinkSync(taken, link);
    const sb = new Sandbox(t, { config: true });
    const store = Store.open(sb.paths.store, { fullfsync: false });
    t.after(() => store.close());
    const p = localParts(sb.paths, store, () => {});
    const accounts = [
      { host: "claude-code", config_dir: taken, env: { CLAUDE_CONFIG_DIR: taken } },
    ];
    const handler = new Map(
      accountHandlers({
        home: sb.home,
        config: p.config,
        adoption: (p.rules as NonNullable<typeof p.rules>).adoption,
        accountEnv: () => undefined,
        configured: () => accounts,
        // Asked for between the check and the writing: the link pointed elsewhere then.
        seatFacts: () => ({
          get account_env() {
            if (checked) {
              rmSync(link);
              symlinkSync(other, link);
            }
            return ["CLAUDE_CONFIG_DIR"];
          },
          get session_permission_modes() {
            checked = true;
            return ["plan"];
          },
        }),
      }),
    ).get("seat.add") as (ctx: RequestContext) => unknown;
    let checked = false;
    const frame = { id: "1", op: "seat.add", ...PLAIN, permission_mode: "plan", account: link };
    const ctx = { caller: { kind: "unclaimed" }, request: { frame } } as unknown as RequestContext;
    assert.throws(
      () => handler(ctx),
      (e: { code?: string }) => e.code === "not_allowed",
    );
    assert.equal(checked, true);
    assert.equal(seatsOf(sb.home), undefined);
  });
});

describe("batolin seat add as a session", () => {
  // Fails if a session's seat add cannot be recorded (setup.record's commands lack it), is not
  // written with a session's defaults (Claude Code without --allowedTools), or a session's --run
  // always, --replace or own command are not refused before anything is written.
  it("recorded and written with a session's defaults; what it may not set refused", async (t) => {
    const sb = await serve(t);
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: "/usr/bin:/bin" };
    const asSession = (argv: string[]) =>
      main(
        argv,
        {
          env,
          stdin: Readable.from([]),
          stdout: new PassThrough().resume(),
          stderr: new PassThrough().resume(),
          inHostSession: async () => true,
        },
        COMMANDS,
      );
    for (const more of [["--run", "always"], ["--replace"], ["--", "sh", "-c", "x"]]) {
      assert.notEqual(
        await asSession([
          "seat",
          "add",
          "dev",
          "--host",
          "claude-code",
          "--cwd",
          sb.home,
          "--yes",
          ...more,
        ]),
        EXIT.ok,
        more.join(" "),
      );
    }
    assert.equal(seatsOf(sb.home), undefined);
    const code = await asSession([
      "seat",
      "add",
      "dev",
      "--host",
      "claude-code",
      "--cwd",
      sb.home,
      "--yes",
    ]);
    assert.equal(code, EXIT.ok);
    const [written] = seatsOf(sb.home) as { start: { argv: string[] } }[];
    assert.deepEqual(written?.start.argv, ["claude"]);
  });

  // Fails if a Codex seat is not written with its defaults and the model given, or the person is not
  // told that it cannot answer, or that its directory is in no git repository; or a session may
  // declare one that is not held to the sandbox, or in ~/.codex nobody took in.
  it("a Codex seat: its defaults, and what to know of it", async (t) => {
    const sb = await serve(t);
    const home = realpathSync(sb.home);
    const codex = join(home, "codex-taken");
    mkdirSync(join(home, ".codex"));
    mkdirSync(codex);
    mkdirSync(join(home, "repo", ".git"), { recursive: true });
    const scan = { version: 1, adapters: { codex: { scan: [{ CODEX_HOME: codex }] } } };
    writeFileSync(join(home, "config.json"), JSON.stringify(scan), { mode: 0o600 });
    const env = { BATOLIN_HOME: home, HOME: home, PATH: "/usr/bin:/bin" };
    const add = (session: boolean, name: string, cwd: string, ...more: string[]) =>
      cli(
        ["seat", "add", `team:${name}`, "--host", "codex", "--cwd", cwd, "--yes", ...more],
        env,
        "",
        session,
      );
    const plain = await add(false, "one", home, "--model", "m", "--account", codex);
    assert.equal(plain.code, EXIT.ok, plain.stderr);
    // What its sandbox lets it do, and with whom (4.11); elsewhere than on macOS, that it cannot.
    assert.match(
      plain.stderr,
      process.platform === "darwin"
        ? /reaches batolin and nothing else.*your files included.*other people.*batolin_socket/
        : /receive messages and cannot answer them: .*macOS only/,
    );
    assert.match(
      plain.stderr,
      /read-only: for as long as this seat has an instance.* no codex session/,
    );
    assert.match(plain.stderr, /Codex runs only in a git repository.*--skip-git-repo-check/);
    const [one] = seatsOf(home) as { kind: string; start: Record<string, unknown> }[];
    assert.equal(one?.kind, "codex");
    assert.deepEqual(one?.start["argv"], ["codex"]);
    assert.deepEqual(one?.start["options"], { model: "m" });
    assert.deepEqual(one?.start["env"], { CODEX_HOME: codex });
    const free = await add(
      false,
      "two",
      join(home, "repo"),
      ...["--account", codex, "--permission-mode", "danger-full-access"],
    );
    assert.equal(free.code, EXIT.ok, free.stderr);
    assert.doesNotMatch(free.stderr, /cannot answer|reaches batolin|git repository|read-only/);
    const two = seatsOf(home)?.[1] as { start: Record<string, unknown> };
    assert.equal(two.start["options"], undefined);
    assert.match(plain.stderr, /not what your own Codex settings say: no network.*rules files/);
    assert.doesNotMatch(free.stderr, /your own Codex settings/);
    // One that would not start is not written.
    const count = seatsOf(home)?.length;
    const yolo = await add(false, "yolo", home, "--account", codex, "--", "codex", "--yolo");
    assert.equal(yolo.code, EXIT.usage);
    assert.match(yolo.stderr, /--yolo.*write start\.permission_mode/);
    assert.equal(seatsOf(home)?.length, count);
    // A session's.
    const mine = ["--account", codex, "--permission-mode"];
    assert.equal((await add(true, "three", home, ...mine, "read-only")).code, EXIT.ok);
    for (const mode of ["workspace-write", "danger-full-access"]) {
      assert.match((await add(true, "four", home, ...mine, mode)).stderr, /may not declare/);
    }
    assert.match(
      (await add(true, "four", home)).stderr,
      /the default account \(.*\/\.codex\) is not a codex/,
    );
    assert.equal(seatsOf(home)?.length, 3);
    // A person's in ~/.codex, not taken in: written, and told the command that takes that one in.
    const own = await add(false, "six", home);
    assert.match(
      own.stderr,
      /not taken in, so it is not started.*batolin account add --host codex/,
    );
    const usage = await add(false, "five", home, "--provider", "p", "--account", codex);
    assert.equal(usage.code, EXIT.usage);
  });

  // Fails if a dsh seat that would never start, its sandbox writing batolin's data directory, is
  // written, a profile made for it, or a person's is let through; or one elsewhere is refused.
  it("a sandbox that could write batolin's own: not declared", async (t) => {
    const sb = await serve(t);
    const home = realpathSync(sb.home);
    const { env, calls } = fakeDsh(home);
    const add = (cwd: string, ...more: string[]) =>
      cli(
        [
          ...["seat", "add", "team:dev", "--host", "dsh", "--cwd", cwd, "--yes"],
          ...["--provider", "p", "--model", "m", ...more],
        ],
        env,
      );
    for (const cwd of [home, join(home, "..")]) {
      const r = await add(cwd);
      assert.equal(r.code, EXIT.usage, r.stderr);
      assert.match(r.stderr, /give it another working directory.*workspace-write.*data directory/);
      assert.equal(seatsOf(home), undefined);
      assert.equal(existsSync(calls), false, "dsh not run");
    }
    assert.equal((await add(home, "--permission-mode", "read-only")).code, EXIT.ok);
  });

  // Fails if what a session may not declare is written, or a dsh profile, a backup or a record is
  // left behind, when only the command line can tell that it is a session's (its variables
  // cleared: the local process takes the connection for an operator's); or if a person's seat
  // that is refused leaves a profile.
  it("its variables cleared: held to the same, nothing left behind", async (t) => {
    const sb = await serve(t);
    const home = realpathSync(sb.home);
    const { env, calls } = fakeDsh(home);
    const taken = join(home, "dsh-taken");
    const other = join(home, "dsh-other");
    for (const d of [taken, other]) mkdirSync(join(d, "profiles"), { recursive: true });
    const start = { argv: ["claude"], cwd: "/tmp", prompt: "p" };
    const config = JSON.stringify({
      version: 1,
      adapters: { dsh: { scan: [{ DSH_HOME: taken }] } },
      seats: [
        { line: "team", name: { prefix: "wk" }, kind: "claude-code", run: "on_message", start },
        { line: "team", name: "old", kind: "claude-code", run: "manual", start },
      ],
    });
    writeFileSync(join(home, "config.json"), config, { mode: 0o600 });
    const run = (session: boolean, target: string, host: string, more: string[]) =>
      cli(
        [
          ...["seat", "add", target, "--host", host, "--cwd", home, "--yes", ...more],
          // A person's without a sandbox: a test's data directory is in a temporary one (4.8).
          ...(session || host !== "dsh" ? [] : ["--permission-mode", "danger-full-access"]),
        ],
        env,
        "",
        session,
      );
    const model = ["--provider", "p", "--model", "m"];
    const dsh = (account: string, ...more: string[]) => ["--account", account, ...model, ...more];
    const refused: [string, string, string[]][] = [
      ["team:dev", "claude-code", ["--permission-mode", "bypassPermissions"]],
      ["team:dev", "claude-code", ["--permission-mode", "BypassPermissions"]],
      ["team:dev", "claude-code", ["--permission-mode", "acceptEdits"]],
      ["team:dev", "claude-code", ["--prompt", "x".repeat(9_000)]],
      ["team:dev", "claude-code", ["--account", home]],
      ["team:wk1", "claude-code", []],
      ["team:dev", "dsh", dsh(taken, "--permission-mode", "danger-full-access")],
      ["team:dev", "dsh", dsh(taken, "--permission-mode", "workspace-write")],
      ["team:dev", "dsh", dsh(other)],
      ["team:dev", "dsh", model],
      ["team:wk1", "dsh", dsh(taken)],
    ];
    const untouched = (what: string) => {
      assert.equal(readFileSync(join(home, "config.json"), "utf8"), config, what);
      assert.equal(existsSync(join(home, "config.json.bak")), false, what);
      assert.equal(existsSync(calls), false, `${what}: dsh run`);
    };
    for (const [target, host, more] of refused) {
      const what = [target, host, ...more].join(" ").slice(0, 80);
      const r = await run(true, target, host, more);
      assert.match(r.stderr, /in your own terminal/, what);
      untouched(what);
    }
    // A person's, refused by the local process: declared already.
    const bad = await run(false, "team:old", "dsh", dsh(taken));
    assert.equal(bad.code, EXIT.usage, bad.stderr);
    untouched("a person's");
    // Named by a link: written as the account taken in is.
    const link = join(home, "dsh-link");
    symlinkSync(taken, link);
    const ok = await run(true, "team:dev", "dsh", dsh(link, "--permission-mode", "read-only"));
    assert.equal(ok.code, EXIT.ok, ok.stderr);
    // What a read-only one costs, where it can still be chosen otherwise (4.13).
    const cost = /read-only: for as long as this seat has an instance.*in a terminal of your own/;
    assert.match(ok.stderr, cost);
    assert.ok(existsSync(join(taken, "profiles", "batolin")), "its profile made");
    const added = (seatsOf(home) as { name: unknown; start: { env?: unknown } }[]).find(
      (x) => x.name === "dev",
    );
    assert.deepEqual(added?.start.env, { DSH_HOME: taken });
    // A person's likewise, and shown before anything is asked; one not taken in: as given.
    const mine = await run(false, "team:mine", "dsh", dsh(link));
    assert.equal(mine.code, EXIT.ok, mine.stderr);
    assert.doesNotMatch(mine.stderr, cost);
    assert.ok(
      mine.stderr.includes(`its account ${link}, taken in already, is written as: ${taken}`),
    );
    const plain = await run(false, "team:plain", "dsh", dsh(other));
    assert.equal(plain.code, EXIT.ok, plain.stderr);
    assert.doesNotMatch(plain.stderr, /is written as|its account/);
    // None named: which directory that is, and, once declared, that it is not taken in; each on a
    // line of its own.
    const none = await run(false, "team:none", "dsh", model);
    assert.equal(none.stderr.match(/not taken in/g)?.length, 1, none.stderr);
    assert.doesNotMatch(none.stderr, /\?/);
    assert.ok(
      none.stderr.includes(`its account: ${join(home, ".dsh")} (the host's own`),
      none.stderr,
    );
    const envs = Object.fromEntries(
      (seatsOf(home) as { name: unknown; start: { env?: unknown } }[]).map((x) => [
        String(x.name),
        x.start.env,
      ]),
    );
    assert.deepEqual([envs["mine"], envs["plain"]], [{ DSH_HOME: taken }, { DSH_HOME: other }]);
  });
});

describe("dsh run with a time limit", () => {
  // Fails if, at the limit, only dsh itself is ended, or it is only asked to: a dsh that ignores
  // SIGTERM, and what it started, must both be gone (its process group, then SIGKILL).
  it("the whole process group ended, SIGKILL after SIGTERM", async (t) => {
    const signal = (pid: number, s: NodeJS.Signals | 0) => {
      try {
        return process.kill(pid, s);
      } catch {
        return false;
      }
    };
    let file = "";
    const pids = () =>
      existsSync(file) ? readFileSync(file, "utf8").trim().split(" ").map(Number) : [];
    // Before the sandbox's own clean-up, which takes the pids' file away.
    t.after(() => {
      for (const p of pids()) signal(p, "SIGKILL");
    });
    const sb = new Sandbox(t);
    file = join(sb.home, "pids");
    const exe = join(sb.home, "dsh");
    // An ignored signal stays ignored in what sh starts.
    writeFileSync(exe, `#!/bin/sh\ntrap '' TERM\nsleep 60 &\necho "$$ $!" > "${file}"\nwait\n`, {
      mode: 0o755,
    });
    const ctx = { env: { PATH: "/usr/bin:/bin" } } as unknown as Parameters<typeof runDsh>[0];
    // A new script's first start may take longer than the limit (macOS checks it, a loaded
    // machine): only a run in which it had started counts, so again with a longer limit.
    for (const limit of [500, 4_000, 16_000]) {
      const late = new Promise<"late">((r) => setTimeout(() => r("late"), limit + 15_000).unref());
      const r = await Promise.race([runDsh(ctx, exe, sb.home, [], limit), late]);
      assert.notEqual(r, "late", `ended within 15 s of its ${limit} ms limit`);
      if (pids().length === 2) break;
    }
    assert.equal(pids().length, 2, "dsh had started");
    for (let i = 0; i < 100 && pids().some((p) => signal(p, 0)); i++) {
      await new Promise((res) => setTimeout(res, 20));
    }
    assert.deepEqual(
      pids().map((p) => signal(p, 0)),
      [false, false],
    );
  });
});
