// Pure workflow state helpers for Snooze, Decision Audit History, Review & Reject Inbox,
// Context Handover packets, and Web App proactive live nudges.
// Pure DOM nodes only; 100% CSP safe.

import { isSeat, isSeatUnreadCompletion, seatCompletion, seatTitle } from "./graph.js";
import { iconEl } from "./icons.js";
import { makeLiquidMorphSvg } from "./motion.js";
import { textElement, visible } from "./text.js";
import {
  extractSeatArtifacts,
  extractSeatContextAnchor,
  extractWorktreeStatus,
} from "./threads.js";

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
 * Formats a YYYY-MM-DD date string for handover document filenames.
 * @param {string} [override]
 */
function handoverDateStamp(override) {
  if (typeof override === "string" && override.trim() !== "") return override.trim();
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Extracts optional string session_id from a seat state object.
 * @param {Record<string, unknown> | undefined} obj
 */
function seatSessionId(obj) {
  const raw = obj?.["session_id"];
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
}

/**
 * Computes the canonical lossless handover markdown path for a seat.
 * @param {string} seat
 * @param {Record<string, unknown> | undefined} seatObj
 * @param {string} [dateStr]
 */
function defaultHandoverPath(seat, seatObj, dateStr) {
  const stamp = handoverDateStamp(dateStr);
  const anchor = extractSeatContextAnchor(seat, seatObj);
  if (anchor.artifactDir !== null) {
    return `${anchor.artifactDir.replace(/\/+$/, "")}/handover-${stamp}.md`;
  }
  return `handover-${seat}-${stamp}.md`;
}

/**
 * Builds a structured Context Handover packet:
 * - `mode: "prep"` (default, Plan A Stage 1): sent directly to the high-context seat itself so it
 *   writes a lossless handover document and notifies the hub/router (if present) for Stage 2 swap.
 * - `mode: "fallback_replace"` (Plan B fallback): sent to a fresh replacement seat when the old
 *   seat is failed/stopped/100% and cannot author its own handover doc, carrying read-only anchors.
 *
 * @param {string} fromSeat
 * @param {Record<string, unknown> | undefined} seatObj
 * @param {import("./threads.js").Thread[]} seatThreads
 * @param {number | null} ctxPct
 * @param {{
 *   mode?: "prep" | "fallback_replace",
 *   hubSeat?: string | null,
 *   hubTitle?: string | null,
 *   hubSessionId?: string | null,
 *   handoverPath?: string,
 *   dateStr?: string,
 * }} [opts]
 */
export function buildHandoverPrompt(fromSeat, seatObj, seatThreads, ctxPct, opts = {}) {
  const mode = opts.mode ?? "prep";
  const wt = extractWorktreeStatus(seatObj);
  const anchor = extractSeatContextAnchor(fromSeat, seatObj);
  const displayTitle = seatTitle(seatObj, fromSeat);
  const fromSessionId = seatSessionId(seatObj);
  const handoverPath = opts.handoverPath ?? defaultHandoverPath(fromSeat, seatObj, opts.dateStr);
  const active = seatThreads.filter((th) => th.status !== "done").slice(0, 3);
  const seatLabel = `@${fromSeat}${displayTitle ? `（${displayTitle}）` : ""}`;

  if (mode === "fallback_replace") {
    const lines = [
      `[上下文接力 · 兜底直切 Handover Fallback] 接管 ${seatLabel}${ctxPct !== null ? `（原上下文 ${ctxPct}%）` : ""} 当前进行中的工作：`,
    ];
    if (fromSessionId !== null) lines.push(`- 原会话 ID：\`${fromSessionId}\``);
    if (wt !== null) {
      lines.push(
        `- Worktree 分支：${wt.branch}${wt.dirty ? `（${wt.dirtyCount} 处未提交改动）` : "（工作区干净）"}`,
      );
    }
    if (anchor.transcriptPath !== null) {
      lines.push(`- 原会话只读 Transcript：\`${anchor.transcriptPath}\``);
    }
    if (anchor.artifactDir !== null) {
      lines.push(`- 原产物目录（Artifacts）：\`${anchor.artifactDir}\``);
    }
    if (anchor.cwd !== null) {
      lines.push(`- 工作目录（CWD）：\`${anchor.cwd}\``);
    }
    if (active.length > 0) {
      lines.push("- 关联未结案线程（供核对）：");
      for (const th of active) {
        const latest = th.messages[th.messages.length - 1]?.body?.trim().slice(0, 100) ?? "";
        lines.push(`  · ${th.title}${latest ? ` — ${latest}` : ""}`);
      }
    } else {
      lines.push(
        "- 请先核对上方只读 Transcript 尾部、产物目录与工作区最近变更，然后汇报下一步计划。",
      );
    }
    lines.push("请以干净上下文接力推进，避免重复扫描无关历史。");
    return lines.join("\n");
  }

  // Default: Plan A Stage 1 — sent directly to `@fromSeat` to write a lossless handover document.
  const lines = [
    `[上下文无损交接 · 第一棒 Handover Prep] 用户在工作台对 ${seatLabel}${ctxPct !== null ? `（当前上下文 ${ctxPct}%）` : ""} 发起了干净接力：`,
  ];
  if (wt !== null) {
    lines.push(
      `- Worktree 分支：${wt.branch}${wt.dirty ? `（${wt.dirtyCount} 处未提交改动）` : "（工作区干净）"}`,
    );
  }
  if (anchor.cwd !== null) lines.push(`- 工作目录：\`${anchor.cwd}\``);
  if (active.length > 0) {
    lines.push("- 工作台可见的未结案线程（供核对，以你自身完整记忆与工作区实况为准）：");
    for (const th of active) {
      const latest = th.messages[th.messages.length - 1]?.body?.trim().slice(0, 100) ?? "";
      lines.push(`  · ${th.title}${latest ? ` — ${latest}` : ""}`);
    }
  }
  lines.push("");
  lines.push("请立即执行以下交接整理（不要开启新的重任务）：");
  lines.push(
    `1. 在 \`${handoverPath}\` 落盘一份自包含的无损交接文档，写清：当前进行中任务与精确进展、关键文件/分支/台账/PR 路径、用户红线与口径约束、以及新会话接棒后应立即执行的第 1 步。`,
  );
  lines.push("2. 如有未提交的工作区改动或未外发草稿，请在文档中显式标出路径与当前状态。");
  if (opts.hubSeat && opts.hubSeat !== fromSeat) {
    const hubLabel = `@${opts.hubSeat}${opts.hubTitle ? `（${opts.hubTitle}）` : ""}`;
    const hubIdHint = opts.hubSessionId
      ? `（总控会话 ID：\`${opts.hubSessionId}\`，可直接调用 \`send_message\` 通知该总控；注意不要回复邮差中继会话）`
      : "";
    lines.push(
      `3. 交接文档落盘后，请立即通知总控 ${hubLabel}${hubIdHint}，附上交接文档绝对路径与一句话现状摘要，由总控拉起 0% 上下文新会话原地换班并归档本会话。`,
    );
    lines.push("4. 同时在本会话回复用户一行简短确认（附交接文档路径）。");
  } else {
    lines.push(
      "3. 交接文档落盘后，在本会话回复用户交接文档路径与精简接棒指引，供新会话零失忆接手。",
    );
  }
  return lines.join("\n");
}

/**
 * Builds the structured handover coordination sync sent to the line's Hub / Router (`@hub`)
 * so the router holds dispatches during Stage 1, executes Stage 2 (`CreateConversation` +
 * `replace-route` + archive old seat) upon completion, or executes Plan B directly when the
 * old seat is unresponsive.
 *
 * @param {{
 *   strategy: "plan_a" | "plan_b_fallback",
 *   fromSeat: string,
 *   seatObj: Record<string, unknown> | undefined,
 *   seatThreads: import("./threads.js").Thread[],
 *   ctxPct: number | null,
 *   handoverPath: string,
 *   hubSeat: string,
 *   fallbackReason?: string | null,
 * }} opts
 */
export function buildHandoverHubSyncPrompt(opts) {
  const { strategy, fromSeat, seatObj, seatThreads, ctxPct, handoverPath, fallbackReason } = opts;
  const wt = extractWorktreeStatus(seatObj);
  const anchor = extractSeatContextAnchor(fromSeat, seatObj);
  const displayTitle = seatTitle(seatObj, fromSeat);
  const fromSessionId = seatSessionId(seatObj);
  const seatLabel = `@${fromSeat}${displayTitle ? `（${displayTitle}）` : ""}`;
  const active = seatThreads.filter((th) => th.status !== "done").slice(0, 3);

  const lines =
    strategy === "plan_a"
      ? [
          `[接力同步 · 总控备案] 用户已在工作台对 ${seatLabel}${ctxPct !== null ? `（原上下文 ${ctxPct}%）` : ""} 发起方案 A 无损交接。`,
          "- 第一棒交接整理指令已直接下发给原席位，无需重复发送第一棒。",
        ]
      : [
          `[接力同步 · 总控直切] 用户在工作台对 ${seatLabel} 发起接力；检测到原席位${fallbackReason ?? "当前不可响应"}，跳过第一棒并交由总控直接执行兜底换班。`,
        ];

  if (fromSessionId !== null) lines.push(`- 原会话 ID：\`${fromSessionId}\``);
  lines.push(`- 预期交接文档路径：\`${handoverPath}\``);
  if (wt !== null) {
    lines.push(
      `- Worktree 分支：${wt.branch}${wt.dirty ? `（${wt.dirtyCount} 处未提交改动）` : "（工作区干净）"}`,
    );
  }
  if (anchor.transcriptPath !== null) {
    lines.push(`- 只读 Transcript 锚点：\`${anchor.transcriptPath}\``);
  }
  if (anchor.artifactDir !== null) {
    lines.push(`- 原产物目录锚点：\`${anchor.artifactDir}\``);
  }
  if (anchor.cwd !== null) {
    lines.push(`- 工作目录：\`${anchor.cwd}\``);
  }
  if (active.length > 0) {
    lines.push("- 关联未结案线程：");
    for (const th of active) lines.push(`  · ${th.title}`);
  }

  lines.push("");
  if (strategy === "plan_a") {
    lines.push("请总控按以下 4 步配合完成换班：");
    lines.push(`1. 交接完成前，暂缓向旧 ${seatLabel} 派发新的重任务或 Autopilot 巡检。`);
    lines.push(
      `2. 等待原席位写完 \`${handoverPath}\` 并回传确认（切勿在原席位仍处于 RUNNING 写交接文档时提前归档或替换）。`,
    );
    lines.push(
      `3. 收到交接文档路径后，立即拉起 0% 上下文新会话读取该文档接棒，执行原子路由替换（原地更新 \`${fromSeat}\` 绑定的会话 ID 并自动归档旧会话），同步路由台账并向用户汇报新会话链接。`,
    );
    lines.push(
      "4. 若原席位写交接单时撞满上下文失败或卡死，自动退化方案 B：直接附带上方只读 Transcript 与产物目录锚点拉起 0% 新会话完成原地换班。",
    );
  } else {
    lines.push("请总控直接执行兜底换班：");
    lines.push(
      "1. 先核查原席位工作区是否干净（如有未提交改动，请在接棒指令中标明分支与脏文件状态）。",
    );
    lines.push(
      `2. 拉起 0% 上下文新会话，将上方只读 Transcript、产物目录锚点及 \`${fromSeat}\` 岗位职责注入首轮指令。`,
    );
    lines.push(
      `3. 执行原子路由替换（原地更新 \`${fromSeat}\` 绑定的会话 ID 并归档旧会话），同步路由台账并向用户汇报新会话链接。`,
    );
  }
  return lines.join("\n");
}

/**
 * Pure deterministic planner for 1-click Context Handover (Plan A with Hub Sync + Plan B fallback).
 *
 * - Alive seat (`idle`/`working`/`blocked`, `< 100%` ctx):
 *     Plan A: Stage 1 prompt goes directly to `@seat` to author `handover-YYYY-MM-DD.md`;
 *     if the line has a hub (`hubSeat !== null && hubSeat !== seat`), also emits a `hubSync`
 *     message to `@hubSeat` so the router holds dispatches and executes Stage 2 (`replace-route`).
 * - Unresponsive seat (`failed` / `start_failed` / `stopped` / `>= 100%` ctx):
 *     Plan B fallback: routes directly to `@hubSeat` (if present) or spawns a collision-free
 *     wildcard seat carrying read-only transcript + artifact anchors.
 *
 * @param {{
 *   seat: string,
 *   seatObj: Record<string, unknown> | undefined,
 *   seatThreads: import("./threads.js").Thread[],
 *   ctxPct: number | null,
 *   hubSeat: string | null,
 *   hubObj?: Record<string, unknown> | undefined,
 *   fallbackSpawnSeat?: string | null,
 *   dateStr?: string,
 * }} opts
 * @returns {{
 *   strategy: "plan_a" | "plan_b_hub" | "plan_b_spawn",
 *   handoverPath: string,
 *   fallbackReason: string | null,
 *   primary: { targetSeat: string, body: string, phase: "prep" | "fallback_replace", isSpawn: boolean },
 *   hubSync: { targetSeat: string, body: string, phase: "hub_sync" } | null,
 * }}
 */
export function planSeatHandover(opts) {
  const {
    seat,
    seatObj,
    seatThreads,
    ctxPct,
    hubSeat,
    hubObj,
    fallbackSpawnSeat = null,
    dateStr,
  } = opts;
  const st = typeof seatObj?.["state"] === "string" ? seatObj["state"] : "";
  const isDead = st === "failed" || st === "start_failed" || st === "stopped";
  const isMaxed = ctxPct !== null && ctxPct >= 100;
  const isUnresponsive = isDead || isMaxed;
  const fallbackReason = isDead ? `当前状态为 ${st}` : isMaxed ? `上下文已达 ${ctxPct}%` : null;
  const hasOtherHub = typeof hubSeat === "string" && hubSeat !== "" && hubSeat !== seat;
  const handoverPath = defaultHandoverPath(seat, seatObj, dateStr);
  const hubTitle = hasOtherHub ? seatTitle(hubObj, hubSeat) : null;
  const hubSessionId = hasOtherHub ? seatSessionId(hubObj) : null;

  if (!isUnresponsive) {
    const primaryBody = buildHandoverPrompt(seat, seatObj, seatThreads, ctxPct, {
      mode: "prep",
      hubSeat: hasOtherHub ? hubSeat : null,
      hubTitle,
      hubSessionId,
      handoverPath,
      ...(dateStr !== undefined ? { dateStr } : {}),
    });
    const hubSync = hasOtherHub
      ? {
          targetSeat: hubSeat,
          phase: /** @type {"hub_sync"} */ ("hub_sync"),
          body: buildHandoverHubSyncPrompt({
            strategy: "plan_a",
            fromSeat: seat,
            seatObj,
            seatThreads,
            ctxPct,
            handoverPath,
            hubSeat,
          }),
        }
      : null;
    return {
      strategy: "plan_a",
      handoverPath,
      fallbackReason: null,
      primary: { targetSeat: seat, body: primaryBody, phase: "prep", isSpawn: false },
      hubSync,
    };
  }

  if (hasOtherHub) {
    return {
      strategy: "plan_b_hub",
      handoverPath,
      fallbackReason,
      primary: {
        targetSeat: hubSeat,
        phase: "fallback_replace",
        isSpawn: false,
        body: buildHandoverHubSyncPrompt({
          strategy: "plan_b_fallback",
          fromSeat: seat,
          seatObj,
          seatThreads,
          ctxPct,
          handoverPath,
          hubSeat,
          fallbackReason,
        }),
      },
      hubSync: null,
    };
  }

  const spawnTarget =
    typeof fallbackSpawnSeat === "string" && fallbackSpawnSeat !== "" ? fallbackSpawnSeat : seat;
  return {
    strategy: "plan_b_spawn",
    handoverPath,
    fallbackReason,
    primary: {
      targetSeat: spawnTarget,
      phase: "fallback_replace",
      isSpawn: spawnTarget !== seat,
      body: buildHandoverPrompt(seat, seatObj, seatThreads, ctxPct, {
        mode: "fallback_replace",
        handoverPath,
        ...(dateStr !== undefined ? { dateStr } : {}),
      }),
    },
    hubSync: null,
  };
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
