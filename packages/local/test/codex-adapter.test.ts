// The Codex adapter's loop (adapters/codex/adapter.ts) against an in-memory link and a played
// batch runner: what it declares, how a launch and a turn batch run, and what it reports.

import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { type AdapterLink, RequestError } from "../src/adapters/claude-code/link.ts";
import type { LaunchEvent } from "../src/adapters/claude-code/types.ts";
import {
  CodexAdapter,
  type CodexOptions,
  DEFAULT_START_PROMPT,
  runInfo,
} from "../src/adapters/codex/adapter.ts";
import type { BatchOptions, BatchResult } from "../src/adapters/codex/batch.ts";
import { declaration } from "../src/adapters/codex/declaration.ts";
import { startFailure } from "../src/adapters/codex/failures.ts";
import { findRecord, readLatestContext } from "../src/adapters/codex/transcript.ts";
import { hasArgs, looksLikeHostProcess } from "../src/local/proctree.ts";
import { until } from "./helpers.ts";

const S1 = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";

const ok = (o: Partial<BatchResult> = {}): BatchResult => ({
  sessionId: S1,
  read: true,
  failure: null,
  turn: "completed",
  turnFailure: null,
  timedOut: false,
  exit: 0,
  signal: null,
  error: null,
  ...o,
});
const refused = (o: Partial<BatchResult>) => ok({ sessionId: null, read: false, turn: null, ...o });

async function rig(t: TestContext, over: Partial<CodexOptions> = {}) {
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  const logs: string[] = [];
  const batches: BatchOptions[] = [];
  let closed: () => void = () => {};
  const link: AdapterLink = {
    request: async (op, params) => {
      sent.push({ op, params });
      return op === "adapter.started" ? { instance: "1.1" } : {};
    },
    attach: async (onEvent) => {
      await onEvent({ event: "instances", instances: [], scan: [{}] });
    },
    closed: new Promise((resolve) => {
      closed = resolve;
    }),
    close: () => closed(),
  };
  const adapter = new CodexAdapter({
    connect: () => Promise.resolve(link),
    version: "0.0.0",
    pid: 1,
    log: (l) => logs.push(l),
    scanIntervalMs: 3_600_000,
    ...over,
    runBatch: async (o) => {
      batches.push(o);
      if (over.runBatch) return over.runBatch(o);
      o.onRead?.(S1);
      return ok();
    },
  });
  const running = adapter.run();
  await until(() => sent.some((s) => s.op === "adapter.sessions"));
  sent.length = 0;
  t.after(async () => {
    adapter.stop();
    await running;
  });
  const ops = (op: string) => sent.filter((s) => s.op === op).map((s) => s.params);
  const states = () =>
    ops("seat.report").map((p) => (p["observed"] as { host_state: string }).host_state);
  return { adapter, running, batches, logs, ops, states };
}

const launch = (start: Partial<LaunchEvent["start"]> = {}, resume: string | null = null) => ({
  event: "launch" as const,
  launch: "L1",
  line: "default",
  seat: "review",
  resume,
  first_launch: "L1",
  start: {
    argv: ["codex"],
    cwd: "/work",
    permission_mode: "workspace-write",
    prompt: "begin",
    env: { PATH: "/usr/bin", BATOLIN_SEAT: "review" },
    ...start,
  },
});
const ref = { line: "default", seat: "review", instance: "1.1", session_id: S1, pid: 0 };
const deliver = (id: string, mode: "turn" | "now" = "turn") => ({
  event: "deliver" as const,
  ...ref,
  mode,
  ids: [id],
  text: `batch ${id}`,
});

test("the declaration: explicit account, per batch, turn only, nothing unmeasured claimed", () => {
  const d = declaration();
  assert.equal(d.default_account, "explicit", "~/.codex only when a person takes it in");
  assert.equal(d.instances, "per_batch");
  assert.deepEqual(d.account_env, ["CODEX_HOME"]);
  assert.deepEqual(d.default_capabilities, {
    push: ["turn", "passive"],
    take: [],
    confirms: false,
  });
  assert.deepEqual(d.session_env, ["CODEX_THREAD_ID"]);
  assert.ok(d.session_env.every((v) => d.session_only_env.includes(v)));
  assert.equal(d.open_command, null);
  assert.equal(d.transcript, true);
  assert.equal(d.session_start_hint, false, "told its seat by a notice: there is no hook of ours");
});

