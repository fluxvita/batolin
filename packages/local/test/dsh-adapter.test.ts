// The dsh adapter's loop (adapters/dsh/adapter.ts) against an in-memory link and an injected batch
// runner: what it declares, how a launch and a turn batch run, and what it reports. dsh is never
// run, and nothing under ~/.dsh is read (DSH_HOME points at a temporary directory).

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  type AdapterEvent,
  type AdapterLink,
  RequestError,
} from "../src/adapters/claude-code/link.ts";
import type { LaunchEvent } from "../src/adapters/claude-code/types.ts";
import {
  contextOf,
  DEFAULT_START_PROMPT,
  DshAdapter,
  type DshOptions,
  runInfo,
  sessionsOnDisk,
} from "../src/adapters/dsh/adapter.ts";
import type { BatchOptions, BatchResult } from "../src/adapters/dsh/batch.ts";
import { declaration } from "../src/adapters/dsh/declaration.ts";
import { signInReason } from "../src/adapters/dsh/failures.ts";
import { dshProcess } from "../src/adapters/dsh/plugin-channel.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { until } from "./helpers.ts";

const S1 = "session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const S2 = "session-7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";

const ok = (o: Partial<BatchResult> = {}): BatchResult => ({
  read: true,
  failure: null,
  turnEnd: "completed",
  turnError: null,
  timedOut: false,
  exit: 0,
  signal: null,
  error: null,
  ...o,
});

/** Where a plugin's socket goes, in a directory of its own, gone after the test. */
function pluginSocket(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-dshp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "dsh-plugin.sock");
}

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-dshhome-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function rig(
  t: TestContext,
  answer: (op: string, params: Record<string, unknown>) => unknown,
  // `accounts`: when the local process says which they are; at once if not given.
  { accounts, ...over }: Partial<DshOptions> & { accounts?: Promise<void> } = {},
) {
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  let closed: () => void = () => {};
  const link: AdapterLink = {
    request: async (op, params) => {
      sent.push({ op, params });
      return answer(op, params);
    },
    attach: async (onEvent) => {
      await accounts;
      await onEvent({ event: "instances", instances: [], scan: [{}] });
    },
    closed: new Promise((resolve) => {
      closed = resolve;
    }),
    close: () => closed(),
  };
  const dshHome = home(t);
  const batches: BatchOptions[] = [];
  // dropLink(): the local process gone and not back (connects hang from then on).
  let linkUp = true;
  const adapter = new DshAdapter({
    connect: () => (linkUp ? Promise.resolve(link) : new Promise<AdapterLink>(() => {})),
    version: "0.0.0",
    pid: 1,
    log: () => {},
    env: { DSH_HOME: dshHome, HOME: "/nonexistent" },
    scanIntervalMs: 3_600_000,
    newSessionId: () => S1,
    runBatch: async (o) => {
      batches.push(o);
      o.onRead?.();
      return ok();
    },
    ...over,
  });
  const running = adapter.run();
  // Its first list comes with a plugin or in its own time (the interval): asked for here.
  for (let i = 0; i < 50 && !sent.some((s) => s.op === "adapter.sessions"); i++) {
    await new Promise((r) => setTimeout(r, 5));
    await adapter.scanOnce();
  }
  sent.length = 0;
  t.after(async () => {
    adapter.stop();
    await running;
  });
  return {
    adapter,
    sent,
    batches,
    dshHome,
    ops: (op: string) => sent.filter((s) => s.op === op),
    dropLink: () => {
      linkUp = false;
      closed();
    },
  };
}

const launch = (over: Partial<LaunchEvent> = {}): LaunchEvent => ({
  launch: "L1",
  line: "default",
  seat: "review",
  resume: null,
  first_launch: "L1",
  ...over,
  start: {
    argv: ["dsh", "--profile", "batolin"],
    cwd: "/work",
    permission_mode: "workspace-write",
    prompt: "begin",
    env: { PATH: "/usr/bin", BATOLIN_SEAT: "review" },
    options: { provider: "opencode-go", model: "deepseek-v4.1-flash" },
    ...over.start,
  },
});

test("the declaration: per_batch, DSH_HOME, start_options, node running dsh, no open command", () => {
  const d = declaration();
  assert.equal(d.instances, "per_batch");
  assert.deepEqual(d.account_env, ["DSH_HOME"]);
  assert.deepEqual(d.start_options, ["provider", "model", "approvals", "approval_timeout_seconds"]);
  assert.equal(d.default_account, "explicit", "~/.dsh only when taken in (4.14)");
  assert.ok(d.host_process.scripts?.["node"]?.includes("dsh"), "as npm's links are shown");
  assert.deepEqual(d.host_process.exe, ["dsh", "node", "bun", "deno"]);
  assert.equal(d.open_command, null);
  assert.equal("attach_command" in d, false);
  assert.deepEqual(d.session_env, []);
  assert.deepEqual(d.skip_permission_modes, ["danger-full-access"]);
  assert.deepEqual(d.read_only_permission_modes, ["read-only"]);
  assert.deepEqual(d.session_permission_modes, ["read-only"]);
  assert.deepEqual(d.default_capabilities.push, ["turn", "passive"]);
});

// Fails if a seat with no prompt in its declaration, for which an empty text comes, begins with
// nothing: a session that has had no turn is not there to go on with.
test("a launch with no prompt: batolin's own", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  const { start } = launch();
  await r.adapter.onEvent({ event: "launch", ...launch({ start: { ...start, prompt: "" } }) });
  assert.equal(r.batches[0]?.prompt, DEFAULT_START_PROMPT);
});

test("a launch: a new session with start.prompt and the preset, reported started", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  await r.adapter.onEvent({ event: "launch", ...launch() });
  const b = r.batches[0];
  assert.equal(b?.sessionId, S1);
  assert.equal(b?.first, true);
  assert.equal(b?.prompt, "begin");
  assert.equal(b?.permissionMode, "workspace-write");
  assert.deepEqual([b?.exe, b?.extraArgs], ["dsh", ["--profile", "batolin"]]);
  assert.deepEqual([b?.provider, b?.model], ["opencode-go", "deepseek-v4.1-flash"]);
  assert.equal(b?.env["BATOLIN_SEAT"], "review", "the seat's variables reach the process");
  assert.deepEqual(r.ops("adapter.started")[0]?.params, {
    launch: "L1",
    session_id: S1,
    pid: null,
    capabilities: { push: ["turn", "passive"], confirms: false },
  });
  assert.deepEqual(r.adapter.instances(), [
    { line: "default", seat: "review", instance: "1.1", session_id: S1 },
  ]);
});

test("a launch without provider and model, or with an unknown preset, fails bad_start", async (t) => {
  const r = await rig(t, () => ({}));
  const missing = launch();
  missing.start.options = { provider: "opencode-go" };
  await r.adapter.onEvent({ event: "launch", ...missing });
  const odd = launch({ launch: "L2" });
  odd.start.permission_mode = "yolo";
  await r.adapter.onEvent({ event: "launch", ...odd });
  assert.deepEqual(
    r.ops("adapter.failed").map((s) => [s.params["launch"], s.params["code"]]),
    [
      ["L1", "bad_start"],
      ["L2", "bad_start"],
    ],
  );
  assert.equal(r.batches.length, 0);
});

test("a launch dsh did not take fails with the batch's class; a resume goes on", async (t) => {
  const r = await rig(t, () => ({}), {
    runBatch: async () => ok({ read: false, failure: "still_running", error: "already owned" }),
  });
  await r.adapter.onEvent({ event: "launch", ...launch({ resume: S2 }) });
  assert.deepEqual(r.ops("adapter.failed")[0]?.params, {
    launch: "L1",
    reason: "already owned",
    code: "still_running",
  });
  await r.adapter.onEvent({ event: "launch", ...launch({ launch: "L3", resume: "../x" }) });
  assert.equal(r.ops("adapter.failed")[1]?.params["code"], "bad_resume");
});

test("a turn batch resumes the session with the batch's text; other modes are refused", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  await r.adapter.onEvent({ event: "launch", ...launch() });
  const ref = { line: "default", seat: "review", instance: "1.1", session_id: S1, pid: 0 };
  await r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "batch 1" });
  for (let i = 0; i < 100 && r.batches.length < 2; i++) await new Promise((x) => setTimeout(x, 2));
  const b = r.batches[1];
  assert.deepEqual(
    [b?.sessionId, b?.first, b?.prompt, b?.permissionMode],
    [S1, false, "batch 1", null],
  );
  await r.adapter.onEvent({ event: "deliver", ...ref, mode: "now", ids: ["m2"], text: "x" });
  assert.deepEqual(r.ops("inbox.ack").at(-1)?.params, {
    line: "default",
    seat: "review",
    instance: "1.1",
    ids: ["m2"],
    stage: "failed",
    reason: "mode_not_supported",
  });
});

test("a session someone has open waits and is tried again; a batch at a time per session", async (t) => {
  let release: () => void = () => {};
  let calls = 0;
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
    runBatch: async (o) => {
      calls += 1;
      if (calls === 1) {
        o.onRead?.();
        return ok();
      }
      if (calls === 2) return ok({ read: false, failure: "still_running" });
      await new Promise<void>((res) => {
        release = res;
      });
      o.onRead?.();
      return ok();
    },
  });
  await r.adapter.onEvent({ event: "launch", ...launch() });
  const ref = { line: "default", seat: "review", instance: "1.1", session_id: S1, pid: 0 };
  await r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "a" });
  for (let i = 0; i < 100 && calls < 2; i++) await new Promise((x) => setTimeout(x, 2));
  await new Promise((x) => setTimeout(x, 10));
  assert.equal(r.ops("inbox.ack").length, 0, "not acked failed: kept for later");
  await r.adapter.scanOnce();
  for (let i = 0; i < 100 && calls < 3; i++) await new Promise((x) => setTimeout(x, 2));
  assert.equal(calls, 3, "tried again at the scan");
  await r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m2"], text: "b" });
  await new Promise((x) => setTimeout(x, 20));
  assert.equal(calls, 3, "the second waits for the running batch");
  release();
  for (let i = 0; i < 100 && calls < 4; i++) await new Promise((x) => setTimeout(x, 2));
  assert.equal(calls, 4);
});

// Fails if a batch that waited for an instance is started after the adapter came back and the
// instance is no longer there (4.8: ended meanwhile, what it was handed unconfirmed), or one of
// an instance still there is not.
test("back after a gap: what waited for an instance that ended is not sent", async (t) => {
  for (const ended of [true, false]) {
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => {
      release = res;
    });
    let markFirstDone: () => void = () => {};
    const firstDone = new Promise<void>((res) => {
      markFirstDone = res;
    });
    const prompts: string[] = [];
    const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
      runBatch: async (o) => {
        prompts.push(o.prompt);
        o.onRead?.();
        if (o.prompt === "running") {
          await gate;
          markFirstDone();
        }
        return ok();
      },
    });
    await r.adapter.onEvent({ event: "launch", ...launch() });
    const ref = { line: "default", seat: "review", instance: "1.1", session_id: S1, pid: 0 };
    void r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["1"], text: "running" });
    void r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["2"], text: "waiting" });
    const instances = ended ? [] : [{ ...ref, launch: launch() }];
    await r.adapter.onEvent({ event: "instances", instances });
    release();
    await firstDone;
    await r.adapter.scanOnce();
    if (ended) await new Promise((x) => setTimeout(x, 30));
    else await until(() => prompts.length === 3);
    assert.deepEqual(prompts, ["begin", "running", ...(ended ? [] : ["waiting"])]);
  }
});

