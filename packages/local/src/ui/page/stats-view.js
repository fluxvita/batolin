// Message delivery & work-time statistics dashboard on the page (spec §4.12, §4.13, §4.14 `log.stats`, #897):
//   - Reads `log.stats` (`{ from, step_ms }`) for the active line in Ops (`1h` / `24h` / `7d`),
//     falling back cleanly to `{ from }` when an older local daemon rejects `step_ms`, and reads
//     24h local-seat summaries in Seat Drawer -> Overview.
//   - Renders a chart-first Drafting-Line dashboard (pure DOM + pure SVG, 100% CSP safe with zero
//     inline styles): KPI strip, Activity Over Time (`0` vs `null` visually distinct, `7d` grouped
//     by viewer's local midnight), dual-track Delivery vs Turn-Wait latency, Seat Time Allocation
//     (`spent` with open-time Busy share), per-seat sparklines & range distributions, communication
//     flows, and itemized non-delivery breakdown.
//   - Preserves every hard boundary: counts and times only (never message text), `while free` kept
//     apart from `waited for a turn`, `{ kind: "others" }` never names collaborators' seats, real
//     `from` horizon always stated, `answered_partial` called out beside `Answered in`, and missing
//     figures (`null`) shown as missing, never as zero.

import { isSeat } from "./graph.js";
import { getLanguage } from "./i18n.js";
import { isSeatHere } from "./not-delivered.js";
import { textElement, visible } from "./text.js";
import { t as say } from "./words-ops.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const FEW = 10;

/** Maximum age (ms) before cached Ops statistics are refetched when Ops is shown again. */
export const STATS_MAX_AGE_MS = 60_000;

/** Coalescing pauses (ms) for live `log.follow` refreshes, scaled by window span for busy lines. */
export const STATS_LIVE_PAUSE_MS = /** @type {const} */ ({
  "1h": 1_500,
  "24h": 8_000,
  "7d": 20_000,
});

/** Coalescing pause (ms) for the open Seat Drawer's 24h statistics strip on busy lines. */
export const DRAWER_STATS_LIVE_PAUSE_MS = 8_000;

/** @type {readonly { id: "1h" | "24h" | "7d", label: string, spanLabel: string, ms: number, stepMs: number }[]} */
export const STATS_WINDOWS = [
  { id: "1h", label: "1h", spanLabel: "1 hour", ms: HOUR_MS, stepMs: 5 * MINUTE_MS },
  { id: "24h", label: "24h", spanLabel: "24 hours", ms: DAY_MS, stepMs: HOUR_MS },
  { id: "7d", label: "7d", spanLabel: "7 days", ms: 7 * DAY_MS, stepMs: HOUR_MS },
];

/**
 * Returns the `step_ms` granularity requested for a given Ops Stats window (`300000` for `1h`,
 * `3600000` for `24h` and `7d`; spec 0.7.0 #897).
 * @param {"1h" | "24h" | "7d"} windowId
 * @returns {number}
 */
export function statsStepMsForWindow(windowId) {
  return (STATS_WINDOWS.find((w) => w.id === windowId) ?? STATS_WINDOWS[1])?.stepMs ?? HOUR_MS;
}

const STATS_REFRESH_EVENTS = new Set([
  "accepted",
  "handed",
  "rejected",
  "expired",
  "not_sent",
  "failed",
]);

export const STATS_UNSUPPORTED_NOTE =
  "Restart batolin (batolin start) to view message delivery statistics on this page.";

/**
 * @typedef {{ n: number, half: number | null, most: number | null }} StatsTimes
 * @typedef {{
 *   turn_ms: number,
 *   blocked_ms: number,
 *   idle_ms: number,
 *   closed_ms: number,
 *   off_ms: number,
 *   unknown_ms: number,
 * }} NormalizedSeatSpent
 * @typedef {{
 *   at: string,
 *   atMs: number,
 *   received: number | null,
 *   sent: number | null,
 *   not_delivered: number | null,
 *   free: StatsTimes,
 *   turn: StatsTimes,
 *   off_ms: number | null,
 *   spanMs?: number,
 *   isPartialBoundary: boolean,
 * }} NormalizedStatsBucket
 * @typedef {{
 *   seat: string,
 *   received: number,
 *   sent: number,
 *   free: StatsTimes,
 *   turn: StatsTimes,
 *   otherwise: { not_open: number, failed: number, limited: number },
 *   urgent: number,
 *   along: number,
 *   unclear: number,
 *   answered: StatsTimes,
 *   received_by?: (number | null)[] | null,
 *   sent_by?: (number | null)[] | null,
 *   spent?: NormalizedSeatSpent | null,
 * }} NormalizedSeatStats
 * @typedef {{
 *   kind: "seat" | "others" | "person" | "source" | "subject",
 *   name: string | null,
 * }} NormalizedStatsParty
 * @typedef {{
 *   line: string,
 *   from: string,
 *   to: string,
 *   gather_ms: number,
 *   step_ms: number | null,
 *   answered_partial: boolean,
 *   buckets: NormalizedStatsBucket[] | null,
 *   seats: NormalizedSeatStats[],
 *   pairs: { from: NormalizedStatsParty, to: NormalizedStatsParty, n: number }[],
 *   pairs_more: number,
 *   not_delivered: { rejected: number, expired: number, dropped: number, not_sent: number, failed: number },
 * }} NormalizedLogStats
 */

