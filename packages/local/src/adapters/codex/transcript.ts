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

import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