// Fails if the data directory of an account taken out is still read or listed because an
// instance of batolin's there has yet to end (4.8).
test("an account taken out while an instance ends: read and listed no more", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  mkdirSync(join(r.dshHome, "sessions", "-w-", S1), { recursive: true });
  await r.adapter.onEvent({ event: "launch", ...launch() });
  await r.adapter.scanOnce();
  assert.deepEqual(r.ops("adapter.sessions").at(-1)?.params["listed"], [{}]);
  await r.adapter.onEvent({ event: "scan", scan: [] });
  await r.adapter.scanOnce();
  assert.deepEqual(r.ops("adapter.sessions").at(-1)?.params, { sessions: [], listed: [] });
});

// Fails if a full list is sent as soon as the instances came, before a dsh that was open all along
// has connected again: its sessions would count as closed, and those waiting lose their place.
test("after the first instances: no list until its time, or a plugin's", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  let lists = 0;
  let markAttached: () => void = () => {};
  const attached = new Promise<void>((r) => {
    markAttached = r;
  });
  const closed = Promise.withResolvers<void>();
  const adapter = new DshAdapter({
    connect: async () => ({
      request: async (op) => {
        if (op === "adapter.sessions") lists += 1;
        return null;
      },
      attach: async (onEvent) => {
        await onEvent({ event: "instances", instances: [], scan: [{}] });
        markAttached();
      },
      closed: closed.promise,
      close: () => closed.resolve(),
    }),
    version: "0.0.0",
    pid: 1,
    log: () => {},
    env: { DSH_HOME: home(t), HOME: "/nonexistent" },
    scanIntervalMs: 200,
  });
  const running = adapter.run();
  t.after(async () => {
    adapter.stop();
    await running;
  });
  await attached;
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(lists, 0);
  t.mock.timers.tick(199);
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(lists, 0, "not before its time");
  t.mock.timers.tick(1);
  await until(() => lists > 0);
  assert.equal(lists > 0, true);
});

// Fails if the adapter lists before the local process has said which accounts to read: that list
// names no environment, and doctor says of a dsh that is well that it cannot be listed, after
// each update (#547).
test("nothing is listed before the first instances came; then every account", async (t) => {
  let say: () => void = () => {};
  const accounts = new Promise<void>((resolve) => {
    say = resolve;
  });
  const lists: unknown[] = [];
  const closed = Promise.withResolvers<void>();
  const adapter = new DshAdapter({
    connect: async () => ({
      request: async (op, params) => {
        if (op === "adapter.sessions") lists.push(params["listed"]);
        return null;
      },
      // As the real link: answered first, the events after.
      attach: async (onEvent) => {
        void accounts.then(() => onEvent({ event: "instances", instances: [], scan: [{}] }));
      },
      closed: closed.promise,
      close: () => closed.resolve(),
    }),
    version: "0.0.0",
    pid: 1,
    log: () => {},
    env: { DSH_HOME: home(t), HOME: "/nonexistent" },
    scanIntervalMs: 5,
  });
  const running = adapter.run();
  t.after(async () => {
    adapter.stop();
    await running;
  });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(lists, []);
  say();
  for (let i = 0; i < 200 && lists.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(lists[0], [{}]);
});

test("the scan lists sessions still on disk, and a working then idle state", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  mkdirSync(join(r.dshHome, "sessions"));
  await r.adapter.onEvent({ event: "launch", ...launch() });
  await r.adapter.scanOnce();
  const listed = r.ops("adapter.sessions").at(-1)?.params;
  assert.deepEqual(listed, { sessions: [], listed: [{}] }, "not on disk: not listed");
  mkdirSync(join(r.dshHome, "sessions", "-work-", S1), { recursive: true });
  await r.adapter.scanOnce();
  assert.deepEqual(r.ops("adapter.sessions").at(-1)?.params, {
    sessions: [
      {
        ...{ session_id: S1, pid: null, name: null, status: null, state: null, host_env: {} },
        cwd: "/work",
      },
    ],
    listed: [{}],
  });
  const states = r
    .ops("seat.report")
    .map((s) => (s.params["observed"] as { host_state: string }).host_state);
  assert.equal(states.at(-1), "idle");
  // Told with each report, not at its start alone: one an older batolin started takes the passive
  // messages too once this adapter runs (#566).
  assert.deepEqual(r.ops("seat.report").at(-1)?.params["capabilities"], {
    push: ["turn", "passive"],
    confirms: false,
  });
});

test("stop ends the running batch and reports the instance exited", async (t) => {
  let aborted = false;
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
    runBatch: (o) =>
      new Promise((res) => {
        o.onRead?.();
        o.signal?.addEventListener("abort", () => {
          aborted = true;
          res(ok({ signal: "SIGTERM" }));
        });
      }),
  });
  void r.adapter.onEvent({ event: "launch", ...launch() });
  for (let i = 0; i < 100 && r.ops("adapter.started").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  await r.adapter.onEvent({
    event: "stop",
    line: "default",
    seat: "review",
    instance: "1.1",
    session_id: S1,
    pid: 0,
  } as AdapterEvent);
  assert.equal(aborted, true);
  assert.equal(r.ops("adapter.exited").length, 1);
});

test("runInfo needs the model route; the preset is one of dsh's", () => {
  const base = launch().start;
  assert.equal(typeof runInfo(base), "object");
  assert.equal(runInfo({ ...base, argv: [] }), "start.argv is empty");
  assert.match(String(runInfo({ ...base, options: {} })), /provider and model/);
  assert.equal(typeof runInfo({ ...base, permission_mode: null }), "object");
});

test("runInfo: approvals is ask or absent; its timeout a whole number of seconds", () => {
  const base = launch().start;
  const with_ = (options: Record<string, string>) =>
    runInfo({ ...base, options: { provider: "p", model: "m", ...options } });
  const off = with_({});
  assert.equal(typeof off === "object" && off.approvalTimeoutMs, null);
  const ask = with_({ approvals: "ask" });
  assert.equal(typeof ask === "object" && ask.approvalTimeoutMs, 600_000);
  const short = with_({ approvals: "ask", approval_timeout_seconds: "30" });
  assert.equal(typeof short === "object" && short.approvalTimeoutMs, 30_000);
  assert.match(String(with_({ approvals: "yes" })), /approvals is ask or absent/);
  assert.match(String(with_({ approvals: "ask", approval_timeout_seconds: "0" })), /whole number/);
  assert.match(
    String(with_({ approvals: "ask", approval_timeout_seconds: "1e3" })),
    /whole number/,
  );
});

test("an approval that waits makes the seat waiting, with what it waits for", async (t) => {
  let answer: () => void = () => {};
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
    runBatch: (o) =>
      new Promise((res) => {
        o.onRead?.();
        o.onApproval?.({ tool: "write", toolUseId: "c1" });
        answer = () => {
          o.onApproval?.(null);
          res(ok());
        };
      }),
  });
  const l = launch();
  l.start.options = { provider: "p", model: "m", approvals: "ask" };
  void r.adapter.onEvent({ event: "launch", ...l });
  for (let i = 0; i < 100 && r.ops("adapter.started").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  await until(() => r.ops("seat.report").some((s) => s.params["waiting_for"] !== undefined));
  const waiting = r.ops("seat.report").find((s) => s.params["waiting_for"] !== undefined);
  assert.deepEqual(waiting?.params["observed"], { host_status: "waiting" });
  assert.equal(waiting?.params["waiting_for"], "approval of write");
  const beforeAnswer = r.ops("seat.report").length;
  answer();
  await until(
    () =>
      r.ops("seat.report").length > beforeAnswer &&
      r.ops("seat.report").at(-1)?.params["waiting_for"] === undefined,
  );
  const last = r.ops("seat.report").at(-1)?.params;
  assert.equal(last?.["waiting_for"], undefined);
});

test("transcript.open follows a held session's zstd record; others end gone", async (t) => {
  const { writeFileSync } = await import("node:fs");
  const { zstdCompressSync } = await import("node:zlib");
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
    transcriptPollMs: 5,
    findRecord: async (_home, id) => (id === S1 ? join(r0, "rec.zstd") : null),
  });
  const r0 = r.dshHome;
  const line = JSON.stringify({
    type: "user/message",
    time: "2026-12-19T10:00:00.000Z",
    data: { source: { kind: "user" }, content: [{ type: "text", text: "hello" }] },
  });
  writeFileSync(join(r0, "rec.zstd"), zstdCompressSync(Buffer.from(`${line}\n`)));
  await r.adapter.onEvent({ event: "launch", ...launch() });
  await r.adapter.onEvent({
    event: "transcript.open",
    tid: "x",
    instance: "9.9",
    session_id: S1,
    tail: 5,
  });
  await r.adapter.onEvent({
    event: "transcript.open",
    tid: "t",
    instance: "1.1",
    session_id: S1,
    tail: 5,
  });
  assert.deepEqual(
    r.ops("adapter.transcript").map((s) => s.params),
    [
      { tid: "x", entries: [], end: { reason: "gone" } },
      {
        tid: "t",
        entries: [{ at: "2026-12-19T10:00:00.000Z", kind: "user", text: "hello" }],
        synced: true,
      },
    ],
  );
  await r.adapter.onEvent({ event: "transcript.close", tid: "t" });
  // Line breaks for a stream that asks (#1096).
  const more = line.replace("hello", "# hello\\n\\n- a");
  writeFileSync(join(r0, "rec.zstd"), zstdCompressSync(Buffer.from(`${more}\n`)));
  const again = { event: "transcript.open", instance: "1.1", session_id: S1, tail: 1 } as const;
  await r.adapter.onEvent({ ...again, tid: "t2", line_breaks: true });
  await r.adapter.onEvent({ ...again, tid: "t3" });
  assert.deepEqual(
    r
      .ops("adapter.transcript")
      .slice(2)
      .map((s) => (s.params["entries"] as { text: string }[])[0]?.text),
    ["# hello\n\n- a", "# hello  - a"],
  );
  assert.equal(declaration().transcript, true);
});

// --- sessions a person opened, through the plugin (4.11 "dsh") -----------------------------------

async function pluginRig(
  t: TestContext,
  answer: (op: string, params: Record<string, unknown>) => unknown,
  over: Partial<DshOptions> = {},
) {
  const { connect } = await import("node:net");
  const sock = pluginSocket(t);
  const r = await rig(t, answer, { pluginSocket: sock, ...over });
  const socket = connect(sock);
  await new Promise<void>((res) => socket.once("connect", () => res()));
  t.after(() => socket.destroy());
  const got: Record<string, unknown>[] = [];
  let buf = "";
  let deliverAnswer: (m: Record<string, unknown>) => object = (m) => ({
    type: "delivered",
    delivery_id: m["delivery_id"],
    ok: true,
  });
  socket.setEncoding("utf8");
  socket.on("data", (d: string) => {
    buf += d;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const m = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
      buf = buf.slice(nl + 1);
      got.push(m);
      if (m["type"] === "deliver") socket.write(`${JSON.stringify(deliverAnswer(m))}\n`);
    }
  });
  const send = (m: object) => socket.write(`${JSON.stringify(m)}\n`);
  send({ type: "hello", version: "0.0.0", dsh_home: r.dshHome, profile: "web", pid: 7 });
  for (let i = 0; i < 200 && got.length === 0; i++) await new Promise((x) => setTimeout(x, 2));
  return {
    ...r,
    sock,
    got,
    send,
    drop: () => socket.destroy(),
    setAnswer: (f: typeof deliverAnswer) => {
      deliverAnswer = f;
    },
  };
}

