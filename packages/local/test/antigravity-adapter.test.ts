// The Antigravity adapter's loop against an in-memory link: what it reports and claims on a scan
// (4.11 "Antigravity", 4.14). Ids and titles are fictional; nothing under ~/.gemini is read.

import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  AntigravityAdapter,
  type AntigravityOptions,
  DEFAULT_START_PROMPT,
  observedOf,
} from "../src/adapters/antigravity/adapter.ts";
import type { BatchOptions, BatchResult } from "../src/adapters/antigravity/batch.ts";
import { APP_DIR, CLI_DIR, type Listing } from "../src/adapters/antigravity/discover.ts";
import type { Conversation } from "../src/adapters/antigravity/summaries.ts";
import {
  parseAntigravityContextLine,
  readLatestContext,
} from "../src/adapters/antigravity/transcript.ts";
import {
  type AdapterEvent,
  type AdapterLink,
  RequestError,
} from "../src/adapters/claude-code/link.ts";
import type { LaunchEvent } from "../src/adapters/claude-code/types.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { until } from "./helpers.ts";

const C1 = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const C2 = "7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";
const C3 = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const C4 = "d0d0d0d0-1111-4222-8333-444455556666";
const C5 = "e0e0e0e0-1111-4222-8333-444455556666";

function conv(id: string, title: string, extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title,
    status: "CASCADE_RUN_STATUS_IDLE",
    notFullyIdle: false,
    killed: false,
    appDataDir: CLI_DIR,
    lastModified: "2026-12-14 21:53:00",
    workspace: realpathSync(tmpdir()),
    ...extra,
  };
}

/** An adapter on a fake link that records requests; `answer` decides each reply. */
async function rig(
  answer: (op: string, params: Record<string, unknown>) => unknown,
  now: () => number = Date.now,
  over: Partial<AntigravityOptions> = {},
  /** Events at attach, after `instances` and before the first scan; and its listing. */
  start: { events?: AdapterEvent[]; listing?: Listing } = {},
) {
  const sent: { op: string; params: Record<string, unknown> }[] = [];
  let closed: () => void = () => {};
  const link: AdapterLink = {
    request: async (op, params) => {
      sent.push({ op, params });
      return answer(op, params);
    },
    attach: async (onEvent) => {
      await onEvent({ event: "instances", instances: [], scan: [{}] });
      for (const e of start.events ?? []) await onEvent(e);
    },
    closed: new Promise((resolve) => {
      closed = resolve;
    }),
    close: () => closed(),
  };
  let listing: Listing = start.listing ?? { listed: true, conversations: [] };
  const logs: string[] = [];
  const adapter = new AntigravityAdapter({
    connect: async () => link,
    geminiDir: "/nonexistent/.gemini",
    list: () => listing,
    version: "0.0.0",
    pid: 1,
    scanIntervalMs: 3_600_000,
    now,
    log: (l) => logs.push(l),
    // Never the real `agy usage`: it goes online, and may use quota.
    runUsage: async () => null,
    ...over,
  });
  const running = adapter.run();
  // The first scan runs as soon as it attached; wait for it to finish before clearing the record.
  await until(() => sent.some((s) => s.op === "adapter.sessions"));
  await adapter.scanOnce();
  sent.length = 0;
  return {
    adapter,
    sent,
    logs,
    set: (l: Listing) => {
      listing = l;
    },
    done: async () => {
      adapter.stop();
      await running;
    },
  };
}

// Fails if a session is reported with a pid, a killed conversation is reported, an app
// conversation gets a host_id (only `agy --conversation` attaches, 4.11), a conversation neither
// titled `<line>:<seat>` nor the adapter's is reported (its title would leave this process), or
// `listed` does not name the one environment.
test("adapter.sessions: seat titles only, no pid, killed left out, host_id for the CLI's", async () => {
  const r = await rig(() => ({ instance: "1.1" }));
  r.set({
    listed: true,
    conversations: [
      conv(C1, "default:fe"),
      conv(C2, "default:be", {
        ...{ appDataDir: APP_DIR, status: "CASCADE_RUN_STATUS_RUNNING" },
        workspace: "",
      }),
      conv(C3, "default:qa", { killed: true }),
      conv(C4, ""),
      conv(C5, "Fix the login page", { appDataDir: APP_DIR }),
    ],
  });
  await r.adapter.scanOnce();
  const sessions = r.sent.find((s) => s.op === "adapter.sessions")?.params;
  assert.deepEqual(sessions, {
    sessions: [
      {
        session_id: C1,
        pid: null,
        name: "default:fe",
        status: "CASCADE_RUN_STATUS_IDLE",
        state: null,
        host_env: {},
        host_id: C1,
        cwd: realpathSync(tmpdir()),
      },
      // Its index names no workspace: none is told.
      {
        session_id: C2,
        pid: null,
        name: "default:be",
        status: "CASCADE_RUN_STATUS_RUNNING",
        state: null,
        host_env: {},
      },
    ],
    listed: [{}],
  });
  assert.ok(!JSON.stringify(r.sent).includes("Fix the login page"));
  assert.deepEqual(
    r.sent.filter((s) => s.op === "adapter.claim").map((s) => s.params),
    [C1, C2].map((id, i) => ({
      line: "default",
      seat: ["fe", "be"][i],
      session_id: id,
      pid: null,
      host_env: {},
      // C1 is the CLI's (it can be woken for a turn); C2 the app's (passive only, 4.11).
      capabilities: { push: i === 0 ? ["turn"] : [], confirms: false },
    })),
  );
  await r.done();
});

