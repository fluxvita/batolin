// `batolin doctor`'s adapter part (4.13, 4.15), from local.status: the adapters online, and as
// warnings the hosts of declared seats with no adapter online, the environments an adapter cannot
// list, and session-only variables an adapter selects the account by.
// Through main in-process against a local process wired as runLocalProcess wires it; the adapter
// is a real connection that declares itself and reports its lists.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { declaration } from "../src/adapters/claude-code/declaration.ts";
import type { AdapterHello } from "../src/adapters/claude-code/link.ts";
import { connectAdapter } from "../src/adapters/claude-code/wire.ts";
import { declaration as dshDeclaration } from "../src/adapters/dsh/declaration.ts";
import { EXIT } from "../src/cli/command.ts";
import { doctor } from "../src/cli/commands/doctor.ts";
import { main } from "../src/cli/main.ts";
import { DEVICE_KEY_FILE, deviceKey, readDeviceKey } from "../src/device-key.ts";
import type { Adapters } from "../src/local/adapters.ts";
import { localParts, type Registry } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { AdapterDeclaration } from "../src/protocol/hello.ts";
import {
  assertNotRoot,
  connect,
  identity,
  inProcessWithStore,
  Sandbox,
  testDeclaration,
  writeFileSync,
} from "./helpers.ts";

assertNotRoot();

async function cli(argv: string[], env: NodeJS.ProcessEnv, { tty = false } = {}) {
  const [stdout, stderr] = [new PassThrough(), new PassThrough()].map((s) =>
    tty ? Object.assign(s, { isTTY: true }) : s,
  ) as [PassThrough, PassThrough];
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const io = { env, stdin: Readable.from([]), stdout, stderr };
  const code = await main(argv, tty ? { ...io, inHostSession: async () => false } : io);
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** A local process whose config.json declares `seats`, wired with its launcher. */
async function serve(
  t: TestContext,
  seats: Record<string, unknown>[],
  extra: Partial<Pick<Registry, "snapshots" | "envReader">> = {},
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(join(sb.home, "config.json"), JSON.stringify({ version: 1, seats }), {
    mode: 0o600,
  });
  // Never this machine's processes: an empty table and no environment unless a test gives them.
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots: new ProcessSnapshots({ read: async () => "" }),
    envReader: async () => null,
    ...extra,
  }));
  await local.start(identity(sb.home));
  return { sb, local, env: { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv };
}

const seat = (name: string, run: string, line = "default", kind = "claude-code") => ({
  line,
  name,
  kind,
  run,
  start: { argv: ["claude"], cwd: "/srv" },
});

describe("batolin doctor: sessions not back in the seat they joined (4.2)", () => {
  // Fails if doctor does not say them: a warning, one whose seat went to another only a note.
  it("each, by its reason", async (t) => {
    const s = await serve(t, []);
    const { joined } = s.local.adapters as Adapters;
    const of = (reason: "admin" | "superseded") => ({
      ...{ host: "claude-code", session_id: reason, name: null, line: "team", seat: "dev", reason },
    });
    joined.refused = () => [of("admin"), of("superseded")];
    const r = await cli(["doctor", "--json"], s.env);
    const checks = JSON.parse(r.stdout).checks as { code: string; level: string }[];
    assert.deepEqual(
      checks.filter((c) => c.code === "join_refused").map((c) => c.level),
      ["warning", "info"],
    );
  });
});

describe("batolin doctor: the language in the terminal (4.13)", () => {
  // Fails if a setting passed over is not told of, and the person wonders why it does nothing.
  it("one that is not known, or cannot be read", async (t) => {
    const s = await serve(t, []);
    const said = async (env: NodeJS.ProcessEnv) => {
      const { checks } = JSON.parse((await cli(["doctor", "--json"], env)).stdout) as {
        checks: { code: string; level: string; message: string }[];
      };
      return checks.filter((c) => c.code === "language_unknown");
    };
    assert.deepEqual(await said(s.env), []);
    writeFileSync(join(s.sb.home, "language.json"), "{", { mode: 0o600 });
    const found = await said({ ...s.env, BATOLIN_LANG: "zh_CN" });
    assert.deepEqual(
      found.map((c) => c.level),
      ["info", "info"],
    );
    assert.match(found[0]?.message ?? "", /: BATOLIN_LANG is neither zh nor en; it is passed over/);
    assert.match(found[1]?.message ?? "", /language\.json cannot be read; .* batolin language zh/);
  });
});