/** @param {unknown} v */
function nonNegInt(v) {
  const n = typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** @param {unknown} v @returns {number | null} */
function nullableNonNegInt(v) {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** @param {unknown} v @returns {number | null} */
function nullableNonNegNum(v) {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** @param {unknown} v @returns {number} */
function nonNegNum(v) {
  const n = typeof v === "number" ? v : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** @param {unknown} raw @returns {StatsTimes} */
function normalizeTimes(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return { n: 0, half: null, most: null };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const n = nonNegInt(obj["n"]);
  const rawHalf = obj["half"];
  const rawMost = obj["most"];
  const half =
    n > 0 && typeof rawHalf === "number" && Number.isFinite(rawHalf) && rawHalf >= 0
      ? rawHalf
      : null;
  const most =
    n >= FEW && typeof rawMost === "number" && Number.isFinite(rawMost) && rawMost >= 0
      ? rawMost
      : null;
  return { n, half, most };
}

/** @param {unknown} raw @returns {(number | null)[] | null} */
function normalizeCountSeries(raw) {
  if (!Array.isArray(raw)) return null;
  return raw.map((item) => nullableNonNegInt(item));
}

/** @param {unknown} raw @returns {NormalizedSeatSpent | null} */
function normalizeSpent(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const o = /** @type {Record<string, unknown>} */ (raw);
  const hasAnyKey =
    "turn_ms" in o ||
    "blocked_ms" in o ||
    "idle_ms" in o ||
    "closed_ms" in o ||
    "off_ms" in o ||
    "unknown_ms" in o;
  if (!hasAnyKey) return null;
  return {
    turn_ms: nonNegNum(o["turn_ms"]),
    blocked_ms: nonNegNum(o["blocked_ms"]),
    idle_ms: nonNegNum(o["idle_ms"]),
    closed_ms: nonNegNum(o["closed_ms"]),
    off_ms: nonNegNum(o["off_ms"]),
    unknown_ms: nonNegNum(o["unknown_ms"]),
  };
}

/** @param {unknown} raw @returns {NormalizedStatsParty | null} */
function normalizeParty(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const kind = obj["kind"];
  if (kind === "others") {
    // Hard privacy boundary: never retain or surface any name on `others`.
    return { kind: "others", name: null };
  }
  if (kind === "person") {
    return { kind: "person", name: null };
  }
  if (kind === "seat" || kind === "source" || kind === "subject") {
    const name = typeof obj["name"] === "string" && obj["name"] !== "" ? obj["name"] : null;
    return { kind, name };
  }
  return null;
}

/**
 * Validates and normalizes a `log.stats` response (spec §4.14 + 0.7.0 v2 fields, #897).
 * Returns `null` when the payload does not match the wire contract.
 * @param {unknown} raw
 * @returns {NormalizedLogStats | null}
 */
export function normalizeLogStats(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  if (typeof obj["line"] !== "string" || obj["line"] === "") return null;
  const fromMs = typeof obj["from"] === "string" ? Date.parse(obj["from"]) : Number.NaN;
  const toMs = typeof obj["to"] === "string" ? Date.parse(obj["to"]) : Number.NaN;
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return null;
  if (
    typeof obj["gather_ms"] !== "number" ||
    !Number.isFinite(obj["gather_ms"]) ||
    obj["gather_ms"] < 0
  ) {
    return null;
  }
  if (!Array.isArray(obj["seats"]) || !Array.isArray(obj["pairs"])) return null;
  const ndRaw =
    obj["not_delivered"] !== null && typeof obj["not_delivered"] === "object"
      ? /** @type {Record<string, unknown>} */ (obj["not_delivered"])
      : null;
  if (ndRaw === null) return null;

  const rawStepMs = obj["step_ms"];
  const stepMs =
    typeof rawStepMs === "number" && Number.isFinite(rawStepMs) && rawStepMs > 0 ? rawStepMs : null;

  /** @type {NormalizedStatsBucket[] | null} */
  let buckets = null;
  if (Array.isArray(obj["buckets"]) && stepMs !== null) {
    /** @type {NormalizedStatsBucket[]} */
    const parsedBuckets = [];
    for (const item of obj["buckets"]) {
      if (item === null || typeof item !== "object") continue;
      const b = /** @type {Record<string, unknown>} */ (item);
      if (typeof b["at"] !== "string") continue;
      const atMs = Date.parse(b["at"]);
      if (Number.isNaN(atMs)) continue;
      const isPartialBoundary = atMs < fromMs || atMs + stepMs > toMs;
      const clampedStart = Math.max(fromMs, atMs);
      const clampedEnd = Math.min(toMs, atMs + stepMs);
      const spanMs = clampedEnd > clampedStart ? clampedEnd - clampedStart : stepMs;
      parsedBuckets.push({
        at: b["at"],
        atMs,
        received: nullableNonNegInt(b["received"]),
        sent: nullableNonNegInt(b["sent"]),
        not_delivered: nullableNonNegInt(b["not_delivered"]),
        free: normalizeTimes(b["free"]),
        turn: normalizeTimes(b["turn"]),
        off_ms: nullableNonNegNum(b["off_ms"]),
        spanMs,
        isPartialBoundary,
      });
    }
    if (parsedBuckets.length > 0) buckets = parsedBuckets;
  }

  /** @type {NormalizedSeatStats[]} */
  const seats = [];
  for (const item of obj["seats"]) {
    if (item === null || typeof item !== "object") continue;
    const s = /** @type {Record<string, unknown>} */ (item);
    if (typeof s["seat"] !== "string" || s["seat"] === "") continue;
    const ow =
      s["otherwise"] !== null && typeof s["otherwise"] === "object"
        ? /** @type {Record<string, unknown>} */ (s["otherwise"])
        : {};
    seats.push({
      seat: s["seat"],
      received: nonNegInt(s["received"]),
      sent: nonNegInt(s["sent"]),
      free: normalizeTimes(s["free"]),
      turn: normalizeTimes(s["turn"]),
      otherwise: {
        not_open: nonNegInt(ow["not_open"]),
        failed: nonNegInt(ow["failed"]),
        limited: nonNegInt(ow["limited"]),
      },
      urgent: nonNegInt(s["urgent"]),
      along: nonNegInt(s["along"]),
      unclear: nonNegInt(s["unclear"]),
      answered: normalizeTimes(s["answered"]),
      received_by: normalizeCountSeries(s["received_by"]),
      sent_by: normalizeCountSeries(s["sent_by"]),
      spent: normalizeSpent(s["spent"]),
    });
  }

  /** @type {{ from: NormalizedStatsParty, to: NormalizedStatsParty, n: number }[]} */
  const pairs = [];
  for (const item of obj["pairs"]) {
    if (item === null || typeof item !== "object") continue;
    const p = /** @type {Record<string, unknown>} */ (item);
    const from = normalizeParty(p["from"]);
    const to = normalizeParty(p["to"]);
    const n = nonNegInt(p["n"]);
    if (from === null || to === null || n <= 0) continue;
    pairs.push({ from, to, n });
  }

  return {
    line: obj["line"],
    from: /** @type {string} */ (obj["from"]),
    to: /** @type {string} */ (obj["to"]),
    gather_ms: obj["gather_ms"],
    step_ms: stepMs,
    answered_partial: obj["answered_partial"] === true,
    buckets,
    seats,
    pairs,
    pairs_more: nonNegInt(obj["pairs_more"]),
    not_delivered: {
      rejected: nonNegInt(ndRaw["rejected"]),
      expired: nonNegInt(ndRaw["expired"]),
      dropped: nonNegInt(ndRaw["dropped"]),
      not_sent: nonNegInt(ndRaw["not_sent"]),
      failed: nonNegInt(ndRaw["failed"]),
    },
  };
}

/**
 * Computes a seat's busy share strictly out of **open time** (`turn + blocked + idle`), never out
 * of the whole span (`closed` / `off` / `unknown` excluded from denominator). Returns `pct: null`
 * and `label: "—"` when the seat had zero open time.
 * @param {NormalizedSeatSpent} spent
 * @returns {{ openMs: number, busyMs: number, totalMs: number, pct: number | null, label: string }}
 */
export function computeSeatBusyShare(spent) {
  const openMs = spent.turn_ms + spent.blocked_ms + spent.idle_ms;
  const busyMs = spent.turn_ms + spent.blocked_ms;
  const totalMs = openMs + spent.closed_ms + spent.off_ms + spent.unknown_ms;
  if (openMs <= 0) {
    return { openMs: 0, busyMs: 0, totalMs, pct: null, label: "—" };
  }
  const pct = Math.max(0, Math.min(100, Math.round((busyMs / openMs) * 100)));
  return { openMs, busyMs, totalMs, pct, label: `${pct}%` };
}

/** @param {number} ms */
function localDateKey(ms) {
  const d = new Date(ms);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const MONTH_KEYS = /** @type {const} */ ([
  "stats.monthJan",
  "stats.monthFeb",
  "stats.monthMar",
  "stats.monthApr",
  "stats.monthMay",
  "stats.monthJun",
  "stats.monthJul",
  "stats.monthAug",
  "stats.monthSep",
  "stats.monthOct",
  "stats.monthNov",
  "stats.monthDec",
]);

/** @param {number} ms */
function formatLocalDayLabel(ms) {
  const d = new Date(ms);
  const key = MONTH_KEYS[d.getMonth()];
  return say("stats.localDayLabel", { month: key !== undefined ? say(key) : "", day: d.getDate() });
}

/** @param {"1h" | "24h" | "7d"} windowId */
function statsSpanLabel(windowId) {
  if (windowId === "1h") return say("stats.span1h");
  if (windowId === "7d") return say("stats.span7d");
  return say("stats.span24h");
}

/** @param {number} ms */
function formatLocalClock(ms) {
  const d = new Date(ms);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Returns true strictly when a bucket's counts are all `null`.
 * Never infer unknown from `off_ms === step_ms`, because a record arriving just before batolin
 * went away keeps numeric counts even when the entire step is marked away (#1162).
 * @param {{ received: number | null, sent: number | null, not_delivered: number | null }} b
 * @returns {boolean}
 */
export function isUnknownStatsBucket(b) {
  return b.received === null && b.sent === null && b.not_delivered === null;
}

/**
 * Aggregates hourly `buckets` into daily bars cut strictly by the **viewer's local midnight**
 * (never UTC midnight; spec 0.7.0 #897). Preserves `null` when every bucket in a local day is
 * unknown/off, and records partial-off/unknown step counts when a day mixes active & off hours.
 * @param {NormalizedStatsBucket[]} buckets
 * @param {number} stepMs
 * @returns {{
 *   dayKey: string,
 *   label: string,
 *   startMs: number,
 *   received: number | null,
 *   sent: number | null,
 *   not_delivered: number | null,
 *   offMs: number | null,
 *   spanMs: number,
 *   hasNullOff: boolean,
 *   totalSteps: number,
 *   knownSteps: number,
 *   unknownSteps: number,
 *   partialOffRatio: number,
 *   isPartialBoundary: boolean,
 * }[]}
 */
export function aggregateBucketsByLocalDay(buckets, stepMs) {
  /** @type {Map<string, {
   *   dayKey: string,
   *   label: string,
   *   startMs: number,
   *   receivedSum: number,
   *   sentSum: number,
   *   notDelivSum: number,
   *   hasRecv: boolean,
   *   hasSent: boolean,
   *   hasNotDeliv: boolean,
   *   offSum: number,
   *   hasOff: boolean,
   *   hasNullOff: boolean,
   *   spanSum: number,
   *   totalSteps: number,
   *   knownSteps: number,
   *   unknownSteps: number,
   *   isPartialBoundary: boolean,
   * }>} */
  const map = new Map();

  for (const b of buckets) {
    const key = localDateKey(b.atMs);
    let acc = map.get(key);
    if (acc === undefined) {
      acc = {
        dayKey: key,
        label: formatLocalDayLabel(b.atMs),
        startMs: b.atMs,
        receivedSum: 0,
        sentSum: 0,
        notDelivSum: 0,
        hasRecv: false,
        hasSent: false,
        hasNotDeliv: false,
        offSum: 0,
        hasOff: false,
        hasNullOff: false,
        spanSum: 0,
        totalSteps: 0,
        knownSteps: 0,
        unknownSteps: 0,
        isPartialBoundary: false,
      };
      map.set(key, acc);
    }
    acc.totalSteps += 1;
    acc.spanSum += b.spanMs !== undefined && b.spanMs > 0 ? b.spanMs : stepMs;
    if (b.isPartialBoundary) acc.isPartialBoundary = true;
    const isUnknown = isUnknownStatsBucket(b);
    if (isUnknown) acc.unknownSteps += 1;
    else acc.knownSteps += 1;
    if (b.received !== null) {
      acc.receivedSum += b.received;
      acc.hasRecv = true;
    }
    if (b.sent !== null) {
      acc.sentSum += b.sent;
      acc.hasSent = true;
    }
    if (b.not_delivered !== null) {
      acc.notDelivSum += b.not_delivered;
      acc.hasNotDeliv = true;
    }
    if (b.off_ms !== null) {
      acc.offSum += b.off_ms;
      acc.hasOff = true;
    } else {
      acc.hasNullOff = true;
    }
  }

  return [...map.values()].map((acc) => {
    const spanMs = Math.max(1, acc.spanSum);
    const offRatio = acc.hasOff
      ? Math.max(0, Math.min(1, acc.offSum / spanMs))
      : acc.unknownSteps / Math.max(1, acc.totalSteps);
    return {
      dayKey: acc.dayKey,
      label: acc.label,
      startMs: acc.startMs,
      received: acc.hasRecv ? acc.receivedSum : null,
      sent: acc.hasSent ? acc.sentSum : null,
      not_delivered: acc.hasNotDeliv ? acc.notDelivSum : null,
      offMs: acc.hasOff ? acc.offSum : null,
      spanMs,
      hasNullOff: acc.hasNullOff,
      totalSteps: acc.totalSteps,
      knownSteps: acc.knownSteps,
      unknownSteps: acc.unknownSteps,
      partialOffRatio: acc.knownSteps > 0 ? offRatio : 1,
      isPartialBoundary: acc.isPartialBoundary,
    };
  });
}

/**
 * Formats a duration in milliseconds into at most two significant figures, matching `took()` in
 * `cli/commands/stats.ts` (`0 s`, `1.6 s`, `48 s`, `6 min`, `1 h`, `3 d`, or `-` when `null`).
 * @param {number | null | undefined} ms
 * @returns {string}
 */
export function formatStatsTook(ms) {
  if (ms === null || ms === undefined || typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
    return "-";
  }
  if (ms < 9_950) return say("stats.unitSec", { n: Math.round(ms / 100) / 10 });
  if (ms < 59_500) return say("stats.unitSec", { n: Math.round(ms / 1000) });
  if (ms < 59.5 * MINUTE_MS) return say("stats.unitMin", { n: Math.round(ms / MINUTE_MS) });
  if (ms < 47.5 * HOUR_MS) return say("stats.unitHour", { n: Math.round(ms / HOUR_MS) });
  return say("stats.unitDay", { n: Math.round(ms / DAY_MS) });
}

/**
 * Formats an ISO timestamp as `YYYY-MM-DD HH:MM` in this computer's local time.
 * @param {string} iso
 * @returns {string}
 */
export function formatStatsLocalMoment(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Returns true when this computer's run log goes back less far than the requested `spanMs`
 * (matching `cli/commands/stats.ts`'s 1-minute tolerance).
 * @param {{ from: string, to: string }} stats
 * @param {number} spanMs
 * @returns {boolean}
 */
export function isStatsLogClamped(stats, spanMs) {
  const fromMs = Date.parse(stats.from);
  const toMs = Date.parse(stats.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return false;
  return toMs - fromMs < spanMs - MINUTE_MS;
}

/**
 * Formats a `Party` endpoint without ever exposing foreign collaborators' seat names (#897).
 * @param {NormalizedStatsParty} party
 * @returns {string}
 */
export function formatStatsParty(party) {
  if (party.kind === "others") return say("stats.partyOthers");
  if (party.kind === "person") return say("stats.partyYou");
  if (party.kind === "source")
    return say("stats.partySource", { name: visible(party.name ?? "?") });
  if (party.kind === "subject") return visible(party.name ?? "?");
  return `@${visible(party.name ?? "?")}`;
}

/**
 * Formats the untimed breakdown footnote for a seat (`not_open`, `failed`, `limited`, `urgent`,
 * `along`, `unclear`), or `null` when every untimed count is zero.
 * @param {NormalizedSeatStats} s
 * @returns {string | null}
 */
export function formatSeatUntimedNote(s) {
  /** @type {string[]} */
  const reasons = [];
  if (s.otherwise.not_open > 0) {
    reasons.push(say("stats.untimedNotOpen", { count: s.otherwise.not_open }));
  }
  if (s.otherwise.failed > 0) {
    reasons.push(say("stats.untimedFailed", { count: s.otherwise.failed }));
  }
  if (s.otherwise.limited > 0) {
    reasons.push(say("stats.untimedLimited", { count: s.otherwise.limited }));
  }
  if (s.urgent > 0) reasons.push(say("stats.untimedUrgent", { count: s.urgent }));
  if (s.along > 0) reasons.push(say("stats.untimedAlong", { count: s.along }));
  if (s.unclear > 0) reasons.push(say("stats.untimedUnclear", { count: s.unclear }));
  const total =
    s.otherwise.not_open +
    s.otherwise.failed +
    s.otherwise.limited +
    s.urgent +
    s.along +
    s.unclear;
  if (total <= 0) return null;
  const sep = getLanguage() === "zh" ? "、" : ", ";
  return say("stats.untimedLine", {
    seat: visible(s.seat),
    count: total,
    reasons: reasons.join(sep),
  });
}

/**
 * Formats the non-delivery summary (`rejected`, `expired`, `not_sent`, `failed`, `dropped`), or
 * `null` when 0, matching `cli/commands/stats.ts` and `cli/words/stats.ts`.
 * @param {NormalizedLogStats["not_delivered"]} nd
 * @returns {{ total: number, text: string } | null}
 */
export function formatNotDeliveredSummary(nd) {
  /** @type {string[]} */
  const parts = [];
  if (nd.rejected > 0) parts.push(say("stats.lostRejected", { count: nd.rejected }));
  if (nd.expired > 0) parts.push(say("stats.lostExpired", { count: nd.expired }));
  if (nd.not_sent > 0) parts.push(say("stats.lostNotSent", { count: nd.not_sent }));
  if (nd.failed > 0) parts.push(say("stats.lostFailed", { count: nd.failed }));
  if (nd.dropped > 0) parts.push(say("stats.lostDropped", { count: nd.dropped }));
  const total = nd.rejected + nd.expired + nd.dropped + nd.not_sent + nd.failed;
  if (total <= 0) return null;
  const sep = getLanguage() === "zh" ? "、" : ", ";
  return {
    total,
    text: say("stats.lostLine", { count: total, reasons: parts.join(sep) }),
  };
}

/**
 * Extracts a compact 24h summary for a single local `seat` in Seat Drawer -> Overview, or `null`
 * when the seat is absent from `stats.seats` or had zero received and sent messages.
 * @param {NormalizedLogStats} stats
 * @param {string} seat
 * @param {number} [spanMs]
 */
export function formatDrawerSeatStatsSummary(stats, seat, spanMs = DAY_MS) {
  const row = stats.seats.find((s) => s.seat === seat);
  if (row === undefined || (row.received === 0 && row.sent === 0)) return null;
  const clamped = isStatsLogClamped(stats, spanMs);
  const fromMoment = formatStatsLocalMoment(stats.from);
  const freeText =
    row.free.half === null
      ? "-"
      : row.free.most !== null
        ? say("stats.halfWithMost", {
            half: formatStatsTook(row.free.half),
            most: formatStatsTook(row.free.most),
          })
        : formatStatsTook(row.free.half);
  const turnText = row.turn.half !== null ? formatStatsTook(row.turn.half) : null;
  const answeredBase =
    row.answered.half === null
      ? "-"
      : row.answered.most !== null
        ? say("stats.halfWithMost", {
            half: formatStatsTook(row.answered.half),
            most: formatStatsTook(row.answered.most),
          })
        : formatStatsTook(row.answered.half);
  const answeredText = stats.answered_partial
    ? say("stats.answeredPartialValue", { value: answeredBase })
    : answeredBase;
  return {
    seat: row.seat,
    received: row.received,
    sent: row.sent,
    freeText,
    turnText,
    answeredText,
    answeredPartial: stats.answered_partial,
    fromMoment,
    clamped,
  };
}

// --- Pure-SVG Chart Helpers (zero inline style, strict CSP safe) --------------------------------

/**
 * Creates an SVG element with attributes in `SVG_NS`.
 * @param {Document} doc
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 */
function svgEl(doc, tag, attrs = {}) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

/**
 * Appends a diagonal-hatch `<pattern>` inside `<defs>` so unknown/off periods render crisply
 * without duplicating DOM IDs across multiple SVGs.
 * @param {Document} doc
 * @param {SVGSVGElement} svg
 * @param {string} patternId
 */
function appendOffHatchDefs(doc, svg, patternId) {
  const defs = svgEl(doc, "defs");
  const pat = svgEl(doc, "pattern", {
    id: patternId,
    width: 6,
    height: 6,
    patternUnits: "userSpaceOnUse",
    patternTransform: "rotate(45)",
  });
  pat.append(
    svgEl(doc, "rect", { x: 0, y: 0, width: 6, height: 6, class: "stats-hatch-bg" }),
    svgEl(doc, "line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "stats-hatch-stroke" }),
  );
  defs.append(pat);
  svg.append(defs);
}

/** @param {number} maxVal */
function niceCountMax(maxVal) {
  if (maxVal <= 4) return 4;
  if (maxVal <= 10) return Math.ceil(maxVal / 2) * 2;
  const pow = 10 ** Math.floor(Math.log10(maxVal));
  const scaled = maxVal / pow;
  const step = scaled <= 1.2 ? 1.2 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return Math.ceil(step * pow);
}

/**
 * Formats a seat-level timing range summary for top KPI cards without inventing averages of
 * medians: single value if all timed seats agree, or `min – max` across active timed seats.
 * @param {NormalizedSeatStats[]} seats
 * @param {(s: NormalizedSeatStats) => StatsTimes} pick
 * @returns {{ value: string, count: number, mostMax: number | null }}
 */
function summarizeTimingAcrossSeats(seats, pick) {
  let count = 0;
  /** @type {number[]} */
  const halves = [];
  /** @type {number[]} */
  const mosts = [];
  for (const s of seats) {
    const tm = pick(s);
    count += tm.n;
    if (tm.half !== null) halves.push(tm.half);
    if (tm.most !== null) mosts.push(tm.most);
  }
  if (halves.length === 0) return { value: "-", count, mostMax: null };
  const lo = Math.min(...halves);
  const hi = Math.max(...halves);
  const loStr = formatStatsTook(lo);
  const hiStr = formatStatsTook(hi);
  const value = loStr === hiStr ? loStr : `${loStr} – ${hiStr}`;
  const mostMax = mosts.length > 0 ? Math.max(...mosts) : null;
  return { value, count, mostMax };
}

/**
 * Builds a pure-SVG inline range bar (`half within` median marker + optional `9 in 10` tail span).
 * Returns `null` when `times.half === null` so unknown/absent figures never draw a bar (spec §4.13).
 * @param {Document} doc
 * @param {StatsTimes} times
 * @param {number} scaleMaxMs
 * @param {"free" | "turn" | "work"} tone
 * @returns {SVGSVGElement | null}
 */
function createRangeBarSvg(doc, times, scaleMaxMs, tone) {
  if (times.half === null) return null;
  const denom = Math.max(1, scaleMaxMs);
  const halfPct = Math.max(3, Math.min(100, Math.round((times.half / denom) * 100)));
  const svg = /** @type {SVGSVGElement} */ (
    svgEl(doc, "svg", {
      viewBox: "0 0 100 8",
      preserveAspectRatio: "none",
      "aria-hidden": "true",
      class: `stats-range-svg is-${tone}`,
      "data-half-ms": String(times.half),
    })
  );

  svg.append(
    svgEl(doc, "rect", {
      class: "stats-range-track",
      x: 0,
      y: 2,
      width: 100,
      height: 4,
      rx: 2,
    }),
  );

  if (times.most !== null) {
    const mostPct = Math.max(halfPct, Math.min(100, Math.round((times.most / denom) * 100)));
    svg.setAttribute("data-most-ms", String(times.most));
    svg.append(
      svgEl(doc, "rect", {
        class: "stats-range-most",
        x: 0,
        y: 2,
        width: mostPct,
        height: 4,
        rx: 2,
      }),
    );
  }

  svg.append(
    svgEl(doc, "rect", {
      class: "stats-range-half",
      x: 0,
      y: 2,
      width: halfPct,
      height: 4,
      rx: 2,
    }),
    svgEl(doc, "rect", {
      class: "stats-range-tick",
      x: Math.max(0, Math.min(98, halfPct - 1)),
      y: 0.5,
      width: 2,
      height: 7,
      rx: 1,
    }),
  );

  return svg;
}

/**
 * Builds a pure-SVG horizontal proportion bar (`0..100`).
 * @param {Document} doc
 * @param {number} value
 * @param {number} maxValue
 * @param {string} cls
 * @returns {SVGSVGElement}
 */
function createProportionSvg(doc, value, maxValue, cls) {
  const pct = maxValue > 0 ? Math.max(4, Math.min(100, Math.round((value / maxValue) * 100))) : 0;
  const svg = /** @type {SVGSVGElement} */ (
    svgEl(doc, "svg", {
      viewBox: "0 0 100 6",
      preserveAspectRatio: "none",
      "aria-hidden": "true",
      class: cls,
    })
  );
  svg.append(
    svgEl(doc, "rect", {
      class: "stats-prop-track",
      x: 0,
      y: 1,
      width: 100,
      height: 4,
      rx: 2,
    }),
  );
  if (pct > 0) {
    svg.append(
      svgEl(doc, "rect", {
        class: "stats-prop-fill",
        x: 0,
        y: 1,
        width: pct,
        height: 4,
        rx: 2,
      }),
    );
  }
  return svg;
}

/**
 * Builds the Activity Over Time pure-SVG chart (Chart A):
 * - `7d`: hourly buckets aggregated strictly by the viewer's local midnight.
 * - `1h` / `24h`: per-step paired Received/Sent bars + Not-Delivered spike markers.
 * - Visually separates `null` (unknown / off: full-height diagonal hatch) from `0` (confirmed zero:
 *   crisp baseline tick on open ground).
 * @param {Document} doc
 * @param {NormalizedStatsBucket[]} buckets
 * @param {number} stepMs
 * @param {"1h" | "24h" | "7d"} windowId
 */
function createActivityChartSvg(doc, buckets, stepMs, windowId) {
  const isDaily = windowId === "7d" && stepMs >= HOUR_MS && buckets.length > 26;
  /** @type {{
   *   label: string,
   *   tipTitle: string,
   *   received: number | null,
   *   sent: number | null,
   *   not_delivered: number | null,
   *   offMs: number | null,
   *   partialOffRatio: number,
   *   isFullAwayWithCounts: boolean,
   *   offNotRecorded: boolean,
   *   isPartialBoundary: boolean,
   *   dayKey?: string,
   * }[]} */
  const slots = isDaily
    ? aggregateBucketsByLocalDay(buckets, stepMs).map((d) => {
        const isUnknown = isUnknownStatsBucket(d);
        return {
          label: d.label,
          tipTitle: d.isPartialBoundary
            ? say("stats.localDayTipPartial", { label: d.label })
            : say("stats.localDayTip", { label: d.label }),
          received: d.received,
          sent: d.sent,
          not_delivered: d.not_delivered,
          offMs: d.offMs,
          partialOffRatio: d.partialOffRatio,
          isFullAwayWithCounts:
            !isUnknown && d.offMs !== null && d.spanMs > 0 && d.offMs >= d.spanMs,
          offNotRecorded: d.offMs === null && d.hasNullOff,
          isPartialBoundary: d.isPartialBoundary,
          dayKey: d.dayKey,
        };
      })
    : buckets.map((b) => {
        const start = formatLocalClock(b.atMs);
        const end = formatLocalClock(b.atMs + stepMs);
        const isUnknown = isUnknownStatsBucket(b);
        const bSpan = b.spanMs !== undefined && b.spanMs > 0 ? b.spanMs : stepMs;
        const offRatio =
          !isUnknown && b.off_ms !== null && bSpan > 0
            ? Math.max(0, Math.min(1, b.off_ms / bSpan))
            : 0;
        return {
          label: start,
          tipTitle: b.isPartialBoundary
            ? say("stats.stepTipPartial", { start, end })
            : `${start}–${end}`,
          received: b.received,
          sent: b.sent,
          not_delivered: b.not_delivered,
          offMs: b.off_ms,
          partialOffRatio: offRatio,
          isFullAwayWithCounts: !isUnknown && b.off_ms !== null && bSpan > 0 && b.off_ms >= bSpan,
          offNotRecorded: b.off_ms === null,
          isPartialBoundary: b.isPartialBoundary,
        };
      });

  const W = 560;
  const H = 166;
  const padL = 34;
  const padR = 12;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const baseY = padT + plotH;

  let maxRaw = 0;
  for (const s of slots) {
    if (s.received !== null && s.received > maxRaw) maxRaw = s.received;
    if (s.sent !== null && s.sent > maxRaw) maxRaw = s.sent;
  }
  const yMax = niceCountMax(maxRaw);

  const svg = /** @type {SVGSVGElement} */ (
    svgEl(doc, "svg", {
      viewBox: `0 0 ${W} ${H}`,
      role: "img",
      "aria-label": isDaily ? say("stats.ariaActivityDaily") : say("stats.ariaActivityStep"),
      class: "stats-chart-svg stats-activity-svg",
      "data-chart-mode": isDaily ? "local-daily" : "step",
    })
  );
  const hatchId = "stats-hatch-vol";
  appendOffHatchDefs(doc, svg, hatchId);

  // Horizontal gridlines & Y ticks (0, half, max)
  for (const frac of [0, 0.5, 1]) {
    const y = Number((baseY - frac * plotH).toFixed(1));
    const val = Math.round(yMax * frac);
    svg.append(
      svgEl(doc, "line", {
        x1: padL,
        y1: y,
        x2: W - padR,
        y2: y,
        class: frac === 0 ? "stats-axis-line" : "stats-grid-line",
      }),
    );
    const lbl = svgEl(doc, "text", {
      x: padL - 6,
      y: y + 3,
      "text-anchor": "end",
      class: "stats-axis-lbl",
    });
    lbl.textContent = String(val);
    svg.append(lbl);
  }

  const n = Math.max(1, slots.length);
  const slotW = plotW / n;
  const groupPad = Math.max(1.5, Math.min(8, slotW * 0.16));
  const groupW = Math.max(3, slotW - groupPad * 2);

  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s === undefined) continue;
    const x0 = padL + i * slotW + groupPad;
    const isUnknown = isUnknownStatsBucket(s);
    const g = svgEl(doc, "g", {
      class: "stats-vol-slot",
      "data-bucket-kind": isUnknown
        ? "unknown"
        : (s.received ?? 0) === 0 && (s.sent ?? 0) === 0 && (s.not_delivered ?? 0) === 0
          ? "zero"
          : "value",
    });
    if (s.dayKey !== undefined) g.setAttribute("data-local-day", s.dayKey);
    if (s.isPartialBoundary) g.setAttribute("data-partial-step", "1");
    if (s.isFullAwayWithCounts) g.setAttribute("data-away-with-counts", "1");

    const tip = doc.createElementNS(SVG_NS, "title");
    if (isUnknown) {
      const offNote =
        s.offMs !== null && s.offMs > 0
          ? say("stats.tipAwayDuration", { duration: formatStatsTook(s.offMs) })
          : "";
      tip.textContent = say("stats.tipUnknownNoData", { label: s.tipTitle, away: offNote });
      g.append(
        svgEl(doc, "rect", {
          x: x0.toFixed(1),
          y: padT,
          width: groupW.toFixed(1),
          height: plotH,
          rx: 2,
          fill: `url(#${hatchId})`,
          class: "stats-bar-unknown",
        }),
        svgEl(doc, "line", {
          x1: x0.toFixed(1),
          y1: padT + 0.75,
          x2: (x0 + groupW).toFixed(1),
          y2: padT + 0.75,
          class: "stats-unknown-cap",
        }),
      );
    } else {
      const rVal = s.received ?? 0;
      const sVal = s.sent ?? 0;
      const ndVal = s.not_delivered ?? 0;
      const offNote = s.isFullAwayWithCounts
        ? say("stats.tipAwayFullWithCounts")
        : s.offMs !== null && s.offMs > 0
          ? say("stats.tipAwayDuration", { duration: formatStatsTook(s.offMs) })
          : s.offNotRecorded
            ? say("stats.tipAwayNotRecorded")
            : "";
      const ndNote = ndVal > 0 ? say("stats.tipNotDelivered", { count: ndVal }) : "";
      tip.textContent =
        rVal === 0 && sVal === 0 && ndVal === 0
          ? say("stats.tipZeroMessages", { label: s.tipTitle, away: offNote })
          : say("stats.tipCounts", {
              label: s.tipTitle,
              received: rVal,
              sent: sVal,
              lost: ndNote,
              away: offNote,
            });

      // Partial downtime band behind active bars when part of the step/day was off
      if (s.partialOffRatio > 0.04) {
        const offH = Math.max(4, Number((plotH * Math.min(1, s.partialOffRatio)).toFixed(1)));
        g.append(
          svgEl(doc, "rect", {
            x: x0.toFixed(1),
            y: (baseY - offH).toFixed(1),
            width: groupW.toFixed(1),
            height: offH.toFixed(1),
            rx: 1.5,
            fill: `url(#${hatchId})`,
            class: "stats-bar-off-partial",
          }),
        );
      }

      if (rVal === 0 && sVal === 0 && ndVal === 0) {
        // Explicit `0` marker (clearly distinct from full-height hatched `null` column)
        g.append(
          svgEl(doc, "rect", {
            x: x0.toFixed(1),
            y: (baseY - 2).toFixed(1),
            width: groupW.toFixed(1),
            height: 2,
            rx: 1,
            class: "stats-bar-zero",
          }),
        );
      } else {
        const innerGap = groupW >= 8 ? 1.5 : 0.8;
        const barW = Math.max(1.5, (groupW - innerGap) / 2);
        const rH = rVal > 0 ? Math.max(2.5, (rVal / yMax) * plotH) : 0;
        const sH = sVal > 0 ? Math.max(2.5, (sVal / yMax) * plotH) : 0;
        if (rH > 0) {
          g.append(
            svgEl(doc, "rect", {
              x: x0.toFixed(1),
              y: (baseY - rH).toFixed(1),
              width: barW.toFixed(1),
              height: rH.toFixed(1),
              rx: 1.5,
              class: "stats-bar-recv",
            }),
          );
        }
        if (sH > 0) {
          g.append(
            svgEl(doc, "rect", {
              x: (x0 + barW + innerGap).toFixed(1),
              y: (baseY - sH).toFixed(1),
              width: barW.toFixed(1),
              height: sH.toFixed(1),
              rx: 1.5,
              class: "stats-bar-sent",
            }),
          );
        }
        if (ndVal > 0) {
          const topBarH = Math.max(rH, sH);
          const dotY = Math.max(padT + 4, baseY - topBarH - 6);
          const cx = x0 + groupW / 2;
          g.append(
            svgEl(doc, "circle", {
              cx: cx.toFixed(1),
              cy: dotY.toFixed(1),
              r: Math.min(3.5, Math.max(2.2, groupW * 0.2)),
              class: "stats-bar-lost",
              "data-not-delivered": String(ndVal),
            }),
          );
        }
      }
    }
    g.append(tip);
    svg.append(g);
  }

  // X-axis tick labels (evenly spaced, never colliding)
  const maxTicks = isDaily ? slots.length : Math.min(6, slots.length);
  const stride = Math.max(1, Math.ceil(slots.length / Math.max(1, maxTicks)));
  for (let i = 0; i < slots.length; i++) {
    if (!isDaily && i !== 0 && i !== slots.length - 1 && i % stride !== 0) continue;
    if (!isDaily && i !== slots.length - 1 && slots.length - 1 - i < Math.ceil(stride * 0.55)) {
      continue;
    }
    const s = slots[i];
    if (s === undefined) continue;
    const cx = padL + (i + 0.5) * slotW;
    const lbl = svgEl(doc, "text", {
      x: cx.toFixed(1),
      y: H - 8,
      "text-anchor": "middle",
      class: "stats-axis-lbl",
    });
    lbl.textContent = s.label;
    svg.append(lbl);
  }

  return svg;
}

/**
 * Builds the dual-track Delivery vs Turn-Wait pure-SVG chart (Chart B):
 * - Upper track (`While free`, Cerulean) with dotted `gather_ms` floor line.
 * - Lower track (`Waited for a turn`, Slate dashed) on its own independent Y-scale so large
 *   intentional turn waits never crush `while free` delivery speed, and visually kept strictly apart.
 * - Cleanly breaks lines across `null` / unknown gaps (hatched downtime columns).
 * @param {Document} doc
 * @param {NormalizedStatsBucket[]} buckets
 * @param {number} stepMs
 * @param {number} gatherMs
 * @param {"1h" | "24h" | "7d"} windowId
 */
function createLatencyChartSvg(doc, buckets, stepMs, gatherMs, windowId) {
  const W = 560;
  const H = 166;
  const padL = 44;
  const padR = 12;
  const plotW = W - padL - padR;

  const freeTop = 18;
  const freeH = 50;
  const freeBot = freeTop + freeH;

  const divY = 78;

  const turnTop = 90;
  const turnH = 50;
  const turnBot = turnTop + turnH;

  const hasFreeData = buckets.some((b) => !isUnknownStatsBucket(b) && b.free.half !== null);
  const maxFreeMs = Math.max(
    1_000,
    gatherMs * 1.35,
    ...buckets.map((b) => b.free.most ?? b.free.half ?? 0),
  );
  const turnVals = buckets.map((b) => b.turn.most ?? b.turn.half ?? 0);
  const hasTurnData = buckets.some((b) => !isUnknownStatsBucket(b) && b.turn.half !== null);
  const maxTurnMs = Math.max(1_000, ...turnVals);

  const svg = /** @type {SVGSVGElement} */ (
    svgEl(doc, "svg", {
      viewBox: `0 0 ${W} ${H}`,
      role: "img",
      "aria-label": say("stats.ariaLatencyChart"),
      class: "stats-chart-svg stats-latency-svg",
    })
  );
  const hatchId = "stats-hatch-lat";
  appendOffHatchDefs(doc, svg, hatchId);

  const n = Math.max(1, buckets.length);
  const slotW = plotW / n;
  const xCenter = (/** @type {number} */ i) => padL + (i + 0.5) * slotW;

  // Shared unknown/off hatch columns across both tracks + local midnight guides on 7d
  let prevDay = "";
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (b === undefined) continue;
    const dk = localDateKey(b.atMs);
    if (windowId === "7d" && prevDay !== "" && dk !== prevDay) {
      const gx = Number((padL + i * slotW).toFixed(1));
      svg.append(
        svgEl(doc, "line", {
          x1: gx,
          y1: freeTop,
          x2: gx,
          y2: turnBot,
          class: "stats-day-guide",
        }),
      );
    }
    prevDay = dk;

    if (isUnknownStatsBucket(b)) {
      const rx = Number((padL + i * slotW).toFixed(1));
      const rw = Math.max(2, Number(slotW.toFixed(1)));
      const g = svgEl(doc, "g", { class: "stats-lat-unknown-col", "data-bucket-kind": "unknown" });
      const tip = doc.createElementNS(SVG_NS, "title");
      tip.textContent = say("stats.tipLatencyUnknown", { time: formatLocalClock(b.atMs) });
      g.append(
        svgEl(doc, "rect", {
          x: rx,
          y: freeTop,
          width: rw,
          height: freeH,
          fill: `url(#${hatchId})`,
          class: "stats-bar-unknown",
        }),
        svgEl(doc, "rect", {
          x: rx,
          y: turnTop,
          width: rw,
          height: turnH,
          fill: `url(#${hatchId})`,
          class: "stats-bar-unknown",
        }),
        tip,
      );
      svg.append(g);
    }
  }

  // Track axes & titles
  const drawTrackChrome = (
    /** @type {number} */ top,
    /** @type {number} */ bot,
    /** @type {string} */ title,
    /** @type {string} */ cls,
    /** @type {number} */ maxMs,
  ) => {
    svg.append(
      svgEl(doc, "line", { x1: padL, y1: top, x2: W - padR, y2: top, class: "stats-grid-line" }),
      svgEl(doc, "line", { x1: padL, y1: bot, x2: W - padR, y2: bot, class: "stats-axis-line" }),
    );
    const maxLbl = svgEl(doc, "text", {
      x: padL - 6,
      y: top + 4,
      "text-anchor": "end",
      class: "stats-axis-lbl",
    });
    maxLbl.textContent = formatStatsTook(maxMs);
    const zeroLbl = svgEl(doc, "text", {
      x: padL - 6,
      y: bot + 3,
      "text-anchor": "end",
      class: "stats-axis-lbl",
    });
    zeroLbl.textContent = "0";
    const tLbl = svgEl(doc, "text", {
      x: padL + 4,
      y: top - 4,
      class: `stats-track-title ${cls}`,
    });
    tLbl.textContent = title;
    svg.append(maxLbl, zeroLbl, tLbl);
  };

  drawTrackChrome(freeTop, freeBot, say("stats.trackWhileFree"), "is-free", maxFreeMs);
  svg.append(
    svgEl(doc, "line", {
      x1: padL,
      y1: divY,
      x2: W - padR,
      y2: divY,
      class: "stats-track-sep",
    }),
  );
  drawTrackChrome(turnTop, turnBot, say("stats.trackWaitedTurn"), "is-turn", maxTurnMs);

  // `gather_ms` reference line inside While Free track (label pinned to top-right header so it never collides with points)
  if (gatherMs > 0 && gatherMs <= maxFreeMs) {
    const gy = Number((freeBot - (gatherMs / maxFreeMs) * freeH).toFixed(1));
    svg.append(
      svgEl(doc, "line", {
        x1: padL,
        y1: gy,
        x2: W - padR,
        y2: gy,
        class: "stats-gather-line",
      }),
    );
    const gLbl = svgEl(doc, "text", {
      x: W - padR - 2,
      y: freeTop - 4,
      "text-anchor": "end",
      class: "stats-gather-lbl",
    });
    gLbl.textContent = say("stats.gatherFloor", { duration: formatStatsTook(gatherMs) });
    svg.append(gLbl);
  }

  /**
   * Renders a timing series (`free` or `turn`) cleanly breaking polylines across `null` gaps.
   * @param {"free" | "turn"} kind
   * @param {number} top
   * @param {number} h
   * @param {number} bot
   * @param {number} maxMs
   */
  const renderSeries = (kind, top, h, bot, maxMs) => {
    /** @type {string[][]} */
    const runs = [];
    /** @type {string[]} */
    let currentRun = [];
    const showDots = buckets.length <= 36;

    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      if (b === undefined) continue;
      const tm = kind === "free" ? b.free : b.turn;
      const isGap = isUnknownStatsBucket(b) || tm.half === null;
      if (isGap || tm.half === null) {
        if (currentRun.length > 0) {
          runs.push(currentRun);
          currentRun = [];
        }
        continue;
      }
      const x = xCenter(i);
      const y = Math.max(top + 2, Math.min(bot - 1, bot - (tm.half / maxMs) * h));
      currentRun.push(`${x.toFixed(1)},${y.toFixed(1)}`);

      if (tm.most !== null) {
        const yMost = Math.max(top + 1, Math.min(bot - 1, bot - (tm.most / maxMs) * h));
        svg.append(
          svgEl(doc, "line", {
            x1: x.toFixed(1),
            y1: y.toFixed(1),
            x2: x.toFixed(1),
            y2: yMost.toFixed(1),
            class: `stats-lat-whisker is-${kind}`,
          }),
        );
      }
      if (kind === "turn") {
        svg.append(
          svgEl(doc, "line", {
            x1: x.toFixed(1),
            y1: bot,
            x2: x.toFixed(1),
            y2: y.toFixed(1),
            class: "stats-lat-stem is-turn",
          }),
        );
      }

      if (showDots) {
        const pt = svgEl(doc, "circle", {
          cx: x.toFixed(1),
          cy: y.toFixed(1),
          r: 2.4,
          class: `stats-lat-pt is-${kind}`,
        });
        const tip = doc.createElementNS(SVG_NS, "title");
        const mostTxt =
          tm.most !== null ? say("stats.tipLatencyMost", { most: formatStatsTook(tm.most) }) : "";
        tip.textContent = say(kind === "free" ? "stats.tipLatencyFree" : "stats.tipLatencyTurn", {
          time: formatLocalClock(b.atMs),
          half: formatStatsTook(tm.half),
          most: mostTxt,
          count: tm.n,
        });
        pt.append(tip);
        svg.append(pt);
      }
    }
    if (currentRun.length > 0) runs.push(currentRun);

    for (const run of runs) {
      if (run.length >= 2) {
        svg.append(
          svgEl(doc, "polyline", {
            points: run.join(" "),
            class: `stats-lat-line is-${kind}`,
          }),
        );
      } else if (run.length === 1 && !showDots) {
        const [cx, cy] = (run[0] ?? "0,0").split(",");
        svg.append(
          svgEl(doc, "circle", {
            cx: cx ?? "0",
            cy: cy ?? "0",
            r: 2,
            class: `stats-lat-pt is-${kind}`,
          }),
        );
      }
    }
  };

  if (hasFreeData) {
    renderSeries("free", freeTop, freeH, freeBot, maxFreeMs);
  } else {
    const emptyFree = svgEl(doc, "text", {
      x: padL + plotW / 2,
      y: freeTop + freeH / 2 + 3,
      "text-anchor": "middle",
      class: "stats-track-empty",
    });
    emptyFree.textContent = say("stats.noFreeDeliveries");
    svg.append(emptyFree);
  }
  if (hasTurnData) {
    renderSeries("turn", turnTop, turnH, turnBot, maxTurnMs);
  } else {
    const emptyTurn = svgEl(doc, "text", {
      x: padL + plotW / 2,
      y: turnTop + turnH / 2 + 3,
      "text-anchor": "middle",
      class: "stats-track-empty",
    });
    emptyTurn.textContent = say("stats.noTurnWaitsWindow");
    svg.append(emptyTurn);
  }

  // X-axis labels (local days for 7d, local clocks for 1h/24h)
  if (windowId === "7d") {
    /** @type {Set<string>} */
    const labeledDays = new Set();
    let lastLabelX = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      if (b === undefined) continue;
      const dk = localDateKey(b.atMs);
      if (labeledDays.has(dk)) continue;
      labeledDays.add(dk);
      const lx = Math.min(W - padR - 14, Math.max(padL + 14, xCenter(i)));
      if (lx - lastLabelX < 42) continue;
      lastLabelX = lx;
      const lbl = svgEl(doc, "text", {
        x: lx.toFixed(1),
        y: H - 6,
        "text-anchor": "middle",
        class: "stats-axis-lbl",
      });
      lbl.textContent = formatLocalDayLabel(b.atMs);
      svg.append(lbl);
    }
  } else {
    const maxTicks = Math.min(6, buckets.length);
    const stride = Math.max(1, Math.ceil(buckets.length / Math.max(1, maxTicks)));
    for (let i = 0; i < buckets.length; i++) {
      if (i !== 0 && i !== buckets.length - 1 && i % stride !== 0) continue;
      if (i !== buckets.length - 1 && buckets.length - 1 - i < Math.ceil(stride * 0.55)) continue;
      const b = buckets[i];
      if (b === undefined) continue;
      const lbl = svgEl(doc, "text", {
        x: xCenter(i).toFixed(1),
        y: H - 6,
        "text-anchor": "middle",
        class: "stats-axis-lbl",
      });
      lbl.textContent = formatLocalClock(b.atMs);
      svg.append(lbl);
    }
  }

  // Keep parameter referenced for future tooltip range extensions
  void stepMs;
  return svg;
}

/**
 * Builds a compact inline sparkline SVG for one seat's `received_by` & `sent_by` series.
 * Breaks lines cleanly across `null` gaps (never drops to 0) and shades `null` columns with hatch.
 * @param {Document} doc
 * @param {(number | null)[] | null} recvBy
 * @param {(number | null)[] | null} sentBy
 * @param {number} seatIdx
 * @returns {SVGSVGElement | null}
 */
function createSeatSparklineSvg(doc, recvBy, sentBy, seatIdx) {
  const len = Math.max(recvBy?.length ?? 0, sentBy?.length ?? 0);
  if (len < 2) return null;

  const W = 104;
  const H = 22;
  const padY = 2.5;
  const plotH = H - padY * 2;
  const baseY = H - padY;

  let maxVal = 1;
  for (let i = 0; i < len; i++) {
    const rv = recvBy?.[i] ?? null;
    const sv = sentBy?.[i] ?? null;
    if (rv !== null && rv > maxVal) maxVal = rv;
    if (sv !== null && sv > maxVal) maxVal = sv;
  }

  const svg = /** @type {SVGSVGElement} */ (
    svgEl(doc, "svg", {
      viewBox: `0 0 ${W} ${H}`,
      "aria-hidden": "true",
      class: "stats-spark-svg",
    })
  );
  const hatchId = `stats-hatch-spark-${seatIdx}`;
  appendOffHatchDefs(doc, svg, hatchId);

  const stepW = W / len;
  const xAt = (/** @type {number} */ i) => (i + 0.5) * stepW;

  // Baseline
  svg.append(svgEl(doc, "line", { x1: 0, y1: baseY, x2: W, y2: baseY, class: "stats-spark-base" }));

  // Unknown / null gap backdrop columns
  for (let i = 0; i < len; i++) {
    const rv = recvBy ? (recvBy[i] ?? null) : null;
    const sv = sentBy ? (sentBy[i] ?? null) : null;
    if (rv === null && sv === null) {
      svg.append(
        svgEl(doc, "rect", {
          x: (i * stepW).toFixed(1),
          y: 1,
          width: Math.max(1.5, stepW).toFixed(1),
          height: H - 2,
          fill: `url(#${hatchId})`,
          class: "stats-spark-gap",
          "data-spark-gap": "1",
        }),
      );
    }
  }

  /** @param {(number | null)[] | null} series @param {string} cls */
  const drawSeries = (series, cls) => {
    if (series === null) return;
    /** @type {string[][]} */
    const runs = [];
    /** @type {string[]} */
    let run = [];
    for (let i = 0; i < len; i++) {
      const v = series[i] ?? null;
      if (v === null) {
        if (run.length > 0) {
          runs.push(run);
          run = [];
        }
        continue;
      }
      const x = xAt(i);
      const y = baseY - (v / maxVal) * plotH;
      run.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    if (run.length > 0) runs.push(run);
    for (const seg of runs) {
      if (seg.length >= 2) {
        svg.append(
          svgEl(doc, "polyline", {
            points: seg.join(" "),
            class: `stats-spark-line ${cls}`,
          }),
        );
      } else if (seg.length === 1) {
        const [cx, cy] = (seg[0] ?? "0,0").split(",");
        svg.append(
          svgEl(doc, "circle", {
            cx: cx ?? "0",
            cy: cy ?? "0",
            r: 1.4,
            class: `stats-spark-dot ${cls}`,
          }),
        );
      }
    }
  };

  drawSeries(sentBy, "is-sent");
  drawSeries(recvBy, "is-recv");
  return svg;
}

/**
 * Builds the 6-segment horizontal Seat Time Allocation (`spent`) stacked ribbon SVG.
 * @param {Document} doc
 * @param {NormalizedSeatSpent} spent
 * @param {number} idx
 */
function createSeatSpentSvg(doc, spent, idx) {
  const W = 320;
  const H = 12;
  const svg = /** @type {SVGSVGElement} */ (
    svgEl(doc, "svg", {
      viewBox: `0 0 ${W} ${H}`,
      preserveAspectRatio: "none",
      role: "img",
      "aria-label": say("stats.ariaSeatTime"),
      class: "stats-spent-svg",
    })
  );
  const hatchId = `stats-hatch-spent-${idx}`;
  appendOffHatchDefs(doc, svg, hatchId);

  const total =
    spent.turn_ms +
    spent.blocked_ms +
    spent.idle_ms +
    spent.closed_ms +
    spent.off_ms +
    spent.unknown_ms;
  svg.append(
    svgEl(doc, "rect", {
      x: 0,
      y: 1,
      width: W,
      height: H - 2,
      rx: 3,
      class: "stats-spent-track",
    }),
  );
  if (total <= 0) return svg;

  /** @type {readonly { key: string, label: string, ms: number, cls: string, hatch?: boolean }[]} */
  const parts = [
    { key: "turn", label: say("stats.spentInTurn"), ms: spent.turn_ms, cls: "is-turn" },
    {
      key: "blocked",
      label: say("stats.spentWaitingForYou"),
      ms: spent.blocked_ms,
      cls: "is-blocked",
    },
    { key: "idle", label: say("stats.spentIdle"), ms: spent.idle_ms, cls: "is-idle" },
    { key: "closed", label: say("stats.spentClosedFull"), ms: spent.closed_ms, cls: "is-closed" },
    {
      key: "off",
      label: say("stats.spentOffFull"),
      ms: spent.off_ms,
      cls: "is-off",
      hatch: true,
    },
    {
      key: "unknown",
      label: say("stats.spentUnknownFull"),
      ms: spent.unknown_ms,
      cls: "is-unknown",
    },
  ];

  let cursor = 0;
  for (const p of parts) {
    if (p.ms <= 0) continue;
    const rawW = (p.ms / total) * W;
    const segW = Math.min(W - cursor, Math.max(2, rawW));
    const rect = svgEl(doc, "rect", {
      x: cursor.toFixed(1),
      y: 1,
      width: segW.toFixed(1),
      height: H - 2,
      rx: cursor === 0 || cursor + segW >= W - 0.5 ? 2 : 0,
      class: `stats-spent-seg ${p.cls}`,
      "data-spent-kind": p.key,
    });
    if (p.hatch) rect.setAttribute("fill", `url(#${hatchId})`);
    const tip = doc.createElementNS(SVG_NS, "title");
    tip.textContent = `${p.label}: ${formatStatsTook(p.ms)}`;
    rect.append(tip);
    svg.append(rect);
    cursor += segW;
    if (cursor >= W) break;
  }

  return svg;
}

/**
 * Builds an itemized segmented horizontal proportion bar for non-delivered messages.
 * @param {Document} doc
 * @param {NormalizedLogStats["not_delivered"]} nd
 */
function createNotDeliveredBarSvg(doc, nd) {
  const total = nd.rejected + nd.expired + nd.dropped + nd.not_sent + nd.failed;
  const W = 240;
  const H = 8;
  const svg = /** @type {SVGSVGElement} */ (
    svgEl(doc, "svg", {
      viewBox: `0 0 ${W} ${H}`,
      preserveAspectRatio: "none",
      "aria-hidden": "true",
      class: "stats-lost-svg",
    })
  );
  svg.append(
    svgEl(doc, "rect", { x: 0, y: 1, width: W, height: 6, rx: 3, class: "stats-prop-track" }),
  );
  if (total <= 0) return svg;
  const parts = [
    { key: "rejected", ms: nd.rejected, cls: "is-rejected" },
    { key: "failed", ms: nd.failed, cls: "is-failed" },
    { key: "expired", ms: nd.expired, cls: "is-expired" },
    { key: "not_sent", ms: nd.not_sent, cls: "is-not-sent" },
    { key: "dropped", ms: nd.dropped, cls: "is-dropped" },
  ];
  let x = 0;
  for (const p of parts) {
    if (p.ms <= 0) continue;
    const w = Math.min(W - x, Math.max(4, (p.ms / total) * W));
    svg.append(
      svgEl(doc, "rect", {
        x: x.toFixed(1),
        y: 1,
        width: w.toFixed(1),
        height: 6,
        rx: 2,
        class: `stats-lost-seg ${p.cls}`,
      }),
    );
    x += w;
    if (x >= W) break;
  }
  return svg;
}

/**
 * Renders the Ops `Stats` dashboard panel body and scope subtitle from normalized state.
 * @param {Document} doc
 * @param {{ bodyEl: HTMLElement, scopeEl: HTMLElement | null }} els
 * @param {{
 *   windowId: "1h" | "24h" | "7d",
 *   line: string | null,
 *   loading: boolean,
 *   unsupported: boolean,
 *   errorText: string | null,
 *   stats: NormalizedLogStats | null,
 * }} state
 * @param {{ onOpenSeat?: (seat: string, line: string) => void }} [handlers]
 */
export function renderOpsStatsView(doc, els, state, handlers = {}) {
  const t = (
    /** @type {string} */ tag,
    /** @type {unknown} */ text,
    /** @type {{ className?: string, multiline?: boolean } | undefined} */ o = undefined,
  ) => textElement(doc, tag, text, o);

  const win = STATS_WINDOWS.find((w) => w.id === state.windowId) ?? STATS_WINDOWS[1];
  const spanLabel = statsSpanLabel(win?.id ?? "24h");
  const spanMs = win?.ms ?? DAY_MS;

  if (state.unsupported) {
    if (els.scopeEl !== null) els.scopeEl.textContent = say("stats.scopeDefault");
    els.bodyEl.replaceChildren(t("p", say("stats.unsupported"), { className: "hint stats-empty" }));
    return;
  }

  if (state.errorText !== null) {
    if (els.scopeEl !== null) els.scopeEl.textContent = say("stats.scopeDefault");
    els.bodyEl.replaceChildren(t("p", state.errorText, { className: "error stats-empty" }));
    return;
  }

  if (state.stats === null) {
    if (els.scopeEl !== null) els.scopeEl.textContent = say("stats.scopeDefault");
    els.bodyEl.replaceChildren(
      t("p", state.loading ? say("stats.loading") : say("stats.notLoaded"), {
        className: "hint stats-empty",
      }),
    );
    return;
  }

  const stats = state.stats;
  const fromText = formatStatsLocalMoment(stats.from);
  const clamped = isStatsLogClamped(stats, spanMs);
  if (els.scopeEl !== null) {
    els.scopeEl.textContent = visible(
      fromText
        ? say("stats.scopeLineFrom", { line: stats.line, span: spanLabel, from: fromText })
        : say("stats.scopeLine", { line: stats.line, span: spanLabel }),
    );
  }

  /** @type {HTMLElement[]} */
  const children = [];
  if (clamped && fromText !== "") {
    const keptEl = t("p", say("stats.keptBanner", { time: fromText }), {
      className: "stats-kept-banner",
    });
    keptEl.setAttribute("role", "status");
    children.push(keptEl);
  }

  const activeSeats = stats.seats.filter((s) => s.received > 0 || s.sent > 0);
  const seatsWithSpent = stats.seats.filter(
    (s) =>
      s.spent !== null &&
      s.spent !== undefined &&
      s.spent.turn_ms +
        s.spent.blocked_ms +
        s.spent.idle_ms +
        s.spent.closed_ms +
        s.spent.off_ms +
        s.spent.unknown_ms >
        0,
  );
  const hasBuckets = stats.buckets !== null && stats.buckets.length > 0 && stats.step_ms !== null;
  const lostSummary = formatNotDeliveredSummary(stats.not_delivered);

  if (
    activeSeats.length === 0 &&
    stats.pairs.length === 0 &&
    lostSummary === null &&
    !hasBuckets &&
    seatsWithSpent.length === 0
  ) {
    children.push(
      t("p", say("stats.emptyLine", { line: stats.line, span: spanLabel }), {
        className: "hint stats-empty",
      }),
    );
    els.bodyEl.replaceChildren(...children);
    return;
  }

  // --- Layer 1: Top KPI Strip (4 Drafting-Line At-a-Glance Cards) --------------------------------
  const totalRecv = stats.seats.reduce((sum, s) => sum + s.received, 0);
  const totalSent = stats.seats.reduce((sum, s) => sum + s.sent, 0);
  const freeSum = summarizeTimingAcrossSeats(activeSeats, (s) => s.free);
  const turnSum = summarizeTimingAcrossSeats(activeSeats, (s) => s.turn);
  const workSum = summarizeTimingAcrossSeats(activeSeats, (s) => s.answered);

  const kpiGrid = doc.createElement("div");
  kpiGrid.className = "stats-kpi-grid";

  /**
   * @param {{
   *   cls: string,
   *   label: string,
   *   badge?: string | undefined,
   *   badgeCls?: string | undefined,
   *   value: string,
   *   sub: string,
   *   title?: string | undefined,
   * }} cfg
   */
  const mkKpiCard = (cfg) => {
    const card = doc.createElement("div");
    card.className = `stats-kpi-card ${cfg.cls}`;
    if (cfg.title) card.title = cfg.title;
    const head = doc.createElement("div");
    head.className = "stats-kpi-head";
    head.append(t("span", cfg.label, { className: "stats-kpi-lbl" }));
    if (cfg.badge) {
      head.append(t("span", cfg.badge, { className: `stats-kpi-badge ${cfg.badgeCls ?? ""}` }));
    }
    card.append(
      head,
      t("div", cfg.value, { className: "stats-kpi-val mono" }),
      t("div", cfg.sub, { className: "stats-kpi-sub" }),
    );
    return card;
  };

  kpiGrid.append(
    mkKpiCard({
      cls: "is-vol",
      label: say("stats.kpiMessages"),
      badge:
        lostSummary !== null
          ? say("stats.kpiUndelivered", { count: lostSummary.total })
          : undefined,
      badgeCls: "is-warn",
      value: `${totalRecv + totalSent}`,
      sub: say("stats.recvSent", { received: totalRecv, sent: totalSent }),
    }),
    mkKpiCard({
      cls: "is-free",
      label: say("stats.whileFree"),
      value: freeSum.value,
      sub: say("stats.kpiFreeSub", { gather: formatStatsTook(stats.gather_ms) }),
      title: say("stats.kpiFreeTitle"),
    }),
    mkKpiCard({
      cls: "is-turn",
      label: say("stats.waitedForTurn"),
      value: turnSum.value,
      sub:
        turnSum.count > 0
          ? say("stats.kpiTurnSub", { count: turnSum.count })
          : say("stats.kpiNoTurnWaits"),
      title: say("stats.kpiTurnTitle"),
    }),
    mkKpiCard({
      cls: "is-work",
      label: say("stats.answeredIn"),
      badge: stats.answered_partial ? say("stats.partial") : undefined,
      badgeCls: "is-partial",
      value: workSum.value,
      sub: stats.answered_partial
        ? say("stats.kpiAnsweredPartialSub")
        : workSum.count > 0
          ? say("stats.kpiAnsweredTimedSub", { count: workSum.count })
          : say("stats.kpiAnsweredTooFew"),
      title: stats.answered_partial
        ? say("stats.kpiAnsweredPartialTitle")
        : say("stats.kpiAnsweredTitle"),
    }),
  );
  children.push(kpiGrid);

  // --- Layer 2: Primary Charts Grid (v2 buckets) -------------------------------------------------
  if (hasBuckets && stats.buckets !== null && stats.step_ms !== null) {
    const chartsGrid = doc.createElement("div");
    chartsGrid.className = "stats-charts-grid";

    // Chart A: Activity Over Time
    const volCard = doc.createElement("section");
    volCard.className = "stats-chart-card is-volume";
    const volHead = doc.createElement("div");
    volHead.className = "stats-chart-head";
    const volTitleWrap = doc.createElement("div");
    volTitleWrap.className = "stats-chart-title-wrap";
    const volStepNote =
      state.windowId === "7d" && stats.step_ms >= HOUR_MS && stats.buckets.length > 26
        ? say("stats.dailyTotalsSub")
        : say("stats.stepsSub", { step: formatStatsTook(stats.step_ms) });
    volTitleWrap.append(
      t("h3", say("stats.activityTitle"), { className: "stats-sub-title" }),
      t("span", volStepNote, { className: "stats-chart-sub mono" }),
    );
    const volLeg = doc.createElement("div");
    volLeg.className = "stats-legend";
    const mkLeg = (/** @type {string} */ cls, /** @type {string} */ label) => {
      const item = doc.createElement("span");
      item.className = "stats-leg-item";
      const sw = doc.createElement("i");
      sw.className = `stats-leg-sw ${cls}`;
      item.append(sw, t("span", label));
      return item;
    };
    volLeg.append(
      mkLeg("is-recv", say("stats.legReceived")),
      mkLeg("is-sent", say("stats.legSent")),
      mkLeg("is-lost", say("stats.notDelivered")),
      mkLeg("is-zero", say("stats.legZero")),
      mkLeg("is-unknown", say("stats.legUnknownOff")),
    );
    volHead.append(volTitleWrap, volLeg);
    volCard.append(
      volHead,
      createActivityChartSvg(doc, stats.buckets, stats.step_ms, state.windowId),
    );
    const anyNullOff = stats.buckets.some((b) => b.off_ms === null);
    if (anyNullOff) {
      const allNullOff = stats.buckets.every((b) => b.off_ms === null);
      const awayNote = t(
        "p",
        allNullOff ? say("stats.awayUntrackedAll") : say("stats.awayUntrackedPartial"),
        { className: "hint stats-chart-note" },
      );
      awayNote.setAttribute("data-stats-away-untracked", allNullOff ? "all" : "partial");
      volCard.append(awayNote);
    }
    chartsGrid.append(volCard);

    // Chart B: Delivery vs Turn-Wait Dual-Track Latency
    const latCard = doc.createElement("section");
    latCard.className = "stats-chart-card is-latency";
    const latHead = doc.createElement("div");
    latHead.className = "stats-chart-head";
    const latTitleWrap = doc.createElement("div");
    latTitleWrap.className = "stats-chart-title-wrap";
    latTitleWrap.append(
      t("h3", say("stats.latencyTitle"), { className: "stats-sub-title" }),
      t("span", say("stats.latencySub"), { className: "stats-chart-sub" }),
    );
    const latLeg = doc.createElement("div");
    latLeg.className = "stats-legend";
    latLeg.append(
      mkLeg("is-free-line", say("stats.whileFree")),
      mkLeg("is-turn-line", say("stats.waitedForTurn")),
      mkLeg("is-unknown", say("stats.legUnknownOff")),
    );
    latHead.append(latTitleWrap, latLeg);
    latCard.append(
      latHead,
      createLatencyChartSvg(doc, stats.buckets, stats.step_ms, stats.gather_ms, state.windowId),
    );
    chartsGrid.append(latCard);

    children.push(chartsGrid);
  }

  // --- Layer 3A: Seat Time Allocation (`spent` stacked ribbons, v2) ------------------------------
  if (seatsWithSpent.length > 0) {
    const allSpentUnknown = seatsWithSpent.every(
      (s) =>
        s.spent !== null &&
        s.spent !== undefined &&
        s.spent.turn_ms === 0 &&
        s.spent.blocked_ms === 0 &&
        s.spent.idle_ms === 0 &&
        s.spent.closed_ms === 0 &&
        s.spent.off_ms === 0 &&
        s.spent.unknown_ms > 0,
    );
    const anySeatHasUnknown = seatsWithSpent.some((s) => (s.spent?.unknown_ms ?? 0) > 0);
    const spentCard = doc.createElement("section");
    spentCard.className = allSpentUnknown ? "stats-spent-card is-all-unknown" : "stats-spent-card";
    spentCard.setAttribute("data-spent-state", allSpentUnknown ? "all-unknown" : "tracked");
    const spentHead = doc.createElement("div");
    spentHead.className = "stats-chart-head";
    const spentTitleWrap = doc.createElement("div");
    spentTitleWrap.className = "stats-chart-title-wrap";
    spentTitleWrap.append(
      t("h3", say("stats.spentHeading"), { className: "stats-sub-title" }),
      t(
        "span",
        allSpentUnknown ? say("stats.spentSubNotRecorded") : say("stats.spentSubOpenOnly"),
        {
          className: "stats-chart-sub",
        },
      ),
    );

    if (allSpentUnknown) {
      spentHead.append(spentTitleWrap);
      const banner = doc.createElement("div");
      banner.className = "stats-spent-unknown-banner";
      const sw = doc.createElement("i");
      sw.className = "stats-leg-sw is-spent-unknown";
      sw.setAttribute("aria-hidden", "true");
      const copyWrap = doc.createElement("div");
      copyWrap.className = "stats-spent-unknown-copy";
      copyWrap.append(
        t("p", say("stats.spentAllUnknownLead", { count: seatsWithSpent.length }), {
          className: "stats-spent-unknown-lead",
        }),
        t("p", say("stats.spentRestartNote"), { className: "hint stats-spent-note" }),
      );
      banner.append(sw, copyWrap);
      spentCard.append(spentHead, banner);
      children.push(spentCard);
    } else {
      const spentLeg = doc.createElement("div");
      spentLeg.className = "stats-legend";
      const mkSpentLeg = (/** @type {string} */ cls, /** @type {string} */ label) => {
        const item = doc.createElement("span");
        item.className = "stats-leg-item";
        const sw = doc.createElement("i");
        sw.className = `stats-leg-sw ${cls}`;
        item.append(sw, t("span", label));
        return item;
      };
      spentLeg.append(
        mkSpentLeg("is-spent-turn", say("stats.spentInTurn")),
        mkSpentLeg("is-spent-blocked", say("stats.spentWaitingForYou")),
        mkSpentLeg("is-spent-idle", say("stats.spentIdle")),
        mkSpentLeg("is-spent-closed", say("stats.spentClosed")),
        mkSpentLeg("is-unknown", say("stats.spentOffSleep")),
        mkSpentLeg("is-spent-unknown", say("stats.spentUnknown")),
      );
      spentHead.append(spentTitleWrap, spentLeg);

      const spentList = doc.createElement("div");
      spentList.className = "stats-spent-list";
      seatsWithSpent.forEach((s, idx) => {
        if (s.spent === null || s.spent === undefined) return;
        const busy = computeSeatBusyShare(s.spent);
        const row = doc.createElement("div");
        row.className = "stats-spent-row";
        row.setAttribute("data-stats-spent-seat", s.seat);

        const seatHost = doc.createElement("div");
        seatHost.className = "stats-spent-seat";
        if (handlers.onOpenSeat !== undefined) {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "tr-seat-tag stats-seat-btn";
          btn.textContent = `@${visible(s.seat)}`;
          btn.addEventListener("click", () => handlers.onOpenSeat?.(s.seat, stats.line));
          seatHost.append(btn);
        } else {
          seatHost.append(t("span", `@${s.seat}`, { className: "mono" }));
        }

        const bar = createSeatSpentSvg(doc, s.spent, idx);

        const busyEl = t(
          "span",
          busy.pct !== null ? say("stats.spentBusyLabel", { pct: busy.label }) : "—",
          {
            className: `stats-spent-busy mono${busy.pct === null ? " is-empty" : ""}`,
          },
        );
        busyEl.setAttribute("data-busy-share", busy.pct === null ? "" : String(busy.pct));
        if (busy.pct !== null) {
          busyEl.title = say("stats.spentBusyTitle", {
            pct: busy.label,
            open: formatStatsTook(busy.openMs),
            turn: formatStatsTook(s.spent.turn_ms),
            blocked: formatStatsTook(s.spent.blocked_ms),
            idle: formatStatsTook(s.spent.idle_ms),
          });
        } else if (s.spent.closed_ms === 0 && s.spent.off_ms === 0 && s.spent.unknown_ms > 0) {
          busyEl.title = say("stats.spentUnknownTitle", {
            unknown: formatStatsTook(s.spent.unknown_ms),
          });
        } else if (s.spent.unknown_ms > 0) {
          busyEl.title = say("stats.spentNoOpenWithUnknownTitle", {
            closed: formatStatsTook(s.spent.closed_ms),
            off: formatStatsTook(s.spent.off_ms),
            unknown: formatStatsTook(s.spent.unknown_ms),
          });
        } else {
          busyEl.title = say("stats.spentNotOpenTitle", {
            closed: formatStatsTook(s.spent.closed_ms),
            off: formatStatsTook(s.spent.off_ms),
          });
        }

        row.append(seatHost, bar, busyEl);
        spentList.append(row);
      });

      const spentNoteText = anySeatHasUnknown
        ? say("stats.spentFootnoteWithUnknown")
        : say("stats.spentFootnote");
      const spentNote = t("p", spentNoteText, { className: "hint stats-spent-note" });
      spentCard.append(spentHead, spentList, spentNote);
      children.push(spentCard);
    }
  }

  // --- Layer 3B: Per-Seat Activity Sparklines & Timing Distributions -----------------------------
  if (activeSeats.length > 0) {
    const maxVolume = Math.max(1, ...activeSeats.map((s) => s.received + s.sent));
    const maxFreeMs = Math.max(
      1_000,
      stats.gather_ms,
      ...activeSeats.map((s) => s.free.most ?? s.free.half ?? 0),
    );
    const maxTurnMs = Math.max(1_000, ...activeSeats.map((s) => s.turn.most ?? s.turn.half ?? 0));
    const maxWorkMs = Math.max(
      1_000,
      ...activeSeats.map((s) => s.answered.most ?? s.answered.half ?? 0),
    );

    const wrap = doc.createElement("div");
    wrap.className = "stats-table-wrap";
    const table = doc.createElement("table");
    table.className = "stats-table";

    const thead = doc.createElement("thead");
    const hr1 = doc.createElement("tr");
    const thSeat = t("th", say("stats.thSeat"), { className: "stats-th-seat" });
    thSeat.setAttribute("rowspan", "2");
    const thVol = t("th", say("stats.kpiMessages"), { className: "stats-th-vol" });
    thVol.setAttribute("colspan", "2");
    const thFree = t("th", say("stats.whileFree"), { className: "stats-th-group is-free-col" });
    thFree.setAttribute("colspan", "2");
    thFree.title = say("stats.kpiFreeTitle");
    const thTurn = t("th", say("stats.waitedForTurn"), { className: "stats-th-group is-turn-col" });
    thTurn.setAttribute("colspan", "2");
    thTurn.title = say("stats.kpiTurnTitle");
    const thWork = doc.createElement("th");
    thWork.className = "stats-th-group is-work-col";
    thWork.setAttribute("colspan", "2");
    thWork.title = stats.answered_partial
      ? say("stats.thWorkPartialTitle")
      : say("stats.kpiAnsweredTitle");
    thWork.append(t("span", say("stats.answeredIn")));
    if (stats.answered_partial) {
      thWork.append(t("span", say("stats.partial"), { className: "stats-partial-pill" }));
    }
    hr1.append(thSeat, thVol, thFree, thTurn, thWork);

    const hr2 = doc.createElement("tr");
    hr2.className = "stats-subhead-row";
    hr2.append(
      t("th", say("stats.thReceived"), { className: "stats-th-num" }),
      t("th", say("stats.thSent"), { className: "stats-th-num" }),
      t("th", say("stats.thHalfWithin"), { className: "stats-th-num is-free-col" }),
      t("th", say("stats.thNineInTen"), { className: "stats-th-num is-free-col" }),
      t("th", say("stats.thHalfWithin"), { className: "stats-th-num is-turn-col" }),
      t("th", say("stats.thNineInTen"), { className: "stats-th-num is-turn-col" }),
      t("th", say("stats.thHalfWithin"), { className: "stats-th-num is-work-col" }),
      t("th", say("stats.thNineInTen"), { className: "stats-th-num is-work-col" }),
    );
    thead.append(hr1, hr2);

    /**
     * @param {StatsTimes} times
     * @param {number} maxMs
     * @param {"free" | "turn" | "work"} tone
     * @param {string} colCls
     * @returns {[HTMLElement, HTMLElement, boolean]}
     */
    const buildTimingCells = (times, maxMs, tone, colCls) => {
      const halfStr = formatStatsTook(times.half);
      const mostStr = formatStatsTook(times.most);
      const tdHalf = doc.createElement("td");
      tdHalf.className = `stats-td-num mono ${colCls}`;
      tdHalf.setAttribute("data-stat-kind", `${tone}-half`);
      const halfWrap = doc.createElement("div");
      halfWrap.className = "stats-cell-stack";
      halfWrap.append(t("span", halfStr, { className: "stats-fig" }));
      const barSvg = createRangeBarSvg(doc, times, maxMs, tone);
      if (barSvg !== null) halfWrap.append(barSvg);
      tdHalf.append(halfWrap);

      const tdMost = t("td", mostStr, { className: `stats-td-num mono ${colCls}` });
      tdMost.setAttribute("data-stat-kind", `${tone}-most`);
      return [tdHalf, tdMost, halfStr === "-" || mostStr === "-"];
    };

    let anyDash = false;
    const tbody = doc.createElement("tbody");
    activeSeats.forEach((s, seatIdx) => {
      const tr = doc.createElement("tr");
      tr.className = "stats-seat-row";
      tr.setAttribute("data-stats-seat", s.seat);

      const tdSeat = doc.createElement("td");
      tdSeat.className = "stats-td-seat";
      const seatCell = doc.createElement("div");
      seatCell.className = "stats-seat-stack";
      if (handlers.onOpenSeat !== undefined) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "tr-seat-tag stats-seat-btn";
        btn.textContent = `@${visible(s.seat)}`;
        btn.addEventListener("click", () => handlers.onOpenSeat?.(s.seat, stats.line));
        seatCell.append(btn);
      } else {
        seatCell.append(t("span", `@${s.seat}`, { className: "mono" }));
      }
      const spark = createSeatSparklineSvg(doc, s.received_by ?? null, s.sent_by ?? null, seatIdx);
      if (spark !== null) {
        seatCell.append(spark);
      } else {
        seatCell.append(createProportionSvg(doc, s.received + s.sent, maxVolume, "stats-vol-svg"));
      }
      tdSeat.append(seatCell);

      const tdRecv = t("td", String(s.received), { className: "stats-td-num mono" });
      const tdSent = t("td", String(s.sent), { className: "stats-td-num mono" });
      const [tdFreeHalf, tdFreeMost, d1] = buildTimingCells(
        s.free,
        maxFreeMs,
        "free",
        "is-free-col",
      );
      const [tdTurnHalf, tdTurnMost, d2] = buildTimingCells(
        s.turn,
        maxTurnMs,
        "turn",
        "is-turn-col",
      );
      const [tdWorkHalf, tdWorkMost, d3] = buildTimingCells(
        s.answered,
        maxWorkMs,
        "work",
        "is-work-col",
      );
      if (d1 || d2 || d3) anyDash = true;

      tr.append(
        tdSeat,
        tdRecv,
        tdSent,
        tdFreeHalf,
        tdFreeMost,
        tdTurnHalf,
        tdTurnMost,
        tdWorkHalf,
        tdWorkMost,
      );
      tbody.append(tr);
    });

    table.append(thead, tbody);
    wrap.append(table);
    children.push(wrap);

    const notes = doc.createElement("div");
    notes.className = "stats-notes";
    notes.append(
      t("p", say("stats.noteSpeed", { gather: formatStatsTook(stats.gather_ms) }), {
        className: "stats-note-speed",
      }),
    );
    if (stats.answered_partial) {
      notes.append(
        t("p", say("stats.noteAnsweredPartial"), {
          className: "stats-note-partial",
        }),
      );
    }
    if (anyDash) {
      notes.append(t("p", say("stats.noteFew"), { className: "hint stats-note-few" }));
    }
    for (const s of activeSeats) {
      const untimed = formatSeatUntimedNote(s);
      if (untimed !== null) {
        notes.append(t("p", untimed, { className: "hint stats-note-untimed" }));
      }
    }
    children.push(notes);
  } else if (!hasBuckets && seatsWithSpent.length === 0) {
    children.push(
      t("p", say("stats.emptyWindow"), {
        className: "hint stats-empty",
      }),
    );
  }

  // --- Layer 4: Communication Flows & Not Delivered Breakdown ------------------------------------
  if (stats.pairs.length > 0 || lostSummary !== null) {
    const bottom = doc.createElement("div");
    bottom.className = "stats-bottom-grid";

    if (stats.pairs.length > 0) {
      const pairsBox = doc.createElement("div");
      pairsBox.className = "stats-pairs-box";
      const head = doc.createElement("div");
      head.className = "stats-sub-head";
      head.append(t("h3", say("stats.whoWroteToWhom"), { className: "stats-sub-title" }));
      if (stats.pairs_more > 0) {
        head.append(
          t("span", say("stats.pairsMore", { count: stats.pairs_more }), {
            className: "badge-muted mono",
          }),
        );
      }
      pairsBox.append(head);

      const maxPairN = Math.max(1, ...stats.pairs.map((p) => p.n));
      const list = doc.createElement("ul");
      list.className = "stats-pairs-list";
      for (const p of stats.pairs) {
        const li = doc.createElement("li");
        li.className = "stats-pair-row";
        if (p.from.kind === "others" || p.to.kind === "others") {
          li.setAttribute("data-has-others", "1");
        }
        const label = t("span", `${formatStatsParty(p.from)} → ${formatStatsParty(p.to)}`, {
          className: "stats-pair-label",
        });
        const bar = createProportionSvg(doc, p.n, maxPairN, "stats-pair-svg");
        const count = t("span", String(p.n), { className: "stats-pair-count mono" });
        li.append(label, bar, count);
        list.append(li);
      }
      pairsBox.append(list);
      bottom.append(pairsBox);
    }

    if (lostSummary !== null) {
      const lostBox = doc.createElement("div");
      lostBox.className = "stats-lost-box";
      lostBox.append(
        t("h3", say("stats.notDelivered"), { className: "stats-sub-title" }),
        createNotDeliveredBarSvg(doc, stats.not_delivered),
        t("p", lostSummary.text, { className: "stats-lost-text" }),
      );
      bottom.append(lostBox);
    }

    children.push(bottom);
  }

  els.bodyEl.replaceChildren(...children);
}

/**
 * Controller for the Ops `Stats` panel (`#stats-panel` inside `#view-dev`, #897).
 * Fetches `log.stats` only while the Ops view is open (or when explicitly refreshed / focused).
 * Sends `step_ms` for v2 charts and transparently degrades to `{ from }` if a strict older daemon
 * rejects `step_ms` with `bad_request`.
 * @param {{
 *   doc?: Document,
 *   page: { line: string | null, view?: string, connected?: boolean },
 *   el: (id: string) => HTMLElement | null,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   onOpenSeat?: (seat: string, line: string) => void,
 *   now?: () => number,
 * }} deps
 */
export function createOpsStatsController(deps) {
  const doc = deps.doc ?? document;
  const now = deps.now ?? Date.now;
  /** @type {"1h" | "24h" | "7d"} */
  let windowId = "24h";
  let reqSeq = 0;
  let loading = false;
  let unsupported = false;
  let stepMsRejected = false;
  /** @type {string | null} */
  let errorText = null;
  /** @type {NormalizedLogStats | null} */
  let currentStats = null;
  /** @type {string | null} */
  let loadedLine = null;
  /** @type {"1h" | "24h" | "7d" | null} */
  let loadedWindow = null;
  let loadedAt = 0;
  let dirtyWhileHidden = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let soonTimer = null;

  function cancelSoonTimer() {
    if (soonTimer !== null) {
      clearTimeout(soonTimer);
      soonTimer = null;
    }
  }

  function syncWindowButtons() {
    const host = deps.el("stats-windows");
    if (host === null || typeof host.querySelectorAll !== "function") return;
    for (const btn of host.querySelectorAll("button[data-stats-win]")) {
      const winKey = btn.getAttribute("data-stats-win");
      const active = winKey === windowId;
      btn.classList.toggle("is-on", active);
      btn.setAttribute("aria-selected", String(active));
      if (winKey === "1h") btn.textContent = say("stats.win1h");
      else if (winKey === "24h") btn.textContent = say("stats.win24h");
      else if (winKey === "7d") btn.textContent = say("stats.win7d");
    }
  }

  function paint() {
    const bodyEl = deps.el("stats-body");
    if (bodyEl === null) return;
    syncWindowButtons();
    const paintedWindow = currentStats !== null && loadedWindow !== null ? loadedWindow : windowId;
    renderOpsStatsView(
      doc,
      { bodyEl, scopeEl: deps.el("stats-scope") },
      {
        windowId: paintedWindow,
        line: deps.page.line,
        loading,
        unsupported,
        errorText,
        stats: currentStats,
      },
      deps.onOpenSeat !== undefined ? { onOpenSeat: deps.onOpenSeat } : {},
    );
  }

  /** @param {{ force?: boolean }} [opts] */
  async function refresh(opts = {}) {
    const line = deps.page.line;
    if (line === null || line === "" || deps.page.connected === false) return;
    if (opts.force !== true && deps.page.view !== undefined && deps.page.view !== "dev") {
      return;
    }
    const ageMs = currentStats !== null ? Math.max(0, now() - loadedAt) : Number.POSITIVE_INFINITY;
    if (
      opts.force !== true &&
      !loading &&
      currentStats !== null &&
      loadedLine === line &&
      loadedWindow === windowId &&
      !dirtyWhileHidden &&
      ageMs < STATS_MAX_AGE_MS
    ) {
      paint();
      return;
    }
    cancelSoonTimer();
    const requestedWindow = windowId;
    const win = STATS_WINDOWS.find((w) => w.id === requestedWindow) ?? STATS_WINDOWS[1];
    const spanMs = win?.ms ?? DAY_MS;
    const stepMs = win?.stepMs ?? HOUR_MS;
    const from = new Date(now() - spanMs).toISOString();
    const mySeq = ++reqSeq;
    dirtyWhileHidden = false;
    if (loadedLine !== line || loadedWindow !== requestedWindow) {
      currentStats = null;
      loadedWindow = null;
    }
    loading = true;
    errorText = null;
    paint();

    const askedWithStep = !stepMsRejected;
    let r = await deps.ask("log.stats", askedWithStep ? { from, step_ms: stepMs } : { from }, line);
    if (mySeq !== reqSeq || deps.page.line !== line || windowId !== requestedWindow) return;

    if (!r?.ok && askedWithStep && r?.error?.code === "bad_request") {
      stepMsRejected = true;
      r = await deps.ask("log.stats", { from }, line);
      if (mySeq !== reqSeq || deps.page.line !== line || windowId !== requestedWindow) return;
    }
    loading = false;

    if (!r?.ok) {
      const code = r?.error?.code;
      if (code === "not_listed" || code === "unknown_op") {
        unsupported = true;
        currentStats = null;
        errorText = null;
      } else {
        unsupported = false;
        currentStats = null;
        errorText = `${String(code ?? "error")}${r?.error?.message ? `: ${String(r.error.message)}` : ""}`;
      }
      paint();
      return;
    }

    unsupported = false;
    const parsed = normalizeLogStats(r.result);
    if (parsed === null) {
      currentStats = null;
      errorText = say("stats.unrecognizedResponse");
    } else {
      currentStats = parsed;
      loadedLine = line;
      loadedWindow = requestedWindow;
      loadedAt = now();
      errorText = null;
    }
    paint();
  }

  /** @param {"1h" | "24h" | "7d"} nextWin */
  function setWindow(nextWin) {
    if (!STATS_WINDOWS.some((w) => w.id === nextWin)) return;
    if (windowId === nextWin && currentStats !== null && loadedLine === deps.page.line) return;
    windowId = nextWin;
    currentStats = null;
    loadedWindow = null;
    void refresh({ force: true });
  }

  function focusPanel() {
    void refresh({ force: true });
    const panel = deps.el("stats-panel");
    if (panel !== null && typeof panel.scrollIntoView === "function") {
      panel.scrollIntoView({ block: "start" });
    }
  }

  /** @param {string} line @param {Record<string, unknown>} record */
  function onRecord(line, record) {
    if (unsupported || line !== deps.page.line) return;
    const type = typeof record["type"] === "string" ? record["type"] : "";
    if (!STATS_REFRESH_EVENTS.has(type)) return;
    if (deps.page.view !== "dev") {
      dirtyWhileHidden = true;
      return;
    }
    if (soonTimer !== null) return;
    const pauseMs = STATS_LIVE_PAUSE_MS[windowId] ?? STATS_LIVE_PAUSE_MS["24h"];
    soonTimer = setTimeout(() => {
      soonTimer = null;
      void refresh({ force: true });
    }, pauseMs);
    const maybeHandle = /** @type {{ unref?: () => void } | null} */ (
      /** @type {unknown} */ (soonTimer)
    );
    maybeHandle?.unref?.();
  }

  return {
    refresh,
    setWindow,
    focusPanel,
    onRecord,
    getWindow: () => windowId,
  };
}

/**
 * Compact 24h local-seat summary strip inside Seat Drawer -> Overview (`#drawer-stats-sec`, #897).
 * Hidden for remote/foreign seats, sources, seats with zero 24h activity, or older local processes.
 * @param {{
 *   doc?: Document,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   box: HTMLElement | null,
 *   open: () => {
 *     line: string | null,
 *     seat: string | null,
 *     seatObj: Record<string, unknown> | undefined,
 *     localDevice: string,
 *     me: string,
 *     connected: boolean,
 *   },
 *   onOpenOpsStats: (line: string) => void,
 *   now?: () => number,
 * }} deps
 */
export function createDrawerStatsBlock(deps) {
  const doc = deps.doc ?? document;
  const now = deps.now ?? Date.now;
  let asked = 0;
  let unsupported = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let soonTimer = null;

  function hide() {
    if (deps.box === null) return;
    deps.box.hidden = true;
    deps.box.dataset["said"] = "";
    deps.box.replaceChildren();
  }

  /**
   * @param {string} line
   * @param {ReturnType<typeof formatDrawerSeatStatsSummary> & {}} summary
   */
  function renderSummary(line, summary) {
    if (deps.box === null) return;
    const sig = JSON.stringify([getLanguage(), line, summary]);
    if (deps.box.dataset["said"] === sig && !deps.box.hidden) return;
    deps.box.dataset["said"] = sig;
    deps.box.hidden = false;

    const t = (
      /** @type {string} */ tag,
      /** @type {unknown} */ text,
      /** @type {{ className?: string }} */ o,
    ) => textElement(doc, tag, text, o);

    const row = doc.createElement("div");
    row.className = "drawer-stats-row";

    const copy = doc.createElement("div");
    copy.className = "drawer-stats-copy";
    const spanTag =
      summary.clamped && summary.fromMoment !== ""
        ? say("stats.drawerLast24hFrom", { from: summary.fromMoment })
        : say("stats.drawerLast24h");
    const parts = [
      say("stats.recvSent", { received: summary.received, sent: summary.sent }),
      say("stats.drawerWhileFree", { value: summary.freeText }),
      ...(summary.turnText !== null
        ? [say("stats.drawerWaitedTurn", { value: summary.turnText })]
        : []),
      say("stats.drawerAnsweredIn", { value: summary.answeredText }),
    ];
    const figsEl = t("span", parts.join(" · "), { className: "drawer-stats-figures mono" });
    if (summary.answeredPartial) {
      figsEl.title = say("stats.drawerAnsweredPartialTitle");
    }
    copy.append(t("span", spanTag, { className: "drawer-subhead drawer-stats-window" }), figsEl);

    const jumpBtn = doc.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.id = "drawer-open-stats-btn";
    jumpBtn.className = "btn-subtle sm drawer-stats-jump";
    jumpBtn.textContent = say("stats.drawerOpenOpsStats");
    jumpBtn.addEventListener("click", () => {
      deps.onOpenOpsStats(line);
    });

    row.append(copy, jumpBtn);
    deps.box.replaceChildren(row);
  }

  async function refresh() {
    const mine = ++asked;
    if (deps.box === null || unsupported) {
      hide();
      return;
    }
    const cur = deps.open();
    if (
      !cur.connected ||
      cur.line === null ||
      cur.line === "" ||
      cur.seat === null ||
      cur.seat === "" ||
      cur.seatObj === undefined ||
      !isSeat(cur.seatObj) ||
      !isSeatHere(cur.seatObj, cur.localDevice)
    ) {
      hide();
      return;
    }
    const owner = typeof cur.seatObj?.["user"] === "string" ? cur.seatObj["user"] : "";
    if (owner !== "" && cur.me !== "" && owner !== cur.me) {
      hide();
      return;
    }
    const targetLine = cur.line;
    const targetSeat = cur.seat;
    const from = new Date(now() - DAY_MS).toISOString();
    const r = await deps.ask("log.stats", { from }, targetLine);
    const after = deps.open();
    if (mine !== asked || after.line !== targetLine || after.seat !== targetSeat) return;

    if (!r?.ok) {
      if (r?.error?.code === "not_listed" || r?.error?.code === "unknown_op") {
        unsupported = true;
      }
      hide();
      return;
    }
    const parsed = normalizeLogStats(r.result);
    const summary =
      parsed !== null ? formatDrawerSeatStatsSummary(parsed, targetSeat, DAY_MS) : null;
    if (summary === null) {
      hide();
      return;
    }
    renderSummary(targetLine, summary);
  }

  return {
    refresh,
    changed() {
      hide();
      void refresh();
    },
    /** @param {string} line @param {Record<string, unknown>} record */
    onRecord(line, record) {
      const cur = deps.open();
      const type = typeof record["type"] === "string" ? record["type"] : "";
      if (
        unsupported ||
        cur.seat === null ||
        cur.line !== line ||
        !STATS_REFRESH_EVENTS.has(type)
      ) {
        return;
      }
      if (soonTimer !== null) return;
      soonTimer = setTimeout(() => {
        soonTimer = null;
        void refresh();
      }, DRAWER_STATS_LIVE_PAUSE_MS);
      const maybeHandle = /** @type {{ unref?: () => void } | null} */ (
        /** @type {unknown} */ (soonTimer)
      );
      maybeHandle?.unref?.();
    },
  };
}
