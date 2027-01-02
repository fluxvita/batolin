// A line's wake-ups used up, said at its top (spec §4.10, #702): which limit, and when the first
// comes back. What is left of the limits is on every state object (4.14 `usage`), but no event
// says that it changed: it is asked for again (status.get) when a message is held back by one
// (`limited` in the run log), when the first wake-up is due back, and every WAKES_POLL_MS.
//
// The limits are counted on each computer by itself: this is about the sessions on this one.

import { getLanguage } from "./i18n.js";
import { textElement, visible } from "./text.js";
import { t as say } from "./words-chrome.js";

export const WAKES_POLL_MS = 60_000;
/** Several messages held back at once are one question. */
const SOON_MS = 500;
/** The seats named; of more, how many. */
const SEATS_NAMED = 3;

/** @typedef {{ limit: string, left: number, max?: number, resets_at?: string | null }} Use */

/** @param {Use | undefined} u */
function usedUp(u) {
  // A limit of 0 is set by a person so that nothing wakes: not something running out (4.10).
  return u !== undefined && typeof u.max === "number" && u.max > 0 && u.left <= 0;
}

/**
 * When it comes back, in this computer's time; the day too when it is not today.
 * @param {string | null | undefined} at @param {number} now
 */
function clock(at, now) {
  const ms = typeof at === "string" ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === new Date(now).toDateString() ? time : say("wakes.tomorrow", { time });
}

/**
 * What to say at the top of a line whose wake-ups are used up: one text per limit; none while
 * there are some. A seat's own limit counts only while messages wait for that seat.
 * @param {Iterable<Record<string, unknown>>} objects the line's state objects (status.get)
 * @param {number} now
 * @returns {{ texts: string[], next: number | null }} `next`: when the first comes back
 */
export function wakesUsedUp(objects, now) {
  /** @type {Use | null} */
  let day = null;
  /** @type {Use | null} */
  let external = null;
  /** @type {{ seat: string, use: Use }[]} */
  const seats = [];
  for (const o of objects) {
    const usage = /** @type {Use[]} */ (Array.isArray(o["usage"]) ? o["usage"] : []);
    const of = (/** @type {string} */ limit) => usage.find((u) => u.limit === limit);
    const [d, x, h] = [of("line_day"), of("line_external_day"), of("seat_hour")];
    if (d !== undefined && usedUp(d)) day = d;
    if (x !== undefined && usedUp(x)) external = x;
    if (h !== undefined && usedUp(h) && Number(o["undelivered"] ?? 0) > 0) {
      seats.push({ seat: String(o["seat"]), use: h });
    }
  }
  const sep = getLanguage() === "zh" ? "" : " ";
  /** @param {string} main @param {string | null | undefined} at @param {string} limit */
  const combine = (main, at, limit) => {
    const when = clock(at, now);
    const tail = when === null ? "" : `${sep}${say("wakes.returnFrom", { when })}`;
    return `${main}${tail}${sep}${say("wakes.limitRule", { limit })}`;
  };
  /** @type {string[]} */
  const texts = [];
  /** @type {Use[]} */
  const said = [];
  if (day !== null) {
    said.push(day);
    texts.push(combine(say("wakes.lineDay", { max: day.max ?? 0 }), day.resets_at, "line_day"));
  } else {
    // The line's day used up, nothing wakes at all: the finer limits would only add words.
    if (external !== null) {
      said.push(external);
      texts.push(
        combine(
          say("wakes.lineExternalDay", { max: external.max ?? 0 }),
          external.resets_at,
          "line_external_day",
        ),
      );
    }
    if (seats.length > 0) {
      seats.sort((a, b) => a.seat.localeCompare(b.seat));
      const uses = seats.map((s) => s.use);
      said.push(...uses);
      const listSep = getLanguage() === "zh" ? "、" : ", ";
      const names = seats.slice(0, SEATS_NAMED).map((s) => `@${visible(s.seat)}`);
      const more = seats.length - names.length;
      const first = uses
        .map((u) => u.resets_at)
        .filter((at) => typeof at === "string")
        .sort()[0];
      const main =
        more > 0
          ? say("wakes.seatHourMore", { seats: names.join(listSep), count: more })
          : say("wakes.seatHour", { seats: names.join(listSep) });
      texts.push(combine(main, first, "seat_hour"));
    }
  }
  const times = said.map((u) => Date.parse(u.resets_at ?? "")).filter((ms) => Number.isFinite(ms));
  return { texts, next: times.length === 0 ? null : Math.min(...times) };
}

/**
 * Keeps the note at the top of the line shown.
 * @param {{
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   box: HTMLElement,
 *   line: () => string | null,
 *   connected: () => boolean,
 *   now?: () => number,
 * }} deps
 */
export function createWakesNote(deps) {
  const now = deps.now ?? Date.now;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null;
  let dueAt = 0;
  let asked = 0;

  /** @param {number} ms */
  function within(ms) {
    const at = now() + ms;
    if (timer !== null && dueAt <= at) return;
    if (timer !== null) clearTimeout(timer);
    dueAt = at;
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, ms);
  }

  /** @param {string[]} texts */
  function show(texts) {
    const key = texts.join("\n");
    if (deps.box.dataset["said"] === key) return;
    deps.box.dataset["said"] = key;
    deps.box.hidden = texts.length === 0;
    deps.box.replaceChildren(...texts.map((text) => textElement(document, "p", text)));
  }

  /** Asks what is left on the line shown now, and says it. */
  async function refresh() {
    const line = deps.line();
    const mine = ++asked;
    if (line === null || !deps.connected()) return;
    const r = await deps.ask("status.get", {}, line);
    // Another line, or a later question, meanwhile: that one says it.
    if (mine !== asked || line !== deps.line()) return;
    let wait = WAKES_POLL_MS;
    if (r.ok && Array.isArray(r.result)) {
      const { texts, next } = wakesUsedUp(r.result, now());
      show(texts);
      if (next !== null) wait = Math.min(wait, Math.max(next - now(), 0) + 1_000);
    }
    within(wait);
  }

  return {
    refresh,
    /** Another line is shown: nothing of the one before is said of it. */
    lineChanged() {
      show([]);
      void refresh();
    },
    /** @param {Record<string, unknown>} record a run log record of the line shown, just come */
    onRecord(record) {
      if (record["type"] === "limited") within(SOON_MS);
    },
  };
}
