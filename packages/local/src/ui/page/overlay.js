// Desktop Top-Center Floating Overlay Controller (`BatolinOverlay` / `?surface=overlay`).
// Implements:
//   - Signal bead (borderless translucent paper) + conserved-dot SVG morph (`• → ○ → ? / ! / ✓`)
//   - 3-tab floating deck (`待决 / 活跃 / 全线`) aligned strictly to the 0034 UI page API
// Pure DOM nodes only; 100% CSP safe.

import { createAvatarMedallion, getSeatAvatar } from "./avatars.js";
import { SENDING_UNAVAILABLE_MESSAGE } from "./capabilities.js";
import {
  context,
  contextHealth,
  hostCapabilities,
  isSeat,
  normalizeTranscript,
  seatBackground,
  seatCompletion,
  seatGroup,
  seatTitle,
  stateClass,
} from "./graph.js";
import { hostIconName, iconEl } from "./icons.js";
import {
  drawImageThumb,
  hideOverlaySurface,
  prefersReducedMotion,
  updateSegmentedSlider,
} from "./motion.js";
import { activeSnoozeEntries, formatHistoryTime, isSnoozed } from "./notify.js";
import { formatDurationShort, formatRelativeShort, renderMarkdown, textElement } from "./text.js";
import {
  attentionItems,
  deriveDecisionPriority,
  extractWorktreeStatus,
  priorityRank,
  shouldNudgeInQuietMode,
} from "./threads.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

/** @typedef {{ key: string, line: string, seat: string, seatTitle?: string | null, kind: string, priority: "P0" | "P1" | "P2", detail: string, fullBody?: string, bad: boolean, simulated?: boolean, threadId?: string, canAttach?: boolean, question?: import("./graph.js").SeatQuestion, proposal?: import("./threads.js").DecisionProposal, join?: import("./threads.js").DecisionJoin }} OverlayBlocker */

/** @typedef {{ id: string, name: string, size: number, mime?: string, isImage: boolean, file?: File, path?: string, url?: string | null, text?: string }} OverlayAttachment */

/** Returns the native macOS WKWebView message handler if hosted inside BatolinOverlay.app. */
export function nativeOverlayBridge() {
  const wk =
    /** @type {{ webkit?: { messageHandlers?: { batolinOverlay?: { postMessage: (v: unknown) => void } } } }} */ (
      /** @type {unknown} */ (window)
    );
  return wk.webkit?.messageHandlers?.batolinOverlay ?? null;
}

/** @param {Record<string, unknown>} payload */
export function postNativeOverlay(payload) {
  try {
    nativeOverlayBridge()?.postMessage(payload);
  } catch {
    // Ignore when running outside native shell.
  }
}

export const isOverlaySurface =
  document.documentElement.dataset["batolinSurface"] === "overlay" ||
  window.name === "batolin-overlay" ||
  nativeOverlayBridge() !== null;

const OVERLAY_PREVIEW_EVENTS = [
  {
    line: "my-fleet",
    seat: "ios",
    kind: "question",
    detail: "等待在宿主终端确认签名配置",
    bad: false,
  },
  {
    line: "scale-fleet",
    seat: "ops",
    kind: "permission",
    detail: "等待宿主批准命令",
    bad: false,
  },
  {
    line: "team-line",
    seat: "qa",
    kind: "failed",
    detail: "席位异常失败，请清除状态或查看日志",
    bad: true,
  },
];

/**
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   isImeComposing: (e: KeyboardEvent) => boolean,
 *   isEditableTarget: (target: EventTarget | null) => boolean,
 *   fmtSize: (bytes: number) => string,
 *   extractClipboardFiles: (e: ClipboardEvent) => File[],
 *   normalizeAttachmentName: (file: File, isImage: boolean) => string,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   hubOfRules: (rules: any) => string | null,
 *   collectAllLineSnapshots: () => { line: string, objects: Map<string, Record<string, unknown>>, threads: Map<string, import("./threads.js").Thread>, rules: any }[],
 *   visibleDecisionInbox: () => { proposals: import("./threads.js").DecisionProposal[], joins: import("./threads.js").DecisionJoin[] },
 *   openProposalSheet: (p: import("./threads.js").DecisionProposal) => void,
 *   openJoinSheet: (j: import("./threads.js").DecisionJoin) => void,
 *   openDecisionSheet: (dec: any) => void,
 *   closeProposalSheet: () => void,
 *   renderProposalSheet: () => void,
 *   syncOverlaySheetBodyClass: () => void,
 *   enterSeatAction: (seat: string, line: string, btn?: HTMLButtonElement | null) => Promise<void>,
 *   lifecycleSeatAction: (op: "seat.start" | "seat.stop" | "seat.clear", seat: string, line: string, btn?: HTMLButtonElement | null) => Promise<void>,
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   setQuietMode: (enabled: boolean) => void,
 *   snoozeBlocker: (key: string, seat: string, line: string, detail: string) => void,
 *   unsnoozeAllBlockers: () => void,
 *   stepDecisionQueue: (delta: number) => void,
 * }} deps
 */
