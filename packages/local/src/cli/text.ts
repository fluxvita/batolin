// Plain-text forms shared by the commands: a message's sender, a run log event, a message
// header. What the local process leaves out (a session caller sees envelopes only, 4.14) is
// simply not printed; the CLI filters nothing itself.

import type { Client, LineChoice } from "../client.ts";
import { seen } from "../seen.ts";
import { UsageError } from "./command.ts";
import { visible } from "./picker.ts";

export type From =
  | { kind: "seat"; name: string; instance?: string }
  | { kind: "source"; name: string }
  | { kind: "system" };

/** `seat dev (1.7)`, `source gh`, `system`. */
export function fromText(from: From | undefined): string {
  if (from === undefined) return "-";
  if (from.kind === "seat") return `seat ${from.name}${from.instance ? ` (${from.instance})` : ""}`;
  if (from.kind === "source") return `source ${from.name}`;
  return "system";
}

const EVENT_FIELDS = [
  "line",
  "seat",
  "subject",
  "message_id",
  "mode",
  "limited_by",
  "file",
  "device",
  "action",
] as const;

/**
 * One run log event on one line: time, type, the fields it has as `key=value`, the sender,
 * and the reason last (free text on most events, 4.14).
 */
export function eventText(e: Record<string, unknown>): string {
  const parts = [String(e["ts"] ?? "-"), String(e["type"] ?? "-")];
  for (const k of EVENT_FIELDS) {
    const v = e[k];
    if (v !== undefined && v !== null) parts.push(`${k}=${String(v)}`);
  }
  if (e["from"] !== undefined) parts.push(`from=${fromText(e["from"] as From).replace(" ", ":")}`);
  if (e["type"] === "setup") parts.push(...setupParts(e));
  if (e["reason"] !== undefined && e["reason"] !== null)
    parts.push(`reason=${String(e["reason"])}`);
  // The whole line: a reason, a file or a name may be a session's or come from outside, and JSON
  // leaves some of what a terminal acts on (U+009B, direction marks) as it is.
  return seen(parts.join("  "));
}

/**
 * A setup event's own fields (4.14): who, the command, intended or failed, the files and
 * accounts. Paths and the message are JSON strings, so a line break or a control character in
 * one cannot start another line of the output.
 */
function setupParts(e: Record<string, unknown>): string[] {
  const parts: string[] = [];
  const c = (typeof e["caller"] === "object" && e["caller"] !== null ? e["caller"] : {}) as {
    seat?: unknown;
    line?: unknown;
    session_id?: unknown;
  };
  const who =
    e["caller"] === "operator" || e["caller"] === "batolin"
      ? e["caller"]
      : c.seat !== undefined
        ? `seat:${JSON.stringify(c.line)}:${JSON.stringify(c.seat)}`
        : "session_id" in c
          ? `session:${JSON.stringify(c.session_id)}`
          : "-";
  parts.push(`caller=${who}`, `command=${JSON.stringify(e["command"] ?? null)}`);
  parts.push(`outcome=${JSON.stringify(e["outcome"] ?? "intended")}`);
  for (const f of Array.isArray(e["files"]) ? e["files"] : [])
    parts.push(`file=${JSON.stringify(f)}`);
  for (const a of Array.isArray(e["accounts"]) ? e["accounts"] : []) {
    const o = a as { host?: unknown; config_dir?: unknown; action?: unknown };
    const fields = [o.action, o.host, o.config_dir].map((v) => JSON.stringify(v ?? null));
    parts.push(`account=${fields.join(":")}`);
  }
  if (e["message"] !== undefined) parts.push(`message=${JSON.stringify(e["message"])}`);
  return parts;
}

/** A positive integer option, or a usage error. */
export function count(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[1-9][0-9]*$/.test(value)) {
    throw new UsageError(`${name} must be a positive integer`);
  }
  return Number(value);
}

/** A string option, if given. */
export function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * A duration option in milliseconds: `0`, or a whole number with `ms`, `s`, `m` or `h` (a bare
 * number is seconds), e.g. `30m`. A usage error otherwise.
 */
