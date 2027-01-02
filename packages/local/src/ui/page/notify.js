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
 *   - Silently absorbs existing alerts, done threads, and completions while seeding, except alerts
 *     explicitly marked in `liveAlertKeys` (live post-`synced` `board.follow` transitions observed
 *     while line backfill or message fetches are still draining, #1315).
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
 *   liveAlertKeys?: ReadonlySet<string>,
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
    /** @type {A[]} */
    const freshAlerts = [];
    const liveKeys = opts.liveAlertKeys;
    for (const a of opts.alerts) {
      if (rememberSeenKey(opts.seenKeys, a.key, maxKeys)) {
        changed = true;
        if (liveKeys?.has(a.key) === true) freshAlerts.push(a);
      }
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
      freshAlerts,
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

/** @typedef {"granted" | "default" | "denied" | "unsupported"} DesktopNotificationPermission */

/**
 * Reads the browser's current Notification permission safely.
 * @returns {DesktopNotificationPermission}
 */
export function getDesktopNotificationPermission() {
  if (typeof Notification === "undefined") return "unsupported";
  const perm = Notification.permission;
  if (perm === "granted" || perm === "denied" || perm === "default") return perm;
  return "unsupported";
}

/**
 * Requests browser desktop notification permission when supported and still undecided (`"default"`).
 * @returns {Promise<DesktopNotificationPermission>}
 */
export async function requestDesktopNotificationPermission() {
  const current = getDesktopNotificationPermission();
  if (current !== "default") return current;
  if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") {
    return "unsupported";
  }
  try {
    const res = await Promise.resolve(Notification.requestPermission());
    if (res === "granted" || res === "denied" || res === "default") return res;
    return getDesktopNotificationPermission();
  } catch {
    return getDesktopNotificationPermission();
  }
}

/**
 * Returns `true` when the page should show its one-time prompt explaining that desktop
 * notifications are off: only outside overlay mode, while neither desktop preference is enabled,
 * before dismissal, and when the browser supports Notification and has not refused permission.
 * @param {{
 *   isOverlay: boolean,
 *   desktopEnabled: boolean,
 *   forYouDesktopEnabled: boolean,
 *   dismissed: boolean,
 *   permission?: DesktopNotificationPermission,
 * }} opts
 * @returns {boolean}
 */
export function shouldShowDesktopNotifyHint(opts) {
  if (opts.isOverlay || opts.dismissed) return false;
  if (opts.desktopEnabled || opts.forYouDesktopEnabled) return false;
  const perm = opts.permission ?? getDesktopNotificationPermission();
  return perm === "default" || perm === "granted";
}

/** @type {WeakMap<HTMLElement, { onEnable: () => void, onDismiss: () => void }>} */
const desktopNotifyHintHandlers = new WeakMap();

/**
 * Renders or hides the one-time in-page prompt (`#desktop-notify-hint`) telling the person that
 * desktop notifications are off when something first needs their attention.
 * @param {{
 *   el: HTMLElement | null,
 *   visible: boolean,
 *   requesting?: boolean,
 *   onEnable: () => void,
 *   onDismiss: () => void,
 * }} opts
 */
export function renderDesktopNotifyHintBar(opts) {
  const box = opts.el;
  if (box === null) return;
  if (!opts.visible) {
    box.hidden = true;
    delete box.dataset["dnhState"];
    box.replaceChildren();
    return;
  }
  desktopNotifyHintHandlers.set(box, {
    onEnable: opts.onEnable,
    onDismiss: opts.onDismiss,
  });
  const requesting = Boolean(opts.requesting);
  const nextState = requesting ? "requesting" : "ready";
  if (!box.hidden && box.dataset["dnhState"] === nextState && box.children.length > 0) {
    return;
  }
  box.dataset["dnhState"] = nextState;

  const main = document.createElement("div");
  main.className = "dnh-main";
  main.append(
    iconEl(document, "bell", { size: 14, className: "dnh-ic" }),
    t("span", "Desktop notifications are off. Turn them on so you hear when a seat needs you.", {
      className: "dnh-text",
    }),
  );

  const acts = document.createElement("div");
  acts.className = "dnh-acts";

  const enableBtn = document.createElement("button");
  enableBtn.type = "button";
  enableBtn.className = "btn-ink sm dnh-enable-btn";
  enableBtn.disabled = requesting;
  enableBtn.textContent = requesting ? "Waiting for browser…" : "Turn on notifications";
  enableBtn.addEventListener("click", () => {
    desktopNotifyHintHandlers.get(box)?.onEnable();
  });

  const dismissBtn = document.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.className = "btn-subtle sm dnh-dismiss-btn";
  dismissBtn.disabled = requesting;
  dismissBtn.textContent = "Dismiss";
  dismissBtn.addEventListener("click", () => {
    desktopNotifyHintHandlers.get(box)?.onDismiss();
  });

  acts.append(enableBtn, dismissBtn);
  box.replaceChildren(main, acts);
  box.hidden = false;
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
