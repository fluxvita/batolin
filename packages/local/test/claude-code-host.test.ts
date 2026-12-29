// Unit tests for the host-facing modules of the Claude Code adapter. The host samples follow the
// probe record (docs/zh-CN/research/claude-code-probes.md); ids and paths are fictional.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { declaration } from "../src/adapters/claude-code/declaration.ts";
import { parseSeatName, reconcile } from "../src/adapters/claude-code/discover.ts";
import { execRaw } from "../src/adapters/claude-code/host.ts";
import {
  checkSocket,
  encodeInboxLine,
  inboxSocketPath,
  writeInbox,
} from "../src/adapters/claude-code/inbox.ts";
import {
  buildLaunchCommand,
  commandEnv,
  findByShortId,
  findStarted,
  HOOK_EVENTS,
  parseBackgroundOutput,
  planStop,
  resumeOutcome,
  sessionSettings,
  shellQuote,
  stillRunning,
} from "../src/adapters/claude-code/launch.ts";
import { parseSessionList, toAdapterSessions } from "../src/adapters/claude-code/sessions.ts";
import type { InstanceRef, LaunchEvent } from "../src/adapters/claude-code/types.ts";
import {
  capabilitiesFor,
  parseHostVersion,
  supportsTurn,
} from "../src/adapters/claude-code/version.ts";
import { launchOfSettingsName, launchSettingsPath } from "../src/launch-settings.ts";

// `claude agents --json` (§5a, §8.3, §9.2): an interactive session, a background session working,
// one waiting for approval, and an unnamed interactive session.
const SESSION_LIST = JSON.stringify([
  {
    pid: 20249,
    cwd: "/home/alice/project",
    kind: "interactive",
    name: "default:orch",
    sessionId: "8d1f0c2a-6b1e-4f6a-9c3d-2a7e5b9f0d11",
    startedAt: 1796180000000,
    status: "busy",
  },
  {
    pid: 88327,
    cwd: "/home/alice/project",
    kind: "background",
    name: "default:dev",
    sessionId: "37e39487-0594-427d-901d-fde89620dd6d",
    startedAt: 1796180100000,
    status: "busy",
    id: "37e39487",
    state: "working",
  },
  {
    pid: 14572,
    cwd: "/home/alice/project",
    kind: "interactive",
    name: "review",
    sessionId: "c0ffee00-1111-4222-8333-944455556666",
    startedAt: 1796180200000,
    status: "waiting",
    waitingFor: "permission prompt",
  },
  {
    pid: 30001,
    cwd: "/home/alice/other",
    kind: "interactive",
    sessionId: "a1b2c3d4-0000-4000-8000-000000000001",
    startedAt: 1796180300000,
    status: "idle",
  },
]);

test("parseHostVersion reads `claude --version`", () => {
  assert.equal(parseHostVersion("2.1.330 (Claude Code)\n"), "2.1.330");
  assert.equal(parseHostVersion("Claude Code"), null);
});

test("turn is offered only on probed versions (4.11)", () => {
  assert.equal(supportsTurn("2.1.330"), true);
  assert.equal(supportsTurn("2.1.326"), false);
  assert.equal(supportsTurn("2.1.331"), false);
  assert.equal(supportsTurn(null), false);
  assert.equal(supportsTurn("2.1.331", ["2.1.331"]), true);
  assert.deepEqual(capabilitiesFor("2.1.330"), {
    push: ["now", "turn"],
    take: ["passive"],
    confirms: false,
  });
  assert.deepEqual(capabilitiesFor("9.9.9").push, ["now"]);
});

