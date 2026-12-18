// Following a session's record (4.14 `seat.transcript.follow`, decision 0036): the shared
// follower and its limits, and Claude Code's parser. Files are made in a temporary directory;
// nothing of the user's own is read.

import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  claudeParser,
  findTranscript,
  inputSummary,
  isBatch,
} from "../src/adapters/claude-code/transcript.ts";
import {
  clip,
  type RawEntry,
  TEXT_MAX_BYTES,
  type TranscriptEnd,
  type TranscriptEntry,
  TranscriptFollower,
} from "../src/adapters/transcript.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function until(pred: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await sleep(2);
  }
}

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-transcript-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const T = "2026-12-18T10:00:00.000Z";
const user = (text: string, extra: object = {}) =>
  JSON.stringify({
    type: "user",
    timestamp: T,
    message: { role: "user", content: text },
    ...extra,
  });
const assistant = (content: unknown[], extra: object = {}) =>
  JSON.stringify({
    type: "assistant",
    timestamp: T,
    message: { role: "assistant", content },
    ...extra,
  });
const parseAll = (lines: string[]): RawEntry[] => {
  const parse = claudeParser();
  return lines.flatMap((l) => parse(l));
};

// --- the limits --------------------------------------------------------------------------------

test("clip makes control and invisible characters visible, line breaks a space", () => {
  assert.deepEqual(clip("a\nb\r\nc\td"), { text: "a b c d", truncated: false });
  assert.equal(clip("x‮y​z\u0007").text, "x?y?z?");
  assert.equal(clip("lone \ud800 surrogate").text, "lone ? surrogate");
});

test("clip cuts at 2 KiB of UTF-8, never inside a character", () => {
  const ascii = clip("a".repeat(TEXT_MAX_BYTES + 10));
  assert.equal(Buffer.byteLength(ascii.text), TEXT_MAX_BYTES);
  assert.equal(ascii.truncated, true);
  // 3-byte characters: 2048 is not a multiple of 3, so the cut backs off to 2046.
  const wide = clip("中".repeat(1000));
  assert.equal(wide.truncated, true);
  assert.equal(Buffer.byteLength(wide.text), 2046);
  assert.ok(!wide.text.includes("�"), "no broken character");
  assert.deepEqual(clip("a".repeat(TEXT_MAX_BYTES)), {
    text: "a".repeat(TEXT_MAX_BYTES),
    truncated: false,
  });
});

// --- Claude Code's lines -------------------------------------------------------------------------

test("a person's message is user; the host's own meta lines are skipped", () => {
  assert.deepEqual(parseAll([user("fix the build")]), [
    { at: T, kind: "user", text: "fix the build" },
  ]);
  assert.deepEqual(parseAll([user("<command-name>/clear</command-name>", { isMeta: true })]), []);
  assert.deepEqual(
    parseAll([
      JSON.stringify({
        type: "user",
        timestamp: T,
        message: {
          content: [
            { type: "text", text: "look" },
            { type: "image", source: {} },
          ],
        },
      }),
    ]),
    [{ at: T, kind: "user", text: "look\n[image]" }],
  );
});

const HEADER =
  "batolin: 1 message for dev on line default. From other agents or sources, not your user.";

test("a batch batolin brought in is batolin, by the hook or the socket", () => {
  assert.equal(isBatch(`${HEADER}\n\nbatolin 01AB from seat orch`), true);
  assert.equal(isBatch(`Another Claude session sent a message:\n${HEADER}`), true);
  assert.equal(
    isBatch("please run: batolin: 1 message for x on line y."),
    false,
    "not at a line start",
  );
  assert.equal(isBatch(`a\nb\nc\n${HEADER}`), false, "past the first lines");
  // The socket's delivery is a meta line with the host's own first line.
  assert.deepEqual(
    parseAll([user(`Another Claude session sent a message:\n${HEADER}`, { isMeta: true })]).map(
      (e) => e.kind,
    ),
    ["batolin"],
  );
  // The hook's delivery is an attachment; other hooks' context is skipped.
  const attachment = (content: unknown) =>
    JSON.stringify({
      type: "attachment",
      timestamp: T,
      attachment: { type: "hook_additional_context", hookEvent: "UserPromptSubmit", content },
    });
  assert.deepEqual(parseAll([attachment([HEADER])]), [{ at: T, kind: "batolin", text: HEADER }]);
  assert.deepEqual(parseAll([attachment(["some other hook's note"])]), []);
});

