// The Antigravity adapter's loop against an in-memory link: what it reports and claims on a scan
// (4.11 "Antigravity", 4.14). Ids and titles are fictional; nothing under ~/.gemini is read.

import assert from "node:assert/strict";
import { test } from "node:test";
import { AntigravityAdapter } from "../src/adapters/antigravity/adapter.ts";
import { APP_DIR, CLI_DIR, type Listing } from "../src/adapters/antigravity/discover.ts";
import type { Conversation } from "../src/adapters/antigravity/summaries.ts";
import { type AdapterLink, RequestError } from "../src/adapters/claude-code/link.ts";

const C1 = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const C2 = "7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";
const C3 = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

function conv(id: string, title: string, extra: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title,
    status: "CASCADE_RUN_STATUS_IDLE",
    notFullyIdle: false,
    killed: false,
    appDataDir: CLI_DIR,
    lastModified: "2026-12-14 21:53:00",
    ...extra,
  };
}

/** An adapter on a fake link that records requests; `answer` decides each reply. */
async function rig(answer: (op: string, params: Record<string, unknown>) => unknown) {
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
    log: (l) => logs.push(l),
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
// conversation gets a host_id (only `agy --conversation` attaches, 4.11), an empty title is not
// null, or `listed` does not name the one environment.
test("adapter.sessions: no pid, killed left out, host_id for CLI conversations only", async () => {
  const r = await rig(() => ({ instance: "1.1" }));
  r.set({
    listed: true,
    conversations: [
      conv(C1, "default:fe"),
      conv(C2, "", { appDataDir: APP_DIR, status: "CASCADE_RUN_STATUS_RUNNING" }),
      conv(C3, "default:qa", { killed: true }),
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
        name: null,
        status: "CASCADE_RUN_STATUS_RUNNING",
        state: null,
        host_env: {},
      },
    ],
    listed: [{}],
  });
  assert.deepEqual(
    r.sent.filter((s) => s.op === "adapter.claim").map((s) => s.params),
    [
      {
        line: "default",
        seat: "fe",
        session_id: C1,
        pid: null,
        host_env: {},
        capabilities: { push: [], confirms: false },
      },
    ],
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