// Fails if a running session is not known for one (its commands would then be a person's, 4.2):
// the native program's command line says nothing of npm's entry point.
test("a Codex process is recognized; its app server is not one", () => {
  const { host_process: h } = declaration();
  const is = (exe: string, args: string) =>
    looksLikeHostProcess(exe, args, h) &&
    (h.include_args === undefined || hasArgs(args, h.include_args));
  assert.ok(is("codex", "/opt/codex/bin/codex exec --json -C /work/app-server -"));
  assert.ok(is("codex", "codex"));
  assert.ok(!is("codex", "/home/a/.codex/current/bin/codex app-server --listen unix://"));
  assert.ok(!is("node", "node server.js"));
});

test("a launch: start.prompt in a new session, reported started with the id Codex gave", async (t) => {
  const r = await rig(t);
  await r.adapter.onEvent(launch({ options: { model: "some-model" } }));
  const b = r.batches[0];
  assert.deepEqual(
    [b?.exe, b?.resume, b?.prompt, b?.sandbox, b?.model, b?.env["BATOLIN_SEAT"]],
    ["codex", null, "begin", "workspace-write", "some-model", "review"],
  );
  assert.deepEqual(r.ops("adapter.started"), [
    {
      launch: "L1",
      session_id: S1,
      pid: null,
      capabilities: { push: ["turn", "passive"], confirms: false },
    },
  ]);
  assert.equal(r.adapter.instances()[0]?.instance, "1.1");
  await until(() => r.states().length === 2);
  assert.deepEqual(r.states(), ["working", "idle"]);
  assert.deepEqual(r.ops("seat.report").at(-1)?.["observed"], {
    host_status: "idle",
    host_state: "idle",
    turn: "end",
  });
});

// Fails if a seat's own endpoint is not let through its batches' sandbox, or a later batch goes on
// with one that the local process has said is gone or another now.
test("the seat's own endpoint: the launch's, then what the instances say", async (t) => {
  const r = await rig(t);
  const at = (seat_socket: string | null) => ({ ...launch(), seat_socket });
  await r.adapter.onEvent(at("/data/s/1.sock"));
  await r.adapter.onEvent(deliver("m1"));
  await until(() => r.batches.length === 2 && r.states().at(-1) === "idle");
  const { event: _, ...said } = at("/data/s/2.sock");
  await r.adapter.onEvent({ event: "instances", instances: [{ ...ref, launch: said }], scan: [] });
  await r.adapter.onEvent(deliver("m2"));
  await until(() => r.batches.length === 3 && r.states().at(-1) === "idle");
  const none = { ...said, seat_socket: null };
  await r.adapter.onEvent({ event: "instances", instances: [{ ...ref, launch: none }], scan: [] });
  await r.adapter.onEvent(deliver("m3"));
  await until(() => r.batches.length === 4 && r.states().at(-1) === "idle");
  assert.deepEqual(
    r.batches.map((b) => b.socket),
    ["/data/s/1.sock", "/data/s/1.sock", "/data/s/2.sock", null],
  );
  const d = declaration();
  assert.deepEqual(d.seat_socket_modes, ["read-only", "workspace-write"]);
  assert.ok(d.start_options?.includes("batolin_socket"));
});

