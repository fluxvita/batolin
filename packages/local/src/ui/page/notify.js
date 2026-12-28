// Pure workflow state helpers for snooze, decision history, and live notification nudges.
// Pure DOM nodes only; 100% CSP safe.

import { iconEl } from "./icons.js";
import { makeLiquidMorphSvg } from "./motion.js";
import { textElement, visible } from "./text.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/** @typedef {"gov" | "seat" | "snooze"} HistoryKind */

/**
 * @typedef {{
 *   id: string,
 *   ts: number,
 *   kind: HistoryKind,
 *   line: string,
 *   seat: string,
 *   summary: string,
 *   blockerKey?: string,
 *   threadId?: string,
 * }} DecisionHistoryEntry
 */

export const DEFAULT_SNOOZE_MS = 15 * 60_000;
export const MAX_HISTORY_ENTRIES = 60;
export const MAX_SEEN_NUDGE_KEYS = 250;
export const HISTORICAL_NUDGE_GRACE_MS = 10_000;

/**
 * Adds `key` to `seenKeys` and trims oldest entries so the persisted set stays bounded.
 * @param {Set<string>} seenKeys
 * @param {string} key
 * @param {number} [maxSize]
 */
function rememberSeenKey(seenKeys, key, maxSize = MAX_SEEN_NUDGE_KEYS) {
  if (seenKeys.has(key)) return false;
  seenKeys.add(key);
  while (seenKeys.size > maxSize) {
    const oldest = seenKeys.values().next().value;
    if (oldest === undefined) break;
    seenKeys.delete(oldest);
  }
  return true;
}

/**
 * Gates live nudge / desktop notification emission against initial line backfill and reload replay:
 *   - Never flips `seeded` to `true` until `backfillDone && inFlightCount === 0 && queueLength === 0`.
 *   - Silently absorbs existing alerts, done threads, and completions while seeding.
 *   - Ignores historical done threads / completions whose timestamp predates
 *     `lineActivatedAt - HISTORICAL_NUDGE_GRACE_MS`.
 *
 * @template {{ key: string }} A
 * @template {{ key: string, updatedMs: number }} D
 * @template {{ key: string, finishedMs: number }} C
 * @param {{
 *   seeded: boolean,
 *   backfillDone: boolean,
 *   inFlightCount: number,
 *   queueLength: number,
 *   seenKeys: Set<string>,
 *   lineActivatedAt: number,
 *   alerts: readonly A[],
 *   doneThreads: readonly D[],
 *   completions?: readonly C[],
 *   maxSeenKeys?: number,
 * }} opts
 * @returns {{
 *   nextSeeded: boolean,
 *   changed: boolean,
 *   freshAlerts: A[],
 *   freshDone: D[],
 *   freshCompletions: C[],
 * }}
 */
export function evaluateLiveNudges(opts) {
  const maxKeys = opts.maxSeenKeys ?? MAX_SEEN_NUDGE_KEYS;
  const readyToSeed = opts.backfillDone && opts.inFlightCount === 0 && opts.queueLength === 0;
  let changed = false;

  if (!opts.seeded) {
    for (const a of opts.alerts) {
      if (rememberSeenKey(opts.seenKeys, a.key, maxKeys)) changed = true;
    }
    for (const d of opts.doneThreads) {
      if (rememberSeenKey(opts.seenKeys, d.key, maxKeys)) changed = true;
    }
    for (const c of opts.completions ?? []) {
      if (rememberSeenKey(opts.seenKeys, c.key, maxKeys)) changed = true;
    }
    return {
      nextSeeded: readyToSeed,
      changed,
      freshAlerts: [],
      freshDone: [],
      freshCompletions: [],
    };
  }

  const cutoff = opts.lineActivatedAt - HISTORICAL_NUDGE_GRACE_MS;
  /** @type {A[]} */
  const freshAlerts = [];
  for (const a of opts.alerts) {
    if (rememberSeenKey(opts.seenKeys, a.key, maxKeys)) {
      changed = true;
      freshAlerts.push(a);
    }
  }
  /** @type {D[]} */
  const freshDone = [];
  for (const d of opts.doneThreads) {
    if (rememberSeenKey(opts.seenKeys, d.key, maxKeys)) {
      changed = true;
      if (Number.isFinite(d.updatedMs) && d.updatedMs >= cutoff) {
        freshDone.push(d);
      }
    }
  }
  /** @type {C[]} */
  const freshCompletions = [];
  for (const c of opts.completions ?? []) {
    if (rememberSeenKey(opts.seenKeys, c.key, maxKeys)) {
      changed = true;
      if (Number.isFinite(c.finishedMs) && c.finishedMs >= cutoff) {
        freshCompletions.push(c);
      }
    }
  }
  return {
    nextSeeded: true,
    changed,
    freshAlerts,
    freshDone,
    freshCompletions,
  };
}

