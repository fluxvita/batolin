// Pure workflow state helpers for Snooze, Decision Audit History, Review & Reject Inbox,
// Context Handover packets, and Web App proactive live nudges.
// Pure DOM nodes only; 100% CSP safe.

import { isSeat, isSeatUnreadCompletion, seatCompletion, seatTitle } from "./graph.js";
import { iconEl } from "./icons.js";
import { makeLiquidMorphSvg } from "./motion.js";
import { textElement, visible } from "./text.js";
import { extractSeatArtifacts, extractWorktreeStatus } from "./threads.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/** @typedef {"decide" | "gov" | "review_ok" | "review_reject" | "handover" | "interrupt" | "recover" | "snooze"} HistoryKind */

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

/**
 * @typedef {{
 *   key: string,
 *   itemKind: "thread" | "completion",
 *   threadId: string,
 *   line: string,
 *   seat: string,
 *   seatTitle: string | null,
 *   title: string,
 *   summary: string,
 *   body?: string,
 *   completionId?: string,
 *   completionStep?: number,
 *   completionKind?: "delivered" | "needs_input",
 *   durationMs?: number,
 *   toolSteps?: number,
 *   substantive?: boolean,
 *   updated: string,
 *   worktree: { branch: string, dirtyCount: number, dirty: boolean, path: string | null } | null,
 *   checks: { label: string, ok: boolean } | null,
 *   artifacts: ReturnType<typeof extractSeatArtifacts>,
 * }} ReviewInboxItem
 */

export const DEFAULT_SNOOZE_MS = 15 * 60_000;
export const MAX_HISTORY_ENTRIES = 60;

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
 * Prepends an entry to the session audit history ring buffer (newest first, capped at MAX_HISTORY_ENTRIES).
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
 * Extracts optional `signals.checks` summary from a seat object (`{ label, ok }`).
 * @param {Record<string, unknown> | undefined} obj
 * @returns {{ label: string, ok: boolean } | null}
 */
export function extractSeatChecks(obj) {
  if (obj === undefined) return null;
  const sig = /** @type {Record<string, unknown> | undefined} */ (obj["signals"]);
  const raw = /** @type {Record<string, unknown> | undefined} */ (sig?.["checks"]);
  if (raw === undefined || raw === null || typeof raw !== "object") return null;
  const label = typeof raw["label"] === "string" ? raw["label"].trim() : "";
  if (label === "") return null;
  const ok = raw["ok"] !== false && raw["status"] !== "fail";
  return { label, ok };
}

/**
 * Collects completed (`status === "done"`) threads AND unread natural turn completions across lines
 * into the unified Review & Completion Inbox, filtering out already accepted/acked items.
 * @param {{ line: string, objects: Map<string, Record<string, unknown>>, threads: Map<string, import("./threads.js").Thread> }[]} snaps
 * @param {Set<string>} acceptedReviewKeys
 * @param {ReadonlySet<string>} [ackedCompletions]
 * @param {string} [reviewBaselineIso]
 * @returns {ReviewInboxItem[]}
 */