// Fails if a new endpoint told of while a batch runs ends that batch, changes it or has it run
// twice; or if the batch after it goes on with the old one.
test("a new endpoint while a batch runs: that one goes on, the next has the new one", async (t) => {
  const ends: (() => void)[] = [];
  const r = await rig(t, {
    runBatch: async (o) => {
      o.onRead?.(S1);
      if (r.batches.length === 2) await new Promise<void>((done) => ends.push(done));
      return ok();
    },
  });
  await r.adapter.onEvent({ ...launch(), seat_socket: "/data/s/1.sock" });
  await until(() => r.states().at(-1) === "idle");
  await r.adapter.onEvent(deliver("m1"));
  await until(() => ends.length === 1);
  const { event: _, ...said } = { ...launch(), seat_socket: "/data/s/2.sock" };
  await r.adapter.onEvent({ event: "instances", instances: [{ ...ref, launch: said }], scan: [] });
  await r.adapter.onEvent(deliver("m2"));
  const [, running] = r.batches;
  assert.equal(r.batches.length, 2, "the next waits for it");
  assert.deepEqual([running?.signal?.aborted, running?.socket], [false, "/data/s/1.sock"]);
  ends[0]?.();
  await until(() => r.batches.length === 3);
  assert.deepEqual([r.batches[2]?.socket, r.batches[2]?.prompt], ["/data/s/2.sock", "batch m2"]);
  await until(() => r.states().at(-1) === "idle");
});

// Fails if a Codex that gives up at the start with a profile of batolin's is not said to maybe not
// take it, with the way out; or one without, or that failed for a reason known, is.
test("refused with a profile: that it may be the profile, and what to set", async (t) => {
  let result = refused({ failure: "not_started", error: "Error: no", exit: 1 });
  const r = await rig(t, { runBatch: async () => result });
  const said = async (seat_socket: string | null) => {
    await r.adapter.onEvent({ ...launch(), seat_socket });
    const p = r.ops("adapter.failed").at(-1);
    return [p?.["code"], /batolin_socket to deny/.test(String(p?.["reason"]))];
  };
  assert.deepEqual(await said("/data/s/1.sock"), ["bad_start", true]);
  assert.deepEqual(await said(null), ["not_started", false]);
  // As Codex 0.179.0 says it of a profile it does not take, by way of the classes of failures.
  const f = startFailure("Error: permissions profile `batolin_ab12` cannot extend `:x`\n", 1);
  assert.equal(f.code, "bad_start");
  result = refused({ failure: f.code, error: f.reason, exit: 1 });
  assert.deepEqual(await said("/data/s/1.sock"), ["bad_start", true]);
  result = refused({ failure: "bad_start", error: "error: unexpected argument", exit: 2 });
  assert.deepEqual(await said("/data/s/1.sock"), ["bad_start", false]);
  result = refused({ failure: "not_started", error: "spawn codex ENOENT", exit: null });
  assert.deepEqual(await said("/data/s/1.sock"), ["not_started", false]);
  result = refused({ failure: "not_logged_in", error: "no login", exit: 1 });
  assert.deepEqual(await said("/data/s/1.sock"), ["not_logged_in", false]);
});

test("a blank start.prompt, which exec refuses, is batolin's own", async (t) => {
  const r = await rig(t);
  await r.adapter.onEvent(launch({ prompt: " \n" }));
  assert.equal(r.batches[0]?.prompt, DEFAULT_START_PROMPT);
});

test("a launch that began no turn fails with its class; one that cannot run runs nothing", async (t) => {
  const r = await rig(t, {
    runBatch: async () => refused({ failure: "bad_resume", error: "no rollout found" }),
  });
  await r.adapter.onEvent(launch({}, S1));
  assert.deepEqual(r.ops("adapter.failed"), [
    { launch: "L1", reason: "no rollout found", code: "bad_resume" },
  ]);
  assert.deepEqual(r.adapter.instances(), []);
  await r.adapter.onEvent(launch({ permission_mode: "yolo" }));
  await r.adapter.onEvent(launch({ argv: ["codex", "exec"] }));
  await r.adapter.onEvent(launch({}, "my session"));
  assert.deepEqual(
    r.ops("adapter.failed").map((p) => p["code"]),
    ["bad_resume", "bad_start", "bad_start", "bad_resume"],
  );
  assert.equal(r.batches.length, 1);
});