// Fails if the report grows with the conversations nobody claims: twenty thousand of them (agy -p
// makes one per batch) and one titled as a seat must still make a small report and a claim, far
// under the protocol's frame limit.
test("many unrelated conversations: a small report, the seat still claimed", async () => {
  const r = await rig(() => ({ instance: "1.1" }));
  const many = Array.from({ length: 20_000 }, (_, i) =>
    conv(`00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`, `Summary number ${i}`),
  );
  r.set({ listed: true, conversations: [...many, conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  const report = r.sent.find((s) => s.op === "adapter.sessions")?.params;
  assert.deepEqual(
    ((report?.["sessions"] ?? []) as { session_id: string }[]).map((s) => s.session_id),
    [C1],
  );
  assert.ok(JSON.stringify(report).length < 1024, `${JSON.stringify(report).length} bytes`);
  assert.deepEqual(
    r.adapter.instances().map((i) => i.session_id),
    [C1],
  );
  await r.done();
});

// Fails if a claimed conversation renamed away from its seat's name is no longer reported: the
// local process must see the rename to let it leave the seat (4.2), and an empty title as none.
test("a claimed conversation renamed is still reported", async () => {
  const r = await rig(() => ({ instance: "1.1" }));
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  for (const [title, name] of [
    ["Notes on the release", "Notes on the release"],
    ["", null],
  ] as const) {
    r.sent.length = 0;
    r.set({ listed: true, conversations: [conv(C1, title)] });
    await r.adapter.scanOnce();
    const report = r.sent.find((s) => s.op === "adapter.sessions")?.params;
    assert.deepEqual(
      ((report?.["sessions"] ?? []) as { session_id: string; name: string | null }[]).map((s) => [
        s.session_id,
        s.name,
      ]),
      [[C1, name]],
    );
  }
  await r.done();
});

// Fails if an index that cannot be read is logged at every scan (every 5 s) instead of once
// until the reason changes or it is read again.
test("an unreadable index is logged once until it changes", async () => {
  const r = await rig(() => null);
  const broken: Listing = { listed: false, error: "antigravity/conversation_summaries.db: locked" };
  r.set(broken);
  for (let i = 0; i < 3; i++) await r.adapter.scanOnce();
  r.set({ listed: false, error: "antigravity/conversation_summaries.db: disk I/O error" });
  await r.adapter.scanOnce();
  r.set({ listed: true, conversations: [] });
  await r.adapter.scanOnce();
  r.set(broken);
  await r.adapter.scanOnce();
  assert.deepEqual(
    r.logs.filter((l) => l.startsWith("conversations not listed")).map((l) => l.split(": ").pop()),
    ["locked", "disk I/O error", "locked"],
  );
  await r.done();
});

// Fails if a scan asked for while one runs returns before that one is done (a caller would read
// the state before the scan it waited for).
test("a scan asked for while one runs waits for it", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let held = false;
  const r = await rig(async (op) => {
    if (op === "adapter.sessions" && held) await gate;
    return { instance: "1.1" };
  });
  held = true;
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  const first = r.adapter.scanOnce();
  let joinedDone = false;
  const joined = r.adapter.scanOnce().then(() => {
    joinedDone = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(joinedDone, false, "not before the running scan is done");
  release();
  await Promise.all([first, joined]);
  assert.deepEqual(
    r.adapter.instances().map((i) => i.session_id),
    [C1],
  );
  await r.done();
});

// Fails if a listing that could not be read is reported as listed (the local process would end
// every instance it misses), or conversations are claimed from it.
test("an unreadable index: nothing listed, nothing claimed", async () => {
  const r = await rig(() => null);
  r.set({ listed: false, error: "antigravity/conversation_summaries.db: disk I/O error" });
  await r.adapter.scanOnce();
  assert.deepEqual(r.sent, [{ op: "adapter.sessions", params: { sessions: [], listed: [] } }]);
  await r.done();
});

// Fails if a refused claim (taken: the seat has a live instance) is not tried again at the next
// scan, or is logged at every scan instead of once.
test("a refused claim: tried again each scan, logged once", async () => {
  const r = await rig((op) => {
    if (op === "adapter.claim") throw new RequestError("taken", "fe has a live instance");
    return null;
  });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  for (let i = 0; i < 3; i++) await r.adapter.scanOnce();
  assert.equal(r.sent.filter((s) => s.op === "adapter.claim").length, 3);
  assert.equal(r.logs.filter((l) => l.includes(`claim ${C1}`)).length, 1);
  assert.deepEqual(r.adapter.instances(), []);
  await r.done();
});

// Fails if a conversation's row is not mapped as 4.11 says: running, busy or canceling working;
// idle with work left in the background (not_fully_idle) busy, no turn running; idle with none idle; and a
// status batolin does not know not reported at all (no guess).
test("observedOf: the host's run status to the observed one", () => {
  const busy = { host_status: "busy", host_state: "working" };
  for (const status of [
    "CASCADE_RUN_STATUS_RUNNING",
    "CASCADE_RUN_STATUS_BUSY",
    "CASCADE_RUN_STATUS_CANCELING",
  ]) {
    assert.deepEqual(observedOf({ status, notFullyIdle: false }), busy, status);
  }
  // Told apart from a turn that runs: it may be the conversation's own wait for its messages.
  assert.deepEqual(observedOf({ status: "CASCADE_RUN_STATUS_IDLE", notFullyIdle: true }), {
    host_status: "busy",
    host_state: "idle",
  });
  assert.deepEqual(observedOf({ status: "CASCADE_RUN_STATUS_IDLE", notFullyIdle: false }), {
    host_status: "idle",
    host_state: "idle",
  });
  for (const status of ["", "CASCADE_RUN_STATUS_UNSPECIFIED", "idle"]) {
    assert.equal(observedOf({ status, notFullyIdle: false }), null, status);
  }
});

// Fails if an instance's state is reported at every scan instead of when it changes (and again
// once the full report is due), or a refused report (the instance ended) keeps being sent.
test("seat.report: on change, and when a full report is due", async () => {
  let now = 1_765_000_000_000;
  const r = await rig(
    (op) => (op === "adapter.claim" ? { instance: "1.1" } : null),
    () => now,
  );
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  const reports = () =>
    r.sent.filter((s) => s.op === "seat.report").map((s) => s.params["observed"]);
  await r.adapter.scanOnce(); // claims
  await r.adapter.scanOnce(); // reports idle
  await r.adapter.scanOnce(); // unchanged: nothing
  assert.deepEqual(reports(), [{ host_status: "idle", host_state: "idle" }]);
  r.set({
    listed: true,
    conversations: [conv(C1, "default:fe", { status: "CASCADE_RUN_STATUS_RUNNING" })],
  });
  await r.adapter.scanOnce();
  assert.equal(reports().length, 2);
  now += 61_000;
  await r.adapter.scanOnce();
  assert.equal(reports().length, 3, "again once due");
  await r.done();
});

// Fails if a stop leaves the instance's running batch going, or does not report the instance
// exited (4.8): nothing of a per_batch instance runs between batches, so a stopped one is gone.
test("stop: the running batch ended, the instance reported exited", async () => {
  let aborted = false;
  let markStarted: () => void = () => {};
  const started = new Promise<void>((r) => {
    markStarted = r;
  });
  const runBatch = (o: BatchOptions) =>
    new Promise<BatchResult>((resolve) => {
      o.onInit?.(C1, null);
      markStarted();
      o.signal?.addEventListener("abort", () => {
        aborted = true;
        resolve({
          conversationId: C1,
          status: null,
          exit: null,
          signal: "SIGTERM",
          timedOut: false,
          error: null,
        });
      });
    });
  const r = await rig((op) => (op === "adapter.claim" ? { instance: "1.1" } : null), Date.now, {
    runBatch,
  });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  const ref = { line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 };
  void r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "x" });
  await started;
  await r.adapter.onEvent({ event: "stop", ...ref });
  await until(() => aborted);
  assert.equal(aborted, true, "the batch was ended");
  assert.deepEqual(
    r.sent.filter((s) => s.op === "adapter.exited").map((s) => s.params),
    [{ line: "default", seat: "fe", instance: "1.1" }],
  );
  assert.deepEqual(r.adapter.instances(), []);
  await r.done();
});

// Fails if a CLI conversation without a workspace there (none in the index, or gone) is claimed
// as one that can be woken: its batches would run somewhere else (4.11). Passive only, then.
test("claim: a CLI conversation without its workspace is passive only", async () => {
  const r = await rig(() => ({ instance: "1.1" }));
  r.set({
    listed: true,
    conversations: [
      conv(C1, "default:fe", { workspace: null }),
      conv(C2, "default:be", { workspace: "/nonexistent/workspace" }),
      conv(C3, "default:qa"),
    ],
  });
  await r.adapter.scanOnce();
  assert.deepEqual(
    r.sent
      .filter((s) => s.op === "adapter.claim")
      .map((s) => [s.params["seat"], (s.params["capabilities"] as { push: string[] }).push]),
    [
      ["fe", []],
      ["be", []],
      ["qa", ["turn"]],
    ],
  );
  await r.done();
});

// Fails if a restarted adapter, given an instance's launch in the instances event (4.14), runs its
// batches any other way than as launched: its executable, options, directory and environment.
test("instances with a launch: batches run as launched", async () => {
  const seen: BatchOptions[] = [];
  const runBatch = async (o: BatchOptions): Promise<BatchResult> => {
    seen.push(o);
    o.onInit?.(C1, null);
    return {
      conversationId: C1,
      status: "SUCCESS",
      exit: 0,
      signal: null,
      timedOut: false,
      error: null,
    };
  };
  const r = await rig(() => null, Date.now, { runBatch });
  const ref = { line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 };
  await r.adapter.onEvent({
    event: "instances",
    instances: [
      {
        ...ref,
        launch: {
          launch: "L1",
          line: "default",
          seat: "fe",
          start: {
            argv: ["/opt/agy", "--x"],
            cwd: "/srv/launched",
            env: { PLAIN: "p", BATOLIN: "1" },
            prompt: "p",
            permission_mode: null,
          },
          resume: null,
          first_launch: "L1",
        },
      },
    ],
  });
  await r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "hello" });
  await until(() => seen.length === 1);
  const b = seen[0] as BatchOptions;
  assert.deepEqual(
    [b.exe, b.extraArgs, b.cwd, b.conversation],
    ["/opt/agy", ["--x"], "/srv/launched", C1],
  );
  // Listed as being there too, where its index names no workspace.
  r.set({ listed: true, conversations: [conv(C1, "default:fe", { workspace: null })] });
  await r.adapter.scanOnce();
  const listed = r.sent.findLast((s) => s.op === "adapter.sessions")?.params["sessions"];
  assert.equal((listed as { cwd?: string }[])[0]?.cwd, "/srv/launched");
  assert.deepEqual(b.env, { PLAIN: "p", BATOLIN: "1" });
  await r.done();
});

