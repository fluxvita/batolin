// `batolin doctor --probe` (4.11, 4.13) end to end with a played Claude Code: the command line
// runs against a local process run in-process; the host is a fake that reads the settings file
// it is given and records, as the test session's hooks and command would, through the probe
// files. No session is started and no process of this machine is read.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { afterEach, describe, it, type TestContext } from "node:test";
import {
  LATER_TABLE,
  readLaterVersions,
  recordLaterVersion,
} from "../src/adapters/claude-code/later-table.ts";
import type { HostCommand } from "../src/adapters/claude-code/launch.ts";
import type { Host } from "../src/adapters/claude-code/link.ts";
import {
  LOCK_UNREADABLE_STALE_MS,
  probeDir,
  readProbeEvents,
  recordProbeEvent,
  removeProbeFiles,
  takeProbeLock,
} from "../src/adapters/claude-code/probe-files.ts";
import type { HostSession } from "../src/adapters/claude-code/sessions.ts";
import { EXIT } from "../src/cli/command.ts";
import { probeTestHooks } from "../src/cli/commands/doctor-probe.ts";
import { main } from "../src/cli/main.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { assertNotRoot, identity, inProcessWithStore, Sandbox } from "./helpers.ts";

assertNotRoot();

async function cli(
  argv: string[],
  env: NodeJS.ProcessEnv,
  stdin: Readable = Readable.from([]),
  signal?: AbortSignal,
) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin, stdout, stderr, ...(signal ? { signal } : {}) });
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

async function serve(t: TestContext, config?: unknown) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "rules"), { mode: 0o700 });
  if (config !== undefined) {
    writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  }
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    // This test process alone (no host session above it): the command line is an operator.
    snapshots: new ProcessSnapshots({
      read: async () =>
        `${process.pid} 1 ${process.geteuid?.() ?? 0} Wed Dec  2 11:03:10 2026 node node`,
    }),
    envReader: async () => null,
  }));
  await local.start(identity(sb.home));
  return { sb, local, env: { BATOLIN_HOME: sb.home, HOME: "/home/alice", PATH: "/usr/bin" } };
}

const SID = "37e39487-0594-427d-901d-fde89620dd6d";

/**
 * A played Claude Code. `--bg` starts the session: its first turn starts (recorded through the
 * probe files, under the probe id its settings file names). The `later` line, once written,
 * plays out as `behaviour` says: `later` (the turn ends, a new one starts, the command runs),
 * `same_turn` (the command runs, then the turn ends), or `silent` (the turn never ends).
 */