test("a plugin session titled <line>:<seat> is listed and claimed, now and turn, confirmed", async (t) => {
  const logs: string[] = [];
  const claimed = (op: string) => (op === "adapter.claim" ? { instance: "2.1" } : {});
  const p = await pluginRig(t, claimed, { log: (l) => logs.push(l) });
  assert.equal(p.got[0]?.["ok"], true, "hello taken: the default account");
  p.send({
    type: "sessions",
    sessions: [
      { session_id: S2, title: "default:review", status: "idle", cwd: "/w" },
      { session_id: S1, title: "Fix the login page", status: "idle" },
    ],
  });
  for (let i = 0; i < 200 && p.ops("adapter.claim").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  const listed = p.ops("adapter.sessions").at(-1)?.params["sessions"] as {
    session_id: string;
    name: string;
  }[];
  assert.deepEqual(
    listed.map((s) => [s.session_id, s.name]),
    [
      [S2, "default:review"],
      [S1, null],
    ],
    "other titles stay here",
  );
  // But for the person who lists their sessions (4.14): asked for, and in no log here.
  await p.adapter.onEvent({ event: "session_titles", request_id: "q1" });
  assert.deepEqual(p.ops("adapter.titles").at(-1)?.params, {
    request_id: "q1",
    titles: [
      { session_id: S2, title: "default:review" },
      { session_id: S1, title: "Fix the login page" },
    ],
  });
  assert.ok(!logs.some((l) => l.includes("Fix the login page")));
  // The directory as its plugin has it; none said, none told.
  assert.deepEqual(
    listed.map((s) => ("cwd" in s ? s.cwd : "none")),
    ["/w", "none"],
  );
  assert.deepEqual(p.ops("adapter.claim")[0]?.params, {
    line: "default",
    seat: "review",
    session_id: S2,
    pid: null,
    host_env: {},
    capabilities: { push: ["now", "turn", "passive"], confirms: true },
  });
  const ref = { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0 };
  // What a person is shown is passed on as it came (4.14).
  const shown = { sender: "orch", session: "default:orch", text: "hello, person" };
  await p.adapter.onEvent({
    event: "deliver",
    ...ref,
    mode: "now",
    ids: ["m1"],
    text: "hello",
    shown,
  });
  const d = p.got.find((m) => m["type"] === "deliver");
  assert.deepEqual([d?.["session_id"], d?.["mode"], d?.["text"]], [S2, "now", "hello"]);
  assert.deepEqual(d?.["shown"], shown);
  assert.deepEqual(p.ops("inbox.ack").at(-1)?.params, {
    line: "default",
    seat: "review",
    instance: "2.1",
    ids: ["m1"],
    stage: "confirmed",
  });
  p.setAnswer((m) => ({
    type: "delivered",
    delivery_id: m["delivery_id"],
    ok: false,
    error: "flush failed",
  }));
  await p.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m2"], text: "x" });
  assert.deepEqual(p.ops("inbox.ack").at(-1)?.params["stage"], "failed");
  assert.deepEqual(p.ops("inbox.ack").at(-1)?.params["reason"], "flush failed");
});

test("a plugin session's state follows the plugin: running, and waiting on an approval", async (t) => {
  const p = await pluginRig(t, (op) => (op === "adapter.claim" ? { instance: "2.1" } : {}));
  p.send({
    type: "sessions",
    sessions: [{ session_id: S2, title: "default:review", status: "running" }],
  });
  for (let i = 0; i < 200 && p.ops("adapter.claim").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  await p.adapter.scanOnce();
  // The state's reports, not the signals' (sent in reports of their own).
  const last = () =>
    p
      .ops("seat.report")
      .filter((s) => "host_status" in (s.params["observed"] as object))
      .at(-1)?.params;
  assert.deepEqual(last()?.["observed"], { host_status: "busy", host_state: "working" });
  p.send({ type: "approval/asked", session_id: S2, tool: "write", call_id: "c1" });
  for (let i = 0; i < 200 && last()?.["waiting_for"] === undefined; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  assert.deepEqual(last()?.["observed"], { host_status: "waiting" });
  assert.equal(last()?.["waiting_for"], "approval of write");
  p.send({ type: "approval/decided", session_id: S2, tool: "write", call_id: "c1" });
  p.send({
    type: "sessions",
    sessions: [{ session_id: S2, title: "default:review", status: "idle" }],
  });
  for (
    let i = 0;
    i < 200 && (last()?.["observed"] as { host_status?: string })?.host_status !== "idle";
    i++
  ) {
    await new Promise((x) => setTimeout(x, 2));
  }
  assert.deepEqual(last()?.["observed"], { host_status: "idle", host_state: "idle" });
});

/** A plugin connecting again to `sock`, its first list sent: the batches it is given, by text. */
async function again(
  t: TestContext,
  p: { sock: string; dshHome: string },
  sessions: { session_id: string; title: string }[],
): Promise<{ texts: string[]; sent: Promise<void>; drop: () => void }> {
  const { connect } = await import("node:net");
  const texts: string[] = [];
  let markSent: () => void = () => {};
  const sent = new Promise<void>((res) => {
    markSent = res;
  });
  const socket = connect(p.sock);
  t.after(() => socket.destroy());
  socket.setEncoding("utf8");
  let buf = "";
  socket.on("data", (d: string) => {
    buf += d;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      const m = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
      buf = buf.slice(nl + 1);
      if (m["type"] === "hello") {
        socket.write(`${JSON.stringify({ type: "sessions", sessions })}\n`, () => markSent());
      } else if (m["type"] === "deliver") {
        texts.push(m["text"] as string);
        const id = m["delivery_id"];
        socket.write(`${JSON.stringify({ type: "delivered", delivery_id: id, ok: true })}\n`);
      }
    }
  });
  await new Promise<void>((res) => socket.once("connect", () => res()));
  const hello = { type: "hello", version: "0.0.0", dsh_home: p.dshHome, profile: "web", pid: 8 };
  socket.write(`${JSON.stringify(hello)}\n`);
  return { texts, sent, drop: () => socket.destroy() };
}

const eventually = async (pred: () => boolean) => {
  for (let i = 0; i < 1000 && !pred(); i++) await new Promise((x) => setTimeout(x, 2));
};

// Fails if what is only away for now is taken for a person's session being gone, and its seat let
// go: DSH_HOME not there (its disk not mounted), or there and empty, no sessions directory, or a
// workspace linked to a place not there. Also if the session itself is dropped from the list.
test("a disk that is away: the account not read, the session still listed", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "bl-dshaway-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const other = join(base, "home");
  const real = join(base, "real");
  const make = () => {
    mkdirSync(join(real, S2), { recursive: true });
    mkdirSync(join(other, "sessions"), { recursive: true });
    symlinkSync(real, join(other, "sessions", "-w-"));
  };
  make();
  const r = await rig(t, () => ({}));
  const host_env = { DSH_HOME: other };
  const ref = { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0 };
  await r.adapter.onEvent({
    event: "instances",
    instances: [{ ...ref, host_env }],
    scan: [host_env],
  });
  const list = async () => {
    await r.adapter.scanOnce();
    const p = r.ops("adapter.sessions").at(-1)?.params as {
      sessions: { session_id: string }[];
      listed: unknown[];
    };
    return { sessions: p.sessions.map((s) => s.session_id), listed: p.listed };
  };
  assert.deepEqual(await list(), { sessions: [S2], listed: [host_env] }, "seen on disk");
  const away: [string, () => void][] = [
    ["no DSH_HOME", () => rmSync(other, { recursive: true })],
    ["an empty DSH_HOME", () => mkdirSync(other)],
    [
      "a workspace's target not there",
      () => {
        make();
        rmSync(real, { recursive: true });
      },
    ],
  ];
  for (const [why, change] of away) {
    change();
    assert.deepEqual(await list(), { sessions: [S2], listed: [] }, why);
  }
  // The workspace itself removed: read in full, and the session is gone.
  rmSync(join(other, "sessions", "-w-"));
  assert.deepEqual(await list(), { sessions: [], listed: [host_env] });
});

// Fails if a session a person has just opened, not on disk yet, is taken for gone when its plugin
// goes; or a session of another account is looked for under the default DSH_HOME, not its
// plugin's, once the plugin is away.
test("the plugin gone: one not written yet stays; one is looked for under its plugin's home", async (t) => {
  const other = mkdtempSync(join(tmpdir(), "bl-dshother-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const p = await pluginRig(t, (op) => (op === "adapter.claim" ? { instance: "2.1" } : {}));
  mkdirSync(join(p.dshHome, "sessions"));
  mkdirSync(join(other, "sessions", "-w-"), { recursive: true });
  const host_env = { DSH_HOME: other };
  await p.adapter.onEvent({ event: "scan", scan: [{}, host_env] });
  const S = { session_id: S2, title: "default:review" };
  const plugin = await again(t, { sock: p.sock, dshHome: other }, [S]);
  await eventually(() => p.ops("adapter.claim").length > 0);
  await p.adapter.scanOnce();
  plugin.drop();
  await new Promise((x) => setTimeout(x, 20));
  const last = async () => {
    await p.adapter.scanOnce();
    // Whether its plugin is still there is not what is looked at here.
    const { host_plugins: _plugins, ...params } = p.ops("adapter.sessions").at(-1)?.params ?? {};
    return params;
  };
  const row = { session_id: S2, pid: null, name: null, status: null, state: null, host_env };
  assert.deepEqual(await last(), { sessions: [row], listed: [{}, host_env] }, "not written yet");
  mkdirSync(join(other, "sessions", "-w-", S2));
  assert.deepEqual(await last(), { sessions: [row], listed: [{}, host_env] }, "on disk there");
  rmSync(join(other, "sessions", "-w-", S2), { recursive: true });
  assert.deepEqual(await last(), { sessions: [], listed: [{}, host_env] }, "seen, then deleted");
});

/** What an instance's reports say can be sent to it, in order, each change once. */
const pushes = (p: { ops: (op: string) => { params: Record<string, unknown> }[] }) =>
  p
    .ops("seat.report")
    .flatMap((r) => (r.params["capabilities"] as { push: string[] } | undefined)?.push.join() ?? [])
    .filter((x, i, all) => x !== all[i - 1]);

// Fails if an instance whose dsh is closed is not reported to take no push (the local process
// would push to it), or not reported again once its plugin has the session. dsh-e2e has the rest.
test("the plugin away: no push; back: now and turn again", async (t) => {
  const p = await pluginRig(t, (op) => (op === "adapter.claim" ? { instance: "2.1" } : {}));
  const S = { session_id: S2, title: "default:review" };
  p.send({ type: "sessions", sessions: [S] });
  await eventually(() => pushes(p).length === 1);
  p.drop();
  await until(async () => {
    await p.adapter.scanOnce();
    return pushes(p).length === 2;
  });
  assert.deepEqual(pushes(p), ["now,turn,passive", ""]);
  await again(t, p, [S]);
  await eventually(() => pushes(p).length === 3);
  assert.deepEqual(pushes(p), ["now,turn,passive", "", "now,turn,passive"]);
});

// Fails if a session without batolin's tool is claimed by its title, or not listed as one that
// cannot answer; if one that is a seat is still pushed to once it lost the tool, or not again once
// it has it; or if one whose tool is not known (null, an older plugin) is taken for one without.
test("a session without batolin's tool: not claimed, not pushed to, listed so", async (t) => {
  const p = await pluginRig(t, (op) => (op === "adapter.claim" ? { instance: "2.1" } : {}));
  const S = { session_id: S2, title: "default:review" };
  const say = (tool: unknown) => p.send({ type: "sessions", sessions: [{ ...S, tool }] });
  const last = () =>
    (p.ops("adapter.sessions").at(-1)?.params["sessions"] as Record<string, unknown>[])?.[0];
  const listed = async (is: string | undefined) => {
    await eventually(() => last() !== undefined && last()?.["reply_blocked"] === is);
    assert.deepEqual([last()?.["session_id"], last()?.["reply_blocked"]], [S2, is]);
  };
  say(false);
  await listed("no_tool");
  await p.adapter.scanOnce();
  assert.equal(p.ops("adapter.claim").length, 0);
  say(null);
  await listed(undefined);
  await eventually(() => p.ops("adapter.claim").length === 1);
  await eventually(() => pushes(p).join("|") === "now,turn,passive");
  say(false);
  await listed("no_tool");
  await eventually(() => pushes(p).length === 2);
  say(true);
  await eventually(() => pushes(p).length === 3);
  assert.deepEqual(pushes(p), ["now,turn,passive", "", "now,turn,passive"]);
});

// Fails if a batch for a session whose plugin is away is answered failed before the local process
// is told nothing can be sent (it would push it again at once, until given up); or if a new
// instance (a rename) is not told what can be sent to it.
test("a batch with the plugin away: no push reported first, then failed", async (t) => {
  const p = await pluginRig(t, () => ({}));
  p.drop();
  const ref = { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0 };
  const instances = [{ ...ref, host_env: {} }];
  await p.adapter.onEvent({ event: "instances", instances, scan: [{}] });
  await p.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "one" });
  const ops = p.sent.map((s) => s.op).filter((op) => op === "seat.report" || op === "inbox.ack");
  assert.deepEqual(ops, ["seat.report", "inbox.ack"]);
  assert.deepEqual(pushes(p), [""]);
  assert.deepEqual(
    ["stage", "reason", "can_retry"].map((k) => p.ops("inbox.ack")[0]?.params[k]),
    ["failed", "no_plugin", true],
  );
  await p.adapter.onEvent({ event: "assigned", ...ref, seat: "fe", instance: "3.1" });
  await p.adapter.scanOnce();
  const last = p.ops("seat.report").at(-1)?.params;
  assert.deepEqual(
    [last?.["instance"], last?.["capabilities"]],
    ["3.1", { push: [], confirms: true }],
  );
});

// Fails if a batch the plugin was given and never answered is acked as anything but unconfirmed
// (4.14: failed is for one that certainly did not enter the session, and is sent again).
test("a batch the plugin never answers: unconfirmed", async (t) => {
  const p = await pluginRig(t, () => ({}), { pluginAnswerMs: 30 });
  const ref = { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0 };
  const instances = [{ ...ref, host_env: {} }];
  await p.adapter.onEvent({ event: "instances", instances, scan: [{}] });
  p.send({ type: "sessions", sessions: [{ session_id: S2, title: "default:review" }] });
  await eventually(() => pushes(p).at(-1) === "now,turn,passive");
  p.setAnswer(() => ({ type: "nothing" }));
  await p.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "one" });
  assert.equal(p.got.filter((m) => m["type"] === "deliver").length, 1);
  assert.deepEqual(p.ops("inbox.ack")[0]?.params, {
    line: "default",
    seat: "review",
    instance: "2.1",
    ids: ["m1"],
    stage: "unconfirmed",
    reason: "no_answer",
  });
});

