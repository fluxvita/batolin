// Codex's session record for `seat.transcript.follow` (4.14; research/codex-probes §8): the
// rollout, `CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<session id>.jsonl`, one JSON object a
// line, `{timestamp, type, payload}`. Once cold for 7 days Codex writes it again as one Zstandard
// frame (`.jsonl.zst`), and back to lines when the session goes on. The format is not a public
// contract and carries no version; read here from the source of Codex 0.179.0, seen from no
// running one (§7 item 1). What is not recognized is skipped, never guessed at.
//
// - A message put in: the event Codex writes for it, `item_completed` with a `UserMessage` in the
//   paginated history mode (exec's), `user_message` in the legacy one; a file has one or the
//   other. Not `response_item`'s `role: user`, under which Codex also records context of its own
//   (AGENTS.md, the environment). One that starts as a batch (4.6) is `batolin`.
// - `response_item`: `message` of the assistant; `function_call`, `custom_tool_call`,
//   `local_shell_call` are `tool_call`; the two `…_output` are `tool_result`, named after the call.
// - Everything else is skipped.

import { constants, type Dirent } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { argsSummary } from "../dsh/transcript.ts";
import {
  AmbiguousRecord,
  isBatch,
  type LineParser,
  plainUnder,
  type RawEntry,
} from "../transcript.ts";
import { SESSION_ID } from "./batch.ts";

const NAMES_MAX = 1000;

/** A fresh parser for one rollout. */
export function codexParser(): LineParser {
  const names = new Map<string, string>();
  const call = (at: string | null, id: unknown, tool: string, text: string): RawEntry[] => {
    if (typeof id === "string") {
      names.set(id, tool);
      if (names.size > NAMES_MAX) names.delete(names.keys().next().value as string);
    }
    return [{ at, kind: "tool_call", tool, text }];
  };
  return (line) => {
    const l: unknown = JSON.parse(line);
    if (!isObject(l) || !isObject(l["payload"])) return [];
    const time = l["timestamp"];
    const at = typeof time === "string" && !Number.isNaN(Date.parse(time)) ? time : null;
    const p = l["payload"];
    if (l["type"] === "event_msg") {
      const text = messageOf(p);
      return text === "" ? [] : [{ at, kind: isBatch(text) ? "batolin" : "user", text }];
    }
    if (l["type"] !== "response_item") return [];
    switch (p["type"]) {
      case "message": {
        const text = p["role"] === "assistant" ? textOf(p["content"]) : "";
        return text === "" ? [] : [{ at, kind: "assistant", text }];
      }
      case "function_call":
        if (typeof p["name"] !== "string") return [];
        return call(at, p["call_id"], p["name"], argsSummary(p["arguments"]));
      case "custom_tool_call":
        if (typeof p["name"] !== "string") return [];
        return call(at, p["call_id"], p["name"], argsSummary(p["input"]));
      case "local_shell_call": {
        const command = isObject(p["action"]) ? p["action"]["command"] : undefined;
        const text = Array.isArray(command) ? command.join(" ") : "";
        return call(at, p["call_id"], "local_shell", text);
      }
      case "function_call_output":
      case "custom_tool_call_output": {
        const named = typeof p["call_id"] === "string" ? names.get(p["call_id"]) : undefined;
        const tool = named ?? (typeof p["name"] === "string" ? p["name"] : undefined);
        const text = textOf(p["output"]);
        return [{ at, kind: "tool_result", text, ...(tool === undefined ? {} : { tool }) }];
      }
      default:
        return [];
    }
  };
}

/** The text of an event that records a message put in, or "" for any other event. */
function messageOf(p: Record<string, unknown>): string {
  if (p["type"] === "user_message") return typeof p["message"] === "string" ? p["message"] : "";
  const item = p["item"];
  if (p["type"] !== "item_completed" || !isObject(item) || item["type"] !== "UserMessage") {
    return "";
  }
  return textOf(item["content"]);
}

const TEXT_BLOCKS = ["text", "input_text", "output_text"];
const IMAGE_BLOCKS = ["image", "local_image", "input_image"];

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => {
      if (!isObject(b)) return "";
      if (TEXT_BLOCKS.includes(b["type"] as string) && typeof b["text"] === "string") {
        return b["text"];
      }
      return IMAGE_BLOCKS.includes(b["type"] as string) ? "[image]" : "";
    })
    .filter((s) => s !== "")
    .join("\n");
}

/** `rollout-<time>-<session id>[_<rollout id>].jsonl[.zst]`; the second id once reverted. */
const ROLLOUT =
  /^rollout-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)-([0-9a-f-]{36})(_[0-9a-f-]{36})?\.jsonl(\.zst)?$/;

export interface CodexRecord {
  path: string;
  framing: "lines" | "zstd";
}

/**
 * A session's rollout under a CODEX_HOME, as Codex itself picks one by file name: the newest, and
 * of the same one the lines before their compressed form. Real directories only, reached without
 * a symbolic link. Null when there is none (an archived session's is moved away), or the id is
 * not one; AmbiguousRecord when which is the newest cannot be told.
 */
