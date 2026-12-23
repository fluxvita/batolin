// batolin ui's main controller (decision 0034 — Linear × Fluxvita Spatial Canvas & Constellation):
//
// - Connects to UiServer via one-time token exchange (boot.js) and WebSocket live streams.
// - Backfills history via `log.query` on connect / line switch before merging `log.follow`,
//   and builds lightweight cross-line snapshots for Constellation Mission Control & Parallel Timelines.
// - Primary Workspace ("画布" / `now`):
//     • Interactive Pan/Zoom/Drag 4D Territory Canvas + Port Drag-to-Connect conditional wires.
//     • Trackpad Pinch Semantic Zoom (< 62% or `G`) -> Multi-Line Constellation + Parallel Multi-Timelines.
//     • Floating Multi-Decision Triage Deck (`#triage-dock`) handling 1..N simultaneous & cross-line blockers.
//     • Global Cross-Line ⌘K Floating Command Palette (`#cmd-palette`) + Skydive Pill (`#skydive-pill`)
//       dispatching to ANY seat on ANY line above ANY view without leaving your current focus.
// - Secondary Views: Threads ("线程" / `collab`) and Ops ("运维" / `dev`), plus Slide-Over Seat Drawer.
//
// Plain DOM text nodes and session-scoped storage only; every string passes through `visible()`.

import {
  AVATAR_EYEWEAR,
  AVATAR_HATS,
  AVATAR_SKINS,
  createAvatarMedallion,
  getAvatarRevision,
  getSeatAvatar,
  resetSeatAvatarOverride,
  setSeatAvatarOverride,
  subscribeAvatarChanges,
} from "./avatars.js";
import { call, PROBLEM_TEXT, startSession } from "./boot.js";
import { renderRelations, renderRoster, renderTasks, renderThread } from "./collab.js";
import { coalesceRender, keyedList } from "./dom.js";
import {
  analyzeDecisionOption,
  collectBackgroundTasks,
  context,
  contextHealth,
  hostCapabilities,
  isArchivedSeat,
  isSeat,
  isSeatUnreadCompletion,
  matchIdeActivityForDecision,
  normalizeTranscript,
  seatBackground,
  seatCompletion,
  seatGroup,
  seatQuestion,
  seatTitle,
  stateClass,
  territoryLayout,
} from "./graph.js";
import { hostIconName, iconEl, rescueFlameEl } from "./icons.js";
import {
  applyStatus,
  doctorGroups,
  latestOnly,
  lineChange,
  lineRows,
  logParams,
  logRow,
  queueRows,
  queueStale,
  refresher,
  rulesView,
  seatRow,
  statusView,
} from "./model.js";
import {
  animateCanvasLineEnter,
  dissolveButtonIntoCanvas,
  drawImageThumb,
  hideOverlaySurface as hideMotionSurface,
  morphButtonInPlace,
  morphSurfaceWithTrigger,
  playNotificationChime as playWebAudioChime,
  prefersReducedMotion,
  showOverlaySurface as showMotionSurface,
  triggerShake,
  updateSegmentedSlider,
} from "./motion.js";
import {
  activeSnoozeEntries,
  collectReviewItems,
  DEFAULT_SNOOZE_MS,
  fireBackgroundDesktopNotification as fireDesktopNotif,
  formatHistoryTime,
  isSnoozed,
  planSeatHandover,
  recordDecisionHistory,
  showLiveNudgeBar,
  snoozeKey,
} from "./notify.js";
import {
  createOverlayController,
  isOverlaySurface,
  nativeOverlayBridge,
  postNativeOverlay,
} from "./overlay.js";
import {
  attachCommandFor,
  captureSvgRects,
  emitTargetRipple,
  initAmbientCanvas,
  initCanvasPanZoom,
  launchSignalPulse,
  playSvgFlip,
  renderCanvasMiniMap,
  renderConstellationCosmos,
  renderPermissionInspector,
  renderTerritoryCanvas,
  renderTimelineRail,
  renderTriageDock,
  SEAT_STATE_TEXT,
} from "./overview.js";
import {
  formatDurationShort,
  formatRelativeShort,
  renderMarkdown,
  textElement,
  visible,
} from "./text.js";
import {
  attentionItems,
  buildPeerSyncNotice,
  buildSquadPointerPrompt,
  buildThreads,
  classifyWebAlertState,
  computeUrgencyLayoutOffsets,
  conditionalTasks,
  deriveDecisionPriority,
  dispatchGuard,
  extractSeatArtifacts,
  extractSeatContextAnchor,
  extractSeatEphemeral,
  extractSeatSignalsMeta,
  extractSyncSummary,
  extractWorktreeStatus,
  isValidSeatName,
  nextPriority,
  nextWildcardSeatName,
  normalizeDecisionInbox,
  normalizeLinkRules,
  normalizeSquadContext,
  normalizeWildcardPools,
  overdueAttentionItems,
  parseInlineTarget,
  parseLinks,
  parseRescuePeerMentions,
  SQUAD_BRIEF_MAX_CHARS,
  seatAttentionKey,
  sharedResourceGraph,
  shouldNudgeInQuietMode,
  subtreeImpact,
  taskTreeSummary,
  threadOrder,
} from "./threads.js";

const AUTO_NEW_TARGET = "__auto__";

const MAX_LOG_ROWS = 500;
const MAX_INLINE_BYTES = 3072;
const PREF_DEFAULT_VIEW = "batolin.ui.defaultView";
const PREF_QUIET_MODE = "batolin.ui.quietMode";
const PREF_NOTIFY_PREFS = "batolin.ui.notifyPrefs";
const PREF_CLOSED_PREFIX = "batolin.ui.closed.";
const PREF_ARCHIVED_PREFIX = "batolin.ui.archived.";
const PREF_OFFSETS_PREFIX = "batolin.ui.offsets.";
const PREF_SEEN_ALERTS_PREFIX = "batolin.ui.seenAlerts.";
const PREF_SEEN_DONE_PREFIX = "batolin.ui.seenDone.";
const PREF_SEEN_COMP_PREFIX = "batolin.ui.seenComp.";
const MAX_PERSISTED_SEEN_KEYS = 300;

/** Last focused element before opening a modal sheet/palette/drawer, for clean keyboard focus return. @type {HTMLElement | null} */
let lastFocusBeforeSheet = null;
/** @type {HTMLElement | null} */
let lastFocusBeforePalette = null;
/** @type {HTMLElement | null} */
let lastFocusBeforeDrawer = null;

/** Saves the current active element before opening a modal overlay. */
function captureFocusTarget() {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/** Restores focus back to a previously saved element if still connected and visible. @param {HTMLElement | null} node */
function restoreFocusTarget(node) {
  if (node?.isConnected && !node.hidden && node.getClientRects().length > 0) {
    requestAnimationFrame(() => node.focus());
  }
}

/** @param {string} id */
function el(id) {
  return /** @type {HTMLElement} */ (document.getElementById(id));
}

/** True during IME composition (e.g. Chinese/Japanese Pinyin input) so Enter/Esc never misfire. @param {KeyboardEvent} e */
function isImeComposing(e) {
  return Boolean(e.isComposing) || e.keyCode === 229;
}

/** @param {EventTarget | null} target */
function isEditableTarget(target) {
  const node = /** @type {HTMLElement | null} */ (target);
  if (node === null) return false;
  const tag = node.tagName;
  return (
    tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(node.isContentEditable)
  );
}

/** True when any modal sheet or command palette is open above the workspace. */
function isModalOpen() {
  return (
    page.paletteOpen ||
    page.activeSpawn !== null ||
    page.activeOrgModal !== null ||
    page.activeDecision !== null ||
    page.activeProposal !== null ||
    page.activeJoin !== null
  );
}

/** Hides floating canvas/cosmos/UI tooltips immediately on pan, zoom, modal open, or route change. */
function hideTooltips() {
  const t1 = document.getElementById("canvas-tooltip");
  if (t1 !== null) t1.hidden = true;
  const t2 = document.getElementById("cosmos-tooltip");
  if (t2 !== null) t2.hidden = true;
  hideUiTooltip();
  closePorcelainMenu();
}

/** @type {Record<string, string>} */
const ORG_COLOR_HEX = {
  sky: "#0ea5e9",
  gold: "#e5a119",
  mint: "#10b981",
  violet: "#8b5cf6",
  coral: "#f97316",
  slate: "#64748b",
};

/** @param {string | undefined} color */
function orgColorHex(color) {
  return ORG_COLOR_HEX[color ?? "sky"] ?? "#0ea5e9";
}

/** @param {Record<string, unknown> | undefined} o */
function seatDotHex(o) {
  const st = stateClass(o?.["state"]);
  if (st === "working") return "#38bdf8";
  if (st === "blocked") return "#e5a119";
  if (st === "failed") return "#e11d48";
  if (st === "idle") return "#10b981";
  return "#94a3b8";
}

/**
 * @typedef {{
 *   kind?: "option" | "sep" | "action",
 *   value?: string,
 *   label?: string,
 *   sub?: string,
 *   dot?: string,
 *   icon?: string,
 *   selected?: boolean,
 *   onSelect?: () => void,
 * }} PorcelainMenuItem
 */

/** @type {{ trigger: HTMLElement | null, items: PorcelainMenuItem[], hiIdx: number }} */
const uiMenuState = { trigger: null, items: [], hiIdx: -1 };

function closePorcelainMenu() {
  const menu = document.getElementById("ui-menu");
  if (menu !== null) {
    menu.classList.remove("is-visible");
    menu.hidden = true;
    menu.replaceChildren();
  }
  if (uiMenuState.trigger !== null) {
    uiMenuState.trigger.classList.remove("is-open");
    uiMenuState.trigger.setAttribute("aria-expanded", "false");
    uiMenuState.trigger = null;
  }
  uiMenuState.items = [];
  uiMenuState.hiIdx = -1;
}

/**
 * Opens the unified frosted porcelain-glass custom dropdown menu anchored to `trigger`.
 * @param {HTMLElement} trigger
 * @param {PorcelainMenuItem[]} items
 */
function openPorcelainMenu(trigger, items) {
  const menu = document.getElementById("ui-menu");
  if (menu === null) return;
  if (uiMenuState.trigger === trigger && !menu.hidden) {
    closePorcelainMenu();
    return;
  }
  closePorcelainMenu();
  closeAvatarPopover();
  hideUiTooltip();

  uiMenuState.trigger = trigger;
  uiMenuState.items = items;
  uiMenuState.hiIdx = items.findIndex((it) => it.kind !== "sep" && it.selected === true);
  trigger.classList.add("is-open");
  trigger.setAttribute("aria-expanded", "true");

  const frag = document.createDocumentFragment();
  items.forEach((it, idx) => {
    if (it.kind === "sep") {
      const sep = document.createElement("div");
      sep.className = "ui-menu-sep";
      frag.append(sep);
      return;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "option";
    btn.dataset["menuIdx"] = String(idx);
    btn.className = `ui-menu-item${it.selected ? " is-selected" : ""}${it.kind === "action" ? " is-action" : ""}`;
    btn.setAttribute("aria-selected", String(Boolean(it.selected)));
    if (it.icon) {
      btn.append(iconEl(document, it.icon, { size: 12 }));
    } else if (it.dot) {
      const dot = document.createElement("span");
      dot.className = "ui-menu-dot";
      dot.style.background = it.dot;
      btn.append(dot);
    }
    const tx = document.createElement("span");
    tx.className = "ui-menu-text";
    tx.append(t("span", it.label ?? "", { className: "ui-menu-lbl" }));
    if (it.sub) tx.append(t("span", it.sub, { className: "ui-menu-sub" }));
    btn.append(tx);
    if (it.selected) {
      const chk = document.createElement("span");
      chk.className = "ui-menu-chk";
      chk.append(iconEl(document, "check", { size: 12 }));
      btn.append(chk);
    }
    btn.addEventListener("pointerenter", () => {
      uiMenuState.hiIdx = idx;
      for (const n of menu.querySelectorAll(".ui-menu-item")) {
        n.classList.toggle("is-hi", n === btn);
      }
    });
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const cb = it.onSelect;
      closePorcelainMenu();
      cb?.();
    });
    frag.append(btn);
  });

  menu.replaceChildren(frag);
  menu.hidden = false;
  menu.classList.remove("is-visible", "is-above");
  menu.style.left = "0px";
  menu.style.top = "0px";

  const tr = trigger.getBoundingClientRect();
  const minW = Math.max(176, Math.round(tr.width));
  menu.style.minWidth = `${minW}px`;
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 6;
  const placeAbove = tr.bottom + gap + mh > vh - 12 && tr.top - gap - mh >= 12;
  const top = placeAbove ? tr.top - mh - gap : tr.bottom + gap;
  const left = Math.max(10, Math.min(vw - mw - 10, tr.left));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  menu.classList.toggle("is-above", placeAbove);
  requestAnimationFrame(() => {
    if (uiMenuState.trigger === trigger && !menu.hidden) menu.classList.add("is-visible");
  });
}

// --- Lightweight Batolin-Spec 3-Slot Avatar Popover (body color · headwear · eyewear) --------

/** @type {{ seat: string | null, line: string | null, trigger: Element | null }} */
const avatarPopoverState = { seat: null, line: null, trigger: null };

function closeAvatarPopover() {
  const pop = document.getElementById("avatar-popover");
  if (pop !== null) {
    pop.classList.remove("is-visible", "is-above");
    pop.hidden = true;
    pop.replaceChildren();
  }
  if (avatarPopoverState.trigger instanceof HTMLElement) {
    avatarPopoverState.trigger.classList.remove("is-open");
  }
  avatarPopoverState.seat = null;
  avatarPopoverState.line = null;
  avatarPopoverState.trigger = null;
}

/**
 * Renders the contents of `#avatar-popover` for the currently open seat (locked role silhouette,
 * customizable skin color, headwear, and eyewear only).
 */
function renderAvatarPopoverBody() {
  const pop = document.getElementById("avatar-popover");
  const seat = avatarPopoverState.seat;
  if (pop === null || seat === null) return;
  const line = avatarPopoverState.line;
  const o = page.status.objects.get(seat);
  const st = o === undefined ? "idle" : stateClass(o["state"]);
  const title = seatTitle(o, seat);
  const isHub = seat === hubOfRules(page.rules);
  const cfg = getSeatAvatar(seat, { line, title, isHub });

  const head = document.createElement("div");
  head.className = "avp-head";
  const idRow = document.createElement("div");
  idRow.className = "avp-id";
  idRow.append(createAvatarMedallion(document, cfg, { size: 34, state: st }));
  const meta = document.createElement("div");
  meta.className = "avp-meta";
  meta.append(
    t("span", title ?? `@${seat}`, { className: "avp-name" }),
    t("span", `${cfg.shapeName} · 形状锁定`, { className: "avp-sub" }),
  );
  idRow.append(meta);

  const headActs = document.createElement("div");
  headActs.className = "avp-head-acts";
  if (cfg.isCustomized) {
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "avp-reset";
    resetBtn.textContent = "还原";
    resetBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      resetSeatAvatarOverride(line, seat);
      renderAvatarPopoverBody();
    });
    headActs.append(resetBtn);
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 12 }));
  closeBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    closeAvatarPopover();
  });
  headActs.append(closeBtn);
  head.append(idRow, headActs);

  // Slot 1: Body Color
  const skinSec = document.createElement("div");
  skinSec.className = "avp-sec";
  const curSkin = AVATAR_SKINS.find((s) => s.id === cfg.skin) ?? AVATAR_SKINS[0];
  const skinLbl = document.createElement("div");
  skinLbl.className = "avp-lbl";
  skinLbl.append(t("span", "身体颜色"), t("span", curSkin.name, { className: "avp-lbl-val" }));
  const skinRow = document.createElement("div");
  skinRow.className = "avp-skins";
  for (const sk of AVATAR_SKINS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `avp-skin${cfg.skin === sk.id ? " is-on" : ""}`;
    b.title = sk.name;
    b.setAttribute("aria-label", sk.name);
    b.style.background = sk.hex;
    if (sk.rim) b.style.borderColor = sk.rim;
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setSeatAvatarOverride(line, seat, { skin: sk.id });
      renderAvatarPopoverBody();
    });
    skinRow.append(b);
  }
  skinSec.append(skinLbl, skinRow);

  // Slot 2: Headwear
  const hatSec = document.createElement("div");
  hatSec.className = "avp-sec";
  hatSec.append(t("div", "头饰", { className: "avp-lbl" }));
  const hatChips = document.createElement("div");
  hatChips.className = "avp-chips";
  for (const h of AVATAR_HATS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `avp-chip${cfg.hat === h.id ? " is-on" : ""}`;
    b.textContent = h.name;
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setSeatAvatarOverride(line, seat, { hat: h.id });
      renderAvatarPopoverBody();
    });
    hatChips.append(b);
  }
  hatSec.append(hatChips);

  // Slot 3: Eyewear
  const eyeSec = document.createElement("div");
  eyeSec.className = "avp-sec";
  eyeSec.append(t("div", "眼镜", { className: "avp-lbl" }));
  const eyeChips = document.createElement("div");
  eyeChips.className = "avp-chips";
  for (const ew of AVATAR_EYEWEAR) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `avp-chip${cfg.eyewear === ew.id ? " is-on" : ""}`;
    b.textContent = ew.name;
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setSeatAvatarOverride(line, seat, { eyewear: ew.id });
      renderAvatarPopoverBody();
    });
    eyeChips.append(b);
  }
  eyeSec.append(eyeChips);

  pop.replaceChildren(head, skinSec, hatSec, eyeSec);
}

/**
 * Opens the lightweight porcelain avatar popover anchored next to `trigger`.
 * @param {string} seat
 * @param {Element | null | undefined} trigger
 */
function openAvatarPopover(seat, trigger) {
  const pop = document.getElementById("avatar-popover");
  if (pop === null) return;
  if (avatarPopoverState.seat === seat && avatarPopoverState.trigger === trigger && !pop.hidden) {
    closeAvatarPopover();
    return;
  }
  closePorcelainMenu();
  closeAvatarPopover();
  hideUiTooltip();

  avatarPopoverState.seat = seat;
  avatarPopoverState.line = page.line;
  avatarPopoverState.trigger = trigger ?? null;
  if (trigger instanceof HTMLElement) trigger.classList.add("is-open");

  renderAvatarPopoverBody();
  pop.hidden = false;
  pop.classList.remove("is-visible", "is-above");
  pop.style.left = "0px";
  pop.style.top = "0px";

  const tr = trigger?.getBoundingClientRect() ?? {
    left: window.innerWidth / 2 - 134,
    right: window.innerWidth / 2,
    top: 80,
    bottom: 108,
    width: 28,
    height: 28,
  };
  const pw = pop.offsetWidth || 268;
  const ph = pop.offsetHeight || 236;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 8;
  const placeAbove = tr.bottom + gap + ph > vh - 12 && tr.top - gap - ph >= 12;
  const top = placeAbove ? tr.top - ph - gap : Math.min(vh - ph - 12, tr.bottom + gap);
  const left = Math.max(10, Math.min(vw - pw - 10, tr.left));
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(Math.max(10, top))}px`;
  pop.classList.toggle("is-above", placeAbove);
  requestAnimationFrame(() => {
    if (avatarPopoverState.seat === seat && !pop.hidden) pop.classList.add("is-visible");
  });
}

subscribeAvatarChanges(() => {
  draw();
  if (page.queueSeat !== null) renderSeatDrawer();
  if (isOverlaySurface) renderOverlayShell(true);
});

function syncLinePickerButton() {
  const lblEl = document.getElementById("line-picker-label");
  const dotEl = document.getElementById("line-picker-dot");
  const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById("line-select"));
  if (lblEl === null || sel === null) return;
  const opt = sel.selectedOptions[0] ?? sel.options[0];
  const curLine = sel.value || page.line || "default";
  const meta = projectMetaFor(curLine);
  lblEl.textContent = visible(opt?.textContent || meta.name || curLine);
  if (dotEl !== null) dotEl.style.background = orgColorHex(meta.color);
}

function syncPaletteLinePickerButton() {
  const lblEl = document.getElementById("pal-line-label");
  const dotEl = document.getElementById("pal-line-dot");
  const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById("pal-line-select"));
  if (lblEl === null || sel === null) return;
  const curLine = sel.value || page.palLine || page.line || "default";
  const meta = projectMetaFor(curLine);
  lblEl.textContent = visible(meta.name || curLine);
  if (dotEl !== null) dotEl.style.background = orgColorHex(meta.color);
}

function syncCollabTargetPickerButton() {
  const lblEl = document.getElementById("composer-to-label");
  const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById("composer-to"));
  if (lblEl === null || sel === null) return;
  const opt = sel.selectedOptions[0] ?? sel.options[0];
  lblEl.textContent = visible(opt?.textContent || "选择席位");
}

/** @type {number | null} */
let uiTipTimer = null;
/** @type {HTMLElement | null} */
let uiTipOwner = null;
let uiTipLastShownAt = 0;

function hideUiTooltip() {
  if (uiTipTimer !== null) {
    clearTimeout(uiTipTimer);
    uiTipTimer = null;
  }
  uiTipOwner = null;
  const tip = document.getElementById("ui-tooltip");
  if (tip !== null) {
    tip.classList.remove("is-visible");
    tip.hidden = true;
  }
}

/**
 * Splits a tooltip string such as `"按紧急度排序 (S)"` into main text + optional shortcut badge.
 * @param {string} raw
 * @returns {{ label: string, kbd: string }}
 */
function parseTooltipLabel(raw) {
  const clean = raw.replace(/\s+/g, " ").trim();
  const m = /^(.+?)\s*\(([A-Za-z0-9⌘⌥⇧⌃.+\-/]+)\)$/.exec(clean);
  if (m !== null && m[1] !== undefined && m[2] !== undefined && m[2].length <= 8) {
    return { label: m[1].trim(), kbd: m[2].trim() };
  }
  return { label: clean, kbd: "" };
}

/**
 * Positions and reveals the porcelain-obsidian hover tooltip for `target`.
 * @param {HTMLElement} target
 * @param {string} rawText
 */
function showUiTooltip(target, rawText) {
  const tip = document.getElementById("ui-tooltip");
  if (tip === null || !target.isConnected) return;
  const { label, kbd } = parseTooltipLabel(rawText);
  if (label === "") return;
  const explicitKbd = target.getAttribute("data-tip-kbd") ?? "";
  const shortcut = explicitKbd !== "" ? explicitKbd : kbd;

  tip.replaceChildren(document.createTextNode(visible(label)));
  if (shortcut !== "") {
    const kEl = document.createElement("kbd");
    kEl.textContent = visible(shortcut);
    tip.append(kEl);
  }
  tip.hidden = false;
  tip.classList.remove("is-visible", "is-above");
  tip.style.left = "0px";
  tip.style.top = "0px";

  const tr = target.getBoundingClientRect();
  const tipW = tip.offsetWidth;
  const tipH = tip.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const gap = 8;

  const placeAbove = tr.bottom + gap + tipH > vh - 10 && tr.top - gap - tipH >= 8;
  const top = placeAbove ? tr.top - tipH - gap : tr.bottom + gap;
  const rawLeft = tr.left + tr.width / 2 - tipW / 2;
  const left = Math.max(10, Math.min(vw - tipW - 10, rawLeft));

  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.classList.toggle("is-above", placeAbove);
  uiTipLastShownAt = Date.now();
  requestAnimationFrame(() => {
    if (uiTipOwner === target && !tip.hidden) tip.classList.add("is-visible");
  });
}

/** Installs global instant hover tooltips (upgrading native `title` to porcelain-obsidian capsules). */
function wireGlobalTooltips() {
  /** @param {EventTarget | null} raw */
  const findTipTarget = (raw) => {
    if (!(raw instanceof Element)) return null;
    // Skip SVG canvas/cosmos nodes that already have rich domain hover cards
    if (raw.closest("#territory-graph, #cosmos-stage")) return null;
    const hit = raw.closest("[data-tip], [title]");
    if (!(hit instanceof HTMLElement)) return null;
    return hit;
  };

  /** @param {HTMLElement} target */
  const resolveTipText = (target) => {
    const liveTitle = target.getAttribute("title");
    if (liveTitle !== null && liveTitle.trim() !== "") {
      target.setAttribute("data-tip", liveTitle);
      target.removeAttribute("title");
      if (!target.hasAttribute("aria-label") && target.textContent?.trim() === "") {
        target.setAttribute("aria-label", liveTitle);
      }
      return liveTitle;
    }
    return target.getAttribute("data-tip") ?? "";
  };

  /** @param {HTMLElement} target @param {boolean} immediate */
  const scheduleTip = (target, immediate) => {
    const text = resolveTipText(target).trim();
    if (text === "") return;
    if (uiTipOwner === target && !el("ui-tooltip").hidden) return;
    if (uiTipTimer !== null) clearTimeout(uiTipTimer);
    uiTipOwner = target;
    const warm = Date.now() - uiTipLastShownAt < 450;
    const delay = immediate ? 40 : warm ? 35 : 155;
    uiTipTimer = window.setTimeout(() => {
      uiTipTimer = null;
      if (uiTipOwner === target) showUiTooltip(target, text);
    }, delay);
  };

  document.addEventListener(
    "pointerover",
    (e) => {
      const target = findTipTarget(e.target);
      if (target === null) {
        if (uiTipOwner !== null) hideUiTooltip();
        return;
      }
      scheduleTip(target, false);
    },
    true,
  );

  document.addEventListener(
    "pointerout",
    (e) => {
      if (uiTipOwner === null) return;
      const rel = findTipTarget(e.relatedTarget);
      if (rel === uiTipOwner) return;
      hideUiTooltip();
    },
    true,
  );

  document.addEventListener(
    "focusin",
    (e) => {
      const target = findTipTarget(e.target);
      if (target?.matches(":focus-visible")) scheduleTip(target, true);
    },
    true,
  );
  document.addEventListener("focusout", hideUiTooltip, true);
  document.addEventListener("pointerdown", hideUiTooltip, true);
  document.addEventListener(
    "scroll",
    (e) => {
      hideUiTooltip();
      if (uiMenuState.trigger !== null) {
        const menu = document.getElementById("ui-menu");
        if (menu !== null && !(e.target instanceof Node && menu.contains(e.target))) {
          closePorcelainMenu();
        }
      }
    },
    true,
  );
  window.addEventListener("blur", () => {
    hideUiTooltip();
    closePorcelainMenu();
  });
}

/** Keeps the active line's `<option>` label count synchronized live when seats spawn/exit. */
function syncActiveLineOptionCount() {
  if (isOverlaySurface || page.line === null) return;
  const select = /** @type {HTMLSelectElement | null} */ (document.getElementById("line-select"));
  if (select === null) return;
  const count = [...page.status.objects.values()].filter(isSeat).length;
  for (const opt of select.options) {
    if (opt.value === page.line) {
      const meta = projectMetaFor(page.line);
      const label = meta.name && meta.name !== page.line ? meta.name : page.line;
      const nextText = visible(`${label} (${count})`);
      if (opt.textContent !== nextText) opt.textContent = nextText;
      break;
    }
  }
  syncLinePickerButton();
}

/** @param {string} tag @param {unknown} text @param {{ multiline?: boolean, className?: string }} [o] */
const t = (tag, text, o) => textElement(document, tag, text, o);

/** @param {string} key @returns {string | null} */
function readPref(key) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** @param {string} key @param {string} value */
function writePref(key, value) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Ignore storage limits.
  }
}

/** @param {string} key @returns {Set<string>} */
function readSetPref(key) {
  const raw = readPref(key);
  if (raw === null) return new Set();
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x) => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

/** @param {string} key @param {Set<string>} set */
function writeSetPref(key, set) {
  writePref(key, JSON.stringify([...set]));
}

/** Persists a bounded set of seen notification keys in `sessionStorage` so page reloads never replay toasts.
 * @param {string} key @param {Set<string>} set */
function writeBoundedSetPref(key, set) {
  const arr = [...set];
  const trimmed =
    arr.length > MAX_PERSISTED_SEEN_KEYS ? arr.slice(arr.length - MAX_PERSISTED_SEEN_KEYS) : arr;
  writePref(key, JSON.stringify(trimmed));
}

/** @returns {{ sound: boolean, browserPopup: boolean, overdueRemind: boolean }} */
function loadNotifyPrefs() {
  const raw = readPref(PREF_NOTIFY_PREFS);
  if (raw === null) return { sound: true, browserPopup: false, overdueRemind: true };
  try {
    const parsed = /** @type {Record<string, unknown>} */ (JSON.parse(raw));
    return {
      sound: parsed["sound"] !== false,
      browserPopup: parsed["browserPopup"] === true,
      overdueRemind: parsed["overdueRemind"] !== false,
    };
  } catch {
    return { sound: true, browserPopup: false, overdueRemind: true };
  }
}

/** @param {Partial<{ sound: boolean, browserPopup: boolean, overdueRemind: boolean }>} patch */
function saveNotifyPrefs(patch) {
  page.notifyPrefs = { ...page.notifyPrefs, ...patch };
  writePref(PREF_NOTIFY_PREFS, JSON.stringify(page.notifyPrefs));
}

/** @returns {"now" | "collab"} */
function loadDefaultView() {
  return readPref(PREF_DEFAULT_VIEW) === "collab" ? "collab" : "now";
}

/** @param {number} bytes */
function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * @typedef {{ seat: string, instanceKey: string, questionSince: string }} Snapshot
 * @typedef {{
 *   id: string,
 *   file: File,
 *   name: string,
 *   size: number,
 *   mime: string,
 *   isImage: boolean,
 *   textContent: string | null,
 *   inlineText: boolean,
 *   savedPath: string | null,
 *   savedUrl: string | null,
 *   uploading: boolean,
 *   uploadPromise: Promise<string | null> | null,
 * }} AttachmentItem
 * @typedef {{
 *   kind: "auto" | "spawn-custom" | "seat" | "ref" | "cmd",
 *   id: string,
 *   label: string,
 *   sub: string,
 *   prefix?: string,
 * }} PopoverItem
 * @typedef {{
 *   line: string,
 *   objects: Map<string, Record<string, unknown>>,
 *   rules: Record<string, unknown> | null,
 *   messages: Map<string, import("./threads.js").Envelope>,
 *   threads: Map<string, import("./threads.js").Thread>,
 * }} LineSnapshot
 */

const page = {
  credential: "",
  over: false,
  connected: false,
  /** @type {WebSocket | null} */
  ws: null,
  nextId: 1,
  /** @type {string | null} */
  current: null,
  localDevice: "this device",
  /** @type {string | null} */
  line: null,
  /** @type {string[]} */
  lineOrder: [],
  /** Multi-line cached snapshots for Constellation, Parallel Timelines, and Cross-Line ⌘K Palette. @type {Map<string, LineSnapshot>} */
  allLines: new Map(),
  status: statusView(),
  /** @type {Record<string, unknown> | null} */
  rules: null,
  /** @type {number | null} */
  statusId: null,
  /** @type {number | null} */
  logId: null,
  /** @type {number | null} */
  watchId: null,
  /** @type {number | null} */
  boardId: null,
  /** @type {number | null} */
  localFollowId: null,
  /** In-flight send locks to prevent duplicate Agent spawns or double messages on rapid clicks/⌘↵. */
  sending: { entry: false, now: false, collab: false, overlay: false, spawn: false, drawer: false },
  /** In-flight flag for live status snapshot fetches. */
  statusRev: 0,
  msgRev: 0,
  rulesRev: 0,
  lastThreadsSig: "",
  /** 0034 `primary.list` owned primary seats per line. @type {Map<string, Set<string>>} */
  primarySeats: new Map(),
  /** Phase 1 declarative link matcher rules from local config / `ui.info`. @type {import("./threads.js").CustomLinkRule[]} */
  linkRules: [],
  /** Ops inline rules editor state. */
  rulesEditing: false,
  rulesRawJson: "",
  rulesSourceHeading: "",
  filters: { seat: "", subject: "" },
  /** Selected seat for slide-over inspector drawer. @type {string | null} */
  queueSeat: null,
  drawerOpen: false,
  drawerTab: /** @type {"overview" | "transcript"} */ ("overview"),
  drawerTxFilter: /** @type {"all" | "chat" | "tools"} */ ("all"),
  /** Keys of expanded collapsible Markdown blocks in Seat Drawer (`line|seat|compId`). @type {Set<string>} */
  expandedMarkdownKeys: new Set(),
  lastDrawerResultSig: "",
  lastDrawerTxSig: "",
  lastDrawerTxSeat: "",
  /** Per-seat attachments staged in the Seat Drawer composer (`line|seat` -> items). @type {Map<string, AttachmentItem[]>} */
  drawerAttachmentsBySeat: new Map(),
  /** @type {number | null} */
  transcriptId: null,
  /** Live entries received from `seat.transcript.follow` (0036). @type {ReturnType<typeof normalizeTranscript>} */
  liveTranscript: [],
  /** @type {string | null} */
  transcriptError: null,
  /** True when connected backend advertises 0034 api >= 1. */
  uiApiV1: false,
  /** 0034 / #383 Decision Inbox (proposals & joins). @type {import("./threads.js").DecisionInbox} */
  inbox: { rev: null, proposals: [], joins: [] },
  /** Demo-mode locally resolved proposal IDs. @type {Set<string>} */
  resolvedProposalIds: new Set(),
  /** Demo-mode locally resolved join indices. @type {Set<number>} */
  resolvedJoinIndices: new Set(),
  /** Raw `local.status` payload (includes 0031 `wildcard_seats` & `remote_wildcard_seats`). @type {Record<string, unknown> | null} */
  localRawStatus: null,
  /** Active confirmation sheet target. @type {import("./threads.js").DecisionProposal | null} */
  activeProposal: null,
  /** Active device join target. @type {import("./threads.js").DecisionJoin | null} */
  activeJoin: null,
  /** Active high-context multi-option decision sheet target. @type {{ key: string, overlayKey?: string, line: string, seat: string, priority: "P0" | "P1" | "P2", title: string, detail: string, threadId?: string, question: import("./graph.js").SeatQuestion } | null} */
  activeDecision: null,
  /** Active "+ 新建 Agent" sheet state (0031 wildcard derivation). @type {{ line: string, poolPrefix: string, suffix: string, prompt: string, deviceHint: string | null, remoteHint: boolean | null } | null} */
  activeSpawn: null,
  /** Active Project (L1) / Squad (L2) organization modal sheet. @type {{ kind: "project-create" | "project-edit" | "squad-create" | "squad-edit" | "import-seats" | "seat-sync-close", line?: string, squadId?: string, preselectSeats?: string[], seat?: string } | null} */
  activeOrgModal: null,
  /** Multi-project (L1) & Squad Folder (L2) workspace structure synced with bridge or local fallback. */
  supportsWorkspaceOrg: false,
  /** @type {{ version: number, projects: { id: string, name: string, color: string, match?: { paths?: string[], keywords?: string[], agyProjectId?: string } | null, squads: { id: string, name: string, color: string, collapsed?: boolean, context?: import("./threads.js").SquadContext | null }[] }[], seatProject: Record<string, string>, seatSquad: Record<string, string>, ephemeralSeats?: Record<string, { squadId?: string | null, taskTitle?: string | null, notifyPeers?: string[], createdAt?: string | null, injectedRev?: number | null }> }} */
  workspaceOrg: { version: 1, projects: [], seatProject: {}, seatSquad: {}, ephemeralSeats: {} },
  /** Locally toggled collapsed L2 squad folder IDs (`${line}:${squadId}` or bare `squadId`). @type {Set<string>} */
  collapsedSquads: new Set(),
  /** Local fallback seat->squad overrides when backend has no `workspace_org`. @type {Map<string, string | null>} */
  localSeatSquadOverrides: new Map(),
  /** Local optimistic ephemeral seat overrides (`seat -> meta | null`). @type {Map<string, import("./threads.js").SeatEphemeralMeta | null>} */
  localEphemeralOverrides: new Map(),
  /** Tracks last injected Squad MOC rev per `${line}:${seat}` so follow-ups never repeat full headers. @type {Map<string, number>} */
  seatInjectedContextRev: new Map(),
  /** In-page artifact preview lightbox state (zero extra browser tabs). @type {{ url: string, seat: string | null, items: { id: string, kind: "image" | "video" | "html", name: string, relPath: string, previewUrl: string, rawUrl: string }[], index: number, mode: "media" | "studio", zoom: "fit" | "100" | "200", darkMatte: boolean, vp: "desktop" | "tablet" | "mobile", speed: number } | null} */
  artifactLightbox: null,
  decisionSelectedOpt: 0,
  /** Session-only user priority overrides (`key -> P0/P1/P2`). @type {Map<string, "P0" | "P1" | "P2">} */
  priorityOverrides: new Map(),
  /** Quiet-hours / Focus DND mode (suppresses P1/P2 auto-popups, preserves P0 emergencies). */
  quietMode: readPref(PREF_QUIET_MODE) === "1",
  /** Proactive Web App notification preferences (sound on for P0/P1, browser popup opt-in to prevent overlay double-nudge). */
  notifyPrefs: loadNotifyPrefs(),
  notifyPopoverOpen: false,
  /** Edge-triggered alert tracking (prevents reload spam; tracks SLA overdue reminders). @type {Set<string>} */
  seenAlertKeys: new Set(),
  seenAlertsSeeded: false,
  /** @type {Set<string>} */
  seenDoneThreads: new Set(),
  seenDoneSeeded: false,
  /** @type {Set<string>} */
  seenCompletions: new Set(),
  seenCompletionsSeeded: false,
  /** True only after `backfillLine()` has completed for the current line (gates live nudges). */
  backfillDone: false,
  /** Epoch ms when the current line was activated (blocks stale historical toast replays). */
  lineActivatedAt: Date.now(),
  /** Optimistic + session-tracked acknowledged natural completion IDs. @type {Set<string>} */
  ackedCompletions: new Set(),
  supportsAckCompletion: false,
  reviewBaselineAt: "",
  /** @type {Map<string, number>} */
  alertLastNotifiedAt: new Map(),
  /** @type {Map<string, number>} */
  alertRemindCount: new Map(),
  lastFaviconHref: "icon.svg",
  /** @type {number} */
  liveNudgeTimer: 0,
  liveNudgeSeq: 0,
  /** Session-scoped snoozed blocker keys (`key -> epochMs`). @type {Map<string, number>} */
  snoozedUntil: new Map(),
  /** Accepted completed-task review keys (`line|threadId`). @type {Set<string>} */
  acceptedReviews: new Set(),
  /** Chronological audit log of committed decisions, reviews, handovers & snoozes. @type {import("./notify.js").DecisionHistoryEntry[]} */
  decisionHistory: [],
  bgPopoverOpen: false,
  reviewPopoverOpen: false,
  historyPopoverOpen: false,
  /** Currently open inline reject form inside `#review-popover`. @type {string | null} */
  reviewRejectKey: null,
  reviewRejectDraft: "",
  /** Expanded context box state inside Decision Sheet (`Space` shortcut). */
  decisionCtxExpanded: false,
  /** @type {ReturnType<typeof refresher> | null} */
  queueRefresh: null,
  queueTickets: latestOnly(),
  /** @type {Map<string, import("./threads.js").Envelope>} */
  messages: new Map(),
  /** @type {Map<string, string>} */
  deliveries: new Map(),
  /** @type {Set<string>} */
  seenPairs: new Set(),
  /** @type {Set<string>} */
  seenLogKeys: new Set(),
  /** @type {{ key: string, ts: string, text: string, messageId: string | null }[]} */
  logRows: [],
  /** @type {Set<string>} */
  fetching: new Set(),
  /** @type {Map<string, import("./threads.js").Thread>} */
  threads: new Map(),
  /** @type {string | null} */
  thread: null,
  picked: false,

  // Multi-Decision Triage Deck state
  triageOpen: false,
  decisionIndex: 0,

  // Global Cross-Line ⌘K Floating Command Palette state
  paletteOpen: false,
  palLine: "",
  palRescue: false,
  /** Explicit squad id locked in temporary collab mode (`null` = auto-infer from referenced peers or project-level). @type {string | null} */
  palRescueSquadId: null,
  /** Explicit referenced / assisted peers whose context anchors are injected into the new temporary session. @type {string[]} */
  palRescuePeers: [],
  nowTarget: "",
  nowTargetPoolPrefix: "",
  nowDeliverMode: /** @type {"turn" | "now"} */ ("turn"),
  waitPickerOpen: false,
  /** @type {Set<string>} */
  waitForIds: new Set(),
  /** @type {AttachmentItem[]} */
  attachments: [],
  /** @type {{ id: string, title: string }[]} */
  attachedRefs: [],
  /** @type {Set<string>} */
  dismissedLinks: new Set(),
  popover:
    /** @type {{ kind: "at" | "slash" | null, query: string, items: PopoverItem[], idx: number }} */ ({
      kind: null,
      query: "",
      items: [],
      idx: 0,
    }),
  /** @type {{ id: string, line: string, target: string, mode: string, cc: string, waitCount: number, spawned?: boolean } | null} */
  receipt: null,

  // Minimal Entry Command Desk state (opened on demand via top-left `+` button / ⌘.)
  entryMode: false,
  entryReturnCosmos: true,
  entryTarget: "",
  entryTargetPinned: false,
  entryTargetPoolPrefix: "",
  entryDeliverMode: /** @type {"turn" | "now"} */ ("turn"),
  entryPopover:
    /** @type {{ open: boolean, query: string, items: PopoverItem[], idx: number }} */ ({
      open: false,
      query: "",
      items: [],
      idx: 0,
    }),
  /** @type {AttachmentItem[]} */
  entryAttachments: [],
  /** @type {Set<string>} */
  entryDismissedLinks: new Set(),
  /** Raw accounts list cached for unified Ops add/remove re-rendering. @type {{ host?: string, config_dir?: string, default?: boolean, default_account?: string, hook?: string, sessions?: string | number }[]} */
  rawAccountsList: [],
  /** Currently selected Run Log message ID in Ops view. @type {string | null} */
  activeLogMsgId: null,
  /** Suppresses immediate hover re-highlight right after clicking an account chip to unlock it. @type {string | null} */
  suppressHoverAccount: null,
  /** Raw accounts from `account.list` for honest Day-0 host probe in Entry Desk. @type {{ host: string, config_dir?: string, hook?: string }[]} */
  localAccounts: [],

  // Spatial Canvas, Permission Lens & Orbital Cosmos controls (default landing: Full-Line Star-Island Cosmos!)
  constellationMode: true,
  cosmosAnimateNext: false,
  canvasLens: /** @type {"flow" | "perm"} */ ("flow"),
  permActor: "",
  permDryTarget: "",
  permDryTier: /** @type {"passive" | "turn" | "now"} */ ("turn"),
  lastPermDrawSig: "",
  /** Drag offsets for Orbital Line Islands in Multi-Line Cosmos. @type {Map<string, { dx: number, dy: number }>} */
  cosmosOffsets: new Map(),
  /** Active hover/spotlight resource or line key in Multi-Line Cosmos. @type {string | null} */
  cosmosFocus: null,
  canvasTool: /** @type {"pan" | "select"} */ ("pan"),
  minimapOpen: true,
  isInteracting: false,
  pendingDraw: false,
  /** Multi-selected draggable keys (`seatName`, `src:*`, `pool:*`). @type {Set<string>} */
  selectedNodes: new Set(),
  showRules: true,
  activeOnly: false,
  /** @type {string | null} */
  highlightedThread: null,
  /** Transient causal path focus on Timeline row hover (never overrides locked click). @type {string | null} */
  hoverThread: null,
  /** Collab thread archive instant search & status filter. */
  collabSearch: "",
  collabStatus: /** @type {"all" | "needs_you" | "active" | "done"} */ ("all"),
  /** Active 4-second undoable dispatch safety buffer. @type {{ label: string, commitLabel?: string, delayMs: number, timer: number, commit: () => Promise<void>, cancel?: () => void } | null} */
  pendingUndo: null,
  /** In-place 2-tap armed state for high-risk decision options (cross-seat / >=85% overload / irreversible). @type {{ key: string, idx: number, timer: number } | null} */
  decisionArmed: null,
  /** @type {string | null} */
  hoverAccount: null,
  /** @type {string | null} */
  lockedAccount: null,
  /** @type {Set<string>} */
  expandedPools: new Set(),
  /** @type {Map<string, "blackbox" | "transparent">} */
  collabVisibility: new Map(),
  /** Per-line user-dragged node position offsets. @type {Map<string, Map<string, { dx: number, dy: number }>>} */
  nodeOffsetsByLine: new Map(),

  // Bottom Timeline state
  tlFilter: /** @type {"all" | "needs" | "wait" | "mine"} */ ("all"),
  tlSize: /** @type {"normal" | "expanded" | "compact"} */ ("normal"),
  /** @type {string | null} */
  cascadeRoot: null,

  // View & session preferences
  view: /** @type {"now" | "collab" | "dev"} */ (loadDefaultView()),
  defaultView: /** @type {"now" | "collab"} */ (loadDefaultView()),
  /** @type {Set<string>} */
  closedThreads: new Set(),
  /** @type {Set<string>} */
  archivedAlerts: new Set(),
  /** @type {Set<string>} */
  optimisticArchived: new Set(),
  archivedTrayOpen: false,
  /** Loopback launcher URL for automatic recovery after ephemeral UiServer restart. @type {string | null} */
  launcherUrl: null,
  wsFailCount: 0,
  /** @type {{ code: string, message: string }[]} */
  doctorWarnings: [],
  /** @type {Record<"now" | "collab", Snapshot | null>} */
  snapshots: { now: null, collab: null },
  /** @type {Record<"now" | "collab", string>} */
  staleAck: { now: "", collab: "" },
  me: "you",
  demo: false,
};

/** @type {{ redraw: () => void, setCamera: (tx: number, ty: number, scale: number) => void, setMood?: (mood: string) => void } | null} */
let ambient = null;
/** @type {ReturnType<typeof initCanvasPanZoom> | null} */
let panZoom = null;
/** Last rendered layout for instant 60fps MiniMap camera-box updates. @type {import("./graph.js").TerritoryLayout | null} */
let lastLayout = null;
let lastCollabTargetKey = "";
let attSeq = 1;
let refreshingAllLines = false;
let receiptTimer = 0;
let constDiveToken = 0;
let entryTransToken = 0;
/** Remembers which trigger button opened `#cmd-palette` for shared-element return morph. @type {Element | null} */
let lastPaletteTrigger = null;

function syncDepthLayer() {
  const active =
    !isOverlaySurface &&
    (page.drawerOpen ||
      page.paletteOpen ||
      page.activeProposal !== null ||
      page.activeJoin !== null ||
      page.activeDecision !== null ||
      page.activeSpawn !== null ||
      page.activeOrgModal !== null);
  document.body.classList.toggle("has-depth-layer", active);
}

/** @param {HTMLElement} surface @param {HTMLElement | null} [backdrop] @param {"palette" | "drawer"} [_kind] */
function showOverlaySurface(surface, backdrop = null, _kind = "palette") {
  showMotionSurface(surface, backdrop, syncDepthLayer);
}

/** @param {HTMLElement} surface @param {HTMLElement | null} [backdrop] @param {"palette" | "drawer"} [_kind] */
function hideOverlaySurface(surface, backdrop = null, _kind = "palette") {
  hideMotionSurface(surface, backdrop, {
    immediate: isOverlaySurface && surface.id === "proposal-sheet",
    onDepthSync: syncDepthLayer,
  });
}

/** Slides the top navigation active indicator pill cleanly beneath the selected view button. */
function updateNavSlider() {
  updateSegmentedSlider("nav-slider", ".views button.selected");
  updateSegmentedSlider(
    "lens-slider",
    page.canvasLens === "perm" ? "#lens-perm-btn" : "#lens-flow-btn",
    page.canvasLens === "perm" ? "is-gold" : "",
  );
  updateSegmentedSlider(
    "tool-slider",
    page.canvasTool === "select" ? "#tool-select-btn" : "#tool-pan-btn",
    "is-cerulean",
  );
}

/** Shifts ambient cerulean <-> warm sunlit gold lighting to match active workspace mode. */
function syncAmbientMood() {
  ambient?.setMood?.(
    page.entryMode
      ? "entry"
      : page.constellationMode
        ? "cosmos"
        : page.canvasLens === "perm"
          ? "perm"
          : "flow",
  );
}

/** Returns the persistent SVG FX overlay layer (immune to WebSocket graph redraws!). */
function fxLayerEl() {
  return /** @type {SVGElement | null} */ (
    /** @type {unknown} */ (document.getElementById("canvas-fx-layer"))
  );
}

/** Hydrates all `[data-icon]` slots in static SHELL via icons.js. */
function hydrateStaticIcons() {
  for (const node of document.querySelectorAll("[data-icon]")) {
    const name = node.getAttribute("data-icon");
    if (name === null) continue;
    const sz = node.classList.contains("ui-picker-chev") ? 11 : 13;
    node.replaceChildren(iconEl(document, name, { size: sz }));
  }
}

/** @param {string} text @param {"on" | "off" | ""} [tone] */
function say(text, tone = "") {
  const s = el("status");
  s.textContent = visible(text);
  s.className = `conn ${tone}`;
}

let lastOverlayReconnectAt = 0;

/**
 * Triggers automatic session recovery for overlay surfaces (`BatolinOverlay.app` WKWebView or
 * browser `/overlay` tab) when the local ephemeral UiServer restarts and invalidates the old URL.
 * @param {string} reason
 */
function requestOverlayReconnect(reason) {
  if (!isOverlaySurface) return;
  const now = Date.now();
  if (now - lastOverlayReconnectAt < 3000) return;
  lastOverlayReconnectAt = now;
  if (nativeOverlayBridge() !== null) {
    postNativeOverlay({ type: "reconnect", reason });
    return;
  }
  if (page.launcherUrl !== null) {
    const targetUrl = new URL("/overlay", page.launcherUrl).href;
    setTimeout(() => {
      if (!page.connected) location.replace(targetUrl);
    }, 900);
  }
}

/** @param {string} text */
function end(text) {
  page.over = true;
  page.ws?.close();
  say(text, "off");
  if (isOverlaySurface) requestOverlayReconnect("session_ended");
}

/** @param {string} op @param {Record<string, unknown>} [params] @param {string | null} [line] */
async function ask(op, params = {}, line = null) {
  const r = await call((u, o) => fetch(u, o), page.credential, op, params, line);
  if (!r.ok && r.status === 403) end(PROBLEM_TEXT.forbidden);
  else if (!r.ok && r.status === 404 && isOverlaySurface) requestOverlayReconnect("rpc_404");
  return r;
}

/** @param {HTMLElement} target @param {{ ok: false, error: { code: string, message?: string } }} r */
function showError(target, r) {
  target.replaceChildren(
    t("p", `${r.error.code}${r.error.message ? `: ${r.error.message}` : ""}`, {
      className: "error",
    }),
  );
}

/** @param {Record<string, unknown> | null} rules */
function hubOfRules(rules) {
  const star = /** @type {{ hub?: unknown } | undefined} */ (rules?.["star"]);
  if (typeof star?.hub === "string" && star.hub !== "") return star.hub;
  const ui = /** @type {{ primary?: unknown } | undefined} */ (rules?.["ui"]);
  if (typeof ui?.primary === "string" && ui.primary !== "") return ui.primary;
  return null;
}

function hubName() {
  return hubOfRules(page.rules);
}

/** Gets (or hydrates from sessionStorage) the dragged-node offset map for the current line. */
function currentNodeOffsets() {
  const key = page.line ?? "default";
  let m = page.nodeOffsetsByLine.get(key);
  if (m === undefined) {
    m = new Map();
    const saved = readPref(`${PREF_OFFSETS_PREFIX}${key}`);
    if (saved !== null) {
      try {
        const obj = /** @type {Record<string, unknown>} */ (JSON.parse(saved));
        if (obj !== null && typeof obj === "object") {
          for (const [k, v] of Object.entries(obj)) {
            if (v !== null && typeof v === "object") {
              const p = /** @type {{ dx?: unknown, dy?: unknown }} */ (v);
              if (typeof p.dx === "number" && typeof p.dy === "number") {
                m.set(k, { dx: p.dx, dy: p.dy });
              }
            }
          }
        }
      } catch {
        // Ignore corrupted preference payload.
      }
    }
    page.nodeOffsetsByLine.set(key, m);
  }
  return m;
}

function persistNodeOffsets() {
  const key = page.line ?? "default";
  const m = page.nodeOffsetsByLine.get(key);
  if (m === undefined || m.size === 0) {
    writePref(`${PREF_OFFSETS_PREFIX}${key}`, "");
    return;
  }
  /** @type {Record<string, { dx: number, dy: number }>} */
  const out = {};
  for (const [k, v] of m) out[k] = v;
  writePref(`${PREF_OFFSETS_PREFIX}${key}`, JSON.stringify(out));
}

function renderUndoToast() {
  const box = document.getElementById("undo-toast");
  if (box === null) return;
  const u = page.pendingUndo;
  document.body.classList.toggle("has-undo-toast", u !== null);
  if (u === null) {
    box.hidden = true;
    box.replaceChildren();
    if (isOverlaySurface) requestAnimationFrame(() => syncOverlayGeometryFromState());
    return;
  }
  box.hidden = false;
  box.style.setProperty("--undo-ms", `${u.delayMs}ms`);
  box.replaceChildren();

  const row = document.createElement("div");
  row.className = "undo-toast-row";
  const msg = document.createElement("div");
  msg.className = "undo-toast-msg";
  msg.append(iconEl(document, "clock", { size: 13 }), t("span", u.label));

  const acts = document.createElement("div");
  acts.className = "undo-toast-acts";
  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.id = "undo-cancel-btn";
  undoBtn.className = "btn-subtle sm";
  undoBtn.append(iconEl(document, "undo", { size: 11 }), t("span", "撤销"), t("kbd", "⌘Z"));
  undoBtn.addEventListener("click", () => cancelPendingUndo());

  const nowBtn = document.createElement("button");
  nowBtn.type = "button";
  nowBtn.id = "undo-flush-btn";
  nowBtn.className = "btn-gold sm";
  nowBtn.textContent = u.commitLabel ?? "立即生效";
  nowBtn.addEventListener("click", () => void flushPendingUndo());

  acts.append(undoBtn, nowBtn);
  row.append(msg, acts);

  const bar = document.createElement("div");
  bar.className = "undo-toast-bar";
  const fill = document.createElement("i");
  fill.className = "undo-toast-fill";
  bar.append(fill);

  box.append(row, bar);
  if (isOverlaySurface) requestAnimationFrame(() => syncOverlayGeometryFromState());
}

/** Cancels any active 4-second buffered send BEFORE it writes to backend/inbox. */
function cancelPendingUndo() {
  const u = page.pendingUndo;
  if (u === null) return;
  clearTimeout(u.timer);
  page.pendingUndo = null;
  u.cancel?.();
  renderUndoToast();
  if (isOverlaySurface) showOverlayToast("已撤销发送");
}

/** Immediately commits any active buffered send. */
async function flushPendingUndo() {
  const u = page.pendingUndo;
  if (u === null) return;
  clearTimeout(u.timer);
  page.pendingUndo = null;
  renderUndoToast();
  await u.commit();
}

/**
 * Buffers a high-impact decision send for 4 seconds with 1-click / ⌘Z cancel safety.
 * @param {{ label: string, commitLabel?: string, delayMs?: number, commit: () => Promise<void>, cancel?: () => void }} opts
 */
function queueUndoableAction(opts) {
  if (page.pendingUndo !== null) {
    void flushPendingUndo();
  }
  const delayMs = opts.delayMs ?? 4000;
  const timer = window.setTimeout(() => {
    void flushPendingUndo();
  }, delayMs);
  page.pendingUndo = {
    label: opts.label,
    ...(opts.commitLabel !== undefined ? { commitLabel: opts.commitLabel } : {}),
    delayMs,
    timer,
    commit: opts.commit,
    ...(opts.cancel !== undefined ? { cancel: opts.cancel } : {}),
  };
  renderUndoToast();
}

/** Resolves the live data context for whichever line is active inside the Global ⌘K Command Palette. */
function paletteLineCtx() {
  const targetLine = page.palLine || page.line || page.lineOrder[0] || "default";
  if (targetLine === page.line) {
    return {
      line: targetLine,
      objects: page.status.objects,
      rules: page.rules,
      threads: page.threads,
      hub: hubName(),
    };
  }
  const snap = page.allLines.get(targetLine);
  if (snap !== undefined) {
    return {
      line: targetLine,
      objects: snap.objects,
      rules: snap.rules,
      threads: snap.threads,
      hub: hubOfRules(snap.rules),
    };
  }
  return {
    line: targetLine,
    objects: /** @type {Map<string, Record<string, unknown>>} */ (new Map()),
    rules: null,
    threads: /** @type {Map<string, import("./threads.js").Thread>} */ (new Map()),
    hub: null,
  };
}

/** @param {string} seat @param {Map<string, Record<string, unknown>>} [objs] */
function seatSnapshot(seat, objs = page.status.objects) {
  const o = objs.get(seat);
  const inst = o?.["instance"];
  const instanceKey = inst === null || inst === undefined ? "" : JSON.stringify(inst);
  const att = /** @type {{ since?: unknown, kind?: unknown } | undefined} */ (o?.["attention"]);
  const questionSince =
    att?.kind === "question" ? String(att.since ?? o?.["waiting_for"] ?? "") : "";
  return { seat, instanceKey, questionSince };
}

/**
 * Returns true if `rawUrl` shares the exact same origin as the current page
 * (safe for direct inline `<img>` / `<video>` rendering under strict `img-src 'self'`).
 * @param {string} rawUrl
 */
function isSameOriginUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") return false;
  try {
    return new URL(rawUrl, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

/**
 * Builds a default-visible horizontal visual artifact carousel strip (images, video frames, HTML cards).
 * Clicking any card opens `#artifact-lightbox` in-page (never opens a new browser tab).
 * @param {string} seat
 * @param {NonNullable<ReturnType<typeof extractSeatArtifacts>>} arts
 * @param {{ mentionText?: string, compact?: boolean, showHeader?: boolean, limit?: number }} [opts]
 */
function buildArtifactCarousel(seat, arts, opts = {}) {
  const wrap = document.createElement("div");
  wrap.className = "art-carousel-wrap";

  const mention = opts.mentionText ?? "";
  const sorted =
    mention !== "" && arts.items.length > 1
      ? [...arts.items].sort((a, b) => {
          const am = mention.includes(a.name) ? 0 : 1;
          const bm = mention.includes(b.name) ? 0 : 1;
          return am - bm;
        })
      : [...arts.items];

  if (opts.showHeader !== false) {
    const head = document.createElement("div");
    head.className = "art-carousel-head";
    const sumParts = [];
    if (arts.images > 0) sumParts.push(`截图 ${arts.images}`);
    if (arts.videos > 0) sumParts.push(`视频 ${arts.videos}`);
    if (arts.htmls > 0) sumParts.push(`原型 ${arts.htmls}`);
    const titleEl = document.createElement("span");
    titleEl.className = "art-carousel-title";
    titleEl.append(
      iconEl(document, arts.videos > 0 ? "film" : arts.htmls > 0 ? "globe" : "image", { size: 12 }),
      t("span", `产物 · ${sumParts.join(" · ") || `${arts.total} 项`}`),
    );
    head.append(titleEl);
    if (arts.galleryUrl !== null) {
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = "btn-subtle sm";
      allBtn.title = "页内打开全部产物灯箱（支持缩放、视频播放与前后对比）";
      allBtn.append(iconEl(document, "layers", { size: 11 }), t("span", `全部 (${arts.total})`));
      const gUrl = arts.galleryUrl;
      allBtn.addEventListener("click", () => openArtifactPreview(gUrl, { seat, items: sorted }));
      head.append(allBtn);
    }
    wrap.append(head);
  }

  const strip = document.createElement("div");
  strip.className = `art-carousel${opts.compact ? " is-compact" : ""}`;
  const limit = opts.limit ?? 14;
  for (const item of sorted.slice(0, limit)) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `art-card${item.kind === "html" ? " is-html-card" : ""}`;
    card.title = `页内预览 ${item.relPath || item.name}`;
    const sameOrg = isSameOriginUrl(item.rawUrl);
    if (item.kind === "image" && sameOrg) {
      const img = document.createElement("img");
      img.className = "art-card-img";
      img.src = item.rawUrl;
      img.alt = visible(item.name);
      img.decoding = "async";
      img.addEventListener(
        "error",
        () => {
          const fallback = document.createElement("div");
          fallback.className = "art-card-html";
          fallback.append(iconEl(document, "image", { size: 18 }), t("span", "截图"));
          img.replaceWith(fallback);
        },
        { once: true },
      );
      card.append(img);
    } else if (item.kind === "video" && sameOrg) {
      const vid = document.createElement("video");
      vid.className = "art-card-video";
      vid.src = `${item.rawUrl}#t=0.2`;
      vid.muted = true;
      vid.preload = "metadata";
      vid.playsInline = true;
      const play = document.createElement("span");
      play.className = "art-card-play";
      play.append(iconEl(document, "play", { size: 12 }));
      card.append(vid, play, t("span", "VIDEO", { className: "art-card-badge is-video" }));
    } else {
      const box = document.createElement("div");
      box.className = "art-card-html";
      box.append(
        iconEl(
          document,
          item.kind === "video" ? "film" : item.kind === "html" ? "globe" : "image",
          {
            size: 18,
          },
        ),
        t("span", item.kind === "html" ? "HTML 原型" : item.kind === "video" ? "视频" : "截图"),
      );
      card.append(
        box,
        t("span", item.kind.toUpperCase(), { className: `art-card-badge is-${item.kind}` }),
      );
    }
    card.append(t("span", item.name, { className: "art-card-cap" }));
    const itemId = item.id;
    card.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openArtifactPreview(item.previewUrl, { seat, itemId, items: sorted });
    });
    strip.append(card);
  }
  wrap.append(strip);
  return wrap;
}

/**
 * Returns an `onFileClick` handler for `renderMarkdown` that intercepts local artifact paths
 * (e.g. `demo_preview.mp4`, `qa_sheet.jpg`) and opens them directly
 * in the in-page `#artifact-lightbox` instead of copying a path or opening a new tab.
 * @param {string} seat
 * @param {ReturnType<typeof extractSeatArtifacts>} arts
 */
function makeMarkdownFileClickHandler(seat, arts) {
  return (/** @type {string} */ localPath, /** @type {string} */ label) => {
    if (arts === null || arts.items.length === 0) return false;
    const base = localPath.split("/").pop()?.toLowerCase() ?? "";
    const lbl = label.trim().toLowerCase();
    const hit = arts.items.find(
      (it) =>
        it.name.toLowerCase() === base ||
        it.name.toLowerCase() === lbl ||
        (it.relPath !== "" && localPath.toLowerCase().endsWith(it.relPath.toLowerCase())),
    );
    if (hit !== undefined) {
      openArtifactPreview(hit.previewUrl, { seat, itemId: hit.id, items: arts.items });
      return true;
    }
    if (/\.(png|jpe?g|webp|gif|mp4|mov|webm|html?)$/i.test(base) && arts.galleryUrl) {
      openArtifactPreview(arts.galleryUrl, { seat, items: arts.items });
      return true;
    }
    return false;
  };
}

/**
 * Opens an L3 Artifact Preview in-page inside `#artifact-lightbox` when same-origin
 * (zero extra browser tabs/windows!), falling back to new tab only for cross-origin URLs.
 * @param {string} url
 * @param {{ seat?: string, itemId?: string, items?: { id: string, kind: "image" | "video" | "html", name: string, relPath: string, previewUrl: string, rawUrl: string }[], studio?: boolean }} [opts]
 */
function openArtifactPreview(url, opts = {}) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) return;
  let parsed;
  try {
    parsed = new URL(url, location.href);
  } catch {
    return;
  }
  const sameOrigin = parsed.origin === location.origin;
  if (!sameOrigin) {
    if (nativeOverlayBridge() !== null) {
      postNativeOverlay({ type: "openPreview", url });
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }

  const seatParam = opts.seat ?? parsed.searchParams.get("seat");
  const idParam = opts.itemId ?? parsed.searchParams.get("id");

  // Seed immediately from seat signals so lightbox opens in 0ms without network wait
  /** @type {{ id: string, kind: "image" | "video" | "html", name: string, relPath: string, previewUrl: string, rawUrl: string }[]} */
  let items = Array.isArray(opts.items) ? [...opts.items] : [];
  if (items.length === 0 && seatParam) {
    const obj =
      page.status.objects.get(seatParam) ??
      [...page.allLines.values()].map((s) => s.objects.get(seatParam)).find(Boolean);
    const arts = extractSeatArtifacts(obj);
    if (arts !== null && arts.items.length > 0) items = [...arts.items];
  }
  let idx = idParam ? items.findIndex((it) => it.id === idParam) : 0;
  if (idx < 0) idx = 0;

  page.artifactLightbox = {
    url: parsed.href,
    seat: seatParam,
    items,
    index: idx,
    mode: opts.studio === true || items.length === 0 ? "studio" : "media",
    zoom: "fit",
    darkMatte: false,
    vp: "desktop",
    speed: 1,
  };
  syncOverlaySheetBodyClass();
  renderArtifactLightbox();
  if (isOverlaySurface) syncOverlayGeometryFromState();

  // Fetch complete artifact list for this seat on same origin so all attachments appear in filmstrip
  if (seatParam) {
    const apiUrl = `${location.origin}/api/artifacts?seat=${encodeURIComponent(seatParam)}`;
    void fetch(apiUrl)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const lb = page.artifactLightbox;
        if (lb === null || lb.seat !== seatParam) return;
        const list = Array.isArray(data?.artifacts) ? data.artifacts : [];
        if (list.length === 0) return;
        const curId = lb.items[lb.index]?.id ?? idParam;
        lb.items = list.map((/** @type {Record<string, unknown>} */ a) => ({
          id: String(a["id"] ?? ""),
          kind: a["kind"] === "video" ? "video" : a["kind"] === "html" ? "html" : "image",
          name: String(a["name"] ?? ""),
          relPath: String(a["relPath"] ?? a["name"] ?? ""),
          previewUrl: String(a["previewUrl"] ?? ""),
          rawUrl: String(a["rawUrl"] ?? ""),
        }));
        const nextIdx = curId ? lb.items.findIndex((it) => it.id === curId) : 0;
        lb.index = Math.max(nextIdx, 0);
        if (!opts.studio && lb.mode === "studio" && lb.items.length > 0) lb.mode = "media";
        renderArtifactLightbox();
      })
      .catch(() => {
        // Keep seeded items cleanly if fetch fails
      });
  }
}

function closeArtifactLightbox() {
  if (page.artifactLightbox === null) return;
  page.artifactLightbox = null;
  const box = document.getElementById("artifact-lightbox");
  const bd = document.getElementById("artifact-backdrop");
  if (box !== null) {
    box.hidden = true;
    box.replaceChildren();
  }
  if (bd !== null) bd.hidden = true;
  syncOverlaySheetBodyClass();
  if (isOverlaySurface) syncOverlayGeometryFromState();
}

/** @param {number} delta */
function stepArtifactLightbox(delta) {
  const lb = page.artifactLightbox;
  if (lb === null || lb.items.length <= 1) return;
  lb.index = (lb.index + delta + lb.items.length) % lb.items.length;
  lb.zoom = "fit";
  if (lb.mode === "studio") lb.mode = "media";
  renderArtifactLightbox();
}

function renderArtifactLightbox() {
  const lb = page.artifactLightbox;
  const box = document.getElementById("artifact-lightbox");
  const bd = document.getElementById("artifact-backdrop");
  if (box === null || bd === null) return;
  if (lb === null) {
    box.hidden = true;
    bd.hidden = true;
    return;
  }
  bd.hidden = false;
  box.hidden = false;
  box.replaceChildren();

  const cur = lb.items[lb.index] ?? null;
  const isStudio = lb.mode === "studio" || cur === null;

  const head = document.createElement("div");
  head.className = "al-head";
  const headLeft = document.createElement("div");
  headLeft.className = "al-head-left";
  const kindLabel = isStudio
    ? "灯箱对比台"
    : cur.kind === "video"
      ? "视频"
      : cur.kind === "html"
        ? "HTML 原型"
        : "截图";
  const kindPill = t("span", kindLabel, {
    className: `al-kind-pill${!isStudio ? ` is-${cur.kind}` : ""}`,
  });
  const titleEl = t("span", isStudio ? `${lb.seat ?? "产物"} · 验收灯箱` : cur.name, {
    className: "al-title",
  });
  if (!isStudio && cur.relPath) titleEl.title = cur.relPath;
  headLeft.append(
    kindPill,
    titleEl,
    ...(lb.items.length > 0
      ? [t("span", `${lb.index + 1} / ${lb.items.length}`, { className: "al-counter" })]
      : []),
  );

  const headActs = document.createElement("div");
  headActs.className = "al-head-acts";
  if (!isStudio && cur.kind === "image") {
    for (const z of /** @type {const} */ (["fit", "100", "200"])) {
      const zBtn = document.createElement("button");
      zBtn.type = "button";
      zBtn.className = `al-btn${lb.zoom === z ? " is-on" : ""}`;
      zBtn.textContent = z === "fit" ? "适配" : `${z}%`;
      zBtn.addEventListener("click", () => {
        lb.zoom = z;
        renderArtifactLightbox();
      });
      headActs.append(zBtn);
    }
    const matteBtn = document.createElement("button");
    matteBtn.type = "button";
    matteBtn.className = `al-btn${lb.darkMatte ? " is-on" : ""}`;
    matteBtn.textContent = lb.darkMatte ? "浅底" : "深底";
    matteBtn.addEventListener("click", () => {
      lb.darkMatte = !lb.darkMatte;
      renderArtifactLightbox();
    });
    headActs.append(matteBtn);
  } else if (!isStudio && cur.kind === "video") {
    for (const sp of [0.5, 1, 1.5, 2]) {
      const sBtn = document.createElement("button");
      sBtn.type = "button";
      sBtn.className = `al-btn${lb.speed === sp ? " is-on" : ""}`;
      sBtn.textContent = `${sp}x`;
      sBtn.addEventListener("click", () => {
        lb.speed = sp;
        const vid = box.querySelector("video");
        if (vid instanceof HTMLVideoElement) vid.playbackRate = sp;
        renderArtifactLightbox();
      });
      headActs.append(sBtn);
    }
  } else if (!isStudio && cur.kind === "html") {
    for (const [vpKey, vpLbl] of /** @type {const} */ ([
      ["desktop", "桌面"],
      ["tablet", "平板"],
      ["mobile", "手机"],
    ])) {
      const vBtn = document.createElement("button");
      vBtn.type = "button";
      vBtn.className = `al-btn${lb.vp === vpKey ? " is-on" : ""}`;
      vBtn.textContent = vpLbl;
      vBtn.addEventListener("click", () => {
        lb.vp = vpKey;
        renderArtifactLightbox();
      });
      headActs.append(vBtn);
    }
  }
  if (lb.items.length > 0) {
    const studioBtn = document.createElement("button");
    studioBtn.type = "button";
    studioBtn.className = `al-btn${isStudio ? " is-on" : ""}`;
    studioBtn.title = isStudio ? "返回快捷原图预览" : "切换到全功能对比台（支持前后滑动对比）";
    studioBtn.textContent = isStudio ? "原图预览" : "对比台";
    studioBtn.addEventListener("click", () => {
      lb.mode = isStudio ? "media" : "studio";
      renderArtifactLightbox();
    });
    headActs.append(studioBtn);
  }
  if (lb.items.length > 1) {
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "al-btn";
    prevBtn.title = "上一个 (←)";
    prevBtn.append(iconEl(document, "chevron-left", { size: 12 }));
    prevBtn.addEventListener("click", () => stepArtifactLightbox(-1));
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "al-btn";
    nextBtn.title = "下一个 (→)";
    nextBtn.append(iconEl(document, "chevron-right", { size: 12 }));
    nextBtn.addEventListener("click", () => stepArtifactLightbox(1));
    headActs.append(prevBtn, nextBtn);
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "关闭预览 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 12 }));
  closeBtn.addEventListener("click", closeArtifactLightbox);
  headActs.append(closeBtn);
  head.append(headLeft, headActs);
  box.append(head);

  const stage = document.createElement("div");
  stage.className = `al-stage${lb.darkMatte ? " is-dark" : ""}${isStudio ? " is-studio" : ""}`;
  if (isStudio) {
    const frame = document.createElement("iframe");
    frame.className = "al-studio-frame";
    frame.title = "L3 产物验收对比台";
    frame.src = cur?.previewUrl || lb.url;
    stage.append(frame);
  } else if (cur.kind === "image" && isSameOriginUrl(cur.rawUrl)) {
    const img = document.createElement("img");
    img.className = `al-img zoom-${lb.zoom}`;
    img.src = cur.rawUrl;
    img.alt = visible(cur.name);
    img.addEventListener("click", () => {
      lb.zoom = lb.zoom === "fit" ? "100" : "fit";
      renderArtifactLightbox();
    });
    stage.append(img);
  } else if (cur.kind === "video" && isSameOriginUrl(cur.rawUrl)) {
    const vid = document.createElement("video");
    vid.className = "al-video";
    vid.src = cur.rawUrl;
    vid.controls = true;
    vid.autoplay = true;
    vid.loop = true;
    vid.playsInline = true;
    vid.playbackRate = lb.speed;
    stage.append(vid);
  } else if (isSameOriginUrl(cur.rawUrl)) {
    const frame = document.createElement("iframe");
    frame.className = `al-html-frame vp-${lb.vp}`;
    frame.title = visible(cur.name);
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    frame.src = cur.rawUrl;
    stage.append(frame);
  } else {
    const frame = document.createElement("iframe");
    frame.className = "al-studio-frame";
    frame.title = "L3 产物验收对比台";
    frame.src = cur.previewUrl || lb.url;
    stage.append(frame);
  }
  box.append(stage);

  if (lb.items.length > 1) {
    const strip = document.createElement("div");
    strip.className = "al-strip";
    lb.items.forEach((it, idx) => {
      const th = document.createElement("button");
      th.type = "button";
      th.className = `al-thumb${idx === lb.index ? " is-active" : ""}`;
      th.title = it.relPath || it.name;
      if (it.kind === "image" && isSameOriginUrl(it.rawUrl)) {
        const ti = document.createElement("img");
        ti.className = "al-thumb-img";
        ti.src = it.rawUrl;
        ti.alt = "";
        th.append(ti);
      } else {
        th.append(
          iconEl(document, it.kind === "video" ? "film" : it.kind === "html" ? "globe" : "image", {
            size: 12,
          }),
        );
      }
      th.append(t("span", it.name, { className: "al-thumb-lbl" }));
      th.addEventListener("click", () => {
        lb.index = idx;
        lb.zoom = "fit";
        if (lb.mode === "studio") lb.mode = "media";
        renderArtifactLightbox();
      });
      strip.append(th);
    });
    box.append(strip);
  }
}

/** @param {string} text @param {HTMLButtonElement | null} [btn] */
function copyText(text, btn = null) {
  postNativeOverlay({ type: "copy", text });
  if (navigator.clipboard !== undefined) void navigator.clipboard.writeText(text);
  if (btn !== null) {
    morphButtonInPlace(btn, [iconEl(document, "check", { size: 11 }), t("span", "已复制")], {
      morphClass: "is-morphed-gold",
      revertMs: 1350,
    });
  }
}

/** @param {string} msg */
function setNowNote(msg) {
  const row = el("now-note-row");
  el("now-note").textContent = visible(msg);
  row.hidden = msg === "";
}

// --- Lines & Cross-Line Snapshot Aggregation ---------------------------------------------------

async function loadLines() {
  const r = await ask("line.list");
  const select = /** @type {HTMLSelectElement} */ (el("line-select"));
  if (!r.ok) {
    if (page.line === null && !page.over) selectLine(page.current ?? "default");
    if (r.status !== 403) setTimeout(() => page.connected && void loadLines(), 5000);
    return;
  }
  const rows = lineRows(/** @type {never} */ (r.result), page.current);
  page.lineOrder = rows.map((row) => row.line);
  // Ensure local workspaceOrg tracks all known lines cleanly
  for (const rawRow of Array.isArray(r.result) ? r.result : []) {
    if (rawRow !== null && typeof rawRow === "object") {
      const rr = /** @type {Record<string, unknown>} */ (rawRow);
      const lid = typeof rr["line"] === "string" ? rr["line"] : "";
      if (lid !== "" && !page.workspaceOrg.projects.some((p) => p.id === lid)) {
        page.workspaceOrg.projects.push({
          id: lid,
          name:
            typeof rr["name"] === "string" && rr["name"].trim() !== "" ? rr["name"].trim() : lid,
          color: typeof rr["color"] === "string" ? rr["color"] : "sky",
          squads: [],
        });
      }
    }
  }
  select.replaceChildren(
    ...rows.map((row) => {
      const opt = document.createElement("option");
      opt.value = row.line;
      const meta = projectMetaFor(row.line);
      const label = meta.name && meta.name !== row.line ? meta.name : row.line;
      const m = /(\d+)\s+seat/.exec(row.text);
      opt.textContent = visible(m !== null ? `${label} (${m[1]})` : label);
      return opt;
    }),
  );
  syncPaletteLineSelect();
  if (page.line === null || !page.lineOrder.includes(page.line)) {
    selectLine(page.current ?? page.lineOrder[0] ?? "default");
  } else {
    select.value = page.line;
  }
  syncLinePickerButton();
  void refreshAllLinesSnapshot();
}

function syncPaletteLineSelect() {
  const sel = /** @type {HTMLSelectElement} */ (el("pal-line-select"));
  const lines = page.lineOrder.length > 0 ? page.lineOrder : page.line ? [page.line] : ["default"];
  sel.replaceChildren(
    ...lines.map((ln) => {
      const opt = document.createElement("option");
      opt.value = ln;
      const meta = projectMetaFor(ln);
      opt.textContent = visible(meta.name && meta.name !== ln ? `${meta.name} (${ln})` : ln);
      return opt;
    }),
  );
  if (page.palLine === "" || !lines.includes(page.palLine)) {
    page.palLine = page.line ?? lines[0] ?? "default";
  }
  sel.value = page.palLine;
  syncPaletteLinePickerButton();
}

/** Ingests backend `workspace_org_state` into `page.workspaceOrg` and syncs collapsed folder flags.
 * @param {unknown} raw */
function applyWorkspaceOrgState(raw) {
  if (raw === null || typeof raw !== "object") return;
  const rec = /** @type {Record<string, unknown>} */ (raw);
  const rawProjs = Array.isArray(rec["projects"]) ? rec["projects"] : [];
  /** @type {typeof page.workspaceOrg.projects} */
  const projects = [];
  const nextCollapsed = new Set();
  for (const rp of rawProjs) {
    if (rp === null || typeof rp !== "object") continue;
    const p = /** @type {Record<string, unknown>} */ (rp);
    const id = typeof p["id"] === "string" ? p["id"].trim() : "";
    if (id === "") continue;
    const name = typeof p["name"] === "string" && p["name"].trim() !== "" ? p["name"].trim() : id;
    const color = typeof p["color"] === "string" && p["color"].trim() !== "" ? p["color"] : "sky";
    const rawSqs = Array.isArray(p["squads"]) ? p["squads"] : [];
    const squads = [];
    for (const rs of rawSqs) {
      if (rs === null || typeof rs !== "object") continue;
      const s = /** @type {Record<string, unknown>} */ (rs);
      const sid = typeof s["id"] === "string" ? s["id"].trim() : "";
      const sname = typeof s["name"] === "string" ? s["name"].trim() : "";
      if (sid === "" || sname === "") continue;
      const collapsed = s["collapsed"] === true;
      if (collapsed) nextCollapsed.add(sid);
      const sqCtx = normalizeSquadContext(s["context"]);
      squads.push({
        id: sid,
        name: sname,
        color: typeof s["color"] === "string" && s["color"].trim() !== "" ? s["color"] : "sky",
        collapsed,
        ...(sqCtx !== null ? { context: sqCtx } : {}),
      });
    }
    const rawMatch =
      p["match"] !== null && typeof p["match"] === "object"
        ? /** @type {Record<string, unknown>} */ (p["match"])
        : null;
    const matchPaths = Array.isArray(rawMatch?.["paths"])
      ? rawMatch["paths"].filter((x) => typeof x === "string" && x.trim() !== "")
      : [];
    const matchKeywords = Array.isArray(rawMatch?.["keywords"])
      ? rawMatch["keywords"].filter((x) => typeof x === "string" && x.trim() !== "")
      : [];
    const matchAgyProj =
      typeof rawMatch?.["agyProjectId"] === "string" ? rawMatch["agyProjectId"].trim() : "";
    const match =
      matchPaths.length > 0 || matchKeywords.length > 0 || matchAgyProj !== ""
        ? {
            ...(matchPaths.length > 0 ? { paths: matchPaths } : {}),
            ...(matchKeywords.length > 0 ? { keywords: matchKeywords } : {}),
            ...(matchAgyProj !== "" ? { agyProjectId: matchAgyProj } : {}),
          }
        : null;
    projects.push({ id, name, color, squads, ...(match !== null ? { match } : {}) });
  }
  const rawEph =
    rec["ephemeralSeats"] !== null && typeof rec["ephemeralSeats"] === "object"
      ? /** @type {Record<string, unknown>} */ (rec["ephemeralSeats"])
      : {};
  /** @type {NonNullable<typeof page.workspaceOrg.ephemeralSeats>} */
  const ephemeralSeats = {};
  for (const [seatKey, val] of Object.entries(rawEph)) {
    if (val === null || typeof val !== "object") continue;
    const vr = /** @type {Record<string, unknown>} */ (val);
    ephemeralSeats[seatKey] = {
      squadId: typeof vr["squadId"] === "string" ? vr["squadId"] : null,
      taskTitle: typeof vr["taskTitle"] === "string" ? vr["taskTitle"] : null,
      notifyPeers: Array.isArray(vr["notifyPeers"])
        ? vr["notifyPeers"].filter((x) => typeof x === "string")
        : [],
      createdAt: typeof vr["createdAt"] === "string" ? vr["createdAt"] : null,
      injectedRev:
        typeof vr["injectedRev"] === "number" && Number.isFinite(vr["injectedRev"])
          ? vr["injectedRev"]
          : null,
    };
  }
  page.workspaceOrg = {
    version: 1,
    projects,
    seatProject:
      rec["seatProject"] !== null && typeof rec["seatProject"] === "object"
        ? { .../** @type {Record<string, string>} */ (rec["seatProject"]) }
        : {},
    seatSquad:
      rec["seatSquad"] !== null && typeof rec["seatSquad"] === "object"
        ? { .../** @type {Record<string, string>} */ (rec["seatSquad"]) }
        : {},
    ephemeralSeats,
  };
  page.collapsedSquads = nextCollapsed;
}

/** Returns normalized L1 project metadata + L2 squads for `line`.
 * @param {string | null | undefined} line */
function projectMetaFor(line) {
  const ln = line ?? page.line ?? "default";
  const rObj = ln === page.line ? page.rules : (page.allLines.get(ln)?.rules ?? null);
  const rawSquads = Array.isArray(rObj?.["squads"]) ? rObj["squads"] : [];
  /** @type {{ id: string, name: string, color: string, collapsed?: boolean, context?: import("./threads.js").SquadContext | null }[]} */
  const ruleSquads = [];
  for (const rs of rawSquads) {
    if (rs === null || typeof rs !== "object") continue;
    const s = /** @type {Record<string, unknown>} */ (rs);
    const id = typeof s["id"] === "string" ? s["id"].trim() : "";
    const name = typeof s["name"] === "string" ? s["name"].trim() : "";
    if (!id || !name) continue;
    const sqCtx = normalizeSquadContext(s["context"]);
    ruleSquads.push({
      id,
      name,
      color: typeof s["color"] === "string" && s["color"].trim() !== "" ? s["color"] : "sky",
      collapsed: s["collapsed"] === true,
      ...(sqCtx !== null ? { context: sqCtx } : {}),
    });
  }
  const found = page.workspaceOrg.projects.find((p) => p.id === ln);
  if (found !== undefined) {
    if (!page.supportsWorkspaceOrg && found.squads.length === 0 && ruleSquads.length > 0) {
      return { ...found, squads: ruleSquads };
    }
    return found;
  }
  const name =
    typeof rObj?.["project_name"] === "string" && rObj["project_name"].trim() !== ""
      ? rObj["project_name"].trim()
      : ln;
  const color =
    typeof rObj?.["project_color"] === "string" && rObj["project_color"].trim() !== ""
      ? rObj["project_color"].trim()
      : "sky";
  return { id: ln, name, color, match: null, squads: ruleSquads };
}

/** Returns effective ephemeral metadata for a seat (merging local overrides, workspaceOrg, and seat signals).
 * @param {string} seat @param {Record<string, unknown> | undefined} obj
 * @returns {import("./threads.js").SeatEphemeralMeta | null} */
function seatEphemeralEffective(seat, obj) {
  if (page.localEphemeralOverrides.has(seat)) {
    return page.localEphemeralOverrides.get(seat) ?? null;
  }
  const sig = extractSeatEphemeral(obj);
  if (sig !== null) return sig;
  const orgRec = page.workspaceOrg.ephemeralSeats?.[seat];
  if (orgRec !== undefined) {
    return {
      squadId: orgRec.squadId ?? null,
      taskTitle: orgRec.taskTitle ?? null,
      notifyPeers: orgRec.notifyPeers ?? [],
      createdAt: orgRec.createdAt ?? null,
      injectedRev: orgRec.injectedRev ?? null,
    };
  }
  return null;
}

/** Resolves effective squad ID for a seat on `line`.
 * @param {string} line @param {string} seat @param {Record<string, unknown> | undefined} obj */
function effectiveSeatSquadId(line, seat, obj) {
  if (page.localSeatSquadOverrides.has(seat)) {
    return page.localSeatSquadOverrides.get(seat) ?? null;
  }
  const eph = seatEphemeralEffective(seat, obj);
  if (eph?.squadId) return eph.squadId;
  const orgSq = page.workspaceOrg.seatSquad[seat];
  if (typeof orgSq === "string" && orgSq !== "") return orgSq;
  const g = seatGroup(obj);
  if (g !== null) return g.id;
  void line;
  return null;
}

/** Collects active peer summaries in `squadId` on `line` (excluding `excludeSeat`) for prompt context.
 * @param {string} line @param {string} squadId @param {string} [excludeSeat] */
function collectSquadActivePeers(line, squadId, excludeSeat = "") {
  const objs =
    line === page.line ? page.status.objects : (page.allLines.get(line)?.objects ?? new Map());
  const hub = hubOfRules(
    line === page.line ? page.rules : (page.allLines.get(line)?.rules ?? null),
  );
  /** @type {{ seat: string, title: string | null, state: string, summary: string | null }[]} */
  const peers = [];
  for (const o of objs.values()) {
    if (!isSeat(o) || isArchivedSeat(o)) continue;
    const sName = String(o["seat"]);
    if (sName === excludeSeat || sName === hub) continue;
    if (effectiveSeatSquadId(line, sName, o) !== squadId) continue;
    const st = stateClass(o["state"]);
    const sig = /** @type {Record<string, unknown> | undefined} */ (o["signals"]);
    const steps = /** @type {{ current?: string } | undefined} */ (sig?.["steps"]);
    const act = /** @type {{ last_tool?: string } | undefined} */ (sig?.["activity"]);
    const comp = seatCompletion(o);
    const summary =
      (typeof steps?.current === "string" && steps.current.trim() !== ""
        ? steps.current.trim()
        : null) ??
      (typeof o["waiting_for"] === "string" && o["waiting_for"].trim() !== ""
        ? o["waiting_for"].trim()
        : null) ??
      (comp?.summary ? comp.summary : null) ??
      (typeof act?.last_tool === "string" ? act.last_tool : null);
    peers.push({
      seat: sName,
      title: seatTitle(o, sName),
      state: st,
      summary,
    });
  }
  return peers;
}

/** Prepends a 2-line Squad MOC delta only if this seat previously received context and `moc_rev` bumped.
 * @param {string} line @param {string} seat @param {string} rawBody */
function applySquadContextFollowupDelta(line, seat, rawBody) {
  const objs =
    line === page.line ? page.status.objects : (page.allLines.get(line)?.objects ?? new Map());
  const obj = objs.get(seat);
  const sqId = effectiveSeatSquadId(line, seat, obj);
  if (!sqId) return rawBody;
  const sq = projectMetaFor(line).squads.find((s) => s.id === sqId);
  if (sq === undefined || sq.context === undefined || sq.context === null) return rawBody;
  const key = `${line}:${seat}`;
  const eph = seatEphemeralEffective(seat, obj);
  const prevRev = page.seatInjectedContextRev.get(key) ?? eph?.injectedRev ?? null;
  if (prevRev === null) return rawBody;
  const built = buildSquadPointerPrompt({
    squad: { id: sq.id, name: sq.name, context: sq.context },
    lifecycle: eph !== null ? "ephemeral" : "resident",
    userBody: rawBody,
    injectedRev: prevRev,
  });
  if (built.mode === "delta") {
    page.seatInjectedContextRev.set(key, built.injectedRev);
  }
  return built.text;
}

/** Synchronizes lines, rules, and current snapshot once after a batched set of org mutations. */
async function syncWorkspaceOrgAfterBatch() {
  if (!page.supportsWorkspaceOrg || page.demo) return;
  await loadLines();
  if (page.line !== null) {
    await loadRules();
    await fetchLineSnapshot(page.line);
    const curSnap = page.allLines.get(page.line);
    if (curSnap !== undefined) {
      page.status.objects = new Map(curSnap.objects);
      page.statusRev++;
    }
  }
  await refreshAllLinesSnapshot();
}

/**
 * Persists L1 Project / L2 Squad mutations via `rules.write` (`workspace_action`) on live bridges,
 * with clean in-memory fallback for Demo / non-org daemons.
 * @param {string} action
 * @param {Record<string, unknown>} payload
 * @param {{ deferRefresh?: boolean }} [opts]
 */
async function mutateWorkspaceOrg(action, payload, opts = {}) {
  const targetLine =
    typeof payload["line"] === "string" && payload["line"].trim() !== ""
      ? payload["line"].trim()
      : (page.line ?? page.lineOrder[0] ?? "default");
  if (page.supportsWorkspaceOrg && !page.demo) {
    const r = await ask("rules.write", { workspace_action: action, ...payload }, targetLine);
    if (!r.ok) {
      setNowNote(`操作失败：${r.error.message || r.error.code}`);
      return { ok: false, result: null };
    }
    const res = /** @type {Record<string, unknown>} */ (r.result ?? {});
    if (res["workspace_org_state"] !== undefined) {
      applyWorkspaceOrgState(res["workspace_org_state"]);
    }
    if (opts.deferRefresh !== true) {
      await syncWorkspaceOrgAfterBatch();
      draw();
    }
    return { ok: true, result: res };
  }

  // Demo / offline local fallback
  const ensureProj = (/** @type {string} */ pid) => {
    let p = page.workspaceOrg.projects.find((x) => x.id === pid);
    if (p === undefined) {
      p = { id: pid, name: pid, color: "sky", squads: [] };
      page.workspaceOrg.projects.push(p);
    }
    return p;
  };
  if (action === "project.create") {
    const name = String(payload["name"] ?? "").trim();
    if (!name) return { ok: false, result: null };
    const slug =
      name
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
        .replace(/^-+|-+$/g, "") || `proj-${Date.now().toString(36).slice(-4)}`;
    const id = page.lineOrder.includes(slug)
      ? `${slug}-${Date.now().toString(36).slice(-3)}`
      : slug;
    const match =
      payload["match"] !== null && typeof payload["match"] === "object"
        ? /** @type {{ paths?: string[], keywords?: string[], agyProjectId?: string }} */ (
            payload["match"]
          )
        : null;
    const proj = {
      id,
      name,
      color: String(payload["color"] ?? "emerald"),
      ...(match !== null ? { match } : {}),
      squads: [],
    };
    page.workspaceOrg.projects.push(proj);
    if (!page.lineOrder.includes(id)) page.lineOrder.push(id);
    page.allLines.set(id, {
      line: id,
      objects: new Map(),
      rules: { version: 2, grants: [], project_name: name, project_color: proj.color, squads: [] },
      messages: new Map(),
      threads: new Map(),
    });
    syncPaletteLineSelect();
    draw();
    return { ok: true, result: { project: proj } };
  }
  if (action === "project.update") {
    const p = ensureProj(targetLine);
    if (typeof payload["name"] === "string" && payload["name"].trim() !== "") {
      p.name = payload["name"].trim();
    }
    if (typeof payload["color"] === "string") p.color = payload["color"];
    draw();
    return { ok: true, result: { project: p } };
  }
  if (action === "project.delete") {
    const idx = page.workspaceOrg.projects.findIndex((p) => p.id === targetLine);
    if (idx > 0) {
      page.workspaceOrg.projects.splice(idx, 1);
      page.lineOrder = page.lineOrder.filter((x) => x !== targetLine);
      page.allLines.delete(targetLine);
      if (page.line === targetLine) selectLine(page.lineOrder[0] ?? "default");
      draw();
      return { ok: true, result: { deleted: targetLine } };
    }
    return { ok: false, result: null };
  }
  if (action === "squad.create") {
    const p = ensureProj(targetLine);
    const name = String(payload["name"] ?? "").trim();
    if (!name) return { ok: false, result: null };
    const sqCtx = normalizeSquadContext(payload["context"]);
    const sq = {
      id: `sq-${Date.now().toString(36).slice(-5)}`,
      name,
      color: String(payload["color"] ?? "sky"),
      collapsed: false,
      ...(sqCtx !== null ? { context: sqCtx } : {}),
    };
    p.squads.push(sq);
    page.rulesRev++;
    if (opts.deferRefresh !== true) draw();
    return { ok: true, result: { squad: sq } };
  }
  if (action === "squad.update") {
    const p = ensureProj(targetLine);
    const sq = p.squads.find((s) => s.id === payload["squad_id"]);
    if (sq === undefined) return { ok: false, result: null };
    if (typeof payload["name"] === "string" && payload["name"].trim() !== "") {
      sq.name = payload["name"].trim();
    }
    if (typeof payload["color"] === "string") sq.color = payload["color"];
    if (typeof payload["collapsed"] === "boolean") {
      sq.collapsed = payload["collapsed"];
      if (sq.collapsed) page.collapsedSquads.add(sq.id);
      else page.collapsedSquads.delete(sq.id);
    }
    if ("context" in payload) {
      sq.context = normalizeSquadContext(payload["context"]);
    }
    page.rulesRev++;
    if (opts.deferRefresh !== true) draw();
    return { ok: true, result: { squad: sq } };
  }
  if (action === "seat.ephemeral") {
    const seat = String(payload["seat"] ?? "").trim();
    if (!seat) return { ok: false, result: null };
    if (payload["ephemeral"] === false) {
      page.localEphemeralOverrides.set(seat, null);
      if (page.workspaceOrg.ephemeralSeats) delete page.workspaceOrg.ephemeralSeats[seat];
    } else {
      const meta = {
        squadId: typeof payload["squad_id"] === "string" ? payload["squad_id"] : null,
        taskTitle: typeof payload["task_title"] === "string" ? payload["task_title"] : null,
        notifyPeers: Array.isArray(payload["notify_peers"])
          ? payload["notify_peers"].filter((x) => typeof x === "string")
          : [],
        createdAt: new Date().toISOString(),
        injectedRev: typeof payload["injected_rev"] === "number" ? payload["injected_rev"] : null,
      };
      page.localEphemeralOverrides.set(seat, meta);
      if (!page.workspaceOrg.ephemeralSeats) page.workspaceOrg.ephemeralSeats = {};
      page.workspaceOrg.ephemeralSeats[seat] = meta;
    }
    page.statusRev++;
    if (opts.deferRefresh !== true) draw();
    return { ok: true, result: { seat } };
  }
  if (action === "squad.delete") {
    const p = ensureProj(targetLine);
    const sqId = String(payload["squad_id"] ?? "");
    p.squads = p.squads.filter((s) => s.id !== sqId);
    for (const [k, v] of page.localSeatSquadOverrides) {
      if (v === sqId) page.localSeatSquadOverrides.set(k, null);
    }
    page.rulesRev++;
    if (opts.deferRefresh !== true) draw();
    return { ok: true, result: { deleted: sqId } };
  }
  if (action === "seat.assign") {
    const seat = String(payload["seat"] ?? "");
    if (!seat) return { ok: false, result: null };
    const sqId =
      typeof payload["squad_id"] === "string" && payload["squad_id"] !== ""
        ? payload["squad_id"]
        : null;
    page.localSeatSquadOverrides.set(seat, sqId);
    page.statusRev++;
    if (opts.deferRefresh !== true) draw();
    return { ok: true, result: { seat, squad_id: sqId } };
  }
  return { ok: false, result: null };
}

/** Toggles L2 Squad Folder collapse with smooth FLIP transition and persists state.
 * @param {string} squadId */
function toggleSquadCollapse(squadId) {
  const host = el("territory-graph");
  const before = captureSvgRects(host);
  const sqNode = host.querySelector(`[data-squad-id="${CSS.escape(squadId)}"]`);
  const sr = sqNode?.getBoundingClientRect();
  const origin = sr !== undefined ? { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 } : null;
  const nextCollapsed = !page.collapsedSquads.has(squadId);
  if (nextCollapsed) page.collapsedSquads.add(squadId);
  else page.collapsedSquads.delete(squadId);
  const meta = projectMetaFor(page.line);
  const sq = meta.squads.find((s) => s.id === squadId);
  if (sq !== undefined) sq.collapsed = nextCollapsed;
  renderAll();
  playSvgFlip(host, before, origin);
  if (squadId !== "__ungrouped__" && page.line !== null) {
    void mutateWorkspaceOrg("squad.update", {
      line: page.line,
      squad_id: squadId,
      collapsed: nextCollapsed,
    });
  }
}

/** Moves a seat to a target L1 Project and/or L2 Squad Folder.
 * @param {string} seat @param {string | null} targetLine @param {string | null | undefined} squadId
 * @param {{ preservePosition?: boolean }} [opts] */
async function assignSeatOrg(seat, targetLine, squadId, opts = {}) {
  const curLine = page.line ?? page.lineOrder[0] ?? "default";
  const destLine = targetLine ?? curLine;
  const keepPos = opts.preservePosition === true && destLine === curLine;
  const snap = keepPos ? snapshotCanvasPositions(lastLayout) : null;
  const payload = /** @type {Record<string, unknown>} */ ({
    seat,
    line: curLine,
    target_line: destLine,
  });
  if (squadId !== undefined) payload["squad_id"] = squadId;
  page.isInteracting = keepPos;
  let res;
  try {
    res = await mutateWorkspaceOrg("seat.assign", payload, { deferRefresh: keepPos });
    if (res.ok && keepPos) {
      await syncWorkspaceOrgAfterBatch();
      reconcileCanvasPositionsInPlace(curLine, snap, null);
    }
  } finally {
    if (keepPos) {
      page.isInteracting = false;
      page.pendingDraw = false;
      renderAll();
    }
  }
  if (res.ok) {
    if (!keepPos) {
      currentNodeOffsets().delete(seat);
      persistNodeOffsets();
    }
    const destMeta = projectMetaFor(destLine);
    const sqName = squadId
      ? (destMeta.squads.find((s) => s.id === squadId)?.name ?? squadId)
      : "自由画布";
    showLiveNudge({
      tone: "done",
      priority: "完成",
      seat,
      title:
        destLine !== curLine
          ? `已迁至项目「${destMeta.name}」`
          : squadId
            ? `已归入「${sqName}」`
            : "已移出分组",
      sub: "编组已同步保存",
      drainMs: 2200,
    });
  }
}

/** Lightweight snapshot fetcher for a single line using strictly READ_ONLY RPCs. @param {string} line */
async function fetchLineSnapshot(line) {
  const [stRes, rlRes, lgRes] = await Promise.all([
    ask("status.get", {}, line),
    ask("rules.show", { line }),
    ask("log.query", { limit: 80 }, line),
  ]);
  /** @type {Map<string, Record<string, unknown>>} */
  const objects = new Map();
  if (stRes.ok) {
    const raw = stRes.result;
    const list = Array.isArray(raw)
      ? raw
      : Array.isArray(/** @type {{ objects?: unknown }} */ (raw)?.objects)
        ? /** @type {Record<string, unknown>[]} */ (
            /** @type {{ objects: unknown[] }} */ (raw).objects
          )
        : [];
    for (const o of list) {
      if (o !== null && typeof o === "object" && typeof o["seat"] === "string") {
        objects.set(o["seat"], /** @type {Record<string, unknown>} */ (o));
      }
    }
  }
  const rlObj = rlRes.ok
    ? /** @type {{ rules?: Record<string, unknown> | null } | undefined} */ (rlRes.result)
    : undefined;
  const rules = rlObj?.rules ?? null;

  /** @type {Map<string, import("./threads.js").Envelope>} */
  const messages = new Map();
  /** @type {Map<string, string>} */
  const deliv = new Map();
  /** @type {Set<string>} */
  const msgIds = new Set();
  if (lgRes.ok) {
    const raw = lgRes.result;
    const recs = Array.isArray(raw)
      ? raw
      : Array.isArray(/** @type {{ records?: unknown }} */ (raw)?.records)
        ? /** @type {Record<string, unknown>[]} */ (
            /** @type {{ records: unknown[] }} */ (raw).records
          )
        : [];
    for (const rec of recs) {
      if (rec === null || typeof rec !== "object") continue;
      const r = /** @type {Record<string, unknown>} */ (rec);
      const mid = typeof r["message_id"] === "string" ? r["message_id"] : null;
      const type = typeof r["type"] === "string" ? r["type"] : "";
      if (mid !== null) {
        msgIds.add(mid);
        if (
          type === "conditional" ||
          type === "handed" ||
          type === "cancelled" ||
          type === "confirmed" ||
          type === "queued"
        ) {
          deliv.set(mid, type);
        }
      }
    }
  }
  const idsToFetch = [...msgIds].slice(-28);
  await Promise.allSettled(
    idsToFetch.map(async (id) => {
      const mRes = await ask("msg.get", { message_id: id }, line);
      if (!mRes.ok) return;
      const m = /** @type {Record<string, unknown>} */ (mRes.result);
      const stg = deliv.get(id) ?? (typeof m["stage"] === "string" ? m["stage"] : undefined);
      messages.set(
        id,
        /** @type {import("./threads.js").Envelope} */ ({
          ...m,
          ...(stg !== undefined ? { delivery: stg, stage: stg } : {}),
        }),
      );
    }),
  );
  const closed = readSetPref(`${PREF_CLOSED_PREFIX}${line}`);
  const threads = buildThreads(messages.values(), objects, { closedIds: closed });
  page.allLines.set(line, { line, objects, rules, messages, threads });
}

/** Refreshes snapshots of all other lines in the background so Constellation & Cross-Line Triage stay live. */
async function refreshAllLinesSnapshot() {
  if (refreshingAllLines || !page.connected || page.lineOrder.length === 0) return;
  refreshingAllLines = true;
  try {
    const others = page.lineOrder.filter((ln) => ln !== page.line);
    await Promise.allSettled(others.map((ln) => fetchLineSnapshot(ln)));
  } finally {
    refreshingAllLines = false;
  }
  draw();
}

/** @param {string} line @param {{ highlightThread?: string | null, inspectSeat?: string | null, openTriage?: boolean }} [opts] */
function selectLine(line, opts = {}) {
  if (page.pendingUndo !== null) {
    void flushPendingUndo();
  }
  page.line = line;
  page.status = statusView();
  page.rules = page.allLines.get(line)?.rules ?? null;
  page.rulesEditing = false;
  const select = /** @type {HTMLSelectElement} */ (el("line-select"));
  if ([...select.options].some((o) => o.value === line)) select.value = line;
  syncLinePickerButton();
  if (!page.paletteOpen) {
    page.palLine = line;
    syncPaletteLineSelect();
  }
  page.statusRev++;
  page.msgRev++;
  page.rulesRev++;
  page.queueSeat = opts.inspectSeat ?? null;
  page.drawerOpen = opts.inspectSeat !== undefined && opts.inspectSeat !== null;
  page.messages = new Map();
  page.deliveries = new Map();
  page.seenPairs = new Set();
  page.seenLogKeys = new Set();
  page.logRows = [];
  page.fetching = new Set();
  page.threads = new Map();
  page.thread = null;
  page.picked = false;
  page.decisionIndex = 0;
  page.triageOpen = opts.openTriage ?? false;
  page.nowTarget = "";
  page.nowTargetPoolPrefix = "";
  page.entryTarget = "";
  page.entryTargetPinned = false;
  page.entryTargetPoolPrefix = "";
  msgFetchQueue.length = 0;
  page.entryPopover = { open: false, query: "", items: [], idx: 0 };
  if (document.getElementById("entry-popover") !== null) el("entry-popover").hidden = true;
  if (page.popover.kind !== null) closePopover();
  if (
    page.activeSpawn !== null ||
    page.activeOrgModal !== null ||
    page.activeDecision !== null ||
    page.activeProposal !== null ||
    page.activeJoin !== null
  ) {
    closeProposalSheet();
  }
  hideTooltips();
  page.nowDeliverMode = "turn";
  page.waitPickerOpen = false;
  page.waitForIds = new Set();
  page.attachments = [];
  page.attachedRefs = [];
  page.dismissedLinks = new Set();
  page.highlightedThread = opts.highlightThread ?? null;
  page.hoverThread = null;
  page.collabSearch = "";
  page.collabStatus = "all";
  const tsInp = /** @type {HTMLInputElement | null} */ (document.getElementById("tasks-search"));
  if (tsInp !== null) tsInp.value = "";
  page.hoverAccount = null;
  page.lockedAccount = null;
  page.permActor = "";
  page.permDryTarget = "";
  page.selectedNodes.clear();
  syncSelectionBadge();
  page.expandedPools = new Set();
  page.collabVisibility = new Map();
  page.cascadeRoot = null;
  page.snapshots = { now: null, collab: null };
  page.staleAck = { now: "", collab: "" };
  page.closedThreads = readSetPref(`${PREF_CLOSED_PREFIX}${line}`);
  page.archivedAlerts = readSetPref(`${PREF_ARCHIVED_PREFIX}${line}`);
  page.seenAlertKeys = readSetPref(`${PREF_SEEN_ALERTS_PREFIX}${line}`);
  page.seenAlertsSeeded = false;
  page.seenDoneThreads = readSetPref(`${PREF_SEEN_DONE_PREFIX}${line}`);
  page.seenDoneSeeded = false;
  page.seenCompletions = readSetPref(`${PREF_SEEN_COMP_PREFIX}${line}`);
  page.seenCompletionsSeeded = false;
  page.backfillDone = false;
  page.lineActivatedAt = Date.now();
  hideLiveNudge();
  lastCollabTargetKey = "";
  el("triage-dock").removeAttribute("data-sig");
  el("tl-cascade-bar").hidden = true;
  el("canvas-tooltip").hidden = true;
  el("message").replaceChildren();
  page.activeLogMsgId = null;
  if (document.getElementById("rules-verdict") !== null) el("rules-verdict").hidden = true;
  el("log").replaceChildren();
  setNowNote("");
  el("composer-note").textContent = "";
  if (page.drawerOpen) {
    showOverlaySurface(el("seat-drawer"), el("drawer-backdrop"), "drawer");
    void loadQueue();
  } else {
    closeDrawer();
  }
  closePopover();
  panZoom?.resetView(false);
  draw();
  if (!page.entryMode && !page.constellationMode) {
    requestAnimationFrame(() => animateCanvasLineEnter());
  }
  if (page.canvasLens === "perm" && !page.entryMode) {
    requestAnimationFrame(() =>
      panZoom?.fitToView({ leftPad: 294, rightPad: 24, topPad: 24, bottomPad: 86 }, true),
    );
  }
  void backfillLine(line);
  follow();
  void loadLines();
  void loadRules();
}

// --- History backfill (`log.query`) + Live streams ---------------------------------------------

/** @param {string} line */
async function backfillLine(line) {
  try {
    const r = await ask("log.query", { limit: 200 }, line);
    if (!r.ok || page.line !== line) return;
    const raw = r.result;
    const records = Array.isArray(raw)
      ? raw
      : Array.isArray(/** @type {{ records?: unknown }} */ (raw)?.records)
        ? /** @type {Record<string, unknown>[]} */ (
            /** @type {{ records: unknown[] }} */ (raw).records
          )
        : [];
    for (const rec of records) {
      if (rec !== null && typeof rec === "object") {
        ingestWatchRecord(/** @type {Record<string, unknown>} */ (rec));
      }
    }
  } finally {
    if (page.line === line) {
      page.backfillDone = true;
      draw();
    }
  }
}

/** Fast lexicographic string comparator (avoids ICU localeCompare overhead on hot paths).
 * @param {string} a @param {string} b */
function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** @param {Record<string, unknown>} record */
function ingestWatchRecord(record) {
  const type = typeof record["type"] === "string" ? record["type"] : "";
  const mid = typeof record["message_id"] === "string" ? record["message_id"] : null;
  if (mid !== null) {
    let stageChanged = false;
    if (
      type === "accepted" ||
      type === "queued" ||
      type === "hold" ||
      type === "conditional" ||
      type === "handed" ||
      type === "confirmed" ||
      type === "unconfirmed" ||
      type === "expired" ||
      type === "cancelled" ||
      type === "failed"
    ) {
      const prevStage = page.deliveries.get(mid);
      if (prevStage !== undefined && prevStage !== type) stageChanged = true;
      page.deliveries.set(mid, type);
      const existing = page.messages.get(mid);
      if (existing !== undefined) {
        const curStage =
          typeof (
            /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (existing))["stage"]
          ) === "string"
            ? String(
                /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (existing))["stage"],
              )
            : undefined;
        if (curStage !== type) stageChanged = true;
        /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (existing))["stage"] = type;
        existing.delivery = type;
      }
    }
    void fetchMessage(mid, stageChanged);
  }
  const from = /** @type {{ name?: unknown } | undefined} */ (record["from"]);
  const fromName = typeof from?.name === "string" ? from.name : null;
  const toSeat = typeof record["seat"] === "string" ? record["seat"] : null;
  if (fromName !== null && toSeat !== null) page.seenPairs.add(`${fromName}->${toSeat}`);
}

const MAX_CONCURRENT_MSG_FETCH = 4;
let activeMsgFetches = 0;
/** @type {{ id: string, line: string }[]} */
const msgFetchQueue = [];

function pumpMsgFetchQueue() {
  while (activeMsgFetches < MAX_CONCURRENT_MSG_FETCH && msgFetchQueue.length > 0) {
    const job = msgFetchQueue.shift();
    if (job === undefined) break;
    if (page.line !== job.line) {
      page.fetching.delete(job.id);
      continue;
    }
    activeMsgFetches++;
    void ask("msg.get", { message_id: job.id }, job.line)
      .then((r) => {
        page.fetching.delete(job.id);
        if (!r.ok || page.line !== job.line) return;
        const m = /** @type {Record<string, unknown>} */ (r.result);
        const stg =
          page.deliveries.get(job.id) ?? (typeof m["stage"] === "string" ? m["stage"] : undefined);
        page.messages.set(
          job.id,
          /** @type {import("./threads.js").Envelope} */ ({
            ...m,
            ...(stg !== undefined ? { delivery: stg, stage: stg } : {}),
          }),
        );
        page.msgRev++;
        draw();
      })
      .finally(() => {
        activeMsgFetches--;
        pumpMsgFetchQueue();
        if (
          page.backfillDone &&
          page.fetching.size === 0 &&
          msgFetchQueue.length === 0 &&
          (!page.seenDoneSeeded || !page.seenAlertsSeeded)
        ) {
          draw();
        }
      });
  }
}

/** @param {string} id @param {boolean} [refresh] */
async function fetchMessage(id, refresh = false) {
  if ((!refresh && page.messages.has(id)) || page.fetching.has(id) || page.line === null) return;
  const line = page.line;
  page.fetching.add(id);
  msgFetchQueue.push({ id, line });
  pumpMsgFetchQueue();
}

function follow() {
  const ws = page.ws;
  if (ws === null || !page.connected || page.line === null) return;
  for (const id of [page.statusId, page.watchId]) {
    if (id !== null) ws.send(JSON.stringify({ unfollow: id }));
  }
  page.statusId = page.nextId++;
  page.watchId = page.nextId++;
  page.status = statusView();
  page.statusRev++;
  draw();
  ws.send(
    JSON.stringify({ follow: "status.follow", id: page.statusId, line: page.line, params: {} }),
  );
  ws.send(JSON.stringify({ follow: "log.follow", id: page.watchId, line: page.line, params: {} }));
  if (page.uiApiV1) {
    if (page.boardId === null) {
      page.boardId = page.nextId++;
      ws.send(
        JSON.stringify({
          follow: "board.follow",
          id: page.boardId,
          line: null,
          params: { lines: "all" },
        }),
      );
    }
    if (page.localFollowId === null) {
      page.localFollowId = page.nextId++;
      ws.send(
        JSON.stringify({ follow: "local.follow", id: page.localFollowId, line: null, params: {} }),
      );
    }
  }
  followLog();
}

function followLog() {
  const ws = page.ws;
  if (ws === null || !page.connected || page.line === null) return;
  if (page.logId !== null) ws.send(JSON.stringify({ unfollow: page.logId }));
  page.logId = page.nextId++;
  page.seenLogKeys.clear();
  page.logRows = [];
  el("log").replaceChildren();
  ws.send(
    JSON.stringify({
      follow: "log.follow",
      id: page.logId,
      line: page.line,
      params: logParams(page.filters),
    }),
  );
}

/** @param {Record<string, unknown>} m */
function onPush(m) {
  if (m["type"] === "following" && m["id"] === page.boardId) {
    const res = /** @type {{ lines?: unknown, inbox?: unknown } | undefined} */ (m["result"]);
    if (res?.inbox !== undefined) {
      page.inbox = normalizeDecisionInbox(res.inbox);
    }
    if (Array.isArray(res?.lines)) {
      for (const ln of res.lines) {
        if (typeof ln === "string" && !page.allLines.has(ln)) {
          page.allLines.set(ln, {
            line: ln,
            objects: new Map(),
            rules: null,
            messages: new Map(),
            threads: new Map(),
          });
        }
      }
    }
    draw();
    if (isOverlaySurface) renderOverlayShell(false);
    return;
  }
  if (m["type"] === "following" && m["id"] === page.localFollowId) {
    const res = m["result"];
    if (res !== null && typeof res === "object" && !Array.isArray(res)) {
      page.localRawStatus = {
        ...(page.localRawStatus ?? {}),
        .../** @type {Record<string, unknown>} */ (res),
      };
      draw();
      if (isOverlaySurface) renderOverlayShell(false);
    }
    return;
  }
  const event = /** @type {Record<string, unknown>} */ (m["event"] ?? {});
  if (m["type"] === "event" && m["id"] === page.statusId) {
    const stObj = /** @type {Record<string, unknown> | undefined} */ (event["status"]);
    const sName = typeof stObj?.["seat"] === "string" ? stObj["seat"] : null;
    const prevSt = sName !== null ? stateClass(page.status.objects.get(sName)?.["state"]) : null;
    if (applyStatus(page.status, event)) {
      page.statusRev++;
      const nextSt = sName !== null ? stateClass(stObj?.["state"]) : null;
      draw();
      if (
        sName !== null &&
        prevSt !== null &&
        nextSt !== null &&
        prevSt !== nextSt &&
        !page.entryMode &&
        !page.constellationMode &&
        page.view === "now"
      ) {
        const tone = nextSt === "blocked" ? "gold" : "blue";
        requestAnimationFrame(() => emitTargetRipple(fxLayerEl(), lastLayout, sName, tone));
      }
      if (page.drawerOpen) scheduleSeatDrawer();
    }
    return;
  }
  if (m["type"] === "event" && m["id"] === page.boardId) {
    const bType = typeof event["type"] === "string" ? event["type"] : "";
    if (bType === "inbox") {
      page.inbox = normalizeDecisionInbox(event);
      draw();
      if (isOverlaySurface) renderOverlayShell(false);
    } else if (bType === "status" && typeof event["line"] === "string") {
      const ln = event["line"];
      const stObj = /** @type {Record<string, unknown> | undefined} */ (event["status"]);
      const seatName = typeof stObj?.["seat"] === "string" ? stObj["seat"] : null;
      if (seatName !== null && stObj !== undefined) {
        let snap = page.allLines.get(ln);
        if (snap === undefined) {
          snap = {
            line: ln,
            objects: new Map(),
            rules: null,
            messages: new Map(),
            threads: new Map(),
          };
          page.allLines.set(ln, snap);
        }
        snap.objects.set(seatName, stObj);
        if (ln === page.line) page.statusRev++;
        draw();
        if (isOverlaySurface) renderOverlayShell(false);
      }
    } else if (
      bType === "gone" &&
      typeof event["line"] === "string" &&
      typeof event["seat"] === "string"
    ) {
      const snap = page.allLines.get(event["line"]);
      if (snap !== undefined) {
        snap.objects.delete(event["seat"]);
        draw();
        if (isOverlaySurface) renderOverlayShell(false);
      }
    } else if (bType === "lost" && typeof event["line"] === "string") {
      page.allLines.get(event["line"])?.objects.clear();
    } else if (bType === "synced") {
      draw();
      if (isOverlaySurface) renderOverlayShell(false);
    } else if (bType === "lines") {
      void loadLines();
    }
    return;
  }
  if (m["type"] === "event" && m["id"] === page.localFollowId) {
    const rawSt = event["status"];
    const st =
      rawSt !== null && typeof rawSt === "object" && !Array.isArray(rawSt)
        ? /** @type {Record<string, unknown>} */ (rawSt)
        : event;
    if (st !== event || Object.keys(st).length > 0) {
      page.localRawStatus = { ...(page.localRawStatus ?? {}), ...st };
    }
    if (
      st["accounts"] !== undefined ||
      event["accounts_changed"] === true ||
      event["type"] === "accounts.changed"
    ) {
      void loadAccounts();
    }
    if (st["lines"] !== undefined) {
      void loadLines();
    }
    if (st["inbox"] !== undefined || event["inbox"] !== undefined) {
      page.inbox = normalizeDecisionInbox(st["inbox"] ?? event["inbox"]);
    }
    if (
      st["wildcard_seats"] !== undefined ||
      st["remote_wildcard_seats"] !== undefined ||
      st["cloud"] !== undefined ||
      st["inbox"] !== undefined ||
      event["inbox"] !== undefined
    ) {
      draw();
      if (isOverlaySurface) renderOverlayShell(false);
    }
    return;
  }
  if (m["type"] === "ended" && (m["id"] === page.boardId || m["id"] === page.localFollowId)) {
    if (m["id"] === page.boardId) page.boardId = null;
    if (m["id"] === page.localFollowId) page.localFollowId = null;
    return;
  }
  if (m["type"] === "event" && m["id"] === page.watchId) {
    if (queueStale(event, page.queueSeat)) page.queueRefresh?.soon();
    const record = /** @type {Record<string, unknown> | undefined} */ (event["record"]);
    if (record === undefined) return;
    ingestWatchRecord(record);
    const change = lineChange(record);
    if (change.current !== undefined) page.current = change.current;
    if (change.refetch) void loadLines();
    draw();
    return;
  }
  if (m["type"] === "event" && m["id"] === page.logId) {
    const record = /** @type {Record<string, unknown> | undefined} */ (event["record"]);
    if (record !== undefined) addLogRow(record);
    return;
  }
  if (m["type"] === "event" && m["id"] === page.transcriptId) {
    if (event["event"] === "synced") return;
    const entry = event["entry"];
    if (entry === undefined) return;
    const norm = normalizeTranscript([entry]);
    if (norm.length > 0) {
      page.liveTranscript.push(...norm);
      if (page.liveTranscript.length > 200)
        page.liveTranscript.splice(0, page.liveTranscript.length - 200);
      if (page.drawerOpen) scheduleSeatDrawer();
    }
    return;
  }
  if (m["type"] === "ended" && m["id"] === page.transcriptId) {
    const error = /** @type {{ code?: string } | undefined} */ (m["error"]);
    page.transcriptId = null;
    if (error?.code) {
      page.transcriptError = error.code;
      if (page.drawerOpen) scheduleSeatDrawer();
    }
    return;
  }
  const ours = [page.statusId, page.logId, page.watchId];
  if (m["type"] === "ended" && ours.includes(/** @type {number} */ (m["id"]))) {
    const error = /** @type {{ code?: string } | undefined} */ (m["error"]);
    say(`流中断 (${error?.code ?? String(m["reason"])})`, "off");
  }
}

// --- Multi-Line Constellation Mode Switcher ----------------------------------------------------

/** @param {"pan" | "select"} tool */
function setCanvasTool(tool) {
  page.canvasTool = tool;
  el("tool-pan-btn").classList.toggle("is-on", tool === "pan");
  el("tool-select-btn").classList.toggle("is-on", tool === "select");
  el("territory-viewport").classList.toggle("is-select-mode", tool === "select");
  requestAnimationFrame(() => updateNavSlider());
}

/** Returns valid non-hub seat names currently inside `page.selectedNodes` (eligible for Squad grouping). */
function selectedGroupableSeats() {
  const hub = hubOfRules(page.rules);
  /** @type {string[]} */
  const out = [];
  for (const key of page.selectedNodes) {
    if (key.startsWith("src:") || key.startsWith("pool:") || key === "__person__") continue;
    if (key === hub || key === "router") continue;
    const o = page.status.objects.get(key);
    if (o !== undefined && isSeat(o) && !isArchivedSeat(o)) out.push(key);
  }
  return out;
}

function syncSelectionBadge() {
  const badge = el("sel-count-badge");
  const grpBtn = document.getElementById("sel-group-btn");
  const n = page.selectedNodes.size;
  badge.hidden = n === 0;
  if (n > 0) badge.textContent = `已选 ${n}`;
  const seats = selectedGroupableSeats();
  if (grpBtn !== null) {
    grpBtn.hidden = seats.length === 0;
    const lbl = grpBtn.lastElementChild;
    if (lbl !== null) lbl.textContent = seats.length > 1 ? `成组 (${seats.length})` : "归入小组";
  }
}

/** Computes the next collision-free default Squad name ("Unnamed", "Unnamed 2", ...).
 * @param {string} line */
function nextUnnamedSquadName(line) {
  const existing = new Set(projectMetaFor(line).squads.map((s) => s.name.trim().toLowerCase()));
  if (!existing.has("unnamed")) return "Unnamed";
  let n = 2;
  while (existing.has(`unnamed ${n}`)) n += 1;
  return `Unnamed ${n}`;
}

/** Picks the next accent swatch id so consecutive instant groups are visually distinct.
 * @param {string} line */
function nextSquadColor(line) {
  const idx = projectMetaFor(line).squads.length % ORG_SWATCHES.length;
  return ORG_SWATCHES[idx]?.id ?? "sky";
}

/** Snapshots every visible element's exact current SVG coordinates before a squad topology transition.
 * @param {import("./graph.js").TerritoryLayout | null} lay */
function snapshotCanvasPositions(lay) {
  if (lay === null) return null;
  /** @type {Map<string, { x: number, y: number }>} */
  const nodes = new Map();
  for (const n of lay.nodes) nodes.set(n.name, { x: n.x, y: n.y });
  for (const gh of lay.attentionGhosts) {
    if (!nodes.has(gh.seat)) nodes.set(gh.seat, { x: gh.x, y: gh.y });
  }
  /** @type {Map<string, { x: number, y: number }>} */
  const squads = new Map();
  for (const sq of lay.squads) {
    if (!sq.ungrouped) squads.set(sq.id, { x: sq.x, y: sq.y });
  }
  /** @type {Map<string, { x: number, y: number }>} */
  const sources = new Map();
  for (const s of lay.sources) sources.set(s.name, { x: s.x, y: s.y });
  return {
    width: lay.width,
    height: lay.height,
    nodes,
    squads,
    sources,
    operator: lay.operator !== null ? { x: lay.operator.x, y: lay.operator.y } : null,
  };
}

/**
 * Reconciles `nodeOffsets` after packing/disbanding a Squad so EVERY card on the canvas stays
 * at its exact pre-pack screen pixel (compensating for SVG flex-centering width/height shifts)
 * and the new Squad Folder wraps right around its packed seats in place.
 * @param {string} curLine
 * @param {ReturnType<typeof snapshotCanvasPositions>} snap
 * @param {{ id: string, seats: string[] } | null} [newSquadInfo]
 */
function reconcileCanvasPositionsInPlace(curLine, snap, newSquadInfo = null) {
  if (snap === null || curLine !== page.line) return;
  const vpEl = document.getElementById("territory-viewport");
  const vpW = Math.max(820, Math.round((vpEl?.clientWidth ?? 960) - 24));
  /** @type {Record<string, unknown>[]} */
  const activeObjs = [];
  for (const [k, o] of page.status.objects) {
    if (isSeat(o) && isSeatArchivedEffective(curLine, k, o)) continue;
    activeObjs.push(o);
  }
  const baseLay = territoryLayout({
    objects: activeObjs,
    rules: page.rules,
    localDevice: page.localDevice,
    me: page.me,
    width: vpW,
    seenPairs: page.seenPairs,
    expandedPools: page.expandedPools,
    collabVisibility: page.collabVisibility,
    nodeOffsets: new Map(),
    squads: projectMetaFor(curLine).squads,
    collapsedSquads: page.collapsedSquads,
    ...(page.localSeatSquadOverrides.size > 0
      ? { seatSquadOverrides: page.localSeatSquadOverrides }
      : {}),
    ackedCompletions: page.ackedCompletions,
  });

  const shiftX = (baseLay.width - snap.width) / 2;
  const shiftY = (baseLay.height - snap.height) / 2;
  const offsets = currentNodeOffsets();
  offsets.delete("sq:__ungrouped__");

  // Anchor the newly created squad right where its packed members were sitting on screen
  if (newSquadInfo !== null) {
    const baseNewSq = baseLay.squads.find((s) => s.id === newSquadInfo.id);
    if (baseNewSq !== undefined) {
      let selMinX = Number.POSITIVE_INFINITY;
      let selMinY = Number.POSITIVE_INFINITY;
      for (const sName of newSquadInfo.seats) {
        const prev = snap.nodes.get(sName);
        if (prev !== undefined) {
          selMinX = Math.min(selMinX, prev.x);
          selMinY = Math.min(selMinY, prev.y);
        }
      }
      if (Number.isFinite(selMinX) && Number.isFinite(selMinY)) {
        // SQ_PAD = 14, SQ_HEAD = 38 in graph.js
        const targetSqX = selMinX + shiftX - 14;
        const targetSqY = selMinY + shiftY - 38 - 14;
        offsets.set(`sq:${newSquadInfo.id}`, {
          dx: Math.round(targetSqX - baseNewSq.x),
          dy: Math.round(targetSqY - baseNewSq.y),
        });
      }
    }
  }

  // Keep every previously existing Squad Folder anchored at its exact pre-pack screen position
  for (const bsq of baseLay.squads) {
    if (bsq.ungrouped || (newSquadInfo !== null && bsq.id === newSquadInfo.id)) continue;
    const prevSq = snap.squads.get(bsq.id);
    if (prevSq !== undefined) {
      offsets.set(`sq:${bsq.id}`, {
        dx: Math.round(prevSq.x + shiftX - bsq.x),
        dy: Math.round(prevSq.y + shiftY - bsq.y),
      });
    }
  }

  // Map every seat to its owning squad's base offset so seat offsets compose cleanly with sqOff
  /** @type {Map<string, { dx: number, dy: number }>} */
  const ownerSqOff = new Map();
  for (const bsq of baseLay.squads) {
    const sqOff = offsets.get(`sq:${bsq.id}`) ?? { dx: 0, dy: 0 };
    for (const sName of bsq.seatNames) ownerSqOff.set(sName, sqOff);
  }

  // Preserve EVERY node's exact screen coordinates (packed seats, ungrouped seats, and Hub!)
  for (const bn of baseLay.nodes) {
    const prev = snap.nodes.get(bn.name);
    if (prev === undefined) continue;
    const parentOff = bn.isHub ? { dx: 0, dy: 0 } : (ownerSqOff.get(bn.name) ?? { dx: 0, dy: 0 });
    offsets.set(bn.name, {
      dx: Math.round(prev.x + shiftX - (bn.x + parentOff.dx)),
      dy: Math.round(prev.y + shiftY - (bn.y + parentOff.dy)),
    });
  }

  if (snap.operator !== null && baseLay.operator !== null) {
    offsets.set("op:you", {
      dx: Math.round(snap.operator.x + shiftX - baseLay.operator.x),
      dy: Math.round(snap.operator.y + shiftY - baseLay.operator.y),
    });
  }
  for (const bs of baseLay.sources) {
    const prev = snap.sources.get(bs.name);
    if (prev !== undefined) {
      offsets.set(`src:${bs.name}`, {
        dx: Math.round(prev.x + shiftX - bs.x),
        dy: Math.round(prev.y + shiftY - bs.y),
      });
    }
  }
  persistNodeOffsets();
}

/** Disbands a Squad while preserving every card's exact screen position (zero jump/flash).
 * @param {string} curLine @param {string} sqId */
async function deleteSquadInPlace(curLine, sqId) {
  const snap = curLine === page.line ? snapshotCanvasPositions(lastLayout) : null;
  page.isInteracting = true;
  try {
    await mutateWorkspaceOrg(
      "squad.delete",
      { line: curLine, squad_id: sqId },
      { deferRefresh: true },
    );
    currentNodeOffsets().delete(`sq:${sqId}`);
    await syncWorkspaceOrgAfterBatch();
    if (snap !== null) reconcileCanvasPositionsInPlace(curLine, snap, null);
  } finally {
    page.isInteracting = false;
    page.pendingDraw = false;
    renderAll();
  }
}

/** Immediately packs selected seats into a new pre-filled Squad ("Unnamed") in place without flashing or popping a modal.
 * @param {string} curLine @param {string[]} seats */
async function quickPackSeatsIntoNewSquad(curLine, seats) {
  if (seats.length === 0) return;
  const snap = snapshotCanvasPositions(lastLayout);
  const name = nextUnnamedSquadName(curLine);
  const color = nextSquadColor(curLine);
  page.isInteracting = true;
  /** @type {string | null} */
  let createdSqId = null;
  let finalName = name;
  try {
    const res = await mutateWorkspaceOrg(
      "squad.create",
      { line: curLine, name, color },
      { deferRefresh: true },
    );
    const newSq = /** @type {{ id?: string, name?: string } | undefined} */ (res.result?.["squad"]);
    if (!res.ok || !newSq?.id) return;
    createdSqId = newSq.id;
    finalName = typeof newSq.name === "string" && newSq.name ? newSq.name : name;
    for (const sName of seats) {
      await mutateWorkspaceOrg(
        "seat.assign",
        {
          seat: sName,
          line: curLine,
          target_line: curLine,
          squad_id: createdSqId,
        },
        { deferRefresh: true },
      );
    }
    await syncWorkspaceOrgAfterBatch();
    reconcileCanvasPositionsInPlace(curLine, snap, { id: createdSqId, seats });
    page.selectedNodes.clear();
    syncSelectionBadge();
  } finally {
    page.isInteracting = false;
    page.pendingDraw = false;
    renderAll();
  }
  if (createdSqId !== null) {
    const sqIdForAction = createdSqId;
    showLiveNudge({
      tone: "done",
      priority: "成组",
      seat: "",
      title: `已将 ${seats.length} 个席位打包为「${finalName}」`,
      sub: "可拖动整个分组框，双击组名改名，或点右侧配置共享上下文",
      actionLabel: "编辑小组",
      onAction: () => openOrgModal({ kind: "squad-edit", line: curLine, squadId: sqIdForAction }),
      drainMs: 4800,
    });
  }
}

/** Opens a lightweight inline rename input right over a Squad Folder header on the canvas.
 * @param {string} squadId @param {SVGElement} anchorEl */
function openInlineSquadRename(squadId, anchorEl) {
  const curLine = page.line;
  if (curLine === null) return;
  const sq = projectMetaFor(curLine).squads.find((s) => s.id === squadId);
  if (sq === undefined) return;

  const prev = document.getElementById("sq-inline-rename-inp");
  if (prev !== null) prev.remove();

  const rect = anchorEl.getBoundingClientRect();
  const inp = document.createElement("input");
  inp.id = "sq-inline-rename-inp";
  inp.type = "text";
  inp.className = "sq-inline-rename";
  inp.value = sq.name;
  inp.placeholder = "Unnamed";
  inp.style.left = `${Math.max(8, Math.round(rect.left - 6))}px`;
  inp.style.top = `${Math.max(8, Math.round(rect.top - 5))}px`;
  inp.style.width = `${Math.max(132, Math.round(rect.width + 44))}px`;

  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    const next = inp.value.trim();
    inp.remove();
    if (commit && next !== "" && next !== sq.name) {
      void mutateWorkspaceOrg("squad.update", {
        line: curLine,
        squad_id: squadId,
        name: next,
      });
    }
  };
  inp.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") {
      ev.preventDefault();
      finish(true);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      finish(false);
    }
  });
  inp.addEventListener("blur", () => finish(true));
  document.body.append(inp);
  inp.focus();
  inp.select();
}

/** Triggers 1-click Squad grouping for the currently marquee-selected seats (⌘G or 成组 button).
 * @param {HTMLElement | null} [triggerEl] @param {{ instant?: boolean }} [opts] */
function triggerGroupSelectedSeats(triggerEl = null, opts = {}) {
  const seats = selectedGroupableSeats();
  if (seats.length === 0 || page.line === null) return;
  const curLine = page.line;
  const squads = projectMetaFor(curLine).squads;
  const packNow = () => void quickPackSeatsIntoNewSquad(curLine, seats);

  if (squads.length === 0 || triggerEl === null || (opts.instant === true && seats.length > 1)) {
    packNow();
    return;
  }
  const nextName = nextUnnamedSquadName(curLine);
  /** @type {PorcelainMenuItem[]} */
  const items = [
    {
      kind: "action",
      icon: "folder-plus",
      label: `直接打包为「${nextName}」(${seats.length} 席)`,
      onSelect: packNow,
    },
    { kind: "sep" },
    ...squads.map((sq) => ({
      value: sq.id,
      label: `移入「${sq.name}」`,
      dot: orgColorHex(sq.color),
      onSelect: async () => {
        for (const sName of seats) {
          await assignSeatOrg(sName, curLine, sq.id);
        }
        page.selectedNodes.clear();
        syncSelectionBadge();
        draw();
      },
    })),
    { kind: "sep" },
    {
      kind: "action",
      icon: "folder",
      label: "移出分组（设为未分组）",
      onSelect: async () => {
        for (const sName of seats) {
          await assignSeatOrg(sName, curLine, null);
        }
        page.selectedNodes.clear();
        syncSelectionBadge();
        draw();
      },
    },
  ];
  openPorcelainMenu(triggerEl, items);
}

/** @param {boolean} [next] */
function toggleMiniMap(next) {
  page.minimapOpen = next !== undefined ? next : !page.minimapOpen;
  el("zoom-map-btn").classList.toggle("is-on", page.minimapOpen);
  el("canvas-minimap").hidden = !page.minimapOpen || page.constellationMode;
  if (page.minimapOpen && !page.constellationMode && lastLayout !== null && panZoom !== null) {
    renderCanvasMiniMap(
      document,
      el("canvas-minimap"),
      lastLayout,
      el("territory-viewport"),
      panZoom.getCamera(),
      (sx, sy, sw, sh) => panZoom?.panToSvgPoint(sx, sy, sw, sh),
    );
  }
}

/** Switches canvas between Runtime Flow and Interactive Permission Governance X-Ray (`P`). */
/** @param {"flow" | "perm"} lens @param {string} [actor] @param {string} [dryTarget] */
function setCanvasLens(lens, actor, dryTarget) {
  if (page.entryMode && lens === "perm") setEntryMode(false, { stayTerritory: true });
  page.canvasLens = lens;
  if (actor !== undefined) page.permActor = actor;
  if (dryTarget !== undefined) page.permDryTarget = dryTarget;
  el("lens-flow-btn").classList.toggle("is-on", lens === "flow");
  el("lens-perm-btn").classList.toggle("is-perm-on", lens === "perm");
  if (lens === "perm") {
    page.triageOpen = false;
    if (page.drawerOpen) closeDrawer();
  }
  syncAmbientMood();
  draw();
  requestAnimationFrame(() => {
    updateNavSlider();
    if (page.constellationMode || page.entryMode) return;
    if (lens === "perm") {
      panZoom?.fitToView({ leftPad: 294, rightPad: 24, topPad: 24, bottomPad: 86 }, true);
    } else {
      panZoom?.resetView(true);
    }
  });
}

/**
 * Transitions smoothly between the Minimal Entry Command Desk (`entryMode = true`)
 * and the full Spatial Canvas (`entryMode = false`).
 * @param {boolean} on
 * @param {{ pulseFrom?: string, pulseTo?: string, stayTerritory?: boolean }} [opts]
 */
function setEntryMode(on, opts = {}) {
  if (page.paletteOpen) closePalette(true);
  if (
    page.activeSpawn !== null ||
    page.activeOrgModal !== null ||
    page.activeDecision !== null ||
    page.activeProposal !== null ||
    page.activeJoin !== null
  ) {
    closeProposalSheet();
  }
  hideTooltips();
  if (page.entryMode === on && !page.constellationMode) return;
  const tok = ++entryTransToken;
  const desk = el("entry-desk");
  const vp = el("territory-viewport");
  const dock = el("timeline-dock");
  const plusBtn = document.getElementById("entry-plus-btn");
  const reduced = prefersReducedMotion();

  if (on) {
    page.entryReturnCosmos = page.constellationMode;
    if (page.view !== "now") showView("now");
    if (page.constellationMode) setConstellationMode(false);
    page.entryMode = true;
    page.triageOpen = false;
    if (page.drawerOpen) closeDrawer();
    document.body.classList.add("is-entry-mode");
    el("desk-toggle-label").textContent = "进入画布";
    if (plusBtn !== null) {
      plusBtn.classList.add("is-on");
      plusBtn.setAttribute("aria-pressed", "true");
      plusBtn.setAttribute("data-tip", "关闭独立派发输入框 (Esc)");
    }
    syncAmbientMood();
    desk.style.pointerEvents = "";
    desk.hidden = false;
    vp.hidden = true;
    const attnLane = document.getElementById("attention-swimlane");
    if (attnLane !== null) attnLane.hidden = true;
    el("canvas-stage").classList.remove("has-attn-lane");
    draw();
    if (!reduced && typeof desk.animate === "function") {
      morphSurfaceWithTrigger(plusBtn ?? el("desk-toggle-btn"), el("entry-form"), false);
      desk.animate(
        [
          { opacity: 0, transform: "translateY(20px) scale(0.96)" },
          { opacity: 1, transform: "translateY(0px) scale(1)" },
        ],
        { duration: 290, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
    requestAnimationFrame(() => {
      ambient?.redraw();
      const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
      if (!ta.disabled) ta.focus();
    });
    return;
  }

  page.entryMode = false;
  closeEntryPopover();
  hideTooltips();
  document.body.classList.remove("is-entry-mode");
  if (plusBtn !== null) {
    plusBtn.classList.remove("is-on");
    plusBtn.setAttribute("aria-pressed", "false");
    plusBtn.setAttribute("data-tip", "独立派发输入框 (⌘.)");
  }
  const deskLbl = t("span", "指令台", { className: "sr-only" });
  deskLbl.id = "desk-toggle-label";
  morphButtonInPlace(el("desk-toggle-btn"), [iconEl(document, "desk", { size: 13 }), deskLbl]);
  if (opts.stayTerritory !== true && page.entryReturnCosmos && !page.constellationMode) {
    desk.hidden = true;
    setConstellationMode(true);
    return;
  }
  syncAmbientMood();
  vp.hidden = page.constellationMode;
  renderAll();
  requestAnimationFrame(() => {
    ambient?.redraw();
    updateNavSlider();
  });

  if (!reduced && !desk.hidden && typeof desk.animate === "function") {
    desk.style.pointerEvents = "none";
    const outAnim = desk.animate(
      [
        { opacity: 1, transform: "translateY(0px) scale(1)" },
        { opacity: 0, transform: "translateY(96px) scale(0.86)" },
      ],
      { duration: 290, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    outAnim.onfinish = () => {
      if (tok === entryTransToken && !page.entryMode) {
        desk.hidden = true;
        desk.style.pointerEvents = "";
        outAnim.cancel();
      }
    };
  } else {
    desk.hidden = true;
  }

  if (!reduced && !page.constellationMode) {
    if (typeof vp.animate === "function") {
      vp.animate(
        [
          { opacity: 0, transform: "scale(0.92)" },
          { opacity: 1, transform: "scale(1)" },
        ],
        { duration: 310, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
    if (typeof dock.animate === "function") {
      dock.animate(
        [
          { opacity: 0, transform: "translateY(52px)" },
          { opacity: 1, transform: "translateY(0px)" },
        ],
        { duration: 310, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  }

  if (opts.pulseFrom !== undefined && opts.pulseTo !== undefined) {
    const pFrom = opts.pulseFrom;
    const pTo = opts.pulseTo;
    setTimeout(() => {
      if (!page.entryMode && !page.constellationMode) {
        launchSignalPulse(fxLayerEl(), lastLayout, pFrom, pTo, "blue");
      }
    }, 150);
  }
}

/**
 * Shared-Element Spatial Dive between Single-Line Canvas / Entry Desk and Multi-Line Orbital Cosmos (`G`).
 * @param {boolean} on
 * @param {{ cx: number, cy: number } | null} [origin]
 */
function setConstellationMode(on, origin = null) {
  closeEntryPopover();
  if (page.paletteOpen) closePalette(true);
  hideTooltips();
  if (on && page.view !== "now") showView("now");
  const wasOn = page.constellationMode;
  const wasEntry = page.entryMode;
  const tok = ++constDiveToken;
  const reduced = prefersReducedMotion();
  const stage = el("canvas-stage");
  const vp = el("territory-viewport");
  const constView = el("constellation-view");
  const desk = el("entry-desk");

  page.constellationMode = on;
  if (on && wasEntry) {
    page.entryMode = false;
    document.body.classList.remove("is-entry-mode");
    el("desk-toggle-label").textContent = "指令台";
    const plusBtn = document.getElementById("entry-plus-btn");
    if (plusBtn !== null) {
      plusBtn.classList.remove("is-on");
      plusBtn.setAttribute("aria-pressed", "false");
      plusBtn.setAttribute("data-tip", "独立派发输入框 (⌘.)");
    }
  }

  el("zoom-hud").hidden = on || page.entryMode;
  el("canvas-tools").hidden = on || page.entryMode;
  el("canvas-minimap").hidden = on || page.entryMode || !page.minimapOpen;
  const tr = document.querySelector(".canvas-float-tr");
  if (tr !== null) /** @type {HTMLElement} */ (tr).hidden = on || page.entryMode;
  el("overview-toggle-btn").classList.toggle("is-on", on);
  const ovLbl = t("span", on ? "回到单线" : "全线", { className: "sr-only" });
  ovLbl.id = "overview-toggle-label";
  morphButtonInPlace(el("overview-toggle-btn"), [
    iconEl(document, on ? "zoom-in" : "overview", { size: 13 }),
    ovLbl,
  ]);
  el("overview-toggle-btn").title = on ? "回到单线画布 (G)" : "全线星环总览 (G)";
  el("zoom-const-btn").classList.toggle("is-on", on);
  syncAmbientMood();

  if (on) {
    el("canvas-tooltip").hidden = true;
    el("triage-dock").hidden = true;
    el("perm-inspector").hidden = true;
    el("perm-inspector").classList.remove("is-open");
    el("account-rail").hidden = true;
    const attnLane = document.getElementById("attention-swimlane");
    if (attnLane !== null) attnLane.hidden = true;
    stage.classList.remove("has-attn-lane");
    page.cosmosFocus = null;
    page.cosmosAnimateNext = true;
    constView.style.pointerEvents = "";
    constView.hidden = false;
    constView.style.transformOrigin = "50% 45%";
    void refreshAllLinesSnapshot();
    draw();
    requestAnimationFrame(() => updateNavSlider());

    if (!reduced && !wasOn && typeof constView.animate === "function") {
      constView.animate(
        [
          { opacity: 0, transform: "scale(1.13)" },
          { opacity: 1, transform: "scale(1)" },
        ],
        { duration: 310, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
      const exitEl = wasEntry ? desk : vp;
      if (!exitEl.hidden && typeof exitEl.animate === "function") {
        const anim = exitEl.animate(
          [
            { opacity: 1, transform: "scale(1)" },
            { opacity: 0, transform: "scale(0.84)" },
          ],
          { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
        );
        anim.onfinish = () => {
          if (tok === constDiveToken && page.constellationMode) {
            exitEl.hidden = true;
            anim.cancel();
          }
        };
      } else {
        vp.hidden = true;
        desk.hidden = true;
      }
    } else {
      vp.hidden = true;
      desk.hidden = true;
    }
    return;
  }

  // Diving IN from Multi-Line Orbital Cosmos -> Single-Line Canvas!
  constView.style.pointerEvents = "none";
  vp.hidden = page.entryMode;
  desk.hidden = !page.entryMode;
  draw();
  requestAnimationFrame(() => {
    ambient?.redraw();
    updateNavSlider();
    if (!page.constellationMode && !page.entryMode) panZoom?.resetView(false);
  });

  if (!reduced && wasOn && !constView.hidden && typeof constView.animate === "function") {
    const sr = stage.getBoundingClientRect();
    const ox =
      origin !== null && sr.width > 0
        ? Math.max(8, Math.min(92, ((origin.cx - sr.left) / sr.width) * 100))
        : 50;
    const oy =
      origin !== null && sr.height > 0
        ? Math.max(8, Math.min(92, ((origin.cy - sr.top) / sr.height) * 100))
        : 40;
    constView.style.transformOrigin = `${ox.toFixed(1)}% ${oy.toFixed(1)}%`;
    const diveOut = constView.animate(
      [
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: "scale(1.52)" },
      ],
      { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    diveOut.onfinish = () => {
      if (tok === constDiveToken && !page.constellationMode) {
        constView.hidden = true;
        constView.style.pointerEvents = "";
        diveOut.cancel();
        if (!page.entryMode) panZoom?.resetView(false);
      }
    };
    if (!vp.hidden && typeof vp.animate === "function") {
      vp.animate(
        [
          { opacity: 0, transform: "scale(0.86)" },
          { opacity: 1, transform: "scale(1)" },
        ],
        { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  } else {
    constView.hidden = true;
  }
}

// --- Cross-Line Aggregators --------------------------------------------------------------------

/** Returns unified live snapshots for all lines (current line merged live, others from `allLines`). */
function collectAllLineSnapshots() {
  const order = page.lineOrder.length > 0 ? page.lineOrder : page.line ? [page.line] : [];
  /** @type {LineSnapshot[]} */
  const snaps = [];
  for (const ln of order) {
    if (ln === page.line) {
      snaps.push({
        line: ln,
        objects: page.status.objects,
        rules: page.rules,
        messages: page.messages,
        threads: page.threads,
      });
    } else {
      const cached = page.allLines.get(ln);
      if (cached !== undefined) snaps.push(cached);
    }
  }
  return snaps;
}

/** Returns merged hidden alert keys (`archivedAlerts` + active `snoozedUntil`). */
function effectiveHiddenAlertKeys(nowMs = Date.now()) {
  const merged = new Set(page.archivedAlerts);
  for (const [k, until] of page.snoozedUntil.entries()) {
    if (until > nowMs) merged.add(k);
    else page.snoozedUntil.delete(k);
  }
  return merged;
}

/** Collects blockers waiting on OTHER lines so `#triage-dock` never leaves cross-line blockers blind. */
function collectOtherLineBlockers() {
  const nowMs = Date.now();
  /** @type {{ line: string, seat: string, kind: string, detail: string }[]} */
  const out = [];
  for (const [ln, snap] of page.allLines) {
    if (ln === page.line) continue;
    const archived = readSetPref(`${PREF_ARCHIVED_PREFIX}${ln}`);
    const items = attentionItems(snap.objects, snap.threads, page.localDevice).filter(
      (it) => !archived.has(it.key) && !isSnoozed(page.snoozedUntil, it.key, nowMs),
    );
    for (const it of items) {
      out.push({
        line: ln,
        seat: it.seat ?? it.title.split(" · ")[0] ?? it.badge,
        kind: it.kind,
        detail: it.detail || it.title,
      });
    }
  }
  return out;
}

// --- Frame-Coalesced Master Render -------------------------------------------------------------

const draw = coalesceRender(() => {
  if (page.isInteracting) {
    page.pendingDraw = true;
    return;
  }
  renderAll();
});

const scheduleSeatDrawer = coalesceRender(() => {
  if (page.drawerOpen) renderSeatDrawer();
});

function renderAll() {
  const thSig = `${page.line ?? ""}|${page.msgRev}|${page.statusRev}|${page.closedThreads.size}`;
  if (thSig !== page.lastThreadsSig) {
    page.lastThreadsSig = thSig;
    page.threads = buildThreads(page.messages.values(), page.status.objects, {
      closedIds: page.closedThreads,
    });
  }

  if (!page.picked) {
    const all = [...page.threads.values()];
    const pick =
      all.find((x) => x.status === "needs_you") ??
      all.filter((x) => x.status === "active").sort((a, b) => cmpStr(b.updated, a.updated))[0] ??
      all.filter((x) => x.status === "quiet").sort((a, b) => cmpStr(b.updated, a.updated))[0];
    page.thread = pick?.id ?? null;
  }

  const now = Date.now();
  if (isOverlaySurface) {
    renderOverlayShell();
    return;
  }
  syncActiveLineOptionCount();
  const otherBlockers = collectOtherLineBlockers();

  // Keep Global ⌘K Palette target valid for its selected line
  const palCtx = paletteLineCtx();
  const palSeats = [...palCtx.objects.values()]
    .filter((o) => isSeat(o))
    .map((o) => String(o["seat"]))
    .sort((a, b) => a.localeCompare(b));
  const palAuto = previewAutoSpawn(palCtx.line, palCtx.objects, page.nowTargetPoolPrefix);
  if (
    page.nowTarget === "" ||
    (page.nowTarget !== AUTO_NEW_TARGET && !palSeats.includes(page.nowTarget))
  ) {
    page.nowTarget =
      palAuto !== null
        ? AUTO_NEW_TARGET
        : palCtx.hub !== null && palSeats.includes(palCtx.hub)
          ? palCtx.hub
          : (palSeats[0] ?? "");
    page.snapshots.now =
      page.nowTarget !== "" && page.nowTarget !== AUTO_NEW_TARGET
        ? seatSnapshot(page.nowTarget, palCtx.objects)
        : null;
  }

  // Keep Permission Lens actor valid for current line
  const curSeats = [...page.status.objects.values()]
    .filter((o) => isSeat(o))
    .map((o) => String(o["seat"]))
    .sort((a, b) => a.localeCompare(b));
  const curHub = hubName();
  if (
    page.permActor === "" ||
    (page.permActor !== "__person__" && !curSeats.includes(page.permActor))
  ) {
    page.permActor =
      curHub !== null && curSeats.includes(curHub) ? curHub : (curSeats[0] ?? "__person__");
  }

  // Floating Multi-Decision Triage Deck + Header Alert Pill + Review & History Pills
  const hiddenAlerts = effectiveHiddenAlertKeys(now);
  renderTriageDock({
    doc: document,
    dockEl: el("triage-dock"),
    needsPill: /** @type {HTMLButtonElement} */ (el("needs-pill")),
    objects: page.status.objects,
    threads: page.threads,
    localDevice: page.localDevice,
    archivedAlerts: hiddenAlerts,
    otherLineBlockers: otherBlockers,
    inbox: visibleDecisionInbox(),
    priorityOverrides: page.priorityOverrides,
    triageOpen:
      page.triageOpen && !page.constellationMode && !page.entryMode && page.canvasLens === "flow",
    suppressDock: page.constellationMode || page.entryMode || page.canvasLens === "perm",
    activeIndex: page.decisionIndex,
    now,
    onToggleOpen: () => toggleTriageOrDirectOpen(),
    onReply: (item, body, btn) => sendInlineDecisionReply(item, body, btn ?? null),
    onClear: (seat) => void clearSeat(seat),
    onOpenThread: (tid) => {
      showView("collab");
      selectThread(tid, true);
    },
    onInspectSeat: (seat) => openSeatDrawer(seat),
    onRecoverSeat: (seat, btn) => recoverSeat(seat, page.line ?? "", btn),
    onEnterSeat: (seat, cmd, btn) => void enterSeatAction(seat, page.line ?? "", cmd, btn),
    onCopyCmd: (cmd, btn) => copyText(cmd, btn),
    onJumpOtherLine: (ln, seat) => {
      if (page.entryMode) setEntryMode(false, { stayTerritory: true });
      setConstellationMode(false);
      selectLine(ln, { inspectSeat: seat, openTriage: true });
    },
    onOpenProposal: (p) => openProposalSheet(p),
    onOpenJoin: (j) => openJoinSheet(j),
    onOpenDecision: (it) => {
      if (it.question !== undefined) {
        openDecisionSheet({
          key: it.key,
          line: page.line ?? "",
          seat: it.seat ?? it.title.split(" · ")[0] ?? "",
          priority: it.priority,
          title: it.question.title ?? it.detail ?? it.title,
          detail: it.question.detail ?? it.question.text ?? it.detail,
          ...(it.threadId !== undefined ? { threadId: it.threadId } : {}),
          question: it.question,
        });
      }
    },
    onQuickChooseDecision: (it, opt, btn) => {
      if (it.question === undefined) return;
      executeDecisionChoice(
        {
          key: it.key,
          line: page.line ?? "",
          seat: it.seat ?? it.title.split(" · ")[0] ?? "",
          priority: it.priority,
          title: it.question.title ?? it.detail ?? it.title,
          detail: it.question.detail ?? it.question.text ?? it.detail,
          ...(it.threadId !== undefined ? { threadId: it.threadId } : {}),
          question: it.question,
        },
        `[决策方案 ${opt.id}] ${opt.label}`,
        { btn: btn ?? null, autoAdvance: false },
      );
    },
    onDismissHandledInIde: (it, btn) => {
      void dismissDecisionHandledInIde(
        {
          key: it.key,
          line: page.line ?? "",
          seat: it.seat ?? it.title.split(" · ")[0] ?? "",
          ...(it.threadId !== undefined ? { threadId: it.threadId } : {}),
          approvalId: it.question?.approvalId ?? null,
          title: it.question?.title ?? it.detail ?? it.title,
        },
        btn,
      );
    },
    onCyclePriority: (key, cur) => {
      page.priorityOverrides.set(key, nextPriority(cur));
      el("triage-dock").removeAttribute("data-sig");
      draw();
    },
  });
  const visibleItems = attentionItems(
    page.status.objects,
    page.threads,
    page.localDevice,
    page.priorityOverrides,
  ).filter((it) => !hiddenAlerts.has(it.key));
  const visibleGov = visibleDecisionInbox();
  const workingCount = [...page.status.objects.values()].filter(
    (o) => isSeat(o) && stateClass(o["state"]) === "working",
  ).length;
  const tabAlert = classifyWebAlertState(
    visibleItems,
    visibleGov,
    otherBlockers.length,
    workingCount,
  );
  document.title = tabAlert.title;
  const fav = /** @type {HTMLLinkElement | null} */ (document.getElementById("app-favicon"));
  if (fav !== null && page.lastFaviconHref !== tabAlert.favicon) {
    page.lastFaviconHref = tabAlert.favicon;
    fav.href = tabAlert.favicon;
  }
  const needsPillBtn = el("needs-pill");
  needsPillBtn.classList.toggle("is-pulsing", tabAlert.total > 0);
  needsPillBtn.classList.toggle("is-alert-tone", tabAlert.tone === "alert");
  renderBackgroundPill();
  renderReviewPill();
  syncHistoryDot();
  checkWebAppAlerts(visibleItems, visibleGov, now);

  // Floating Permission Governance & Live Dry-Run Policy Inspector
  const permDry = renderPermissionInspector({
    doc: document,
    el: el("perm-inspector"),
    visible:
      page.view === "now" &&
      !page.constellationMode &&
      !page.entryMode &&
      page.canvasLens === "perm",
    rules: page.rules,
    objects: page.status.objects,
    me: page.me,
    actor: page.permActor,
    dryTarget: page.permDryTarget,
    dryTier: page.permDryTier,
    onChangeTarget: (seat) => {
      page.permDryTarget = seat;
      draw();
    },
    onChangeTier: (tier) => {
      page.permDryTier = tier;
      draw();
    },
    onExitPermLens: () => setCanvasLens("flow"),
  });

  if (page.paletteOpen) {
    renderNowCommandSurface();
    renderWaitPicker();
  }
  renderReceiptBar();

  // Primary Workspace (`now`): Entry Command Desk OR Spatial Canvas OR Multi-Line Orbital Cosmos
  if (page.view === "now") {
    if (page.entryMode && !page.constellationMode) {
      renderEntryDesk();
    } else if (page.constellationMode) {
      const snaps = collectAllLineSnapshots();
      const islands = snaps.map((s) => {
        const seats = [...s.objects.values()].filter(isSeat);
        const hub = hubOfRules(s.rules);
        const users = new Set(
          seats.map((o) =>
            typeof o["user"] === "string" && o["user"] !== "" ? o["user"] : page.me,
          ),
        );
        const conds = conditionalTasks(s.messages.values(), s.threads);
        const alerts = attentionItems(s.objects, s.threads, page.localDevice);
        const allThreads = [...s.threads.values()];
        const pMeta = projectMetaFor(s.line);
        return {
          line: s.line,
          displayName: pMeta.name,
          color: pMeta.color,
          squads: pMeta.squads.map((sq) => ({ id: sq.id, name: sq.name, color: sq.color })),
          mode: /** @type {"star" | "mesh"} */ (hub !== null ? "star" : "mesh"),
          team: users.size > 1,
          hubName: hub,
          seats,
          blockedCount: alerts.length,
          workingCount: seats.filter((o) => stateClass(o["state"]) === "working").length,
          waitCount: conds.length,
          doneTasks: allThreads.filter((th) => th.status === "done").length,
          totalTasks: allThreads.length,
        };
      });
      const resources = sharedResourceGraph(snaps, page.localDevice, page.me);
      const shouldAnimateCosmos = page.cosmosAnimateNext;
      page.cosmosAnimateNext = false;
      renderConstellationCosmos({
        doc: document,
        stageEl: el("cosmos-stage"),
        viewportEl: el("cosmos-viewport"),
        tooltipEl: el("cosmos-tooltip"),
        currentLine: page.line,
        islands,
        resources,
        offsets: page.cosmosOffsets,
        focusKey: page.cosmosFocus,
        animateEnter: shouldAnimateCosmos,
        onFocusChange: (k) => {
          page.cosmosFocus = k;
        },
        onSelectLine: (ln, origin) => {
          setConstellationMode(false, origin ?? null);
          if (ln !== page.line) selectLine(ln);
          else panZoom?.resetView(true);
        },
        onQuickDispatchLine: (ln, triggerEl) =>
          openPalette({ line: ln, triggerEl: triggerEl ?? null }),
        onCreateProject: () => openOrgModal({ kind: "project-create" }),
        onEditProject: (ln) => openOrgModal({ kind: "project-edit", line: ln }),
      });

      // Build Multi-Line Parallel Timeline rows across ALL lines!
      /** @type {{ line: string, summary: import("./threads.js").TaskTreeSummary, threads: Map<string, import("./threads.js").Thread>, objects: Map<string, Record<string, unknown>> }[]} */
      const multiRows = [];
      for (const s of snaps) {
        const conds = conditionalTasks(s.messages.values(), s.threads);
        const roots = [...s.threads.values()].filter((th) => th.parent === null).sort(threadOrder);
        for (const r of roots) {
          const sum = taskTreeSummary(r.id, s.threads, s.objects, conds);
          if (sum !== null) {
            multiRows.push({ line: s.line, summary: sum, threads: s.threads, objects: s.objects });
          }
        }
      }
      multiRows.sort((a, b) => threadOrder(a.summary.root, b.summary.root));

      renderTimelineRail({
        doc: document,
        filtersEl: el("tl-filters"),
        covEl: el("tl-coverage"),
        hintEl: el("tl-hint"),
        bodyEl: el("tl-body"),
        objects: page.status.objects,
        messages: page.messages,
        threads: page.threads,
        localDevice: page.localDevice,
        me: page.me,
        filter: page.tlFilter,
        highlightedThread: null,
        selectedSeat: null,
        constellationMode: true,
        multiLineRows: multiRows,
        onFilterChange: (f) => {
          page.tlFilter = f;
          draw();
        },
        onHighlightThread: () => {},
        onOpenThread: () => {},
        onInspectSeat: () => {},
        onReleaseCond: () => {},
        onRequestCascade: () => {},
        onCloseThread: () => {},
        onJumpLineThread: (ln, rootId) => {
          setConstellationMode(false);
          if (ln !== page.line) selectLine(ln, { highlightThread: rootId });
          else {
            page.highlightedThread = rootId;
            draw();
          }
        },
      });
    } else {
      const offsets = currentNodeOffsets();
      const permSig =
        page.canvasLens === "perm" ? `${page.line ?? ""}|perm|${page.permActor}` : "flow";
      const permAnimateDraw = page.canvasLens === "perm" && permSig !== page.lastPermDrawSig;
      page.lastPermDrawSig = permSig;
      const wcDevices = new Set(
        wildcardsForLine(page.line)
          .filter((w) => w.remote && w.deviceName)
          .map((w) => String(w.deviceName)),
      );
      const activeObjects = new Map();
      /** @type {{ seat: string, obj: Record<string, unknown> }[]} */
      const archivedSeats = [];
      for (const [k, o] of page.status.objects) {
        if (isSeat(o) && isSeatArchivedEffective(page.line ?? "", k, o)) {
          archivedSeats.push({ seat: k, obj: o });
        } else {
          activeObjects.set(k, o);
        }
      }
      renderArchivedDock(archivedSeats);
      lastLayout = renderTerritoryCanvas({
        doc: document,
        graphHost: el("territory-graph"),
        viewportEl: el("territory-viewport"),
        minimapEl: el("canvas-minimap"),
        tooltipEl: el("canvas-tooltip"),
        metaEl: el("canvas-meta"),
        accountRailEl: el("account-rail"),
        lineBadgesEl: el("line-badges"),
        swimlaneEl: document.getElementById("attention-swimlane"),
        stageEl: el("canvas-stage"),
        clearFocusBtn: /** @type {HTMLButtonElement} */ (el("ctrl-clear-focus")),
        resetPosBtn: /** @type {HTMLButtonElement} */ (el("ctrl-reset-pos")),
        objects: activeObjects,
        rules: page.rules,
        messages: page.messages,
        threads: page.threads,
        seenPairs: page.seenPairs,
        localDevice: page.localDevice,
        me: page.me,
        demo: page.demo,
        lens: page.canvasLens,
        permActor: page.permActor,
        permAnimateDraw,
        permDryTarget: permDry.target,
        permDryVerdict: permDry.verdict,
        showRules: page.showRules,
        activeOnly: page.activeOnly,
        selectedSeat: page.drawerOpen ? page.queueSeat : null,
        selectedNodes: page.selectedNodes,
        highlightedThread: page.highlightedThread ?? page.hoverThread,
        highlightAccount: page.hoverAccount ?? page.lockedAccount,
        expandedPools: page.expandedPools,
        collabVisibility: page.collabVisibility,
        nodeOffsets: offsets,
        primarySeats: page.primarySeats.get(page.line ?? ""),
        wildcardDevices: wcDevices,
        ackedCompletions: page.ackedCompletions,
        squads: projectMetaFor(page.line).squads,
        squadContexts: (() => {
          /** @type {Map<string, import("./threads.js").SquadContext>} */
          const m = new Map();
          for (const sq of projectMetaFor(page.line).squads) {
            if (sq.context !== undefined && sq.context !== null) m.set(sq.id, sq.context);
          }
          return m;
        })(),
        ephemeralSeats: (() => {
          const s = new Set();
          for (const [sName, obj] of activeObjects) {
            if (isSeat(obj) && seatEphemeralEffective(sName, obj) !== null) s.add(sName);
          }
          return s;
        })(),
        collapsedSquads: page.collapsedSquads,
        ...(page.localSeatSquadOverrides.size > 0
          ? { seatSquadOverrides: page.localSeatSquadOverrides }
          : {}),
        renderRev: `${page.line ?? ""}:${page.statusRev}:${page.msgRev}:${page.rulesRev}:${getAvatarRevision()}`,
        line: page.line,
        getCamera: () => panZoom?.getCamera() ?? { tx: 0, ty: 0, scale: 1 },
        onPanToSvg: (sx, sy, sw, sh) => panZoom?.panToSvgPoint(sx, sy, sw, sh, false),
        onInteractionChange: (active) => {
          page.isInteracting = active;
          if (!active && page.pendingDraw) {
            page.pendingDraw = false;
            draw();
          }
        },
        onOffsetsChanged: (nextLay) => {
          if (nextLay !== undefined) lastLayout = nextLay;
          el("ctrl-reset-pos").hidden = offsets.size === 0;
          persistNodeOffsets();
          if (page.pendingDraw) {
            page.pendingDraw = false;
            draw();
          }
        },
        onSelectSeat: (seat) => openSeatDrawer(seat),
        onCustomizeAvatar: (seat, triggerEl) => openAvatarPopover(seat, triggerEl),
        onClickOperator: () =>
          openPalette({
            line: page.line ?? undefined,
            triggerEl: el("territory-graph").querySelector('[data-drag-key="__person__"]'),
          }),
        onAddAgent: (opts) =>
          openSpawnAgentSheet({
            line: page.line ?? undefined,
            device: opts.device ?? null,
            remote: opts.remote ?? null,
          }),
        onToggleSquadCollapse: (sqId) => toggleSquadCollapse(sqId),
        onCreateSquad: () => openOrgModal({ kind: "squad-create", line: page.line ?? undefined }),
        onEditSquad: (sqId) =>
          openOrgModal({ kind: "squad-edit", line: page.line ?? undefined, squadId: sqId }),
        onInlineRenameSquad: (sqId, anchorEl) => openInlineSquadRename(sqId, anchorEl),
        onLaunchSquadRescue: (sqId, triggerEl) =>
          openPalette({
            line: page.line ?? undefined,
            rescue: true,
            rescueSquadId: sqId,
            triggerEl: triggerEl ?? null,
          }),
        onGroupSelected: (triggerEl) =>
          triggerGroupSelectedSeats(
            triggerEl instanceof HTMLElement ? triggerEl : document.getElementById("sel-group-btn"),
            { instant: true },
          ),
        onDeleteSquad: (sqId) => {
          if (page.line !== null) {
            void deleteSquadInPlace(page.line, sqId);
          }
        },
        onAssignSeatSquad: (seat, sqId) =>
          void assignSeatOrg(seat, page.line, sqId, { preservePosition: sqId === null }),
        onImportSeats: () => openOrgModal({ kind: "import-seats", line: page.line ?? undefined }),
        onSelectPermActor: (actor, dt) => {
          page.permActor = actor;
          if (dt !== undefined && dt !== "") page.permDryTarget = dt;
          draw();
        },
        onInspectAirlock: (gate) => {
          setCanvasLens("perm", curHub ?? "__person__", gate.seats[0] ?? "");
        },
        onToggleNodeSelect: (key) => {
          if (page.selectedNodes.has(key)) page.selectedNodes.delete(key);
          else page.selectedNodes.add(key);
          syncSelectionBadge();
          draw();
        },
        onPortConnect: (fromSeat, toSeat) => handlePortConnect(fromSeat, toSeat),
        onPortClick: (seat, triggerEl) =>
          openPalette({
            line: page.line ?? undefined,
            target: seat,
            triggerEl: triggerEl ?? null,
          }),
        onTogglePool: (key) => {
          const host = el("territory-graph");
          const before = captureSvgRects(host);
          const poolNode = host.querySelector(`[data-pool-key="${CSS.escape(key)}"]`);
          const pr = poolNode?.getBoundingClientRect();
          const origin =
            pr !== undefined ? { x: pr.left + pr.width / 2, y: pr.top + pr.height / 2 } : null;
          if (page.expandedPools.has(key)) page.expandedPools.delete(key);
          else page.expandedPools.add(key);
          renderAll();
          playSvgFlip(host, before, origin);
        },
        onCollapseAllPools: () => {
          const host = el("territory-graph");
          const before = captureSvgRects(host);
          page.expandedPools.clear();
          renderAll();
          playSvgFlip(host, before);
        },
        onToggleCollabVis: (user) => {
          const host = el("territory-graph");
          const before = captureSvgRects(host);
          const cur = page.collabVisibility.get(user) ?? "blackbox";
          page.collabVisibility.set(user, cur === "blackbox" ? "transparent" : "blackbox");
          renderAll();
          playSvgFlip(host, before);
        },
        onHoverAccount: (acctId) => {
          if (acctId === null) {
            page.suppressHoverAccount = null;
          } else if (acctId === page.suppressHoverAccount) {
            return;
          }
          if (page.hoverAccount === acctId) return;
          page.hoverAccount = acctId;
          draw();
        },
        onClickAccount: (acctId) => {
          if (page.lockedAccount === acctId) {
            page.lockedAccount = null;
            page.hoverAccount = null;
            page.suppressHoverAccount = acctId;
          } else {
            page.lockedAccount = acctId;
            page.suppressHoverAccount = null;
          }
          draw();
        },
        onReleaseCond: (cid, triggerEl) => void releaseConditional(cid, triggerEl ?? null),
      });

      renderTimelineRail({
        doc: document,
        filtersEl: el("tl-filters"),
        covEl: el("tl-coverage"),
        hintEl: el("tl-hint"),
        bodyEl: el("tl-body"),
        objects: page.status.objects,
        messages: page.messages,
        threads: page.threads,
        localDevice: page.localDevice,
        me: page.me,
        filter: page.tlFilter,
        highlightedThread: page.highlightedThread,
        selectedSeat: page.queueSeat,
        constellationMode: false,
        onFilterChange: (f) => {
          page.tlFilter = f;
          draw();
        },
        onHighlightThread: (rootId) => {
          page.highlightedThread = rootId;
          page.hoverThread = null;
          draw();
        },
        onHoverThread: (rootId) => {
          if (page.highlightedThread !== null) return;
          if (page.hoverThread === rootId) return;
          page.hoverThread = rootId;
          draw();
        },
        onOpenThread: (tid) => {
          showView("collab");
          selectThread(tid, true);
        },
        onInspectSeat: (seat) => openSeatDrawer(seat),
        onReleaseCond: (cid, triggerEl) => void releaseConditional(cid, triggerEl ?? null),
        onRequestCascade: (rootId) => openCascadeBar(rootId),
        onCloseThread: (rootId) => closeThreadLocally(rootId),
        onJumpLineThread: () => {},
      });

      renderCascadeBar();
    }
  }

  if (page.drawerOpen) renderSeatDrawer();
  if (page.view === "collab") renderCollabView(now);
}

// --- Port Drag-to-Connect -> Pre-Wired Conditional ⌘K Dispatch ---------------------------------

/** @param {string} fromSeat @param {string} toSeat */
function handlePortConnect(fromSeat, toSeat) {
  // Find most recent unfinished thread assigned to `fromSeat` to pre-wire as `wait_for`!
  const openThreads = [...page.threads.values()]
    .filter((th) => th.status !== "done")
    .sort(threadOrder);
  const prereq =
    openThreads.find((th) => th.assignees.includes(fromSeat)) ??
    openThreads.find((th) => th.participants.includes(fromSeat)) ??
    null;

  openPalette({
    line: page.line ?? undefined,
    target: toSeat,
    waitFor: prereq !== null ? [prereq.id] : [],
    openWaitPicker: false,
    placeholderHint:
      prereq !== null
        ? `等 @${fromSeat} 完成「${prereq.title.slice(0, 18)}」后自动派给 @${toSeat}…`
        : `从 @${fromSeat} 连线派发给 @${toSeat}…`,
  });
}

// --- Global Cross-Line ⌘K Floating Command Palette ---------------------------------------------

// --- 0031 Wildcard Seat Discovery & Auto-Spawn When Target Is Unspecified ----------------------

/** @param {string | null | undefined} line */
function wildcardsForLine(line) {
  return normalizeWildcardPools(page.localRawStatus, line ?? null);
}

/**
 * Picks the best available 0031 wildcard pool on `line` (honoring `preferredPrefix` if still open).
 * @param {string | null | undefined} line
 * @param {string} [preferredPrefix]
 * @returns {import("./threads.js").WildcardPool | null}
 */
function defaultWildcardPool(line, preferredPrefix = "") {
  const pools = wildcardsForLine(line).filter(
    (p) => p.hold !== "refused" && p.names.length < p.maxNames,
  );
  if (pools.length === 0) return null;
  if (preferredPrefix !== "") {
    const picked = pools.find((p) => p.prefix === preferredPrefix);
    if (picked !== undefined) return picked;
  }
  return pools.find((p) => p.prefix !== "tmp-" && p.prefix !== "tmp") ?? pools[0] ?? null;
}

/**
 * Computes the next auto-spawn seat preview (`{ pool, seatName }`) for `line`.
 * @param {string | null | undefined} line
 * @param {Map<string, Record<string, unknown>>} objects
 * @param {string} [preferredPrefix]
 * @returns {{ pool: import("./threads.js").WildcardPool, seatName: string } | null}
 */
function previewAutoSpawn(line, objects, preferredPrefix = "") {
  const pool = defaultWildcardPool(line, preferredPrefix);
  if (pool === null) return null;
  const existing = new Set([...objects.values()].filter(isSeat).map((o) => String(o["seat"])));
  for (const snap of page.allLines.values()) {
    for (const o of snap.objects.values()) {
      if (isSeat(o)) existing.add(String(o["seat"]));
    }
  }
  const seatName = nextWildcardSeatName(pool, existing);
  if (seatName === null) return null;
  return { pool, seatName };
}

/**
 * Optimistically registers a newly spawned wildcard seat name in cached `localRawStatus`
 * so consecutive auto-spawns advance cleanly (`agent-1` -> `agent-2` -> …) before the next poll.
 * @param {string} line
 * @param {string} prefix
 * @param {string} seatName
 */
function recordSpawnedNameInLocalStatus(line, prefix, seatName) {
  if (page.localRawStatus === null) return;
  for (const field of ["wildcard_seats", "remote_wildcard_seats"]) {
    const arr = page.localRawStatus[field];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (item === null || typeof item !== "object") continue;
      const w = /** @type {Record<string, unknown>} */ (item);
      if (w["line"] === line && w["prefix"] === prefix) {
        const names = Array.isArray(w["names"]) ? [...w["names"]] : [];
        if (!names.includes(seatName)) names.push(seatName);
        w["names"] = names;
        if (typeof w["running"] === "number") w["running"] = w["running"] + 1;
      }
    }
  }
  void ask("local.status").then((res) => {
    if (res.ok && res.result !== null && typeof res.result === "object") {
      page.localRawStatus = /** @type {Record<string, unknown>} */ (res.result);
    }
  });
}

/**
 * Resolves the effective dispatch target from user input + target chip state:
 * - Explicit leading `@existing` -> routes to that existing Agent.
 * - Explicit leading `@prefix-custom` matching a 0031 wildcard -> spawns that named Agent.
 * - No Agent specified (`AUTO_NEW_TARGET` or empty target) -> auto-creates a fresh Agent via 0031!
 * @param {string} rawText
 * @param {string} selectedTarget
 * @param {string | null} line
 * @param {Map<string, Record<string, unknown>>} objects
 * @param {string} [preferredPrefix]
 * @returns {
 *   | { ok: true, seat: string, body: string, isNew: boolean, pool: import("./threads.js").WildcardPool | null }
 *   | { ok: false, error: string }
 * }
 */
function resolveAutoOrNamedTarget(rawText, selectedTarget, line, objects, preferredPrefix = "") {
  const existing = new Set([...objects.values()].filter(isSeat).map((o) => String(o["seat"])));
  const pools = wildcardsForLine(line);
  const parsed = parseInlineTarget(rawText, existing, pools);

  if (parsed.mode === "existing") {
    return { ok: true, seat: parsed.seat, body: parsed.body, isNew: false, pool: null };
  }
  if (parsed.mode === "spawn_named") {
    if (parsed.full) {
      return {
        ok: false,
        error: `通配池 ${parsed.pool.prefix}* 已达上限 (${parsed.pool.maxNames})，请先回收闲置席位或切换其它前缀。`,
      };
    }
    return { ok: true, seat: parsed.seat, body: parsed.body, isNew: true, pool: parsed.pool };
  }
  if (parsed.mode === "unknown_target") {
    const prefixes = pools
      .filter((p) => p.hold !== "refused")
      .map((p) => `${p.prefix}*`)
      .join(" / ");
    return {
      ok: false,
      error:
        prefixes !== ""
          ? `未找到席位 @${parsed.seat}；如需直接新建，请使用通配前缀 ${prefixes} 或留空 @ 由系统自动创建。`
          : `未找到席位 @${parsed.seat}，且当前 Line 未配置 0031 通配前缀。`,
    };
  }

  // Unspecified Agent in prompt text: default to creating a brand-new Agent when in AUTO_NEW_TARGET!
  if (selectedTarget === AUTO_NEW_TARGET || selectedTarget === "") {
    const preview = previewAutoSpawn(line, objects, preferredPrefix);
    if (preview !== null) {
      return {
        ok: true,
        seat: preview.seatName,
        body: parsed.body,
        isNew: true,
        pool: preview.pool,
      };
    }
    return {
      ok: false,
      error:
        "当前 Line 未配置可用的 0031 通配席位，无法自动创建新 Agent；请点选已有席位或在配置中开启通配前缀。",
    };
  }

  return { ok: true, seat: selectedTarget, body: parsed.body, isNew: false, pool: null };
}

/**
 * Opens the Global Floating Command Palette above ANY view, targeting ANY line & seat!
 * When `opts.target` is omitted, defaults to `AUTO_NEW_TARGET` (automatically creating a fresh Agent)!
 * @param {{
 *   line?: string,
 *   target?: string,
 *   waitFor?: string[],
 *   openWaitPicker?: boolean,
 *   placeholderHint?: string,
 *   triggerEl?: Element | null,
 *   rescue?: boolean,
 *   rescueSquadId?: string | null,
 * }} [opts]
 */
function openPalette(opts = {}) {
  lastFocusBeforePalette = captureFocusTarget();
  closeEntryPopover();
  hideTooltips();
  if (page.triageOpen) {
    page.triageOpen = false;
    el("triage-dock").removeAttribute("data-sig");
  }
  page.paletteOpen = true;
  page.palRescue = opts.rescue === true;
  page.palRescueSquadId = opts.rescue === true ? (opts.rescueSquadId ?? null) : null;
  page.palRescuePeers =
    opts.rescue === true && opts.target !== undefined && opts.target !== "" ? [opts.target] : [];
  lastPaletteTrigger = opts.triggerEl ?? document.getElementById("quick-dispatch-btn");
  if (opts.line !== undefined && opts.line !== "") {
    page.palLine = opts.line;
  } else {
    page.palLine = page.line ?? page.lineOrder[0] ?? "default";
  }
  syncPaletteLineSelect();

  if (page.palRescue) {
    // Executor is always a freshly spawned temporary session (`tmp-*`); referenced peers live in `palRescuePeers`.
    page.nowTarget = "";
  } else if (opts.target !== undefined && opts.target !== "") {
    page.nowTarget = opts.target;
  } else {
    const ctx = paletteLineCtx();
    const auto = previewAutoSpawn(ctx.line, ctx.objects, page.nowTargetPoolPrefix);
    const seats = [...ctx.objects.values()]
      .filter(isSeat)
      .map((o) => String(o["seat"]))
      .sort((a, b) => a.localeCompare(b));
    page.nowTarget =
      auto !== null
        ? AUTO_NEW_TARGET
        : ctx.hub !== null && seats.includes(ctx.hub)
          ? ctx.hub
          : (seats[0] ?? "");
  }

  if (opts.waitFor !== undefined) {
    page.waitForIds = new Set(opts.waitFor);
  }
  page.waitPickerOpen = opts.openWaitPicker ?? false;

  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  ta.placeholder =
    opts.placeholderHint ??
    (page.palRescue
      ? "直接输入任务将新开临时分身；输入 @ 可借用任意席位（含跨组/未分组）上下文…（⌘↵ 派出）"
      : "直接输入任务将自动新建 Agent；输入 @ 指定已有席位或 # 线程，/ 切模式或开临时协同…");

  showOverlaySurface(el("cmd-palette"), el("palette-backdrop"), "palette");
  requestAnimationFrame(() =>
    morphSurfaceWithTrigger(lastPaletteTrigger, el("cmd-palette"), false),
  );
  setNowNote("");

  if (page.palLine !== page.line && !page.allLines.has(page.palLine)) {
    void fetchLineSnapshot(page.palLine).then(() => {
      if (page.paletteOpen) {
        renderNowCommandSurface();
        renderWaitPicker();
      }
    });
  }

  renderNowCommandSurface();
  renderWaitPicker();
  ta.focus();
}

function closePalette(skipMorph = false) {
  page.paletteOpen = false;
  page.palRescue = false;
  page.palRescueSquadId = null;
  page.palRescuePeers = [];
  page.waitPickerOpen = false;
  closePopover();
  if (skipMorph !== true) morphSurfaceWithTrigger(lastPaletteTrigger, el("cmd-palette"), true);
  hideOverlaySurface(el("cmd-palette"), el("palette-backdrop"), "palette");
  const prev = lastFocusBeforePalette;
  lastFocusBeforePalette = null;
  if (skipMorph !== true) restoreFocusTarget(prev);
}

/** Resolves referenced peers + associated squad context(s) for Temporary Collaboration mode inside `#cmd-palette`.
 * Executor is ALWAYS a freshly spawned temporary session (`tmp-*`), never conflated with `@` referenced peers. */
function resolvePaletteRescueContext(ctx, rawText) {
  const parsed = parseRescuePeerMentions(rawText, ctx.objects);
  /** @type {string[]} */
  const focalPeers = [];
  /** @type {Set<string>} */
  const seenPeers = new Set();
  for (const p of [...page.palRescuePeers, ...parsed.peers]) {
    if (seenPeers.has(p)) continue;
    const obj = ctx.objects.get(p);
    if (obj === undefined || !isSeat(obj) || isSeatArchivedEffective(ctx.line ?? "", p, obj)) {
      continue;
    }
    seenPeers.add(p);
    focalPeers.push(p);
  }

  const projMeta = projectMetaFor(ctx.line);
  /** @type {typeof projMeta.squads} */
  const squads = [];
  /** @type {Set<string>} */
  const seenSq = new Set();
  const pushSq = (/** @type {string | null | undefined} */ id) => {
    if (!id || seenSq.has(id)) return;
    const found = projMeta.squads.find((s) => s.id === id);
    if (found !== undefined) {
      seenSq.add(found.id);
      squads.push(found);
    }
  };
  pushSq(page.palRescueSquadId);
  for (const p of focalPeers) {
    pushSq(effectiveSeatSquadId(ctx.line, p, ctx.objects.get(p)));
  }

  const primarySq = squads[0] ?? null;
  const pools = wildcardsForLine(ctx.line);
  const preferredPool =
    pools.find((p) => p.prefix === "tmp-" || p.prefix === "tmp") ?? pools[0] ?? null;
  return {
    focalPeers,
    focalPeer: focalPeers[0] ?? null,
    body: parsed.cleanBody,
    squadId: primarySq?.id ?? null,
    squad: primarySq,
    squads,
    preferredPool,
  };
}

function renderNowCommandSurface() {
  const ctx = paletteLineCtx();
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  const palEl = el("cmd-palette");
  const rescueBtn = document.getElementById("now-rescue-btn");
  const rescueCtxBtn = document.getElementById("now-rescue-ctx-btn");
  const modeBtn = /** @type {HTMLButtonElement} */ (el("now-mode-chip"));
  const waitBtn = el("now-wait-btn");
  const sendBtn = /** @type {HTMLButtonElement} */ (el("now-send"));

  palEl.classList.toggle("is-rescue-mode", page.palRescue);
  if (rescueBtn !== null) {
    rescueBtn.classList.toggle("is-active", page.palRescue);
    const lbl = rescueBtn.querySelector("span");
    if (lbl !== null) lbl.textContent = page.palRescue ? "临时分身中" : "临时分身";
  }

  if (page.palRescue) {
    const rCtx = resolvePaletteRescueContext(ctx, ta.value);
    const peerLabels = rCtx.focalPeers.map((s) => {
      const o = ctx.objects.get(s);
      return seatTitle(o, s) ?? `@${s}`;
    });
    const firstPeerObj = rCtx.focalPeer !== null ? ctx.objects.get(rCtx.focalPeer) : undefined;
    const firstPeerHost = typeof firstPeerObj?.["host"] === "string" ? firstPeerObj["host"] : null;
    const targetBtn = el("now-target-btn");
    targetBtn.classList.toggle("is-auto-spawn", false);
    const refLabel =
      peerLabels.length === 0
        ? "+ @借用上下文（可选）"
        : peerLabels.length === 1
          ? `借上下文: ${peerLabels[0]}`
          : `借上下文: ${peerLabels[0]} +${peerLabels.length - 1}`;
    targetBtn.replaceChildren(
      iconEl(document, rCtx.focalPeer !== null ? hostIconName(firstPeerHost) : "at", { size: 12 }),
      t("span", refLabel),
    );

    modeBtn.hidden = true;
    waitBtn.hidden = true;
    if (rescueCtxBtn !== null) {
      rescueCtxBtn.hidden = false;
      const scopeTxt =
        rCtx.squads.length > 1
          ? `新开临时分身 · 跨 ${rCtx.squads.length} 组`
          : rCtx.squad !== null
            ? `新开临时分身 · ${rCtx.squad.name}`
            : "新开空白临时分身";
      rescueCtxBtn.replaceChildren(rescueFlameEl(document, { size: 13 }), t("span", scopeTxt));
    }

    ta.placeholder =
      peerLabels.length > 0
        ? `给新开的临时分身下达任务（自动借用 ${peerLabels.join("、")} 的上下文 · 不打断原会话）… ⌘↵ 派出`
        : "直接输入任务将新开独立临时分身；输入 @ 可借用任意席位（含跨组/未分组）上下文…（⌘↵ 派出）";

    const guardRow = el("now-guard-row");
    guardRow.classList.remove("is-rescue-info");
    const risksEl = el("now-risks");
    risksEl.replaceChildren();
    risksEl.hidden = true;
    el("now-cc-wrap").hidden = true;
    const hintParts = [];
    if (rCtx.preferredPool !== null) {
      hintParts.push(`执行者：新开独立临时会话 (${rCtx.preferredPool.prefix}*)，用完可同步并封存`);
    } else {
      hintParts.push("当前 line 未配置临时会话池，无法新开临时分身（请退出后直接 @席位 派发）");
    }
    if (rCtx.focalPeers.length > 0) {
      hintParts.push(
        `自动注入 ${rCtx.focalPeers.length} 个席位上下文锚点（摘要 + transcript 指针）`,
      );
    }
    if (rCtx.squads.length > 1) {
      hintParts.push(`跨组叠加 ${rCtx.squads.map((s) => `「${s.name}」`).join(" + ")} 上下文`);
    } else if (rCtx.squad !== null) {
      const sqCtx = rCtx.squad.context;
      hintParts.push(
        sqCtx !== null && sqCtx !== undefined
          ? `叠加「${rCtx.squad.name}」MOC v${sqCtx.rev}（${sqCtx.pointers.length} 指针）`
          : `叠加「${rCtx.squad.name}」同组状态与 SYNC 约束`,
      );
    } else if (rCtx.focalPeers.length === 0) {
      hintParts.push("项目级空白临时会话（不限于小团队）");
    }
    el("now-guard").textContent = visible(hintParts.join(" · "));
    guardRow.classList.add("is-rescue-info");
    guardRow.hidden = false;

    sendBtn.classList.add("is-rescue");
    sendBtn.replaceChildren(
      rescueFlameEl(document, { size: 14 }),
      t("span", "派出"),
      t("kbd", "⌘↵"),
    );
    sendBtn.disabled = rCtx.preferredPool === null && rCtx.focalPeer === null;
    renderNowTray();
    return;
  }

  modeBtn.hidden = false;
  waitBtn.hidden = false;
  if (rescueCtxBtn !== null) rescueCtxBtn.hidden = true;
  if (sendBtn.classList.contains("is-rescue")) {
    sendBtn.classList.remove("is-rescue");
    sendBtn.replaceChildren(iconEl(document, "send", { size: 13 }), t("kbd", "⌘↵"));
    ta.placeholder =
      "直接输入任务将自动新建 Agent；输入 @ 指定已有席位或 # 线程，/ 切模式或开临时协同…";
  }

  const existingSet = new Set(
    [...ctx.objects.values()].filter(isSeat).map((o) => String(o["seat"])),
  );
  const pools = wildcardsForLine(ctx.line);
  const inline = parseInlineTarget(ta.value, existingSet, pools);
  const autoPreview = previewAutoSpawn(ctx.line, ctx.objects, page.nowTargetPoolPrefix);
  const hub = ctx.hub;

  let effectiveSeat = page.nowTarget;
  let isAutoNew = false;
  /** @type {import("./threads.js").WildcardPool | null} */
  let spawnPool = null;
  if (inline.mode === "existing") {
    effectiveSeat = inline.seat;
  } else if (inline.mode === "spawn_named") {
    effectiveSeat = inline.seat;
    isAutoNew = true;
    spawnPool = inline.pool;
  } else if (page.nowTarget === AUTO_NEW_TARGET || page.nowTarget === "") {
    if (autoPreview !== null) {
      effectiveSeat = autoPreview.seatName;
      isAutoNew = true;
      spawnPool = autoPreview.pool;
    } else {
      effectiveSeat = "";
    }
  }

  const o = !isAutoNew && effectiveSeat !== "" ? ctx.objects.get(effectiveSeat) : undefined;
  const host = isAutoNew
    ? (spawnPool?.kind ?? "claude-code")
    : typeof o?.["host"] === "string"
      ? o["host"]
      : null;

  const targetBtn = el("now-target-btn");
  targetBtn.classList.toggle("is-auto-spawn", isAutoNew);
  targetBtn.replaceChildren(
    iconEl(document, isAutoNew ? "plus" : effectiveSeat === hub ? "hub" : hostIconName(host), {
      size: 12,
    }),
    t(
      "span",
      isAutoNew
        ? `新建 @${effectiveSeat}`
        : effectiveSeat !== ""
          ? `@${effectiveSeat}`
          : "+ 新建 / 选择席位",
    ),
  );

  const caps = hostCapabilities(isAutoNew ? { host: spawnPool?.kind ?? "claude-code" } : o);
  if (!caps.canSteerNow && page.nowDeliverMode === "now") page.nowDeliverMode = "turn";
  modeBtn.textContent = page.nowDeliverMode;
  modeBtn.disabled = !caps.canSteerNow;
  modeBtn.title = caps.canSteerNow
    ? "切换送达级别 (turn / now)"
    : `${caps.host} 宿主仅支持 turn（不支持 now 插队，见 0038）`;
  modeBtn.className = `chip-btn mode-btn${page.nowDeliverMode === "now" ? " is-now" : ""}`;

  const wCount = page.waitForIds.size;
  el("now-wait-label").textContent = wCount > 0 ? `等${wCount}项` : "直接";
  waitBtn.className = `chip-btn wait-btn${wCount > 0 ? " is-wait" : ""}`;

  const guard =
    !isAutoNew && effectiveSeat !== ""
      ? dispatchGuard(o, effectiveSeat, hub, page.localDevice)
      : {
          blocked: false,
          level: "none",
          reason:
            isAutoNew && spawnPool !== null
              ? `未指定席位 · 将按 0031 通配 (${spawnPool.prefix}*) 自动创建 @${effectiveSeat}（${spawnPool.kind}${spawnPool.remote && spawnPool.deviceName ? ` · ${spawnPool.deviceName}` : " · 本地"}）`
              : "",
          bypassingHub: false,
          remote: Boolean(spawnPool?.remote),
          device: spawnPool?.deviceName ?? page.localDevice,
          skipPerm: false,
          canDirectQuestion: false,
        };

  /** @type {{ text: string, tone: "warn" | "bad" }[]} */
  const risks = [];
  if (ctx.line !== page.line) risks.push({ text: `跨 Line · ${ctx.line}`, tone: "warn" });
  if (guard.remote) risks.push({ text: `跨机 · ${guard.device}`, tone: "warn" });
  if (page.nowDeliverMode === "now") risks.push({ text: "now 打断", tone: "bad" });
  if (guard.skipPerm) risks.push({ text: "跳过确认", tone: "bad" });

  const guardRow = el("now-guard-row");
  guardRow.classList.remove("is-rescue-info");
  const risksEl = el("now-risks");
  risksEl.replaceChildren();
  for (const r of risks) {
    risksEl.append(t("span", r.text, { className: `risk-tag${r.tone === "bad" ? " bad" : ""}` }));
  }
  risksEl.hidden = risks.length === 0;

  const showCc = guard.bypassingHub && !guard.canDirectQuestion && !guard.blocked;
  el("now-guard").textContent = guard.reason !== "" ? visible(guard.reason) : "";
  el("now-cc-wrap").hidden = !showCc;
  guardRow.hidden = guard.reason === "" && !showCc && risks.length === 0;

  sendBtn.disabled = effectiveSeat === "" || guard.blocked;

  renderNowTray();
}

function renderWaitPicker() {
  const box = el("now-wait-picker");
  box.hidden = !page.waitPickerOpen;
  if (!page.waitPickerOpen) return;

  const ctx = paletteLineCtx();
  const candidates = [...ctx.threads.values()]
    .sort(threadOrder)
    .filter((th) => th.status !== "done");
  box.replaceChildren();
  const lbl = document.createElement("span");
  lbl.className = "wp-label";
  lbl.append(iconEl(document, "hourglass", { size: 12 }), t("span", "前置依赖 (完成再投递):"));
  box.append(lbl);

  if (candidates.length === 0) {
    box.append(t("span", `${ctx.line} 当前无未完成前置任务`, { className: "hint" }));
    return;
  }

  for (const th of candidates.slice(0, 8)) {
    const picked = page.waitForIds.has(th.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `wp-opt${picked ? " is-picked" : ""}`;
    const shortSeat = th.assignees[0] ?? th.opener;
    btn.append(
      iconEl(document, picked ? "check" : "threads", { size: 10 }),
      t("span", `@${shortSeat} · ${th.title.slice(0, 18)}`),
    );
    btn.addEventListener("click", () => {
      if (page.waitForIds.has(th.id)) page.waitForIds.delete(th.id);
      else page.waitForIds.add(th.id);
      renderNowCommandSurface();
      renderWaitPicker();
    });
    box.append(btn);
  }
  if (page.waitForIds.size > 0) {
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "btn-subtle sm";
    clear.textContent = "清空";
    clear.addEventListener("click", () => {
      page.waitForIds.clear();
      renderNowCommandSurface();
      renderWaitPicker();
    });
    box.append(clear);
  }
}

function renderNowTray() {
  const tray = el("now-tray");
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  const links = parseLinks(ta.value, page.linkRules).filter((l) => !page.dismissedLinks.has(l.url));
  const ctx = paletteLineCtx();
  const targetObj = page.nowTarget !== "" ? ctx.objects.get(page.nowTarget) : undefined;
  const isRemoteTarget = typeof targetObj?.["device_name"] === "string";

  if (page.attachments.length === 0 && page.attachedRefs.length === 0 && links.length === 0) {
    tray.hidden = true;
    tray.replaceChildren();
    return;
  }
  tray.hidden = false;
  tray.replaceChildren();

  for (const ref of page.attachedRefs) {
    const chip = document.createElement("span");
    chip.className = "tray-chip is-ref";
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "tray-rm";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      page.attachedRefs = page.attachedRefs.filter((r) => r.id !== ref.id);
      renderNowTray();
    });
    chip.append(
      iconEl(document, "threads", { size: 11 }),
      t("span", ref.title, { className: "tray-name" }),
      rm,
    );
    tray.append(chip);
  }

  for (const att of page.attachments) {
    const chip = document.createElement("span");
    chip.className = "tray-chip";
    if (att.isImage) {
      const cv = document.createElement("canvas");
      cv.className = "tray-thumb";
      cv.width = 44;
      cv.height = 44;
      void drawImageThumb(att.file, cv);
      chip.append(cv);
    } else {
      chip.append(iconEl(document, "paperclip", { size: 11 }));
    }
    chip.append(
      t("span", att.name, { className: "tray-name" }),
      t("span", fmtSize(att.size), { className: "tray-meta" }),
    );
    if (isRemoteTarget) {
      chip.append(t("span", "远端不可直读", { className: "tray-warn" }));
    } else if (att.uploading) {
      chip.append(t("span", "上传中…", { className: "tray-uploading" }));
    } else if (att.savedPath !== null) {
      chip.append(t("span", "已保存", { className: "tray-saved" }));
    } else if (att.isImage) {
      chip.append(t("span", "仅元信息", { className: "tray-warn" }));
    }
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "tray-rm";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      page.attachments = page.attachments.filter((a) => a.id !== att.id);
      renderNowTray();
    });
    chip.append(rm);
    tray.append(chip);
  }

  for (const lk of links) {
    const chip = document.createElement("span");
    chip.className = "tray-chip is-link";
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "tray-rm";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      page.dismissedLinks.add(lk.url);
      renderNowTray();
    });
    chip.append(
      iconEl(document, "link", { size: 11 }),
      t("span", `${lk.provider} · ${lk.label}`, { className: "tray-name" }),
      rm,
    );
    tray.append(chip);
  }
}

/**
 * Extracts pasted files/images from both `clipboardData.items` and `clipboardData.files`.
 * On macOS browsers and WKWebView, copied screenshots frequently arrive only via `items`.
 * @param {ClipboardEvent} e
 * @returns {File[]}
 */
function extractClipboardFiles(e) {
  const dt = e.clipboardData;
  if (dt === null || dt === undefined) return [];
  /** @type {File[]} */
  const out = [];
  /** @type {Set<string>} */
  const seen = new Set();
  const pushFile = (/** @type {File | null} */ f) => {
    if (f === null) return;
    const key = `${f.name}|${f.size}|${f.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(f);
  };
  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === "file") {
        pushFile(item.getAsFile());
      }
    }
  }
  if (dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      pushFile(f);
    }
  }
  return out;
}

/** @param {File} file @param {boolean} isImage */
function normalizeAttachmentName(file, isImage) {
  const raw = (file.name || "").trim();
  if (raw !== "" && raw.toLowerCase() !== "image.png" && raw.toLowerCase() !== "blob") {
    return raw;
  }
  const d = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const mime = (file.type || "").toLowerCase();
  const ext =
    mime === "image/jpeg" || mime === "image/jpg"
      ? ".jpg"
      : mime === "image/webp"
        ? ".webp"
        : mime === "image/gif"
          ? ".gif"
          : mime === "image/svg+xml"
            ? ".svg"
            : isImage
              ? ".png"
              : ".bin";
  return `${isImage ? "paste" : "attachment"}-${stamp}${ext}`;
}

/**
 * Persists a binary/image/file attachment to the same-origin local bridge (`POST /api/attachments`)
 * so agents receive a real readable local file path instead of a text-only placeholder.
 * Gracefully returns `null` in demo mode or against daemons that do not expose `/api/attachments`.
 * @param {File} file
 * @param {string} [displayName]
 * @returns {Promise<{ path: string, url: string | null, name: string, mime: string, size: number } | null>}
 */
async function uploadLocalAttachment(file, displayName) {
  if (page.demo) return null;
  const name = displayName || file.name || "attachment";
  try {
    const res = await fetch("/api/attachments", {
      method: "POST",
      credentials: "omit",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "X-Filename": encodeURIComponent(name),
      },
      body: file,
    });
    if (!res.ok) return null;
    const data =
      /** @type {{ ok?: unknown, path?: unknown, url?: unknown, name?: unknown, mime?: unknown, size?: unknown }} */ (
        await res.json()
      );
    if (data?.ok === true && typeof data.path === "string" && data.path !== "") {
      return {
        path: data.path,
        url: typeof data.url === "string" ? data.url : null,
        name: typeof data.name === "string" && data.name !== "" ? data.name : name,
        mime: typeof data.mime === "string" ? data.mime : file.type || "application/octet-stream",
        size: typeof data.size === "number" ? data.size : file.size,
      };
    }
  } catch {
    // Non-bridge daemon or offline fallback
  }
  return null;
}

/**
 * Creates an AttachmentItem, reads inline text for small text files, and persists to local disk
 * via `POST /api/attachments` in the background.
 * @param {File} file
 * @param {string} idPrefix
 * @param {() => void} onUpdated
 * @returns {Promise<AttachmentItem>}
 */
async function createAttachmentItem(file, idPrefix, onUpdated) {
  const isImage =
    file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|heic)$/i.test(file.name || "");
  const name = normalizeAttachmentName(file, isImage);
  /** @type {string | null} */
  let textContent = null;
  if (
    !isImage &&
    file.size <= MAX_INLINE_BYTES &&
    (file.type.startsWith("text/") ||
      /\.(md|txt|json|ts|js|py|yaml|yml|toml|log|csv|css|html|sh)$/i.test(name))
  ) {
    try {
      textContent = await file.text();
    } catch {
      textContent = null;
    }
  }
  /** @type {AttachmentItem} */
  const item = {
    id: `${idPrefix}-${attSeq++}`,
    file,
    name,
    size: file.size,
    mime: file.type || (isImage ? "image/png" : "application/octet-stream"),
    isImage,
    textContent,
    inlineText: textContent !== null,
    savedPath: null,
    savedUrl: null,
    uploading: !page.demo,
    uploadPromise: null,
  };
  if (!page.demo) {
    item.uploadPromise = uploadLocalAttachment(file, name)
      .then((uploaded) => {
        item.uploading = false;
        if (uploaded !== null) {
          item.savedPath = uploaded.path;
          item.savedUrl = uploaded.url;
        }
        onUpdated();
        return item.savedPath;
      })
      .catch(() => {
        item.uploading = false;
        onUpdated();
        return null;
      });
  }
  return item;
}

/** @param {FileList | File[]} files */
async function addFiles(files) {
  for (const file of Array.from(files)) {
    const item = await createAttachmentItem(file, "att", () => renderNowTray());
    page.attachments.push(item);
  }
  renderNowTray();
}

function renderReceiptBar() {
  const bar = el("now-receipt");
  if (page.receipt === null) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  const rec = page.receipt;
  bar.hidden = false;
  const linePrefix = rec.line !== page.line ? `${rec.line} / ` : "";
  const left = document.createElement("span");
  left.className = "receipt-left";
  left.append(
    iconEl(document, rec.waitCount > 0 ? "hourglass" : rec.spawned ? "plus" : "check", {
      size: 13,
    }),
    t(
      "span",
      rec.waitCount > 0
        ? `已挂起条件派发 → ${linePrefix}@${rec.target}（等待 ${rec.waitCount} 项前置）`
        : rec.spawned
          ? `已自动新建并派发 → ${linePrefix}@${rec.target} (${rec.mode})`
          : `已直派 → ${linePrefix}@${rec.target} (${rec.mode}${rec.cc ? ` · CC @${rec.cc}` : ""})`,
    ),
  );
  const acts = document.createElement("span");
  acts.className = "dec-actions";
  const focusBtn = document.createElement("button");
  focusBtn.type = "button";
  focusBtn.className = "btn-subtle sm";
  focusBtn.textContent = rec.line !== page.line ? `切到 ${rec.line}` : "聚焦画布";
  focusBtn.addEventListener("click", () => {
    const targetLine = rec.line;
    const tid = rec.id;
    page.receipt = null;
    showView("now");
    setConstellationMode(false);
    if (targetLine !== page.line) selectLine(targetLine, { highlightThread: tid });
    else {
      page.highlightedThread = tid;
      draw();
    }
  });
  const xBtn = document.createElement("button");
  xBtn.type = "button";
  xBtn.className = "ic-btn sm";
  xBtn.append(iconEl(document, "close", { size: 12 }));
  xBtn.addEventListener("click", () => {
    page.receipt = null;
    renderReceiptBar();
  });
  acts.append(focusBtn, xBtn);
  bar.replaceChildren(left, acts);
}

// --- Floating `@` and `/` Popover (Cross-Line aware!) ------------------------------------------

/** @param {"at" | "slash"} kind @param {string} query */
function openPopover(kind, query) {
  const q = query.toLowerCase();
  const ctx = paletteLineCtx();
  /** @type {PopoverItem[]} */
  const items = [];
  if (kind === "at") {
    if (!page.palRescue) {
      const pools = wildcardsForLine(ctx.line);
      const existingNames = [...ctx.objects.values()].filter(isSeat).map((o) => String(o["seat"]));
      for (const pool of pools) {
        if (pool.hold === "refused") continue;
        const nextName = nextWildcardSeatName(pool, existingNames);
        if (nextName === null) continue;
        if (
          q &&
          !nextName.toLowerCase().includes(q) &&
          !pool.kind.toLowerCase().includes(q) &&
          !"auto".includes(q) &&
          !"新建".includes(q)
        ) {
          continue;
        }
        items.push({
          kind: "auto",
          id: AUTO_NEW_TARGET,
          prefix: pool.prefix,
          label: `+ 自动新建 @${nextName}`,
          sub: `${pool.kind} · ${pool.remote && pool.deviceName ? pool.deviceName : "本地"} · ${pool.names.length}/${pool.maxNames}`,
        });
      }
      if (!q || "新建".includes(q) || "new".includes(q) || "add".includes(q)) {
        items.push({
          kind: "spawn-custom",
          id: "__spawn_custom__",
          label: "+ 自定义新建…",
          sub: "自选宿主与命名",
        });
      }
    }
    const rescueSqId = page.palRescue ? page.palRescueSquadId : null;
    const projSquads = projectMetaFor(ctx.line).squads;
    const selectedRescuePeers = new Set(page.palRescue ? page.palRescuePeers : []);
    if (
      page.palRescue &&
      selectedRescuePeers.size > 0 &&
      (!q || "清空".includes(q) || "clear".includes(q))
    ) {
      items.push({
        kind: "cmd",
        id: "clear-rescue-peers",
        label: "清空借用上下文",
        sub: "转为项目级空白临时分身",
      });
    }
    const seats = [...ctx.objects.values()]
      .filter((o) => isSeat(o) && !isSeatArchivedEffective(ctx.line ?? "", String(o["seat"]), o))
      .sort((a, b) => {
        const na = String(a["seat"]);
        const nb = String(b["seat"]);
        if (page.palRescue) {
          const selA = selectedRescuePeers.has(na) ? 1 : 0;
          const selB = selectedRescuePeers.has(nb) ? 1 : 0;
          if (selA !== selB) return selB - selA;
        }
        if (rescueSqId !== null) {
          const inA = effectiveSeatSquadId(ctx.line, na, a) === rescueSqId ? 1 : 0;
          const inB = effectiveSeatSquadId(ctx.line, nb, b) === rescueSqId ? 1 : 0;
          if (inA !== inB) return inB - inA;
        }
        if (na === ctx.hub) return page.palRescue ? 1 : -1;
        if (nb === ctx.hub) return page.palRescue ? -1 : 1;
        return na.localeCompare(nb);
      });
    for (const s of seats) {
      const name = String(s["seat"]);
      const title = seatTitle(s, name);
      if (q && !name.toLowerCase().includes(q) && !(title ?? "").toLowerCase().includes(q)) {
        continue;
      }
      const st = SEAT_STATE_TEXT[stateClass(s["state"])] ?? String(s["state"]);
      const dev = typeof s["device_name"] === "string" ? s["device_name"] : page.localDevice;
      const seatSqId = effectiveSeatSquadId(ctx.line, name, s);
      const seatSqName = seatSqId
        ? (projSquads.find((sq) => sq.id === seatSqId)?.name ?? null)
        : null;
      const sqTag = page.palRescue
        ? rescueSqId !== null && seatSqId === rescueSqId
          ? " · 同组"
          : seatSqName !== null
            ? ` · ${seatSqName}`
            : " · 未分组"
        : "";
      const hubTag = name === ctx.hub ? " · 中枢" : "";
      const pickedMark = selectedRescuePeers.has(name) ? "✓ " : "";
      items.push({
        kind: "seat",
        id: name,
        label: `${pickedMark}${title ?? `@${name}`}`,
        sub: page.palRescue
          ? `${selectedRescuePeers.has(name) ? "已借用（点击取消）" : "借用此席位上下文"} · ${st}${sqTag}${hubTag}`
          : title
            ? `@${name} · ${st}${sqTag}${hubTag}`
            : `${st}${sqTag}${hubTag} · ${dev}`,
      });
    }
    for (const th of [...ctx.threads.values()].sort(threadOrder).slice(0, 6)) {
      if (q && !th.title.toLowerCase().includes(q)) continue;
      items.push({ kind: "ref", id: th.id, label: `#${th.title.slice(0, 18)}`, sub: "引用线程" });
    }
  } else {
    const cmds = [
      {
        id: "temp",
        label: "/temp",
        sub: page.palRescue ? "退出临时协同，切回普通派发" : "开启临时协同（自动带组上下文）",
        aliases: ["rescue", "临时", "救火", "协同"],
      },
      { id: "new", label: "/new", sub: "打开新建 Agent 面板", aliases: [] },
      { id: "turn", label: "/turn", sub: "本轮结束后送达（默认）", aliases: [] },
      { id: "now", label: "/now", sub: "高优先级立即插入", aliases: [] },
      { id: "wait", label: "/wait", sub: "添加前置条件依赖", aliases: [] },
      { id: "attach", label: "/attach", sub: "选择文件或图片", aliases: [] },
    ];
    for (const c of cmds) {
      if (q && !c.id.includes(q) && !c.aliases.some((a) => a.includes(q))) continue;
      items.push({ kind: "cmd", id: c.id, label: c.label, sub: c.sub });
    }
  }
  page.popover = { kind, query, items, idx: 0 };
  renderPopover();
}

function closePopover() {
  page.popover = { kind: null, query: "", items: [], idx: 0 };
  el("now-popover").hidden = true;
}

function renderPopover() {
  const box = el("now-popover");
  if (page.popover.kind === null || page.popover.items.length === 0) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.replaceChildren();
  page.popover.items.forEach((item, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `pop-item${i === page.popover.idx ? " sel" : ""}`;
    b.append(
      t("span", item.label, { className: "pop-k" }),
      t("span", item.sub, { className: "pop-sub" }),
    );
    b.addEventListener("mouseenter", () => {
      if (page.popover.idx !== i) {
        page.popover.idx = i;
        for (const [j, node] of [...box.children].entries()) {
          node.classList.toggle("sel", j === i);
        }
      }
    });
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      applyPopoverItem(item);
    });
    box.append(b);
  });
}

/** @param {PopoverItem} item */
function applyPopoverItem(item) {
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  const pos = ta.selectionStart ?? ta.value.length;
  const before = ta.value.slice(0, pos);
  const after = ta.value.slice(pos);
  const cleaned =
    page.popover.kind === "at"
      ? before.replace(/(^|\s)@[^\s]*$/, "$1")
      : before.replace(/(^|\s)\/[^\s]*$/, "$1");
  ta.value = `${cleaned}${after}`;

  if (item.kind === "auto") {
    page.nowTarget = AUTO_NEW_TARGET;
    page.nowTargetPoolPrefix = item.prefix ?? "";
    page.snapshots.now = null;
    renderNowCommandSurface();
  } else if (item.kind === "spawn-custom") {
    const ctx = paletteLineCtx();
    closePopover();
    closePalette(true);
    openSpawnAgentSheet({ line: ctx.line ?? page.line ?? undefined });
    return;
  } else if (item.kind === "seat") {
    const ctx = paletteLineCtx();
    if (page.palRescue) {
      const idx = page.palRescuePeers.indexOf(item.id);
      if (idx >= 0) {
        page.palRescuePeers.splice(idx, 1);
      } else {
        page.palRescuePeers.push(item.id);
      }
      renderNowCommandSurface();
    } else {
      page.nowTarget = item.id;
      page.snapshots.now = seatSnapshot(item.id, ctx.objects);
      renderNowCommandSurface();
    }
  } else if (item.kind === "ref") {
    if (!page.attachedRefs.some((r) => r.id === item.id)) {
      page.attachedRefs.push({ id: item.id, title: item.label.replace(/^#/, "") });
    }
    renderNowTray();
  } else if (item.kind === "cmd") {
    if (item.id === "clear-rescue-peers") {
      page.palRescuePeers = [];
      renderNowCommandSurface();
      closePopover();
      ta.focus();
      return;
    }
    if (item.id === "temp") {
      page.palRescue = !page.palRescue;
      if (page.palRescue) {
        if (
          page.nowTarget !== "" &&
          page.nowTarget !== AUTO_NEW_TARGET &&
          !page.palRescuePeers.includes(page.nowTarget)
        ) {
          page.palRescuePeers = [page.nowTarget];
        }
        page.nowTarget = "";
      } else {
        page.palRescueSquadId = null;
        page.palRescuePeers = [];
      }
      renderNowCommandSurface();
      closePopover();
      ta.focus();
      return;
    }
    if (item.id === "new") {
      const ctx = paletteLineCtx();
      closePopover();
      closePalette(true);
      openSpawnAgentSheet({ line: ctx.line ?? page.line ?? undefined });
      return;
    }
    if (item.id === "turn" || item.id === "now") {
      page.nowDeliverMode = item.id;
      renderNowCommandSurface();
    } else if (item.id === "wait") {
      page.waitPickerOpen = true;
      renderWaitPicker();
    } else if (item.id === "attach") {
      el("now-file-input").click();
    }
  }
  closePopover();
  ta.focus();
}

// --- Sending, Conditional Release & Cascade Cancel ---------------------------------------------

/**
 * Awaits pending attachment uploads and formats message body + compact metadata for `msg.publish`.
 * @param {string} rawText
 * @param {AttachmentItem[]} items
 * @returns {Promise<{ body: string, attachmentsMeta: { name: string, size: number, mime: string, is_image: boolean, path: string | null, url: string | null }[] }>}
 */
async function buildAttachmentsPayload(rawText, items) {
  for (const att of items) {
    if (att.uploadPromise !== null) {
      try {
        await att.uploadPromise;
      } catch {
        // Fallback to metadata-only description
      }
    }
  }
  const trimmed = rawText.trim();
  const parts = trimmed !== "" ? [trimmed] : items.length > 0 ? ["请查看附带的附件："] : [];
  /** @type {{ name: string, size: number, mime: string, is_image: boolean, path: string | null, url: string | null }[]} */
  const attachmentsMeta = [];
  for (const att of items) {
    attachmentsMeta.push({
      name: att.name,
      size: att.size,
      mime: att.mime,
      is_image: att.isImage,
      path: att.savedPath,
      url: att.savedUrl,
    });
    if (att.inlineText && att.textContent !== null) {
      const pathNote = att.savedPath !== null ? ` · 本地路径: ${att.savedPath}` : "";
      parts.push(`\n--- ${att.name} (${fmtSize(att.size)}${pathNote}) ---\n${att.textContent}`);
    } else if (att.savedPath !== null) {
      const kindLbl = att.isImage ? "附件图片" : "附件文件";
      parts.push(`[${kindLbl}: ${att.name} · ${fmtSize(att.size)}] 本地路径: ${att.savedPath}`);
    } else {
      parts.push(`[附件: ${att.name} · ${fmtSize(att.size)}]`);
    }
  }
  return { body: parts.join("\n"), attachmentsMeta };
}

async function sendTemporaryCollabFromPalette(ctx, ta) {
  const rCtx = resolvePaletteRescueContext(ctx, ta.value);
  const builtAtt = await buildAttachmentsPayload(rCtx.body, page.attachments);
  const rawTask = builtAtt.body;
  if (!rawTask) {
    triggerShake(el("cmd-palette"));
    ta.focus();
    return;
  }
  if (rCtx.preferredPool === null) {
    setNowNote(
      "当前 line 未配置临时会话池（tmp-*），无法新开临时分身；请退出临时模式后直接 @席位 派发。",
    );
    triggerShake(el("cmd-palette"));
    ta.focus();
    return;
  }

  const existingNames = [...ctx.objects.values()].filter(isSeat).map((o) => String(o["seat"]));
  const targetSeat =
    nextWildcardSeatName(rCtx.preferredPool, existingNames) ??
    `${rCtx.preferredPool.prefix}${Date.now().toString(36).slice(-4)}`;

  const projMeta = projectMetaFor(ctx.line);
  const primarySq = rCtx.squad ?? { id: "ad-hoc", name: projMeta.name, context: null };
  const promptSquads =
    rCtx.squads.length > 0
      ? rCtx.squads.map((s) => ({ id: s.id, name: s.name, context: s.context ?? null }))
      : [{ id: "ad-hoc", name: projMeta.name, context: null }];

  // Layer 1: Extract real context anchors (recent summary + read-only transcript/artifact/cwd pointers)
  const focalPeerContexts = rCtx.focalPeers.map((sName) => {
    const obj = ctx.objects.get(sName);
    const sqId = effectiveSeatSquadId(ctx.line, sName, obj);
    const sqName = sqId ? (projMeta.squads.find((s) => s.id === sqId)?.name ?? null) : null;
    return extractSeatContextAnchor(sName, obj, sqName);
  });

  // Layer 2: Collect active peers across all associated squads (deduplicated; focal peers excluded inside prompt builder)
  /** @type {{ seat: string, title?: string | null, state: string, summary?: string | null }[]} */
  const peers = [];
  /** @type {Set<string>} */
  const seenPeerNames = new Set();
  for (const sqItem of rCtx.squads) {
    for (const p of collectSquadActivePeers(ctx.line, sqItem.id)) {
      if (seenPeerNames.has(p.seat)) continue;
      seenPeerNames.add(p.seat);
      peers.push(p);
    }
  }

  const notifyPeers = [
    ...new Set([
      ...rCtx.focalPeers,
      ...peers.filter((p) => p.state === "working").map((p) => p.seat),
    ]),
  ];
  const firstPeerObj = rCtx.focalPeer !== null ? ctx.objects.get(rCtx.focalPeer) : undefined;
  const focalTitle = rCtx.focalPeer !== null ? seatTitle(firstPeerObj, rCtx.focalPeer) : null;

  const built = buildSquadPointerPrompt({
    squad: { id: primarySq.id, name: primarySq.name, context: primarySq.context ?? null },
    squads: promptSquads,
    lifecycle: "ephemeral",
    focalPeers: focalPeerContexts,
    activePeers: peers,
    userBody: rawTask,
  });

  const firstLine = rCtx.body.split("\n")[0]?.trim() ?? "";
  const autoTitle =
    firstLine.slice(0, 18) ||
    (focalTitle ? `协同 · ${focalTitle}` : rCtx.focalPeer ? `协同 @${rCtx.focalPeer}` : "临时分身");

  const refs = [...new Set(page.attachedRefs.map((r) => r.id))];
  /** @type {Record<string, unknown>} */
  const pubParams = {
    subject: `seat.${targetSeat}`,
    body: built.text,
    mode: "turn",
    ...(refs.length > 0 ? { refs } : {}),
    ...(builtAtt.attachmentsMeta.length > 0 ? { attachments: builtAtt.attachmentsMeta } : {}),
    ephemeral: {
      squad_id: rCtx.squadId,
      task_title: autoTitle,
      notify_peers: notifyPeers,
      context_peers: rCtx.focalPeers,
      injected_rev: built.injectedRev,
    },
  };

  setNowNote("");
  const sendBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("now-send"));
  page.sending.now = true;
  if (sendBtn !== null) sendBtn.disabled = true;
  /** @type {Awaited<ReturnType<typeof ask>>} */
  let r;
  try {
    r = await ask("msg.publish", pubParams, ctx.line);
  } finally {
    page.sending.now = false;
    if (sendBtn !== null) sendBtn.disabled = false;
  }
  if (!r.ok) {
    setNowNote(`派出失败：${r.error.message || r.error.code}`);
    triggerShake(el("cmd-palette"));
    return;
  }

  page.seatInjectedContextRev.set(`${ctx.line}:${targetSeat}`, built.injectedRev);
  if (rCtx.squadId !== null) {
    page.localSeatSquadOverrides.set(targetSeat, rCtx.squadId);
  }
  page.localEphemeralOverrides.set(targetSeat, {
    squadId: rCtx.squadId,
    taskTitle: autoTitle,
    notifyPeers,
    createdAt: new Date().toISOString(),
    injectedRev: built.injectedRev,
  });
  if (page.supportsWorkspaceOrg && !page.demo) {
    await mutateWorkspaceOrg("seat.ephemeral", {
      line: ctx.line,
      seat: targetSeat,
      ephemeral: true,
      squad_id: rCtx.squadId,
      task_title: autoTitle,
      notify_peers: notifyPeers,
      injected_rev: built.injectedRev,
    });
  }

  ta.value = "";
  page.attachments = [];
  page.attachedRefs = [];
  page.waitForIds.clear();
  renderNowTray();
  if (ctx.line === page.line && !page.entryMode && !page.constellationMode && sendBtn !== null) {
    dissolveButtonIntoCanvas(sendBtn, targetSeat, "gold");
  }
  closePalette();
  const subParts = [];
  if (focalPeerContexts.length > 0) {
    subParts.push(`已注入 ${focalPeerContexts.length} 个席位上下文锚点`);
  }
  if (rCtx.squads.length > 1) {
    subParts.push(`跨 ${rCtx.squads.length} 个小团队上下文`);
  } else if (primarySq.context !== null && primarySq.context !== undefined) {
    subParts.push(`「${primarySq.name}」MOC v${primarySq.context.rev}`);
  }
  subParts.push("完成后可一键同步并封存");
  showLiveNudge({
    tone: "done",
    priority: "已派出",
    seat: targetSeat,
    title: `临时分身「${autoTitle}」已启动`,
    sub: subParts.join(" · "),
    drainMs: 3200,
  });
  await fetchLineSnapshot(ctx.line);
  const curSnap = page.allLines.get(ctx.line);
  if (curSnap !== undefined && ctx.line === page.line) {
    page.status.objects = new Map(curSnap.objects);
    page.statusRev++;
  }
  draw();
}

async function sendFromNowComposer() {
  if (page.sending.now) return;
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  const ctx = paletteLineCtx();
  if (!ctx.line) return;
  if (page.palRescue) {
    await sendTemporaryCollabFromPalette(ctx, ta);
    return;
  }
  const resolved = resolveAutoOrNamedTarget(
    ta.value,
    page.nowTarget,
    ctx.line,
    ctx.objects,
    page.nowTargetPoolPrefix,
  );
  if (!resolved.ok) {
    setNowNote(resolved.error);
    triggerShake(el("cmd-palette"));
    return;
  }
  const target = resolved.seat;
  const builtAtt = await buildAttachmentsPayload(resolved.body, page.attachments);
  const body = builtAtt.body;
  if (!body || !target) {
    triggerShake(el("cmd-palette"));
    ta.focus();
    return;
  }

  const waitIds = [...page.waitForIds];
  if (waitIds.length > 0 && !page.demo) {
    setNowNote("当前真实守护进程尚未支持条件等待队列；请清空条件依赖后再直接投递。");
    return;
  }

  // Instance staleness check when replying to a blocked question
  const snap = page.snapshots.now;
  const cur = !resolved.isNew ? seatSnapshot(target, ctx.objects) : null;
  if (
    !resolved.isNew &&
    cur !== null &&
    snap !== null &&
    snap.seat === target &&
    snap.questionSince !== "" &&
    (snap.instanceKey !== cur.instanceKey || snap.questionSince !== cur.questionSince)
  ) {
    const key = `${ctx.line}|${target}|${cur.instanceKey}|${cur.questionSince}`;
    if (page.staleAck.now !== key) {
      page.staleAck.now = key;
      setNowNote(`@${target} 的提问或实例刚发生变化，请确认后再点一次发送。`);
      return;
    }
  }
  page.staleAck.now = "";

  const refs = [...new Set([...page.attachedRefs.map((r) => r.id), ...waitIds])];
  /** @type {Record<string, unknown>} */
  const params = {
    subject: `seat.${target}`,
    body,
    mode: page.nowDeliverMode,
    ...(refs.length > 0 ? { refs } : {}),
    ...(waitIds.length > 0 ? { wait_for: waitIds } : {}),
    ...(builtAtt.attachmentsMeta.length > 0 ? { attachments: builtAtt.attachmentsMeta } : {}),
  };

  setNowNote("");
  const sendBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("now-send"));
  page.sending.now = true;
  if (sendBtn !== null) sendBtn.disabled = true;
  /** @type {Awaited<ReturnType<typeof ask>>} */
  let r;
  try {
    r = await ask("msg.publish", params, ctx.line);
  } finally {
    page.sending.now = false;
    if (sendBtn !== null) sendBtn.disabled = false;
  }
  if (!r.ok) {
    setNowNote(
      r.error.code === "not_allowed"
        ? "本机守护进程尚未启用 person 发件通道（见 0034 决定记录）。"
        : `${r.error.code}: ${r.error.message ?? ""}`,
    );
    return;
  }
  if (resolved.isNew && resolved.pool !== null) {
    recordSpawnedNameInLocalStatus(ctx.line, resolved.pool.prefix, target);
  }

  // Optional anti-split-brain passive CC to target line's hub
  const hub = ctx.hub;
  const ccCheck = /** @type {HTMLInputElement} */ (el("now-cc"));
  let ccSeat = "";
  if (
    !resolved.isNew &&
    hub !== null &&
    target !== hub &&
    !el("now-cc-wrap").hidden &&
    ccCheck.checked
  ) {
    ccSeat = hub;
    void ask(
      "msg.publish",
      {
        subject: `seat.${hub}`,
        body: `[CC -> @${target}] ${body.slice(0, 160)}`,
        mode: "passive",
        refs: [String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "")].filter(Boolean),
      },
      ctx.line,
    );
  }

  morphButtonInPlace(
    sendBtn,
    [iconEl(document, "check", { size: 12 }), t("span", resolved.isNew ? "已新建派发" : "已派发")],
    {
      morphClass: "is-morphed-gold",
      revertMs: 650,
    },
  );
  if (ctx.line === page.line && !page.entryMode && !page.constellationMode) {
    dissolveButtonIntoCanvas(sendBtn, target, "blue");
  }

  const msgId = String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "");
  ta.value = "";
  page.attachments = [];
  page.attachedRefs = [];
  page.dismissedLinks.clear();
  page.waitForIds.clear();
  page.waitPickerOpen = false;
  closePalette(true);

  page.receipt = {
    id: msgId,
    line: ctx.line,
    target,
    mode: page.nowDeliverMode,
    cc: ccSeat,
    waitCount: waitIds.length,
    spawned: resolved.isNew,
  };
  clearTimeout(receiptTimer);
  receiptTimer = window.setTimeout(() => {
    page.receipt = null;
    renderReceiptBar();
  }, 9000);

  if (ctx.line === page.line && msgId) void fetchMessage(msgId, true);
  else if (ctx.line !== page.line) void fetchLineSnapshot(ctx.line).then(() => draw());
  if (resolved.isNew && page.entryMode && ctx.line === page.line) {
    setEntryMode(false, { stayTerritory: true, pulseFrom: "__person__", pulseTo: target });
  } else {
    draw();
    if (ctx.line === page.line && !page.entryMode && !page.constellationMode) {
      window.setTimeout(() => {
        launchSignalPulse(fxLayerEl(), lastLayout, "__person__", target, "blue");
      }, 160);
    }
  }
}

/**
 * Inline decision reply directly from the Multi-Decision Triage Deck.
 * @param {import("./threads.js").AttentionItem} item
 * @param {string} body
 * @param {HTMLButtonElement | null} [triggerBtn]
 */
async function sendInlineDecisionReply(item, body, triggerBtn = null) {
  if (page.line === null) return false;
  const seatName = item.seat ?? item.title.split(" · ")[0] ?? "";
  if (!seatName) return false;
  const th = item.threadId !== undefined ? page.threads.get(item.threadId) : undefined;
  const lastMsg = th?.messages[th.messages.length - 1];
  const r = await ask(
    "msg.publish",
    {
      subject: `seat.${seatName}`,
      body,
      mode: "turn",
      ...(lastMsg !== undefined ? { reply_to: lastMsg.id } : {}),
      ...(item.threadId !== undefined ? { refs: [item.threadId] } : {}),
    },
    page.line,
  );
  if (!r.ok) {
    return false;
  }
  if (triggerBtn !== null) {
    morphButtonInPlace(triggerBtn, [iconEl(document, "check", { size: 11 }), t("span", "已回复")], {
      morphClass: "is-morphed-gold",
      revertMs: 700,
    });
    if (!page.constellationMode && !page.entryMode) {
      dissolveButtonIntoCanvas(triggerBtn, seatName, "gold");
    }
  }
  const msgId = String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "");
  el("triage-dock").removeAttribute("data-sig");
  if (msgId) void fetchMessage(msgId, true);
  draw();
  if (!page.constellationMode && !page.entryMode) {
    window.setTimeout(() => {
      launchSignalPulse(fxLayerEl(), lastLayout, "__person__", seatName, "gold");
    }, 100);
  }
  return true;
}

/** @param {string} seat */
async function clearSeat(seat) {
  if (page.line === null) return;
  const r = await ask("seat.clear", { seat }, page.line);
  if (!r.ok) return;
  el("triage-dock").removeAttribute("data-sig");
  draw();
}

/** Immediately releases a held conditional dispatch (`wait_for` gate). @param {string} condId @param {Element | null} [triggerEl] */
async function releaseConditional(condId, triggerEl = null) {
  if (page.line === null || !page.demo) return;
  const cond = conditionalTasks(page.messages.values(), page.threads).find((c) => c.id === condId);
  if (cond === undefined) return;
  if (triggerEl instanceof HTMLElement) {
    morphButtonInPlace(triggerEl, [iconEl(document, "check", { size: 10 }), t("span", "已放行")], {
      morphClass: "is-morphed-gold",
    });
  }
  if (triggerEl !== null && !page.constellationMode && !page.entryMode) {
    dissolveButtonIntoCanvas(triggerEl, cond.targetSeat, "gold");
  }
  const r = await ask(
    "msg.publish",
    { subject: `seat.${cond.targetSeat}`, body: "", mode: "turn", release_id: condId },
    page.line,
  );
  if (!r.ok) return;
  page.deliveries.set(condId, "handed");
  const msg = page.messages.get(condId);
  if (msg !== undefined) {
    /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (msg))["stage"] = "handed";
    msg.delivery = "handed";
  }
  void fetchMessage(condId, true);
  if (page.drawerOpen) void loadQueue();
  draw();
  if (!page.constellationMode && !page.entryMode) {
    window.setTimeout(() => {
      launchSignalPulse(fxLayerEl(), lastLayout, cond.fromSeat, cond.targetSeat, "gold");
    }, 110);
  }
}

// --- Cascade Cancel Subtree Confirmation & Execution -------------------------------------------

/** @param {string} rootId */
function openCascadeBar(rootId) {
  page.cascadeRoot = rootId;
  page.highlightedThread = rootId;
  draw();
}

function renderCascadeBar() {
  const bar = el("tl-cascade-bar");
  if (page.cascadeRoot === null || !page.threads.has(page.cascadeRoot)) {
    bar.hidden = true;
    bar.replaceChildren();
    return;
  }
  const imp = subtreeImpact(
    page.cascadeRoot,
    page.threads,
    page.status.objects,
    page.messages.values(),
    page.me,
  );
  const root = page.threads.get(page.cascadeRoot);
  bar.hidden = false;

  const info = document.createElement("div");
  info.className = "tl-cascade-info";
  const parts = [`撤回「${(root?.title ?? "").slice(0, 20)}」`];
  if (imp.workingSeats.length > 0) parts.push(`停本域运行: ${imp.workingSeats.join(", ")}`);
  if (imp.conditionalIds.length > 0) parts.push(`撤回条件队列: ${imp.conditionalIds.length} 条`);
  if (imp.foreignSeats.length > 0)
    parts.push(`跨人(${imp.foreignSeats.join(", ")})仅发取消通知，不跨权强停`);
  info.append(iconEl(document, "stop-tree", { size: 13 }), t("span", parts.join(" · ")));

  const acts = document.createElement("div");
  acts.className = "tl-cascade-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "btn-subtle sm";
  cancel.textContent = "取消";
  cancel.addEventListener("click", () => {
    page.cascadeRoot = null;
    renderCascadeBar();
  });
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.className = "btn-subtle sm danger";
  confirm.textContent = page.demo ? "确认级联撤回" : "仅本机标记结束";
  confirm.addEventListener("click", () => void executeCascadeCancel(imp.rootId, imp.threadIds));
  acts.append(cancel, confirm);
  bar.replaceChildren(info, acts);
}

/** @param {string} rootId @param {string[]} threadIds */
async function executeCascadeCancel(rootId, threadIds) {
  if (page.line === null) return;
  if (page.demo) {
    const hub = hubName() ?? page.nowTarget;
    if (hub) {
      await ask(
        "msg.publish",
        { subject: `seat.${hub}`, body: "", mode: "passive", cancel_tree: rootId },
        page.line,
      );
    }
    for (const m of page.messages.values()) {
      const refs = Array.isArray(m.refs) ? m.refs : [];
      if (threadIds.includes(m.id) || refs.some((r) => threadIds.includes(r))) {
        if (
          /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (m))["stage"] ===
          "conditional"
        ) {
          /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (m))["stage"] =
            "cancelled";
          m.delivery = "cancelled";
        }
      }
    }
  }
  for (const tid of threadIds) page.closedThreads.add(tid);
  writeSetPref(`${PREF_CLOSED_PREFIX}${page.line}`, page.closedThreads);
  page.cascadeRoot = null;
  page.highlightedThread = null;
  if (page.drawerOpen) void loadQueue();
  draw();
}

/** @param {string} rootId */
function closeThreadLocally(rootId) {
  page.closedThreads.add(rootId);
  if (page.line !== null) writeSetPref(`${PREF_CLOSED_PREFIX}${page.line}`, page.closedThreads);
  if (page.highlightedThread === rootId) page.highlightedThread = null;
  draw();
}

// --- Slide-Over Seat Inspector Drawer (with 0036 Read-Only Transcript & 0034 seat.enter) -------

function stopSeatTranscript() {
  if (page.transcriptId !== null && page.ws !== null && page.connected) {
    try {
      page.ws.send(JSON.stringify({ unfollow: page.transcriptId }));
    } catch {
      // Ignore closed socket
    }
  }
  page.transcriptId = null;
  page.liveTranscript = [];
  page.transcriptError = null;
}

/** @param {string} seat */
function followSeatTranscript(seat) {
  stopSeatTranscript();
  if (!page.uiApiV1 || page.ws === null || !page.connected || page.line === null) return;
  const o = page.status.objects.get(seat);
  const devName = typeof o?.["device_name"] === "string" ? o["device_name"] : page.localDevice;
  const user = typeof o?.["user"] === "string" && o["user"] !== "" ? o["user"] : page.me;
  if (user !== page.me || devName !== page.localDevice) return;
  if (!hostCapabilities(o).supportsTranscript) return;
  page.transcriptId = page.nextId++;
  page.ws.send(
    JSON.stringify({
      follow: "seat.transcript.follow",
      id: page.transcriptId,
      line: page.line,
      params: { seat, tail: 50 },
    }),
  );
}

/** @param {string} line @param {string} seat @param {Record<string, unknown> | null | undefined} obj */
function isSeatArchivedEffective(line, seat, obj) {
  return page.optimisticArchived.has(`${line}|${seat}`) || isArchivedSeat(obj);
}

/** @param {{ seat: string, obj: Record<string, unknown> }[]} archivedSeats */
function renderArchivedDock(archivedSeats) {
  const dock = document.getElementById("archived-dock");
  const btn = document.getElementById("archived-toggle-btn");
  const lbl = document.getElementById("archived-toggle-label");
  const pop = document.getElementById("archived-popover");
  if (dock === null || btn === null || lbl === null || pop === null) return;
  if (archivedSeats.length === 0) {
    dock.hidden = true;
    page.archivedTrayOpen = false;
    pop.hidden = true;
    btn.setAttribute("aria-expanded", "false");
    return;
  }
  dock.hidden = false;
  lbl.textContent = `已归档 (${archivedSeats.length})`;
  btn.setAttribute("aria-expanded", String(page.archivedTrayOpen));
  pop.hidden = !page.archivedTrayOpen;
  if (!page.archivedTrayOpen) return;
  pop.replaceChildren();
  const ln = page.line ?? "";
  for (const item of archivedSeats) {
    const title = seatTitle(item.obj, item.seat);
    const row = document.createElement("div");
    row.className = "arch-row";
    const info = document.createElement("div");
    info.className = "arch-row-info";
    info.title = "查看归档会话记录";
    info.append(
      t("span", title ?? `@${item.seat}`, { className: "arch-row-title" }),
      t("span", `@${item.seat}`, { className: "arch-row-sub" }),
    );
    info.addEventListener("click", () => {
      page.archivedTrayOpen = false;
      openSeatDrawer(item.seat);
    });
    const resBtn = document.createElement("button");
    resBtn.type = "button";
    resBtn.className = "btn-subtle sm";
    resBtn.title = "恢复此会话（同步取消 IDE 归档）";
    resBtn.append(iconEl(document, "restore", { size: 11 }), t("span", "恢复"));
    resBtn.addEventListener("click", () => void restoreSeat(item.seat, ln, resBtn));
    row.append(info, resBtn);
    pop.append(row);
  }
}

/** @param {"overview" | "transcript"} tab */
function setDrawerTab(tab) {
  page.drawerTab = tab;
  const wide = window.innerWidth >= 720;
  const drawerEl = el("seat-drawer");
  drawerEl.classList.toggle("is-focus-transcript", tab === "transcript");
  el("drawer-tab-overview").classList.toggle("is-on", tab === "overview");
  el("drawer-tab-overview").setAttribute("aria-selected", String(tab === "overview"));
  el("drawer-tab-transcript").classList.toggle("is-on", tab === "transcript");
  el("drawer-tab-transcript").setAttribute("aria-selected", String(tab === "transcript"));
  el("drawer-overview-pane").hidden = !wide && tab !== "overview";
  el("drawer-transcript-pane").hidden = !wide && tab !== "transcript";
  requestAnimationFrame(() => updateSegmentedSlider("drawer-tab-slider", `#drawer-tab-${tab}`, ""));
  if (wide || tab === "transcript") renderSeatTranscript();
}

/**
 * 0034 / #372 / #375 `seat.enter` with honest fallback for demo / older servers & remote devices.
 * @param {string} seat
 * @param {string} line
 * @param {string} fallbackCmd
 * @param {HTMLButtonElement | null} [btn]
 */
async function enterSeatAction(seat, line, fallbackCmd, btn = null) {
  const o = page.status.objects.get(seat);
  const devName =
    typeof o?.["device_name"] === "string" && o["device_name"] !== ""
      ? o["device_name"]
      : page.localDevice;
  const isLocal = devName === page.localDevice;
  if (page.uiApiV1 && !page.demo) {
    const r = await ask("seat.enter", { line: line || page.line, seat }, line || page.line);
    if (r.ok) {
      const res =
        /** @type {{ where?: string, opened?: boolean, label?: string, command?: { shell?: string, device_name?: string } }} */ (
          r.result
        );
      const shell = res.command?.shell ?? fallbackCmd;
      if (res.opened) {
        if (btn !== null) {
          morphButtonInPlace(btn, [
            iconEl(document, "check", { size: 11 }),
            t("span", res.label ?? "已打开终端"),
          ]);
        }
        return;
      }
      if (res.where === "local" && nativeOverlayBridge() !== null) {
        postNativeOverlay({
          type: "enterSeat",
          seat,
          line: line || page.line || "",
          command: shell,
          live: !page.demo,
        });
      }
      if (btn !== null) copyText(shell, btn);
      return;
    }
  }
  if (isLocal && nativeOverlayBridge() !== null) {
    postNativeOverlay({
      type: "enterSeat",
      seat,
      line: line || page.line || "",
      command: fallbackCmd,
      live: !page.demo,
    });
  }
  if (btn !== null) copyText(fallbackCmd, btn);
  else {
    try {
      await navigator.clipboard.writeText(fallbackCmd);
    } catch {
      // Ignore clipboard failures
    }
  }
}

/** @param {string} seat @param {{ tab?: "overview" | "transcript" }} [opts] */
function openSeatDrawer(seat, opts = {}) {
  lastFocusBeforeDrawer = captureFocusTarget();
  closeEntryPopover();
  closeReviewPopover();
  hideTooltips();
  if (page.triageOpen) {
    page.triageOpen = false;
    el("triage-dock").removeAttribute("data-sig");
  }
  const triggerSeat = document
    .getElementById("territory-graph")
    ?.querySelector(`[data-seat="${CSS.escape(seat)}"]`);
  page.queueSeat = seat;
  page.drawerOpen = true;
  page.drawerTab = opts.tab ?? "overview";
  page.lastDrawerResultSig = "";
  page.lastDrawerTxSig = "";
  page.lastDrawerTxSeat = "";
  const openObj = page.status.objects.get(seat);
  const openComp = seatCompletion(openObj);
  // Opening a seat marks its natural turn completion as read immediately across Web & Overlay.
  ackSeatCompletion(page.line ?? "", seat, openObj);
  followSeatTranscript(seat);
  showOverlaySurface(el("seat-drawer"), el("drawer-backdrop"), "drawer");
  renderSeatDrawer();
  setDrawerTab(page.drawerTab);
  void loadQueue();
  draw();
  if (triggerSeat !== null && triggerSeat !== undefined) {
    requestAnimationFrame(() => morphSurfaceWithTrigger(triggerSeat, el("seat-drawer"), false));
  }
  if (
    openComp?.kind === "needs_input" &&
    !isSeatArchivedEffective(page.line ?? "", seat, openObj)
  ) {
    requestAnimationFrame(() => {
      const inp = document.getElementById("drawer-compose-input");
      if (inp instanceof HTMLTextAreaElement && !inp.disabled) inp.focus();
    });
  }
}

function closeDrawer() {
  closeAvatarPopover();
  const seat = page.queueSeat;
  const triggerSeat =
    seat !== null
      ? document
          .getElementById("territory-graph")
          ?.querySelector(`[data-seat="${CSS.escape(seat)}"]`)
      : null;
  page.drawerOpen = false;
  stopSeatTranscript();
  if (triggerSeat !== null && triggerSeat !== undefined) {
    morphSurfaceWithTrigger(triggerSeat, el("seat-drawer"), true);
  }
  hideOverlaySurface(el("seat-drawer"), el("drawer-backdrop"), "drawer");
  draw();
  const prev = lastFocusBeforeDrawer;
  lastFocusBeforeDrawer = null;
  restoreFocusTarget(prev);
}

function renderSeatTranscript() {
  const seat = page.queueSeat;
  if (seat === null) return;
  const o = page.status.objects.get(seat);
  const user = typeof o?.["user"] === "string" && o["user"] !== "" ? o["user"] : page.me;
  const isForeign = user !== page.me;
  const vis = isForeign ? (page.collabVisibility.get(user) ?? "blackbox") : "transparent";
  const isBlackbox = isForeign && vis === "blackbox";
  const devName =
    typeof o?.["device_name"] === "string" && o["device_name"] !== ""
      ? o["device_name"]
      : page.localDevice;
  const isLocal = !isForeign && devName === page.localDevice;
  const caps = hostCapabilities(o);

  const noticeEl = el("drawer-tx-notice");
  const listEl = el("drawer-tx-list");
  const scopeEl = el("drawer-tx-scope");

  if (isBlackbox) {
    const sig = `bb|${seat}`;
    if (sig === page.lastDrawerTxSig) return;
    page.lastDrawerTxSig = sig;
    listEl.replaceChildren();
    scopeEl.textContent = "§6.2 隔离";
    noticeEl.hidden = false;
    noticeEl.replaceChildren(t("span", "§6.2 隐私边界：协作者黑盒席位不开放宿主会话记录。"));
    return;
  }

  if (!isLocal) {
    const sig = `remote|${seat}|${devName}|${caps.canAttach ? 1 : 0}`;
    if (sig === page.lastDrawerTxSig) return;
    page.lastDrawerTxSig = sig;
    listEl.replaceChildren();
    scopeEl.textContent = `远端 · ${devName}`;
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      t("span", `0036 本机护栏：会话记录仅在 ${devName} 本机可读，不经中枢跨设备转发。`),
    );
    if (!isForeign && caps.canAttach) {
      const cmd = attachCommandFor(seat, o);
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-subtle sm";
      copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", `复制 ${devName} 接入命令`));
      copyBtn.addEventListener("click", () => copyText(cmd, copyBtn));
      noticeEl.append(copyBtn);
    }
    return;
  }

  if (page.transcriptError !== null) {
    const sig = `err|${seat}|${page.transcriptError}`;
    if (sig === page.lastDrawerTxSig) return;
    page.lastDrawerTxSig = sig;
    listEl.replaceChildren();
    scopeEl.textContent = page.transcriptError;
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      t(
        "span",
        `会话记录流暂不可用（${page.transcriptError}）。请确认宿主适配器已声明 transcript 能力。`,
      ),
    );
    return;
  }

  const signals = /** @type {{ transcript?: unknown } | undefined} */ (o?.["signals"]);
  const entries =
    page.liveTranscript.length > 0 ? page.liveTranscript : normalizeTranscript(signals?.transcript);
  scopeEl.textContent =
    caps.host === "dsh" ? "只读 · zstd v4 (0036)" : `只读 · 本机 0036 (${entries.length})`;

  const filtered = entries.filter((e) => {
    if (page.drawerTxFilter === "chat") {
      return e.kind === "batolin" || e.kind === "user" || e.kind === "assistant";
    }
    if (page.drawerTxFilter === "tools") {
      return e.kind === "tool_call" || e.kind === "tool_result";
    }
    return true;
  });

  const lastE = filtered[filtered.length - 1];
  const txSig = `${seat}|${page.drawerTxFilter}|${entries.length}|${filtered.length}|${lastE?.at ?? ""}|${lastE?.kind ?? ""}|${lastE?.tool ?? ""}|${lastE?.text.length ?? 0}`;
  if (txSig === page.lastDrawerTxSig) return;
  const wasNearBottom =
    page.lastDrawerTxSeat !== seat ||
    listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 56;
  const prevScrollTop = listEl.scrollTop;
  page.lastDrawerTxSig = txSig;
  page.lastDrawerTxSeat = seat;
  listEl.replaceChildren();

  if (filtered.length === 0) {
    noticeEl.hidden = false;
    noticeEl.replaceChildren(
      t(
        "span",
        entries.length === 0
          ? caps.supportsTranscript
            ? "当前会话暂无可读记录帧；当席位执行工具或回复时将实时追加（只读，不写入会话）。"
            : `${caps.host} 适配器暂未声明 transcript 能力。`
          : "当前筛选条件下没有记录项。",
      ),
    );
    return;
  }

  noticeEl.hidden = true;
  const kindLabel = {
    batolin: "BATOLIN",
    user: "USER",
    assistant: "ASSISTANT",
    tool_call: "TOOL",
    tool_result: "RESULT",
    unknown: "SKIPPED",
  };
  for (const e of filtered) {
    const li = document.createElement("li");
    li.className = `tx-row tx-${e.kind}`;
    if (e.kind === "unknown") {
      li.append(t("span", e.text || "已跳过宿主内部帧（#388 unknown marker）"));
      listEl.append(li);
      continue;
    }
    const head = document.createElement("div");
    head.className = "tx-head";
    head.append(t("span", kindLabel[e.kind], { className: "tx-kind" }));
    if (e.tool !== null) head.append(t("span", e.tool, { className: "tx-tool" }));
    if (e.at !== "") head.append(t("span", e.at.slice(11, 19) || e.at, { className: "tx-at" }));
    if (e.kind === "assistant") {
      li.append(
        head,
        renderMarkdown(document, e.text, {
          className: "tx-body",
          onCopy: copyText,
          onFileClick: makeMarkdownFileClickHandler(seat, extractSeatArtifacts(o)),
        }),
      );
    } else {
      li.append(head, t("p", e.text, { multiline: true, className: "tx-body" }));
    }
    listEl.append(li);
  }
  const hasComp =
    !isBlackbox && seatCompletion(o) !== null && stateClass(o?.["state"]) !== "working";
  if (!hasComp && wasNearBottom) {
    requestAnimationFrame(() => {
      listEl.scrollTop = listEl.scrollHeight;
    });
  } else if (prevScrollTop > 0) {
    listEl.scrollTop = prevScrollTop;
  }
}

function renderSeatDrawer() {
  const seat = page.queueSeat;
  if (seat === null) return;
  const o = page.status.objects.get(seat);
  const st = o === undefined ? "unknown" : stateClass(o["state"]);
  const user = typeof o?.["user"] === "string" && o["user"] !== "" ? o["user"] : page.me;
  const isForeign = user !== page.me;
  const vis = isForeign ? (page.collabVisibility.get(user) ?? "blackbox") : "transparent";
  const isBlackbox = isForeign && vis === "blackbox";

  const host = typeof o?.["host"] === "string" ? o["host"] : null;
  const caps = hostCapabilities(o);
  const sTitle = !isBlackbox ? seatTitle(o, seat) : null;
  const isHubSeatHeader = seat === hubOfRules(page.rules);
  if (isBlackbox) {
    el("drawer-host-ic").replaceChildren(iconEl(document, "lock", { size: 15 }));
  } else {
    const avCfg = getSeatAvatar(seat, { line: page.line, title: sTitle, isHub: isHubSeatHeader });
    const avBtn = createAvatarMedallion(document, avCfg, {
      size: 34,
      state: st,
      interactive: true,
      title: `点击自定义「${sTitle ?? `@${seat}`}」颜色、头饰与眼镜`,
    });
    avBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openAvatarPopover(seat, avBtn);
    });
    el("drawer-host-ic").replaceChildren(avBtn, iconEl(document, hostIconName(host), { size: 13 }));
  }
  el("drawer-seat-name").textContent = visible(sTitle ?? `@${seat}`);
  const pill = el("drawer-seat-state");
  pill.textContent = SEAT_STATE_TEXT[st] ?? st;
  pill.className = `state-pill st-${st}`;

  const preview =
    /** @type {{ device_name?: string, host?: string, steps?: { done: number, total: number, current?: string, items?: { text: string, done?: boolean, active?: boolean }[] } } | undefined} */ (
      o?.["transparent_preview"]
    );
  const devName = isBlackbox
    ? "§6.2 黑盒隐藏"
    : typeof o?.["device_name"] === "string"
      ? o["device_name"]
      : isForeign && preview?.device_name
        ? preview.device_name
        : page.localDevice;
  const isLocal = !isForeign && devName === page.localDevice;
  const launcherObj =
    o?.["launcher"] !== null && typeof o?.["launcher"] === "object"
      ? /** @type {Record<string, unknown>} */ (o["launcher"])
      : null;
  const wcTag =
    typeof launcherObj?.["wildcard"] === "string" && launcherObj["wildcard"] !== ""
      ? ` · 0031 通配 (${launcherObj["wildcard"]}*)`
      : "";
  el("drawer-seat-sub").textContent = visible(
    isBlackbox
      ? `@${user} · 仅开放状态`
      : `${sTitle ? `@${seat} · ` : ""}${isForeign ? `@${user} · ` : ""}${devName} · ${host ?? preview?.host ?? "claude-code"}${wcTag}`,
  );

  const acts = el("drawer-actions");
  acts.replaceChildren();
  const isArchived = isSeatArchivedEffective(page.line ?? "", seat, o);
  const isHubSeat = seat === hubOfRules(page.rules);
  const sigObj = /** @type {Record<string, unknown> | undefined} */ (o?.["signals"]);
  const abortObj =
    sigObj?.["abort"] !== null && typeof sigObj?.["abort"] === "object"
      ? /** @type {{ kind?: string, summary?: string, at?: string }} */ (sigObj["abort"])
      : null;

  if (isArchived) {
    pill.textContent = "已归档";
    pill.className = "state-pill";
    const resBtn = document.createElement("button");
    resBtn.type = "button";
    resBtn.className = "btn-gold sm";
    resBtn.title = "恢复会话（同步取消 Antigravity IDE 归档并回到活跃画布）";
    resBtn.append(iconEl(document, "restore", { size: 12 }), t("span", "恢复会话"));
    resBtn.addEventListener("click", () => void restoreSeat(seat, page.line ?? "", resBtn));
    acts.append(resBtn);
  } else {
    if (abortObj !== null) {
      const resumeBtn = document.createElement("button");
      resumeBtn.type = "button";
      resumeBtn.className = "btn-gold sm";
      resumeBtn.title = "发送续跑指令继续刚才异常中断的任务";
      resumeBtn.append(iconEl(document, "refresh", { size: 12 }), t("span", "继续执行"));
      resumeBtn.addEventListener("click", () => recoverSeat(seat, page.line ?? "", resumeBtn));
      acts.append(resumeBtn);
    }
    if (!isForeign) {
      if (caps.canAttach) {
        const cmd = attachCommandFor(seat, o);
        const isIdeHost = host === "antigravity";
        const enterBtn = document.createElement("button");
        enterBtn.type = "button";
        enterBtn.className = isIdeHost ? "ic-act" : "ic-act is-sq";
        enterBtn.title = isIdeHost
          ? "切回 Antigravity IDE 接管此会话"
          : isLocal
            ? `进入终端 (${cmd})`
            : `复制 ${devName} 接入命令 (${cmd})`;
        enterBtn.setAttribute("aria-label", isIdeHost ? "打开 IDE" : "进入终端");
        enterBtn.append(
          iconEl(document, isIdeHost ? "antigravity" : "terminal", { size: 12 }),
          ...(isIdeHost ? [t("span", "打开 IDE")] : []),
        );
        enterBtn.addEventListener(
          "click",
          () => void enterSeatAction(seat, page.line ?? "", cmd, enterBtn),
        );
        acts.append(enterBtn);
      } else {
        const txBtn = document.createElement("button");
        txBtn.type = "button";
        txBtn.className = "ic-act is-sq";
        txBtn.title = `${caps.host} 不支持外部 attach，查看 0036 实时会话`;
        txBtn.setAttribute("aria-label", "实时会话");
        txBtn.append(iconEl(document, "transcript", { size: 12 }));
        txBtn.addEventListener("click", () => setDrawerTab("transcript"));
        acts.append(txBtn);
      }

      if (st === "unknown" || st === "failed" || st === "offline") {
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "ic-act is-ok is-sq";
        startBtn.title = `启动 / 恢复 @${seat} (seat.start)`;
        startBtn.setAttribute("aria-label", "启动席位");
        startBtn.append(iconEl(document, "play", { size: 11 }));
        startBtn.addEventListener(
          "click",
          () => void lifecycleSeatAction("seat.start", seat, startBtn),
        );
        acts.append(startBtn);
      } else if (isLocal && !isHubSeat) {
        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "ic-act";
        archBtn.title = `归档「${sTitle ?? `@${seat}`}」（同步归档 IDE 会话并退出自动调度 · 4s 可撤销）`;
        archBtn.append(iconEl(document, "archive", { size: 12 }), t("span", "归档"));
        archBtn.addEventListener("click", () => archiveSeat(seat, page.line ?? "", archBtn));
        acts.append(archBtn);
      }
    }
    if (st === "blocked" || st === "failed") {
      const clrBtn = document.createElement("button");
      clrBtn.type = "button";
      clrBtn.className = "ic-act is-ok";
      clrBtn.title = `清除 @${seat} 阻塞/异常提醒 (seat.clear)`;
      clrBtn.append(iconEl(document, "check", { size: 12 }), t("span", "解除"));
      clrBtn.addEventListener("click", () => void clearSeat(seat));
      acts.append(clrBtn);
    }
  }

  // Update pinned inline direct follow-up composer
  const dInput = /** @type {HTMLTextAreaElement | null} */ (
    document.getElementById("drawer-compose-input")
  );
  const dSend = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("drawer-compose-send")
  );
  const dAttach = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("drawer-compose-attach")
  );
  const dHint = document.getElementById("drawer-compose-hint");
  if (dInput !== null && dSend !== null) {
    const canCompose = !isArchived && !isBlackbox;
    dInput.disabled = !canCompose;
    dSend.disabled = !canCompose || page.sending.drawer;
    if (dAttach !== null) dAttach.disabled = !canCompose;
    dInput.placeholder = isArchived
      ? "会话已归档，点击右上角「恢复会话」后即可继续派发任务"
      : `直接向「${sTitle ?? `@${seat}`}」追加任务或指令… (Enter 发送 · Shift+Enter 换行 · ⌘V 粘贴截图)`;
    if (dHint !== null) {
      dHint.textContent = isArchived
        ? "归档保留完整历史，随时可恢复"
        : `直发至 @${seat} · 支持粘贴截图或拖拽文件`;
    }
  }
  renderDrawerAttachTray();

  // Structured 0038 / #389 adapter question/permission card + Multi-Option Decision Sheet launcher
  const sq = !isBlackbox ? seatQuestion(o) : null;
  const qKey = o !== undefined ? seatAttentionKey(seat, o) : "";
  const qSec = el("drawer-question-sec");
  if (sq !== null && !page.archivedAlerts.has(qKey)) {
    qSec.hidden = false;
    qSec.replaceChildren();
    const qPrio = deriveDecisionPriority({
      kind: sq.kind === "permission" ? "permission" : "question",
      priority: sq.priority,
      title: sq.title ?? undefined,
      detail: sq.text ?? undefined,
    });
    const isIdeAsk = sq.tool === "ask_question";
    const qHead = document.createElement("div");
    qHead.className = "drawer-q-head";
    qHead.append(
      t("span", qPrio, { className: `prio-tag is-${qPrio.toLowerCase()}` }),
      t(
        "span",
        isIdeAsk
          ? "IDE 交互提问（等待在 Antigravity 中点选）"
          : sq.kind === "permission"
            ? "等待权限批准"
            : "等待人工决策",
      ),
      ...(isIdeAsk && sq.ref !== null
        ? [t("span", sq.ref, { className: "risk-tag" })]
        : sq.tool !== null
          ? [t("span", sq.tool, { className: "risk-tag" })]
          : []),
    );
    qSec.append(qHead);
    if (isIdeAsk) {
      if (sq.detail) {
        qSec.append(
          renderMarkdown(document, sq.detail, {
            className: "drawer-q-md",
            collapsible: false,
            onCopy: copyText,
          }),
        );
      } else {
        qSec.append(
          t("p", sq.title ?? sq.text ?? "IDE 正在等待你回答提问", { className: "drawer-q-text" }),
        );
      }
      const askFoot = document.createElement("div");
      askFoot.className = "drawer-q-foot";
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "btn-subtle sm";
      dismissBtn.textContent = "忽略提醒";
      dismissBtn.addEventListener("click", () => void clearSeat(seat));
      const ideBtn = document.createElement("button");
      ideBtn.type = "button";
      ideBtn.className = "btn-gold sm";
      ideBtn.append(
        iconEl(document, "antigravity", { size: 11 }),
        t("span", "打开 Antigravity IDE 回答"),
      );
      ideBtn.addEventListener("click", () => {
        void enterSeatAction(seat, page.line ?? "", attachCommandFor(seat, o), ideBtn);
      });
      askFoot.append(dismissBtn, ideBtn);
      qSec.append(askFoot);
    } else {
      qSec.append(t("p", sq.title ?? sq.text ?? "需要人处理", { className: "drawer-q-text" }));
    }
    if (!isIdeAsk && sq.optionItems.length > 0) {
      const seatThread = [...page.threads.values()]
        .filter(
          (th) =>
            th.status !== "done" && (th.assignees.includes(seat) || th.participants.includes(seat)),
        )
        .sort((a, b) => cmpStr(b.updated, a.updated))[0];
      const decPayload = {
        key: qKey,
        line: page.line ?? "",
        seat,
        priority: qPrio,
        title: sq.title ?? sq.text ?? `@${seat} 决策`,
        detail: sq.detail ?? sq.text ?? "",
        ...(seatThread !== undefined ? { threadId: seatThread.id } : {}),
        question: sq,
      };
      const optRow = document.createElement("div");
      optRow.className = "drawer-q-opts";
      sq.optionItems.slice(0, 4).forEach((opt, optIdx) => {
        const meta = analyzeDecisionOption(opt, seat, page.status.objects);
        const isArmed =
          page.decisionArmed !== null &&
          page.decisionArmed.key === `drawer:${qKey}` &&
          page.decisionArmed.idx === optIdx;
        const optBtn = document.createElement("button");
        optBtn.type = "button";
        optBtn.className = `drawer-q-opt${opt.recommended ? " is-rec" : ""}${isArmed ? " is-armed" : ""}`;
        optBtn.title = meta.highRisk
          ? `高风险选项（${meta.confirmPrompt}）· 需二次点击确认`
          : `点击立即执行方案 ${optIdx + 1}（4s 内可 ⌘Z 撤销）${opt.desc ? `\n${opt.desc}` : ""}`;
        const goWrap = document.createElement("span");
        goWrap.className = "drawer-q-opt-go";
        goWrap.append(
          ...(isArmed ? [t("span", "确认")] : []),
          iconEl(document, "chevron-right", { size: 11 }),
        );
        const bodyWrap = document.createElement("div");
        bodyWrap.className = "drawer-q-opt-body";
        const topWrap = document.createElement("div");
        topWrap.className = "drawer-q-opt-top";
        if (opt.recommended) {
          topWrap.append(iconEl(document, "star-solid", { size: 9, className: "t-primary-star" }));
        }
        topWrap.append(t("span", opt.label, { className: "drawer-q-opt-lbl" }));
        bodyWrap.append(topWrap);
        if (opt.desc.trim() !== "") {
          bodyWrap.append(t("span", opt.desc, { className: "drawer-q-opt-desc" }));
        }
        if (meta.isCrossSeat || (meta.isOverloaded && meta.targetPct !== null)) {
          const metaRow = document.createElement("div");
          metaRow.className = "drawer-q-opt-meta";
          if (meta.isCrossSeat) {
            const crossChip = t("span", `⇄ ${meta.targetTitle}`, {
              className: "dec-meta-chip is-cross",
            });
            crossChip.title = `转派至 ${meta.targetTitle}`;
            metaRow.append(crossChip);
          }
          if (meta.isOverloaded && meta.targetPct !== null) {
            metaRow.append(
              t("span", `⚠ ${meta.targetPct}%`, { className: "dec-meta-chip is-overload" }),
            );
          }
          bodyWrap.append(metaRow);
        }
        if (isArmed) {
          const armNote = document.createElement("div");
          armNote.className = "dec-opt-arm-note";
          armNote.append(iconEl(document, "alert", { size: 11 }), t("span", meta.confirmPrompt));
          bodyWrap.append(armNote);
        }
        optBtn.append(
          t("span", String(optIdx + 1), { className: "dec-opt-key" }),
          bodyWrap,
          goWrap,
        );
        optBtn.addEventListener("click", () => {
          if (meta.highRisk) {
            const armedNow =
              page.decisionArmed !== null &&
              page.decisionArmed.key === `drawer:${qKey}` &&
              page.decisionArmed.idx === optIdx;
            if (!armedNow) {
              armHighRiskDecision(`drawer:${qKey}`, optIdx, () => renderSeatDrawer());
              return;
            }
            disarmHighRiskDecision();
          }
          executeDecisionChoice(decPayload, `[决策方案 ${opt.id}] ${opt.label}`, {
            btn: optBtn,
            autoAdvance: false,
            ...(meta.highRisk ? { delayMs: 6000 } : {}),
          });
        });
        optRow.append(optBtn);
      });
      const qFoot = document.createElement("div");
      qFoot.className = "drawer-q-foot";
      const openDecBtn = document.createElement("button");
      openDecBtn.type = "button";
      openDecBtn.className = "btn-subtle sm";
      openDecBtn.append(
        iconEl(document, "layers", { size: 11 }),
        t(
          "span",
          sq.optionItems.length > 4
            ? `查看全部 ${sq.optionItems.length} 方案 / 自定义`
            : "完整上下文 / 自定义",
        ),
      );
      openDecBtn.addEventListener("click", () => openDecisionSheet(decPayload));
      qFoot.append(
        t("span", "点击方案直发 · 4s 可撤销", { className: "dec-foot-hint" }),
        openDecBtn,
      );
      qSec.append(optRow, qFoot);
    }
  } else if (abortObj !== null && !isArchived) {
    qSec.hidden = false;
    qSec.replaceChildren();
    const aHead = document.createElement("div");
    aHead.className = "drawer-q-head";
    aHead.append(
      t("span", "P1", { className: "prio-tag is-p1" }),
      t("span", "检测到非主动异常中断"),
    );
    const aFoot = document.createElement("div");
    aFoot.className = "drawer-q-foot";
    const resumeBtn = document.createElement("button");
    resumeBtn.type = "button";
    resumeBtn.className = "btn-gold sm";
    resumeBtn.append(iconEl(document, "refresh", { size: 11 }), t("span", "继续刚才中断的任务"));
    resumeBtn.addEventListener("click", () => recoverSeat(seat, page.line ?? "", resumeBtn));
    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "btn-subtle sm";
    dismissBtn.textContent = "忽略提醒";
    dismissBtn.addEventListener("click", () => void clearSeat(seat));
    aFoot.append(dismissBtn, resumeBtn);
    qSec.append(
      aHead,
      t("p", abortObj.summary ?? "任务在执行中途异常停止，请核对右侧会话上下文后决定是否续跑。", {
        className: "drawer-q-text",
      }),
      aFoot,
    );
  } else {
    qSec.hidden = true;
    qSec.replaceChildren();
  }

  // 3-tier Context Window Health Telemetry Strip + Git Worktree & Session ID Copy + L3 Artifacts
  const health = !isBlackbox && o !== undefined ? contextHealth(o) : null;
  const wt = !isBlackbox ? extractWorktreeStatus(o) : null;
  const arts = !isBlackbox ? extractSeatArtifacts(o) : null;
  const sigMeta = !isBlackbox ? extractSeatSignalsMeta(o) : null;
  const sessId =
    !isBlackbox && typeof o?.["session_id"] === "string" && o["session_id"].trim() !== ""
      ? o["session_id"].trim()
      : null;
  const healthSec = el("drawer-health-sec");
  const showSelfHeal = !isForeign && !isBlackbox && o !== undefined;
  if (
    health !== null ||
    wt !== null ||
    sessId !== null ||
    arts !== null ||
    sigMeta !== null ||
    showSelfHeal
  ) {
    healthSec.hidden = false;
    healthSec.className = `drawer-health${health !== null ? ` is-${health.tier}` : ""}`;
    healthSec.replaceChildren();
    if (health !== null) {
      const left = document.createElement("div");
      left.className = "dh-left";
      const dot = document.createElement("i");
      dot.className = "dh-dot";
      const track = document.createElement("span");
      track.className = "dh-track";
      const fill = document.createElement("i");
      fill.className = "dh-fill";
      fill.style.width = `${health.pct}%`;
      track.append(fill);
      left.append(
        dot,
        t("span", `${health.pct}%`, { className: "dh-pct" }),
        track,
        t("span", health.label, { className: "badge-muted" }),
      );
      healthSec.append(left);
    }
    // Row 2: Unified compact metadata ribbon (Session ID + Worktree + non-redundant badges & links)
    const metaRibbon = document.createElement("div");
    metaRibbon.className = "drawer-meta-ribbon";
    if (sessId !== null) {
      const cidBtn = document.createElement("button");
      cidBtn.type = "button";
      cidBtn.className = "drawer-cid-btn";
      cidBtn.title = `复制会话 ID：${sessId}`;
      cidBtn.append(t("span", sessId.slice(0, 8)), iconEl(document, "copy", { size: 10 }));
      cidBtn.addEventListener("click", () => copyText(sessId, cidBtn));
      metaRibbon.append(cidBtn);
    }
    if (wt !== null) {
      const wtPill = document.createElement("span");
      wtPill.className = `drawer-wt-pill${wt.dirty ? " is-dirty" : ""}`;
      wtPill.title = wt.path ?? wt.branch;
      wtPill.append(
        iconEl(document, "git-branch", { size: 11 }),
        t("span", wt.dirty ? `${wt.branch} · ${wt.dirtyCount}` : wt.branch),
      );
      metaRibbon.append(wtPill);
    }
    if (sigMeta !== null) {
      const redundantBadges = new Set(["IDE 会话", "IDE 运行中", "IDE 空闲"]);
      for (const b of sigMeta.badges) {
        if (redundantBadges.has(b.label.trim())) continue;
        metaRibbon.append(t("span", b.label, { className: `sig-badge is-${b.tone}` }));
      }
      for (const lk of sigMeta.links) {
        const lBtn = document.createElement("button");
        lBtn.type = "button";
        lBtn.className = "dec-ref-chip";
        lBtn.title = `复制链接: ${lk.url}`;
        lBtn.append(
          iconEl(document, "link", { size: 10 }),
          t("span", `${lk.provider} · ${lk.label}`),
          iconEl(document, "copy", { size: 10 }),
        );
        lBtn.addEventListener("click", () => copyText(lk.url, lBtn));
        metaRibbon.append(lBtn);
      }
    }
    if (metaRibbon.childElementCount > 0) healthSec.append(metaRibbon);

    // Row 3: Custom Porcelain Project / Squad breadcrumb pickers (zero native <select>!)
    if (!isForeign && !isBlackbox && o !== undefined && seat !== hubName()) {
      const curLine = page.line ?? page.lineOrder[0] ?? "default";
      const curProjMeta = projectMetaFor(curLine);
      const curSq = seatGroup(o);
      const effectiveSqId = page.localSeatSquadOverrides.has(seat)
        ? (page.localSeatSquadOverrides.get(seat) ?? "")
        : (curSq?.id ?? "");
      const activeSq = curProjMeta.squads.find((sq) => sq.id === effectiveSqId) ?? null;
      const orgBar = document.createElement("div");
      orgBar.className = "drawer-org-bar";

      if (page.workspaceOrg.projects.length > 1 || page.supportsWorkspaceOrg) {
        const projs =
          page.workspaceOrg.projects.length > 0
            ? page.workspaceOrg.projects
            : [
                {
                  id: curLine,
                  name: curProjMeta.name,
                  color: curProjMeta.color,
                  squads: curProjMeta.squads,
                },
              ];
        const projBtn = document.createElement("button");
        projBtn.type = "button";
        projBtn.className = "ui-picker-btn";
        projBtn.setAttribute("aria-haspopup", "listbox");
        projBtn.setAttribute("aria-expanded", "false");
        projBtn.title = "切换所属大项目（星岛）";
        const pLead = document.createElement("span");
        pLead.className = "drawer-org-btn-lead";
        const pDot = document.createElement("span");
        pDot.className = "ui-picker-dot";
        pDot.style.background = orgColorHex(curProjMeta.color);
        pLead.append(pDot, t("span", curProjMeta.name, { className: "ui-picker-lbl" }));
        const pChev = document.createElement("span");
        pChev.className = "ui-picker-chev";
        pChev.append(iconEl(document, "chevron-down", { size: 11 }));
        projBtn.append(pLead, pChev);
        projBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          /** @type {PorcelainMenuItem[]} */
          const items = projs.map((p) => ({
            value: p.id,
            label: p.name,
            sub: p.name !== p.id ? p.id : undefined,
            dot: orgColorHex(p.color),
            selected: p.id === curLine,
            onSelect: () => {
              if (p.id !== curLine) void assignSeatOrg(seat, p.id, null);
            },
          }));
          items.push(
            { kind: "sep" },
            {
              kind: "action",
              icon: "plus",
              label: "新建大项目…",
              onSelect: () => openOrgModal({ kind: "project-create" }),
            },
          );
          openPorcelainMenu(projBtn, items);
        });
        orgBar.append(projBtn, t("span", "/", { className: "drawer-org-sep" }));
      }

      const sqBtn = document.createElement("button");
      sqBtn.type = "button";
      sqBtn.className = "ui-picker-btn";
      sqBtn.setAttribute("aria-haspopup", "listbox");
      sqBtn.setAttribute("aria-expanded", "false");
      sqBtn.title = "归入小团队分组（Folder）";
      const sLead = document.createElement("span");
      sLead.className = `drawer-org-btn-lead${activeSq === null ? " is-empty" : ""}`;
      if (activeSq !== null) {
        const sDot = document.createElement("span");
        sDot.className = "ui-picker-dot";
        sDot.style.background = orgColorHex(activeSq.color);
        sLead.append(sDot, t("span", activeSq.name, { className: "ui-picker-lbl" }));
      } else {
        sLead.append(
          iconEl(document, "folder", { size: 12 }),
          t("span", "未分组", { className: "ui-picker-lbl" }),
        );
      }
      const sChev = document.createElement("span");
      sChev.className = "ui-picker-chev";
      sChev.append(iconEl(document, "chevron-down", { size: 11 }));
      sqBtn.append(sLead, sChev);
      sqBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        /** @type {PorcelainMenuItem[]} */
        const items = [
          {
            value: "",
            label: "未分组",
            icon: "folder",
            selected: effectiveSqId === "",
            onSelect: () => {
              if (effectiveSqId !== "") void assignSeatOrg(seat, curLine, null);
            },
          },
          ...curProjMeta.squads.map((sq) => ({
            value: sq.id,
            label: sq.name,
            dot: orgColorHex(sq.color),
            selected: sq.id === effectiveSqId,
            onSelect: () => {
              if (sq.id !== effectiveSqId) void assignSeatOrg(seat, curLine, sq.id);
            },
          })),
          { kind: "sep" },
          {
            kind: "action",
            icon: "folder-plus",
            label: "新建小团队…",
            onSelect: () => openOrgModal({ kind: "squad-create", line: curLine }),
          },
        ];
        openPorcelainMenu(sqBtn, items);
      });
      orgBar.append(sqBtn);
      healthSec.append(orgBar);
    }
    if (showSelfHeal) {
      const seatSt = stateClass(o["state"]);
      const healBar = document.createElement("div");
      const isUrgentCtx = health !== null && (health.tier === "warm" || health.tier === "critical");
      healBar.className = `sd-heal-bar${isUrgentCtx ? " is-urgent" : ""}`;
      const lineNow = page.line ?? "";
      const hubNow = hubOfRules(page.rules);
      const hasOtherHub = hubNow !== null && hubNow !== seat;
      const isFallbackMode =
        seatSt === "failed" || seatSt === "stopped" || (health?.pct ?? 0) >= 100;
      const nextAuto =
        isFallbackMode && !hasOtherHub ? previewAutoSpawn(lineNow, page.status.objects) : null;
      const handoverTarget = nextAuto !== null ? `@${nextAuto.seatName}` : "新席位";

      if (isUrgentCtx || seatSt === "working" || seatSt === "blocked" || seatSt === "failed") {
        const hoBtn = document.createElement("button");
        hoBtn.type = "button";
        hoBtn.className = `sd-heal-btn${isUrgentCtx ? " is-handover" : ""}`;
        hoBtn.dataset["healAction"] = "handover";
        const hoLabel = isFallbackMode
          ? hasOtherHub
            ? `兜底换班 → @${hubNow}`
            : `兜底接力 → ${handoverTarget}`
          : hasOtherHub
            ? `无损接力 · 同步 @${hubNow}`
            : "一键无损接力";
        hoBtn.title = isFallbackMode
          ? hasOtherHub
            ? `原席位不可响应，附带只读 transcript 与产物锚点通知总控 @${hubNow} 直接拉起 0% 新会话原地换班`
            : `原席位不可响应，附带只读 transcript 与产物锚点直接拉起 0% 新席位 (${handoverTarget})`
          : hasOtherHub
            ? `方案 A：先由 @${seat} 落盘无损交接文档，并同步总控 @${hubNow} 原地拉起 0% 新会话接棒并归档旧会话`
            : `方案 A：先由 @${seat} 落盘无损交接文档与接棒指引，方便干净新会话零失忆接手`;
        hoBtn.append(iconEl(document, "handover", { size: 12 }), t("span", hoLabel));
        hoBtn.addEventListener("click", () => void handoverSeat(seat, lineNow, hoBtn));
        healBar.append(hoBtn);
      }
      if (
        seatEphemeralEffective(seat, o) === null &&
        (seatSt === "working" || seatSt === "blocked" || seatSt === "idle" || isUrgentCtx)
      ) {
        const curSqForRescue = effectiveSeatSquadId(lineNow, seat, o);
        const rescuePeerBtn = document.createElement("button");
        rescuePeerBtn.type = "button";
        rescuePeerBtn.className = "sd-heal-btn";
        rescuePeerBtn.title =
          "新开一个独立临时分身，自动借用当前席位摘要与 transcript 指针（不限于小团队、不打断原对话）";
        rescuePeerBtn.append(
          rescueFlameEl(document, { size: 13 }),
          t(
            "span",
            seatSt === "working" || seatSt === "blocked" ? "开临时分身救火" : "开临时分身协助",
          ),
        );
        rescuePeerBtn.addEventListener("click", () => {
          openPalette({
            line: lineNow,
            target: seat,
            rescue: true,
            rescueSquadId: curSqForRescue ?? null,
            triggerEl: rescuePeerBtn,
          });
        });
        healBar.append(rescuePeerBtn);
      }
      if (seatSt === "working") {
        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "sd-heal-btn is-stop";
        stopBtn.dataset["healAction"] = "interrupt";
        stopBtn.title = "一键刹车暂停当前轮次（4s 内可 ⌘Z 撤销）";
        stopBtn.append(iconEl(document, "stop", { size: 11 }), t("span", "一键刹车"));
        stopBtn.addEventListener("click", () => interruptSeat(seat, lineNow, stopBtn));
        healBar.append(stopBtn);
      }
      if (seatSt === "failed" || seatSt === "blocked") {
        const recBtn = document.createElement("button");
        recBtn.type = "button";
        recBtn.className = "sd-heal-btn is-recover";
        recBtn.dataset["healAction"] = "recover";
        recBtn.title = "一键恢复 / 重启该席位（4s 内可 ⌘Z 撤销）";
        recBtn.append(iconEl(document, "refresh", { size: 11 }), t("span", "重启恢复"));
        recBtn.addEventListener("click", () => recoverSeat(seat, lineNow, recBtn));
        healBar.append(recBtn);
      }
      if (healBar.childElementCount > 0) healthSec.append(healBar);
    }
    if (arts !== null) {
      const artSec = document.createElement("div");
      artSec.className = "drawer-art-sec";
      const compBodyForOrder = seatCompletion(o)?.body ?? "";
      artSec.append(
        buildArtifactCarousel(seat, arts, {
          mentionText: compBodyForOrder,
          compact: true,
          showHeader: true,
          limit: 12,
        }),
      );
      healthSec.append(artSec);
    }
  } else {
    healthSec.hidden = true;
    healthSec.replaceChildren();
  }

  // Collaborative Temporary Session (D2 rescue flame) 3-way closeout banner inside Seat Drawer
  const ephSec = el("drawer-ephemeral-sec");
  const curLineForEph = page.line ?? "";
  const ephMeta =
    !isBlackbox && !isSeatArchivedEffective(curLineForEph, seat, o)
      ? seatEphemeralEffective(seat, o)
      : null;
  if (ephMeta !== null) {
    const ephSqId = effectiveSeatSquadId(curLineForEph, seat, o);
    const ephSq = ephSqId
      ? (projectMetaFor(curLineForEph).squads.find((sq) => sq.id === ephSqId) ?? null)
      : null;
    ephSec.hidden = false;
    ephSec.replaceChildren();
    const eHead = document.createElement("div");
    eHead.className = "drawer-eph-head";
    const eTitle = document.createElement("span");
    eTitle.className = "drawer-eph-title";
    eTitle.append(
      rescueFlameEl(document, { size: 18 }),
      t("span", ephSq !== null ? `临时协同 · ${ephSq.name}` : "临时协同会话"),
    );
    const eMetaTxt = t("span", ephSq?.context ? `MOC v${ephSq.context.rev}` : "独立临时上下文", {
      className: "badge-muted mono",
    });
    eHead.append(eTitle, eMetaTxt);
    const eActs = document.createElement("div");
    eActs.className = "drawer-eph-acts";

    const syncArchiveBtn = document.createElement("button");
    syncArchiveBtn.type = "button";
    syncArchiveBtn.className = "btn-rescue";
    syncArchiveBtn.title = "提取 SYNC 摘要排队知会组内同伴，并封存归档此临时会话";
    syncArchiveBtn.append(iconEl(document, "send", { size: 11 }), t("span", "同步并封存"));
    syncArchiveBtn.addEventListener("click", () => {
      openOrgModal({
        kind: "seat-sync-close",
        line: curLineForEph,
        seat,
        squadId: ephSqId ?? undefined,
      });
    });

    const discardBtn = document.createElement("button");
    discardBtn.type = "button";
    discardBtn.className = "btn-subtle sm";
    discardBtn.title = "废稿/试探直接归档，不通知其他同伴（4s 可撤销）";
    discardBtn.append(iconEl(document, "archive", { size: 11 }), t("span", "直接销毁"));
    discardBtn.addEventListener("click", () => {
      archiveSeat(seat, curLineForEph, discardBtn);
    });

    const promoteBtn = document.createElement("button");
    promoteBtn.type = "button";
    promoteBtn.className = "btn-subtle sm";
    promoteBtn.title = "升级为小组内的常驻席位（去掉临时标识与虚线框）";
    promoteBtn.textContent = "转正为常驻";
    promoteBtn.addEventListener("click", async () => {
      promoteBtn.disabled = true;
      await mutateWorkspaceOrg("seat.ephemeral", {
        line: curLineForEph,
        seat,
        ephemeral: false,
      });
      showLiveNudge({
        tone: "done",
        priority: "完成",
        seat,
        title: `「${sTitle ?? `@${seat}`}」已转正为常驻席位`,
        sub: "保留在当前小组内持续运行",
        drainMs: 2200,
      });
    });

    eActs.append(syncArchiveBtn, discardBtn, promoteBtn);
    ephSec.append(eHead, eActs);
  } else {
    ephSec.hidden = true;
    ephSec.replaceChildren();
  }

  // Dedicated Background Tasks ("Dream Cloud") section inside Seat Drawer
  const seatBg = !isBlackbox && !isArchived ? seatBackground(o) : null;
  const bgSec = el("drawer-bg-sec");
  if (seatBg !== null) {
    bgSec.hidden = false;
    bgSec.replaceChildren();
    const bgHead = document.createElement("div");
    bgHead.className = "drawer-bg-head";
    const bgTitle = document.createElement("span");
    bgTitle.className = "drawer-bg-title";
    bgTitle.append(
      iconEl(document, "cloud", { size: 12 }),
      t(
        "span",
        `梦境后台任务 (${seatBg.count}${seatBg.pausedCount > 0 ? ` · ${seatBg.pausedCount} 暂停` : ""})`,
      ),
    );
    bgHead.append(
      bgTitle,
      t("span", "上层控制 · 软停止不强杀子进程", { className: "drawer-bg-hint" }),
    );
    bgSec.append(
      bgHead,
      buildBackgroundTaskList(page.line ?? "", seat, sTitle ?? `@${seat}`, seatBg),
    );
  } else {
    bgSec.hidden = true;
    bgSec.replaceChildren();
  }

  const signals =
    /** @type {{ steps?: { done: number, total: number, current?: string, items?: { text: string, done?: boolean, active?: boolean }[] }, transcript?: unknown } | undefined} */ (
      o?.["signals"]
    );
  const steps = !isBlackbox
    ? (signals?.steps ?? (isForeign ? preview?.steps : undefined))
    : undefined;
  const stepsSec = el("drawer-steps-sec");
  const stepsEl = el("drawer-steps");
  if (steps !== undefined && Array.isArray(steps.items) && steps.items.length > 0) {
    stepsSec.hidden = false;
    stepsEl.replaceChildren();
    for (const item of steps.items) {
      const row = document.createElement("div");
      row.className = `step-row${item.done ? " is-done" : item.active ? " is-now" : ""}`;
      row.append(
        iconEl(document, item.done ? "check" : item.active ? "pulse" : "clock", { size: 12 }),
        t("span", item.text),
      );
      stepsEl.append(row);
    }
  } else {
    stepsSec.hidden = true;
    stepsEl.replaceChildren();
  }

  const txCount = isLocal
    ? page.liveTranscript.length > 0
      ? page.liveTranscript.length
      : normalizeTranscript(signals?.transcript).length
    : 0;
  const txBadge = el("drawer-tx-badge");
  txBadge.hidden = txCount === 0;
  if (txCount > 0) txBadge.textContent = String(txCount);

  const dl = el("drawer-detail");
  if (o === undefined) {
    dl.replaceChildren(t("dt", "state"), t("dd", "not seen"));
  } else if (isBlackbox) {
    dl.replaceChildren(
      t("dt", "owner"),
      t("dd", `@${user}`),
      t("dt", "state"),
      t("dd", String(o["state"] ?? "unknown")),
      t("dt", "privacy"),
      t("dd", "§6.2 默认隔离（设备与账号隐藏）"),
    );
  } else {
    const row = seatRow(o);
    const cells = row.cells.filter(([k, v]) => v !== "-" && (!isForeign || k !== "account"));
    cells.splice(1, 0, ["device", devName]);
    const ctxUsed = isSeat(o) ? context(o) : null;
    if (ctxUsed !== null) cells.push(["context", `${Math.round(ctxUsed * 100)}%`]);
    if (!caps.canSteerNow) cells.push(["delivery", "turn only (0038 dsh)"]);
    if (!caps.canAttach) cells.push(["attach", "no_attach · 用 0036 会话记录查看"]);
    if (typeof o["waiting_for"] === "string" && o["waiting_for"] !== "") {
      cells.push(["waiting", o["waiting_for"]]);
    }
    dl.replaceChildren(...cells.flatMap(([k, v]) => [t("dt", k), t("dd", v)]));
  }

  // Auto-ack if a fresh natural turn completion arrives while the user is already viewing this seat
  if (page.drawerOpen && isSeatUnreadCompletion(o, page.ackedCompletions)) {
    ackSeatCompletion(page.line ?? "", seat, o);
  }

  // Render Top "本轮结案结果" Card with Pure-DOM Markdown + 4-Action Closure Bar
  const resultSec = document.getElementById("drawer-result-sec");
  const comp = !isBlackbox ? seatCompletion(o) : null;
  if (resultSec !== null) {
    if (comp !== null && st !== "working" && st !== "failed") {
      const mdKey = `${page.line ?? ""}|${seat}|${comp.id || comp.finishedAt || "result"}`;
      const resultSig = JSON.stringify([
        page.line ?? "",
        seat,
        st,
        comp.id,
        comp.kind,
        comp.finishedAt,
        comp.durationMs,
        comp.toolSteps,
        comp.promptPreview,
        comp.body,
        arts?.items.length ?? 0,
        sigMeta?.links.length ?? 0,
        isArchived ? 1 : 0,
        isForeign ? 1 : 0,
        isLocal ? 1 : 0,
        isHubSeat ? 1 : 0,
        caps.canAttach ? 1 : 0,
      ]);
      resultSec.hidden = false;
      resultSec.className = `drawer-result-sec${comp.kind === "needs_input" ? " is-needs-input" : ""}`;
      if (resultSig !== page.lastDrawerResultSig) {
        page.lastDrawerResultSig = resultSig;
        resultSec.replaceChildren();

        const head = document.createElement("div");
        head.className = "dr-head";
        const headLeft = document.createElement("div");
        headLeft.className = "dr-head-left";
        const badge = document.createElement("span");
        badge.className = "dr-badge";
        badge.append(
          iconEl(document, comp.kind === "needs_input" ? "question" : "check", { size: 11 }),
          t("span", comp.kind === "needs_input" ? "本轮结束 · 等你回复" : "本轮已完成"),
        );
        /** @type {string[]} */
        const metaBits = [];
        const rel = formatRelativeShort(comp.finishedAt);
        if (rel) metaBits.push(rel);
        const dur = formatDurationShort(comp.durationMs);
        if (dur) metaBits.push(`耗时 ${dur}`);
        if (comp.toolSteps > 0) metaBits.push(`${comp.toolSteps} 步工具调用`);
        headLeft.append(
          badge,
          ...(metaBits.length > 0
            ? [t("span", metaBits.join(" · "), { className: "dr-meta" })]
            : []),
        );

        const copyBodyBtn = document.createElement("button");
        copyBodyBtn.type = "button";
        copyBodyBtn.className = "btn-subtle sm";
        copyBodyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", "复制结论"));
        copyBodyBtn.addEventListener("click", () => copyText(comp.body, copyBodyBtn));
        head.append(headLeft, copyBodyBtn);
        resultSec.append(head);

        if (comp.promptPreview !== "") {
          resultSec.append(t("div", `问：${comp.promptPreview}`, { className: "dr-prompt" }));
        }

        resultSec.append(
          renderMarkdown(document, comp.body, {
            className: "dr-body",
            collapsible: true,
            expanded: page.expandedMarkdownKeys.has(mdKey),
            onToggleExpand: (next) => {
              if (next) page.expandedMarkdownKeys.add(mdKey);
              else page.expandedMarkdownKeys.delete(mdKey);
            },
            collapseChars: 2400,
            collapseLines: 34,
            onCopy: copyText,
            onFileClick: makeMarkdownFileClickHandler(seat, arts),
          }),
        );

        if (arts !== null && arts.items.length > 0) {
          resultSec.append(
            buildArtifactCarousel(seat, arts, {
              mentionText: comp.body,
              compact: false,
              showHeader: true,
              limit: 14,
            }),
          );
        }

        if (sigMeta !== null && sigMeta.links.length > 0) {
          const extras = document.createElement("div");
          extras.className = "dr-extras";
          for (const lk of sigMeta.links.slice(0, 3)) {
            const a = document.createElement("a");
            a.className = "dec-ref-chip";
            a.href = lk.url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.append(
              iconEl(document, "link", { size: 10 }),
              t("span", `${lk.provider} · ${lk.label}`),
            );
            extras.append(a);
          }
          resultSec.append(extras);
        }

        const closure = document.createElement("div");
        closure.className = "dr-closure-bar";
        const cLeft = document.createElement("div");
        cLeft.className = "dr-closure-left";
        const readTag = document.createElement("span");
        readTag.className = "dr-read-tag";
        readTag.append(iconEl(document, "check", { size: 11 }), t("span", "已阅"));
        const doneCloseBtn = document.createElement("button");
        doneCloseBtn.type = "button";
        doneCloseBtn.className = "btn-subtle sm";
        doneCloseBtn.textContent = "收起返回";
        doneCloseBtn.addEventListener("click", closeDrawer);
        cLeft.append(readTag, doneCloseBtn);

        const cRight = document.createElement("div");
        cRight.className = "dr-closure-right";
        if (!isForeign && caps.canAttach) {
          const cmd = attachCommandFor(seat, o);
          const ideBtn = document.createElement("button");
          ideBtn.type = "button";
          ideBtn.className = "btn-subtle sm";
          ideBtn.append(
            iconEl(document, host === "antigravity" ? "antigravity" : "terminal", { size: 11 }),
            t("span", host === "antigravity" ? "打开 IDE" : "进入终端"),
          );
          ideBtn.addEventListener(
            "click",
            () => void enterSeatAction(seat, page.line ?? "", cmd, ideBtn),
          );
          cRight.append(ideBtn);
        }
        if (!isArchived && !isForeign && isLocal && !isHubSeat) {
          const archBtn = document.createElement("button");
          archBtn.type = "button";
          archBtn.className = "btn-subtle sm";
          archBtn.append(iconEl(document, "archive", { size: 11 }), t("span", "归档会话"));
          archBtn.addEventListener("click", () => {
            archiveSeat(seat, page.line ?? "", archBtn);
            closeDrawer();
          });
          cRight.append(archBtn);
        }
        closure.append(cLeft, cRight);
        resultSec.append(closure);
      }
    } else if (page.lastDrawerResultSig !== "__hidden__") {
      page.lastDrawerResultSig = "__hidden__";
      resultSec.hidden = true;
      resultSec.replaceChildren();
    }
  }

  if (window.innerWidth >= 720 || page.drawerTab === "transcript") {
    renderSeatTranscript();
  }
}

/** @param {string | null} [line] @param {string | null} [seat] */
function drawerAttachKey(line = page.line, seat = page.queueSeat) {
  return `${line ?? ""}|${seat ?? ""}`;
}

/** @returns {AttachmentItem[]} */
function currentDrawerAttachments() {
  if (!page.queueSeat) return [];
  return page.drawerAttachmentsBySeat.get(drawerAttachKey()) ?? [];
}

function renderDrawerAttachTray() {
  const tray = document.getElementById("drawer-compose-tray");
  if (tray === null) return;
  const items = currentDrawerAttachments();
  if (items.length === 0) {
    tray.hidden = true;
    tray.replaceChildren();
    return;
  }
  const key = drawerAttachKey();
  tray.hidden = false;
  tray.replaceChildren();
  for (const att of items) {
    const chip = document.createElement("span");
    chip.className = "tray-chip";
    if (att.isImage) {
      const cv = document.createElement("canvas");
      cv.className = "tray-thumb";
      cv.width = 44;
      cv.height = 44;
      void drawImageThumb(att.file, cv);
      chip.append(cv);
    } else {
      chip.append(iconEl(document, "paperclip", { size: 11 }));
    }
    chip.append(
      t("span", att.name, { className: "tray-name" }),
      t("span", fmtSize(att.size), { className: "tray-meta" }),
    );
    if (att.uploading) {
      chip.append(t("span", "上传中…", { className: "tray-uploading" }));
    } else if (att.savedPath !== null) {
      chip.append(t("span", "已保存", { className: "tray-saved" }));
    }
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "tray-rm";
    rm.textContent = "×";
    rm.title = "移除附件";
    rm.addEventListener("click", () => {
      const list = page.drawerAttachmentsBySeat.get(key) ?? [];
      const next = list.filter((a) => a.id !== att.id);
      if (next.length === 0) page.drawerAttachmentsBySeat.delete(key);
      else page.drawerAttachmentsBySeat.set(key, next);
      renderDrawerAttachTray();
    });
    chip.append(rm);
    tray.append(chip);
  }
}

/** @param {FileList | File[]} files */
async function addDrawerFiles(files) {
  if (!page.queueSeat) return;
  const list = Array.from(files);
  if (list.length === 0) return;
  const key = drawerAttachKey();
  const cur = page.drawerAttachmentsBySeat.get(key) ?? [];
  for (const file of list) {
    const item = await createAttachmentItem(file, "datt", () => renderDrawerAttachTray());
    cur.push(item);
  }
  page.drawerAttachmentsBySeat.set(key, cur);
  renderDrawerAttachTray();
}

async function sendFromDrawerComposer() {
  if (page.sending.drawer) return;
  const seat = page.queueSeat;
  const line = page.line ?? "";
  if (!seat || !line) return;
  const inp = /** @type {HTMLTextAreaElement | null} */ (
    document.getElementById("drawer-compose-input")
  );
  const sendBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("drawer-compose-send")
  );
  const nowChk = /** @type {HTMLInputElement | null} */ (
    document.getElementById("drawer-compose-now")
  );
  if (inp === null) return;
  const key = drawerAttachKey(line, seat);
  const staged = [...(page.drawerAttachmentsBySeat.get(key) ?? [])];
  const rawBody = inp.value.trim();
  if (!rawBody && staged.length === 0) {
    triggerShake(el("drawer-composer"));
    inp.focus();
    return;
  }
  const mode = nowChk?.checked ? "now" : "turn";
  page.sending.drawer = true;
  if (sendBtn !== null) sendBtn.disabled = true;
  try {
    const builtAtt = await buildAttachmentsPayload(rawBody, staged);
    const finalBody = applySquadContextFollowupDelta(line, seat, builtAtt.body);
    const r = await ask(
      "msg.publish",
      {
        subject: `seat.${seat}`,
        body: finalBody,
        mode,
        ...(builtAtt.attachmentsMeta.length > 0 ? { attachments: builtAtt.attachmentsMeta } : {}),
      },
      line,
    );
    if (!r.ok) {
      showReceipt(`派发失败：${r.error.code}`, true);
      return;
    }
    const label = seatTitle(page.status.objects.get(seat), seat) ?? `@${seat}`;
    inp.value = "";
    page.drawerAttachmentsBySeat.delete(key);
    renderDrawerAttachTray();
    if (sendBtn !== null) {
      morphButtonInPlace(sendBtn, [iconEl(document, "check", { size: 12 }), t("span", "已追加")], {
        morphClass: "is-morphed-gold",
        revertMs: 900,
      });
    }
    showReceipt(
      staged.length > 0
        ? `已向「${label}」追加任务（含 ${staged.length} 个附件）`
        : `已向「${label}」直接追加任务`,
    );
    void loadQueue();
    page.statusRev++;
    draw();
  } finally {
    page.sending.drawer = false;
    if (sendBtn !== null) sendBtn.disabled = false;
  }
}

/** 2-way Sync Archive for a single seat (Batolin <-> Antigravity IDE <-> backend state) with 4s ⌘Z Undo.
 * @param {string} seat @param {string} line @param {HTMLButtonElement | null} [btn] */
function archiveSeat(seat, line, btn = null) {
  const targetLine = line || page.line || "";
  const snapObjs =
    targetLine === page.line
      ? page.status.objects
      : (page.allLines.get(targetLine)?.objects ?? new Map());
  const lineRules =
    targetLine === page.line ? page.rules : (page.allLines.get(targetLine)?.rules ?? null);
  const hub = hubOfRules(lineRules);
  if (hub !== null && seat === hub) {
    const msg = "总控调度中枢不可归档";
    if (isOverlaySurface) showOverlayToast(msg);
    else showReceipt(msg, true);
    return;
  }
  const seatObj = snapObjs.get(seat);
  const st = stateClass(seatObj?.["state"]);
  if (st === "blocked") {
    const msg = "该会话尚有未决待拍板项，请先处理后再归档";
    if (isOverlaySurface) showOverlayToast(msg);
    else showReceipt(msg, true);
    return;
  }
  const label = seatTitle(seatObj, seat) ?? `@${seat}`;
  const optKey = `${targetLine}|${seat}`;
  if (btn !== null) btn.disabled = true;
  page.optimisticArchived.add(optKey);
  if (page.drawerOpen && page.queueSeat === seat) closeDrawer();
  if (isOverlaySurface) renderOverlayShell(true);
  else draw();

  queueUndoableAction({
    label:
      st === "working"
        ? `即将归档运行中会话「${label}」（同步 IDE）`
        : `即将归档会话「${label}」（同步 IDE · 退出自动调度）`,
    commitLabel: "立即归档",
    delayMs: 4000,
    commit: async () => {
      const r = await ask("seat.stop", { seat }, targetLine);
      page.optimisticArchived.delete(optKey);
      if (!r.ok) {
        const msg =
          r.error.code === "has_pending_approval"
            ? "归档拦截：该会话存在未决待拍板项"
            : `归档失败：${r.error.code}`;
        if (isOverlaySurface) showOverlayToast(msg);
        else showReceipt(msg, true);
      } else {
        if (page.demo && seatObj !== undefined) {
          const targetMap =
            targetLine === page.line
              ? page.status.objects
              : (page.allLines.get(targetLine)?.objects ?? null);
          const prevSig = /** @type {Record<string, unknown>} */ (seatObj["signals"] ?? {});
          targetMap?.set(seat, {
            ...seatObj,
            state: "stopped",
            signals: { ...prevSig, archived: true, archived_at: new Date().toISOString() },
          });
          if (targetLine === page.line) page.statusRev++;
        }
        recordDecisionHistory(page.decisionHistory, {
          kind: "snooze",
          line: targetLine,
          seat,
          summary: `归档会话「${label}」（同步 IDE）`,
        });
        syncHistoryDot();
        if (isOverlaySurface) showOverlayToast(`已归档「${label}」`);
        else showReceipt(`已归档会话「${label}」（随时可在已归档区一键恢复）`);
      }
      if (isOverlaySurface) renderOverlayShell(true);
      else draw();
    },
    cancel: () => {
      page.optimisticArchived.delete(optKey);
      if (btn !== null) btn.disabled = false;
      if (isOverlaySurface) renderOverlayShell(true);
      else draw();
    },
  });
}

/** 1-click Restore / Unarchive for a single seat (syncs Antigravity IDE archived=false + backend state).
 * @param {string} seat @param {string} line @param {HTMLButtonElement | null} [btn] */
async function restoreSeat(seat, line, btn = null) {
  const targetLine = line || page.line || "";
  const snapObjs =
    targetLine === page.line
      ? page.status.objects
      : (page.allLines.get(targetLine)?.objects ?? new Map());
  const seatObj = snapObjs.get(seat);
  const label = seatTitle(seatObj, seat) ?? `@${seat}`;
  page.optimisticArchived.delete(`${targetLine}|${seat}`);
  if (btn !== null) btn.disabled = true;
  try {
    const r = await ask("seat.start", { seat }, targetLine);
    if (!r.ok && !page.demo) {
      const msg = `恢复失败：${r.error.code}`;
      if (isOverlaySurface) showOverlayToast(msg);
      else showReceipt(msg, true);
      return;
    }
    if (page.demo && seatObj !== undefined) {
      const targetMap =
        targetLine === page.line
          ? page.status.objects
          : (page.allLines.get(targetLine)?.objects ?? null);
      const prevSig = { .../** @type {Record<string, unknown>} */ (seatObj["signals"] ?? {}) };
      delete prevSig["archived"];
      delete prevSig["archived_at"];
      targetMap?.set(seat, { ...seatObj, state: "idle", signals: prevSig });
      if (targetLine === page.line) page.statusRev++;
    }
    recordDecisionHistory(page.decisionHistory, {
      kind: "recover",
      line: targetLine,
      seat,
      summary: `恢复归档会话「${label}」`,
    });
    syncHistoryDot();
    if (isOverlaySurface) {
      showOverlayToast(`已恢复会话「${label}」`);
      renderOverlayShell(true);
    } else {
      showReceipt(`已恢复会话「${label}」`);
      if (page.drawerOpen && page.queueSeat === seat) renderSeatDrawer();
      draw();
    }
  } finally {
    if (btn !== null) btn.disabled = false;
  }
}

// --- 0034 / #383 Decision Inbox Confirmation Sheet (Proof of Presence) -------------------------

function visibleDecisionInbox() {
  const nowMs = Date.now();
  return {
    rev: page.inbox.rev,
    proposals: page.inbox.proposals.filter(
      (p) =>
        !page.resolvedProposalIds.has(p.proposal_id) &&
        !isSnoozed(page.snoozedUntil, `proposal|${p.proposal_id}`, nowMs),
    ),
    joins: page.inbox.joins.filter(
      (j) =>
        !page.resolvedJoinIndices.has(j.index) &&
        !isSnoozed(page.snoozedUntil, `join|${j.index}`, nowMs),
    ),
  };
}

/** Keeps overlay body state aligned with modal sheet visibility so `.ov-vessel` never peeks behind it. */
function syncOverlaySheetBodyClass() {
  if (!isOverlaySurface) return;
  const open =
    page.activeProposal !== null ||
    page.activeJoin !== null ||
    page.activeDecision !== null ||
    page.activeSpawn !== null ||
    page.activeOrgModal !== null ||
    page.artifactLightbox !== null;
  document.body.classList.toggle("has-ov-sheet", open);
}

/** Moves focus off background inputs/buttons onto `#proposal-sheet` so `1`–`9`, `Enter`, and `⌘Z` always work. */
function focusModalSheet() {
  const sheet = el("proposal-sheet");
  sheet.tabIndex = -1;
  const active = document.activeElement;
  if (active instanceof HTMLElement && !sheet.contains(active)) {
    active.blur();
  }
  requestAnimationFrame(() => {
    if (!sheet.hidden && !sheet.contains(document.activeElement)) {
      sheet.focus({ preventScroll: true });
    }
  });
}

/**
 * Smart 1-click Triage opener: when only 1 pending item exists across all lines and it has
 * a direct sheet/action (multi-option decision / governance proposal / device join), jump straight
 * into that sheet without forcing an intermediate 1-item wrapper dock click.
 * @param {{ forceOpen?: boolean }} [opts]
 */
function toggleTriageOrDirectOpen(opts = {}) {
  const pillEl = el("triage-dock").querySelector(".triage-pill");
  const opening = opts.forceOpen === true ? true : !page.triageOpen;
  if (!opening) {
    page.triageOpen = false;
    el("triage-dock").removeAttribute("data-sig");
    draw();
    return;
  }

  const hidden = effectiveHiddenAlertKeys();
  const items = attentionItems(
    page.status.objects,
    page.threads,
    page.localDevice,
    page.priorityOverrides,
  ).filter((it) => !hidden.has(it.key));
  const gov = visibleDecisionInbox();
  const other = collectOtherLineBlockers();
  const totalAll = items.length + gov.proposals.length + gov.joins.length + other.length;

  if (totalAll === 1) {
    const onlyItem = items[0];
    if (onlyItem?.question !== undefined && onlyItem.question.optionItems.length > 0) {
      openDecisionSheet({
        key: onlyItem.key,
        line: page.line ?? "",
        seat: onlyItem.seat ?? onlyItem.title.split(" · ")[0] ?? "",
        priority: onlyItem.priority,
        title: onlyItem.question.title ?? onlyItem.detail ?? onlyItem.title,
        detail: onlyItem.question.detail ?? onlyItem.question.text ?? onlyItem.detail,
        ...(onlyItem.threadId !== undefined ? { threadId: onlyItem.threadId } : {}),
        question: onlyItem.question,
      });
      return;
    }
    const onlyProposal = gov.proposals[0];
    if (onlyProposal !== undefined) {
      openProposalSheet(onlyProposal);
      return;
    }
    const onlyJoin = gov.joins[0];
    if (onlyJoin !== undefined) {
      openJoinSheet(onlyJoin);
      return;
    }
  }

  page.triageOpen = true;
  el("triage-dock").removeAttribute("data-sig");
  draw();
  if (pillEl !== null) {
    const stack = /** @type {HTMLElement | null} */ (
      el("triage-dock").querySelector(".triage-stack")
    );
    if (stack !== null) morphSurfaceWithTrigger(pillEl, stack, false);
  }
  if (items.length === 1 && (items[0]?.kind === "question" || items[0]?.kind === "person_msg")) {
    requestAnimationFrame(() => {
      const inp = /** @type {HTMLInputElement | null} */ (
        el("triage-dock").querySelector(".tr-reply-input")
      );
      inp?.focus();
    });
  }
}

/** @param {import("./threads.js").DecisionProposal} p */
function openProposalSheet(p) {
  lastFocusBeforeSheet = captureFocusTarget();
  closeEntryPopover();
  closePopover();
  hideTooltips();
  page.activeProposal = p;
  page.activeJoin = null;
  page.activeDecision = null;
  page.activeSpawn = null;
  page.activeOrgModal = null;
  syncOverlaySheetBodyClass();
  showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  renderProposalSheet();
  focusModalSheet();
}

/** @param {import("./threads.js").DecisionJoin} j */
function openJoinSheet(j) {
  lastFocusBeforeSheet = captureFocusTarget();
  closeEntryPopover();
  closePopover();
  hideTooltips();
  page.activeJoin = j;
  page.activeProposal = null;
  page.activeDecision = null;
  page.activeSpawn = null;
  page.activeOrgModal = null;
  syncOverlaySheetBodyClass();
  showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  renderProposalSheet();
  focusModalSheet();
}

/**
 * Opens the High-Context Multi-Option Decision Sheet (built on 0038 `signals.question.options`).
 * Works seamlessly in BOTH the full Web App and the Desktop `⌥B` Overlay!
 * @param {{ key: string, overlayKey?: string, line: string, seat: string, priority: "P0" | "P1" | "P2", title: string, detail: string, threadId?: string, question: import("./graph.js").SeatQuestion }} dec
 */
function openDecisionSheet(dec) {
  lastFocusBeforeSheet = captureFocusTarget();
  closeAllTopPopovers();
  hideTooltips();
  page.activeDecision = dec;
  page.activeProposal = null;
  page.activeJoin = null;
  page.activeSpawn = null;
  page.activeOrgModal = null;
  page.decisionCtxExpanded = false;
  const recIdx = dec.question.optionItems.findIndex((o) => o.recommended);
  page.decisionSelectedOpt = Math.max(recIdx, 0);
  syncOverlaySheetBodyClass();
  showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  renderProposalSheet();
  focusModalSheet();
}

/** Collects the ordered queue of all actionable multi-option decisions for Inbox-Zero rapid triage. */
function collectActionableDecisionQueue() {
  /** @type {NonNullable<typeof page.activeDecision>[]} */
  const queue = [];
  if (isOverlaySurface) {
    for (const b of overlayCtrl.collectData().blockers) {
      if (b.question !== undefined && b.question.optionItems.length > 0) {
        queue.push({
          key: b.key,
          overlayKey: b.key,
          line: b.line,
          seat: b.seat,
          priority: b.priority,
          title: b.question.title ?? b.detail,
          detail: b.question.detail ?? b.question.text ?? b.detail,
          ...(b.threadId !== undefined ? { threadId: b.threadId } : {}),
          question: b.question,
        });
      }
    }
    return queue;
  }
  const hidden = effectiveHiddenAlertKeys();
  const items = attentionItems(
    page.status.objects,
    page.threads,
    page.localDevice,
    page.priorityOverrides,
  );
  for (const it of items) {
    if (hidden.has(it.key)) continue;
    if (it.question !== undefined && it.question.optionItems.length > 0) {
      queue.push({
        key: it.key,
        line: page.line ?? "",
        seat: it.seat ?? it.title.split(" · ")[0] ?? "",
        priority: it.priority,
        title: it.question.title ?? it.detail ?? it.title,
        detail: it.question.detail ?? it.question.text ?? it.detail,
        ...(it.threadId !== undefined ? { threadId: it.threadId } : {}),
        question: it.question,
      });
    }
  }
  return queue;
}

/** Steps left/right through the Rapid Triage Queue (`ArrowLeft` / `ArrowRight` or clicking progress dots).
 * @param {number} delta */
function stepDecisionQueue(delta) {
  const cur = page.activeDecision;
  if (cur === null) return;
  const q = collectActionableDecisionQueue();
  if (q.length <= 1) return;
  const idx = q.findIndex((x) => x.key === cur.key);
  const base = Math.max(idx, 0);
  const next = q[(base + delta + q.length) % q.length];
  if (next !== undefined) openDecisionSheet(next);
}

/**
 * Opens the "+ 新建 Agent" modal sheet (powered by 0031 wildcard seat pools, with honest
 * setup guide when a live daemon has not yet declared a wildcard prefix).
 * @param {{ line?: string, device?: string | null, remote?: boolean | null, triggerEl?: Element | null }} [opts]
 */
function openSpawnAgentSheet(opts = {}) {
  lastFocusBeforeSheet =
    opts.triggerEl instanceof HTMLElement ? opts.triggerEl : captureFocusTarget();
  closeEntryPopover();
  closePopover();
  hideTooltips();
  if (!isOverlaySurface && page.triageOpen) {
    page.triageOpen = false;
    el("triage-dock").removeAttribute("data-sig");
  }
  const targetLine = opts.line ?? page.line ?? page.lineOrder[0] ?? "default";
  const pools = wildcardsForLine(targetLine).filter((p) => p.hold !== "refused");
  let chosen = pools[0] ?? null;
  if (opts.device) {
    const devMatch = pools.find((p) => p.deviceName === opts.device);
    if (devMatch !== undefined) chosen = devMatch;
  } else if (opts.remote === true) {
    const remMatch = pools.find((p) => p.remote);
    if (remMatch !== undefined) chosen = remMatch;
  } else if (opts.remote === false) {
    const locMatch = pools.find((p) => !p.remote);
    if (locMatch !== undefined) chosen = locMatch;
  }
  const snapObjs =
    targetLine === page.line
      ? page.status.objects
      : (page.allLines.get(targetLine)?.objects ?? new Map());
  const existing = [...snapObjs.values()].filter(isSeat).map((o) => String(o["seat"]));
  const autoName = chosen !== null ? nextWildcardSeatName(chosen, existing) : null;
  const suffix = chosen !== null && autoName !== null ? autoName.slice(chosen.prefix.length) : "1";
  page.activeSpawn = {
    line: targetLine,
    poolPrefix: chosen?.prefix ?? "",
    suffix,
    prompt: "",
    deviceHint: opts.device ?? null,
    remoteHint: opts.remote ?? null,
  };
  page.activeProposal = null;
  page.activeJoin = null;
  page.activeDecision = null;
  page.activeOrgModal = null;
  syncOverlaySheetBodyClass();
  showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  renderProposalSheet();
}

function closeProposalSheet() {
  const passEl = /** @type {HTMLInputElement | null} */ (
    document.getElementById("prop-passphrase")
  );
  if (passEl !== null) passEl.value = "";
  page.activeProposal = null;
  page.activeJoin = null;
  page.activeDecision = null;
  page.activeSpawn = null;
  page.activeOrgModal = null;
  syncOverlaySheetBodyClass();
  hideOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  const prev = lastFocusBeforeSheet;
  lastFocusBeforeSheet = null;
  restoreFocusTarget(prev);
  if (isOverlaySurface) requestAnimationFrame(() => renderOverlayShell(true));
}

/** Opens the Project (L1) / Squad (L2) organization modal sheet inside `#proposal-sheet`.
 * @param {NonNullable<typeof page.activeOrgModal>} spec */
function openOrgModal(spec) {
  lastFocusBeforeSheet = captureFocusTarget();
  closeAllTopPopovers();
  hideTooltips();
  page.activeOrgModal = spec;
  page.activeProposal = null;
  page.activeJoin = null;
  page.activeDecision = null;
  page.activeSpawn = null;
  syncOverlaySheetBodyClass();
  showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  renderProposalSheet();
}

const ORG_SWATCHES = [
  { id: "sky", label: "天青", hex: "#0ea5e9" },
  { id: "gold", label: "暖金", hex: "#f5b82e" },
  { id: "emerald", label: "翠绿", hex: "#10b981" },
  { id: "violet", label: "紫晶", hex: "#8b5cf6" },
  { id: "coral", label: "珊瑚", hex: "#f97316" },
  { id: "slate", label: "石板", hex: "#64748b" },
];

/** Renders the Create/Edit Project, Create/Edit Squad, or Import Seats modal sheet.
 * @param {HTMLElement} sheet @param {NonNullable<typeof page.activeOrgModal>} spec */
function renderOrgModalSheet(sheet, spec) {
  const targetLine = spec.line ?? page.line ?? page.lineOrder[0] ?? "default";
  const projMeta = projectMetaFor(targetLine);
  const existingSq =
    spec.squadId !== undefined
      ? (projMeta.squads.find((s) => s.id === spec.squadId) ?? null)
      : null;

  const head = document.createElement("div");
  head.className = "prop-head";
  const headInfo = document.createElement("div");
  const isCleanOrgForm =
    spec.kind === "squad-create" ||
    spec.kind === "squad-edit" ||
    spec.kind === "project-create" ||
    spec.kind === "project-edit" ||
    spec.kind === "import-seats";
  const eyebrowTxt = spec.kind === "seat-sync-close" ? `临时协同收尾 · ${projMeta.name}` : "";
  const titleTxt =
    spec.kind === "project-create"
      ? "新建大项目"
      : spec.kind === "project-edit"
        ? "大项目设置"
        : spec.kind === "squad-create"
          ? "新建小团队"
          : spec.kind === "squad-edit"
            ? "小团队设置"
            : spec.kind === "seat-sync-close"
              ? `同步并封存「${spec.seat ? (seatTitle(page.status.objects.get(spec.seat), spec.seat) ?? `@${spec.seat}`) : ""}」`
              : "调入席位";
  const titleEl = document.createElement("h2");
  titleEl.className = "prop-title";
  /** @type {HTMLSpanElement | null} */
  let headColorDot = null;
  if (spec.kind === "seat-sync-close") {
    titleEl.append(rescueFlameEl(document, { size: 18 }), t("span", ` ${titleTxt}`));
    headInfo.append(t("p", eyebrowTxt, { className: "eyebrow" }), titleEl);
  } else if (isCleanOrgForm) {
    titleEl.classList.add("org-head-title-row");
    if (spec.kind !== "import-seats") {
      headColorDot = document.createElement("span");
      headColorDot.className = "org-head-dot";
      titleEl.append(headColorDot);
    }
    titleEl.append(t("span", titleTxt));
    if (spec.kind !== "project-create") {
      titleEl.append(t("span", projMeta.name, { className: "org-head-tag" }));
    }
    headInfo.append(titleEl);
  } else {
    headInfo.append(titleEl);
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 14 }));
  closeBtn.addEventListener("click", closeProposalSheet);
  head.append(headInfo, closeBtn);
  sheet.append(head);

  const form = document.createElement("form");
  form.className = "org-form";

  if (spec.kind === "seat-sync-close" && spec.seat) {
    const closeSeat = spec.seat;
    const lineObjs =
      targetLine === page.line
        ? page.status.objects
        : (page.allLines.get(targetLine)?.objects ?? new Map());
    const closeObj = lineObjs.get(closeSeat);
    const ephMeta = seatEphemeralEffective(closeSeat, closeObj);
    const closeSqId = spec.squadId ?? effectiveSeatSquadId(targetLine, closeSeat, closeObj) ?? "";
    const closeSq = projMeta.squads.find((s) => s.id === closeSqId) ?? {
      id: closeSqId || "squad",
      name: projMeta.name,
    };
    const compBody = seatCompletion(closeObj)?.body ?? "";
    const txLast = normalizeTranscript(
      /** @type {Record<string, unknown> | undefined} */ (closeObj?.["signals"])?.["transcript"],
    )
      .filter((x) => x.kind === "assistant")
      .slice(-1)[0]?.text;
    const initialSummary = extractSyncSummary(compBody || txLast || "");

    const basePeers = closeSqId
      ? collectSquadActivePeers(targetLine, closeSqId, closeSeat)
      : [...lineObjs.values()]
          .filter(
            (o) =>
              isSeat(o) &&
              !isArchivedSeat(o) &&
              String(o["seat"]) !== closeSeat &&
              String(o["seat"]) !== hubOfRules(page.rules),
          )
          .slice(0, 6)
          .map((o) => ({
            seat: String(o["seat"]),
            title: seatTitle(o, String(o["seat"])),
            state: stateClass(o["state"]),
            summary: null,
          }));
    const defaultNotify = new Set(ephMeta?.notifyPeers ?? []);
    // Always include cross-squad or ungrouped rescued peers from `notifyPeers` so closeout can sync back to them!
    const peerBySeat = new Map(basePeers.map((p) => [p.seat, p]));
    for (const np of defaultNotify) {
      if (np === closeSeat || peerBySeat.has(np)) continue;
      const npObj = lineObjs.get(np);
      if (npObj === undefined || !isSeat(npObj) || isArchivedSeat(npObj)) continue;
      peerBySeat.set(np, {
        seat: np,
        title: seatTitle(npObj, np),
        state: stateClass(npObj["state"]),
        summary: null,
      });
    }
    const peers = [...peerBySeat.values()];
    if (defaultNotify.size === 0) {
      for (const p of peers) {
        if (p.state === "working") defaultNotify.add(p.seat);
      }
    }
    const checkedPeers = new Set(defaultNotify);

    const sumField = document.createElement("div");
    sumField.className = "org-field";
    sumField.append(
      t("span", "SYNC 同步摘要（自动提取，发送前可微调）", { className: "org-field-lbl" }),
    );
    const sumTa = document.createElement("textarea");
    sumTa.className = "sq-brief-ta";
    sumTa.rows = 4;
    sumTa.value = initialSummary;
    sumTa.placeholder = "- 产出结果与产物路径\n- 已更新的共享台账记录 ID\n- 遗留待办";
    sumField.append(sumTa);
    form.append(sumField);

    const peerField = document.createElement("div");
    peerField.className = "org-field";
    peerField.append(
      t("span", "排队知会同组同伴（非打断 turn 模式，空闲自动吸收）", {
        className: "org-field-lbl",
      }),
    );
    const pList = document.createElement("div");
    if (peers.length === 0) {
      pList.className = "org-seat-empty";
      pList.append(t("p", "组内暂无其他常驻同伴，将直接封存此临时会话。", { className: "hint" }));
    } else {
      pList.className = "org-seat-grid";
      for (const p of peers) {
        const isChecked = checkedPeers.has(p.seat);
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `org-seat-chip${isChecked ? " is-on" : ""}`;
        const avWrap = document.createElement("span");
        avWrap.className = "org-seat-chip-av";
        avWrap.append(
          createAvatarMedallion(
            document,
            getSeatAvatar(p.seat, { line: targetLine, title: p.title, isHub: false }),
            { size: 24 },
          ),
        );
        const info = document.createElement("span");
        info.className = "org-seat-chip-body";
        info.append(
          t("span", p.title || `@${p.seat}`, { className: "org-seat-chip-name" }),
          t("span", `${SEAT_STATE_TEXT[p.state] ?? p.state} · @${p.seat}`, {
            className: "org-seat-chip-sub",
          }),
        );
        const chk = document.createElement("span");
        chk.className = "org-seat-chip-chk";
        chk.append(iconEl(document, "check", { size: 10 }));
        chip.append(avWrap, info, chk);
        chip.addEventListener("click", () => {
          if (checkedPeers.has(p.seat)) checkedPeers.delete(p.seat);
          else checkedPeers.add(p.seat);
          chip.classList.toggle("is-on", checkedPeers.has(p.seat));
        });
        pList.append(chip);
      }
    }
    peerField.append(pList);
    form.append(peerField);

    const foot = document.createElement("div");
    foot.className = "prop-foot";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = "取消";
    cancelBtn.addEventListener("click", closeProposalSheet);
    const goBtn = document.createElement("button");
    goBtn.type = "submit";
    goBtn.className = "btn-rescue";
    goBtn.append(iconEl(document, "send", { size: 11 }), t("span", "确认同步并封存"));
    foot.append(cancelBtn, goBtn);
    form.append(foot);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      goBtn.disabled = true;
      try {
        const summaryTxt = sumTa.value.trim();
        let sentCount = 0;
        if (checkedPeers.size > 0 && summaryTxt !== "") {
          const noticeBody = buildPeerSyncNotice({
            squad: { id: closeSq.id, name: closeSq.name },
            fromSeat: closeSeat,
            taskTitle: ephMeta?.taskTitle ?? seatTitle(closeObj, closeSeat),
            summary: summaryTxt,
          });
          for (const pSeat of checkedPeers) {
            const res = await ask(
              "msg.publish",
              { subject: `seat.${pSeat}`, body: noticeBody, mode: "turn" },
              targetLine,
            );
            if (res.ok) sentCount += 1;
          }
        }
        closeProposalSheet();
        archiveSeat(closeSeat, targetLine);
        if (page.drawerOpen && page.queueSeat === closeSeat) closeSeatDrawer();
        if (sentCount > 0) {
          showReceipt(`已向 ${sentCount} 位同伴排队投递 SYNC 知会，并封存 @${closeSeat}`);
        }
      } finally {
        goBtn.disabled = false;
      }
    });

    sheet.append(form);
    requestAnimationFrame(() => sumTa.focus());
    return;
  }

  if (spec.kind === "import-seats") {
    const snaps = collectAllLineSnapshots();
    /** @type {{ line: string, lineName: string, seat: string, title: string | null }[]} */
    const candidates = [];
    for (const sn of snaps) {
      if (sn.line === targetLine) continue;
      const hub = hubOfRules(sn.rules);
      const lm = projectMetaFor(sn.line);
      for (const o of sn.objects.values()) {
        if (!isSeat(o)) continue;
        const sName = String(o["seat"]);
        if (sName === hub || sName === "router") continue;
        candidates.push({
          line: sn.line,
          lineName: lm.name,
          seat: sName,
          title: seatTitle(o, sName),
        });
      }
    }
    const picked = new Set();
    const listWrap = document.createElement("div");
    listWrap.className = "org-seat-grid";
    if (candidates.length === 0) {
      listWrap.className = "org-seat-empty";
      listWrap.append(t("p", "当前其他项目没有可调入的非总控席位。", { className: "hint" }));
    } else {
      for (const c of candidates) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "org-seat-chip";
        const avWrap = document.createElement("span");
        avWrap.className = "org-seat-chip-av";
        avWrap.append(
          createAvatarMedallion(
            document,
            getSeatAvatar(c.seat, { line: c.line, title: c.title, isHub: false }),
            { size: 24 },
          ),
        );
        const info = document.createElement("span");
        info.className = "org-seat-chip-body";
        info.append(
          t("span", c.title || `@${c.seat}`, { className: "org-seat-chip-name" }),
          t("span", `${c.lineName} · @${c.seat}`, { className: "org-seat-chip-sub" }),
        );
        const chk = document.createElement("span");
        chk.className = "org-seat-chip-chk";
        chk.append(iconEl(document, "check", { size: 10 }));
        chip.append(avWrap, info, chk);
        chip.addEventListener("click", () => {
          if (picked.has(c.seat)) picked.delete(c.seat);
          else picked.add(c.seat);
          chip.classList.toggle("is-on", picked.has(c.seat));
        });
        listWrap.append(chip);
      }
    }
    form.append(listWrap);
    const foot = document.createElement("div");
    foot.className = "prop-foot org-foot";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = "取消";
    cancelBtn.addEventListener("click", closeProposalSheet);
    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "btn-ink sm";
    saveBtn.textContent = "确认调入";
    saveBtn.disabled = candidates.length === 0;
    foot.append(cancelBtn, saveBtn);
    form.append(foot);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (picked.size === 0) {
        closeProposalSheet();
        return;
      }
      saveBtn.disabled = true;
      for (const sName of picked) {
        await mutateWorkspaceOrg("seat.assign", {
          seat: sName,
          target_line: targetLine,
          squad_id: null,
        });
      }
      closeProposalSheet();
    });
    sheet.append(form);
    return;
  }

  let pickedColor =
    spec.kind === "project-edit"
      ? projMeta.color
      : spec.kind === "squad-edit" && existingSq !== null
        ? existingSq.color
        : spec.kind === "project-create"
          ? "emerald"
          : nextSquadColor(targetLine);
  if (headColorDot !== null) headColorDot.style.background = orgColorHex(pickedColor);

  // Unified compact identity bar: Name input (left) + 6 sleek color dot swatches (right)
  const idRow = document.createElement("div");
  idRow.className = "org-identity-row";

  const nameWrap = document.createElement("div");
  nameWrap.className = "org-name-wrap";
  const nameDot = document.createElement("span");
  nameDot.className = "org-name-dot";
  nameDot.style.background = orgColorHex(pickedColor);
  const nameInp = document.createElement("input");
  nameInp.type = "text";
  nameInp.className = "org-name-input";
  nameInp.placeholder = spec.kind.startsWith("project") ? "大项目名称…" : "Unnamed";
  nameInp.value =
    spec.kind === "project-edit"
      ? projMeta.name
      : spec.kind === "squad-edit" && existingSq !== null
        ? existingSq.name
        : spec.kind === "squad-create"
          ? nextUnnamedSquadName(targetLine)
          : "";
  nameWrap.append(nameDot, nameInp);

  const swRow = document.createElement("div");
  swRow.className = "org-dot-row";
  swRow.setAttribute("role", "radiogroup");
  swRow.setAttribute("aria-label", "标识色");
  for (const sw of ORG_SWATCHES) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `org-dot-btn${sw.id === pickedColor ? " is-on" : ""}`;
    b.title = sw.label;
    b.setAttribute("aria-label", sw.label);
    b.style.setProperty("--sw", sw.hex);
    b.addEventListener("click", () => {
      pickedColor = sw.id;
      nameDot.style.background = sw.hex;
      if (headColorDot !== null) headColorDot.style.background = sw.hex;
      for (const sib of swRow.querySelectorAll(".org-dot-btn")) {
        sib.classList.toggle("is-on", sib === b);
      }
    });
    swRow.append(b);
  }
  idRow.append(nameWrap, swRow);
  form.append(idRow);

  // For Project Create/Edit: optional auto-routing rules (workspace paths + title keywords)
  /** @type {HTMLInputElement | null} */
  let projPathsInp = null;
  /** @type {HTMLInputElement | null} */
  let projKeywordsInp = null;
  if (spec.kind === "project-create" || spec.kind === "project-edit") {
    const existingMatch = spec.kind === "project-edit" ? (projMeta.match ?? null) : null;
    const matchSec = document.createElement("div");
    matchSec.className = "org-section sq-moc-section";
    const matchHead = document.createElement("div");
    matchHead.className = "org-section-head";
    const matchTitleWrap = document.createElement("div");
    matchTitleWrap.className = "sq-moc-title-wrap";
    matchTitleWrap.append(
      t("span", "自动归类规则", { className: "org-field-lbl" }),
      t("span", "新会话自动落入本项目", { className: "sq-moc-pill" }),
    );
    matchHead.append(matchTitleWrap);
    matchSec.append(matchHead);

    projPathsInp = document.createElement("input");
    projPathsInp.type = "text";
    projPathsInp.className = "org-input";
    projPathsInp.placeholder = "绑定本地目录（选填，逗号分隔），如 /Users/.../batolin";
    projPathsInp.value = (existingMatch?.paths ?? []).join(", ");

    projKeywordsInp = document.createElement("input");
    projKeywordsInp.type = "text";
    projKeywordsInp.className = "org-input";
    projKeywordsInp.placeholder = "标题关键词（选填，逗号分隔），默认自动匹配项目名前缀";
    projKeywordsInp.value = (existingMatch?.keywords ?? []).join(", ");

    matchSec.append(projPathsInp, projKeywordsInp);
    form.append(matchSec);
  }

  // For Squad Create/Edit: sleek 2-column selectable Avatar Chip Grid (no raw browser checkboxes!)
  /** @type {Set<string>} */
  const checkedSeats = new Set();
  /** @type {Set<string>} */
  const initialMembers = new Set();
  if (spec.kind === "squad-create" || spec.kind === "squad-edit") {
    const lineObjs =
      targetLine === page.line
        ? page.status.objects
        : (page.allLines.get(targetLine)?.objects ?? new Map());
    const hub = hubOfRules(
      targetLine === page.line ? page.rules : (page.allLines.get(targetLine)?.rules ?? null),
    );
    const seatList = [...lineObjs.values()]
      .filter((o) => isSeat(o) && !isArchivedSeat(o) && String(o["seat"]) !== hub)
      .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));

    if (seatList.length > 0) {
      const mSec = document.createElement("div");
      mSec.className = "org-section";
      const mHead = document.createElement("div");
      mHead.className = "org-section-head";
      const countPill = t("span", "", { className: "org-section-count" });
      const syncCount = () => {
        countPill.textContent = `已选 ${checkedSeats.size} / ${seatList.length}`;
      };
      mHead.append(t("span", "成员席位", { className: "org-field-lbl" }), countPill);

      const grid = document.createElement("div");
      grid.className = "org-seat-grid";
      const seatEntries = seatList.map((o) => {
        const sName = String(o["seat"]);
        const sTitle = seatTitle(o, sName);
        const curG = seatGroup(o);
        const preselected =
          spec.kind === "squad-create" &&
          Array.isArray(spec.preselectSeats) &&
          spec.preselectSeats.includes(sName);
        const isInThis =
          preselected ||
          (spec.kind === "squad-edit" &&
            existingSq !== null &&
            (page.localSeatSquadOverrides.has(sName)
              ? page.localSeatSquadOverrides.get(sName) === existingSq.id
              : curG?.id === existingSq.id));
        return { o, sName, sTitle, curG, isInThis };
      });
      seatEntries.sort((a, b) => Number(b.isInThis) - Number(a.isInThis));
      for (const { sName, sTitle, curG, isInThis } of seatEntries) {
        if (isInThis) {
          checkedSeats.add(sName);
          if (spec.kind === "squad-edit") initialMembers.add(sName);
        }

        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `org-seat-chip${isInThis ? " is-on" : ""}`;
        const avWrap = document.createElement("span");
        avWrap.className = "org-seat-chip-av";
        avWrap.append(
          createAvatarMedallion(
            document,
            getSeatAvatar(sName, { line: targetLine, title: sTitle, isHub: false }),
            { size: 24 },
          ),
        );
        const info = document.createElement("span");
        info.className = "org-seat-chip-body";
        const primaryTxt = sTitle || `@${sName}`;
        const subTxt = curG !== null && !isInThis ? `现属 ${curG.name}` : sTitle ? `@${sName}` : "";
        info.append(t("span", primaryTxt, { className: "org-seat-chip-name" }));
        if (subTxt !== "") {
          info.append(
            t("span", subTxt, {
              className: `org-seat-chip-sub${curG !== null && !isInThis ? " is-moved" : ""}`,
            }),
          );
        }
        const chk = document.createElement("span");
        chk.className = "org-seat-chip-chk";
        chk.append(iconEl(document, "check", { size: 10 }));
        chip.append(avWrap, info, chk);
        chip.addEventListener("click", () => {
          if (checkedSeats.has(sName)) checkedSeats.delete(sName);
          else checkedSeats.add(sName);
          chip.classList.toggle("is-on", checkedSeats.has(sName));
          syncCount();
        });
        grid.append(chip);
      }
      syncCount();
      mSec.append(mHead, grid);
      form.append(mSec);
    }
  }

  // De-boxed Airy Squad Shared Context (MOC pointers RO/RW/OUT + pinned brief)
  /** @type {HTMLTextAreaElement | null} */
  let mocBriefTa = null;
  /** @type {{ access: "RO" | "RW" | "OUT", label: string, ref: string }[]} */
  const mocPointers = (existingSq?.context?.pointers ?? []).map((p) => ({ ...p }));
  const initialMocSig = JSON.stringify({
    brief: existingSq?.context?.brief ?? "",
    pointers: existingSq?.context?.pointers ?? [],
  });
  if (spec.kind === "squad-create" || spec.kind === "squad-edit") {
    const mocSec = document.createElement("div");
    mocSec.className = "org-section sq-moc-section";
    const mocHead = document.createElement("div");
    mocHead.className = "org-section-head";
    const mocTitleWrap = document.createElement("div");
    mocTitleWrap.className = "sq-moc-title-wrap";
    mocTitleWrap.append(
      t("span", "共享上下文", { className: "org-field-lbl" }),
      t(
        "span",
        existingSq?.context ? `v${existingSq.context.rev} · 自动注入` : "临时协同自动注入",
        { className: "sq-moc-pill" },
      ),
    );
    const briefCount = t(
      "span",
      `${(existingSq?.context?.brief ?? "").length} / ${SQUAD_BRIEF_MAX_CHARS}`,
      { className: "sq-moc-rev" },
    );
    mocHead.append(mocTitleWrap, briefCount);
    mocSec.append(mocHead);

    mocBriefTa = document.createElement("textarea");
    mocBriefTa.className = "sq-brief-ta";
    mocBriefTa.maxLength = SQUAD_BRIEF_MAX_CHARS;
    mocBriefTa.placeholder =
      "置顶简报（选填）：本组当前目标、红线约束或交付口径，如「本周主推 0.6.0，外发前需确认」…";
    mocBriefTa.value = existingSq?.context?.brief ?? "";
    mocBriefTa.addEventListener("input", () => {
      if (mocBriefTa !== null) {
        briefCount.textContent = `${mocBriefTa.value.length} / ${SQUAD_BRIEF_MAX_CHARS}`;
      }
    });
    mocSec.append(mocBriefTa);

    const ptrList = document.createElement("div");
    ptrList.className = "sq-ptr-list";
    const renderPtrRows = () => {
      ptrList.replaceChildren();
      ptrList.hidden = mocPointers.length === 0;
      mocPointers.forEach((ptr, idx) => {
        const row = document.createElement("div");
        row.className = "sq-ptr-row";
        const accSel = document.createElement("select");
        accSel.className = `sq-ptr-acc is-${ptr.access.toLowerCase()}`;
        for (const [val, lbl] of /** @type {const} */ ([
          ["RO", "RO 只读"],
          ["RW", "RW 台账"],
          ["OUT", "OUT 产物"],
        ])) {
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = lbl;
          opt.selected = ptr.access === val;
          accSel.append(opt);
        }
        accSel.addEventListener("change", () => {
          ptr.access = accSel.value === "RW" ? "RW" : accSel.value === "OUT" ? "OUT" : "RO";
          accSel.className = `sq-ptr-acc is-${ptr.access.toLowerCase()}`;
        });
        const lblInp = document.createElement("input");
        lblInp.type = "text";
        lblInp.className = "sq-ptr-inp";
        lblInp.placeholder = "名称 (MOC)";
        lblInp.value = ptr.label;
        lblInp.addEventListener("input", () => {
          ptr.label = lblInp.value;
        });
        const refInp = document.createElement("input");
        refInp.type = "text";
        refInp.className = "sq-ptr-inp is-mono";
        refInp.placeholder = "/Vault/MOC.md 或 slot=ops-cal";
        refInp.value = ptr.ref;
        refInp.addEventListener("input", () => {
          ptr.ref = refInp.value;
        });
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "sq-ptr-del";
        delBtn.title = "移除指针";
        delBtn.append(iconEl(document, "close", { size: 11 }));
        delBtn.addEventListener("click", () => {
          mocPointers.splice(idx, 1);
          renderPtrRows();
        });
        row.append(accSel, lblInp, refInp, delBtn);
        ptrList.append(row);
      });
    };
    renderPtrRows();

    const addPtrRow = document.createElement("div");
    addPtrRow.className = "sq-ptr-add-row";
    const addPtrBtn = document.createElement("button");
    addPtrBtn.type = "button";
    addPtrBtn.className = "sq-ptr-add";
    addPtrBtn.append(iconEl(document, "plus", { size: 12 }), t("span", "添加共享指针"));
    addPtrBtn.addEventListener("click", () => {
      mocPointers.push({ access: "RO", label: "", ref: "" });
      renderPtrRows();
    });
    addPtrRow.append(
      addPtrBtn,
      t("span", "Obsidian · SaveSlot · 产物目录", { className: "sq-ptr-hint" }),
    );
    mocSec.append(ptrList, addPtrRow);
    form.append(mocSec);
  }

  const foot = document.createElement("div");
  foot.className = "prop-foot org-foot";
  const leftActs = document.createElement("div");
  leftActs.className = "dec-actions";

  const primaryLineId = page.workspaceOrg.projects[0]?.id ?? page.current ?? "default";
  if (spec.kind === "project-edit" && targetLine !== primaryLineId) {
    const delProjBtn = document.createElement("button");
    delProjBtn.type = "button";
    delProjBtn.className = "btn-danger-ghost";
    delProjBtn.textContent = "解散项目";
    delProjBtn.title = "删除该项目星岛，内部席位自动回迁主项目";
    delProjBtn.addEventListener("click", async () => {
      delProjBtn.disabled = true;
      await mutateWorkspaceOrg("project.delete", { line: targetLine });
      closeProposalSheet();
    });
    leftActs.append(delProjBtn);
  } else if (spec.kind === "squad-edit" && existingSq !== null) {
    const delSqBtn = document.createElement("button");
    delSqBtn.type = "button";
    delSqBtn.className = "btn-danger-ghost";
    delSqBtn.textContent = "解散小组";
    delSqBtn.addEventListener("click", async () => {
      delSqBtn.disabled = true;
      closeProposalSheet();
      await deleteSquadInPlace(targetLine, existingSq.id);
    });
    leftActs.append(delSqBtn);
  }

  const rightActs = document.createElement("div");
  rightActs.className = "dec-actions";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn-subtle sm";
  cancelBtn.textContent = "取消";
  cancelBtn.addEventListener("click", closeProposalSheet);
  const submitBtn = document.createElement("button");
  submitBtn.type = "submit";
  submitBtn.className = "btn-ink sm";
  submitBtn.textContent =
    spec.kind === "project-create"
      ? "创建项目"
      : spec.kind === "squad-create"
        ? "创建小组"
        : "保存";
  rightActs.append(cancelBtn, submitBtn);
  foot.append(leftActs, rightActs);
  form.append(foot);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawNm = nameInp.value.trim();
    const nm =
      rawNm !== "" ? rawNm : spec.kind === "squad-create" ? nextUnnamedSquadName(targetLine) : "";
    if (!nm) {
      triggerShake(nameInp);
      nameInp.focus();
      return;
    }
    submitBtn.disabled = true;
    try {
      const parseProjMatch = () => {
        const paths = (projPathsInp?.value ?? "")
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean);
        const keywords = (projKeywordsInp?.value ?? "")
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter(Boolean);
        const prevAgy = spec.kind === "project-edit" ? (projMeta.match?.agyProjectId ?? "") : "";
        if (paths.length === 0 && keywords.length === 0 && prevAgy === "") return null;
        return {
          ...(paths.length > 0 ? { paths } : {}),
          ...(keywords.length > 0 ? { keywords } : {}),
          ...(prevAgy !== "" ? { agyProjectId: prevAgy } : {}),
        };
      };
      if (spec.kind === "project-create") {
        const match = parseProjMatch();
        const res = await mutateWorkspaceOrg("project.create", {
          name: nm,
          color: pickedColor,
          ...(match !== null ? { match } : {}),
        });
        if (res.ok) {
          closeProposalSheet();
          showLiveNudge({
            tone: "done",
            priority: "完成",
            seat: "",
            title: `已创建大项目「${nm}」`,
            sub: "匹配的 Antigravity 新会话将自动归入该星岛，也可直接按 ⌘K 新建会话",
            drainMs: 2800,
          });
        }
      } else if (spec.kind === "project-edit") {
        const match = parseProjMatch();
        await mutateWorkspaceOrg("project.update", {
          line: targetLine,
          name: nm,
          color: pickedColor,
          match,
        });
        closeProposalSheet();
      } else if (spec.kind === "squad-create") {
        const snap = targetLine === page.line ? snapshotCanvasPositions(lastLayout) : null;
        const nextCtx = normalizeSquadContext({
          rev: 1,
          brief: mocBriefTa?.value ?? "",
          pointers: mocPointers,
        });
        page.isInteracting = true;
        try {
          const res = await mutateWorkspaceOrg(
            "squad.create",
            {
              line: targetLine,
              name: nm,
              color: pickedColor,
              ...(nextCtx !== null ? { context: nextCtx } : {}),
            },
            { deferRefresh: true },
          );
          const newSq = /** @type {{ id?: string } | undefined} */ (res.result?.["squad"]);
          if (res.ok && newSq?.id) {
            const packedList = [...checkedSeats];
            for (const sName of packedList) {
              await mutateWorkspaceOrg(
                "seat.assign",
                {
                  seat: sName,
                  line: targetLine,
                  target_line: targetLine,
                  squad_id: newSq.id,
                },
                { deferRefresh: true },
              );
            }
            await syncWorkspaceOrgAfterBatch();
            if (snap !== null && targetLine === page.line) {
              reconcileCanvasPositionsInPlace(targetLine, snap, {
                id: newSq.id,
                seats: packedList,
              });
            }
            if (page.selectedNodes.size > 0) {
              page.selectedNodes.clear();
              syncSelectionBadge();
            }
            closeProposalSheet();
          }
        } finally {
          page.isInteracting = false;
          page.pendingDraw = false;
          renderAll();
        }
      } else if (spec.kind === "squad-edit" && existingSq !== null) {
        const cleanedPtrs = mocPointers
          .map((p) => ({ access: p.access, label: p.label.trim(), ref: p.ref.trim() }))
          .filter((p) => p.ref !== "");
        const trimmedBrief = (mocBriefTa?.value ?? "").trim().slice(0, SQUAD_BRIEF_MAX_CHARS);
        const curMocSig = JSON.stringify({ brief: trimmedBrief, pointers: cleanedPtrs });
        const prevRev = existingSq.context?.rev ?? 0;
        const nextRev = curMocSig !== initialMocSig ? prevRev + 1 : Math.max(1, prevRev);
        const nextCtx = normalizeSquadContext({
          rev: nextRev,
          brief: trimmedBrief,
          pointers: cleanedPtrs,
        });
        await mutateWorkspaceOrg("squad.update", {
          line: targetLine,
          squad_id: existingSq.id,
          name: nm,
          color: pickedColor,
          context: nextCtx,
        });
        const offsets = currentNodeOffsets();
        let movedAny = false;
        for (const sName of checkedSeats) {
          if (!initialMembers.has(sName)) {
            offsets.delete(sName);
            movedAny = true;
            await mutateWorkspaceOrg("seat.assign", {
              seat: sName,
              line: targetLine,
              target_line: targetLine,
              squad_id: existingSq.id,
            });
          }
        }
        for (const sName of initialMembers) {
          if (!checkedSeats.has(sName)) {
            offsets.delete(sName);
            movedAny = true;
            await mutateWorkspaceOrg("seat.assign", {
              seat: sName,
              line: targetLine,
              target_line: targetLine,
              squad_id: null,
            });
          }
        }
        if (movedAny) persistNodeOffsets();
        closeProposalSheet();
      }
    } finally {
      submitBtn.disabled = false;
    }
  });

  sheet.append(form);
  requestAnimationFrame(() => {
    nameInp.focus();
    if (spec.kind === "squad-create") nameInp.select();
  });
}

function renderProposalSheet() {
  const sheet = el("proposal-sheet");
  sheet.classList.remove("has-dec-scroll");
  sheet.scrollTop = 0;
  sheet.replaceChildren();
  const orgSpec = page.activeOrgModal;
  if (orgSpec !== null) {
    renderOrgModalSheet(sheet, orgSpec);
    if (isOverlaySurface) requestAnimationFrame(() => renderOverlayShell(true));
    return;
  }
  const sp = page.activeSpawn;
  if (sp !== null) {
    renderSpawnAgentSheet(sheet, sp);
    if (isOverlaySurface) requestAnimationFrame(() => renderOverlayShell(true));
    return;
  }
  const d = page.activeDecision;
  if (d !== null) {
    renderMultiOptionDecisionSheet(sheet, d);
    if (isOverlaySurface) requestAnimationFrame(() => renderOverlayShell(true));
    return;
  }
  const p = page.activeProposal;
  const j = page.activeJoin;
  if (p === null && j === null) return;

  const head = document.createElement("div");
  head.className = "prop-head";
  const headInfo = document.createElement("div");
  headInfo.append(
    t("p", p !== null ? `0034 治理提案 · ${p.kind}` : `0034 设备接入 · #${j?.index ?? 0}`, {
      className: "eyebrow",
    }),
    t(
      "h2",
      p !== null ? p.title : `${j?.rejoin ? "重连设备" : "新设备加入"}：${j?.device_name ?? ""}`,
      { className: "prop-title" },
    ),
  );
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 14 }));
  closeBtn.addEventListener("click", closeProposalSheet);
  head.append(headInfo, closeBtn);
  sheet.append(head);

  if (p !== null) {
    if (p.widens.length > 0) {
      const wBox = document.createElement("div");
      wBox.className = "prop-widens";
      const wHead = document.createElement("div");
      wHead.className = "prop-widens-head";
      wHead.append(
        iconEl(document, "alert", { size: 12 }),
        t("span", `可能放宽权限的改动 (${p.widens.length}) — 请逐条核对`),
      );
      const ul = document.createElement("ul");
      for (const line of p.widens) ul.append(t("li", line));
      wBox.append(wHead, ul);
      sheet.append(wBox);
    }

    if (p.lines.length > 0) {
      const lBox = document.createElement("div");
      lBox.className = "prop-lines";
      lBox.append(t("span", "提案摘要", { className: "drawer-subhead" }));
      const ul = document.createElement("ul");
      for (const line of p.lines) ul.append(t("li", line));
      lBox.append(ul);
      sheet.append(lBox);
    }

    const hashRow = document.createElement("div");
    hashRow.className = "prop-hash";
    hashRow.title = p.content_sha256 || "pending hash";
    hashRow.append(
      iconEl(document, "lock", { size: 11 }),
      t(
        "span",
        `content_sha256: ${p.content_sha256 ? `${p.content_sha256.slice(0, 18)}…` : "未提供"}${p.expires_at ? ` · 过期 ${p.expires_at.slice(11, 16)}` : ""}`,
      ),
    );
    sheet.append(hashRow);

    const errP = t("p", "", { className: "prop-err" });
    errP.hidden = true;

    const form = document.createElement("form");
    form.className = "prop-proof";
    if (p.may_confirm) {
      const pass = document.createElement("input");
      pass.id = "prop-passphrase";
      pass.type = "password";
      pass.autocomplete = "off";
      pass.className = "prop-pass";
      pass.placeholder = "输入本机确认口令（仅用于本次签名，不留存）";
      form.append(pass);

      const foot = document.createElement("div");
      foot.className = "prop-foot";
      const rejectBtn = document.createElement("button");
      rejectBtn.type = "button";
      rejectBtn.className = "btn-subtle danger sm";
      rejectBtn.textContent = "拒绝提案";
      const confirmBtn = document.createElement("button");
      confirmBtn.type = "submit";
      confirmBtn.className = "btn-gold sm";
      confirmBtn.append(iconEl(document, "key", { size: 12 }), t("span", "核对无误并签名确认"));

      /** @param {"confirm" | "reject"} action */
      const submitDecision = async (action) => {
        const secret = pass.value;
        if (!secret) {
          errP.textContent = "请输入本机确认口令以提供人在场证明。";
          errP.hidden = false;
          pass.focus();
          return;
        }
        confirmBtn.disabled = true;
        rejectBtn.disabled = true;
        errP.hidden = true;
        try {
          if (page.uiApiV1 && !page.demo) {
            const op = action === "confirm" ? "proposal.confirm" : "proposal.reject";
            const r = await ask(op, {
              proposal_id: p.proposal_id,
              content_sha256: p.content_sha256,
              proof: { kind: "passphrase", passphrase: secret },
            });
            if (!r.ok) {
              errP.textContent =
                r.error.code === "content_changed"
                  ? "提案内容已变化（content_changed），已中止签名，请重新核对。"
                  : `操作失败：${r.error.code}`;
              errP.hidden = false;
              return;
            }
          }
          page.resolvedProposalIds.add(p.proposal_id);
          closeProposalSheet();
          el("triage-dock").removeAttribute("data-sig");
          draw();
          if (isOverlaySurface) renderOverlayShell(true);
        } finally {
          // 0034 guardrail: never retain passphrase anywhere in memory or DOM
          pass.value = "";
          confirmBtn.disabled = false;
          rejectBtn.disabled = false;
        }
      };

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        void submitDecision("confirm");
      });
      rejectBtn.addEventListener("click", () => void submitDecision("reject"));
      foot.append(rejectBtn, confirmBtn);
      form.append(errP, foot);
    } else {
      form.append(
        t("p", "当前设备不是这份提案的确认人，需由指定确认人在对应设备上核对签字。", {
          className: "hint",
        }),
      );
    }
    sheet.append(form);
    return;
  }

  if (j !== null) {
    const vBox = document.createElement("div");
    vBox.className = "prop-verify";
    vBox.append(
      t("span", "请与新设备屏幕上的核对码逐字比对", { className: "hint" }),
      t("span", j.verification_code ?? `JOIN-#${j.index}`, { className: "prop-verify-code" }),
    );
    const lBox = document.createElement("div");
    lBox.className = "prop-lines";
    const ul = document.createElement("ul");
    ul.append(
      t("li", `device_name: ${j.device_name}`),
      t("li", `address: ${j.address || "LAN"}`),
      t("li", `type: ${j.rejoin ? "rejoin" : "new device"}`),
    );
    lBox.append(ul);
    const foot = document.createElement("div");
    foot.className = "prop-foot";
    const rejectBtn = document.createElement("button");
    rejectBtn.type = "button";
    rejectBtn.className = "btn-subtle danger sm";
    rejectBtn.textContent = "拒绝加入";
    rejectBtn.addEventListener("click", async () => {
      if (page.uiApiV1 && !page.demo) {
        await ask("join.reject", { index: j.index });
      }
      page.resolvedJoinIndices.add(j.index);
      closeProposalSheet();
      el("triage-dock").removeAttribute("data-sig");
      draw();
      if (isOverlaySurface) renderOverlayShell(true);
    });
    const claimBtn = document.createElement("button");
    claimBtn.type = "button";
    claimBtn.className = "btn-gold sm";
    claimBtn.append(iconEl(document, "shield", { size: 12 }), t("span", "认领并生成确认提案"));
    claimBtn.addEventListener("click", async () => {
      if (page.uiApiV1 && !page.demo) {
        const r = await ask("join.claim", { index: j.index });
        if (!r.ok) return;
      }
      page.resolvedJoinIndices.add(j.index);
      const synthetic = {
        proposal_id: `join-${j.index}-${Date.now().toString(36)}`,
        kind: "device.join",
        title: `批准设备 ${j.device_name} 加入局域网中枢`,
        created: new Date().toISOString(),
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
        may_confirm: true,
        content_sha256: `sha256_join_${j.device_name.replace(/[^a-z0-9]/gi, "")}_verified`,
        widens: [
          `新增受信任设备：${j.device_name}（核对码 ${j.verification_code ?? `#${j.index}`}）`,
        ],
        lines: [`address: ${j.address || "LAN"}`, "确认后该设备可加入授权 line。"],
      };
      page.inbox.proposals.unshift(synthetic);
      openProposalSheet(synthetic);
      el("triage-dock").removeAttribute("data-sig");
      draw();
    });
    foot.append(rejectBtn, claimBtn);
    sheet.append(vBox, lBox, foot);
  }
}

/** @param {string} key @param {number} idx @param {() => void} onUpdate */
function armHighRiskDecision(key, idx, onUpdate) {
  if (page.decisionArmed !== null) clearTimeout(page.decisionArmed.timer);
  const timer = window.setTimeout(() => {
    if (page.decisionArmed?.key === key && page.decisionArmed.idx === idx) {
      page.decisionArmed = null;
      onUpdate();
    }
  }, 4500);
  page.decisionArmed = { key, idx, timer };
  onUpdate();
}

function disarmHighRiskDecision() {
  if (page.decisionArmed !== null) {
    clearTimeout(page.decisionArmed.timer);
    page.decisionArmed = null;
  }
}

/**
 * Shared 1-click multi-option decision executor (used by Decision Sheet, Seat Drawer,
 * Canvas Triage Cards, and Collab Thread Cards). Buffers write-back for 4s (6s for high-risk) with `⌘Z` Undo!
 * @param {NonNullable<typeof page.activeDecision>} d
 * @param {string} body
 * @param {{ btn?: HTMLButtonElement | null, autoAdvance?: boolean, delayMs?: number }} [opts]
 */
function executeDecisionChoice(d, body, opts = {}) {
  disarmHighRiskDecision();
  if (opts.btn !== undefined && opts.btn !== null) opts.btn.disabled = true;
  page.archivedAlerts.add(d.key);
  if (d.overlayKey !== undefined) overlayState.resolvedKeys.add(d.overlayKey);
  if (page.activeDecision !== null && page.activeDecision.key === d.key) {
    closeProposalSheet();
  }
  el("triage-dock").removeAttribute("data-sig");
  if (isOverlaySurface) renderOverlayShell(true);
  else draw();

  const commitDecisionNow = async () => {
    if (d.line && d.seat) {
      const r = await ask(
        "msg.publish",
        {
          subject: `seat.${d.seat}`,
          body,
          mode: "turn",
          ...(d.threadId !== undefined ? { reply_to: d.threadId, refs: [d.threadId] } : {}),
        },
        d.line,
      );
      if (!r.ok && !page.demo) {
        page.archivedAlerts.delete(d.key);
        if (d.overlayKey !== undefined) overlayState.resolvedKeys.delete(d.overlayKey);
        if (isOverlaySurface) showOverlayToast(`决策写入失败: ${r.error.code}`);
        else setNowNote(`决策写入失败：${r.error.code}`);
        draw();
        return;
      }
      if (page.demo) {
        const sObj = page.status.objects.get(d.seat);
        if (sObj !== undefined) {
          page.status.objects.set(d.seat, {
            ...sObj,
            state: "working",
            attention: null,
            waiting_for: null,
            signals: {
              .../** @type {Record<string, unknown>} */ (sObj["signals"] ?? {}),
              question: null,
            },
          });
          page.statusRev++;
        }
      }
    }
    recordDecisionHistory(page.decisionHistory, {
      kind: "decide",
      line: d.line || page.line || "",
      seat: d.seat,
      summary: body.replace(/^\[决策方案\s+[^\]]+\]\s*/, "").slice(0, 72),
      blockerKey: d.key,
      ...(d.threadId !== undefined ? { threadId: d.threadId } : {}),
    });
    syncHistoryDot();
    if (isOverlaySurface) {
      overlayState.lastListSig = "";
      showOverlayToast(`已向 @${d.seat} 下发决策`);
      void refreshAllLinesSnapshot().then(() => renderOverlayShell(true));
    } else {
      el("triage-dock").removeAttribute("data-sig");
      draw();
    }
  };

  const shortBody = body.replace(/^\[决策方案\s+[^\]]+\]\s*/, "").slice(0, 36);
  queueUndoableAction({
    label: `即将发送至 @${d.seat}：${shortBody}`,
    commitLabel: "立即发送",
    delayMs: opts.delayMs ?? 4000,
    commit: commitDecisionNow,
    cancel: () => {
      page.archivedAlerts.delete(d.key);
      if (d.overlayKey !== undefined) overlayState.resolvedKeys.delete(d.overlayKey);
      el("triage-dock").removeAttribute("data-sig");
      if (isOverlaySurface) {
        renderOverlayShell(true);
        openDecisionSheet(d);
      } else {
        draw();
        openDecisionSheet(d);
      }
    },
  });

  if (opts.autoAdvance !== true) return;
  const remaining = collectActionableDecisionQueue().filter(
    (x) => x.key !== d.key && x.key !== d.overlayKey,
  );
  const nextDec = remaining[0];
  if (nextDec !== undefined) {
    openDecisionSheet(nextDec);
  } else if (isOverlaySurface) {
    showOverlayToast("全部待决已清空 ✓ · 4s 内可 ⌘Z 撤销");
  } else {
    showLiveNudge({
      tone: "done",
      priority: "完成",
      seat: d.seat,
      title: "全部待决已清空 ✓",
      sub: "4 秒内按 ⌘Z 可撤回上一条拍板",
      drainMs: 2600,
    });
  }
}

/** Executes option `idx` of the active multi-option decision sheet (1-click for safe options, 2-tap in-place confirm for high-risk!).
 * @param {number} idx */
function triggerActiveDecisionOption(idx) {
  const d = page.activeDecision;
  if (d === null) return false;
  const opt = d.question.optionItems[idx];
  if (opt === undefined) return false;
  const lineObjs =
    d.line === page.line ? page.status.objects : (page.allLines.get(d.line)?.objects ?? null);
  const meta = analyzeDecisionOption(opt, d.seat, lineObjs);
  if (meta.highRisk) {
    const armedNow =
      page.decisionArmed !== null &&
      page.decisionArmed.key === d.key &&
      page.decisionArmed.idx === idx;
    if (!armedNow) {
      page.decisionSelectedOpt = idx;
      armHighRiskDecision(d.key, idx, () => renderProposalSheet());
      return false;
    }
    disarmHighRiskDecision();
  }
  executeDecisionChoice(d, `[决策方案 ${opt.id}] ${opt.label}`, {
    autoAdvance: true,
    ...(meta.highRisk ? { delayMs: 6000 } : {}),
  });
  return true;
}

/**
 * Renders the High-Context Multi-Option Decision Sheet inside `#proposal-sheet`.
 * Zero external fetches, pure DOM node construction, 100% CSP safe.
 * Clicking any option (or pressing `1`–`9`) executes immediately with a 4s Undo safety net!
 * @param {HTMLElement} sheet
 * @param {NonNullable<typeof page.activeDecision>} d
 */
function renderMultiOptionDecisionSheet(sheet, d) {
  // Rapid Triage Queue Rail (Inbox Zero flow: 1 / N progress dots, ←/→ switch, S snooze 15m, Space evidence)
  const queue = collectActionableDecisionQueue();
  const qIdx = Math.max(
    0,
    queue.findIndex((x) => x.key === d.key),
  );
  const rail = document.createElement("div");
  rail.className = "dec-queue-rail";
  const railLeft = document.createElement("div");
  railLeft.className = "dec-q-left";
  if (queue.length > 1) {
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "ic-btn sm";
    prevBtn.title = "上一条待决 (←)";
    prevBtn.append(iconEl(document, "chevron-left", { size: 11 }));
    prevBtn.addEventListener("click", () => stepDecisionQueue(-1));
    const dots = document.createElement("div");
    dots.className = "dec-q-dots";
    queue.slice(0, 8).forEach((item, i) => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = `dec-q-dot${i === qIdx ? " is-cur" : ""}`;
      dot.title = `@${item.seat} · ${item.title}`;
      dot.addEventListener("click", () => openDecisionSheet(item));
      dots.append(dot);
    });
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "ic-btn sm";
    nextBtn.title = "下一条待决 (→)";
    nextBtn.append(iconEl(document, "chevron-right", { size: 11 }));
    nextBtn.addEventListener("click", () => stepDecisionQueue(1));
    railLeft.append(prevBtn, t("span", `连拍 ${qIdx + 1} / ${queue.length}`), dots, nextBtn);
  } else {
    railLeft.append(t("span", "一键决策 · 4s ⌘Z 撤销"));
  }
  const railRight = document.createElement("div");
  railRight.className = "dec-q-right";
  const snoozeBtn = document.createElement("button");
  snoozeBtn.type = "button";
  snoozeBtn.className = "btn-subtle sm";
  snoozeBtn.dataset["decSnooze"] = "1";
  snoozeBtn.title = "暂缓 15 分钟后再提醒 (S)";
  snoozeBtn.append(iconEl(document, "clock", { size: 11 }), t("span", "暂缓 15m (S)"));
  snoozeBtn.addEventListener("click", () =>
    snoozeBlocker(d.overlayKey ?? d.key, d.seat, d.line, d.title),
  );
  railRight.append(snoozeBtn);
  rail.append(railLeft, railRight);
  sheet.append(rail);

  const head = document.createElement("div");
  head.className = "prop-head";
  const headInfo = document.createElement("div");
  const dSeatObj =
    d.line === page.line
      ? page.status.objects.get(d.seat)
      : page.allLines.get(d.line)?.objects.get(d.seat);
  const dSeatTitle = seatTitle(dSeatObj, d.seat);
  const metaRow = document.createElement("div");
  metaRow.className = "dec-meta-row";
  metaRow.append(
    t("span", d.priority, { className: `prio-tag is-${d.priority.toLowerCase()}` }),
    t("span", dSeatTitle ? `${dSeatTitle} (@${d.seat})` : `@${d.seat}`, {
      className: dSeatTitle ? "eyebrow" : "eyebrow mono",
    }),
    ...(d.line ? [t("span", d.line, { className: "badge-muted mono" })] : []),
    ...(d.question.ref ? [t("span", d.question.ref, { className: "badge-muted mono" })] : []),
  );
  headInfo.append(metaRow, t("h2", d.title, { className: "prop-title" }));
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 14 }));
  closeBtn.addEventListener("click", closeProposalSheet);
  head.append(headInfo, closeBtn);
  sheet.append(head);

  sheet.classList.add("has-dec-scroll");
  const scrollBody = document.createElement("div");
  scrollBody.className = "dec-sheet-scroll";

  if (d.detail && d.detail !== d.title) {
    const ctxWrap = document.createElement("div");
    ctxWrap.className = "dec-ctx-wrap";
    const ctxBox = t("div", d.detail, {
      className: `dec-ctx-box${page.decisionCtxExpanded ? " is-expanded" : ""}`,
      multiline: true,
    });
    ctxBox.title = "点击或按 Space 展开/收起完整上下文";
    const moreBtn = document.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = "dec-ctx-more";
    moreBtn.hidden = true;
    const syncCtxClamp = () => {
      const clamped = ctxBox.scrollHeight > ctxBox.clientHeight + 2;
      ctxBox.classList.toggle("is-clamped", clamped);
      moreBtn.hidden = !clamped && !page.decisionCtxExpanded;
      moreBtn.textContent = page.decisionCtxExpanded
        ? "收起上下文 (Space)"
        : "展开完整上下文 (Space)";
    };
    const toggleCtx = () => {
      page.decisionCtxExpanded = !page.decisionCtxExpanded;
      ctxBox.classList.toggle("is-expanded", page.decisionCtxExpanded);
      syncCtxClamp();
      if (isOverlaySurface) requestAnimationFrame(() => syncOverlayGeometryFromState());
    };
    ctxBox.addEventListener("click", toggleCtx);
    moreBtn.addEventListener("click", toggleCtx);
    ctxWrap.append(ctxBox, moreBtn);
    scrollBody.append(ctxWrap);
    requestAnimationFrame(syncCtxClamp);
  }

  // Offline-parsed reference links + Phase 1 declarative `signals.links` / `signals.badges` + L3 artifacts
  const rawLinkSrc = [d.question.url ?? "", d.detail, d.title].join("\n");
  const decSeatObj =
    d.line === page.line
      ? page.status.objects.get(d.seat)
      : page.allLines.get(d.line)?.objects.get(d.seat);
  const decSigMeta = extractSeatSignalsMeta(decSeatObj);
  const parsedLinks = parseLinks(rawLinkSrc, page.linkRules);
  const seenRefUrls = new Set(parsedLinks.map((x) => x.url));
  const links = [
    ...parsedLinks,
    ...(decSigMeta?.links ?? []).filter((x) => !seenRefUrls.has(x.url)),
  ];
  const decArts = extractSeatArtifacts(decSeatObj);
  const decThread =
    d.threadId !== undefined
      ? d.line === page.line
        ? page.threads.get(d.threadId)
        : page.allLines.get(d.line)?.threads.get(d.threadId)
      : undefined;
  const decIdeAct = matchIdeActivityForDecision(
    decSeatObj,
    d.question,
    decThread?.messages[0]?.ts ?? null,
    Date.now(),
  );
  if (
    decIdeAct !== null ||
    links.length > 0 ||
    decArts !== null ||
    (decSigMeta?.badges.length ?? 0) > 0
  ) {
    const refRow = document.createElement("div");
    refRow.className = "dec-ref-row";
    if (decIdeAct !== null) {
      const ideBadge = t("span", decIdeAct.label, {
        className: "sig-badge is-ok ide-engaged-tag",
      });
      ideBadge.title = decIdeAct.tooltip;
      refRow.append(ideBadge);
    }
    for (const b of decSigMeta?.badges ?? []) {
      refRow.append(t("span", b.label, { className: `sig-badge is-${b.tone}` }));
    }
    for (const lk of links.slice(0, 4)) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "dec-ref-chip";
      chip.title = `复制链接: ${lk.url}`;
      chip.append(
        iconEl(document, "link", { size: 11 }),
        t("span", `${lk.provider} ${lk.label}`),
        iconEl(document, "copy", { size: 10 }),
      );
      chip.addEventListener("click", () => copyText(lk.url, chip));
      refRow.append(chip);
    }
    if (decArts?.galleryUrl) {
      const artChip = document.createElement("button");
      artChip.type = "button";
      artChip.className = "dec-ref-chip is-art";
      artChip.title = `在 L3 验收台查看 @${d.seat} 的截图/视频/原型产物（支持前后对比）`;
      artChip.append(
        iconEl(document, decArts.videos > 0 ? "film" : "image", { size: 11 }),
        t("span", `查看 @${d.seat} 视觉产物 (${decArts.total})`),
        iconEl(document, "external-arrow", { size: 10 }),
      );
      const targetUrl = decArts.galleryUrl;
      artChip.addEventListener("click", () => openArtifactPreview(targetUrl));
      refRow.append(artChip);
    }
    scrollBody.append(refRow);
  }

  let decisionSending = false;
  /** @param {string} body @param {HTMLButtonElement | null} btn */
  const dispatchChoice = (body, btn) => {
    if (decisionSending) return;
    decisionSending = true;
    executeDecisionChoice(d, body, { btn, autoAdvance: true });
  };

  const opts = d.question.optionItems;
  const lineObjsForDec =
    d.line === page.line ? page.status.objects : (page.allLines.get(d.line)?.objects ?? null);
  if (opts.length > 0) {
    const optList = document.createElement("div");
    optList.className = "dec-opt-list";
    opts.forEach((opt, idx) => {
      const meta = analyzeDecisionOption(opt, d.seat, lineObjsForDec);
      const isArmed =
        page.decisionArmed !== null &&
        page.decisionArmed.key === d.key &&
        page.decisionArmed.idx === idx;
      const card = document.createElement("button");
      card.type = "button";
      card.className = `dec-opt-card${idx === page.decisionSelectedOpt ? " is-picked" : ""}${opt.recommended ? " is-rec" : ""}${isArmed ? " is-armed" : ""}`;
      card.setAttribute("data-opt-idx", String(idx));
      card.title = meta.highRisk
        ? `高风险保护：${meta.confirmPrompt}（需再次点击确认 · 6s 可 ⌘Z 撤销）`
        : `点击立即执行方案 ${idx + 1}（快捷键 ${idx + 1} · 4s 内可 ⌘Z 撤销）`;
      const key = t("span", String(idx + 1), { className: "dec-opt-key" });
      const body = document.createElement("div");
      body.className = "dec-opt-body";
      const top = document.createElement("div");
      top.className = "dec-opt-top";
      top.append(t("span", opt.label, { className: "dec-opt-lbl" }));
      if (opt.recommended) {
        const rec = document.createElement("span");
        rec.className = "dec-opt-rec";
        rec.append(iconEl(document, "star-solid", { size: 9 }), t("span", "推荐"));
        top.append(rec);
      }
      body.append(top);
      if (opt.desc) body.append(t("span", opt.desc, { className: "dec-opt-desc" }));

      // Layer 1: Explicit Execution Target, Live Health & Action Scope Chips
      const metaStrip = document.createElement("div");
      metaStrip.className = "dec-opt-meta";
      metaStrip.append(
        t("span", meta.isCrossSeat ? `⇄ 转派 ${meta.targetTitle}` : `→ ${meta.targetTitle}`, {
          className: `dec-meta-chip${meta.isCrossSeat ? " is-cross" : ""}`,
        }),
      );
      if (meta.isWarm && meta.targetPct !== null) {
        metaStrip.append(
          t("span", `⚠ 上下文 ${meta.targetPct}%`, {
            className: `dec-meta-chip${meta.isOverloaded ? " is-overload" : " is-cross"}`,
          }),
        );
      }
      if (meta.targetRunning) {
        metaStrip.append(t("span", "⚡ 运行中", { className: "dec-meta-chip is-running" }));
      }
      if (meta.actionLabel !== null) {
        metaStrip.append(
          t("span", meta.actionLabel, {
            className: `dec-meta-chip${meta.actionScope === "external" ? " is-ext" : meta.actionScope === "code" ? " is-code" : ""}`,
          }),
        );
      }
      body.append(metaStrip);
      if (isArmed) {
        const armNote = document.createElement("div");
        armNote.className = "dec-opt-arm-note";
        armNote.append(iconEl(document, "alert", { size: 11 }), t("span", meta.confirmPrompt));
        body.append(armNote);
      }

      const goBadge = document.createElement("span");
      goBadge.className = "dec-opt-go";
      goBadge.append(
        t("span", isArmed ? "确认执行" : "执行"),
        iconEl(document, "chevron-right", { size: 11 }),
      );
      card.append(key, body, goBadge);
      card.addEventListener("mouseenter", () => {
        if (page.decisionSelectedOpt === idx) return;
        page.decisionSelectedOpt = idx;
        for (const sib of optList.querySelectorAll(".dec-opt-card")) {
          sib.classList.toggle("is-picked", sib === card);
        }
      });
      card.addEventListener("click", () => {
        if (meta.highRisk) {
          const armedNow =
            page.decisionArmed !== null &&
            page.decisionArmed.key === d.key &&
            page.decisionArmed.idx === idx;
          if (!armedNow) {
            page.decisionSelectedOpt = idx;
            armHighRiskDecision(d.key, idx, () => renderProposalSheet());
            return;
          }
          disarmHighRiskDecision();
          executeDecisionChoice(d, `[决策方案 ${opt.id}] ${opt.label}`, {
            btn: card,
            autoAdvance: true,
            delayMs: 6000,
          });
          return;
        }
        dispatchChoice(`[决策方案 ${opt.id}] ${opt.label}`, card);
      });
      optList.append(card);
    });
    scrollBody.append(optList);
  }
  sheet.append(scrollBody);

  // Fallback custom reply input (never traps human inside fixed options)
  const customForm = document.createElement("form");
  customForm.className = "dec-custom-form";
  const customInp = document.createElement("input");
  customInp.type = "text";
  customInp.className = "dec-custom-input";
  customInp.placeholder = `或直接向 @${d.seat} 输入补充指示，回车立即发送…`;
  customInp.autocomplete = "off";
  const customBtn = document.createElement("button");
  customBtn.type = "submit";
  customBtn.className = "ic-btn";
  customBtn.title = "发送自定义回复";
  customBtn.append(iconEl(document, "send", { size: 12 }));
  customForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = customInp.value.trim();
    if (!val) {
      triggerShake(customForm);
      customInp.focus();
      return;
    }
    dispatchChoice(val, null);
  });
  customForm.append(customInp, customBtn);
  sheet.append(customForm);

  const foot = document.createElement("div");
  foot.className = "prop-foot";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn-subtle sm";
  cancelBtn.textContent = "稍后";
  cancelBtn.addEventListener("click", closeProposalSheet);
  const handledIdeBtn = document.createElement("button");
  handledIdeBtn.type = "button";
  handledIdeBtn.className = "btn-subtle sm";
  handledIdeBtn.title = "已在 IDE 直接回复处理，一键消卡（不重复派发）";
  handledIdeBtn.append(iconEl(document, "check", { size: 11 }), t("span", "已在 IDE 处理"));
  handledIdeBtn.addEventListener("click", () => {
    void dismissDecisionHandledInIde(
      {
        key: d.key,
        ...(d.overlayKey !== undefined ? { overlayKey: d.overlayKey } : {}),
        line: d.line,
        seat: d.seat,
        ...(d.threadId !== undefined ? { threadId: d.threadId } : {}),
        approvalId: d.question.approvalId ?? null,
        title: d.title,
      },
      handledIdeBtn,
    );
  });
  const hint = t(
    "span",
    opts.length > 0
      ? `点击方案或按 1–${opts.length} 立即执行 · 4s 内可 ⌘Z 撤销`
      : "回车发送 · 4s 内可 ⌘Z 撤销",
    { className: "dec-foot-hint" },
  );
  foot.append(cancelBtn, handledIdeBtn, hint);
  sheet.append(foot);
}

/**
 * Renders the "+ 新建 Agent" modal sheet inside `#proposal-sheet` (powered by 0031 wildcard seats).
 * Works cleanly in BOTH Web App and `/overlay`, with an honest CLI/config guide if no wildcard exists.
 * @param {HTMLElement} sheet
 * @param {NonNullable<typeof page.activeSpawn>} sp
 */
function renderSpawnAgentSheet(sheet, sp) {
  const pools = wildcardsForLine(sp.line).filter((p) => p.hold !== "refused");
  const snapObjs =
    sp.line === page.line
      ? page.status.objects
      : (page.allLines.get(sp.line)?.objects ?? new Map());
  const existingSet = new Set([...snapObjs.values()].filter(isSeat).map((o) => String(o["seat"])));

  const head = document.createElement("div");
  head.className = "prop-head";
  const headInfo = document.createElement("div");
  headInfo.append(
    t("p", `0031 通配派生 · ${sp.line}`, { className: "eyebrow mono" }),
    t("h2", "新建 Agent", { className: "prop-title" }),
  );
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 14 }));
  closeBtn.addEventListener("click", closeProposalSheet);
  head.append(headInfo, closeBtn);
  sheet.append(head);

  if (pools.length === 0) {
    const cliCmd = `BATOLIN_SEAT=${sp.line}:agent-1 claude`;
    const tomlSnippet = [
      "[[seats]]",
      `line = "${sp.line}"`,
      'name = { prefix = "agent-" }',
      'kind = "claude-code"',
      'run = "on_message"',
      'restart = "transient"',
    ].join("\n");

    sheet.append(
      t(
        "p",
        "当前 Line 尚未在本机配置 0031 通配席位，网页端不能直接越权执行任意 Shell 命令。可通过以下两种官方方式接入：",
        { className: "hint" },
      ),
    );
    const cliRow = document.createElement("div");
    cliRow.className = "prop-verify";
    cliRow.append(t("code", cliCmd, { className: "mono" }));
    const copyCli = document.createElement("button");
    copyCli.type = "button";
    copyCli.className = "btn-subtle sm";
    copyCli.append(iconEl(document, "copy", { size: 11 }), t("span", "复制终端启动"));
    copyCli.addEventListener("click", () => copyText(cliCmd, copyCli));
    cliRow.append(copyCli);

    const cfgHead = document.createElement("div");
    cfgHead.className = "prop-foot";
    cfgHead.append(t("span", "开启零终端自动派生（config.toml）：", { className: "hint" }));
    const copyCfg = document.createElement("button");
    copyCfg.type = "button";
    copyCfg.className = "btn-subtle sm";
    copyCfg.append(iconEl(document, "copy", { size: 11 }), t("span", "复制配置"));
    copyCfg.addEventListener("click", () => copyText(tomlSnippet, copyCfg));
    cfgHead.append(copyCfg);

    sheet.append(cliRow, cfgHead, t("pre", tomlSnippet, { className: "spawn-code-box" }));
    return;
  }

  const activePool = pools.find((p) => p.prefix === sp.poolPrefix) ?? pools[0];
  if (activePool === undefined) return;
  sp.poolPrefix = activePool.prefix;

  const grid = document.createElement("div");
  grid.className = "spawn-pool-grid";
  for (const p of pools) {
    const full = p.names.length >= p.maxNames;
    const card = document.createElement("button");
    card.type = "button";
    card.className = `spawn-pool-card${p.prefix === activePool.prefix ? " is-picked" : ""}`;
    card.disabled = full;
    const top = document.createElement("div");
    top.className = "spawn-pool-top";
    const topL = document.createElement("span");
    topL.className = "spawn-pool-top-l";
    topL.append(iconEl(document, hostIconName(p.kind), { size: 13 }), t("span", `${p.prefix}*`));
    top.append(
      topL,
      t("span", `${p.names.length}/${p.maxNames}`, { className: "spawn-pool-meta" }),
    );
    const meta = t(
      "span",
      `${p.kind} · ${p.remote && p.deviceName ? p.deviceName : "本地"}${full ? " · 已满" : ""}`,
      { className: "spawn-pool-meta" },
    );
    card.append(top, meta);
    card.addEventListener("click", () => {
      sp.poolPrefix = p.prefix;
      const next = nextWildcardSeatName(p, existingSet);
      sp.suffix = next !== null ? next.slice(p.prefix.length) : "1";
      renderProposalSheet();
    });
    grid.append(card);
  }
  sheet.append(grid);

  const form = document.createElement("form");
  form.className = "prop-proof";

  const nameRow = document.createElement("div");
  nameRow.className = "spawn-name-row";
  const prefChip = t("span", activePool.prefix, { className: "spawn-prefix-chip" });
  const suffixInput = document.createElement("input");
  suffixInput.id = "spawn-suffix-input";
  suffixInput.type = "text";
  suffixInput.className = "spawn-name-input";
  suffixInput.value = sp.suffix;
  suffixInput.placeholder = "1 或 auth / qa";
  suffixInput.autocomplete = "off";
  nameRow.append(prefChip, suffixInput);

  const promptTa = document.createElement("textarea");
  promptTa.id = "spawn-prompt-input";
  promptTa.className = "spawn-prompt-ta";
  promptTa.value = sp.prompt;
  promptTa.placeholder = "首条任务指令（可选；留空则以待命状态创建新 Agent）…";

  const errP = t("p", "", { className: "prop-err" });
  errP.hidden = true;

  const foot = document.createElement("div");
  foot.className = "prop-foot";
  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn-subtle sm";
  cancelBtn.textContent = "取消";
  cancelBtn.addEventListener("click", closeProposalSheet);

  const submitBtn = document.createElement("button");
  submitBtn.id = "spawn-confirm-btn";
  submitBtn.type = "submit";
  submitBtn.className = "btn-gold sm";

  const syncSubmitState = () => {
    const cleanSuffix = suffixInput.value.trim().toLowerCase();
    sp.suffix = cleanSuffix;
    sp.prompt = promptTa.value;
    const fullName = `${activePool.prefix}${cleanSuffix}`;
    let err = "";
    if (cleanSuffix === "") err = "请填写席位后缀（例如 1、auth）";
    else if (!isValidSeatName(fullName)) err = "仅支持小写字母、数字、- 和 _（≤64 字符）";
    else if (existingSet.has(fullName)) err = `席位 @${fullName} 已存在，请换一个后缀`;
    else if (activePool.names.length >= activePool.maxNames) {
      err = `通配池 ${activePool.prefix}* 已达上限 (${activePool.maxNames})`;
    }
    errP.textContent = err;
    errP.hidden = err === "";
    submitBtn.disabled = err !== "";
    submitBtn.replaceChildren(
      iconEl(document, "plus", { size: 12 }),
      t("span", promptTa.value.trim() !== "" ? `创建 @${fullName} 并派发` : `创建 @${fullName}`),
    );
  };
  suffixInput.addEventListener("input", syncSubmitState);
  promptTa.addEventListener("input", syncSubmitState);
  promptTa.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  syncSubmitState();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (page.sending.spawn) return;
    syncSubmitState();
    if (submitBtn.disabled) return;
    const fullName = `${activePool.prefix}${suffixInput.value.trim().toLowerCase()}`;
    const body = promptTa.value.trim() !== "" ? promptTa.value.trim() : "初始化待命";
    page.sending.spawn = true;
    submitBtn.disabled = true;
    /** @type {Awaited<ReturnType<typeof ask>>} */
    let r;
    try {
      r = await ask("msg.publish", { subject: `seat.${fullName}`, body, mode: "turn" }, sp.line);
    } finally {
      page.sending.spawn = false;
    }
    if (!r.ok) {
      errP.textContent = visible(`${r.error.code}: ${r.error.message ?? ""}`);
      errP.hidden = false;
      submitBtn.disabled = false;
      return;
    }
    recordSpawnedNameInLocalStatus(sp.line, activePool.prefix, fullName);
    const msgId = String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "");
    closeProposalSheet();

    if (isOverlaySurface) {
      showOverlayToast(`已新建 ${sp.line} / @${fullName}`);
      void refreshAllLinesSnapshot().then(() => renderOverlayShell(true));
      return;
    }

    page.receipt = {
      id: msgId,
      line: sp.line,
      target: fullName,
      mode: "turn",
      cc: "",
      waitCount: 0,
      spawned: true,
    };
    clearTimeout(receiptTimer);
    receiptTimer = window.setTimeout(() => {
      page.receipt = null;
      renderReceiptBar();
    }, 9000);

    if (sp.line === page.line && msgId) void fetchMessage(msgId, true);
    else if (sp.line !== page.line) void fetchLineSnapshot(sp.line).then(() => draw());

    if (page.entryMode && sp.line === page.line) {
      setEntryMode(false, { stayTerritory: true, pulseFrom: "__person__", pulseTo: fullName });
    } else {
      draw();
      if (sp.line === page.line && !page.constellationMode) {
        window.setTimeout(() => {
          launchSignalPulse(fxLayerEl(), lastLayout, "__person__", fullName, "blue");
        }, 160);
      }
    }
  });

  foot.append(cancelBtn, submitBtn);
  form.append(nameRow, promptTa, errP, foot);
  sheet.append(form);
  requestAnimationFrame(() => promptTa.focus());
}

/** @param {boolean} urgent */
function playNotificationChime(urgent) {
  playWebAudioChime(urgent, !isOverlaySurface && page.notifyPrefs.sound);
}

/** @param {{ title: string, body: string, tag: string, urgent: boolean, onAction?: () => void }} opts */
function fireBackgroundDesktopNotification(opts) {
  fireDesktopNotif({
    ...opts,
    enabled: page.notifyPrefs.browserPopup,
    isOverlay: isOverlaySurface,
  });
}

function hideLiveNudge() {
  clearTimeout(page.liveNudgeTimer);
  const bar = document.getElementById("live-nudge-bar");
  if (bar !== null) {
    bar.hidden = true;
    bar.replaceChildren();
  }
}

/** @param {Parameters<typeof showLiveNudgeBar>[0]["cfg"]} cfg */
function showLiveNudge(cfg) {
  showLiveNudgeBar({ isOverlay: isOverlaySurface, state: page, cfg });
}

/** Shows a concise transient receipt toast via `#live-nudge-bar` (or Overlay toast).
 * @param {string} msg @param {boolean} [isError] */
function showReceipt(msg, isError = false) {
  if (isOverlaySurface) {
    showOverlayToast(msg);
    return;
  }
  showLiveNudge({
    tone: isError ? "alert" : "done",
    priority: isError ? "P1" : "完成",
    seat: page.queueSeat ?? page.line ?? "batolin",
    title: msg,
    drainMs: isError ? 3600 : 2600,
  });
}

// --- Unified Popover Exclusion, Snooze, Review & Reject Inbox, Decision History & Self-Heal ----

/** Closes all transient topbar/canvas popovers except `keep` so two popovers NEVER overlap.
 * @param {"bg" | "notify" | "review" | "history" | "triage" | "entry" | "now" | "wait" | null} [keep] */
function closeAllTopPopovers(keep = null) {
  if (keep !== "bg" && page.bgPopoverOpen) closeBackgroundPopover();
  if (keep !== "notify" && page.notifyPopoverOpen) closeNotifyPopover();
  if (keep !== "review" && page.reviewPopoverOpen) closeReviewPopover();
  if (keep !== "history" && page.historyPopoverOpen) closeHistoryPopover();
  if (keep !== "entry" && page.entryPopover.open) closeEntryPopover();
  if (keep !== "now" && page.popover.kind !== null) closePopover();
  if (keep !== "wait" && page.waitPickerOpen) {
    page.waitPickerOpen = false;
    renderWaitPicker();
  }
  if (keep !== "triage" && page.triageOpen) {
    page.triageOpen = false;
    el("triage-dock").removeAttribute("data-sig");
    draw();
  }
  const acctForm = document.getElementById("account-add-form");
  if (acctForm !== null && !acctForm.hidden) acctForm.hidden = true;
}

/** Snoozes a blocker for 15 minutes with 4s Undo + seamless Rapid Triage advance.
 * @param {string} key @param {string} seat @param {string} line @param {string} detail */
function snoozeBlocker(key, seat, line, detail) {
  snoozeKey(page.snoozedUntil, key, DEFAULT_SNOOZE_MS);
  if (
    page.activeDecision !== null &&
    (page.activeDecision.key === key || page.activeDecision.overlayKey === key)
  ) {
    const prevDec = page.activeDecision;
    closeProposalSheet();
    const remaining = collectActionableDecisionQueue().filter((x) => x.key !== key);
    if (remaining[0] !== undefined) openDecisionSheet(remaining[0]);
    queueUndoableAction({
      label: `已暂缓 @${seat} 15 分钟`,
      commitLabel: "立即确认",
      delayMs: 4000,
      commit: () => {
        recordDecisionHistory(page.decisionHistory, {
          kind: "snooze",
          line: line || page.line || "",
          seat,
          summary: `暂缓 15m：${detail.slice(0, 48)}`,
          blockerKey: key,
        });
        syncHistoryDot();
      },
      cancel: () => {
        page.snoozedUntil.delete(key);
        el("triage-dock").removeAttribute("data-sig");
        if (isOverlaySurface) renderOverlayShell(true);
        else draw();
        openDecisionSheet(prevDec);
      },
    });
  } else {
    queueUndoableAction({
      label: `已暂缓 @${seat} 15 分钟`,
      commitLabel: "立即确认",
      delayMs: 4000,
      commit: () => {
        recordDecisionHistory(page.decisionHistory, {
          kind: "snooze",
          line: line || page.line || "",
          seat,
          summary: `暂缓 15m：${detail.slice(0, 48)}`,
          blockerKey: key,
        });
        syncHistoryDot();
      },
      cancel: () => {
        page.snoozedUntil.delete(key);
        el("triage-dock").removeAttribute("data-sig");
        if (isOverlaySurface) renderOverlayShell(true);
        else draw();
      },
    });
  }
  el("triage-dock").removeAttribute("data-sig");
  if (isOverlaySurface) renderOverlayShell(true);
  else draw();
}

function unsnoozeAllBlockers() {
  page.snoozedUntil.clear();
  el("triage-dock").removeAttribute("data-sig");
  if (page.historyPopoverOpen) renderHistoryPopover();
  if (isOverlaySurface) renderOverlayShell(true);
  else draw();
}

/**
 * Marks a seat's unread natural turn completion as read across both Web and Overlay.
 * Opening a seat calls this immediately ("打开就是已阅"), syncing to the local bridge when supported.
 * @param {string} line
 * @param {string} seat
 * @param {Record<string, unknown> | undefined} obj
 * @returns {boolean}
 */
function ackSeatCompletion(line, seat, obj) {
  const comp = seatCompletion(obj);
  if (comp === null || !comp.unread || page.ackedCompletions.has(comp.id)) return false;
  page.ackedCompletions.add(comp.id);
  page.seenCompletions.add(comp.id);
  if (page.supportsAckCompletion && !page.demo) {
    void ask(
      "seat.clear",
      { seat, ack_only: true, ack_completion: comp.id, ack_step: comp.step },
      line || page.line,
    );
  }
  renderReviewPill();
  if (isOverlaySurface) renderOverlayShell(false);
  return true;
}

/** Marks all currently unread completions & done reviews as read across Web and Overlay. */
function ackAllCompletions() {
  const items = collectReviewItems(
    collectAllLineSnapshots(),
    page.acceptedReviews,
    page.ackedCompletions,
    page.reviewBaselineAt,
  );
  if (items.length === 0) return;
  let hadComp = false;
  /** @type {string[]} */
  const revKeys = [];
  for (const it of items) {
    if (it.itemKind === "completion" && it.completionId) {
      page.ackedCompletions.add(it.completionId);
      page.seenCompletions.add(it.completionId);
      hadComp = true;
    } else {
      page.acceptedReviews.add(it.key);
      revKeys.push(it.key);
    }
  }
  if ((hadComp || revKeys.length > 0) && page.supportsAckCompletion && !page.demo) {
    void ask("seat.clear", { seat: "*", ack_all: true, review_keys: revKeys }, page.line);
  }
  renderReviewPill();
  if (page.reviewPopoverOpen) closeReviewPopover();
  if (isOverlaySurface) {
    showOverlayToast(`已全部标记已阅 (${items.length})`);
    renderOverlayShell(true);
  } else {
    draw();
  }
}

/** 1-click accepts & archives a completed task (or marks a natural completion read).
 * @param {import("./notify.js").ReviewInboxItem} item @param {HTMLButtonElement | null} [btn] */
function acceptReviewItem(item, btn = null) {
  if (btn !== null) btn.disabled = true;
  if (item.itemKind === "completion") {
    const sObj =
      item.line === page.line
        ? page.status.objects.get(item.seat)
        : page.allLines.get(item.line)?.objects.get(item.seat);
    ackSeatCompletion(item.line, item.seat, sObj);
    recordDecisionHistory(page.decisionHistory, {
      kind: "review_ok",
      line: item.line,
      seat: item.seat,
      summary: `已阅结案：${item.title.slice(0, 60)}`,
    });
    syncHistoryDot();
    if (page.reviewPopoverOpen) renderReviewPopover();
    if (isOverlaySurface) {
      showOverlayToast(`已阅「${item.seatTitle ?? `@${item.seat}`}」`);
      renderOverlayShell(true);
    } else {
      draw();
    }
    return;
  }
  page.acceptedReviews.add(item.key);
  if (page.reviewRejectKey === item.key) {
    page.reviewRejectKey = null;
    page.reviewRejectDraft = "";
  }
  if (page.reviewPopoverOpen) renderReviewPopover(true);
  if (isOverlaySurface) renderOverlayShell(true);
  else draw();

  queueUndoableAction({
    label: `已认可归档 @${item.seat}：${item.title.slice(0, 34)}`,
    commitLabel: "立即归档",
    delayMs: 4000,
    commit: () => {
      if (page.supportsAckCompletion && !page.demo) {
        void ask("seat.clear", { ack_review: item.key }, item.line);
      }
      recordDecisionHistory(page.decisionHistory, {
        kind: "review_ok",
        line: item.line,
        seat: item.seat,
        summary: `认可归档：${item.title.slice(0, 60)}`,
        threadId: item.threadId,
      });
      syncHistoryDot();
      if (page.historyPopoverOpen) renderHistoryPopover();
    },
    cancel: () => {
      page.acceptedReviews.delete(item.key);
      if (page.reviewPopoverOpen) renderReviewPopover();
      if (isOverlaySurface) renderOverlayShell(true);
      else draw();
    },
  });
}

/** Rejects a completed task with inline feedback and dispatches `[打回重做]` back to the seat.
 * @param {import("./notify.js").ReviewInboxItem} item @param {string} reason @param {HTMLButtonElement | null} [btn] */
async function rejectReviewItem(item, reason, btn = null) {
  if (btn !== null) btn.disabled = true;
  try {
    const r = await ask(
      "msg.publish",
      {
        subject: `seat.${item.seat}`,
        body: `[打回重做] ${reason}`,
        mode: "turn",
        refs: [item.threadId],
      },
      item.line,
    );
    if (!r.ok && !page.demo) {
      if (isOverlaySurface) showOverlayToast(`打回发送失败: ${r.error.code}`);
      else setNowNote(`打回发送失败：${r.error.code}`);
      return false;
    }
    page.acceptedReviews.add(item.key);
    page.reviewRejectKey = null;
    page.reviewRejectDraft = "";
    if (page.reviewPopoverOpen) renderReviewPopover(true);
    if (page.demo) {
      const sObj =
        item.line === page.line
          ? page.status.objects.get(item.seat)
          : page.allLines.get(item.line)?.objects.get(item.seat);
      if (sObj !== undefined) {
        const nextObj = { ...sObj, state: "working" };
        if (item.line === page.line) {
          page.status.objects.set(item.seat, nextObj);
          page.statusRev++;
        } else {
          page.allLines.get(item.line)?.objects.set(item.seat, nextObj);
        }
      }
    }
    recordDecisionHistory(page.decisionHistory, {
      kind: "review_reject",
      line: item.line,
      seat: item.seat,
      summary: `打回重做：${reason.slice(0, 60)}`,
      threadId: item.threadId,
    });
    syncHistoryDot();
    if (isOverlaySurface) {
      showOverlayToast(`已打回给 @${item.seat} 重做`);
      renderOverlayShell(true);
    } else {
      if (page.reviewPopoverOpen) renderReviewPopover();
      showLiveNudge({
        tone: "question",
        priority: "P1",
        seat: item.seat,
        title: `已打回 @${item.seat} 重做`,
        sub: reason,
        drainMs: 2800,
      });
      draw();
    }
    return true;
  } finally {
    if (btn !== null) btn.disabled = false;
  }
}

/**
 * Upper-layer honest background task control:
 * - For truly pausable schedulers (e.g. Autopilot / cron toggle declaring `pausable: true`), sends
 *   the pause/resume control command directly.
 * - For host-owned background shells/subagents, sends a 4s-undoable `mode: "now"` instruction asking
 *   the seat Agent itself to cleanly cancel that specific task (never fakes an OS-level pause).
 * @param {{
 *   line: string,
 *   seat: string,
 *   seatLabel: string,
 *   action: "stop" | "pause" | "resume",
 *   item?: import("./graph.js").BackgroundTaskItem | null,
 *   btn?: HTMLButtonElement | null,
 * }} opts
 */
function controlBackgroundTask(opts) {
  const { line, seat, seatLabel, action, item = null, btn = null } = opts;
  const targetLine = line || page.line;
  const label = item !== null ? item.label : `${seatLabel} 的后台任务`;
  const body =
    action === "pause" && item?.pauseCmd
      ? item.pauseCmd
      : action === "resume" && item?.resumeCmd
        ? item.resumeCmd
        : action === "pause"
          ? `[后台调度控制] 请暂停后台定时任务「${label}」(${item?.id ?? "bg"})，等待用户通知后再恢复。`
          : action === "resume"
            ? `[后台调度控制] 请恢复后台定时任务「${label}」(${item?.id ?? "bg"})。`
            : item !== null
              ? `[后台任务控制] 请停止/取消后台任务「${label}」（ID: ${item.id}），清理后简短回报即可。`
              : `[后台任务控制] 请检查并停止当前挂起的所有后台任务，完成后简短回报即可。`;

  const actionVerb =
    action === "pause" ? "暂停触发" : action === "resume" ? "恢复触发" : "通知停止";
  const executeNow = async () => {
    const r = await ask(
      "msg.publish",
      {
        subject: `seat.${seat}`,
        body,
        mode: "now",
      },
      targetLine,
    );
    if (!r.ok) {
      showReceipt(`操作失败：${r.error.message ?? r.error.code}`, true);
      return;
    }
    recordDecisionHistory(page.decisionHistory, {
      kind: "self_heal",
      line: targetLine ?? "",
      seat,
      summary: `${actionVerb}后台任务：${label}`,
    });
    syncHistoryDot();
    showReceipt(`已向 ${seatLabel} 发送「${actionVerb}」指令`);
    if (page.historyPopoverOpen) renderHistoryPopover();
  };

  if (action === "pause" || action === "resume") {
    if (btn !== null) btn.disabled = true;
    void executeNow().finally(() => {
      if (btn !== null) btn.disabled = false;
    });
    return;
  }

  queueUndoableAction({
    label: `即将通知 ${seatLabel} 停止后台任务「${label.slice(0, 28)}」`,
    commitLabel: "立即发送",
    delayMs: 4000,
    commit: () => {
      void executeNow();
    },
    rollback: () => {
      showReceipt("已撤销停止后台任务指令");
    },
  });
}

/**
 * Renders the list of background tasks for a single seat (shared by Seat Drawer & Global Dream Cloud Popover).
 * @param {string} line
 * @param {string} seat
 * @param {string} seatLabel
 * @param {import("./graph.js").SeatBackgroundSignal} bg
 */
function buildBackgroundTaskList(line, seat, seatLabel, bg) {
  const list = document.createElement("div");
  list.className = "bg-item-list";
  const kindMeta = (/** @type {string} */ k) =>
    k === "subagent"
      ? { txt: "子 Agent", cls: "is-subagent" }
      : k === "cron"
        ? { txt: "定时", cls: "is-cron" }
        : k === "shell"
          ? { txt: "终端", cls: "" }
          : { txt: "后台", cls: "" };

  if (bg.items.length > 0) {
    for (const it of bg.items) {
      const row = document.createElement("div");
      row.className = `bg-item-row${it.paused ? " is-paused" : ""}`;
      const main = document.createElement("div");
      main.className = "bg-item-main";
      const top = document.createElement("div");
      top.className = "bg-item-top";
      const km = kindMeta(it.kind);
      top.append(
        t("span", it.paused ? "已暂停" : km.txt, {
          className: `bg-kind-tag ${it.paused ? "is-paused" : km.cls}`,
        }),
        t("span", it.label, { className: "bg-item-lbl" }),
      );
      if (it.since !== null) {
        const sinceMs = Date.parse(it.since);
        if (Number.isFinite(sinceMs) && sinceMs > 0) {
          top.append(
            t("span", formatDurationShort(Math.max(0, Date.now() - sinceMs)), {
              className: "bg-seat-meta",
            }),
          );
        }
      }
      main.append(top);
      if (it.detail !== null && it.detail !== "") {
        main.append(t("span", it.detail, { className: "bg-item-detail" }));
      }

      const acts = document.createElement("div");
      acts.className = "bg-item-acts";
      if (it.pausable) {
        const pBtn = document.createElement("button");
        pBtn.type = "button";
        pBtn.className = `bg-act-btn ${it.paused ? "is-resume" : "is-pause"}`;
        pBtn.title = it.paused
          ? "恢复该调度型后台任务的自动触发"
          : "暂停该调度型后台任务的下一轮触发";
        pBtn.append(
          iconEl(document, it.paused ? "play" : "pause", { size: 10 }),
          t("span", it.paused ? "恢复" : "暂停"),
        );
        pBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          controlBackgroundTask({
            line,
            seat,
            seatLabel,
            action: it.paused ? "resume" : "pause",
            item: it,
            btn: pBtn,
          });
        });
        acts.append(pBtn);
      } else if (!it.paused) {
        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "bg-act-btn is-stop";
        stopBtn.title = "通过插队消息通知该席位 Agent 干净停止此后台任务（4s 内可 ⌘Z 撤销）";
        stopBtn.append(iconEl(document, "stop", { size: 10 }), t("span", "通知停止"));
        stopBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          controlBackgroundTask({
            line,
            seat,
            seatLabel,
            action: "stop",
            item: it,
            btn: stopBtn,
          });
        });
        acts.append(stopBtn);
      }
      row.append(main, acts);
      list.append(row);
    }
  } else {
    const row = document.createElement("div");
    row.className = "bg-item-row";
    const main = document.createElement("div");
    main.className = "bg-item-main";
    main.append(
      t("span", bg.summary, { className: "bg-item-lbl" }),
      t("span", "宿主仅上报了后台数量汇总，可通知席位清理或进入会话查看明细。", {
        className: "bg-item-detail",
      }),
    );
    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "bg-act-btn is-stop";
    stopBtn.append(iconEl(document, "stop", { size: 10 }), t("span", "通知停止"));
    stopBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      controlBackgroundTask({ line, seat, seatLabel, action: "stop", btn: stopBtn });
    });
    row.append(main, stopBtn);
    list.append(row);
  }
  return list;
}

function renderBackgroundPill() {
  const pill = document.getElementById("bg-pill");
  if (pill === null || isOverlaySurface) return;
  const agg = collectBackgroundTasks(collectAllLineSnapshots());
  pill.hidden = agg.totalCount === 0;
  if (agg.totalCount === 0) {
    if (page.bgPopoverOpen) closeBackgroundPopover();
    return;
  }
  const allPaused = agg.activeCount === 0 && agg.pausedCount > 0;
  pill.classList.toggle("is-paused", allPaused);
  pill.replaceChildren(
    iconEl(document, "cloud", { size: 12 }),
    t("span", allPaused ? `后台暂停 ${agg.pausedCount}` : `后台 ${agg.activeCount}`),
  );
  if (page.bgPopoverOpen) renderBackgroundPopover();
}

function closeBackgroundPopover() {
  if (!page.bgPopoverOpen) return;
  page.bgPopoverOpen = false;
  const pop = document.getElementById("bg-popover");
  if (pop !== null) pop.hidden = true;
}

function renderBackgroundPopover() {
  const pop = document.getElementById("bg-popover");
  if (pop === null) return;
  pop.hidden = !page.bgPopoverOpen;
  if (!page.bgPopoverOpen) return;
  const agg = collectBackgroundTasks(collectAllLineSnapshots());
  pop.replaceChildren();

  const head = document.createElement("div");
  head.className = "bg-pop-head";
  const titleWrap = document.createElement("div");
  titleWrap.className = "bg-pop-title";
  titleWrap.append(
    iconEl(document, "cloud", { size: 13 }),
    t(
      "span",
      `后台任务 (${agg.activeCount} 运行中${agg.pausedCount > 0 ? ` · ${agg.pausedCount} 已暂停` : ""})`,
    ),
  );
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 11 }));
  closeBtn.addEventListener("click", closeBackgroundPopover);
  head.append(titleWrap, closeBtn);
  pop.append(
    head,
    t("span", "定时巡检支持暂停/恢复；子 Agent 与终端进程由上层通知对应席位安全停止。", {
      className: "bg-pop-sub",
    }),
  );

  if (agg.seats.length === 0) {
    pop.append(t("p", "当前没有挂载中的后台任务。", { className: "hint" }));
    return;
  }

  for (const entry of agg.seats) {
    const card = document.createElement("div");
    card.className = "bg-seat-card";
    const sHead = document.createElement("div");
    sHead.className = "bg-seat-head";
    const seatLabel = entry.title ?? `@${entry.seat}`;
    sHead.append(
      t("span", seatLabel, { className: "bg-seat-name" }),
      t("span", `@${entry.seat}`, { className: "bg-seat-meta" }),
    );
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "bg-act-btn bg-seat-open";
    openBtn.textContent = "查看席位";
    openBtn.addEventListener("click", () => {
      closeBackgroundPopover();
      if (entry.line !== page.line) selectLine(entry.line);
      if (page.constellationMode) setConstellationMode(false);
      openSeatDrawer(entry.seat);
    });
    sHead.append(openBtn);
    card.append(sHead, buildBackgroundTaskList(entry.line, entry.seat, seatLabel, entry.bg));
    pop.append(card);
  }
}

function renderReviewPill() {
  const pill = document.getElementById("review-pill");
  if (pill === null || isOverlaySurface) return;
  const items = collectReviewItems(
    collectAllLineSnapshots(),
    page.acceptedReviews,
    page.ackedCompletions,
    page.reviewBaselineAt,
  );
  pill.hidden = items.length === 0;
  if (items.length === 0) {
    if (page.reviewPopoverOpen) closeReviewPopover();
    return;
  }
  const hasNatural = items.some((i) => i.itemKind === "completion");
  pill.replaceChildren(
    iconEl(document, "check", { size: 11 }),
    t("span", `${hasNatural ? "刚完成" : "验收"} ${items.length}`),
  );
  if (page.reviewPopoverOpen) renderReviewPopover();
}

function closeReviewPopover() {
  if (!page.reviewPopoverOpen) return;
  page.reviewPopoverOpen = false;
  page.reviewRejectKey = null;
  page.reviewRejectDraft = "";
  const pop = document.getElementById("review-popover");
  if (pop !== null) pop.hidden = true;
}

/** @param {boolean} [force] */
function renderReviewPopover(force = false) {
  const pop = document.getElementById("review-popover");
  if (pop === null) return;
  pop.hidden = !page.reviewPopoverOpen;
  if (!page.reviewPopoverOpen) return;
  const activeInp = /** @type {HTMLInputElement | null} */ (pop.querySelector(".rv-reject-input"));
  if (
    !force &&
    activeInp !== null &&
    (document.activeElement === activeInp || activeInp.value.trim() !== "")
  ) {
    page.reviewRejectDraft = activeInp.value;
    return;
  }
  pop.replaceChildren();

  const items = collectReviewItems(
    collectAllLineSnapshots(),
    page.acceptedReviews,
    page.ackedCompletions,
    page.reviewBaselineAt,
  );
  const head = document.createElement("div");
  head.className = "np-head";
  const headActs = document.createElement("div");
  headActs.className = "rv-head-acts";
  if (items.length > 0) {
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "btn-subtle sm";
    allBtn.textContent = "全部已阅";
    allBtn.addEventListener("click", () => ackAllCompletions());
    headActs.append(allBtn);
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 11 }));
  closeBtn.addEventListener("click", closeReviewPopover);
  headActs.append(closeBtn);
  head.append(t("h3", `刚完成 / 待查看 (${items.length})`), headActs);
  pop.append(head);

  if (items.length === 0) {
    pop.append(t("div", "当前全部成果已查看清空 ✓", { className: "rv-empty" }));
    return;
  }

  const hubSeat = hubOfRules(page.rules);
  for (const rv of items.slice(0, 10)) {
    const isComp = rv.itemKind === "completion";
    const isAsk = rv.completionKind === "needs_input";
    const card = document.createElement("div");
    card.className = `rv-card${isComp ? " is-completion" : ""}${isAsk ? " is-needs-input" : ""}`;
    const openThisSeat = () => {
      closeReviewPopover();
      if (rv.line === page.line) openSeatDrawer(rv.seat);
      else void switchLine(rv.line).then(() => openSeatDrawer(rv.seat));
    };
    if (isComp) {
      card.addEventListener("click", (ev) => {
        const target = /** @type {Element | null} */ (ev.target);
        if (target !== null && target.closest("button, input, form, a") !== null) return;
        openThisSeat();
      });
    }
    const top = document.createElement("div");
    top.className = "rv-top";
    top.append(
      t("span", rv.seatTitle ?? `@${rv.seat}`, { className: "rv-seat" }),
      ...(isAsk ? [t("span", "等你回复", { className: "ov-unread-pill is-ask" })] : []),
      ...(rv.seatTitle ? [t("span", `@${rv.seat}`, { className: "rv-line" })] : []),
    );
    if (rv.worktree !== null) {
      top.append(
        t(
          "span",
          rv.worktree.dirty
            ? `${rv.worktree.branch} · ${rv.worktree.dirtyCount} 改动`
            : rv.worktree.branch,
          { className: `rv-chip${rv.worktree.dirty ? " is-warn" : ""}` },
        ),
      );
    }
    if (rv.checks !== null) {
      top.append(
        t("span", rv.checks.label, { className: `rv-chip ${rv.checks.ok ? "is-ok" : "is-warn"}` }),
      );
    }
    /** @type {string[]} */
    const metaBits = [];
    const rel = formatRelativeShort(rv.updated);
    if (rel) metaBits.push(rel);
    const dur = formatDurationShort(rv.durationMs ?? 0);
    if (dur) metaBits.push(`耗时 ${dur}`);
    if ((rv.toolSteps ?? 0) > 0) metaBits.push(`${rv.toolSteps}步`);
    card.append(
      top,
      t("div", rv.title, { className: "rv-title" }),
      ...(rv.summary && rv.summary !== rv.title
        ? [t("div", rv.summary, { className: "rv-summary" })]
        : []),
      ...(metaBits.length > 0
        ? [t("div", metaBits.join(" · "), { className: "rv-meta-row" })]
        : []),
    );

    const acts = document.createElement("div");
    acts.className = "rv-acts";
    if (rv.artifacts?.galleryUrl) {
      const aBtn = document.createElement("button");
      aBtn.type = "button";
      aBtn.className = "btn-subtle sm";
      aBtn.append(
        iconEl(document, rv.artifacts.videos > 0 ? "film" : "image", { size: 11 }),
        t("span", `产物 (${rv.artifacts.total})`),
      );
      const url = rv.artifacts.galleryUrl;
      aBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openArtifactPreview(url);
      });
      acts.append(aBtn);
    }
    if (isComp) {
      const viewBtn = document.createElement("button");
      viewBtn.type = "button";
      viewBtn.className = "ov-pill-act is-ok";
      viewBtn.textContent = isAsk ? "去回复" : "查看结果";
      viewBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openThisSeat();
      });
      const ackBtn = document.createElement("button");
      ackBtn.type = "button";
      ackBtn.className = "btn-subtle sm";
      ackBtn.textContent = "✓ 已阅";
      ackBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        acceptReviewItem(rv, ackBtn);
      });
      acts.append(viewBtn, ackBtn);
      if (rv.seat !== hubSeat) {
        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "btn-subtle sm";
        archBtn.textContent = "归档";
        archBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          archiveSeat(rv.seat, rv.line, archBtn);
        });
        acts.append(archBtn);
      }
    } else {
      const okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "ov-pill-act is-ok";
      okBtn.textContent = "✓ 认可归档";
      okBtn.addEventListener("click", () => acceptReviewItem(rv, okBtn));

      const rejBtn = document.createElement("button");
      rejBtn.type = "button";
      rejBtn.className = "btn-subtle sm";
      rejBtn.textContent = page.reviewRejectKey === rv.key ? "取消" : "打回重做";
      rejBtn.addEventListener("click", () => {
        page.reviewRejectKey = page.reviewRejectKey === rv.key ? null : rv.key;
        page.reviewRejectDraft = "";
        renderReviewPopover(true);
      });
      acts.append(okBtn, rejBtn);
    }
    card.append(acts);

    if (page.reviewRejectKey === rv.key) {
      const form = document.createElement("form");
      form.className = "rv-reject-form";
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "rv-reject-input";
      inp.placeholder = `输入修改意见发回 @${rv.seat}…`;
      inp.autocomplete = "off";
      if (page.reviewRejectDraft) inp.value = page.reviewRejectDraft;
      inp.addEventListener("input", () => {
        page.reviewRejectDraft = inp.value;
      });
      const goBtn = document.createElement("button");
      goBtn.type = "submit";
      goBtn.className = "ov-pill-act is-red";
      goBtn.textContent = "打回 ↵";
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const reason = inp.value.trim();
        if (!reason) {
          triggerShake(form);
          inp.focus();
          return;
        }
        page.reviewRejectDraft = "";
        await rejectReviewItem(rv, reason, goBtn);
      });
      form.append(inp, goBtn);
      card.append(form);
      requestAnimationFrame(() => inp.focus());
    }
    pop.append(card);
  }
}

function syncHistoryDot() {
  const btn = document.getElementById("history-toggle-btn");
  if (btn === null) return;
  const hasAny =
    page.decisionHistory.length > 0 || activeSnoozeEntries(page.snoozedUntil).length > 0;
  btn.classList.toggle("has-hist-dot", hasAny);
}

function closeHistoryPopover() {
  if (!page.historyPopoverOpen) return;
  page.historyPopoverOpen = false;
  const pop = document.getElementById("history-popover");
  if (pop !== null) pop.hidden = true;
  document.getElementById("history-toggle-btn")?.setAttribute("aria-expanded", "false");
}

function renderHistoryPopover() {
  const pop = document.getElementById("history-popover");
  if (pop === null) return;
  pop.hidden = !page.historyPopoverOpen;
  document
    .getElementById("history-toggle-btn")
    ?.setAttribute("aria-expanded", String(page.historyPopoverOpen));
  if (!page.historyPopoverOpen) return;
  pop.replaceChildren();

  const head = document.createElement("div");
  head.className = "np-head";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 11 }));
  closeBtn.addEventListener("click", closeHistoryPopover);
  head.append(t("h3", "本次会话决策与操作记录"), closeBtn);
  pop.append(head);

  const snoozed = activeSnoozeEntries(page.snoozedUntil);
  if (snoozed.length > 0) {
    const bar = document.createElement("div");
    bar.className = "hist-snooze-bar";
    const restoreBtn = document.createElement("button");
    restoreBtn.type = "button";
    restoreBtn.className = "btn-gold sm";
    restoreBtn.textContent = "全部恢复";
    restoreBtn.addEventListener("click", unsnoozeAllBlockers);
    bar.append(
      t(
        "span",
        `当前有 ${snoozed.length} 条待决暂缓中（最早 ${snoozed[0]?.remainingMin ?? 1}m 后复提）`,
      ),
      restoreBtn,
    );
    pop.append(bar);
  }

  if (page.decisionHistory.length === 0) {
    pop.append(t("div", "尚无已提交的拍板、验收或接力记录", { className: "rv-empty" }));
    return;
  }

  /** @type {Record<import("./notify.js").HistoryKind, string>} */
  const labels = {
    decide: "拍板",
    gov: "治理",
    review_ok: "验收",
    review_reject: "打回",
    handover: "接力",
    interrupt: "刹车",
    recover: "恢复",
    snooze: "暂缓",
  };
  for (const h of page.decisionHistory.slice(0, 20)) {
    const row = document.createElement("div");
    row.className = "hist-row";
    const followBtn = document.createElement("button");
    followBtn.type = "button";
    followBtn.className = "btn-subtle sm";
    const isStillSnoozed =
      h.kind === "snooze" &&
      h.blockerKey !== undefined &&
      isSnoozed(page.snoozedUntil, h.blockerKey);
    followBtn.textContent = isStillSnoozed ? "恢复" : "跟进";
    followBtn.addEventListener("click", () => {
      if (isStillSnoozed && h.blockerKey !== undefined) {
        page.snoozedUntil.delete(h.blockerKey);
        renderHistoryPopover();
        draw();
        return;
      }
      closeHistoryPopover();
      if (!isOverlaySurface) {
        openPalette({ line: h.line || (page.line ?? undefined), target: h.seat });
      }
    });
    row.append(
      t("span", formatHistoryTime(h.ts), { className: "hist-time" }),
      t("span", labels[h.kind], { className: `hist-tag is-${h.kind}` }),
      t("span", `@${h.seat} · ${h.summary}`, { className: "hist-main" }),
      followBtn,
    );
    pop.append(row);
  }
}

/**
 * 1-click "Handled in IDE" dismiss for a pending decision/approval card:
 * marks the approval resolved on the backend without dispatching a duplicate task,
 * and sends `kind: "done"` on the thread so pure Batolin lines close it cleanly too.
 * @param {{
 *   key: string,
 *   overlayKey?: string,
 *   line: string,
 *   seat: string,
 *   threadId?: string,
 *   approvalId?: string | null,
 *   title?: string,
 * }} item
 * @param {HTMLButtonElement | null} [btn]
 * @returns {Promise<boolean>}
 */
async function dismissDecisionHandledInIde(item, btn = null) {
  const targetLine = item.line || page.line || "";
  if (btn !== null) btn.disabled = true;
  if (!page.demo) {
    const r = await ask(
      "msg.publish",
      {
        subject: `seat.${item.seat}`,
        body: "[已在 IDE 处理] 该事项已在 IDE 直接回复处理，关闭此待决卡（无需重新派发）",
        mode: "turn",
        kind: "done",
        ...(item.threadId !== undefined ? { reply_to: item.threadId, refs: [item.threadId] } : {}),
        dismiss_approval: {
          ...(item.approvalId ? { approval_id: item.approvalId } : {}),
          reason: "handled_in_ide",
        },
      },
      targetLine,
    );
    if (!r.ok) {
      if (btn !== null) btn.disabled = false;
      const errMsg = `消卡失败: ${r.error.code}`;
      if (isOverlaySurface) showOverlayToast(errMsg);
      else setNowNote(errMsg);
      return false;
    }
  }
  page.archivedAlerts.add(item.key);
  if (item.overlayKey) {
    page.archivedAlerts.add(item.overlayKey);
    overlayState.resolvedKeys.add(item.overlayKey);
  }
  if (item.threadId !== undefined) {
    page.closedThreads.add(item.threadId);
    if (targetLine === page.line) {
      page.threads = buildThreads(page.messages.values(), page.status.objects, {
        closedIds: page.closedThreads,
      });
    }
  }
  if (page.activeDecision?.key === item.key) {
    closeProposalSheet();
  }
  recordDecisionHistory(page.decisionHistory, {
    kind: "decide",
    line: targetLine,
    seat: item.seat,
    summary: `已在 IDE 处理 · 消卡${item.title ? ` (${item.title.slice(0, 32)})` : ""}`,
    ...(item.threadId !== undefined ? { threadId: item.threadId } : {}),
  });
  syncHistoryDot();
  if (isOverlaySurface) {
    showOverlayToast("已消卡（已在 IDE 处理，未重复派发）");
    renderOverlayShell(true);
  } else {
    showLiveNudge({
      tone: "done",
      priority: "消卡",
      seat: item.seat,
      title: "已关闭待决卡（已在 IDE 处理）",
      sub: "已同步备案，未触发重复派发",
      drainMs: 2600,
    });
    draw();
  }
  return true;
}

/** 1-click Context Handover (Plan A: old seat authors lossless handover doc + syncs hub/router
 * for in-place 0%-context swap & archive; automatic Plan B fallback when old seat is dead/100%).
 * @param {string} seat @param {string} line @param {HTMLButtonElement | null} [btn] */
async function handoverSeat(seat, line, btn = null) {
  const targetLine = line || page.line || "my-fleet";
  const snapObjs =
    targetLine === page.line
      ? page.status.objects
      : (page.allLines.get(targetLine)?.objects ?? new Map());
  const seatObj = snapObjs.get(seat);
  const health = seatObj !== undefined ? contextHealth(seatObj) : null;
  const lineThreads =
    targetLine === page.line
      ? [...page.threads.values()]
      : [...(page.allLines.get(targetLine)?.threads.values() ?? [])];
  const seatThreads = lineThreads.filter((th) => th.assignees.includes(seat) || th.opener === seat);
  const hub = hubOfRules(
    targetLine === page.line ? page.rules : (page.allLines.get(targetLine)?.rules ?? null),
  );
  const hubObj = hub !== null ? snapObjs.get(hub) : undefined;
  const auto = previewAutoSpawn(targetLine, snapObjs);
  const plan = planSeatHandover({
    seat,
    seatObj,
    seatThreads,
    ctxPct: health?.pct ?? null,
    hubSeat: hub,
    hubObj,
    fallbackSpawnSeat: auto?.seatName ?? null,
  });
  const fromTitle = seatTitle(seatObj, seat);
  const fromSessionId =
    typeof seatObj?.["session_id"] === "string" && seatObj["session_id"].trim() !== ""
      ? seatObj["session_id"].trim()
      : null;
  if (btn !== null) btn.disabled = true;

  const commitHandover = async () => {
    const handoverMeta = {
      strategy: plan.strategy,
      from_seat: seat,
      from_title: fromTitle,
      from_session_id: fromSessionId,
      hub_seat: hub,
      handover_path: plan.handoverPath,
      ctx_pct: health?.pct ?? null,
    };
    const r = await ask(
      "msg.publish",
      {
        subject: `seat.${plan.primary.targetSeat}`,
        body: plan.primary.body,
        mode: "turn",
        ...(plan.primary.isSpawn ? { expect_new: true } : {}),
        handover: { ...handoverMeta, phase: plan.primary.phase },
      },
      targetLine,
    );
    if (!r.ok && !page.demo) {
      if (btn !== null) btn.disabled = false;
      if (isOverlaySurface) showOverlayToast(`接力失败: ${r.error.code}`);
      else setNowNote(`接力失败：${r.error.code}`);
      return;
    }
    if (plan.primary.isSpawn && auto !== null) {
      recordSpawnedNameInLocalStatus(targetLine, auto.pool.prefix, plan.primary.targetSeat);
    }

    let hubSyncFailed = "";
    if (plan.hubSync !== null && !page.demo) {
      const syncRes = await ask(
        "msg.publish",
        {
          subject: `seat.${plan.hubSync.targetSeat}`,
          body: plan.hubSync.body,
          mode: "turn",
          handover: { ...handoverMeta, phase: "hub_sync" },
        },
        targetLine,
      );
      if (!syncRes.ok) {
        hubSyncFailed = syncRes.error.code;
      }
    }

    if (page.demo && plan.primary.isSpawn) {
      const targetMap =
        targetLine === page.line
          ? page.status.objects
          : (page.allLines.get(targetLine)?.objects ?? null);
      if (targetMap !== null) {
        const nextSeat = plan.primary.targetSeat;
        if (nextSeat !== seat && !targetMap.has(nextSeat)) {
          targetMap.set(nextSeat, {
            seat: nextSeat,
            state: "working",
            host: auto?.pool.kind ?? seatObj?.["host"] ?? "claude-code",
            device_name: page.localDevice,
            instance: { pid: Math.floor(20000 + Math.random() * 9000) },
            signals: { context: { used: 0.04 } },
          });
        }
        if (seatObj !== undefined && nextSeat !== seat) {
          targetMap.set(seat, { ...seatObj, state: "idle" });
        }
        if (targetLine === page.line) page.statusRev++;
      }
    }

    const histSummary =
      plan.strategy === "plan_a"
        ? plan.hubSync !== null
          ? `方案 A 交接整理 → @${seat}（同步总控 @${plan.hubSync.targetSeat}${health ? ` · 原 ${health.pct}%` : ""}）`
          : `方案 A 交接整理 → @${seat}${health ? ` (原 ${health.pct}%)` : ""}`
        : plan.strategy === "plan_b_hub"
          ? `兜底换班交由总控 @${plan.primary.targetSeat}（${plan.fallbackReason ?? "原席位不可响应"}）`
          : `兜底直切 → @${plan.primary.targetSeat}${health ? ` (原 ${health.pct}%)` : ""}`;
    recordDecisionHistory(page.decisionHistory, {
      kind: "handover",
      line: targetLine,
      seat,
      summary: histSummary,
    });
    syncHistoryDot();

    const toastMsg =
      hubSyncFailed !== ""
        ? `已通知 @${seat} 落盘交接单，但同步总控 @${plan.hubSync?.targetSeat} 失败 (${hubSyncFailed})`
        : plan.strategy === "plan_a"
          ? plan.hubSync !== null
            ? `已通知 @${seat} 落盘交接单，并同步总控 @${plan.hubSync.targetSeat} 接棒换班`
            : `已通知 @${seat} 落盘交接文档与接棒指引`
          : plan.strategy === "plan_b_hub"
            ? `原席位不可响应，已带锚点同步总控 @${plan.primary.targetSeat} 直接换班`
            : `原席位不可响应，已带锚点拉起 @${plan.primary.targetSeat} 兜底接力`;

    if (isOverlaySurface) {
      showOverlayToast(toastMsg);
      renderOverlayShell(true);
    } else {
      showLiveNudge({
        tone: hubSyncFailed !== "" ? "warn" : "done",
        priority: hubSyncFailed !== "" ? "注意" : "接力",
        seat: plan.hubSync?.targetSeat ?? plan.primary.targetSeat,
        title: toastMsg,
        sub:
          plan.strategy === "plan_a"
            ? `交接文档：${plan.handoverPath}`
            : "已附带只读 Transcript 与产物目录锚点",
        drainMs: 3600,
      });
      draw();
    }
  };

  const undoLabel =
    plan.strategy === "plan_a"
      ? plan.hubSync !== null
        ? `即将通知 @${seat} 落盘交接单并同步总控 @${plan.hubSync.targetSeat}`
        : `即将通知 @${seat} 落盘无损交接单`
      : plan.strategy === "plan_b_hub"
        ? `即将同步总控 @${plan.primary.targetSeat} 兜底换班 @${seat}`
        : `即将拉起 @${plan.primary.targetSeat} 兜底接力 @${seat}`;

  queueUndoableAction({
    label: undoLabel,
    commitLabel: "立即接力",
    delayMs: 4000,
    commit: commitHandover,
    cancel: () => {
      if (btn !== null) btn.disabled = false;
    },
  });
}

/** 1-click Interrupt / Pause brake for a working seat (respects 0038 dsh `no_now` guardrail).
 * @param {string} seat @param {string} line @param {HTMLButtonElement | null} [btn] */
function interruptSeat(seat, line, btn = null) {
  const targetLine = line || page.line || "";
  const snapObjs =
    targetLine === page.line
      ? page.status.objects
      : (page.allLines.get(targetLine)?.objects ?? new Map());
  const seatObj = snapObjs.get(seat);
  const mode = hostCapabilities(seatObj).canNow ? "now" : "turn";
  if (btn !== null) btn.disabled = true;

  queueUndoableAction({
    label: `即将一键刹车暂停 @${seat}`,
    commitLabel: "立即刹车",
    delayMs: 4000,
    commit: async () => {
      const r = await ask(
        "msg.publish",
        {
          subject: `seat.${seat}`,
          body: "[暂停刹车] 请立即停下当前步骤并汇报当前状态，等待人工确认后再继续。",
          mode,
        },
        targetLine,
      );
      if (!r.ok && !page.demo) {
        if (isOverlaySurface) showOverlayToast(`暂停失败: ${r.error.code}`);
        else setNowNote(`暂停失败：${r.error.code}`);
        return;
      }
      if (page.demo && seatObj !== undefined) {
        const targetMap =
          targetLine === page.line
            ? page.status.objects
            : (page.allLines.get(targetLine)?.objects ?? null);
        targetMap?.set(seat, { ...seatObj, state: "idle" });
        if (targetLine === page.line) page.statusRev++;
      }
      recordDecisionHistory(page.decisionHistory, {
        kind: "interrupt",
        line: targetLine,
        seat,
        summary: `一键刹车暂停 (${mode})`,
      });
      syncHistoryDot();
      if (isOverlaySurface) {
        showOverlayToast(`已刹车暂停 @${seat}`);
        renderOverlayShell(true);
      } else {
        draw();
      }
    },
    cancel: () => {
      if (btn !== null) btn.disabled = false;
    },
  });
}

/** 1-click Recovery / Restart for a failed or stalled seat.
 * @param {string} seat @param {string} line @param {HTMLButtonElement | null} [btn] */
function recoverSeat(seat, line, btn = null) {
  const targetLine = line || page.line || "";
  const snapObjs =
    targetLine === page.line
      ? page.status.objects
      : (page.allLines.get(targetLine)?.objects ?? new Map());
  const seatObj = snapObjs.get(seat);
  if (btn !== null) btn.disabled = true;

  const sigObj = /** @type {Record<string, unknown> | undefined} */ (seatObj?.["signals"]);
  const hasAbort = sigObj?.["abort"] !== null && typeof sigObj?.["abort"] === "object";
  const label = seatTitle(seatObj, seat) ?? `@${seat}`;

  queueUndoableAction({
    label: hasAbort ? `即将向「${label}」发送续跑指令` : `即将重启恢复 ${label}`,
    commitLabel: hasAbort ? "立即续跑" : "立即恢复",
    delayMs: 4000,
    commit: async () => {
      if (hasAbort) {
        await ask("seat.clear", { seat }, targetLine);
        await ask(
          "msg.publish",
          {
            subject: `seat.${seat}`,
            body: "[异常中断恢复] 上一轮执行在中途发生非主动中断，请核对当前工作进度并继续完成刚才未完成的任务。",
            mode: "turn",
          },
          targetLine,
        );
      } else {
        const r = await ask("seat.start", { seat }, targetLine);
        if (!r.ok && !page.demo) {
          await ask(
            "msg.publish",
            {
              subject: `seat.${seat}`,
              body: "[恢复重试] 请检查上次失败原因并恢复执行。",
              mode: "turn",
            },
            targetLine,
          );
        }
      }
      if (page.demo && seatObj !== undefined) {
        const targetMap =
          targetLine === page.line
            ? page.status.objects
            : (page.allLines.get(targetLine)?.objects ?? null);
        targetMap?.set(seat, {
          ...seatObj,
          state: "working",
          attention: null,
          waiting_for: null,
        });
        if (targetLine === page.line) page.statusRev++;
      }
      recordDecisionHistory(page.decisionHistory, {
        kind: "recover",
        line: targetLine,
        seat,
        summary: "重启并恢复席位运行",
      });
      syncHistoryDot();
      if (isOverlaySurface) {
        showOverlayToast(`已重启恢复 @${seat}`);
        renderOverlayShell(true);
      } else {
        draw();
      }
    },
    cancel: () => {
      if (btn !== null) btn.disabled = false;
    },
  });
}

/** Edge-triggered Web App proactive alert detector (never spams on initial load or line switch).
 * @param {import("./threads.js").AttentionItem[]} items
 * @param {{ proposals: import("./threads.js").DecisionProposal[], joins: import("./threads.js").DecisionJoin[] }} gov
 * @param {number} nowMs */
function checkWebAppAlerts(items, gov, nowMs) {
  if (isOverlaySurface || !page.connected || page.status.objects.size === 0) return;

  const lineKey = page.line ?? "default";
  const historyHydrated =
    page.backfillDone && page.fetching.size === 0 && msgFetchQueue.length === 0;

  const currentKeys = new Set([
    ...items.map((it) => it.key),
    ...gov.proposals.map((p) => `proposal|${p.proposal_id}`),
    ...gov.joins.map((j) => `join|${j.index}`),
  ]);

  if (!historyHydrated || !page.seenAlertsSeeded) {
    let added = false;
    for (const k of currentKeys) {
      if (!page.seenAlertKeys.has(k)) {
        page.seenAlertKeys.add(k);
        added = true;
      }
      if (!page.alertLastNotifiedAt.has(k)) page.alertLastNotifiedAt.set(k, nowMs);
    }
    if (added) writeBoundedSetPref(`${PREF_SEEN_ALERTS_PREFIX}${lineKey}`, page.seenAlertKeys);
    if (historyHydrated) page.seenAlertsSeeded = true;
  } else {
    const freshItems = items.filter((it) => !page.seenAlertKeys.has(it.key));
    const freshProposals = gov.proposals.filter(
      (p) => !page.seenAlertKeys.has(`proposal|${p.proposal_id}`),
    );
    const freshJoins = gov.joins.filter((j) => !page.seenAlertKeys.has(`join|${j.index}`));
    let added = false;
    for (const k of currentKeys) {
      if (!page.seenAlertKeys.has(k)) {
        page.seenAlertKeys.add(k);
        page.alertLastNotifiedAt.set(k, nowMs);
        added = true;
      }
    }
    if (added) writeBoundedSetPref(`${PREF_SEEN_ALERTS_PREFIX}${lineKey}`, page.seenAlertKeys);

    const topP = freshProposals[0];
    const topIt = freshItems[0];
    const topJ = freshJoins[0];

    if (topP !== undefined) {
      const isUrgent = topP.widens.length > 0;
      const prio = isUrgent ? "P0" : "P1";
      if (shouldNudgeInQuietMode(prio, page.quietMode)) {
        playNotificationChime(isUrgent);
        const openIt = () => openProposalSheet(topP);
        showLiveNudge({
          tone: isUrgent ? "alert" : "question",
          priority: prio,
          seat: "治理提案",
          title: topP.title,
          sub: isUrgent ? `放宽 ${topP.widens.length} 项权限，需本机口令核对` : "需人确认治理提案",
          actionLabel: "核对",
          sticky: isUrgent,
          drainMs: 3500,
          onAction: openIt,
        });
        fireBackgroundDesktopNotification({
          title: `Batolin ${isUrgent ? "权限预警" : "治理提案"} [${prio}]`,
          body: topP.title,
          tag: `batolin-prop-${topP.proposal_id}`,
          urgent: isUrgent,
          onAction: openIt,
        });
      }
    } else if (topIt !== undefined) {
      if (shouldNudgeInQuietMode(topIt.priority, page.quietMode)) {
        const isAlert =
          topIt.priority === "P0" ||
          topIt.kind === "failed" ||
          topIt.kind === "quota" ||
          topIt.kind === "permission";
        if (topIt.priority !== "P2") playNotificationChime(isAlert);
        const seatName = topIt.seat ?? topIt.title.split(" · ")[0] ?? "";
        const optCount = topIt.question?.optionItems.length ?? 0;
        const isIdeAskTop = topIt.question?.tool === "ask_question";
        const openIt = () => {
          if (topIt.question !== undefined && optCount > 0) {
            openDecisionSheet({
              key: topIt.key,
              line: page.line ?? "",
              seat: seatName,
              priority: topIt.priority,
              title: topIt.question.title ?? topIt.detail ?? topIt.title,
              detail: topIt.question.detail ?? topIt.question.text ?? topIt.detail,
              ...(topIt.threadId !== undefined ? { threadId: topIt.threadId } : {}),
              question: topIt.question,
            });
          } else if (isIdeAskTop && seatName !== "" && page.status.objects.has(seatName)) {
            if (page.view !== "now") showView("now");
            if (page.entryMode) setEntryMode(false, { stayTerritory: true });
            inspectSeat(seatName);
          } else {
            if (page.view !== "now") showView("now");
            if (page.entryMode) setEntryMode(false, { stayTerritory: true });
            toggleTriageOrDirectOpen({ forceOpen: true });
          }
        };
        showLiveNudge({
          tone: isAlert ? "alert" : "question",
          priority: topIt.priority,
          seat: seatName,
          title: topIt.detail || topIt.title,
          sub:
            freshItems.length > 1
              ? `共新增 ${freshItems.length} 条待你处理 · 4s 可 ⌘Z 撤销`
              : isIdeAskTop
                ? "Antigravity IDE 原生提问，点击查看全部选项"
                : topIt.priority === "P0"
                  ? "紧急阻塞，等待你的判断"
                  : "3.5 秒后自动收束至顶栏角标",
          actionLabel: optCount > 0 ? `决策 (${optCount})` : isIdeAskTop ? "查看提问" : "立即处理",
          sticky: topIt.priority === "P0",
          drainMs: topIt.priority === "P2" ? 3000 : 3500,
          onAction: openIt,
        });
        fireBackgroundDesktopNotification({
          title: `Batolin ${isAlert ? "预警" : "待拍板"} [${topIt.priority}] @${seatName}`,
          body: topIt.detail || topIt.title,
          tag: `batolin-att-${topIt.key}`,
          urgent: topIt.priority === "P0",
          onAction: openIt,
        });
      }
    } else if (topJ !== undefined && shouldNudgeInQuietMode("P1", page.quietMode)) {
      playNotificationChime(false);
      const openIt = () => openJoinSheet(topJ);
      showLiveNudge({
        tone: "question",
        priority: "P1",
        seat: topJ.device_name,
        title: `${topJ.rejoin ? "设备重连申请" : "新设备请求加入"}`,
        sub: topJ.verification_code ? `核对码 ${topJ.verification_code}` : "点击核对并认领",
        actionLabel: "认领",
        drainMs: 3500,
        onAction: openIt,
      });
    }
  }

  // Track fresh `kind=done` thread completions for brief emerald ✓ feedback.
  // Never seed or nudge before `backfillLine()` + in-flight `msg.get` hydration finishes,
  // and ignore historical threads whose `updated` timestamp predates this line activation.
  const doneIds = [...page.threads.values()]
    .filter((th) => th.status === "done")
    .map((th) => th.id);
  if (!historyHydrated || !page.seenDoneSeeded) {
    let added = false;
    for (const id of doneIds) {
      if (!page.seenDoneThreads.has(id)) {
        page.seenDoneThreads.add(id);
        added = true;
      }
    }
    if (added) writeBoundedSetPref(`${PREF_SEEN_DONE_PREFIX}${lineKey}`, page.seenDoneThreads);
    if (historyHydrated) page.seenDoneSeeded = true;
  } else {
    const newlyDone = doneIds.filter((id) => !page.seenDoneThreads.has(id));
    if (newlyDone.length > 0) {
      for (const id of newlyDone) page.seenDoneThreads.add(id);
      writeBoundedSetPref(`${PREF_SEEN_DONE_PREFIX}${lineKey}`, page.seenDoneThreads);
      const recentDone = newlyDone.filter((id) => {
        const th = page.threads.get(id);
        if (th === undefined) return false;
        const ts = Date.parse(th.updated);
        return !Number.isNaN(ts) && ts >= page.lineActivatedAt - 10_000;
      });
      if (recentDone.length > 0 && !page.quietMode) {
        const th = page.threads.get(recentDone[0] ?? "");
        if (th !== undefined) {
          const seatName = th.assignees[0] ?? th.opener;
          showLiveNudge({
            tone: "done",
            priority: "完成",
            seat: seatName,
            title: th.title,
            sub: "阶段任务已结案",
            actionLabel: "查看",
            drainMs: 2500,
            onAction: () => {
              showView("collab");
              selectThread(th.id, true);
            },
          });
        }
      }
    }
  }

  // Track fresh substantive natural turn completions for brief emerald ✓ feedback
  /** @type {{ id: string, seat: string, seatTitle: string | null, comp: import("./graph.js").SeatCompletion }[]} */
  const unreadComps = [];
  for (const [seatId, obj] of page.status.objects) {
    if (!isSeat(obj) || !isSeatUnreadCompletion(obj, page.ackedCompletions)) continue;
    const comp = seatCompletion(obj);
    if (comp === null) continue;
    // If user is already viewing this seat in the open modal, silently auto-ack without nudging!
    if (page.drawerOpen && page.queueSeat === seatId) {
      ackSeatCompletion(page.line ?? "", seatId, obj);
      continue;
    }
    unreadComps.push({ id: comp.id, seat: seatId, seatTitle: seatTitle(obj, seatId), comp });
  }
  if (!historyHydrated || !page.seenCompletionsSeeded) {
    let added = false;
    for (const c of unreadComps) {
      if (!page.seenCompletions.has(c.id)) {
        page.seenCompletions.add(c.id);
        added = true;
      }
    }
    if (added) writeBoundedSetPref(`${PREF_SEEN_COMP_PREFIX}${lineKey}`, page.seenCompletions);
    if (historyHydrated && page.status.objects.size > 0) page.seenCompletionsSeeded = true;
  } else {
    const freshAll = unreadComps.filter((c) => !page.seenCompletions.has(c.id));
    if (freshAll.length > 0) {
      for (const c of freshAll) page.seenCompletions.add(c.id);
      writeBoundedSetPref(`${PREF_SEEN_COMP_PREFIX}${lineKey}`, page.seenCompletions);
      const freshSubs = freshAll.filter((c) => {
        if (!c.comp.substantive) return false;
        const ts = Date.parse(c.comp.finishedAt);
        return Number.isNaN(ts) || ts >= page.lineActivatedAt - 10_000;
      });
      if (freshSubs.length > 0 && !page.quietMode) {
        const hit = freshSubs[0];
        if (hit !== undefined) {
          const isAsk = hit.comp.kind === "needs_input";
          showLiveNudge({
            tone: isAsk ? "question" : "done",
            priority: isAsk ? "等你回复" : "完成",
            seat: hit.seatTitle ?? hit.seat,
            title: hit.comp.title,
            sub: hit.comp.summary,
            actionLabel: isAsk ? "去回复" : "查看结果",
            drainMs: 2800,
            onAction: () => openSeatDrawer(hit.seat),
          });
        }
      }
    }
  }
}

/** Anti-stall overdue SLA reminder check (runs on 30s tick even when tab is backgrounded). */
function checkOverdueReminders() {
  if (isOverlaySurface || !page.connected || !page.notifyPrefs.overdueRemind) return;
  const nowMs = Date.now();
  const visibleItems = attentionItems(
    page.status.objects,
    page.threads,
    page.localDevice,
    page.priorityOverrides,
  ).filter((it) => !page.archivedAlerts.has(it.key));
  const due = overdueAttentionItems(
    visibleItems,
    page.alertLastNotifiedAt,
    page.alertRemindCount,
    nowMs,
    { quietMode: page.quietMode, maxReminders: 3 },
  );
  if (due.length === 0) return;
  const top = due[0];
  if (top === undefined) return;
  for (const it of due) {
    page.alertLastNotifiedAt.set(it.key, nowMs);
    page.alertRemindCount.set(it.key, (page.alertRemindCount.get(it.key) ?? 0) + 1);
  }
  const seatName = top.seat ?? top.title.split(" · ")[0] ?? "";
  const isAlert = top.priority === "P0" || top.kind === "failed" || top.kind === "quota";
  if (top.priority !== "P2") playNotificationChime(isAlert);
  const optCount = top.question?.optionItems.length ?? 0;
  const openIt = () => {
    if (top.question !== undefined && optCount > 0) {
      openDecisionSheet({
        key: top.key,
        line: page.line ?? "",
        seat: seatName,
        priority: top.priority,
        title: top.question.title ?? top.detail ?? top.title,
        detail: top.question.detail ?? top.question.text ?? top.detail,
        ...(top.threadId !== undefined ? { threadId: top.threadId } : {}),
        question: top.question,
      });
    } else {
      if (page.view !== "now") showView("now");
      if (page.entryMode) setEntryMode(false, { stayTerritory: true });
      toggleTriageOrDirectOpen({ forceOpen: true });
    }
  };
  showLiveNudge({
    tone: isAlert ? "alert" : "question",
    priority: top.priority,
    seat: seatName,
    title: `超时复提 · ${top.detail || top.title}`,
    sub: due.length > 1 ? `另有 ${due.length - 1} 项待决已超时` : "防遗忘二次提醒",
    actionLabel: optCount > 0 ? `决策 (${optCount})` : "立即处理",
    sticky: top.priority === "P0",
    drainMs: 3500,
    onAction: openIt,
  });
  fireBackgroundDesktopNotification({
    title: `Batolin 超时复提 [${top.priority}] @${seatName}`,
    body: top.detail || top.title,
    tag: `batolin-overdue-${top.key}`,
    urgent: top.priority === "P0",
    onAction: openIt,
  });
}

function closeNotifyPopover() {
  if (!page.notifyPopoverOpen) return;
  page.notifyPopoverOpen = false;
  const pop = document.getElementById("notify-popover");
  if (pop !== null) pop.hidden = true;
  document.getElementById("notify-toggle-btn")?.setAttribute("aria-expanded", "false");
}

function renderNotifyPopover() {
  const pop = document.getElementById("notify-popover");
  if (pop === null) return;
  pop.hidden = !page.notifyPopoverOpen;
  document
    .getElementById("notify-toggle-btn")
    ?.setAttribute("aria-expanded", String(page.notifyPopoverOpen));
  if (!page.notifyPopoverOpen) return;
  pop.replaceChildren();

  const head = document.createElement("div");
  head.className = "np-head";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "关闭 (Esc)";
  closeBtn.append(iconEl(document, "close", { size: 11 }));
  closeBtn.addEventListener("click", closeNotifyPopover);
  head.append(t("h3", "主动提醒（顶部主视觉优先）"), closeBtn);

  /** @param {string} title @param {string} sub @param {boolean} on @param {() => void} onToggle */
  const mkToggleRow = (title, sub, on, onToggle) => {
    const row = document.createElement("div");
    row.className = "np-row";
    const txt = document.createElement("div");
    txt.className = "np-row-text";
    txt.append(
      t("span", title, { className: "np-row-title" }),
      t("span", sub, { className: "np-row-sub" }),
    );
    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = `np-toggle${on ? " is-on" : ""}`;
    sw.setAttribute("aria-pressed", String(on));
    sw.addEventListener("click", onToggle);
    row.append(txt, sw);
    return row;
  };

  const permState = typeof Notification === "undefined" ? "不支持" : Notification.permission;
  const popupSub =
    permState === "denied"
      ? "浏览器已禁止通知权限，请在站点设置放行"
      : "仅切走标签页时弹出；默认关闭以防与悬浮主视觉重复";

  const soundRow = mkToggleRow(
    "合成提示音",
    "P0 急促三音 · P1 柔和双音 · P2 静音",
    page.notifyPrefs.sound,
    () => {
      saveNotifyPrefs({ sound: !page.notifyPrefs.sound });
      if (page.notifyPrefs.sound) playNotificationChime(false);
      renderNotifyPopover();
    },
  );
  const popupRow = mkToggleRow(
    "后台标签桌面弹窗",
    popupSub,
    page.notifyPrefs.browserPopup && permState === "granted",
    () => {
      if (typeof Notification === "undefined") return;
      if (page.notifyPrefs.browserPopup) {
        saveNotifyPrefs({ browserPopup: false });
        renderNotifyPopover();
        return;
      }
      if (Notification.permission === "granted") {
        saveNotifyPrefs({ browserPopup: true });
        renderNotifyPopover();
      } else if (Notification.permission !== "denied") {
        void Notification.requestPermission().then((res) => {
          saveNotifyPrefs({ browserPopup: res === "granted" });
          renderNotifyPopover();
        });
      }
    },
  );
  const slaRow = mkToggleRow(
    "防遗忘超时复提",
    "P0 15m · P1 30m · P2 60m（最多 3 次）",
    page.notifyPrefs.overdueRemind,
    () => {
      saveNotifyPrefs({ overdueRemind: !page.notifyPrefs.overdueRemind });
      renderNotifyPopover();
    },
  );

  const testRow = document.createElement("div");
  testRow.className = "np-test-row";
  const testQ = document.createElement("button");
  testQ.type = "button";
  testQ.className = "np-test-btn";
  testQ.textContent = "测试提问 ?";
  testQ.addEventListener("click", () => {
    playNotificationChime(false);
    showLiveNudge({
      tone: "question",
      priority: "P1",
      seat: "ui-ux",
      title: "示例：440 处产物冲突等待拍板（方案 A · 3.5s 收束）",
      sub: "点击右侧按钮可直达决策卡",
      actionLabel: "决策",
      drainMs: 3500,
      onAction: () => toggleTriageOrDirectOpen({ forceOpen: true }),
    });
    closeNotifyPopover();
  });
  const testA = document.createElement("button");
  testA.type = "button";
  testA.className = "np-test-btn";
  testA.textContent = "测试预警 !";
  testA.addEventListener("click", () => {
    playNotificationChime(true);
    showLiveNudge({
      tone: "alert",
      priority: "P0",
      seat: "prod-guard",
      title: "示例：检测到权限放宽或席位故障（常驻至处理）",
      sub: "P0 预警不自动消失，点 × 暂收",
      actionLabel: "查看",
      sticky: true,
      onAction: () => toggleTriageOrDirectOpen({ forceOpen: true }),
    });
    closeNotifyPopover();
  });
  const testOk = document.createElement("button");
  testOk.type = "button";
  testOk.className = "np-test-btn";
  testOk.textContent = "测试完成 ✓";
  testOk.addEventListener("click", () => {
    showLiveNudge({
      tone: "done",
      priority: "完成",
      seat: "promo-video",
      title: "示例：阶段产物生成完成",
      sub: "2.5 秒后自动收束",
      drainMs: 2500,
    });
    closeNotifyPopover();
  });
  testRow.append(testQ, testA, testOk);

  pop.append(head, soundRow, popupRow, slaRow, testRow);
}

/** Syncs Quiet Mode toggle state across Web App header, Overlay footer, and native macOS app. */
function setQuietMode(/** @type {boolean} */ enabled) {
  page.quietMode = enabled;
  writePref(PREF_QUIET_MODE, enabled ? "1" : "0");
  const hdrBtn = document.getElementById("quiet-toggle-btn");
  if (hdrBtn !== null) {
    hdrBtn.classList.toggle("is-quiet-on", enabled);
    hdrBtn.setAttribute("aria-pressed", String(enabled));
    hdrBtn.title = enabled
      ? "分级静默已开启（仅 P0 弹窗，点击恢复全部提醒）"
      : "分级静默模式（压制 P1/P2 自动弹窗，保留 P0 紧急提醒）";
  }
  const ovBtn = document.getElementById("ov-quiet-btn");
  if (ovBtn !== null) {
    ovBtn.classList.toggle("is-quiet-on", enabled);
    ovBtn.setAttribute("aria-pressed", String(enabled));
  }
  postNativeOverlay({ type: "quietMode", enabled });
}

// --- Secondary View: Collab (`#view-collab`) ---------------------------------------------------

/** @param {string | null} id @param {boolean} explicit */
function selectThread(id, explicit) {
  page.thread = id;
  page.picked = explicit;
  lastCollabTargetKey = "";
  if (page.view === "collab") renderCollabView(Date.now());
}

/** @param {number} now */
function renderCollabView(now) {
  const pillsEl = document.getElementById("tasks-status-pills");
  if (pillsEl !== null) {
    /** @type {{ id: "all" | "needs_you" | "active" | "done", label: string }[]} */
    const defs = [
      { id: "all", label: "全部" },
      { id: "needs_you", label: "待决" },
      { id: "active", label: "活跃" },
      { id: "done", label: "已结" },
    ];
    pillsEl.replaceChildren(
      ...defs.map((d) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `tasks-st-pill${page.collabStatus === d.id ? " is-on" : ""}`;
        b.textContent = d.label;
        b.addEventListener("click", () => {
          page.collabStatus = d.id;
          draw();
        });
        return b;
      }),
    );
  }
  const hub = hubName();
  /** @type {import("./collab.js").View} */
  const v = {
    threads: page.threads,
    line: page.line,
    states: page.status.objects,
    deliveries: page.deliveries,
    rules: page.rules,
    localDevice: page.localDevice,
    me: page.me,
    selected: page.thread,
    now,
    demo: page.demo,
    searchQuery: page.collabSearch,
    statusFilter: page.collabStatus,
    archivedAlerts: page.archivedAlerts,
    onSelect: (id) => selectThread(id, true),
    onCustomizeAvatar: (seat, triggerEl) => openAvatarPopover(seat, triggerEl),
    onClear: (seat) => void clearSeat(seat),
    onToggleClose: (id) => {
      if (page.closedThreads.has(id)) page.closedThreads.delete(id);
      else page.closedThreads.add(id);
      if (page.line !== null) writeSetPref(`${PREF_CLOSED_PREFIX}${page.line}`, page.closedThreads);
      draw();
    },
    onFocusReply: (seat) => {
      const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
      if ([...sel.options].some((opt) => opt.value === seat)) sel.value = seat;
      syncCollabTargetPickerButton();
      updateCollabGuard();
      el("composer-text").focus();
    },
    onCopy: copyText,
    onChooseOption: (seat, o, opt, btn) => {
      const sq = seatQuestion(o);
      if (sq === null) return;
      const prio = deriveDecisionPriority({
        kind: sq.kind === "permission" ? "permission" : "question",
        priority: sq.priority,
        title: sq.title ?? undefined,
        detail: sq.text ?? undefined,
      });
      executeDecisionChoice(
        {
          key: seatAttentionKey(seat, o),
          line: page.line ?? "",
          seat,
          priority: prio,
          title: sq.title ?? sq.text ?? `@${seat} 决策`,
          detail: sq.detail ?? sq.text ?? "",
          ...(page.thread !== null ? { threadId: page.thread } : {}),
          question: sq,
        },
        `[决策方案 ${opt.id}] ${opt.label}`,
        { btn: btn ?? null, autoAdvance: false },
      );
    },
    onOpenDecision: (seat, o) => {
      const sq = seatQuestion(o);
      if (sq === null) return;
      const prio = deriveDecisionPriority({
        kind: sq.kind === "permission" ? "permission" : "question",
        priority: sq.priority,
        title: sq.title ?? undefined,
        detail: sq.text ?? undefined,
      });
      openDecisionSheet({
        key: seatAttentionKey(seat, o),
        line: page.line ?? "",
        seat,
        priority: prio,
        title: sq.title ?? sq.text ?? `@${seat} 决策`,
        detail: sq.detail ?? sq.text ?? "",
        ...(page.thread !== null ? { threadId: page.thread } : {}),
        question: sq,
      });
    },
  };
  renderTasks(el("tasks"), el("tasks-coverage"), v);
  renderRoster(el("roster"), v);
  renderThread({ head: el("thread-head"), body: el("thread-body") }, v);
  renderRelations({ map: el("rel-map"), list: el("rel-list"), people: el("participants") }, v);

  const active = page.thread !== null ? (page.threads.get(page.thread) ?? null) : null;
  const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const ta = /** @type {HTMLTextAreaElement} */ (el("composer-text"));
  const seats = [...page.status.objects.values()]
    .filter((o) => isSeat(o))
    .map((o) => String(o["seat"]))
    .sort((a, b) => a.localeCompare(b));
  const autoPreview = previewAutoSpawn(page.line, page.status.objects);
  const targetKey = `${page.thread ?? ""}|${seats.join(",")}|${autoPreview?.seatName ?? ""}`;
  if (targetKey !== lastCollabTargetKey) {
    lastCollabTargetKey = targetKey;
    /** @type {HTMLOptionElement[]} */
    const opts = [];
    if (autoPreview !== null) {
      const opt = document.createElement("option");
      opt.value = AUTO_NEW_TARGET;
      opt.textContent = visible(`+ 自动新建 @${autoPreview.seatName}`);
      opts.push(opt);
    }
    for (const s of seats) {
      const opt = document.createElement("option");
      opt.value = s;
      const lbl = seatTitle(page.status.objects.get(s), s);
      opt.textContent = visible(lbl && lbl !== s ? `${lbl} (@${s})` : `@${s}`);
      opts.push(opt);
    }
    if (opts.length === 0) {
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "暂无席位（按 N 新建 Agent）";
      emptyOpt.disabled = true;
      opts.push(emptyOpt);
    }
    sel.replaceChildren(...opts);
    const defaultSeat =
      active !== null
        ? (active.assignees[0] ?? hub ?? seats[0] ?? (autoPreview ? AUTO_NEW_TARGET : ""))
        : (hub ?? (autoPreview ? AUTO_NEW_TARGET : (seats[0] ?? "")));
    sel.value = defaultSeat;
  }
  syncCollabTargetPickerButton();
  const canSend = sel.value !== "";
  ta.disabled = !canSend;
  ta.placeholder = !canSend
    ? "当前 Line 暂无可用席位，按 N 新建 Agent…"
    : sel.value === AUTO_NEW_TARGET
      ? "直接输入任务将自动新建 Agent 并开启新线程… (⌘↵)"
      : "回复或输入指令… (⌘↵)";
  updateCollabGuard();
}

function updateCollabGuard() {
  const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const target = sel.value;
  const isAuto = target === AUTO_NEW_TARGET;
  const hub = hubName();
  const nowMode = /** @type {HTMLInputElement} */ (el("composer-now-mode")).checked
    ? "now"
    : "turn";
  const autoPreview = isAuto ? previewAutoSpawn(page.line, page.status.objects) : null;
  const o = !isAuto && target ? page.status.objects.get(target) : undefined;
  const g =
    !isAuto && target
      ? dispatchGuard(o, target, hub, page.localDevice)
      : {
          blocked: false,
          reason:
            isAuto && autoPreview !== null
              ? `将按 0031 通配 (${autoPreview.pool.prefix}*) 自动创建 @${autoPreview.seatName}`
              : "",
          bypassingHub: false,
          remote: Boolean(autoPreview?.pool.remote),
          device: autoPreview?.pool.deviceName ?? page.localDevice,
          skipPerm: false,
          canDirectQuestion: false,
        };
  /** @type {{ text: string, tone: "warn" | "bad" }[]} */
  const risks = [];
  if (g.remote) risks.push({ text: `跨机 · ${g.device}`, tone: "warn" });
  if (nowMode === "now") risks.push({ text: "now 打断", tone: "bad" });
  if (g.skipPerm) risks.push({ text: "跳过确认", tone: "bad" });
  el("composer-mode").textContent = nowMode;
  el("composer-cc-wrap").hidden = !(g.bypassingHub && !g.canDirectQuestion && !g.blocked);
  el("composer-guard").hidden = g.reason === "";
  el("composer-guard").textContent = g.reason ? visible(g.reason) : "";
  const risksEl = el("composer-risks");
  risksEl.replaceChildren();
  for (const r of risks) {
    risksEl.append(t("span", r.text, { className: `risk-tag${r.tone === "bad" ? " bad" : ""}` }));
  }
  risksEl.hidden = risks.length === 0;
  /** @type {HTMLButtonElement} */ (el("composer-send")).disabled = !target || g.blocked;
}

async function sendFromCollabComposer() {
  if (page.sending.collab) return;
  const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const ta = /** @type {HTMLTextAreaElement} */ (el("composer-text"));
  const rawBody = ta.value.trim();
  if (!rawBody || page.line === null) {
    if (!rawBody) {
      triggerShake(el("composer"));
      ta.focus();
    }
    return;
  }
  const resolved = resolveAutoOrNamedTarget(rawBody, sel.value, page.line, page.status.objects);
  if (!resolved.ok) {
    el("composer-note").textContent = visible(resolved.error);
    triggerShake(el("composer"));
    return;
  }
  const target = resolved.seat;
  const body = resolved.body;
  if (!body || !target) {
    triggerShake(el("composer"));
    ta.focus();
    return;
  }
  const active = page.thread !== null ? (page.threads.get(page.thread) ?? null) : null;
  const mode = /** @type {HTMLInputElement} */ (el("composer-now-mode")).checked ? "now" : "turn";
  const lastMsg = !resolved.isNew ? active?.messages[active.messages.length - 1] : undefined;
  const sendBtn = /** @type {HTMLButtonElement | null} */ (
    document.getElementById("composer-send")
  );
  page.sending.collab = true;
  if (sendBtn !== null) sendBtn.disabled = true;
  /** @type {Awaited<ReturnType<typeof ask>>} */
  let r;
  try {
    r = await ask(
      "msg.publish",
      {
        subject: `seat.${target}`,
        body,
        mode,
        ...(lastMsg !== undefined ? { reply_to: lastMsg.id } : {}),
      },
      page.line,
    );
  } finally {
    page.sending.collab = false;
    if (sendBtn !== null) sendBtn.disabled = false;
  }
  if (!r.ok) {
    el("composer-note").textContent = visible(`${r.error.code}: ${r.error.message ?? ""}`);
    return;
  }
  if (resolved.isNew && resolved.pool !== null) {
    recordSpawnedNameInLocalStatus(page.line, resolved.pool.prefix, target);
    lastCollabTargetKey = "";
  }
  el("composer-note").textContent = "";
  ta.value = "";
  morphButtonInPlace(
    document.getElementById("composer-send"),
    [iconEl(document, "check", { size: 12 }), t("span", resolved.isNew ? "已新建派发" : "已送达")],
    { morphClass: "is-morphed-gold", revertMs: 1100 },
  );
  const msgId = String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "");
  if (msgId) {
    void fetchMessage(msgId, true).then(() => {
      if (page.thread === null && page.threads.has(msgId)) selectThread(msgId, true);
    });
  }
  draw();
  requestAnimationFrame(() => {
    const bodyEl = el("thread-body");
    bodyEl.scrollTo({ top: bodyEl.scrollHeight, behavior: "smooth" });
  });
}

// --- Ops View: Log, Queue, Accounts, Doctor, Rules ---------------------------------------------

/** @param {Record<string, unknown>} record */
function addLogRow(record) {
  const row = logRow(record);
  const key = `${row.ts}|${row.messageId ?? ""}|${row.text}`;
  if (page.seenLogKeys.has(key)) return;
  page.seenLogKeys.add(key);
  page.logRows.unshift({ key, ...row });
  if (page.logRows.length > MAX_LOG_ROWS) {
    const dropped = page.logRows.pop();
    if (dropped !== undefined) page.seenLogKeys.delete(dropped.key);
  }
  keyedList(
    el("log"),
    page.logRows,
    (r) => r.key,
    (r) => {
      const li = document.createElement("li");
      li.append(t("time", r.ts.replace(/^.*T/, "").replace(/\..*$/, "")), t("span", ` ${r.text}`));
      if (r.messageId !== null) {
        const id = r.messageId;
        li.className = "is-clickable";
        li.dataset["msgId"] = id;
        li.title = "点击查看完整消息详情";
        li.addEventListener("click", () => void showMessage(id));
      }
      return li;
    },
    (li, r) => {
      li.classList.toggle(
        "is-selected",
        r.messageId !== null && r.messageId === page.activeLogMsgId,
      );
    },
  );
}

function closeMessageInspector() {
  page.activeLogMsgId = null;
  el("message").replaceChildren();
  for (const li of el("log").querySelectorAll("li.is-selected")) {
    li.classList.remove("is-selected");
  }
}

/** @param {string} id */
async function showMessage(id) {
  const target = el("message");
  if (page.activeLogMsgId === id) {
    closeMessageInspector();
    return;
  }
  const r = await ask("msg.get", { message_id: id }, page.line);
  if (!r.ok) return showError(target, r);
  page.activeLogMsgId = id;
  for (const li of el("log").querySelectorAll("li[data-msg-id]")) {
    li.classList.toggle("is-selected", li.getAttribute("data-msg-id") === id);
  }
  const m = /** @type {Record<string, unknown>} */ (r.result);
  const head = document.createElement("div");
  head.className = "message-head";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "收起消息详情";
  closeBtn.setAttribute("aria-label", "收起消息详情");
  closeBtn.append(iconEl(document, "close", { size: 11 }));
  closeBtn.addEventListener("click", closeMessageInspector);
  head.append(t("h3", `message ${id}`), closeBtn);
  target.replaceChildren(
    head,
    t("pre", JSON.stringify({ ...m, body: undefined }, null, 2), { multiline: true }),
    t("pre", m["body"] ?? "", { multiline: true }),
  );
}

function queueKey() {
  return JSON.stringify([page.line, page.queueSeat]);
}

async function loadQueue() {
  const seat = page.queueSeat;
  if (seat === null || !page.connected) return;
  const target = el("drawer-queue");
  const ticket = page.queueTickets.begin(queueKey());
  const r = await ask("queue.list", { seat }, page.line);
  if (!page.queueTickets.current(ticket, queueKey())) return;
  if (!r.ok) return showError(target, r);

  const rawRows = queueRows(/** @type {never} */ (r.result));
  const conds = conditionalTasks(page.messages.values(), page.threads).filter(
    (c) => c.targetSeat === seat,
  );
  el("drawer-queue-cnt").textContent = String(rawRows.length + conds.length);

  if (rawRows.length === 0 && conds.length === 0) {
    target.replaceChildren(t("li", "队列为空", { className: "hint" }));
    return;
  }
  target.replaceChildren();

  for (const c of conds) {
    const li = document.createElement("li");
    const main = document.createElement("div");
    main.className = "q-main";
    main.append(
      t("span", `conditional · 等 ${c.pending.length} 项`, { className: "stage is-cond" }),
      t("span", c.body.slice(0, 60)),
    );
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "tl-release-btn";
    btn.append(iconEl(document, "play", { size: 9 }), t("span", "放行"));
    btn.addEventListener("click", () => void releaseConditional(c.id));
    li.append(main, btn);
    target.append(li);
  }

  for (const row of rawRows) {
    const li = document.createElement("li");
    const main = document.createElement("div");
    main.className = "q-main";
    main.append(t("span", row.text, { className: "mono" }));
    li.append(main);
    if (row.messageId !== null) {
      const id = row.messageId;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ic-btn sm";
      b.title = "在运维日志中查看原始信封";
      b.append(iconEl(document, "external-arrow", { size: 11 }));
      b.addEventListener("click", () => {
        closeDrawer();
        showView("dev");
        void showMessage(id);
      });
      li.append(b);
    }
    target.append(li);
  }
}

/** 0034 Seat lifecycle control (`seat.start` / `seat.stop`) with optimistic visual feedback.
 * @param {"seat.start" | "seat.stop"} op
 * @param {string} seat
 * @param {HTMLButtonElement | null} [btn]
 */
async function lifecycleSeatAction(op, seat, btn = null) {
  if (page.line === null) return;
  if (page.demo && !page.uiApiV1) {
    const o = page.status.objects.get(seat);
    if (o !== undefined) {
      const nextState = op === "seat.start" ? "idle" : "unknown";
      page.status.objects.set(seat, {
        ...o,
        state: nextState,
        ...(op === "seat.start" ? { attention: null, waiting_for: null } : {}),
      });
      page.statusRev++;
      if (btn !== null) {
        morphButtonInPlace(btn, [iconEl(document, "check", { size: 11 })], {
          morphClass: "is-morphed-gold",
          revertMs: 900,
        });
      }
      renderSeatDrawer();
      draw();
    }
    return;
  }
  const r = await ask(op, { seat }, page.line);
  if (r.ok) {
    if (btn !== null) {
      morphButtonInPlace(btn, [iconEl(document, "check", { size: 11 })], {
        morphClass: "is-morphed-gold",
        revertMs: 900,
      });
    }
    page.statusRev++;
    draw();
  } else if (btn !== null) {
    triggerShake(btn);
    btn.title = `${op}: ${r.error.code}`;
  }
}

/** @param {unknown} rawList */
function applyPrimaryList(rawList) {
  if (!Array.isArray(rawList)) return;
  const next = new Map();
  for (const raw of rawList) {
    if (raw === null || typeof raw !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (raw);
    const ln = typeof rec["line"] === "string" ? rec["line"] : (page.line ?? "");
    const seat = typeof rec["seat"] === "string" ? rec["seat"] : "";
    if (!ln || !seat) continue;
    let set = next.get(ln);
    if (set === undefined) {
      set = new Set();
      next.set(ln, set);
    }
    set.add(seat);
  }
  page.primarySeats = next;
}

async function loadPrimarySeats() {
  if (!page.uiApiV1) return;
  const r = await ask("primary.list");
  if (!r.ok || !Array.isArray(r.result)) return;
  applyPrimaryList(r.result);
  draw();
}

function renderAccountsRack() {
  const target = el("accounts");
  const list = page.rawAccountsList;
  page.localAccounts = list.map((a) => ({
    host: String(a.host ?? "claude-code"),
    ...(typeof a.config_dir === "string" ? { config_dir: a.config_dir } : {}),
    ...(typeof a.hook === "string" ? { hook: a.hook } : {}),
  }));
  if (page.entryMode) renderEntryDesk();

  /** @type {Map<string, typeof list>} */
  const byHost = new Map();
  for (const item of list) {
    const h = typeof item.host === "string" ? item.host : "other";
    const arr = byHost.get(h) ?? [];
    arr.push(item);
    byHost.set(h, arr);
  }

  const nodes = [];
  for (const [host, items] of byHost) {
    const g = document.createElement("div");
    g.className = "acct-group";
    g.append(t("h4", host));
    for (const acc of items) {
      const dir = typeof acc.config_dir === "string" ? acc.config_dir : "~";
      const hookStr = typeof acc.hook === "string" ? acc.hook : "";
      const hookOk = hookStr.includes("installed") && !hookStr.includes("not");
      const isExplicit =
        hookStr.includes("explicit") || acc.default_account === "explicit" || host === "dsh";
      const sessRaw = acc.sessions !== undefined ? String(acc.sessions) : "";
      const sessNum = /\d+/.exec(sessRaw)?.[0] ?? "0";

      const row = document.createElement("div");
      row.className = "acct-row-item";
      row.title = `${host} · ${dir} · ${hookStr || "hook unknown"} · sessions ${sessRaw || "none"}`;

      const left = document.createElement("div");
      left.className = "acct-row-left";
      const led = document.createElement("i");
      led.className = `acct-led${hookOk ? "" : " is-warn"}`;
      left.append(
        led,
        iconEl(document, hostIconName(host), { size: 12 }),
        t("span", dir, { className: "acct-dir" }),
      );

      const right = document.createElement("div");
      right.className = "acct-row-right";
      if (acc.default === true) {
        const starTag = document.createElement("span");
        starTag.className = "acct-tag is-gold";
        starTag.title = "默认账号";
        starTag.append(iconEl(document, "star-solid", { size: 9 }));
        right.append(starTag);
      }
      if (isExplicit) {
        const expTag = document.createElement("span");
        expTag.className = "acct-tag";
        expTag.title = "#390 显式接管账号 (default_account: explicit)";
        expTag.append(iconEl(document, "shield", { size: 9 }), t("span", "exp"));
        right.append(expTag);
      }
      if (!hookOk) {
        const warnTag = document.createElement("span");
        warnTag.className = "acct-tag is-warn";
        warnTag.title = hookStr || "未安装 hook";
        warnTag.append(iconEl(document, "alert", { size: 9 }));
        right.append(warnTag);
      }
      const cntTag = t("span", sessNum, {
        className: `acct-tag${sessNum !== "0" ? " is-ok" : ""}`,
      });
      cntTag.title = `活跃会话: ${sessRaw || "none"}`;
      right.append(cntTag);

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "ic-btn sm acct-rm-btn";
      rmBtn.title = `移除接管 ${dir} (account.remove)`;
      rmBtn.setAttribute("aria-label", `移除 ${dir}`);
      rmBtn.append(iconEl(document, "trash", { size: 11 }));
      rmBtn.addEventListener("click", async () => {
        if (page.demo && !page.uiApiV1) {
          page.rawAccountsList = page.rawAccountsList.filter(
            (x) => !(x.host === acc.host && x.config_dir === acc.config_dir),
          );
          renderAccountsRack();
          return;
        }
        const res = await ask("account.remove", { host, config_dir: dir });
        if (res.ok) void loadAccounts();
        else triggerShake(row);
      });
      right.append(rmBtn);

      row.append(left, right);
      g.append(row);
    }
    nodes.push(g);
  }
  target.replaceChildren(...(nodes.length > 0 ? nodes : [t("p", "无账号", { className: "hint" })]));
}

async function loadAccounts() {
  const target = el("accounts");
  const r = await ask("account.list");
  if (!r.ok) return showError(target, r);
  page.rawAccountsList = Array.isArray(r.result)
    ? /** @type {{ host?: string, config_dir?: string, default?: boolean, default_account?: string, hook?: string, sessions?: string | number }[]} */ (
        r.result
      )
    : [];
  renderAccountsRack();
}

async function loadDoctor() {
  const target = el("doctor");
  target.replaceChildren(t("p", "检查中…", { className: "hint" }));
  const r = await ask("doctor");
  if (!r.ok) return showError(target, r);
  const groups = doctorGroups(/** @type {never} */ (r.result));
  page.doctorWarnings = [...groups.error, ...groups.warning];
  if (page.paletteOpen) renderNowCommandSurface();
  const nodes = [];
  for (const level of /** @type {const} */ (["error", "warning", "info"])) {
    if (groups[level].length === 0) continue;
    const g = document.createElement("div");
    g.className = "doc-group";
    g.append(t("h4", `${level} (${groups[level].length})`));
    for (const c of groups[level]) {
      g.append(t("div", `${c.code}: ${c.message}`, { className: `doc-row ${level}` }));
    }
    nodes.push(g);
  }
  target.replaceChildren(...nodes);
}

function renderRulesPanel() {
  const target = el("rules");
  el("rules-edit-btn").hidden = page.rulesEditing;
  el("rules-save-btn").hidden = !page.rulesEditing;
  el("rules-cancel-btn").hidden = !page.rulesEditing;
  if (page.rulesEditing) {
    const ta = document.createElement("textarea");
    ta.id = "rules-editor-input";
    ta.className = "rules-editor";
    ta.spellcheck = false;
    ta.value = page.rulesRawJson;
    target.replaceChildren(t("div", page.rulesSourceHeading, { className: "hint" }), ta);
    ta.focus();
  } else {
    target.replaceChildren(
      t("div", page.rulesSourceHeading, { className: "hint" }),
      t("pre", page.rulesRawJson, { multiline: true }),
    );
  }
}

/** @param {boolean} ok @param {string} msg @param {string} [detail] */
function setRulesVerdict(ok, msg, detail = "") {
  const v = el("rules-verdict");
  v.hidden = false;
  v.className = `rules-verdict${ok ? "" : " is-bad"}`;
  v.title = detail || msg;
  v.replaceChildren(iconEl(document, ok ? "check" : "alert", { size: 10 }), t("span", msg));
}

function clearRulesVerdict() {
  const v = el("rules-verdict");
  v.hidden = true;
  v.title = "";
  v.replaceChildren();
}

async function checkCurrentRules() {
  if (page.line === null) return;
  let body = page.rulesRawJson;
  const ed = /** @type {HTMLTextAreaElement | null} */ (
    document.getElementById("rules-editor-input")
  );
  if (page.rulesEditing && ed !== null) body = ed.value;
  try {
    JSON.parse(body);
  } catch (err) {
    setRulesVerdict(false, "JSON 语法错误", err instanceof Error ? err.message : String(err));
    return;
  }
  const r = await ask("rules.check", { line: page.line, text: body }, page.line);
  if (r.ok) setRulesVerdict(true, "OK");
  else setRulesVerdict(false, r.error.code, r.error.message ?? "");
}

async function saveEditedRules() {
  if (page.line === null) return;
  const ed = /** @type {HTMLTextAreaElement | null} */ (
    document.getElementById("rules-editor-input")
  );
  if (ed === null) return;
  const text = ed.value;
  /** @type {Record<string, unknown>} */
  let parsed;
  try {
    parsed = /** @type {Record<string, unknown>} */ (JSON.parse(text));
  } catch (err) {
    setRulesVerdict(false, "JSON 语法错误", err instanceof Error ? err.message : String(err));
    triggerShake(ed);
    return;
  }
  if (page.demo && !page.uiApiV1) {
    page.rulesEditing = false;
    page.rules = parsed;
    page.rulesRawJson = JSON.stringify(parsed, null, 2);
    page.rulesRev++;
    setRulesVerdict(true, "SAVED");
    renderRulesPanel();
    draw();
    return;
  }
  const r = await ask("rules.write", { line: page.line, text, rules: parsed }, page.line);
  if (!r.ok) {
    setRulesVerdict(false, r.error.code);
    triggerShake(ed);
    return;
  }
  page.rulesEditing = false;
  page.rules = parsed;
  page.rulesRawJson = JSON.stringify(parsed, null, 2);
  page.rulesRev++;
  setRulesVerdict(true, "SAVED");
  renderRulesPanel();
  draw();
}

async function loadRules() {
  const target = el("rules");
  const line = page.line;
  if (line === null) return;
  const r = await ask("rules.show", { line });
  if (page.line !== line) return;
  if (!r.ok) return showError(target, r);
  const shown = /** @type {{ rules: Record<string, unknown> | null }} */ (r.result);
  page.rules = shown.rules;
  page.rulesRev++;
  const v = rulesView(/** @type {never} */ (r.result));
  page.rulesSourceHeading = v.heading;
  page.rulesRawJson = v.json;
  page.rulesEditing = false;
  el("rules-verdict").hidden = true;
  renderRulesPanel();
  draw();
}

// --- View Switching & Connection ---------------------------------------------------------------

/** @param {"now" | "collab" | "dev"} view */
/** @param {"now" | "collab" | "dev"} view @param {{ forceCanvas?: boolean }} [opts] */
function showView(view, opts = {}) {
  const changed = page.view !== view;
  closeEntryPopover();
  closePopover();
  hideTooltips();
  page.view = view;
  closeAvatarPopover();
  if (view !== "now") {
    if (page.drawerOpen) closeDrawer();
    if (page.triageOpen) {
      page.triageOpen = false;
      el("triage-dock").removeAttribute("data-sig");
    }
    if (page.entryMode) {
      page.entryMode = false;
      document.body.classList.remove("is-entry-mode");
      el("entry-desk").hidden = true;
      el("desk-toggle-label").textContent = "指令台";
      const plusBtn = document.getElementById("entry-plus-btn");
      if (plusBtn !== null) {
        plusBtn.classList.remove("is-on");
        plusBtn.setAttribute("aria-pressed", "false");
        plusBtn.setAttribute("data-tip", "独立派发输入框 (⌘.)");
      }
    }
  } else if (opts.forceCanvas) {
    if (page.entryMode) setEntryMode(false, { stayTerritory: true });
    if (!changed && page.constellationMode) setConstellationMode(false);
  }
  for (const name of /** @type {const} */ (["now", "collab", "dev"])) {
    const vEl = el(`view-${name}`);
    vEl.hidden = name !== view;
    if (name === view && changed && name !== "now") {
      vEl.classList.remove("is-entering");
      void vEl.offsetWidth;
      vEl.classList.add("is-entering");
    }
  }
  for (const b of document.querySelectorAll(".views button")) {
    const v = /** @type {HTMLElement} */ (b).dataset["view"];
    b.classList.toggle("selected", v === view);
  }
  requestAnimationFrame(updateNavSlider);
  draw();
  if (view === "now") ambient?.redraw();
}

function updateDefaultViewButton() {
  el("default-view-btn").textContent =
    page.defaultView === "now" ? "默认视图：画布" : "默认视图：线程";
}

const STATE_TEXT = { connected: "live", disconnected: "重连", disabled: "停用" };

/** @param {string} state */
async function onState(state) {
  const was = page.connected;
  page.connected = state === "connected";
  if (!page.connected) {
    say(STATE_TEXT[/** @type {keyof typeof STATE_TEXT} */ (state)] ?? state, "off");
    return;
  }
  if (was) return;
  const local = await ask("local.status");
  if (local.ok) {
    const result =
      /** @type {{ current_line: string | null, device_name?: unknown, user?: unknown, version?: unknown, ui_api?: unknown, cloud?: { inbox_rev?: unknown } | null, inbox?: unknown }} */ (
        local.result
      );
    page.localRawStatus = /** @type {Record<string, unknown>} */ (local.result);
    page.current = result.current_line;
    if (typeof result.user === "string" && result.user !== "") page.me = result.user;
    page.demo = typeof result.version === "string" && result.version.includes("demo");
    if (typeof result.device_name === "string" && result.device_name !== "") {
      page.localDevice = result.device_name;
    }
    page.uiApiV1 = result.ui_api === 1 || typeof result.cloud?.inbox_rev === "number";
    if (result.inbox !== undefined) {
      page.inbox = normalizeDecisionInbox(result.inbox);
    }
    const primRaw = /** @type {{ primary_seats?: unknown }} */ (result).primary_seats;
    if (Array.isArray(primRaw)) applyPrimaryList(primRaw);
    const lrRaw =
      /** @type {{ ui?: { link_rules?: unknown }, link_rules?: unknown }} */ (result).ui
        ?.link_rules ?? /** @type {{ link_rules?: unknown }} */ (result).link_rules;
    if (Array.isArray(lrRaw)) page.linkRules = normalizeLinkRules(lrRaw);
  }
  const info = await ask("ui.info");
  if (info.ok) {
    const inf =
      /** @type {{ api?: unknown, link_rules?: unknown, launcher_url?: unknown, ack_completion?: unknown, workspace_org?: unknown, workspace_org_state?: unknown, review_baseline_at?: unknown, acked_reviews?: unknown }} */ (
        info.result
      );
    if (typeof inf?.api === "number" && inf.api >= 1) page.uiApiV1 = true;
    if (inf?.ack_completion === true) page.supportsAckCompletion = true;
    if (inf?.workspace_org === true) page.supportsWorkspaceOrg = true;
    if (inf?.workspace_org_state !== undefined) applyWorkspaceOrgState(inf.workspace_org_state);
    if (typeof inf?.review_baseline_at === "string" && inf.review_baseline_at !== "") {
      page.reviewBaselineAt = inf.review_baseline_at;
    }
    if (Array.isArray(inf?.acked_reviews)) {
      for (const rk of inf.acked_reviews) {
        if (typeof rk === "string" && rk !== "") page.acceptedReviews.add(rk);
      }
    }
    if (Array.isArray(inf?.link_rules)) page.linkRules = normalizeLinkRules(inf.link_rules);
    if (
      typeof inf?.launcher_url === "string" &&
      /^http:\/\/127\.0\.0\.1:\d+\/$/.test(inf.launcher_url)
    ) {
      page.launcherUrl = inf.launcher_url;
    }
  }
  say(page.demo ? "demo" : "live", "on");
  await loadLines();
  if (page.line !== null) void backfillLine(page.line);
  follow();
  void loadPrimarySeats();
  void loadQueue();
  void loadAccounts();
  void loadDoctor();
}

/** @param {number} delay */
function connect(delay) {
  if (page.over) return;
  const url = new URL("ws", location.href);
  url.protocol = "ws:";
  const ws = new WebSocket(url.href);
  page.ws = ws;
  ws.addEventListener("open", () => ws.send(JSON.stringify({ auth: page.credential })));
  ws.addEventListener("message", (e) => {
    /** @type {Record<string, unknown>} */
    let m;
    try {
      m = JSON.parse(String(e.data));
    } catch {
      return;
    }
    if (m["type"] === "ready" || m["type"] === "state") {
      delay = 1000;
      page.wsFailCount = 0;
      void onState(String(m["state"]));
    } else if (m["type"] === "revoked") end(PROBLEM_TEXT.forbidden);
    else onPush(m);
  });
  ws.addEventListener("close", () => {
    page.ws = null;
    page.connected = false;
    page.statusId = null;
    page.logId = null;
    page.watchId = null;
    page.boardId = null;
    page.localFollowId = null;
    if (page.over) return;
    page.wsFailCount += 1;
    if (isOverlaySurface && page.wsFailCount >= 2) {
      requestOverlayReconnect("ws_closed");
    } else if (!isOverlaySurface && page.wsFailCount >= 2) {
      if (page.launcherUrl !== null) {
        say("服务已重启 · 自动重连中…", "off");
        setTimeout(() => {
          if (!page.connected && !page.over && page.launcherUrl !== null) {
            location.replace(page.launcherUrl);
          }
        }, 900);
        return;
      }
      showReceipt("与本地服务连接已断开，当前界面数据可能已过期，请重新打开工作台", true);
    }
    say("重连", "off");
    setTimeout(() => connect(Math.min(delay * 2, 30_000)), delay);
  });
}

// --- Minimal Entry Command Desk (Default Quiet Entry Surface) ----------------------------------

function renderEntryDesk() {
  const desk = el("entry-desk");
  desk.hidden = false;
  const seats = [...page.status.objects.values()]
    .filter(isSeat)
    .sort((a, b) => cmpStr(String(a["seat"]), String(b["seat"])));
  const hub = hubName();
  const seatNames = seats.map((o) => String(o["seat"]));
  const existingSet = new Set(seatNames);
  const pools = wildcardsForLine(page.line);
  const autoPreview = previewAutoSpawn(page.line, page.status.objects, page.entryTargetPoolPrefix);

  if (
    page.entryTarget === "" ||
    (page.entryTarget !== AUTO_NEW_TARGET && !seatNames.includes(page.entryTarget)) ||
    (!page.entryTargetPinned &&
      autoPreview === null &&
      hub !== null &&
      seatNames.includes(hub) &&
      page.entryTarget !== hub)
  ) {
    page.entryTarget =
      autoPreview !== null
        ? AUTO_NEW_TARGET
        : hub !== null && seatNames.includes(hub)
          ? hub
          : (seatNames[0] ?? "");
  }

  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const inline = parseInlineTarget(ta.value, existingSet, pools);
  let effectiveSeat = page.entryTarget;
  let isAutoNew = false;
  /** @type {import("./threads.js").WildcardPool | null} */
  let spawnPool = null;
  if (inline.mode === "existing") {
    effectiveSeat = inline.seat;
  } else if (inline.mode === "spawn_named") {
    effectiveSeat = inline.seat;
    isAutoNew = true;
    spawnPool = inline.pool;
  } else if (page.entryTarget === AUTO_NEW_TARGET || page.entryTarget === "") {
    if (autoPreview !== null) {
      effectiveSeat = autoPreview.seatName;
      isAutoNew = true;
      spawnPool = autoPreview.pool;
    } else {
      effectiveSeat = "";
    }
  }

  const canSend = effectiveSeat !== "";

  // 1. Minimal Presence Cluster: Gold YOU medallion <-> Live Target / Auto-New Seat Pill
  const pres = el("entry-presence");
  pres.replaceChildren();
  const you = document.createElement("div");
  you.className = "ed-you";
  const ring = document.createElement("span");
  ring.className = "ed-you-ring";
  you.append(ring, iconEl(document, "person", { size: 14 }), t("span", "YOU"));
  const tether = document.createElement("span");
  tether.className = "ed-tether";
  pres.append(you, tether);

  if (!canSend) {
    const emptyPill = document.createElement("span");
    emptyPill.className = "ed-seat-pill is-empty";
    const dot = document.createElement("i");
    dot.className = "ed-dot";
    emptyPill.append(
      dot,
      t("span", "0 席在线"),
      t("span", "· 等待接入", { className: "ed-seat-sub" }),
    );
    pres.append(emptyPill);
  } else if (isAutoNew) {
    const seatPill = document.createElement("button");
    seatPill.type = "button";
    seatPill.className = "ed-seat-pill is-auto-spawn";
    seatPill.title = "未指定 Agent 时将默认自动新建；点击切换已有席位或宿主池";
    const dot = document.createElement("i");
    dot.className = "ed-dot";
    const hostLabel = spawnPool?.kind ?? "claude-code";
    const locLabel = spawnPool?.remote && spawnPool.deviceName ? spawnPool.deviceName : "自动新建";
    seatPill.append(
      dot,
      t("span", `+ @${effectiveSeat}`),
      t(
        "span",
        `· ${hostLabel} · ${locLabel}${seats.length > 0 ? ` (${seats.length}席在线)` : ""}`,
        { className: "ed-seat-sub" },
      ),
    );
    seatPill.addEventListener("click", () => {
      if (page.entryPopover.open) closeEntryPopover();
      else openEntryPopover("");
    });
    pres.append(seatPill);
  } else {
    const targetObj = page.status.objects.get(effectiveSeat) ?? seats[0];
    const tName = String(targetObj?.["seat"] ?? effectiveSeat);
    const tTitle = seatTitle(targetObj, tName);
    const st = stateClass(targetObj?.["state"]);
    const host = typeof targetObj?.["host"] === "string" ? targetObj["host"] : "claude-code";
    const seatPill = document.createElement("button");
    seatPill.type = "button";
    seatPill.className = `ed-seat-pill${st === "working" ? " is-working" : ""}`;
    seatPill.title = "点击切换目标席位或改回自动新建";
    const dot = document.createElement("i");
    dot.className = "ed-dot";
    seatPill.append(
      dot,
      t("span", tTitle ?? `@${tName}`),
      t(
        "span",
        `· ${tTitle ? `@${tName} · ` : `${host} · `}${st === "idle" ? "就绪" : (SEAT_STATE_TEXT[st] ?? st)}${seats.length > 1 ? ` (${seats.length}席)` : ""}`,
        { className: "ed-seat-sub" },
      ),
    );
    seatPill.addEventListener("click", () => {
      if (page.entryPopover.open) closeEntryPopover();
      else openEntryPopover("");
    });
    pres.append(seatPill);
  }

  // 2. Command Card controls
  const wasDisabled = ta.disabled;
  ta.disabled = !canSend;
  if (wasDisabled && !ta.disabled && document.activeElement === document.body) {
    requestAnimationFrame(() => ta.focus());
  }
  ta.placeholder = !canSend
    ? "终端接入首个席位后即可派发…"
    : isAutoNew
      ? "直接输入任务将自动新建 Agent；输入 @ 指定已有席位，或拖入文件/截图…"
      : "@seat · 指令 / 拖入文件或粘贴截图…";

  const targetBtn = el("entry-target-btn");
  targetBtn.classList.toggle("is-auto-spawn", isAutoNew);
  if (canSend) {
    const o = !isAutoNew ? page.status.objects.get(effectiveSeat) : undefined;
    const host = isAutoNew
      ? (spawnPool?.kind ?? "claude-code")
      : typeof o?.["host"] === "string"
        ? o["host"]
        : null;
    targetBtn.replaceChildren(
      iconEl(document, isAutoNew ? "plus" : effectiveSeat === hub ? "hub" : hostIconName(host), {
        size: 12,
      }),
      t("span", isAutoNew ? `新建 @${effectiveSeat}` : `@${effectiveSeat}`),
    );
    targetBtn.hidden = false;
  } else {
    targetBtn.hidden = true;
  }

  const modeBtn = el("entry-mode-btn");
  modeBtn.textContent = page.entryDeliverMode;
  modeBtn.className = `chip-btn mode-btn${page.entryDeliverMode === "now" ? " is-now" : ""}`;
  modeBtn.hidden = !canSend;
  el("entry-attach-btn").hidden = !canSend;

  const sendBtn = /** @type {HTMLButtonElement} */ (el("entry-send-btn"));
  sendBtn.disabled = !canSend;
  syncEntrySendMorphState();

  // 3. Honest Day-0 Local Host Readiness + Copyable CLI Command (shown ONLY when 0 seats AND no wildcard!)
  const zeroBar = el("entry-zero-bar");
  if (!canSend) {
    zeroBar.hidden = false;
    zeroBar.replaceChildren();
    const hostsWrap = document.createElement("div");
    hostsWrap.className = "ed-hosts";
    const byHost = new Map();
    for (const acc of page.localAccounts) {
      const prev = byHost.get(acc.host);
      const ok = acc.hook === "installed";
      if (prev === undefined || ok) byHost.set(acc.host, ok);
    }
    if (byHost.size === 0) {
      hostsWrap.append(t("span", "本机等待席位上线", { className: "ed-host-chip" }));
    } else {
      for (const [h, ready] of byHost) {
        hostsWrap.append(
          t("span", `${h} ${ready ? "✓" : "未装钩子"}`, {
            className: `ed-host-chip${ready ? " is-ready" : " is-warn"}`,
          }),
        );
      }
    }
    const cliBtn = document.createElement("button");
    cliBtn.type = "button";
    cliBtn.className = "ed-cli-btn";
    const cmd = `batolin start claude`;
    cliBtn.append(
      iconEl(document, "terminal", { size: 12 }),
      t("span", cmd),
      iconEl(document, "copy", { size: 11 }),
    );
    cliBtn.addEventListener("click", () => copyText(cmd, cliBtn));
    zeroBar.append(hostsWrap, cliBtn);
  } else {
    zeroBar.hidden = true;
    zeroBar.replaceChildren();
  }

  // 4. Quiet Spatial Doorways below the Command Desk (zero noise)
  const doors = el("entry-doorways");
  doors.replaceChildren();
  const pendingItems = attentionItems(
    page.status.objects,
    page.threads,
    page.localDevice,
    page.priorityOverrides,
  ).filter((it) => !page.archivedAlerts.has(it.key));
  if (pendingItems.length > 0) {
    const top = pendingItems[0];
    const alertDoor = document.createElement("button");
    alertDoor.type = "button";
    alertDoor.id = "entry-alert-door";
    alertDoor.className = `ed-door-btn is-alert is-${top.priority.toLowerCase()}`;
    alertDoor.title = `${top.priority} · ${top.detail}`;
    alertDoor.append(
      t("span", top.priority, { className: `prio-tag is-${top.priority.toLowerCase()}` }),
      t("span", `${pendingItems.length} 待决策`),
    );
    alertDoor.addEventListener("click", () => {
      if (top.question !== undefined && top.question.optionItems.length > 0) {
        openDecisionSheet({
          key: top.key,
          line: page.line ?? "",
          seat: top.seat ?? top.title.split(" · ")[0] ?? "",
          priority: top.priority,
          title: top.question.title ?? top.detail ?? top.title,
          detail: top.question.detail ?? top.question.text ?? top.detail,
          ...(top.threadId !== undefined ? { threadId: top.threadId } : {}),
          question: top.question,
        });
      } else {
        page.triageOpen = true;
        setEntryMode(false, { stayTerritory: true });
      }
    });
    doors.append(alertDoor);
  }
  const toCosmos = document.createElement("button");
  toCosmos.type = "button";
  toCosmos.className = "ed-door-btn";
  toCosmos.title = "返回全线星环总览 (G)";
  toCosmos.append(iconEl(document, "orbit", { size: 12 }), t("span", "全线星环"), t("kbd", "G"));
  toCosmos.addEventListener("click", () => setConstellationMode(true));
  doors.append(toCosmos);
  if (seats.length > 0) {
    const toCanvas = document.createElement("button");
    toCanvas.type = "button";
    toCanvas.className = "ed-door-btn";
    toCanvas.title = "进入当前项目画布 (⌘.)";
    toCanvas.append(iconEl(document, "canvas", { size: 12 }), t("span", "当前画布"));
    toCanvas.addEventListener("click", () => setEntryMode(false, { stayTerritory: true }));
    doors.append(toCanvas);
  }
  const addDoor = document.createElement("button");
  addDoor.type = "button";
  addDoor.className = "ed-door-btn";
  addDoor.title = "自定义新建 Agent (N)";
  addDoor.append(iconEl(document, "plus", { size: 12 }), t("span", "新建 Agent"));
  addDoor.addEventListener("click", () =>
    openSpawnAgentSheet({ line: page.line ?? undefined, triggerEl: addDoor }),
  );
  doors.append(addDoor);
  if (seats.length === 0 && page.lineOrder.includes("my-fleet")) {
    const toDemo = document.createElement("button");
    toDemo.type = "button";
    toDemo.className = "ed-door-btn";
    toDemo.append(iconEl(document, "spark", { size: 12 }), t("span", "切到多席编队 (my-fleet)"));
    toDemo.addEventListener("click", () => {
      selectLine("my-fleet");
      setEntryMode(false, { stayTerritory: true });
    });
    doors.append(toDemo);
  }

  renderEntryTray();
}

/** Opens the target selector / `@` popover inside the Entry Command Desk. @param {string} query */
function openEntryPopover(query) {
  const q = query.toLowerCase();
  const hub = hubName();
  const pools = wildcardsForLine(page.line);
  const existingNames = [...page.status.objects.values()]
    .filter(isSeat)
    .map((o) => String(o["seat"]));
  /** @type {PopoverItem[]} */
  const items = [];
  for (const pool of pools) {
    if (pool.hold === "refused") continue;
    const nextName = nextWildcardSeatName(pool, existingNames);
    if (nextName === null) continue;
    if (
      q &&
      !nextName.toLowerCase().includes(q) &&
      !pool.kind.toLowerCase().includes(q) &&
      !"auto".includes(q) &&
      !"新建".includes(q)
    ) {
      continue;
    }
    items.push({
      kind: "auto",
      id: AUTO_NEW_TARGET,
      prefix: pool.prefix,
      label: `+ 自动新建 @${nextName}`,
      sub: `${pool.kind} · ${pool.remote && pool.deviceName ? pool.deviceName : "本地"} · ${pool.names.length}/${pool.maxNames}`,
    });
  }
  if (!q || "新建".includes(q) || "new".includes(q)) {
    items.push({
      kind: "spawn-custom",
      id: "__spawn_custom__",
      label: "+ 自定义新建…",
      sub: "自选宿主与命名",
    });
  }
  const seats = [...page.status.objects.values()]
    .filter((o) => isSeat(o) && !isSeatArchivedEffective(page.line ?? "", String(o["seat"]), o))
    .sort((a, b) => {
      const na = String(a["seat"]);
      const nb = String(b["seat"]);
      if (na === hub) return -1;
      if (nb === hub) return 1;
      return na.localeCompare(nb);
    });
  for (const s of seats) {
    const name = String(s["seat"]);
    const title = seatTitle(s, name);
    if (q && !name.toLowerCase().includes(q) && !(title ?? "").toLowerCase().includes(q)) {
      continue;
    }
    const st = SEAT_STATE_TEXT[stateClass(s["state"])] ?? String(s["state"]);
    const dev = typeof s["device_name"] === "string" ? s["device_name"] : page.localDevice;
    items.push({
      kind: "seat",
      id: name,
      label: title ?? `@${name}`,
      sub: title
        ? `@${name} · ${st}${name === hub ? " · 中枢" : ""}`
        : `${st}${name === hub ? " · 中枢" : ""} · ${dev}`,
    });
  }
  page.entryPopover = { open: items.length > 0, query, items, idx: 0 };
  renderEntryPopover();
}

function closeEntryPopover() {
  page.entryPopover = { open: false, query: "", items: [], idx: 0 };
  el("entry-popover").hidden = true;
}

function renderEntryPopover() {
  const box = el("entry-popover");
  if (!page.entryPopover.open || page.entryPopover.items.length === 0) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.replaceChildren();
  page.entryPopover.items.forEach((item, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `pop-item${i === page.entryPopover.idx ? " sel" : ""}`;
    b.append(
      t("span", item.label, { className: "pop-k" }),
      t("span", item.sub, { className: "pop-sub" }),
    );
    b.addEventListener("mouseenter", () => {
      if (page.entryPopover.idx !== i) {
        page.entryPopover.idx = i;
        for (const [j, node] of [...box.children].entries()) {
          node.classList.toggle("sel", j === i);
        }
      }
    });
    b.addEventListener("mousedown", (e) => {
      e.preventDefault();
      applyEntryPopoverItem(item);
    });
    box.append(b);
  });
}

/** @param {PopoverItem} item */
function applyEntryPopoverItem(item) {
  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const pos = ta.selectionStart ?? ta.value.length;
  const before = ta.value.slice(0, pos);
  const after = ta.value.slice(pos);
  if (/(?:^|\s)@[^\s]*$/.test(before)) {
    ta.value = `${before.replace(/(^|\s)@[^\s]*$/, "$1")}${after}`;
  }
  if (item.kind === "auto") {
    page.entryTarget = AUTO_NEW_TARGET;
    page.entryTargetPinned = true;
    page.entryTargetPoolPrefix = item.prefix ?? "";
  } else if (item.kind === "spawn-custom") {
    closeEntryPopover();
    openSpawnAgentSheet({ line: page.line ?? undefined });
    return;
  } else if (item.kind === "seat") {
    page.entryTarget = item.id;
    page.entryTargetPinned = true;
  }
  closeEntryPopover();
  renderEntryDesk();
  ta.focus();
}

function renderEntryTray() {
  const tray = el("entry-tray");
  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const links = parseLinks(ta.value, page.linkRules).filter(
    (l) => !page.entryDismissedLinks.has(l.url),
  );
  if (page.entryAttachments.length === 0 && links.length === 0) {
    tray.hidden = true;
    tray.replaceChildren();
    return;
  }
  tray.hidden = false;
  tray.replaceChildren();
  for (const att of page.entryAttachments) {
    const chip = document.createElement("span");
    chip.className = "tray-chip";
    if (att.isImage) {
      const cv = document.createElement("canvas");
      cv.className = "tray-thumb";
      cv.width = 44;
      cv.height = 44;
      void drawImageThumb(att.file, cv);
      chip.append(cv);
    } else {
      chip.append(iconEl(document, "paperclip", { size: 11 }));
    }
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "tray-rm";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      page.entryAttachments = page.entryAttachments.filter((a) => a.id !== att.id);
      renderEntryTray();
    });
    chip.append(
      t("span", att.name, { className: "tray-name" }),
      t("span", fmtSize(att.size), { className: "tray-meta" }),
      ...(att.uploading
        ? [t("span", "上传中…", { className: "tray-uploading" })]
        : att.savedPath !== null
          ? [t("span", "已保存", { className: "tray-saved" })]
          : []),
      rm,
    );
    tray.append(chip);
  }
  for (const lk of links) {
    const chip = document.createElement("span");
    chip.className = "tray-chip is-link";
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "tray-rm";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      page.entryDismissedLinks.add(lk.url);
      renderEntryTray();
    });
    chip.append(
      iconEl(document, "link", { size: 11 }),
      t("span", `${lk.provider} · ${lk.label}`, { className: "tray-name" }),
      rm,
    );
    tray.append(chip);
  }
}

/** @param {FileList | File[]} files */
async function addEntryFiles(files) {
  for (const file of Array.from(files)) {
    const item = await createAttachmentItem(file, "eatt", () => renderEntryTray());
    page.entryAttachments.push(item);
  }
  renderEntryTray();
  syncEntrySendMorphState();
}

/** Updates `#entry-send-btn` calm-mist <-> active floating cerulean state smoothly on input. */
function syncEntrySendMorphState() {
  const ta = /** @type {HTMLTextAreaElement | null} */ (document.getElementById("entry-text"));
  const btn = document.getElementById("entry-send-btn");
  if (ta === null || btn === null) return;
  const empty = ta.value.trim() === "" && page.entryAttachments.length === 0;
  btn.classList.toggle("is-idle-empty", empty);
}

async function sendFromEntryDesk() {
  if (page.sending.entry) return;
  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const noteEl = el("entry-note");
  const sendBtn = /** @type {HTMLButtonElement} */ (el("entry-send-btn"));
  if (page.line === null) return;
  const resolved = resolveAutoOrNamedTarget(
    ta.value,
    page.entryTarget,
    page.line,
    page.status.objects,
    page.entryTargetPoolPrefix,
  );
  if (!resolved.ok) {
    noteEl.textContent = visible(resolved.error);
    noteEl.hidden = false;
    triggerShake(el("entry-form"));
    return;
  }
  const target = resolved.seat;
  const builtAtt = await buildAttachmentsPayload(resolved.body, page.entryAttachments);
  const body = builtAtt.body;
  if (!body || !target) {
    triggerShake(el("entry-form"));
    ta.focus();
    return;
  }
  noteEl.hidden = true;
  closeEntryPopover();
  page.sending.entry = true;
  sendBtn.disabled = true;
  /** @type {Awaited<ReturnType<typeof ask>>} */
  let r;
  try {
    r = await ask(
      "msg.publish",
      {
        subject: `seat.${target}`,
        body,
        mode: page.entryDeliverMode,
        ...(builtAtt.attachmentsMeta.length > 0 ? { attachments: builtAtt.attachmentsMeta } : {}),
      },
      page.line,
    );
  } finally {
    page.sending.entry = false;
    sendBtn.disabled = false;
  }
  if (!r.ok) {
    noteEl.textContent = visible(
      r.error.code === "not_allowed"
        ? "本机守护进程尚未启用 person 发件通道。"
        : `${r.error.code}: ${r.error.message ?? ""}`,
    );
    noteEl.hidden = false;
    return;
  }
  if (resolved.isNew && resolved.pool !== null) {
    recordSpawnedNameInLocalStatus(page.line, resolved.pool.prefix, target);
  }
  // Signature Morph: button transforms cerulean -> gold pill and dissolves into canvas!
  morphButtonInPlace(
    sendBtn,
    [iconEl(document, "check", { size: 12 }), t("span", resolved.isNew ? "已新建派发" : "已派发")],
    {
      morphClass: "is-morphed-gold",
      revertMs: 850,
    },
  );
  dissolveButtonIntoCanvas(sendBtn, "__person__", "gold");

  const msgId = String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "");
  ta.value = "";
  page.entryAttachments = [];
  page.entryDismissedLinks.clear();
  syncEntrySendMorphState();
  page.receipt = {
    id: msgId,
    line: page.line,
    target,
    mode: page.entryDeliverMode,
    cc: "",
    waitCount: 0,
    spawned: resolved.isNew,
  };
  clearTimeout(receiptTimer);
  receiptTimer = window.setTimeout(() => {
    page.receipt = null;
    renderReceiptBar();
  }, 9000);
  if (msgId) void fetchMessage(msgId, true);
  setEntryMode(false, { stayTerritory: true, pulseFrom: "__person__", pulseTo: target });
}

function wireEntryDesk() {
  const form = /** @type {HTMLFormElement} */ (el("entry-form"));
  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const fileInput = /** @type {HTMLInputElement} */ (el("entry-file-input"));

  el("entry-target-btn").addEventListener("click", () => {
    if (page.entryPopover.open) closeEntryPopover();
    else openEntryPopover("");
  });
  el("entry-mode-btn").addEventListener("click", () => {
    page.entryDeliverMode = page.entryDeliverMode === "turn" ? "now" : "turn";
    const btn = el("entry-mode-btn");
    const before = btn.getBoundingClientRect();
    renderEntryDesk();
    const after = btn.getBoundingClientRect();
    if (
      !prefersReducedMotion() &&
      typeof btn.animate === "function" &&
      before.width > 0 &&
      after.width > 0
    ) {
      btn.animate(
        [
          { transform: `scaleX(${(before.width / after.width).toFixed(3)})` },
          { transform: "scale(1.06, 0.96)", offset: 0.55 },
          { transform: "scale(1, 1)" },
        ],
        { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  });
  el("entry-attach-btn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    if (fileInput.files !== null && fileInput.files.length > 0) void addEntryFiles(fileInput.files);
    fileInput.value = "";
  });
  form.addEventListener("dragover", (e) => {
    e.preventDefault();
    form.classList.add("drag-over");
  });
  form.addEventListener("dragleave", () => form.classList.remove("drag-over"));
  form.addEventListener("drop", (e) => {
    e.preventDefault();
    form.classList.remove("drag-over");
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0)
      void addEntryFiles(e.dataTransfer.files);
  });
  ta.addEventListener("paste", (e) => {
    const files = extractClipboardFiles(e);
    if (files.length > 0) {
      e.preventDefault();
      void addEntryFiles(files);
    }
  });
  ta.addEventListener("input", () => {
    renderEntryDesk();
    const pos = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, pos);
    const atMatch = /(?:^|\s)@([^\s]*)$/.exec(before);
    if (atMatch !== null) openEntryPopover(atMatch[1] ?? "");
    else if (page.entryPopover.open) closeEntryPopover();
  });
  ta.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (page.entryPopover.open && page.entryPopover.items.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        page.entryPopover.idx = (page.entryPopover.idx + 1) % page.entryPopover.items.length;
        renderEntryPopover();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        page.entryPopover.idx =
          (page.entryPopover.idx - 1 + page.entryPopover.items.length) %
          page.entryPopover.items.length;
        renderEntryPopover();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const chosen = page.entryPopover.items[page.entryPopover.idx];
        if (chosen !== undefined) applyEntryPopoverItem(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeEntryPopover();
        return;
      }
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void sendFromEntryDesk();
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void sendFromEntryDesk();
  });
}

// --- Event Wiring ------------------------------------------------------------------------------

function wireCommandPalette() {
  const form = /** @type {HTMLFormElement} */ (el("now-composer"));
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  const fileInput = /** @type {HTMLInputElement} */ (el("now-file-input"));
  const palLineSel = /** @type {HTMLSelectElement} */ (el("pal-line-select"));

  el("palette-backdrop").addEventListener("click", () => closePalette());
  el("pal-close-btn").addEventListener("click", () => closePalette());

  palLineSel.addEventListener("change", () => {
    const ln = palLineSel.value;
    if (!ln) return;
    page.palLine = ln;
    page.nowTarget = "";
    page.nowTargetPoolPrefix = "";
    syncPaletteLinePickerButton();
    page.waitForIds.clear();
    page.attachedRefs = [];
    closePopover();
    const pickDefault = () => {
      const ctx = paletteLineCtx();
      const auto = previewAutoSpawn(ctx.line, ctx.objects, page.nowTargetPoolPrefix);
      const seats = [...ctx.objects.values()]
        .filter(isSeat)
        .map((o) => String(o["seat"]))
        .sort((a, b) => a.localeCompare(b));
      page.nowTarget =
        auto !== null
          ? AUTO_NEW_TARGET
          : ctx.hub !== null && seats.includes(ctx.hub)
            ? ctx.hub
            : (seats[0] ?? "");
      renderNowCommandSurface();
      renderWaitPicker();
    };
    if (ln !== page.line && !page.allLines.has(ln)) {
      void fetchLineSnapshot(ln).then(pickDefault);
    } else {
      pickDefault();
    }
  });

  document.getElementById("pal-line-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const btn = /** @type {HTMLElement} */ (ev.currentTarget);
    const lines =
      page.lineOrder.length > 0 ? page.lineOrder : page.line ? [page.line] : ["default"];
    openPorcelainMenu(
      btn,
      lines.map((ln) => {
        const meta = projectMetaFor(ln);
        return {
          value: ln,
          label: meta.name,
          sub: meta.name !== ln ? ln : undefined,
          dot: orgColorHex(meta.color),
          selected: ln === page.palLine,
          onSelect: () => {
            palLineSel.value = ln;
            palLineSel.dispatchEvent(new Event("change", { bubbles: true }));
          },
        };
      }),
    );
  });

  el("now-target-btn").addEventListener("click", () => {
    if (page.popover.kind === "at") closePopover();
    else openPopover("at", "");
  });
  el("now-mode-chip").addEventListener("click", () => {
    const btn = el("now-mode-chip");
    const before = btn.getBoundingClientRect();
    page.nowDeliverMode = page.nowDeliverMode === "turn" ? "now" : "turn";
    renderNowCommandSurface();
    const after = btn.getBoundingClientRect();
    if (
      !prefersReducedMotion() &&
      typeof btn.animate === "function" &&
      before.width > 0 &&
      after.width > 0
    ) {
      btn.animate(
        [
          { transform: `scaleX(${(before.width / after.width).toFixed(3)})` },
          { transform: "scale(1.06, 0.96)", offset: 0.55 },
          { transform: "scale(1, 1)" },
        ],
        { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
  });
  el("now-wait-btn").addEventListener("click", () => {
    page.waitPickerOpen = !page.waitPickerOpen;
    renderWaitPicker();
  });
  el("now-attach-btn").addEventListener("click", () => fileInput.click());
  el("now-at-btn").addEventListener("click", () => {
    openPopover("at", "");
    ta.focus();
  });
  el("now-slash-btn").addEventListener("click", () => {
    openPopover("slash", "");
    ta.focus();
  });
  const nowRescueBtn = document.getElementById("now-rescue-btn");
  if (nowRescueBtn !== null) {
    nowRescueBtn.prepend(rescueFlameEl(document, { size: 14 }));
    nowRescueBtn.addEventListener("click", () => {
      page.palRescue = !page.palRescue;
      if (!page.palRescue) {
        page.palRescueSquadId = null;
        page.palRescuePeers = [];
      } else {
        if (
          page.nowTarget !== "" &&
          page.nowTarget !== AUTO_NEW_TARGET &&
          !page.palRescuePeers.includes(page.nowTarget)
        ) {
          page.palRescuePeers = [page.nowTarget];
        }
        page.nowTarget = "";
      }
      renderNowCommandSurface();
      ta.focus();
    });
  }
  const nowRescueCtxBtn = document.getElementById("now-rescue-ctx-btn");
  if (nowRescueCtxBtn !== null) {
    nowRescueCtxBtn.addEventListener("click", () => {
      const ctx = paletteLineCtx();
      const squads = projectMetaFor(ctx.line).squads;
      /** @type {PorcelainMenuItem[]} */
      const items = [
        ...squads.map((sq) => ({
          value: sq.id,
          label: `${sq.name}${sq.context ? ` · MOC v${sq.context.rev}` : ""}`,
          dot: orgColorHex(sq.color),
          selected: page.palRescueSquadId === sq.id,
          onSelect: () => {
            page.palRescueSquadId = sq.id;
            renderNowCommandSurface();
            ta.focus();
          },
        })),
        ...(squads.length > 0 ? [{ kind: /** @type {const} */ ("sep") }] : []),
        {
          kind: "action",
          label: "不绑定小组（项目级 / 按 @席位 自动聚合）",
          onSelect: () => {
            page.palRescueSquadId = null;
            renderNowCommandSurface();
            ta.focus();
          },
        },
        ...(page.palRescuePeers.length > 0
          ? [
              {
                kind: /** @type {const} */ ("action"),
                label: `清空已借用席位 (${page.palRescuePeers.length})`,
                onSelect: () => {
                  page.palRescuePeers = [];
                  renderNowCommandSurface();
                  ta.focus();
                },
              },
            ]
          : []),
        {
          kind: "action",
          label: "退出临时分身模式",
          onSelect: () => {
            page.palRescue = false;
            page.palRescueSquadId = null;
            page.palRescuePeers = [];
            renderNowCommandSurface();
            ta.focus();
          },
        },
      ];
      openPorcelainMenu(nowRescueCtxBtn, items);
    });
  }

  fileInput.addEventListener("change", () => {
    if (fileInput.files !== null && fileInput.files.length > 0) void addFiles(fileInput.files);
    fileInput.value = "";
  });

  form.addEventListener("dragover", (e) => {
    e.preventDefault();
    form.classList.add("drag-over");
  });
  form.addEventListener("dragleave", () => form.classList.remove("drag-over"));
  form.addEventListener("drop", (e) => {
    e.preventDefault();
    form.classList.remove("drag-over");
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0)
      void addFiles(e.dataTransfer.files);
  });
  ta.addEventListener("paste", (e) => {
    const files = extractClipboardFiles(e);
    if (files.length > 0) {
      e.preventDefault();
      void addFiles(files);
    }
  });

  ta.addEventListener("input", () => {
    renderNowCommandSurface();
    const pos = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, pos);
    const atMatch = /(?:^|\s)@([^\s]*)$/.exec(before);
    const slashMatch = /(?:^|\s)\/([^\s]*)$/.exec(before);
    if (atMatch !== null) openPopover("at", atMatch[1] ?? "");
    else if (slashMatch !== null) openPopover("slash", slashMatch[1] ?? "");
    else if (page.popover.kind !== null) closePopover();
  });

  ta.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (page.popover.kind !== null && page.popover.items.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        page.popover.idx = (page.popover.idx + 1) % page.popover.items.length;
        renderPopover();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        page.popover.idx =
          (page.popover.idx - 1 + page.popover.items.length) % page.popover.items.length;
        renderPopover();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const chosen = page.popover.items[page.popover.idx];
        if (chosen !== undefined) applyPopoverItem(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closePopover();
        return;
      }
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void sendFromNowComposer();
    }
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void sendFromNowComposer();
  });
}

function wire() {
  hydrateStaticIcons();
  ambient = initAmbientCanvas(/** @type {HTMLCanvasElement} */ (el("canvas-ambient")));
  panZoom = initCanvasPanZoom(
    el("territory-viewport"),
    el("territory-world"),
    el("constellation-view"),
    el("marquee-box"),
    {
      isConstellation: () => page.constellationMode,
      getToolMode: () => page.canvasTool,
      onEnterConstellation: () => setConstellationMode(true),
      onExitConstellation: () => setConstellationMode(false),
      onCameraChange: (cam) => {
        const pctTxt = `${Math.round(cam.scale * 100)}%`;
        const zoomBtn = el("zoom-pct-btn");
        if (zoomBtn.textContent !== pctTxt) zoomBtn.textContent = pctTxt;
        ambient?.setCamera(cam.tx, cam.ty, cam.scale);
        if (page.minimapOpen && !page.constellationMode && lastLayout !== null) {
          renderCanvasMiniMap(
            document,
            el("canvas-minimap"),
            lastLayout,
            el("territory-viewport"),
            cam,
            (sx, sy, sw, sh) => panZoom?.panToSvgPoint(sx, sy, sw, sh),
          );
        }
      },
      onMarqueeSelect: (rect, additive) => {
        if (!additive) page.selectedNodes.clear();
        const tol = 6;
        for (const item of el("territory-graph").querySelectorAll(
          "[data-drag-key], .t-ghost-slot[data-ghost-seat]",
        )) {
          const k = item.getAttribute("data-drag-key") ?? item.getAttribute("data-ghost-seat");
          if (k === null) continue;
          const boxEl =
            item.querySelector(".t-node-box, .t-ghost-box, .t-pool-box, .t-src-box") ?? item;
          const b = boxEl.getBoundingClientRect();
          const contained =
            b.left >= rect.left - tol &&
            b.right <= rect.right + tol &&
            b.top >= rect.top - tol &&
            b.bottom <= rect.bottom + tol;
          if (contained) page.selectedNodes.add(k);
        }
        syncSelectionBadge();
        draw();
      },
      onClearSelection: () => {
        hideTooltips();
        let changed = false;
        if (page.selectedNodes.size > 0) {
          page.selectedNodes.clear();
          syncSelectionBadge();
          changed = true;
        }
        if (page.hoverAccount !== null || page.lockedAccount !== null) {
          page.hoverAccount = null;
          page.lockedAccount = null;
          changed = true;
        }
        if (page.highlightedThread !== null) {
          page.highlightedThread = null;
          changed = true;
        }
        if (page.cascadeRoot !== null) {
          page.cascadeRoot = null;
          renderCascadeBar();
        }
        if (page.triageOpen) {
          page.triageOpen = false;
          el("triage-dock").removeAttribute("data-sig");
          changed = true;
        }
        if (changed) draw();
      },
    },
  );

  const lineSel = /** @type {HTMLSelectElement} */ (el("line-select"));
  lineSel.addEventListener("change", () => {
    if (lineSel.value !== "") {
      const nextLine = lineSel.value;
      const keepEntry = page.entryMode && (nextLine === "starter" || nextLine === "fresh");
      if (page.constellationMode) setConstellationMode(false);
      selectLine(nextLine);
      if (page.entryMode && !keepEntry) setEntryMode(false, { stayTerritory: true });
    }
  });

  document.getElementById("line-picker-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const btn = /** @type {HTMLElement} */ (ev.currentTarget);
    /** @type {PorcelainMenuItem[]} */
    const items = [...lineSel.options].map((opt) => {
      const ln = opt.value;
      const meta = projectMetaFor(ln);
      const m = /\((\d+)\)\s*$/.exec(opt.textContent ?? "");
      return {
        value: ln,
        label: meta.name || ln,
        sub: m !== null ? `${m[1]} 席` : meta.name !== ln ? ln : undefined,
        dot: orgColorHex(meta.color),
        selected: ln === page.line,
        onSelect: () => {
          lineSel.value = ln;
          lineSel.dispatchEvent(new Event("change", { bubbles: true }));
        },
      };
    });
    if (page.supportsWorkspaceOrg || page.demo) {
      items.push(
        { kind: "sep" },
        {
          kind: "action",
          icon: "plus",
          label: "新建大项目…",
          onSelect: () => openOrgModal({ kind: "project-create" }),
        },
      );
    }
    openPorcelainMenu(btn, items);
  });

  document.getElementById("composer-to-btn")?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const btn = /** @type {HTMLElement} */ (ev.currentTarget);
    const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
    /** @type {PorcelainMenuItem[]} */
    const items = [...sel.options]
      .filter((opt) => !opt.disabled && opt.value !== "")
      .map((opt) => {
        const val = opt.value;
        if (val === AUTO_NEW_TARGET) {
          return {
            kind: "action",
            value: val,
            icon: "plus",
            label: opt.textContent ?? "自动新建席位",
            selected: sel.value === val,
            onSelect: () => {
              sel.value = val;
              syncCollabTargetPickerButton();
              updateCollabGuard();
            },
          };
        }
        const o = page.status.objects.get(val);
        const lbl = seatTitle(o, val);
        return {
          value: val,
          label: lbl ?? `@${val}`,
          sub: lbl && lbl !== val ? `@${val}` : undefined,
          dot: seatDotHex(o),
          selected: sel.value === val,
          onSelect: () => {
            sel.value = val;
            syncCollabTargetPickerButton();
            updateCollabGuard();
          },
        };
      });
    if (items.length > 0) openPorcelainMenu(btn, items);
  });

  document.getElementById("brand-home-btn")?.addEventListener("click", () => {
    if (page.view !== "now") showView("now");
    setConstellationMode(true);
  });

  document.getElementById("entry-plus-btn")?.addEventListener("click", () => {
    setEntryMode(!page.entryMode);
  });

  el("desk-toggle-btn").addEventListener("click", () => {
    setEntryMode(!page.entryMode);
  });

  for (const b of document.querySelectorAll(".views button")) {
    b.addEventListener("click", () => {
      const v = String(/** @type {HTMLElement} */ (b).dataset["view"]);
      if (v === "now") showView("now", { forceCanvas: true });
      else if (v === "collab" || v === "dev") showView(v);
    });
  }

  el("needs-pill").addEventListener("click", () => {
    if (page.view !== "now") showView("now");
    if (page.constellationMode) setConstellationMode(false);
    if (page.entryMode) {
      setEntryMode(false, { stayTerritory: true });
      toggleTriageOrDirectOpen({ forceOpen: true });
    } else {
      toggleTriageOrDirectOpen();
    }
  });

  el("overview-toggle-btn").addEventListener("click", () => {
    setConstellationMode(!page.constellationMode);
  });
  el("const-exit-btn").addEventListener("click", () => setConstellationMode(false));
  document.getElementById("const-new-proj-btn")?.addEventListener("click", () => {
    openOrgModal({ kind: "project-create" });
  });
  document.getElementById("ctrl-new-squad")?.addEventListener("click", () => {
    openOrgModal({ kind: "squad-create", line: page.line ?? undefined });
  });

  el("quick-dispatch-btn").addEventListener("click", () => {
    if (page.paletteOpen) closePalette();
    else openPalette({ triggerEl: el("quick-dispatch-btn") });
  });
  el("skydive-pill").addEventListener("click", () =>
    openPalette({ triggerEl: el("skydive-pill") }),
  );

  // Canvas interaction tool pill (Hand Pan H / Marquee Select V / + New Agent N) & MiniMap toggle
  el("tool-pan-btn").addEventListener("click", () => setCanvasTool("pan"));
  el("tool-select-btn").addEventListener("click", () => setCanvasTool("select"));
  el("add-agent-btn").addEventListener("click", () =>
    openSpawnAgentSheet({ line: page.line ?? undefined, triggerEl: el("add-agent-btn") }),
  );
  el("sel-count-badge").addEventListener("click", () => {
    page.selectedNodes.clear();
    syncSelectionBadge();
    draw();
  });
  const selGroupBtn = document.getElementById("sel-group-btn");
  if (selGroupBtn !== null) {
    selGroupBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      triggerGroupSelectedSeats(selGroupBtn);
    });
  }

  // Zoom HUD buttons
  el("zoom-in-btn").addEventListener("click", () => panZoom?.zoomBy(1.18));
  el("zoom-out-btn").addEventListener("click", () => panZoom?.zoomBy(1 / 1.18));
  el("zoom-pct-btn").addEventListener("click", () => panZoom?.resetView());
  el("zoom-fit-btn").addEventListener("click", () => panZoom?.fitToView());
  el("zoom-map-btn").addEventListener("click", () => toggleMiniMap());
  el("zoom-const-btn").addEventListener("click", () => setConstellationMode(true));

  // Lens switch (Flow | Permission X-Ray)
  el("lens-flow-btn").addEventListener("click", () => setCanvasLens("flow"));
  el("lens-perm-btn").addEventListener("click", () => setCanvasLens("perm"));

  // Canvas floating controls
  el("ctrl-rules").addEventListener("click", () => {
    page.showRules = !page.showRules;
    el("ctrl-rules").classList.toggle("is-on", page.showRules);
    draw();
  });
  el("ctrl-active-only").addEventListener("click", () => {
    page.activeOnly = !page.activeOnly;
    el("ctrl-active-only").classList.toggle("is-on", page.activeOnly);
    draw();
  });
  el("ctrl-smart-sort").addEventListener("click", () => {
    if (lastLayout === null) return;
    const nextOffsets = computeUrgencyLayoutOffsets(lastLayout.nodes, hubName());
    const cur = currentNodeOffsets();
    cur.clear();
    for (const [k, v] of nextOffsets) cur.set(k, v);
    persistNodeOffsets();
    el("ctrl-reset-pos").hidden = cur.size === 0;
    draw();
  });
  el("ctrl-reset-pos").addEventListener("click", () => {
    currentNodeOffsets().clear();
    persistNodeOffsets();
    if (page.selectedNodes.size > 0) {
      page.selectedNodes.clear();
      syncSelectionBadge();
    }
    draw();
  });
  el("ctrl-clear-focus").addEventListener("click", () => {
    page.highlightedThread = null;
    page.lockedAccount = null;
    page.hoverAccount = null;
    page.activeOnly = false;
    el("ctrl-active-only").classList.remove("is-on");
    draw();
  });

  // Timeline dock height toggle
  el("tl-toggle-size").addEventListener("click", () => {
    const dock = el("timeline-dock");
    page.tlSize =
      page.tlSize === "normal" ? "expanded" : page.tlSize === "expanded" ? "compact" : "normal";
    dock.classList.toggle("is-expanded", page.tlSize === "expanded");
    dock.classList.toggle("is-compact", page.tlSize === "compact");
    const icSlot = el("tl-toggle-size").firstElementChild;
    if (icSlot !== null) {
      icSlot.replaceChildren(
        iconEl(document, page.tlSize === "expanded" ? "chevron-down" : "chevron-up", { size: 13 }),
      );
    }
    setTimeout(() => {
      ambient?.redraw();
      draw();
    }, 200);
  });

  // Collab & Dev views
  const logForm = /** @type {HTMLFormElement} */ (el("log-filter"));
  logForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(logForm);
    page.filters = {
      seat: String(data.get("seat") ?? ""),
      subject: String(data.get("subject") ?? ""),
    };
    followLog();
  });
  el("bg-pill").addEventListener("click", () => {
    const next = !page.bgPopoverOpen;
    closeAllTopPopovers(next ? "bg" : null);
    page.bgPopoverOpen = next;
    renderBackgroundPopover();
  });
  el("review-pill").addEventListener("click", () => {
    const next = !page.reviewPopoverOpen;
    closeAllTopPopovers(next ? "review" : null);
    page.reviewPopoverOpen = next;
    renderReviewPopover();
  });
  el("history-toggle-btn").addEventListener("click", () => {
    const next = !page.historyPopoverOpen;
    closeAllTopPopovers(next ? "history" : null);
    page.historyPopoverOpen = next;
    renderHistoryPopover();
  });
  el("notify-toggle-btn").addEventListener("click", () => {
    const next = !page.notifyPopoverOpen;
    closeAllTopPopovers(next ? "notify" : null);
    page.notifyPopoverOpen = next;
    renderNotifyPopover();
  });
  el("quiet-toggle-btn").addEventListener("click", () => setQuietMode(!page.quietMode));
  setQuietMode(page.quietMode);
  el("doctor-again").addEventListener("click", () => void loadDoctor());
  el("accounts-again").addEventListener("click", () => void loadAccounts());
  el("account-add-btn").addEventListener("click", () => {
    const form = el("account-add-form");
    form.hidden = !form.hidden;
    if (!form.hidden) el("acct-add-dir").focus();
  });
  el("acct-add-cancel").addEventListener("click", () => {
    el("account-add-form").hidden = true;
  });
  el("account-add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const hostSel = /** @type {HTMLSelectElement} */ (el("acct-add-host"));
    const dirInp = /** @type {HTMLInputElement} */ (el("acct-add-dir"));
    const dir = dirInp.value.trim();
    if (!dir) {
      triggerShake(el("account-add-form"));
      dirInp.focus();
      return;
    }
    if (page.demo && !page.uiApiV1) {
      dirInp.value = "";
      el("account-add-form").hidden = true;
      const hostName = hostSel.value;
      const exists = page.rawAccountsList.some((x) => x.host === hostName && x.config_dir === dir);
      if (!exists) {
        page.rawAccountsList.push({
          host: hostName,
          config_dir: dir,
          default: false,
          hook: hostName === "dsh" ? "plugin installed (explicit)" : "installed",
          sessions: "none",
        });
      }
      renderAccountsRack();
      return;
    }
    const r = await ask("account.add", { host: hostSel.value, config_dir: dir });
    if (r.ok) {
      dirInp.value = "";
      el("account-add-form").hidden = true;
      void loadAccounts();
    } else {
      triggerShake(el("account-add-form"));
    }
  });
  el("rules-check-btn").addEventListener("click", () => void checkCurrentRules());
  el("rules-edit-btn").addEventListener("click", () => {
    page.rulesEditing = true;
    renderRulesPanel();
  });
  el("rules-cancel-btn").addEventListener("click", () => {
    page.rulesEditing = false;
    clearRulesVerdict();
    renderRulesPanel();
  });
  el("rules-save-btn").addEventListener("click", () => void saveEditedRules());
  el("default-view-btn").addEventListener("click", () => {
    page.defaultView = page.defaultView === "now" ? "collab" : "now";
    writePref(PREF_DEFAULT_VIEW, page.defaultView);
    updateDefaultViewButton();
  });
  el("new-task").addEventListener("click", () => {
    selectThread(null, true);
    el("composer-text").focus();
  });
  const tasksSearch = /** @type {HTMLInputElement | null} */ (
    document.getElementById("tasks-search")
  );
  if (tasksSearch !== null) {
    tasksSearch.addEventListener("input", () => {
      page.collabSearch = tasksSearch.value;
      draw();
    });
  }
  el("drawer-close").addEventListener("click", closeDrawer);
  el("drawer-backdrop").addEventListener("click", closeDrawer);
  el("artifact-backdrop").addEventListener("click", closeArtifactLightbox);
  el("drawer-tab-overview").addEventListener("click", () => setDrawerTab("overview"));
  el("drawer-tab-transcript").addEventListener("click", () => setDrawerTab("transcript"));
  const drawerForm = el("drawer-composer");
  const drawerInput = el("drawer-compose-input");
  const drawerFileInput = /** @type {HTMLInputElement} */ (el("drawer-compose-file"));
  drawerForm.addEventListener("submit", (e) => {
    e.preventDefault();
    void sendFromDrawerComposer();
  });
  el("drawer-compose-attach").addEventListener("click", () => drawerFileInput.click());
  drawerFileInput.addEventListener("change", () => {
    if (drawerFileInput.files !== null && drawerFileInput.files.length > 0) {
      void addDrawerFiles(drawerFileInput.files);
    }
    drawerFileInput.value = "";
  });
  drawerForm.addEventListener("dragover", (e) => {
    e.preventDefault();
    drawerForm.classList.add("drag-over");
  });
  drawerForm.addEventListener("dragleave", () => drawerForm.classList.remove("drag-over"));
  drawerForm.addEventListener("drop", (e) => {
    e.preventDefault();
    drawerForm.classList.remove("drag-over");
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void addDrawerFiles(e.dataTransfer.files);
    }
  });
  drawerInput.addEventListener("paste", (e) => {
    const files = extractClipboardFiles(e);
    if (files.length > 0) {
      e.preventDefault();
      void addDrawerFiles(files);
    }
  });
  drawerInput.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendFromDrawerComposer();
    }
  });
  document.getElementById("archived-toggle-btn")?.addEventListener("click", () => {
    page.archivedTrayOpen = !page.archivedTrayOpen;
    draw();
  });
  el("drawer-tx-filters").addEventListener("click", (e) => {
    const btn = /** @type {HTMLElement | null} */ (e.target)?.closest("[data-tx-filter]");
    if (btn === null || btn === undefined) return;
    const f = btn.getAttribute("data-tx-filter");
    if (f !== "all" && f !== "chat" && f !== "tools") return;
    page.drawerTxFilter = f;
    for (const node of el("drawer-tx-filters").querySelectorAll("[data-tx-filter]")) {
      node.classList.toggle("is-on", node.getAttribute("data-tx-filter") === f);
    }
    renderSeatTranscript();
  });
  el("proposal-backdrop").addEventListener("click", closeProposalSheet);
  el("composer-to").addEventListener("change", () => updateCollabGuard());
  el("composer-now-mode").addEventListener("change", () => updateCollabGuard());
  el("composer").addEventListener("submit", (e) => {
    e.preventDefault();
    void sendFromCollabComposer();
  });
  el("composer-text").addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void sendFromCollabComposer();
    }
  });

  // Unified outside-click dismissal for all transient popovers, pickers, triage stack & inline forms
  document.addEventListener(
    "pointerdown",
    (e) => {
      const target = /** @type {Element | null} */ (e.target);
      if (target === null) return;
      if (
        uiMenuState.trigger !== null &&
        target.closest("#ui-menu") === null &&
        target !== uiMenuState.trigger &&
        !uiMenuState.trigger.contains(target)
      ) {
        closePorcelainMenu();
      }
      if (
        avatarPopoverState.seat !== null &&
        target.closest("#avatar-popover") === null &&
        target !== avatarPopoverState.trigger &&
        !(avatarPopoverState.trigger?.contains(target) ?? false)
      ) {
        closeAvatarPopover();
      }
      if (
        page.entryPopover.open &&
        target.closest("#entry-popover, #entry-target-btn, .ed-seat-pill") === null
      ) {
        closeEntryPopover();
      }
      if (
        page.popover.kind !== null &&
        target.closest("#now-popover, #now-target-btn, #now-at-btn, #now-slash-btn") === null
      ) {
        closePopover();
      }
      if (page.waitPickerOpen && target.closest("#now-wait-picker, #now-wait-btn") === null) {
        page.waitPickerOpen = false;
        renderWaitPicker();
      }
      if (
        page.triageOpen &&
        target.closest("#triage-dock, #needs-pill, #proposal-sheet, #proposal-backdrop") === null
      ) {
        page.triageOpen = false;
        el("triage-dock").removeAttribute("data-sig");
        draw();
      }
      if (
        page.notifyPopoverOpen &&
        target.closest("#notify-popover, #notify-toggle-btn") === null
      ) {
        closeNotifyPopover();
      }
      if (page.bgPopoverOpen && target.closest("#bg-popover, #bg-pill") === null) {
        closeBackgroundPopover();
      }
      if (page.reviewPopoverOpen && target.closest("#review-popover, #review-pill") === null) {
        closeReviewPopover();
      }
      if (
        page.historyPopoverOpen &&
        target.closest("#history-popover, #history-toggle-btn") === null
      ) {
        closeHistoryPopover();
      }
      const acctForm = document.getElementById("account-add-form");
      if (
        acctForm !== null &&
        !acctForm.hidden &&
        target.closest("#account-add-form, #account-add-btn") === null
      ) {
        acctForm.hidden = true;
      }
    },
    true,
  );

  page.queueRefresh = refresher(
    {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(/** @type {number} */ (h)),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (h) => clearInterval(/** @type {number} */ (h)),
    },
    () => void loadQueue(),
  );

  let resize = 0;
  setInterval(() => {
    checkOverdueReminders();
    if (document.hidden) return;
    draw();
    if (page.constellationMode && page.boardId === null) void refreshAllLinesSnapshot();
  }, 30_000);
  window.addEventListener("resize", () => {
    clearTimeout(resize);
    resize = window.setTimeout(() => {
      ambient?.redraw();
      updateNavSlider();
      draw();
    }, 100);
  });

  // Global keyboard shortcuts (including global ⌘K / Ctrl+K and ⌘. Entry Desk toggle!)
  window.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === ".") {
      e.preventDefault();
      setEntryMode(!page.entryMode);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (page.paletteOpen) closePalette();
      else openPalette();
      return;
    }
    if (
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === "z" &&
      page.pendingUndo !== null &&
      !isEditableTarget(e.target)
    ) {
      e.preventDefault();
      cancelPendingUndo();
      return;
    }
    if (page.activeDecision !== null && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      triggerActiveDecisionOption(page.decisionSelectedOpt);
      return;
    }
    if (page.artifactLightbox !== null) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeArtifactLightbox();
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepArtifactLightbox(-1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        stepArtifactLightbox(1);
        return;
      }
    }
    if (uiMenuState.trigger !== null) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const menu = document.getElementById("ui-menu");
        if (menu !== null) {
          const selectable = uiMenuState.items
            .map((it, i) => (it.kind !== "sep" ? i : -1))
            .filter((i) => i >= 0);
          if (selectable.length > 0) {
            const curPos = selectable.indexOf(uiMenuState.hiIdx);
            const delta = e.key === "ArrowDown" ? 1 : -1;
            const nextIdx =
              selectable[(curPos + delta + selectable.length) % selectable.length] ?? selectable[0];
            uiMenuState.hiIdx = nextIdx;
            for (const n of menu.querySelectorAll(".ui-menu-item")) {
              const isHi = Number(n.getAttribute("data-menu-idx")) === nextIdx;
              n.classList.toggle("is-hi", isHi);
              if (isHi) n.scrollIntoView({ block: "nearest" });
            }
          }
        }
        return;
      }
      if (e.key === "Enter" && uiMenuState.hiIdx >= 0) {
        e.preventDefault();
        const chosen = uiMenuState.items[uiMenuState.hiIdx];
        closePorcelainMenu();
        chosen?.onSelect?.();
        return;
      }
    }
    if (e.key === "Escape") {
      if (avatarPopoverState.seat !== null) {
        closeAvatarPopover();
        return;
      }
      if (uiMenuState.trigger !== null) {
        closePorcelainMenu();
        return;
      }
      hideTooltips();
      const acctForm = document.getElementById("account-add-form");
      if (
        page.activeSpawn !== null ||
        page.activeOrgModal !== null ||
        page.activeDecision !== null ||
        page.activeProposal !== null ||
        page.activeJoin !== null
      ) {
        closeProposalSheet();
      } else if (page.entryPopover.open) {
        closeEntryPopover();
      } else if (page.popover.kind !== null) {
        closePopover();
      } else if (page.waitPickerOpen) {
        page.waitPickerOpen = false;
        renderWaitPicker();
      } else if (page.paletteOpen) {
        closePalette();
      } else if (page.bgPopoverOpen) {
        closeBackgroundPopover();
      } else if (page.notifyPopoverOpen) {
        closeNotifyPopover();
      } else if (page.reviewPopoverOpen) {
        closeReviewPopover();
      } else if (page.historyPopoverOpen) {
        closeHistoryPopover();
      } else if (acctForm !== null && !acctForm.hidden) {
        acctForm.hidden = true;
      } else if (page.rulesEditing) {
        page.rulesEditing = false;
        clearRulesVerdict();
        renderRulesPanel();
      } else if (page.cascadeRoot !== null) {
        page.cascadeRoot = null;
        renderCascadeBar();
      } else if (page.drawerOpen) {
        closeDrawer();
      } else if (page.triageOpen) {
        page.triageOpen = false;
        el("triage-dock").removeAttribute("data-sig");
        draw();
      } else if (page.entryMode) {
        setEntryMode(false);
      } else if (page.constellationMode) {
        setConstellationMode(false);
      } else if (page.canvasLens === "perm") {
        setCanvasLens("flow");
      } else if (page.selectedNodes.size > 0) {
        page.selectedNodes.clear();
        syncSelectionBadge();
        draw();
      } else if (page.highlightedThread !== null || page.lockedAccount !== null) {
        page.highlightedThread = null;
        page.lockedAccount = null;
        draw();
      }
      return;
    }
    // Never hijack native browser shortcuts (⌘F, ⌘T, ⌘N, ⌘P, ⌘G, ⌘L, ⌘0, Ctrl+C, etc.)
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    if (page.activeDecision !== null && !isEditableTarget(e.target)) {
      const optLen = page.activeDecision.question.optionItems.length;
      if (e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        if (idx < optLen) {
          e.preventDefault();
          triggerActiveDecisionOption(idx);
        }
        return;
      }
      if (e.key === "s" || e.key === "S") {
        const d = page.activeDecision;
        e.preventDefault();
        snoozeBlocker(d.overlayKey ?? d.key, d.seat, d.line, d.title);
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        page.decisionCtxExpanded = !page.decisionCtxExpanded;
        renderProposalSheet();
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepDecisionQueue(-1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        stepDecisionQueue(1);
        return;
      }
      if (optLen > 0 && (e.key === "ArrowDown" || e.key === "j" || e.key === "J")) {
        e.preventDefault();
        page.decisionSelectedOpt = (page.decisionSelectedOpt + 1) % optLen;
        renderProposalSheet();
        return;
      }
      if (optLen > 0 && (e.key === "ArrowUp" || e.key === "k" || e.key === "K")) {
        e.preventDefault();
        page.decisionSelectedOpt = (page.decisionSelectedOpt - 1 + optLen) % optLen;
        renderProposalSheet();
        return;
      }
      if (e.key === "Enter" && optLen > 0) {
        e.preventDefault();
        triggerActiveDecisionOption(page.decisionSelectedOpt);
        return;
      }
    }
    if (isModalOpen() || isEditableTarget(e.target)) return;

    if (
      (e.metaKey || e.ctrlKey) &&
      !e.shiftKey &&
      (e.key === "g" || e.key === "G") &&
      page.view === "now" &&
      !page.constellationMode &&
      !page.entryMode &&
      selectedGroupableSeats().length > 0
    ) {
      e.preventDefault();
      triggerGroupSelectedSeats(document.getElementById("sel-group-btn"), { instant: true });
      return;
    }

    if (e.key === "/") {
      e.preventDefault();
      openPalette();
    } else if (e.key === "n" || e.key === "N") {
      e.preventDefault();
      openSpawnAgentSheet({ line: page.line ?? undefined });
    } else if (e.key === "g" || e.key === "G") {
      setConstellationMode(!page.constellationMode);
    } else if (e.key === "t" || e.key === "T") {
      if (page.view !== "now") showView("now");
      if (page.constellationMode) setConstellationMode(false);
      if (page.entryMode) {
        setEntryMode(false, { stayTerritory: true });
        toggleTriageOrDirectOpen({ forceOpen: true });
      } else {
        toggleTriageOrDirectOpen();
      }
    } else if (page.view === "now" && !page.constellationMode && !page.entryMode) {
      if (e.key === "f" || e.key === "F") panZoom?.fitToView();
      else if (e.key === "0") panZoom?.resetView();
      else if (e.key === "s" || e.key === "S") el("ctrl-smart-sort").click();
      else if (e.key === "p" || e.key === "P")
        setCanvasLens(page.canvasLens === "perm" ? "flow" : "perm");
      else if (e.key === "h" || e.key === "H") setCanvasTool("pan");
      else if (e.key === "v" || e.key === "V") setCanvasTool("select");
      else if (e.key === "m" || e.key === "M") toggleMiniMap();
      else if (e.key === "j" || e.key === "J") {
        page.triageOpen = true;
        page.decisionIndex++;
        el("triage-dock").removeAttribute("data-sig");
        draw();
      } else if (e.key === "k" || e.key === "K") {
        page.triageOpen = true;
        page.decisionIndex--;
        el("triage-dock").removeAttribute("data-sig");
        draw();
      } else if (e.key === "l" || e.key === "L") {
        page.showRules = !page.showRules;
        el("ctrl-rules").classList.toggle("is-on", page.showRules);
        draw();
      }
    }
  });

  wireCommandPalette();
  wireEntryDesk();
  wireGlobalTooltips();
  updateDefaultViewButton();
  if (page.entryMode) {
    document.body.classList.add("is-entry-mode");
    el("entry-desk").hidden = false;
    el("territory-viewport").hidden = true;
    el("desk-toggle-label").textContent = "进入画布";
  } else if (page.constellationMode) {
    el("constellation-view").hidden = false;
    el("territory-viewport").hidden = true;
    el("entry-desk").hidden = true;
    el("zoom-hud").hidden = true;
    el("canvas-tools").hidden = true;
    el("canvas-minimap").hidden = true;
    const tr = document.querySelector(".canvas-float-tr");
    if (tr !== null) /** @type {HTMLElement} */ (tr).hidden = true;
    el("overview-toggle-btn").classList.add("is-on");
    el("overview-toggle-btn").setAttribute("data-tip", "返回当前项目画布 (G)");
    el("zoom-const-btn").classList.add("is-on");
    syncAmbientMood();
  }
  showView(page.view);
  requestAnimationFrame(updateNavSlider);
}

// --- Desktop Top-Center Dynamic Floating Overlay (Delegated to overlay.js) ---------------------

const overlayCtrl = createOverlayController({
  page,
  el,
  isImeComposing,
  isEditableTarget,
  fmtSize,
  extractClipboardFiles,
  normalizeAttachmentName,
  uploadLocalAttachment,
  ask,
  hubOfRules,
  collectAllLineSnapshots,
  refreshAllLinesSnapshot,
  visibleDecisionInbox,
  attachCommandFor,
  wildcardsForLine,
  previewAutoSpawn,
  recordSpawnedNameInLocalStatus,
  openProposalSheet,
  openJoinSheet,
  openDecisionSheet,
  openSpawnAgentSheet,
  closeProposalSheet,
  renderProposalSheet,
  syncOverlaySheetBodyClass,
  triggerActiveDecisionOption,
  cancelPendingUndo,
  openArtifactPreview,
  buildArtifactCarousel,
  makeMarkdownFileClickHandler,
  closeArtifactLightbox,
  stepArtifactLightbox,
  enterSeatAction,
  copyText,
  setQuietMode,
  acceptReviewItem,
  rejectReviewItem,
  ackSeatCompletion,
  ackAllCompletions,
  snoozeBlocker,
  dismissHandledInIde: dismissDecisionHandledInIde,
  unsnoozeAllBlockers,
  handoverSeat,
  interruptSeat,
  recoverSeat,
  archiveSeat,
  restoreSeat,
  isSeatArchivedEffective,
  openHistorySheet: () => {
    const next = !page.historyPopoverOpen;
    page.historyPopoverOpen = next;
    renderHistoryPopover();
    if (next && page.decisionHistory.length === 0) {
      showOverlayToast("当前会话暂无已提交决策记录");
    }
  },
  stepDecisionQueue,
});

const overlayState = overlayCtrl.state;

/** @param {boolean} [force] */
function renderOverlayShell(force = false) {
  overlayCtrl.render(force);
}

function syncOverlayGeometryFromState() {
  overlayCtrl.syncGeometryFromState();
}

/** @param {string} msg */
function showOverlayToast(msg) {
  overlayCtrl.showToast(msg);
}

function ensureOverlayDom() {
  overlayCtrl.ensureDom();
}

async function main() {
  const started = await startSession({
    location,
    history,
    sessionStorage,
    navigator,
    fetch: (u, o) => fetch(u, o),
  });
  if ("problem" in started) return end(PROBLEM_TEXT[started.problem]);
  page.credential = started.credential;
  const first = await ask("local.status");
  if (!first.ok && first.status === 403) return;
  if (first.ok && first.result !== null && typeof first.result === "object") {
    page.localRawStatus = /** @type {Record<string, unknown>} */ (first.result);
  }
  if (isOverlaySurface) {
    ensureOverlayDom();
    draw();
    connect(1000);
    return;
  }
  wire();
  draw();
  connect(1000);
}

void main();
