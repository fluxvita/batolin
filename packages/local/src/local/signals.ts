// A seat's signals and its account's quota (4.7 `signals`, 4.14 `observed`, `adapter.quota`;
// decision record 0033): what a manager needs to decide whether to switch or hand over a session.
// Synthesized here from a seat's own raw observations (the hooks' question, tool_done and
// background; the status line's context_window and rate_limits) and from adapters' quotas: each
// parsed, checked and cut here; one that does not pass, or is too long, counts as unknown, and
// never makes the rest of the report refused.
//
// - Kept in memory only: after a restart every signal is unknown until read again (4.7).
// - The quota belongs to the account (account_ref), not to the seat; a seat's quota_level is its
//   account's.
// - `<data directory>/question-pending` exists while any seat has a question waiting (4.11): the
//   PostToolUse hook's command looks for it in the shell before starting node. Only a filter,
//   never a security measure: which question clears is still decided here, by tool_use_id.

import { closeSync, constants, openSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { AccountQuota } from "./admin.ts";

export const QUESTION_MARKER = "question-pending";

/** The most characters of a question's text and of each option (4.7). */
export const QUESTION_TEXT_MAX = 200;
/** The most options of a question kept (a guardrail on what a hook may make this process keep). */
export const QUESTION_OPTIONS_MAX = 32;
/** The largest status line object taken (4.14: context_window, rate_limits, 8 KiB each). */
export const OBSERVED_OBJECT_MAX_BYTES = 8 * 1024;
/** A quota window used above this percentage is `near` (4.14, initial value). */
export const QUOTA_NEAR_PERCENT = 80;

export interface QuestionSignal {
  kind: "permission" | "question";
  tool: string | null;
  text: string | null;
  options: string[] | null;
  since: string;
}

type Unknown = { state: "unknown"; reason: string };

export type ContextSignal =
  | {
      state: "known";
      used_percent: number;
      window_tokens: number;
      /** Current-turn prompt tokens when directly measured alongside the window size. */
      used_tokens?: number;
      source: string;
      observed_at: string;
    }
  | {
      state: "unknown";
      reason: string;
      /**
       * Current-turn prompt tokens when the host reports a numerator without a window size
       * (`reason === "no_window_size"`). Never turned into a guessed percentage (4.7, 0033).
       */
      used_tokens?: number;
      source?: string;
      observed_at?: string;
    };

export interface BackgroundByType {
  shell: number;
  subagent: number;
  other: number;
}

export type BackgroundSignal =
  | {
      state: "known";
      count: number;
      by_type: BackgroundByType;
      source: string;
      observed_at: string;
    }
  | Unknown;

/** A seat's signals in its state object (4.7). */
export interface SeatSignals {
  question: QuestionSignal | null;
  context: ContextSignal;
  background: BackgroundSignal;
  quota_level: "ok" | "near" | "at" | "unknown";
}

/** The raw observations of one report, as states.ts takes them from `observed`. */
export interface RawSignals {
  /** Present when the report had it: the object, or null (no question now). */
  question?: unknown;
  tool_done?: unknown;
  background?: unknown;
  context_window?: unknown;
  rate_limits?: unknown;
}

/** Text a person reads: control and unseen characters out, cut to `max` characters. */
function plain(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu, " ").trim();
  if (clean === "") return null;
  return [...clean].slice(0, max).join("");
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const tooLarge = (v: unknown) => Buffer.byteLength(JSON.stringify(v)) > OBSERVED_OBJECT_MAX_BYTES;

/**
 * A hook's question (4.14 `observed.question`): `{kind, tool, tool_use_id, text, options}`, the
 * strings cut; null for "no question now"; "invalid" when it is not one.
 */
export function parseQuestion(
  value: unknown,
): { question: Omit<QuestionSignal, "since">; toolUseId: string | null } | null | "invalid" {
  if (value === null) return null;
  if (!isObject(value) || tooLarge(value)) return "invalid";
  const kind = value["kind"];
  if (kind !== "permission" && kind !== "question") return "invalid";
  const toolUseId = value["tool_use_id"];
  if (toolUseId !== null && toolUseId !== undefined && typeof toolUseId !== "string") {
    return "invalid";
  }
  const options = value["options"];
  if (options !== null && options !== undefined && !Array.isArray(options)) return "invalid";
  return {
    question: {
      kind,
      tool: plain(value["tool"], QUESTION_TEXT_MAX),
      text: plain(value["text"], QUESTION_TEXT_MAX),
      options: Array.isArray(options)
        ? options
            .slice(0, QUESTION_OPTIONS_MAX)
            .map((o) => plain(o, QUESTION_TEXT_MAX))
            .filter((o): o is string => o !== null)
        : null,
    },
    toolUseId: typeof toolUseId === "string" && toolUseId !== "" ? toolUseId : null,
  };
}

/**
 * Context usage observation (`observed.context_window`, 4.7, 4.14, 0033):
 * - Known with both `used_percentage` (0..100) and `context_window_size` (positive integer),
 *   optionally carrying `used_tokens` (non-negative integer).
 * - Unknown with `reason: "no_window_size"` when only `used_tokens` is reported (a numerator
 *   alone is never turned into a guessed percentage, 4.7).
 */
export function parseContext(value: unknown, observedAt: string): ContextSignal {
  if (!isObject(value) || tooLarge(value)) return { state: "unknown", reason: "not_valid" };
  const rawSource = value["source"];
  if (rawSource !== undefined && rawSource !== null && typeof rawSource !== "string") {
    return { state: "unknown", reason: "not_valid" };
  }
  const source =
    rawSource === undefined || rawSource === null ? "status_line" : plain(rawSource, 64);
  if (source === null) return { state: "unknown", reason: "not_valid" };

  const rawTokens = value["used_tokens"];
  let usedTokens: number | null = null;
  if (rawTokens !== undefined && rawTokens !== null) {
    if (typeof rawTokens !== "number" || !Number.isSafeInteger(rawTokens) || rawTokens < 0) {
      return { state: "unknown", reason: "not_valid" };
    }
    usedTokens = rawTokens;
  }

  const used = value["used_percentage"];
  const size = value["context_window_size"];
  if (used !== null && used !== undefined) {
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) {
      return { state: "unknown", reason: "not_valid" };
    }
    if (typeof size === "number" && Number.isSafeInteger(size) && size > 0) {
      return {
        state: "known",
        used_percent: used,
        window_tokens: size,
        ...(usedTokens === null ? {} : { used_tokens: usedTokens }),
        source,
        observed_at: observedAt,
      };
    }
    return usedTokens === null
      ? { state: "unknown", reason: "no_window_size" }
      : {
          state: "unknown",
          reason: "no_window_size",
          used_tokens: usedTokens,
          source,
          observed_at: observedAt,
        };
  }
  if (usedTokens !== null) {
    return {
      state: "unknown",
      reason: "no_window_size",
      used_tokens: usedTokens,
      source,
      observed_at: observedAt,
    };
  }
  return { state: "unknown", reason: "not_reported" };
}

