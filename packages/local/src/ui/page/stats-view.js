// Message delivery & work-time statistics on the page (spec §4.12, §4.13, §4.14 `log.stats`, #897):
//   - Reads `log.stats` (`{ from }`) for the active line in Ops (`1h` / `24h` / `7d`) and for an
//     open local seat in Seat Drawer -> Overview (`24h` one-row summary jumping to `Ops -> Stats`).
//   - Keeps `while free` (batolin's own delivery speed, noting `gather_ms` intentional batching),
//     `waited for a turn` (intentional §4.6 wait, never mixed into slowness), and `answered in`
//     (work time to first `reply_to`) visually and numerically separate.
//   - Never displays message text, never estimates missing figures (`null` -> `-`, zero bar),
//     always states the real `from` horizon on this computer's log, and renders `{ kind: "others" }`
//     strictly as `"other people's seats"` without naming or counting collaborators' seats.
// Pure DOM / SVG construction only; 100% CSP safe (`style-src 'self'`).

import { isSeat } from "./graph.js";
import { isSeatHere } from "./not-delivered.js";
import { textElement, visible } from "./text.js";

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

/** @type {readonly { id: "1h" | "24h" | "7d", label: string, spanLabel: string, ms: number }[]} */
export const STATS_WINDOWS = [
  { id: "1h", label: "1h", spanLabel: "1 hour", ms: HOUR_MS },
  { id: "24h", label: "24h", spanLabel: "24 hours", ms: DAY_MS },
  { id: "7d", label: "7d", spanLabel: "7 days", ms: 7 * DAY_MS },
];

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
 * Validates and normalizes a `log.stats` response (spec §4.14, #897).
 * Returns `null` when the payload does not match the wire contract.
 * @param {unknown} raw
 * @returns {NormalizedLogStats | null}
 */
export function normalizeLogStats(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  if (typeof obj["line"] !== "string" || obj["line"] === "") return null;
  if (typeof obj["from"] !== "string" || Number.isNaN(Date.parse(obj["from"]))) return null;
  if (typeof obj["to"] !== "string" || Number.isNaN(Date.parse(obj["to"]))) return null;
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
    from: obj["from"],
    to: obj["to"],
    gather_ms: obj["gather_ms"],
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
 * Formats a duration in milliseconds into at most two significant figures, matching `took()` in
 * `cli/commands/stats.ts` (`0 s`, `1.6 s`, `48 s`, `6 min`, `1 h`, `3 d`, or `-` when `null`).
 * @param {number | null | undefined} ms
 * @returns {string}
 */
export function formatStatsTook(ms) {
  if (ms === null || ms === undefined || typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
    return "-";
  }
  if (ms < 9_950) return `${Math.round(ms / 100) / 10} s`;
  if (ms < 59_500) return `${Math.round(ms / 1000)} s`;
  if (ms < 59.5 * MINUTE_MS) return `${Math.round(ms / MINUTE_MS)} min`;
  if (ms < 47.5 * HOUR_MS) return `${Math.round(ms / HOUR_MS)} h`;
  return `${Math.round(ms / DAY_MS)} d`;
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
  if (party.kind === "others") return "other people's seats";
  if (party.kind === "person") return "you";
  if (party.kind === "source") return `${visible(party.name ?? "?")} (a source)`;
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
    reasons.push(`${s.otherwise.not_open} waited for its session to be open`);
  }
  if (s.otherwise.failed > 0) {
    reasons.push(`${s.otherwise.failed} could not be put into its session at first`);
  }
  if (s.otherwise.limited > 0) {
    reasons.push(`${s.otherwise.limited} waited for a usage limit`);
  }
  if (s.urgent > 0) reasons.push(`${s.urgent} urgent`);
  if (s.along > 0) reasons.push(`${s.along} went along with others`);
  if (s.unclear > 0) reasons.push(`${s.unclear} no longer known`);
  const total =
    s.otherwise.not_open +
    s.otherwise.failed +
    s.otherwise.limited +
    s.urgent +
    s.along +
    s.unclear;
  if (total <= 0) return null;
  return `@${visible(s.seat)}: ${total} more ${total === 1 ? "was" : "were"} not timed: ${reasons.join(", ")}.`;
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
  if (nd.rejected > 0) parts.push(`${nd.rejected} refused`);
  if (nd.expired > 0) parts.push(`${nd.expired} expired`);
  if (nd.not_sent > 0) parts.push(`${nd.not_sent} not sent to the hub`);
  if (nd.failed > 0) parts.push(`${nd.failed} could not be put into the session`);
  if (nd.dropped > 0) parts.push(`${nd.dropped} taken out by you`);
  const total = nd.rejected + nd.expired + nd.dropped + nd.not_sent + nd.failed;
  if (total <= 0) return null;
  return {
    total,
    text: `not delivered: ${total} (${parts.join(", ")})`,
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
        ? `${formatStatsTook(row.free.half)} (9 in 10: ${formatStatsTook(row.free.most)})`
        : formatStatsTook(row.free.half);
  const turnText = row.turn.half !== null ? formatStatsTook(row.turn.half) : null;
  const answeredText =
    row.answered.half === null
      ? "-"
      : row.answered.most !== null
        ? `${formatStatsTook(row.answered.half)} (9 in 10: ${formatStatsTook(row.answered.most)})`
        : formatStatsTook(row.answered.half);
  return {
    seat: row.seat,
    received: row.received,
    sent: row.sent,
    freeText,
    turnText,
    answeredText,
    fromMoment,
    clamped,
  };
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
  const svg = /** @type {SVGSVGElement} */ (doc.createElementNS(SVG_NS, "svg"));
  svg.setAttribute("viewBox", "0 0 100 8");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `stats-range-svg is-${tone}`);
  svg.setAttribute("data-half-ms", String(times.half));

  const track = doc.createElementNS(SVG_NS, "rect");
  track.setAttribute("class", "stats-range-track");
  track.setAttribute("x", "0");
  track.setAttribute("y", "2");
  track.setAttribute("width", "100");
  track.setAttribute("height", "4");
  track.setAttribute("rx", "2");
  svg.append(track);

  if (times.most !== null) {
    const mostPct = Math.max(halfPct, Math.min(100, Math.round((times.most / denom) * 100)));
    svg.setAttribute("data-most-ms", String(times.most));
    const tail = doc.createElementNS(SVG_NS, "rect");
    tail.setAttribute("class", "stats-range-most");
    tail.setAttribute("x", "0");
    tail.setAttribute("y", "2");
    tail.setAttribute("width", String(mostPct));
    tail.setAttribute("height", "4");
    tail.setAttribute("rx", "2");
    svg.append(tail);
  }

  const med = doc.createElementNS(SVG_NS, "rect");
  med.setAttribute("class", "stats-range-half");
  med.setAttribute("x", "0");
  med.setAttribute("y", "2");
  med.setAttribute("width", String(halfPct));
  med.setAttribute("height", "4");
  med.setAttribute("rx", "2");
  svg.append(med);

  const tick = doc.createElementNS(SVG_NS, "rect");
  tick.setAttribute("class", "stats-range-tick");
  tick.setAttribute("x", String(Math.max(0, Math.min(98, halfPct - 1))));
  tick.setAttribute("y", "0.5");
  tick.setAttribute("width", "2");
  tick.setAttribute("height", "7");
  tick.setAttribute("rx", "1");
  svg.append(tick);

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
  const svg = /** @type {SVGSVGElement} */ (doc.createElementNS(SVG_NS, "svg"));
  svg.setAttribute("viewBox", "0 0 100 6");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", cls);

  const track = doc.createElementNS(SVG_NS, "rect");
  track.setAttribute("class", "stats-prop-track");
  track.setAttribute("x", "0");
  track.setAttribute("y", "1");
  track.setAttribute("width", "100");
  track.setAttribute("height", "4");
  track.setAttribute("rx", "2");
  svg.append(track);

  if (pct > 0) {
    const fill = doc.createElementNS(SVG_NS, "rect");
    fill.setAttribute("class", "stats-prop-fill");
    fill.setAttribute("x", "0");
    fill.setAttribute("y", "1");
    fill.setAttribute("width", String(pct));
    fill.setAttribute("height", "4");
    fill.setAttribute("rx", "2");
    svg.append(fill);
  }
  return svg;
}

/**
 * Renders the Ops `Stats` panel body and scope subtitle from normalized state.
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
    /** @type {{ className?: string, multiline?: boolean }} */ o,
  ) => textElement(doc, tag, text, o);

  const win = STATS_WINDOWS.find((w) => w.id === state.windowId) ?? STATS_WINDOWS[1];
  const spanLabel = win?.spanLabel ?? "24 hours";
  const spanMs = win?.ms ?? DAY_MS;

  if (state.unsupported) {
    if (els.scopeEl !== null) els.scopeEl.textContent = "seats on this computer";
    els.bodyEl.replaceChildren(t("p", STATS_UNSUPPORTED_NOTE, { className: "hint stats-empty" }));
    return;
  }

  if (state.errorText !== null) {
    if (els.scopeEl !== null) els.scopeEl.textContent = "seats on this computer";
    els.bodyEl.replaceChildren(t("p", state.errorText, { className: "error stats-empty" }));
    return;
  }

  if (state.stats === null) {
    if (els.scopeEl !== null) els.scopeEl.textContent = "seats on this computer";
    els.bodyEl.replaceChildren(
      t("p", state.loading ? "Loading statistics…" : "No statistics loaded yet.", {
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
      `line ${stats.line}, the last ${spanLabel}, seats on this computer${fromText ? ` · from ${fromText}` : ""}`,
    );
  }

  /** @type {HTMLElement[]} */
  const children = [];
  if (clamped && fromText !== "") {
    const keptEl = t("p", `The log goes back to ${fromText} only: no more is counted.`, {
      className: "stats-kept-banner",
    });
    keptEl.setAttribute("role", "status");
    children.push(keptEl);
  }

  const activeSeats = stats.seats.filter((s) => s.received > 0 || s.sent > 0);
  const lostSummary = formatNotDeliveredSummary(stats.not_delivered);

  if (activeSeats.length === 0 && stats.pairs.length === 0 && lostSummary === null) {
    children.push(
      t(
        "p",
        `line ${stats.line}, the last ${spanLabel}: no messages to or from seats on this computer.`,
        { className: "hint stats-empty" },
      ),
    );
    els.bodyEl.replaceChildren(...children);
    return;
  }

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
    const thSeat = t("th", "Seat", { className: "stats-th-seat" });
    thSeat.setAttribute("rowspan", "2");
    const thVol = t("th", "Messages", { className: "stats-th-vol" });
    thVol.setAttribute("colspan", "2");
    const thFree = t("th", "While free", { className: "stats-th-group is-free-col" });
    thFree.setAttribute("colspan", "2");
    thFree.title = "batolin's own delivery speed when the recipient seat was idle";
    const thTurn = t("th", "Waited for a turn", { className: "stats-th-group is-turn-col" });
    thTurn.setAttribute("colspan", "2");
    thTurn.title = "Kept on purpose until an active turn ended (not slowness)";
    const thWork = t("th", "Answered in", { className: "stats-th-group is-work-col" });
    thWork.setAttribute("colspan", "2");
    thWork.title = "Work time from delivery to the seat's first reply_to answer";
    hr1.append(thSeat, thVol, thFree, thTurn, thWork);

    const hr2 = doc.createElement("tr");
    hr2.className = "stats-subhead-row";
    hr2.append(
      t("th", "received", { className: "stats-th-num" }),
      t("th", "sent", { className: "stats-th-num" }),
      t("th", "half within", { className: "stats-th-num is-free-col" }),
      t("th", "9 in 10", { className: "stats-th-num is-free-col" }),
      t("th", "half within", { className: "stats-th-num is-turn-col" }),
      t("th", "9 in 10", { className: "stats-th-num is-turn-col" }),
      t("th", "half within", { className: "stats-th-num is-work-col" }),
      t("th", "9 in 10", { className: "stats-th-num is-work-col" }),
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
    for (const s of activeSeats) {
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
      seatCell.append(createProportionSvg(doc, s.received + s.sent, maxVolume, "stats-vol-svg"));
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
    }

    table.append(thead, tbody);
    wrap.append(table);
    children.push(wrap);

    const notes = doc.createElement("div");
    notes.className = "stats-notes";
    notes.append(
      t(
        "p",
        `while free: how fast batolin is; ${formatStatsTook(stats.gather_ms)} of it is kept on purpose, for more to go along.`,
        { className: "stats-note-speed" },
      ),
    );
    if (anyDash) {
      notes.append(t("p", "-: too few messages to say.", { className: "hint stats-note-few" }));
    }
    for (const s of activeSeats) {
      const untimed = formatSeatUntimedNote(s);
      if (untimed !== null) {
        notes.append(t("p", untimed, { className: "hint stats-note-untimed" }));
      }
    }
    children.push(notes);
  } else {
    children.push(
      t("p", "No messages to or from seats on this computer in this window.", {
        className: "hint stats-empty",
      }),
    );
  }

  if (stats.pairs.length > 0 || lostSummary !== null) {
    const bottom = doc.createElement("div");
    bottom.className = "stats-bottom-grid";

    if (stats.pairs.length > 0) {
      const pairsBox = doc.createElement("div");
      pairsBox.className = "stats-pairs-box";
      const head = doc.createElement("div");
      head.className = "stats-sub-head";
      head.append(t("h3", "Who wrote to whom", { className: "stats-sub-title" }));
      if (stats.pairs_more > 0) {
        head.append(t("span", `and ${stats.pairs_more} more`, { className: "badge-muted mono" }));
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
        t("h3", "Not delivered", { className: "stats-sub-title" }),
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
      const active = btn.getAttribute("data-stats-win") === windowId;
      btn.classList.toggle("is-on", active);
      btn.setAttribute("aria-selected", String(active));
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

    const r = await deps.ask("log.stats", { from }, line);
    if (mySeq !== reqSeq || deps.page.line !== line || windowId !== requestedWindow) return;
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
      errorText = "Unrecognized log.stats response.";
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
    const sig = JSON.stringify([line, summary]);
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
        ? `Last 24h (from ${summary.fromMoment})`
        : "Last 24h";
    const parts = [
      `${summary.received} received · ${summary.sent} sent`,
      `while free ${summary.freeText}`,
      ...(summary.turnText !== null ? [`waited for a turn ${summary.turnText}`] : []),
      `answered in ${summary.answeredText}`,
    ];
    copy.append(
      t("span", spanTag, { className: "drawer-subhead drawer-stats-window" }),
      t("span", parts.join(" · "), { className: "drawer-stats-figures mono" }),
    );

    const jumpBtn = doc.createElement("button");
    jumpBtn.type = "button";
    jumpBtn.id = "drawer-open-stats-btn";
    jumpBtn.className = "btn-subtle sm drawer-stats-jump";
    jumpBtn.textContent = "Stats in Ops";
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
