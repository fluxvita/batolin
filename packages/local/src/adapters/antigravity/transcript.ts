// Antigravity's conversation record for `seat.transcript.follow` (4.11 "Antigravity", 4.14):
// `<data directory>/brain/<conversation id>/.system_generated/logs/transcript.jsonl`, one step
// per line, appended as each step is done (research/antigravity-probes §10). The format is not a
// public contract: what is not recognized is skipped, never guessed at.
//
// - `USER_INPUT`: the host wraps the text in `<USER_REQUEST>`, which is taken off. It is `user`,
//   except a batch batolin's hook brought in: `source` `SYSTEM_SDK` with 4.6's batch header,
//   which is `batolin`.
// - `PLANNER_RESPONSE`: its `content` is `assistant`; each of its `tool_calls` is `tool_call`.
// - `GENERIC` right after tool calls is a call's result, `tool_result`, in the calls' order.
// - `SYSTEM_MESSAGE` and every other type are skipped.

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { isBatch, type LineParser, plainUnder, type RawEntry } from "../transcript.ts";
import { APP_DIR, CLI_DIR } from "./discover.ts";
import { CONVERSATION_ID } from "./summaries.ts";

const WRAP_OPEN = "<USER_REQUEST>\n";
const WRAP_CLOSE = "\n</USER_REQUEST>";

/** The text inside the host's `<USER_REQUEST>` wrapping, or the text as it is. */
export function unwrap(text: string): string {
  const start = text.startsWith(WRAP_OPEN) ? WRAP_OPEN.length : 0;
  if (start === 0) return text;
  const end = text.indexOf(WRAP_CLOSE, start);
  return end < 0 ? text.slice(start) : text.slice(start, end);
}

// The one argument that says what a call does, for the tools that have one; else the whole set.
const SUMMARY_ARGS = [
  "CommandLine",
  "AbsolutePath",
  "Path",
  "TargetFile",
  "SearchPath",
  "Query",
  "Url",
  "toolSummary",
];

/** The call's arguments in short (4.11: "调用参数的摘要"). */
export function argsSummary(args: unknown): string {
  if (!isObject(args)) return args === undefined ? "" : JSON.stringify(args);
  for (const name of SUMMARY_ARGS) {
    if (typeof args[name] === "string") return args[name];
  }
  return JSON.stringify(args);
}

/** A fresh parser for one conversation's record. */
export function antigravityParser(): LineParser {
  // The names of calls whose results have not come yet, in order.
  let waiting: string[] = [];
  return (line) => {
    const r: unknown = JSON.parse(line);
    if (!isObject(r)) return [];
    const at = typeof r["created_at"] === "string" ? r["created_at"] : null;
    const content = typeof r["content"] === "string" ? r["content"] : "";
    switch (r["type"]) {
      case "USER_INPUT": {
        waiting = [];
        const text = unwrap(content);
        if (r["source"] === "SYSTEM_SDK" && isBatch(text)) return [{ at, kind: "batolin", text }];
        return text === "" ? [] : [{ at, kind: "user", text }];
      }
      case "PLANNER_RESPONSE": {
        const out: RawEntry[] = content === "" ? [] : [{ at, kind: "assistant", text: content }];
        const calls = Array.isArray(r["tool_calls"]) ? r["tool_calls"] : [];
        waiting = [];
        for (const call of calls) {
          if (!isObject(call) || typeof call["name"] !== "string") continue;
          waiting.push(call["name"]);
          out.push({ at, kind: "tool_call", tool: call["name"], text: argsSummary(call["args"]) });
        }
        return out;
      }
      case "GENERIC": {
        const tool = waiting.shift();
        if (tool === undefined) return [];
        return [{ at, kind: "tool_result", tool, text: content }];
      }
      default:
        return [];
    }
  };
}

/**
 * The record of a conversation: under the data directory of the program it belongs to first
 * (`app_data_dir`), then the other's. Only a regular file reached through real directories counts,
 * never through a symbolic link. Null when
 * there is none, or when the id is not shaped as the host makes them (it goes into the path).
 */