test("the hello declaration", () => {
  assert.deepEqual(declaration("2.1.330"), {
    host: "claude-code",
    host_process: {
      exe: ["claude", "claude.exe"],
      exe_paths: ["claude/versions/*"],
      exclude_args: ["daemon run", "bg-pty-host"],
      resident_args: ["daemon run"],
    },
    session_env: ["CLAUDE_CODE_SESSION_ID"],
    default_capabilities: { push: ["now", "turn"], take: ["passive"], confirms: false },
    host_tags: ["<cross-session-message", "<system-reminder"],
    account_env: ["CLAUDE_CONFIG_DIR"],
    session_only_env: [
      "CLAUDECODE",
      "CLAUDE_CODE_CHILD_SESSION",
      "CLAUDE_CODE_SESSION_ATTENDED",
      "CLAUDE_CODE_SESSION_ID",
      "CLAUDE_PID",
      "CLAUDE_CODE_MESSAGING_SOCKET",
      "CLAUDE_CODE_MESSAGING_TOKEN",
      "CLAUDE_JOB_DIR",
      "CLAUDE_CODE_CHILD_NOTES_DIR",
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_CODE_EXECPATH",
      "CLAUDE_EFFORT",
      "AI_AGENT",
    ],
    permission_modes: ["acceptEdits", "auto", "bypassPermissions", "manual", "dontAsk", "plan"],
    skip_permission_modes: ["bypassPermissions"],
    asks: { never: ["bypassPermissions"], host_decides: ["auto"] },
    read_only_permission_modes: ["plan"],
    session_permission_modes: ["plan", "manual"],
    open_command: ["claude", "attach", "{host_id}"],
    attach_command: ["claude", "attach", "{host_id}"],
    transcript: true,
  });
  // Each tag is an opening: it starts with "<", has a name and no closing ">".
  for (const tag of declaration(null).host_tags) assert.match(tag, /^<[a-z][a-z0-9_-]*$/);
  // A fresh copy each time, so a caller cannot change the declared list.
  const first = declaration(null);
  first.host_tags.push("<x");
  assert.equal(declaration(null).host_tags.length, 2);
  assert.deepEqual(declaration(null).default_capabilities.push, ["now"]);
});

/**
 * What is wrong with an open_command template by 4.14's rules, or null: null itself, or a
 * non-empty array of strings whose first is not empty, with one placeholder (`{session_id}` or
 * `{host_id}`) exactly once in all of them together (it may sit inside an element).
 */
function openCommandProblem(template: unknown): string | null {
  if (template === null) return null;
  if (!Array.isArray(template) || template.length === 0) return "not a non-empty array";
  if (!template.every((a) => typeof a === "string")) return "not all strings";
  if (template[0] === "") return "the first element is empty";
  const joined = template.join("\u0000");
  const count = ["{session_id}", "{host_id}"].reduce((n, p) => n + joined.split(p).length - 1, 0);
  return count === 1 ? null : `the placeholders appear ${count} times`;
}

// Fails if the template check itself accepts a template 4.14 rules out.
test("the open_command check rejects what 4.14 rules out", () => {
  assert.equal(openCommandProblem(["claude", "attach", "{session_id}"]), null);
  assert.equal(openCommandProblem(["tool", "--id={session_id}"]), null, "inside an element");
  assert.equal(openCommandProblem(["claude", "attach", "{host_id}"]), null, "host_id");
  assert.notEqual(openCommandProblem(["a", "{session_id}", "{host_id}"]), null, "both");
  assert.notEqual(openCommandProblem([]), null);
  assert.notEqual(openCommandProblem(["", "{session_id}"]), null);
  assert.notEqual(openCommandProblem(["claude"]), null, "no {session_id}");
  assert.notEqual(openCommandProblem(["a", "{session_id}", "{session_id}"]), null, "twice");
  assert.notEqual(openCommandProblem("claude attach {session_id}"), null, "not an array");
});

// Fails if the declaration leaves out a field 4.14 lists for hello.adapter (the ten required:
// the local process refuses a hello missing one; and attach_command, optional, which this host
// has; transcript, optional, which this adapter reads), or carries one it does not list.
test("the hello declaration has the ten required fields 4.14 lists, and four optional ones", () => {
  assert.deepEqual(Object.keys(declaration("2.1.330")).sort(), [
    "account_env",
    "asks",
    "attach_command",
    "default_capabilities",
    "host",
    "host_process",
    "host_tags",
    "open_command",
    "permission_modes",
    "read_only_permission_modes",
    "session_env",
    "session_only_env",
    "session_permission_modes",
    "skip_permission_modes",
    "transcript",
  ]);
  // Every mode that skips confirmation is one of the modes the host knows.
  const d = declaration(null);
  for (const m of d.skip_permission_modes) assert.ok(d.permission_modes.includes(m), m);
  for (const m of d.read_only_permission_modes ?? []) assert.ok(d.permission_modes.includes(m), m);
  assert.equal(openCommandProblem(d.open_command), null);
});