// Fails if a batch goes to a session its plugin has, before the local process has judged the
// session's title in a list (it may be another seat's by now): it must go back to the queue.
test("the plugin back, its list not answered yet: nothing is sent", async (t) => {
  let gate: Promise<void> | null = null;
  const p = await pluginRig(t, (op) =>
    op === "adapter.sessions" && gate !== null ? gate.then(() => ({})) : {},
  );
  p.drop();
  const ref = { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0 };
  const instances = [{ ...ref, host_env: {} }];
  await p.adapter.onEvent({ event: "instances", instances, scan: [{}] });
  await p.adapter.scanOnce();
  let open: () => void = () => {};
  gate = new Promise((res) => {
    open = res;
  });
  const { texts } = await again(t, p, [{ session_id: S2, title: "default:review" }]);
  // The list with it is out, and waits for its answer.
  await eventually(() =>
    JSON.stringify(p.ops("adapter.sessions").at(-1)?.params).includes("default:review"),
  );
  await p.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "one" });
  assert.deepEqual(texts, []);
  assert.equal(p.ops("inbox.ack")[0]?.params["stage"], "failed");
  assert.deepEqual(pushes(p), [""]);
  gate = null;
  open();
});

// Fails if a session is reported to take pushes at the end of a scan that began before its plugin
// was back: the local process has not judged its title yet (it may be another seat's by now).
test("the plugin back in the middle of a scan: pushes only after the next", async (t) => {
  let gate: Promise<void> | null = null;
  const p = await pluginRig(t, (op) =>
    op === "adapter.sessions" && gate !== null ? gate.then(() => ({})) : {},
  );
  p.drop();
  const ref = { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0 };
  const instances = [{ ...ref, host_env: {} }];
  await p.adapter.onEvent({ event: "instances", instances, scan: [{}] });
  await p.adapter.scanOnce();
  let open: () => void = () => {};
  gate = new Promise((res) => {
    open = res;
  });
  const before = p.ops("adapter.sessions").length;
  const scan = p.adapter.scanOnce();
  await eventually(() => p.ops("adapter.sessions").length > before);
  const reconnected = await again(t, p, [{ session_id: S2, title: "default:review" }]);
  await reconnected.sent;
  // Wait until the adapter has stored the reconnected plugin's sessions list while the scan is
  // still held (so onSessions joins `scan`), with no fixed sleep.
  const channel = (
    p.adapter as unknown as {
      channel: { sessions(): Map<string, { sessionId: string }> } | null;
    }
  ).channel;
  await until(() => [...(channel?.sessions().values() ?? [])].some((s) => s.sessionId === S2));
  gate = null;
  open();
  await scan;
  assert.deepEqual(pushes(p), [""], "not judged yet");
  await p.adapter.scanOnce();
  assert.deepEqual(pushes(p), ["", "now,turn,passive"]);
});

test("a plugin of a DSH_HOME not taken in is disconnected, unanswered", async (t) => {
  const { connect } = await import("node:net");
  const sock = pluginSocket(t);
  await rig(t, () => ({}), { pluginSocket: sock });
  const socket = connect(sock);
  t.after(() => socket.destroy());
  let got = "";
  const closed = new Promise<void>((res) => socket.once("close", () => res()));
  socket.setEncoding("utf8");
  socket.on("data", (d: string) => {
    got += d;
  });
  await new Promise<void>((res) => socket.once("connect", () => res()));
  socket.write(
    `${JSON.stringify({ type: "hello", version: "0.0.0", dsh_home: "/elsewhere", profile: "web", pid: 1 })}\n`,
  );
  await closed;
  assert.equal(got, "");
});