export async function findRecord(
  geminiDir: string,
  conversationId: string,
  appDataDir: string | null,
): Promise<string | null> {
  if (!CONVERSATION_ID.test(conversationId)) return null;
  const dirs = appDataDir === APP_DIR ? [APP_DIR, CLI_DIR] : [CLI_DIR, APP_DIR];
  for (const dir of dirs) {
    const path = join(
      geminiDir,
      dir,
      "brain",
      conversationId,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    // Reached through real directories only (brain/<id>, .system_generated): no link followed.
    if (await plainUnder(join(geminiDir, dir), path)) return path;
  }
  return null;
}

/** File stat snapshot used to avoid re-reading unchanged transcript files. */
export interface TranscriptStat {
  mtimeMs: number;
  size: number;
}

/** Current-turn prompt tokens read from an Antigravity `PLANNER_RESPONSE` step (4.7, 0033). */
export interface AntigravityContextReading {
  used_tokens: number;
  source: "transcript";
}

const CONTEXT_CHUNK_BYTES = 512 * 1024;
const CONTEXT_MAX_BACK_BYTES = 2 * 1024 * 1024;
const READ_NO_LINK = constants.O_RDONLY | constants.O_NOFOLLOW;

/**
 * Parses the latest prompt-token count from a single `transcript.jsonl` line.
 * Antigravity records `input_tokens` (uncached prompt tokens) separately from
 * `cache_read_tokens` (and optional `cache_creation_tokens`), without a window size.
 */
export function parseAntigravityContextLine(line: string): AntigravityContextReading | null {
  if (!line.includes("PLANNER_RESPONSE") || !line.includes("input_tokens")) return null;
  let r: unknown;
  try {
    r = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(r) || r["type"] !== "PLANNER_RESPONSE") return null;
  const input = r["input_tokens"];
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) return null;
  const cacheRead = r["cache_read_tokens"];
  const cacheCreate = r["cache_creation_tokens"];
  const read =
    typeof cacheRead === "number" && Number.isFinite(cacheRead) && cacheRead > 0 ? cacheRead : 0;
  const create =
    typeof cacheCreate === "number" && Number.isFinite(cacheCreate) && cacheCreate > 0
      ? cacheCreate
      : 0;
  const usedTokens = Math.round(input + read + create);
  if (!Number.isSafeInteger(usedTokens) || usedTokens < 0) return null;
  return { used_tokens: usedTokens, source: "transcript" };
}

/**
 * Reads the newest `PLANNER_RESPONSE` prompt-token count from the tail of `transcript.jsonl`
 * (read-only, symlink-safe, bounded to at most 2 MiB from EOF). Returns `unchanged: true` with
 * zero bytes read when `(mtimeMs, size)` matches `cached`.
 */
export async function readLatestContext(
  path: string,
  cached?: TranscriptStat,
): Promise<{
  stat: TranscriptStat;
  unchanged?: true;
  context: AntigravityContextReading | null;
} | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(path, READ_NO_LINK);
    const st = await fh.stat();
    if (!st.isFile()) return null;
    const stat: TranscriptStat = { mtimeMs: st.mtimeMs, size: st.size };
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { stat, unchanged: true, context: null };
    }
    if (st.size === 0) return { stat, context: null };
    let pos = st.size;
    let scanned = 0;
    let carry: Buffer = Buffer.alloc(0);
    while (pos > 0 && scanned < CONTEXT_MAX_BACK_BYTES) {
      const len = Math.min(CONTEXT_CHUNK_BYTES, pos, CONTEXT_MAX_BACK_BYTES - scanned);
      const start = pos - len;
      const chunk = Buffer.allocUnsafe(len);
      if (!(await readExact(fh, chunk, len, start))) return null;
      const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;
      let sliceStart = 0;
      if (start > 0) {
        const nl = combined.indexOf(0x0a);
        if (nl < 0) {
          carry = combined;
          pos = start;
          scanned += len;
          continue;
        }
        carry = Buffer.from(combined.subarray(0, nl));
        sliceStart = nl + 1;
      } else {
        carry = Buffer.alloc(0);
      }
      const lines = combined.subarray(sliceStart).toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]?.trim();
        if (!line) continue;
        const parsed = parseAntigravityContextLine(line);
        if (parsed !== null) return { stat, context: parsed };
      }
      pos = start;
      scanned += len;
    }
    return { stat, context: null };
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function readExact(
  fh: Awaited<ReturnType<typeof open>>,
  buf: Buffer,
  len: number,
  offset: number,
): Promise<boolean> {
  let read = 0;
  while (read < len) {
    const { bytesRead } = await fh.read(buf, read, len - read, offset + read);
    if (bytesRead <= 0) return false;
    read += bytesRead;
  }
  return true;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