test("parseSessionList and adapter.sessions carry the host's raw values", () => {
  const sessions = parseSessionList(SESSION_LIST);
  assert.equal(sessions.length, 4);
  // What a session waiting on a person waits for (4.11 waiting_for); null for the others.
  assert.deepEqual(
    sessions.map((x) => x.waitingFor),
    [null, null, "permission prompt", null],
  );
  assert.deepEqual(toAdapterSessions(sessions), [
    {
      session_id: "8d1f0c2a-6b1e-4f6a-9c3d-2a7e5b9f0d11",
      pid: 20249,
      name: "default:orch",
      status: "busy",
      state: null,
      cwd: "/home/alice/project",
    },
    {
      session_id: "37e39487-0594-427d-901d-fde89620dd6d",
      pid: 88327,
      name: "default:dev",
      status: "busy",
      state: "working",
      cwd: "/home/alice/project",
      // A background session: the short id the host lists for it (4.14 `host_id`).
      host_id: "37e39487",
    },
    {
      session_id: "c0ffee00-1111-4222-8333-944455556666",
      pid: 14572,
      name: "review",
      status: "waiting",
      state: null,
      cwd: "/home/alice/project",
    },
    {
      session_id: "a1b2c3d4-0000-4000-8000-000000000001",
      pid: 30001,
      name: null,
      status: "idle",
      state: null,
      cwd: "/home/alice/other",
    },
  ]);
  assert.equal(sessions[1]?.shortId, "37e39487");
  assert.equal(sessions[0]?.shortId, null);
  // No short id (an interactive session): no host_id field at all, not one set to null.
  assert.equal(Object.hasOwn(toAdapterSessions(sessions)[0] ?? {}, "host_id"), false);
});

test("parseSessionList skips unaddressable entries and rejects a non-array", () => {
  const list = JSON.stringify([
    { pid: 1, status: "idle" },
    { sessionId: "x", pid: "2" },
    { sessionId: "y", pid: 0 },
    null,
    { sessionId: "z", pid: 3, status: 7 },
  ]);
  assert.deepEqual(
    parseSessionList(list).map((s) => [s.sessionId, s.status]),
    [["z", null]],
  );
  assert.throws(() => parseSessionList("{}"), /not a JSON array/);
  assert.throws(() => parseSessionList("not json"));
});

// A session batolin started, as the host listed it twice in a walkthrough: one entry with only
// `state`, the other with only `status` (session id, pid and cwd made up).
const TWICE_LISTED = [
  {
    sessionId: "5e55a0b1-2c3d-4e5f-8a9b-0c1d2e3f4a5b",
    pid: 41001,
    cwd: "/home/alice/projects/app",
    id: "5e55a0b1",
    name: "default:m1t-tester",
    kind: "background",
    status: null,
    state: "done",
    waitingFor: null,
  },
  {
    sessionId: "5e55a0b1-2c3d-4e5f-8a9b-0c1d2e3f4a5b",
    pid: 41001,
    cwd: "/home/alice/projects/app",
    id: "5e55a0b1",
    name: "default:m1t-tester",
    kind: "background",
    status: "idle",
    state: null,
    waitingFor: null,
  },
];

test("parseSessionList merges a session listed twice into one with both halves", () => {
  for (const list of [TWICE_LISTED, [...TWICE_LISTED].reverse()]) {
    const sessions = parseSessionList(JSON.stringify(list));
    assert.equal(sessions.length, 1);
    assert.deepEqual(toAdapterSessions(sessions), [
      {
        session_id: "5e55a0b1-2c3d-4e5f-8a9b-0c1d2e3f4a5b",
        pid: 41001,
        name: "default:m1t-tester",
        status: "idle",
        state: "done",
        host_id: "5e55a0b1",
        cwd: "/home/alice/projects/app",
      },
    ]);
    assert.equal(sessions[0]?.kind, "background");
    assert.equal(sessions[0]?.waitingFor, null);
  }
});

test("parseSessionList: on a conflict the first entry wins; another pid stays apart", () => {
  const id = "5e55a0b1-2c3d-4e5f-8a9b-0c1d2e3f4a5b";
  const conflict = JSON.stringify([
    { sessionId: id, pid: 41001, status: "busy", state: null },
    { sessionId: id, pid: 41001, status: "idle", state: "working" },
  ]);
  assert.deepEqual(
    parseSessionList(conflict).map((s) => [s.status, s.state]),
    [["busy", "working"]],
  );
  // The same session id under two pids: two processes, neither filled from the other.
  const twoPids = JSON.stringify([
    { sessionId: id, pid: 41001, status: null, state: "done" },
    { sessionId: id, pid: 41002, status: "idle", state: null },
  ]);
  assert.deepEqual(
    parseSessionList(twoPids).map((s) => [s.pid, s.status, s.state]),
    [
      [41001, null, "done"],
      [41002, "idle", null],
    ],
  );
});

