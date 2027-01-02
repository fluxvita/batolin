// The local process and rules commands (4.13): local status, local stop, rules check / explain
// / forget, seat register, and doctor's local part. Each runs through main in-process against a
// local process run in-process with its store and files, over the real socket: text and --json
// output, and the exit codes of 4.13.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type CommandContext, EXIT } from "../src/cli/command.ts";
import { localStop, localStopHooks } from "../src/cli/commands/local.ts";
import { COMMANDS, main } from "../src/cli/main.ts";
import { localTime } from "../src/cli/person-time.ts";
import { BUILTIN_SESSION_VARIABLES } from "../src/env.ts";
import { accountDir } from "../src/local/accounts.ts";
import { localParts } from "../src/local/process.ts";
import { VERSION } from "../src/version.ts";
import {
  alive,
  assertNotRoot,
  identity,
  inProcessWithStore,
  removeTree,
  Sandbox,
  writeFileSync,
} from "./helpers.ts";

assertNotRoot();

async function run(argv: string[], env: NodeJS.ProcessEnv) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(argv, { env, stdin: Readable.from([]), stdout, stderr }, COMMANDS);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** A local process over `files`, wired as runLocalProcess wires it; env reaches only it. */
async function serve(t: TestContext, files: Record<string, unknown> = {}) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  for (const [path, doc] of Object.entries(files)) {
    writeFileSync(join(sb.home, path), typeof doc === "string" ? doc : JSON.stringify(doc), {
      mode: 0o600,
    });
  }
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  return { sb, local, env: { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv };
}

/** A data directory with no local process. */
/** A data directory with no local process, and the path its socket would have. */
function idle(t: TestContext): NodeJS.ProcessEnv & { socket: string } {
  const sb = new Sandbox(t);
  return { BATOLIN_HOME: sb.home, socket: sb.paths.socket };
}

describe("batolin help", () => {
  // Fails if one of these commands is missing from the list.
  it("lists the commands", async () => {
    const r = await run(["help"], {});
    for (const name of [
      "doctor",
      "local status",
      "local stop",
      "rules check",
      "rules explain",
      "rules forget",
      "seat register",
      "seat unregister",
      "device connect",
    ]) {
      assert.match(r.stdout, new RegExp(`^  ${name} `, "m"), name);
    }
  });
});

describe("batolin local status", () => {
  // Fails if the text or --json output is wrong, or asking starts a local process.
  it("shows the local process; with none running it exits 4 and starts none", async (t) => {
    const { sb, env } = await serve(t);
    const json = await run(["local", "status", "--json"], env);
    assert.equal(json.code, EXIT.ok);
    const s = JSON.parse(json.stdout);
    // A random identifier (accounts.json, 4.13).
    const ref = s.configured_accounts[0]?.account_ref;
    assert.match(ref ?? "", /^[A-Za-z0-9_-]{22}$/);
    // This process's name as the system gives it (node, or its thread's on some).
    const { command } = s.connections.operator.top[0];
    assert.ok(typeof command === "string" && command !== "" && !command.includes("/"), command);
    assert.deepEqual(
      { ...s, started_at: undefined },
      {
        pid: process.pid,
        version: VERSION,
        protocols: [1],
        data_dir: sb.home,
        started_at: undefined,
        user: null,
        current_line: null,
        // No adapter is online in this test, none has ever declared itself, no seat is declared.
        adapters: [],
        builtin_adapters: [],
        declared_hosts: [],
        configured_accounts: [
          {
            host: "claude-code",
            env: {},
            config_dir: accountDir("claude-code", {}),
            account_ref: ref,
            account_label: "default",
          },
        ],
        // No cloud: no other device's account (5.10 account.list).
        remote_accounts: [],
        // The accounts taken in (4.14, 0033): the default one, its quota not read yet.
        accounts: [
          {
            account_ref: ref,
            host: "claude-code",
            account_label: "default",
            config_dir: accountDir("claude-code", {}),
            quota: { state: "unknown", reason: "not_read" },
          },
        ],
        // Every built-in host's, by host (4.11, 4.14).
        session_only_env: BUILTIN_SESSION_VARIABLES.flatMap(({ host, names }) =>
          names.map((name) => ({ host, name, builtin: true })),
        ),
        // No adapter is online: no resident process is read.
        resident_processes: [],
        paused_accounts: [],
        joins_refused: [],
        ending_lines: [],
        left_lines: [],
        notices: { waiting: 0, rev: 0 },
        hours: { closed: false, until: null, why: null, rev: 0 },
        not_delivered: { count: 0, messages: [] },
        undeclared_seats: [],
        old_values: null,
        for_you: { unread: 0, questions: 0 },
        invites: [],
        openings: [],
        stopped_removals: [],
        unclaimed_names: [],
        host_plugins: [],
        // No wildcard seat in the configuration (4.8).
        wildcard_seats: [],
        remote_wildcard_seats: [],
        declared_elsewhere: [],
        // This connection, an operator's (4.14).
        connections: {
          operator: { open: 1, max: 256, top: [{ pid: process.pid, command, open: 1 }] },
          sessions: { open: 0, max: 256, top: [] },
          adapters: { open: 0, max: 32, top: [] },
          waiting: { open: 0, max: 64, top: [] },
        },
        // No cloud.json: not joined to a cloud.
        cloud: {
          state: "none",
          origin: null,
          device_id: null,
          problem: null,
          skew_ms: null,
          mode: null,
          last_connected_at: null,
          last_failure: null,
          not_followed: null,
          hub_waiting: false,
          not_known: false,
          other_hubs: [],
          hub_followed: null,
          user_reset_at: null,
          hub_went_back_at: null,
          hub_superseded_at: null,
          remote_follow_dropped: [],
          lines: [],
          leaving_problem: null,
          not_asked: [],
          given: [],
          registering: [],
          confirmable: null,
          joins_waiting: null,
          inbox_rev: null,
        },
      },
    );
    const text = await run(["local", "status"], env);
    assert.equal(
      text.stdout,
      `pid: ${process.pid}\nversion: ${VERSION}\nprotocols: 1\ndata directory: ${sb.home}\nstarted: ${localTime(s.started_at)}\ncloud: not joined\n`,
    );
    const none = idle(t);
    const r = await run(["local", "status"], none);
    assert.equal(r.code, EXIT.unreachable);
    assert.equal(existsSync(none.socket), false, "no local process was started");
    assert.equal((await run(["local", "status", "extra"], env)).code, EXIT.usage);
  });
});

