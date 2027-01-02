// What a device reports of a seat's signals and of its accounts' quotas (5.10 status.report's
// `signals`, `attach_argv`, `account_ref`; account.report; decision record 0033), checked where
// the control plane takes them, and cut to what a viewer is given. Every string is shown on
// other devices' terminals: at most 200 characters, no control characters. A report that does not
// fit is refused whole (bad_request), as the rest of status.report.
//
// The bounds on attach_argv, the question's options and the accounts per device are guardrails.

import { ControlError } from "./errors.ts";

/** The most characters of a string of the signals (4.7). */
export const SIGNAL_TEXT_MAX = 200;
/** The most options of a question (4.7, a guardrail). */
export const QUESTION_OPTIONS_MAX = 32;
/** attach_argv: at most this many items, each at most this many bytes (a guardrail). */
export const ATTACH_ARGV_ITEMS = 16;
export const ATTACH_ARGV_ITEM_BYTES = 512;
/** account.report's account_label: at most this many bytes (5.10). */
export const ACCOUNT_LABEL_BYTES = 64;
/** The most quota windows of an account taken (a guardrail). */
export const QUOTA_WINDOWS_MAX = 16;

export interface ReportedQuestion {
  kind: "permission" | "question";
  tool: string | null;
  text: string | null;
  options: string[] | null;
  since: string;
}

/** Signals as a viewer is given them: a collaborator's question is `{kind, since}` only. */
export interface ShownSignals extends Omit<ReportedSignals, "question"> {
  question: ReportedQuestion | Pick<ReportedQuestion, "kind" | "since"> | null;
}

export interface ReportedSignals {
  question: ReportedQuestion | null;
  context: Record<string, unknown>;
  background: Record<string, unknown>;
  quota_level: "ok" | "near" | "at" | "unknown";
}

const bad = (m: string) => new ControlError("bad_request", m);

/**
 * Characters not seen as they are: control characters, and those that reorder, hide or break
 * text (bidirectional overrides, zero-width ones, line and paragraph separators, a lone
 * surrogate). Shown on other devices' terminals, and attach_argv as a command to run: refused.
 */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/u;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

function time(v: unknown, field: string): string {
  if (typeof v !== "string" || !RFC3339.test(v) || Number.isNaN(Date.parse(v))) {
    throw bad(`${field} must be an RFC 3339 time`);
  }
  return v;
}

/** A string shown on other devices: at most `max` characters, no control characters. */
function shownText(v: unknown, field: string, max = SIGNAL_TEXT_MAX): string {
  if (typeof v !== "string" || [...v].length > max || UNSEEN.test(v)) {
    throw bad(
      `${field} must be a string of at most ${max} characters, no control or unseen characters`,
    );
  }
  return v;
}

function textOrNull(v: unknown, field: string): string | null {
  return v === null || v === undefined ? null : shownText(v, field);
}

function percent(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 100) {
    throw bad(`${field} must be a number from 0 to 100`);
  }
  return v;
}

function count(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw bad(`${field} must be a non-negative integer`);
  }
  return v;
}

function unknownSignal(v: Record<string, unknown>, field: string): Record<string, unknown> {
  return { state: "unknown", reason: shownText(v["reason"], `${field}.reason`, 64) };
}

function question(v: unknown): ReportedQuestion | null {
  if (v === null || v === undefined) return null;
  if (!isObject(v)) throw bad("signals.question must be an object or null");
  const kind = v["kind"];
  if (kind !== "permission" && kind !== "question") {
    throw bad("signals.question.kind must be permission or question");
  }
  const options = v["options"];
  if (options !== null && options !== undefined) {
    if (!Array.isArray(options) || options.length > QUESTION_OPTIONS_MAX) {
      throw bad(`signals.question.options must be at most ${QUESTION_OPTIONS_MAX} strings`);
    }
  }
  return {
    kind,
    tool: textOrNull(v["tool"], "signals.question.tool"),
    text: textOrNull(v["text"], "signals.question.text"),
    options: Array.isArray(options)
      ? options.map((o, i) => shownText(o, `signals.question.options[${i}]`))
      : null,
    since: time(v["since"], "signals.question.since"),
  };
}

function context(v: unknown): Record<string, unknown> {
  if (!isObject(v)) throw bad("signals.context must be an object");
  if (v["state"] === "unknown") {
    const base = unknownSignal(v, "signals.context");
    if (v["used_tokens"] === undefined) return base;
    if (base["reason"] !== "no_window_size") {
      throw bad("signals.context.used_tokens requires reason no_window_size when state is unknown");
    }
    return {
      ...base,
      used_tokens: count(v["used_tokens"], "signals.context.used_tokens"),
      ...(v["source"] === undefined
        ? {}
        : { source: shownText(v["source"], "signals.context.source", 64) }),
      ...(v["observed_at"] === undefined
        ? {}
        : { observed_at: time(v["observed_at"], "signals.context.observed_at") }),
    };
  }
  if (v["state"] !== "known") throw bad("signals.context.state must be known or unknown");
  const tokens = v["window_tokens"];
  if (typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens <= 0) {
    throw bad("signals.context.window_tokens must be a positive integer");
  }
  return {
    state: "known",
    used_percent: percent(v["used_percent"], "signals.context.used_percent"),
    window_tokens: tokens,
    ...(v["used_tokens"] === undefined
      ? {}
      : { used_tokens: count(v["used_tokens"], "signals.context.used_tokens") }),
    source: shownText(v["source"], "signals.context.source", 64),
    observed_at: time(v["observed_at"], "signals.context.observed_at"),
  };
}