// Fails if a resume an error of the adapter's own broke off leaves its session as running: every
// later one would be refused as still_running, until the adapter starts anew.
test("a resume that throws can be tried again", async (t) => {
  let broken = true;
  const r = await rig(t, {
    runBatch: async () => {
      if (broken) throw new TypeError("no such thing");
      return refused({ failure: "bad_resume", error: "no rollout found" });
    },
  });
  await assert.rejects(r.adapter.onEvent(launch({}, S1)), /no such thing/);
  broken = false;
  await r.adapter.onEvent(launch({}, S1));
  assert.deepEqual(
    r.ops("adapter.failed").map((p) => p["code"]),
    ["bad_resume"],
  );
});

test("turn batches resume the session one at a time, in order; other modes are refused", async (t) => {
  const release: (() => void)[] = [];
  const r = await rig(t, {
    runBatch: async (o) => {
      o.onRead?.(S1);
      if (o.resume !== null) await new Promise<void>((res) => release.push(res));
      return ok();
    },
  });
  await r.adapter.onEvent(launch());
  await r.adapter.onEvent(deliver("m1"));
  await r.adapter.onEvent(deliver("m2"));
  await until(() => release.length === 1);
  assert.deepEqual(
    r.batches.slice(1).map((b) => [b.resume, b.prompt, b.sandbox]),
    [[S1, "batch m1", "workspace-write"]],
    "the second waits",
  );
  release[0]?.();
  await until(() => release.length === 2);
  assert.equal(r.batches[2]?.prompt, "batch m2");
  release[1]?.();
  assert.equal(r.ops("inbox.ack").length, 0);
  await r.adapter.onEvent(deliver("m3", "now"));
  assert.deepEqual(r.ops("inbox.ack")[0], {
    line: "default",
    seat: "review",
    instance: "1.1",
    ids: ["m3"],
    stage: "failed",
    reason: "mode_not_supported",
  });
});

// Fails if a batch that starts right after another is told of late or not at all (the seat then
// shows idle while it works), or in the same millisecond as the end before it.
test("one batch after another: busy again at once, and later than the end", async (t) => {
  const release: (() => void)[] = [];
  const r = await rig(t, {
    now: () => 1_000,
    runBatch: async (o) => {
      o.onRead?.(S1);
      if (o.resume !== null) await new Promise<void>((res) => release.push(res));
      return ok();
    },
  });
  await r.adapter.onEvent(launch());
  await r.adapter.onEvent(deliver("m1"));
  await r.adapter.onEvent(deliver("m2"));
  await until(() => release.length === 1);
  release[0]?.();
  await until(() => release.length === 2);
  assert.equal(r.states().at(-1), "working");
  const seqs = r.ops("seat.report").map((p) => p["seq"] as number);
  assert.deepEqual(
    seqs,
    [...new Set(seqs)].sort((a, b) => a - b),
  );
  release[1]?.();
});

test("a missing login: the command a person runs, for that account", async (t) => {
  const r = await rig(t, {
    runBatch: async () => refused({ failure: "not_logged_in", error: "Codex is not logged in" }),
  });
  await r.adapter.onEvent(launch({ env: { CODEX_HOME: "/home/alice/it's" } }));
  assert.deepEqual(r.ops("adapter.failed")[0], {
    launch: "L1",
    code: "not_logged_in",
    reason: "Codex is not logged in: run CODEX_HOME='/home/alice/it'\\''s' codex login",
  });
});

