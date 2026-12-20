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

import { call, PROBLEM_TEXT, startSession } from "./boot.js";
import { renderRelations, renderRoster, renderTasks, renderThread } from "./collab.js";
import { coalesceRender, keyedList } from "./dom.js";
import {
  context,
  contextHealth,
  hostCapabilities,
  isSeat,
  normalizeTranscript,
  seatQuestion,
  stateClass,
} from "./graph.js";
import { hostIconName, iconEl } from "./icons.js";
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
  attachCommandFor,
  captureSvgRects,
  emitTargetRipple,
  initAmbientCanvas,
  initCanvasPanZoom,
  launchSignalPulse,
  playSvgFlip,
  prefersReducedMotion,
  renderCanvasMiniMap,
  renderConstellationCosmos,
  renderPermissionInspector,
  renderTerritoryCanvas,
  renderTimelineRail,
  renderTriageDock,
  SEAT_STATE_TEXT,
} from "./overview.js";
import { textElement, visible } from "./text.js";
import {
  attentionItems,
  buildThreads,
  classifyWebAlertState,
  computeUrgencyLayoutOffsets,
  conditionalTasks,
  deriveDecisionPriority,
  dispatchGuard,
  extractSeatArtifacts,
  extractWorktreeStatus,
  findMatchingWildcard,
  isValidSeatName,
  nextPriority,
  nextWildcardSeatName,
  normalizeDecisionInbox,
  normalizeWildcardPools,
  overdueAttentionItems,
  parseInlineTarget,
  parseLinks,
  priorityRank,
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
  if (node !== null && node.isConnected && !node.hidden && node.getClientRects().length > 0) {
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
    page.activeDecision !== null ||
    page.activeProposal !== null ||
    page.activeJoin !== null
  );
}

/** Hides floating canvas/cosmos tooltips immediately on pan, zoom, modal open, or route change. */
function hideTooltips() {
  const t1 = document.getElementById("canvas-tooltip");
  if (t1 !== null) t1.hidden = true;
  const t2 = document.getElementById("cosmos-tooltip");
  if (t2 !== null) t2.hidden = true;
}

