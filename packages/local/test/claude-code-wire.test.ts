// The adapter and the hook on top of the protocol client, against a real local process. The
// local process does not serve adapter.attach and the adapter's requests yet: what can be tested
// now is tested here, and the rest is skipped below, saying so.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { declaration } from "../src/adapters/claude-code/declaration.ts";
import { parseHookInput } from "../src/adapters/claude-code/hook/input.ts";
import { TAKE_MAX_BYTES } from "../src/adapters/claude-code/hook/output.ts";
import { hookIdentity, planHook } from "../src/adapters/claude-code/hook/plan.ts";
import { execHost } from "../src/adapters/claude-code/host.ts";
import { type AdapterHello, RequestError } from "../src/adapters/claude-code/link.ts";
import {
  clientExchange,
  connectAdapter,
  removeSharedHooksFile,
  settingsWriter,
  sweepSettingsTemps,
} from "../src/adapters/claude-code/wire.ts";
import { LocalUnavailable } from "../src/client.ts";
import { UnsafeFileError } from "../src/files.ts";
import { HOME_ENV } from "../src/home.ts";
import { launchSettingsPath } from "../src/launch-settings.ts";
import type { RequestHandler } from "../src/local/connections.ts";
import { identity, inProcess, removeTree, Sandbox, until } from "./helpers.ts";

const SRC = fileURLToPath(new URL("../src/adapters/claude-code/", import.meta.url));
const ADAPTER_MAIN = join(SRC, "main.ts");
/** The hook as the settings run it: the CLI with `hook claude-code <Event>` (run() adds those). */
const HOOK_MAIN = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));
const SESSION = "37e39487-0594-427d-901d-fde89620dd6d";

const hello = (): AdapterHello => ({
  op: "hello",
  v: 1,
  client: { kind: "adapter", version: "0.0.0" },
  pid: process.pid,
  adapter: declaration("2.1.330"),
});

function plan(env: Record<string, string>) {
  const input = parseHookInput({
    session_id: SESSION,
    permission_mode: "auto",
    hook_event_name: "UserPromptSubmit",
  });
  assert.ok(input);
  const p = planHook({
    event: "UserPromptSubmit",
    input,
    identity: hookIdentity(env),
    env,
    pid: process.pid,
    observedAt: Date.now(),
    maxTakeBytes: TAKE_MAX_BYTES,
    version: "0.0.0",
  });
  assert.ok(p);
  return p;
}

/**
 * A PATH that holds node and nothing else (a directory with one link to this node), so no test
 * runs the real host even where `claude` is installed next to node.
 */
const NODE_ONLY_PATH = realpathSync(mkdtempSync(join(tmpdir(), "bn-")));
symlinkSync(process.execPath, join(NODE_ONLY_PATH, "node"));
after(() => removeTree(NODE_ONLY_PATH));

// ---- the adapter's link ----

test("the adapter connects without autospawning and is identified as the adapter", async (t) => {
  const sb = new Sandbox(t);
  await sb.hello(); // starts a local process
  // The local process identifies adapter connections (4.14) and serves adapter.attach: its
  // first event lists the instances the adapter serves.
  const link = await connectAdapter(hello(), { home: sb.home });
  t.after(() => link.close());
  const events: string[] = [];
  await link.attach(async (e) => {
    events.push(e.event);
  });
  await until(() => events.length > 0);
  assert.equal(events[0], "instances");
});

test("the adapter never starts the local process", async (t) => {
  // No config.json: the directory must stay empty.
  const sb = new Sandbox(t, { config: false });
  await assert.rejects(connectAdapter(hello(), { home: sb.home }), LocalUnavailable);
  assert.equal(sb.localPidOrNull(), null);
  assert.deepEqual(readdirSync(sb.home), [], "nothing created in the data directory");
  // A data directory that does not exist is not created either.
  const missing = join(sb.home, "missing");
  await assert.rejects(connectAdapter(hello(), { home: missing }), LocalUnavailable);
  assert.throws(() => statSync(missing));
});