/**
 * Returns true if `key` is currently snoozed at `nowMs`. Automatically prunes expired entries.
 * @param {Map<string, number>} snoozedUntil
 * @param {string} key
 * @param {number} [nowMs]
 */
export function isSnoozed(snoozedUntil, key, nowMs = Date.now()) {
  const until = snoozedUntil.get(key);
  if (until === undefined) return false;
  if (until <= nowMs) {
    snoozedUntil.delete(key);
    return false;
  }
  return true;
}

/**
 * Snoozes `key` for `durationMs` (default 15 minutes).
 * @param {Map<string, number>} snoozedUntil
 * @param {string} key
 * @param {number} [durationMs]
 * @param {number} [nowMs]
 */
export function snoozeKey(snoozedUntil, key, durationMs = DEFAULT_SNOOZE_MS, nowMs = Date.now()) {
  const until = nowMs + Math.max(1000, durationMs);
  snoozedUntil.set(key, until);
  return until;
}

/**
 * Returns active (unexpired) snooze entries sorted by soonest expiry.
 * @param {Map<string, number>} snoozedUntil
 * @param {number} [nowMs]
 * @returns {{ key: string, until: number, remainingMin: number }[]}
 */
export function activeSnoozeEntries(snoozedUntil, nowMs = Date.now()) {
  /** @type {{ key: string, until: number, remainingMin: number }[]} */
  const out = [];
  for (const [key, until] of snoozedUntil.entries()) {
    if (until <= nowMs) {
      snoozedUntil.delete(key);
      continue;
    }
    out.push({ key, until, remainingMin: Math.max(1, Math.ceil((until - nowMs) / 60_000)) });
  }
  out.sort((a, b) => a.until - b.until);
  return out;
}

/**
 * Prepends an entry to the session history ring buffer (newest first, capped at MAX_HISTORY_ENTRIES).
 * @param {DecisionHistoryEntry[]} list
 * @param {Omit<DecisionHistoryEntry, "id" | "ts"> & { ts?: number }} entry
 * @returns {DecisionHistoryEntry}
 */
export function recordDecisionHistory(list, entry) {
  const ts = entry.ts ?? Date.now();
  /** @type {DecisionHistoryEntry} */
  const item = {
    id: `hist-${ts}-${Math.random().toString(36).slice(2, 7)}`,
    ts,
    kind: entry.kind,
    line: entry.line,
    seat: entry.seat,
    summary: entry.summary,
    ...(entry.blockerKey !== undefined ? { blockerKey: entry.blockerKey } : {}),
    ...(entry.threadId !== undefined ? { threadId: entry.threadId } : {}),
  };
  list.unshift(item);
  if (list.length > MAX_HISTORY_ENTRIES) list.length = MAX_HISTORY_ENTRIES;
  return item;
}

/**
 * Formats a unix ms timestamp as `HH:MM:SS` in local time.
 * @param {number} ts
 */
export function formatHistoryTime(ts) {
  const d = new Date(ts);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Fires an optional desktop Notification while the page is open for a new waiting question in
 * `"For you"` (decision 0055 §5, spec §4.13: off by default, questions only, no message body text).
 * @param {{ enabled: boolean, isOverlay: boolean, title: string, body: string, tag: string, onAction?: () => void }} opts
 */
export function fireForYouDesktopNotification(opts) {
  if (opts.isOverlay || !opts.enabled) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(opts.title, {
      body: opts.body,
      tag: opts.tag,
    });
    n.onclick = () => {
      window.focus();
      opts.onAction?.();
      n.close();
    };
  } catch {
    // Ignore unsupported Notification options.
  }
}

/**
 * Fires an optional background-tab desktop Notification (disabled by default).
 * @param {{ enabled: boolean, isOverlay: boolean, title: string, body: string, tag: string, urgent: boolean, onAction?: () => void }} opts
 */