// Fails if a batolin-started session under another DSH_HOME is looked for under the adapter's
// own default (a data directory that may not be an account), reported with the default's
// environment, or that default is listed as read (4.11 "dsh": ~/.dsh only when taken in).
test("a session under another DSH_HOME is looked for there only, with that environment", async (t) => {
  const other = mkdtempSync(join(tmpdir(), "bl-dshother-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  mkdirSync(join(other, "sessions", "-w-", S1), { recursive: true });
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  await r.adapter.onEvent({ event: "scan", scan: [{ DSH_HOME: other }] });
  const l = launch();
  l.start.env = { ...l.start.env, DSH_HOME: other };
  await r.adapter.onEvent({ event: "launch", ...l });
  await r.adapter.scanOnce();
  assert.deepEqual(r.ops("adapter.sessions").at(-1)?.params, {
    sessions: [
      {
        session_id: S1,
        pid: null,
        name: null,
        status: null,
        state: null,
        host_env: { DSH_HOME: other },
        cwd: "/work",
      },
    ],
    listed: [{ DSH_HOME: other }],
  });
});

// Fails if an account taken in with no session of batolin's is left out of `listed` (doctor then
// says its sessions cannot be listed), or one whose workspaces cannot all be read is in it (the
// local process would end the instances not seen).
test("every account taken in is listed as read; one read in part is not", async (t) => {
  const other = mkdtempSync(join(tmpdir(), "bl-dshother-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const r = await rig(t, () => ({}));
  await r.adapter.onEvent({ event: "scan", scan: [{}, { DSH_HOME: other }] });
  await r.adapter.scanOnce();
  assert.deepEqual(r.ops("adapter.sessions").at(-1)?.params, {
    sessions: [],
    listed: [{}, { DSH_HOME: other }],
  });
  const w = join(other, "sessions", "-w-");
  mkdirSync(w, { recursive: true });
  chmodSync(w, 0o000);
  try {
    assert.equal(sessionsOnDisk(other), null, "a workspace that cannot be read");
    await r.adapter.scanOnce();
  } finally {
    // Before the directory is removed.
    chmodSync(w, 0o700);
  }
  assert.deepEqual(r.ops("adapter.sessions").at(-1)?.params["listed"], [{}]);
});

// Fails if a session a person opened is no longer listed once dsh is closed or its plugin is
// reconnecting (its seat would be lost after two lists), is looked for under another DSH_HOME
// than its instance's, or is still listed once deleted.
test("a person's session stays listed without its plugin, until it is gone from disk", async (t) => {
  const other = mkdtempSync(join(tmpdir(), "bl-dshother-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const r = await rig(t, () => ({}));
  const tui = "d22d5137-3018-4e1f-a8de-8febb1874966";
  const dir = join(other, "sessions", "-w-", tui);
  mkdirSync(dir, { recursive: true });
  const host_env = { DSH_HOME: other };
  await r.adapter.onEvent({
    event: "instances",
    instances: [
      { line: "default", seat: "review", instance: "2.1", session_id: tui, pid: 0, host_env },
    ],
    scan: [{}, host_env],
  });
  await r.adapter.scanOnce();
  const last = () => r.ops("adapter.sessions").at(-1)?.params;
  assert.deepEqual(last(), {
    sessions: [{ session_id: tui, pid: null, name: null, status: null, state: null, host_env }],
    listed: [{}, host_env],
  });
  rmSync(dir, { recursive: true });
  await r.adapter.scanOnce();
  assert.deepEqual(last(), { sessions: [], listed: [{}, host_env] });
});

// Fails if a session's environment is not the configured entry for its DSH_HOME: the default
// written as DSH_HOME itself must come back as that, not as {}.
test("the environment reported is the configured entry for the session's DSH_HOME", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  mkdirSync(join(r.dshHome, "sessions", "-w-", S1), { recursive: true });
  await r.adapter.onEvent({ event: "scan", scan: [{ DSH_HOME: r.dshHome }] });
  await r.adapter.onEvent({ event: "launch", ...launch() });
  await r.adapter.scanOnce();
  const listed = r.ops("adapter.sessions").at(-1)?.params as {
    sessions: { host_env: unknown }[];
    listed: unknown[];
  };
  assert.deepEqual(listed.sessions[0]?.host_env, { DSH_HOME: r.dshHome });
  assert.deepEqual(listed.listed, [{ DSH_HOME: r.dshHome }]);
});

/** When this process started, as a process table read now has it. */
const ownStart = async () => {
  const start = (await new ProcessSnapshots().fresh())?.get(process.pid)?.start ?? null;
  assert.ok(start !== null);
  return start;
};

// Fails if the process an accepted plugin is in is not reported (a command under it would be the
// operator's, 4.2) before it has any session, twice for two plugins of one process, still after
// the connection goes, or when it is not a live process of this user that dsh can run in (a
// person's shell, whose commands would all be a session's; 4.14 session_processes).
test("the processes plugins connect from: checked, each once, gone with the connection", async (t) => {
  const { connect } = await import("node:net");
  const sock = pluginSocket(t);
  t.after(() => rmSync(dirname(sock), { recursive: true, force: true }));
  const logs: string[] = [];
  const r = await rig(t, () => ({}), { pluginSocket: sock, log: (l) => logs.push(l) });
  const last = () => r.ops("adapter.sessions").at(-1)?.params;
  const own = await ownStart();
  const plugin = async (pid: unknown) => {
    const socket = connect(sock);
    t.after(() => socket.destroy());
    await new Promise<void>((res) => socket.once("connect", () => res()));
    const hello = { type: "hello", version: "0.0.0", dsh_home: r.dshHome, pid };
    const answered = new Promise<void>((res) => socket.once("data", () => res()));
    socket.write(`${JSON.stringify(hello)}\n`);
    await answered;
    return socket;
  };
  const until = async (pred: () => boolean) => {
    for (let i = 0; i < 1000 && !pred(); i++) await new Promise((x) => setTimeout(x, 2));
  };
  const same = (pids: number[]) =>
    JSON.stringify(last()?.["session_processes"]) ===
    JSON.stringify(pids.map((pid) => ({ pid, started_at: own })));
  const one = await plugin(process.pid);
  await until(() => same([process.pid]));
  assert.deepEqual(
    last()?.["session_processes"],
    [{ pid: process.pid, started_at: own }],
    "with no session yet",
  );
  // The sessions in it (4.14): all of them, or, past what is told, none: a list cut short would
  // leave out a seat, and a command there be shown another line.
  const has = async (n: number) => {
    const sessions = Array.from({ length: n }, () => ({ session_id: `session-${randomUUID()}` }));
    one.write(`${JSON.stringify({ type: "sessions", sessions })}\n`);
    const told = () =>
      (last()?.["session_processes"] as { sessions?: string[] }[] | undefined)?.[0]?.sessions;
    await until(() => (told()?.length ?? 0) === (n > 64 ? 0 : n));
    return told();
  };
  assert.equal((await has(64))?.length, 64);
  assert.equal(await has(65), undefined);
  await has(0);
  const two = await plugin(process.pid);
  // A shell, a process that has ended, another user's, and what is no process id.
  const shell = spawn("/bin/sh", ["-c", "read x"], { stdio: ["pipe", "ignore", "ignore"] });
  t.after(() => shell.kill("SIGKILL"));
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  const bad = [shell.pid, ended, 1, 0, -1, 1.5, "7", null];
  for (const pid of bad) await plugin(pid);
  await until(() => logs.filter((l) => l.includes("left out")).length === bad.length);
  await r.adapter.scanOnce();
  await r.adapter.scanOnce();
  assert.deepEqual(last()?.["session_processes"], [{ pid: process.pid, started_at: own }]);
  assert.equal(logs.filter((l) => l.includes("left out")).length, bad.length);
  assert.equal(await dshProcess(process.pid, new ProcessSnapshots(), 12_345), null, "not ours");
  one.destroy();
  two.destroy();
  await until(() => last() !== undefined && !("session_processes" in (last() as object)));
  assert.equal("session_processes" in (last() as object), false, "none: not written");
});

// Fails if the process of a plugin that is refused (its DSH_HOME not taken in, another major
// version) is not reported, though its sessions run commands all the same; or is reported on and
// on once its connection is gone (its id may be another process's by then); or if a report the
// local process refused counts as made.
test("a refused plugin's process is reported too, until the local process has it", async (t) => {
  const { connect } = await import("node:net");
  const sock = pluginSocket(t);
  t.after(() => rmSync(dirname(sock), { recursive: true, force: true }));
  let refusing = false;
  const r = await rig(
    t,
    (op) => {
      if (op === "adapter.sessions" && refusing) throw new Error("not now");
      return {};
    },
    { pluginSocket: sock },
  );
  const own = await ownStart();
  const reports = () =>
    r.ops("adapter.sessions").flatMap((s) => (s.params["session_processes"] as object[]) ?? []);
  for (const hello of [
    { version: "0.0.0", dsh_home: "/not-taken-in" },
    { version: "9.0.0", dsh_home: r.dshHome },
  ]) {
    r.sent.length = 0;
    refusing = true;
    const socket = connect(sock);
    socket.on("error", () => {});
    const closed = new Promise<void>((res) => socket.once("close", () => res()));
    socket.write(`${JSON.stringify({ type: "hello", ...hello, pid: process.pid })}\n`);
    socket.resume();
    await closed;
    for (let i = 0; i < 1000 && reports().length === 0; i++)
      await new Promise((x) => setTimeout(x, 2));
    await r.adapter.scanOnce();
    r.sent.length = 0;
    refusing = false;
    await r.adapter.scanOnce();
    assert.deepEqual(reports(), [{ pid: process.pid, started_at: own }], "not taken: told again");
    await r.adapter.scanOnce();
    assert.equal(reports().length, 1, "taken: not told again");
  }
});

// Fails if, after the adapter restarts, a session a person opened that it held already is not
// reached through the plugin again (the list gives the instance back; the claim is not redone).
test("restarted: a held plugin session is reached again", async (t) => {
  const p = await pluginRig(t, () => ({}));
  await p.adapter.onEvent({
    event: "instances",
    instances: [
      { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0, host_env: {} },
    ],
    scan: [{}],
  });
  p.send({
    type: "sessions",
    sessions: [{ session_id: S2, title: "default:review", status: "idle" }],
  });
  for (let i = 0; i < 200 && p.ops("adapter.sessions").length < 2; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  await p.adapter.scanOnce();
  assert.equal(p.ops("adapter.claim").length, 0, "held already: not claimed again");
  const ref = { line: "default", seat: "review", instance: "2.1", session_id: S2, pid: 0 };
  await p.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "hi" });
  assert.equal(p.ops("inbox.ack").at(-1)?.params["stage"], "confirmed");
});

// Fails if, once its account is taken out (the scan list no longer has it), a plugin's sessions
// are still listed, or its connection is still heard.
test("an account taken out: its plugin is closed and its sessions no longer listed", async (t) => {
  const p = await pluginRig(t, (op) => (op === "adapter.claim" ? { instance: "2.1" } : {}));
  p.send({
    type: "sessions",
    sessions: [{ session_id: S2, title: "default:review", status: "idle" }],
  });
  for (let i = 0; i < 200 && p.ops("adapter.claim").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  await p.adapter.onEvent({ event: "scan", scan: [{ DSH_HOME: "/elsewhere" }] });
  await p.adapter.scanOnce();
  const listed = p.ops("adapter.sessions").at(-1)?.params["sessions"] as unknown[];
  assert.deepEqual(listed, []);
});

// --- signals (4.11 "dsh", 4.14 observed.question and context_window) ----------------------------

test("contextOf: input and the cached part over the window; null without an input count", () => {
  assert.deepEqual(
    contextOf(
      { inputTokens: 1000, cacheReadTokens: 9000, cacheWriteTokens: 0, outputTokens: 50 },
      100_000,
    ),
    { used_percentage: 10, context_window_size: 100_000 },
  );
  assert.equal(contextOf({ outputTokens: 5 }, 100_000), null);
  assert.equal(contextOf({ inputTokens: 5 }, 0), null);
  assert.equal(contextOf({ inputTokens: 500_000 }, 100_000)?.used_percentage, 100);
});

const signalsOf = (r: { ops: (op: string) => { params: Record<string, unknown> }[] }) =>
  r
    .ops("seat.report")
    .map((s) => s.params["observed"] as Record<string, unknown>)
    .filter((o) => "question" in o || "context_window" in o);

test("a batch reports its context, and its approval as a question, each in a report of its own", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
    runBatch: async (o) => {
      o.onRead?.();
      await new Promise((x) => setTimeout(x, 10));
      o.onEvent?.("request/context", { provider: "p", model: "m", contextWindow: 200_000 });
      o.onEvent?.("assistant/message", { usage: { inputTokens: 20_000, cacheReadTokens: 30_000 } });
      o.onApproval?.({ tool: "write", toolUseId: "c1" });
      o.onApproval?.(null);
      await new Promise((x) => setTimeout(x, 10));
      return ok();
    },
  });
  const l = launch();
  l.start.options = { provider: "p", model: "m", approvals: "ask" };
  await r.adapter.onEvent({ event: "launch", ...l });
  assert.deepEqual(signalsOf(r), [
    { context_window: { used_percentage: 25, context_window_size: 200_000 } },
    {
      question: { kind: "permission", tool: "write", tool_use_id: "c1", text: null, options: null },
    },
    { question: null },
  ]);
  assert.ok(
    r.ops("seat.report").every((s) => {
      const o = s.params["observed"] as Record<string, unknown>;
      return !("question" in o || "context_window" in o) || !("host_status" in o);
    }),
    "never with the state",
  );
});

test("a local process that refuses the signals: not sent again, the state still is", async (t) => {
  const r = await rig(
    t,
    (op, params) => {
      if (op === "adapter.started") return { instance: "1.1" };
      const o = params["observed"] as Record<string, unknown> | undefined;
      if (op === "seat.report" && o !== undefined && "context_window" in o) {
        throw new RequestError("not_allowed", "an adapter does not report observed.context_window");
      }
      return {};
    },
    {
      runBatch: async (o) => {
        o.onRead?.();
        // The instance known first (adapter.started answered), as in a real batch.
        await new Promise((x) => setTimeout(x, 10));
        o.onEvent?.("request/context", { contextWindow: 100 });
        o.onEvent?.("assistant/message", { usage: { inputTokens: 10 } });
        await new Promise((x) => setTimeout(x, 10));
        o.onEvent?.("assistant/message", { usage: { inputTokens: 20 } });
        await new Promise((x) => setTimeout(x, 10));
        return ok();
      },
    },
  );
  await r.adapter.onEvent({ event: "launch", ...launch() });
  assert.equal(signalsOf(r).length, 1, "tried once");
  assert.ok(r.ops("seat.report").some((s) => "host_status" in (s.params["observed"] as object)));
});

test("a plugin session's approval is a question, cleared when decided", async (t) => {
  const p = await pluginRig(t, (op) => (op === "adapter.claim" ? { instance: "2.1" } : {}));
  p.send({
    type: "sessions",
    sessions: [{ session_id: S2, title: "default:review", status: "running" }],
  });
  for (let i = 0; i < 200 && p.ops("adapter.claim").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  p.send({ type: "approval/asked", session_id: S2, tool: "write", call_id: "c9" });
  p.send({ type: "approval/decided", session_id: S2, tool: "write", call_id: "c9" });
  for (let i = 0; i < 200 && signalsOf(p).length < 2; i++)
    await new Promise((x) => setTimeout(x, 2));
  assert.deepEqual(signalsOf(p), [
    {
      question: { kind: "permission", tool: "write", tool_use_id: "c9", text: null, options: null },
    },
    { question: null },
  ]);
});

// --- the tool `batolin`: publish (decision 0039) --------------------------------------------------

// Fails if the tool does not say, before why the session is no seat, that its line was removed; or
// says anything of it, or fails, with a local process that does not know the request.
test("the tool in a session whose line was removed: said first", async (t) => {
  let gone: () => unknown = () => ({ line: "team", seat: "dev" });
  const p = await pluginRig(t, (op) => (op === "adapter.line_gone" ? gone() : {}));
  const its = "session-9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  p.send({ type: "sessions", sessions: [{ session_id: its, title: "notes", status: "idle" }] });
  const said = async (id: string) => {
    p.send({ type: "publish", request_id: id, session_id: its, action: "status" });
    for (let i = 0; i < 300 && !p.got.some((g) => g["request_id"] === id); i++) {
      await new Promise((x) => setTimeout(x, 2));
    }
    return p.got.find((g) => g["request_id"] === id)?.["error"] as Record<string, string>;
  };
  const first = await said("r1");
  assert.equal(first["code"], "not_seat");
  assert.match(
    first["message"] ?? "",
    /^line team was removed, .*\. this session is not a batolin/,
  );
  assert.deepEqual(p.ops("adapter.line_gone")[0]?.params["session_id"], its);
  gone = () => null;
  assert.match((await said("r2"))["message"] ?? "", /^this session is not a batolin seat/);
  gone = () => {
    throw new RequestError("unknown_op", "unknown request");
  };
  assert.match((await said("r3"))["message"] ?? "", /^this session is not a batolin seat/);
});

// Fails if a session whose seat another has now is still told that it is that seat, until its next
// report is refused (#981): by a join, or as the local process says it; if one of another seat, or of
// the same name on another line, is let go of with it; or if an answer that comes late takes the seat
// from the one that has it since.
test("a seat another session has now: the one before is told at once that it is none", async (t) => {
  let seq = 0;
  let meanwhile = () => {};
  // No report is refused here: what goes, goes for the other's sake.
  const p = await pluginRig(t, (op, params) => {
    if (op !== "adapter.join") return {};
    const instance = `1.${++seq}`;
    meanwhile();
    return { joined: true, line: params["line"], seat: params["name"], instance };
  });
  const S3 = "session-9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  const S4 = "session-1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
  const all = [S1, S2, S3, S4];
  p.send({
    type: "sessions",
    sessions: all.map((session_id) => ({ session_id, title: "notes", status: "idle" })),
  });
  let n = 0;
  const ask = async (session_id: string, m: object) => {
    const id = `r${++n}`;
    p.send({ type: "publish", request_id: id, session_id, ...m });
    await until(() => p.got.some((g) => g["request_id"] === id));
    return p.got.find((g) => g["request_id"] === id) as Record<string, unknown>;
  };
  const seats = async () => {
    const said: (string | null)[] = [];
    for (const session of all) {
      const r = await ask(session, { action: "status" });
      const s = r["status"] as { line: string; seat: string } | null | undefined;
      if (!s) assert.equal((r["error"] as { code: string }).code, "not_seat");
      said.push(s ? `${s.line}:${s.seat}` : null);
    }
    return said;
  };
  await ask(S1, { action: "join", seat: "team:dev" });
  await ask(S3, { action: "join", seat: "team:ops" });
  await ask(S4, { action: "join", seat: "home:dev" });
  assert.deepEqual(await seats(), ["team:dev", null, "team:ops", "home:dev"]);
  await ask(S2, { action: "join", seat: "team:dev" });
  assert.deepEqual(await seats(), [null, "team:dev", "team:ops", "home:dev"], "joined");
  const assigned = (session_id: string) =>
    p.adapter.onEvent({
      ...{ event: "assigned", line: "team", seat: "dev" },
      ...{ instance: `1.${++seq}`, session_id, pid: null },
    } as never);
  await assigned(S1);
  assert.deepEqual(await seats(), ["team:dev", null, "team:ops", "home:dev"], "assigned");
  assert.equal(p.adapter.instances().length, 3);
  // It went on to S1 again before S2 has the answer to its join.
  meanwhile = () => void assigned(S1);
  await ask(S2, { action: "join", seat: "team:dev" });
  assert.deepEqual(await seats(), ["team:dev", null, "team:ops", "home:dev"], "answered late");
});

// Fails if a publish for a session not claimed is sent (it is not_seat), status is not the
// claimed seat, send and reply do not go through adapter.publish as the held instance (urgent only when asked, a seat
// name to seat.<name>, a subject as it is, a reply by reply_to), the local process's refusal is
// not passed back as it is, or a publish missing its text or target reaches the local process.
test("publish: as the claimed seat through adapter.publish; not_seat otherwise", async (t) => {
  const p = await pluginRig(t, (op, params) => {
    if (op === "adapter.claim") return { instance: "2.1" };
    if (op === "adapter.publish") {
      if (params["subject"] === "seat.nobody") {
        throw new RequestError("unknown_name", "no seat nobody on line default");
      }
      // As msg.publish answers: each seat it goes to.
      const to = params["reply_to"] === undefined ? ["orch", "dev"] : ["orch"];
      const deliveries = to.map((seat) => ({ seat, mode: "turn" }));
      const near = { limit: "line_day", left: 5, max: 100, resets_at: null };
      return {
        ...{ id: "01JABCDEFGHJKMNPQRSTVWXYZ0", deliveries },
        ...(to.length === 1 ? { near_limit: near } : {}),
        ...(params["notify"] === true ? { notify: true } : {}),
        ...(typeof params["mark"] === "string" ? { mark: params["mark"] } : {}),
      };
    }
    return {};
  });
  const UNNAMED = "session-9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
  p.send({
    type: "sessions",
    sessions: [
      { session_id: S2, title: "default:review", status: "idle" },
      { session_id: UNNAMED, title: "notes", status: "idle" },
    ],
  });
  for (let i = 0; i < 200 && p.ops("adapter.claim").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  let n = 0;
  const publish = async (m: object) => {
    n += 1;
    const id = `r${n}`;
    p.send({ type: "publish", request_id: id, ...m });
    for (let i = 0; i < 300 && !p.got.some((g) => g["request_id"] === id); i++) {
      await new Promise((x) => setTimeout(x, 2));
    }
    return p.got.find((g) => g["request_id"] === id) as Record<string, unknown>;
  };
  const code = (r: Record<string, unknown>) => (r["error"] as { code?: string } | undefined)?.code;
  assert.equal(
    code(await publish({ session_id: UNNAMED, action: "send", to: "a", text: "x" })),
    "not_seat",
  );
  assert.deepEqual((await publish({ session_id: S2, action: "status" }))["status"], {
    line: "default",
    seat: "review",
    connected: true,
  });
  const sent = await publish({
    ...{ session_id: S2, action: "send", to: "orch", text: "hi", notify: true },
  });
  assert.equal(sent["id"], "01JABCDEFGHJKMNPQRSTVWXYZ0");
  const several = await publish({ session_id: S2, action: "send", to: "topic.build", text: "hi" });
  const reply = await publish({
    ...{ session_id: S2, action: "reply", id: "WXYZ0", text: "done", urgent: true, notify: true },
    mark: "done",
  });
  // Whom it went to, for the tool's card: one seat, never a guess among several.
  assert.deepEqual([reply["to"], several["to"]], ["orch", undefined]);
  assert.deepEqual([reply["urgent"], several["urgent"]], [true, undefined]);
  assert.deepEqual([reply["mark"], several["mark"]], ["done", undefined]);
  // Told when it is finished (4.14): a send's, and said only when the local process took it.
  assert.deepEqual(
    [sent["notify"], several["notify"], reply["notify"]],
    [true, undefined, undefined],
  );
  // What the usage limits do to it (4.10), in words; nothing when there is plenty.
  assert.deepEqual(
    [reply["note"], several["note"]],
    ["This computer has 5 of 100 wake-ups left today on line default.", undefined],
  );
  const asked = p.ops("adapter.publish").map((o) => o.params);
  assert.deepEqual(asked, [
    {
      ...{ line: "default", seat: "review", instance: "2.1", subject: "seat.orch", body: "hi" },
      notify: true,
    },
    { line: "default", seat: "review", instance: "2.1", subject: "topic.build", body: "hi" },
    {
      ...{ line: "default", seat: "review", instance: "2.1", reply_to: "WXYZ0", body: "done" },
      ...{ urgent: true, mark: "done" },
    },
  ]);
  assert.deepEqual(
    (await publish({ session_id: S2, action: "send", to: "nobody", text: "x" }))["error"],
    {
      code: "unknown_name",
      message: "no seat nobody on line default",
    },
  );
  assert.equal(code(await publish({ session_id: S2, action: "send", to: "orch" })), "bad_request");
  assert.equal(code(await publish({ session_id: S2, action: "reply", text: "x" })), "bad_request");
  assert.equal(p.ops("adapter.publish").length, 4, "the bad ones never reached the local process");
  // `me` is the session's user (0055), not a seat of that name.
  await publish({ session_id: S2, action: "send", to: "me", text: "x", mark: "question" });
  assert.equal(p.ops("adapter.publish").at(-1)?.params["subject"], "person.me");
  // The local process gone: status says so, still answered by the adapter.
  p.dropLink();
  for (let i = 0; i < 100; i++) await new Promise((x) => setTimeout(x, 2));
  assert.deepEqual((await publish({ session_id: S2, action: "status" }))["status"], {
    line: "default",
    seat: "review",
    connected: false,
  });
});

// Fails if the tool's join and leave are not asked for the session that called, once the local
// process knows of it; if one that joined is not reached as that seat at once, or one that left
// still is; or if what the local process answers, a refusal's lines too, is not passed on; or a
// session that waits, or lost its seat, is not told so by status.
test("join and leave: through adapter.join and adapter.leave", async (t) => {
  let answer: () => unknown = () => ({});
  let notSeats: object[] = [];
  let taken = () => {};
  let listed: Promise<void> = Promise.resolve();
  const p = await pluginRig(t, (op) => {
    if (op === "adapter.sessions") return listed.then(() => ({ not_seats: notSeats }));
    if (op === "adapter.join" || op === "adapter.leave") return answer();
    return op === "adapter.publish" ? { id: "01JABCDEFGHJKMNPQRSTVWXYZ0" } : {};
  });
  let n = 0;
  const ask = async (m: object) => {
    const id = `j${++n}`;
    p.send({ type: "publish", request_id: id, session_id: S1, ...m });
    await until(() => p.got.some((g) => g["request_id"] === id));
    return p.got.find((g) => g["request_id"] === id) as Record<string, unknown>;
  };
  const code = (r: Record<string, unknown>) => (r["error"] as { code?: string } | undefined)?.code;
  p.send({ type: "sessions", sessions: [{ session_id: S1, title: "notes", status: "idle" }] });
  const joined = {
    ...{ joined: true, line: "team", seat: "dev", instance: "3.1", recorded: true },
    seats: ["qa"],
  };
  answer = () => joined;
  // The local process is slow to take the list: not asked before it has.
  listed = new Promise((x) => {
    taken = x;
  });
  const asking = ask({ action: "join", seat: "team:dev", new_line: true });
  await new Promise((x) => setTimeout(x, 30));
  assert.equal(p.ops("adapter.join").length, 0);
  taken();
  const r = await asking;
  assert.deepEqual(
    { ...r, type: undefined, request_id: undefined },
    { ...joined, ok: true, id: null, status: null, type: undefined, request_id: undefined },
  );
  const ops = p.sent;
  const at = ops.findIndex((o) => o.op === "adapter.join");
  const env = (ops[at]?.params ?? {})["host_env"];
  assert.deepEqual(ops[at]?.params, {
    ...{ session_id: S1, host_env: env, line: "team", name: "dev", new_line: true },
  });
  const before = ops.slice(0, at).filter((o) => o.op === "adapter.sessions");
  const known = before.at(-1)?.params["sessions"] as { session_id: string; host_env: unknown }[];
  assert.deepEqual([known[0]?.session_id, known[0]?.host_env], [S1, env], "reported first");
  await until(() => p.ops("seat.report").length > 0);
  const report = p.ops("seat.report").at(-1)?.params;
  assert.deepEqual(report?.["capabilities"], { push: ["now", "turn", "passive"], confirms: true });
  assert.equal((await ask({ action: "send", to: "qa", text: "hi" }))["ok"], true);
  answer = () => ({ left: { line: "team", seat: "dev" } });
  assert.deepEqual((await ask({ action: "leave" }))["left"], { line: "team", seat: "dev" });
  assert.equal(code(await ask({ action: "send", to: "qa", text: "hi" })), "not_seat");
  answer = () => {
    throw new RequestError("unknown_name", "there is no line taem", { lines: ["team"] });
  };
  assert.deepEqual((await ask({ action: "join", seat: "taem:dev" }))["error"], {
    ...{ code: "unknown_name", message: "there is no line taem", lines: ["team"] },
  });
  assert.equal(code(await ask({ action: "join", seat: "a:b:c" })), "bad_request");
  assert.equal(p.ops("adapter.join").length, 2, "no seat's name: not asked");
  // The line left to the local process, and not given as an empty one.
  answer = () => ({ joined: true, line: "team", seat: "dev", instance: "i-9", line_by: "current" });
  assert.equal((await ask({ action: "join", seat: "dev" }))["ok"], true);
  const alone = p.ops("adapter.join").at(-1)?.params ?? {};
  assert.deepEqual([alone["name"], "line" in alone], ["dev", false]);
  answer = () => ({ left: { line: "team", seat: "dev" } });
  await ask({ action: "leave" });
  for (const [why, said] of [
    ["waiting", /waits for team:dev/],
    ["superseded", /is team:dev no more.*join it again/],
  ] as const) {
    notSeats = [{ session_id: S1, line: "team", seat: "dev", reason: why }];
    await p.adapter.scanOnce();
    const { error } = (await ask({ action: "status" })) as { error: { message: string } };
    assert.match(error.message, said);
  }
});

// Fails if a session is said to be closed while a dsh runs whose plugin was refused for its version
// (it may have it open), goes on being doubted once that dsh has ended, also when another program
// has its process id; or one that waits for its seat is not told why.
test("a plugin of another version: its sessions may be open, while its dsh runs", async (t) => {
  let start = "Wed Dec 23 10:00:00 2026";
  let clock = 0;
  let unreadable = false;
  const snapshots = new ProcessSnapshots({
    now: () => (clock += 5000),
    read: async () => {
      if (unreadable) throw new Error("ps: no");
      return `4999999 1 ${process.geteuid?.()} ${start} dsh dsh --profile web`;
    },
  });
  let notSeats: object[] = [];
  const answers = (op: string) => {
    if (op === "adapter.sessions") return { not_seats: notSeats };
    return op === "adapter.join" ? { joined: false, waiting: true, held_by: null } : {};
  };
  const p = await pluginRig(t, answers, { snapshots });
  await p.adapter.onEvent({
    event: "assigned",
    ...{ line: "team", seat: "dev", instance: "1.1", session_id: S2, pid: null },
  } as never);
  p.send({ type: "sessions", sessions: [{ session_id: S1, title: "notes", status: "idle" }] });
  const doubted = async () => {
    await p.adapter.scanOnce();
    await p.adapter.scanOnce();
    const list = p.ops("adapter.sessions").at(-1)?.params["sessions"] as Record<string, unknown>[];
    return list.find((s) => s["session_id"] === S2)?.["may_be_open"];
  };
  assert.equal(await doubted(), undefined);
  const { connect } = await import("node:net");
  const other = connect(p.sock);
  other.on("error", () => {});
  const closed = new Promise<void>((res) => other.once("close", () => res()));
  const hello = { type: "hello", version: "9.0.0", dsh_home: p.dshHome, pid: 4999999 };
  other.write(`${JSON.stringify(hello)}\n`);
  other.resume();
  unreadable = true;
  await closed;
  assert.equal(await doubted(), true, "also while the processes cannot be read");
  unreadable = false;
  assert.equal(await doubted(), true);
  notSeats = [{ session_id: S1, line: "team", seat: "dev", reason: "waiting" }];
  await p.adapter.scanOnce();
  const ask = async (id: string, m: object) => {
    p.send({ type: "publish", request_id: id, session_id: S1, ...m });
    await until(() => p.got.some((g) => g["request_id"] === id));
    return p.got.find((g) => g["request_id"] === id) as Record<string, unknown>;
  };
  const { error } = (await ask("u1", { action: "status" })) as { error: { message: string } };
  assert.match(error.message, /team:dev's session may still be open: .* restart that dsh/);
  assert.equal((await ask("u2", { action: "join", seat: "team:dev" }))["may_be_open"], true);
  start = "Wed Dec 23 11:00:00 2026";
  assert.equal(await doubted(), undefined, "ended, its id another's");
});

// Fails if a plugin that connects as the adapter comes up, before it knows the accounts, is told it
// is refused (it would not try again until its dsh starts again) or is not heard afterwards.
test("a plugin there before the accounts are known: not refused, heard once they are", async (t) => {
  const { connect } = await import("node:net");
  const sock = pluginSocket(t);
  t.after(() => rmSync(dirname(sock), { recursive: true, force: true }));
  let known = () => {};
  const accounts = new Promise<void>((r) => {
    known = r;
  });
  const logs: string[] = [];
  const log = (l: string) => logs.push(l);
  const r = await rig(t, () => ({}), { pluginSocket: sock, accounts, log });
  const got: string[] = [];
  /** As the plugin: tries until it is answered. */
  const tries = async () => {
    for (let i = 0; i < 300 && got.length === 0; i++) {
      const socket = connect(sock);
      socket.on("data", (d) => got.push(d.toString()));
      const over = new Promise<void>((res) => socket.once("close", () => res()));
      socket.on("error", () => {});
      const hello = { type: "hello", version: "0.0.0", dsh_home: r.dshHome, pid: 7 };
      socket.on("connect", () => socket.write(`${JSON.stringify(hello)}\n`));
      t.after(() => socket.destroy());
      await Promise.race([over, new Promise((x) => setTimeout(x, 200))]);
      await new Promise((x) => setTimeout(x, 10));
    }
  };
  const trying = tries();
  await new Promise((x) => setTimeout(x, 80));
  assert.deepEqual(got, [], "no answer while the accounts are not known");
  known();
  await trying;
  assert.match(got[0] ?? "", /"ok":true/);
  assert.deepEqual(
    logs.filter((l) => /not a dsh account/.test(l)),
    [],
    "nor said to doctor to be none",
  );
});

// Fails if a session batolin launched, reported by the plugin as well, may publish through the
// tool (it is batolin's own: its command line sends), or a session held under one DSH_HOME may be
// published for by a plugin of another DSH_HOME reporting the same session id.
test("publish: not for batolin's own session, nor from another DSH_HOME's plugin", async (t) => {
  const p = await pluginRig(t, (op) => {
    if (op === "adapter.started" || op === "adapter.claim") return { instance: "2.1" };
    if (op === "adapter.publish") return { id: "01JABCDEFGHJKMNPQRSTVWXYZ0" };
    return {};
  });
  await p.adapter.onEvent({ event: "launch", ...launch() });
  for (let i = 0; i < 200 && p.ops("adapter.started").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  const other = home(t);
  await p.adapter.onEvent({ event: "scan", scan: [{ DSH_HOME: p.dshHome }, { DSH_HOME: other }] });
  p.send({
    type: "sessions",
    sessions: [
      { session_id: S1, title: "default:review", status: "idle" },
      { session_id: S2, title: "default:qa", status: "idle" },
    ],
  });
  for (let i = 0; i < 200 && p.ops("adapter.claim").length === 0; i++) {
    await new Promise((x) => setTimeout(x, 2));
  }
  const ask = async (
    conn: { send: (m: object) => void; got: Record<string, unknown>[] },
    m: object,
    id: string,
  ) => {
    conn.send({ type: "publish", request_id: id, ...m });
    for (let i = 0; i < 300 && !conn.got.some((g) => g["request_id"] === id); i++) {
      await new Promise((x) => setTimeout(x, 2));
    }
    return (conn.got.find((g) => g["request_id"] === id)?.["error"] as { code?: string })?.code;
  };
  assert.equal(
    await ask(p, { session_id: S1, action: "send", to: "a", text: "x" }, "own"),
    "not_seat",
  );
  // A second plugin, of the other DSH_HOME, reporting S2 as well.
  const { connect } = await import("node:net");
  const socket = connect(p.sock);
  await new Promise<void>((res) => socket.once("connect", () => res()));
  t.after(() => socket.destroy());
  const got: Record<string, unknown>[] = [];
  let buf = "";
  socket.setEncoding("utf8");
  socket.on("data", (d: string) => {
    buf += d;
    for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
      got.push(JSON.parse(buf.slice(0, nl)) as Record<string, unknown>);
      buf = buf.slice(nl + 1);
    }
  });
  const second = { send: (m: object) => socket.write(`${JSON.stringify(m)}\n`), got };
  second.send({ type: "hello", version: "0.0.0", dsh_home: other, profile: "web", pid: 8 });
  second.send({
    type: "sessions",
    sessions: [{ session_id: S2, title: "default:qa", status: "idle" }],
  });
  for (let i = 0; i < 200 && got.length === 0; i++) await new Promise((x) => setTimeout(x, 2));
  assert.equal(got[0]?.["ok"], true, "the other DSH_HOME is an account");
  assert.equal(
    await ask(second, { session_id: S2, action: "send", to: "a", text: "x" }, "other-home"),
    "not_seat",
  );
  assert.equal(p.ops("adapter.publish").length, 0);
});

// Fails if a batch that begins before the answer to the last report is compared with an older one:
// neither its working nor its idle is sent, and the seat's messages wait as if its turn went on.
test("a batch right after another, the idle between not answered yet: both states sent", async (t) => {
  let answer: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const said: string[] = [];
  const r = await rig(t, async (op, params) => {
    if (op === "adapter.started") return { instance: "1.1" };
    if (op !== "seat.report") return {};
    const state = (params["observed"] as { host_state: string }).host_state;
    said.push(state);
    // The idle after the first batch: answered late.
    if (state === "idle" && said.filter((s) => s === "idle").length === 1) await held;
    return {};
  });
  await r.adapter.onEvent({ event: "launch", ...launch() });
  for (let i = 0; i < 100 && !said.includes("idle"); i++)
    await new Promise((x) => setTimeout(x, 2));
  const ref = { line: "default", seat: "review", instance: "1.1", session_id: S1, pid: 0 };
  await r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "a" });
  await until(() => r.batches.length === 2);
  answer();
  await until(() => said.slice(said.indexOf("idle")).length >= 3);
  assert.equal(r.batches.length, 2);
  assert.deepEqual(said.slice(said.indexOf("idle")), ["idle", "working", "idle"]);
});

// Fails if the local process is not told which plugin an open dsh has loaded, or not that it is gone.
test("the plugins loaded are reported with the sessions, and none once the dsh is closed", async (t) => {
  const p = await pluginRig(t, () => ({}));
  const told = () => p.ops("adapter.sessions").at(-1)?.params["host_plugins"];
  p.send({ type: "sessions", sessions: [] });
  for (let i = 0; i < 400 && told() === undefined; i++) {
    await new Promise((x) => setTimeout(x, 5));
    await p.adapter.scanOnce();
  }
  assert.deepEqual(told(), [
    {
      version: "0.0.0",
      profile: "web",
      home: p.dshHome,
      refused: false,
      pid: null,
      started_at: null,
    },
  ]);
  p.drop();
  for (let i = 0; i < 400 && told() !== undefined; i++) {
    await new Promise((x) => setTimeout(x, 5));
    await p.adapter.scanOnce();
  }
  assert.equal(told(), undefined);
});

// Fails if the adapter keeps an error of its own to itself: the link would not report the launch
// failed (adapter-wire.test.ts), and the seat would stay stopped with nothing said.
test("what it throws at a launch goes to the link", async (t) => {
  const r = await rig(t, () => ({}));
  await assert.rejects(
    r.adapter.onEvent({ event: "launch", ...launch(), start: null } as never),
    TypeError,
  );
});

// Fails if a resume so broken off leaves its session as running: every later one would be refused
// as still_running, until the adapter starts anew.
test("a resume that throws can be tried again", async (t) => {
  let broken = true;
  const r = await rig(t, () => ({}), {
    runBatch: () => {
      if (broken) throw new TypeError("no such thing");
      return Promise.reject(new Error("tried again"));
    },
  });
  const event = { event: "launch" as const, ...launch({ resume: S2 }) };
  await assert.rejects(r.adapter.onEvent(event), /no such thing/);
  broken = false;
  await assert.rejects(r.adapter.onEvent(event), /tried again/);
});

const signedOut = (code: string) => ok({ turnEnd: "error", turnError: { code } });

test("nobody signed in: the launch fails and the next one goes on with the session it left (4.14)", async (t) => {
  for (const code of [
    "MISSING_CREDENTIAL",
    "ACCOUNT_SIGN_IN_REQUIRED",
    "ACCOUNT_TOKEN_INVALID",
    "AUTH",
  ]) {
    const batches: BatchOptions[] = [];
    let result = signedOut(code);
    const ids = [S1, S2];
    const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
      newSessionId: () => ids.shift() as string,
      runBatch: async (o) => {
        batches.push(o);
        o.onRead?.();
        // As dsh 0.3.0-rc.5 was seen to say them, the failed request's own event among them.
        for (const type of ["turn/start", "step/start", "assistant/attempt", "step/end"])
          o.onEvent?.(type, {});
        return result;
      },
    });
    await r.adapter.onEvent({ event: "launch", ...launch() });
    // Not started: what waits for the seat stays in its queue, in no session.
    assert.deepEqual(r.ops("adapter.started"), [], code);
    const [failed] = r.ops("adapter.failed");
    assert.equal(failed?.params["code"], "not_logged_in");
    assert.equal(
      failed?.params["reason"],
      signInReason({ code }),
      "what to do, and nothing of dsh's own words",
    );
    result = ok();
    await r.adapter.onEvent({ event: "launch", ...launch({ launch: "L2" }) });
    assert.equal(r.ops("adapter.started").length, 1);
    assert.deepEqual(
      batches.map((b) => [b.sessionId, b.first]),
      [
        [S1, true],
        [S1, false],
      ],
      "one session left in dsh, not one for each try",
    );
  }
});

test("a session left by a launch is not gone on with in another directory or mode", async (t) => {
  for (const over of [{ cwd: "/other" }, { permission_mode: "read-only" }]) {
    const batches: BatchOptions[] = [];
    const ids = [S1, S2];
    const r = await rig(t, () => ({ instance: "1.1" }), {
      newSessionId: () => ids.shift() as string,
      runBatch: async (o) => {
        batches.push(o);
        o.onRead?.();
        return batches.length === 1 ? signedOut("MISSING_CREDENTIAL") : ok();
      },
    });
    const first = launch();
    await r.adapter.onEvent({ event: "launch", ...first });
    await r.adapter.onEvent({
      event: "launch",
      ...first,
      launch: "L2",
      start: { ...first.start, ...over },
    });
    assert.deepEqual(
      batches.map((b) => [b.sessionId, b.first]),
      [
        [S1, true],
        [S2, true],
      ],
    );
  }
});

test("the first batch is the start prompt, or batolin's own words: never a message", async (t) => {
  const r = await rig(t, () => ({ instance: "1.1" }));
  const bare = launch();
  await r.adapter.onEvent({ event: "launch", ...bare, start: { ...bare.start, prompt: "" } });
  assert.deepEqual(
    r.batches.map((b) => b.prompt),
    [DEFAULT_START_PROMPT],
  );
});

test("a launch is started once the model answers, or a while after; an error after that is the seat's", async (t) => {
  for (const early of ["assistant/message", null]) {
    let end: (r: BatchResult) => void = () => {};
    const prompts: string[] = [];
    const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
      answerWaitMs: early === null ? 20 : 60_000,
      runBatch: (o) => {
        prompts.push(o.prompt);
        o.onRead?.();
        if (prompts.length > 1) return Promise.resolve(ok());
        return new Promise((resolve) => {
          end = resolve;
          if (early !== null) o.onEvent?.(early, {});
        });
      },
    });
    const launched = r.adapter.onEvent({ event: "launch", ...launch() });
    await until(() => r.ops("adapter.started").length === 1);
    await r.adapter.onEvent({
      event: "deliver",
      line: "default",
      seat: "review",
      instance: "1.1",
      session_id: S1,
      mode: "turn",
      ids: ["M1"],
      text: "a message",
    } as never);
    end(signedOut("ACCOUNT_SIGN_IN_REQUIRED"));
    await launched;
    await until(() => prompts.length === 2);
    assert.deepEqual(r.ops("adapter.failed"), []);
    // The message goes into the session once.
    assert.deepEqual(prompts, ["begin", "a message"]);
    const ends = r
      .ops("seat.report")
      .map((s) => s.params["observed"] as Record<string, unknown>)
      .filter((o) => o["turn"] === "end");
    assert.equal(ends[0]?.["error"], "account");
  }
});

