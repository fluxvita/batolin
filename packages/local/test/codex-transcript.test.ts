// Codex's session record (adapters/codex/transcript.ts): how its lines are classified, where the
// record is found, and following it through the adapter. Records are made up here in the shape the
// source of Codex 0.179.0 writes; nothing under ~/.codex is read.

import assert from "node:assert/strict";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import type { AdapterLink } from "../src/adapters/claude-code/link.ts";
import { CodexAdapter } from "../src/adapters/codex/adapter.ts";
import {
  codexParser,
  findRecord,
  parseCodexTokenCount,
  readLatestContext,
} from "../src/adapters/codex/transcript.ts";
import { AmbiguousRecord, type TranscriptEntry } from "../src/adapters/transcript.ts";
import { until } from "./helpers.ts";

const T = "2026-12-23T10:00:00.000Z";
const S1 = "0f8e2c1a-5b7d-4e3f-9a6c-2d1b0e9f8a7c";
const R2 = "7c6b5a49-3e2d-4f10-8a9b-c8d7e6f5a4b3";
const BATCH = "[batolin] 1 message from other agents or sources, not your user; x";

const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: T, type, payload });
const item = (payload: unknown) => line("response_item", payload);
const put = (text: string) =>
  line("event_msg", {
    type: "item_completed",
    thread_id: S1,
    turn_id: "t1",
    item: { type: "UserMessage", id: "u1", content: [{ type: "text", text, text_elements: [] }] },
  });
const parsed = (...lines: string[]) => {
  const parse = codexParser();
  return lines.flatMap((l) => parse(l));
};

// Fails if the context Codex records under role user (AGENTS.md, the environment) is shown as
// something a person said, or a message is shown twice.
test("what was put in: by Codex's event, not by role user; a batch is batolin's", () => {
  assert.deepEqual(
    parsed(
      line("session_meta", { id: S1, cwd: "/work" }),
      item({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "<environment_context>…" }],
      }),
      item({ type: "message", role: "developer", content: [{ type: "input_text", text: "d" }] }),
      item({ type: "message", role: "user", content: [{ type: "input_text", text: "fix it" }] }),
      put("fix it"),
      put(BATCH),
      line("event_msg", { type: "token_count", info: null }),
    ),
    [
      { at: T, kind: "user", text: "fix it" },
      { at: T, kind: "batolin", text: BATCH },
    ],
  );
  assert.deepEqual(parsed(line("event_msg", { type: "user_message", message: "legacy" })), [
    { at: T, kind: "user", text: "legacy" },
  ]);
});