/** A played batch: inits at once, ends when `release` is called or it is aborted. */
function played(opts: { holdAbort?: boolean } = {}) {
  const calls: BatchOptions[] = [];
  let running = 0;
  let most = 0;
  const ends: (() => void)[] = [];
  const aborted: (() => void)[] = [];
  const runBatch = (o: BatchOptions) =>
    new Promise<BatchResult>((resolve) => {
      calls.push(o);
      running++;
      most = Math.max(most, running);
      o.onInit?.(o.conversation ?? C1, null);
      let done = false;
      const end = (signal: NodeJS.Signals | null) => {
        if (done) return;
        done = true;
        running--;
        resolve({
          conversationId: o.conversation ?? C1,
          status: signal === null ? "SUCCESS" : null,
          exit: 0,
          signal,
          timedOut: false,
          error: null,
        });
      };
      ends.push(() => end(null));
      // A stop's grace: still running a while after it is asked to end.
      o.signal?.addEventListener("abort", () => {
        if (opts.holdAbort) aborted.push(() => end("SIGTERM"));
        else setTimeout(() => end("SIGTERM"), 40);
      });
    });
  return {
    runBatch,
    calls,
    most: () => most,
    running: () => running,
    aborted: () => aborted.length,
    finishAborted: () => {
      for (const e of aborted.splice(0)) e();
    },
    release: () => {
      for (const e of ends.splice(0)) e();
    },
  };
}

const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const REF = { line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 };
const turn = (id: string) => ({
  event: "deliver" as const,
  ...REF,
  mode: "turn" as const,
  ids: [id],
  text: id,
});
const relaunch = {
  event: "launch" as const,
  launch: "L2",
  line: "default",
  seat: "fe",
  start: { argv: ["agy"], cwd: realpathSync(tmpdir()), env: {}, prompt: "", permission_mode: null },
  resume: C1,
  first_launch: "L1",
};

// Fails if a seat with no prompt in its declaration, for which an empty text comes, begins with
// nothing: agy has no conversation without a first message.
test("a launch with no prompt: batolin's own", async () => {
  const p = played();
  const r = await rig(() => null, Date.now, { runBatch: p.runBatch });
  void r.adapter.onEvent({ ...relaunch, resume: null, first_launch: "L2" });
  await until(() => p.calls.length === 1);
  const [first] = p.calls;
  p.release();
  await until(() => p.running() === 0);
  await r.done();
  assert.equal(first?.prompt, DEFAULT_START_PROMPT);
});

