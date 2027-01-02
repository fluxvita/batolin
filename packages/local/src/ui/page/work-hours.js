// Hours without work (Decision 0061, #1151 & #1195):
//   - Driven by `local.status.hours` / `local.follow` (`{ closed, until, why, rev }`) with zero
//     polling: calls `hours.get` only when supported and when `rev` changes.
//   - Silently hides all Hours UI (`#hours-btn`, `#hours-popover`, `#ops-hours-panel`) against
//     0.6.x local processes or servers where `hours.get` is absent / unsupported.
//   - Header quick-override popover (`Close` | `Normal` | `Open` + quick durations) names any
//     per-seat schedules that remain closed after pressing `Open`.
//   - `Ops -> Hours` schedule editor supports computer-level `spans` (multi-day picker, `From`/`To`,
//     overnight indicator, `Clear`), incremental boolean toggles (`own_seats`, optional #1195
//     `sources`, `tell_others`), and per-seat overrides sending strictly `{ line, seat, spans }`.
//   - Pure DOM nodes only; 100% CSP safe.

import { getLanguage } from "./i18n.js";
import { iconEl } from "./icons.js";
import { textElement, visible } from "./text.js";
import { t as say } from "./words-ops.js";

/** @type {readonly ("mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun")[]} */
export const HOURS_DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WEEKDAYS = /** @type {const} */ (["mon", "tue", "wed", "thu", "fri"]);
const WEEKEND = /** @type {const} */ (["sat", "sun"]);
/** @type {Record<HoursDay, "hours.dayMon" | "hours.dayTue" | "hours.dayWed" | "hours.dayThu" | "hours.dayFri" | "hours.daySat" | "hours.daySun">} */
const DAY_KEYS = {
  mon: "hours.dayMon",
  tue: "hours.dayTue",
  wed: "hours.dayWed",
  thu: "hours.dayThu",
  fri: "hours.dayFri",
  sat: "hours.daySat",
  sun: "hours.daySun",
};
const WEEKDAY_KEYS = /** @type {const} */ ([
  "hours.daySun",
  "hours.dayMon",
  "hours.dayTue",
  "hours.dayWed",
  "hours.dayThu",
  "hours.dayFri",
  "hours.daySat",
]);
/** @param {HoursDay} day */
function dayLabel(day) {
  return say(DAY_KEYS[day]);
}
/** @param {number} idx */
function shortWeekdayLabel(idx) {
  const key = WEEKDAY_KEYS[idx];
  return key !== undefined ? say(key) : "";
}
const HHMM_RE = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const NAME_RE = /^[a-z0-9_-]{1,64}$/;
export const MAX_HOURS_SPANS = 32;

/**
 * @typedef {"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"} HoursDay
 * @typedef {{ days: HoursDay[], from: string, to: string }} HoursSpan
 * @typedef {{
 *   closed: boolean,
 *   until: string | null,
 *   why: "spans" | "now" | null,
 *   rev: number,
 * }} LocalHoursSummary
 * @typedef {{
 *   line: string,
 *   seat: string,
 *   closed: boolean,
 *   until: string | null,
 *   spans: HoursSpan[],
 * }} HoursSeatEntry
 * @typedef {{
 *   line: string,
 *   seat: string,
 *   count: number,
 * }} HoursWaitingLong
 * @typedef {{
 *   closed: boolean,
 *   until: string | null,
 *   why: "spans" | "now" | null,
 *   own_seats: boolean,
 *   sources: boolean | null,
 *   tell_others: boolean,
 *   spans: HoursSpan[],
 *   seats: HoursSeatEntry[],
 *   waiting: number,
 *   waiting_long: HoursWaitingLong[],
 *   ignored: string[],
 * }} HoursViewState
 * @typedef {{ until: string | null, others_only: boolean }} SeatClosedInfo
 */

/** @param {string} tag @param {unknown} text @param {{ className?: string }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/**
 * Returns `true` when an error code indicates the local process or server does not implement Hours
 * (`0.6.x` daemon or older UI proxy). `not_allowed` is intentionally excluded because `hours.now`
 * and `hours.set` can return `not_allowed` on a supported local process (for example while the
 * process table cannot be read) and must keep the controls visible with the error message shown.
 * @param {unknown} code
 * @returns {boolean}
 */
export function isHoursUnsupportedError(code) {
  return code === "unknown_op" || code === "not_listed";
}

/**
 * Parses `local.status.hours` / `local.follow` summary (`{ closed, until, why, rev }`).
 * Returns `null` when absent (e.g. `0.6.x` local process) or malformed.
 * @param {unknown} raw
 * @returns {LocalHoursSummary | null}
 */
export function parseLocalHoursSummary(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = /** @type {Record<string, unknown>} */ (raw);
  if (typeof rec["closed"] !== "boolean") return null;
  const rev = rec["rev"];
  if (typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 0) return null;
  const untilRaw = rec["until"];
  const until = typeof untilRaw === "string" && untilRaw !== "" ? untilRaw : null;
  const whyRaw = rec["why"];
  const why = whyRaw === "spans" || whyRaw === "now" ? whyRaw : null;
  return { closed: rec["closed"], until, why, rev };
}

/**
 * Normalizes one span entry from `hours.get`.
 * @param {unknown} raw
 * @returns {HoursSpan | null}
 */
function normalizeSpan(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = /** @type {Record<string, unknown>} */ (raw);
  const daysRaw = Array.isArray(rec["days"]) ? rec["days"] : [];
  /** @type {HoursDay[]} */
  const days = [];
  for (const d of HOURS_DAYS) {
    if (daysRaw.includes(d)) days.push(d);
  }
  const from = typeof rec["from"] === "string" ? rec["from"] : "";
  const to = typeof rec["to"] === "string" ? rec["to"] : "";
  if (days.length === 0 || !HHMM_RE.test(from) || !HHMM_RE.test(to) || from === to) return null;
  return { days, from, to };
}

/**
 * Normalizes the reply of `hours.get` / `hours.set` / `hours.now`.
 * Preserves `sources` as `boolean | null` so #1195's independent switch renders only when the
 * backend exposes it.
 * @param {unknown} raw
 * @returns {HoursViewState | null}
 */
export function normalizeHoursView(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = /** @type {Record<string, unknown>} */ (raw);
  if (typeof rec["closed"] !== "boolean") return null;
  const until = typeof rec["until"] === "string" && rec["until"] !== "" ? rec["until"] : null;
  const why = rec["why"] === "spans" || rec["why"] === "now" ? rec["why"] : null;
  const own_seats = rec["own_seats"] === true;
  const sources = typeof rec["sources"] === "boolean" ? rec["sources"] : null;
  const tell_others = rec["tell_others"] === true;
  const spans = (Array.isArray(rec["spans"]) ? rec["spans"] : [])
    .map(normalizeSpan)
    .filter((s) => s !== null);
  /** @type {HoursSeatEntry[]} */
  const seats = [];
  for (const item of Array.isArray(rec["seats"]) ? rec["seats"] : []) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const s = /** @type {Record<string, unknown>} */ (item);
    if (typeof s["line"] !== "string" || typeof s["seat"] !== "string") continue;
    seats.push({
      line: s["line"],
      seat: s["seat"],
      closed: s["closed"] === true,
      until: typeof s["until"] === "string" && s["until"] !== "" ? s["until"] : null,
      spans: (Array.isArray(s["spans"]) ? s["spans"] : [])
        .map(normalizeSpan)
        .filter((x) => x !== null),
    });
  }
  const waiting =
    typeof rec["waiting"] === "number" && Number.isFinite(rec["waiting"]) && rec["waiting"] > 0
      ? Math.floor(rec["waiting"])
      : 0;
  /** @type {HoursWaitingLong[]} */
  const waiting_long = [];
  for (const item of Array.isArray(rec["waiting_long"]) ? rec["waiting_long"] : []) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const w = /** @type {Record<string, unknown>} */ (item);
    if (typeof w["line"] !== "string" || typeof w["seat"] !== "string") continue;
    const count =
      typeof w["count"] === "number" && Number.isFinite(w["count"]) && w["count"] > 0
        ? Math.floor(w["count"])
        : 0;
    if (count > 0) waiting_long.push({ line: w["line"], seat: w["seat"], count });
  }
  /** @type {string[]} */
  const ignored = [];
  if (Array.isArray(rec["ignored"])) {
    for (const item of rec["ignored"]) {
      if (typeof item === "string" && item !== "") ignored.push(item);
    }
  }
  return {
    closed: rec["closed"],
    until,
    why,
    own_seats,
    sources,
    tell_others,
    spans,
    seats,
    waiting,
    waiting_long,
    ignored,
  };
}

/**
 * Parses `o.closed` from a seat state object (`{ until, others_only }` or `null`).
 * Matches `protocol/closed.ts` `closedIn()`.
 * @param {unknown} raw
 * @returns {SeatClosedInfo | null}
 */
export function parseSeatClosed(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = /** @type {Record<string, unknown>} */ (raw);
  if (typeof rec["others_only"] !== "boolean") return null;
  const untilRaw = rec["until"];
  const until = typeof untilRaw === "string" && untilRaw !== "" ? untilRaw : null;
  return { until, others_only: rec["others_only"] };
}

/**
 * Formats an RFC3339 timestamp as a concise local wall-clock time (`08:00`, `tomorrow 08:00`,
 * `Mon 08:00`, or `YYYY-MM-DD HH:MM`).
 * @param {string | null | undefined} iso
 * @param {number} [nowMs]
 * @returns {string}
 */