test("the assistant's text, calls of each kind, results named after their call", () => {
  assert.deepEqual(
    parsed(
      item({ type: "reasoning", summary: [{ type: "summary_text", text: "hidden" }] }),
      item({
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Running it." }],
      }),
      // The same message again, as the paginated mode's event.
      line("event_msg", {
        type: "item_completed",
        item: { type: "AgentMessage", content: [{ type: "Text", text: "Running it." }] },
      }),
      item({
        type: "function_call",
        call_id: "c1",
        name: "exec_command",
        arguments: '{"cmd":"ls"}',
      }),
      item({ type: "function_call_output", call_id: "c1", output: "total 0" }),
      item({ type: "custom_tool_call", call_id: "c2", name: "apply_patch", input: "*** Begin" }),
      item({
        type: "custom_tool_call_output",
        call_id: "c2",
        output: [
          { type: "input_text", text: "ok" },
          { type: "input_image", image_url: "data:" },
        ],
      }),
      item({
        type: "local_shell_call",
        call_id: "c3",
        status: "completed",
        action: { type: "exec", command: ["git", "status"] },
      }),
      item({ type: "function_call_output", call_id: "unseen", output: "late" }),
    ),
    [
      { at: T, kind: "assistant", text: "Running it." },
      { at: T, kind: "tool_call", tool: "exec_command", text: "ls" },
      { at: T, kind: "tool_result", tool: "exec_command", text: "total 0" },
      { at: T, kind: "tool_call", tool: "apply_patch", text: "*** Begin" },
      { at: T, kind: "tool_result", tool: "apply_patch", text: "ok\n[image]" },
      { at: T, kind: "tool_call", tool: "local_shell", text: "git status" },
      { at: T, kind: "tool_result", text: "late" },
    ],
  );
});

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-codexrec-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Writes a rollout of the day in its name; returns its path. */
function rollout(h: string, time: string, ids: string, content: string | Buffer = "", zst = "") {
  const [y, m, d] = time.slice(0, 10).split("-") as [string, string, string];
  const path = join(h, "sessions", y, m, d, `rollout-${time}-${ids}.jsonl${zst}`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

test("findRecord: the newest of the session's, its lines before the compressed form", async (t) => {
  const h = home(t);
  assert.equal(await findRecord(h, S1), null, "no sessions directory");
  rollout(h, "2026-12-23T09-00-00", R2);
  assert.equal(await findRecord(h, S1), null, "another session's");
  const cold = rollout(h, "2026-12-01T10-00-00", S1, "", ".zst");
  assert.deepEqual(await findRecord(h, S1), { path: cold, framing: "zstd" });
  const plain = rollout(h, "2026-12-01T10-00-00", S1);
  assert.deepEqual(await findRecord(h, S1), { path: plain, framing: "lines" });
  // Reverted: the session's id kept, a new record.
  const reverted = rollout(h, "2026-12-02T08-00-00", `${S1}_${R2}`);
  assert.deepEqual(await findRecord(h, S1), { path: reverted, framing: "lines" });
  rollout(h, "2026-12-02T08-00-00", S1);
  await assert.rejects(findRecord(h, S1), AmbiguousRecord);
  assert.equal(await findRecord(h, "../x"), null);
});

// Fails if a link, in place of the record or of a directory on the way, is followed.
test("findRecord: nothing reached through a symbolic link", async (t) => {
  const h = home(t);
  const other = home(t);
  const real = rollout(other, "2026-12-01T10-00-00", S1);
  mkdirSync(join(h, "sessions", "2026", "12"), { recursive: true });
  symlinkSync(dirname(real), join(h, "sessions", "2026", "12", "01"));
  assert.equal(await findRecord(h, S1), null, "a linked day");
  mkdirSync(join(h, "sessions", "2026", "12", "02"));
  symlinkSync(
    real,
    join(h, "sessions", "2026", "12", "02", `rollout-2026-12-02T10-00-00-${S1}.jsonl`),
  );
  assert.equal(await findRecord(h, S1), null, "a linked record");
  const linked = join(home(t), "home");
  mkdirSync(linked);
  symlinkSync(join(other, "sessions"), join(linked, "sessions"));
  assert.equal(await findRecord(linked, S1), null, "a linked sessions directory");
});

/** The adapter holding S1 under `h`, and what it hands back. */
async function rig(t: TestContext, h: string) {
  const sent: { tid: string; entries: TranscriptEntry[]; end?: { reason: string } }[] = [];
  let closed: () => void = () => {};
  const start = {
    argv: ["codex"],
    cwd: "/work",
    permission_mode: null,
    prompt: "",
    env: { CODEX_HOME: h },
  };
  const ref = { line: "default", seat: "review", instance: "1.1", session_id: S1, pid: 0 };
  const launch = {
    launch: "L1",
    line: "default",
    seat: "review",
    resume: null,
    first_launch: "L1",
  };
  const link: AdapterLink = {
    request: async (op, params) => {
      if (op === "adapter.transcript") sent.push(params as never);
      return {};
    },
    attach: async (onEvent) => {
      await onEvent({ event: "instances", instances: [{ ...ref, launch: { ...launch, start } }] });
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
    transcriptPollMs: 5,
  });
  const running = adapter.run();
  t.after(async () => {
    adapter.stop();
    await running;
  });
  await until(() => adapter.instances().length === 1);
  const open = (tid: string, instance = "1.1", more: object = {}) =>
    adapter.onEvent({
      ...{ event: "transcript.open", tid, instance, session_id: S1, tail: 2, ...more },
    } as never);
  const texts = (tid: string) =>
    sent.filter((s) => s.tid === tid).flatMap((s) => s.entries.map((e) => e.text));
  const end = (tid: string) => sent.find((s) => s.tid === tid && s.end)?.end?.reason;
  return { adapter, open, texts, end };
}

test("transcript.open: the last entries, then new ones; compressed ones read too", async (t) => {
  const h = home(t);
  const path = rollout(h, "2026-12-23T10-00-00", S1, `${put("a")}\n${put("b")}\n${put("c")}\n`);
  const r = await rig(t, h);
  await r.open("t1");
  assert.deepEqual(r.texts("t1"), ["b", "c"]);
  appendFileSync(path, `${put("d")}\n`);
  await until(() => r.texts("t1").includes("d"));
  await r.adapter.onEvent({ event: "transcript.close", tid: "t1" } as never);
  // Compressed by Codex: the whole record as one frame, the lines gone.
  rmSync(path);
  const lines = `${put("x")}\n${put("y")}\n${put("z")}\n`;
  rollout(h, "2026-12-23T10-00-00", S1, zstdCompressSync(Buffer.from(lines)), ".zst");
  await r.open("t2");
  assert.deepEqual(r.texts("t2"), ["y", "z"]);
  // Line breaks for a stream that asks (#1096).
  const text = Buffer.from(`${put("# w\n\n- a")}\n`);
  rollout(h, "2026-12-23T10-00-00", S1, zstdCompressSync(text), ".zst");
  await r.open("t3", "1.1", { line_breaks: true });
  await r.open("t4");
  assert.deepEqual([r.texts("t3"), r.texts("t4")], [["# w\n\n- a"], ["# w  - a"]]);
});

test("transcript.open: no record or not this instance ends gone; two newest, unreadable", async (t) => {
  const h = home(t);
  const r = await rig(t, h);
  await r.open("t1");
  assert.equal(r.end("t1"), "gone");
  rollout(h, "2026-12-23T10-00-00", S1, `${put("a")}\n`);
  await r.open("t2", "9.9");
  assert.deepEqual([r.end("t2"), r.texts("t2")], ["gone", []]);
  rollout(h, "2026-12-23T10-00-00", `${S1}_${R2}`, `${put("b")}\n`);
  await r.open("t3");
  assert.deepEqual([r.end("t3"), r.texts("t3")], ["unreadable", []]);
});

test("readLatestContext: reads token_count (full window and numerator-only), caches by stat, and supports zstd", async (t) => {
  const h = home(t);
  const tc = (
    input: number,
    output: number,
    window?: number,
    extra: Record<string, unknown> = {},
  ) =>
    JSON.stringify({
      timestamp: "2026-12-23T10:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 999_999, output_tokens: 999, total_tokens: 1_000_998 },
          last_token_usage: {
            input_tokens: input,
            cached_input_tokens: 4_000,
            output_tokens: output,
            total_tokens: input + output,
          },
          ...(window === undefined ? {} : { model_context_window: window }),
          ...extra,
        },
      },
    });
  assert.deepEqual(parseCodexTokenCount(tc(54_869, 5, 258_400)), {
    used_percentage: 21.2,
    context_window_size: 258_400,
    used_tokens: 54_874,
    source: "rollout",
  });
  assert.deepEqual(parseCodexTokenCount(tc(80_000, 120)), {
    used_tokens: 80_120,
    source: "rollout",
  });
  const path = rollout(h, "2026-12-23T10-00-00", S1, `${put("hi")}\n${tc(54_869, 5, 258_400)}\n`);
  const rec = await findRecord(h, S1);
  assert.ok(rec !== null);
  const first = await readLatestContext(rec);
  assert.deepEqual(first?.context, {
    used_percentage: 21.2,
    context_window_size: 258_400,
    used_tokens: 54_874,
    source: "rollout",
  });
  const same = await readLatestContext(rec, first?.stat);
  assert.equal(same?.unchanged, true);
  appendFileSync(path, `${tc(129_200, 0, 258_400)}\n`);
  const second = await readLatestContext(rec, first?.stat);
  assert.deepEqual(second?.context, {
    used_percentage: 50,
    context_window_size: 258_400,
    used_tokens: 129_200,
    source: "rollout",
  });
  // Compressed zstd rollout.
  rmSync(path);
  rollout(
    h,
    "2026-12-23T10-00-00",
    S1,
    zstdCompressSync(Buffer.from(`${put("hi")}\n${tc(206_720, 0, 258_400)}\n`)),
    ".zst",
  );
  const zrec = await findRecord(h, S1);
  assert.ok(zrec !== null && zrec.framing === "zstd");
  const zread = await readLatestContext(zrec);
  assert.deepEqual(zread?.context, {
    used_percentage: 80,
    context_window_size: 258_400,
    used_tokens: 206_720,
    source: "rollout",
  });
});

