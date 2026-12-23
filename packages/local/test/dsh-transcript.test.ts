// dsh's session record (adapters/dsh/transcript.ts): how its events are classified, and where the
// record is found. Events are made up here in dsh 0.3.0's shape; nothing under ~/.dsh is read.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import {
  argsSummary,
  dshParser,
  findRecord,
  PLUGIN_SOURCE,
  RECORD,
} from "../src/adapters/dsh/transcript.ts";
import {
  AmbiguousRecord,
  type TranscriptEnd,
  type TranscriptEntry,
  TranscriptFollower,
} from "../src/adapters/transcript.ts";

const T = "2026-12-19T10:00:00.000Z";
const S1 = "session-0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const ev = (type: string, data: unknown, time: unknown = T) =>
  JSON.stringify({ seq: 1, type, time, data });
const user = (kind: string, text: string) =>
  ev("user/message", { role: "user", source: { kind }, content: [{ type: "text", text }] });

test("a person's message is user; batolin's plugin's is batolin; dsh's own context is skipped", () => {
  const parse = dshParser();
  const out = [
    user("user", "fix the build"),
    user(PLUGIN_SOURCE, "[batolin] 1 message from other agents or sources, not your user;"),
    user("time-context", "<system-reminder>time</system-reminder>"),
    user("runtime-context", "<system-reminder>session</system-reminder>"),
    user("plugin", "the bare kind is not batolin's"),
  ].flatMap((l) => parse(l));
  assert.deepEqual(out, [
    { at: T, kind: "user", text: "fix the build" },
    {
      at: T,
      kind: "batolin",
      text: "[batolin] 1 message from other agents or sources, not your user;",
    },
  ]);
  assert.equal(PLUGIN_SOURCE, "plugin:batolin");
});

test("assistant text and tool calls; a result is named after its call", () => {
  const parse = dshParser();
  const out = [
    ev("assistant/message", {
      turn: 1,
      step: 1,
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hidden" },
          { type: "text", text: "Running it." },
          { type: "tool-call", id: "call_1", name: "bash", arguments: '{"command":"ls -la"}' },
        ],
      },
    }),
    ev("tool/result", {
      turn: 1,
      step: 1,
      message: {
        role: "tool",
        source: { kind: "tool", callId: "call_1" },
        content: [{ type: "text", text: "total 0" }],
      },
    }),
    ev("tool/result", {
      message: { role: "tool", source: { kind: "tool", callId: "unseen" }, content: "late" },
    }),
    ev("turn/end", { turn: 1, reason: { kind: "completed" } }),
  ].flatMap((l) => parse(l));
  assert.deepEqual(out, [
    { at: T, kind: "assistant", text: "Running it." },
    { at: T, kind: "tool_call", tool: "bash", text: "ls -la" },
    { at: T, kind: "tool_result", tool: "bash", text: "total 0" },
    { at: T, kind: "tool_result", text: "late" },
  ]);
  assert.equal(argsSummary({ a: 1 }), '{"a":1}');
  assert.equal(argsSummary("not json"), "not json");
});

test("the time: an ISO string as it is, epoch ms converted, anything else null", () => {
  const parse = dshParser();
  assert.equal(parse(user("user", "x"))[0]?.at, T);
  const ms = Date.parse(T);
  assert.equal(parse(ev("user/message", { source: { kind: "user" }, content: "y" }, ms))[0]?.at, T);
  assert.equal(
    parse(ev("user/message", { source: { kind: "user" }, content: "z" }, "soon"))[0]?.at,
    null,
  );
});

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-dshrec-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("findRecord: in any workspace, real directories only, one match, ids that are paths refused", async (t) => {
  const h = home(t);
  assert.equal(await findRecord(h, S1), null, "no sessions directory");
  const at = (w: string) => join(h, "sessions", w, S1);
  mkdirSync(at("-work-"), { recursive: true });
  writeFileSync(join(at("-work-"), RECORD), "");
  assert.equal(await findRecord(h, S1), join(at("-work-"), RECORD));
  assert.equal(await findRecord(h, "../x"), null);
  // A TUI's session (a bare UUID, 4.11 "dsh") is found as well.
  const tui = "d22d5137-3018-4e1f-a8de-8febb1874966";
  mkdirSync(join(h, "sessions", "-work-", tui), { recursive: true });
  writeFileSync(join(h, "sessions", "-work-", tui, RECORD), "");
  assert.equal(await findRecord(h, tui), join(h, "sessions", "-work-", tui, RECORD));
  // A linked workspace directory is not followed.
  const S2 = "session-7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";
  const elsewhere = join(h, "elsewhere", S2);
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(elsewhere, RECORD), "");
  symlinkSync(join(h, "elsewhere"), join(h, "sessions", "-linked-"));
  assert.equal(await findRecord(h, S2), null);
  // In two workspaces: which one is meant cannot be told.
  mkdirSync(at("-other-"), { recursive: true });
  writeFileSync(join(at("-other-"), RECORD), "");
  await assert.rejects(findRecord(h, S1), AmbiguousRecord);
});

// --- following a zstd record ---------------------------------------------------------------------

const z = (s: string) => zstdCompressSync(Buffer.from(s));
const said = (text: string) => `${user("user", text)}\n`;

function follow(
  path: string,
  tail: number,
  limits: { maxZstdRead?: number; maxFrameOutput?: number; maxLine?: number } = {},
) {
  const sent: { entries: TranscriptEntry[]; synced: boolean; end: TranscriptEnd | null }[] = [];
  const f = new TranscriptFollower({
    path,
    tail,
    parser: dshParser,
    framing: "zstd",
    ...limits,
    send: async (entries, synced, end) => {
      sent.push({ entries, synced, end });
    },
    pollMs: 5,
  });
  return { f, sent, texts: () => sent.flatMap((s) => s.entries.map((e) => e.text)) };
}

