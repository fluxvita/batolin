import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { EXIT } from "../src/cli/command.ts";
import { runDsh } from "../src/cli/commands/dsh-account.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { accountHandlers } from "../src/local/accounts.ts";
import type { RequestContext } from "../src/local/connections.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { defaultPrompt } from "../src/local/seat-defaults.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox, writeFileSync } from "./helpers.ts";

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

async function cli(argv: string[], env: NodeJS.ProcessEnv, stdin = "") {
  const out: string[] = [];
  const err: string[] = [];
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(
    argv,
    { env, stdin: Readable.from([stdin]), stdout, stderr, inHostSession: async () => false },
    COMMANDS,
  );
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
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

  // Fails if a dsh seat is written without its provider and model (off a terminal: a usage
  // error, nothing written), or without its profile in argv; or its profile, not there, is not
  // made with dsh's own command (--yes), or one there is made again.
  it("dsh: provider and model required; its profile made once", async (t) => {
    const sb = await serve(t);
    const bin = join(sb.home, "bin");
    mkdirSync(bin);
    const calls = join(sb.home, "dsh-calls");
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
    const dshHome = join(sb.home, ".dsh");
    mkdirSync(join(dshHome, "profiles"), { recursive: true });
    const env = { BATOLIN_HOME: sb.home, HOME: sb.home, PATH: `${bin}:/usr/bin:/bin` };
    const add = (more: string[]) =>
      cli(["seat", "add", "team:coder", "--host", "dsh", "--cwd", sb.home, "--yes", ...more], env);
    const none = await add([]);
    assert.equal(none.code, EXIT.usage);
    assert.match(none.stderr, /needs --provider/);
    assert.equal(seatsOf(sb.home), undefined, "nothing written");
    const made = await add(["--provider", "deepseek", "--model", "deepseek-chat"]);
    assert.equal(made.code, EXIT.ok, made.stdout + made.stderr);
    const [seat] = seatsOf(sb.home) as { start: Record<string, unknown> }[];
    assert.deepEqual(seat?.start["argv"], ["dsh", "--profile", "batolin"]);
    assert.deepEqual(seat?.start["options"], { provider: "deepseek", model: "deepseek-chat" });
    assert.ok(existsSync(join(dshHome, "profiles", "batolin")));
    const makes = () =>
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((l) => l.includes("--from-default-profile"));
    assert.deepEqual(makes(), ["--profile batolin --from-default-profile sdk"]);
    const again = await add(["--provider", "deepseek", "--model", "deepseek-chat", "--replace"]);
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
  /** seat.add with `params` from a caller of `kind`: its code (null: done), and the seats then. */
  async function add(
    t: TestContext,
    kind: "operator" | "unclaimed" | "seat",
    params: Record<string, unknown>,
    o: { before?: unknown[]; facts?: Facts; hostCheck?: () => string | null } = {},
  ) {
    const sb = new Sandbox(t, { config: true });
    const seats = o.before === undefined ? {} : { seats: o.before };
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, ...seats }), {
      mode: 0o600,
    });
    let parts: ReturnType<typeof localParts> | null = null;
    const local = inProcessWithStore(t, sb, (store) => {
      parts = localParts(sb.paths, store, () => {});
      return parts;
    });
    await local.start(identity(sb.home));
    const p = parts as unknown as ReturnType<typeof localParts>;
    const handler = new Map(
      accountHandlers({
        home: sb.home,
        config: p.config,
        adoption: (p.rules as NonNullable<typeof p.rules>).adoption,
        accountEnv: () => undefined,
        ...(o.facts === undefined ? {} : { seatFacts: o.facts }),
        ...(o.hostCheck === undefined ? {} : { hostCheck: o.hostCheck }),
      }),
    ).get("seat.add") as (ctx: RequestContext) => { changed: boolean; backup: string | null };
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
  }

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
      "an unknown mode": { permission_mode: "yolo" },
      "its own argv": { argv: ["sh", "-c", "anything"] },
      "--allowedTools": { argv: ["claude", "--allowedTools", "Bash(batolin:*)"] },
      "an option": { options: { provider: "p" } },
      "a prompt over 8 KiB": { prompt: "é".repeat(4 * 1024 + 1) },
    };
    for (const [what, more] of Object.entries(refused)) {
      for (const kind of ["unclaimed", "seat"] as const) {
        const r = await add(t, kind, { ...PLAIN, ...more });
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

  // Fails if a session's account is anything but the host's one account variable, or a directory
  // account.add would not take from it (not there, or in a version-controlled working tree).
  it("the account: a directory outside any working tree", async (t) => {
    const dirs = new Sandbox(t).home;
    const account = join(dirs, "account");
    mkdirSync(account);
    const ok = await add(t, "unclaimed", { ...PLAIN, account });
    const [seat] = ok.seats as { start: Record<string, unknown> }[];
    assert.deepEqual(seat?.start["env"], { CLAUDE_CONFIG_DIR: account });
    const missing = await add(t, "unclaimed", { ...PLAIN, account: join(dirs, "nowhere") });
    assert.deepEqual([missing.code, missing.seats], ["not_allowed", undefined]);
    const inTree = join(dirs, "repo", ".claude");
    mkdirSync(inTree, { recursive: true });
    mkdirSync(join(dirs, "repo", ".git"));
    const tracked = await add(t, "unclaimed", { ...PLAIN, account: inTree });
    assert.deepEqual([tracked.code, tracked.seats], ["not_allowed", undefined]);
  });

  // Fails if a session's dsh seat may name a profile that is not there or not a name, start dsh
  // with anything more, or set an option besides its provider and model.
  it("dsh: a profile that is there; provider and model only", async (t) => {
    const account = join(new Sandbox(t).home, "dsh");
    mkdirSync(join(account, "profiles", "batolin"), { recursive: true });
    mkdirSync(join(account, "outside"));
    const options = { provider: "p", model: "m" };
    const params = { ...PLAIN, host: "dsh", account, options };
    assert.equal((await add(t, "unclaimed", params)).code, null);
    for (const more of [
      { argv: ["dsh", "--profile", "nope"] },
      { argv: ["dsh", "--profile", "../outside"] },
      { argv: ["dsh", "--profile", "batolin", "--yolo"] },
      { options: { ...options, approvals: "ask" } },
      { permission_mode: "danger-full-access" },
    ]) {
      const r = await add(t, "unclaimed", { ...params, ...more });
      assert.deepEqual([r.code, r.seats], ["not_allowed", undefined], JSON.stringify(more));
    }
  });

  // Fails if what the host's adapter declared is not what a session's seat is judged by, or an
  // external host that has declared nothing is taken from a session.
  it("judged by the adapter's declaration; an external host without one refused", async (t) => {
    const params = { ...PLAIN, permission_mode: "wild" };
    const declares = (skip: string[]) => () => ({
      account_env: ["CLAUDE_CONFIG_DIR"],
      permission_modes: ["wild"],
      skip_permission_modes: skip,
    });
    assert.equal((await add(t, "unclaimed", params, { facts: declares([]) })).code, null);
    const skips = await add(t, "unclaimed", params, { facts: declares(["wild"]) });
    assert.equal(skips.code, "not_allowed");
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
    assert.deepEqual(over.r, { changed: true, backup });
    assert.equal(existsSync(backup), true);
    assert.deepEqual(JSON.parse(readFileSync(backup, "utf8")).seats, before);
  });

  // Fails if the local process as it runs does not hold a session's connection to this (the
  // caller as it recognised it, not as the command line says).
  it("over the socket: a session's connection held to it, an operator's not", async (t) => {
    const sb = new Sandbox(t, { config: true });
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
    const uid = (process.geteuid?.() ?? 0) + 1;
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      snapshots: new ProcessSnapshots({ read: async () => `400 1 ${uid} x` }),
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