test("parseSessionList joins an entry without a pid only to a single pid of its id", () => {
  const id = "5e55a0b1-2c3d-4e5f-8a9b-0c1d2e3f4a5b";
  // Listed before the entry with the pid: joined all the same.
  const joined = JSON.stringify([
    { sessionId: id, status: "idle", state: null },
    { sessionId: id, pid: 41001, status: null, state: "done" },
  ]);
  assert.deepEqual(
    parseSessionList(joined).map((s) => [s.pid, s.status, s.state]),
    [[41001, "idle", "done"]],
  );
  // Two pids for the id: which one it belongs to is unknown, so it is skipped.
  const ambiguous = JSON.stringify([
    { sessionId: id, pid: 41001, status: null, state: "done" },
    { sessionId: id, pid: 41002, status: null, state: "done" },
    { sessionId: id, status: "idle" },
  ]);
  assert.deepEqual(
    parseSessionList(ambiguous).map((s) => s.status),
    [null, null],
  );
});

test("encodeInboxLine: now has no priority, turn has later, no sender address", () => {
  const now = encodeInboxLine("now", "hello\nworld", true);
  assert.ok(now.ok);
  assert.ok(now.line.endsWith("\n"));
  assert.equal(now.line.indexOf("\n"), now.line.length - 1);
  assert.deepEqual(JSON.parse(now.line), {
    type: "user",
    message: { role: "user", content: "hello\nworld" },
  });

  const turn = encodeInboxLine("turn", "t", true);
  assert.ok(turn.ok);
  assert.deepEqual(JSON.parse(turn.line), {
    type: "user",
    message: { role: "user", content: "t" },
    priority: "later",
  });
  for (const line of [now.line, turn.line]) {
    assert.equal("from" in JSON.parse(line), false);
    assert.equal(line.includes("cross-session-message"), false);
  }
});

test("encodeInboxLine refuses turn on unprobed versions and the modes a socket cannot do", () => {
  const turn = encodeInboxLine("turn", "t", false);
  assert.equal(turn.ok, false);
  assert.equal(!turn.ok && turn.reason, "turn_unsupported");
  for (const mode of ["passive", "hold"] as const) {
    const r = encodeInboxLine(mode, "t", true);
    assert.equal(!r.ok && r.reason, "mode_not_pushable");
  }
});

function sandbox(): { dir: string; done: () => void } {
  // Short path: a unix socket path is limited to about 104 bytes on macOS.
  const base = mkdtempSync("/tmp/bta-");
  const dir = join(base, "s");
  mkdirSync(dir, { mode: 0o700 });
  return { dir, done: () => rmSync(base, { recursive: true, force: true }) };
}

/** Leaves a socket file with no listener: a child listens on it and is killed with SIGKILL. */
function staleSocket(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      "-e",
      `require("node:net").createServer().listen(${JSON.stringify(path)}, () => process.stdout.write("r"))`,
    ]);
    child.on("error", reject);
    child.stdout.once("data", () => {
      child.on("exit", () => resolve());
      child.kill("SIGKILL");
    });
  });
}

function listen(path: string): Promise<{ server: Server; received: Promise<string> }> {
  return new Promise((resolve) => {
    let deliver: (s: string) => void = () => {};
    const received = new Promise<string>((r) => {
      deliver = r;
    });
    const server = createServer((conn) => {
      let data = "";
      conn.on("data", (chunk) => {
        data += chunk.toString("utf8");
      });
      conn.on("end", () => deliver(data));
    });
    server.listen(path, () => resolve({ server, received }));
  });
}

test("writeInbox writes exactly one line and reports success", async () => {
  const { dir, done } = sandbox();
  try {
    const { server, received } = await listen(inboxSocketPath(4242, dir));
    const result = await writeInbox({
      pid: 4242,
      mode: "turn",
      text: "batch",
      turnSupported: true,
      socketDir: dir,
    });
    assert.deepEqual(result, { status: "written" });
    const line = await received;
    assert.deepEqual(JSON.parse(line), {
      type: "user",
      message: { role: "user", content: "batch" },
      priority: "later",
    });
    server.close();
  } finally {
    done();
  }
});