test("a batch Codex did not take is acked failed; one whose turn failed is not", async (t) => {
  let next: BatchResult = ok();
  const r = await rig(t, {
    runBatch: async (o) => {
      if (next.read) o.onRead?.(S1);
      return next;
    },
  });
  await r.adapter.onEvent(launch());
  next = ok({ turn: "failed", turnFailure: "quota", error: "You've hit your usage limit." });
  await r.adapter.onEvent(deliver("m1"));
  await until(() => r.logs.some((l) => l.includes("turn failed, quota")));
  assert.equal(r.ops("inbox.ack").length, 0, "taken: it must not be sent again");
  const ended = () => r.ops("seat.report").at(-1)?.["observed"] as Record<string, unknown>;
  assert.deepEqual([ended()["turn"], ended()["error"]], ["end", "quota"]);
  next = ok({ turn: null, exit: 1 });
  await r.adapter.onEvent(deliver("m1b"));
  await until(() => r.logs.some((l) => l.includes("the turn did not end")));
  assert.deepEqual([ended()["turn"], ended()["error"]], ["end", "unknown"], "interrupted");
  const reports = r.ops("seat.report").length;
  next = refused({ failure: "not_started", error: "Codex is not logged in" });
  await r.adapter.onEvent(deliver("m2"));
  await until(() => r.ops("inbox.ack").length === 1);
  assert.deepEqual(r.ops("inbox.ack")[0]?.["reason"], "not_started");
  assert.equal(r.ops("inbox.ack")[0]?.["stage"], "failed");
  // The session open, its turn not seen to begin: it may have the text. Not sent again.
  next = refused({ failure: "not_started", sessionId: S1, exit: 1 });
  await r.adapter.onEvent(deliver("m3"));
  await until(() => r.ops("inbox.ack").length === 2);
  const third = r.ops("inbox.ack")[1];
  assert.deepEqual([third?.["stage"], third?.["reason"]], ["unconfirmed", "interrupted"]);
  // Unless Codex said why it did not take it.
  next = refused({ failure: "bad_resume", sessionId: S1, exit: 1 });
  await r.adapter.onEvent(deliver("m4"));
  await until(() => r.ops("inbox.ack").length === 3);
  assert.equal(r.ops("inbox.ack")[2]?.["stage"], "failed");
  await until(() => r.states().at(-1) === "idle" && r.ops("seat.report").length > reports);
  assert.equal("turn" in ended(), false, "no turn began, none ended");
});

// Fails if a scan claims to have listed an account in full, which would end what it leaves out.
test("a scan lists the sessions under their account, and no account in full", async (t) => {
  const r = await rig(t);
  await r.adapter.onEvent(launch({ env: { CODEX_HOME: "/home/alice/.codex-work" } }));
  await r.adapter.scanOnce();
  assert.deepEqual(r.ops("adapter.sessions").at(-1), {
    sessions: [
      {
        session_id: S1,
        pid: null,
        name: null,
        status: null,
        state: null,
        host_env: { CODEX_HOME: "/home/alice/.codex-work" },
        cwd: "/work",
      },
    ],
    listed: [],
  });
});

test("after a reconnect a session goes on as it was launched", async (t) => {
  const r = await rig(t);
  const { event: _, ...launched } = launch();
  await r.adapter.onEvent({ event: "instances", instances: [{ ...ref, launch: launched }] });
  await r.adapter.onEvent(deliver("m1"));
  assert.deepEqual([r.batches[0]?.resume, r.batches[0]?.cwd], [S1, "/work"]);
});

test("stop ends the instance's batch; stopping the adapter waits for its batches", async (t) => {
  let ended = 0;
  const r = await rig(t, {
    runBatch: (o) =>
      new Promise((res) => {
        o.onRead?.(S1);
        o.signal?.addEventListener("abort", () =>
          setTimeout(() => {
            ended += 1;
            res(ok({ turn: null, exit: 1 }));
          }, 30),
        );
      }),
  });
  void r.adapter.onEvent(launch());
  await until(() => r.adapter.instances().length === 1);
  await r.adapter.onEvent({ event: "stop", ...ref });
  assert.equal(r.ops("adapter.exited").length, 1);
  await until(() => ended === 1);
  void r.adapter.onEvent(launch());
  await until(() => r.batches.length === 2);
  r.adapter.stop();
  await r.running;
  assert.equal(ended, 2);
});