test("a turn that failed is reported with its class, and the next turn as newer (4.16)", async (t) => {
  const codes: [string, string][] = [
    ["ACCOUNT_SIGN_IN_REQUIRED", "account"],
    ["QUOTA", "quota"],
    ["ACCOUNT_QUOTA", "quota"],
    ["SERVER", "transient"],
    ["CONTEXT_WINDOW_EXCEEDED", "request"],
    ["toString", "unknown"],
  ];
  for (const [code, error] of codes) {
    let n = 0;
    const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
      now: () => 1000,
      runBatch: async (o) => {
        n += 1;
        o.onRead?.();
        return n === 2 ? signedOut(code) : ok();
      },
    });
    await r.adapter.onEvent({ event: "launch", ...launch() });
    for (const id of ["M1", "M2"]) {
      await r.adapter.onEvent({
        event: "deliver",
        line: "default",
        seat: "review",
        instance: "1.1",
        session_id: S1,
        mode: "turn",
        ids: [id],
        text: id,
      } as never);
    }
    const said = () => r.ops("seat.report").map((s) => s.params);
    const ends = () =>
      said()
        .map((p) => p["observed"] as Record<string, unknown>)
        .filter((o) => o["turn"] === "end")
        .map((o) => o["error"] ?? null);
    await until(() => ends().length === 3);
    assert.deepEqual(ends(), [null, error, null]);
    const seqs = said().map((p) => p["seq"] as number);
    assert.deepEqual(
      seqs,
      [...new Set(seqs)].sort((a, b) => a - b),
      "each newer than the last",
    );
  }
});