test("writeInbox reports definite failures", async () => {
  const { dir, done } = sandbox();
  try {
    const missing = await writeInbox({
      pid: 1,
      mode: "now",
      text: "x",
      turnSupported: true,
      socketDir: dir,
    });
    assert.deepEqual(missing, {
      status: "failed",
      reason: "no_socket",
      detail: (missing as { detail: string }).detail,
    });

    const unprobed = await writeInbox({
      pid: 1,
      mode: "turn",
      text: "x",
      turnSupported: false,
      socketDir: dir,
    });
    assert.deepEqual(unprobed, {
      status: "failed",
      reason: "turn_unsupported",
      detail: (unprobed as { detail: string }).detail,
    });

    // A socket file nobody listens on: what a killed session leaves behind (§8.3).
    const stale = inboxSocketPath(5151, dir);
    await staleSocket(stale);
    const refused = await writeInbox({
      pid: 5151,
      mode: "now",
      text: "x",
      turnSupported: true,
      socketDir: dir,
    });
    assert.deepEqual(refused, {
      status: "failed",
      reason: "refused",
      detail: (refused as { detail: string }).detail,
    });
  } finally {
    done();
  }
});

test("writeInbox reports uncertain, not failed, once writing has started", async () => {
  const { dir, done } = sandbox();
  try {
    // The host reads part of the line and closes the connection: the bytes may have reached it.
    const path = inboxSocketPath(6161, dir);
    const server = createServer((conn) => {
      conn.once("data", () => conn.destroy());
    });
    await new Promise<void>((r) => server.listen(path, () => r()));
    const result = await writeInbox({
      pid: 6161,
      mode: "now",
      text: "x".repeat(8 * 1024 * 1024),
      turnSupported: true,
      socketDir: dir,
    });
    server.close();
    assert.equal(result.status, "uncertain");
  } finally {
    done();
  }
});

test("checkSocket returns a failure, not an exception, when the directory is missing", () => {
  const r = checkSocket("/nonexistent-batolin/1.sock", "/nonexistent-batolin", 0);
  assert.equal(r?.reason, "no_socket");
});

test("checkSocket refuses another owner and a directory others can enter", async () => {
  const { dir, done } = sandbox();
  try {
    const uid = process.getuid?.() ?? 0;
    const { server } = await listen(inboxSocketPath(7, dir));
    assert.equal(checkSocket(inboxSocketPath(7, dir), dir, uid), null);
    const other = checkSocket(inboxSocketPath(7, dir), dir, uid + 1);
    assert.equal(other?.reason, "socket_untrusted");
    server.close();

    const open = join(dir, "..", "open");
    mkdirSync(open, { mode: 0o755 });
    const { server: s2 } = await listen(inboxSocketPath(8, open));
    const r = checkSocket(inboxSocketPath(8, open), open, uid);
    assert.equal(r?.reason, "socket_untrusted");
    s2.close();
  } finally {
    done();
  }
});

const LAUNCH: LaunchEvent = {
  launch: "L1",
  line: "default",
  seat: "dev",
  start: {
    argv: ["claude", "--model", "haiku"],
    cwd: "/home/alice/project",
    permission_mode: "auto",
    prompt: "You are the dev seat.",
    env: {
      HOME: "/home/alice",
      PATH: "/usr/bin",
      LC_ALL: "C.UTF-8",
      CLAUDE_CONFIG_DIR: "/home/alice/.claude-work",
      EXAMPLE_PROXY: "http://proxy.example:8080",
      BATOLIN: "1",
      BATOLIN_CREDENTIAL: "cred-1",
    },
  },
  resume: null,
  first_launch: "L1",
};

/** What the host command itself runs with: base and account variables only (4.11, §12.3). */
const COMMAND_ENV = {
  HOME: "/home/alice",
  PATH: "/usr/bin",
  LC_ALL: "C.UTF-8",
  CLAUDE_CONFIG_DIR: "/home/alice/.claude-work",
};

test("buildLaunchCommand: first start", () => {
  const cmd = buildLaunchCommand(LAUNCH, "/home/alice/.batolin/launch-L1.json");
  assert.deepEqual(cmd, {
    exe: "claude",
    args: [
      "--model",
      "haiku",
      "--bg",
      "--name",
      "default:dev",
      "--settings",
      "/home/alice/.batolin/launch-L1.json",
      "--permission-mode",
      "auto",
      "--",
      "You are the dev seat.",
    ],
    cwd: "/home/alice/project",
    // The credential and the seat's variables go in the settings file, not the command: a
    // command that starts the resident process would pass them on to every later session.
    env: COMMAND_ENV,
  });
});

