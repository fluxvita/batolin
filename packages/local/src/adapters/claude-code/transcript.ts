// Claude Code's session record for `seat.transcript.follow` (4.11 "Claude Code", 4.14):
// `<configuration directory>/projects/<project>/<session id>.jsonl`, one JSON object per line.
// The format is not a public contract (research/seat-state-sources §1): what is not recognized
// is skipped, never guessed at, and a new host version is checked again.
//
// - `user` lines: a person's message (string, or `text` blocks) is `user`; `tool_result` blocks
//   are `tool_result`. Lines marked `isMeta` are the host's own (reminders, notices) and are
//   skipped, except a batch batolin brought in through the session's socket.
// - `assistant` lines: `text` blocks are `assistant`, `tool_use` blocks are `tool_call`;
//   thinking is skipped.
// - `attachment` lines of type `hook_additional_context`: a batch batolin's hook brought in.
// - A batch batolin brought in is known by its batch header (4.6) and is `batolin`.
// - Lines of a subagent (`isSidechain`) and every other type are skipped.

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { LineParser, RawEntry } from "../transcript.ts";

// 4.6's batch header, at the start of one of the text's first lines (the host may put a line of
// its own before a batch it was handed, such as "Another Claude session sent a message:").
const BATCH_HEADER = /^batolin: \d+ messages? for \S+ on line \S+\./;
const HEADER_LINES = 3;

/** Whether a text is a batch batolin brought in (4.6). */
export function isBatch(text: string): boolean {
  return text.split("\n", HEADER_LINES).some((line) => BATCH_HEADER.test(line));
}

// Remembered tool names, for the tool_result blocks that name only the call's id.
const NAMES_MAX = 1000;

/** A fresh parser for one session's file. */
export function claudeParser(): LineParser {
  const names = new Map<string, string>();
  const remember = (id: string, name: string) => {
    names.set(id, name);
    if (names.size > NAMES_MAX) names.delete(names.keys().next().value as string);
  };
  return (line) => {
    const r: unknown = JSON.parse(line);
    if (!isObject(r) || r["isSidechain"] === true) return [];
    const at = typeof r["timestamp"] === "string" ? r["timestamp"] : null;
    switch (r["type"]) {
      case "user":
        return userEntries(r, at, names);
      case "assistant":
        return assistantEntries(r, at, remember);
      case "attachment":
        return attachmentEntries(r, at);
      default:
        return [];
    }
  };
}

function userEntries(
  r: Record<string, unknown>,
  at: string | null,
  names: Map<string, string>,
): RawEntry[] {
  const content = isObject(r["message"]) ? r["message"]["content"] : undefined;
  const meta = r["isMeta"] === true;
  const said = (text: string): RawEntry[] => {
    if (isBatch(text)) return [{ at, kind: "batolin", text }];
    return meta || text === "" ? [] : [{ at, kind: "user", text }];
  };
  if (typeof content === "string") return said(content);
  if (!Array.isArray(content)) return [];
  const out: RawEntry[] = [];
  const texts: string[] = [];
  for (const block of content) {
    if (!isObject(block)) continue;
    if (block["type"] === "text" && typeof block["text"] === "string") texts.push(block["text"]);
    else if (block["type"] === "image") texts.push("[image]");
    else if (block["type"] === "tool_result") {
      const id = block["tool_use_id"];
      const tool = typeof id === "string" ? names.get(id) : undefined;
      out.push({
        at,
        kind: "tool_result",
        text: resultText(block["content"]),
        ...(tool === undefined ? {} : { tool }),
      });
    }
  }
  if (texts.length > 0) out.unshift(...said(texts.join("\n")));
  return out;
}

function assistantEntries(
  r: Record<string, unknown>,
  at: string | null,
  remember: (id: string, name: string) => void,
): RawEntry[] {
  const content = isObject(r["message"]) ? r["message"]["content"] : undefined;
  if (typeof content === "string")
    return content === "" ? [] : [{ at, kind: "assistant", text: content }];
  if (!Array.isArray(content)) return [];
  const out: RawEntry[] = [];
  for (const block of content) {
    if (!isObject(block)) continue;
    if (block["type"] === "text" && typeof block["text"] === "string" && block["text"] !== "") {
      out.push({ at, kind: "assistant", text: block["text"] });
    } else if (block["type"] === "tool_use" && typeof block["name"] === "string") {
      if (typeof block["id"] === "string") remember(block["id"], block["name"]);
      out.push({ at, kind: "tool_call", tool: block["name"], text: inputSummary(block["input"]) });
    }
  }
  return out;
}

function attachmentEntries(r: Record<string, unknown>, at: string | null): RawEntry[] {
  const a = r["attachment"];
  if (!isObject(a) || a["type"] !== "hook_additional_context") return [];
  const content = a["content"];
  const parts = typeof content === "string" ? [content] : Array.isArray(content) ? content : [];
  return parts
    .filter((p): p is string => typeof p === "string" && isBatch(p))
    .map((text) => ({ at, kind: "batolin" as const, text }));
}

// The one field that says what a call does, for the tools that have one; else the whole input.
const SUMMARY_FIELDS = ["command", "file_path", "path", "pattern", "url", "query", "prompt"];

/** The call's arguments in short (4.11: "调用参数的摘要"). */
export function inputSummary(input: unknown): string {
  if (!isObject(input)) return input === undefined ? "" : JSON.stringify(input);
  for (const field of SUMMARY_FIELDS) {
    if (typeof input[field] === "string") return input[field];
  }
  return JSON.stringify(input);
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) =>
      isObject(b) && b["type"] === "text" && typeof b["text"] === "string"
        ? b["text"]
        : isObject(b) && b["type"] === "image"
          ? "[image]"
          : "",
    )
    .filter((s) => s !== "")
    .join("\n");
}

// A session id as the host makes them; anything else would be a path, not a file name.
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The record of a session under a configuration directory: `projects/<project>/<id>.jsonl`.
 * The project's directory is named after the session's working directory; rather than redo the
 * host's naming, every project directory is looked in. Null when there is none.
 */
export async function findTranscript(configDir: string, sessionId: string): Promise<string | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const projects = join(configDir, "projects");
  let dirs: string[];
  try {
    dirs = await readdir(projects);
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const path = join(projects, dir, `${sessionId}.jsonl`);
    try {
      if ((await stat(path)).isFile()) return path;
    } catch {
      // Not in this project.
    }
  }
  return null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