/** Keeps the active line's `<option>` label count synchronized live when seats spawn/exit. */
function syncActiveLineOptionCount() {
  if (isOverlaySurface || page.line === null) return;
  const select = /** @type {HTMLSelectElement | null} */ (document.getElementById("line-select"));
  if (select === null) return;
  const count = [...page.status.objects.values()].filter(isSeat).length;
  for (const opt of select.options) {
    if (opt.value === page.line) {
      const nextText = visible(`${page.line} (${count})`);
      if (opt.textContent !== nextText) opt.textContent = nextText;
      break;
    }
  }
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
 *   isImage: boolean,
 *   textContent: string | null,
 *   inlineText: boolean,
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
  sending: { entry: false, now: false, collab: false, overlay: false, spawn: false },
  /** In-flight flag for live status snapshot fetches. */
  statusRev: 0,
  msgRev: 0,
  rulesRev: 0,
  lastThreadsSig: "",
  /** 0034 `primary.list` owned primary seats per line. @type {Map<string, Set<string>>} */
  primarySeats: new Map(),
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
  /** @type {Map<string, number>} */
  alertLastNotifiedAt: new Map(),
  /** @type {Map<string, number>} */
  alertRemindCount: new Map(),
  lastFaviconHref: "icon.svg",
  /** @type {number} */
  liveNudgeTimer: 0,
  liveNudgeSeq: 0,
  /** @type {AudioContext | null} */
  audioCtx: null,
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

  // Minimal Entry Command Desk state (serene default first-open surface)
  entryMode: true,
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

  // Spatial Canvas, Permission Lens & Orbital Cosmos controls
  constellationMode: false,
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
  /** Active 4-second undoable dispatch safety buffer. @type {{ label: string, delayMs: number, timer: number, commit: () => Promise<void>, cancel?: () => void } | null} */
  pendingUndo: null,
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
/** @type {WeakMap<HTMLElement, number>} */
const surfaceHideTimers = new WeakMap();
/** Remembers which trigger button opened `#cmd-palette` for shared-element return morph. @type {Element | null} */
let lastPaletteTrigger = null;

function syncDepthLayer() {
  const active =
    !isOverlaySurface &&
    (page.drawerOpen ||
      page.paletteOpen ||
      page.activeProposal !== null ||
      page.activeJoin !== null);
  document.body.classList.toggle("has-depth-layer", active);
}

/** Smoothly opens an animated overlay surface + optional backdrop. @param {HTMLElement} surface @param {HTMLElement | null} [backdrop] @param {"palette" | "drawer"} [_kind] */
function showOverlaySurface(surface, backdrop = null, _kind = "palette") {
  const prevTimer = surfaceHideTimers.get(surface);
  if (prevTimer !== undefined) {
    clearTimeout(prevTimer);
    surfaceHideTimers.delete(surface);
  }
  const wasHidden = surface.hidden;
  if (backdrop !== null) backdrop.hidden = false;
  surface.hidden = false;
  syncDepthLayer();
  if (wasHidden) {
    surface.classList.remove("is-open");
    backdrop?.classList.remove("is-open");
    requestAnimationFrame(() => {
      surface.classList.add("is-open");
      backdrop?.classList.add("is-open");
    });
  } else {
    surface.classList.add("is-open");
    backdrop?.classList.add("is-open");
  }
}

/** Smoothly closes an animated overlay surface before hiding it. @param {HTMLElement} surface @param {HTMLElement | null} [backdrop] @param {"palette" | "drawer"} [_kind] */
function hideOverlaySurface(surface, backdrop = null, _kind = "palette") {
  syncDepthLayer();
  if (surface.hidden) return;
  surface.classList.remove("is-open");
  backdrop?.classList.remove("is-open");
  const delay =
    prefersReducedMotion() || (isOverlaySurface && surface.id === "proposal-sheet") ? 0 : 210;
  const prevTimer = surfaceHideTimers.get(surface);
  if (prevTimer !== undefined) clearTimeout(prevTimer);
  if (delay === 0) {
    surface.hidden = true;
    if (backdrop !== null) backdrop.hidden = true;
    surfaceHideTimers.delete(surface);
    return;
  }
  const tid = window.setTimeout(() => {
    if (!surface.classList.contains("is-open")) {
      surface.hidden = true;
      if (backdrop !== null) backdrop.hidden = true;
    }
    surfaceHideTimers.delete(surface);
  }, delay);
  surfaceHideTimers.set(surface, tid);
}

/** Slides any segmented pill slider cleanly beneath its active button (transform-immune layout metrics!). @param {string} sliderId @param {string} activeSelector @param {string} [extraClass] */
function updateSegmentedSlider(sliderId, activeSelector, extraClass = "") {
  const slider = document.getElementById(sliderId);
  const active = document.querySelector(activeSelector);
  if (slider === null || !(active instanceof HTMLElement)) return;
  const w = active.offsetWidth;
  if (w <= 0) {
    slider.style.opacity = "0";
    return;
  }
  slider.style.opacity = "1";
  slider.style.width = `${w}px`;
  slider.style.transform = `translateX(${active.offsetLeft}px)`;
  if (sliderId !== "nav-slider") {
    slider.className = extraClass ? `seg-slider ${extraClass}` : "seg-slider";
  }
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

/**
 * In-place FLIP button morph: smoothly stretches/contracts a button's geometry and shifts its
 * chromatic tone (cerulean <-> sunlit gold) when transforming into another button state!
 * @param {HTMLElement | null} btn
 * @param {Node[] | null} nextNodes
 * @param {{ morphClass?: string, revertMs?: number }} [opts]
 */
function morphButtonInPlace(btn, nextNodes, opts = {}) {
  if (btn === null) return;
  const before = btn.getBoundingClientRect();
  const prevNodes = nextNodes !== null ? [...btn.childNodes] : null;
  if (opts.morphClass) btn.classList.add(opts.morphClass);
  if (nextNodes !== null) btn.replaceChildren(...nextNodes);
  const after = btn.getBoundingClientRect();
  if (
    !prefersReducedMotion() &&
    typeof btn.animate === "function" &&
    before.width > 0 &&
    after.width > 0
  ) {
    const sx = Math.max(0.72, Math.min(1.45, before.width / after.width));
    const sy = Math.max(0.84, Math.min(1.22, before.height / Math.max(1, after.height)));
    btn.animate(
      [
        { transform: `scale(${sx.toFixed(3)}, ${sy.toFixed(3)})` },
        { transform: "scale(1.03, 0.98)", offset: 0.62 },
        { transform: "scale(1, 1)" },
      ],
      { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
  }
  if (opts.revertMs !== undefined && opts.revertMs > 0) {
    window.setTimeout(() => {
      if (!btn.isConnected) return;
      const b2 = btn.getBoundingClientRect();
      if (opts.morphClass) btn.classList.remove(opts.morphClass);
      if (prevNodes !== null) btn.replaceChildren(...prevNodes);
      const a2 = btn.getBoundingClientRect();
      if (
        !prefersReducedMotion() &&
        typeof btn.animate === "function" &&
        b2.width > 0 &&
        a2.width > 0
      ) {
        const rx = Math.max(0.72, Math.min(1.45, b2.width / a2.width));
        btn.animate([{ transform: `scaleX(${rx.toFixed(3)})` }, { transform: "scaleX(1)" }], {
          duration: 240,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        });
      }
    }, opts.revertMs);
  }
}

/**
 * Shared-element Button -> Surface FLIP morph: expands a floating panel directly out of the
 * trigger button's screen rectangle (or collapses it back into that button on close).
 * @param {Element | null} triggerEl
 * @param {HTMLElement} surface
 * @param {boolean} [reverse]
 */
function morphSurfaceWithTrigger(triggerEl, surface, reverse = false) {
  if (prefersReducedMotion() || triggerEl === null || typeof surface.animate !== "function") return;
  const from = triggerEl.getBoundingClientRect();
  const to = surface.getBoundingClientRect();
  if (from.width <= 0 || to.width <= 0 || to.height <= 0) return;
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const sx = Math.max(0.18, Math.min(1.1, from.width / to.width));
  const sy = Math.max(0.16, Math.min(1.1, from.height / to.height));
  const isCentered = surface.id === "cmd-palette";
  const baseT = isCentered ? "translateX(-50%) " : "";
  const compact = `${baseT}translate(${Math.round(dx)}px, ${Math.round(dy)}px) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
  const expanded = `${baseT}translate(0px, 0px) scale(1, 1)`;
  surface.animate(
    reverse
      ? [
          { transform: expanded, opacity: 1, borderRadius: "10px" },
          { transform: compact, opacity: 0, borderRadius: "6px" },
        ]
      : [
          { transform: compact, opacity: 0.25, borderRadius: "6px" },
          { transform: expanded, opacity: 1, borderRadius: "10px" },
        ],
    { duration: reverse ? 200 : 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

/**
 * Resolves the live screen-space center of a canvas anchor (`__person__` or `@seat`) for
 * button-to-scene dissolve flights.
 * @param {string} targetSeat
 */
function screenPointForCanvasAnchor(targetSeat) {
  const graph = document.getElementById("territory-graph");
  if (graph !== null) {
    const sel =
      targetSeat === "__person__"
        ? '[data-drag-key="__person__"]'
        : `[data-seat="${CSS.escape(targetSeat)}"]`;
    const node = graph.querySelector(sel);
    if (node !== null) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
  }
  const stage = document.getElementById("canvas-stage");
  if (stage !== null) {
    const sr = stage.getBoundingClientRect();
    return { x: sr.left + sr.width * 0.5, y: sr.top + sr.height * 0.44 };
  }
  return { x: window.innerWidth * 0.5, y: window.innerHeight * 0.44 };
}

/**
 * Signature Motion: morphs a clicked action button into a luminous cerulean->gold orb pill that
 * detaches from the button's exact rect, arcs into the target seat on canvas, and dissolves
 * seamlessly into the live canvas FX scene!
 * @param {Element | null} btn
 * @param {string} targetSeat
 * @param {"blue" | "gold"} [tone]
 */
function dissolveButtonIntoCanvas(btn, targetSeat, tone = "blue") {
  if (prefersReducedMotion() || btn === null) return;
  const layer = document.getElementById("morph-layer");
  if (layer === null) return;
  const from = btn.getBoundingClientRect();
  if (from.width <= 0 || from.height <= 0) return;
  const dest = screenPointForCanvasAnchor(targetSeat);
  const orb = document.createElement("div");
  orb.className = `morph-orb${tone === "gold" ? " is-gold" : ""}`;
  layer.append(orb);

  const startX = from.left;
  const startY = from.top;
  const midX = (startX + from.width / 2 + dest.x) / 2 - 11;
  const midY = Math.min(startY, dest.y) - 36;
  const endX = dest.x - 7;
  const endY = dest.y - 7;

  if (typeof orb.animate !== "function") {
    orb.remove();
    return;
  }
  const anim = orb.animate(
    [
      {
        transform: `translate(${Math.round(startX)}px, ${Math.round(startY)}px)`,
        width: `${Math.round(from.width)}px`,
        height: `${Math.round(from.height)}px`,
        opacity: 0.96,
        backgroundPosition: "15% 50%",
      },
      {
        transform: `translate(${Math.round(midX)}px, ${Math.round(midY)}px)`,
        width: "22px",
        height: "22px",
        opacity: 1,
        backgroundPosition: "62% 50%",
        offset: 0.34,
      },
      {
        transform: `translate(${Math.round(endX)}px, ${Math.round(endY)}px)`,
        width: "14px",
        height: "14px",
        opacity: 0.95,
        backgroundPosition: "100% 50%",
        offset: 0.84,
      },
      {
        transform: `translate(${Math.round(endX)}px, ${Math.round(endY)}px) scale(2.3)`,
        width: "14px",
        height: "14px",
        opacity: 0,
        backgroundPosition: "100% 50%",
      },
    ],
    { duration: 430, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
  );
  anim.onfinish = () => orb.remove();
  window.setTimeout(() => orb.remove(), 520);
}

/** Returns the persistent SVG FX overlay layer (immune to WebSocket graph redraws!). */
function fxLayerEl() {
  return /** @type {SVGElement | null} */ (
    /** @type {unknown} */ (document.getElementById("canvas-fx-layer"))
  );
}

/** Triggers a crisp 240ms horizontal wobble when clicking send with an empty field. @param {HTMLElement} target */
function triggerShake(target) {
  if (prefersReducedMotion()) return;
  target.classList.remove("is-shake");
  void target.offsetWidth;
  target.classList.add("is-shake");
  setTimeout(() => target.classList.remove("is-shake"), 280);
}

/** Triggers a subtle 180ms spring pop when toggling a mode or target chip. @param {HTMLElement} target */
function triggerChipPop(target) {
  if (prefersReducedMotion()) return;
  target.classList.remove("is-chip-pop");
  void target.offsetWidth;
  target.classList.add("is-chip-pop");
  setTimeout(() => target.classList.remove("is-chip-pop"), 200);
}

/** Plays a subtle scale+fade cross-enter on the canvas graph when switching lines. */
function animateCanvasLineEnter() {
  if (prefersReducedMotion()) return;
  const g = el("territory-graph");
  if (typeof g.animate !== "function") return;
  g.animate(
    [
      { opacity: 0.15, transform: "scale(0.972)" },
      { opacity: 1, transform: "scale(1)" },
    ],
    { duration: 210, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  );
}

/** Hydrates all `[data-icon]` slots in static SHELL via icons.js. */
function hydrateStaticIcons() {
  for (const node of document.querySelectorAll("[data-icon]")) {
    const name = node.getAttribute("data-icon");
    if (name === null) continue;
    node.replaceChildren(iconEl(document, name, { size: 13 }));
  }
}

/** @param {string} text @param {"on" | "off" | ""} [tone] */
function say(text, tone = "") {
  const s = el("status");
  s.textContent = visible(text);
  s.className = `conn ${tone}`;
}

/** @param {string} text */
function end(text) {
  page.over = true;
  page.ws?.close();
  say(text, "off");
}

/** @param {string} op @param {Record<string, unknown>} [params] @param {string | null} [line] */
async function ask(op, params = {}, line = null) {
  const r = await call((u, o) => fetch(u, o), page.credential, op, params, line);
  if (!r.ok && r.status === 403) end(PROBLEM_TEXT.forbidden);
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
  nowBtn.textContent = "立即发送";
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
 * @param {{ label: string, delayMs?: number, commit: () => Promise<void>, cancel?: () => void }} opts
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

/** Opens an L3 Artifact Preview Studio URL cleanly (via native macOS bridge when inside Overlay).
 * @param {string} url */
function openArtifactPreview(url) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) return;
  if (nativeOverlayBridge() !== null) {
    postNativeOverlay({ type: "openPreview", url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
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
  select.replaceChildren(
    ...rows.map((row) => {
      const opt = document.createElement("option");
      opt.value = row.line;
      const m = /(\d+)\s+seat/.exec(row.text);
      opt.textContent = visible(m !== null ? `${row.line} (${m[1]})` : row.line);
      return opt;
    }),
  );
  syncPaletteLineSelect();
  if (page.line === null) selectLine(page.current ?? "default");
  else select.value = page.line;
  void refreshAllLinesSnapshot();
}

function syncPaletteLineSelect() {
  const sel = /** @type {HTMLSelectElement} */ (el("pal-line-select"));
  const lines = page.lineOrder.length > 0 ? page.lineOrder : page.line ? [page.line] : ["default"];
  sel.replaceChildren(
    ...lines.map((ln) => {
      const opt = document.createElement("option");
      opt.value = ln;
      opt.textContent = visible(ln);
      return opt;
    }),
  );
  if (page.palLine === "" || !lines.includes(page.palLine)) {
    page.palLine = page.line ?? lines[0] ?? "default";
  }
  sel.value = page.palLine;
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
  const select = /** @type {HTMLSelectElement} */ (el("line-select"));
  if ([...select.options].some((o) => o.value === line)) select.value = line;
  if (!page.paletteOpen) {
    page.palLine = line;
    syncPaletteLineSelect();
  }
  page.status = statusView();
  page.rules = null;
  page.rulesEditing = false;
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
  page.seenAlertKeys.clear();
  page.seenAlertsSeeded = false;
  page.seenDoneThreads.clear();
  page.seenDoneSeeded = false;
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
  draw();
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
      if (page.drawerOpen) renderSeatDrawer();
    }
    return;
  }
  if (m["type"] === "event" && m["id"] === page.boardId) {
    const bType = typeof event["type"] === "string" ? event["type"] : "";
    if (bType === "inbox") {
      page.inbox = normalizeDecisionInbox(event);
      draw();
    } else if (bType === "status" && typeof event["line"] === "string") {
      const ln = event["line"];
      const stObj = /** @type {Record<string, unknown> | undefined} */ (event["status"]);
      const seatName = typeof stObj?.["seat"] === "string" ? stObj["seat"] : null;
      if (seatName !== null && stObj !== undefined) {
        const snap = page.allLines.get(ln);
        if (snap !== undefined) {
          snap.objects.set(seatName, stObj);
          if (ln === page.line) page.statusRev++;
          draw();
        }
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
      }
    } else if (bType === "lines") {
      void loadLines();
    }
    return;
  }
  if (m["type"] === "event" && m["id"] === page.localFollowId) {
    if (event["accounts_changed"] === true || event["type"] === "accounts.changed") {
      void loadAccounts();
    }
    if (event["wildcard_seats"] !== undefined || event["remote_wildcard_seats"] !== undefined) {
      page.localRawStatus = {
        ...(page.localRawStatus ?? {}),
        ...(event["wildcard_seats"] !== undefined
          ? { wildcard_seats: event["wildcard_seats"] }
          : {}),
        ...(event["remote_wildcard_seats"] !== undefined
          ? { remote_wildcard_seats: event["remote_wildcard_seats"] }
          : {}),
      };
      draw();
    }
    if (event["inbox"] !== undefined) {
      page.inbox = normalizeDecisionInbox(event["inbox"]);
      draw();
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
    const entry = event["entry"] ?? event;
    const norm = normalizeTranscript([entry]);
    if (norm.length > 0) {
      page.liveTranscript.push(...norm);
      if (page.liveTranscript.length > 200)
        page.liveTranscript.splice(0, page.liveTranscript.length - 200);
      if (page.drawerOpen) renderSeatDrawer();
    }
    return;
  }
  if (m["type"] === "ended" && m["id"] === page.transcriptId) {
    const error = /** @type {{ code?: string } | undefined} */ (m["error"]);
    page.transcriptId = null;
    if (error?.code) {
      page.transcriptError = error.code;
      if (page.drawerOpen) renderSeatDrawer();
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

function syncSelectionBadge() {
  const badge = el("sel-count-badge");
  const n = page.selectedNodes.size;
  badge.hidden = n === 0;
  if (n > 0) badge.textContent = `已选 ${n}`;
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
  if (page.entryMode && lens === "perm") setEntryMode(false);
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
 * and the full Spatial Territory Canvas (`entryMode = false`).
 * @param {boolean} on
 * @param {{ pulseFrom?: string, pulseTo?: string }} [opts]
 */
function setEntryMode(on, opts = {}) {
  if (page.paletteOpen) closePalette(true);
  if (
    page.activeSpawn !== null ||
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
  const reduced = prefersReducedMotion();

  if (on) {
    if (page.view !== "now") showView("now");
    if (page.constellationMode) setConstellationMode(false);
    page.entryMode = true;
    page.triageOpen = false;
    if (page.drawerOpen) closeDrawer();
    document.body.classList.add("is-entry-mode");
    el("desk-toggle-label").textContent = "进入画布";
    syncAmbientMood();
    desk.hidden = false;
    vp.hidden = true;
    draw();
    if (!reduced && typeof desk.animate === "function") {
      morphSurfaceWithTrigger(el("desk-toggle-btn"), el("entry-form"), false);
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
  const deskLbl = t("span", "指令台", { className: "sr-only" });
  deskLbl.id = "desk-toggle-label";
  morphButtonInPlace(el("desk-toggle-btn"), [iconEl(document, "desk", { size: 13 }), deskLbl]);
  syncAmbientMood();
  vp.hidden = page.constellationMode;
  renderAll();
  requestAnimationFrame(() => {
    ambient?.redraw();
    updateNavSlider();
  });

  if (!reduced && !desk.hidden && typeof desk.animate === "function") {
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
    page.cosmosFocus = null;
    page.cosmosAnimateNext = true;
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
  vp.hidden = page.entryMode;
  desk.hidden = !page.entryMode;
  draw();
  requestAnimationFrame(() => {
    ambient?.redraw();
    updateNavSlider();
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
        diveOut.cancel();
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

/** Collects blockers waiting on OTHER lines so `#triage-dock` never leaves cross-line blockers blind. */
function collectOtherLineBlockers() {
  /** @type {{ line: string, seat: string, kind: string, detail: string }[]} */
  const out = [];
  for (const [ln, snap] of page.allLines) {
    if (ln === page.line) continue;
    const archived = readSetPref(`${PREF_ARCHIVED_PREFIX}${ln}`);
    const items = attentionItems(snap.objects, snap.threads, page.localDevice).filter(
      (it) => !archived.has(it.key),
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

  // Floating Multi-Decision Triage Deck + Header Alert Pill
  renderTriageDock({
    doc: document,
    dockEl: el("triage-dock"),
    needsPill: /** @type {HTMLButtonElement} */ (el("needs-pill")),
    objects: page.status.objects,
    threads: page.threads,
    localDevice: page.localDevice,
    archivedAlerts: page.archivedAlerts,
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
    onEnterSeat: (seat, cmd, btn) => void enterSeatAction(seat, page.line ?? "", cmd, btn),
    onCopyCmd: (cmd, btn) => copyText(cmd, btn),
    onJumpOtherLine: (ln, seat) => {
      if (page.entryMode) setEntryMode(false);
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
  ).filter((it) => !page.archivedAlerts.has(it.key));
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
        return {
          line: s.line,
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
      lastLayout = renderTerritoryCanvas({
        doc: document,
        graphHost: el("territory-graph"),
        viewportEl: el("territory-viewport"),
        minimapEl: el("canvas-minimap"),
        tooltipEl: el("canvas-tooltip"),
        metaEl: el("canvas-meta"),
        accountRailEl: el("account-rail"),
        lineBadgesEl: el("line-badges"),
        clearFocusBtn: /** @type {HTMLButtonElement} */ (el("ctrl-clear-focus")),
        resetPosBtn: /** @type {HTMLButtonElement} */ (el("ctrl-reset-pos")),
        objects: page.status.objects,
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
        renderRev: `${page.line ?? ""}:${page.statusRev}:${page.msgRev}:${page.rulesRev}`,
        getCamera: () => panZoom?.getCamera() ?? { tx: 0, ty: 0, scale: 1 },
        onPanToSvg: (sx, sy, sw, sh) => panZoom?.panToSvgPoint(sx, sy, sw, sh, false),
        onInteractionChange: (active) => {
          page.isInteracting = active;
          if (!active && page.pendingDraw) {
            page.pendingDraw = false;
            draw();
          }
        },
        onOffsetsChanged: () => {
          el("ctrl-reset-pos").hidden = offsets.size === 0;
          persistNodeOffsets();
          if (page.pendingDraw) {
            page.pendingDraw = false;
            draw();
          }
        },
        onSelectSeat: (seat) => openSeatDrawer(seat),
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
  return pools[0] ?? null;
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
  const existing = [...objects.values()].filter(isSeat).map((o) => String(o["seat"]));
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
  lastPaletteTrigger = opts.triggerEl ?? document.getElementById("quick-dispatch-btn");
  if (opts.line !== undefined && opts.line !== "") {
    page.palLine = opts.line;
  } else {
    page.palLine = page.line ?? page.lineOrder[0] ?? "default";
  }
  syncPaletteLineSelect();

  if (opts.target !== undefined && opts.target !== "") {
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
    "直接输入任务将自动新建 Agent；输入 @ 指定已有席位或 # 线程，/ 切模式，拖入文件或粘贴截图…";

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
  page.waitPickerOpen = false;
  closePopover();
  if (skipMorph !== true) morphSurfaceWithTrigger(lastPaletteTrigger, el("cmd-palette"), true);
  hideOverlaySurface(el("cmd-palette"), el("palette-backdrop"), "palette");
  const prev = lastFocusBeforePalette;
  lastFocusBeforePalette = null;
  if (skipMorph !== true) restoreFocusTarget(prev);
}

function renderNowCommandSurface() {
  const ctx = paletteLineCtx();
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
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
  const modeBtn = /** @type {HTMLButtonElement} */ (el("now-mode-chip"));
  modeBtn.textContent = page.nowDeliverMode;
  modeBtn.disabled = !caps.canSteerNow;
  modeBtn.title = caps.canSteerNow
    ? "切换送达级别 (turn / now)"
    : `${caps.host} 宿主仅支持 turn（不支持 now 插队，见 0038）`;
  modeBtn.className = `chip-btn mode-btn${page.nowDeliverMode === "now" ? " is-now" : ""}`;

  const waitBtn = el("now-wait-btn");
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

  const sendBtn = /** @type {HTMLButtonElement} */ (el("now-send"));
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
  const links = parseLinks(ta.value).filter((l) => !page.dismissedLinks.has(l.url));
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

/** CSP-safe thumbnail rendering via `<canvas>` + `createImageBitmap`. @param {File} file @param {HTMLCanvasElement} canvas */
async function drawImageThumb(file, canvas) {
  if (typeof createImageBitmap !== "function") return;
  try {
    const bmp = await createImageBitmap(file);
    const ctx = canvas.getContext("2d");
    if (ctx !== null) {
      const scale = Math.max(canvas.width / bmp.width, canvas.height / bmp.height);
      const dw = bmp.width * scale;
      const dh = bmp.height * scale;
      ctx.drawImage(bmp, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
    }
    bmp.close();
  } catch {
    // Ignore decode failure.
  }
}

/** @param {FileList} files */
async function addFiles(files) {
  for (const file of [...files]) {
    const isImage = file.type.startsWith("image/");
    /** @type {string | null} */
    let textContent = null;
    if (
      !isImage &&
      file.size <= MAX_INLINE_BYTES &&
      (file.type.startsWith("text/") ||
        /\.(md|txt|json|ts|js|py|yaml|yml|toml|log)$/i.test(file.name))
    ) {
      try {
        textContent = await file.text();
      } catch {
        textContent = null;
      }
    }
    page.attachments.push({
      id: `att-${attSeq++}`,
      file,
      name: file.name || "screenshot.png",
      size: file.size,
      isImage,
      textContent,
      inlineText: textContent !== null,
    });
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
    const seats = [...ctx.objects.values()]
      .filter((o) => isSeat(o))
      .sort((a, b) => {
        const na = String(a["seat"]);
        const nb = String(b["seat"]);
        if (na === ctx.hub) return -1;
        if (nb === ctx.hub) return 1;
        return na.localeCompare(nb);
      });
    for (const s of seats) {
      const name = String(s["seat"]);
      if (q && !name.toLowerCase().includes(q)) continue;
      const st = SEAT_STATE_TEXT[stateClass(s["state"])] ?? String(s["state"]);
      const dev = typeof s["device_name"] === "string" ? s["device_name"] : page.localDevice;
      const hubTag = name === ctx.hub ? " · 中枢" : "";
      items.push({ kind: "seat", id: name, label: `@${name}`, sub: `${st}${hubTag} · ${dev}` });
    }
    for (const th of [...ctx.threads.values()].sort(threadOrder).slice(0, 6)) {
      if (q && !th.title.toLowerCase().includes(q)) continue;
      items.push({ kind: "ref", id: th.id, label: `#${th.title.slice(0, 18)}`, sub: "引用线程" });
    }
  } else {
    const cmds = [
      { id: "new", label: "/new", sub: "打开新建 Agent 面板" },
      { id: "turn", label: "/turn", sub: "本轮结束后送达（默认）" },
      { id: "now", label: "/now", sub: "高优先级立即插入" },
      { id: "wait", label: "/wait", sub: "添加前置条件依赖" },
      { id: "attach", label: "/attach", sub: "选择文件或图片" },
    ];
    for (const c of cmds) {
      if (q && !c.id.includes(q)) continue;
      items.push({ kind: "cmd", ...c });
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
      : before.replace(/(^|\n)\/[^\s]*$/, "$1");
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
    page.nowTarget = item.id;
    page.snapshots.now = seatSnapshot(item.id, ctx.objects);
    renderNowCommandSurface();
  } else if (item.kind === "ref") {
    if (!page.attachedRefs.some((r) => r.id === item.id)) {
      page.attachedRefs.push({ id: item.id, title: item.label.replace(/^#/, "") });
    }
    renderNowTray();
  } else if (item.kind === "cmd") {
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

/** @param {string} rawText */
function composeBodyWithAttachments(rawText) {
  const parts = [rawText.trim()].filter(Boolean);
  for (const att of page.attachments) {
    if (att.inlineText && att.textContent !== null) {
      parts.push(`\n--- ${att.name} (${fmtSize(att.size)}) ---\n${att.textContent}`);
    } else {
      parts.push(`[附件: ${att.name} · ${fmtSize(att.size)}]`);
    }
  }
  return parts.join("\n");
}

async function sendFromNowComposer() {
  if (page.sending.now) return;
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  const ctx = paletteLineCtx();
  if (!ctx.line) return;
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
  const body = composeBodyWithAttachments(resolved.body);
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
    setEntryMode(false, { pulseFrom: "__person__", pulseTo: target });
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

/** @param {"overview" | "transcript"} tab */
function setDrawerTab(tab) {
  page.drawerTab = tab;
  el("drawer-tab-overview").classList.toggle("is-on", tab === "overview");
  el("drawer-tab-overview").setAttribute("aria-selected", String(tab === "overview"));
  el("drawer-tab-transcript").classList.toggle("is-on", tab === "transcript");
  el("drawer-tab-transcript").setAttribute("aria-selected", String(tab === "transcript"));
  el("drawer-overview-pane").hidden = tab !== "overview";
  el("drawer-transcript-pane").hidden = tab !== "transcript";
  requestAnimationFrame(() => updateSegmentedSlider("drawer-tab-slider", `#drawer-tab-${tab}`, ""));
  if (tab === "transcript") renderSeatTranscript();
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
        /** @type {{ where?: string, opened?: boolean, command?: { shell?: string, device_name?: string } }} */ (
          r.result
        );
      const shell = res.command?.shell ?? fallbackCmd;
      if (res.opened) {
        if (btn !== null) {
          morphButtonInPlace(btn, [
            iconEl(document, "check", { size: 11 }),
            t("span", "已打开终端"),
          ]);
        }
        return;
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
  followSeatTranscript(seat);
  showOverlaySurface(el("seat-drawer"), el("drawer-backdrop"), "drawer");
  renderSeatDrawer();
  setDrawerTab(page.drawerTab);
  void loadQueue();
  draw();
  if (triggerSeat !== null && triggerSeat !== undefined) {
    requestAnimationFrame(() => morphSurfaceWithTrigger(triggerSeat, el("seat-drawer"), false));
  }
}

function closeDrawer() {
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
  listEl.replaceChildren();

  if (isBlackbox) {
    scopeEl.textContent = "§6.2 隔离";
    noticeEl.hidden = false;
    noticeEl.replaceChildren(t("span", "§6.2 隐私边界：协作者黑盒席位不开放宿主会话记录。"));
    return;
  }

  if (!isLocal) {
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
    li.append(head, t("p", e.text, { multiline: true, className: "tx-body" }));
    listEl.append(li);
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
  el("drawer-host-ic").replaceChildren(
    iconEl(document, isBlackbox ? "lock" : hostIconName(host), { size: 15 }),
  );
  el("drawer-seat-name").textContent = visible(`@${seat}`);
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
      : `${isForeign ? `@${user} · ` : ""}${devName} · ${host ?? preview?.host ?? "claude-code"}${wcTag}`,
  );

  const acts = el("drawer-actions");
  acts.replaceChildren();
  const sendToBtn = document.createElement("button");
  sendToBtn.type = "button";
  sendToBtn.className = "btn-gold sm";
  sendToBtn.title = `向 @${seat} 派发指令`;
  sendToBtn.append(iconEl(document, "send", { size: 12 }), t("span", "派发"));
  sendToBtn.addEventListener("click", () => {
    closeDrawer();
    openPalette({ line: page.line ?? undefined, target: seat });
  });
  acts.append(sendToBtn);

  if (!isForeign) {
    if (caps.canAttach) {
      const cmd = attachCommandFor(seat, o);
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "ic-act is-sq";
      enterBtn.title = isLocal ? `进入终端 (${cmd})` : `复制 ${devName} 接入命令 (${cmd})`;
      enterBtn.setAttribute("aria-label", "进入终端");
      enterBtn.append(iconEl(document, "terminal", { size: 12 }));
      enterBtn.addEventListener(
        "click",
        () => void enterSeatAction(seat, page.line ?? "", cmd, enterBtn),
      );
      acts.append(enterBtn);
    } else {
      const txBtn = document.createElement("button");
      txBtn.type = "button";
      txBtn.className = "ic-act is-sq";
      txBtn.title = `${caps.host} 不支持外部 attach，切换至 0036 只读会话`;
      txBtn.setAttribute("aria-label", "实时会话");
      txBtn.append(iconEl(document, "transcript", { size: 12 }));
      txBtn.addEventListener("click", () => setDrawerTab("transcript"));
      acts.append(txBtn);
    }

    // 0034 Seat Lifecycle Controls (`seat.start` / `seat.stop`) for owned seats
    if (st === "unknown" || st === "failed" || st === "offline") {
      const startBtn = document.createElement("button");
      startBtn.type = "button";
      startBtn.className = "ic-act is-ok is-sq";
      startBtn.title = `启动 / 唤醒 @${seat} (seat.start)`;
      startBtn.setAttribute("aria-label", "启动席位");
      startBtn.append(iconEl(document, "play", { size: 11 }));
      startBtn.addEventListener(
        "click",
        () => void lifecycleSeatAction("seat.start", seat, startBtn),
      );
      acts.append(startBtn);
    } else if (isLocal) {
      const stopBtn = document.createElement("button");
      stopBtn.type = "button";
      stopBtn.className = "ic-act is-danger is-sq";
      stopBtn.title = `停止 @${seat} (seat.stop)`;
      stopBtn.setAttribute("aria-label", "停止席位");
      stopBtn.append(iconEl(document, "stop", { size: 10 }));
      stopBtn.addEventListener("click", () => void lifecycleSeatAction("seat.stop", seat, stopBtn));
      acts.append(stopBtn);
    }
  }
  if (st === "blocked" || st === "failed") {
    const clrBtn = document.createElement("button");
    clrBtn.type = "button";
    clrBtn.className = "ic-act is-ok";
    clrBtn.title = `清除 @${seat} 阻塞/提醒 (seat.clear)`;
    clrBtn.append(iconEl(document, "check", { size: 12 }), t("span", "解除"));
    clrBtn.addEventListener("click", () => void clearSeat(seat));
    acts.append(clrBtn);
  }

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
    const qHead = document.createElement("div");
    qHead.className = "drawer-q-head";
    qHead.append(
      t("span", qPrio, { className: `prio-tag is-${qPrio.toLowerCase()}` }),
      t("span", sq.kind === "permission" ? "等待权限批准" : "等待人工决策"),
      ...(sq.tool !== null ? [t("span", sq.tool, { className: "risk-tag" })] : []),
    );
    qSec.append(qHead, t("p", sq.title ?? sq.text ?? "需要人处理", { className: "drawer-q-text" }));
    if (sq.optionItems.length > 0) {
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
        const optBtn = document.createElement("button");
        optBtn.type = "button";
        optBtn.className = `drawer-q-opt${opt.recommended ? " is-rec" : ""}`;
        optBtn.title = `点击立即执行方案 ${optIdx + 1}（4s 内可 ⌘Z 撤销）${opt.desc ? `\n${opt.desc}` : ""}`;
        const goWrap = document.createElement("span");
        goWrap.className = "drawer-q-opt-go";
        goWrap.append(iconEl(document, "chevron-right", { size: 11 }));
        optBtn.append(
          t("span", String(optIdx + 1), { className: "dec-opt-key" }),
          ...(opt.recommended
            ? [iconEl(document, "star-solid", { size: 9, className: "t-primary-star" })]
            : []),
          t("span", opt.label, { className: "drawer-q-opt-lbl" }),
          goWrap,
        );
        optBtn.addEventListener("click", () =>
          executeDecisionChoice(decPayload, `[决策方案 ${opt.id}] ${opt.label}`, {
            btn: optBtn,
            autoAdvance: false,
          }),
        );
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
  } else {
    qSec.hidden = true;
    qSec.replaceChildren();
  }

  // 3-tier Context Window Health Telemetry Strip + Git Worktree & Session ID Copy + L3 Artifacts
  const health = !isBlackbox && o !== undefined ? contextHealth(o) : null;
  const wt = !isBlackbox ? extractWorktreeStatus(o) : null;
  const arts = !isBlackbox ? extractSeatArtifacts(o) : null;
  const sessId =
    !isBlackbox && typeof o?.["session_id"] === "string" && o["session_id"].trim() !== ""
      ? o["session_id"].trim()
      : null;
  const healthSec = el("drawer-health-sec");
  if (health !== null || wt !== null || sessId !== null || arts !== null) {
    healthSec.hidden = false;
    healthSec.className = `drawer-health${health !== null ? ` is-${health.tier}` : ""}`;
    healthSec.replaceChildren();
    if (wt !== null || sessId !== null) {
      const wtBar = document.createElement("div");
      wtBar.className = "drawer-wt-bar";
      if (wt !== null) {
        const wtPill = document.createElement("span");
        wtPill.className = `drawer-wt-pill${wt.dirty ? " is-dirty" : ""}`;
        wtPill.title = wt.path ?? wt.branch;
        wtPill.append(
          iconEl(document, "git-branch", { size: 11 }),
          t("span", wt.dirty ? `${wt.branch} · ${wt.dirtyCount} 处改动` : `${wt.branch} · 干净`),
        );
        wtBar.append(wtPill);
      }
      if (sessId !== null) {
        const cidBtn = document.createElement("button");
        cidBtn.type = "button";
        cidBtn.className = "drawer-cid-btn";
        cidBtn.title = `复制会话 ID：${sessId}`;
        cidBtn.append(t("span", sessId.slice(0, 8)), iconEl(document, "copy", { size: 10 }));
        cidBtn.addEventListener("click", () => copyText(sessId, cidBtn));
        wtBar.append(cidBtn);
      }
      healthSec.append(wtBar);
    }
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
      if (!isForeign && (health.tier === "warm" || health.tier === "critical")) {
        const hBtn = document.createElement("button");
        hBtn.type = "button";
        hBtn.className = "btn-gold sm";
        hBtn.title = "上下文偏满：向总控或该席位派发摘要交接 / 换棒指令";
        hBtn.append(
          iconEl(document, "bolt", { size: 11 }),
          t("span", health.tier === "critical" ? "换棒交接" : "交接"),
        );
        hBtn.addEventListener("click", () => {
          const hub = hubName();
          const targetSeat =
            health.tier === "critical" && hub !== null && hub !== seat ? hub : seat;
          const sessLabel =
            typeof o?.["session_name"] === "string" && o["session_name"] !== ""
              ? o["session_name"]
              : seat;
          const dirtyNote = wt?.dirty
            ? `（注意 ${wt.branch} 有 ${wt.dirtyCount} 处未提交改动，交接前先确认工作区）`
            : "";
          closeDrawer();
          openPalette({ line: page.line ?? undefined, target: targetSeat });
          const ta = /** @type {HTMLTextAreaElement | null} */ (
            document.getElementById("now-text")
          );
          if (ta !== null) {
            ta.value =
              targetSeat !== seat
                ? `请为高负载会话 @${seat}（${sessLabel}，上下文负载 ${health.pct}%）安排摘要交接与新会话换棒${dirtyNote}。`
                : `请先总结当前任务进度、已改动文件与剩余待办（上下文已达 ${health.pct}%），准备压缩/交接新会话${dirtyNote}。`;
            ta.focus();
          }
        });
        healthSec.append(hBtn);
      }
    }
    if (arts !== null) {
      const artSec = document.createElement("div");
      artSec.className = "drawer-art-sec";
      const artHead = document.createElement("div");
      artHead.className = "drawer-art-head";
      const sumParts = [];
      if (arts.images > 0) sumParts.push(`截图 ${arts.images}`);
      if (arts.videos > 0) sumParts.push(`视频 ${arts.videos}`);
      if (arts.htmls > 0) sumParts.push(`原型 ${arts.htmls}`);
      const sumEl = document.createElement("span");
      sumEl.className = "drawer-art-summary";
      sumEl.append(
        iconEl(document, arts.videos > 0 ? "film" : arts.htmls > 0 ? "globe" : "image", {
          size: 12,
        }),
        t("span", `产物验收 · ${sumParts.join(" · ") || `${arts.total} 项`}`),
      );
      artHead.append(sumEl);
      if (arts.galleryUrl !== null) {
        const openAllBtn = document.createElement("button");
        openAllBtn.type = "button";
        openAllBtn.className = "btn-subtle sm";
        openAllBtn.title = "打开 L3 产物验收台（支持前后对比、视频逐帧与 HTML 视口切换）";
        openAllBtn.append(t("span", "验收灯箱"), iconEl(document, "external-arrow", { size: 11 }));
        const gUrl = arts.galleryUrl;
        openAllBtn.addEventListener("click", () => openArtifactPreview(gUrl));
        artHead.append(openAllBtn);
      }
      const listEl = document.createElement("div");
      listEl.className = "drawer-art-list";
      for (const item of arts.items.slice(0, 6)) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `drawer-art-chip is-${item.kind}`;
        chip.title = `在 L3 验收台打开 ${item.relPath}`;
        chip.append(
          iconEl(
            document,
            item.kind === "video" ? "film" : item.kind === "html" ? "globe" : "image",
            {
              size: 11,
            },
          ),
          t("span", item.name),
        );
        chip.addEventListener("click", () => openArtifactPreview(item.previewUrl));
        listEl.append(chip);
      }
      artSec.append(artHead, listEl);
      healthSec.append(artSec);
    }
  } else {
    healthSec.hidden = true;
    healthSec.replaceChildren();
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

  if (page.drawerTab === "transcript") renderSeatTranscript();
}

// --- 0034 / #383 Decision Inbox Confirmation Sheet (Proof of Presence) -------------------------

function visibleDecisionInbox() {
  return {
    rev: page.inbox.rev,
    proposals: page.inbox.proposals.filter((p) => !page.resolvedProposalIds.has(p.proposal_id)),
    joins: page.inbox.joins.filter((j) => !page.resolvedJoinIndices.has(j.index)),
  };
}

/** Keeps overlay body state aligned with modal sheet visibility so `.ov-vessel` never peeks behind it. */
function syncOverlaySheetBodyClass() {
  if (!isOverlaySurface) return;
  const open =
    page.activeProposal !== null ||
    page.activeJoin !== null ||
    page.activeDecision !== null ||
    page.activeSpawn !== null;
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

  const items = attentionItems(
    page.status.objects,
    page.threads,
    page.localDevice,
    page.priorityOverrides,
  ).filter((it) => !page.archivedAlerts.has(it.key));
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
  closeEntryPopover();
  closePopover();
  hideTooltips();
  page.activeDecision = dec;
  page.activeProposal = null;
  page.activeJoin = null;
  page.activeSpawn = null;
  const recIdx = dec.question.optionItems.findIndex((o) => o.recommended);
  page.decisionSelectedOpt = Math.max(recIdx, 0);
  syncOverlaySheetBodyClass();
  showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  renderProposalSheet();
  focusModalSheet();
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
  syncOverlaySheetBodyClass();
  hideOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  const prev = lastFocusBeforeSheet;
  lastFocusBeforeSheet = null;
  restoreFocusTarget(prev);
  if (isOverlaySurface) requestAnimationFrame(() => renderOverlayShell(true));
}

function renderProposalSheet() {
  const sheet = el("proposal-sheet");
  sheet.replaceChildren();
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

/**
 * Shared 1-click multi-option decision executor (used by Decision Sheet, Seat Drawer,
 * Canvas Triage Cards, and Collab Thread Cards). Buffers write-back for 4s with `⌘Z` Undo!
 * @param {NonNullable<typeof page.activeDecision>} d
 * @param {string} body
 * @param {{ btn?: HTMLButtonElement | null, autoAdvance?: boolean }} [opts]
 */
function executeDecisionChoice(d, body, opts = {}) {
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
    delayMs: 4000,
    commit: commitDecisionNow,
    cancel: () => {
      page.archivedAlerts.delete(d.key);
      if (d.overlayKey !== undefined) overlayState.resolvedKeys.delete(d.overlayKey);
      el("triage-dock").removeAttribute("data-sig");
      if (isOverlaySurface) renderOverlayShell(true);
      else draw();
    },
  });

  if (opts.autoAdvance !== true) return;
  if (isOverlaySurface) {
    const nextB = collectOverlayData().blockers.find(
      (b) =>
        b.key !== d.key &&
        b.key !== d.overlayKey &&
        b.question !== undefined &&
        b.question.optionItems.length > 0,
    );
    if (nextB?.question !== undefined) {
      openDecisionSheet({
        key: nextB.key,
        overlayKey: nextB.key,
        line: nextB.line,
        seat: nextB.seat,
        priority: nextB.priority,
        title: nextB.question.title ?? nextB.detail,
        detail: nextB.question.detail ?? nextB.question.text ?? nextB.detail,
        ...(nextB.threadId !== undefined ? { threadId: nextB.threadId } : {}),
        question: nextB.question,
      });
    }
    return;
  }
  const nextPending = attentionItems(
    page.status.objects,
    page.threads,
    page.localDevice,
    page.priorityOverrides,
  ).find(
    (it) =>
      it.key !== d.key &&
      !page.archivedAlerts.has(it.key) &&
      it.question !== undefined &&
      it.question.optionItems.length > 0,
  );
  if (nextPending?.question !== undefined) {
    openDecisionSheet({
      key: nextPending.key,
      line: page.line ?? "",
      seat: nextPending.seat ?? "",
      priority: nextPending.priority,
      title: nextPending.question.title ?? nextPending.detail ?? nextPending.title,
      detail: nextPending.question.detail ?? nextPending.question.text ?? nextPending.detail,
      ...(nextPending.threadId !== undefined ? { threadId: nextPending.threadId } : {}),
      question: nextPending.question,
    });
  }
}

/** Immediately executes option `idx` of the active multi-option decision sheet (1-keystroke / Enter).
 * @param {number} idx */
function triggerActiveDecisionOption(idx) {
  const d = page.activeDecision;
  if (d === null) return false;
  const opt = d.question.optionItems[idx];
  if (opt === undefined) return false;
  executeDecisionChoice(d, `[决策方案 ${opt.id}] ${opt.label}`, { autoAdvance: true });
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
  const head = document.createElement("div");
  head.className = "prop-head";
  const headInfo = document.createElement("div");
  const metaRow = document.createElement("div");
  metaRow.className = "dec-meta-row";
  metaRow.append(
    t("span", d.priority, { className: `prio-tag is-${d.priority.toLowerCase()}` }),
    t("span", `@${d.seat}`, { className: "eyebrow mono" }),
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

  if (d.detail && d.detail !== d.title) {
    sheet.append(t("div", d.detail, { className: "dec-ctx-box", multiline: true }));
  }

  // Offline-parsed reference links + L3 visual/prototype evidence chip for the blocking seat
  const rawLinkSrc = [d.question.url ?? "", d.detail, d.title].join("\n");
  const links = parseLinks(rawLinkSrc);
  const decSeatObj =
    d.line === page.line
      ? page.status.objects.get(d.seat)
      : page.allLines.get(d.line)?.objects.get(d.seat);
  const decArts = extractSeatArtifacts(decSeatObj);
  if (links.length > 0 || decArts !== null) {
    const refRow = document.createElement("div");
    refRow.className = "dec-ref-row";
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
    sheet.append(refRow);
  }

  let decisionSending = false;
  /** @param {string} body @param {HTMLButtonElement | null} btn */
  const dispatchChoice = (body, btn) => {
    if (decisionSending) return;
    decisionSending = true;
    executeDecisionChoice(d, body, { btn, autoAdvance: true });
  };

  const opts = d.question.optionItems;
  if (opts.length > 0) {
    const optList = document.createElement("div");
    optList.className = "dec-opt-list";
    opts.forEach((opt, idx) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = `dec-opt-card${idx === page.decisionSelectedOpt ? " is-picked" : ""}${opt.recommended ? " is-rec" : ""}`;
      card.setAttribute("data-opt-idx", String(idx));
      card.title = `点击立即执行方案 ${idx + 1}（快捷键 ${idx + 1} · 4s 内可 ⌘Z 撤销）`;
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
      const goBadge = document.createElement("span");
      goBadge.className = "dec-opt-go";
      goBadge.append(t("span", "执行"), iconEl(document, "chevron-right", { size: 11 }));
      card.append(key, body, goBadge);
      card.addEventListener("click", () =>
        dispatchChoice(`[决策方案 ${opt.id}] ${opt.label}`, card),
      );
      optList.append(card);
    });
    sheet.append(optList);
  }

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
  const hint = t(
    "span",
    opts.length > 0
      ? `点击方案或按 1–${opts.length} 立即执行 · 4s 内可 ⌘Z 撤销`
      : "回车发送 · 4s 内可 ⌘Z 撤销",
    { className: "dec-foot-hint" },
  );
  foot.append(cancelBtn, hint);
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
      setEntryMode(false, { pulseFrom: "__person__", pulseTo: fullName });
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

/** Plays a clean synthesized Web Audio chime (P1: soft 2-note E5->B5; P0: urgent 3-note A5->D6->E6).
 * @param {boolean} urgent */
function playNotificationChime(urgent) {
  if (isOverlaySurface || !page.notifyPrefs.sound) return;
  try {
    const AudioCtor =
      window.AudioContext ??
      /** @type {typeof AudioContext | undefined} */ (
        /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window))[
          "webkitAudioContext"
        ]
      );
    if (AudioCtor === undefined) return;
    if (page.audioCtx === null) page.audioCtx = new AudioCtor();
    const ctx = page.audioCtx;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    const nowT = ctx.currentTime;
    const notes = urgent ? [880, 1174.66, 1318.51] : [659.25, 987.77];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, nowT + i * 0.11);
      gain.gain.setValueAtTime(0.0001, nowT + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(urgent ? 0.14 : 0.11, nowT + i * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, nowT + i * 0.11 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(nowT + i * 0.11);
      osc.stop(nowT + i * 0.11 + 0.26);
    });
  } catch {
    // Ignore autoplay restrictions before first gesture.
  }
}

/** Fires an optional background-tab desktop Notification (disabled by default to avoid double-nudge with BatolinOverlay).
 * @param {{ title: string, body: string, tag: string, urgent: boolean, onAction?: () => void }} opts */
function fireBackgroundDesktopNotification(opts) {
  if (isOverlaySurface || !page.notifyPrefs.browserPopup || !document.hidden) return;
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

/** Builds a pure-DOM conserved-dot SVG morph icon (`• -> ○ -> ? / ! / ✓`) for the top liquid banner.
 * @param {"question" | "alert" | "done"} tone */
function makeLiquidMorphSvg(tone) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const ringColor = tone === "alert" ? "#e11d48" : tone === "done" ? "#10b981" : "#f5b82e";
  const glyphColor = tone === "alert" ? "#e11d48" : tone === "done" ? "#059669" : "#b86b00";

  const ring = document.createElementNS(ns, "circle");
  ring.setAttribute("class", "ln-m-ring");
  ring.setAttribute("cx", "12");
  ring.setAttribute("cy", "12");
  ring.setAttribute("r", "8.4");
  ring.setAttribute("stroke", ringColor);

  const path = document.createElementNS(ns, "path");
  path.setAttribute("class", "ln-m-stroke");
  path.setAttribute(
    "d",
    tone === "alert"
      ? "M 12 6.6 L 12 13.4"
      : tone === "done"
        ? "M 7.5 12.3 L 10.6 15.4 L 16.6 8.8"
        : "M 9.1 9.5 C 9.1 6.4 14.9 6.4 14.9 9.5 C 14.9 11.4 12.6 11.9 12 13.3",
  );
  path.setAttribute("stroke", glyphColor);

  const dot = document.createElementNS(ns, "circle");
  dot.setAttribute("class", tone === "done" ? "ln-m-dot is-done-dot" : "ln-m-dot");
  dot.setAttribute("cx", "12");
  dot.setAttribute("cy", "12");
  dot.setAttribute("r", "1.7");
  dot.setAttribute("fill", ringColor);

  svg.append(ring, path, dot);
  return svg;
}

function hideLiveNudge() {
  clearTimeout(page.liveNudgeTimer);
  const bar = document.getElementById("live-nudge-bar");
  if (bar !== null) {
    bar.hidden = true;
    bar.replaceChildren();
  }
}

/**
 * Displays the top-center liquid-morph live notification banner (Rhythm A:
 * P1 shows 3.5s preview -> retracts into pulsing top bell; P0 stays until handled; Done 2.5s).
 * @param {{
 *   tone: "question" | "alert" | "done",
 *   priority: "P0" | "P1" | "P2" | "完成",
 *   seat: string,
 *   title: string,
 *   sub?: string,
 *   actionLabel?: string,
 *   sticky?: boolean,
 *   drainMs?: number,
 *   onAction?: () => void,
 * }} cfg
 */
function showLiveNudge(cfg) {
  if (isOverlaySurface) return;
  const bar = document.getElementById("live-nudge-bar");
  if (bar === null) return;
  const mySeq = ++page.liveNudgeSeq;
  clearTimeout(page.liveNudgeTimer);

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
      hideLiveNudge();
      cfg.onAction?.();
    });
    acts.append(actBtn);
  }
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "ic-btn sm";
  closeBtn.title = "稍后";
  closeBtn.append(iconEl(document, "close", { size: 11 }));
  closeBtn.addEventListener("click", hideLiveNudge);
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
      clearTimeout(page.liveNudgeTimer);
      page.liveNudgeTimer = window.setTimeout(() => {
        if (page.liveNudgeSeq !== mySeq) return;
        if (bar.matches(":hover")) {
          arm(1200);
          return;
        }
        hideLiveNudge();
      }, ms);
    };
    arm(drainMs);
  }
}

/** Edge-triggered Web App proactive alert detector (never spams on initial load or line switch).
 * @param {import("./threads.js").AttentionItem[]} items
 * @param {{ proposals: import("./threads.js").DecisionProposal[], joins: import("./threads.js").DecisionJoin[] }} gov
 * @param {number} nowMs */
function checkWebAppAlerts(items, gov, nowMs) {
  if (isOverlaySurface || !page.connected || page.status.objects.size === 0) return;

  const currentKeys = new Set([
    ...items.map((it) => it.key),
    ...gov.proposals.map((p) => `proposal|${p.proposal_id}`),
    ...gov.joins.map((j) => `join|${j.index}`),
  ]);

  if (!page.seenAlertsSeeded) {
    page.seenAlertsSeeded = true;
    for (const k of currentKeys) {
      page.seenAlertKeys.add(k);
      if (!page.alertLastNotifiedAt.has(k)) page.alertLastNotifiedAt.set(k, nowMs);
    }
  } else {
    const freshItems = items.filter((it) => !page.seenAlertKeys.has(it.key));
    const freshProposals = gov.proposals.filter(
      (p) => !page.seenAlertKeys.has(`proposal|${p.proposal_id}`),
    );
    const freshJoins = gov.joins.filter((j) => !page.seenAlertKeys.has(`join|${j.index}`));
    for (const k of currentKeys) {
      if (!page.seenAlertKeys.has(k)) {
        page.seenAlertKeys.add(k);
        page.alertLastNotifiedAt.set(k, nowMs);
      }
    }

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
          } else {
            if (page.view !== "now") showView("now");
            if (page.entryMode) setEntryMode(false);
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
              : topIt.priority === "P0"
                ? "紧急阻塞，等待你的判断"
                : "3.5 秒后自动收束至顶栏角标",
          actionLabel: optCount > 0 ? `决策 (${optCount})` : "立即处理",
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

  // Track fresh `kind=done` thread completions for brief emerald ✓ feedback
  const doneIds = [...page.threads.values()]
    .filter((th) => th.status === "done")
    .map((th) => th.id);
  if (!page.seenDoneSeeded) {
    page.seenDoneSeeded = true;
    for (const id of doneIds) page.seenDoneThreads.add(id);
  } else {
    const newlyDone = doneIds.filter((id) => !page.seenDoneThreads.has(id));
    for (const id of doneIds) page.seenDoneThreads.add(id);
    if (newlyDone.length > 0 && !page.quietMode) {
      const th = page.threads.get(newlyDone[0] ?? "");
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
      if (page.entryMode) setEntryMode(false);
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
      updateCollabGuard();
      el("composer-text").focus();
    },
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
      opt.textContent = visible(`@${s}`);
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
    }
  } else if (opts.forceCanvas) {
    if (page.constellationMode) setConstellationMode(false);
    if (page.entryMode) setEntryMode(false);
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
    page.uiApiV1 =
      !page.demo && (result.ui_api === 1 || typeof result.cloud?.inbox_rev === "number");
    if (result.inbox !== undefined) {
      page.inbox = normalizeDecisionInbox(result.inbox);
    }
    const primRaw = /** @type {{ primary_seats?: unknown }} */ (result).primary_seats;
    if (Array.isArray(primRaw)) applyPrimaryList(primRaw);
  }
  if (page.uiApiV1) {
    const info = await ask("ui.info");
    if (info.ok) {
      const inf = /** @type {{ api?: unknown }} */ (info.result);
      if (typeof inf?.api === "number" && inf.api >= 1) page.uiApiV1 = true;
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
      t("span", `@${tName}`),
      t(
        "span",
        `· ${host} · ${st === "idle" ? "就绪" : (SEAT_STATE_TEXT[st] ?? st)}${seats.length > 1 ? ` (${seats.length}席)` : ""}`,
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
        setEntryMode(false);
      }
    });
    doors.append(alertDoor);
  }
  if (seats.length > 0) {
    const toCanvas = document.createElement("button");
    toCanvas.type = "button";
    toCanvas.className = "ed-door-btn";
    toCanvas.title = "进入空间画布 (⌘.)";
    toCanvas.append(iconEl(document, "canvas", { size: 12 }), t("span", "画布"), t("kbd", "⌘."));
    toCanvas.addEventListener("click", () => setEntryMode(false));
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
  if (page.lineOrder.length > 1) {
    const toAll = document.createElement("button");
    toAll.type = "button";
    toAll.className = "ed-door-btn";
    toAll.title = `全线星环总览 · ${page.lineOrder.length} 条线 (G)`;
    toAll.append(
      iconEl(document, "orbit", { size: 12 }),
      t("span", String(page.lineOrder.length)),
      t("kbd", "G"),
    );
    toAll.addEventListener("click", () => setConstellationMode(true));
    doors.append(toAll);
  }
  if (seats.length === 0 && page.lineOrder.includes("my-fleet")) {
    const toDemo = document.createElement("button");
    toDemo.type = "button";
    toDemo.className = "ed-door-btn";
    toDemo.append(iconEl(document, "spark", { size: 12 }), t("span", "切到多席编队 (my-fleet)"));
    toDemo.addEventListener("click", () => {
      selectLine("my-fleet");
      setEntryMode(false);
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
  const seats = [...page.status.objects.values()].filter(isSeat).sort((a, b) => {
    const na = String(a["seat"]);
    const nb = String(b["seat"]);
    if (na === hub) return -1;
    if (nb === hub) return 1;
    return na.localeCompare(nb);
  });
  for (const s of seats) {
    const name = String(s["seat"]);
    if (q && !name.toLowerCase().includes(q)) continue;
    const st = SEAT_STATE_TEXT[stateClass(s["state"])] ?? String(s["state"]);
    const dev = typeof s["device_name"] === "string" ? s["device_name"] : page.localDevice;
    items.push({
      kind: "seat",
      id: name,
      label: `@${name}`,
      sub: `${st}${name === hub ? " · 中枢" : ""} · ${dev}`,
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
  const links = parseLinks(ta.value).filter((l) => !page.entryDismissedLinks.has(l.url));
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
    const isImage = file.type.startsWith("image/");
    let textContent = null;
    let inlineText = false;
    if (!isImage && file.size <= MAX_INLINE_BYTES) {
      try {
        textContent = await file.text();
        inlineText = true;
      } catch {
        // Ignore decode failure.
      }
    }
    page.entryAttachments.push({
      id: `eatt-${attSeq++}`,
      file,
      name: file.name,
      size: file.size,
      isImage,
      textContent,
      inlineText,
    });
  }
  renderEntryTray();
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
  const parts = [resolved.body].filter(Boolean);
  for (const att of page.entryAttachments) {
    if (att.inlineText && att.textContent !== null) {
      parts.push(`\n--- ${att.name} (${fmtSize(att.size)}) ---\n${att.textContent}`);
    } else {
      parts.push(`[附件: ${att.name} · ${fmtSize(att.size)}]`);
    }
  }
  const body = parts.join("\n");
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
      { subject: `seat.${target}`, body, mode: page.entryDeliverMode },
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
  setEntryMode(false, { pulseFrom: "__person__", pulseTo: target });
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
    const files = e.clipboardData?.files;
    if (files !== undefined && files.length > 0) {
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
    const files = e.clipboardData?.files;
    if (files !== undefined && files.length > 0) {
      e.preventDefault();
      void addFiles(files);
    }
  });

  ta.addEventListener("input", () => {
    renderNowCommandSurface();
    const pos = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, pos);
    const atMatch = /(?:^|\s)@([^\s]*)$/.exec(before);
    const slashMatch = /(?:^|\n)\/([^\s]*)$/.exec(before);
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
        el("zoom-pct-btn").textContent = `${Math.round(cam.scale * 100)}%`;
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
        for (const item of el("territory-graph").querySelectorAll("[data-drag-key]")) {
          const k = item.getAttribute("data-drag-key");
          if (k === null) continue;
          const b = item.getBoundingClientRect();
          const intersects =
            b.right >= rect.left &&
            b.left <= rect.right &&
            b.bottom >= rect.top &&
            b.top <= rect.bottom;
          if (intersects) page.selectedNodes.add(k);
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
      if (page.entryMode && !keepEntry) setEntryMode(false);
    }
  });

  el("desk-toggle-btn").addEventListener("click", () => {
    if (page.constellationMode) setConstellationMode(false);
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
      setEntryMode(false);
      toggleTriageOrDirectOpen({ forceOpen: true });
    } else {
      toggleTriageOrDirectOpen();
    }
  });

  el("overview-toggle-btn").addEventListener("click", () => {
    setConstellationMode(!page.constellationMode);
  });
  el("const-exit-btn").addEventListener("click", () => setConstellationMode(false));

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
  el("notify-toggle-btn").addEventListener("click", () => {
    page.notifyPopoverOpen = !page.notifyPopoverOpen;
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
  el("drawer-tab-overview").addEventListener("click", () => setDrawerTab("overview"));
  el("drawer-tab-transcript").addEventListener("click", () => setDrawerTab("transcript"));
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
      if (page.constellationMode) setConstellationMode(false);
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
    if (e.key === "Escape") {
      hideTooltips();
      const acctForm = document.getElementById("account-add-form");
      if (
        page.activeSpawn !== null ||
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
      } else if (page.notifyPopoverOpen) {
        closeNotifyPopover();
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
        setEntryMode(false);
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
  document.addEventListener(
    "pointermove",
    (e) => {
      const target = /** @type {HTMLElement | null} */ (e.target)?.closest(
        ".btn-gold, .btn-ink, .hdr-btn.is-gold-soft, .ed-cli-btn, .tl-release-btn, .ov-foot-btn.is-primary",
      );
      if (!(target instanceof HTMLElement)) return;
      const r = target.getBoundingClientRect();
      target.style.setProperty("--mx", `${Math.round(e.clientX - r.left)}px`);
      target.style.setProperty("--my", `${Math.round(e.clientY - r.top)}px`);
    },
    { passive: true },
  );
  updateDefaultViewButton();
  if (page.entryMode) {
    document.body.classList.add("is-entry-mode");
    el("entry-desk").hidden = false;
    el("territory-viewport").hidden = true;
    el("desk-toggle-label").textContent = "进入画布";
  }
  showView(page.view);
  requestAnimationFrame(updateNavSlider);
}

// --- Desktop Top-Center Dynamic Floating Overlay (Menu Bar + ⌥B MVP) ---------------------------

/** Returns the native macOS WKWebView message handler if hosted inside BatolinOverlay.app. */
function nativeOverlayBridge() {
  const wk =
    /** @type {{ webkit?: { messageHandlers?: { batolinOverlay?: { postMessage: (v: unknown) => void } } } }} */ (
      /** @type {unknown} */ (window)
    );
  return wk.webkit?.messageHandlers?.batolinOverlay ?? null;
}

/** @param {Record<string, unknown>} payload */
function postNativeOverlay(payload) {
  try {
    nativeOverlayBridge()?.postMessage(payload);
  } catch {
    // Ignore when running outside native shell.
  }
}

const isOverlaySurface =
  document.documentElement.dataset["batolinSurface"] === "overlay" ||
  window.name === "batolin-overlay" ||
  nativeOverlayBridge() !== null;

/** @typedef {{ key: string, line: string, seat: string, kind: string, priority: "P0" | "P1" | "P2", detail: string, bad: boolean, simulated?: boolean, cmd: string, threadId?: string, canAttach?: boolean, question?: import("./graph.js").SeatQuestion, proposal?: import("./threads.js").DecisionProposal, join?: import("./threads.js").DecisionJoin }} OverlayBlocker */

const overlayState = {
  /** @type {"hidden" | "bead" | "pill" | "expanded"} */
  mode: nativeOverlayBridge() !== null ? "hidden" : "expanded",
  /** @type {"idle" | "question" | "alert" | "done"} */
  beadGlyph: "idle",
  beadResting: false,
  pillSticky: false,
  tucked: false,
  absorbing: false,
  /** @type {{ seat: string, title: string } | null} */
  doneBanner: null,
  /** @type {"needs" | "active" | "all"} */
  tab: "needs",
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
  lastListSig: "",
};

/** @param {OverlayBlocker | null | undefined} b */
function isOverlayAlertBlocker(b) {
  if (b === null || b === undefined) return false;
  return (
    b.priority === "P0" ||
    b.bad ||
    b.kind === "failed" ||
    b.kind === "quota" ||
    b.kind === "permission"
  );
}

/** Builds the persistent conserved-dot SVG morph badge (• -> ○ -> ? / ! / ✓) via pure DOM APIs. */
function createOverlayMorphSvg() {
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

function clearOverlayMorphTimers() {
  for (const id of overlayState.morphTimers) clearTimeout(id);
  overlayState.morphTimers = [];
}

/** @param {"idle" | "question" | "alert" | "done"} glyph */
function applyOverlayMorphPalette(glyph) {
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

/** Plays the conserved-dot liquid morph (`• → ○ → ? / ! / ✓`) on `#ov-morph-svg`.
 * @param {"idle" | "question" | "alert" | "done"} glyph
 * @param {boolean} [instant]
 * @returns {number} sequence token */
function playOverlayBeadMorph(glyph, instant = false) {
  clearOverlayMorphTimers();
  const seq = ++overlayState.morphSeq;
  overlayState.beadGlyph = glyph;
  const svg = document.getElementById("ov-morph-svg");
  const mDot = document.getElementById("ov-m-dot");
  const mRipple = document.getElementById("ov-m-ripple");
  if (svg === null || mDot === null) return seq;
  applyOverlayMorphPalette(glyph);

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

  overlayState.morphTimers.push(
    window.setTimeout(() => {
      if (seq !== overlayState.morphSeq) return;
      svg.dataset["phase"] = "ring";
      mDot.setAttribute("r", "2.6");
    }, 280),
  );
  overlayState.morphTimers.push(
    window.setTimeout(() => {
      if (seq !== overlayState.morphSeq) return;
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
function startOverlayPillProgress(durationMs) {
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

function stopOverlayPillProgress() {
  const bar = document.getElementById("ov-pill-progress");
  const fill = document.getElementById("ov-pill-progress-fill");
  if (bar === null || fill === null) return;
  bar.classList.remove("is-running");
  fill.style.transition = "none";
  fill.style.transform = "scaleX(0)";
}

const DEMO_SIM_EVENTS = [
  {
    line: "my-fleet",
    seat: "ios",
    kind: "question",
    detail: "发布 0.2.1 证书到期，是否切到 Enterprise 签名继续打包？",
    bad: false,
  },
  {
    line: "scale-fleet",
    seat: "ops",
    kind: "permission",
    detail: "请求执行 kubectl rollout restart deploy/relay（需人工放行）",
    bad: false,
  },
  {
    line: "team-line",
    seat: "qa",
    kind: "failed",
    detail: "回归套件 2 项失败（WebSocket 重连超时），等待接管排查",
    bad: true,
  },
];

/** Collects live blockers & seats across all known lines for the desktop floating overlay. */
function collectOverlayData() {
  const snaps = collectAllLineSnapshots();
  /** @type {OverlayBlocker[]} */
  const blockers = [];
  /** @type {{ key: string, line: string, seat: string, host: string | null, state: string, ctx: number | null, isHub: boolean, cmd: string, device: string }[]} */
  const seats = [];

  for (const sim of overlayState.simulated) {
    if (!overlayState.resolvedKeys.has(sim.key)) blockers.push(sim);
  }

  // Surface 0034 / #383 LAN Hub governance proposals & device joins right inside Desktop ⌥B Overlay!
  const gov = visibleDecisionInbox();
  for (const p of gov.proposals) {
    const key = `proposal|${p.proposal_id}`;
    if (overlayState.resolvedKeys.has(key)) continue;
    const priority = deriveDecisionPriority(
      { kind: "proposal", title: p.title, widensCount: p.widens.length },
      page.priorityOverrides.get(key) ?? null,
    );
    blockers.push({
      key,
      line: p.kind,
      seat: "治理提案",
      kind: "proposal",
      priority,
      detail: `${p.widens.length > 0 ? `[放宽 ${p.widens.length} 项] ` : ""}${p.title}`,
      bad: p.widens.length > 0,
      cmd: `batolin confirm ${p.proposal_id}`,
      proposal: p,
    });
  }
  for (const j of gov.joins) {
    const key = `join|${j.index}`;
    if (overlayState.resolvedKeys.has(key)) continue;
    blockers.push({
      key,
      line: "LAN Hub",
      seat: j.device_name,
      kind: "join",
      priority: deriveDecisionPriority({ kind: "join" }, page.priorityOverrides.get(key) ?? null),
      detail: `${j.rejoin ? "重连申请" : "新设备加入"}${j.verification_code ? ` · 核对码 ${j.verification_code}` : ""}`,
      bad: false,
      cmd: "batolin device approve",
      join: j,
    });
  }

  for (const s of snaps) {
    const hub = hubOfRules(s.rules);
    const items = attentionItems(s.objects, s.threads, page.localDevice, page.priorityOverrides);
    for (const it of items) {
      const seatName = it.seat ?? it.title.split(" · ")[0] ?? "";
      const key = `${s.line}|${seatName}|${it.kind}|${it.detail || it.title}`;
      if (overlayState.resolvedKeys.has(key)) continue;
      const obj = seatName ? s.objects.get(seatName) : undefined;
      blockers.push({
        key,
        line: s.line,
        seat: seatName || it.badge,
        kind: it.kind,
        priority: it.priority,
        detail: it.detail || it.title,
        bad: it.priority === "P0" || it.kind === "failed" || it.kind === "quota",
        cmd: attachCommandFor(seatName || it.badge, obj),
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
      seats.push({
        key: `${s.line}|${seatName}`,
        line: s.line,
        seat: seatName,
        host,
        state: st,
        ctx: context(o),
        isHub: seatName === hub,
        cmd: attachCommandFor(seatName, o),
        device: dev,
      });
    }
  }

  blockers.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
  seats.sort((a, b) => {
    const rank = (/** @type {string} */ st, /** @type {boolean} */ isHub) =>
      st === "failed" ? 0 : st === "blocked" ? 1 : isHub ? 2 : st === "working" ? 3 : 4;
    return rank(a.state, a.isHub) - rank(b.state, b.isHub) || a.seat.localeCompare(b.seat);
  });
  return { blockers, seats, lineCount: snaps.length };
}

/** Lightweight native geometry sync for toasts & ResizeObserver without rebuilding `#ov-list`. */
function syncOverlayGeometryFromState() {
  if (!isOverlaySurface || overlayState.mode === "hidden") return;
  const { blockers, seats } = collectOverlayData();
  const wk = seats.filter(
    (s) => s.state === "working" || s.state === "blocked" || s.state === "failed",
  ).length;
  const hasAlert = blockers.some((b) => isOverlayAlertBlocker(b));
  syncOverlayNativeGeometry(
    blockers.length,
    wk,
    blockers[0] !== undefined ? `@${blockers[0].seat}: ${blockers[0].detail}` : "",
    hasAlert,
  );
}

/** @param {string} msg */
function showOverlayToast(msg) {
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
  clearTimeout(overlayState.toastTimer);
  requestAnimationFrame(() => syncOverlayGeometryFromState());
  overlayState.toastTimer = window.setTimeout(() => {
    node.remove();
    requestAnimationFrame(() => syncOverlayGeometryFromState());
  }, 1800);
}

/** Triggers the active scheme's signature viscous liquid-glass drop entrance on `#ov-vessel`. */
function replayOverlaySummon() {
  if (prefersReducedMotion()) return;
  const vessel = document.getElementById("ov-vessel");
  if (vessel === null) return;
  vessel.classList.remove("is-summoning", "is-jelly");
  void vessel.offsetWidth;
  vessel.classList.add("is-summoning");
  clearTimeout(overlayState.summonTimer);
  overlayState.summonTimer = window.setTimeout(() => vessel.classList.remove("is-summoning"), 590);
}

/** Triggers a subtle area-conserving viscous jelly wobble on tab switches & dynamic height morphs. */
function triggerOverlayJelly() {
  if (prefersReducedMotion()) return;
  const vessel = document.getElementById("ov-vessel");
  if (vessel === null || vessel.classList.contains("is-summoning")) return;
  vessel.classList.remove("is-jelly");
  void vessel.offsetWidth;
  vessel.classList.add("is-jelly");
  clearTimeout(overlayState.jellyTimer);
  overlayState.jellyTimer = window.setTimeout(() => vessel.classList.remove("is-jelly"), 470);
}

/** Measures the floating vessel (or docked sheet) and syncs exact 1:1 bounds to native macOS NSPanel + glassView. */
function syncOverlayNativeGeometry(
  pendingCount = 0,
  workingCount = 0,
  topBlocker = "",
  hasAlert = false,
) {
  const vessel = document.getElementById("ov-vessel");
  const sheet = document.getElementById("proposal-sheet");
  const sheetActive =
    page.activeDecision !== null ||
    page.activeSpawn !== null ||
    page.activeProposal !== null ||
    page.activeJoin !== null;
  const sheetVisible = sheet !== null && !sheet.hidden && sheetActive;
  const hasUndo = page.pendingUndo !== null;
  const hasOvToast = document.getElementById("ov-toast") !== null;
  // Measure untransformed layout dimensions (`offsetWidth`/`offsetHeight`), NEVER
  // `getBoundingClientRect()`, which is shrunk by CSS summon/jelly `scaleY(0.70)` and clips WKWebView!
  const measuredW =
    overlayState.mode === "hidden" || vessel === null
      ? 0
      : Math.max(vessel.offsetWidth, Math.ceil(vessel.scrollWidth));
  const measuredH =
    overlayState.mode === "hidden" || vessel === null
      ? 0
      : Math.max(vessel.offsetHeight, Math.ceil(vessel.scrollHeight));
  const rawSheetW = sheetVisible ? Math.max(sheet.offsetWidth, Math.ceil(sheet.scrollWidth)) : 0;
  const rawSheetH = sheetVisible ? Math.max(sheet.offsetHeight, Math.ceil(sheet.scrollHeight)) : 0;

  let surfaceW = 576;
  let surfaceH = 240;
  let w = 600;
  let h = 260;
  const extraBottom = hasUndo ? 68 : hasOvToast ? 44 : 20;

  if (sheetVisible) {
    surfaceW = Math.max(576, Math.round(rawSheetW));
    surfaceH = Math.max(120, Math.round(rawSheetH));
    w = surfaceW + 24;
    h = surfaceH + extraBottom;
  } else if (overlayState.mode === "bead") {
    const multi = pendingCount > 1 && overlayState.doneBanner === null;
    surfaceW = multi ? 60 : 44;
    surfaceH = 36;
    // Generous transparent halo margin around ceramic droplet so soft diffused shadows never clip
    w = surfaceW + 68;
    h = surfaceH + (hasOvToast ? 48 : 38);
  } else if (overlayState.mode === "pill") {
    surfaceW = 408;
    surfaceH = 44;
    w = surfaceW + 56;
    h = surfaceH + (hasOvToast ? 48 : 40);
  } else if (overlayState.mode === "expanded") {
    surfaceW = Math.max(576, Math.round(measuredW || 576));
    surfaceH = Math.max(120, Math.round(measuredH || 240));
    w = surfaceW + 24;
    h = surfaceH + extraBottom;
  } else {
    surfaceW = 44;
    surfaceH = 36;
    w = 112;
    h = 74;
  }

  const nativeSig = `${overlayState.mode}|${w}|${h}|${surfaceW}|${surfaceH}|${sheetVisible ? 1 : 0}|${hasUndo ? 1 : 0}|${hasOvToast ? 1 : 0}|${pendingCount}|${workingCount}|${hasAlert ? 1 : 0}|${topBlocker}`;
  if (nativeSig === overlayState.lastNativeSig) return;
  overlayState.lastNativeSig = nativeSig;
  postNativeOverlay({
    type: "state",
    mode: overlayState.mode,
    topGap: 0,
    width: w,
    height: h,
    vesselW: surfaceW,
    vesselH: surfaceH,
    sheetOpen: sheetVisible,
    pending: pendingCount,
    working: workingCount,
    hasAlert,
    topBlocker,
  });
}

/** Schedules L1 pill retraction back into the resting L0.5 Frosted Alabaster bead (Rhythm A).
 * @param {number} [delayMs] */
function armOverlayPillRetract(delayMs = 3500) {
  clearTimeout(overlayState.retractTimer);
  if (overlayState.mode !== "pill" || overlayState.pillSticky) return;
  startOverlayPillProgress(delayMs);
  overlayState.retractTimer = window.setTimeout(() => {
    if (overlayState.mode !== "pill" || overlayState.hovered || overlayState.pillSticky) return;
    stopOverlayPillProgress();
    if (overlayState.doneBanner !== null) {
      overlayState.doneBanner = null;
      const { blockers } = collectOverlayData();
      const hasAlert = blockers.some((b) => isOverlayAlertBlocker(b));
      if (blockers.length > 0 && !overlayState.tucked && (!page.quietMode || hasAlert)) {
        overlayState.mode = "bead";
        overlayState.beadResting = true;
        playOverlayBeadMorph(hasAlert ? "alert" : "question", true);
        renderOverlayShell(true);
      } else {
        absorbOverlayToHidden();
      }
      return;
    }
    const { blockers } = collectOverlayData();
    if (blockers.length > 0) {
      overlayState.mode = "bead";
      overlayState.beadResting = true;
      renderOverlayShell(true);
    } else {
      absorbOverlayToHidden();
    }
  }, delayMs);
}

/** Smoothly pinches and absorbs the ceramic droplet upward into the top Menu Bar. */
function absorbOverlayToHidden() {
  if (overlayState.mode === "hidden") return;
  clearTimeout(overlayState.retractTimer);
  clearTimeout(overlayState.hoverTimer);
  clearTimeout(overlayState.absorbTimer);
  clearOverlayMorphTimers();
  stopOverlayPillProgress();
  overlayState.pillSticky = false;
  overlayState.doneBanner = null;
  overlayState.beadResting = false;

  const vessel = document.getElementById("ov-vessel");
  if (vessel === null || prefersReducedMotion()) {
    overlayState.absorbing = false;
    setOverlayMode("hidden");
    return;
  }
  overlayState.absorbing = true;
  overlayState.mode = "bead";
  vessel.classList.remove("is-pill", "is-expanded", "is-resting", "is-bead-drop", "is-p0-pulse");
  vessel.classList.add("is-bead", "is-bead-absorb");
  overlayState.absorbTimer = window.setTimeout(() => {
    overlayState.absorbing = false;
    vessel.classList.remove("is-bead-absorb");
    setOverlayMode("hidden");
  }, 340);
}

/** Collapses L2 back into L0.5 Frosted Alabaster bead when blockers remain (or hidden if clear/tucked).
 * @param {boolean} [forceHidden] */
function collapseOverlaySmart(forceHidden = false) {
  if (!forceHidden && !overlayState.tucked) {
    const { blockers } = collectOverlayData();
    const hasAlert = blockers.some((b) => isOverlayAlertBlocker(b));
    if (blockers.length > 0 && (!page.quietMode || hasAlert)) {
      overlayState.pillSticky = false;
      overlayState.doneBanner = null;
      overlayState.beadResting = true;
      setOverlayMode("bead");
      playOverlayBeadMorph(hasAlert ? "alert" : "question", true);
      return;
    }
  }
  setOverlayMode("hidden");
}

/**
 * Triggers the full Frosted Alabaster liquid drop entrance (`• → ○ → ? / ! / ✓`) + Rhythm A cadence.
 * @param {"question" | "alert" | "done"} glyph
 * @param {{ autoExpandMs?: number, stickyPill?: boolean, autoFinishDone?: boolean, notifyNative?: boolean, skipRender?: boolean, priority?: "P0" | "P1" | "P2", seat?: string, line?: string, key?: string, summary?: string }} [opts]
 */
function triggerOverlaySignal(glyph, opts = {}) {
  clearTimeout(overlayState.retractTimer);
  clearTimeout(overlayState.hoverTimer);
  clearTimeout(overlayState.absorbTimer);
  clearOverlayMorphTimers();
  stopOverlayPillProgress();
  overlayState.absorbing = false;
  overlayState.mode = "bead";
  overlayState.beadGlyph = glyph;
  overlayState.beadResting = false;
  overlayState.pillSticky = opts.stickyPill === true;
  overlayState.lastPillSig = "";

  const vessel = document.getElementById("ov-vessel");
  if (vessel !== null) {
    vessel.classList.remove("is-bead-absorb", "is-summoning", "is-jelly", "is-bead-drop");
    if (!prefersReducedMotion()) {
      void vessel.offsetWidth;
      vessel.classList.add("is-bead-drop");
    }
  }
  if (!opts.skipRender) renderOverlayShell(true);
  const seq = playOverlayBeadMorph(glyph, false);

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
  overlayState.morphTimers.push(
    window.setTimeout(() => {
      if (seq !== overlayState.morphSeq) return;
      document.getElementById("ov-vessel")?.classList.remove("is-bead-drop");
      if (overlayState.mode !== "bead") return;
      const expandMs = opts.autoExpandMs ?? 0;
      if (expandMs > 0) {
        overlayState.mode = "pill";
        renderOverlayShell(true);
        armOverlayPillRetract(expandMs);
      } else if (opts.stickyPill === true) {
        overlayState.mode = "pill";
        overlayState.pillSticky = true;
        stopOverlayPillProgress();
        renderOverlayShell(true);
      } else {
        overlayState.beadResting = true;
        renderOverlayShell(true);
      }
    }, dropSettleMs),
  );
}

/** Opens the top blocker with 1-click precision (directly into decision/proposal/join sheet or inline reply).
 * @param {OverlayBlocker | null} topB */
function openTopOverlayBlocker(topB) {
  if (topB === null) {
    overlayState.tab = "active";
    setOverlayMode("expanded");
    return;
  }
  const isQ = topB.kind === "question" || topB.kind === "person_msg";
  const isGov = topB.kind === "proposal" || topB.kind === "join";
  const topOpts = topB.question?.optionItems.length ?? 0;
  overlayState.tab = "needs";
  if (isGov) {
    setOverlayMode("expanded");
    if (topB.proposal !== undefined) openProposalSheet(topB.proposal);
    else if (topB.join !== undefined) openJoinSheet(topB.join);
  } else if (topOpts > 0 && topB.question !== undefined) {
    setOverlayMode("expanded");
    openDecisionSheet({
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
    overlayState.replyKey = topB.key;
    setOverlayMode("expanded");
  } else {
    setOverlayMode("expanded");
  }
}

/** @param {"hidden" | "bead" | "pill" | "expanded"} nextMode */
function setOverlayMode(nextMode) {
  const prev = overlayState.mode;
  overlayState.mode = nextMode;
  clearTimeout(overlayState.retractTimer);
  clearTimeout(overlayState.hoverTimer);
  clearTimeout(overlayState.absorbTimer);
  overlayState.absorbing = false;
  document.getElementById("ov-vessel")?.classList.remove("is-bead-absorb");
  if (nextMode !== "pill") stopOverlayPillProgress();
  if (nextMode === "expanded") {
    clearOverlayMorphTimers();
    overlayState.tucked = false;
    overlayState.doneBanner = null;
    overlayState.pillSticky = false;
    overlayState.beadResting = false;
  }
  if (nextMode !== "expanded") {
    overlayState.replyKey = null;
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
      syncOverlaySheetBodyClass();
      hideOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
    }
  }
  renderOverlayShell(true);
  if (nextMode === "expanded" && prev !== "expanded") {
    replayOverlaySummon();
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

/** Injects a fresh live demo blocker (P1 Rhythm A or P0 Alert) and triggers the Frosted Alabaster liquid drop!
 * @param {"P0" | "P1" | "P2"} [prioOverride] */
function simulateOverlayBlocker(prioOverride) {
  const pool =
    prioOverride === "P0"
      ? DEMO_SIM_EVENTS.filter((e) => e.bad || e.kind === "permission")
      : prioOverride === "P1"
        ? DEMO_SIM_EVENTS.filter((e) => !e.bad)
        : DEMO_SIM_EVENTS;
  const src = pool.length > 0 ? pool : DEMO_SIM_EVENTS;
  const pick = src[(overlayState.simSeq - 1) % src.length] ?? DEMO_SIM_EVENTS[0];
  if (pick === undefined) return;
  const id = overlayState.simSeq++;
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
    cmd: `batolin attach ${pick.seat}`,
  };
  overlayState.simulated.unshift(b);
  overlayState.activePill = b;
  overlayState.seenKeys.add(b.key);
  overlayState.tucked = false;
  overlayState.doneBanner = null;
  overlayState.tab = "needs";
  overlayState.lastListSig = "";
  triggerOverlaySignal(isAlert ? "alert" : "question", {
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

/** Demonstrates a fresh task completion (`✓` emerald liquid morph -> 2s summary -> absorb). */
function simulateOverlayDone() {
  overlayState.tucked = false;
  overlayState.doneBanner = {
    seat: "qa",
    title: "回归验收套件 24/24 全绿，截图已归档",
  };
  triggerOverlaySignal("done", {
    autoExpandMs: 2000,
    stickyPill: false,
    autoFinishDone: true,
    notifyNative: true,
    priority: "P1",
    seat: "qa",
    summary: "@qa · 回归验收套件 24/24 全绿",
  });
}

/** Builds persistent overlay DOM skeleton once so morph transitions & focus never reset. */
function ensureOverlayDom() {
  if (overlayState.mounted) return;
  overlayState.mounted = true;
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
      if (overlayState.mode === "hidden") return;
      const { blockers, seats } = collectOverlayData();
      const wk = seats.filter(
        (s) => s.state === "working" || s.state === "blocked" || s.state === "failed",
      ).length;
      const hasAlert = blockers.some((b) => isOverlayAlertBlocker(b));
      syncOverlayNativeGeometry(blockers.length, wk, blockers[0]?.detail ?? "", hasAlert);
    });
    ro.observe(vessel);
    const sheetEl = document.getElementById("proposal-sheet");
    if (sheetEl !== null) ro.observe(sheetEl);
  }
  vessel.addEventListener("mouseenter", () => {
    overlayState.hovered = true;
    clearTimeout(overlayState.retractTimer);
    clearTimeout(overlayState.hoverTimer);
    if (overlayState.mode === "pill") stopOverlayPillProgress();
    vessel.style.setProperty("--ov-glint", "0.92");
    if (overlayState.mode === "bead" && !overlayState.absorbing) {
      overlayState.hoverTimer = window.setTimeout(() => {
        if (overlayState.hovered && overlayState.mode === "bead" && !overlayState.absorbing) {
          overlayState.mode = "pill";
          overlayState.beadResting = false;
          renderOverlayShell(true);
        }
      }, 180);
    }
  });
  vessel.addEventListener("mouseleave", () => {
    overlayState.hovered = false;
    clearTimeout(overlayState.hoverTimer);
    vessel.classList.remove("is-squishing");
    vessel.style.setProperty("--ov-glint", "0.48");
    if (
      overlayState.mode === "pill" &&
      !overlayState.pillSticky &&
      overlayState.doneBanner === null
    ) {
      overlayState.hoverTimer = window.setTimeout(() => {
        if (
          !overlayState.hovered &&
          overlayState.mode === "pill" &&
          !overlayState.pillSticky &&
          overlayState.doneBanner === null
        ) {
          const { blockers } = collectOverlayData();
          if (blockers.length > 0) {
            overlayState.mode = "bead";
            overlayState.beadResting = true;
            renderOverlayShell(true);
          } else {
            absorbOverlayToHidden();
          }
        }
      }, 260);
    } else if (overlayState.mode === "pill" && overlayState.doneBanner !== null) {
      armOverlayPillRetract(1200);
    }
  });
  vessel.addEventListener("contextmenu", (e) => {
    if (overlayState.mode !== "bead" && overlayState.mode !== "pill") return;
    e.preventDefault();
    overlayState.tucked = true;
    absorbOverlayToHidden();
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

  // Unified L0.5 Frosted Alabaster Bead <-> L1 Flow Bar (single conserved-dot SVG node!)
  const signalBar = document.createElement("div");
  signalBar.id = "ov-signal-bar";
  signalBar.className = "ov-signal-bar";
  signalBar.title = "悬停预览 · 左键直达决策 · 右键暂收至菜单栏";
  const morphBadge = document.createElement("div");
  morphBadge.className = "ov-morph-badge";
  morphBadge.append(createOverlayMorphSvg());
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
    if (overlayState.doneBanner !== null) {
      absorbOverlayToHidden();
      return;
    }
    const { blockers } = collectOverlayData();
    const topB =
      (overlayState.activePill !== null &&
      blockers.some((b) => b.key === overlayState.activePill?.key)
        ? overlayState.activePill
        : blockers[0]) ?? null;
    if (blockers.length === 1 && topB !== null) {
      openTopOverlayBlocker(topB);
    } else {
      overlayState.tab = blockers.length > 0 ? "needs" : "active";
      setOverlayMode("expanded");
    }
  });

  // L2 Expanded Card Body
  const cardBody = document.createElement("div");
  cardBody.id = "ov-card-body";
  cardBody.className = "ov-card-body";

  // Top Search / Direct Dispatch Row
  const searchRow = document.createElement("div");
  searchRow.className = "ov-search-row";
  const searchBeacon = document.createElement("span");
  searchBeacon.id = "ov-search-beacon";
  searchBeacon.className = "ov-beacon";
  const searchInput = document.createElement("input");
  searchInput.id = "ov-search";
  searchInput.type = "text";
  searchInput.className = "ov-search-input";
  searchInput.placeholder = "任务自动新建 Agent · @seat 指定…";
  searchInput.autocomplete = "off";
  const quickSendBtn = document.createElement("button");
  quickSendBtn.id = "ov-quick-send";
  quickSendBtn.type = "button";
  quickSendBtn.className = "btn-gold sm";
  quickSendBtn.hidden = true;
  const ovAddBtn = document.createElement("button");
  ovAddBtn.id = "ov-add-agent-btn";
  ovAddBtn.type = "button";
  ovAddBtn.className = "ov-add-btn";
  ovAddBtn.title = "新建 Agent";
  ovAddBtn.setAttribute("aria-label", "新建 Agent");
  ovAddBtn.append(iconEl(document, "plus", { size: 12 }));
  ovAddBtn.addEventListener("click", () =>
    openSpawnAgentSheet({ line: page.line ?? page.current ?? page.lineOrder[0] ?? "my-fleet" }),
  );
  const kbdChip = t("kbd", "⌥B / Esc", { className: "ov-kbd-chip" });
  kbdChip.id = "ov-kbd-chip";
  searchRow.append(searchBeacon, searchInput, quickSendBtn, ovAddBtn, kbdChip);

  const resolveOverlayQuickCommand = () => {
    const raw = searchInput.value.trim();
    if (raw === "") return null;
    const { seats } = collectOverlayData();
    const defaultLine = page.line ?? page.current ?? page.lineOrder[0] ?? "my-fleet";
    const lineSnap =
      defaultLine === page.line
        ? page.status.objects
        : (page.allLines.get(defaultLine)?.objects ?? new Map());
    const atMatch = /^@([A-Za-z0-9._-]+)\s+([\s\S]+)$/.exec(raw);
    if (atMatch !== null) {
      const seatName = (atMatch[1] ?? "").toLowerCase();
      const msgBody = (atMatch[2] ?? "").trim();
      if (!seatName || !msgBody) return null;
      const hit = seats.find((s) => s.seat === seatName);
      if (hit !== undefined) {
        return { line: hit.line, seat: seatName, body: msgBody, isNew: false, pool: null };
      }
      const pools = wildcardsForLine(defaultLine);
      const matched = findMatchingWildcard(pools, seatName);
      if (matched !== null && !matched.full) {
        return {
          line: defaultLine,
          seat: seatName,
          body: msgBody,
          isNew: true,
          pool: matched.pool,
        };
      }
      return { line: defaultLine, seat: seatName, body: msgBody, isNew: false, pool: null };
    }
    if (raw.startsWith("@") || raw.startsWith("/")) return null;
    const auto = previewAutoSpawn(defaultLine, lineSnap);
    if (auto !== null) {
      return {
        line: defaultLine,
        seat: auto.seatName,
        body: raw,
        isNew: true,
        pool: auto.pool,
      };
    }
    const lineRules =
      defaultLine === page.line ? page.rules : (page.allLines.get(defaultLine)?.rules ?? null);
    const hub = hubOfRules(lineRules);
    const seatNames = [...lineSnap.values()].filter(isSeat).map((o) => String(o["seat"]));
    const fallbackSeat = hub !== null && seatNames.includes(hub) ? hub : (seatNames[0] ?? null);
    if (fallbackSeat === null) return null;
    return {
      line: defaultLine,
      seat: fallbackSeat,
      body: raw,
      isNew: false,
      pool: null,
    };
  };

  const runQuickDispatch = async () => {
    if (page.sending.overlay) return;
    const cmd = resolveOverlayQuickCommand();
    if (cmd === null) return;
    page.sending.overlay = true;
    quickSendBtn.disabled = true;
    /** @type {Awaited<ReturnType<typeof ask>>} */
    let r;
    try {
      r = await ask(
        "msg.publish",
        { subject: `seat.${cmd.seat}`, body: cmd.body, mode: "turn" },
        cmd.line,
      );
    } finally {
      page.sending.overlay = false;
      quickSendBtn.disabled = false;
    }
    if (r.ok) {
      if (cmd.isNew && cmd.pool !== null) {
        recordSpawnedNameInLocalStatus(cmd.line, cmd.pool.prefix, cmd.seat);
      }
      morphButtonInPlace(
        quickSendBtn,
        [iconEl(document, "check", { size: 11 }), t("span", cmd.isNew ? "已新建" : "已派发")],
        {
          morphClass: "is-morphed-gold",
          revertMs: 750,
        },
      );
      searchInput.value = "";
      overlayState.query = "";
      showOverlayToast(
        cmd.isNew
          ? `已自动新建并派发至 ${cmd.line} / @${cmd.seat}`
          : `已派发至 ${cmd.line} / @${cmd.seat}`,
      );
      window.setTimeout(() => {
        if (searchInput.value.trim() === "") {
          quickSendBtn.hidden = true;
          kbdChip.hidden = false;
        }
        void refreshAllLinesSnapshot().then(() => renderOverlayShell(true));
      }, 780);
    } else {
      showOverlayToast(`派发失败: ${r.error.code}`);
    }
  };
  quickSendBtn.addEventListener("click", () => void runQuickDispatch());

  searchInput.addEventListener("input", () => {
    overlayState.query = searchInput.value;
    overlayState.kbIdx = 0;
    const cmd = resolveOverlayQuickCommand();
    if (cmd !== null) {
      quickSendBtn.hidden = false;
      quickSendBtn.replaceChildren(
        iconEl(document, cmd.isNew ? "plus" : "send", { size: 11 }),
        t("span", cmd.isNew ? `新建 @${cmd.seat}` : `派给 @${cmd.seat}`),
      );
      kbdChip.hidden = true;
    } else {
      quickSendBtn.hidden = true;
      kbdChip.hidden = false;
    }
    renderOverlayShell(true);
  });

  searchInput.addEventListener("keydown", (e) => {
    if (isImeComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (searchInput.value !== "") {
        searchInput.value = "";
        overlayState.query = "";
        quickSendBtn.hidden = true;
        kbdChip.hidden = false;
        renderOverlayShell(true);
      } else {
        collapseOverlaySmart(false);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      overlayState.kbIdx++;
      renderOverlayShell(true);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      overlayState.kbIdx = Math.max(0, overlayState.kbIdx - 1);
      renderOverlayShell(true);
    } else if (e.key === "Enter") {
      const cmd = resolveOverlayQuickCommand();
      if (!quickSendBtn.hidden && cmd !== null) {
        const isShortSeatFilter =
          !searchInput.value.trim().startsWith("@") &&
          !cmd.body.includes(" ") &&
          /^[a-z0-9_-]{1,14}$/i.test(cmd.body) &&
          document.querySelector("#ov-list .ov-row.is-kb-focus button") !== null;
        if (!isShortSeatFilter) {
          e.preventDefault();
          void runQuickDispatch();
          return;
        }
      }
      const focused =
        document.querySelector("#ov-list .ov-row.is-kb-focus [data-ov-primary='1']") ??
        document.querySelector("#ov-list .ov-row.is-kb-focus button");
      if (focused instanceof HTMLButtonElement) {
        e.preventDefault();
        focused.click();
      }
    }
  });

  // Segmented Tabs Bar + Live Connection Indicator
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
    b.append(iconEl(document, def.icon, { size: 11 }), t("span", "0", { className: "ov-tab-cnt" }));
    b.addEventListener("click", () => {
      const changed = overlayState.tab !== def.id;
      overlayState.tab = def.id;
      overlayState.kbIdx = 0;
      overlayState.replyKey = null;
      renderOverlayShell(true);
      if (changed) triggerOverlayJelly();
    });
    tabs.append(b);
  }
  const connPill = document.createElement("span");
  connPill.id = "ov-conn-pill";
  connPill.className = "ov-conn-pill";
  connPill.append(document.createElement("i"), t("span", "demo"));
  barRow.append(tabs, connPill);

  // Action List
  const list = document.createElement("div");
  list.id = "ov-list";
  list.className = "ov-list";

  // Footer
  const foot = document.createElement("div");
  foot.id = "ov-foot";
  foot.className = "ov-foot";
  const footLeft = document.createElement("div");
  footLeft.className = "ov-foot-left";
  const simBtn = document.createElement("button");
  simBtn.id = "ov-sim-btn";
  simBtn.type = "button";
  simBtn.className = "ov-foot-btn";
  simBtn.title = "模拟新卡点 (L0 → L1 顶部轻浮岛)";
  simBtn.setAttribute("aria-label", "模拟新卡点");
  simBtn.append(iconEl(document, "bell-plus", { size: 12 }));
  simBtn.addEventListener("click", () => simulateOverlayBlocker());
  const quietBtn = document.createElement("button");
  quietBtn.id = "ov-quiet-btn";
  quietBtn.type = "button";
  quietBtn.className = `ov-foot-btn${page.quietMode ? " is-quiet-on" : ""}`;
  quietBtn.title = "分级静默模式（压制 P1/P2 弹窗，保留 P0 紧急提醒）";
  quietBtn.setAttribute("aria-label", "分级静默模式");
  quietBtn.setAttribute("aria-pressed", String(page.quietMode));
  quietBtn.append(iconEl(document, "sleep", { size: 12 }));
  quietBtn.addEventListener("click", () => {
    setQuietMode(!page.quietMode);
    showOverlayToast(page.quietMode ? "分级静默已开（仅 P0 弹窗）" : "已恢复全部提醒");
  });
  const summaryTxt = t("span", "", { className: "hint mono" });
  summaryTxt.id = "ov-summary";
  footLeft.append(simBtn, quietBtn, summaryTxt);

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
      setOverlayMode("hidden");
    } else {
      window.name = "";
      delete document.documentElement.dataset["batolinSurface"];
      document.body.classList.remove("is-overlay-preview");
      location.reload();
    }
  });
  foot.append(footLeft, openFullBtn);

  cardBody.append(searchRow, barRow, list, foot);
  vessel.append(signalBar, cardBody);
  shell.append(vessel);

  // Browser-only preview controls mounted on body
  if (nativeOverlayBridge() === null) {
    document.getElementById("ov-preview-dock")?.remove();
    const dock = document.createElement("div");
    dock.id = "ov-preview-dock";
    dock.className = "ov-preview-dock";
    dock.append(t("span", "雾白瓷滴浮层"));
    const mk = (/** @type {string} */ label, /** @type {() => void} */ fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ov-foot-btn";
      b.textContent = label;
      b.addEventListener("click", fn);
      return b;
    };
    dock.append(
      mk("L0.5 雾白瓷滴", () => {
        const { blockers } = collectOverlayData();
        const isAlert = blockers.some((b) => isOverlayAlertBlocker(b));
        triggerOverlaySignal(isAlert ? "alert" : "question", { autoExpandMs: 0 });
      }),
      mk("P1 方案 A (?)", () => simulateOverlayBlocker("P1")),
      mk("P0 预警 (!)", () => simulateOverlayBlocker("P0")),
      mk("完成 (✓)", () => simulateOverlayDone()),
      mk("L2 展开 ⌥B", () => setOverlayMode("expanded")),
      mk("L0 隐形", () => absorbOverlayToHidden()),
    );
    document.body.append(dock);
  }

  // Expose host command receiver for native macOS shell (⌥B hotkey & Menu Bar actions)
  /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window))["__batolinOverlay"] = {
    /** @param {string} cmd */
    onCommand: (cmd) => {
      if (cmd === "toggle") {
        if (overlayState.mode === "expanded") collapseOverlaySmart(false);
        else setOverlayMode("expanded");
      } else if (cmd === "expand") {
        setOverlayMode("expanded");
      } else if (cmd === "collapse") {
        collapseOverlaySmart(false);
      } else if (cmd === "forceHide") {
        overlayState.tucked = true;
        setOverlayMode("hidden");
      } else if (cmd === "bead") {
        const { blockers } = collectOverlayData();
        const isAlert = blockers.some((b) => isOverlayAlertBlocker(b));
        triggerOverlaySignal(isAlert ? "alert" : "question", { autoExpandMs: 0 });
      } else if (cmd === "pill") {
        setOverlayMode("pill");
      } else if (cmd === "simulateBlocker") {
        simulateOverlayBlocker("P1");
      } else if (cmd === "simulateAlert") {
        simulateOverlayBlocker("P0");
      } else if (cmd === "simulateDone") {
        simulateOverlayDone();
      } else if (cmd === "replaySummon") {
        replayOverlaySummon();
      }
    },
  };

  el("proposal-backdrop").addEventListener("click", closeProposalSheet);
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!isOverlaySurface || overlayState.replyKey === null) return;
      const target = /** @type {Element | null} */ (e.target);
      if (
        target !== null &&
        target.closest(
          ".ov-inline-form, [data-ov-reply-btn], #proposal-sheet, #proposal-backdrop",
        ) === null
      ) {
        overlayState.replyKey = null;
        renderOverlayShell(true);
      }
    },
    true,
  );
  window.addEventListener("keydown", (e) => {
    if (!isOverlaySurface || isImeComposing(e)) return;
    if (e.altKey && e.code === "KeyB") {
      e.preventDefault();
      if (overlayState.mode === "expanded") collapseOverlaySmart(false);
      else setOverlayMode("expanded");
    } else if (e.key === "Escape") {
      if (
        page.activeSpawn !== null ||
        page.activeDecision !== null ||
        page.activeProposal !== null ||
        page.activeJoin !== null
      ) {
        e.preventDefault();
        closeProposalSheet();
        return;
      }
      if (overlayState.replyKey !== null) {
        e.preventDefault();
        overlayState.replyKey = null;
        renderOverlayShell(true);
        return;
      }
      if (overlayState.mode === "expanded") {
        const active = document.activeElement;
        if (active?.id !== "ov-search") {
          e.preventDefault();
          collapseOverlaySmart(false);
        }
      } else if (overlayState.mode === "pill") {
        e.preventDefault();
        overlayState.pillSticky = false;
        collapseOverlaySmart(false);
      }
    } else if (
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      !e.shiftKey &&
      e.key.toLowerCase() === "z" &&
      page.pendingUndo !== null &&
      !isEditableTarget(e.target)
    ) {
      e.preventDefault();
      cancelPendingUndo();
    } else if (page.activeDecision !== null && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      triggerActiveDecisionOption(page.decisionSelectedOpt);
    } else if (
      page.activeDecision !== null &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !isEditableTarget(e.target)
    ) {
      const optLen = page.activeDecision.question.optionItems.length;
      if (e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        if (idx < optLen) {
          e.preventDefault();
          triggerActiveDecisionOption(idx);
        }
      } else if (optLen > 0 && (e.key === "ArrowDown" || e.key === "j" || e.key === "J")) {
        e.preventDefault();
        page.decisionSelectedOpt = (page.decisionSelectedOpt + 1) % optLen;
        renderProposalSheet();
      } else if (optLen > 0 && (e.key === "ArrowUp" || e.key === "k" || e.key === "K")) {
        e.preventDefault();
        page.decisionSelectedOpt = (page.decisionSelectedOpt - 1 + optLen) % optLen;
        renderProposalSheet();
      } else if (e.key === "Enter" && optLen > 0) {
        e.preventDefault();
        triggerActiveDecisionOption(page.decisionSelectedOpt);
      }
    }
  });
}

/** @param {boolean} [force] */
function renderOverlayShell(force = false) {
  ensureOverlayDom();
  const ovSearch = /** @type {HTMLInputElement | null} */ (document.getElementById("ov-search"));
  if (ovSearch !== null) {
    const defLine = page.line ?? page.current ?? page.lineOrder[0] ?? "my-fleet";
    const defSnap =
      defLine === page.line
        ? page.status.objects
        : (page.allLines.get(defLine)?.objects ?? new Map());
    const hasAuto = previewAutoSpawn(defLine, defSnap) !== null;
    if (hasAuto) {
      ovSearch.placeholder = "任务自动新建 Agent · @seat 指定…";
    } else {
      const defRules =
        defLine === page.line ? page.rules : (page.allLines.get(defLine)?.rules ?? null);
      const defHub = hubOfRules(defRules);
      ovSearch.placeholder = defHub
        ? `向 @${defHub} 派发 · 或 @seat 指定…`
        : "@seat 指定派发或检索席位…";
    }
  }
  const { blockers, seats, lineCount } = collectOverlayData();
  const workingSeats = seats.filter(
    (s) => s.state === "working" || s.state === "blocked" || s.state === "failed",
  );
  const hasAlert = blockers.some((b) => isOverlayAlertBlocker(b));

  // Track fresh `status === "done"` thread completions across all lines for emerald ✓ liquid drop
  const allSnaps = collectAllLineSnapshots();
  /** @type {{ id: string, seat: string, title: string }[]} */
  const currentDone = [];
  for (const s of allSnaps) {
    for (const th of s.threads.values()) {
      if (th.status === "done") {
        currentDone.push({
          id: `${s.line}|${th.id}`,
          seat: th.assignees[0] ?? th.opener ?? "agent",
          title: th.title || "阶段任务已结案",
        });
      }
    }
  }
  const hasLiveState = seats.length > 0 || blockers.length > 0 || currentDone.length > 0;
  if (!overlayState.doneSeeded && hasLiveState) {
    overlayState.doneSeeded = true;
    for (const d of currentDone) overlayState.seenDoneThreads.add(d.id);
  } else if (overlayState.doneSeeded) {
    const newlyDone = currentDone.filter((d) => !overlayState.seenDoneThreads.has(d.id));
    for (const d of currentDone) overlayState.seenDoneThreads.add(d.id);
    if (
      newlyDone.length > 0 &&
      overlayState.mode !== "expanded" &&
      !page.quietMode &&
      !hasAlert &&
      !overlayState.pillSticky
    ) {
      const doneHit = newlyDone[0];
      if (doneHit !== undefined) {
        overlayState.doneBanner = { seat: doneHit.seat, title: doneHit.title };
        triggerOverlaySignal("done", {
          autoExpandMs: 2000,
          stickyPill: false,
          autoFinishDone: true,
          notifyNative: true,
          skipRender: true,
          priority: "P1",
          seat: doneHit.seat,
          summary: `@${doneHit.seat} · ${doneHit.title}`,
        });
      }
    }
  }

  // First-load dedupe seed: quietly drop Frosted Alabaster bead if existing blockers wait (zero wide-bar spam!)
  if (!overlayState.bootNudged && hasLiveState) {
    overlayState.bootNudged = true;
    for (const b of blockers) overlayState.seenKeys.add(b.key);
    overlayState.activePill = blockers[0] ?? null;
    if (blockers.length > 0 && overlayState.mode === "hidden") {
      const firstB = blockers[0];
      if (firstB !== undefined) {
        const isFirstAlert = isOverlayAlertBlocker(firstB);
        if (!page.quietMode || isFirstAlert) {
          triggerOverlaySignal(isFirstAlert ? "alert" : "question", {
            autoExpandMs: 0,
            stickyPill: false,
            notifyNative: true,
            skipRender: true,
            priority: firstB.priority,
            key: firstB.key,
            seat: firstB.seat,
            line: firstB.line,
            summary: `[${firstB.priority}] @${firstB.seat} · ${firstB.detail}`,
          });
        }
      }
    }
  } else if (overlayState.bootNudged) {
    for (const b of blockers) {
      if (!overlayState.seenKeys.has(b.key)) {
        overlayState.seenKeys.add(b.key);
        overlayState.activePill = b;
        overlayState.tucked = false;
        overlayState.doneBanner = null;
        if (
          overlayState.mode !== "expanded" &&
          shouldNudgeInQuietMode(b.priority, page.quietMode)
        ) {
          const isAlert = isOverlayAlertBlocker(b);
          triggerOverlaySignal(isAlert ? "alert" : "question", {
            autoExpandMs: isAlert ? 0 : b.priority === "P2" ? 0 : 3500,
            stickyPill: isAlert,
            notifyNative: true,
            skipRender: true,
            priority: b.priority,
            key: b.key,
            seat: b.seat,
            line: b.line,
            summary: `[${b.priority}] @${b.seat} · ${b.detail}`,
          });
        }
      }
    }
  }

  // Auto-absorb ceramic bead cleanly upward once all blockers clear (working state stays Menu Bar only!)
  if (
    blockers.length === 0 &&
    overlayState.doneBanner === null &&
    !overlayState.absorbing &&
    (overlayState.mode === "bead" || overlayState.mode === "pill")
  ) {
    absorbOverlayToHidden();
  }

  const topB =
    (overlayState.activePill !== null &&
    blockers.some((b) => b.key === overlayState.activePill?.key)
      ? overlayState.activePill
      : blockers[0]) ?? null;

  // Keep glyph & tone synchronized if remaining blocker priority changes while idle in bead/pill
  const activeTone =
    overlayState.doneBanner !== null
      ? "done"
      : topB === null
        ? "idle"
        : isOverlayAlertBlocker(topB)
          ? "alert"
          : "question";
  if (
    (overlayState.mode === "bead" || overlayState.mode === "pill") &&
    overlayState.morphTimers.length === 0 &&
    overlayState.beadGlyph !== activeTone
  ) {
    playOverlayBeadMorph(activeTone, true);
  }

  const vessel = el("ov-vessel");
  const signalBar = el("ov-signal-bar");
  const cardBody = el("ov-card-body");
  const keepSummoning = vessel.classList.contains("is-summoning");
  const keepJelly = vessel.classList.contains("is-jelly");
  const keepDrop = vessel.classList.contains("is-bead-drop");
  const keepAbsorb = vessel.classList.contains("is-bead-absorb");
  const multiBead =
    overlayState.mode === "bead" && blockers.length > 1 && overlayState.doneBanner === null;
  vessel.className = [
    "ov-vessel",
    `is-${overlayState.mode}`,
    overlayState.mode === "bead" || overlayState.mode === "pill" ? `tone-${activeTone}` : "",
    multiBead ? "has-multi" : "",
    overlayState.mode === "bead" && overlayState.beadResting && !keepDrop ? "is-resting" : "",
    (overlayState.mode === "bead" || overlayState.mode === "pill") &&
    activeTone === "alert" &&
    !keepDrop &&
    !keepAbsorb
      ? "is-p0-pulse"
      : "",
    keepSummoning ? "is-summoning" : "",
    keepJelly ? "is-jelly" : "",
    keepDrop ? "is-bead-drop" : "",
    keepAbsorb ? "is-bead-absorb" : "",
  ]
    .filter(Boolean)
    .join(" ");
  signalBar.hidden = overlayState.mode !== "bead" && overlayState.mode !== "pill";
  cardBody.hidden = overlayState.mode !== "expanded";

  // 1. Render Unified L0.5 Frosted Alabaster Bead + L1 Flow Summary Content
  const beadCountEl = el("ov-bead-count");
  beadCountEl.hidden = !(blockers.length > 1 && overlayState.doneBanner === null);
  beadCountEl.textContent = blockers.length > 1 ? String(blockers.length) : "";

  if (overlayState.mode === "bead" || overlayState.mode === "pill") {
    const done = overlayState.doneBanner;
    const pillSig =
      done !== null
        ? `done|${done.seat}|${done.title}`
        : topB !== null
          ? `b|${topB.key}|${topB.priority}|${topB.detail}|${blockers.length}`
          : `ok|${lineCount}|${workingSeats.length}`;
    if (force || pillSig !== overlayState.lastPillSig) {
      overlayState.lastPillSig = pillSig;
      const pillContent = el("ov-pill-content");
      pillContent.replaceChildren();
      if (done !== null) {
        const viewBtn = document.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "ov-pill-act is-ok";
        viewBtn.textContent = "查看";
        viewBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          overlayState.doneBanner = null;
          overlayState.tab = "all";
          setOverlayMode("expanded");
        });
        const laterBtn = document.createElement("button");
        laterBtn.type = "button";
        laterBtn.className = "ov-pill-later";
        laterBtn.textContent = "×";
        laterBtn.title = "收起";
        laterBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          absorbOverlayToHidden();
        });
        pillContent.append(
          t("span", "完成", { className: "ov-pill-prio is-ok" }),
          t("span", `@${done.seat}`, { className: "ov-pill-seat" }),
          t("span", done.title, { className: "ov-pill-msg" }),
          viewBtn,
          laterBtn,
        );
      } else if (topB !== null) {
        const isAlertTop = isOverlayAlertBlocker(topB);
        const isQ = topB.kind === "question" || topB.kind === "person_msg";
        const isGovTop = topB.kind === "proposal" || topB.kind === "join";
        const topOpts = topB.question?.optionItems.length ?? 0;
        const prioCls = isAlertTop ? "is-p0" : topB.priority === "P2" ? "is-p2" : "is-p1";
        const act = document.createElement("button");
        act.type = "button";
        act.className = `ov-pill-act ${isAlertTop ? "is-red" : "is-gold"}`;
        act.textContent = isGovTop
          ? topB.kind === "proposal"
            ? "核对"
            : "认领"
          : topOpts > 0
            ? `决策 (${topOpts})`
            : isQ
              ? "回复"
              : "处理";
        act.addEventListener("click", (e) => {
          e.stopPropagation();
          if (isGovTop || (topOpts > 0 && topB.question !== undefined) || isQ) {
            openTopOverlayBlocker(topB);
          } else {
            postNativeOverlay({
              type: "enterSeat",
              seat: topB.seat,
              line: topB.line,
              command: topB.cmd,
            });
            copyText(topB.cmd, act);
            showOverlayToast(`已呼起 @${topB.seat} 终端接入命令`);
          }
        });
        const laterBtn = document.createElement("button");
        laterBtn.type = "button";
        laterBtn.className = "ov-pill-later";
        laterBtn.textContent = "×";
        laterBtn.title = "收束回雾白瓷滴（右键可暂收至菜单栏）";
        laterBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          overlayState.pillSticky = false;
          stopOverlayPillProgress();
          clearTimeout(overlayState.retractTimer);
          overlayState.mode = "bead";
          overlayState.beadResting = true;
          renderOverlayShell(true);
        });
        pillContent.append(
          t("span", topB.priority, { className: `ov-pill-prio ${prioCls}` }),
          t("span", `@${topB.seat}`, { className: "ov-pill-seat" }),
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

  // 2. Render L2 Expanded Command & Triage Floating Card
  if (overlayState.mode === "expanded") {
    const sBeacon = el("ov-search-beacon");
    sBeacon.className = `ov-beacon${blockers.length === 0 ? " is-ok" : ""}`;
    const connLbl = el("ov-conn-pill").lastElementChild;
    if (connLbl !== null) connLbl.textContent = page.demo ? "demo" : "online";
    el("ov-summary").replaceChildren(
      iconEl(document, "orbit", { size: 11 }),
      t("span", ` ${lineCount} · `),
      iconEl(document, "bolt", { size: 11 }),
      t("span", ` ${workingSeats.length}`),
    );

    /** @type {Record<"needs" | "active" | "all", number>} */
    const counts = { needs: blockers.length, active: workingSeats.length, all: seats.length };
    for (const tid of /** @type {const} */ (["needs", "active", "all"])) {
      const tb = el(`ov-tab-${tid}`);
      const on = overlayState.tab === tid;
      tb.classList.toggle("is-on", on);
      tb.classList.toggle("is-gold-tab", on && tid === "needs" && blockers.length > 0);
      const cntNode = tb.querySelector(".ov-tab-cnt");
      if (cntNode !== null) cntNode.textContent = String(counts[tid]);
    }
    requestAnimationFrame(() => {
      updateSegmentedSlider(
        "ov-tab-slider",
        `#ov-tab-${overlayState.tab}`,
        overlayState.tab === "needs" && blockers.length > 0 ? "is-gold" : "",
      );
    });

    const listEl = el("ov-list");
    const activeInList = document.activeElement !== null && listEl.contains(document.activeElement);
    const q = overlayState.query.trim().toLowerCase();
    const listSig = JSON.stringify({
      tab: overlayState.tab,
      q,
      replyKey: overlayState.replyKey,
      kbIdx: overlayState.kbIdx,
      bKeys: blockers.map((b) => b.key),
      sKeys: seats.slice(0, 12).map((s) => `${s.key}:${s.state}`),
    });

    if (force || (!activeInList && listSig !== overlayState.lastListSig)) {
      overlayState.lastListSig = listSig;
      listEl.replaceChildren();

      if (overlayState.tab === "needs") {
        const filtered = blockers.filter(
          (b) =>
            !q ||
            b.seat.toLowerCase().includes(q) ||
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
          overlayState.kbIdx = Math.min(overlayState.kbIdx, shown.length - 1);
          shown.forEach((b, idx) => {
            const row = document.createElement("div");
            row.className = `ov-row is-blocker is-clickable${b.bad ? " is-bad" : ""}${idx === overlayState.kbIdx ? " is-kb-focus" : ""}`;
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
            const bArts = !isGov ? extractSeatArtifacts(bSeatObj) : null;
            if (bArts?.galleryUrl) {
              const aBtn = document.createElement("button");
              aBtn.type = "button";
              aBtn.className = "ov-art-btn";
              aBtn.title = `查看 @${b.seat} 产物 (${bArts.total}) → L3 验收台`;
              aBtn.append(
                iconEl(document, bArts.videos > 0 ? "film" : "image", { size: 11 }),
                t("span", String(bArts.total)),
              );
              const u = bArts.galleryUrl;
              aBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                openArtifactPreview(u);
              });
              acts.append(aBtn);
            }
            /** @type {() => void} */
            let runPrimary = () => {};
            if (isGov) {
              runPrimary = () => {
                if (b.proposal !== undefined) openProposalSheet(b.proposal);
                else if (b.join !== undefined) openJoinSheet(b.join);
              };
              const gBtn = document.createElement("button");
              gBtn.type = "button";
              gBtn.className = "btn-gold sm";
              gBtn.dataset["ovPrimary"] = "1";
              gBtn.title = b.kind === "proposal" ? "核对并确认治理提案" : "认领新设备加入";
              gBtn.setAttribute("aria-label", b.kind === "proposal" ? "核对" : "认领");
              gBtn.append(iconEl(document, b.kind === "proposal" ? "key" : "shield", { size: 12 }));
              gBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                runPrimary();
              });
              acts.append(gBtn);
            } else if (optCount > 0 && b.question !== undefined) {
              const decQ = b.question;
              runPrimary = () =>
                openDecisionSheet({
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
              dBtn.title = `展开 ${optCount} 方案决策卡`;
              dBtn.setAttribute("aria-label", "多选决策");
              dBtn.append(iconEl(document, "layers", { size: 12 }), t("span", String(optCount)));
              dBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                runPrimary();
              });
              acts.append(dBtn);
            } else if (isQ) {
              runPrimary = () => {
                overlayState.replyKey = overlayState.replyKey === b.key ? null : b.key;
                renderOverlayShell(true);
                triggerOverlayJelly();
              };
              const rBtn = document.createElement("button");
              rBtn.type = "button";
              rBtn.className = "btn-gold sm";
              rBtn.dataset["ovPrimary"] = "1";
              rBtn.dataset["ovReplyBtn"] = "1";
              rBtn.title = overlayState.replyKey === b.key ? "收起回复框" : `直接回复 @${b.seat}`;
              rBtn.setAttribute("aria-label", "回复");
              rBtn.append(
                iconEl(document, overlayState.replyKey === b.key ? "close" : "reply", { size: 12 }),
              );
              rBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                runPrimary();
              });
              acts.append(rBtn);
            } else {
              const eBtn = document.createElement("button");
              eBtn.type = "button";
              eBtn.className = "btn-gold sm";
              eBtn.dataset["ovPrimary"] = "1";
              eBtn.title =
                b.canAttach === false ? "dsh 席位（只读 0036 会话）" : `进入 @${b.seat} 终端`;
              eBtn.setAttribute("aria-label", b.canAttach === false ? "看会话" : "进入");
              eBtn.append(
                iconEl(document, b.canAttach === false ? "transcript" : "terminal", { size: 12 }),
              );
              runPrimary = () => {
                if (b.canAttach === false) {
                  showOverlayToast(
                    `${b.seat} 为 dsh 席位（no_attach），请打开完整画布查看 0036 会话记录`,
                  );
                  return;
                }
                postNativeOverlay({
                  type: "enterSeat",
                  seat: b.seat,
                  line: b.line,
                  command: b.cmd,
                });
                copyText(b.cmd, eBtn);
                showOverlayToast(`已接入 @${b.seat}（${b.line}）`);
                if (b.simulated) {
                  overlayState.resolvedKeys.add(b.key);
                  window.setTimeout(() => renderOverlayShell(true), 650);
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

            mainRow.append(
              dot,
              t("span", b.priority, { className: `prio-tag is-${b.priority.toLowerCase()}` }),
              t("span", `@${b.seat}`, { className: "ov-row-seat" }),
              t("span", b.line, { className: "ov-row-line" }),
              t("span", b.detail, { className: "ov-row-text" }),
              acts,
            );
            row.append(mainRow);

            if (isQ && overlayState.replyKey === b.key) {
              const form = document.createElement("form");
              form.className = "ov-inline-form";
              const inp = document.createElement("input");
              inp.type = "text";
              inp.className = "ov-inline-input";
              inp.placeholder = `直接回复 @${b.seat} 并解除阻塞…`;
              inp.autocomplete = "off";
              inp.addEventListener("keydown", (ev) => {
                if (isImeComposing(ev)) return;
                if (ev.key === "Escape") {
                  ev.preventDefault();
                  ev.stopPropagation();
                  overlayState.replyKey = null;
                  renderOverlayShell(true);
                }
              });
              const sendBtn = document.createElement("button");
              sendBtn.type = "submit";
              sendBtn.className = "btn-gold sm";
              sendBtn.append(iconEl(document, "send", { size: 11 }), t("span", "发送 ↵"));
              let inlineSending = false;
              form.addEventListener("submit", async (e) => {
                e.preventDefault();
                if (inlineSending) return;
                const val = inp.value.trim();
                if (!val) {
                  triggerShake(form);
                  inp.focus();
                  return;
                }
                inlineSending = true;
                sendBtn.disabled = true;
                try {
                  if (!b.simulated) {
                    const r = await ask(
                      "msg.publish",
                      {
                        subject: `seat.${b.seat}`,
                        body: val,
                        mode: "turn",
                        ...(b.threadId !== undefined ? { refs: [b.threadId] } : {}),
                      },
                      b.line,
                    );
                    if (!r.ok) {
                      showOverlayToast(`发送失败: ${r.error.code}`);
                      return;
                    }
                  }
                  morphButtonInPlace(
                    sendBtn,
                    [iconEl(document, "check", { size: 11 }), t("span", "已回复")],
                    { morphClass: "is-morphed-gold" },
                  );
                  overlayState.resolvedKeys.add(b.key);
                  overlayState.replyKey = null;
                  showOverlayToast(`已回复 @${b.seat}，待决已解除`);
                  window.setTimeout(() => renderOverlayShell(true), 420);
                } finally {
                  inlineSending = false;
                  sendBtn.disabled = false;
                }
              });
              form.append(inp, sendBtn);
              row.append(form);
              requestAnimationFrame(() => inp.focus());
            }
            listEl.append(row);
          });
        }
      } else {
        const pool = overlayState.tab === "active" ? workingSeats : seats;
        const filtered = pool.filter(
          (s) =>
            !q ||
            s.seat.toLowerCase().includes(q) ||
            s.line.toLowerCase().includes(q) ||
            s.device.toLowerCase().includes(q),
        );
        if (filtered.length === 0) {
          listEl.append(t("div", "没有匹配的席位", { className: "ov-empty" }));
        } else {
          const shown = filtered.slice(0, 6);
          overlayState.kbIdx = Math.min(overlayState.kbIdx, shown.length - 1);
          shown.forEach((s, idx) => {
            const row = document.createElement("div");
            row.className = `ov-row is-clickable${idx === overlayState.kbIdx ? " is-kb-focus" : ""}`;
            const mainRow = document.createElement("div");
            mainRow.className = "ov-row-main";
            const dot = document.createElement("span");
            dot.className = `ov-row-dot is-${s.state}`;
            const acts = document.createElement("div");
            acts.className = "ov-row-acts";

            const focusSeatDispatch = () => {
              const inp = /** @type {HTMLInputElement | null} */ (
                document.getElementById("ov-search")
              );
              if (inp !== null) {
                inp.value = `@${s.seat} `;
                inp.focus();
                inp.dispatchEvent(new Event("input"));
              }
            };
            const dispBtn = document.createElement("button");
            dispBtn.type = "button";
            dispBtn.className = "ov-foot-btn";
            dispBtn.dataset["ovPrimary"] = "1";
            dispBtn.title = `向 @${s.seat} 直接派发`;
            dispBtn.setAttribute("aria-label", "直派");
            dispBtn.append(iconEl(document, "send", { size: 11 }));
            dispBtn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              focusSeatDispatch();
            });
            row.addEventListener("click", (ev) => {
              const target = /** @type {Element | null} */ (ev.target);
              if (target !== null && target.closest("button, input, form, a") !== null) return;
              focusSeatDispatch();
            });

            const enterBtn = document.createElement("button");
            enterBtn.type = "button";
            enterBtn.className = "ov-foot-btn is-primary";
            enterBtn.title = `进入 @${s.seat} 终端`;
            enterBtn.setAttribute("aria-label", "进入");
            enterBtn.append(iconEl(document, "terminal", { size: 11 }));
            enterBtn.addEventListener("click", () => {
              postNativeOverlay({
                type: "enterSeat",
                seat: s.seat,
                line: s.line,
                command: s.cmd,
              });
              copyText(s.cmd, enterBtn);
              showOverlayToast(`已接入 @${s.seat}`);
            });
            const sObj =
              s.line === page.line
                ? page.status.objects.get(s.seat)
                : page.allLines.get(s.line)?.objects.get(s.seat);
            const sArts = extractSeatArtifacts(sObj);
            if (sArts?.galleryUrl) {
              const aBtn = document.createElement("button");
              aBtn.type = "button";
              aBtn.className = "ov-art-btn";
              aBtn.title = `查看 @${s.seat} 产物 (${sArts.total}) → L3 验收台`;
              aBtn.append(
                iconEl(document, sArts.videos > 0 ? "film" : sArts.htmls > 0 ? "globe" : "image", {
                  size: 11,
                }),
                t("span", String(sArts.total)),
              );
              const u = sArts.galleryUrl;
              aBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                openArtifactPreview(u);
              });
              acts.append(aBtn);
            }
            acts.append(dispBtn, enterBtn);

            const isPrim = page.primarySeats.get(s.line)?.has(s.seat) === true;
            const sHealth = s.ctx !== null ? contextHealth(s.ctx) : null;
            mainRow.append(
              dot,
              iconEl(document, s.isHub ? "hub" : hostIconName(s.host), { size: 12 }),
              ...(isPrim
                ? [iconEl(document, "star-solid", { size: 10, className: "t-primary-star" })]
                : []),
              t("span", `@${s.seat}`, { className: "ov-row-seat" }),
              t("span", s.line, { className: "ov-row-line" }),
              t("span", s.device, { className: "ov-row-text" }),
              ...(sHealth !== null
                ? [
                    t("span", `${sHealth.pct}%`, {
                      className: `ov-ctx-pill is-${sHealth.tier}`,
                    }),
                  ]
                : []),
              acts,
            );
            row.append(mainRow);
            listEl.append(row);
          });
        }
      }
    }
  }

  requestAnimationFrame(() =>
    syncOverlayNativeGeometry(
      blockers.length,
      workingSeats.length,
      topB !== null ? `@${topB.seat}: ${topB.detail}` : "",
      hasAlert,
    ),
  );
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