test("buildLaunchCommand: no permission mode, no prompt, a prompt that looks like an option", () => {
  const plain = buildLaunchCommand(
    { ...LAUNCH, start: { ...LAUNCH.start, argv: ["claude"], permission_mode: null, prompt: "" } },
    "/s.json",
  );
  assert.deepEqual(plain.args, ["--bg", "--name", "default:dev", "--settings", "/s.json"]);
  const dashed = buildLaunchCommand(
    { ...LAUNCH, start: { ...LAUNCH.start, prompt: "--help" } },
    "/s.json",
  );
  assert.deepEqual(dashed.args.slice(-2), ["--", "--help"]);
  assert.throws(() =>
    buildLaunchCommand({ ...LAUNCH, start: { ...LAUNCH.start, argv: [] } }, "/s.json"),
  );
});

test("buildLaunchCommand: resume passes no option but --bg (§8.4)", () => {
  const cmd = buildLaunchCommand(
    { ...LAUNCH, resume: "37e39487-0594-427d-901d-fde89620dd6d" },
    "/s.json",
  );
  assert.deepEqual(cmd.args, [
    "--bg",
    "--resume",
    "37e39487-0594-427d-901d-fde89620dd6d",
    "--",
    "You are the dev seat.",
  ]);
  assert.equal(cmd.exe, "claude");
  assert.deepEqual(cmd.env, COMMAND_ENV);
});

const TWIN_ID = {
  pid: 9,
  kind: "background",
  sessionId: "37e39487-ffff-4fff-8fff-ffffffffffff",
  id: "37e39487",
  status: "idle",
};

function withExtra(...extra: unknown[]) {
  return parseSessionList(JSON.stringify([...(JSON.parse(SESSION_LIST) as unknown[]), ...extra]));
}

test("planStop takes the short id from the list and refuses anything ambiguous", () => {
  const sessions = parseSessionList(SESSION_LIST);
  const dev = { session_id: "37e39487-0594-427d-901d-fde89620dd6d", pid: 88327 };
  const plan = planStop(sessions, dev, "claude", { HOME: "/h" }, "/");
  assert.ok(plan.ok);
  assert.deepEqual(plan.command.args, ["stop", "37e39487"]);
  assert.deepEqual(plan.command.env, { HOME: "/h" });

  // Not in the list, or the session runs again under another pid: that run already exited.
  const gone = planStop(sessions, { session_id: "gone", pid: 1 }, "claude", {}, "/");
  assert.equal(!gone.ok && gone.reason, "exited");
  const rerun = planStop(sessions, { ...dev, pid: 1 }, "claude", {}, "/");
  assert.equal(!rerun.ok && rerun.reason, "exited");

  // The host cannot stop an interactive session.
  const orch = { session_id: "8d1f0c2a-6b1e-4f6a-9c3d-2a7e5b9f0d11", pid: 20249 };
  const inter = planStop(sessions, orch, "claude", {}, "/");
  assert.equal(!inter.ok && inter.reason, "not_background");

  // Another session with the same short id, the same session-id prefix, or the short id in its
  // name: refuse rather than risk stopping it.
  for (const twin of [
    TWIN_ID,
    {
      pid: 9,
      kind: "interactive",
      sessionId: "37e39487-eeee-4eee-8eee-eeeeeeeeeeee",
      status: "idle",
    },
    { pid: 9, kind: "interactive", name: "notes-37e39487", sessionId: "dddd", status: "idle" },
  ]) {
    const r = planStop(withExtra(twin), dev, "claude", {}, "/");
    assert.equal(!r.ok && r.reason, "ambiguous", JSON.stringify(twin));
  }
});

// Fails if a background session listed without its `id` cannot be stopped by the short id
// `claude --bg` printed for it, or if a printed id that is not its session id's start is used.
test("planStop uses the printed short id while the list shows none", () => {
  const qa = { session_id: "5b0d77aa-0000-4000-8000-000000000000", pid: 7 };
  const sessions = withExtra({ pid: 7, kind: "background", sessionId: qa.session_id });
  const plan = planStop(sessions, qa, "claude", {}, "/", "5b0d77aa");
  assert.ok(plan.ok);
  assert.deepEqual(plan.command.args, ["stop", "5b0d77aa"]);
  for (const printed of [null, "37e39487"]) {
    const r = planStop(sessions, qa, "claude", {}, "/", printed);
    assert.equal(!r.ok && r.reason, "no_short_id", String(printed));
  }
  // The list's own id wins over a printed one.
  const dev = { session_id: "37e39487-0594-427d-901d-fde89620dd6d", pid: 88327 };
  const listed = planStop(parseSessionList(SESSION_LIST), dev, "claude", {}, "/", "37e39");
  assert.ok(listed.ok && listed.command.args[1] === "37e39487");
});

