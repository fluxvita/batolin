import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { type Command, EXIT, UsageError } from "../src/cli/command.ts";
import { COMMANDS, main, sessionHint } from "../src/cli/main.ts";
import { RequestError } from "../src/client.ts";
import { assertNotRoot, identity, inProcessWithStore, removeTree, Sandbox } from "./helpers.ts";

assertNotRoot();

// The `batolin` entry point (4.13): dispatch, the global flags, connecting as the caller the
// environment describes, output, and the exit codes sessions branch on.

/** Runs main in-process with the given environment; captures stdout and stderr. */
async function run(
  argv: string[],
  env: NodeJS.ProcessEnv,
  commands: readonly Command[],
  extra: { stdin?: Readable; signal?: AbortSignal } = {},
) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: string[] = [];
  const err: string[] = [];
  stdout.on("data", (d: Buffer) => out.push(d.toString()));
  stderr.on("data", (d: Buffer) => err.push(d.toString()));
  const code = await main(
    argv,
    {
      env,
      stdin: extra.stdin ?? Readable.from([]),
      stdout,
      stderr,
      ...(extra.signal === undefined ? {} : { signal: extra.signal }),
    },
    commands,
  );
  await new Promise((r) => setImmediate(r));
  return { code, stdout: out.join(""), stderr: err.join("") };
}

/** Test commands: one that connects and shows the caller, and ones that fail in each way. */
const whoami: Command = {
  name: "whoami",
  summary: "show the caller",
  usage: "batolin whoami",
  async run(ctx) {
    const client = await ctx.connect({ autospawn: false });
    ctx.emit(client.caller, () => `caller: ${client.caller.kind}`);
    return undefined;
  },
};
const fail: Command = {
  name: "fail",
  summary: "fail with a 4.14 code",
  usage: "batolin fail <code>",
  async run(_ctx, { positionals }) {
    throw new RequestError({ code: positionals[0] ?? "internal", message: "it failed", extra: 7 });
  },
};
const msg: Command = {
  name: "msg",
  summary: "the shorter name",
  usage: "batolin msg",
  async run(ctx, { positionals }) {
    ctx.emit({ which: "msg", positionals }, () => `msg ${positionals.join(",")}`);
    return undefined;
  },
};
const msgGet: Command = {
  name: "msg get",
  summary: "the longer name",
  usage: "batolin msg get <id> [--as <form>]",
  options: { as: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("msg get takes one id");
    ctx.emit({ which: "msg get", id: positionals[0], as: values["as"] ?? null }, () => "msg get");
    return 5;
  },
};
const echo: Command = {
  name: "echo",
  summary: "echo standard input",
  usage: "batolin echo -",
  async run(ctx) {
    const text = await ctx.readStdin();
    ctx.emit({ text }, () => text);
    return undefined;
  },
};
const TEST_COMMANDS = [whoami, fail, msg, msgGet, echo];

async function local(t: TestContext) {
  const sb = new Sandbox(t);
  const lp = inProcessWithStore(t, sb);
  await lp.start(identity(sb.home));
  // Only what the endpoint lookup needs: no session variables or credential from this process.
  return { sb, lp, env: { BATOLIN_HOME: sb.home } as NodeJS.ProcessEnv };
}