describe("batolin doctor at a Chinese terminal (0054)", () => {
  const zh = { BATOLIN_LANG: "zh", LANG: "zh_CN.UTF-8", TERM: "xterm", NO_COLOR: "1" };

  // Fails if a line is left in English without saying so: half a page is worse than none.
  it("every line in Chinese, or marked as English; what is found as it is in English", async (t) => {
    const s = await serve(t, [seat("dev", "manual", "default", "codex")]);
    const [there, json] = [
      await cli(["doctor"], { ...s.env, ...zh }, { tty: true }),
      await cli(["doctor", "--json"], { ...s.env, ...zh }, { tty: true }),
    ];
    const lines = there.stdout.trimEnd().split("\n");
    assert.deepEqual(
      lines.filter((l) => !/\p{Script=Han}/u.test(l)),
      [],
    );
    assert.match(there.stdout, /^数据目录：.*（检查通过）$/m);
    const { checks } = JSON.parse(json.stdout) as { checks: { level: string; message: string }[] };
    // In JSON nothing is Chinese, whatever the terminal; and each finding has its line.
    assert.doesNotMatch(json.stdout, /\p{Script=Han}/u);
    assert.ok(checks.length > 0);
    assert.equal(
      lines.filter((l) => /^(?:\S )?(?:错误|警告|说明)：/.test(l)).length,
      checks.length,
    );
    // Marked as in English: the worst first on the last line.
    assert.match(lines.at(-1) ?? "", /^[!x✗+✓] \d+ 个错误，\d+ 个警告，\d+ 条说明$/);
  });

  // Fails if start, English still, which runs doctor for its findings, gets them in Chinese.
  it("a command that runs it for its JSON gets English", async (t) => {
    const s = await serve(t, []);
    let result: unknown;
    const client = await connect(s.sb.home);
    t.after(() => client.close());
    const ctx = {
      ...{ env: { ...s.env, ...zh }, json: true, stdin: {}, stdout: {}, stderr: {} },
      ...{ signal: new AbortController().signal, language: async () => "zh" },
      ...{ inHostSession: async () => false, connect: async () => client },
      emit: (r: unknown) => (result = r),
    };
    await doctor.run(ctx as never, { values: {}, positionals: [] });
    assert.doesNotMatch(JSON.stringify(result), /\p{Script=Han}/u);
  });
});

describe("batolin doctor: the declared dsh seats", () => {
  // Fails if doctor does not say what its own checks of them find (4.8, 4.13): the account not
  // taken in, the sandbox that covers batolin.
  it("the account, and the sandbox", async (t) => {
    const s = await serve(t, []);
    const start = { argv: ["dsh"], cwd: s.sb.home, options: { provider: "p", model: "m" } };
    const seats = [{ line: "team", name: "dev", kind: "dsh", run: "manual", start }];
    writeFileSync(join(s.sb.home, "config.json"), JSON.stringify({ version: 1, seats }), {
      mode: 0o600,
    });
    const r = await cli(["doctor", "--json"], s.env);
    const checks = JSON.parse(r.stdout).checks as {
      code: string;
      level: string;
      message: string;
    }[];
    const said = (code: string) =>
      checks.filter((c) => c.code === code).map((c) => `${c.level}: ${c.message}`);
    assert.match(said("account_not_taken_in").join(), /seat dev on line team runs in/);
    assert.match(
      said("sandbox_covers_batolin").join(),
      /^error: seat dev on line team is not started: give it another/,
    );
  });

  // Fails if a seat not started for its sandbox, whose state says so too, is said twice.
  it("not started for its sandbox: said once, in full", async (t) => {
    const sb = new Sandbox(t);
    const start = {
      ...{ argv: ["dsh"], cwd: sb.home, options: { provider: "p", model: "m" } },
      env: { DSH_PERMISSION_MODE: "read-only" },
    };
    writeFileSync(
      join(sb.home, "config.json"),
      JSON.stringify({
        version: 1,
        adapters: { dsh: { env: {} } },
        seats: [{ line: "team", name: "dev", kind: "dsh", run: "always", start }],
      }),
      { mode: 0o600 },
    );
    const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
    await local.start(identity(sb.home));
    const env = { BATOLIN_HOME: sb.home };
    const status = await cli(["status", "team", "--json"], env);
    assert.match(status.stdout, /"reason": ?"sandbox_covers_batolin"/);
    const { checks } = JSON.parse((await cli(["doctor", "--json"], env)).stdout);
    const said = checks.filter((c: { code: string }) => c.code === "sandbox_covers_batolin");
    assert.equal(said.length, 1);
    assert.match(said[0].message, /write that mode as start\.permission_mode$/);
  });
});