export function formatHoursUntil(iso, nowMs = Date.now()) {
  if (typeof iso !== "string" || iso === "") return "";
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const d = new Date(at);
  const now = new Date(nowMs);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const hhmm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const startOfDay = (/** @type {Date} */ x) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(d) - startOfDay(now)) / 86_400_000);
  if (dayDiff === 0) return hhmm;
  if (dayDiff === 1) return say("hours.tomorrowAt", { time: hhmm });
  if (dayDiff > 1 && dayDiff < 7) return `${shortWeekdayLabel(d.getDay())} ${hhmm}`;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${hhmm}`;
}

/**
 * Returns `true` when `to` is earlier than `from` (crosses midnight into the next day).
 * @param {string} from
 * @param {string} to
 * @returns {boolean}
 */
export function isOvernightSpan(from, to) {
  if (!HHMM_RE.test(from) || !HHMM_RE.test(to)) return false;
  return to < from;
}

/**
 * Validates a list of spans using the same constraints as `protocol/config.ts`.
 * Returns an error string on the first invalid span, or `null` if valid.
 * @param {readonly { days: readonly string[], from: string, to: string }[]} spans
 * @returns {string | null}
 */
export function validateHoursSpans(spans) {
  if (!Array.isArray(spans)) return say("hours.errSpansNotList");
  if (spans.length > MAX_HOURS_SPANS) {
    return say("hours.errMaxSpans", { max: MAX_HOURS_SPANS });
  }
  for (let i = 0; i < spans.length; i += 1) {
    const sp = spans[i];
    if (sp === undefined) continue;
    const label = say("hours.spanLabel", { index: i + 1 });
    const validDays = HOURS_DAYS.filter((d) => sp.days.includes(d));
    if (validDays.length === 0) return say("hours.errSelectDay", { label });
    if (!HHMM_RE.test(sp.from) || !HHMM_RE.test(sp.to)) {
      return say("hours.errTimeFormat", { label });
    }
    if (sp.from === sp.to) return say("hours.errSameTime", { label });
  }
  return null;
}

/**
 * Canonicalizes a validated list of spans (days ordered Mon..Sun, deduplicated).
 * @param {readonly { days: readonly string[], from: string, to: string }[]} spans
 * @returns {HoursSpan[]}
 */
export function canonicalizeSpans(spans) {
  return spans.map((sp) => ({
    days: HOURS_DAYS.filter((d) => sp.days.includes(d)),
    from: sp.from,
    to: sp.to,
  }));
}

/** @param {readonly HoursDay[]} a @param {readonly HoursDay[]} b */
function sameDays(a, b) {
  return a.length === b.length && a.every((d) => b.includes(d));
}

/**
 * Concise single-line label for a span (e.g. `Daily 22:00–08:00`, `Weekdays 19:00–09:00`).
 * @param {HoursSpan} sp
 * @returns {string}
 */
export function formatSpanShort(sp) {
  const sep = getLanguage() === "zh" ? "、" : ", ";
  const days = sameDays(sp.days, HOURS_DAYS)
    ? say("hours.daily")
    : sameDays(sp.days, WEEKDAYS)
      ? say("hours.weekdays")
      : sameDays(sp.days, WEEKEND)
        ? say("hours.weekend")
        : sp.days.map(dayLabel).join(sep);
  return `${days} ${sp.from}–${sp.to}`;
}

/**
 * Builds an incremental `hours.set` request body matching `local/hours-requests.ts`:
 * - Single-flag updates omit `spans` and other flags (backend preserves omitted fields).
 * - Computer-level `spans` updates omit booleans.
 * - Per-seat updates send strictly `{ line, seat, spans }` and never booleans.
 * @param {{
 *   line?: string,
 *   seat?: string,
 *   spans?: readonly { days: readonly string[], from: string, to: string }[],
 *   own_seats?: boolean,
 *   sources?: boolean,
 *   tell_others?: boolean,
 * }} change
 * @returns {Record<string, unknown>}
 */
export function buildHoursSetPayload(change) {
  if (change.line !== undefined || change.seat !== undefined) {
    return {
      line: change.line,
      seat: change.seat,
      spans: canonicalizeSpans(change.spans ?? []),
    };
  }
  /** @type {Record<string, unknown>} */
  const payload = {};
  if (change.spans !== undefined) payload["spans"] = canonicalizeSpans(change.spans);
  if (change.own_seats !== undefined) payload["own_seats"] = change.own_seats;
  if (change.sources !== undefined) payload["sources"] = change.sources;
  if (change.tell_others !== undefined) payload["tell_others"] = change.tell_others;
  return payload;
}

/**
 * Builds a `hours.now` request body (`normal` never includes `until`).
 * @param {"closed" | "open" | "normal"} state
 * @param {string | null} [untilIso]
 * @returns {{ state: "closed" | "open" | "normal", until?: string }}
 */
export function buildHoursNowPayload(state, untilIso = null) {
  if (state === "normal") return { state: "normal" };
  if (typeof untilIso === "string" && untilIso !== "") return { state, until: untilIso };
  return { state };
}

/**
 * Computes the next occurrence of a local wall-clock time (`hh:mm`) strictly after `nowMs`.
 * @param {number} hour
 * @param {number} minute
 * @param {number} [nowMs]
 * @returns {string}
 */
export function nextLocalClockIso(hour, minute, nowMs = Date.now()) {
  const at = new Date(nowMs);
  at.setHours(hour, minute, 0, 0);
  if (at.getTime() <= nowMs) {
    at.setDate(at.getDate() + 1);
    at.setHours(hour, minute, 0, 0);
  }
  return at.toISOString();
}

/**
 * Returns per-seat overrides that remain closed after pressing `Open` on the whole computer.
 * Per #1151: `hours.now { state: "open" }` overrides the computer's schedule only; per-seat hours
 * stay closed while their spans say so and must be named after pressing `Open`.
 * @param {HoursViewState | null} view
 * @returns {HoursSeatEntry[]}
 */
export function stillClosedSeatsAfterOpen(view) {
  if (view === null) return [];
  return view.seats.filter((s) => s.closed);
}

/**
 * Computes the header `#hours-btn` presentation from `local.status.hours` + `hours.get`.
 * Quiet icon-only when taking work normally; elevated compact pill when closed, overridden open,
 * holding waiting messages, or when per-seat hours keep a seat closed.
 * When `viewRev` is supplied and differs from `summary.rev` (e.g. a newer `local.follow` summary
 * arrived and its `hours.get` is in flight or failed), falls back to the newer `summary` rather
 * than displaying an outdated `view`.
 * @param {LocalHoursSummary | null} summary
 * @param {HoursViewState | null} view
 * @param {number} [nowMs]
 * @param {number | null | undefined} [viewRev]
 * @returns {{
 *   elevated: boolean,
 *   tone: "calm" | "closed" | "open-now" | "waiting",
 *   icon: "clock" | "sleep",
 *   label: string,
 *   waitingCount: number,
 *   title: string,
 * }}
 */
export function formatHoursHeaderState(summary, view, nowMs = Date.now(), viewRev = undefined) {
  const freshView =
    view !== null && (viewRev === undefined || summary === null || viewRev === summary.rev)
      ? view
      : null;
  const closed = freshView?.closed ?? summary?.closed ?? false;
  const until = freshView !== null ? freshView.until : (summary?.until ?? null);
  const why = freshView !== null ? freshView.why : (summary?.why ?? null);
  const waiting = freshView?.waiting ?? 0;
  const closedSeats = freshView !== null ? freshView.seats.filter((s) => s.closed) : [];
  const ignoredCount = freshView?.ignored.length ?? 0;
  const ignoredSuffix = ignoredCount > 0 ? say("hours.ignoredSuffix", { count: ignoredCount }) : "";
  const untilTxt = formatHoursUntil(until, nowMs);

  if (closed) {
    const label =
      untilTxt !== "" ? say("hours.closedUntil", { time: untilTxt }) : say("hours.closed");
    const title =
      untilTxt !== ""
        ? waiting > 0
          ? say("hours.closedUntilWaitingTitle", {
              time: untilTxt,
              waiting,
              ignored: ignoredSuffix,
            })
          : say("hours.closedUntilTitle", { time: untilTxt, ignored: ignoredSuffix })
        : waiting > 0
          ? say("hours.closedChangedBackWaitingTitle", { waiting, ignored: ignoredSuffix })
          : say("hours.closedChangedBackTitle", { ignored: ignoredSuffix });
    return { elevated: true, tone: "closed", icon: "sleep", label, waitingCount: waiting, title };
  }

  if (why === "now") {
    const label =
      untilTxt !== "" ? say("hours.openUntil", { time: untilTxt }) : say("hours.openOverride");
    const title =
      untilTxt !== ""
        ? say("hours.openOverrideUntilTitle", { time: untilTxt, ignored: ignoredSuffix })
        : say("hours.openOverrideManualTitle", { ignored: ignoredSuffix });
    return { elevated: true, tone: "open-now", icon: "clock", label, waitingCount: waiting, title };
  }

  if (waiting > 0) {
    return {
      elevated: true,
      tone: "waiting",
      icon: "clock",
      label: say("hours.waitingPill", { count: waiting }),
      waitingCount: 0,
      title: say("hours.waitingTitle", { count: waiting, ignored: ignoredSuffix }),
    };
  }

  if (closedSeats.length > 0) {
    const seatLabel = say("hours.seatsClosedPill", { count: closedSeats.length });
    return {
      elevated: true,
      tone: "waiting",
      icon: "sleep",
      label: seatLabel,
      waitingCount: 0,
      title: say("hours.seatsClosedTitle", {
        seats: closedSeats.map((s) => `${s.line}:${s.seat}`).join(", "),
        ignored: ignoredSuffix,
      }),
    };
  }

  if (ignoredCount > 0) {
    return {
      elevated: true,
      tone: "waiting",
      icon: "clock",
      label: say("hours.warningPill", { count: ignoredCount }),
      waitingCount: 0,
      title: say("hours.warningTitle", { count: ignoredCount }),
    };
  }

  const schedSummary =
    freshView !== null && freshView.spans.length > 0
      ? say("hours.calmWithSchedule", { spans: freshView.spans.map(formatSpanShort).join("; ") })
      : say("hours.calmDefault");
  return {
    elevated: false,
    tone: "calm",
    icon: "clock",
    label: "",
    waitingCount: 0,
    title: schedSummary,
  };
}