class PlayedClaude implements Host {
  readonly commands: HostCommand[] = [];
  sessions: HostSession[] = [];
  now = 1_000_000;
  private id: string | null = null;
  private readonly home: string;
  private readonly behaviour: "later" | "same_turn" | "silent" | "ended_early";
  private readonly failOn: string | null;
  /** The started session never shows in the list. */
  hidden = false;
  /** The host blocks the hold: the first turn ends without it. */
  holdBlocked = false;
  constructor(
    home: string,
    behaviour: "later" | "same_turn" | "silent" | "ended_early",
    failOn: string | null = null,
  ) {
    this.home = home;
    this.behaviour = behaviour;
    this.failOn = failOn;
  }
  async run(command: HostCommand): Promise<string> {
    this.commands.push(command);
    if (this.failOn !== null && command.args[0] === this.failOn)
      throw new Error(`${this.failOn} failed`);
    if (command.args.includes("--bg")) {
      const settings = command.args[command.args.indexOf("--settings") + 1] as string;
      this.id = JSON.parse(readFileSync(settings, "utf8")).env.BATOLIN_PROBE;
      const name = command.args[command.args.indexOf("--name") + 1] as string;
      if (this.hidden) return `backgrounded · ${SID.slice(0, 8)} · ${name}\n`;
      this.sessions.push({
        sessionId: SID,
        pid: 4242,
        kind: "background",
        name,
        status: "busy",
        state: "working",
        shortId: SID.slice(0, 8),
      });
      recordProbeEvent(this.home, this.id as string, "turn_start", null, this.now);
      if (this.holdBlocked) {
        recordProbeEvent(this.home, this.id as string, "turn_end", null, this.now + 1);
      } else {
        // It runs the hold in the foreground, as asked.
        recordProbeEvent(this.home, this.id as string, "hold_start", null, this.now);
      }
      return `backgrounded · ${SID.slice(0, 8)} · ${name}\n`;
    }
    if (command.args[0] === "rm")
      this.sessions = this.sessions.filter((s) => s.shortId !== command.args[1]);
    return "";
  }
  async list(): Promise<HostSession[]> {
    return this.sessions.map((s) => ({ ...s }));
  }
  /** Runs when the version is read (to spend time, or interrupt). */
  onVersion: () => void = () => {};
  async version(): Promise<string | null> {
    this.onVersion();
    return "2.1.999";
  }
  async writeInbox(o: { text: string; mode: string }): Promise<{ status: "written" }> {
    assert.equal(o.mode, "turn", "the line goes as later");
    const token = /command ([0-9a-f]+)`/.exec(o.text)?.[1] as string;
    const id = this.id as string;
    const t = this.now;
    // The first turn ends well after the line is in (sleep 20 still running).
    if (this.behaviour !== "silent") {
      const end = this.behaviour === "ended_early" ? t + 500 : t + 10_000;
      recordProbeEvent(this.home, id, "hold_end", null, end - 1);
    }
    if (this.behaviour === "later") {
      recordProbeEvent(this.home, id, "turn_end", null, t + 10_000);
      recordProbeEvent(this.home, id, "turn_start", null, t + 10_001);
      recordProbeEvent(this.home, id, "command", token, t + 10_002);
    } else if (this.behaviour === "same_turn") {
      recordProbeEvent(this.home, id, "command", token, t + 2);
      recordProbeEvent(this.home, id, "turn_end", null, t + 10_000);
    } else if (this.behaviour === "ended_early") {
      // The first turn ended just after the write: too close to tell it was still running.
      recordProbeEvent(this.home, id, "turn_end", null, t + 500);
      recordProbeEvent(this.home, id, "turn_start", null, t + 501);
      recordProbeEvent(this.home, id, "command", token, t + 502);
    }
    return { status: "written" };
  }
}

function useHost(host: PlayedClaude) {
  probeTestHooks.host = host;
  probeTestHooks.now = () => host.now;
  probeTestHooks.sleep = async (ms) => {
    host.now += ms;
  };
  probeTestHooks.batolinArgv = ["/usr/bin/node", "/opt/batolin/cli.js"];
}

afterEach(() => {
  probeTestHooks.host = null;
  probeTestHooks.now = null;
  probeTestHooks.sleep = null;
  probeTestHooks.batolinArgv = null;
});

describe("batolin doctor --probe", () => {
  // Fails if a pass is not recorded in the table, the test session is not stopped and removed,
  // its files are left, the session is not started as 4.11 says (named batolin-probe-, cheapest
  // model, its settings allowing exactly the two commands, no skip mode), or the exit code is
  // not 0.
  it("passes: records the version, cleans up", async (t) => {
    const { sb, env } = await serve(t, {
      version: 1,
      adapters: { "claude-code": { env: { CLAUDE_CONFIG_DIR: "/home/alice/.claude-work" } } },
    });
    const host = new PlayedClaude(sb.home, "later");
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes"], env);
    assert.equal(r.code, EXIT.ok, r.stderr + r.stdout);
    assert.match(r.stdout, /^probe passed on Claude Code 2\.1\.999/);
    assert.deepEqual(readLaterVersions(sb.home), ["2.1.999"]);
    const start = host.commands.find((c) => c.args.includes("--bg"));
    assert.match(start?.args[start.args.indexOf("--name") + 1] ?? "", /^batolin-probe-[0-9a-f]+$/);
    assert.deepEqual(
      start?.args.slice(start.args.indexOf("--model"), start.args.indexOf("--model") + 2),
      ["--model", "haiku"],
    );
    // The default mode, whatever the person's or the project's settings say (4.11).
    assert.deepEqual(
      start?.args.slice(
        start.args.indexOf("--permission-mode"),
        start.args.indexOf("--permission-mode") + 2,
      ),
      ["--permission-mode", "default"],
    );
    assert.equal(start?.env["CLAUDE_CONFIG_DIR"], "/home/alice/.claude-work");
    assert.deepEqual(
      host.commands.filter((c) => c.args[0] === "stop" || c.args[0] === "rm").map((c) => c.args),
      [
        ["stop", "37e39487"],
        ["rm", "37e39487"],
      ],
    );
    assert.deepEqual(readdirSync(join(sb.home, "probe")), [], "settings and records removed");
  });

  // Fails if the command run in the same turn is a pass, anything is recorded, the outcome is
  // not told apart from a step failing, or the exit code is not 5.
  it("later not honoured: exit 5, nothing recorded", async (t) => {
    const { sb, env } = await serve(t);
    useHost(new PlayedClaude(sb.home, "same_turn"));
    const r = await cli(["doctor", "--probe", "--yes", "--json"], env);
    assert.equal(r.code, EXIT.problems);
    const json = JSON.parse(r.stdout);
    assert.deepEqual(
      [json.outcome, json.step, json.recorded, json.host_version],
      ["not_supported", null, false, "2.1.999"],
    );
    assert.equal(existsSync(join(sb.home, LATER_TABLE)), false);
  });

  // Fails if a step that times out is not named, is taken for a finding about later, records
  // anything, or leaves the session behind.
  it("a step that times out: exit 5, the step named, cleaned up", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "silent");
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes", "--json", "--timeout", "10"], env);
    assert.equal(r.code, EXIT.problems);
    const json = JSON.parse(r.stdout);
    assert.deepEqual([json.outcome, json.step], ["step_failed", "turn"]);
    assert.equal(existsSync(join(sb.home, LATER_TABLE)), false);
    assert.ok(host.commands.some((c) => c.args[0] === "rm"));
  });

  // Fails if a cleanup that fails hides a pass, is not a warning, or changes the exit code.
  it("passes, but the cleanup fails: recorded, a warning, exit 0", async (t) => {
    const { sb, env } = await serve(t);
    useHost(new PlayedClaude(sb.home, "later", "stop"));
    const r = await cli(["doctor", "--probe", "--yes"], env);
    assert.equal(r.code, EXIT.ok);
    assert.match(
      r.stdout,
      /\nwarning: the test session was not cleaned up: claude stop 37e39487: stop failed/,
    );
    assert.deepEqual(readLaterVersions(sb.home), ["2.1.999"]);
  });

  // Fails if what an earlier probe left (a session with the prefix, probe files) is not removed
  // first, or a session that is not a probe's is touched.
  it("removes what an earlier probe left", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    host.sessions = [
      {
        sessionId: "5d1f0c3e-2b7a-4c39-9e61-0a8f4b2d7c15",
        pid: 1,
        kind: "background",
        name: "batolin-probe-0123456789abcdef",
        status: "idle",
        state: "done",
        shortId: "5d1f0c3e",
      },
      // Names close to a probe's, but not it.
      ...[
        "batolin-probe-0123456789abcdef:dev",
        "batolin-probe-0123456789abcdef0",
        "xbatolin-probe-0123456789abcdef",
      ].map((name, i) => ({
        sessionId: `9${i}000000-0000-4000-8000-000000000000`,
        pid: 10 + i,
        kind: "background" as const,
        name,
        status: "idle",
        state: "done",
        shortId: `9${i}000000`,
      })),
      // A seat on a line named batolin-probe-ops: not a probe's session.
      {
        sessionId: "7c1e4b3f-0a2d-4f68-9b57-3e8d2c6a1f04",
        pid: 3,
        kind: "background",
        name: "batolin-probe-ops:dev",
        status: "idle",
        state: "done",
        shortId: "7c1e4b3f",
      },
      {
        sessionId: "6b0f3d2a-91c4-4e57-b8a3-2f1d7c9e4a60",
        pid: 2,
        kind: "background",
        name: "default:dev",
        status: "idle",
        state: "done",
        shortId: "6b0f3d2a",
      },
    ];
    mkdirSync(join(sb.home, "probe"), { mode: 0o700 });
    writeFileSync(join(sb.home, "probe", "0123456789abcdef.turn_start.1.ffffffffffffffff"), "");
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes"], env);
    assert.equal(r.code, EXIT.ok, r.stdout);
    assert.match(
      r.stdout,
      /\nremoved a session an earlier probe left: batolin-probe-0123456789abcdef/,
    );
    assert.ok(host.commands.some((c) => c.args[0] === "rm" && c.args[1] === "5d1f0c3e"));
    assert.ok(!host.commands.some((c) => c.args[1] === "6b0f3d2a"), "another session left alone");
    assert.ok(!host.commands.some((c) => c.args[1] === "7c1e4b3f"), "a look-alike name left alone");
    for (const short of ["90000000", "91000000", "92000000"]) {
      assert.ok(!host.commands.some((c) => c.args[1] === short), short);
    }
    assert.equal(
      existsSync(join(sb.home, "probe", "0123456789abcdef.turn_start.1.ffffffffffffffff")),
      false,
      "an earlier probe's record removed",
    );
  });

  // Fails if the cleanup goes on past its own time limit (4.11: 30 s), or a step it skipped is
  // not reported in a warning.
  it("the cleanup has its own time limit", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    const run = host.run.bind(host);
    host.run = async (command) => {
      // claude stop takes 31 s.
      if (command.args[0] === "stop") host.now += 31_000;
      return run(command);
    };
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes"], env);
    assert.equal(r.code, EXIT.ok, r.stdout);
    assert.match(
      r.stdout,
      /\nwarning: the test session was not cleaned up: claude rm 37e39487: skipped, the cleanup's time limit passed/,
    );
    assert.ok(!host.commands.some((c) => c.args[0] === "rm"), "rm not begun");
    assert.deepEqual(readdirSync(join(sb.home, "probe")), [], "the files removed all the same");
  });

  // Fails if a start that fails after claude --bg ran (the session never shows in the list)
  // leaves the session or its settings file behind (4.11: cleaned up whatever happened).
  it("a start that fails after --bg: the session and its files removed", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    host.hidden = true;
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes", "--json", "--timeout", "10"], env);
    assert.equal(r.code, EXIT.problems);
    assert.deepEqual(
      [JSON.parse(r.stdout).outcome, JSON.parse(r.stdout).step],
      ["step_failed", "start"],
    );
    assert.deepEqual(
      host.commands.filter((c) => c.args[0] === "stop" || c.args[0] === "rm").map((c) => c.args),
      [
        ["stop", "37e39487"],
        ["rm", "37e39487"],
      ],
    );
    assert.deepEqual(readdirSync(join(sb.home, "probe")), []);
  });

  // Fails if a second probe runs while one holds the lock (it would remove the first one's
  // session and files), or a lock whose process is gone is not taken over.
  it("one probe at a time: the lock", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    useHost(host);
    mkdirSync(join(sb.home, "probe"), { mode: 0o700 });
    writeFileSync(join(sb.home, "probe", "lock"), `${process.pid}\n`, { mode: 0o600 });
    const held = await cli(["doctor", "--probe", "--yes", "--json"], env);
    assert.equal(held.code, EXIT.problems);
    assert.deepEqual(
      [JSON.parse(held.stdout).outcome, JSON.parse(held.stdout).step],
      ["step_failed", "lock"],
    );
    assert.equal(host.commands.length, 0, "nothing started, nothing swept");
    // A pid no process has (above any pid_max).
    writeFileSync(join(sb.home, "probe", "lock"), "2147483646\n", { mode: 0o600 });
    const taken = await cli(["doctor", "--probe", "--yes"], env);
    assert.equal(taken.code, EXIT.ok, taken.stdout);
    assert.equal(existsSync(join(sb.home, "probe", "lock")), false, "released");
  });

  // Fails if a turn that ended within the margin after the write passes, whatever --timeout
  // is (the margin does not shrink with the budget).
  it("a turn ending right after the write: failed at send, also with a short --timeout", async (t) => {
    const { sb, env } = await serve(t);
    useHost(new PlayedClaude(sb.home, "ended_early"));
    for (const timeout of [[], ["--timeout", "30"]]) {
      const r = await cli(["doctor", "--probe", "--yes", "--json", ...timeout], env);
      assert.equal(r.code, EXIT.problems);
      const json = JSON.parse(r.stdout);
      assert.deepEqual([json.outcome, json.step, json.recorded], ["step_failed", "send", false]);
    }
  });

  // Fails if a hold the host blocked is not a failure at turn with a warning saying so, or
  // anything is recorded.
  it("the host blocks the hold: failed at turn, the warning says so", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    host.holdBlocked = true;
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes", "--json"], env);
    assert.equal(r.code, EXIT.problems);
    const json = JSON.parse(r.stdout);
    assert.deepEqual([json.outcome, json.step, json.recorded], ["step_failed", "turn", false]);
    assert.ok(
      json.warnings.some((w: string) => /blocked by the host, or not executed/.test(w)),
      JSON.stringify(json.warnings),
    );
  });

  // Fails if claude --bg failing leaves the settings file, or something is stopped although no
  // session was started.
  it("claude --bg fails: failed at start, its files removed", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later", "--bg");
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes", "--json"], env);
    assert.equal(r.code, EXIT.problems);
    assert.deepEqual(
      [JSON.parse(r.stdout).outcome, JSON.parse(r.stdout).step],
      ["step_failed", "start"],
    );
    assert.equal(
      host.commands.some((c) => c.args[0] === "stop" || c.args[0] === "rm"),
      false,
    );
    assert.deepEqual(readdirSync(join(sb.home, "probe")), []);
  });

  // Fails if an earlier probe's session whose removal failed is reported as removed, or the
  // failure is not a warning.
  it("an earlier probe's session that cannot be removed: a warning, not removed", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later", "rm");
    host.sessions = [
      {
        sessionId: "5d1f0c3e-2b7a-4c39-9e61-0a8f4b2d7c15",
        pid: 1,
        kind: "background",
        name: "batolin-probe-0123456789abcdef",
        status: "idle",
        state: "done",
        shortId: "5d1f0c3e",
      },
    ];
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes", "--json"], env);
    const json = JSON.parse(r.stdout);
    assert.deepEqual(json.cleaned_up_earlier, []);
    assert.ok(
      json.warnings.some((w: string) =>
        /batolin-probe-0123456789abcdef was not removed: claude rm 5d1f0c3e/.test(w),
      ),
      JSON.stringify(json.warnings),
    );
  });

  // Fails if the probe's time limit is not checked after reading the version and after the
  // sweep, or is not handed to the waits (a wait would run its own length past it).
  it("the time limit: after the version, after the sweep, in the waits", async (t) => {
    const { sb, env } = await serve(t);
    const slowVersion = new PlayedClaude(sb.home, "later");
    slowVersion.onVersion = () => {
      slowVersion.now += 11_000;
    };
    useHost(slowVersion);
    let json = JSON.parse(
      (await cli(["doctor", "--probe", "--yes", "--json", "--timeout", "10"], env)).stdout,
    );
    assert.deepEqual([json.step, json.detail], ["version", "the probe's time limit passed"]);
    assert.equal(
      slowVersion.commands.some((c) => c.args.includes("--bg")),
      false,
    );
    // 9 of 10 s spent before the start: the waits stop at the deadline, not at their own length.
    const silent = new PlayedClaude(sb.home, "silent");
    silent.onVersion = () => {
      silent.now += 9_000;
    };
    useHost(silent);
    json = JSON.parse(
      (await cli(["doctor", "--probe", "--yes", "--json", "--timeout", "10"], env)).stdout,
    );
    assert.equal(json.step, "turn");
    assert.match(json.detail, /time limit/);
  });

  // Fails if Ctrl-C while the version is read still starts a test session, or Ctrl-C at the
  // confirmation prompt leaves the command waiting instead of declining.
  it("Ctrl-C: nothing started after it; at the prompt it is a no", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    const ctrlC = new AbortController();
    host.onVersion = () => {
      ctrlC.abort();
    };
    useHost(host);
    const r = await cli(["doctor", "--probe", "--yes", "--json"], env, undefined, ctrlC.signal);
    assert.deepEqual(
      [JSON.parse(r.stdout).step, JSON.parse(r.stdout).detail],
      ["version", "interrupted"],
    );
    assert.equal(
      host.commands.some((c) => c.args.includes("--bg")),
      false,
    );
    // Interrupted once the session is started: the waits stop, the session is cleaned up.
    const started = new PlayedClaude(sb.home, "silent");
    const later = new AbortController();
    const run = started.run.bind(started);
    started.run = async (command) => {
      const out = await run(command);
      if (command.args.includes("--bg")) later.abort();
      return out;
    };
    useHost(started);
    const stopped = await cli(
      ["doctor", "--probe", "--yes", "--json"],
      env,
      undefined,
      later.signal,
    );
    assert.deepEqual(
      [JSON.parse(stopped.stdout).step, JSON.parse(stopped.stdout).detail],
      ["turn", "the test session's first turn did not end (interrupted)"],
    );
    assert.ok(
      started.commands.some((c) => c.args[0] === "rm"),
      "cleaned up",
    );
    // Already interrupted when the prompt shows: a no at once.
    const already = new AbortController();
    already.abort();
    const tty = new PassThrough() as PassThrough & { isTTY: boolean };
    tty.isTTY = true;
    const at = await cli(["doctor", "--probe", "--json"], env, tty, already.signal);
    assert.equal(JSON.parse(at.stdout).outcome, "declined");
    useHost(host);
    const input = new PassThrough() as PassThrough & { isTTY: boolean };
    input.isTTY = true;
    const atPrompt = new AbortController();
    setTimeout(() => atPrompt.abort(), 20);
    const prompt = await cli(["doctor", "--probe", "--json"], env, input, atPrompt.signal);
    assert.deepEqual([prompt.code, JSON.parse(prompt.stdout).outcome], [EXIT.ok, "declined"]);
  });

  // Fails if a comparison that passed but could not be written down is reported as passed
  // (passed always means recorded), as recorded, or exits 0; or the text says recorded.
  it("a pass that cannot be recorded: failed at record, exit 5", async (t) => {
    const { sb, env } = await serve(t);
    mkdirSync(join(sb.home, LATER_TABLE), { mode: 0o700 });
    useHost(new PlayedClaude(sb.home, "later"));
    const r = await cli(["doctor", "--probe", "--yes", "--json"], env);
    assert.equal(r.code, EXIT.problems);
    const json = JSON.parse(r.stdout);
    assert.deepEqual(
      [json.outcome, json.step, json.recorded, json.host_version],
      ["step_failed", "record", false, "2.1.999"],
    );
    assert.match(json.detail, /^the version could not be recorded/);
    const text = await cli(["doctor", "--probe", "--yes"], env);
    assert.match(text.stdout, /^probe failed at record on Claude Code 2\.1\.999: /);
    assert.match(text.stdout, /; nothing recorded\n/);
    assert.doesNotMatch(text.stdout, /probe passed/);
  });

  // Fails if a session may run it (4.13: operators only), it runs without --yes when not on a
  // terminal (exit 2), or it runs with an invalid config.json (exit 5, as doctor reports it).
  it("refused for a session, without --yes off a terminal, with an invalid config.json", async (t) => {
    const { sb, local, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    useHost(host);
    assert.equal((await cli(["doctor", "--probe"], env)).code, EXIT.usage);
    const store = local.store as NonNullable<typeof local.store>;
    const { credential } = store.identities.issueCredential("seat", "default", "bot");
    const asSeat = await cli(["doctor", "--probe", "--yes"], {
      ...env,
      BATOLIN_CREDENTIAL: credential,
    });
    assert.equal(asSeat.code, EXIT.error);
    assert.match(asSeat.stderr, /not_allowed/);
    const asSeatJson = await cli(["doctor", "--probe", "--yes", "--json"], {
      ...env,
      BATOLIN_CREDENTIAL: credential,
    });
    assert.equal(JSON.parse(asSeatJson.stdout).error.code, "not_allowed");
    assert.equal(host.commands.length, 0, "nothing started");
    writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, nope: 1 }), {
      mode: 0o600,
    });
    const invalid = await cli(["doctor", "--probe", "--yes", "--json"], env);
    assert.equal(invalid.code, EXIT.problems);
    const invalidJson = JSON.parse(invalid.stdout);
    assert.deepEqual([invalidJson.outcome, invalidJson.step], ["step_failed", "config"]);
    assert.equal(host.commands.length, 0);
    assert.equal((await cli(["doctor", "--yes"], env)).code, EXIT.usage);
    for (const t of ["0", "-5", "1.5", "abc"]) {
      const r = await cli(["doctor", "--probe", "--yes", "--timeout", t], env);
      assert.equal(r.code, EXIT.usage, t);
    }
  });

  // Fails if, on a terminal, anything but y or yes runs the probe, or a declined probe is not
  // exit 0 with outcome declined; or y does not run it.
  it("on a terminal it asks first", async (t) => {
    const { sb, env } = await serve(t);
    const host = new PlayedClaude(sb.home, "later");
    useHost(host);
    const terminal = (answer: string) => {
      const input = new PassThrough() as PassThrough & { isTTY: boolean };
      input.isTTY = true;
      input.end(answer);
      return input;
    };
    for (const answer of ["n\n", "\n", "yesplease\n"]) {
      const r = await cli(["doctor", "--probe", "--json"], env, terminal(answer));
      assert.deepEqual([r.code, JSON.parse(r.stdout).outcome], [EXIT.ok, "declined"], answer);
    }
    assert.equal(host.commands.length, 0, "nothing started");
    const yes = await cli(["doctor", "--probe"], env, terminal("y\n"));
    assert.equal(yes.code, EXIT.ok, yes.stdout);
    assert.deepEqual(readLaterVersions(sb.home), ["2.1.999"]);
  });
});

describe("the later table and the probe's records", () => {
  // Fails if the table does not keep one entry per version (the latest), or a missing,
  // unreadable or malformed table is not taken as empty.
  it("claude-code-later.json: recorded, read back, empty when unreadable", (t) => {
    const sb = new Sandbox(t);
    assert.deepEqual(readLaterVersions(sb.home), []);
    recordLaterVersion(sb.home, "2.1.400", new Date("2026-12-04T00:00:00Z"));
    recordLaterVersion(sb.home, "2.1.331", new Date("2026-12-04T00:00:00Z"));
    recordLaterVersion(sb.home, "2.1.400", new Date("2026-12-05T00:00:00Z"));
    const doc = JSON.parse(readFileSync(join(sb.home, LATER_TABLE), "utf8"));
    assert.deepEqual(doc, {
      version: 1,
      versions: [
        { host_version: "2.1.331", probed_at: "2026-12-04T00:00:00.000Z" },
        { host_version: "2.1.400", probed_at: "2026-12-05T00:00:00.000Z" },
      ],
    });
    for (const bad of [
      "{",
      '{"version":2,"versions":[{"host_version":"2.1.400","probed_at":"x"}]}',
      '{"version":1,"versions":[{"host_version":"x","probed_at":"y"}]}',
    ]) {
      writeFileSync(join(sb.home, LATER_TABLE), bad, { mode: 0o600 });
      assert.deepEqual(readLaterVersions(sb.home), [], bad);
    }
  });

  // Fails if probe-mark does not record the event of the probe BATOLIN_PROBE names, records one
  // that is malformed, or fails loudly (it runs inside the test session).
  it("probe-mark records into <data dir>/probe/, quietly", async (t) => {
    const sb = new Sandbox(t);
    const env = { BATOLIN_HOME: sb.home, BATOLIN_PROBE: "0123456789abcdef" };
    assert.equal((await cli(["probe-mark", "turn_start"], env)).code, EXIT.ok);
    assert.equal((await cli(["probe-mark", "command", "fedcba9876543210"], env)).code, EXIT.ok);
    for (const bad of [
      ["command"],
      ["turn_end", "fedcba9876543210"],
      ["nope"],
      ["command", "/../x"],
    ]) {
      const r = await cli(["probe-mark", ...bad], env);
      assert.deepEqual([r.code, r.stdout, r.stderr], [EXIT.ok, "", ""], bad.join(" "));
    }
    const events = readProbeEvents(sb.home, "0123456789abcdef").map((e) => e.kind);
    assert.deepEqual(events.sort(), ["command", "turn_start"]);
    assert.equal(
      readdirSync(join(sb.home, "probe")).length,
      2,
      "nothing recorded for the bad ones",
    );
    assert.equal(existsSync(join(sb.home, "x")), false, "no file outside probe/");
    // hold: its start and its end, the given seconds apart; nothing for a bad length.
    const before = readProbeEvents(sb.home, "0123456789abcdef").length;
    for (const bad of [["hold"], ["hold", "0"], ["hold", "121"], ["hold", "1.5"]]) {
      await cli(["probe-mark", ...bad], env);
    }
    assert.equal(readProbeEvents(sb.home, "0123456789abcdef").length, before);
    const t0 = Date.now();
    assert.equal((await cli(["probe-mark", "hold", "1"], env)).code, EXIT.ok);
    assert.ok(Date.now() - t0 >= 950, "held about a second");
    const hold = readProbeEvents(sb.home, "0123456789abcdef").filter((e) =>
      e.kind.startsWith("hold"),
    );
    assert.deepEqual(hold.map((e) => e.kind).sort(), ["hold_end", "hold_start"]);
    const [a, b] = hold.sort((x, y) => x.at - y.at);
    assert.ok((b?.at ?? 0) - (a?.at ?? 0) >= 950);
    assert.equal((await cli(["help"], env)).stdout.includes("probe-mark"), false, "not listed");
  });
});

describe("the probe's lock", () => {
  // Fails if an empty or unreadable lock (one being written, or broken) is taken over while
  // fresh, is not taken over once old, or the refusal does not name the lock's path.
  it("an empty lock is held while fresh, taken over once old", (t) => {
    const sb = new Sandbox(t);
    const dir = probeDir(sb.home);
    const path = join(dir, "lock");
    writeFileSync(path, "", { mode: 0o600 });
    const fresh = takeProbeLock(sb.home);
    assert.equal(fresh.ok, false);
    assert.match(
      !fresh.ok ? fresh.detail : "",
      new RegExp(`\\(lock ${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)$`),
    );
    const old = new Date(Date.now() - LOCK_UNREADABLE_STALE_MS - 1000);
    utimesSync(path, old, old);
    const taken = takeProbeLock(sb.home);
    assert.equal(taken.ok, true);
    assert.equal(readFileSync(path, "utf8").trim(), String(process.pid));
    if (taken.ok) taken.release();
    assert.equal(existsSync(path), false);
  });

  // Fails if releasing removes a lock that no longer names this process, or the sweep of
  // earlier probes removes the lock (or a file taking it).
  it("release and the sweep leave a lock that is not theirs", (t) => {
    const sb = new Sandbox(t);
    const path = join(probeDir(sb.home), "lock");
    const lock = takeProbeLock(sb.home);
    assert.ok(lock.ok);
    writeFileSync(join(probeDir(sb.home), ".lock.4242.0123456789abcdef"), "4242\n", {
      mode: 0o600,
    });
    removeProbeFiles(sb.home, null);
    assert.equal(existsSync(path), true, "the sweep keeps the lock");
    assert.equal(existsSync(join(probeDir(sb.home), ".lock.4242.0123456789abcdef")), true);
    writeFileSync(path, "2147483646\n", { mode: 0o600 });
    if (lock.ok) lock.release();
    assert.equal(readFileSync(path, "utf8").trim(), "2147483646", "someone else's lock left");
  });
});