export function duration(value: unknown, name: string): number {
  const m = typeof value === "string" ? /^([0-9]+)(ms|s|m|h)?$/.exec(value) : null;
  if (m === null) throw new UsageError(`${name} must be a duration such as 90s, 30m or 0`);
  const unit = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[m[2] ?? "s"] as number;
  return Number(m[1]) * unit;
}

/**
 * A command's text output on a line, its first line naming that line (4.13 "当前 line": an
 * operator without --line looks at the current line, which must not be taken for another).
 */
export function onLine(
  client: Pick<Client, "caller"> & { lineChoice?: LineChoice },
  text: string,
): string {
  const c = client.caller;
  if (!("line" in c)) return text;
  const why =
    client.lineChoice?.from === "process"
      ? " (that of the seats in the host process this runs in: which session this is cannot be told)"
      : "";
  const unknown = unknownSession(client);
  return `line ${c.line}${why}\n${unknown === null ? "" : `${unknown}\n`}${text}`;
}

/**
 * Said when a command names no line and its session cannot be told (in dsh, 4.13), so the default
 * line is looked at: an empty one must not be taken for nobody there. Null otherwise.
 */
export function unknownSession(client: {
  caller: Client["caller"];
  lineChoice?: LineChoice;
}): string | null {
  const lines = client.lineChoice?.lines ?? null;
  if (lines === null || !("line" in client.caller)) return null;
  const others = lines.filter((l) => l !== (client.caller as { line: string }).line);
  return [
    `batolin cannot tell which session this command runs in, so it looks at line ${client.caller.line}.`,
    others.length === 0
      ? "No other line on this device has a seat."
      : `Lines with seats on this device: ${others.join(", ")}. See one with: batolin status <line>`,
    "In dsh, the batolin tool knows which seat its session is: use its status action.",
  ].join("\n");
}

/**
 * A seat whose session is open elsewhere (4.8, launcher `waiting_for_session`): which, since when,
 * when it is tried again, and what a person can do; null for any other launcher account.
 */
export function waitingForSession(launcher: unknown, seat: string, line: string): string | null {
  if (typeof launcher !== "object" || launcher === null) return null;
  const l = launcher as Record<string, unknown>;
  if (l["code"] !== "waiting_for_session") return null;
  const [session, since, next] = [l["session_id"], l["since"], l["next_at"]].map((v) =>
    typeof v === "string" ? visible(v) : "?",
  );
  const at = `${seat} --line ${line}`;
  return (
    `waiting since ${since} for its session ${session}, which is open elsewhere (looked at again at ${next}): ` +
    `close it there and the seat goes on in it; or give that session the seat with batolin seat rebind; ` +
    `or give its conversation up and start a new one with batolin seat start ${at} --new-session`
  );
}

/**
 * Why a sandboxed seat's session cannot reach batolin (4.14 `reply_blocked`), for a person: in a
 * few words, what to do about it, and whether it passes by itself. One from a later version, or
 * another device, that is not known here: its code.
 */
export function replyBlockedText(code: string): { why: string; fix: string; passes: boolean } {
  const known = Object.hasOwn(REPLY_BLOCKED, code) ? REPLY_BLOCKED[code] : undefined;
  return known === undefined
    ? { why: seen(code), fix: "", passes: false }
    : { why: known[0], fix: known[1], passes: code === "line_pending" };
}

const REPLY_BLOCKED: Readonly<Record<string, readonly [string, string]>> = {
  declared: [
    "its start.options.batolin_socket is deny",
    "take that out of config.json to let it answer",
  ],
  collaborators: [
    "other people take part in its line",
    'set start.options.batolin_socket to "allow" in config.json if its session, which can read your files, may send to them',
  ],
  line_pending: [
    "who takes part in its line is not known yet",
    "it can answer again once the line has been read from its cloud or hub",
  ],
  platform: [
    "its host's sandbox is let through on macOS only so far",
    "only start.permission_mode danger-full-access, which has no sandbox at all, lets it answer here",
  ],
  socket_path: [
    "the path of its endpoint would be longer than the system takes",
    "have batolin's data directory (BATOLIN_HOME) at a shorter path",
  ],
  socket_failed: [
    "its endpoint could not be made",
    "it is tried again when the seat is next started",
  ],
};
