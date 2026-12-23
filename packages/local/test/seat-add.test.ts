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
    assert.match(again.stderr, /declared already: --replace/);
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
    assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
      "--profile batolin --from-default-profile sdk",
    ]);
    const again = await add(["--provider", "deepseek", "--model", "deepseek-chat", "--replace"]);
    assert.equal(again.code, EXIT.ok, again.stdout + again.stderr);
    assert.doesNotMatch(again.stdout, /was not made/);
    assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 1, "not made again");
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

describe("seat.add from a session (4.13; 0041's review)", () => {
  /** seat.add as a caller of `kind`, the handler wired as given. */
  async function asCaller(
    t: TestContext,
    kind: string,
    seat: Record<string, unknown>,
    o: {
      replace?: boolean;
      before?: unknown[];
      hostCheck?: () => string | null;
      facts?: boolean;
    } = {},
  ) {
    const sb = new Sandbox(t, { config: true });
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({ version: 1, ...(o.before === undefined ? {} : { seats: o.before }) }),
      { mode: 0o600 },
    );
    let parts: ReturnType<typeof localParts> | null = null;
    const local = inProcessWithStore(t, sb, (store) => {
      parts = localParts(sb.paths, store, () => {});
      return parts;
    });
    await local.start(identity(sb.home));
    const p = parts as unknown as ReturnType<typeof localParts>;
    const handlers = new Map(
      accountHandlers({
        home: sb.home,
        config: p.config,
        adoption: (p.rules as NonNullable<typeof p.rules>).adoption,
        accountEnv: () => undefined,
        // Without facts: as before the host's adapter said hello (the built-in ones then).
        ...(o.facts === false
          ? {}
          : {
              seatFacts: () => ({
                account_env: ["CLAUDE_CONFIG_DIR"],
                skip_permission_modes: ["bypassPermissions"],
              }),
            }),
        ...(o.hostCheck === undefined ? {} : { hostCheck: o.hostCheck }),
      }),
    );
    const add = handlers.get("seat.add") as (ctx: RequestContext) => unknown;
    try {
      const r = add({
        caller: { kind },
        request: { frame: { seat, ...(o.replace === true ? { replace: true } : {}) } },
      } as unknown as RequestContext);
      return { code: null, r, seats: seatsOf(sb.home), sb };
    } catch (e) {
      return { code: (e as { code?: string }).code, r: null, seats: seatsOf(sb.home), sb };
    }
  }
  const seat = (start: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
    line: "team",
    name: "dev",
    kind: "claude-code",
    run: "on_message",
    start: { argv: ["claude"], cwd: "/tmp/w", ...start },
    ...more,
  });

  // Fails if a session may declare a seat with more than it has itself: a command of its own
  // (Claude Code's with --allowedTools included), a skipping mode, run always, a restart, another
  // start.env than the account, env_pass, an option, a prompt over 8 KiB; or may write over a
  // seat (--replace); or may not declare a plain one; or an operator is held to any of it.
  it("a session: its own defaults only; an operator: anything config.json takes", async (t) => {
    const refused: [string, Record<string, unknown>, Record<string, unknown>?][] = [
      ["own argv", { argv: ["sh", "-c", "anything"] }],
      ["--allowedTools", { argv: ["claude", "--allowedTools", "Bash(batolin:*)"] }],
      ["skip mode", { permission_mode: "bypassPermissions" }],
      ["always", {}, { run: "always" }],
      ["restart", {}, { restart: "permanent" }],
      ["env", { env: { OTHER: "x" } }],
      ["env_pass", { env_pass: ["HOME"] }],
      ["options", { options: { provider: "x" } }],
      ["prompt", { prompt: "x".repeat(8 * 1024 + 1) }],
    ];
    for (const [why, start, more] of refused) {
      const r = await asCaller(t, "unclaimed", seat(start, more));
      assert.deepEqual([r.code, r.seats], ["not_allowed", undefined], why);
    }
    const plain = await asCaller(t, "unclaimed", seat({ prompt: "x".repeat(8 * 1024) }));
    assert.equal(plain.code, null);
    assert.equal(plain.seats?.length, 1);
    const replace = await asCaller(t, "unclaimed", seat({}), {
      replace: true,
      before: [seat({})],
    });
    assert.equal(replace.code, "not_allowed");
    const operator = await asCaller(
      t,
      "operator",
      seat({ argv: ["sh", "-c", "x"], permission_mode: "bypassPermissions", env_pass: ["HOME"] }),
    );
    assert.equal(operator.code, null);
  });

  // Fails if a session's dsh seat may name a profile that is not a name (an option, say), or set
  // more than its provider and model.
  it("a session's dsh seat: a profile by name, provider and model only", async (t) => {
    const dsh = (start: Record<string, unknown>) =>
      seat({ argv: ["dsh", "--profile", "batolin"], ...start }, { kind: "dsh" });
    const ok = await asCaller(t, "unclaimed", dsh({ options: { provider: "p", model: "m" } }), {
      facts: false,
    });
    assert.equal(ok.code, null);
    for (const start of [
      { argv: ["dsh", "--profile", "--danger"] },
      { argv: ["dsh", "--profile", "batolin", "--yolo"] },
      { options: { provider: "p", model: "m", approvals: "never" } },
    ]) {
      const r = await asCaller(t, "unclaimed", dsh(start), { facts: false });
      assert.equal(r.code, "not_allowed", JSON.stringify(start));
    }
  });

  // Fails if, before a host's adapter said hello, a session is judged by nothing (batolin's own
  // declaration stands in for a built-in host), or may declare a seat of an external host.
  it("no hello yet: the built-in host's own limits; an external host refused", async (t) => {
    const skip = await asCaller(t, "unclaimed", seat({ permission_mode: "bypassPermissions" }), {
      facts: false,
    });
    assert.equal(skip.code, "not_allowed");
    const external = await asCaller(t, "unclaimed", seat({ argv: ["x"] }, { kind: "other" }), {
      facts: false,
    });
    assert.equal(external.code, "not_allowed");
  });

  // Fails if a seat the host's adapter refuses (checkAgainstAdapter) is written, or the file as it
  // was is not backed up when a seat is written over.
  it("the host's own checks; the file as it was backed up", async (t) => {
    const checked = await asCaller(t, "operator", seat({}), { hostCheck: () => "seats/0: no" });
    assert.deepEqual([checked.code, checked.seats], ["bad_request", undefined]);
    const before = [seat({ prompt: "old" })];
    const over = await asCaller(t, "operator", seat({ prompt: "new" }), {
      replace: true,
      before,
    });
    assert.equal(over.code, null);
    const backup = JSON.parse(readFileSync(join(over.sb.home, "config.json.bak"), "utf8"));
    assert.deepEqual(backup.seats, before);
    assert.equal((over.r as { backup: string }).backup, join(over.sb.home, "config.json.bak"));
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
  // Fails if, at the limit, only dsh itself is asked to end: a dsh that ignores SIGTERM, and what
  // it started, must be gone (the process group, then SIGKILL).
  it("the whole process group ended, SIGKILL after SIGTERM", async (t) => {
    const sb = new Sandbox(t);
    const pids = join(sb.home, "pids");
    const exe = join(sb.home, "dsh");
    writeFileSync(
      exe,
      `#!${process.execPath}
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
process.on("SIGTERM", () => {});
const c = spawn("sleep", ["30"], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pids)}, process.pid + " " + c.pid);
setInterval(() => {}, 1000);
`,
      { mode: 0o755 },
    );
    const ctx = { env: { PATH: "/usr/bin:/bin" } } as unknown as Parameters<typeof runDsh>[0];
    const r = await runDsh(ctx, exe, sb.home, [], 3000);
    assert.notEqual(r.code, 0);
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const [dshPid, sleepPid] = readFileSync(pids, "utf8").split(" ").map(Number);
    let gone = false;
    for (let i = 0; i < 50 && !gone; i++) {
      gone = !alive(dshPid as number) && !alive(sleepPid as number);
      if (!gone) await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal(gone, true, "dsh and its child ended");
  });
});