export function createOverlayController(deps) {
  const { page, el } = deps;

  const state = {
    /** @type {"hidden" | "bead" | "pill" | "drop" | "expanded"} */
    mode: nativeOverlayBridge() !== null ? "hidden" : "expanded",
    /** @type {"idle" | "question" | "alert" | "done"} */
    beadGlyph: "idle",
    beadResting: false,
    pillSticky: false,
    tucked: false,
    absorbing: false,
    /** @type {{ line?: string, seat: string, seatTitle?: string | null, title: string, kind?: "delivered" | "needs_input" } | null} */
    doneBanner: null,
    /** @type {"needs" | "active" | "all"} */
    tab: "needs",
    /** @type {{ line: string, seat: string } | null} */
    inspectedSeat: null,
    showHistory: false,
    query: "",
    /** @type {string | null} */
    replyKey: null,
    kbIdx: 0,
    hovered: false,
    mounted: false,
    bootNudged: false,
    doneSeeded: false,
    retractTimer: 0,
    hoverTimer: 0,
    toastTimer: 0,
    summonTimer: 0,
    jellyTimer: 0,
    absorbTimer: 0,
    /** @type {number[]} */
    morphTimers: [],
    morphSeq: 0,
    simSeq: 1,
    attSeq: 1,
    lastNativeSig: "",
    lastPillSig: "",
    /** @type {Set<string>} */
    seenKeys: new Set(),
    /** @type {Set<string>} */
    seenDoneThreads: new Set(),
    /** @type {Set<string>} */
    resolvedKeys: new Set(),
    /** @type {OverlayBlocker[]} */
    simulated: [],
    /** @type {OverlayBlocker | null} */
    activePill: null,
    /** @type {OverlayAttachment[]} */
    attachments: [],
    /** @type {"hidden" | "bead" | "pill" | "expanded" | null} */
    modeBeforeDrop: null,
    lastListSig: "",
    lastRenderedInspKey: "",
    /** Expanded collapsible Markdown keys (`insp:...` or `blk:...`). @type {Set<string>} */
    expandedMdKeys: new Set(),
    /** Open `<details class="ov-insp-tx-fold">` keys (`line|seat`). @type {Set<string>} */
    inspTxFoldOpen: new Set(),
    /** Unsent draft text per inspected seat (`line|seat` -> text). @type {Map<string, string>} */
    inspDraftBySeat: new Map(),
    /** Staged attachments per inspected seat (`line|seat` -> items). @type {Map<string, OverlayAttachment[]>} */
    inspAttachmentsBySeat: new Map(),
    /** Consecutive render ticks where inspected seat was absent from snapshot. */
    inspMissingTicks: 0,
  };

  /** @param {OverlayBlocker | null | undefined} b */
  function isAlertBlocker(b) {
    if (b === null || b === undefined) return false;
    return (
      b.priority === "P0" ||
      b.bad ||
      b.kind === "failed" ||
      b.kind === "quota" ||
      b.kind === "permission"
    );
  }

  /** Builds the persistent conserved-dot SVG morph badge (`• → ○ → ? / ! / ✓`) via pure DOM APIs. */
  function createMorphSvg() {
    const ns = "http://www.w3.org/2000/svg";
    /** @param {string} tag @param {Record<string, string>} attrs */
    const mk = (tag, attrs) => {
      const node = document.createElementNS(ns, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      return node;
    };
    const svg = mk("svg", {
      id: "ov-morph-svg",
      class: "ov-morph-svg",
      viewBox: "0 0 24 24",
      "aria-hidden": "true",
    });
    svg.dataset["glyph"] = "idle";
    svg.dataset["phase"] = "dot";
    svg.append(
      mk("circle", {
        id: "ov-m-ripple",
        class: "ov-m-ripple",
        cx: "12",
        cy: "12",
        r: "8.4",
        stroke: "#f5b82e",
      }),
      mk("circle", {
        id: "ov-m-ring",
        class: "ov-m-ring",
        cx: "12",
        cy: "12",
        r: "8.4",
        stroke: "#f5b82e",
      }),
      mk("path", {
        id: "ov-m-q-hook",
        class: "ov-m-q-hook",
        d: "M 9.1 9.5 C 9.1 6.4 14.9 6.4 14.9 9.5 C 14.9 11.4 12.6 11.9 12 13.3",
        stroke: "#b86b00",
      }),
      mk("path", {
        id: "ov-m-bang-bar",
        class: "ov-m-bang-bar",
        d: "M 12 6.6 L 12 13.4",
        stroke: "#e11d48",
      }),
      mk("path", {
        id: "ov-m-check",
        class: "ov-m-check",
        d: "M 7.5 12.3 L 10.6 15.4 L 16.6 8.8",
        stroke: "#059669",
      }),
      mk("circle", {
        id: "ov-m-dot",
        class: "ov-m-dot",
        cx: "12",
        cy: "12",
        r: "3.4",
        fill: "#0ea5e9",
      }),
    );
    return svg;
  }

  function clearMorphTimers() {
    for (const id of state.morphTimers) clearTimeout(id);
    state.morphTimers = [];
  }

  /** @param {"idle" | "question" | "alert" | "done"} glyph */
  function applyMorphPalette(glyph) {
    const pal =
      glyph === "alert"
        ? { dot: "#e11d48", ring: "#e11d48", stroke: "#e11d48" }
        : glyph === "done"
          ? { dot: "#10b981", ring: "#10b981", stroke: "#059669" }
          : glyph === "question"
            ? { dot: "#f5b82e", ring: "#f5b82e", stroke: "#b86b00" }
            : { dot: "#0ea5e9", ring: "#0ea5e9", stroke: "#0284c7" };
    document.getElementById("ov-m-dot")?.setAttribute("fill", pal.dot);
    document.getElementById("ov-m-ring")?.setAttribute("stroke", pal.ring);
    document.getElementById("ov-m-ripple")?.setAttribute("stroke", pal.ring);
    document.getElementById("ov-m-q-hook")?.setAttribute("stroke", pal.stroke);
    document.getElementById("ov-m-bang-bar")?.setAttribute("stroke", pal.stroke);
    document.getElementById("ov-m-check")?.setAttribute("stroke", pal.stroke);
  }

  /** @param {"idle" | "question" | "alert" | "done"} glyph @param {boolean} [instant] */
  function playBeadMorph(glyph, instant = false) {
    clearMorphTimers();
    const seq = ++state.morphSeq;
    state.beadGlyph = glyph;
    const svg = document.getElementById("ov-morph-svg");
    const mDot = document.getElementById("ov-m-dot");
    const mRipple = document.getElementById("ov-m-ripple");
    if (svg === null || mDot === null) return seq;
    applyMorphPalette(glyph);

    if (instant || prefersReducedMotion() || glyph === "idle") {
      svg.dataset["glyph"] = glyph;
      svg.dataset["phase"] = glyph === "idle" ? "dot" : "glyph";
      if (glyph === "question" || glyph === "alert") {
        mDot.setAttribute("cy", "17.2");
        mDot.setAttribute("r", "1.65");
        mDot.setAttribute("opacity", "1");
      } else if (glyph === "done") {
        mDot.setAttribute("cy", "12");
        mDot.setAttribute("r", "0");
        mDot.setAttribute("opacity", "0");
      } else {
        mDot.setAttribute("cy", "12");
        mDot.setAttribute("r", "3.4");
        mDot.setAttribute("opacity", "1");
      }
      return seq;
    }

    svg.dataset["glyph"] = glyph;
    svg.dataset["phase"] = "dot";
    mDot.setAttribute("cy", "12");
    mDot.setAttribute("r", "3.6");
    mDot.setAttribute("opacity", "1");
    if (mRipple instanceof SVGElement) {
      mRipple.style.animation = "none";
      void mRipple.getBoundingClientRect();
      mRipple.style.animation = "";
    }

    state.morphTimers.push(
      window.setTimeout(() => {
        if (seq !== state.morphSeq) return;
        svg.dataset["phase"] = "ring";
        mDot.setAttribute("r", "2.6");
      }, 280),
    );
    state.morphTimers.push(
      window.setTimeout(() => {
        if (seq !== state.morphSeq) return;
        svg.dataset["phase"] = "glyph";
        if (glyph === "question" || glyph === "alert") {
          mDot.setAttribute("cy", "17.2");
          mDot.setAttribute("r", "1.65");
          mDot.setAttribute("opacity", "1");
        } else if (glyph === "done") {
          mDot.setAttribute("r", "0");
          mDot.setAttribute("opacity", "0");
        }
      }, 580),
    );
    return seq;
  }

  /** @param {number} durationMs */
  function startPillProgress(durationMs) {
    const bar = document.getElementById("ov-pill-progress");
    const fill = document.getElementById("ov-pill-progress-fill");
    if (bar === null || fill === null) return;
    bar.classList.add("is-running");
    fill.style.transition = "none";
    fill.style.transform = "scaleX(1)";
    void fill.offsetWidth;
    fill.style.transition = `transform ${Math.round(durationMs)}ms linear`;
    fill.style.transform = "scaleX(0)";
  }

  function stopPillProgress() {
    const bar = document.getElementById("ov-pill-progress");
    const fill = document.getElementById("ov-pill-progress-fill");
    if (bar === null || fill === null) return;
    bar.classList.remove("is-running");
    fill.style.transition = "none";
    fill.style.transform = "scaleX(0)";
  }

  /** Collects live blockers & seats across all known lines for the desktop floating overlay. */
  function collectData() {
    const snaps = deps.collectAllLineSnapshots();
    const nowMs = Date.now();
    /** @type {OverlayBlocker[]} */
    const blockers = [];
    /** @type {{ key: string, line: string, seat: string, title: string | null, host: string | null, state: string, ctx: number | null, isHub: boolean, device: string, obj: Record<string, unknown> }[]} */
    const seats = [];

    for (const sim of state.simulated) {
      if (!state.resolvedKeys.has(sim.key) && !isSnoozed(page.snoozedUntil, sim.key, nowMs)) {
        blockers.push(sim);
      }
    }

    const gov = deps.visibleDecisionInbox();
    for (const p of gov.proposals) {
      const key = `proposal|${p.proposal_id}`;
      if (state.resolvedKeys.has(key) || isSnoozed(page.snoozedUntil, key, nowMs)) continue;
      const priority = deriveDecisionPriority(
        { kind: "proposal", title: p.title, widensCount: p.kind === "hub.handover" ? 1 : 0 },
        page.priorityOverrides.get(key) ?? null,
      );
      blockers.push({
        key,
        line: p.kind,
        seat: "治理提案",
        kind: "proposal",
        priority,
        detail: `${p.may_confirm ? "" : "[只能撤回] "}${p.title}`,
        bad: p.kind === "hub.handover",
        proposal: p,
      });
    }
    for (const j of gov.joins) {
      const key = `join|${j.index}`;
      if (state.resolvedKeys.has(key) || isSnoozed(page.snoozedUntil, key, nowMs)) continue;
      blockers.push({
        key,
        line: "LAN Hub",
        seat: j.device_name,
        kind: "join",
        priority: deriveDecisionPriority({ kind: "join" }, page.priorityOverrides.get(key) ?? null),
        detail: `${j.rejoin ? "重连申请" : "新设备加入"} · 请求 #${j.index}`,
        bad: false,
        join: j,
      });
    }

    for (const s of snaps) {
      const hub = deps.hubOfRules(s.rules);
      const items = attentionItems(s.objects, s.threads, page.localDevice, page.priorityOverrides);
      for (const it of items) {
        const thObj = it.threadId !== undefined ? s.threads.get(it.threadId) : undefined;
        let seatName = it.seat ?? "";
        if (seatName === "" && thObj !== undefined) {
          seatName =
            thObj.assignees.find((a) => s.objects.has(a)) ??
            thObj.participants.find((p) => s.objects.has(p)) ??
            thObj.assignees[0] ??
            "";
        }
        if (seatName === "") seatName = it.title.split(" · ")[0] ?? "";
        const key = `${s.line}|${seatName}|${it.kind}|${it.detail || it.title}`;
        if (
          state.resolvedKeys.has(key) ||
          page.archivedAlerts.has(it.key) ||
          isSnoozed(page.snoozedUntil, key, nowMs) ||
          isSnoozed(page.snoozedUntil, it.key, nowMs)
        ) {
          continue;
        }
        const obj = seatName ? s.objects.get(seatName) : undefined;
        const threadFullBody =
          thObj !== undefined && thObj.messages.length > 0
            ? thObj.messages
                .slice(-3)
                .map((m) => String(m.body ?? "").trim())
                .filter(Boolean)
                .join("\n\n---\n\n")
            : "";
        const fullBody =
          it.question?.detail || it.question?.text || threadFullBody || it.detail || it.title;
        blockers.push({
          key,
          line: s.line,
          seat: seatName || it.badge,
          seatTitle: seatName ? seatTitle(obj, seatName) : null,
          kind: it.kind,
          priority: it.priority,
          detail: it.detail || it.title,
          fullBody,
          bad: it.priority === "P0" || it.kind === "failed" || it.kind === "quota",
          canAttach: hostCapabilities(obj).canAttach,
          ...(it.question !== undefined ? { question: it.question } : {}),
          ...(it.threadId !== undefined ? { threadId: it.threadId } : {}),
        });
      }
      for (const o of s.objects.values()) {
        if (!isSeat(o)) continue;
        const seatName = String(o["seat"]);
        const st = stateClass(o["state"]);
        const host = typeof o["host"] === "string" ? o["host"] : null;
        const dev =
          typeof o["device_name"] === "string" && o["device_name"] !== ""
            ? o["device_name"]
            : page.localDevice;
        const entry = {
          key: `${s.line}|${seatName}`,
          line: s.line,
          seat: seatName,
          title: seatTitle(o, seatName),
          host,
          state: st,
          ctx: context(o),
          isHub: seatName === hub,
          device: dev,
          obj: o,
        };
        seats.push(entry);
      }
    }

    blockers.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
    seats.sort((a, b) => {
      const rank = (/** @type {string} */ st, /** @type {boolean} */ isHub) =>
        st === "failed" ? 0 : st === "blocked" ? 1 : isHub ? 2 : st === "working" ? 3 : 4;
      return rank(a.state, a.isHub) - rank(b.state, b.isHub) || a.seat.localeCompare(b.seat);
    });
    return { blockers, seats, lineCount: snaps.length, snaps };
  }

  /** Lightweight native geometry sync for toasts & ResizeObserver without rebuilding `#ov-list`. */
  function syncGeometryFromState() {
    if (!isOverlaySurface || state.mode === "hidden") return;
    const { blockers, seats } = collectData();
    const wk = seats.filter(
      (s) => s.state === "working" || s.state === "blocked" || s.state === "failed",
    ).length;
    const hasAlert = blockers.some((b) => isAlertBlocker(b));
    syncNativeGeometry(
      blockers.length,
      wk,
      blockers[0] !== undefined
        ? `${blockers[0].seatTitle ?? `@${blockers[0].seat}`}: ${blockers[0].detail}`
        : "",
      hasAlert,
    );
  }

  /** @param {string} msg */
  function showToast(msg) {
    const old = document.getElementById("ov-toast");
    old?.remove();
    const node = t("div", msg, { className: "ov-toast" });
    node.id = "ov-toast";
    const shell = document.getElementById("overlay-shell");
    if (shell !== null) {
      const vessel = document.getElementById("ov-vessel");
      if (vessel !== null && vessel.nextSibling !== null)
        shell.insertBefore(node, vessel.nextSibling);
      else shell.append(node);
    } else {
      document.body.append(node);
    }
    clearTimeout(state.toastTimer);
    requestAnimationFrame(() => syncGeometryFromState());
    state.toastTimer = window.setTimeout(() => {
      node.remove();
      requestAnimationFrame(() => syncGeometryFromState());
    }, 1800);
  }

  function replaySummon() {
    if (prefersReducedMotion()) return;
    const vessel = document.getElementById("ov-vessel");
    if (vessel === null) return;
    vessel.classList.remove("is-summoning", "is-jelly");
    void vessel.offsetWidth;
    vessel.classList.add("is-summoning");
    clearTimeout(state.summonTimer);
    state.summonTimer = window.setTimeout(() => vessel.classList.remove("is-summoning"), 590);
  }

  function triggerJelly() {
    if (prefersReducedMotion()) return;
    const vessel = document.getElementById("ov-vessel");
    if (vessel === null || vessel.classList.contains("is-summoning")) return;
    vessel.classList.remove("is-jelly");
    void vessel.offsetWidth;
    vessel.classList.add("is-jelly");
    clearTimeout(state.jellyTimer);
    state.jellyTimer = window.setTimeout(() => vessel.classList.remove("is-jelly"), 470);
  }

  function syncNativeGeometry(
    pendingCount = 0,
    workingCount = 0,
    topBlocker = "",
    hasAlert = false,
  ) {
    const vessel = document.getElementById("ov-vessel");
    const sheet = document.getElementById("proposal-sheet");
    const lbEl = document.getElementById("artifact-lightbox");
    const lbVisible = lbEl !== null && !lbEl.hidden && page.artifactLightbox !== null;
    const sheetActive =
      page.activeDecision !== null ||
      page.activeSpawn !== null ||
      page.activeProposal !== null ||
      page.activeJoin !== null;
    const sheetVisible = !lbVisible && sheet !== null && !sheet.hidden && sheetActive;
    const hasUndo = page.pendingUndo !== null;
    const hasOvToast = document.getElementById("ov-toast") !== null;
    const measuredW =
      state.mode === "hidden" || vessel === null
        ? 0
        : Math.max(vessel.offsetWidth, Math.ceil(vessel.scrollWidth));
    const measuredH =
      state.mode === "hidden" || vessel === null
        ? 0
        : Math.max(vessel.offsetHeight, Math.ceil(vessel.scrollHeight));
    const rawSheetW = sheetVisible ? Math.max(sheet.offsetWidth, Math.ceil(sheet.scrollWidth)) : 0;
    const paintedSheetH = sheetVisible ? Math.floor(sheet.getBoundingClientRect().height) : 0;
    const scrollBody = sheetVisible ? sheet.querySelector(".dec-sheet-scroll") : null;
    const extraScrollH =
      scrollBody instanceof HTMLElement
        ? Math.max(0, scrollBody.scrollHeight - scrollBody.clientHeight)
        : 0;
    const rawSheetH = sheetVisible
      ? Math.max(sheet.offsetHeight, Math.ceil(sheet.scrollHeight)) + extraScrollH
      : 0;

    let surfaceW = 576;
    let surfaceH = 240;
    let w = 600;
    let h = 260;
    const extraBottom = hasUndo ? 76 : !sheetVisible && hasOvToast ? 44 : 20;

    if (lbVisible) {
      const availW = window.screen?.availWidth || 1280;
      const availH = window.screen?.availHeight || 860;
      surfaceW = Math.min(820, availW - 48);
      surfaceH = Math.min(580, availH - 72);
      w = surfaceW + 24;
      h = surfaceH + 24;
    } else if (sheetVisible) {
      const availH = window.screen?.availHeight || 860;
      const maxSheetH = Math.max(360, Math.min(760, availH - extraBottom - 76));
      const desiredSheetH = Math.max(120, Math.min(maxSheetH, Math.round(rawSheetH)));
      surfaceW = Math.max(576, Math.round(rawSheetW));
      // Never allow native NSVisualEffectView to overhang painted `#proposal-sheet` even by 1px.
      surfaceH =
        paintedSheetH > 0
          ? Math.max(32, Math.min(desiredSheetH, paintedSheetH - 1))
          : desiredSheetH;
      w = surfaceW + 24;
      h = desiredSheetH + extraBottom;
    } else if (state.mode === "bead") {
      const multi = pendingCount > 1 && state.doneBanner === null;
      surfaceW = multi ? 60 : 44;
      surfaceH = 36;
      w = surfaceW + 68;
      h = surfaceH + (hasOvToast ? 48 : 38);
    } else if (state.mode === "drop") {
      surfaceW = 340;
      surfaceH = 56;
      w = surfaceW + 56;
      h = surfaceH + 40;
    } else if (state.mode === "pill") {
      surfaceW = 408;
      surfaceH = 44;
      w = surfaceW + 56;
      h = surfaceH + (hasOvToast ? 48 : 40);
    } else if (state.mode === "expanded") {
      const wantW = state.inspectedSeat !== null ? 720 : 576;
      surfaceW = state.inspectedSeat !== null ? wantW : Math.max(576, Math.round(measuredW || 576));
      surfaceH = Math.max(120, Math.round(measuredH || 240));
      w = surfaceW + 24;
      h = surfaceH + extraBottom;
    } else {
      surfaceW = 44;
      surfaceH = 36;
      w = 112;
      h = 74;
    }

    const nativeSig = `${state.mode}|${w}|${h}|${surfaceW}|${surfaceH}|${extraBottom}|${sheetVisible ? 1 : 0}|${hasUndo ? 1 : 0}|${hasOvToast ? 1 : 0}|${pendingCount}|${workingCount}|${hasAlert ? 1 : 0}|${topBlocker}`;
    if (nativeSig === state.lastNativeSig) return;
    state.lastNativeSig = nativeSig;
    postNativeOverlay({
      type: "state",
      mode: state.mode,
      topGap: 0,
      width: w,
      height: h,
      vesselW: surfaceW,
      vesselH: surfaceH,
      bottomPad: extraBottom,
      sheetOpen: sheetVisible,
      pending: pendingCount,
      working: workingCount,
      hasAlert,
      topBlocker,
    });
  }

  /** @param {number} [delayMs] */
  function armPillRetract(delayMs = 3500) {
    clearTimeout(state.retractTimer);
    if (state.mode !== "pill" || state.pillSticky) return;
    startPillProgress(delayMs);
    state.retractTimer = window.setTimeout(() => {
      if (state.mode !== "pill" || state.hovered || state.pillSticky) return;
      stopPillProgress();
      if (state.doneBanner !== null) {
        state.doneBanner = null;
        const { blockers } = collectData();
        const hasAlert = blockers.some((b) => isAlertBlocker(b));
        if (blockers.length > 0 && !state.tucked && (!page.quietMode || hasAlert)) {
          state.mode = "bead";
          state.beadResting = true;
          playBeadMorph(hasAlert ? "alert" : "question", true);
          render(true);
        } else {
          absorbToHidden();
        }
        return;
      }
      const { blockers } = collectData();
      if (blockers.length > 0) {
        state.mode = "bead";
        state.beadResting = true;
        render(true);
      } else {
        absorbToHidden();
      }
    }, delayMs);
  }

  function absorbToHidden() {
    if (state.mode === "hidden") return;
    clearTimeout(state.retractTimer);
    clearTimeout(state.hoverTimer);
    clearTimeout(state.absorbTimer);
    clearMorphTimers();
    stopPillProgress();
    state.pillSticky = false;
    state.doneBanner = null;
    state.beadResting = false;

    const vessel = document.getElementById("ov-vessel");
    if (vessel === null || prefersReducedMotion()) {
      state.absorbing = false;
      setMode("hidden");
      return;
    }
    state.absorbing = true;
    state.mode = "bead";
    vessel.classList.remove(
      "is-pill",
      "is-drop",
      "is-expanded",
      "is-resting",
      "is-bead-drop",
      "is-p0-pulse",
    );
    vessel.classList.add("is-bead", "is-bead-absorb");
    state.absorbTimer = window.setTimeout(() => {
      state.absorbing = false;
      vessel.classList.remove("is-bead-absorb");
      setMode("hidden");
    }, 340);
  }

  /** @param {boolean} [forceHidden] */
  function collapseSmart(forceHidden = false) {
    if (!forceHidden && !state.tucked) {
      const { blockers } = collectData();
      const hasAlert = blockers.some((b) => isAlertBlocker(b));
      if (blockers.length > 0 && (!page.quietMode || hasAlert)) {
        state.pillSticky = false;
        state.doneBanner = null;
        state.beadResting = true;
        setMode("bead");
        playBeadMorph(hasAlert ? "alert" : "question", true);
        return;
      }
    }
    setMode("hidden");
  }

  /**
   * @param {"question" | "alert" | "done"} glyph
   * @param {{ autoExpandMs?: number, stickyPill?: boolean, autoFinishDone?: boolean, notifyNative?: boolean, skipRender?: boolean, priority?: "P0" | "P1" | "P2", seat?: string, line?: string, key?: string, summary?: string }} [opts]
   */
  function triggerSignal(glyph, opts = {}) {
    clearTimeout(state.retractTimer);
    clearTimeout(state.hoverTimer);
    clearTimeout(state.absorbTimer);
    clearMorphTimers();
    stopPillProgress();
    state.absorbing = false;
    state.mode = "bead";
    state.beadGlyph = glyph;
    state.beadResting = false;
    state.pillSticky = opts.stickyPill === true;
    state.lastPillSig = "";

    const vessel = document.getElementById("ov-vessel");
    if (vessel !== null) {
      vessel.classList.remove("is-bead-absorb", "is-summoning", "is-jelly", "is-bead-drop");
      if (!prefersReducedMotion()) {
        void vessel.offsetWidth;
        vessel.classList.add("is-bead-drop");
      }
    }
    if (!opts.skipRender) render(true);
    const seq = playBeadMorph(glyph, false);

    if (opts.notifyNative) {
      postNativeOverlay({
        type: "nudge",
        mode: "bead",
        priority: opts.priority ?? (glyph === "alert" ? "P0" : "P1"),
        key: opts.key ?? "",
        seat: opts.seat ?? "",
        line: opts.line ?? "",
        summary: opts.summary ?? "",
      });
    }

    const dropSettleMs = glyph === "alert" ? 860 : 920;
    state.morphTimers.push(
      window.setTimeout(() => {
        if (seq !== state.morphSeq) return;
        document.getElementById("ov-vessel")?.classList.remove("is-bead-drop");
        if (state.mode !== "bead") return;
        const expandMs = opts.autoExpandMs ?? 0;
        if (expandMs > 0) {
          state.mode = "pill";
          render(true);
          armPillRetract(expandMs);
        } else if (opts.stickyPill === true) {
          state.mode = "pill";
          state.pillSticky = true;
          stopPillProgress();
          render(true);
        } else {
          state.beadResting = true;
          render(true);
        }
      }, dropSettleMs),
    );
  }

  /** @param {OverlayBlocker | null} topB */
  function openTopBlocker(topB) {
    if (topB === null) {
      state.tab = "active";
      setMode("expanded");
      return;
    }
    const isQ = topB.kind === "question" || topB.kind === "person_msg";
    const isGov = topB.kind === "proposal" || topB.kind === "join";
    const topOpts = topB.question?.optionItems.length ?? 0;
    state.tab = "needs";
    if (isGov) {
      setMode("expanded");
      if (topB.proposal !== undefined) deps.openProposalSheet(topB.proposal);
      else if (topB.join !== undefined) deps.openJoinSheet(topB.join);
    } else if (topOpts > 0 && topB.question !== undefined) {
      setMode("expanded");
      deps.openDecisionSheet({
        key: topB.key,
        overlayKey: topB.key,
        line: topB.line,
        seat: topB.seat,
        priority: topB.priority,
        title: topB.question.title ?? topB.detail,
        detail: topB.question.detail ?? topB.question.text ?? topB.detail,
        ...(topB.threadId !== undefined ? { threadId: topB.threadId } : {}),
        question: topB.question,
      });
    } else if (isQ) {
      state.replyKey = topB.key;
      setMode("expanded");
    } else {
      setMode("expanded");
    }
  }

  /** @param {"hidden" | "bead" | "pill" | "drop" | "expanded"} nextMode */
  function setMode(nextMode) {
    const prev = state.mode;
    state.mode = nextMode;
    clearTimeout(state.retractTimer);
    clearTimeout(state.hoverTimer);
    clearTimeout(state.absorbTimer);
    state.absorbing = false;
    document.getElementById("ov-vessel")?.classList.remove("is-bead-absorb");
    if (nextMode !== "pill") stopPillProgress();
    if (nextMode === "expanded") {
      clearMorphTimers();
      state.tucked = false;
      state.doneBanner = null;
      state.pillSticky = false;
      state.beadResting = false;
      state.modeBeforeDrop = null;
    }
    if (nextMode !== "expanded") {
      state.replyKey = null;
      state.rejectKey = null;
      if (
        page.activeDecision !== null ||
        page.activeSpawn !== null ||
        page.activeProposal !== null ||
        page.activeJoin !== null
      ) {
        page.activeProposal = null;
        page.activeJoin = null;
        page.activeDecision = null;
        page.activeSpawn = null;
        deps.syncOverlaySheetBodyClass();
        hideOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), { immediate: true });
      }
    }
    render(true);
    if (nextMode === "expanded" && prev !== "expanded") {
      replaySummon();
      postNativeOverlay({ type: "expand" });
      requestAnimationFrame(() => {
        if (
          page.activeDecision !== null ||
          page.activeSpawn !== null ||
          page.activeProposal !== null ||
          page.activeJoin !== null
        ) {
          return;
        }
        const inp = /** @type {HTMLInputElement | null} */ (document.getElementById("ov-search"));
        inp?.focus();
      });
    } else if (nextMode === "hidden" && prev !== "hidden") {
      postNativeOverlay({ type: "collapse" });
    }
  }

  /** @param {"P0" | "P1" | "P2"} [prioOverride] */
  function simulateBlocker(prioOverride) {
    const pool =
      prioOverride === "P0"
        ? OVERLAY_PREVIEW_EVENTS.filter((e) => e.bad || e.kind === "permission")
        : prioOverride === "P1"
          ? OVERLAY_PREVIEW_EVENTS.filter((e) => !e.bad)
          : OVERLAY_PREVIEW_EVENTS;
    const src = pool.length > 0 ? pool : OVERLAY_PREVIEW_EVENTS;
    const pick = src[(state.simSeq - 1) % src.length] ?? OVERLAY_PREVIEW_EVENTS[0];
    if (pick === undefined) return;
    const id = state.simSeq++;
    const prio = /** @type {"P0" | "P1" | "P2"} */ (prioOverride ?? (pick.bad ? "P0" : "P1"));
    const isAlert = prio === "P0" || pick.bad || pick.kind === "permission";
    const b = {
      key: `sim|${id}|${pick.line}|${pick.seat}`,
      line: pick.line,
      seat: pick.seat,
      kind: prio === "P0" && !isAlert ? "failed" : pick.kind,
      priority: prio,
      detail: pick.detail,
      bad: isAlert,
      simulated: true,
    };
    state.simulated.unshift(b);
    state.activePill = b;
    state.seenKeys.add(b.key);
    state.tucked = false;
    state.doneBanner = null;
    state.tab = "needs";
    state.lastListSig = "";
    triggerSignal(isAlert ? "alert" : "question", {
      autoExpandMs: isAlert ? 0 : prio === "P2" ? 0 : 3500,
      stickyPill: isAlert,
      notifyNative: true,
      priority: prio,
      key: b.key,
      seat: b.seat,
      line: b.line,
      summary: `[${prio}] @${b.seat} · ${b.detail}`,
    });
  }

  function simulateDone() {
    state.tucked = false;
    state.doneBanner = {
      seat: "qa",
      title: "回归套件通过，席位已回到空闲",
    };
    triggerSignal("done", {
      autoExpandMs: 2000,
      stickyPill: false,
      autoFinishDone: true,
      notifyNative: true,
      priority: "P1",
      seat: "qa",
      summary: "@qa · 回归套件通过",
    });
  }

  /** Renders attachment chips into any overlay tray element.
   * @param {HTMLElement} tray
   * @param {OverlayAttachment[]} list
   * @param {(id: string) => void} onRemove
   */
  function renderAttachmentChipsInto(tray, list, onRemove) {
    if (list.length === 0) {
      tray.hidden = true;
      tray.replaceChildren();
      requestAnimationFrame(() => syncGeometryFromState());
      return;
    }
    tray.hidden = false;
    tray.replaceChildren();
    for (const att of list) {
      const chip = document.createElement("span");
      chip.className = "ov-att-chip";
      if (att.isImage && att.file !== undefined) {
        const cv = document.createElement("canvas");
        cv.className = "ov-att-thumb";
        cv.width = 36;
        cv.height = 36;
        void drawImageThumb(att.file, cv);
        chip.append(cv);
      } else {
        chip.append(iconEl(document, att.isImage ? "image" : "paperclip", { size: 11 }));
      }
      chip.append(t("span", att.name, { className: "ov-att-name" }));
      if (att.size > 0) {
        chip.append(t("span", deps.fmtSize(att.size), { className: "ov-att-meta" }));
      }
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "ov-att-rm";
      rm.textContent = "×";
      rm.title = "移除附件";
      rm.addEventListener("click", (e) => {
        e.stopPropagation();
        onRemove(att.id);
      });
      chip.append(rm);
      tray.append(chip);
    }
    requestAnimationFrame(() => syncGeometryFromState());
  }

  /** Renders `#ov-attach-tray` inside L2 composer (thumbnails for images, chips for files/paths). */
  function renderAttachTray() {
    const tray = document.getElementById("ov-attach-tray");
    if (tray === null) return;
    renderAttachmentChipsInto(tray, state.attachments, (id) => {
      state.attachments = state.attachments.filter((x) => x.id !== id);
      renderAttachTray();
      syncQuickSendButton();
    });
  }

  /** Renders the in-place Seat Inspector attachment tray without rebuilding the inspector DOM.
   * @param {string} seatKey
   */
  function renderInspectorAttachTray(seatKey) {
    const tray = document.querySelector(`[data-insp-tray="${CSS.escape(seatKey)}"]`);
    if (!(tray instanceof HTMLElement)) return;
    const list = state.inspAttachmentsBySeat.get(seatKey) ?? [];
    renderAttachmentChipsInto(tray, list, (id) => {
      const next = (state.inspAttachmentsBySeat.get(seatKey) ?? []).filter((x) => x.id !== id);
      if (next.length === 0) state.inspAttachmentsBySeat.delete(seatKey);
      else state.inspAttachmentsBySeat.set(seatKey, next);
      renderInspectorAttachTray(seatKey);
    });
  }

  /** Creates an in-memory attachment preview item.
   * @param {File} f
   * @param {() => void} _onUpdated
   * @returns {OverlayAttachment}
   */
  function createOverlayAttachment(f, _onUpdated) {
    const isImage =
      f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|heic)$/i.test(f.name || "");
    const name = deps.normalizeAttachmentName(f, isImage);
    return {
      id: `ov-att-${state.attSeq++}`,
      name,
      size: f.size,
      mime: f.type || (isImage ? "image/png" : "application/octet-stream"),
      isImage,
      file: f,
    };
  }

  /** @param {string} seatKey @param {FileList | File[]} files */
  function addInspectorFiles(seatKey, files) {
    const list = Array.from(files);
    if (list.length === 0) return;
    const cur = state.inspAttachmentsBySeat.get(seatKey) ?? [];
    for (const f of list) {
      cur.push(createOverlayAttachment(f, () => renderInspectorAttachTray(seatKey)));
    }
    state.inspAttachmentsBySeat.set(seatKey, cur);
    renderInspectorAttachTray(seatKey);
    showToast(`已附加 ${list.length} 项到当前会话输入框`);
  }

  /** @param {FileList | File[]} files */
  function addOverlayFiles(files) {
    const list = Array.from(files);
    if (list.length === 0) return;
    if (state.mode === "expanded" && state.inspectedSeat !== null) {
      const inspKey = `${state.inspectedSeat.line}|${state.inspectedSeat.seat}`;
      addInspectorFiles(inspKey, list);
      return;
    }
    for (const f of list) {
      state.attachments.push(createOverlayAttachment(f, () => renderAttachTray()));
    }
    if (state.mode !== "expanded") setMode("expanded");
    renderAttachTray();
    syncQuickSendButton();
    const inp = /** @type {HTMLInputElement | null} */ (document.getElementById("ov-search"));
    inp?.focus();
    showToast(`已附加 ${list.length} 项到悬浮指令台，回车直接派发`);
  }

  /** Handles native macOS Drop-to-Dispatch payloads from `BatolinOverlay.swift`.
   * @param {{ files?: { name: string, path?: string, isImage?: boolean }[], text?: string, url?: string }} payload */
  function acceptNativeDropPayload(payload) {
    const files = Array.isArray(payload?.files) ? payload.files : [];
    const inspecting = state.mode === "expanded" && state.inspectedSeat !== null;
    if (inspecting && state.inspectedSeat !== null) {
      const inspKey = `${state.inspectedSeat.line}|${state.inspectedSeat.seat}`;
      const cur = state.inspAttachmentsBySeat.get(inspKey) ?? [];
      for (const f of files) {
        cur.push({
          id: `ov-att-${state.attSeq++}`,
          name: String(f.name || "file"),
          size: 0,
          isImage: f.isImage === true || /\.(png|jpe?g|webp|gif)$/i.test(String(f.name || "")),
          ...(typeof f.path === "string" ? { path: f.path } : {}),
        });
      }
      if (files.length > 0) {
        state.inspAttachmentsBySeat.set(inspKey, cur);
        renderInspectorAttachTray(inspKey);
      }
      const snippet =
        typeof payload?.url === "string" && payload.url.trim() !== ""
          ? payload.url.trim()
          : typeof payload?.text === "string" && payload.text.trim() !== ""
            ? payload.text.trim().slice(0, 240)
            : "";
      const inspInp = /** @type {HTMLInputElement | null} */ (
        document.querySelector(".ov-insp-input")
      );
      if (inspInp !== null && snippet !== "") {
        inspInp.value = inspInp.value.trim() ? `${inspInp.value.trim()} ${snippet}` : snippet;
        state.inspDraftBySeat.set(inspKey, inspInp.value);
      }
      inspInp?.focus();
      showToast(
        files.length > 0
          ? `已接住 ${files.length} 个拖入文件到当前会话`
          : "已接住拖入内容到当前会话",
      );
      return;
    }
    for (const f of files) {
      state.attachments.push({
        id: `ov-att-${state.attSeq++}`,
        name: String(f.name || "file"),
        size: 0,
        isImage: f.isImage === true || /\.(png|jpe?g|webp|gif)$/i.test(String(f.name || "")),
        ...(typeof f.path === "string" ? { path: f.path } : {}),
      });
    }
    setMode("expanded");
    renderAttachTray();
    const inp = /** @type {HTMLInputElement | null} */ (document.getElementById("ov-search"));
    const snippet =
      typeof payload?.url === "string" && payload.url.trim() !== ""
        ? payload.url.trim()
        : typeof payload?.text === "string" && payload.text.trim() !== ""
          ? payload.text.trim().slice(0, 240)
          : "";
    if (inp !== null && snippet !== "") {
      inp.value = inp.value.trim() ? `${inp.value.trim()} ${snippet}` : snippet;
      state.query = inp.value;
    }
    syncQuickSendButton();
    inp?.focus();
    showToast(
      files.length > 0
        ? `已接住 ${files.length} 个拖入文件，按 ↵ 立即派发`
        : "已接住拖入内容，按 ↵ 立即派发",
    );
  }

  /** Toggles top-edge magnetic Drop Zone (`mode === "drop"`) during system drag-over. @param {boolean} active */
  function setNativeDropHover(active) {
    if (state.mode === "expanded") return;
    if (active) {
      if (state.mode !== "drop") {
        state.modeBeforeDrop = state.mode;
        state.mode = "drop";
        render(true);
      }
    } else if (state.mode === "drop") {
      const restore = state.modeBeforeDrop ?? "hidden";
      state.modeBeforeDrop = null;
      if (restore === "bead" || restore === "pill") {
        state.mode = restore;
        render(true);
      } else {
        collapseSmart(false);
      }
    }
  }

  function syncQuickSendButton() {
    const quickSendBtn = document.getElementById("ov-quick-send");
    const kbdChip = document.getElementById("ov-kbd-chip");
    if (quickSendBtn !== null) quickSendBtn.hidden = true;
    if (kbdChip !== null) kbdChip.hidden = false;
  }

  /** Builds persistent overlay DOM skeleton once so morph transitions & focus never reset. */
  function ensureDom() {
    if (state.mounted) return;
    state.mounted = true;
    document.documentElement.dataset["batolinSurface"] = "overlay";
    if (nativeOverlayBridge() === null) {
      document.body.classList.add("is-overlay-preview");
    }

    const shell = el("overlay-shell");
    shell.hidden = false;
    shell.replaceChildren();

    const vessel = document.createElement("div");
    vessel.id = "ov-vessel";
    vessel.className = "ov-vessel";
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => {
        if (state.mode === "hidden") return;
        const { blockers, seats } = collectData();
        const wk = seats.filter(
          (s) => s.state === "working" || s.state === "blocked" || s.state === "failed",
        ).length;
        const hasAlert = blockers.some((b) => isAlertBlocker(b));
        syncNativeGeometry(blockers.length, wk, blockers[0]?.detail ?? "", hasAlert);
      });
      ro.observe(vessel);
      const sheetEl = document.getElementById("proposal-sheet");
      if (sheetEl !== null) ro.observe(sheetEl);
    }

    vessel.addEventListener("mouseenter", () => {
      state.hovered = true;
      clearTimeout(state.retractTimer);
      clearTimeout(state.hoverTimer);
      if (state.mode === "pill") stopPillProgress();
      vessel.style.setProperty("--ov-glint", "0.92");
      if (state.mode === "bead" && !state.absorbing) {
        state.hoverTimer = window.setTimeout(() => {
          if (state.hovered && state.mode === "bead" && !state.absorbing) {
            state.mode = "pill";
            state.beadResting = false;
            render(true);
          }
        }, 180);
      }
    });
    vessel.addEventListener("mouseleave", () => {
      state.hovered = false;
      clearTimeout(state.hoverTimer);
      vessel.classList.remove("is-squishing");
      vessel.style.setProperty("--ov-glint", "0.48");
      if (state.mode === "pill" && !state.pillSticky && state.doneBanner === null) {
        state.hoverTimer = window.setTimeout(() => {
          if (
            !state.hovered &&
            state.mode === "pill" &&
            !state.pillSticky &&
            state.doneBanner === null
          ) {
            const { blockers } = collectData();
            if (blockers.length > 0) {
              state.mode = "bead";
              state.beadResting = true;
              render(true);
            } else {
              absorbToHidden();
            }
          }
        }, 260);
      } else if (state.mode === "pill" && state.doneBanner !== null) {
        armPillRetract(1200);
      }
    });
    vessel.addEventListener("contextmenu", (e) => {
      if (state.mode !== "bead" && state.mode !== "pill") return;
      e.preventDefault();
      state.tucked = true;
      absorbToHidden();
    });
    // HTML5 Drag-and-Drop directly onto bead / pill / drop-zone / L2 card
    vessel.addEventListener("dragover", (e) => {
      e.preventDefault();
      vessel.classList.add("is-drag-over");
    });
    vessel.addEventListener("dragleave", () => {
      vessel.classList.remove("is-drag-over");
    });
    vessel.addEventListener("drop", (e) => {
      e.preventDefault();
      vessel.classList.remove("is-drag-over");
      const files = e.dataTransfer?.files;
      if (files !== undefined && files.length > 0) {
        addOverlayFiles(files);
        return;
      }
      const txt =
        e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text/plain") || "";
      if (txt.trim() !== "") {
        acceptNativeDropPayload({ text: txt.trim() });
      }
    });
    vessel.addEventListener(
      "pointermove",
      (e) => {
        const r = vessel.getBoundingClientRect();
        vessel.style.setProperty("--ov-mx", `${Math.round(e.clientX - r.left)}px`);
        vessel.style.setProperty("--ov-my", `${Math.round(e.clientY - r.top)}px`);
      },
      { passive: true },
    );
    vessel.addEventListener("pointerdown", () => {
      if (!prefersReducedMotion()) vessel.classList.add("is-squishing");
    });
    vessel.addEventListener("pointerup", () => vessel.classList.remove("is-squishing"));
    vessel.addEventListener("pointercancel", () => vessel.classList.remove("is-squishing"));

    // 1. Unified Signal Bead <-> Flow Bar
    const signalBar = document.createElement("div");
    signalBar.id = "ov-signal-bar";
    signalBar.className = "ov-signal-bar";
    signalBar.title = "悬停预览 · 左键直达待决 · 右键暂收至菜单栏";
    const morphBadge = document.createElement("div");
    morphBadge.className = "ov-morph-badge";
    morphBadge.append(createMorphSvg());
    const beadCount = document.createElement("span");
    beadCount.id = "ov-bead-count";
    beadCount.className = "ov-bead-count";
    beadCount.hidden = true;
    const pillContent = document.createElement("div");
    pillContent.id = "ov-pill-content";
    pillContent.className = "ov-pill-content";
    const pillProgress = document.createElement("div");
    pillProgress.id = "ov-pill-progress";
    pillProgress.className = "ov-pill-progress";
    const pillProgressFill = document.createElement("i");
    pillProgressFill.id = "ov-pill-progress-fill";
    pillProgress.append(pillProgressFill);
    signalBar.append(morphBadge, beadCount, pillContent, pillProgress);
    signalBar.addEventListener("click", (e) => {
      const target = /** @type {Element | null} */ (e.target);
      if (target !== null && target.closest("button") !== null) return;
      if (state.doneBanner !== null) {
        const doneHit = state.doneBanner;
        state.doneBanner = null;
        const targetLine = doneHit.line ?? page.line ?? page.current ?? page.lineOrder[0] ?? "";
        state.tab = "all";
        if (doneHit.seat) {
          state.inspectedSeat = { line: targetLine, seat: doneHit.seat };
        }
        setMode("expanded");
        return;
      }
      const { blockers } = collectData();
      const topB =
        (state.activePill !== null && blockers.some((b) => b.key === state.activePill?.key)
          ? state.activePill
          : blockers[0]) ?? null;
      if (
        topB !== null &&
        (blockers.length === 1 || (topB.question?.optionItems.length ?? 0) > 0)
      ) {
        openTopBlocker(topB);
      } else {
        state.tab = blockers.length > 0 ? "needs" : "active";
        setMode("expanded");
      }
    });

    // 2. Drop Preview Zone (`mode === "drop"`)
    const dropZone = document.createElement("div");
    dropZone.id = "ov-drop-zone";
    dropZone.className = "ov-drop-zone";
    dropZone.hidden = true;
    dropZone.append(
      iconEl(document, "paperclip", { size: 14 }),
      t("span", "松手暂存文件信息（网页暂不支持直接向席位发送）", { className: "ov-drop-label" }),
    );

    // 3. Expanded Card Body
    const cardBody = document.createElement("div");
    cardBody.id = "ov-card-body";
    cardBody.className = "ov-card-body";

    const searchRow = document.createElement("div");
    searchRow.id = "ov-search-row";
    searchRow.className = "ov-search-row";
    const searchBeacon = document.createElement("span");
    searchBeacon.id = "ov-search-beacon";
    searchBeacon.className = "ov-beacon";
    const fileInput = document.createElement("input");
    fileInput.id = "ov-file-input";
    fileInput.type = "file";
    fileInput.multiple = true;
    fileInput.hidden = true;
    fileInput.addEventListener("change", () => {
      if (fileInput.files !== null && fileInput.files.length > 0) addOverlayFiles(fileInput.files);
      fileInput.value = "";
    });
    const searchInput = document.createElement("input");
    searchInput.id = "ov-search";
    searchInput.type = "text";
    searchInput.className = "ov-search-input";
    searchInput.placeholder = "筛选席位、Line 或待决项…";
    searchInput.autocomplete = "off";
    const quickSendBtn = document.createElement("button");
    quickSendBtn.id = "ov-quick-send";
    quickSendBtn.type = "button";
    quickSendBtn.className = "btn-gold sm";
    quickSendBtn.hidden = true;
    const kbdChip = t("kbd", "⌥B / Esc", { className: "ov-kbd-chip" });
    kbdChip.id = "ov-kbd-chip";
    searchRow.append(searchBeacon, fileInput, searchInput, quickSendBtn, kbdChip);

    const attachTray = document.createElement("div");
    attachTray.id = "ov-attach-tray";
    attachTray.className = "ov-attach-tray";
    attachTray.hidden = true;

    searchInput.addEventListener("input", () => {
      state.query = searchInput.value;
      state.kbIdx = 0;
      syncQuickSendButton();
      render(true);
    });

    searchInput.addEventListener("keydown", (e) => {
      if (deps.isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        if (searchInput.value !== "" || state.attachments.length > 0) {
          searchInput.value = "";
          state.query = "";
          state.attachments = [];
          renderAttachTray();
          syncQuickSendButton();
          render(true);
        } else {
          collapseSmart(false);
        }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        state.kbIdx++;
        render(true);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        state.kbIdx = Math.max(0, state.kbIdx - 1);
        render(true);
      } else if (e.key === "Enter") {
        const focused =
          document.querySelector("#ov-list .ov-row.is-kb-focus [data-ov-primary='1']") ??
          document.querySelector("#ov-list .ov-row.is-kb-focus button");
        if (focused instanceof HTMLButtonElement) {
          e.preventDefault();
          focused.click();
        }
      }
    });

    // Segmented Tabs Bar (待决 / 活跃 / 全线) + Live Connection Indicator
    const barRow = document.createElement("div");
    barRow.id = "ov-bar-row";
    barRow.className = "ov-bar-row";
    const tabs = document.createElement("div");
    tabs.id = "ov-tabs";
    tabs.className = "ov-tabs";
    const tabSlider = document.createElement("span");
    tabSlider.id = "ov-tab-slider";
    tabSlider.className = "seg-slider";
    tabs.append(tabSlider);
    /** @type {{ id: "needs" | "active" | "all", icon: string, label: string }[]} */
    const tabDefs = [
      { id: "needs", icon: "bell", label: "待决" },
      { id: "active", icon: "bolt", label: "活跃" },
      { id: "all", icon: "orbit", label: "全线" },
    ];
    for (const def of tabDefs) {
      const b = document.createElement("button");
      b.type = "button";
      b.id = `ov-tab-${def.id}`;
      b.className = "ov-tab";
      b.title = def.label;
      b.setAttribute("aria-label", def.label);
      b.append(
        iconEl(document, def.icon, { size: 11 }),
        t("span", "0", { className: "ov-tab-cnt" }),
      );
      b.addEventListener("click", () => {
        const changed = state.tab !== def.id || state.showHistory;
        state.showHistory = false;
        state.tab = def.id;
        state.kbIdx = 0;
        state.replyKey = null;
        render(true);
        if (changed) triggerJelly();
      });
      tabs.append(b);
    }
    const connPill = document.createElement("span");
    connPill.id = "ov-conn-pill";
    connPill.className = "ov-conn-pill";
    connPill.append(document.createElement("i"), t("span", "live"));
    barRow.append(tabs, connPill);

    const list = document.createElement("div");
    list.id = "ov-list";
    list.className = "ov-list";

    const foot = document.createElement("div");
    foot.id = "ov-foot";
    foot.className = "ov-foot";
    const footLeft = document.createElement("div");
    footLeft.className = "ov-foot-left";
    const simBtn = document.createElement("button");
    simBtn.id = "ov-sim-btn";
    simBtn.type = "button";
    simBtn.className = "ov-foot-btn";
    simBtn.title = "预览微珠状态形变";
    simBtn.setAttribute("aria-label", "模拟新卡点");
    simBtn.append(iconEl(document, "bell-plus", { size: 12 }));
    simBtn.addEventListener("click", () => simulateBlocker());
    const quietBtn = document.createElement("button");
    quietBtn.id = "ov-quiet-btn";
    quietBtn.type = "button";
    quietBtn.className = `ov-foot-btn${page.quietMode ? " is-quiet-on" : ""}`;
    quietBtn.title = "分级静默模式（压制 P1/P2 弹窗，保留 P0 紧急提醒）";
    quietBtn.setAttribute("aria-label", "分级静默模式");
    quietBtn.setAttribute("aria-pressed", String(page.quietMode));
    quietBtn.append(iconEl(document, "sleep", { size: 12 }));
    quietBtn.addEventListener("click", () => {
      deps.setQuietMode(!page.quietMode);
      showToast(page.quietMode ? "分级静默已开（仅 P0 弹窗）" : "已恢复全部提醒");
    });
    const histBtn = document.createElement("button");
    histBtn.id = "ov-history-btn";
    histBtn.type = "button";
    histBtn.className = "ov-foot-btn";
    histBtn.title = "本次会话决策与操作记录";
    histBtn.setAttribute("aria-label", "决策记录");
    histBtn.append(iconEl(document, "clock", { size: 12 }));
    histBtn.addEventListener("click", () => {
      state.showHistory = !state.showHistory;
      histBtn.classList.toggle("is-quiet-on", state.showHistory);
      render(true);
      triggerJelly();
    });
    const snoozeRestoreBtn = document.createElement("button");
    snoozeRestoreBtn.id = "ov-snooze-restore";
    snoozeRestoreBtn.type = "button";
    snoozeRestoreBtn.className = "ov-foot-btn";
    snoozeRestoreBtn.hidden = true;
    snoozeRestoreBtn.addEventListener("click", () => {
      deps.unsnoozeAllBlockers();
      showToast("已恢复全部暂缓待决");
    });
    const summaryTxt = t("span", "", { className: "hint mono" });
    summaryTxt.id = "ov-summary";
    footLeft.append(simBtn, quietBtn, histBtn, snoozeRestoreBtn, summaryTxt);

    const openFullBtn = document.createElement("button");
    openFullBtn.id = "ov-open-full";
    openFullBtn.type = "button";
    openFullBtn.className = "ov-foot-btn is-primary";
    openFullBtn.title = "打开完整 Batolin 画布";
    openFullBtn.append(
      iconEl(document, "canvas", { size: 12 }),
      iconEl(document, "external-arrow", { size: 11 }),
    );
    openFullBtn.addEventListener("click", () => {
      if (nativeOverlayBridge() !== null) {
        postNativeOverlay({ type: "openFull" });
        setMode("hidden");
      } else {
        window.name = "";
        delete document.documentElement.dataset["batolinSurface"];
        document.body.classList.remove("is-overlay-preview");
        location.reload();
      }
    });
    foot.append(footLeft, openFullBtn);

    cardBody.append(searchRow, attachTray, barRow, list, foot);
    vessel.append(signalBar, dropZone, cardBody);
    shell.append(vessel);

    // Browser-only preview controls mounted on body
    if (nativeOverlayBridge() === null) {
      document.getElementById("ov-preview-dock")?.remove();
      const dock = document.createElement("div");
      dock.id = "ov-preview-dock";
      dock.className = "ov-preview-dock";
      dock.append(t("span", "信号微珠浮层"));
      const mk = (/** @type {string} */ label, /** @type {() => void} */ fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ov-foot-btn";
        b.textContent = label;
        b.addEventListener("click", fn);
        return b;
      };
      dock.append(
        mk("微珠", () => {
          const { blockers } = collectData();
          const isAlert = blockers.some((b) => isAlertBlocker(b));
          triggerSignal(isAlert ? "alert" : "question", { autoExpandMs: 0 });
        }),
        mk("P1 提醒", () => simulateBlocker("P1")),
        mk("P0 预警 !", () => simulateBlocker("P0")),
        mk("完成 ✓", () => simulateDone()),
        mk("拖拽区", () => setNativeDropHover(state.mode !== "drop")),
        mk("展开 ⌥B", () => setMode("expanded")),
        mk("隐形", () => absorbToHidden()),
      );
      document.body.append(dock);
    }

    // Host command receiver for native macOS shell (⌥B hotkey, Menu Bar & Drop-to-Dispatch)
    /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window))["__batolinOverlay"] = {
      /** @param {string} cmd */
      onCommand: (cmd) => {
        if (cmd === "toggle") {
          if (state.mode === "expanded") collapseSmart(false);
          else setMode("expanded");
        } else if (cmd === "expand") {
          setMode("expanded");
        } else if (cmd === "collapse") {
          collapseSmart(false);
        } else if (cmd === "forceHide") {
          state.tucked = true;
          setMode("hidden");
        } else if (cmd === "bead") {
          const { blockers } = collectData();
          const isAlert = blockers.some((b) => isAlertBlocker(b));
          triggerSignal(isAlert ? "alert" : "question", { autoExpandMs: 0 });
        } else if (cmd === "pill") {
          setMode("pill");
        } else if (cmd === "simulateBlocker") {
          simulateBlocker("P1");
        } else if (cmd === "simulateAlert") {
          simulateBlocker("P0");
        } else if (cmd === "simulateDone") {
          simulateDone();
        } else if (cmd === "replaySummon") {
          replaySummon();
        }
      },
      /** @param {boolean} active */
      onDropHover: (active) => setNativeDropHover(active === true),
      /** @param {any} payload */
      onDropPayload: (payload) => acceptNativeDropPayload(payload),
    };

    el("proposal-backdrop").addEventListener("click", deps.closeProposalSheet);
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!isOverlaySurface) return;
        const target = /** @type {Element | null} */ (e.target);
        if (target === null) return;
        if (
          state.replyKey !== null &&
          target.closest(
            ".ov-inline-form, .ov-inline-detail, .ov-inline-actions, [data-ov-reply-btn], #proposal-sheet, #proposal-backdrop",
          ) === null
        ) {
          state.replyKey = null;
          render(true);
        }
      },
      true,
    );

    window.addEventListener("keydown", (e) => {
      if (!isOverlaySurface || deps.isImeComposing(e)) return;
      if (e.altKey && e.code === "KeyB") {
        e.preventDefault();
        if (state.mode === "expanded") collapseSmart(false);
        else setMode("expanded");
      } else if (e.key === "Escape") {
        if (
          page.activeDecision !== null ||
          page.activeProposal !== null ||
          page.activeJoin !== null
        ) {
          e.preventDefault();
          deps.closeProposalSheet();
          return;
        }
        if (state.inspectedSeat !== null) {
          e.preventDefault();
          state.inspectedSeat = null;
          render(true);
          triggerJelly();
          return;
        }
        if (state.showHistory) {
          e.preventDefault();
          state.showHistory = false;
          document.getElementById("ov-history-btn")?.classList.remove("is-quiet-on");
          render(true);
          return;
        }
        if (state.replyKey !== null) {
          e.preventDefault();
          state.replyKey = null;
          render(true);
          return;
        }
        if (state.mode === "expanded") {
          const active = document.activeElement;
          if (active?.id !== "ov-search") {
            e.preventDefault();
            collapseSmart(false);
          }
        } else if (state.mode === "pill" || state.mode === "drop") {
          e.preventDefault();
          state.pillSticky = false;
          collapseSmart(false);
        }
      } else if (
        page.activeDecision !== null &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !deps.isEditableTarget(e.target)
      ) {
        if (e.key === "s" || e.key === "S") {
          const d = page.activeDecision;
          e.preventDefault();
          deps.snoozeBlocker(d.overlayKey ?? d.key, d.seat, d.line, d.title);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          deps.stepDecisionQueue(-1);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          deps.stepDecisionQueue(1);
        } else if (e.key === " ") {
          e.preventDefault();
          page.decisionCtxExpanded = !page.decisionCtxExpanded;
          deps.renderProposalSheet();
        }
      }
    });
  }

  /** @param {boolean} [force] */
  function render(force = false) {
    ensureDom();
    const ovSearch = /** @type {HTMLInputElement | null} */ (document.getElementById("ov-search"));
    if (ovSearch !== null) {
      ovSearch.placeholder = "筛选席位、Line 或待决项…";
    }

    const { blockers, seats, lineCount, snaps } = collectData();
    const workingSeats = seats.filter(
      (s) => s.state === "working" || s.state === "blocked" || s.state === "failed",
    );
    const hasAlert = blockers.some((b) => isAlertBlocker(b));

    /** @type {{ id: string, line: string, seat: string, seatTitle: string | null, title: string, kind: "delivered" | "needs_input" }[]} */
    const currentDone = [];
    for (const s of snaps) {
      for (const th of s.threads.values()) {
        if (th.status === "done") {
          const dSeat = th.assignees[0] ?? th.opener ?? "agent";
          currentDone.push({
            id: `${s.line}|${th.id}`,
            line: s.line,
            seat: dSeat,
            seatTitle: seatTitle(s.objects.get(dSeat), dSeat),
            title: th.title || "阶段任务已结案",
            kind: "delivered",
          });
        }
      }
    }
    const hasLiveState = seats.length > 0 || blockers.length > 0 || currentDone.length > 0;
    if (!state.doneSeeded && hasLiveState) {
      state.doneSeeded = true;
      for (const d of currentDone) state.seenDoneThreads.add(d.id);
    } else if (state.doneSeeded) {
      const newlyDone = currentDone.filter((d) => !state.seenDoneThreads.has(d.id));
      for (const d of currentDone) state.seenDoneThreads.add(d.id);
      if (
        newlyDone.length > 0 &&
        state.mode !== "expanded" &&
        state.mode !== "drop" &&
        !page.quietMode &&
        !hasAlert &&
        !state.pillSticky
      ) {
        const doneHit = newlyDone[0];
        if (doneHit !== undefined) {
          state.doneBanner = {
            line: doneHit.line,
            seat: doneHit.seat,
            seatTitle: doneHit.seatTitle,
            title: doneHit.title,
            kind: doneHit.kind,
          };
          triggerSignal("done", {
            autoExpandMs: 2500,
            stickyPill: false,
            autoFinishDone: true,
            notifyNative: true,
            skipRender: true,
            priority: "P1",
            seat: doneHit.seat,
            summary: `${doneHit.seatTitle ?? `@${doneHit.seat}`} · ${doneHit.title}`,
          });
        }
      }
    }

    // First-load dedupe seed: quietly drop signal bead if existing blockers wait
    if (!state.bootNudged && hasLiveState) {
      state.bootNudged = true;
      for (const b of blockers) state.seenKeys.add(b.key);
      state.activePill = blockers[0] ?? null;
      if (blockers.length > 0 && state.mode === "hidden") {
        const firstB = blockers[0];
        if (firstB !== undefined) {
          const isFirstAlert = isAlertBlocker(firstB);
          if (!page.quietMode || isFirstAlert) {
            triggerSignal(isFirstAlert ? "alert" : "question", {
              autoExpandMs: 0,
              stickyPill: false,
              notifyNative: true,
              skipRender: true,
              priority: firstB.priority,
              key: firstB.key,
              seat: firstB.seat,
              line: firstB.line,
              summary: `[${firstB.priority}] ${firstB.seatTitle ?? `@${firstB.seat}`} · ${firstB.detail}`,
            });
          }
        }
      }
    } else if (state.bootNudged) {
      for (const b of blockers) {
        if (!state.seenKeys.has(b.key)) {
          state.seenKeys.add(b.key);
          state.activePill = b;
          state.tucked = false;
          state.doneBanner = null;
          if (
            state.mode !== "expanded" &&
            state.mode !== "drop" &&
            shouldNudgeInQuietMode(b.priority, page.quietMode)
          ) {
            const isAlert = isAlertBlocker(b);
            triggerSignal(isAlert ? "alert" : "question", {
              autoExpandMs: isAlert ? 0 : b.priority === "P2" ? 0 : 3500,
              stickyPill: isAlert,
              notifyNative: true,
              skipRender: true,
              priority: b.priority,
              key: b.key,
              seat: b.seat,
              line: b.line,
              summary: `[${b.priority}] ${b.seatTitle ?? `@${b.seat}`} · ${b.detail}`,
            });
          }
        }
      }
    }

    if (
      blockers.length === 0 &&
      state.doneBanner === null &&
      !state.absorbing &&
      (state.mode === "bead" || state.mode === "pill")
    ) {
      absorbToHidden();
    }

    const topB =
      (state.activePill !== null && blockers.some((b) => b.key === state.activePill?.key)
        ? state.activePill
        : blockers[0]) ?? null;

    const activeTone =
      state.doneBanner !== null
        ? "done"
        : topB === null
          ? "idle"
          : isAlertBlocker(topB)
            ? "alert"
            : "question";
    if (
      (state.mode === "bead" || state.mode === "pill") &&
      state.morphTimers.length === 0 &&
      state.beadGlyph !== activeTone
    ) {
      playBeadMorph(activeTone, true);
    }

    const vessel = el("ov-vessel");
    const signalBar = el("ov-signal-bar");
    const dropZone = el("ov-drop-zone");
    const cardBody = el("ov-card-body");
    const keepSummoning = vessel.classList.contains("is-summoning");
    const keepJelly = vessel.classList.contains("is-jelly");
    const keepDrop = vessel.classList.contains("is-bead-drop");
    const keepAbsorb = vessel.classList.contains("is-bead-absorb");
    const keepDrag = vessel.classList.contains("is-drag-over");
    const multiBead = state.mode === "bead" && blockers.length > 1 && state.doneBanner === null;
    const inspecting = state.mode === "expanded" && state.inspectedSeat !== null;
    vessel.className = [
      "ov-vessel",
      `is-${state.mode}`,
      inspecting ? "is-inspecting" : "",
      state.mode === "bead" || state.mode === "pill" ? `tone-${activeTone}` : "",
      multiBead ? "has-multi" : "",
      state.mode === "bead" && state.beadResting && !keepDrop ? "is-resting" : "",
      (state.mode === "bead" || state.mode === "pill") &&
      activeTone === "alert" &&
      !keepDrop &&
      !keepAbsorb
        ? "is-p0-pulse"
        : "",
      keepSummoning ? "is-summoning" : "",
      keepJelly ? "is-jelly" : "",
      keepDrop ? "is-bead-drop" : "",
      keepAbsorb ? "is-bead-absorb" : "",
      keepDrag ? "is-drag-over" : "",
    ]
      .filter(Boolean)
      .join(" ");
    signalBar.hidden = state.mode !== "bead" && state.mode !== "pill";
    dropZone.hidden = state.mode !== "drop";
    cardBody.hidden = state.mode !== "expanded";

    const beadCountEl = el("ov-bead-count");
    beadCountEl.hidden = !(blockers.length > 1 && state.doneBanner === null);
    beadCountEl.textContent = blockers.length > 1 ? String(blockers.length) : "";

    // 1. Render Unified L0.5 Bead + L1 Flow Summary Content
    if (state.mode === "bead" || state.mode === "pill") {
      const done = state.doneBanner;
      const pillSig =
        done !== null
          ? `done|${done.seat}|${done.seatTitle ?? ""}|${done.title}`
          : topB !== null
            ? `b|${topB.key}|${topB.seatTitle ?? ""}|${topB.priority}|${topB.detail}|${blockers.length}`
            : `ok|${lineCount}|${workingSeats.length}`;
      if (force || pillSig !== state.lastPillSig) {
        state.lastPillSig = pillSig;
        const pillContent = el("ov-pill-content");
        pillContent.replaceChildren();
        if (done !== null) {
          const isAsk = done.kind === "needs_input";
          const viewBtn = document.createElement("button");
          viewBtn.type = "button";
          viewBtn.className = "ov-pill-act is-ok";
          viewBtn.textContent = isAsk ? "去回复" : "查看结果";
          viewBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const targetLine = done.line ?? page.line ?? page.current ?? page.lineOrder[0] ?? "";
            state.doneBanner = null;
            state.tab = "all";
            if (done.seat) {
              state.inspectedSeat = { line: targetLine, seat: done.seat };
            }
            setMode("expanded");
          });
          const laterBtn = document.createElement("button");
          laterBtn.type = "button";
          laterBtn.className = "ov-pill-later";
          laterBtn.textContent = "×";
          laterBtn.title = "收起";
          laterBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            absorbToHidden();
          });
          pillContent.append(
            t("span", isAsk ? "等你回复" : "完成", {
              className: `ov-pill-prio ${isAsk ? "is-p1" : "is-ok"}`,
            }),
            t("span", done.seatTitle ?? `@${done.seat}`, {
              className: `ov-pill-seat${done.seatTitle ? " is-titled" : ""}`,
            }),
            t("span", done.title, { className: "ov-pill-msg" }),
            viewBtn,
            laterBtn,
          );
        } else if (topB !== null) {
          const isAlertTop = isAlertBlocker(topB);
          const isQ = topB.kind === "question" || topB.kind === "person_msg";
          const isGovTop = topB.kind === "proposal" || topB.kind === "join";
          const topOpts = topB.question?.optionItems.length ?? 0;
          const prioCls = isAlertTop ? "is-p0" : topB.priority === "P2" ? "is-p2" : "is-p1";
          const act = document.createElement("button");
          act.type = "button";
          act.className = `ov-pill-act ${isAlertTop ? "is-red" : "is-gold"}`;
          const isIdeAskTop = topB.question?.tool === "ask_question";
          act.textContent = isGovTop
            ? topB.kind === "proposal"
              ? "核对"
              : "认领"
            : topOpts > 0
              ? blockers.length > 1
                ? `连拍 (${blockers.length})`
                : `决策 (${topOpts})`
              : isIdeAskTop
                ? "看提问"
                : isQ
                  ? "回复"
                  : "处理";
          act.addEventListener("click", (e) => {
            e.stopPropagation();
            if (isGovTop || (topOpts > 0 && topB.question !== undefined) || isQ) {
              openTopBlocker(topB);
            } else {
              void deps.enterSeatAction(topB.seat, topB.line, act);
            }
          });
          const laterBtn = document.createElement("button");
          laterBtn.type = "button";
          laterBtn.className = "ov-pill-later";
          laterBtn.textContent = "×";
          laterBtn.title = "收束回信号微珠（右键暂收至菜单栏）";
          laterBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            state.pillSticky = false;
            stopPillProgress();
            clearTimeout(state.retractTimer);
            state.mode = "bead";
            state.beadResting = true;
            render(true);
          });
          pillContent.append(
            t("span", topB.priority, { className: `ov-pill-prio ${prioCls}` }),
            t("span", topB.seatTitle ?? `@${topB.seat}`, {
              className: `ov-pill-seat${topB.seatTitle ? " is-titled" : ""}`,
            }),
            t("span", topB.detail, { className: "ov-pill-msg" }),
            ...(blockers.length > 1
              ? [t("span", `+${blockers.length - 1}`, { className: "ov-pill-more" })]
              : []),
            act,
            laterBtn,
          );
        } else {
          pillContent.append(
            t("span", "batolin", { className: "ov-pill-seat" }),
            t("span", `${lineCount} 条线运行平稳 · ${workingSeats.length} 席活跃`, {
              className: "ov-pill-msg",
            }),
          );
        }
      }
    }

    // 2. Render Expanded Floating Deck & In-Place Seat Inspector
    if (state.mode === "expanded") {
      const searchRowEl = document.getElementById("ov-search-row");
      const barRowEl = document.getElementById("ov-bar-row");
      const allSeatsCombined = seats;
      const inspTarget =
        state.inspectedSeat !== null
          ? (allSeatsCombined.find(
              (x) => x.line === state.inspectedSeat?.line && x.seat === state.inspectedSeat?.seat,
            ) ?? null)
          : null;
      if (state.inspectedSeat !== null && inspTarget === null) {
        if (allSeatsCombined.length > 0) {
          state.inspMissingTicks += 1;
          if (state.inspMissingTicks >= 2) {
            state.inspectedSeat = null;
            state.inspMissingTicks = 0;
          }
        }
      } else {
        state.inspMissingTicks = 0;
      }
      const isInsp = inspTarget !== null;
      if (searchRowEl !== null) searchRowEl.hidden = isInsp;
      if (barRowEl !== null) barRowEl.hidden = isInsp;

      const sBeacon = el("ov-search-beacon");
      sBeacon.className = `ov-beacon${blockers.length === 0 ? " is-ok" : ""}`;
      const connLbl = el("ov-conn-pill").lastElementChild;
      if (connLbl !== null) connLbl.textContent = page.connected ? "live" : "offline";
      el("ov-summary").replaceChildren(
        iconEl(document, "orbit", { size: 11 }),
        t("span", ` ${lineCount} · `),
        iconEl(document, "bolt", { size: 11 }),
        t("span", ` ${workingSeats.length}`),
      );

      const snoozed = activeSnoozeEntries(page.snoozedUntil);
      const snoozeBtn = el("ov-snooze-restore");
      snoozeBtn.hidden = snoozed.length === 0;
      if (snoozed.length > 0) {
        snoozeBtn.textContent = `暂缓 ${snoozed.length} · 恢复`;
      }

      /** @type {Record<"needs" | "active" | "all", number>} */
      const counts = {
        needs: blockers.length,
        active: workingSeats.length,
        all: seats.length,
      };
      for (const tid of /** @type {const} */ (["needs", "active", "all"])) {
        const tb = el(`ov-tab-${tid}`);
        const on = state.tab === tid;
        tb.classList.toggle("is-on", on);
        tb.classList.toggle("is-gold-tab", on && tid === "needs" && blockers.length > 0);
        const cntNode = tb.querySelector(".ov-tab-cnt");
        if (cntNode !== null) cntNode.textContent = String(counts[tid]);
      }
      const sliderTone = state.tab === "needs" && blockers.length > 0 ? "is-gold" : "";
      if (!isInsp) {
        const activeTabEl = document.getElementById(`ov-tab-${state.tab}`);
        if (activeTabEl !== null && activeTabEl.offsetWidth > 0) {
          updateSegmentedSlider("ov-tab-slider", `#ov-tab-${state.tab}`, sliderTone);
        } else {
          requestAnimationFrame(() => {
            updateSegmentedSlider("ov-tab-slider", `#ov-tab-${state.tab}`, sliderTone);
          });
        }
      }

      const listEl = el("ov-list");
      const activeInList =
        document.activeElement !== null && listEl.contains(document.activeElement);
      const rawQ = state.query.trim();
      const q =
        state.attachments.length > 0 || rawQ.includes(" ") || rawQ.startsWith("@")
          ? ""
          : rawQ.toLowerCase();
      const inspKey = inspTarget !== null ? `${inspTarget.line}|${inspTarget.seat}` : "";
      const inspMatchingBlocker =
        inspTarget !== null
          ? (blockers.find((b) => b.line === inspTarget.line && b.seat === inspTarget.seat) ?? null)
          : null;
      const inspComp = inspTarget !== null ? seatCompletion(inspTarget.obj) : null;
      const inspSigObj =
        inspTarget !== null
          ? /** @type {Record<string, unknown> | undefined} */ (inspTarget.obj["signals"])
          : undefined;
      const inspTx = normalizeTranscript(inspSigObj?.["transcript"]).slice(-14);
      const inspLastTx = inspTx[inspTx.length - 1];
      const inspSteps =
        inspSigObj?.["steps"] !== null && typeof inspSigObj?.["steps"] === "object"
          ? /** @type {{ items?: { text: string, done?: boolean, active?: boolean }[] }} */ (
              inspSigObj["steps"]
            )
          : null;
      const inspAbort =
        inspSigObj?.["abort"] !== null && typeof inspSigObj?.["abort"] === "object"
          ? /** @type {{ summary?: string }} */ (inspSigObj["abort"])
          : null;
      const inspSig =
        inspTarget !== null
          ? JSON.stringify({
              key: inspTarget.key,
              title: inspTarget.title ?? "",
              state: inspTarget.state,
              ctx: inspTarget.ctx ?? "",
              compId: inspComp?.id ?? "",
              compKind: inspComp?.kind ?? "",
              compLen: inspComp?.body.length ?? 0,
              txLen: inspTx.length,
              txLast: inspLastTx
                ? `${inspLastTx.at}|${inspLastTx.kind}|${inspLastTx.tool ?? ""}|${inspLastTx.text.length}`
                : "",
              steps: (inspSteps?.items ?? []).map(
                (it) => `${it.done ? 1 : it.active ? 2 : 0}:${it.text}`,
              ),
              abort: inspAbort?.summary ?? "",
              blocker: inspMatchingBlocker
                ? `${inspMatchingBlocker.key}:${inspMatchingBlocker.detail}`
                : "",
            })
          : "";
      const listSig = isInsp
        ? `insp|${inspSig}`
        : JSON.stringify({
            tab: state.tab,
            showHistory: state.showHistory,
            histLen: page.decisionHistory.length,
            q,
            replyKey: state.replyKey,
            kbIdx: state.kbIdx,
            bKeys: blockers.map((b) => `${b.key}:${b.seatTitle ?? ""}`),
            sKeys: seats.map((s) => `${s.key}:${s.title ?? ""}:${s.state}:${s.ctx ?? ""}`),
          });

      if (force || (!activeInList && listSig !== state.lastListSig)) {
        const sameInsp = isInsp && inspKey === state.lastRenderedInspKey;
        const prevColScrolls = sameInsp
          ? Array.from(listEl.querySelectorAll(".ov-insp-col")).map((n) => n.scrollTop)
          : [];

        state.lastListSig = listSig;
        state.lastRenderedInspKey = isInsp ? inspKey : "";
        listEl.replaceChildren();
        listEl.classList.toggle("is-inspecting", isInsp);
        if (isInsp && !sameInsp) listEl.scrollTop = 0;

        if (inspTarget !== null) {
          const s = inspTarget;
          const comp = seatCompletion(s.obj);
          const sigObj = /** @type {Record<string, unknown> | undefined} */ (s.obj["signals"]);
          const abortObj =
            sigObj?.["abort"] !== null && typeof sigObj?.["abort"] === "object"
              ? /** @type {{ summary?: string }} */ (sigObj["abort"])
              : null;
          const stepsObj =
            sigObj?.["steps"] !== null && typeof sigObj?.["steps"] === "object"
              ? /** @type {{ items?: { text: string, done?: boolean, active?: boolean }[] }} */ (
                  sigObj["steps"]
                )
              : null;
          const txItems = normalizeTranscript(sigObj?.["transcript"]).slice(-14);
          const wt = extractWorktreeStatus(s.obj);
          const sHealth = s.ctx !== null ? contextHealth(s.ctx) : null;
          const matchingBlocker = blockers.find((b) => b.line === s.line && b.seat === s.seat);

          const wrap = document.createElement("div");
          wrap.className = "ov-inspector";

          const head = document.createElement("div");
          head.className = "ov-insp-head";
          const headLeft = document.createElement("div");
          headLeft.className = "ov-insp-head-left";
          const backBtn = document.createElement("button");
          backBtn.type = "button";
          backBtn.className = "ov-foot-btn";
          backBtn.title = "返回席位列表 (Esc)";
          backBtn.append(iconEl(document, "chevron-left", { size: 12 }), t("span", "返回"));
          backBtn.addEventListener("click", () => {
            state.inspectedSeat = null;
            render(true);
            triggerJelly();
          });
          const dot = document.createElement("span");
          dot.className = `ov-row-dot is-${s.state}`;
          headLeft.append(
            backBtn,
            dot,
            t("span", s.title ?? `@${s.seat}`, { className: "ov-insp-title" }),
            t("span", `@${s.seat}`, { className: "ov-insp-handle" }),
            ...(sHealth !== null
              ? [t("span", `${sHealth.pct}%`, { className: `ov-ctx-pill is-${sHealth.tier}` })]
              : []),
          );

          const headActs = document.createElement("div");
          headActs.className = "ov-insp-acts";
          if (hostCapabilities(s.obj).canAttach) {
            const enterBtn = document.createElement("button");
            enterBtn.type = "button";
            enterBtn.className = "ov-foot-btn";
            enterBtn.title = "通过 seat.enter 进入宿主终端";
            enterBtn.append(iconEl(document, "terminal", { size: 11 }), t("span", "进入"));
            enterBtn.addEventListener("click", () => {
              void deps.enterSeatAction(s.seat, s.line, enterBtn);
            });
            headActs.append(enterBtn);
          }
          if (s.state === "working") {
            const stopBtn = document.createElement("button");
            stopBtn.type = "button";
            stopBtn.className = "ov-foot-btn";
            stopBtn.title = "暂停席位 (seat.stop)";
            stopBtn.append(iconEl(document, "stop", { size: 11 }));
            stopBtn.addEventListener("click", () => {
              void deps.lifecycleSeatAction("seat.stop", s.seat, s.line, stopBtn);
            });
            headActs.append(stopBtn);
          } else if (s.state === "failed" || s.state === "start_failed") {
            const clrBtn = document.createElement("button");
            clrBtn.type = "button";
            clrBtn.className = "ov-foot-btn";
            clrBtn.title = "清除故障并重试 (seat.clear)";
            clrBtn.append(iconEl(document, "refresh", { size: 11 }));
            clrBtn.addEventListener("click", () => {
              void deps.lifecycleSeatAction("seat.clear", s.seat, s.line, clrBtn);
            });
            headActs.append(clrBtn);
          }
          head.append(headLeft, headActs);
          wrap.append(head);

          if (abortObj !== null) {
            const abortBar = document.createElement("div");
            abortBar.className = "ov-insp-abort";
            const clearBtn = document.createElement("button");
            clearBtn.type = "button";
            clearBtn.className = "ov-pill-act is-red";
            clearBtn.textContent = "清除并重试";
            clearBtn.addEventListener("click", () => {
              void deps.lifecycleSeatAction("seat.clear", s.seat, s.line, clearBtn);
            });
            abortBar.append(
              t("span", `⚠ 席位异常中断：${abortObj.summary ?? "任务执行中途停止"}`),
              clearBtn,
            );
            wrap.append(abortBar);
          } else if (matchingBlocker !== undefined) {
            const decBar = document.createElement("div");
            decBar.className = "ov-row is-blocker";
            const decMain = document.createElement("div");
            decMain.className = "ov-row-main";
            const openBtn = document.createElement("button");
            openBtn.type = "button";
            openBtn.className = "btn-gold sm";
            openBtn.textContent = "进入处理";
            openBtn.addEventListener("click", () => {
              void deps.enterSeatAction(s.seat, s.line, openBtn);
            });
            decMain.append(
              t("span", matchingBlocker.priority, {
                className: `prio-tag is-${matchingBlocker.priority.toLowerCase()}`,
              }),
              t("span", matchingBlocker.detail, { className: "ov-row-text" }),
              openBtn,
            );
            decBar.append(decMain);
            wrap.append(decBar);
          }

          const bodyGrid = document.createElement("div");
          bodyGrid.className = "ov-insp-body";

          const leftCol = document.createElement("div");
          leftCol.className = "ov-insp-col";
          leftCol.append(t("span", "当前进度与状态", { className: "ov-insp-sec-lbl" }));
          if (wt !== null) {
            leftCol.append(
              t("span", `git: ${wt.branch}${wt.dirty ? ` (${wt.dirtyCount} 改动)` : " (干净)"}`, {
                className: "badge-muted mono",
              }),
            );
          }
          if (stepsObj?.items && stepsObj.items.length > 0) {
            for (const item of stepsObj.items) {
              const sRow = document.createElement("div");
              sRow.className = `ov-insp-step${item.done ? " is-done" : item.active ? " is-now" : ""}`;
              sRow.append(
                iconEl(document, item.done ? "check" : item.active ? "pulse" : "clock", {
                  size: 11,
                }),
                t("span", item.text),
              );
              leftCol.append(sRow);
            }
          } else {
            leftCol.append(
              t("span", "暂无结构化步骤，请查看右侧只读会话记录", { className: "hint" }),
            );
          }

          const rightCol = document.createElement("div");
          rightCol.className = "ov-insp-col";
          const showResultCard = comp !== null && s.state !== "working" && s.state !== "failed";
          if (showResultCard && comp !== null) {
            const resCard = document.createElement("div");
            resCard.className = `ov-insp-result${comp.kind === "needs_input" ? " is-needs-input" : ""}`;
            const rHead = document.createElement("div");
            rHead.className = "dr-head";
            const rLeft = document.createElement("div");
            rLeft.className = "dr-head-left";
            const rBadge = document.createElement("span");
            rBadge.className = "dr-badge";
            rBadge.append(
              iconEl(document, comp.kind === "needs_input" ? "question" : "check", { size: 11 }),
              t("span", comp.kind === "needs_input" ? "本轮结束 · 等待输入" : "本轮已完成"),
            );
            /** @type {string[]} */
            const rBits = [];
            const rRel = formatRelativeShort(comp.finishedAt);
            if (rRel) rBits.push(rRel);
            const rDur = formatDurationShort(comp.durationMs);
            if (rDur) rBits.push(`耗时 ${rDur}`);
            if (comp.toolSteps > 0) rBits.push(`${comp.toolSteps} 步`);
            rLeft.append(
              rBadge,
              ...(rBits.length > 0 ? [t("span", rBits.join(" · "), { className: "dr-meta" })] : []),
            );
            const cpBtn = document.createElement("button");
            cpBtn.type = "button";
            cpBtn.className = "ov-foot-btn";
            cpBtn.append(iconEl(document, "copy", { size: 10 }), t("span", "复制"));
            cpBtn.addEventListener("click", () => deps.copyText(comp.body, cpBtn));
            rHead.append(rLeft, cpBtn);
            resCard.append(rHead);
            if (comp.promptPreview !== "") {
              resCard.append(t("div", `问：${comp.promptPreview}`, { className: "dr-prompt" }));
            }
            const inspMdKey = `insp|${inspKey}|${comp.id || comp.finishedAt || "result"}`;
            resCard.append(
              renderMarkdown(document, comp.body, {
                collapsible: true,
                expanded: state.expandedMdKeys.has(inspMdKey),
                onToggleExpand: (next) => {
                  if (next) state.expandedMdKeys.add(inspMdKey);
                  else state.expandedMdKeys.delete(inspMdKey);
                },
                collapseChars: 1200,
                collapseLines: 18,
                onCopy: deps.copyText,
              }),
            );
            rightCol.append(resCard);
          }

          const renderTxItemsInto = (/** @type {HTMLElement} */ host) => {
            for (const item of txItems) {
              const isAb = item.kind === "unknown" && item.tool === "system_abort";
              const isTool = item.kind === "tool_call" || item.kind === "tool_result";
              const card = document.createElement("div");
              card.className = `ov-insp-tx-item${item.kind === "user" ? " is-user" : isAb ? " is-abort" : isTool ? " is-tool" : ""}`;
              const roleLabel =
                item.kind === "user"
                  ? "你"
                  : item.kind === "assistant"
                    ? (s.title ?? `@${s.seat}`)
                    : isAb
                      ? "系统异常"
                      : item.tool || item.kind.toUpperCase();
              card.append(t("span", roleLabel, { className: "ov-insp-tx-meta" }));
              if (item.kind === "assistant") {
                card.append(
                  renderMarkdown(document, item.text, {
                    className: "ov-insp-tx-body",
                    onCopy: deps.copyText,
                  }),
                );
              } else {
                card.append(
                  t("div", item.text.slice(0, isTool ? 280 : 900), {
                    className: "ov-insp-tx-body",
                    multiline: !isTool,
                  }),
                );
              }
              host.append(card);
            }
          };

          if (showResultCard) {
            if (txItems.length > 0) {
              const fold = document.createElement("details");
              fold.className = "ov-insp-tx-fold";
              fold.open = state.inspTxFoldOpen.has(inspKey);
              fold.addEventListener("toggle", () => {
                if (fold.open) state.inspTxFoldOpen.add(inspKey);
                else state.inspTxFoldOpen.delete(inspKey);
              });
              const sum = document.createElement("summary");
              sum.textContent = `过程与历史记录 (${txItems.length} 条) ▸`;
              fold.append(sum);
              renderTxItemsInto(fold);
              rightCol.append(fold);
            }
          } else {
            rightCol.append(
              t("span", `近期只读会话 (${txItems.length})`, { className: "ov-insp-sec-lbl" }),
            );
            if (txItems.length === 0) {
              rightCol.append(
                t("span", "该席位暂无本地会话记录帧。", {
                  className: "hint",
                }),
              );
            } else {
              renderTxItemsInto(rightCol);
              if (!sameInsp) {
                requestAnimationFrame(() => {
                  rightCol.scrollTop = rightCol.scrollHeight;
                });
              }
            }
          }

          bodyGrid.append(leftCol, rightCol);
          wrap.append(bodyGrid);

          const composeWrap = document.createElement("div");
          composeWrap.className = "ov-insp-compose-wrap";
          const noteRow = document.createElement("div");
          noteRow.className = "ov-insp-compose";
          noteRow.append(t("span", SENDING_UNAVAILABLE_MESSAGE, { className: "hint" }));
          composeWrap.append(noteRow);
          wrap.append(composeWrap);

          listEl.append(wrap);
          if (sameInsp) {
            const cols = listEl.querySelectorAll(".ov-insp-col");
            prevColScrolls.forEach((top, idx) => {
              const col = cols[idx];
              if (col !== undefined && top > 0) col.scrollTop = top;
            });
          }
        } else if (state.showHistory) {
          /** @type {Record<import("./notify.js").HistoryKind, string>} */
          const labels = {
            gov: "治理",
            seat: "席位",
            snooze: "暂缓",
          };
          if (page.decisionHistory.length === 0) {
            listEl.append(t("div", "本次会话暂无操作记录", { className: "ov-empty" }));
          } else {
            for (const h of page.decisionHistory.slice(0, 12)) {
              const row = document.createElement("div");
              row.className = "hist-row";
              row.append(
                t("span", formatHistoryTime(h.ts), { className: "hist-time" }),
                t("span", labels[h.kind], { className: `hist-tag is-${h.kind}` }),
                t("span", `@${h.seat} · ${h.summary}`, { className: "hist-main" }),
              );
              listEl.append(row);
            }
          }
        } else if (state.tab === "needs") {
          const filtered = blockers.filter(
            (b) =>
              !q ||
              b.seat.toLowerCase().includes(q) ||
              (b.seatTitle ?? "").toLowerCase().includes(q) ||
              b.line.toLowerCase().includes(q) ||
              b.detail.toLowerCase().includes(q),
          );
          if (filtered.length === 0) {
            listEl.append(
              t("div", q ? "没有匹配的待决项" : "全部畅通，当前无阻塞席位", {
                className: "ov-empty",
              }),
            );
          } else {
            const shown = filtered.slice(0, 5);
            state.kbIdx = Math.min(state.kbIdx, shown.length - 1);
            shown.forEach((b, idx) => {
              const row = document.createElement("div");
              row.className = `ov-row is-blocker is-clickable${b.bad ? " is-bad" : ""}${idx === state.kbIdx ? " is-kb-focus" : ""}`;
              const mainRow = document.createElement("div");
              mainRow.className = "ov-row-main";
              const dot = document.createElement("span");
              dot.className = `ov-row-dot ${b.bad ? "is-failed" : "is-blocked"}`;
              const acts = document.createElement("div");
              acts.className = "ov-row-acts";

              const isQ = b.kind === "question" || b.kind === "person_msg";
              const isGov = b.kind === "proposal" || b.kind === "join";
              const optCount = b.question?.optionItems.length ?? 0;
              const bSeatObj =
                b.line === page.line
                  ? page.status.objects.get(b.seat)
                  : page.allLines.get(b.line)?.objects.get(b.seat);
              const snoozeBtnRow = document.createElement("button");
              snoozeBtnRow.type = "button";
              snoozeBtnRow.className = "ov-foot-btn";
              snoozeBtnRow.title = "暂缓 15 分钟";
              snoozeBtnRow.setAttribute("aria-label", "暂缓 15 分钟");
              snoozeBtnRow.append(iconEl(document, "clock", { size: 11 }));
              snoozeBtnRow.addEventListener("click", (ev) => {
                ev.stopPropagation();
                deps.snoozeBlocker(b.key, b.seat, b.line, b.detail);
              });
              acts.append(snoozeBtnRow);

              /** @type {() => void} */
              let runPrimary = () => {};
              if (isGov) {
                runPrimary = () => {
                  if (b.proposal !== undefined) deps.openProposalSheet(b.proposal);
                  else if (b.join !== undefined) deps.openJoinSheet(b.join);
                };
                const gBtn = document.createElement("button");
                gBtn.type = "button";
                gBtn.className = "btn-gold sm";
                gBtn.dataset["ovPrimary"] = "1";
                gBtn.title = b.kind === "proposal" ? "核对并确认提案" : "认领新设备加入";
                gBtn.append(
                  iconEl(document, b.kind === "proposal" ? "key" : "shield", { size: 12 }),
                );
                gBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  runPrimary();
                });
                acts.append(gBtn);
              } else if (optCount > 0 && b.question !== undefined) {
                const decQ = b.question;
                runPrimary = () =>
                  deps.openDecisionSheet({
                    key: b.key,
                    overlayKey: b.key,
                    line: b.line,
                    seat: b.seat,
                    priority: b.priority,
                    title: decQ.title ?? b.detail,
                    detail: decQ.detail ?? decQ.text ?? b.detail,
                    ...(b.threadId !== undefined ? { threadId: b.threadId } : {}),
                    question: decQ,
                  });
                const dBtn = document.createElement("button");
                dBtn.type = "button";
                dBtn.className = "btn-gold sm";
                dBtn.dataset["ovPrimary"] = "1";
                dBtn.title = `查看问题与 ${optCount} 个候选项`;
                dBtn.append(iconEl(document, "layers", { size: 12 }), t("span", String(optCount)));
                dBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  runPrimary();
                });
                acts.append(dBtn);
              } else if (isQ) {
                runPrimary = () => {
                  state.replyKey = state.replyKey === b.key ? null : b.key;
                  render(true);
                  triggerJelly();
                };
                const rBtn = document.createElement("button");
                rBtn.type = "button";
                rBtn.className = "btn-gold sm";
                rBtn.dataset["ovPrimary"] = "1";
                rBtn.dataset["ovReplyBtn"] = "1";
                rBtn.title = state.replyKey === b.key ? "收起详情" : `查看 @${b.seat} 提问详情`;
                rBtn.append(
                  iconEl(document, state.replyKey === b.key ? "close" : "question", { size: 12 }),
                );
                rBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  runPrimary();
                });
                acts.append(rBtn);
              } else if (bSeatObj !== undefined && !b.simulated) {
                const inspBtn = document.createElement("button");
                inspBtn.type = "button";
                inspBtn.className = "btn-gold sm";
                inspBtn.dataset["ovPrimary"] = "1";
                inspBtn.title = `查看「${b.seatTitle ?? `@${b.seat}`}」详情`;
                inspBtn.append(iconEl(document, "transcript", { size: 12 }), t("span", "查看详情"));
                runPrimary = () => {
                  state.inspectedSeat = { line: b.line, seat: b.seat };
                  render(true);
                  triggerJelly();
                };
                inspBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  runPrimary();
                });
                acts.append(inspBtn);
              } else {
                const eBtn = document.createElement("button");
                eBtn.type = "button";
                eBtn.className = "btn-gold sm";
                eBtn.dataset["ovPrimary"] = "1";
                eBtn.title =
                  b.canAttach === false
                    ? "仅支持查看只读会话记录"
                    : `通过 seat.enter 进入 @${b.seat}`;
                eBtn.append(
                  iconEl(document, b.canAttach === false ? "transcript" : "terminal", { size: 12 }),
                );
                runPrimary = () => {
                  if (b.canAttach === false) {
                    showToast(`${b.seat} 不支持终端接入，请打开看板查看只读会话记录`);
                    return;
                  }
                  if (!b.simulated) {
                    void deps.enterSeatAction(b.seat, b.line, eBtn);
                  } else {
                    state.resolvedKeys.add(b.key);
                    render(true);
                  }
                };
                eBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  runPrimary();
                });
                acts.append(eBtn);
              }
              row.addEventListener("click", (ev) => {
                const target = /** @type {Element | null} */ (ev.target);
                if (target !== null && target.closest("button, input, form, a") !== null) return;
                runPrimary();
              });

              const bSeatSpan = t("span", b.seatTitle ?? `@${b.seat}`, {
                className: `ov-row-seat${b.seatTitle ? " is-titled" : ""}`,
              });
              if (b.seatTitle) bSeatSpan.title = `${b.seatTitle} (@${b.seat})`;
              const bAv =
                !isGov && b.seat
                  ? createAvatarMedallion(
                      document,
                      getSeatAvatar(b.seat, { line: b.line, title: b.seatTitle ?? null }),
                      {
                        size: 20,
                        state: b.bad ? "failed" : "blocked",
                        className: "ov-seat-av",
                      },
                    )
                  : null;
              mainRow.append(
                ...(bAv !== null ? [bAv] : [dot]),
                t("span", b.priority, { className: `prio-tag is-${b.priority.toLowerCase()}` }),
                bSeatSpan,
                ...(lineCount > 1 || isGov
                  ? [t("span", b.line, { className: "ov-row-line" })]
                  : []),
                t("span", b.detail, { className: "ov-row-text" }),
                acts,
              );
              row.append(mainRow);

              if (isQ && state.replyKey === b.key) {
                const detailBox = document.createElement("div");
                detailBox.className = "ov-inline-detail";
                const dHead = document.createElement("div");
                dHead.className = "ov-inline-detail-head";
                dHead.append(
                  t("span", `${b.seatTitle ?? `@${b.seat}`} · 提问详情`, {
                    className: "ov-inline-detail-lbl",
                  }),
                );
                if (bSeatObj !== undefined) {
                  const openSeatBtn = document.createElement("button");
                  openSeatBtn.type = "button";
                  openSeatBtn.className = "ov-foot-btn";
                  openSeatBtn.textContent = "查看完整会话";
                  openSeatBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    state.replyKey = null;
                    state.inspectedSeat = { line: b.line, seat: b.seat };
                    render(true);
                    triggerJelly();
                  });
                  dHead.append(openSeatBtn);
                }
                const blkMdKey = `blk|${b.key}`;
                detailBox.append(
                  dHead,
                  renderMarkdown(document, b.fullBody || b.detail, {
                    className: "ov-inline-detail-body",
                    collapsible: true,
                    expanded: state.expandedMdKeys.has(blkMdKey),
                    onToggleExpand: (next) => {
                      if (next) state.expandedMdKeys.add(blkMdKey);
                      else state.expandedMdKeys.delete(blkMdKey);
                    },
                    collapseChars: 750,
                    collapseLines: 12,
                    onCopy: deps.copyText,
                  }),
                );
                row.append(detailBox);

                const unavail = document.createElement("div");
                unavail.className = "ov-inline-actions";
                unavail.append(t("span", SENDING_UNAVAILABLE_MESSAGE, { className: "hint" }));
                if (!b.simulated && b.canAttach !== false) {
                  const enterBtn = document.createElement("button");
                  enterBtn.type = "button";
                  enterBtn.className = "btn-gold sm";
                  enterBtn.append(
                    iconEl(document, "terminal", { size: 11 }),
                    t("span", "进入处理"),
                  );
                  enterBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    void deps.enterSeatAction(b.seat, b.line, enterBtn);
                  });
                  unavail.append(enterBtn);
                }
                row.append(unavail);
              }
              listEl.append(row);
            });
          }
        } else {
          const pool = state.tab === "active" ? workingSeats : seats;
          const multiDevice = new Set(seats.map((s) => s.device)).size > 1;
          const filtered = pool.filter(
            (s) =>
              !q ||
              s.seat.toLowerCase().includes(q) ||
              (s.title ?? "").toLowerCase().includes(q) ||
              s.line.toLowerCase().includes(q) ||
              s.device.toLowerCase().includes(q),
          );
          if (filtered.length === 0) {
            listEl.append(t("div", "没有匹配的席位", { className: "ov-empty" }));
          } else {
            const shown = filtered;
            state.kbIdx = Math.min(state.kbIdx, shown.length - 1);
            const hasGroupedSeats = shown.some((s) => seatGroup(s.obj) !== null);
            const sqDotHex = (/** @type {string} */ c) =>
              c === "gold"
                ? "#f5b82e"
                : c === "emerald"
                  ? "#10b981"
                  : c === "violet"
                    ? "#8b5cf6"
                    : c === "coral"
                      ? "#f97316"
                      : c === "slate"
                        ? "#94a3b8"
                        : "#0ea5e9";
            const renderSeatListItem = (
              /** @type {(typeof shown)[number]} */ s,
              /** @type {number} */ idx,
            ) => {
              const row = document.createElement("div");
              row.className = `ov-row is-clickable${idx === state.kbIdx ? " is-kb-focus" : ""}`;
              const mainRow = document.createElement("div");
              mainRow.className = "ov-row-main";
              const acts = document.createElement("div");
              acts.className = "ov-row-acts";

              const openInspector = () => {
                state.inspectedSeat = { line: s.line, seat: s.seat };
                render(true);
                triggerJelly();
              };
              const sHealth = s.ctx !== null ? contextHealth(s.ctx) : null;
              if (s.state === "working") {
                const stopBtn = document.createElement("button");
                stopBtn.type = "button";
                stopBtn.className = "ov-foot-btn";
                stopBtn.title = `暂停 ${s.title ?? `@${s.seat}`} (seat.stop)`;
                stopBtn.append(iconEl(document, "stop", { size: 11 }));
                stopBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  void deps.lifecycleSeatAction("seat.stop", s.seat, s.line, stopBtn);
                });
                acts.append(stopBtn);
              } else if (s.state === "failed" || s.state === "start_failed") {
                const recBtn = document.createElement("button");
                recBtn.type = "button";
                recBtn.className = "ov-foot-btn";
                recBtn.title = `清除并重试 ${s.title ?? `@${s.seat}`} (seat.clear)`;
                recBtn.append(iconEl(document, "refresh", { size: 11 }));
                recBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  void deps.lifecycleSeatAction("seat.clear", s.seat, s.line, recBtn);
                });
                acts.append(recBtn);
              }
              if (hostCapabilities(s.obj).canAttach) {
                const enterBtn = document.createElement("button");
                enterBtn.type = "button";
                enterBtn.className = "ov-foot-btn";
                enterBtn.title = `进入 @${s.seat} (seat.enter)`;
                enterBtn.append(iconEl(document, "terminal", { size: 11 }));
                enterBtn.addEventListener("click", (ev) => {
                  ev.stopPropagation();
                  void deps.enterSeatAction(s.seat, s.line, enterBtn);
                });
                acts.append(enterBtn);
              }

              const dispBtn = document.createElement("button");
              dispBtn.type = "button";
              dispBtn.className = "ov-foot-btn is-primary";
              dispBtn.dataset["ovPrimary"] = "1";
              dispBtn.title = `查看「${s.title ?? `@${s.seat}`}」状态与只读会话`;
              dispBtn.append(iconEl(document, "transcript", { size: 11 }));
              dispBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                openInspector();
              });
              row.addEventListener("click", (ev) => {
                const target = /** @type {Element | null} */ (ev.target);
                if (target !== null && target.closest("button, input, form, a") !== null) return;
                openInspector();
              });
              acts.append(dispBtn);

              const isPrim = page.primarySeats.get(s.line)?.has(s.seat) === true;
              const seatLabelSpan = t("span", s.title ?? `@${s.seat}`, {
                className: `ov-row-seat${s.title ? " is-titled" : ""}`,
              });
              if (s.title) seatLabelSpan.title = `${s.title} (@${s.seat})`;
              const subMeta = s.title
                ? `@${s.seat}${multiDevice ? ` · ${s.device}` : ""}`
                : s.device;
              const sAv = createAvatarMedallion(
                document,
                getSeatAvatar(s.seat, { line: s.line, title: s.title, isHub: s.isHub }),
                {
                  size: 20,
                  state: s.state,
                  className: "ov-seat-av",
                },
              );
              const sBg = seatBackground(s.obj);
              mainRow.append(
                sAv,
                iconEl(document, s.isHub ? "hub" : hostIconName(s.host), { size: 12 }),
                ...(isPrim
                  ? [iconEl(document, "star-solid", { size: 10, className: "t-primary-star" })]
                  : []),
                seatLabelSpan,
                ...(sBg !== null
                  ? [
                      (() => {
                        const bp = document.createElement("span");
                        bp.className = `ov-bg-pill${sBg.count === 0 && sBg.pausedCount > 0 ? " is-paused" : ""}`;
                        bp.title = `后台任务：${sBg.summary}`;
                        bp.append(
                          iconEl(document, "cloud", { size: 10 }),
                          t("span", sBg.count > 0 ? String(sBg.count) : "暂停"),
                        );
                        return bp;
                      })(),
                    ]
                  : []),
                ...(lineCount > 1 ? [t("span", s.line, { className: "ov-row-line" })] : []),
                t("span", subMeta, {
                  className: `ov-row-text${s.title ? " is-handle" : ""}`,
                }),
                ...(sHealth !== null
                  ? [t("span", `${sHealth.pct}%`, { className: `ov-ctx-pill is-${sHealth.tier}` })]
                  : []),
                acts,
              );
              row.append(mainRow);
              listEl.append(row);
            };

            if (hasGroupedSeats && !q) {
              /** @type {Map<string, { name: string, color: string, items: { s: (typeof shown)[number], idx: number }[] }>} */
              const bySq = new Map();
              /** @type {{ s: (typeof shown)[number], idx: number }[]} */
              const ungrouped = [];
              shown.forEach((s, idx) => {
                const g = seatGroup(s.obj);
                if (g !== null) {
                  const key = `${s.line}:${g.id}`;
                  let bucket = bySq.get(key);
                  if (bucket === undefined) {
                    bucket = {
                      name: lineCount > 1 ? `${s.line} · ${g.name}` : g.name,
                      color: g.color,
                      items: [],
                    };
                    bySq.set(key, bucket);
                  }
                  bucket.items.push({ s, idx });
                } else {
                  ungrouped.push({ s, idx });
                }
              });
              for (const bucket of bySq.values()) {
                const sh = document.createElement("div");
                sh.className = "ov-sq-head";
                const sd = document.createElement("span");
                sd.className = "ov-sq-dot";
                sd.style.background = sqDotHex(bucket.color);
                sh.append(
                  sd,
                  t("span", bucket.name),
                  t("span", String(bucket.items.length), { className: "ov-sq-cnt" }),
                );
                listEl.append(sh);
                for (const item of bucket.items) renderSeatListItem(item.s, item.idx);
              }
              if (ungrouped.length > 0) {
                const uh = document.createElement("div");
                uh.className = "ov-sq-head";
                const ud = document.createElement("span");
                ud.className = "ov-sq-dot";
                ud.style.background = "#94a3b8";
                uh.append(
                  ud,
                  t("span", "未分组 / 总控"),
                  t("span", String(ungrouped.length), { className: "ov-sq-cnt" }),
                );
                listEl.append(uh);
                for (const item of ungrouped) renderSeatListItem(item.s, item.idx);
              }
            } else {
              shown.forEach((s, idx) => {
                renderSeatListItem(s, idx);
              });
            }
          }
        }
      }
    }

    requestAnimationFrame(() =>
      syncNativeGeometry(
        blockers.length,
        workingSeats.length,
        topB !== null ? `${topB.seatTitle ?? `@${topB.seat}`}: ${topB.detail}` : "",
        hasAlert,
      ),
    );
  }

  return {
    state,
    ensureDom,
    render,
    collectData,
    setMode,
    collapseSmart,
    absorbToHidden,
    showToast,
    syncGeometryFromState,
    simulateBlocker,
    simulateDone,
  };
}