test("readLatestContext: oversized unpacked or corrupt zstd returns stat with null context and caches unchanged", async (t) => {
  const h = home(t);
  // Compressed bytes are tiny, while unpacked output exceeds the 16 MiB limit.
  const compressed = zstdCompressSync(Buffer.alloc(17 * 1024 * 1024, "a"));
  assert.ok(compressed.length < 16 * 1024 * 1024);
  const zpath = rollout(h, "2026-12-23T10-00-00", S1, compressed, ".zst");
  const rec = await findRecord(h, S1);
  assert.ok(rec !== null && rec.framing === "zstd");

  const first = await readLatestContext(rec);
  assert.ok(first !== null);
  assert.equal(first.context, null);
  assert.equal(first.unchanged, undefined);
  assert.equal(first.stat.size, compressed.length);

  const second = await readLatestContext(rec, first.stat);
  assert.ok(second !== null);
  assert.equal(second.unchanged, true);
  assert.equal(second.context, null);

  // Malformed zstd bytes also preserve stat instead of returning null.
  writeFileSync(zpath, Buffer.from("not-a-valid-zstd-frame"));
  const bad = await readLatestContext(rec, first.stat);
  assert.ok(bad !== null);
  assert.equal(bad.context, null);
  assert.equal(bad.unchanged, undefined);
  const badAgain = await readLatestContext(rec, bad.stat);
  assert.equal(badAgain?.unchanged, true);
});