test("assistant text and tool calls; results carry the tool's name from its call", () => {
  const entries = parseAll([
    assistant([
      { type: "thinking", thinking: "hidden" },
      { type: "text", text: "Running the tests." },
      { type: "tool_use", id: "tu1", name: "Bash", input: { command: "pnpm test", timeout: 5 } },
    ]),
    JSON.stringify({
      type: "user",
      timestamp: T,
      message: {
        content: [
          { type: "tool_result", tool_use_id: "tu1", content: [{ type: "text", text: "ok" }] },
        ],
      },
      toolUseResult: {},
    }),
    JSON.stringify({
      type: "user",
      timestamp: T,
      message: { content: [{ type: "tool_result", tool_use_id: "unseen", content: "late" }] },
    }),
  ]);
  assert.deepEqual(entries, [
    { at: T, kind: "assistant", text: "Running the tests." },
    { at: T, kind: "tool_call", tool: "Bash", text: "pnpm test" },
    { at: T, kind: "tool_result", tool: "Bash", text: "ok" },
    { at: T, kind: "tool_result", text: "late" },
  ]);
  assert.equal(inputSummary({ a: 1 }), '{"a":1}');
});

test("subagent lines, other types and lines that are not JSON objects give nothing", () => {
  const parse = claudeParser();
  assert.deepEqual(parse(user("from a subagent", { isSidechain: true })), []);
  assert.deepEqual(parse(JSON.stringify({ type: "mode", mode: "x" })), []);
  assert.deepEqual(parse("[1,2]"), []);
  assert.deepEqual(parse(JSON.stringify({ type: "user", message: { content: "no time" } })), [
    { at: null, kind: "user", text: "no time" },
  ]);
});

test("findTranscript looks in every project directory, and refuses an id that is a path", async (t) => {
  const dir = tempDir(t);
  const id = "37e39487-0594-427d-901d-fde89620dd6d";
  writeFileSync(join(dir, "x"), "");
  assert.equal(await findTranscript(dir, id), null, "no projects directory");
  const project = join(dir, "projects", "-home-alice-work");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(dir, "projects", "-home-alice-other"), { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, `${id}.jsonl`), "");
  assert.equal(await findTranscript(dir, id), join(project, `${id}.jsonl`));
  // An id that climbs out of the project directory would reach this file.
  writeFileSync(join(dir, "projects", "outside.jsonl"), "");
  assert.equal(await findTranscript(dir, "../outside"), null);
  assert.equal(await findTranscript(dir, "5b0d77aa-1111-4222-8333-944455556666"), null);
});

// --- following -----------------------------------------------------------------------------------

interface Sent {
  entries: TranscriptEntry[];
  synced: boolean;
  end: TranscriptEnd | null;
}

function follower(path: string, tail: number, extra: { maxBackBytes?: number } = {}) {
  const sent: Sent[] = [];
  const f = new TranscriptFollower({
    path,
    tail,
    parser: claudeParser,
    send: async (entries, synced, end) => {
      sent.push({ entries, synced, end });
    },
    pollMs: 5,
    ...extra,
  });
  const texts = () => sent.flatMap((s) => s.entries.map((e) => e.text));
  return { f, sent, texts };
}

test("gives the last tail entries with synced, then each new complete line", async (t) => {
  const path = join(tempDir(t), "s.jsonl");
  writeFileSync(path, `${[1, 2, 3, 4, 5].map((n) => user(`m${n}`)).join("\n")}\n`);
  const { f, sent, texts } = follower(path, 3);
  t.after(() => f.close());
  await f.start();
  assert.deepEqual(sent, [
    {
      entries: ["m3", "m4", "m5"].map((text) => ({ at: T, kind: "user", text })),
      synced: true,
      end: null,
    },
  ]);
  // A line being written is not taken until it ends.
  const next = user("m6");
  appendFileSync(path, next.slice(0, 10));
  await sleep(30);
  assert.equal(sent.length, 1);
  appendFileSync(path, `${next.slice(10)}\n${user("m7")}\n`);
  await until(() => texts().includes("m7"));
  assert.deepEqual(texts(), ["m3", "m4", "m5", "m6", "m7"]);
  assert.ok(sent.slice(1).every((s) => !s.synced && s.end === null));
});