test("adapter.attach: events reach the loop, and the stream ending closes the link", async (t) => {
  const sb = new Sandbox(t);
  await sb.hello();
  const link = await connectAdapter(hello(), { home: sb.home });
  t.after(() => link.close());
  const events: string[] = [];
  await link.attach(async (e) => {
    events.push(e.event);
  });
  await until(() => events.includes("instances"));
  // The local process stopping ends the stream: the link closes, and the loop would reconnect.
  const op = await sb.raw();
  t.after(() => op.close());
  await op.hello();
  await op.request("local.stop");
  await link.closed;
});

test("the adapter's requests (adapter.sessions, claim, started, exited, inbox.ack) over a real connection", async (t) => {
  const sb = new Sandbox(t);
  await sb.hello();
  const link = await connectAdapter(hello(), { home: sb.home });
  t.after(() => link.close());
  await link.attach(async () => {});
  assert.deepEqual(
    await link.request("adapter.sessions", {
      listed: [{}],
      sessions: [
        {
          session_id: SESSION,
          pid: 4242,
          name: "default:pal",
          status: "idle",
          state: null,
          host_env: {},
        },
      ],
    }),
    { not_seats: [] },
  );
  const claimed = (await link.request("adapter.claim", {
    line: "default",
    seat: "pal",
    session_id: SESSION,
    pid: 4242,
    host_env: {},
    capabilities: { push: ["now", "turn"], confirms: false },
  })) as { instance: string };
  assert.match(claimed.instance, /^\d+\.\d+$/);
  await assert.rejects(
    link.request("adapter.started", {
      launch: "no-such-launch",
      session_id: SESSION,
      pid: 4242,
      capabilities: { push: [], confirms: false },
    }),
    (e: unknown) => e instanceof RequestError && e.code === "not_found",
  );
  // An id that is no delivery to the instance it names: unknown.
  assert.deepEqual(
    await link.request("inbox.ack", {
      line: "default",
      seat: "pal",
      instance: claimed.instance,
      ids: ["01J0000000000000000000000A"],
      stage: "confirmed",
    }),
    { unknown: ["01J0000000000000000000000A"] },
  );
  assert.deepEqual(
    await link.request("adapter.exited", {
      line: "default",
      seat: "pal",
      instance: claimed.instance,
    }),
    {},
  );
});

// ---- the hook's exchange ----

test("the hook's exchange sends hello and the requests in order over one connection", async (t) => {
  const sb = new Sandbox(t);
  const seen: { op: string; caller: string; params: Record<string, unknown> }[] = [];
  const record =
    (result: unknown): RequestHandler =>
    ({ caller, request }) => {
      seen.push({ op: request.op, caller: caller.kind, params: request.frame });
      return result;
    };
  const batch = {
    ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
    mode: "passive",
    text: "batolin: 1 message\n",
  };
  await inProcess(t, sb, {
    requests: [
      ["seat.report", record(null)],
      ["inbox.take", record({ batches: [batch], next: null })],
    ],
  }).start(identity(sb.home));
  const env = { CLAUDE_CODE_SESSION_ID: SESSION };
  const replies = await clientExchange({ home: sb.home })(plan(env), 2000);
  // The caller as the hello identified it comes along (the session-start hint names it).
  assert.equal((replies.caller as { kind?: string }).kind, "unclaimed");
  assert.deepEqual(
    [...replies],
    [
      { ok: true, result: {} }, // the local process replies {} for a handler that returns null
      { ok: true, result: { batches: [batch], next: null } },
    ],
  );
  assert.deepEqual(
    seen.map((s) => s.op),
    ["seat.report", "inbox.take"],
  );
  assert.equal(seen[1]?.params["at"], "turn_start");
});