describe("batolin doctor: the adapters", () => {
  // Fails if a person whose commands counted as a session's for want of a process table is not
  // told by doctor, on whichever line; or is told of what is long past.
  it("callers whose processes could not be read lately", async (t) => {
    const { local, env } = await serve(t, [seat("bot", "manual", "ops")]);
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const failed = (minutes: number, line: string, message: string) =>
      local.store?.appendEvent({
        ts: at(minutes),
        type: "degraded",
        line,
        reason: "process_lookup_failed",
        message,
      });
    const said = async () =>
      JSON.parse((await cli(["doctor", "--json"], env)).stdout)
        .checks.filter((c: { code: string }) => c.code === "process_lookup_failed")
        .map((c: { level: string; message: string }) => `${c.level}: ${c.message}`);
    failed(120, "default", "long past");
    assert.deepEqual(await said(), []);
    failed(9, "default", "ps failed");
    failed(5, "ops", "ps did not finish within 2000 ms");
    const [message, ...more] = await said();
    assert.deepEqual(more, []);
    assert.match(message, /^info: .*of 2 caller\(s\).*: ps did not finish within 2000 ms;/);
    failed(2, "ops", "ps failed");
    assert.match((await said())[0], /^warning: .*of 3 caller\(s\)/);
  });

  // Fails if a session's doctor says nothing of what it is not given (#1072: an open dsh with an old
  // plugin passed for none), or a person's does.
  it("asked by a session: says that it does not see all, and a person's sees it", async (t) => {
    const about = async (env: NodeJS.ProcessEnv) =>
      JSON.parse((await cli(["doctor", "--json"], env)).stdout)
        .checks.filter((c: { code: string }) => /^(asked_by|plugin_not)/.test(c.code))
        .map((c: { level: string; code: string }) => `${c.level}: ${c.code}`);
    const person = await serve(t, []);
    const link = await online(t, person.sb.home, dshDeclaration());
    const old = { version: "0.2.3", profile: "web", home: "/work", refused: false };
    await link.request("adapter.sessions", { listed: [], sessions: [], host_plugins: [old] });
    assert.deepEqual(await about(person.env), ["info: plugin_not_reloaded"]);
    const at = `${process.geteuid?.() ?? 0} Wed Dec 23 10:00:00 2026`;
    const table = `690 1 ${at} claude claude\n${process.pid} 690 ${at} node node`;
    const session = await serve(t, [], {
      snapshots: new ProcessSnapshots({ read: async () => table }),
    });
    assert.deepEqual(await about(session.env), ["info: asked_by_session"]);
  });

  // Fails if what was left out of a dsh seat's PATH is not said, a wildcard seat's too, or is for
  // one that is no longer in a sandbox that writes, or from before this local process.
  it("what a seat was started without on its PATH", async (t) => {
    const open = seat("open", "manual", "ops", "dsh");
    const { local, env } = await serve(t, [
      ...["bot", "old"].map((name) => seat(name, "manual", "ops", "dsh")),
      { ...open, start: { ...open.start, permission_mode: "danger-full-access" } },
      { ...seat("", "on_message", "ops", "dsh"), name: { prefix: "wk-" } },
    ]);
    const store = local.store as NonNullable<typeof local.store>;
    store.identities.newInstance(
      "ops",
      "wk-1",
      "operator",
      { push: [], take: [], confirms: false },
      { host: "dsh", sessionId: "s", hostPid: null, hostStart: null },
    );
    for (const name of ["bot", "open", "old", "wk-1"]) {
      const ts = name === "old" ? "2026-12-01T00:00:00.000Z" : new Date().toISOString();
      const at = { ts, type: "degraded", line: "ops", seat: name };
      store.appendEvent({ ...at, reason: "path_shortened", message: "/srv/bin" });
    }
    // Much has happened to one since.
    for (let i = 0; i < 1100; i++) {
      const ts = new Date().toISOString();
      store.appendEvent({ ts, type: "mark", line: "ops", seat: "bot" });
    }
    const { checks } = JSON.parse((await cli(["doctor", "--json"], env)).stdout);
    const said = checks
      .filter((c: { code: string }) => c.code === "path_shortened")
      .map((c: { message: string }) => c.message.split(" runs")[0]);
    assert.deepEqual(said.sort(), ["seat bot on line ops", "seat wk-1 on line ops"]);
  });

  // Fails if what a person answered after setup cannot be read, and nobody says so: no session can have
  // them asked again (4.13).
  it("setup-answers.json that cannot be read: a warning, and what to do", async (t) => {
    const { env } = await serve(t, []);
    const file = join(String(env["BATOLIN_HOME"]), "setup-answers.json");
    const said = async () => {
      const { checks } = JSON.parse((await cli(["doctor", "--json"], env)).stdout);
      const found = checks.find((c: { code: string }) => c.code === "setup_answers");
      return found === undefined ? null : `${found.level}: ${found.message}`;
    };
    writeFileSync(file, '{"version": 1, "helper": "declined"}', { mode: 0o600 });
    assert.equal(await said(), null);
    writeFileSync(file, "{", { mode: 0o600 });
    assert.match(
      (await said()) ?? "",
      /^warning: .*setup-answers\.json cannot be read .*Delete it/,
    );
  });

  // Fails if a host of declared seats with no adapter online is not named in a warning, whatever
  // the seats' run (manual too) and line, a warning changes the exit code, or "none online" is
  // not said.
  it("no adapter online: the hosts of declared seats, as warnings", async (t) => {
    const { env } = await serve(t, [
      seat("dev", "always"),
      seat("bot", "always", "ops"),
      seat("qa", "manual", "default", "other-host"),
    ]);
    const r = await cli(["doctor"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(r.stdout, /\nadapters: none online\n/);
    assert.match(
      r.stdout,
      /\nwarning: no claude-code adapter is online: the seats declared with kind claude-code will not be started\n/,
    );
    const json = JSON.parse((await cli(["doctor", "--json"], env)).stdout);
    assert.deepEqual(
      // The fixed hook entry (none in this data directory) is hook-entry.test.ts's.
      json.checks
        .filter((w: { code: string }) => w.code !== "hook_entry")
        .map((w: { code: string; host: string }) => [w.code, w.host]),
      [
        ["no_adapter", "claude-code"],
        ["no_adapter", "other-host"],
      ],
    );
    assert.deepEqual(json.local.declared_hosts, ["claude-code", "other-host"]);
  });

  // Fails if an online adapter is not listed, or an environment its last list left out is not
  // named in a warning saying its sessions are not visible.
  it("an adapter online, and an environment it cannot list", async (t) => {
    const { sb, env } = await serve(t, [seat("dev", "manual")]);
    const link = await online(t, sb.home, declaration("2.1.330"));
    // Its list of the default environment failed: listed leaves it out.
    await link.request("adapter.sessions", { listed: [], sessions: [] });
    const r = await cli(["doctor"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    assert.match(
      r.stdout,
      /\nadapters: 1 online\n {2}claude-code (\S+ )?\(built in\)|\nadapters: 1 online\n {2}claude-code\b/,
    );
    assert.match(r.stdout, /, online since \d{4}-\d\d-\d\d \d\d:\d\d\n/);
    assert.match(
      r.stdout,
      /\nwarning: the claude-code adapter cannot list the sessions in the default environment: sessions there are not visible\n/,
    );
    const json = JSON.parse((await cli(["doctor", "--json"], env)).stdout);
    assert.ok(json.checks.some((w: { code: string }) => w.code === "unlisted"));
    // Its host has an adapter online: no no_adapter warning for the declared seat.
    assert.ok(!json.checks.some((w: { code: string }) => w.code === "no_adapter"));
    assert.equal(json.local.adapters[0].host, "claude-code");
  });

  // Fails if a session-only variable an adapter selects the account by is not warned about, the
  // warning does not say which variable and who made it session-only (an adapter's declaration,
  // or the built-in list, in their own words), or the warning is given for variables no account
  // depends on.
  it("a session-only variable an adapter selects the account by", async (t) => {
    const { sb, env } = await serve(t, [seat("dev", "manual")]);
    // One adapter declares CLAUDE_CONFIG_DIR session-only; it goes offline, the record stays.
    const other = await online(
      t,
      sb.home,
      testDeclaration("other-host", { session_only_env: ["CLAUDE_CONFIG_DIR"] }),
    );
    other.close();
    await online(t, sb.home, declaration("2.1.330"));
    // CLAUDECODE is in the built-in list.
    await online(t, sb.home, testDeclaration("third-host", { account_env: ["CLAUDECODE"] }));
    const json = JSON.parse((await cli(["doctor", "--json"], env)).stdout);
    const cleared = json.checks
      .filter((w: { code: string }) => w.code === "account_env_cleared")
      .map((w: { message: string }) => w.message)
      .sort();
    assert.deepEqual(cleared, [
      "CLAUDECODE is in batolin's built-in list of claude-code session variables, but the third-host adapter selects the account by it: it is cleared from every instance",
      // The claude-code adapter declares the built-in list too: both are said.
      "the claude-code adapter declared CLAUDECODE session-only, but the third-host adapter selects the account by it: it is cleared from every instance",
      "the other-host adapter declared CLAUDE_CONFIG_DIR session-only, but the claude-code adapter selects the account by it: it is cleared from every instance",
    ]);
    assert.ok(
      json.local.session_only_env.some(
        (e: { host: string; name: string; builtin: boolean }) =>
          e.host === "other-host" && e.name === "CLAUDE_CONFIG_DIR" && !e.builtin,
      ),
    );
  });

  // Fails if doctor does not look at Antigravity's settings under its own HOME, or puts what it
  // found anywhere but among the warnings.
  it("Antigravity's settings allow all of batolin's commands: a warning", async (t) => {
    const { sb, env } = await serve(t, []);
    const dir = join(sb.home, "h", ".gemini", "antigravity-cli");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), '{"permissions":{"allow":["command(batolin)"]}}');
    const r = await cli(["doctor"], { ...env, HOME: join(sb.home, "h") });
    assert.match(r.stdout, /^warning: .*command\(batolin\) is allowed in .*To take it out/m);
  });

  // Fails if the variables a resident process carries that change an instance's network or
  // account (proxies, the way to the model, account_env, BATOLIN_*) are not a warning saying
  // what to do, the others are more than a note with --verbose (4.11 as of !268), the
  // best-effort reading is not said, a process whose environment cannot be read is more than a
  // note, or a value is shown.
  it("the resident processes: extra variables, how they were read", async (t) => {
    const uid = process.geteuid?.() ?? 0;
    const text = [
      `${process.pid} 1 ${uid} Wed Dec  2 11:03:10 2026 node node`,
      `7001 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude daemon run`,
      `7002 1 ${uid} Wed Dec  2 11:03:10 2026 claude /opt/claude/bin/claude daemon run`,
    ].join("\n");
    const { sb, env } = await serve(t, [seat("dev", "manual")], {
      snapshots: new ProcessSnapshots({ read: async () => text }),
      envReader: async (pid) =>
        pid === 7001
          ? {
              env: {
                HOME: "/h",
                HTTPS_PROXY: "http://proxy.example:8080",
                ANTHROPIC_BASE_URL: "https://gateway.example",
                CLAUDE_CONFIG_DIR: "/h/.claude-work",
                BATOLIN_HOME: "/h/.batolin-other",
                CLAUDECODE: "1",
                TERM_PROGRAM: "Terminal",
              },
              certain: false,
            }
          : null,
    });
    await online(t, sb.home, declaration("2.1.330"));
    const r = await cli(["doctor"], env);
    assert.equal(r.code, EXIT.ok, r.stderr);
    const about = r.stdout.split("\n").filter((l) => l.includes("resident process 7001"));
    // The way to the model and BATOLIN_*: a warning, with what to do.
    const warning = about.find((l) => l.startsWith("warning: ")) ?? "";
    for (const named of [
      "ANTHROPIC_BASE_URL",
      "BATOLIN_HOME",
      "read with ps on macOS as a best effort",
      "stop the host's resident process and start it again from a clean terminal",
    ]) {
      assert.ok(warning.includes(named), `${named}: ${warning}`);
    }
    assert.equal(warning.includes("HTTPS_PROXY") || warning.includes("CLAUDE_CONFIG_DIR"), false);
    // Proxies and certificates: info, that background sessions go on using them.
    const proxy = about.find((l) => l.startsWith("info: ") && l.includes("HTTPS_PROXY")) ?? "";
    assert.match(proxy, /background sessions go on using these proxy and certificate settings/);
    // The account it serves: info, naming it.
    const account = about.find((l) => l.startsWith("info: ") && l.includes(" serves ")) ?? "";
    assert.match(account, /serves CLAUDE_CONFIG_DIR=\/h\/\.claude-work/);
    assert.equal(
      about.some((l) => l.includes("CLAUDECODE") || l.includes("TERM_PROGRAM")),
      false,
      "the rest only with --verbose",
    );
    assert.equal(r.stdout.includes("also carries"), false, "the rest only with --verbose");
    const verbose = await cli(["doctor", "--verbose"], env);
    assert.match(
      verbose.stdout,
      /\nnote: the claude-code resident process 7001 also carries: CLAUDECODE \(a session variable, emptied for instances\), TERM_PROGRAM \(read with ps/,
    );
    assert.match(
      r.stdout,
      /\nnote: cannot read the environment of the claude-code resident process 7002\n/,
    );
    assert.equal(r.stdout.includes("proxy.example"), false, "no value");
    assert.equal(verbose.stdout.includes("gateway.example"), false, "no value");
    const json = JSON.parse((await cli(["doctor", "--json"], env)).stdout);
    assert.deepEqual(
      json.local.resident_processes.map((p: { pid: number; env_read: string }) => [
        p.pid,
        p.env_read,
      ]),
      [
        [7001, "best_effort"],
        [7002, "none"],
      ],
    );
    assert.equal(json.checks.filter((w: { code: string }) => w.code === "resident_env").length, 1);
  });
});

/** An adapter connected and attached, declaring `adapter`. */
async function online(t: TestContext, home: string, adapter: AdapterDeclaration) {
  const hello: AdapterHello = {
    op: "hello",
    v: 1,
    client: { kind: "adapter", version: "0.0.0" },
    pid: process.pid,
    adapter,
  };
  const link = await connectAdapter(hello, { home });
  t.after(() => link.close());
  await link.attach(async () => {});
  return link;
}

describe("batolin doctor: the device key (5.1)", () => {
  // Fails if doctor does not report the device key (none yet; its thumbprint), or does not
  // report a refused key file as an error (exit 5), or makes a key itself.
  it("none yet; its thumbprint; a refused file is an error", async (t) => {
    const { sb, env } = await serve(t, []);
    const none = await cli(["doctor"], env);
    assert.equal(none.code, 0, none.stdout + none.stderr);
    assert.match(none.stdout, /device key: none yet/);
    assert.deepEqual(readDeviceKey(sb.home), { kind: "absent" }, "not made by doctor");
    const key = deviceKey(sb.home);
    const shown = await cli(["doctor"], env);
    assert.match(shown.stdout, new RegExp(`device key: ${key.thumbprint}`));
    chmodSync(join(sb.home, DEVICE_KEY_FILE), 0o644);
    const bad = await cli(["doctor"], env);
    assert.equal(bad.code, 5);
    // An error, once: among the findings, not also as the device key's line above them.
    assert.match(bad.stdout, /\nerror: device key: refused: .*mode 644/);
    assert.equal(bad.stdout.split("device key: refused").length - 1, 1, bad.stdout);
  });
});