async function until(pred: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 2));
  }
}

test("zstd: the last tail entries across frames, then each new complete frame", async (t) => {
  const path = join(home(t), RECORD);
  writeFileSync(path, Buffer.concat([z(said("a") + said("b")), z(said("c")), z(said("d"))]));
  const { f, sent, texts } = follow(path, 2);
  t.after(() => f.close());
  await f.start();
  assert.deepEqual(texts(), ["c", "d"]);
  assert.equal(sent[0]?.synced, true);
  // A frame being written is not read; a line split across two frames is read once whole.
  const next = z(said("e") + user("user", "f").slice(0, 10));
  appendFileSync(path, next.subarray(0, 5));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(texts(), ["c", "d"]);
  // The frame's rest: read at its own poll, its half line kept until the next frame ends it.
  appendFileSync(path, next.subarray(5));
  await until(() => texts().includes("e"));
  await new Promise((r) => setTimeout(r, 30));
  appendFileSync(path, z(`${user("user", "f").slice(10)}\n`));
  await until(() => texts().includes("f"));
  assert.deepEqual(texts(), ["c", "d", "e", "f"]);
});

test("zstd: a frame still being written at the start is read once it is whole", async (t) => {
  const path = join(home(t), RECORD);
  const last = z(said("b"));
  writeFileSync(path, Buffer.concat([z(said("a")), last.subarray(0, 6)]));
  const { f, texts } = follow(path, 5);
  t.after(() => f.close());
  await f.start();
  assert.deepEqual(texts(), ["a"]);
  appendFileSync(path, last.subarray(6));
  await until(() => texts().includes("b"));
  assert.deepEqual(texts(), ["a", "b"]);
});

test("zstd: a record that is not Zstandard ends unreadable", async (t) => {
  const path = join(home(t), RECORD);
  writeFileSync(path, said("plain text"));
  const { f, sent } = follow(path, 5);
  await f.start();
  assert.deepEqual(sent, [{ entries: [], synced: false, end: "unreadable" }]);
  const good = join(home(t), "good.zstd");
  writeFileSync(good, z(said("a")));
  const g = follow(good, 5);
  await g.f.start();
  appendFileSync(good, "garbage after the frames");
  await until(() => g.sent.some((s) => s.end !== null));
  assert.equal(g.sent.at(-1)?.end, "unreadable");
});

// Fails if a frame that decodes to more than the cap is decoded whole (a few KB on disk can be
// gigabytes decoded), or if skipping it stops the lines before and after it.
test("zstd: a frame decoding past the cap is skipped, the others read", async (t) => {
  const path = join(home(t), RECORD);
  const bomb = z("x".repeat(200_000));
  assert.ok(bomb.length < 1000, "small on disk");
  writeFileSync(path, Buffer.concat([z(said("a")), bomb, z(said("b"))]));
  const { f, sent, texts } = follow(path, 10, { maxFrameOutput: 64 * 1024 });
  t.after(() => f.close());
  await f.start();
  const skipped = "[a part of the record was skipped: it decodes to more than 65536 bytes]";
  assert.deepEqual(texts(), ["a", skipped, "b"], "the skip is said, not silent");
  assert.equal(f2kind(sent, skipped), "unknown");
  appendFileSync(path, Buffer.concat([bomb, z(said("c"))]));
  await until(() => texts().includes("c"));
  assert.deepEqual(texts(), ["a", skipped, "b", skipped, "c"]);
});

// Fails if a line split across frames is held past the cap (it would grow without bound), or
// the lines after it are lost.
test("zstd: a split line past the cap is dropped up to its newline", async (t) => {
  const path = join(home(t), RECORD);
  writeFileSync(path, z(said("a")));
  const { f, texts } = follow(path, 10, { maxLine: 1000 });
  t.after(() => f.close());
  await f.start();
  appendFileSync(path, z("y".repeat(1500)));
  await new Promise((r) => setTimeout(r, 30));
  appendFileSync(path, z(`${"y".repeat(500)}\n${said("b")}`));
  await until(() => texts().includes("b"));
  const skipped = "[a line of the record was skipped: it is longer than 1000 characters]";
  assert.deepEqual(texts(), ["a", skipped, "b"], "the drop is said, not silent");
});

// Fails if a frame larger than a read is waited on for ever (the follower empty, never ending),
// at a poll or at the start.
test("zstd: a frame larger than a read ends unreadable, at a poll and at the start", async (t) => {
  const path = join(home(t), RECORD);
  const big = zstdCompressSync(randomBytes(4096));
  writeFileSync(path, z(said("a")));
  const polled = follow(path, 10, { maxZstdRead: 1024 });
  await polled.f.start();
  appendFileSync(path, big);
  await until(() => polled.sent.some((s) => s.end !== null));
  assert.equal(polled.sent.at(-1)?.end, "unreadable");
  // At the start: what is held waiting for a frame to end is bounded too.
  const partial = join(home(t), "partial.zstd");
  writeFileSync(partial, Buffer.concat([z(said("a")), big.subarray(0, big.length - 1)]));
  const start = follow(partial, 10, { maxZstdRead: 1024 });
  await start.f.start();
  assert.equal(start.sent.at(-1)?.end, "unreadable");
});

function f2kind(sent: { entries: TranscriptEntry[] }[], text: string): string | undefined {
  return sent.flatMap((s) => s.entries).find((e) => e.text === text)?.kind;
}