test("the hook's exchange: an error reply is a reply; a refused hello rejects", async (t) => {
  const sb = new Sandbox(t);
  await sb.hello();
  // seat.report and inbox.take are both served and refuse a caller that is not a seat: both
  // refusals come back as replies.
  const replies = await clientExchange({ home: sb.home })(
    plan({ CLAUDE_CODE_SESSION_ID: SESSION }),
    2000,
  );
  assert.deepEqual(
    replies.map((r) => (r.ok ? "ok" : r.code)),
    ["not_allowed", "not_allowed"],
  );
  // A credential the local process does not know is refused: the exchange rejects (runHook stays
  // silent).
  await assert.rejects(
    clientExchange({ home: sb.home })(plan({ BATOLIN: "1", BATOLIN_CREDENTIAL: "c1" }), 2000),
  );
});

test("the hook's exchange never starts the local process and gives up at the deadline", async (t) => {
  // No config.json: the directory must stay empty.
  const sb = new Sandbox(t, { config: false });
  await assert.rejects(
    clientExchange({ home: sb.home })(plan({ CLAUDE_CODE_SESSION_ID: SESSION }), 2000),
    LocalUnavailable,
  );
  assert.equal(sb.localPidOrNull(), null);
  assert.deepEqual(readdirSync(sb.home), []);

  // A listener that never answers hello: the exchange gives up at its deadline.
  // The deadline aborts the connect: the client destroys its socket, so the server sees the
  // connection close, and nothing is left half-open.
  const held = new Set<Socket>();
  let peerClosed = 0;
  const server = createServer((socket) => {
    held.add(socket);
    socket.resume(); // read (and drop) what arrives, so the peer's close is seen
    socket.on("close", () => {
      peerClosed++;
    });
  });
  await new Promise<void>((r) => server.listen(join(sb.home, "batolin.sock"), () => r()));
  t.after(() => {
    for (const s of held) s.destroy();
    server.close();
  });
  const exchange = clientExchange({ home: sb.home })(
    plan({ CLAUDE_CODE_SESSION_ID: SESSION }),
    100,
  );
  assert.equal(
    await settles(
      exchange.catch(() => {}),
      1000,
    ),
    true,
    "gave up within 1 s",
  );
  await assert.rejects(exchange, /deadline/);
  await until(() => peerClosed === 1, 2000);
});

test("the hook's exchange gives up at the deadline when a request is never answered", async (t) => {
  const sb = new Sandbox(t);
  await inProcess(t, sb, {
    requests: [
      ["seat.report", () => null],
      ["inbox.take", () => new Promise(() => {})],
    ],
  }).start(identity(sb.home));
  const exchange = clientExchange({ home: sb.home })(
    plan({ CLAUDE_CODE_SESSION_ID: SESSION }),
    200,
  );
  assert.equal(
    await settles(
      exchange.catch(() => {}),
      1000,
    ),
    true,
    "gave up within 1 s",
  );
  await assert.rejects(exchange, /deadline/);
});

// ---- the adapter's link, against a bare server ----

/**
 * A bare local-protocol server at the sandbox's socket: answers hello as an adapter, then hands
 * every frame to `then`.
 */
async function bareServer(
  t: { after: (fn: () => void) => void },
  home: string,
  then: (socket: Socket, frame: Record<string, unknown>) => void,
): Promise<void> {
  const held = new Set<Socket>();
  const server = createServer((socket) => {
    held.add(socket);
    let buf = "";
    socket.on("data", (chunk) => {
      buf += String(chunk);
      for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
        const frame = JSON.parse(buf.slice(0, i)) as Record<string, unknown>;
        buf = buf.slice(i + 1);
        if (frame["op"] === "hello") {
          const limits = { frame: 4194304, body: 262144, batch: 1048576 };
          const reply = { id: null, ok: true, v: 1, caller: { kind: "adapter" }, limits };
          socket.write(`${JSON.stringify(reply)}\n`);
        }
        then(socket, frame);
      }
    });
  });
  await new Promise<void>((r) => server.listen(join(home, "batolin.sock"), () => r()));
  t.after(() => {
    for (const s of held) s.destroy();
    server.close();
  });
}

const settles = (p: Promise<unknown>, ms: number) =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

test("the adapter's link closes when the connection is lost", async (t) => {
  const sb = new Sandbox(t);
  await bareServer(t, sb.home, (socket, frame) => {
    if (frame["op"] === "hello") setTimeout(() => socket.destroy(), 50);
  });
  const link = await connectAdapter(hello(), { home: sb.home });
  assert.equal(await settles(link.closed, 2000), true);
});