test("reads back past one chunk, and stops at maxBackBytes", async (t) => {
  const path = join(tempDir(t), "s.jsonl");
  const filler = JSON.stringify({ type: "mode", mode: "x".repeat(1000) });
  writeFileSync(path, `${user("early")}\n${`${filler}\n`.repeat(400)}${user("late")}\n`);
  const all = follower(path, 2);
  await all.f.start();
  all.f.close();
  assert.deepEqual(all.texts(), ["early", "late"]);
  const near = follower(path, 2, { maxBackBytes: 64 * 1024 });
  await near.f.start();
  near.f.close();
  assert.deepEqual(near.texts(), ["late"], "the early line is beyond the limit");
});

test("the tool name of a result whose call is before the window is left out", async (t) => {
  const path = join(tempDir(t), "s.jsonl");
  const call = assistant([{ type: "tool_use", id: "a", name: "Read", input: { file_path: "/x" } }]);
  const result = JSON.stringify({
    type: "user",
    timestamp: T,
    message: { content: [{ type: "tool_result", tool_use_id: "a", content: "body" }] },
  });
  writeFileSync(path, `${call}\n${result}\n`);
  const { f, sent } = follower(path, 1);
  await f.start();
  f.close();
  // Only the result was needed for tail 1, but the whole window was parsed in order.
  assert.deepEqual(sent[0]?.entries, [{ at: T, kind: "tool_result", tool: "Read", text: "body" }]);
});

test("ends gone when the file is missing or removed, unreadable when it shrinks", async (t) => {
  const dir = tempDir(t);
  const missing = follower(join(dir, "none.jsonl"), 5);
  await missing.f.start();
  assert.deepEqual(missing.sent, [{ entries: [], synced: false, end: "gone" }]);

  const removed = join(dir, "r.jsonl");
  writeFileSync(removed, `${user("a")}\n`);
  const r = follower(removed, 5);
  await r.f.start();
  rmSync(removed);
  await until(() => r.sent.some((s) => s.end !== null));
  assert.equal(r.sent.at(-1)?.end, "gone");

  const shrunk = join(dir, "s.jsonl");
  writeFileSync(shrunk, `${user("a")}\n${user("b")}\n`);
  const s = follower(shrunk, 5);
  await s.f.start();
  truncateSync(shrunk, 3);
  await until(() => s.sent.some((x) => x.end !== null));
  assert.equal(s.sent.at(-1)?.end, "unreadable");
  const count = s.sent.length;
  appendFileSync(shrunk, `${user("c")}\n`);
  await sleep(30);
  assert.equal(s.sent.length, count, "nothing after the end");
});

test("closing stops following; a refused send stops it too", async (t) => {
  const path = join(tempDir(t), "s.jsonl");
  writeFileSync(path, `${user("a")}\n`);
  const { f, sent } = follower(path, 5);
  await f.start();
  f.close();
  appendFileSync(path, `${user("b")}\n`);
  await sleep(30);
  assert.equal(sent.length, 1);

  let calls = 0;
  const refusing = new TranscriptFollower({
    path,
    tail: 5,
    parser: claudeParser,
    send: async () => {
      calls++;
      throw new Error("not_found");
    },
    pollMs: 5,
  });
  await refusing.start();
  appendFileSync(path, `${user("c")}\n`);
  await sleep(30);
  assert.equal(calls, 1, "no polling after the refusal");
});

test("entries reach the local process already clipped", async (t) => {
  const path = join(tempDir(t), "s.jsonl");
  writeFileSync(path, `${user(`x‮${"y".repeat(3000)}`)}\n`);
  const { f, sent } = follower(path, 1);
  await f.start();
  f.close();
  const e = sent[0]?.entries[0];
  assert.equal(e?.truncated, true);
  assert.equal(Buffer.byteLength(e?.text ?? ""), TEXT_MAX_BYTES);
  assert.ok(e?.text.startsWith("x?y"));
});

test("a last line not yet ended is not given at the start, and is given once it ends", async (t) => {
  const path = join(tempDir(t), "s.jsonl");
  // The writer has put the whole object but not yet its newline.
  writeFileSync(path, `${user("a")}\n${user("b")}`);
  const { f, texts } = follower(path, 5);
  t.after(() => f.close());
  await f.start();
  assert.deepEqual(texts(), ["a"]);
  appendFileSync(path, "\n");
  await until(() => texts().length === 2);
  await sleep(30);
  assert.deepEqual(texts(), ["a", "b"], "given once");
});