// Fails if what a message's batch throws ends the adapter, and its other seats' turns with it (#919);
// if the message is not told to have failed; or if one the session had is sent again.
test("a batch that throws: failed before the session has its message, not after", async (t) => {
  const prompts: string[] = [];
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}), {
    runBatch: async (o) => {
      prompts.push(o.prompt);
      if (o.prompt === "before") throw new Error("lost");
      o.onRead?.();
      if (o.prompt === "after") throw new Error("lost");
      return ok();
    },
  });
  await r.adapter.onEvent({ event: "launch", ...launch() });
  const ref = { line: "default", seat: "review", instance: "1.1", session_id: S1, pid: 0 };
  for (const id of ["before", "after", "m3"])
    await r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: [id], text: id });
  for (let i = 0; i < 500 && prompts.length < 4; i++) await new Promise((x) => setTimeout(x, 2));
  assert.deepEqual(prompts.slice(1), ["before", "after", "m3"]);
  const acks = r.ops("inbox.ack").map(({ params: p }) => [p["ids"], p["stage"], p["reason"]]);
  assert.deepEqual(acks, [[["before"], "failed", "not_started"]]);
});

/** The `instances` event with one seat of batolin's, as a local process begun anew sends it. */
const instances = (credential: string | null, ref: string | null, instance = "1.1") => ({
  event: "instances" as const,
  scan: [{}],
  instances: [
    {
      ...{ line: "default", seat: "review", instance, session_id: S1, pid: null as never },
      launch: {
        ...launch(),
        ...(ref === null ? {} : { credential_ref: ref }),
        start: {
          ...launch().start,
          env: {
            PATH: "/usr/bin",
            ...(credential === null ? {} : { BATOLIN_CREDENTIAL: credential }),
          },
        },
      },
    },
  ],
});
const deliver = (text: string) => ({
  ...{ event: "deliver" as const, line: "default", seat: "review", instance: "1.1" },
  ...{ session_id: S1, pid: null as never, mode: "turn" as const, ids: [text], text },
});
const refs = (r: { ops: (op: string) => { params: Record<string, unknown> }[] }) =>
  r.ops("seat.report").flatMap(({ params: p }) => {
    const { turn } = p["observed"] as { turn?: string };
    return "credential_ref" in p ? [[p["credential_ref"], turn ?? null]] : [];
  });