// Fails if two agy runs can be in one conversation at once: two turn batches, a launch going on
// with it while a turn batch runs, or a launch while a stopped batch is still ending. A batch
// that ends after another took the conversation must not free it, and a stop must end the new one.
test("one batch at a time in a conversation: turns, a resume, a stop's grace", async () => {
  const p = played({ holdAbort: true });
  const r = await rig((op) => (op === "adapter.claim" ? { instance: "1.1" } : null), Date.now, {
    runBatch: p.runBatch,
  });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  await r.adapter.onEvent(turn("m1"));
  await r.adapter.onEvent(turn("m2"));
  void r.adapter.onEvent(relaunch);
  await until(() => p.calls.length === 1);
  await tick();
  assert.equal(p.calls.length, 1, "the rest wait");
  p.release();
  await until(() => p.calls.length === 2);
  assert.equal(p.calls[1]?.prompt, DEFAULT_START_PROMPT, "the resume goes before turn batches");
  // Stopped while it runs; launched again at once, while the stopped one is still ending.
  await r.adapter.onEvent({ event: "stop", ...REF });
  void r.adapter.onEvent(relaunch);
  await until(() => p.aborted() === 1);
  await tick();
  assert.equal(p.calls.length, 2, "not while the stopped batch ends");
  p.finishAborted();
  await until(() => p.calls.length === 3);
  assert.equal(p.most(), 1);
  await r.adapter.onEvent({ event: "stop", ...REF });
  await until(() => p.aborted() === 1);
  p.finishAborted();
  await until(() => p.running() === 0);
  assert.equal(p.running(), 0, "the stop ended the new batch");
  await r.done();
});

// Fails if a claimed conversation whose workspace is gone is run anyway (somewhere else): when the
// batch comes, or when it waited for a turn the host ran and the workspace went meanwhile.
test("a workspace gone: no_workspace, no batch (at once, or after waiting)", async (t) => {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "bl-agyws-")));
  t.after(() => rmSync(ws, { recursive: true, force: true }));
  const p = played();
  const r = await rig((op) => (op === "adapter.claim" ? { instance: "1.1" } : null), Date.now, {
    runBatch: p.runBatch,
  });
  r.set({
    listed: true,
    conversations: [
      conv(C1, "default:fe", { workspace: ws, status: "CASCADE_RUN_STATUS_RUNNING" }),
    ],
  });
  await r.adapter.scanOnce();
  await r.adapter.onEvent(turn("m1"));
  rmSync(ws, { recursive: true, force: true });
  r.set({ listed: true, conversations: [conv(C1, "default:fe", { workspace: ws })] });
  await r.adapter.scanOnce();
  await r.adapter.onEvent(turn("m2"));
  await tick();
  assert.equal(p.calls.length, 0);
  const acks = r.sent
    .filter((s) => s.op === "inbox.ack")
    .map((s) => [s.params["ids"], s.params["reason"]]);
  assert.deepEqual(acks.sort(), [
    [["m1"], "no_workspace"],
    [["m2"], "no_workspace"],
  ]);
  await r.done();
});

// Fails if a batch that comes before the first scan of a restarted adapter is acked failed (the
// conversations not read yet) instead of waiting for it; or if the instance is not reported
// working when its batch starts, before the next scan would (the launcher's count).
test("a batch before the first scan waits for it; working reported at its start", async () => {
  const p = played();
  let lastReport: unknown = null;
  const r = await rig(
    (op, params) => {
      if (op === "seat.report") lastReport = params["observed"];
      return op === "adapter.claim" ? { instance: "1.1" } : null;
    },
    Date.now,
    {
      runBatch: (o) => {
        // What the local process last heard when agy starts.
        lastReport = { atStart: lastReport };
        return p.runBatch(o);
      },
    },
    {
      events: [{ event: "assigned", ...REF }, turn("m1")],
      listing: {
        listed: true,
        conversations: [conv(C1, "default:fe", { status: "CASCADE_RUN_STATUS_RUNNING" })],
      },
    },
  );
  assert.ok(!r.logs.some((l) => l.includes("failed")), r.logs.join("\n"));
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  await until(() => p.calls.length === 1);
  assert.equal(p.calls.length, 1, "sent once the conversation was read, and idle");
  assert.deepEqual(lastReport, { atStart: { host_status: "busy", host_state: "working" } });
  p.release();
  await r.done();
});

// Fails if a scan reports an instance before it has read which conversations there are: a batch
// the local process sends at once on that report is judged by the old listing, and refused.
test("a batch sent on a scan's report is judged by that scan's listing", async () => {
  const p = played();
  const holder: { adapter: AntigravityAdapter | null; sent: boolean } = {
    adapter: null,
    sent: false,
  };
  const r = await rig(
    (op) => {
      if (op === "seat.report" && holder.adapter !== null && !holder.sent) {
        holder.sent = true;
        void holder.adapter.onEvent(turn("m1"));
      }
      return op === "adapter.claim" ? { instance: "1.1" } : null;
    },
    Date.now,
    { runBatch: p.runBatch },
  );
  holder.adapter = r.adapter;
  await r.adapter.onEvent({ event: "assigned", ...REF });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  await until(() => p.calls.length === 1);
  assert.equal(holder.sent, true);
  assert.deepEqual(
    r.sent.filter((s) => s.op === "inbox.ack"),
    [],
  );
  assert.equal(p.calls.length, 1);
  await r.done();
  await until(() => p.running() === 0);
  assert.equal(p.running(), 0, "the adapter's stop ended the batch");
});

// Fails if a first batch cannot be ended before it names its conversation: the adapter stopping
// leaves it running.
test("the adapter's stop ends a first batch before init", async () => {
  let aborted = false;
  let markEntered: () => void = () => {};
  const entered = new Promise<void>((r) => {
    markEntered = r;
  });
  const runBatch = (o: BatchOptions) =>
    new Promise<BatchResult>((resolve) => {
      markEntered();
      o.signal?.addEventListener("abort", () => {
        aborted = true;
        resolve({
          conversationId: null,
          status: null,
          exit: null,
          signal: "SIGTERM",
          timedOut: false,
          error: null,
        });
      });
    });
  const r = await rig(() => null, Date.now, { runBatch });
  void r.adapter.onEvent({ ...relaunch, resume: null });
  await entered;
  await r.done();
  await until(() => aborted);
  assert.equal(aborted, true);
});