test("runInfo: the recorded codex for the bare name only; a path as written", () => {
  const { start } = launch();
  const bare = runInfo(start, "/opt/codex/bin/codex");
  assert.ok(typeof bare === "object");
  assert.equal(bare.exe, "/opt/codex/bin/codex");
  assert.equal(bare.env["PATH"], "/opt/codex/bin:/usr/bin");
  const path = runInfo({ ...start, argv: ["/x/codex", "--oss"] }, "/opt/codex/bin/codex");
  assert.ok(typeof path === "object");
  assert.deepEqual([path.exe, path.extraArgs], ["/x/codex", ["--oss"]]);
  assert.equal(runInfo({ ...start, argv: [] }), "start.argv is empty");
});

// Fails if the adapter keeps an error of its own to itself: the link would not report the launch
// failed (adapter-wire.test.ts), and the seat would stay stopped with nothing said.
test("what it throws at a launch goes to the link", async (t) => {
  const r = await rig(t);
  await assert.rejects(r.adapter.onEvent({ ...launch(), start: null } as never), TypeError);
});

// Fails if what a message's batch throws ends the adapter, and its other seats' turns with it (#919);
// if the message is not told to have failed; or if one the session had is sent again.
test("a batch that throws: failed before the session has its message, not after", async (t) => {
  const r = await rig(t, {
    runBatch: async (o) => {
      if (o.prompt === "batch before") throw new Error("lost");
      o.onRead?.(S1);
      if (o.prompt === "batch after") throw new Error("lost");
      return ok();
    },
  });
  await r.adapter.onEvent(launch());
  for (const id of ["before", "after", "m3"]) await r.adapter.onEvent(deliver(id));
  await until(() => r.batches.length === 4);
  const acks = r.ops("inbox.ack").map((p) => [p["ids"], p["stage"], p["reason"]]);
  assert.deepEqual(acks, [[["before"], "failed", "not_started"]]);
});

test("context signals: reads rollout token_count on scan (restart backfill) and after a batch ends", async (t) => {
  const codexHome = realpathSync(mkdtempSync(join(tmpdir(), "bl-codex-ctx-")));
  t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  const dayDir = join(codexHome, "sessions", "2026", "12", "31");
  mkdirSync(dayDir, { recursive: true });
  const rolloutPath = join(dayDir, `rollout-2026-12-31T03-00-00-${S1}.jsonl`);
  const tc = (input: number, output: number, window: number) =>
    `${JSON.stringify({
      timestamp: "2026-12-31T03:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: {
            input_tokens: input,
            cached_input_tokens: 4_000,
            output_tokens: output,
            total_tokens: input + output,
          },
          model_context_window: window,
        },
      },
    })}\n`;
  writeFileSync(rolloutPath, tc(54_869, 5, 258_400));

  const r = await rig(t);
  await r.adapter.onEvent({
    event: "instances",
    instances: [
      {
        ...ref,
        launch: {
          ...launch({
            env: { PATH: "/usr/bin", CODEX_HOME: codexHome, BATOLIN_SEAT: "review" },
          }),
          seat_socket: null,
        },
      },
    ],
    scan: [{}],
  });
  await r.adapter.scanOnce();
  const ctxReports = () =>
    r
      .ops("seat.report")
      .map((p) => p["observed"] as Record<string, unknown>)
      .filter((o) => "context_window" in o);
  assert.deepEqual(ctxReports(), [
    {
      context_window: {
        used_percentage: 21.2,
        context_window_size: 258_400,
        used_tokens: 54_874,
        source: "rollout",
      },
    },
  ]);
  // Unchanged rollout produces no redundant report.
  await r.adapter.scanOnce();
  assert.equal(ctxReports().length, 1);
  // Newer rollout line picked up on scan/batch.
  appendFileSync(rolloutPath, tc(129_200, 0, 258_400));
  await r.adapter.scanOnce();
  assert.deepEqual(ctxReports().at(-1), {
    context_window: {
      used_percentage: 50,
      context_window_size: 258_400,
      used_tokens: 129_200,
      source: "rollout",
    },
  });
});

