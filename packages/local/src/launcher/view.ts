// The launcher's account of a seat in the state object (specification 4.14 "状态对象",
// `launcher`): why it is not running, why it failed, or why it is held back. The planner's Reason
// in the wire form: times as RFC 3339 strings, durations in milliseconds.

import type { Reason } from "./plan.ts";

export type LauncherView =
  | { code: "not_registered"; last_error: string | null; device: string | null }
  | { code: "backoff"; until: string; restarts: number }
  | { code: "too_many_restarts"; restarts: number; window_ms: number }
  | { code: "requires_missing"; path: string }
  | { code: "host_untrusted"; cwd: string }
  | { code: "no_adapter"; kind: string }
  | { code: "host_settings_invalid"; kind: string }
  | { code: "limit_instances"; max: number }
  | { code: "limit_running"; prefix: string; max: number }
  | { code: "limit_starts_per_hour"; max: number; next_at: string }
  | {
      code:
        | "config_invalid"
        | "rules_invalid"
        | "paused"
        | "waiting_for_message"
        | "start_changed"
        | "stopping_previous"
        | "not_declared"
        | "stop_when_idle"
        | "not_ours";
    };

const iso = (ms: number) => new Date(ms).toISOString();

/** The state object's `launcher` for a reason; null when there is none. */
export function launcherView(reason: Reason | null): LauncherView | null {
  if (reason === null) return null;
  switch (reason.code) {
    case "backoff":
      return { code: "backoff", until: iso(reason.until), restarts: reason.restarts };
    case "limit_starts_per_hour":
      return { code: "limit_starts_per_hour", max: reason.max, next_at: iso(reason.next_at) };
    case "too_many_restarts":
    case "requires_missing":
    case "host_untrusted":
    case "no_adapter":
    case "host_settings_invalid":
    case "limit_instances":
    case "limit_running":
    case "not_registered":
      return { ...reason };
    default:
      return { code: reason.code };
  }
}

/** Fields that are free text from the local configuration: never in a notice (4.6). */
const FREE_TEXT = new Set(["path", "cwd"]);

/**
 * The fields a `$sys.seat` notice may carry (4.6, 4.14): the code and its numbers, times and host
 * kind, never `path` or `cwd` (free text from the local configuration). The state object,
 * local.status and doctor still give them.
 */
export function launcherNoticeFields(
  view: LauncherView | null,
): Record<string, string | number> | null {
  if (view === null) return null;
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(view)) {
    if (!FREE_TEXT.has(k) && v !== null) out[k] = v as string | number;
  }
  return out;
}