// Fails if a scan reports a conversation idle, from an index that has not caught up, while a batch
// of ours runs in it (found on a real machine: the turn's end and a take expiry before the hook
// said the turn started); or if it is not reported idle once the batch ended.
test("while our batch runs, working, whatever the index says", async () => {
  const p = played();
  const r = await rig((op) => (op === "adapter.claim" ? { instance: "1.1" } : null), Date.now, {
    runBatch: p.runBatch,
    fullReportMs: 0,
  });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  await r.adapter.onEvent(turn("m1"));
  await until(() => p.calls.length === 1);
  await r.adapter.scanOnce();
  const reports = () =>
    r.sent
      .filter((s) => s.op === "seat.report")
      .map((s) => (s.params["observed"] as { host_state: string }).host_state);
  assert.equal(reports().at(-1), "working", "the index's idle is not taken while the batch runs");
  assert.ok(!reports().slice(reports().indexOf("working")).includes("idle"));
  p.release();
  await until(() => p.running() === 0);
  await r.adapter.scanOnce();
  assert.equal(reports().at(-1), "idle");
  await r.done();
});

// Fails if the answer to a report, come late, makes the adapter forget what it said since: the idle
// after the batch would pass for no change, and the seat's messages wait as if its turn went on.
test("a batch while the scan's idle is not answered yet: its end is reported", async () => {
  let answer: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const said: string[] = [];
  let ended = false;
  const r = await rig(
    async (op, params) => {
      if (op === "adapter.claim") return { instance: "1.1" };
      if (op !== "seat.report") return {};
      said.push((params["observed"] as { host_state: string }).host_state);
      if (said.length === 1) await held;
      return {};
    },
    Date.now,
    {
      runBatch: async (o: BatchOptions): Promise<BatchResult> => {
        o.onInit?.(C1, null);
        answer();
        await new Promise((x) => setTimeout(x, 10));
        ended = true;
        return {
          conversationId: C1,
          status: "SUCCESS",
          exit: 0,
          signal: null,
          timedOut: false,
          error: null,
        };
      },
    },
  );
  try {
    r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
    await r.adapter.scanOnce();
    const scan = r.adapter.scanOnce();
    for (let i = 0; i < 200 && said.length === 0; i++) await new Promise((x) => setTimeout(x, 2));
    const ref = { line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 };
    await r.adapter.onEvent({ event: "deliver", ...ref, mode: "turn", ids: ["m1"], text: "a" });
    for (let i = 0; i < 200 && !ended; i++) await new Promise((x) => setTimeout(x, 2));
    await scan;
    await r.adapter.scanOnce();
    assert.deepEqual(said, ["idle", "working", "idle"]);
  } finally {
    answer();
    await r.done();
  }
});

// Fails if a failed launch is reported without its class (4.14 adapter.failed `code`, the list
// shared with Claude Code) or with another one's: an empty start, a resume id not the host's,
// agy not started (its cwd gone included), a conversation named by an id not shaped as its own.
test("launch: each failure with its code", async () => {
  type Launch = LaunchEvent & { event: "launch" };
  const launchOf = (over: Partial<LaunchEvent> = {}): Launch => ({
    event: "launch",
    launch: "L9",
    line: "default",
    seat: "fe",
    start: { argv: ["agy"], cwd: "/srv/nowhere", env: {}, prompt: "", permission_mode: null },
    resume: null,
    first_launch: "L9",
    ...over,
  });
  const failed = (result: Partial<BatchResult>) => async (): Promise<BatchResult> => ({
    conversationId: null,
    status: null,
    exit: null,
    signal: null,
    timedOut: false,
    error: null,
    ...result,
  });
  const cases: [string, Launch, () => Promise<BatchResult>, string][] = [
    ["empty argv", launchOf({ start: { ...launchOf().start, argv: [] } }), failed({}), "bad_start"],
    ["resume not an id", launchOf({ resume: "--settings=/x" }), failed({}), "bad_resume"],
    ["not started", launchOf(), failed({ error: "spawn agy ENOENT" }), "not_started"],
    ["ended before init", launchOf(), failed({ exit: 1 }), "not_started"],
    ["an id not the host's", launchOf(), failed({ exit: 0, invalidId: true }), "no_session"],
  ];
  for (const [what, event, runBatch, code] of cases) {
    const r = await rig(() => null, Date.now, { runBatch });
    await r.adapter.onEvent(event);
    const params = r.sent.filter((s) => s.op === "adapter.failed").at(-1)?.params;
    assert.equal(params?.["code"], code, what);
    await r.done();
  }
});

// ---- the quota (4.11 "额度", 4.14 adapter.quota) ----

const USAGE = "Gemini Models\tWeekly Limit Remaining\t87%\t2026-12-21T00:00:00Z\n";

/** A runUsage that records its calls and answers `out`. */
function usage(out: string | null = USAGE) {
  const calls: { exe: string; env: Readonly<Record<string, string>> }[] = [];
  return {
    calls,
    runUsage: async (exe: string, env: Readonly<Record<string, string>>) => {
      calls.push({ exe, env });
      return out;
    },
  };
}

// Fails if the quota is not read after a batch ends and reported as adapter.quota (the account's
// environment empty: one login), or `agy usage` gets anything of an instance's environment, or a
// second batch ending right after reads it again.
test("quota: read after a batch, reported; not twice in a row; the adapter's base only", async () => {
  const p = played();
  const u = usage();
  const r = await rig((op) => (op === "adapter.claim" ? { instance: "1.1" } : null), Date.now, {
    runBatch: p.runBatch,
    runUsage: u.runUsage,
    env: { HOME: "/home/a", PATH: "/usr/bin", SECRET: "s", BATOLIN_CREDENTIAL: "bt1.x" },
  });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  await r.adapter.onEvent(turn("m1"));
  await until(() => p.calls.length === 1);
  p.release();
  await until(() => u.calls.length === 1);
  await r.adapter.onEvent(turn("m2"));
  await until(() => p.calls.length === 2);
  p.release();
  await until(() => p.running() === 0);
  assert.equal(u.calls.length, 1, "once within the gap");
  assert.equal(u.calls[0]?.exe, "agy");
  assert.deepEqual(u.calls[0]?.env, { HOME: "/home/a", PATH: "/usr/bin" });
  const sent = r.sent.filter((s) => s.op === "adapter.quota").map((s) => s.params);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.["host_env"], {});
  const quota = sent[0]?.["quota"] as { state: string; source: string; windows: unknown[] };
  assert.equal(quota.state, "known");
  assert.equal(quota.source, "agy_usage");
  assert.equal(quota.windows.length, 1);
  await r.done();
});