describe("dispatch and usage (4.13)", () => {
  // Fails if the longest command name does not win, or options are not parsed for it.
  it("the longest matching name wins; its options are parsed", async () => {
    const r = await run(["msg", "get", "01X", "--as", "text", "--json"], {}, TEST_COMMANDS);
    assert.equal(r.code, 5, "the command's own exit code");
    assert.deepEqual(JSON.parse(r.stdout), { which: "msg get", id: "01X", as: "text" });
    const reversed = await run(["msg", "get", "01X", "--json"], {}, [msgGet, msg]);
    assert.equal(JSON.parse(reversed.stdout).which, "msg get", "whatever the list's order");
    const short = await run(["msg", "other"], {}, TEST_COMMANDS);
    assert.equal(short.stdout, "msg other\n");
  });

  // Fails if an unknown command, an unknown option or a UsageError does not give exit 2 with
  // the usage on stderr.
  it("usage errors exit 2", async () => {
    const none = await run(["nope"], {}, TEST_COMMANDS);
    assert.equal(none.code, EXIT.usage);
    assert.match(none.stderr, /^batolin: usage: no command nope\n/);
    const option = await run(["msg", "get", "x", "--bogus"], {}, TEST_COMMANDS);
    assert.equal(option.code, EXIT.usage);
    assert.match(option.stderr, /^batolin: usage: .*--bogus/);
    assert.match(option.stderr, /usage: batolin msg get <id> \[--as <form>\]\n$/);
    const thrown = await run(["msg", "get"], {}, TEST_COMMANDS);
    assert.equal(thrown.code, EXIT.usage);
    assert.match(thrown.stderr, /^batolin: usage: msg get takes one id\n/);
    const line = await run(["msg", "--line"], {}, TEST_COMMANDS);
    assert.equal(line.code, EXIT.usage);
  });

  // Fails if help does not list every command, or one command's help is not its usage.
  it("help lists the commands; --help and help <command> give the usage", async () => {
    for (const argv of [[], ["help"], ["--help"]]) {
      const r = await run(argv, {}, TEST_COMMANDS);
      assert.equal(r.code, 0);
      for (const c of TEST_COMMANDS) assert.ok(r.stdout.includes(`${c.name}`), c.name);
      assert.match(r.stdout, /exit codes: 0 ok/);
    }
    for (const argv of [
      ["help", "msg", "get"],
      ["msg", "get", "--help"],
    ]) {
      const r = await run(argv, {}, TEST_COMMANDS);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /^usage: batolin msg get <id> \[--as <form>\]\n\nthe longer name\n$/);
    }
    assert.equal((await run(["help", "nope"], {}, TEST_COMMANDS)).code, EXIT.usage);
  });

  // Fails if `-` is not an ordinary positional, or stdin is not read whole as UTF-8.
  it("reads standard input for -", async () => {
    const stdin = Readable.from([Buffer.from("hé"), Buffer.from("llo\n")]);
    const r = await run(["echo", "-"], {}, TEST_COMMANDS, { stdin });
    assert.equal(r.stdout, "héllo\n");
  });

  // The shipped list starts empty; commands add themselves.
  it("the shipped commands have unique names", () => {
    const names = COMMANDS.map((c) => c.name);
    assert.equal(new Set(names).size, names.length);
  });
});

describe("connecting as the caller of the environment (4.13, 4.14)", () => {
  // Fails if the CLI does not connect through BATOLIN_HOME, or text and --json output differ
  // from the contract.
  it("connects through the data directory; text or JSON output", async (t) => {
    const { env } = await local(t);
    const text = await run(["whoami"], env, TEST_COMMANDS);
    assert.equal(text.code, 0, text.stderr);
    assert.equal(text.stdout, "caller: operator\n");
    const json = await run(["whoami", "--json"], env, TEST_COMMANDS);
    assert.deepEqual(JSON.parse(json.stdout), { kind: "operator", line: "default" });
  });

  // Fails if --line is not sent in hello.
  it("--line selects the line", async (t) => {
    const { env } = await local(t);
    const r = await run(["--line", "work", "whoami", "--json"], env, TEST_COMMANDS);
    assert.deepEqual(JSON.parse(r.stdout), { kind: "operator", line: "work" });
    const eq = await run(["whoami", "--line=other", "--json"], env, TEST_COMMANDS);
    assert.equal(JSON.parse(eq.stdout).line, "other");
  });

  // Fails if BATOLIN_CREDENTIAL is not sent, or an empty one is.
  it("BATOLIN_CREDENTIAL identifies the seat", async (t) => {
    const { lp, env } = await local(t);
    const ids = lp.store?.identities;
    assert.ok(ids);
    const { credential } = ids.issueCredential("seat", "default", "dev");
    const r = await run(
      ["whoami", "--json"],
      { ...env, BATOLIN_CREDENTIAL: credential },
      TEST_COMMANDS,
    );
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).kind, "seat");
    assert.equal(JSON.parse(r.stdout).name, "dev");
    const empty = await run(
      ["whoami", "--json"],
      { ...env, BATOLIN_CREDENTIAL: "" },
      TEST_COMMANDS,
    );
    assert.equal(JSON.parse(empty.stdout).kind, "operator");
    const bad = await run(["whoami"], { ...env, BATOLIN_CREDENTIAL: "bt1.x.y" }, TEST_COMMANDS);
    assert.equal(bad.code, EXIT.error);
    assert.match(bad.stderr, /^batolin: bad_credential: /);
  });

  // Fails if the session hint is not taken from the built-in adapters' session variables.
  it("the session hint comes from the built-in session variables", () => {
    assert.deepEqual(sessionHint({ CLAUDE_CODE_SESSION_ID: "s1" }), {
      host: "claude-code",
      session_id: "s1",
    });
    assert.equal(sessionHint({ CLAUDE_CODE_SESSION_ID: "" }), null);
    assert.equal(sessionHint({}), null);
    assert.deepEqual(sessionHint({ ANTIGRAVITY_CONVERSATION_ID: "c1" }), {
      host: "antigravity",
      session_id: "c1",
    });
  });

  // Fails if a command an Antigravity conversation runs is taken for an operator: it would skip
  // every check 4.13 makes of a session, while the conversation reads other seats' text (4.11).
  it("a command in an Antigravity conversation is a session, not an operator", async (t) => {
    const { env } = await local(t);
    const r = await run(
      ["whoami", "--json"],
      { ...env, ANTIGRAVITY_CONVERSATION_ID: "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c" },
      TEST_COMMANDS,
    );
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).kind, "unclaimed");
  });
});