export function collectReviewItems(
  snaps,
  acceptedReviewKeys,
  ackedCompletions = new Set(),
  reviewBaselineIso = "",
) {
  const baselineMs = reviewBaselineIso !== "" ? Date.parse(reviewBaselineIso) : Number.NaN;
  /** @type {ReviewInboxItem[]} */
  const items = [];
  for (const s of snaps) {
    /** @type {Map<string, number>} */
    const threadDoneSeatTs = new Map();
    for (const th of s.threads.values()) {
      if (th.status !== "done") continue;
      const key = `${s.line}|${th.id}`;
      if (acceptedReviewKeys.has(key)) continue;
      const parsedTs = Date.parse(th.updated);
      if (!Number.isNaN(baselineMs) && !Number.isNaN(parsedTs) && parsedTs < baselineMs) {
        continue;
      }
      const seat = th.assignees[0] ?? th.opener ?? "agent";
      const obj = s.objects.get(seat);
      const lastMsg = th.messages[th.messages.length - 1];
      const summary =
        typeof lastMsg?.body === "string" && lastMsg.body.trim() !== ""
          ? lastMsg.body.trim().replace(/\s+/g, " ").slice(0, 140)
          : th.title;
      if (!Number.isNaN(parsedTs)) {
        const prev = threadDoneSeatTs.get(seat) ?? 0;
        if (parsedTs > prev) threadDoneSeatTs.set(seat, parsedTs);
      }
      items.push({
        key,
        itemKind: "thread",
        threadId: th.id,
        line: s.line,
        seat,
        seatTitle: seatTitle(obj, seat),
        title: th.title || "阶段任务已结案",
        summary,
        updated: th.updated,
        worktree: extractWorktreeStatus(obj),
        checks: extractSeatChecks(obj),
        artifacts: extractSeatArtifacts(obj),
      });
    }

    for (const obj of s.objects.values()) {
      if (!isSeat(obj)) continue;
      if (!isSeatUnreadCompletion(obj, ackedCompletions)) continue;
      const comp = seatCompletion(obj);
      if (comp === null) continue;
      const seat = String(obj["seat"]);
      const key = `comp|${s.line}|${seat}|${comp.id}`;
      if (acceptedReviewKeys.has(key)) continue;
      // Avoid duplicating a seat that already has a fresh formal `done` thread within 2 minutes.
      const doneTs = threadDoneSeatTs.get(seat);
      const compTs = Date.parse(comp.finishedAt);
      if (doneTs !== undefined && !Number.isNaN(compTs) && Math.abs(doneTs - compTs) <= 120_000) {
        continue;
      }
      items.push({
        key,
        itemKind: "completion",
        threadId: "",
        line: s.line,
        seat,
        seatTitle: seatTitle(obj, seat),
        title: comp.title,
        summary: comp.summary,
        body: comp.body,
        completionId: comp.id,
        completionStep: comp.step,
        completionKind: comp.kind,
        durationMs: comp.durationMs,
        toolSteps: comp.toolSteps,
        substantive: comp.substantive,
        updated: comp.finishedAt || new Date().toISOString(),
        worktree: extractWorktreeStatus(obj),
        checks: extractSeatChecks(obj),
        artifacts: extractSeatArtifacts(obj),
      });
    }
  }
  items.sort((a, b) => b.updated.localeCompare(a.updated));
  return items;
}

/**
 * Builds a structured Context Handover packet when handing work off from a high-context seat
 * to a clean 0%-context replacement seat.
 * @param {string} fromSeat
 * @param {Record<string, unknown> | undefined} seatObj
 * @param {import("./threads.js").Thread[]} seatThreads
 * @param {number | null} ctxPct
 */
export function buildHandoverPrompt(fromSeat, seatObj, seatThreads, ctxPct) {
  const wt = extractWorktreeStatus(seatObj);
  const active = seatThreads.filter((th) => th.status !== "done").slice(0, 3);
  const lines = [
    `[上下文接力 Handover] 接管 @${fromSeat}${ctxPct !== null ? `（原上下文 ${ctxPct}%）` : ""} 当前进行中的工作：`,
  ];
  if (wt !== null) {
    lines.push(
      `- Worktree 分支：${wt.branch}${wt.dirty ? `（${wt.dirtyCount} 处未提交改动）` : "（工作区干净）"}`,
    );
  }
  if (active.length > 0) {
    lines.push("- 待继续线程：");
    for (const th of active) {
      const latest = th.messages[th.messages.length - 1]?.body?.trim().slice(0, 100) ?? "";
      lines.push(`  · ${th.title}${latest ? ` — ${latest}` : ""}`);
    }
  } else {
    lines.push("- 请先核对当前工作区最近变更与待处理事项，然后汇报下一步计划。");
  }
  lines.push("请以干净上下文接力推进，避免重复扫描无关历史。");
  return lines.join("\n");
}

/**
 * Fires an optional background-tab desktop Notification (disabled by default to avoid double-nudge with BatolinOverlay).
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
 * Renders the top-center liquid-morph live notification banner (`#live-nudge-bar`).
 * @param {{
 *   isOverlay: boolean,
 *   state: { liveNudgeTimer: number, liveNudgeSeq: number },
 *   cfg: {
 *     tone: "question" | "alert" | "done",
 *     priority: "P0" | "P1" | "P2" | "完成",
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
  closeBtn.title = "稍后";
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