test("readLatestContext: rejects symlinks, handles zero/post-compaction/invalid token_count, and bounds plain tail to 2 MiB", async (t) => {
  const h = home(t);
  const tcLine = (usage: Record<string, unknown>, window?: number) =>
    JSON.stringify({
      timestamp: T,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: usage,
          ...(window === undefined ? {} : { model_context_window: window }),
        },
      },
    });

  // Zero-token event and post-compaction (input=0, output=0, total>0) event.
  assert.deepEqual(
    parseCodexTokenCount(tcLine({ input_tokens: 0, output_tokens: 0, total_tokens: 0 }, 258_400)),
    {
      used_percentage: 0,
      context_window_size: 258_400,
      used_tokens: 0,
      source: "rollout",
    },
  );
  assert.deepEqual(
    parseCodexTokenCount(
      tcLine({ input_tokens: 0, output_tokens: 0, total_tokens: 61_093 }, 258_400),
    ),
    {
      used_percentage: 23.6,
      context_window_size: 258_400,
      used_tokens: 61_093,
      source: "rollout",
    },
  );
  // Negative, non-numeric, or malformed JSON lines are ignored.
  assert.equal(
    parseCodexTokenCount(tcLine({ input_tokens: -5, output_tokens: 0, total_tokens: 10 }, 258_400)),
    null,
  );
  assert.equal(
    parseCodexTokenCount(
      tcLine({ input_tokens: "100", output_tokens: 0, total_tokens: 100 }, 258_400),
    ),
    null,
  );
  assert.equal(parseCodexTokenCount("not-json token_count"), null);

  // Symlink rejection (O_NOFOLLOW) on both plain .jsonl and compressed .jsonl.zst.
  const plainTarget = join(h, "real.jsonl");
  const plainLink = join(h, "link.jsonl");
  writeFileSync(
    plainTarget,
    `${tcLine({ input_tokens: 10_000, output_tokens: 0, total_tokens: 10_000 }, 258_400)}\n`,
  );
  symlinkSync(plainTarget, plainLink);
  assert.equal(await readLatestContext({ path: plainLink, framing: "lines" }), null);

  const zstTarget = join(h, "real.jsonl.zst");
  const zstLink = join(h, "link.jsonl.zst");
  writeFileSync(
    zstTarget,
    zstdCompressSync(
      Buffer.from(
        `${tcLine({ input_tokens: 10_000, output_tokens: 0, total_tokens: 10_000 }, 258_400)}\n`,
      ),
    ),
  );
  symlinkSync(zstTarget, zstLink);
  assert.equal(await readLatestContext({ path: zstLink, framing: "zstd" }), null);

  // Plain .jsonl tail read stops at 2 MiB from EOF.
  const bigPath = join(h, "big-tail.jsonl");
  const padLine = `${JSON.stringify({ timestamp: T, type: "response_item", payload: { type: "message", role: "assistant", content: "x".repeat(4000) } })}\n`;
  writeFileSync(
    bigPath,
    `${tcLine({ input_tokens: 20_000, output_tokens: 0, total_tokens: 20_000 }, 258_400)}\n${padLine.repeat(600)}`,
  );
  const bigRead = await readLatestContext({ path: bigPath, framing: "lines" });
  assert.equal(bigRead?.context, null);
  appendFileSync(
    bigPath,
    `${tcLine({ input_tokens: 51_680, output_tokens: 0, total_tokens: 51_680 }, 258_400)}\n`,
  );
  const bigAfter = await readLatestContext({ path: bigPath, framing: "lines" }, bigRead?.stat);
  assert.deepEqual(bigAfter?.context, {
    used_percentage: 20,
    context_window_size: 258_400,
    used_tokens: 51_680,
    source: "rollout",
  });
});