describe("exit codes (4.13)", () => {
  // Fails if an error reply is not exit 1 with `batolin: <code>: <message>`, or `timeout` is
  // not exit 3, or --json does not give the error object as it came.
  it("1 for an error reply, 3 for timeout; --json gives the error object", async () => {
    const r = await run(["fail", "not_allowed"], {}, TEST_COMMANDS);
    assert.equal(r.code, EXIT.error);
    assert.equal(r.stderr, "batolin: not_allowed: it failed\n");
    assert.equal((await run(["fail", "timeout"], {}, TEST_COMMANDS)).code, EXIT.timeout);
    const j = await run(["fail", "queue_full", "--json"], {}, TEST_COMMANDS);
    assert.equal(j.code, EXIT.error);
    assert.deepEqual(JSON.parse(j.stdout), {
      error: { code: "queue_full", message: "it failed", extra: 7 },
    });
  });

  // Fails if an unreachable local process, or a data directory failing the 4.2 checks, is not
  // exit 4.
  it("4 when the local process cannot be reached or the checks fail", async (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bl-c-")));
    t.after(() => removeTree(dir));
    // A socket that is not named batolin.sock is only connected to, never started (4.14).
    const r = await run(["whoami"], { BATOLIN_SOCKET: join(dir, "other.sock") }, TEST_COMMANDS);
    assert.equal(r.code, EXIT.unreachable);
    assert.match(r.stderr, /^batolin: unreachable: /);
    const open = join(dir, "open");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(open);
    chmodSync(open, 0o777);
    const unsafe = await run(["whoami", "--json"], { BATOLIN_HOME: open }, TEST_COMMANDS);
    assert.equal(unsafe.code, EXIT.unreachable);
    assert.equal(JSON.parse(unsafe.stdout).error.code, "unreachable");
  });

  // Fails if an interrupted connect is not reported as such.
  it("an interrupted command exits 130", async (t) => {
    const { env } = await local(t);
    const r = await run(["whoami"], env, TEST_COMMANDS, { signal: AbortSignal.abort() });
    assert.equal(r.code, 130);
    assert.equal(r.stderr, "batolin: interrupted\n");
  });

  // Fails if an unexpected exception escapes main instead of exit 1.
  it("anything else is internal, exit 1", async () => {
    const boom: Command = {
      name: "boom",
      summary: "throws",
      usage: "batolin boom",
      async run() {
        throw new TypeError("bug");
      },
    };
    const r = await run(["boom"], {}, [boom]);
    assert.equal(r.code, EXIT.error);
    assert.equal(r.stderr, "batolin: internal: bug\n");
  });
});