// Fails if the agy batolin start found (BATOLIN_HOST_EXE) is not what runs, for `agy usage` and
// for a batch, in place of the bare name, with its directory first on PATH (4.14).
test("the agy found: run for usage and for batches", async () => {
  const p = played();
  const u = usage();
  const r = await rig((op) => (op === "adapter.claim" ? { instance: "1.1" } : null), Date.now, {
    runBatch: p.runBatch,
    runUsage: u.runUsage,
    hostExe: "/x/node/bin/agy",
    env: { HOME: "/home/a", PATH: "/usr/bin" },
  });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  await r.adapter.onEvent(turn("m1"));
  await until(() => p.calls.length === 1);
  p.release();
  await until(() => u.calls.length === 1);
  assert.equal(u.calls[0]?.exe, "/x/node/bin/agy");
  assert.equal(u.calls[0]?.env["PATH"], "/x/node/bin:/usr/bin");
  assert.equal(p.calls[0]?.exe, "/x/node/bin/agy");
  await r.done();
});

// Fails if the timer reads the quota while the account is not in use (agy usage is a large
// program, maybe not free), or does not while a claimed conversation's turn runs.
test("quota: the timer reads only while the account is in use", async () => {
  const u = usage();
  const r = await rig((op) => (op === "adapter.claim" ? { instance: "1.1" } : null), Date.now, {
    runUsage: u.runUsage,
    usageIntervalMs: 30,
    usageGapMs: 0,
  });
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  await tick(120);
  assert.equal(u.calls.length, 0, "idle: none");
  r.set({
    listed: true,
    conversations: [conv(C1, "default:fe", { status: "CASCADE_RUN_STATUS_RUNNING" })],
  });
  await r.adapter.scanOnce();
  await until(() => u.calls.length >= 1);
  assert.ok(u.calls.length >= 1, "a turn running: read");
  await r.done();
});

// Fails if agy usage failing is not reported as unknown, or a local process older than
// adapter.quota is logged at every reading.
test("quota: a failure is unknown; an older local process said once", async () => {
  const u = usage(null);
  const r = await rig(
    (op) => {
      if (op === "adapter.quota") throw new Error("unknown op adapter.quota");
      return null;
    },
    Date.now,
    { runUsage: u.runUsage, usageGapMs: 0 },
  );
  await r.adapter.readQuota();
  await r.adapter.readQuota();
  const sent = r.sent.filter((s) => s.op === "adapter.quota").map((s) => s.params["quota"]);
  assert.deepEqual(sent[0], { state: "unknown", reason: "agy usage did not run, or failed" });
  assert.equal(r.logs.filter((l) => l.startsWith("adapter.quota")).length, 1);
  await r.done();
});

// --- the conversation's record (4.14 transcript.open, decision 0036) -----------------------------

