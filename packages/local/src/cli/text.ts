// Plain-text forms shared by the commands: a message's sender, a run log event, a message
// header. What the local process leaves out (a session caller sees envelopes only, 4.14) is
// simply not printed; the CLI filters nothing itself.

import type { Client, LineChoice } from "../client.ts";
import { SANDBOX_COVERS } from "../local/sandbox-cover.ts";
import { seen } from "../seen.ts";
import { UsageError } from "./command.ts";
import { localTime } from "./person-time.ts";
import { visible } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

export type From =
  | { kind: "seat"; name: string; instance?: string }
  | { kind: "source"; name: string }
  | { kind: "person"; user: string | null }
  | { kind: "system" };

/** `seat dev (1.7)`, `source gh`, `person local`, `system`. */
export function fromText(from: From | undefined): string {
  if (from === undefined) return "-";
  if (from.kind === "seat") return `seat ${from.name}${from.instance ? ` (${from.instance})` : ""}`;
  if (from.kind === "source") return `source ${from.name}`;
  if (from.kind === "person") return `person ${from.user === null ? "local" : visible(from.user)}`;
  return "system";
}

const EVENT_FIELDS = [
  "line",
  "seat",
  "subject",
  "message_id",
  "mode",
  "urgent",
  "urgent_ignored",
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
  else if (typeof e["message"] === "string") parts.push(`message=${JSON.stringify(e["message"])}`);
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
  /** What its owner says of the line, to go on after its name (line-words.ts). */
  words: string | null = null,
): string {
  const c = client.caller;
  if (!("line" in c)) return text;
  const why =
    client.lineChoice?.from === "process"
      ? " (that of the seats in the host process this runs in: which session this is cannot be told)"
      : "";
  const unknown = unknownSession(client);
  return `line ${c.line}${why}${words ?? ""}\n${unknown === null ? "" : `${unknown}\n`}${text}`;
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
export function waitingForSession(
  launcher: unknown,
  seat: string,
  line: string,
  language: Language,
): string | null {
  if (typeof launcher !== "object" || launcher === null) return null;
  const l = launcher as Record<string, unknown>;
  if (l["code"] !== "waiting_for_session") return null;
  const session = typeof l["session_id"] === "string" ? visible(l["session_id"]) : "?";
  return sharedWords(language)("waits_session", {
    since: localTime(l["since"]),
    session,
    next: localTime(l["next_at"]),
    seat,
    line,
  });
}

const TURN_ERRORS = ["account", "quota", "transient", "request"] as const;

/** Its last turn ended in an error (4.16 `attention`): the class, since when and in words; or null. */
export function turnStopped(
  attention: unknown,
  language: Language,
): { error: (typeof TURN_ERRORS)[number] | "unknown"; since: string; text: string } | null {
  if (typeof attention !== "object" || attention === null) return null;
  const a = attention as Record<string, unknown>;
  // Any other reason (a newer local process) is not for this to word.
  if (typeof a["error"] !== "string" || typeof a["since"] !== "string") return null;
  const error = TURN_ERRORS.find((e) => e === a["error"]) ?? "unknown";
  return {
    error,
    since: localTime(a["since"]),
    text: sharedWords(language)(`turn_${error}`),
  };
}

const SIGN_IN_SAID = [
  "dsh_no_key",
  "dsh_signed_out",
  "dsh_key_refused",
  "opencode_account",
] as const;

/**
 * An adapter's sentence that names one thing, once or more (OpenCode's server, a seat's directory or
 * program), in the reader's language, what it names as it is; null for any other.
 */
function naming(message: unknown, language: Language): string | null {
  if (typeof message !== "string") return null;
  const [say, english] = [sharedWords(language), sharedWords("en")];
  for (const filled of [
    (w: typeof say, server: string) => w("opencode_server", { server }),
    (w: typeof say, dir: string) => w("no_directory", { dir }),
    (w: typeof say, exe: string) => w("program_not_there", { exe }),
    (w: typeof say, exe: string) => w("program_does_not_run", { exe }),
  ]) {
    const parts = filled(english, "\n").split("\n");
    const before = parts[0] ?? "";
    // As long as what the sentence's own words leave, shared by the places it is named in.
    const length = (message.length - parts.join("").length) / (parts.length - 1);
    if (!Number.isInteger(length) || length <= 0) continue;
    const named = message.slice(before.length, before.length + length);
    if (filled(english, named) === message) return filled(say, visible(named));
  }
  return null;
}

/** A seat whose host's program was not found here (4.14 `no_adapter`); null for any other account. */
export function programMissing(launcher: unknown, language: Language): string | null {
  if (typeof launcher !== "object" || launcher === null) return null;
  const { code, command } = launcher as Record<string, unknown>;
  if (code !== "no_adapter" || typeof command !== "string") return null;
  return sharedWords(language)("no_program", { command: visible(command) });
}

/**
 * A seat whose last launch failed (4.14 launcher `start_failed`; `backoff` and `too_many_restarts`
 * with that failure): when, why, whether it is tried again, and what a person can do; null for any
 * other account. A session is not given the adapter's words, only the class.
 */
export function startFailure(
  launcher: unknown,
  seat: string,
  line: string,
  language: Language,
): string | null {
  if (typeof launcher !== "object" || launcher === null) return null;
  const say = sharedWords(language);
  const l = launcher as Record<string, unknown>;
  if (typeof l["at"] !== "string") return null;
  const said = (v: unknown) => (typeof v === "string" && v !== "" ? visible(v) : null);
  if (l["reason"] === SANDBOX_COVERS)
    return say("covered", { why: said(l["message"]) ?? SANDBOX_COVERS });
  // The adapter's own sentence, in the reader's language when it is one known here.
  const english = sharedWords("en");
  const known = SIGN_IN_SAID.find((k) => l["message"] === english(k));
  const why = [
    said(l["reason"]) ?? say("no_code"),
    known === undefined ? (naming(l["message"], language) ?? said(l["message"])) : say(known),
  ]
    .filter((x) => x !== null)
    .join(": ");
  const its = { at: localTime(l["at"]), why, command: `batolin seat clear ${seat} --line ${line}` };
  switch (l["code"]) {
    case "backoff":
      return say("start_backoff", { ...its, time: localTime(l["until"]) });
    case "too_many_restarts":
      return say("start_restarts", {
        ...its,
        restarts: String(l["restarts"]),
        minutes: String(Number(l["window_ms"]) / 60_000),
      });
    case "start_failed":
      return say(l["retry"] === "on_message" ? "start_on_message" : "start_failed", its);
    default:
      return null;
  }
}