describe("batolin device connect", () => {
  // Fails if a device that has not joined a cloud is not answered with not_found (exit 1), or
  // the command takes arguments.
  it("not joined: not_found, exit 1", async (t) => {
    const { env } = await serve(t);
    const r = await run(["device", "connect", "--json"], env);
    assert.equal(r.code, EXIT.error);
    assert.equal(JSON.parse(r.stdout).error.code, "not_found");
    assert.equal((await run(["device", "connect", "extra"], env)).code, EXIT.usage);
  });
});

describe("batolin local stop", () => {
  // Fails if the command returns before the local process has stopped, prints the wrong thing,
  // or exits other than 0; or, with none running, starts one instead of exiting 4.
  it("stops the local process and says the instances keep running", async (t) => {
    const { local, env } = await serve(t);
    const r = await run(["local", "stop"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, new RegExp(`^stopped the local process \\(pid ${process.pid}\\)\n`));
    assert.match(r.stdout, /instances batolin started keep running/);
    assert.equal(r.stderr, "", "the connection closed in time");
    await local.stopped;
  });

  // Fails if the command says stopped while the process is still there: its connection closes
  // first, then it has its files to finish with (here half a second); or, one that does not
  // exit in time, is said to have stopped.
  it("returns once the process has exited; one that does not in time: said, exit 1", async (t) => {
    const lingering = (ms: number) => {
      const child = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${ms})`]);
      t.after(() => child.kill("SIGKILL"));
      return child.pid as number;
    };
    const stop = async (pid: number) => {
      const said: string[] = [];
      const ctx = {
        connect: async () => ({
          request: async (op: string) => (op === "local.status" ? { pid } : {}),
          onClose: (f: () => void) => f(),
        }),
        signal: new AbortController().signal,
        emit: (_r: unknown, text: () => string) => said.push(text()),
      } as unknown as CommandContext;
      const run = localStop.run(ctx, { values: {}, positionals: [] });
      return { run, said };
    };
    const soon = lingering(500);
    const a = await stop(soon);
    assert.equal(await a.run, EXIT.ok);
    assert.equal(alive(soon), false, "exited when it returns");
    assert.match(a.said.join(""), /^stopped the local process/);
    t.after(() => {
      localStopHooks.waitMs = waitMs;
    });
    const { waitMs } = localStopHooks;
    localStopHooks.waitMs = 200;
    const b = await stop(lingering(60_000));
    await assert.rejects(b.run, /has not exited after/);
    assert.deepEqual(b.said, []);
  });

  // Fails if stopping a local process that is not running fails (a script stopping twice), or
  // starts one; or if a data directory failing the 4.2 checks is not still exit 4.
  it("not running: exit 0, says so, starts none; a failing data directory is exit 4", async (t) => {
    const none = idle(t);
    const r = await run(["local", "stop"], none);
    assert.deepEqual([r.code, r.stdout], [EXIT.ok, "the local process is not running\n"]);
    assert.deepEqual(JSON.parse((await run(["local", "stop", "--json"], none)).stdout), {});
    assert.equal(existsSync(none.socket), false, "no local process was started");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bcs-")));
    t.after(() => removeTree(dir));
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    assert.equal((await run(["local", "stop"], { BATOLIN_HOME: open })).code, EXIT.unreachable);
  });

  // Fails if --json does not print local.stop's result as it is.
  it("--json prints the result as it is", async (t) => {
    const { env } = await serve(t);
    const r = await run(["local", "stop", "--json"], env);
    assert.deepEqual([r.code, JSON.parse(r.stdout)], [EXIT.ok, {}]);
  });

  // Fails if a seat (a session) can stop the local process through the CLI: exit 1, not_allowed.
  it("a seat cannot stop it: not_allowed, exit 1", async (t) => {
    const { env } = await serve(t);
    const reg = await run(["seat", "register", "dev", "--json"], env);
    const credential = JSON.parse(reg.stdout).credential as string;
    const r = await run(["local", "stop"], { ...env, BATOLIN_CREDENTIAL: credential });
    assert.equal(r.code, EXIT.error);
    assert.match(r.stderr, /^batolin: not_allowed: /);
    assert.equal((await run(["local", "status"], env)).code, EXIT.ok, "still running");
  });
});

describe("batolin rules check", () => {
  // Fails if a problem is missing or formatted wrong (file, line and column for a syntax error,
  // the path otherwise), the count line is wrong, or --json differs from rules.check's result.
  it("lists each problem of the rules files and config.json", async (t) => {
    const { env } = await serve(t, {
      "lines/default/rules.json": { version: 1, nope: 1 },
      "config.json": '{"version": 1,\n "seats": [}',
    });
    const r = await run(["rules", "check"], env);
    assert.equal(r.code, EXIT.problems, "error-level problems: exit 5");
    const lines = r.stdout.trimEnd().split("\n");
    assert.ok(
      lines.some((l) => /^config\.json:2:\d+: error: /.test(l)),
      r.stdout,
    );
    assert.ok(
      lines.some((l) => l.startsWith("lines/default/rules.json: error: /nope: ")),
      r.stdout,
    );
    assert.match(lines.at(-1) ?? "", /^\d+ errors?, \d+ warnings?$/);
    const json = JSON.parse((await run(["rules", "check", "--json"], env)).stdout);
    assert.equal(json.ok, false);
    assert.ok(json.problems.some((p: { file: string }) => p.file === "config.json"));
  });

  // Fails if warnings alone make rules check exit nonzero.
  it("warnings only: exit 0", async (t) => {
    const { env } = await serve(t, { "lines/Not A Line/rules.json": { version: 1 } });
    const r = await run(["rules", "check"], env);
    assert.equal(r.code, EXIT.ok, r.stdout);
    assert.match(r.stdout, /: warning: /);
    assert.match(r.stdout, /0 errors, 1 warning\n$/);
  });

  it("valid files: ok", async (t) => {
    const { env } = await serve(t, { "lines/default/rules.json": { version: 1 } });
    const r = await run(["rules", "check"], env);
    assert.deepEqual(
      [r.code, r.stdout],
      [EXIT.ok, "ok: no problems in the rules files or config.json\n"],
    );
  });
});

describe("batolin rules explain / rules forget", () => {
  // Fails if the explanation is not printed, the line is not passed, or a missing argument is
  // not a usage error.
  it("explain prints the explanation for the seat, on --line", async (t) => {
    const { env } = await serve(t, { "lines/ops/rules.json": { version: 1, names: ["dev"] } });
    const r = await run(["rules", "explain", "dev", "--line", "ops"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(
      r.stdout,
      /^line ops\nRules for seat dev on line ops:\n- names: this name is allowed/,
    );
    assert.equal((await run(["rules", "explain"], env)).code, EXIT.usage);
    assert.equal((await run(["rules", "explain", "Bad Name"], env)).code, EXIT.error);
  });

  it("forget says what it forgot", async (t) => {
    const { env } = await serve(t);
    const r = await run(["rules", "forget", "ops"], env);
    assert.deepEqual(
      [r.code, r.stdout],
      [EXIT.ok, "forgot that lines/ops/rules.json was adopted\n"],
    );
  });
});

describe("batolin seat register", () => {
  // Fails if the credential is not shown (once, with the reminder on stderr), the line pointing
  // at `batolin guide` is missing (4.13), or --json is not seat.register's result.
  it("registers a seat and shows its credential once", async (t) => {
    const { env } = await serve(t);
    const r = await run(["seat", "register", "ops"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(
      r.stdout,
      /^seat: ops\ninstance: 1\.\d+\ncredential: bt1\.\S+\nsee `batolin guide` for how seat ops works with batolin\n$/,
    );
    assert.match(r.stderr, /shown only this once/);
    const json = JSON.parse((await run(["seat", "register", "qa", "--json"], env)).stdout);
    assert.deepEqual(Object.keys(json).sort(), ["credential", "instance", "seat"]);
  });
});

describe("batolin seat unregister", () => {
  // Fails if the seat is not unregistered (the name free again), the text or --json is wrong,
  // or an unknown seat and a missing argument are not the errors and exits of 4.13.
  it("unregisters a registered seat; unknown: exit 1; no seat: exit 2", async (t) => {
    const { env } = await serve(t);
    assert.equal((await run(["seat", "register", "ops"], env)).code, EXIT.ok);
    const r = await run(["seat", "unregister", "ops"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.equal(r.stdout, "unregistered seat ops\n");
    assert.equal((await run(["seat", "register", "ops"], env)).code, EXIT.ok, "the name is free");
    assert.deepEqual(JSON.parse((await run(["seat", "unregister", "ops", "--json"], env)).stdout), {
      taken_by: null,
      session: null,
    });
    const unknown = await run(["seat", "unregister", "nobody", "--json"], env);
    assert.equal(unknown.code, EXIT.error);
    assert.equal(JSON.parse(unknown.stdout).error.code, "not_found");
    assert.equal((await run(["seat", "unregister"], env)).code, EXIT.usage);
  });
});

describe("batolin doctor", () => {
  // Fails if a part is missing from the report, or --json is not {local, rules}.
  it("reports the data directory, the local process, and the files", async (t) => {
    const { sb, env } = await serve(t, { "lines/default/rules.json": { version: 1, nope: 1 } });
    const r = await run(["doctor"], env);
    assert.equal(r.code, EXIT.problems, r.stderr);
    assert.match(r.stdout, new RegExp(`^data directory: ${sb.home} \\(checks passed\\)\n`));
    assert.match(r.stdout, new RegExp(`\nlocal process: pid ${process.pid}, version `));
    assert.match(
      r.stdout,
      /\nrules and config\.json: problems\n {2}lines\/default\/rules\.json: error: \/nope: /,
    );
    const json = JSON.parse((await run(["doctor", "--json"], env)).stdout);
    assert.deepEqual(Object.keys(json).sort(), [
      "checks",
      "command_line",
      "device_key",
      "local",
      "rules",
    ]);
    assert.equal(json.rules.ok, false);
  });

  // Fails if a data directory that fails the checks of 4.2 is not reported with exit 4.
  it("a data directory failing the checks of 4.2: exit 4 with the reason", async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bcd-")));
    t.after(() => removeTree(dir));
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const r = await run(["doctor"], { BATOLIN_HOME: open });
    assert.equal(r.code, EXIT.unreachable);
    assert.match(r.stderr, /^batolin: unreachable: /);
  });

  // Fails if doctor exits nonzero with nothing wrong.
  it("nothing wrong: exit 0", async (t) => {
    const { env } = await serve(t, { "lines/default/rules.json": { version: 1 } });
    const r = await run(["doctor"], env);
    assert.equal(r.code, EXIT.ok, r.stdout);
    assert.match(r.stdout, /\nrules and config\.json: ok\n/);
  });
});

// Fails if a session that runs what is its person's to run is told the name of a request between the
// command and the local process (#1099), in the text or with --json.
it("a session runs what is a person's: the command is named, and where to run it", async (t) => {
  const { env } = await serve(t);
  const session = { ...env, CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s-1" };
  for (const argv of [
    ["invite", "accept", "team"],
    ["invite", "decline", "team"],
    ["rules", "forget", "default"],
  ]) {
    const name = argv.slice(0, 2).join(" ");
    const said = `batolin ${name} is for operators: run it in your own terminal`;
    const r = await run(argv, session);
    assert.equal(r.code, EXIT.error, name);
    assert.ok(r.stderr.includes(`not_allowed: ${said}`), r.stderr);
    assert.doesNotMatch(r.stderr, /[a-z]\.[a-z]+ is for/);
    const json = await run([...argv, "--json"], session);
    const { error } = JSON.parse(json.stdout) as { error: { code: string; message: string } };
    assert.deepEqual([error.code, error.message.startsWith(said)], ["not_allowed", true], name);
  }
});