export async function findRecord(
  codexHome: string,
  sessionId: string,
): Promise<CodexRecord | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const found: { time: string; plain: string; path: string; zstd: boolean }[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const e of await entriesOf(dir)) {
      const path = join(dir, e.name);
      if (depth < 3) {
        if (e.isDirectory() && /^\d+$/.test(e.name)) await walk(path, depth + 1);
        continue;
      }
      const m = ROLLOUT.exec(e.name);
      if (m === null || m[2] !== sessionId) continue;
      if (!(await plainUnder(codexHome, path))) continue;
      const zstd = m[4] !== undefined;
      found.push({ time: m[1] as string, plain: zstd ? path.slice(0, -4) : path, path, zstd });
    }
  };
  await walk(join(codexHome, "sessions"), 0);
  const newest = found
    .map((f) => f.time)
    .sort()
    .at(-1);
  const last = found.filter((f) => f.time === newest);
  if (new Set(last.map((f) => f.plain)).size > 1) {
    throw new AmbiguousRecord(`${sessionId} has ${last.length} records of ${newest}`);
  }
  const record = last.find((f) => !f.zstd) ?? last[0];
  return record === undefined
    ? null
    : { path: record.path, framing: record.zstd ? "zstd" : "lines" };
}

async function entriesOf(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** File stat snapshot used to avoid re-reading unchanged rollout files. */
export interface RolloutStat {
  mtimeMs: number;
  size: number;
}

/**
 * Latest context reading from a Codex rollout `token_count` event (4.7, 0033).
 * Reports `used_percentage` and `context_window_size` when Codex writes `model_context_window`,
 * or numerator-only `used_tokens` without guessing a percentage when the window size is absent.
 */
export interface CodexContextReading {
  used_percentage?: number;
  context_window_size?: number;
  used_tokens: number;
  source: "rollout";
}

const CONTEXT_CHUNK_BYTES = 512 * 1024;
const CONTEXT_MAX_BACK_BYTES = 2 * 1024 * 1024;
const CONTEXT_MAX_ZSTD_BYTES = 16 * 1024 * 1024;
const READ_NO_LINK = constants.O_RDONLY | constants.O_NOFOLLOW;

/**
 * Parses one Codex rollout line for a `token_count` event (`event_msg` -> `payload.info`).
 * Uses `last_token_usage` (current turn, never cumulative `total_token_usage`).
 */
export function parseCodexTokenCount(line: string): CodexContextReading | null {
  if (!line.includes("token_count")) return null;
  let l: unknown;
  try {
    l = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(l) || l["type"] !== "event_msg" || !isObject(l["payload"])) return null;
  const p = l["payload"];
  if (p["type"] !== "token_count" || !isObject(p["info"])) return null;
  const info = p["info"];
  const usage = info["last_token_usage"];
  if (!isObject(usage)) return null;
  const input = usage["input_tokens"];
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) return null;
  const output =
    typeof usage["output_tokens"] === "number" &&
    Number.isFinite(usage["output_tokens"]) &&
    usage["output_tokens"] >= 0
      ? usage["output_tokens"]
      : 0;
  const total = usage["total_tokens"];
  const usedTokens =
    typeof total === "number" && Number.isFinite(total) && total >= input
      ? Math.round(total)
      : Math.round(input + output);
  if (!Number.isSafeInteger(usedTokens) || usedTokens < 0) return null;
  const win = info["model_context_window"];
  if (typeof win === "number" && Number.isSafeInteger(win) && win > 0) {
    return {
      used_percentage: Math.min(100, Math.round((usedTokens / win) * 1000) / 10),
      context_window_size: win,
      used_tokens: usedTokens,
      source: "rollout",
    };
  }
  return { used_tokens: usedTokens, source: "rollout" };
}

/**
 * Reads the newest `token_count` context reading from a Codex rollout (plain `.jsonl` tail read
 * bounded to 2 MiB, or `.jsonl.zst` up to 16 MiB). Read-only and symlink-safe (`O_NOFOLLOW`).
 * Returns `unchanged: true` with zero bytes read when `(mtimeMs, size)` matches `cached`.
 */
export async function readLatestContext(
  record: CodexRecord,
  cached?: RolloutStat,
): Promise<{
  stat: RolloutStat;
  unchanged?: true;
  context: CodexContextReading | null;
} | null> {
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(record.path, READ_NO_LINK);
    const st = await fh.stat();
    if (!st.isFile()) return null;
    const stat: RolloutStat = { mtimeMs: st.mtimeMs, size: st.size };
    if (cached !== undefined && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return { stat, unchanged: true, context: null };
    }
    if (st.size === 0) return { stat, context: null };
    if (record.framing === "zstd") {
      if (st.size > CONTEXT_MAX_ZSTD_BYTES) return { stat, context: null };
      const raw = await readBounded(fh, CONTEXT_MAX_ZSTD_BYTES);
      if (raw === null) return { stat, context: null };
      let text: string;
      try {
        text = zstdDecompressSync(raw, { maxOutputLength: CONTEXT_MAX_ZSTD_BYTES }).toString(
          "utf8",
        );
      } catch {
        // Unpacked size exceeded CONTEXT_MAX_ZSTD_BYTES or the frame is corrupt/partial: return
        // `{ stat, context: null }` rather than `null` so the adapter caches `stat` and skips the
        // unchanged file on subsequent scans instead of re-resolving and decompressing it again.
        return { stat, context: null };
      }
      const lines = text.split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]?.trim();
        if (!line) continue;
        const parsed = parseCodexTokenCount(line);
        if (parsed !== null) return { stat, context: parsed };
      }
      return { stat, context: null };
    }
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
        const parsed = parseCodexTokenCount(line);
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

async function readBounded(
  fh: Awaited<ReturnType<typeof open>>,
  maxBytes: number,
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total <= maxBytes) {
    const toRead = Math.min(CONTEXT_CHUNK_BYTES, maxBytes + 1 - total);
    const buf = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await fh.read(buf, 0, toRead, total);
    if (bytesRead <= 0) break;
    total += bytesRead;
    if (total > maxBytes) return null;
    chunks.push(buf.subarray(0, bytesRead));
  }
  return Buffer.concat(chunks, total);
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