test("the adapter's link closes when the attach stream ends, the connection still open", async (t) => {
  const sb = new Sandbox(t);
  const events: unknown[] = [];
  await bareServer(t, sb.home, (socket, frame) => {
    if (frame["op"] !== "adapter.attach") return;
    const id = frame["id"];
    socket.write(`${JSON.stringify({ id, ok: true, result: {} })}\n`);
    const instances = { event: "instances", stream: id, instances: [], scan: [{}] };
    socket.write(`${JSON.stringify(instances)}\n`);
    const end = { event: "end", stream: id, reason: "test" };
    setTimeout(() => socket.write(`${JSON.stringify(end)}\n`), 50);
  });
  const link = await connectAdapter(hello(), { home: sb.home });
  await link.attach(async (e) => {
    events.push(e);
  });
  assert.equal(await settles(link.closed, 2000), true);
  assert.deepEqual(events, [{ event: "instances", instances: [], scan: [{}] }]);
});

// ---- the hook settings file ----

function tempHome(t: { after: (fn: () => void) => void }): string {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "bw-")));
  t.after(() => removeTree(home));
  return home;
}

test("the settings file is written into the data directory, ours, mode 0600, one link", async (t) => {
  const home = tempHome(t);
  const path = launchSettingsPath(home, "L1");
  await settingsWriter(home)(path, "{}\n");
  const st = statSync(path);
  assert.equal(readFileSync(path, "utf8"), "{}\n");
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal(st.uid, process.geteuid?.());
  assert.equal(st.nlink, 1);
  assert.deepEqual(readdirSync(home), ["launch-L1.json"], "no temporary file left");
});

test("the settings file: same content is left alone; new content replaces it atomically", async (t) => {
  const home = tempHome(t);
  const path = launchSettingsPath(home, "L1");
  const write = settingsWriter(home);
  await write(path, "a\n");
  const ino = statSync(path).ino;
  await write(path, "a\n");
  assert.equal(statSync(path).ino, ino, "unchanged content: not rewritten");
  await write(path, "b\n");
  assert.equal(readFileSync(path, "utf8"), "b\n");
  assert.notEqual(statSync(path).ino, ino, "replaced by rename, not rewritten in place");
  assert.deepEqual(readdirSync(home), ["launch-L1.json"]);
});

test("the settings file: a symbolic link or a second hard link there is replaced, its target untouched", async (t) => {
  const home = tempHome(t);
  const outside = tempHome(t);
  const path = launchSettingsPath(home, "L1");
  const target = join(outside, "target");
  writeFileSync(target, "keep\n");
  symlinkSync(target, path);
  await settingsWriter(home)(path, "{}\n");
  assert.equal(readFileSync(target, "utf8"), "keep\n");
  assert.equal(statSync(path).nlink, 1);
  assert.equal(readFileSync(path, "utf8"), "{}\n");

  const other = join(outside, "other");
  writeFileSync(other, "keep\n");
  removeTree(path);
  linkSync(other, path);
  await settingsWriter(home)(path, "{}\n");
  assert.equal(readFileSync(other, "utf8"), "keep\n");
  assert.equal(statSync(path).nlink, 1);
});

test("the settings file is refused outside the data directory, and in an unsafe one", async (t) => {
  const home = tempHome(t);
  await assert.rejects(settingsWriter(home)(join(home, "sub", "x.json"), "{}"), UnsafeFileError);
  const open = tempHome(t);
  const { chmodSync } = await import("node:fs");
  chmodSync(open, 0o755);
  await assert.rejects(settingsWriter(open)(launchSettingsPath(open, "L1"), "{}"));
  assert.deepEqual(readdirSync(open), []);
});