// Fails if the adapter does not look for the record of the conversation it holds (under that
// conversation's program), follows one it does not hold, or keeps following after the close.
test("transcript.open follows the held conversation's record; transcript.close stops it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bl-agy-transcript-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "transcript.jsonl");
  const stepLine = (text: string) =>
    `${JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", created_at: "2026-12-18T10:00:00Z", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` })}\n`;
  writeFileSync(path, stepLine("one"));
  const asked: [string, string, string | null][] = [];
  const r = await rig(
    () => ({}),
    Date.now,
    {
      transcriptPollMs: 5,
      findRecord: async (gemini, id, app) => {
        asked.push([gemini, id, app]);
        return path;
      },
    },
    {
      events: [
        { event: "assigned", line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 },
      ],
      listing: { listed: true, conversations: [conv(C1, "default:fe", { appDataDir: APP_DIR })] },
    },
  );
  try {
    const ops = () => r.sent.filter((s) => s.op === "adapter.transcript").map((s) => s.params);
    await r.adapter.onEvent({
      event: "transcript.open",
      tid: "x",
      instance: "9.9",
      session_id: C1,
      tail: 5,
    });
    await r.adapter.onEvent({
      event: "transcript.open",
      tid: "t",
      instance: "1.1",
      session_id: C1,
      tail: 5,
    });
    assert.deepEqual(asked, [["/nonexistent/.gemini", C1, APP_DIR]], "only the held instance");
    assert.deepEqual(ops(), [
      { tid: "x", entries: [], end: { reason: "gone" } },
      {
        tid: "t",
        entries: [{ at: "2026-12-18T10:00:00Z", kind: "user", text: "one" }],
        synced: true,
      },
    ]);
    appendFileSync(path, stepLine("two"));
    for (let i = 0; i < 200 && ops().length < 3; i++)
      await new Promise((res) => setTimeout(res, 5));
    assert.deepEqual(ops()[2], {
      tid: "t",
      entries: [{ at: "2026-12-18T10:00:00Z", kind: "user", text: "two" }],
    });
    await r.adapter.onEvent({ event: "transcript.close", tid: "t" });
    appendFileSync(path, stepLine("three"));
    await new Promise((res) => setTimeout(res, 40));
    assert.equal(ops().length, 3, "nothing after the close");
    // Line breaks for a stream that asks (#1096).
    appendFileSync(path, stepLine("# four\n\n- a"));
    const again = { event: "transcript.open", instance: "1.1", session_id: C1, tail: 1 } as const;
    await r.adapter.onEvent({ ...again, tid: "t2", line_breaks: true });
    await r.adapter.onEvent({ ...again, tid: "t3" });
    assert.deepEqual(
      ops()
        .slice(3)
        .map((s) => (s["entries"] as { text: string }[])[0]?.text),
      ["# four\n\n- a", "# four  - a"],
    );
  } finally {
    await r.done();
  }
});

// Fails if a conversation asked for is not listed when its process runs it (by the hook, or by the
// command line that started it), its title is told, or it is not listed at once; or if it is listed
// though the process does not say so, is another by now, or runs several conversations.
test("look_for: listed only when that process runs it", async () => {
  const id = "26075eb0-94a3-4a35-a047-88b4b6918d12";
  const started_at = Date.UTC(2026, 11, 23, 10);
  const uid = process.geteuid?.() ?? 0;
  const line = (pid: number, args: string) =>
    `${pid} 1 ${uid} Wed Dec 23 10:00:00 2026 ${args.split(" ")[0]} ${args}`;
  const read = async () =>
    [
      line(10, "agy"),
      line(11, `agy --conversation=${id}`),
      line(12, "agy --conversation=1fa04653-9d5a-435c-894a-3675445dc581"),
      line(13, "agy --log-file=/x server run"),
      line(14, `language_server --standalone --conversation=${id}`),
    ].join("\n");
  const listing = {
    listed: true as const,
    conversations: [conv(id, "Notes on a parser")],
  };
  const ask = async (
    e: { pid: number; by?: "hook"; started_at?: number } | { by: "joined" },
    l: Listing = listing,
  ) => {
    const r = await rig(
      () => ({}),
      Date.now,
      { snapshots: new ProcessSnapshots({ read }) },
      { listing: l },
    );
    const before = r.sent.length;
    await r.adapter.onEvent(
      e.by === "joined"
        ? { event: "look_for", session_id: id, by: e.by }
        : { event: "look_for", session_id: id, started_at, ...e },
    );
    await r.adapter.scanOnce();
    const last = r.sent.slice(before).findLast((s) => s.op === "adapter.sessions");
    await r.done();
    const rows = (last?.params["sessions"] ?? []) as { session_id: string; name: unknown }[];
    return rows.map((x) => [x.session_id, x.name]);
  };
  assert.deepEqual(await ask({ pid: 10, by: "hook" }), [[id, null]]);
  assert.deepEqual(await ask({ pid: 11 }), [[id, null]]);
  for (const no of [
    { pid: 10 },
    { pid: 12 },
    { pid: 13, by: "hook" as const },
    { pid: 14, by: "hook" as const },
    { pid: 10, by: "hook" as const, started_at: started_at + 60_000 },
    { pid: 99, by: "hook" as const },
  ]) {
    assert.deepEqual(await ask(no), [], JSON.stringify(no));
  }
  const killed = { ...listing, conversations: [conv(id, "Notes", { killed: true })] };
  assert.deepEqual(await ask({ pid: 11 }, killed), []);
  assert.deepEqual(await ask({ by: "joined" }), [[id, null]], "checked when it joined");
  assert.deepEqual(await ask({ by: "joined" }, killed), []);
});

// Fails if the adapter keeps an error of its own to itself: the link would not report the launch
// failed (adapter-wire.test.ts), and the seat would stay stopped with nothing said.
test("what it throws at a launch goes to the link", async () => {
  const r = await rig(() => null);
  try {
    const broken = { ...relaunch, resume: null, start: null };
    await assert.rejects(r.adapter.onEvent(broken as never), TypeError);
  } finally {
    await r.done();
  }
});

// Fails if a resume so broken off leaves its conversation as running, for later ones to wait on for
// good; or one that waited its turn throws where nobody hears it, which ends the whole adapter.
test("a resume that throws, at once or after its wait, can be tried again", async () => {
  let release: (() => void) | null = null;
  let calls = 0;
  const r = await rig(() => null, Date.now, {
    runBatch: async () => {
      calls += 1;
      if (calls === 1) await new Promise<void>((done) => (release = done));
      throw new TypeError(`no such thing ${calls}`);
    },
  });
  const first = r.adapter.onEvent(relaunch);
  await until(() => calls === 1);
  const waited = r.adapter.onEvent({ ...relaunch, launch: "L3" });
  await tick();
  assert.equal(calls, 1, "the second waits");
  (release as (() => void) | null)?.();
  await assert.rejects(first, /no such thing/);
  await r.adapter.scanOnce();
  await assert.rejects(waited, /no such thing 2/);
  await assert.rejects(r.adapter.onEvent(relaunch), /no such thing 3/);
  await r.done();
});

// Fails if what a message's batch throws ends the adapter, and its other seats' turns with it (#919);
// if the message is not told to have failed; or if one the session had is sent again.
test("a batch that throws: failed before the session has its message, not after", async () => {
  const prompts: string[] = [];
  const acks: unknown[] = [];
  const result = { conversationId: C1, status: "SUCCESS", exit: 0, signal: null };
  const r = await rig(
    (op, params) => {
      if (op === "inbox.ack") acks.push([params["ids"], params["stage"], params["reason"]]);
      return op === "adapter.claim" ? { instance: "1.1" } : null;
    },
    Date.now,
    {
      runBatch: async (o) => {
        prompts.push(o.prompt);
        if (o.prompt === "before") throw new Error("lost");
        o.onInit?.(C1, null);
        if (o.prompt === "after") throw new Error("lost");
        return { ...result, timedOut: false, error: null };
      },
    },
  );
  r.set({ listed: true, conversations: [conv(C1, "default:fe")] });
  await r.adapter.scanOnce();
  for (const id of ["before", "after", "m3"]) await r.adapter.onEvent(turn(id));
  for (let i = 0; i < 100 && prompts.length < 3; i++) await tick();
  await r.done();
  assert.deepEqual(prompts, ["before", "after", "m3"]);
  assert.deepEqual(acks, [[["before"], "failed", "not_started"]]);
});

test("context signals: reads PLANNER_RESPONSE prompt tokens from transcript.jsonl, backfills idle sessions on scan/reconnect, and rejects symlinks", async (t) => {
  const gemini = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-ctx-")));
  t.after(() => rmSync(gemini, { recursive: true, force: true }));
  const logDir = join(gemini, APP_DIR, "brain", C1, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  const transcript = join(logDir, "transcript.jsonl");
  const step = (input: number, cacheRead: number) =>
    `${JSON.stringify({
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-31T03:20:00Z",
      input_tokens: input,
      cache_read_tokens: cacheRead,
      output_tokens: 900,
    })}\n`;
  writeFileSync(transcript, step(9_961, 311_054));

  assert.deepEqual(parseAntigravityContextLine(step(9_961, 311_054)), {
    used_tokens: 321_015,
    source: "transcript",
  });
  // Symlink guard: readLatestContext refuses a symlink in place of transcript.jsonl.
  const linkPath = join(gemini, "link.jsonl");
  symlinkSync(transcript, linkPath);
  assert.equal(await readLatestContext(linkPath), null);

  let clock = 1_767_100_000_000;
  const r = await rig(
    () => ({ instance: "1.1" }),
    () => {
      clock += 10;
      return clock;
    },
    { geminiDir: gemini },
    {
      events: [
        {
          event: "instances",
          instances: [{ line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 }],
          scan: [{}],
        },
      ],
      listing: {
        listed: true,
        conversations: [conv(C1, "default:fe", { appDataDir: APP_DIR, workspace: "" })],
      },
    },
  );
  // Already backfilled during the attach scan; verify by triggering a fresh `instances` reconnect.
  r.sent.length = 0;
  await r.adapter.onEvent({
    event: "instances",
    instances: [{ line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 }],
    scan: [{}],
  });
  await r.adapter.scanOnce();
  const ctxReports = () =>
    r.sent
      .filter((s) => s.op === "seat.report")
      .map((s) => s.params["observed"] as Record<string, unknown>)
      .filter((o) => "context_window" in o);
  assert.deepEqual(ctxReports(), [
    { context_window: { used_tokens: 321_015, source: "transcript" } },
  ]);
  // Unchanged file on next scan emits no duplicate context_window report.
  await r.adapter.scanOnce();
  assert.equal(ctxReports().length, 1);
  // Appending a newer step reports the updated prompt token count without fabricating a percentage.
  appendFileSync(transcript, step(10_756, 320_671));
  await r.adapter.scanOnce();
  assert.deepEqual(ctxReports().at(-1), {
    context_window: { used_tokens: 331_427, source: "transcript" },
  });
  await r.done();
});

test("context signals: instance switch backfills unchanged transcript, not_allowed resets on reconnect, reportWorking seq is monotonic, and batchDone reports context", async (t) => {
  const gemini = realpathSync(mkdtempSync(join(tmpdir(), "bl-agy-ctx-reg-")));
  t.after(() => rmSync(gemini, { recursive: true, force: true }));
  const logDir = join(gemini, CLI_DIR, "brain", C1, ".system_generated", "logs");
  mkdirSync(logDir, { recursive: true });
  const transcript = join(logDir, "transcript.jsonl");
  const step = (input: number, cacheRead: number) =>
    `${JSON.stringify({
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-31T03:20:00Z",
      input_tokens: input,
      cache_read_tokens: cacheRead,
      output_tokens: 100,
    })}\n`;
  writeFileSync(transcript, step(10_000, 50_000));

  // Parser edge cases: zero tokens allowed; negative/NaN/Infinity/malformed rejected.
  assert.deepEqual(parseAntigravityContextLine(step(0, 0)), {
    used_tokens: 0,
    source: "transcript",
  });
  assert.equal(parseAntigravityContextLine(step(-1, 100)), null);
  assert.equal(parseAntigravityContextLine("not json PLANNER_RESPONSE input_tokens"), null);

  // >2 MiB tail window cutoff: a step earlier than 2 MiB from EOF is ignored.
  const hugePath = join(gemini, "huge-tail.jsonl");
  const padLine = `${JSON.stringify({ type: "GENERIC", content: "x".repeat(4000) })}\n`;
  writeFileSync(hugePath, `${step(1_234, 5_678)}${padLine.repeat(600)}`);
  const hugeRead = await readLatestContext(hugePath);
  assert.equal(hugeRead?.context, null);
  appendFileSync(hugePath, step(2_000, 8_000));
  const hugeAfter = await readLatestContext(hugePath, hugeRead?.stat);
  assert.deepEqual(hugeAfter?.context, { used_tokens: 10_000, source: "transcript" });

  // 1) not_allowed latches contextUnsupported, then resets on reconnect (`instances`).
  let rejectContext = true;
  let clock = 1_767_200_000_000;
  const r = await rig(
    (op, params) => {
      if (
        op === "seat.report" &&
        rejectContext &&
        "context_window" in (params["observed"] as Record<string, unknown>)
      ) {
        throw new RequestError("not_allowed", "an adapter does not report observed.context_window");
      }
      return { instance: "1.1" };
    },
    () => clock,
    {
      geminiDir: gemini,
      runBatch: async (o) => {
        o.onInit?.(C1, null);
        appendFileSync(transcript, step(12_000, 60_000));
        return {
          conversationId: C1,
          status: "SUCCESS",
          exit: 0,
          signal: null,
          timedOut: false,
          error: null,
        };
      },
    },
    {
      events: [
        {
          event: "instances",
          instances: [{ line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 }],
          scan: [{}],
        },
      ],
      listing: {
        listed: true,
        conversations: [conv(C1, "default:fe", { appDataDir: CLI_DIR })],
      },
    },
  );
  const ctxSent = () =>
    r.sent.filter(
      (s) =>
        s.op === "seat.report" &&
        "context_window" in (s.params["observed"] as Record<string, unknown>),
    );
  // While latched, scans send no context_window requests.
  await r.adapter.scanOnce();
  assert.equal(ctxSent().length, 0);

  // Reconnect (`instances`) clears contextUnsupported and backfills immediately on next scan.
  rejectContext = false;
  await r.adapter.onEvent({
    event: "instances",
    instances: [{ line: "default", seat: "fe", instance: "1.1", session_id: C1, pid: 0 }],
    scan: [{}],
  });
  await r.adapter.scanOnce();
  assert.equal(ctxSent().length, 1);
  assert.equal(ctxSent()[0]?.params["instance"], "1.1");

  // 2) Same session_id reassigned to a new instance (1.2) clears cache and backfills unchanged file.
  await r.adapter.onEvent({
    event: "assigned",
    line: "default",
    seat: "fe",
    instance: "1.2",
    session_id: C1,
    pid: 0,
  });
  await r.adapter.scanOnce();
  assert.equal(ctxSent().length, 2);
  assert.equal(ctxSent()[1]?.params["instance"], "1.2");
  assert.deepEqual(ctxSent()[1]?.params["observed"], {
    context_window: { used_tokens: 60_000, source: "transcript" },
  });

  // 3) reportWorking uses monotonic nextSeq even if wall clock moves backward, and batchDone triggers reportContext.
  clock -= 5_000;
  const beforeReports = r.sent.filter((s) => s.op === "seat.report").length;
  await r.adapter.onEvent({
    event: "deliver",
    line: "default",
    seat: "fe",
    instance: "1.2",
    session_id: C1,
    pid: 0,
    host_env: {},
    mode: "turn",
    ids: ["m1"],
    text: "hello",
  });
  await until(() => ctxSent().length === 3);
  const afterReports = r.sent.filter((s) => s.op === "seat.report").slice(beforeReports);
  const workingReport = afterReports.find(
    (s) => (s.params["observed"] as Record<string, unknown>)["host_state"] === "working",
  );
  assert.ok(workingReport !== undefined);
  assert.ok(
    (workingReport.params["seq"] as number) >= (ctxSent()[1]?.params["seq"] as number),
    "reportWorking seq must not drop below prior context report seq",
  );
  assert.equal(ctxSent().length, 3);
  assert.deepEqual(ctxSent()[2]?.params["observed"], {
    context_window: { used_tokens: 72_000, source: "transcript" },
  });
  await r.done();
});