/** A hook's background tasks by type (4.14 `observed.background`), or null when not one. */
export function parseBackground(value: unknown): BackgroundByType | null {
  if (!isObject(value)) return null;
  const out: Record<string, number> = {};
  for (const k of ["shell", "subagent", "other"]) {
    const n = value[k];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 1_000_000) return null;
    out[k] = n;
  }
  return out as unknown as BackgroundByType;
}

/** The level of a quota's windows: `at` at 100%, `near` above 80% (4.14), `ok` otherwise. */
export function quotaLevel(windows: readonly { used_percent: number }[]): "ok" | "near" | "at" {
  const most = Math.max(0, ...windows.map((w) => w.used_percent));
  if (most >= 100) return "at";
  if (most > QUOTA_NEAR_PERCENT) return "near";
  return "ok";
}

/** The windows of Claude Code's status line, as 4.14 names them. */
const RATE_LIMIT_WINDOWS: Record<string, string> = {
  five_hour: "five_hour",
  seven_day: "weekly",
  spend_limit: "spend_limit",
};

/** The status line's rate_limits as an account's quota; unknown when it is not one. */
export function parseRateLimits(value: unknown, observedAt: string): AccountQuota {
  if (!isObject(value) || tooLarge(value)) return { state: "unknown", reason: "not_valid" };
  const windows: Extract<AccountQuota, { state: "known" }>["windows"] = [];
  for (const [key, name] of Object.entries(RATE_LIMIT_WINDOWS)) {
    const w = value[key];
    if (w === undefined || w === null) continue;
    if (!isObject(w)) return { state: "unknown", reason: "not_valid" };
    const used = w["used_percentage"];
    const resets = w["resets_at"];
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) {
      return { state: "unknown", reason: "not_valid" };
    }
    const resetsAt =
      typeof resets === "number" && Number.isFinite(resets) && resets > 0
        ? new Date(resets * 1000).toISOString()
        : null;
    windows.push({ group: null, name, used_percent: used, resets_at: resetsAt });
  }
  if (windows.length === 0) return { state: "unknown", reason: "not_reported" };
  return {
    state: "known",
    windows,
    level: quotaLevel(windows),
    source: "status_line",
    observed_at: observedAt,
  };
}

