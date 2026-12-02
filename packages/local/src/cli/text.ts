// Plain-text forms shared by the commands: a message's sender, a run log event, a message
// header. What the local process leaves out (a session caller sees envelopes only, 4.14) is
// simply not printed; the CLI filters nothing itself.

import { UsageError } from "./command.ts";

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
  if (e["reason"] !== undefined && e["reason"] !== null)
    parts.push(`reason=${String(e["reason"])}`);
  return parts.join("  ");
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
