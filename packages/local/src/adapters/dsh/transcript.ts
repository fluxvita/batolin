// dsh's session record for `seat.transcript.follow` (4.11 "dsh", 4.14; research/dsh-probes §8):
// `DSH_HOME/sessions/<workspace>/session-<id>/session.v4.jsonl.zstd`, session events as JSON
// lines, appended in Zstandard frames (../zstd-frames.ts). The format is not a public contract
// (`format v4`): what is not recognized is skipped, never guessed at; a new dsh version is
// checked again.
//
// - `user/message` (the event's data is the message): source `user` is `user`, source
//   `plugin:batolin` is `batolin`; dsh's own context (`time-context`, `runtime-context`,
//   `skill-catalog`, …) and every other source are skipped.
// - `assistant/message` (`data.message`): `text` blocks are `assistant`, `tool-call` blocks
//   (`id`, `name`, `arguments`) are `tool_call`; thinking is skipped.
// - `tool/result` (`data.message`, `source.callId`): `tool_result`, named after its call.
// - Every other event is skipped.

import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { AmbiguousRecord, type LineParser, plainUnder, type RawEntry } from "../transcript.ts";
import { SESSION_ID } from "./batch.ts";

/** The source batolin's dsh plugin writes its messages with (4.11 "dsh"). */
export const PLUGIN_SOURCE = "plugin:batolin";

/** The record's file name in a session's directory. */
export const RECORD = "session.v4.jsonl.zstd";

const NAMES_MAX = 1000;

/** A fresh parser for one session's events. */
export function dshParser(): LineParser {
  const names = new Map<string, string>();
  return (line) => {
    const e: unknown = JSON.parse(line);
    if (!isObject(e) || typeof e["type"] !== "string") return [];
    const at = timeOf(e["time"]);
    const data = e["data"];
    switch (e["type"]) {
      case "user/message": {
        if (!isObject(data) || !isObject(data["source"])) return [];
        const kind = data["source"]["kind"];
        const text = textOf(data["content"]);
        if (text === "") return [];
        if (kind === "user") return [{ at, kind: "user", text }];
        if (kind === PLUGIN_SOURCE) return [{ at, kind: "batolin", text }];
        return [];
      }
      case "assistant/message": {
        const message = isObject(data) ? data["message"] : undefined;
        const content = isObject(message) ? message["content"] : undefined;
        if (!Array.isArray(content)) return [];
        const out: RawEntry[] = [];
        for (const block of content) {
          if (!isObject(block)) continue;
          if (
            block["type"] === "text" &&
            typeof block["text"] === "string" &&
            block["text"] !== ""
          ) {
            out.push({ at, kind: "assistant", text: block["text"] });
          } else if (block["type"] === "tool-call" && typeof block["name"] === "string") {
            if (typeof block["id"] === "string") {
              names.set(block["id"], block["name"]);
              if (names.size > NAMES_MAX) names.delete(names.keys().next().value as string);
            }
            out.push({
              at,
              kind: "tool_call",
              tool: block["name"],
              text: argsSummary(block["arguments"]),
            });
          }
        }
        return out;
      }
      case "tool/result": {
        const message = isObject(data) ? data["message"] : undefined;
        if (!isObject(message)) return [];
        const source = message["source"];
        const callId = isObject(source) ? source["callId"] : undefined;
        const tool = typeof callId === "string" ? names.get(callId) : undefined;
        return [
          {
            at,
            kind: "tool_result",
            text: textOf(message["content"]),
            ...(tool === undefined ? {} : { tool }),
          },
        ];
      }
      default:
        return [];
    }
  };
}

/** An event's time as RFC 3339: an ISO string as it is, a number of ms since the epoch; else null. */
function timeOf(value: unknown): string | null {
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function textOf(content: unknown): string {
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

const SUMMARY_FIELDS = ["command", "cmd", "file_path", "path", "pattern", "url", "query"];

/** A call's arguments in short (4.11): the one field that says what it does, else the whole. */
export function argsSummary(args: unknown): string {
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return value as string;
    }
  }
  if (!isObject(value)) return value === undefined ? "" : JSON.stringify(value);
  for (const field of SUMMARY_FIELDS) {
    if (typeof value[field] === "string") return value[field];
  }
  return JSON.stringify(value);
}

/**
 * The record of a session under a data directory: `sessions/<workspace>/<id>/session.v4.jsonl.zstd`,
 * every workspace looked in, real directories only, reached without a symbolic link. Null when
 * there is none, or the id is not shaped as dsh's; AmbiguousRecord when two workspaces hold it.
 */
export async function findRecord(dshHome: string, sessionId: string): Promise<string | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  const sessions = join(dshHome, "sessions");
  let workspaces: Dirent[];
  try {
    workspaces = await readdir(sessions, { withFileTypes: true });
  } catch {
    return null;
  }
  const found: string[] = [];
  for (const w of workspaces) {
    if (!w.isDirectory()) continue;
    const path = join(sessions, w.name, sessionId, RECORD);
    if (await plainUnder(dshHome, path)) found.push(path);
  }
  if (found.length > 1) throw new AmbiguousRecord(`${sessionId} is in ${found.length} workspaces`);
  return found[0] ?? null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