test("a FIFO at the settings path neither blocks the event loop nor survives the write (needs O_NONBLOCK in openOwnFile)", async (t) => {
  const home = tempHome(t);
  const path = launchSettingsPath(home, "L1");
  execFileSync("mkfifo", [path]);
  // In a child: a blocking open would freeze the whole process, test runner included.
  const wire = fileURLToPath(new URL("../src/adapters/claude-code/wire.ts", import.meta.url));
  const script = [
    `import { settingsWriter } from ${JSON.stringify(wire)};`,
    `try { await settingsWriter(${JSON.stringify(home)})(${JSON.stringify(path)}, "{}"); console.log("written"); }`,
    `catch (e) { console.log("refused: " + e.message); }`,
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => {
    out += String(d);
  });
  const exited = await settles(new Promise((r) => child.on("close", r)), 3000);
  if (!exited) child.kill("SIGKILL");
  assert.ok(exited, "the write blocked on the FIFO");
  // Either outcome leaves no FIFO behind: replaced by a regular file of ours, or refused.
  assert.match(out, /^(written|refused)/);
  if (out.startsWith("written")) assert.equal(statSync(path).isFile(), true);
});

test("leftover temporary settings files are swept: only sessions' names, only regular files", async (t) => {
  const home = tempHome(t);
  writeFileSync(join(home, ".launch-L1.json.4242.0123456789ab.tmp"), "x");
  writeFileSync(join(home, ".launch-L2.json.4242.0123456789ab.tmp"), "x");
  writeFileSync(join(home, ".launch-L1.json.notes.tmp"), "x");
  writeFileSync(join(home, ".config.json.4242.0123456789ab.tmp"), "x");
  writeFileSync(join(home, "launch-L3.json"), "{}");
  mkdirSync(join(home, ".launch-L4.json.4243.0123456789ac.tmp"));
  assert.equal(sweepSettingsTemps(home), 2);
  assert.deepEqual(readdirSync(home).sort(), [
    ".config.json.4242.0123456789ab.tmp",
    ".launch-L1.json.notes.tmp",
    ".launch-L4.json.4243.0123456789ac.tmp",
    "launch-L3.json",
  ]);
});

test("the shared hook settings file of earlier versions is removed: ours only", (t) => {
  const home = tempHome(t);
  const outside = tempHome(t);
  assert.equal(removeSharedHooksFile(home), false, "not there");
  writeFileSync(join(home, "claude-code-hooks.json"), "{}");
  assert.equal(removeSharedHooksFile(home), true);
  assert.deepEqual(readdirSync(home), []);
  writeFileSync(join(outside, "target"), "keep");
  symlinkSync(join(outside, "target"), join(home, "claude-code-hooks.json"));
  assert.equal(removeSharedHooksFile(home), false, "a link is left alone");
  assert.equal(readFileSync(join(outside, "target"), "utf8"), "keep");
});

test("`claude --version` gives up after its own short timeout", async (t) => {
  const dir = tempHome(t);
  const slow = join(dir, "slow-claude");
  const pidFile = join(dir, "slow-claude.pid");
  // Node directly (NODE_ONLY_PATH has no sleep, so `exec sleep` exited 127 at once).
  writeFileSync(
    slow,
    `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n");
setTimeout(() => {}, 60_000);
`,
    { mode: 0o755 },
  );
  const realSetTimeout = globalThis.setTimeout;
  const host = execHost({ exe: slow, versionTimeoutMs: 100 });
  let childPid: number | null = null;
  t.after(() => {
    if (childPid === null) return;
    try {
      process.kill(childPid, "SIGKILL");
    } catch {}
  });
  // Hold setTimeout so only advancing the timeout timer can stop the child.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = host.version({ PATH: NODE_ONLY_PATH });
    const rejected = assert.rejects(pending, /timed out after 100 ms/);
    while (childPid === null) {
      try {
        const raw = readFileSync(pidFile, "utf8");
        if (raw.endsWith("\n")) childPid = Number(raw.trim());
      } catch {}
      if (childPid === null) await new Promise((r) => realSetTimeout(r, 10));
    }
    t.mock.timers.tick(100);
    await rejected;
  } finally {
    t.mock.timers.reset();
  }
});

// ---- entry points ----