test("context signals: unchanged >16 MiB unpacked zstd rollout is read at most once across scans", async (t) => {
  const codexHome = realpathSync(mkdtempSync(join(tmpdir(), "bl-codex-zst-big-")));
  t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  const dayDir = join(codexHome, "sessions", "2026", "12", "31");
  mkdirSync(dayDir, { recursive: true });
  const zstPath = join(dayDir, `rollout-2026-12-31T03-00-00-${S1}.jsonl.zst`);
  const oversizedZst = zstdCompressSync(Buffer.alloc(17 * 1024 * 1024, "x"));
  assert.ok(oversizedZst.length < 16 * 1024 * 1024);
  writeFileSync(zstPath, oversizedZst);

  let finds = 0;
  let readCalls = 0;
  let actualReads = 0;
  let unchangedHits = 0;
  const r = await rig(t, {
    findRecord: async (home, id) => {
      finds++;
      return findRecord(home, id);
    },
    readLatestContext: async (rec, cached) => {
      readCalls++;
      const res = await readLatestContext(rec, cached);
      if (res?.unchanged) unchangedHits++;
      else actualReads++;
      return res;
    },
  });
  await r.adapter.onEvent({
    event: "instances",
    instances: [
      {
        ...ref,
        launch: {
          ...launch({
            env: { PATH: "/usr/bin", CODEX_HOME: codexHome, BATOLIN_SEAT: "review" },
          }),
          seat_socket: null,
        },
      },
    ],
    scan: [{}],
  });

  const ctxReports = () =>
    r
      .ops("seat.report")
      .map((p) => p["observed"] as Record<string, unknown>)
      .filter((o) => "context_window" in o);

  // Scan 1: finds once, attempts decompression once (fails >16 MiB cap), caches stat without re-walking.
  await r.adapter.scanOnce();
  assert.deepEqual([finds, readCalls, actualReads, unchangedHits], [1, 1, 1, 0]);
  assert.equal(ctxReports().length, 0);

  // Scans 2 & 3: cached stat matches -> zero extra findRecord walks and zero re-reads/decompressions.
  await r.adapter.scanOnce();
  await r.adapter.scanOnce();
  assert.deepEqual([finds, readCalls, actualReads, unchangedHits], [1, 3, 1, 2]);
  assert.equal(ctxReports().length, 0);

  const tc = (used: number, window: number) =>
    `${JSON.stringify({
      timestamp: "2026-12-31T03:05:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: used, output_tokens: 0, total_tokens: used },
          model_context_window: window,
        },
      },
    })}\n`;

  // Once modified on disk, the cache invalidates and the updated rollout is read and reported.
  writeFileSync(zstPath, zstdCompressSync(Buffer.from(tc(129_200, 258_400))));
  await r.adapter.scanOnce();
  assert.deepEqual([finds, actualReads], [1, 2]);
  assert.deepEqual(ctxReports(), [
    {
      context_window: {
        used_percentage: 50,
        context_window_size: 258_400,
        used_tokens: 129_200,
        source: "rollout",
      },
    },
  ]);

  // Rotation (.jsonl.zst removed and replaced with .jsonl) still re-resolves cleanly.
  rmSync(zstPath);
  writeFileSync(join(dayDir, `rollout-2026-12-31T03-10-00-${S1}.jsonl`), tc(206_720, 258_400));
  await r.adapter.scanOnce();
  assert.equal(finds, 2);
  assert.deepEqual(ctxReports().at(-1), {
    context_window: {
      used_percentage: 80,
      context_window_size: 258_400,
      used_tokens: 206_720,
      source: "rollout",
    },
  });
});