/**
 * Honest seat-drawer closed notice copy (Decision 0061, #1151, #1296, #1297):
 * - Foreign seat or own seat on another computer (`elsewhere`) with `until === null` MUST say
 *   `"Not taking work (resume time not shared)"` (aligned with `spec.md` `status.report` and
 *   `cli/words/hours.ts`, never "permanently closed" or "until changed back").
 * - For seats on THIS computer (`!isForeign && !elsewhere`), `sourcesHeld` reflects the actual
 *   boolean `sources` value from a fresh `hours.get` (`true` / `false`), or `null` when the
 *   backend predates #1296 (where `others_only: false` holds connected services too) or `view` is
 *   missing/stale. Never claims to know `sources` for foreign seats or own seats elsewhere.
 * @param {SeatClosedInfo} closed
 * @param {boolean} isForeign
 * @param {number} [nowMs]
 * @param {boolean} [elsewhere]
 * @param {boolean | null} [sourcesHeld]
 * @returns {{ headline: string, detail: string }}
 */
export function formatSeatClosedBanner(
  closed,
  isForeign,
  nowMs = Date.now(),
  elsewhere = false,
  sourcesHeld = null,
) {
  const untilTxt = formatHoursUntil(closed.until, nowMs);
  if (isForeign) {
    if (untilTxt === "") {
      return {
        headline: say("hours.notTakingResumeNotShared"),
        detail: say("hours.foreignWaitResume"),
      };
    }
    return {
      headline: say("hours.notTakingUntil", { time: untilTxt }),
      detail: say("hours.foreignWaitUntil"),
    };
  }
  const headline =
    untilTxt !== ""
      ? say("hours.notTakingUntil", { time: untilTxt })
      : elsewhere
        ? say("hours.notTakingResumeNotShared")
        : say("hours.notTakingUntilChangedBack");
  if (elsewhere) {
    const detail = closed.others_only
      ? say("hours.detailOthersOnly")
      : say("hours.detailOwnAndOthers");
    return { headline, detail };
  }
  const detail = closed.others_only
    ? sourcesHeld === true
      ? say("hours.detailOthersAndSources")
      : say("hours.detailOthersOnly")
    : sourcesHeld === false
      ? say("hours.detailOwnNoSources")
      : say("hours.detailAllWait");
  return { headline, detail };
}

/**
 * Concise canvas hover tooltip line for a seat with `closed !== null`.
 * @param {SeatClosedInfo} closed
 * @param {boolean} isForeign
 * @param {number} [nowMs]
 * @param {boolean} [elsewhere]
 * @returns {string}
 */
export function formatSeatClosedTooltip(closed, isForeign, nowMs = Date.now(), elsewhere = false) {
  const untilTxt = formatHoursUntil(closed.until, nowMs);
  if (isForeign) {
    return untilTxt !== ""
      ? say("hours.notTakingUntil", { time: untilTxt })
      : say("hours.notTakingResumeNotShared");
  }
  if (untilTxt !== "") return say("hours.closedUntil", { time: untilTxt });
  return elsewhere ? say("hours.notTakingResumeNotShared") : say("hours.tooltipClosedChangedBack");
}

/**
 * Creates a day-picker + From/To span editor row with live overnight (`to < from`) badge.
 * Typing into `<input type="time">` updates the draft and the row's overnight badge in place via
 * `onTimeChange` so the Ops panel never tears down and steals keyboard focus mid-edit.
 * @param {HoursSpan} span
 * @param {{
 *   onChange: (next: HoursSpan) => void,
 *   onTimeChange?: (next: HoursSpan) => void,
 *   onRemove: () => void,
 *   disabled?: boolean,
 * }} opts
 * @returns {HTMLElement}
 */
function renderSpanEditorRow(span, opts) {
  /** @type {HoursSpan} */
  const cur = { days: [...span.days], from: span.from, to: span.to };
  const row = document.createElement("div");
  row.className = "hrs-span-row";

  const daysGroup = document.createElement("div");
  daysGroup.className = "hrs-days-group";
  daysGroup.setAttribute("role", "group");
  daysGroup.setAttribute("aria-label", say("hours.ariaDaysOfWeek"));

  for (const day of HOURS_DAYS) {
    const active = cur.days.includes(day);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `hrs-day-btn${active ? " is-on" : ""}`;
    btn.setAttribute("data-hours-day", day);
    btn.setAttribute("aria-pressed", String(active));
    btn.textContent = dayLabel(day);
    btn.disabled = opts.disabled === true;
    btn.addEventListener("click", () => {
      const nextDays = active
        ? cur.days.filter((d) => d !== day)
        : HOURS_DAYS.filter((d) => d === day || cur.days.includes(d));
      cur.days = nextDays;
      opts.onChange({ days: [...cur.days], from: cur.from, to: cur.to });
    });
    daysGroup.append(btn);
  }

  const presets = document.createElement("div");
  presets.className = "hrs-day-presets";
  for (const [labelKey, list] of /** @type {const} */ ([
    ["hours.daily", HOURS_DAYS],
    ["hours.weekdays", WEEKDAYS],
    ["hours.weekend", WEEKEND],
  ])) {
    const pBtn = document.createElement("button");
    pBtn.type = "button";
    pBtn.className = `hrs-preset-btn${sameDays(cur.days, list) ? " is-on" : ""}`;
    pBtn.textContent = say(labelKey);
    pBtn.disabled = opts.disabled === true;
    pBtn.addEventListener("click", () => {
      cur.days = [...list];
      opts.onChange({ days: [...cur.days], from: cur.from, to: cur.to });
    });
    presets.append(pBtn);
  }

  const timeGroup = document.createElement("div");
  timeGroup.className = "hrs-time-group";

  /** @type {HTMLElement | null} */
  let overnightEl = null;
  const syncOvernightBadge = () => {
    const overnightNow = isOvernightSpan(cur.from, cur.to);
    if (overnightNow && overnightEl === null) {
      overnightEl = t("span", say("hours.overnightBadge"), {
        className: "hrs-overnight-pill",
      });
      overnightEl.setAttribute("data-hours-overnight", "true");
      timeGroup.append(overnightEl);
    } else if (!overnightNow && overnightEl !== null) {
      overnightEl.remove();
      overnightEl = null;
    }
  };

  const emitTimeChange = () => {
    syncOvernightBadge();
    const snapshot = { days: [...cur.days], from: cur.from, to: cur.to };
    if (opts.onTimeChange !== undefined) opts.onTimeChange(snapshot);
    else opts.onChange(snapshot);
  };

  const fromLabel = document.createElement("label");
  fromLabel.className = "hrs-time-field";
  fromLabel.append(t("span", say("hours.from"), { className: "hrs-time-lbl" }));
  const fromInp = document.createElement("input");
  fromInp.type = "time";
  fromInp.className = "hrs-time-input mono";
  fromInp.value = cur.from;
  fromInp.disabled = opts.disabled === true;
  fromInp.setAttribute("aria-label", say("hours.ariaClosedFrom"));
  fromInp.addEventListener("input", () => {
    cur.from = fromInp.value;
    emitTimeChange();
  });
  fromLabel.append(fromInp);

  const toLabel = document.createElement("label");
  toLabel.className = "hrs-time-field";
  toLabel.append(t("span", say("hours.to"), { className: "hrs-time-lbl" }));
  const toInp = document.createElement("input");
  toInp.type = "time";
  toInp.className = "hrs-time-input mono";
  toInp.value = cur.to;
  toInp.disabled = opts.disabled === true;
  toInp.setAttribute("aria-label", say("hours.ariaClosedUntil"));
  toInp.addEventListener("input", () => {
    cur.to = toInp.value;
    emitTimeChange();
  });
  toLabel.append(toInp);

  timeGroup.append(fromLabel, t("span", "→", { className: "hrs-time-arrow" }), toLabel);
  syncOvernightBadge();

  const rmBtn = document.createElement("button");
  rmBtn.type = "button";
  rmBtn.className = "ic-btn sm hrs-span-remove";
  rmBtn.title = say("hours.removeSpan");
  rmBtn.setAttribute("aria-label", say("hours.removeSpan"));
  rmBtn.disabled = opts.disabled === true;
  rmBtn.append(iconEl(document, "close", { size: 12 }));
  rmBtn.addEventListener("click", opts.onRemove);

  const topLine = document.createElement("div");
  topLine.className = "hrs-span-top";
  topLine.append(daysGroup, presets, rmBtn);

  row.append(topLine, timeGroup);
  return row;
}