function run(
  script: string,
  env: NodeJS.ProcessEnv,
  input?: string,
  /** Node.js's own options. */
  options: readonly string[] = [],
): {
  done: Promise<{ code: number | null; stdout: string; stderr: string }>;
  kill: () => void;
  /** Stderr so far. */
  stderr: () => string;
  /** How far it is: what is known of it, for the message when it does not end. */
  sofar: () => string;
} {
  const args = [...options, script, "hook", "claude-code", "UserPromptSubmit"];
  const child = spawn(process.execPath, args, { env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += String(d);
  });
  child.stderr.on("data", (d) => {
    stderr += String(d);
  });
  if (input !== undefined) child.stdin.end(input);
  else child.stdin.end();
  let state = "still running";
  child.on("exit", (code, signal) => {
    // Another process may have its output still.
    state = `ended (${code ?? signal}), its output still open`;
  });
  return {
    done: new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr }))),
    kill: () => child.kill("SIGTERM"),
    stderr: () => stderr,
    sofar: () => `pid ${child.pid} ${state}, wrote ${JSON.stringify({ stdout, stderr })}`,
  };
}

/**
 * Waits for one step of a test, 12 s at most, and fails with its name: a test that is only cut off
 * at its own limit does not say which it was (#1013).
 */
async function step<T>(
  name: string,
  done: Promise<T>,
  { limitMs = 12_000, late = () => "" }: { limitMs?: number; late?: () => string } = {},
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`"${name}" did not end in ${limitMs} ms. ${late()}`)),
      limitMs,
    );
  });
  try {
    return await Promise.race([done, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** The end of the local process's log: whether it says it started, and when. */
function logOf(home: string): string {
  try {
    return `Its log ends:\n${readFileSync(join(home, "local.log"), "utf8").slice(-1500)}`;
  } catch {
    return "It has no log.";
  }
}

/** One run of the hook, as a step. */
function hookStep(name: string, env: NodeJS.ProcessEnv, input: string, limitMs?: number) {
  const p = run(HOOK_MAIN, env, input);
  const late = () => {
    const text = p.sofar();
    p.kill();
    return text;
  };
  return step(name, p.done, { late, ...(limitMs === undefined ? {} : { limitMs }) });
}

test("the adapter's entry point starts, attaches and scans, and stops on SIGTERM", async (t) => {
  const sb = new Sandbox(t);
  await sb.hello();
  const p = run(ADAPTER_MAIN, { [HOME_ENV]: sb.home, HOME: sb.home, PATH: NODE_ONLY_PATH });
  t.after(() => p.kill());
  // It connects, attaches and scans; with no claude on PATH the scan cannot list sessions and
  // says so (only an attached adapter scans); no local process is started anew. Wait for that
  // log line rather than a fixed time: SIGTERM before the entry point installed its handler
  // would kill it outright (as on a loaded CI runner).
  await until(() => /session list|scan skipped/.test(p.stderr()), 15000);
  const pid = sb.localPid();
  p.kill();
  const r = await p.done;
  assert.equal(r.code, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /unknown request "adapter\.attach"/);
  assert.equal(sb.localPid(), pid);
});

test("the adapter's entry point refuses an unsafe data directory", async (t) => {
  const sb = new Sandbox(t);
  const r = await run(ADAPTER_MAIN, {
    [HOME_ENV]: join(sb.home, "missing"),
    PATH: NODE_ONLY_PATH,
  }).done;
  assert.equal(r.code, 1);
  assert.match(r.stderr, /refusing to start/);
});

test("the hook's entry point is silent and exits 0, with or without a local process", async (t) => {
  const sb = new Sandbox(t);
  const input = JSON.stringify({ session_id: SESSION, permission_mode: "auto", prompt: "hi" });
  const env = { [HOME_ENV]: sb.home, PATH: NODE_ONLY_PATH, CLAUDE_CODE_SESSION_ID: SESSION };
  const none = await hookStep("no local process", env, input);
  assert.deepEqual(none, { code: 0, stdout: "", stderr: "" });
  assert.equal(sb.localPidOrNull(), null, "the hook did not start a local process");
  // Longer than the command line waits for it (client.ts START_WAIT).
  const start = { limitMs: 22_000, late: () => logOf(sb.home) };
  await step("the local process starts", sb.hello(), start);
  const session = { ...env, BATOLIN: "1", BATOLIN_CREDENTIAL: "c" };
  const refused = await hookStep("a session's, refused", session, input);
  assert.deepEqual(refused, { code: 0, stdout: "", stderr: "" });
  const operator = await hookStep("the operator's", env, input);
  assert.deepEqual(operator, { code: 0, stdout: "", stderr: "" });
  // No input at all: still silent.
  const empty = await hookStep("no input", env, "");
  assert.equal(empty.code, 0);
  assert.equal(empty.stdout, "");
});

// Fails if a step that does not end is not told by its name, or not how far it was.
test("a step that does not end says which it was", async (t) => {
  const dir = tempHome(t);
  await assert.rejects(
    step("never", new Promise(() => {}), { limitMs: 20, late: () => "so far: nothing" }),
    /"never" did not end in 20 ms\. so far: nothing/,
  );
  // It is not there yet when the limit is over.
  const env = { [HOME_ENV]: dir, PATH: NODE_ONLY_PATH };
  await assert.rejects(hookStep("a hook", env, "", 1), /"a hook" did not .* pid \d+ still running/);
});

// Fails if the CLI's own handling of a command line it does not understand (exit 2 and a usage
// line for other commands) reaches the hook: the hook must stay silent with exit 0.
test("the hook command is silent with exit 0 whatever its command line", async (t) => {
  const sb = new Sandbox(t);
  const env = { [HOME_ENV]: sb.home, PATH: NODE_ONLY_PATH, CLAUDE_CODE_SESSION_ID: SESSION };
  const input = JSON.stringify({ session_id: SESSION, prompt: "hi" });
  for (const argv of [
    ["hook", "claude-code"],
    ["hook", "claude-code", "UserPromptSubmit", "--bogus"],
    ["hook", "claude-code", "NoSuchEvent", "extra"],
  ]) {
    const child = spawn(process.execPath, [HOOK_MAIN, ...argv], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += String(d);
    });
    child.stderr.on("data", (d) => {
      out += String(d);
    });
    child.stdin.end(input);
    const code = await new Promise<number | null>((r) => child.on("exit", r));
    assert.deepEqual({ code, out }, { code: 0, out: "" }, argv.join(" "));
  }
});

test("the hook's entry point prints the taken batches as context", async (t) => {
  const sb = new Sandbox(t);
  const batch = {
    ids: ["01JDZ3K8Q2V7W5M9T4N6B1C0XA"],
    mode: "passive",
    text: "batolin: 1 message\n",
  };
  await inProcess(t, sb, {
    requests: [
      ["seat.report", () => null],
      ["inbox.take", () => ({ batches: [batch], next: null })],
    ],
  }).start(identity(sb.home));
  const input = JSON.stringify({ session_id: SESSION, permission_mode: "auto", prompt: "hi" });
  const env = { [HOME_ENV]: sb.home, PATH: NODE_ONLY_PATH, CLAUDE_CODE_SESSION_ID: SESSION };
  // The hook gives up in silence when its time is over (HOOK_BUDGET_MS, from its process's start):
  // that start alone, from the sources, can take all of it on a busy computer (#1013). Its clock
  // stands still here, so that only what comes after is limited; and a silent run is made again.
  const still = ["--import", "data:text/javascript,performance.now=()=>0"];
  const runs: string[] = [];
  let r: { code: number | null; stdout: string; stderr: string };
  do {
    const at = Date.now();
    r = await run(HOOK_MAIN, env, input, still).done;
    runs.push(`${Date.now() - at} ms ${JSON.stringify(r)}`);
  } while (r.stdout === "" && runs.length < 4);
  assert.equal(r.code, 0);
  assert.notEqual(r.stdout, "", `silent each time: ${runs.join("; ")}`);
  assert.deepEqual(JSON.parse(r.stdout), {
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: batch.text },
  });
});