test("context signals: instance switch backfills unchanged rollout, not_allowed resets on reconnect, and batchDone reports context", async (t) => {
  const codexHome = realpathSync(mkdtempSync(join(tmpdir(), "bl-codex-ctx-reg-")));
  t.after(() => rmSync(codexHome, { recursive: true, force: true }));
  const dayDir = join(codexHome, "sessions", "2026", "12", "31");
  mkdirSync(dayDir, { recursive: true });
  const rolloutPath = join(dayDir, `rollout-2026-12-31T03-00-00-${S1}.jsonl`);
  const tc = (used: number, window: number) =>
    `${JSON.stringify({
      timestamp: "2026-12-31T03:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: used, output_tokens: 0, total_tokens: used },
          model_context_window: window,
        },
      },
    })}\n`;
  writeFileSync(rolloutPath, tc(51_680, 258_400));

  const sent: { op: string; params: Record<string, unknown> }[] = [];
  let rejectContext = true;
  let closed: () => void = () => {};
  const link: AdapterLink = {
    request: async (op, params) => {
      sent.push({ op, params });
      if (
        op === "seat.report" &&
        rejectContext &&
        "context_window" in (params["observed"] as Record<string, unknown>)
      ) {
        throw new RequestError("not_allowed", "an adapter does not report observed.context_window");
      }
      return op === "adapter.started" ? { instance: "1.1" } : {};
    },
    attach: async (onEvent) => {
      await onEvent({
        event: "instances",
        instances: [
          {
            ...ref,
            launch: {
              ...launch({
                env: { PATH: "/usr/bin", CODEX_HOME: codexHome, BATOLIN_SEAT: "review" },
              }),
              seat_socket: null,
            },
          },
        ],
        scan: [{}],
      });
    },
    closed: new Promise((resolve) => {
      closed = resolve;
    }),
    close: () => closed(),
  };
  const adapter = new CodexAdapter({
    connect: () => Promise.resolve(link),
    version: "0.0.0",
    pid: 1,
    log: () => {},
    scanIntervalMs: 3_600_000,
    runBatch: async (o) => {
      o.onRead?.(S1);
      appendFileSync(rolloutPath, tc(129_200, 258_400));
      return ok();
    },
  });
  const running = adapter.run();
  t.after(async () => {
    adapter.stop();
    await running;
  });
  await until(() => sent.some((s) => s.op === "adapter.sessions"));
  const ctxSent = () =>
    sent.filter(
      (s) =>
        s.op === "seat.report" &&
        "context_window" in (s.params["observed"] as Record<string, unknown>),
    );
  // First scan hit not_allowed -> latched; subsequent scan emits no extra context_window report.
  const afterFirst = ctxSent().length;
  await adapter.scanOnce();
  assert.equal(ctxSent().length, afterFirst);

  // Reconnect (`instances`) clears contextUnsupported so next scan reports cleanly.
  rejectContext = false;
  sent.length = 0;
  await adapter.onEvent({
    event: "instances",
    instances: [
      {
        ...ref,
        launch: {
          ...launch({
            env: { PATH: "/usr/bin", CODEX_HOME: codexHome, BATOLIN_SEAT: "review" },
          }),
          seat_socket: null,
        },
      },
    ],
    scan: [{}],
  });
  await adapter.scanOnce();
  assert.equal(ctxSent().length, 1);
  assert.equal(ctxSent()[0]?.params["instance"], "1.1");

  // Same session_id reassigned to a new instance (1.2) clears cache and backfills unchanged file.
  await adapter.onEvent({
    event: "assigned",
    line: "default",
    seat: "review",
    instance: "1.2",
    session_id: S1,
    pid: 0,
  });
  await adapter.scanOnce();
  assert.equal(ctxSent().length, 2);
  assert.equal(ctxSent()[1]?.params["instance"], "1.2");
  assert.deepEqual(ctxSent()[1]?.params["observed"], {
    context_window: {
      used_percentage: 20,
      context_window_size: 258_400,
      used_tokens: 51_680,
      source: "rollout",
    },
  });

  // batchDone triggers reportContext automatically without waiting for scanOnce.
  await adapter.onEvent({ ...deliver("m1"), instance: "1.2" });
  await until(() => ctxSent().length === 3);
  assert.deepEqual(ctxSent()[2]?.params["observed"], {
    context_window: {
      used_percentage: 50,
      context_window_size: 258_400,
      used_tokens: 129_200,
      source: "rollout",
    },
  });
});