/**
 * An adapter's quota (4.14 `adapter.quota`), in local.status's form: checked as an observed raw
 * object is, its level made here; unknown when it does not pass.
 */
export function parseAdapterQuota(value: unknown, observedAt: string): AccountQuota {
  if (!isObject(value) || tooLarge(value)) return { state: "unknown", reason: "not_valid" };
  const source = plain(value["source"], 64) ?? "adapter";
  if (value["state"] === "unknown") {
    return { state: "unknown", reason: plain(value["reason"], QUESTION_TEXT_MAX) ?? "unknown" };
  }
  if (value["state"] === "limited") {
    const since = value["since"];
    return {
      state: "limited",
      since: typeof since === "string" && !Number.isNaN(Date.parse(since)) ? since : observedAt,
      source,
    };
  }
  if (value["state"] !== "known" || !Array.isArray(value["windows"])) {
    return { state: "unknown", reason: "not_valid" };
  }
  const windows: Extract<AccountQuota, { state: "known" }>["windows"] = [];
  for (const w of value["windows"].slice(0, QUESTION_OPTIONS_MAX)) {
    if (!isObject(w)) return { state: "unknown", reason: "not_valid" };
    const used = w["used_percent"];
    const name = plain(w["name"], 64);
    const resets = w["resets_at"];
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) {
      return { state: "unknown", reason: "not_valid" };
    }
    if (name === null) return { state: "unknown", reason: "not_valid" };
    windows.push({
      group: w["group"] === null ? null : plain(w["group"], 64),
      name,
      used_percent: used,
      resets_at:
        typeof resets === "string" && !Number.isNaN(Date.parse(resets))
          ? new Date(resets).toISOString()
          : null,
    });
  }
  if (windows.length === 0) return { state: "unknown", reason: "not_reported" };
  return { state: "known", windows, level: quotaLevel(windows), source, observed_at: observedAt };
}

/** The level a quota as last read gives its account's seats (4.7 `quota_level`). */
function levelOf(quota: AccountQuota | null | undefined): SeatSignals["quota_level"] {
  if (quota?.state === "known") return quota.level;
  return quota?.state === "limited" ? "at" : "unknown";
}

interface InstanceSignals {
  /** Whose: the seat the instance is of, for those told of changes. */
  line: string | null;
  seat: string | null;
  question: (QuestionSignal & { toolUseId: string | null }) | null;
  context: ContextSignal;
  background: BackgroundSignal;
}

const NOT_READ: Unknown = { state: "unknown", reason: "not_read" };

export interface SignalsOptions {
  /** The checked data directory, where the question marker goes; null: none kept (tests). */
  home: string | null;
  now?: () => number;
  log?: (line: string) => void;
}

export class Signals {
  private readonly o: SignalsOptions;
  private readonly now: () => number;
  /** By instance (its seq): the signals read from its own reports. */
  private readonly instances = new Map<number, InstanceSignals>();
  /** By account_ref: its quota as last read. */
  private readonly quotas = new Map<string, AccountQuota>();
  private marker = false;

  constructor(o: SignalsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    // A question from before a restart is not known to wait any longer (4.7): no marker.
    this.setMarker(false, true);
  }

  /**
   * A report of an instance's own connection (4.14 `observed`): its raw observations, whether it
   * ended a turn, and the account it runs in (for rate_limits; null: in none taken in).
   */
  report(
    instance: number,
    raw: RawSignals,
    turnEnd: boolean,
    accountRef: string | null,
    seat?: { line: string; seat: string },
  ): void {
    const at = new Date(this.now()).toISOString();
    const s = this.of(instance);
    if (seat !== undefined) {
      s.line = seat.line;
      s.seat = seat.seat;
    }
    const before = JSON.stringify([s.question, s.context, s.background]);
    if ("question" in raw) {
      const q = parseQuestion(raw.question);
      if (q === "invalid") {
        this.o.log?.("seat.report: observed.question not taken: not a question");
      } else if (q === null) {
        s.question = null;
      } else {
        s.question = { ...q.question, since: at, toolUseId: q.toolUseId };
      }
    }
    // 4.7: cleared by the end of the same tool call; a question without a tool_use_id (a
    // permission request) by the session's next one.
    if (typeof raw.tool_done === "string" && s.question !== null) {
      if (s.question.toolUseId === null || s.question.toolUseId === raw.tool_done) {
        s.question = null;
      }
    }
    if ("background" in raw) {
      const b = parseBackground(raw.background);
      s.background =
        b === null
          ? { state: "unknown", reason: "not_valid" }
          : {
              state: "known",
              count: b.shell + b.subagent + b.other,
              by_type: b,
              source: "hook",
              observed_at: at,
            };
    }
    if ("context_window" in raw) s.context = parseContext(raw.context_window, at);
    if ("rate_limits" in raw && accountRef !== null) {
      this.setQuota(accountRef, parseRateLimits(raw.rate_limits, at));
    }
    // The backstop (4.7): a turn's end clears what is still waiting.
    if (turnEnd) s.question = null;
    this.markerFromQuestions();
    if (JSON.stringify([s.question, s.context, s.background]) !== before) {
      this.tell(s);
    }
  }