function background(v: unknown): Record<string, unknown> {
  if (!isObject(v)) throw bad("signals.background must be an object");
  if (v["state"] === "unknown") return unknownSignal(v, "signals.background");
  if (v["state"] !== "known") throw bad("signals.background.state must be known or unknown");
  const by = v["by_type"];
  if (!isObject(by)) throw bad("signals.background.by_type must be an object");
  return {
    state: "known",
    count: count(v["count"], "signals.background.count"),
    by_type: {
      shell: count(by["shell"], "signals.background.by_type.shell"),
      subagent: count(by["subagent"], "signals.background.by_type.subagent"),
      other: count(by["other"], "signals.background.by_type.other"),
    },
    source: shownText(v["source"], "signals.background.source", 64),
    observed_at: time(v["observed_at"], "signals.background.observed_at"),
  };
}

/** status.report's `signals` (4.7), checked; only these fields are kept. */
export function reportedSignals(v: unknown): ReportedSignals {
  if (!isObject(v)) throw bad("signals must be an object");
  const level = v["quota_level"];
  if (level !== "ok" && level !== "near" && level !== "at" && level !== "unknown") {
    throw bad("signals.quota_level must be ok, near, at or unknown");
  }
  return {
    question: question(v["question"]),
    context: context(v["context"]),
    background: background(v["background"]),
    quota_level: level,
  };
}

/** status.report's `attach_argv`: strings, bounded (a guardrail), no control characters. */
export function reportedAttachArgv(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > ATTACH_ARGV_ITEMS) {
    throw bad(`attach_argv must be 1 to ${ATTACH_ARGV_ITEMS} strings`);
  }
  return v.map((a, i) => {
    if (
      typeof a !== "string" ||
      a === "" ||
      Buffer.byteLength(a) > ATTACH_ARGV_ITEM_BYTES ||
      UNSEEN.test(a)
    ) {
      throw bad(
        `attach_argv[${i}] must be 1 to ${ATTACH_ARGV_ITEM_BYTES} bytes, no control or unseen characters`,
      );
    }
    return a;
  });
}

/** An account's opaque identifier (4.13: 128 random bits, base64url). */
export function accountRef(v: unknown, field = "account_ref"): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{22,64}$/.test(v)) {
    throw bad(`${field} must be an account's identifier (base64url, 22 to 64 characters)`);
  }
  return v;
}

/** account.report's quota (4.14 local.status accounts' quota, without config_dir). */
export function reportedQuota(v: unknown): Record<string, unknown> {
  if (!isObject(v)) throw bad("quota must be an object");
  if (v["state"] === "unknown") return unknownSignal(v, "quota");
  if (v["state"] === "limited") {
    return {
      state: "limited",
      since: time(v["since"], "quota.since"),
      source: shownText(v["source"], "quota.source", 64),
    };
  }
  if (v["state"] !== "known") throw bad("quota.state must be known, limited or unknown");
  const windows = v["windows"];
  if (!Array.isArray(windows) || windows.length === 0 || windows.length > QUOTA_WINDOWS_MAX) {
    throw bad(`quota.windows must be 1 to ${QUOTA_WINDOWS_MAX} windows`);
  }
  const level = v["level"];
  if (level !== "ok" && level !== "near" && level !== "at") {
    throw bad("quota.level must be ok, near or at");
  }
  return {
    state: "known",
    windows: windows.map((w, i) => {
      if (!isObject(w)) throw bad(`quota.windows[${i}] must be an object`);
      return {
        group: textOrNull(w["group"], `quota.windows[${i}].group`),
        name: shownText(w["name"], `quota.windows[${i}].name`, 64),
        used_percent: percent(w["used_percent"], `quota.windows[${i}].used_percent`),
        resets_at:
          w["resets_at"] === null || w["resets_at"] === undefined
            ? null
            : time(w["resets_at"], `quota.windows[${i}].resets_at`),
      };
    }),
    level,
    source: shownText(v["source"], "quota.source", 64),
    observed_at: time(v["observed_at"], "quota.observed_at"),
  };
}

/** account.report's account_label: at most 64 bytes, no control characters (5.10). */
export function accountLabel(v: unknown): string {
  if (
    typeof v !== "string" ||
    v === "" ||
    Buffer.byteLength(v) > ACCOUNT_LABEL_BYTES ||
    UNSEEN.test(v)
  ) {
    throw bad(
      `account_label must be 1 to ${ACCOUNT_LABEL_BYTES} bytes, no control or unseen characters`,
    );
  }
  return v;
}

/** What a collaborator's device is given of a seat's signals: the question only as {kind, since}. */
export function signalsForCollaborator(s: ShownSignals): ShownSignals {
  return {
    ...s,
    question: s.question === null ? null : { kind: s.question.kind, since: s.question.since },
  };
}
