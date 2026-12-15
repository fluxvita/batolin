// The Antigravity adapter's loop against an in-memory link: what it reports and claims on a scan
// (4.11 "Antigravity", 4.14). Ids and titles are fictional; nothing under ~/.gemini is read.

import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  AntigravityAdapter,
  type AntigravityOptions,
  observedOf,
} from "../src/adapters/antigravity/adapter.ts";
import type { BatchOptions, BatchResult } from "../src/adapters/antigravity/batch.ts";
import { APP_DIR, CLI_DIR, type Listing } from "../src/adapters/antigravity/discover.ts";
import type { Conversation } from "../src/adapters/antigravity/summaries.ts";
import { type AdapterLink, RequestError } from "../src/adapters/claude-code/link.ts";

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
    },
    closed: new Promise((resolve) => {
      closed = resolve;
    }),
    close: () => closed(),
  };
  let listing: Listing = { listed: true, conversations: [] };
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
    ...over,
  });
  const running = adapter.run();
  // The first scan runs as soon as it attached; wait for it, then start from a clean record.
  for (let i = 0; i < 50 && !sent.some((s) => s.op === "adapter.sessions"); i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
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
      conv(C2, "default:be", { appDataDir: APP_DIR, status: "CASCADE_RUN_STATUS_RUNNING" }),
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
      },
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
// idle with work left in the background (not_fully_idle) working too; idle with none idle; and a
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
  assert.deepEqual(observedOf({ status: "CASCADE_RUN_STATUS_IDLE", notFullyIdle: true }), busy);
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
  const runBatch = (o: BatchOptions) =>
    new Promise<BatchResult>((resolve) => {
      o.onInit?.(C1, null);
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
  await new Promise((resolve) => setTimeout(resolve, 20));
  await r.adapter.onEvent({ event: "stop", ...ref });
  await new Promise((resolve) => setTimeout(resolve, 20));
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
  await new Promise((resolve) => setTimeout(resolve, 20));
  const b = seen[0] as BatchOptions;
  assert.deepEqual(
    [b.exe, b.extraArgs, b.cwd, b.conversation],
    ["/opt/agy", ["--x"], "/srv/launched", C1],
  );
  assert.deepEqual(b.env, { PLAIN: "p", BATOLIN: "1" });
  await r.done();
});