test("parseBackgroundOutput and findStarted (§5a)", () => {
  const out =
    "backgrounded · 37e39487 · default:dev\n  claude agents             list sessions\n" +
    "  claude stop 37e39487      stop this session\nStarting background service…\n";
  assert.equal(parseBackgroundOutput(out), "37e39487");
  assert.equal(parseBackgroundOutput("Workspace not trusted."), null);
  const sessions = parseSessionList(SESSION_LIST);
  assert.deepEqual(findStarted(sessions, "37e39487"), {
    session_id: "37e39487-0594-427d-901d-fde89620dd6d",
    pid: 88327,
    by: "id",
  });
  // An interactive session with a matching prefix is not something batolin started.
  assert.equal(findStarted(sessions, "8d1f0c2a"), null);
});

test("findByShortId requires exactly one session", () => {
  const sessions = parseSessionList(SESSION_LIST);
  assert.equal(findByShortId(sessions, "37e39487").found, true);
  assert.deepEqual(findByShortId(sessions, "5b0d77aa"), { found: false, reason: "not_listed" });
  const twin = withExtra(TWIN_ID);
  assert.deepEqual(findByShortId(twin, "37e39487"), { found: false, reason: "ambiguous" });
  assert.equal(findStarted(twin, "37e39487"), null);
});

// Fails if a background entry listed without its `id` is not found by its session id, which
// starts with the short id, or if two entries the short id could name are not refused.
test("findByShortId also takes the entry whose session id starts with the short id", () => {
  const qa = "5b0d77aa-0000-4000-8000-000000000000";
  const noId = withExtra({ pid: 7, kind: "background", name: "default:qa", sessionId: qa });
  const r = findByShortId(noId, "5b0d77aa");
  assert.ok(r.found && r.by === "prefix" && r.session.pid === 7);
  assert.deepEqual(findStarted(noId, "5b0d77aa"), { session_id: qa, pid: 7, by: "prefix" });
  assert.equal(resumeOutcome(noId, qa, "5b0d77aa"), "same");
  const byId = findByShortId(parseSessionList(SESSION_LIST), "37e39487");
  assert.ok(byId.found && byId.by === "id");
  // One entry has the id, another only the prefix: either could be the one.
  const prefixTwin = withExtra({
    pid: 9,
    kind: "background",
    sessionId: "37e39487-eeee-4eee-8eee-eeeeeeeeeeee",
  });
  assert.deepEqual(findByShortId(prefixTwin, "37e39487"), { found: false, reason: "ambiguous" });
  assert.equal(findStarted(prefixTwin, "37e39487"), null);
});

// Fails if a failing command is not given back with its exit code and its output apart, or if a
// command that cannot be started rejects instead of being given back.
test("execRaw gives the exit code, stdout and stderr apart, failure included", async () => {
  const node = process.execPath;
  const run = (args: string[], exe = node) => execRaw({ exe, args, cwd: "/", env: {} }, 10_000);
  assert.deepEqual(await run(["-e", "process.stdout.write('[]');process.stderr.write('w')"]), {
    exit: 0,
    stdout: "[]",
    stderr: "w",
    error: null,
  });
  const bad = await run(["-e", "process.stdout.write('x');process.exit(3)"]);
  assert.equal(bad.exit, 3);
  assert.equal(bad.stdout, "x");
  assert.ok(bad.error);
  const missing = await run([], "/nonexistent/claude");
  assert.equal(missing.exit, null);
  assert.match(missing.error ?? "", /ENOENT/);
});

test("resumeOutcome tells a continued session from a copy, using the list", () => {
  const id = "37e39487-0594-427d-901d-fde89620dd6d";
  const sessions = parseSessionList(SESSION_LIST);
  assert.equal(resumeOutcome(sessions, id, "37e39487"), "same");
  assert.equal(resumeOutcome(sessions, id, "5b0d77aa"), "not_listed");
  assert.equal(resumeOutcome(sessions, id, null), "unknown");
  assert.equal(resumeOutcome(withExtra(TWIN_ID), id, "37e39487"), "ambiguous");
  const copy = {
    pid: 9,
    kind: "background",
    sessionId: "5b0d77aa-0000-4000-8000-000000000000",
    id: "5b0d77aa",
  };
  assert.equal(resumeOutcome(withExtra(copy), id, "5b0d77aa"), "copy");
  assert.equal(stillRunning(sessions, id), true);
  assert.equal(stillRunning(sessions, "gone"), false);
});