/**
 * Controller for Decision 0061 Hours UI:
 *   - `#hours-btn` header status pill
 *   - `#hours-popover` quick `Close | Normal | Open` + duration override popover
 *   - `#ops-hours-panel` schedule, scope toggles (`own_seats`, optional #1195 `sources`,
 *     `tell_others`), and per-seat overrides editor
 * @param {{
 *   page: any,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   closeOtherTopPopovers: () => void,
 *   hideUiTooltip?: () => void,
 *   openOpsHours: () => void,
 *   onViewChange?: () => void,
 *   listLocalSeats?: () => { line: string, seat: string }[],
 *   now?: () => number,
 * }} deps
 */
export function createHoursController(deps) {
  const { page } = deps;
  const nowFn = deps.now ?? Date.now;

  /** @type {boolean} */
  let supported = false;
  /** @type {LocalHoursSummary | null} */
  let localSummary = null;
  /** @type {number | null} */
  let lastFetchedRev = null;
  /** @type {number | null} */
  let inFlightRev = null;
  /** @type {number | null} */
  let viewRev = null;
  /** @type {HoursViewState | null} */
  let view = null;
  /** @type {boolean} */
  let loading = false;
  /** @type {boolean} */
  let savingNow = false;
  /** @type {boolean} */
  let savingSpans = false;
  /** @type {string | null} */
  let savingFlag = null;
  /** @type {string | null} */
  let popoverError = null;
  /** @type {string | null} */
  let opsError = null;
  /** @type {boolean} */
  let openNoticeActive = false;

  // Draft state for Ops computer-level spans editor
  /** @type {HoursSpan[] | null} */
  let draftSpans = null;
  /** @type {boolean} */
  let draftSpansDirty = false;

  // Draft state for Ops per-seat override editor
  /** @type {{ line: string, seat: string, spans: HoursSpan[], isNew: boolean } | null} */
  let seatDraft = null;
  /** @type {boolean} */
  let savingSeat = false;
  /** @type {string | null} */
  let seatError = null;

  /** @type {number} */
  let fetchSeq = 0;
  /** @type {number} */
  let writeSeq = 0;

  /** @returns {boolean} */
  function isSupported() {
    return supported;
  }

  /** @returns {boolean} */
  function isPopoverOpen() {
    return page.hoursPopoverOpen === true;
  }

  /** @returns {HoursViewState | null} */
  function currentView() {
    return view;
  }

  function hideAll() {
    supported = false;
    localSummary = null;
    lastFetchedRev = null;
    inFlightRev = null;
    viewRev = null;
    view = null;
    loading = false;
    openNoticeActive = false;
    page.hoursPopoverOpen = false;
    deps.hideUiTooltip?.();
    const btn = document.getElementById("hours-btn");
    if (btn !== null) {
      btn.hidden = true;
      btn.setAttribute("aria-expanded", "false");
      delete btn.dataset["uiTip"];
      delete btn.dataset["hoursBtnSig"];
    }
    const pop = document.getElementById("hours-popover");
    if (pop !== null) {
      pop.hidden = true;
      pop.replaceChildren();
    }
    const panel = document.getElementById("ops-hours-panel");
    if (panel !== null) {
      panel.hidden = true;
      panel.replaceChildren();
    }
    deps.onViewChange?.();
  }

  /** @param {{ restoreFocus?: boolean }} [opts] */
  function closePopover(opts = {}) {
    const pop = document.getElementById("hours-popover");
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focusInsidePopover =
      pop !== null && active !== null && typeof pop.contains === "function" && pop.contains(active);
    page.hoursPopoverOpen = false;
    if (pop !== null) pop.hidden = true;
    deps.hideUiTooltip?.();
    const btn = document.getElementById("hours-btn");
    if (btn !== null) {
      delete btn.dataset["uiTip"];
      btn.setAttribute("aria-expanded", "false");
    }
    renderHeaderButton();
    if (
      (opts.restoreFocus === true || focusInsidePopover) &&
      btn !== null &&
      !btn.hidden &&
      typeof btn.focus === "function"
    ) {
      btn.focus();
    }
  }

  function togglePopover() {
    if (!supported) return;
    const next = !page.hoursPopoverOpen;
    if (next) deps.closeOtherTopPopovers();
    page.hoursPopoverOpen = next;
    deps.hideUiTooltip?.();
    const btn = document.getElementById("hours-btn");
    if (!next && btn !== null) {
      delete btn.dataset["uiTip"];
    }
    renderHeaderButton();
    if (next) {
      popoverError = null;
      // `hours.rev` intentionally stays unchanged when queue depth (`waiting` / `waiting_long`)
      // changes (`hours.ts:203`), so opening the popover triggers an event-driven refresh.
      if (!loading) void refresh();
    }
    renderPopover();
  }

  /** @returns {boolean} */
  function isViewStale() {
    return localSummary !== null && viewRev !== localSummary.rev;
  }

  /**
   * Returns whether scheduled tasks & connected services are held back on this computer according
   * to the latest non-stale `hours.get` (`boolean`), or `null` when unavailable/stale/pre-#1296.
   * @returns {boolean | null}
   */
  function hoursSourcesHeld() {
    if (view === null || isViewStale()) return null;
    return typeof view.sources === "boolean" ? view.sources : null;
  }

  /**
   * Synchronizes the `#hours-btn` header control.
   */
  function renderHeaderButton() {
    const btn = document.getElementById("hours-btn");
    if (btn === null) return;
    if (!supported) {
      btn.hidden = true;
      return;
    }
    const st = formatHoursHeaderState(localSummary, view, nowFn(), viewRev);
    btn.hidden = false;
    // #1094: While `#hours-popover` is open or custom `#ui-tooltip` holds `data-ui-tip`, never
    // rewrite a native `title` attribute that could bleed through the open popover.
    if (page.hoursPopoverOpen === true || btn.dataset["uiTip"] !== undefined) {
      btn.dataset["uiTip"] = st.title;
      btn.removeAttribute("title");
    } else {
      btn.title = st.title;
    }
    btn.setAttribute("aria-label", st.title);
    btn.setAttribute("aria-expanded", String(Boolean(page.hoursPopoverOpen)));
    btn.className = st.elevated
      ? `hours-btn is-elevated is-${st.tone}`
      : "hdr-btn is-icon-only hours-btn is-calm";
    // Skip replacing button children when icon/label/count are unchanged so opening or closing
    // `#hours-popover` never destroys child nodes under a stationary pointer and triggers a
    // spurious `pointerover` tooltip re-open.
    const contentSig = `${getLanguage()}|${st.elevated ? 1 : 0}|${st.icon}|${st.label}|${st.waitingCount}`;
    if (btn.dataset["hoursBtnSig"] === contentSig) return;
    btn.dataset["hoursBtnSig"] = contentSig;
    const ic = iconEl(document, st.icon, { size: 14, className: "btn-ic" });
    if (st.elevated && st.label !== "") {
      /** @type {Node[]} */
      const kids = [ic, t("span", st.label, { className: "hours-btn-lbl" })];
      if (st.waitingCount > 0) {
        const cnt = t("span", String(st.waitingCount), { className: "hours-btn-cnt mono" });
        cnt.setAttribute("data-hours-waiting-cnt", String(st.waitingCount));
        kids.push(cnt);
      }
      btn.replaceChildren(...kids);
    } else {
      btn.replaceChildren(ic);
    }
  }

  /**
   * Applies an authoritative `HoursViewState` from `hours.get`, `hours.set`, or `hours.now`.
   * @param {HoursViewState} next
   * @param {{ fromOpenAction?: boolean }} [opts]
   */
  function applyView(next, opts = {}) {
    view = next;
    if (!draftSpansDirty) {
      draftSpans = next.spans.map((s) => ({ days: [...s.days], from: s.from, to: s.to }));
    }
    if (opts.fromOpenAction) {
      openNoticeActive = !next.closed && stillClosedSeatsAfterOpen(next).length > 0;
    } else if (next.closed || stillClosedSeatsAfterOpen(next).length === 0) {
      openNoticeActive = false;
    }
    renderAll();
    deps.onViewChange?.();
  }

  /**
   * Calls `hours.get` and updates state, hiding all Hours UI silently only if the backend returns
   * an unsupported error (`unknown_op` or `not_listed`).
   * @param {number | null} [targetRev]
   */
  async function refresh(targetRev = localSummary?.rev ?? null) {
    const seq = ++fetchSeq;
    loading = true;
    inFlightRev = targetRev;
    const r = await deps.ask("hours.get", {});
    if (seq !== fetchSeq) return;
    loading = false;
    if (inFlightRev === targetRev) inFlightRev = null;
    if (!r.ok) {
      if (isHoursUnsupportedError(r.error?.code)) {
        hideAll();
        return;
      }
      popoverError = r.error?.message || r.error?.code || say("hours.errLoad");
      opsError = popoverError;
      renderAll();
      return;
    }
    const parsed = normalizeHoursView(r.result);
    if (parsed === null) {
      hideAll();
      return;
    }
    supported = true;
    if (targetRev !== null) lastFetchedRev = targetRev;
    viewRev = targetRev ?? localSummary?.rev ?? viewRev;
    popoverError = null;
    opsError = null;
    applyView(parsed);
  }

  /**
   * Handles `local.status.hours` / `local.follow` updates with zero polling.
   * When absent (e.g. `0.6.x` daemon), hides all Hours controls cleanly.
   * When `rev` changes, immediately calls `hours.get`. `lastFetchedRev` only advances once
   * `refresh()` succeeds so a transient error never locks out retries for the same `rev`.
   * @param {unknown} rawHours
   */
  function applyLocalHours(rawHours) {
    const parsed = parseLocalHoursSummary(rawHours);
    if (parsed === null) {
      hideAll();
      return;
    }
    const needsFetch = lastFetchedRev !== parsed.rev && inFlightRev !== parsed.rev;
    localSummary = parsed;
    supported = true;
    renderHeaderButton();
    if (page.hoursPopoverOpen) renderPopover();
    if (needsFetch) {
      deps.onViewChange?.();
      void refresh(parsed.rev);
    }
  }

  /**
   * Invalidates any in-flight `hours.get` and allocates a write sequence token so concurrent
   * mutations cannot overwrite newer state out of order.
   * @returns {number}
   */
  function beginWrite() {
    fetchSeq += 1;
    loading = false;
    inFlightRev = null;
    return ++writeSeq;
  }

  /**
   * Sends `hours.now` (`closed` | `open` | `normal`, optional `until`).
   * @param {"closed" | "open" | "normal"} state
   * @param {string | null} [untilIso]
   */
  async function applyNow(state, untilIso = null) {
    if (savingNow) return;
    savingNow = true;
    const myWriteSeq = beginWrite();
    popoverError = null;
    renderPopover();
    renderOpsPanel();
    const payload = buildHoursNowPayload(state, untilIso);
    const r = await deps.ask("hours.now", payload);
    savingNow = false;
    if (!r.ok) {
      if (isHoursUnsupportedError(r.error?.code)) {
        hideAll();
        return;
      }
      popoverError = r.error?.message || r.error?.code || say("hours.errUpdate");
      renderPopover();
      renderOpsPanel();
      return;
    }
    if (myWriteSeq !== writeSeq) {
      void refresh();
      return;
    }
    fetchSeq += 1;
    loading = false;
    inFlightRev = null;
    const parsed = normalizeHoursView(r.result);
    if (parsed !== null) {
      localSummary = {
        closed: parsed.closed,
        until: parsed.until,
        why: parsed.why,
        rev: localSummary?.rev ?? 0,
      };
      viewRev = localSummary.rev;
      applyView(parsed, { fromOpenAction: state === "open" });
      if (state === "open") {
        const stillClosed = stillClosedSeatsAfterOpen(parsed);
        if (stillClosed.length > 0) {
          deps.showReceipt(
            say("hours.receiptOpenStillClosed", {
              seats: stillClosed.map((s) => `${s.line}:${s.seat}`).join(", "),
            }),
          );
        } else {
          deps.showReceipt(say("hours.receiptOpenNow"));
        }
      } else if (state === "closed") {
        const untilTxt = formatHoursUntil(parsed.until, nowFn());
        deps.showReceipt(
          untilTxt !== ""
            ? say("hours.receiptClosedUntil", { time: untilTxt })
            : say("hours.receiptClosedChangedBack"),
        );
      } else {
        deps.showReceipt(say("hours.receiptNormal"));
      }
    } else {
      renderAll();
    }
  }

  /**
   * Saves computer-level `spans` ONLY (`hours.set({ spans })`).
   * @param {HoursSpan[]} nextSpans
   */
  async function saveComputerSpans(nextSpans) {
    if (savingSpans) return;
    const err = validateHoursSpans(nextSpans);
    if (err !== null) {
      opsError = err;
      renderOpsPanel();
      return;
    }
    savingSpans = true;
    const myWriteSeq = beginWrite();
    opsError = null;
    renderOpsPanel();
    const r = await deps.ask("hours.set", buildHoursSetPayload({ spans: nextSpans }));
    savingSpans = false;
    if (!r.ok) {
      if (isHoursUnsupportedError(r.error?.code)) {
        hideAll();
        return;
      }
      const msg = r.error?.message || r.error?.code || say("hours.errSaveSchedule");
      opsError =
        r.error?.code === "bad_request" ? say("hours.errInvalidSchedule", { message: msg }) : msg;
      renderOpsPanel();
      return;
    }
    draftSpansDirty = false;
    if (myWriteSeq !== writeSeq) {
      void refresh();
      deps.showReceipt(
        nextSpans.length === 0
          ? say("hours.receiptClearedSchedule")
          : say("hours.receiptSavedSchedule"),
      );
      return;
    }
    fetchSeq += 1;
    loading = false;
    inFlightRev = null;
    const parsed = normalizeHoursView(r.result);
    if (parsed !== null) {
      localSummary = {
        closed: parsed.closed,
        until: parsed.until,
        why: parsed.why,
        rev: localSummary?.rev ?? 0,
      };
      viewRev = localSummary.rev;
      applyView(parsed);
    }
    deps.showReceipt(
      nextSpans.length === 0
        ? say("hours.receiptClearedSchedule")
        : say("hours.receiptSavedSchedule"),
    );
  }

  /**
   * Saves a single boolean scope/privacy flag ONLY (`hours.set({ [key]: value })`).
   * @param {"own_seats" | "sources" | "tell_others"} key
   * @param {boolean} value
   */
  async function saveFlag(key, value) {
    if (savingFlag !== null) return;
    savingFlag = key;
    const myWriteSeq = beginWrite();
    opsError = null;
    renderOpsPanel();
    const r = await deps.ask("hours.set", buildHoursSetPayload({ [key]: value }));
    savingFlag = null;
    if (!r.ok) {
      if (isHoursUnsupportedError(r.error?.code)) {
        hideAll();
        return;
      }
      opsError = r.error?.message || r.error?.code || say("hours.errUpdateFlag", { key });
      renderOpsPanel();
      return;
    }
    if (myWriteSeq !== writeSeq) {
      void refresh();
      deps.showReceipt(say("hours.receiptUpdatedSetting"));
      return;
    }
    fetchSeq += 1;
    loading = false;
    inFlightRev = null;
    const parsed = normalizeHoursView(r.result);
    if (parsed !== null) {
      localSummary = {
        closed: parsed.closed,
        until: parsed.until,
        why: parsed.why,
        rev: localSummary?.rev ?? 0,
      };
      viewRev = localSummary.rev;
      applyView(parsed);
    }
    deps.showReceipt(say("hours.receiptUpdatedSetting"));
  }

  /**
   * Saves or clears one per-seat override sending strictly `{ line, seat, spans }`.
   * When `opts.isNew` is `true`, refuses to silently replace an existing override for `line:seat`.
   * @param {string} line
   * @param {string} seat
   * @param {HoursSpan[]} nextSpans
   * @param {{ isNew?: boolean }} [opts]
   */
  async function saveSeatSpans(line, seat, nextSpans, opts = {}) {
    if (savingSeat) return;
    if (!NAME_RE.test(line) || !NAME_RE.test(seat)) {
      seatError = say("hours.errNameSyntax");
      renderOpsPanel();
      return;
    }
    if (
      opts.isNew === true &&
      nextSpans.length > 0 &&
      (view?.seats ?? []).some((s) => s.line === line && s.seat === seat)
    ) {
      seatError = say("hours.errSeatExists", { line, seat });
      renderOpsPanel();
      return;
    }
    const err = validateHoursSpans(nextSpans);
    if (err !== null) {
      seatError = err;
      renderOpsPanel();
      return;
    }
    savingSeat = true;
    const myWriteSeq = beginWrite();
    seatError = null;
    renderOpsPanel();
    const r = await deps.ask("hours.set", buildHoursSetPayload({ line, seat, spans: nextSpans }));
    savingSeat = false;
    if (!r.ok) {
      if (isHoursUnsupportedError(r.error?.code)) {
        hideAll();
        return;
      }
      const msg = r.error?.message || r.error?.code || say("hours.errSaveSeat");
      seatError =
        r.error?.code === "bad_request"
          ? say("hours.errInvalidSeatSchedule", { message: msg })
          : msg;
      renderOpsPanel();
      return;
    }
    seatDraft = null;
    if (myWriteSeq !== writeSeq) {
      void refresh();
      deps.showReceipt(
        nextSpans.length === 0
          ? say("hours.receiptClearedSeat", { line, seat })
          : say("hours.receiptSavedSeat", { line, seat }),
      );
      return;
    }
    fetchSeq += 1;
    loading = false;
    inFlightRev = null;
    const parsed = normalizeHoursView(r.result);
    if (parsed !== null) {
      localSummary = {
        closed: parsed.closed,
        until: parsed.until,
        why: parsed.why,
        rev: localSummary?.rev ?? 0,
      };
      viewRev = localSummary.rev;
      applyView(parsed);
    }
    deps.showReceipt(
      nextSpans.length === 0
        ? say("hours.receiptClearedSeat", { line, seat })
        : say("hours.receiptSavedSeat", { line, seat }),
    );
  }

  function renderPopover() {
    const pop = document.getElementById("hours-popover");
    if (pop === null) return;
    if (!supported || !page.hoursPopoverOpen) {
      pop.hidden = true;
      return;
    }
    pop.hidden = false;

    const nowMs = nowFn();
    const stale = isViewStale();
    const activeView = stale ? null : view;
    const closed = activeView?.closed ?? localSummary?.closed ?? false;
    const until = activeView !== null ? activeView.until : (localSummary?.until ?? null);
    const why = activeView !== null ? activeView.why : (localSummary?.why ?? null);
    const waiting = activeView?.waiting ?? 0;
    const untilTxt = formatHoursUntil(until, nowMs);

    const head = document.createElement("div");
    head.className = "rv-pop-head hrs-pop-head";
    head.append(t("strong", say("hours.workHours")));
    const stateBadge = t(
      "span",
      closed
        ? say("hours.closed")
        : why === "now"
          ? say("hours.openOverride")
          : say("hours.takingWork"),
      {
        className: `hrs-state-pill${closed ? " is-closed" : why === "now" ? " is-open-now" : " is-open"}`,
      },
    );
    head.append(stateBadge);

    const body = document.createElement("div");
    body.className = "hrs-pop-body";

    const statusLine = closed
      ? untilTxt !== ""
        ? why === "now"
          ? say("hours.statusClosedManual", { time: untilTxt })
          : say("hours.statusClosedScheduled", { time: untilTxt })
        : say("hours.notTakingUntilChangedBack")
      : why === "now"
        ? untilTxt !== ""
          ? say("hours.statusOpenOverrideUntil", { time: untilTxt })
          : say("hours.statusOpenOverrideManual")
        : activeView === null
          ? popoverError !== null
            ? say("hours.statusScheduleUnavailable")
            : say("hours.takingWork")
          : activeView.spans.length > 0
            ? say("hours.statusFollowingSchedule", {
                spans: activeView.spans.map(formatSpanShort).join("; "),
              })
            : say("hours.statusAllHours");
    body.append(t("p", statusLine, { className: "hrs-pop-summary" }));

    if (waiting > 0) {
      body.append(
        t("p", say("hours.waitingWhileClosed", { count: waiting }), {
          className: "hrs-pop-waiting",
        }),
      );
    }

    // 3-way segmented mode switch: Close | Normal | Open
    const modeVal = why === "now" ? (closed ? "closed" : "open") : "normal";
    const seg = document.createElement("div");
    seg.className = "hrs-now-seg";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", say("hours.ariaOverrideNow"));
    for (const [key, labelKey] of /** @type {const} */ ([
      ["closed", "hours.btnClose"],
      ["normal", "hours.btnNormal"],
      ["open", "hours.open"],
    ])) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `hrs-seg-btn${modeVal === key ? " is-on" : ""}`;
      b.setAttribute("data-hours-now", key);
      b.setAttribute("aria-pressed", String(modeVal === key));
      b.disabled = savingNow;
      b.textContent = say(labelKey);
      b.addEventListener("click", () => {
        void applyNow(key, null);
      });
      seg.append(b);
    }
    body.append(seg);

    // Quick duration buttons (apply Close or Open for a fixed window)
    const durTarget = modeVal === "open" ? "open" : "closed";
    const durWrap = document.createElement("div");
    durWrap.className = "hrs-dur-wrap";
    durWrap.append(
      t("span", durTarget === "open" ? say("hours.keepOpenFor") : say("hours.closeFor"), {
        className: "hrs-dur-lbl",
      }),
    );
    const durRow = document.createElement("div");
    durRow.className = "hrs-dur-row";
    for (const [durAttr, labelKey, mins, clock] of /** @type {const} */ ([
      ["1h", "hours.dur1h", 60, null],
      ["2h", "hours.dur2h", 120, null],
      ["4h", "hours.dur4h", 240, null],
      ["8h", "hours.dur8h", 480, null],
      ["Until 08:00", "hours.durUntil0800", null, [8, 0]],
    ])) {
      const db = document.createElement("button");
      db.type = "button";
      db.className = "btn-subtle sm hrs-dur-btn";
      db.setAttribute("data-hours-dur", durAttr);
      db.disabled = savingNow;
      db.textContent = say(labelKey);
      db.addEventListener("click", () => {
        const untilIso =
          clock !== null
            ? nextLocalClockIso(clock[0], clock[1], nowFn())
            : new Date(nowFn() + (mins ?? 60) * 60_000).toISOString();
        void applyNow(durTarget, untilIso);
      });
      durRow.append(db);
    }
    durWrap.append(durRow);
    body.append(durWrap);

    // Per-seat still-closed notice (explicitly names seats staying closed after Open)
    const stillClosed = !closed ? stillClosedSeatsAfterOpen(activeView) : [];
    if (stillClosed.length > 0) {
      const box = document.createElement("div");
      box.className = `hrs-still-closed${openNoticeActive ? " is-emphasized" : ""}`;
      box.setAttribute("role", "status");
      box.setAttribute("data-hours-still-closed", "true");
      box.append(
        t(
          "div",
          openNoticeActive ? say("hours.stillClosedAfterOpen") : say("hours.seatsClosedOwnHours"),
          { className: "hrs-still-closed-title" },
        ),
      );
      const ul = document.createElement("ul");
      ul.className = "hrs-still-closed-list";
      for (const s of stillClosed) {
        const seatUntil = formatHoursUntil(s.until, nowMs);
        ul.append(
          t(
            "li",
            seatUntil !== ""
              ? say("hours.seatUntilRow", { line: s.line, seat: s.seat, time: seatUntil })
              : say("hours.seatUntilChangedBackRow", { line: s.line, seat: s.seat }),
            { className: "mono" },
          ),
        );
      }
      box.append(ul);
      body.append(box);
    }

    if (activeView !== null && activeView.ignored.length > 0) {
      const igNote = document.createElement("div");
      igNote.className = "hrs-ignored-note";
      igNote.setAttribute("role", "status");
      igNote.setAttribute("data-hours-ignored-summary", "true");
      const n = activeView.ignored.length;
      igNote.append(
        t("div", say("hours.ignoredPopoverHead", { count: n }), { className: "hrs-ignored-head" }),
      );
      const preview = document.createElement("code");
      preview.className = "hrs-ignored-preview mono";
      preview.textContent = visible(activeView.ignored[0] ?? "");
      igNote.append(preview);
      if (n > 1) {
        igNote.append(
          t("div", say("hours.ignoredMoreInOps", { count: n - 1 }), {
            className: "hrs-ignored-more",
          }),
        );
      }
      body.append(igNote);
    }

    if (activeView !== null && activeView.waiting_long.length > 0) {
      const wl = document.createElement("div");
      wl.className = "hrs-wait-long";
      wl.append(
        t(
          "span",
          say("hours.waitingLongShort", {
            list: activeView.waiting_long.map((w) => `${w.line}:${w.seat} (${w.count})`).join(", "),
          }),
        ),
      );
      body.append(wl);
    }

    if (popoverError !== null) {
      const err = t("p", popoverError, { className: "hrs-err" });
      err.setAttribute("role", "alert");
      body.append(err);
    }

    const foot = document.createElement("div");
    foot.className = "hrs-pop-foot";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.id = "hours-open-ops-btn";
    editBtn.className = "btn-subtle sm";
    editBtn.textContent = say("hours.editInOps");
    editBtn.addEventListener("click", () => {
      closePopover();
      deps.openOpsHours();
    });
    foot.append(editBtn);

    pop.replaceChildren(head, body, foot);
  }

  function renderOpsPanel() {
    const panel = document.getElementById("ops-hours-panel");
    if (panel === null) return;
    if (!supported) {
      panel.hidden = true;
      panel.replaceChildren();
      return;
    }
    panel.hidden = false;
    const nowMs = nowFn();

    // Header
    const head = document.createElement("div");
    head.className = "screen-head hours-ops-head";
    const headLeft = document.createElement("div");
    headLeft.className = "hours-ops-head-left";
    headLeft.append(t("h2", say("hours.opsTitle")));
    const headerSt = formatHoursHeaderState(localSummary, view, nowMs, viewRev);
    headLeft.append(
      t(
        "span",
        headerSt.elevated && headerSt.label !== "" ? headerSt.label : say("hours.takingWork"),
        {
          className: `hrs-state-pill${headerSt.tone === "closed" ? " is-closed" : headerSt.tone === "open-now" ? " is-open-now" : " is-open"}`,
        },
      ),
    );
    const headRight = document.createElement("div");
    headRight.className = "hours-ops-actions";
    const refBtn = document.createElement("button");
    refBtn.type = "button";
    refBtn.id = "hours-refresh-btn";
    refBtn.className = "ic-btn sm";
    refBtn.title = say("hours.refreshTitle");
    refBtn.setAttribute("aria-label", say("hours.refreshAria"));
    refBtn.append(iconEl(document, "refresh", { size: 13 }));
    refBtn.addEventListener("click", () => {
      draftSpansDirty = false;
      void refresh();
    });
    headRight.append(refBtn);
    head.append(headLeft, headRight);

    const body = document.createElement("div");
    body.className = "hours-ops-body";

    if (view === null) {
      if (opsError !== null) {
        const err = t("p", opsError, { className: "hrs-err" });
        err.setAttribute("role", "alert");
        err.setAttribute("data-hours-ops-error", "true");
        body.append(err);
      } else {
        body.append(
          t("p", loading ? say("hours.loading") : say("hours.unavailable"), {
            className: "hint",
          }),
        );
      }
      panel.replaceChildren(head, body);
      return;
    }

    if (view.ignored.length > 0) {
      const igBox = document.createElement("div");
      igBox.className = "hrs-ignored-box";
      igBox.setAttribute("role", "status");
      igBox.setAttribute("data-hours-ignored", "true");
      const n = view.ignored.length;
      igBox.append(
        t("div", say("hours.ignoredOpsHead", { count: n }), { className: "hrs-ignored-head" }),
        t("p", say("hours.ignoredOpsDesc"), { className: "hrs-ignored-desc" }),
      );
      const igList = document.createElement("ul");
      igList.className = "hrs-ignored-list";
      for (const rawEntry of view.ignored) {
        const li = document.createElement("li");
        const code = document.createElement("code");
        code.className = "hrs-ignored-item mono";
        code.textContent = visible(rawEntry);
        li.append(code);
        igList.append(li);
      }
      igBox.append(igList);
      body.append(igBox);
    }

    // Section 1: Computer-level spans
    const spansSec = document.createElement("div");
    spansSec.className = "hrs-section";
    const spansHead = document.createElement("div");
    spansHead.className = "hrs-sec-head";
    spansHead.append(
      t("h3", say("hours.computerScheduleTitle")),
      t("span", say("hours.computerScheduleHint"), { className: "hint" }),
    );
    spansSec.append(spansHead);

    const currentDraft =
      draftSpans ?? view.spans.map((s) => ({ days: [...s.days], from: s.from, to: s.to }));
    const liveSpans = () => draftSpans ?? currentDraft;
    const spansList = document.createElement("div");
    spansList.className = "hrs-spans-list";
    spansList.id = "hours-spans-list";

    const spansActions = document.createElement("div");
    spansActions.className = "hrs-spans-actions";
    const addSpanBtn = document.createElement("button");
    addSpanBtn.type = "button";
    addSpanBtn.id = "hours-add-span-btn";
    addSpanBtn.className = "btn-subtle sm";
    addSpanBtn.disabled = savingSpans || currentDraft.length >= MAX_HOURS_SPANS;
    addSpanBtn.append(iconEl(document, "plus", { size: 12 }), t("span", say("hours.addTimeSpan")));
    addSpanBtn.addEventListener("click", () => {
      draftSpans = [...liveSpans(), { days: [...HOURS_DAYS], from: "22:00", to: "08:00" }];
      draftSpansDirty = true;
      opsError = null;
      renderOpsPanel();
    });

    const saveSpansBtn = document.createElement("button");
    saveSpansBtn.type = "button";
    saveSpansBtn.id = "hours-save-spans-btn";
    saveSpansBtn.className = "btn-gold sm";
    saveSpansBtn.disabled = savingSpans || (!draftSpansDirty && view.ignored.length === 0);
    saveSpansBtn.textContent = savingSpans ? say("hours.saving") : say("hours.saveSchedule");
    saveSpansBtn.addEventListener("click", () => {
      void saveComputerSpans(liveSpans());
    });

    const clearSpansBtn = document.createElement("button");
    clearSpansBtn.type = "button";
    clearSpansBtn.id = "hours-clear-spans-btn";
    clearSpansBtn.className = "btn-subtle sm";
    clearSpansBtn.disabled =
      savingSpans ||
      (view.spans.length === 0 && currentDraft.length === 0 && view.ignored.length === 0);
    clearSpansBtn.textContent = say("hours.clear");
    clearSpansBtn.addEventListener("click", () => {
      void saveComputerSpans([]);
    });

    if (currentDraft.length === 0) {
      spansList.append(
        t("p", say("hours.noClosedHours"), {
          className: "hint hrs-empty",
        }),
      );
    } else {
      currentDraft.forEach((sp, idx) => {
        spansList.append(
          renderSpanEditorRow(sp, {
            disabled: savingSpans,
            onTimeChange: (next) => {
              const base = liveSpans();
              draftSpans = base.map((x, i) => (i === idx ? next : x));
              draftSpansDirty = true;
              opsError = null;
              saveSpansBtn.disabled = savingSpans;
              clearSpansBtn.disabled = savingSpans;
              const errNode = panel.querySelector('[data-hours-ops-error="true"]');
              if (errNode !== null) errNode.remove();
            },
            onChange: (next) => {
              const base = liveSpans();
              draftSpans = base.map((x, i) => (i === idx ? next : x));
              draftSpansDirty = true;
              opsError = null;
              renderOpsPanel();
            },
            onRemove: () => {
              draftSpans = liveSpans().filter((_, i) => i !== idx);
              draftSpansDirty = true;
              opsError = null;
              renderOpsPanel();
            },
          }),
        );
      });
    }
    spansSec.append(spansList);

    spansActions.append(addSpanBtn, saveSpansBtn, clearSpansBtn);
    if (currentDraft.length >= MAX_HOURS_SPANS) {
      const lim = t("span", say("hours.limitReached", { max: MAX_HOURS_SPANS }), {
        className: "hrs-span-limit",
      });
      lim.setAttribute("data-hours-span-limit", "true");
      spansActions.append(lim);
    }
    spansSec.append(spansActions);

    // Section 2: Scope & privacy switches (room for #1195 `sources` beside `own_seats`)
    const flagsSec = document.createElement("div");
    flagsSec.className = "hrs-section hrs-flags-sec";
    flagsSec.append(t("h3", say("hours.scopeHeading")));

    const flagsGrid = document.createElement("div");
    flagsGrid.className = "hrs-flags-grid";

    /**
     * @param {"own_seats" | "sources" | "tell_others"} key
     * @param {string} id
     * @param {string} title
     * @param {string} desc
     * @param {boolean} checked
     */
    const mkFlagRow = (key, id, title, desc, checked) => {
      const lbl = document.createElement("label");
      lbl.className = `hrs-flag-card${checked ? " is-on" : ""}`;
      lbl.setAttribute("data-hours-flag", key);
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.id = id;
      chk.checked = checked;
      chk.disabled = savingFlag !== null;
      chk.addEventListener("change", () => {
        void saveFlag(key, chk.checked);
      });
      const copy = document.createElement("div");
      copy.className = "hrs-flag-copy";
      copy.append(
        t("span", title, { className: "hrs-flag-title" }),
        t("span", desc, { className: "hrs-flag-desc" }),
      );
      lbl.append(chk, copy);
      return lbl;
    };

    const scopeRow = document.createElement("div");
    scopeRow.className = "hrs-scope-pair";
    scopeRow.append(
      mkFlagRow(
        "own_seats",
        "hours-own-seats-toggle",
        view.sources === null ? say("hours.flagOwnAndSourcesTitle") : say("hours.flagOwnTitle"),
        view.sources === null ? say("hours.flagOwnAndSourcesDesc") : say("hours.flagOwnDesc"),
        view.own_seats,
      ),
    );
    if (view.sources !== null) {
      scopeRow.append(
        mkFlagRow(
          "sources",
          "hours-sources-toggle",
          say("hours.flagSourcesTitle"),
          say("hours.flagSourcesDesc"),
          view.sources,
        ),
      );
    }

    flagsGrid.append(
      scopeRow,
      mkFlagRow(
        "tell_others",
        "hours-tell-others-toggle",
        say("hours.flagTellOthersTitle"),
        say("hours.flagTellOthersDesc"),
        view.tell_others,
      ),
    );
    flagsSec.append(flagsGrid);

    if (opsError !== null) {
      const err = t("p", opsError, { className: "hrs-err" });
      err.setAttribute("role", "alert");
      err.setAttribute("data-hours-ops-error", "true");
      flagsSec.append(err);
    }

    // Section 3: Per-seat overrides (sends strictly { line, seat, spans })
    const seatsSec = document.createElement("div");
    seatsSec.className = "hrs-section hrs-seats-sec";
    const seatsHead = document.createElement("div");
    seatsHead.className = "hrs-sec-head";
    seatsHead.append(
      t("h3", say("hours.perSeatHeading")),
      t("span", say("hours.perSeatHint"), { className: "hint" }),
    );
    seatsSec.append(seatsHead);

    const seatsList = document.createElement("div");
    seatsList.className = "hrs-seats-list";
    if (view.seats.length === 0) {
      seatsList.append(t("p", say("hours.noSeatOverrides"), { className: "hint hrs-empty" }));
    } else {
      for (const s of view.seats) {
        const card = document.createElement("div");
        card.className = `hrs-seat-card${s.closed ? " is-closed" : ""}`;
        card.setAttribute("data-hours-seat", `${s.line}:${s.seat}`);
        const info = document.createElement("div");
        info.className = "hrs-seat-info";
        const topRow = document.createElement("div");
        topRow.className = "hrs-seat-top";
        topRow.append(t("span", `${s.line}:${s.seat}`, { className: "mono hrs-seat-name" }));
        if (s.closed) {
          const untilTxt = formatHoursUntil(s.until, nowMs);
          topRow.append(
            t(
              "span",
              untilTxt !== "" ? say("hours.closedUntil", { time: untilTxt }) : say("hours.closed"),
              {
                className: "hrs-state-pill is-closed",
              },
            ),
          );
        } else {
          topRow.append(t("span", say("hours.open"), { className: "hrs-state-pill is-open" }));
        }
        info.append(
          topRow,
          t("div", s.spans.map(formatSpanShort).join(" · "), { className: "hrs-seat-spans" }),
        );

        const acts = document.createElement("div");
        acts.className = "hrs-seat-acts";
        const editSeatBtn = document.createElement("button");
        editSeatBtn.type = "button";
        editSeatBtn.className = "btn-subtle sm";
        editSeatBtn.textContent = say("hours.edit");
        editSeatBtn.disabled = savingSeat;
        editSeatBtn.addEventListener("click", () => {
          seatDraft = {
            line: s.line,
            seat: s.seat,
            spans: s.spans.map((x) => ({ days: [...x.days], from: x.from, to: x.to })),
            isNew: false,
          };
          seatError = null;
          renderOpsPanel();
        });
        const clearSeatBtn = document.createElement("button");
        clearSeatBtn.type = "button";
        clearSeatBtn.className = "btn-subtle sm";
        clearSeatBtn.setAttribute("data-hours-seat-clear", `${s.line}:${s.seat}`);
        clearSeatBtn.textContent = say("hours.clear");
        clearSeatBtn.disabled = savingSeat;
        clearSeatBtn.addEventListener("click", () => {
          void saveSeatSpans(s.line, s.seat, []);
        });
        acts.append(editSeatBtn, clearSeatBtn);
        card.append(info, acts);
        seatsList.append(card);
      }
    }
    seatsSec.append(seatsList);

    const existingSeatKeys = new Set(view.seats.map((s) => `${s.line}:${s.seat}`));
    const knownSeats = deps.listLocalSeats?.() ?? [];
    const availableSeats = knownSeats.filter((k) => !existingSeatKeys.has(`${k.line}:${k.seat}`));
    if (seatDraft !== null && seatDraft.isNew && knownSeats.length > 0) {
      if (availableSeats.length === 0) {
        seatDraft = null;
      } else if (
        !availableSeats.some((k) => k.line === seatDraft?.line && k.seat === seatDraft?.seat)
      ) {
        const nextSeat = availableSeats[0];
        if (nextSeat !== undefined) {
          seatDraft = { ...seatDraft, line: nextSeat.line, seat: nextSeat.seat };
        }
      }
    }

    if (seatDraft !== null) {
      const draft = seatDraft;
      const editor = document.createElement("div");
      editor.className = "hrs-seat-editor";
      editor.id = "hours-seat-editor";

      const targetRow = document.createElement("div");
      targetRow.className = "hrs-seat-target-row";
      if (draft.isNew && availableSeats.length > 0) {
        const pick = document.createElement("select");
        pick.id = "hours-seat-select";
        pick.className = "hrs-seat-select mono";
        pick.setAttribute("aria-label", say("hours.ariaChooseSeat"));
        const curVal = `${draft.line}:${draft.seat}`;
        for (const ks of availableSeats) {
          const opt = document.createElement("option");
          const val = `${ks.line}:${ks.seat}`;
          opt.value = val;
          opt.textContent = val;
          if (val === curVal) opt.selected = true;
          pick.append(opt);
        }
        pick.addEventListener("change", () => {
          const [ln = "", st = ""] = pick.value.split(":");
          const latest = seatDraft ?? draft;
          seatDraft = { ...latest, line: ln, seat: st };
          seatError = null;
          renderOpsPanel();
        });
        targetRow.append(t("span", say("hours.seat"), { className: "hrs-time-lbl" }), pick);
      } else {
        const lineInp = document.createElement("input");
        lineInp.type = "text";
        lineInp.id = "hours-seat-line-input";
        lineInp.className = "hrs-seat-input mono";
        lineInp.placeholder = say("hours.phLine");
        lineInp.value = draft.line;
        lineInp.disabled = !draft.isNew || savingSeat;
        lineInp.setAttribute("aria-label", say("hours.ariaLineName"));
        lineInp.addEventListener("input", () => {
          const latest = seatDraft ?? draft;
          seatDraft = { ...latest, line: lineInp.value.trim() };
        });
        const seatInp = document.createElement("input");
        seatInp.type = "text";
        seatInp.id = "hours-seat-name-input";
        seatInp.className = "hrs-seat-input mono";
        seatInp.placeholder = say("hours.phSeat");
        seatInp.value = draft.seat;
        seatInp.disabled = !draft.isNew || savingSeat;
        seatInp.setAttribute("aria-label", say("hours.ariaSeatName"));
        seatInp.addEventListener("input", () => {
          const latest = seatDraft ?? draft;
          seatDraft = { ...latest, seat: seatInp.value.trim() };
        });
        targetRow.append(
          t("span", say("hours.seat"), { className: "hrs-time-lbl" }),
          lineInp,
          t("span", ":", { className: "mono" }),
          seatInp,
        );
      }
      editor.append(targetRow);

      const foot = document.createElement("div");
      foot.className = "hrs-spans-actions";
      const addRowBtn = document.createElement("button");
      addRowBtn.type = "button";
      addRowBtn.className = "btn-subtle sm";
      addRowBtn.disabled = savingSeat || draft.spans.length >= MAX_HOURS_SPANS;
      addRowBtn.textContent = say("hours.addSpanShort");
      addRowBtn.addEventListener("click", () => {
        const latest = seatDraft ?? draft;
        seatDraft = {
          ...latest,
          spans: [...latest.spans, { days: [...HOURS_DAYS], from: "22:00", to: "08:00" }],
        };
        renderOpsPanel();
      });
      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "hours-seat-save-btn";
      saveBtn.className = "btn-gold sm";
      saveBtn.disabled = savingSeat;
      saveBtn.textContent = savingSeat ? say("hours.saving") : say("hours.saveSeatHours");
      saveBtn.addEventListener("click", () => {
        const latest = seatDraft ?? draft;
        void saveSeatSpans(latest.line, latest.seat, latest.spans, { isNew: latest.isNew });
      });
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-subtle sm";
      cancelBtn.disabled = savingSeat;
      cancelBtn.textContent = say("hours.cancel");
      cancelBtn.addEventListener("click", () => {
        seatDraft = null;
        seatError = null;
        renderOpsPanel();
      });
      foot.append(addRowBtn, saveBtn, cancelBtn);

      const sList = document.createElement("div");
      sList.className = "hrs-spans-list";
      draft.spans.forEach((sp, idx) => {
        sList.append(
          renderSpanEditorRow(sp, {
            disabled: savingSeat,
            onTimeChange: (next) => {
              const latest = seatDraft ?? draft;
              seatDraft = {
                ...latest,
                spans: latest.spans.map((x, i) => (i === idx ? next : x)),
              };
              seatError = null;
              saveBtn.disabled = savingSeat;
              const errNode = editor.querySelector('[data-hours-seat-error="true"]');
              if (errNode !== null) errNode.remove();
            },
            onChange: (next) => {
              const latest = seatDraft ?? draft;
              seatDraft = {
                ...latest,
                spans: latest.spans.map((x, i) => (i === idx ? next : x)),
              };
              seatError = null;
              renderOpsPanel();
            },
            onRemove: () => {
              const latest = seatDraft ?? draft;
              seatDraft = { ...latest, spans: latest.spans.filter((_, i) => i !== idx) };
              seatError = null;
              renderOpsPanel();
            },
          }),
        );
      });
      editor.append(sList);

      if (seatError !== null) {
        const err = t("p", seatError, { className: "hrs-err" });
        err.setAttribute("role", "alert");
        err.setAttribute("data-hours-seat-error", "true");
        editor.append(err);
      }

      if (draft.spans.length >= MAX_HOURS_SPANS) {
        const lim = t("span", say("hours.limitReached", { max: MAX_HOURS_SPANS }), {
          className: "hrs-span-limit",
        });
        lim.setAttribute("data-hours-span-limit", "true");
        foot.append(lim);
      }
      editor.append(foot);
      seatsSec.append(editor);
    } else if (knownSeats.length > 0 && availableSeats.length === 0) {
      const allDone = t("p", say("hours.allSeatsConfigured"), { className: "hint hrs-empty" });
      allDone.setAttribute("data-hours-all-seats-configured", "true");
      seatsSec.append(allDone);
    } else {
      const addSeatBtn = document.createElement("button");
      addSeatBtn.type = "button";
      addSeatBtn.id = "hours-add-seat-btn";
      addSeatBtn.className = "btn-subtle sm";
      addSeatBtn.append(
        iconEl(document, "plus", { size: 12 }),
        t("span", say("hours.addSeatOverride")),
      );
      addSeatBtn.addEventListener("click", () => {
        const freshKnown = deps.listLocalSeats?.() ?? [];
        const existing = new Set((view?.seats ?? []).map((s) => `${s.line}:${s.seat}`));
        const avail = freshKnown.filter((k) => !existing.has(`${k.line}:${k.seat}`));
        if (freshKnown.length > 0 && avail.length === 0) {
          renderOpsPanel();
          return;
        }
        const first = avail[0];
        seatDraft = {
          line: first?.line ?? String(page.line ?? ""),
          seat: first?.seat ?? "",
          spans: [{ days: [...HOURS_DAYS], from: "22:00", to: "08:00" }],
          isNew: true,
        };
        seatError = null;
        renderOpsPanel();
      });
      seatsSec.append(addSeatBtn);
    }

    if (view.waiting_long.length > 0) {
      const wl = document.createElement("div");
      wl.className = "hrs-wait-long";
      wl.append(
        t(
          "span",
          say("hours.waitingOver7Days", {
            list: view.waiting_long.map((w) => `${w.line}:${w.seat} (${w.count})`).join(", "),
          }),
        ),
      );
      body.append(wl);
    }

    body.append(spansSec, flagsSec, seatsSec);
    panel.replaceChildren(head, body);
  }

  function renderAll() {
    renderHeaderButton();
    if (page.hoursPopoverOpen) renderPopover();
    renderOpsPanel();
  }

  function focusPanel() {
    const panel = document.getElementById("ops-hours-panel");
    if (panel === null || panel.hidden) return;
    if (typeof panel.scrollIntoView === "function") {
      panel.scrollIntoView({ behavior: "auto", block: "start" });
    }
  }

  return {
    isSupported,
    isPopoverOpen,
    currentView,
    hoursSourcesHeld,
    applyLocalHours,
    refresh,
    togglePopover,
    closePopover,
    renderHeaderButton,
    renderPopover,
    renderOpsPanel,
    renderAll,
    focusPanel,
    hideAll,
    applyNow,
    saveComputerSpans,
    saveFlag,
    saveSeatSpans,
  };
}