  private readonly listeners = new Set<(line: string, seat: string) => void>();
  private readonly quotaListeners = new Set<() => void>();
  private readonly levelListeners = new Set<(accountRef: string) => void>();

  /** Called when an account's quota changes (account.report). Returns what removes it. */
  onQuota(listener: () => void): () => void {
    this.quotaListeners.add(listener);
    return () => this.quotaListeners.delete(listener);
  }

  /**
   * Called when an account's quota level changes: the `quota_level` of every seat in it, also of
   * one that reported no signals (it is not known here). Returns what removes it.
   */
  onLevel(listener: (accountRef: string) => void): () => void {
    this.levelListeners.add(listener);
    return () => this.levelListeners.delete(listener);
  }

  /** Called when a seat's own signals change, or are read again. Returns what removes it. */
  onChange(listener: (line: string, seat: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private tell(s: InstanceSignals): void {
    if (s.line === null || s.seat === null) return;
    for (const l of [...this.listeners]) {
      try {
        l(s.line, s.seat);
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /** An account's quota as read now; told when it changed. */
  private setQuota(accountRef: string, quota: AccountQuota): void {
    const before = this.quotas.get(accountRef);
    this.quotas.set(accountRef, quota);
    if (JSON.stringify(quota) === JSON.stringify(before)) return;
    const told: (() => void)[] = [...this.quotaListeners];
    if (levelOf(quota) !== levelOf(before)) {
      for (const l of this.levelListeners) told.push(() => l(accountRef));
    }
    for (const l of told) {
      try {
        l();
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /** An adapter's quota of an account (4.14 `adapter.quota`). */
  adapterQuota(accountRef: string, quota: unknown): void {
    this.setQuota(accountRef, parseAdapterQuota(quota, new Date(this.now()).toISOString()));
  }

  /** The instance ended: what it reported goes with it. */
  ended(instance: number): void {
    if (this.instances.delete(instance)) this.markerFromQuestions();
  }

  /** An account's quota as last read, or null. */
  quota(accountRef: string): AccountQuota | null {
    return this.quotas.get(accountRef) ?? null;
  }

  /** A seat's signals (4.7): its live instance's, and its account's quota level. */
  view(instance: number | null, accountRef: string | null): SeatSignals {
    const s = instance === null ? null : (this.instances.get(instance) ?? null);
    const quota = accountRef === null ? null : this.quota(accountRef);
    const question =
      s?.question == null
        ? null
        : {
            kind: s.question.kind,
            tool: s.question.tool,
            text: s.question.text,
            options: s.question.options,
            since: s.question.since,
          };
    return {
      question,
      context: s?.context ?? NOT_READ,
      background: s?.background ?? NOT_READ,
      quota_level: levelOf(quota),
    };
  }

  private of(instance: number): InstanceSignals {
    let s = this.instances.get(instance);
    if (s === undefined) {
      s = { line: null, seat: null, question: null, context: NOT_READ, background: NOT_READ };
      this.instances.set(instance, s);
    }
    return s;
  }

  private markerFromQuestions(): void {
    const any = [...this.instances.values()].some((s) => s.question !== null);
    if (any !== this.marker) this.setMarker(any, false);
  }

  /** Creates or removes the marker file (4.11); a failure is logged, never thrown. */
  private setMarker(on: boolean, force: boolean): void {
    if (this.o.home === null) {
      this.marker = on;
      return;
    }
    const path = join(this.o.home, QUESTION_MARKER);
    try {
      if (on) {
        closeSync(
          openSync(
            path,
            constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
            0o600,
          ),
        );
      } else {
        unlinkSync(path);
      }
      this.marker = on;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!on && code === "ENOENT") {
        this.marker = false;
        return;
      }
      if (!force) this.o.log?.(`${QUESTION_MARKER}: ${(err as Error).message}`);
    }
  }
}