test("a session's settings: its path, hooks, environment, and cleared session variables", () => {
  assert.equal(
    launchSettingsPath("/home/alice/.batolin", "Xy-9_abc"),
    "/home/alice/.batolin/launch-Xy-9_abc.json",
  );
  for (const bad of ["", "../x", "a/b", "a.b", "x".repeat(65)]) {
    assert.throws(() => launchSettingsPath("/home/alice/.batolin", bad), bad);
  }
  assert.equal(launchOfSettingsName("launch-Xy-9_abc.json"), "Xy-9_abc");
  for (const other of [
    "claude-code-hooks.json",
    "launch-.json",
    "launch-a.b.json",
    "launch-x.json.tmp",
    "config.json",
  ]) {
    assert.equal(launchOfSettingsName(other), null, other);
  }
  const settings = JSON.parse(
    sessionSettings(
      ["/opt/batolin bin/batolin", "hook", "claude-code"],
      { BATOLIN_CREDENTIAL: "cred-1", CLAUDECODE: "kept-as-given" },
      ["CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION"],
    ),
  );
  assert.deepEqual(Object.keys(settings.hooks), [...HOOK_EVENTS]);
  assert.deepEqual(settings.hooks.Stop, [
    {
      hooks: [
        {
          type: "command",
          command: "'/opt/batolin bin/batolin' hook claude-code Stop",
          timeout: 10,
        },
      ],
    },
  ]);
  // A session variable the resident process may carry is emptied, unless env sets it.
  assert.deepEqual(settings.env, {
    CLAUDECODE: "kept-as-given",
    CLAUDE_CODE_CHILD_SESSION: "",
    BATOLIN_CREDENTIAL: "cred-1",
  });
  assert.throws(() => sessionSettings([]));
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  assert.equal(shellQuote("/usr/bin/batolin"), "/usr/bin/batolin");
});

test("parseSeatName recognizes only <line>:<seat>", () => {
  // 4.3: system is reserved, never a seat's name.
  assert.equal(parseSeatName("default:system"), null);
  assert.deepEqual(parseSeatName("default:dev"), { line: "default", seat: "dev" });
  assert.deepEqual(parseSeatName("ops_2:build-bot"), { line: "ops_2", seat: "build-bot" });
  for (const name of [
    null,
    "dev",
    "develop-adapter",
    ":dev",
    "default:",
    "a:b:c",
    "Default:dev",
    "default:dev seat",
    "default:dév",
    `default:${"x".repeat(65)}`,
  ]) {
    assert.equal(parseSeatName(name), null, String(name));
  }
  assert.deepEqual(parseSeatName(`default:${"x".repeat(64)}`)?.seat.length, 64);
});

test("reconcile: alive, exited and claim candidates", () => {
  const sessions = parseSessionList(SESSION_LIST);
  const dev: InstanceRef = {
    line: "default",
    seat: "dev",
    instance: "1.3",
    session_id: "37e39487-0594-427d-901d-fde89620dd6d",
    pid: 88327,
  };
  const old: InstanceRef = { ...dev, instance: "1.2", pid: 80000 };
  const gone: InstanceRef = { ...dev, seat: "qa", instance: "1.1", session_id: "gone", pid: 1 };
  const r = reconcile([dev, gone], sessions);
  assert.deepEqual(r.alive, [dev]);
  assert.deepEqual(r.exited, [gone]);
  // default:orch is unowned and follows the convention; "review" and the unnamed one do not.
  assert.deepEqual(r.candidates, [
    {
      line: "default",
      seat: "orch",
      session_id: "8d1f0c2a-6b1e-4f6a-9c3d-2a7e5b9f0d11",
      pid: 20249,
    },
  ]);
  // The same session under a new pid (resumed): the old instance exited, the run is a candidate.
  const r2 = reconcile([old], sessions);
  assert.deepEqual(r2.exited, [old]);
  assert.ok(r2.candidates.some((c) => c.pid === 88327 && c.seat === "dev"));
  // Nothing owned yet (the adapter restarted): every conventional name is a candidate.
  assert.equal(reconcile([], sessions).candidates.length, 2);
});

test("commandEnv: the base and account variables only", () => {
  assert.deepEqual(commandEnv(LAUNCH.start.env), COMMAND_ENV);
  assert.deepEqual(commandEnv({ SHELL: "/bin/zsh", LC_CTYPE: "C", CLAUDECODE: "1" }), {
    SHELL: "/bin/zsh",
    LC_CTYPE: "C",
  });
  // An empty account variable means the default: left out, as for the lists and stops.
  assert.deepEqual(commandEnv({ HOME: "/home/alice", CLAUDE_CONFIG_DIR: "" }), {
    HOME: "/home/alice",
  });
});
