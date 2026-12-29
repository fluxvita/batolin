// The launcher's account of a seat in the state object (specification 4.14 "状态对象",
// `launcher`): why it is not running, why it failed, or why it is held back. The planner's Reason
// in the wire form: times as RFC 3339 strings, durations in milliseconds.

import type { AccountNotTakenIn, Reason, StartFailure } from "./plan.ts";

/** A seat's last launch, which failed: when, its class, and the adapter's words (operators only). */
interface FailureView {
  at: string;
  reason: string | null;
  message: string;
}

export type LauncherView =
  | { code: "not_registered"; last_error: string | null; device: string | null }
  | ({ code: "backoff"; until: string; restarts: number } & Partial<FailureView>)
  | { code: "waiting_for_session"; session_id: string; since: string; next_at: string }
  | ({ code: "too_many_restarts"; restarts: number; window_ms: number } & Partial<FailureView>)
  | { code: "requires_missing"; path: string }
  | { code: "host_untrusted"; cwd: string }
  | ({ code: "account_not_taken_in"; kind: string } & AccountNotTakenIn)
  | { code: "no_adapter"; kind: string; command?: string }
  | { code: "host_settings_invalid"; kind: string }
  | { code: "limit_instances"; max: number }
  | { code: "limit_running"; prefix: string; max: number }
  | { code: "limit_starts_per_hour"; max: number; next_at: string }
  | ({ code: "start_failed"; retry: "on_message" | "none" } & FailureView)
  | {
      code:
        | "config_invalid"
        | "rules_invalid"
        | "paused"
        | "waiting_for_message"
        | "closed"
        | "start_changed"
        | "stopping_previous"
        | "not_declared"
        | "stop_when_idle"
        | "not_ours";
    };

const iso = (ms: number) => new Date(ms).toISOString();

const failureView = ({ at, reason = null, message = "" }: Partial<StartFailure>) =>
  at === undefined ? {} : { at: iso(at), reason, message };

/** The state object's `launcher` for a reason; null when there is none. */
export function launcherView(reason: Reason | null): LauncherView | null {
  if (reason === null) return null;
  switch (reason.code) {
    case "backoff":
      return {
        ...{ code: "backoff", until: iso(reason.until), restarts: reason.restarts },
        ...failureView(reason),
      };
    case "too_many_restarts":
      return {
        ...{ code: "too_many_restarts", restarts: reason.restarts, window_ms: reason.window_ms },
        ...failureView(reason),
      };
    case "waiting_for_session":
      return {
        code: "waiting_for_session",
        session_id: reason.session_id,
        since: iso(reason.since),
        next_at: iso(reason.next_at),
      };
    case "limit_starts_per_hour":
      return { code: "limit_starts_per_hour", max: reason.max, next_at: iso(reason.next_at) };
    case "start_failed":
      return {
        code: "start_failed",
        at: iso(reason.at),
        reason: reason.reason,
        retry: reason.retry,
        message: reason.message,
      };
    case "requires_missing":
    case "host_untrusted":
    case "account_not_taken_in":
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

/**
 * Fields never in a notice (4.6, 4.14): free text from the local configuration, account
 * directories, and the adapter's account of a failed start (for the operator only).
 */
const FREE_TEXT = new Set(["path", "cwd", "message", "wanted", "accounts", "command"]);

/**
 * The launcher's account for a caller that is no operator: without account directories, and without
 * the adapter's words, which may name a person's paths (4.14).
 */
export function launcherForOthers(view: LauncherView | null): LauncherView | null {
  // Another device's seat has none, an older version's not even the key.
  if (view == null) return view;
  // Nor what is installed here: the operator's to put right.
  const {
    wanted: _w,
    accounts: _a,
    message: _m,
    command: _c,
    ...rest
  } = view as Record<string, unknown>;
  return rest as LauncherView;
}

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