const settled = () => new Promise((done) => setTimeout(done, 20));

// Fails if a batch after the adapter came again has not the credential it was given, or says
// nothing of having gone in with it, or of its end; or says so of one whose batch did not go in,
// the one before having the session, or ended in an error.
test("a credential issued again: used by the batches, and said once they went in", async (t) => {
  const results = [
    ok({ read: false, failure: "still_running" }),
    ok({ turnEnd: "error", turnError: { code: "SERVER" } }),
    ok({ turnEnd: "aborted" }),
    ok(),
  ];
  const envs: unknown[] = [];
  const r = await rig(t, () => ({}), {
    runBatch: async (o) => {
      envs.push(o.env["BATOLIN_CREDENTIAL"]);
      o.onStarted?.(4242);
      const result = results.shift() ?? ok();
      if (result.read) o.onRead?.();
      return result;
    },
  });
  await r.adapter.onEvent(instances("bt1.b.secret", "b"));
  await r.adapter.onEvent(deliver("one"));
  await until(() => envs.length === 1);
  assert.deepEqual(refs(r), [], "it did not go in");
  await r.adapter.scanOnce();
  await until(
    () =>
      refs(r).length === 1 &&
      r
        .ops("seat.report")
        .some((s) => (s.params["observed"] as { error?: string }).error === "transient"),
  );
  assert.deepEqual(refs(r)[0], ["b", null], "it went in");
  const errors = r.ops("seat.report").map((s) => s.params["observed"]) as { error?: string }[];
  assert.ok(errors.some((o) => o.error === "transient"));
  await r.adapter.onEvent(deliver("two"));
  await until(() => envs.length === 3);
  await settled();
  assert.ok(!refs(r).some(([, turn]) => turn === "end"), "in an error, or aborted: not over");
  await r.adapter.onEvent(deliver("three"));
  await until(() => refs(r).some(([, turn]) => turn === "end"));
  assert.deepEqual(refs(r).at(-1), ["b", "end"]);
  assert.deepEqual(new Set(envs), new Set(["bt1.b.secret"]));
});

// Fails if the seat's sessions are known no more once another seat is renamed: its instances are
// told anew then, with no credential. Or if one goes on being used by another instance.
test("instances told again with no credential: the one it has stays, for the same instance", async (t) => {
  const r = await rig(t, (op) => (op === "adapter.started" ? { instance: "1.1" } : {}));
  const own = launch();
  own.start.env["BATOLIN_CREDENTIAL"] = "bt1.a.secret";
  await r.adapter.onEvent({ event: "launch", ...own });
  const now = async (text: string, expectedBatches: number) => {
    await r.adapter.onEvent(deliver(text));
    await until(() => r.batches.length === expectedBatches);
    return r.batches.at(-1)?.env["BATOLIN_CREDENTIAL"];
  };
  await r.adapter.onEvent(instances(null, null));
  assert.equal(await now("one", 2), "bt1.a.secret", "as it was launched");
  await r.adapter.onEvent(instances("bt1.b.secret", "b"));
  await r.adapter.onEvent(instances(null, null));
  assert.equal(await now("two", 3), "bt1.b.secret", "as issued again");
  await until(() => refs(r).at(-1)?.[1] === "end");
  assert.deepEqual(refs(r).at(-1), ["b", "end"]);
  await r.adapter.onEvent(instances(null, null, "1.2"));
  await r.adapter.onEvent({ ...deliver("three"), instance: "1.2" });
  await until(() => r.batches.length === 4);
  assert.equal(r.batches.at(-1)?.env["BATOLIN_CREDENTIAL"], undefined, "another instance");
});