export function fireBackgroundDesktopNotification(opts) {
  if (opts.isOverlay || !opts.enabled || !document.hidden) return;
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(opts.title, {
      body: opts.body,
      tag: opts.tag,
      requireInteraction: opts.urgent,
    });
    n.onclick = () => {
      window.focus();
      opts.onAction?.();
      n.close();
    };
  } catch {
    // Ignore unsupported Notification options.
  }
}

/**
 * Renders the top-center live notification banner (`#live-nudge-bar`).
 * @param {{
 *   isOverlay: boolean,
 *   state: { liveNudgeTimer: number, liveNudgeSeq: number },
 *   cfg: {
 *     tone: "question" | "alert" | "done",
 *     priority: "P0" | "P1" | "P2" | "Done",
 *     seat: string,
 *     title: string,
 *     sub?: string,
 *     actionLabel?: string,
 *     sticky?: boolean,
 *     drainMs?: number,
 *     onAction?: () => void,
 *   }
 * }} opts
 */
export function showLiveNudgeBar({ isOverlay, state, cfg }) {
  if (isOverlay) return;
  const bar = document.getElementById("live-nudge-bar");
  if (bar === null) return;
  const mySeq = ++state.liveNudgeSeq;
  clearTimeout(state.liveNudgeTimer);

  const hideNow = () => {
    clearTimeout(state.liveNudgeTimer);
    bar.hidden = true;
    bar.replaceChildren();
  };

  bar.className = `live-nudge-bar tone-${cfg.tone}`;
  bar.hidden = false;
  bar.replaceChildren();

  const morph = document.createElement("div");
  morph.className = "ln-morph";
  morph.append(makeLiquidMorphSvg(cfg.tone));

  const body = document.createElement("div");
  body.className = "ln-body";
  const top = document.createElement("div");
  top.className = "ln-top";
  const pClass =
    cfg.priority === "P0"
      ? "prio-tag is-p0"
      : cfg.priority === "P1"
        ? "prio-tag is-p1"
        : cfg.priority === "P2"
          ? "prio-tag is-p2"
          : "chip st-done";
  top.append(
    t("span", cfg.priority, { className: pClass }),
    ...(cfg.seat ? [t("span", `@${cfg.seat}`, { className: "ln-seat" })] : []),
    t("span", cfg.title, { className: "ln-title" }),
  );
  body.append(top);
  if (cfg.sub) body.append(t("span", cfg.sub, { className: "ln-sub" }));

  const acts = document.createElement("div");
  acts.className = "ln-acts";
  if (cfg.actionLabel && cfg.onAction !== undefined) {
    const actBtn = document.createElement("button");
    actBtn.type = "button";
    actBtn.className = cfg.tone === "alert" ? "btn-gold sm" : "btn-ink sm";
    actBtn.textContent = visible(cfg.actionLabel);
    actBtn.addEventListener("click", () => {
      hideNow();
      cfg.onAction?.();
    });
    acts.append(actBtn);
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "Later";
  closeBtn.append(iconEl(document, "close", { size: 11 }));
  closeBtn.addEventListener("click", hideNow);
  acts.append(closeBtn);

  bar.append(morph, body, acts);

  const drainMs = cfg.sticky === true ? 0 : (cfg.drainMs ?? 3500);
  if (drainMs > 0) {
    bar.style.setProperty("--ln-ms", `${drainMs}ms`);
    const drain = document.createElement("div");
    drain.className = "ln-drain";
    drain.append(document.createElement("i"));
    bar.append(drain);
    const arm = (/** @type {number} */ ms) => {
      clearTimeout(state.liveNudgeTimer);
      state.liveNudgeTimer = window.setTimeout(() => {
        if (state.liveNudgeSeq !== mySeq) return;
        if (bar.matches(":hover")) {
          arm(1200);
          return;
        }
        hideNow();
      }, ms);
    };
    arm(drainMs);
  }
}

/**
 * Binds a notification action to the `{ line, seat }` active when the notification was emitted
 * so switching lines before clicking never opens a different line's seat with the same name.
 * @param {(seat: string, opts?: { line?: string }) => void} openSeatDrawer
 * @param {string} seat
 * @param {string | null} line
 */
export function makeAlertSeatOpener(openSeatDrawer, seat, line) {
  const targetLine = typeof line === "string" && line !== "" ? line : null;
  return () => {
    openSeatDrawer(seat, targetLine !== null ? { line: targetLine } : undefined);
  };
}
