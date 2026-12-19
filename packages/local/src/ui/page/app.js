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
  hostCapabilities,
  isSeat,
  normalizeTranscript,
  seatQuestion,
  stateClass,
} from "./graph.js";
import { hostIconName, iconEl } from "./icons.js";
import {
  accountGroups,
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
  conditionalTasks,
  dispatchGuard,
  normalizeDecisionInbox,
  parseLinks,
  sharedResourceGraph,
  subtreeImpact,
  taskTreeSummary,
  threadOrder,
} from "./threads.js";

const MAX_LOG_ROWS = 500;
const MAX_INLINE_BYTES = 3072;
const PREF_DEFAULT_VIEW = "batolin.ui.defaultView";
const PREF_CLOSED_PREFIX = "batolin.ui.closed.";
const PREF_ARCHIVED_PREFIX = "batolin.ui.archived.";

/** @param {string} id */
function el(id) {
  return /** @type {HTMLElement} */ (document.getElementById(id));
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
 * @typedef {{ kind: "seat" | "ref" | "cmd", id: string, label: string, sub: string }} PopoverItem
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
  /** Active confirmation sheet target. @type {import("./threads.js").DecisionProposal | null} */
  activeProposal: null,
  /** Active device join target. @type {import("./threads.js").DecisionJoin | null} */
  activeJoin: null,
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
  /** @type {{ id: string, line: string, target: string, mode: string, cc: string, waitCount: number } | null} */
  receipt: null,

  // Minimal Entry Command Desk state (serene default first-open surface)
  entryMode: true,
  entryTarget: "",
  entryDeliverMode: /** @type {"turn" | "now"} */ ("turn"),
  /** @type {AttachmentItem[]} */
  entryAttachments: [],
  /** @type {Set<string>} */
  entryDismissedLinks: new Set(),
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
let paletteHideTimer = 0;
let drawerHideTimer = 0;
/** Remembers which trigger button opened `#cmd-palette` for shared-element return morph. @type {Element | null} */
let lastPaletteTrigger = null;

/** Smoothly opens an animated overlay surface + optional backdrop. @param {HTMLElement} surface @param {HTMLElement | null} [backdrop] @param {"palette" | "drawer"} [kind] */
function showOverlaySurface(surface, backdrop = null, kind = "palette") {
  if (kind === "palette" && paletteHideTimer !== 0) {
    clearTimeout(paletteHideTimer);
    paletteHideTimer = 0;
  }
  if (kind === "drawer" && drawerHideTimer !== 0) {
    clearTimeout(drawerHideTimer);
    drawerHideTimer = 0;
  }
  const wasHidden = surface.hidden;
  if (backdrop !== null) backdrop.hidden = false;
  surface.hidden = false;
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

/** Smoothly closes an animated overlay surface before hiding it. @param {HTMLElement} surface @param {HTMLElement | null} [backdrop] @param {"palette" | "drawer"} [kind] */
function hideOverlaySurface(surface, backdrop = null, kind = "palette") {
  if (surface.hidden) return;
  surface.classList.remove("is-open");
  backdrop?.classList.remove("is-open");
  const delay = prefersReducedMotion() ? 0 : 210;
  const tid = window.setTimeout(() => {
    if (!surface.classList.contains("is-open")) {
      surface.hidden = true;
      if (backdrop !== null) backdrop.hidden = true;
    }
    if (kind === "palette") paletteHideTimer = 0;
    else drawerHideTimer = 0;
  }, delay);
  if (kind === "palette") {
    if (paletteHideTimer !== 0) clearTimeout(paletteHideTimer);
    paletteHideTimer = tid;
  } else {
    if (drawerHideTimer !== 0) clearTimeout(drawerHideTimer);
    drawerHideTimer = tid;
  }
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

/** Gets (or creates) the dragged-node offset map for the current line. */
function currentNodeOffsets() {
  const key = page.line ?? "default";
  let m = page.nodeOffsetsByLine.get(key);
  if (m === undefined) {
    m = new Map();
    page.nodeOffsetsByLine.set(key, m);
  }
  return m;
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
  page.line = line;
  const select = /** @type {HTMLSelectElement} */ (el("line-select"));
  if ([...select.options].some((o) => o.value === line)) select.value = line;
  if (!page.paletteOpen) {
    page.palLine = line;
    syncPaletteLineSelect();
  }
  page.status = statusView();
  page.rules = null;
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
  page.nowDeliverMode = "turn";
  page.waitPickerOpen = false;
  page.waitForIds = new Set();
  page.attachments = [];
  page.attachedRefs = [];
  page.dismissedLinks = new Set();
  page.highlightedThread = opts.highlightThread ?? null;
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
  lastCollabTargetKey = "";
  el("triage-dock").removeAttribute("data-sig");
  el("tl-cascade-bar").hidden = true;
  el("canvas-tooltip").hidden = true;
  el("message").replaceChildren();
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

/** @param {Record<string, unknown>} record */
function ingestWatchRecord(record) {
  const type = typeof record["type"] === "string" ? record["type"] : "";
  const mid = typeof record["message_id"] === "string" ? record["message_id"] : null;
  if (mid !== null) {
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
      page.deliveries.set(mid, type);
      const existing = page.messages.get(mid);
      if (existing !== undefined) {
        /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (existing))["stage"] = type;
        existing.delivery = type;
      }
    }
    void fetchMessage(mid, type === "handed" || type === "cancelled" || type === "conditional");
  }
  const from = /** @type {{ name?: unknown } | undefined} */ (record["from"]);
  const fromName = typeof from?.name === "string" ? from.name : null;
  const toSeat = typeof record["seat"] === "string" ? record["seat"] : null;
  if (fromName !== null && toSeat !== null) page.seenPairs.add(`${fromName}->${toSeat}`);
}

/** @param {string} id @param {boolean} [refresh] */
async function fetchMessage(id, refresh = false) {
  if ((!refresh && page.messages.has(id)) || page.fetching.has(id) || page.line === null) return;
  const line = page.line;
  page.fetching.add(id);
  const r = await ask("msg.get", { message_id: id }, line);
  page.fetching.delete(id);
  if (!r.ok || page.line !== line) return;
  const m = /** @type {Record<string, unknown>} */ (r.result);
  const stg = page.deliveries.get(id) ?? (typeof m["stage"] === "string" ? m["stage"] : undefined);
  page.messages.set(
    id,
    /** @type {import("./threads.js").Envelope} */ ({
      ...m,
      ...(stg !== undefined ? { delivery: stg, stage: stg } : {}),
    }),
  );
  draw();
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
  draw();
  ws.send(
    JSON.stringify({ follow: "status.follow", id: page.statusId, line: page.line, params: {} }),
  );
  ws.send(JSON.stringify({ follow: "log.follow", id: page.watchId, line: page.line, params: {} }));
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
  document.body.classList.remove("is-entry-mode");
  morphButtonInPlace(el("desk-toggle-btn"), [
    iconEl(document, "canvas", { size: 13 }),
    t("span", "指令台", { id: "desk-toggle-label" }),
  ]);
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
  morphButtonInPlace(el("overview-toggle-btn"), [
    iconEl(document, on ? "zoom-in" : "overview", { size: 13 }),
    t("span", on ? "回到单线" : "全线", { id: "overview-toggle-label" }),
  ]);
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
  page.threads = buildThreads(page.messages.values(), page.status.objects, {
    closedIds: page.closedThreads,
  });

  if (!page.picked) {
    const all = [...page.threads.values()];
    const pick =
      all.find((x) => x.status === "needs_you") ??
      all
        .filter((x) => x.status === "active")
        .sort((a, b) => b.updated.localeCompare(a.updated))[0] ??
      all.filter((x) => x.status === "quiet").sort((a, b) => b.updated.localeCompare(a.updated))[0];
    page.thread = pick?.id ?? null;
  }

  const now = Date.now();
  if (isOverlaySurface) {
    renderOverlayShell();
    return;
  }
  const otherBlockers = collectOtherLineBlockers();

  // Keep Global ⌘K Palette target valid for its selected line
  const palCtx = paletteLineCtx();
  const palSeats = [...palCtx.objects.values()]
    .filter((o) => isSeat(o))
    .map((o) => String(o["seat"]))
    .sort((a, b) => a.localeCompare(b));
  if (page.nowTarget === "" || !palSeats.includes(page.nowTarget)) {
    page.nowTarget =
      palCtx.hub !== null && palSeats.includes(palCtx.hub) ? palCtx.hub : (palSeats[0] ?? "");
    page.snapshots.now =
      page.nowTarget !== "" ? seatSnapshot(page.nowTarget, palCtx.objects) : null;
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
  const triage = renderTriageDock({
    doc: document,
    dockEl: el("triage-dock"),
    needsPill: /** @type {HTMLButtonElement} */ (el("needs-pill")),
    objects: page.status.objects,
    threads: page.threads,
    localDevice: page.localDevice,
    archivedAlerts: page.archivedAlerts,
    otherLineBlockers: otherBlockers,
    inbox: visibleDecisionInbox(),
    triageOpen:
      page.triageOpen && !page.constellationMode && !page.entryMode && page.canvasLens === "flow",
    suppressDock: page.constellationMode || page.entryMode || page.canvasLens === "perm",
    activeIndex: page.decisionIndex,
    now,
    onToggleOpen: () => {
      const pillEl = el("triage-dock").querySelector(".triage-pill");
      const opening = !page.triageOpen;
      page.triageOpen = opening;
      el("triage-dock").removeAttribute("data-sig");
      draw();
      if (opening && pillEl !== null) {
        const stack = /** @type {HTMLElement | null} */ (
          el("triage-dock").querySelector(".triage-stack")
        );
        if (stack !== null) morphSurfaceWithTrigger(pillEl, stack, false);
      }
    },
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
  });
  document.title = triage.totalAllLines > 0 ? `(${triage.totalAllLines}) batolin` : "batolin";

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
        highlightedThread: page.highlightedThread,
        highlightAccount: page.hoverAccount ?? page.lockedAccount,
        expandedPools: page.expandedPools,
        collabVisibility: page.collabVisibility,
        nodeOffsets: offsets,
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
        onToggleCollabVis: (user) => {
          const host = el("territory-graph");
          const before = captureSvgRects(host);
          const cur = page.collabVisibility.get(user) ?? "blackbox";
          page.collabVisibility.set(user, cur === "blackbox" ? "transparent" : "blackbox");
          renderAll();
          playSvgFlip(host, before);
        },
        onHoverAccount: (acctId) => {
          if (page.hoverAccount === acctId) return;
          page.hoverAccount = acctId;
          draw();
        },
        onClickAccount: (acctId) => {
          page.lockedAccount = page.lockedAccount === acctId ? null : acctId;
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
    openWaitPicker: prereq !== null,
    placeholderHint:
      prereq !== null
        ? `等 @${fromSeat} 完成「${prereq.title.slice(0, 18)}」后自动派给 @${toSeat}…`
        : `从 @${fromSeat} 连线派发给 @${toSeat}…`,
  });
}

// --- Global Cross-Line ⌘K Floating Command Palette ---------------------------------------------

/**
 * Opens the Global Floating Command Palette above ANY view, targeting ANY line & seat!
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
  page.paletteOpen = true;
  lastPaletteTrigger = opts.triggerEl ?? document.getElementById("quick-dispatch-btn");
  const prevLine = page.palLine;
  if (opts.line !== undefined && opts.line !== "") {
    page.palLine = opts.line;
  } else {
    page.palLine = page.line ?? page.lineOrder[0] ?? "default";
  }
  const lineChanged = page.palLine !== prevLine;
  syncPaletteLineSelect();

  if (opts.target !== undefined && opts.target !== "") {
    page.nowTarget = opts.target;
  } else {
    const ctx = paletteLineCtx();
    const seats = [...ctx.objects.values()]
      .filter(isSeat)
      .map((o) => String(o["seat"]))
      .sort((a, b) => a.localeCompare(b));
    if (lineChanged || page.nowTarget === "" || !seats.includes(page.nowTarget)) {
      page.nowTarget = ctx.hub !== null && seats.includes(ctx.hub) ? ctx.hub : (seats[0] ?? "");
    }
  }

  if (opts.waitFor !== undefined) {
    page.waitForIds = new Set(opts.waitFor);
  }
  page.waitPickerOpen = opts.openWaitPicker ?? false;

  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  ta.placeholder =
    opts.placeholderHint ??
    "向任意 Line 的任意席位派发任务…  @ 指定席位或线程  / 切模式  拖入文件或粘贴截图";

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
}

function renderNowCommandSurface() {
  const ctx = paletteLineCtx();
  const target = page.nowTarget;
  const hub = ctx.hub;
  const o = target !== "" ? ctx.objects.get(target) : undefined;
  const host = typeof o?.["host"] === "string" ? o["host"] : null;

  const targetBtn = el("now-target-btn");
  targetBtn.replaceChildren(
    iconEl(document, target === hub ? "hub" : hostIconName(host), { size: 12 }),
    t("span", target !== "" ? `@${target}` : "@选择席位"),
  );

  const caps = hostCapabilities(o);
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
    target !== ""
      ? dispatchGuard(o, target, hub, page.localDevice)
      : {
          blocked: false,
          level: "none",
          reason: "",
          bypassingHub: false,
          remote: false,
          device: page.localDevice,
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
  sendBtn.disabled = target === "" || guard.blocked;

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
    iconEl(document, rec.waitCount > 0 ? "hourglass" : "check", { size: 13 }),
    t(
      "span",
      rec.waitCount > 0
        ? `已挂起条件派发 → ${linePrefix}@${rec.target}（等待 ${rec.waitCount} 项前置）`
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
    const seats = [...ctx.objects.values()]
      .filter((o) => isSeat(o))
      .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));
    for (const s of seats) {
      const name = String(s["seat"]);
      if (q && !name.toLowerCase().includes(q)) continue;
      const st = SEAT_STATE_TEXT[stateClass(s["state"])] ?? String(s["state"]);
      const dev = typeof s["device_name"] === "string" ? s["device_name"] : page.localDevice;
      items.push({ kind: "seat", id: name, label: `@${name}`, sub: `${st} · ${dev}` });
    }
    for (const th of [...ctx.threads.values()].sort(threadOrder).slice(0, 6)) {
      if (q && !th.title.toLowerCase().includes(q)) continue;
      items.push({ kind: "ref", id: th.id, label: `#${th.title.slice(0, 18)}`, sub: "引用线程" });
    }
  } else {
    const cmds = [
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

  if (item.kind === "seat") {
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
  const ta = /** @type {HTMLTextAreaElement} */ (el("now-text"));
  const body = composeBodyWithAttachments(ta.value);
  const ctx = paletteLineCtx();
  const target = page.nowTarget;
  if (!body || !target || !ctx.line) {
    if (!body) {
      triggerShake(el("cmd-palette"));
      ta.focus();
    }
    return;
  }

  const waitIds = [...page.waitForIds];
  if (waitIds.length > 0 && !page.demo) {
    setNowNote("当前真实守护进程尚未支持条件等待队列；请清空条件依赖后再直接投递。");
    return;
  }

  // Instance staleness check when replying to a blocked question
  const snap = page.snapshots.now;
  const cur = seatSnapshot(target, ctx.objects);
  if (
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
  const r = await ask("msg.publish", params, ctx.line);
  if (!r.ok) {
    setNowNote(
      r.error.code === "not_allowed"
        ? "本机守护进程尚未启用 person 发件通道（见 0034 决定记录）。"
        : `${r.error.code}: ${r.error.message ?? ""}`,
    );
    return;
  }

  // Optional anti-split-brain passive CC to target line's hub
  const hub = ctx.hub;
  const ccCheck = /** @type {HTMLInputElement} */ (el("now-cc"));
  let ccSeat = "";
  if (hub !== null && target !== hub && !el("now-cc-wrap").hidden && ccCheck.checked) {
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

  const sendBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById("now-send"));
  morphButtonInPlace(sendBtn, [iconEl(document, "check", { size: 12 }), t("span", "已派发")], {
    morphClass: "is-morphed-gold",
    revertMs: 650,
  });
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
  };
  clearTimeout(receiptTimer);
  receiptTimer = window.setTimeout(() => {
    page.receipt = null;
    renderReceiptBar();
  }, 9000);

  if (ctx.line === page.line && msgId) void fetchMessage(msgId, true);
  else if (ctx.line !== page.line) void fetchLineSnapshot(ctx.line).then(() => draw());
  draw();
  if (ctx.line === page.line && !page.entryMode && !page.constellationMode) {
    window.setTimeout(() => {
      launchSignalPulse(fxLayerEl(), lastLayout, "__person__", target, "blue");
    }, 110);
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
  el("drawer-seat-sub").textContent = visible(
    isBlackbox
      ? `@${user} · 仅开放状态`
      : `${isForeign ? `@${user} · ` : ""}${devName} · ${host ?? preview?.host ?? "claude-code"}`,
  );

  const acts = el("drawer-actions");
  acts.replaceChildren();
  const sendToBtn = document.createElement("button");
  sendToBtn.type = "button";
  sendToBtn.className = "btn-gold sm";
  sendToBtn.append(iconEl(document, "send", { size: 12 }), t("span", "向此席位派发"));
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
      enterBtn.className = "btn-subtle sm";
      enterBtn.title = isLocal ? `在终端打开 (${cmd})` : `在 ${devName} 上运行: ${cmd}`;
      enterBtn.append(
        iconEl(document, "terminal", { size: 12 }),
        t("span", isLocal ? "进入终端" : `复制 ${devName} 命令`),
      );
      enterBtn.addEventListener(
        "click",
        () => void enterSeatAction(seat, page.line ?? "", cmd, enterBtn),
      );
      acts.append(enterBtn);
    } else {
      const txBtn = document.createElement("button");
      txBtn.type = "button";
      txBtn.className = "btn-subtle sm";
      txBtn.title = `${caps.host} 不支持外部 attach，直接查看 0036 只读会话记录`;
      txBtn.append(iconEl(document, "transcript", { size: 12 }), t("span", "实时会话"));
      txBtn.addEventListener("click", () => setDrawerTab("transcript"));
      acts.append(txBtn);
    }
  }
  if (st === "blocked" || st === "failed") {
    const clrBtn = document.createElement("button");
    clrBtn.type = "button";
    clrBtn.className = "btn-subtle sm";
    clrBtn.append(iconEl(document, "check", { size: 12 }), t("span", "清除提醒"));
    clrBtn.addEventListener("click", () => void clearSeat(seat));
    acts.append(clrBtn);
  }

  // Structured 0038 / #389 adapter question/permission card
  const sq = !isBlackbox ? seatQuestion(o) : null;
  const qSec = el("drawer-question-sec");
  if (sq !== null) {
    qSec.hidden = false;
    qSec.replaceChildren();
    const qHead = document.createElement("div");
    qHead.className = "drawer-q-head";
    qHead.append(
      t("span", sq.kind === "permission" ? "等待权限批准" : "等待人工回答"),
      ...(sq.tool !== null ? [t("span", sq.tool, { className: "risk-tag" })] : []),
    );
    qSec.append(qHead, t("p", sq.text ?? "需要人处理", { className: "drawer-q-text" }));
    if (sq.options.length > 0) {
      const optRow = document.createElement("div");
      optRow.className = "drawer-q-opts";
      for (const opt of sq.options) {
        optRow.append(t("span", opt, { className: "drawer-q-opt" }));
      }
      qSec.append(optRow);
    }
  } else {
    qSec.hidden = true;
    qSec.replaceChildren();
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

/** @param {import("./threads.js").DecisionProposal} p */
function openProposalSheet(p) {
  page.activeProposal = p;
  page.activeJoin = null;
  showOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
  renderProposalSheet();
}

/** @param {import("./threads.js").DecisionJoin} j */
function openJoinSheet(j) {
  page.activeJoin = j;
  page.activeProposal = null;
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
  hideOverlaySurface(el("proposal-sheet"), el("proposal-backdrop"), "palette");
}

function renderProposalSheet() {
  const sheet = el("proposal-sheet");
  sheet.replaceChildren();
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
  };
  renderTasks(el("tasks"), el("tasks-coverage"), v);
  renderRoster(el("roster"), v);
  renderThread({ head: el("thread-head"), body: el("thread-body") }, v);
  renderRelations({ map: el("rel-map"), list: el("rel-list"), people: el("participants") }, v);

  const active = page.thread !== null ? (page.threads.get(page.thread) ?? null) : null;
  const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const seats = [...page.status.objects.values()]
    .filter((o) => isSeat(o))
    .map((o) => String(o["seat"]))
    .sort((a, b) => a.localeCompare(b));
  const targetKey = `${page.thread ?? ""}|${seats.join(",")}`;
  if (targetKey !== lastCollabTargetKey) {
    lastCollabTargetKey = targetKey;
    const prevVal = sel.value;
    sel.replaceChildren(
      ...seats.map((s) => {
        const opt = document.createElement("option");
        opt.value = s;
        opt.textContent = visible(`@${s}`);
        return opt;
      }),
    );
    const defaultSeat = active?.assignees[0] ?? hub ?? seats[0] ?? "";
    sel.value = seats.includes(prevVal) && page.thread === null ? prevVal : defaultSeat;
  }
  updateCollabGuard();
}

function updateCollabGuard() {
  const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const target = sel.value;
  const hub = hubName();
  const nowMode = /** @type {HTMLInputElement} */ (el("composer-now-mode")).checked
    ? "now"
    : "turn";
  const o = page.status.objects.get(target);
  const g = target
    ? dispatchGuard(o, target, hub, page.localDevice)
    : {
        blocked: false,
        reason: "",
        bypassingHub: false,
        remote: false,
        device: page.localDevice,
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
  const sel = /** @type {HTMLSelectElement} */ (el("composer-to"));
  const ta = /** @type {HTMLTextAreaElement} */ (el("composer-text"));
  const body = ta.value.trim();
  const target = sel.value;
  if (!body || !target || page.line === null) {
    if (!body) {
      triggerShake(el("composer"));
      ta.focus();
    }
    return;
  }
  const active = page.thread !== null ? (page.threads.get(page.thread) ?? null) : null;
  const mode = /** @type {HTMLInputElement} */ (el("composer-now-mode")).checked ? "now" : "turn";
  const lastMsg = active?.messages[active.messages.length - 1];
  const r = await ask(
    "msg.publish",
    {
      subject: `seat.${target}`,
      body,
      mode,
      ...(lastMsg !== undefined ? { reply_to: lastMsg.id } : {}),
    },
    page.line,
  );
  if (!r.ok) {
    el("composer-note").textContent = visible(`${r.error.code}: ${r.error.message ?? ""}`);
    return;
  }
  el("composer-note").textContent = "";
  ta.value = "";
  morphButtonInPlace(
    document.getElementById("composer-send"),
    [iconEl(document, "check", { size: 12 }), t("span", "已送达")],
    { morphClass: "is-morphed-gold", revertMs: 1100 },
  );
  const msgId = String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "");
  if (msgId) void fetchMessage(msgId, true);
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
        li.addEventListener("click", () => void showMessage(id));
      }
      return li;
    },
    () => {},
  );
}

/** @param {string} id */
async function showMessage(id) {
  const target = el("message");
  const r = await ask("msg.get", { message_id: id }, page.line);
  if (!r.ok) return showError(target, r);
  const m = /** @type {Record<string, unknown>} */ (r.result);
  target.replaceChildren(
    t("h3", `message ${id}`),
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

async function loadAccounts() {
  const target = el("accounts");
  const r = await ask("account.list");
  if (!r.ok) return showError(target, r);
  page.localAccounts = Array.isArray(r.result)
    ? /** @type {{ host: string, config_dir?: string, hook?: string }[]} */ (r.result)
    : [];
  if (page.entryMode) renderEntryDesk();
  const nodes = [];
  for (const [host, rows] of accountGroups(/** @type {never} */ (r.result))) {
    const g = document.createElement("div");
    g.className = "acct-group";
    g.append(t("h4", host));
    for (const row of rows) g.append(t("div", row, { className: "acct-row" }));
    nodes.push(g);
  }
  target.replaceChildren(...(nodes.length > 0 ? nodes : [t("p", "无账号", { className: "hint" })]));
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

async function loadRules() {
  const target = el("rules");
  const line = page.line;
  if (line === null) return;
  const r = await ask("rules.show", { line });
  if (page.line !== line) return;
  if (!r.ok) return showError(target, r);
  const shown = /** @type {{ rules: Record<string, unknown> | null }} */ (r.result);
  page.rules = shown.rules;
  draw();
  const v = rulesView(/** @type {never} */ (r.result));
  target.replaceChildren(
    t("div", v.heading, { className: "hint" }),
    t("pre", v.json, { multiline: true }),
  );
}

// --- View Switching & Connection ---------------------------------------------------------------

/** @param {"now" | "collab" | "dev"} view */
function showView(view) {
  const changed = page.view !== view;
  page.view = view;
  if (view !== "now" && page.entryMode) {
    page.entryMode = false;
    document.body.classList.remove("is-entry-mode");
    el("entry-desk").hidden = true;
    el("desk-toggle-label").textContent = "指令台";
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
  }
  say(page.demo ? "demo" : "live", "on");
  await loadLines();
  if (page.line !== null) void backfillLine(page.line);
  follow();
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
    .sort((a, b) => String(a["seat"]).localeCompare(String(b["seat"])));
  const hub = hubName();
  const seatNames = seats.map((o) => String(o["seat"]));
  if (page.entryTarget === "" || !seatNames.includes(page.entryTarget)) {
    page.entryTarget = hub !== null && seatNames.includes(hub) ? hub : (seatNames[0] ?? "");
  }

  // 1. Minimal Presence Cluster: Gold YOU medallion <-> Live Ready Seat Pill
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

  if (seats.length === 0) {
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
  } else {
    const targetObj = page.status.objects.get(page.entryTarget) ?? seats[0];
    const tName = String(targetObj?.["seat"] ?? page.entryTarget);
    const st = stateClass(targetObj?.["state"]);
    const host = typeof targetObj?.["host"] === "string" ? targetObj["host"] : "claude-code";
    const seatPill = document.createElement("button");
    seatPill.type = "button";
    seatPill.className = `ed-seat-pill${st === "working" ? " is-working" : ""}`;
    seatPill.title = seats.length > 1 ? "点击切换目标席位" : `@${tName} (${host})`;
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
    if (seats.length > 1) {
      seatPill.addEventListener("click", () => {
        const idx = seatNames.indexOf(page.entryTarget);
        page.entryTarget = seatNames[(idx + 1) % seatNames.length] ?? seatNames[0] ?? "";
        renderEntryDesk();
      });
    }
    pres.append(seatPill);
  }

  // 2. Command Card controls
  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const wasDisabled = ta.disabled;
  ta.disabled = seats.length === 0;
  if (wasDisabled && !ta.disabled && document.activeElement === document.body) {
    requestAnimationFrame(() => ta.focus());
  }
  ta.placeholder =
    seats.length === 0
      ? "终端接入首个席位后即可在此直接派发…"
      : "想让席位做什么…  @ 切席位  拖入文件或粘贴截图";

  const targetBtn = el("entry-target-btn");
  if (page.entryTarget !== "") {
    const o = page.status.objects.get(page.entryTarget);
    const host = typeof o?.["host"] === "string" ? o["host"] : null;
    targetBtn.replaceChildren(
      iconEl(document, page.entryTarget === hub ? "hub" : hostIconName(host), { size: 12 }),
      t("span", `@${page.entryTarget}`),
    );
    targetBtn.hidden = false;
  } else {
    targetBtn.hidden = true;
  }

  const modeBtn = el("entry-mode-btn");
  modeBtn.textContent = page.entryDeliverMode;
  modeBtn.className = `chip-btn mode-btn${page.entryDeliverMode === "now" ? " is-now" : ""}`;
  modeBtn.hidden = seats.length === 0;
  el("entry-attach-btn").hidden = seats.length === 0;

  const sendBtn = /** @type {HTMLButtonElement} */ (el("entry-send-btn"));
  sendBtn.disabled = seats.length === 0 || page.entryTarget === "";
  syncEntrySendMorphState();

  // 3. Honest Day-0 Local Host Readiness + Copyable CLI Command (shown ONLY when 0 seats!)
  const zeroBar = el("entry-zero-bar");
  if (seats.length === 0) {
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
  if (seats.length > 0) {
    const toCanvas = document.createElement("button");
    toCanvas.type = "button";
    toCanvas.className = "ed-door-btn";
    toCanvas.append(
      iconEl(document, "canvas", { size: 12 }),
      t("span", "进入画布"),
      t("kbd", "⌘."),
    );
    toCanvas.addEventListener("click", () => setEntryMode(false));
    doors.append(toCanvas);
  }
  if (page.lineOrder.length > 1) {
    const toAll = document.createElement("button");
    toAll.type = "button";
    toAll.className = "ed-door-btn";
    toAll.append(
      iconEl(document, "overview", { size: 12 }),
      t("span", `全线星环 · ${page.lineOrder.length}`),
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
  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const noteEl = el("entry-note");
  const sendBtn = el("entry-send-btn");
  const target = page.entryTarget;
  const parts = [ta.value.trim()].filter(Boolean);
  for (const att of page.entryAttachments) {
    if (att.inlineText && att.textContent !== null) {
      parts.push(`\n--- ${att.name} (${fmtSize(att.size)}) ---\n${att.textContent}`);
    } else {
      parts.push(`[附件: ${att.name} · ${fmtSize(att.size)}]`);
    }
  }
  const body = parts.join("\n");
  if (!body || !target || page.line === null) {
    if (!body) {
      triggerShake(el("entry-form"));
      ta.focus();
    }
    return;
  }
  noteEl.hidden = true;
  const r = await ask(
    "msg.publish",
    { subject: `seat.${target}`, body, mode: page.entryDeliverMode },
    page.line,
  );
  if (!r.ok) {
    noteEl.textContent = visible(
      r.error.code === "not_allowed"
        ? "本机守护进程尚未启用 person 发件通道。"
        : `${r.error.code}: ${r.error.message ?? ""}`,
    );
    noteEl.hidden = false;
    return;
  }
  // Signature Morph: button transforms cerulean -> gold pill and dissolves into canvas!
  morphButtonInPlace(sendBtn, [iconEl(document, "check", { size: 12 }), t("span", "已派发")], {
    morphClass: "is-morphed-gold",
    revertMs: 850,
  });
  dissolveButtonIntoCanvas(sendBtn, "__person__", "gold");

  const msgId = String(/** @type {{ id?: unknown }} */ (r.result)?.id ?? "");
  ta.value = "";
  page.entryAttachments = [];
  page.entryDismissedLinks.clear();
  syncEntrySendMorphState();
  if (msgId) void fetchMessage(msgId, true);
  setEntryMode(false, { pulseFrom: "__person__", pulseTo: target });
}

function wireEntryDesk() {
  const form = /** @type {HTMLFormElement} */ (el("entry-form"));
  const ta = /** @type {HTMLTextAreaElement} */ (el("entry-text"));
  const fileInput = /** @type {HTMLInputElement} */ (el("entry-file-input"));

  el("entry-target-btn").addEventListener("click", () => {
    const seats = [...page.status.objects.values()]
      .filter(isSeat)
      .map((o) => String(o["seat"]))
      .sort((a, b) => a.localeCompare(b));
    if (seats.length <= 1) return;
    const idx = seats.indexOf(page.entryTarget);
    page.entryTarget = seats[(idx + 1) % seats.length] ?? seats[0] ?? "";
    const btn = el("entry-target-btn");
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
          { transform: "scaleX(1)" },
        ],
        { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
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
    renderEntryTray();
    syncEntrySendMorphState();
  });
  ta.addEventListener("keydown", (e) => {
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
    page.waitForIds.clear();
    page.attachedRefs = [];
    closePopover();
    if (ln !== page.line && !page.allLines.has(ln)) {
      void fetchLineSnapshot(ln).then(() => {
        const ctx = paletteLineCtx();
        const seats = [...ctx.objects.values()]
          .filter(isSeat)
          .map((o) => String(o["seat"]))
          .sort((a, b) => a.localeCompare(b));
        page.nowTarget = ctx.hub !== null && seats.includes(ctx.hub) ? ctx.hub : (seats[0] ?? "");
        renderNowCommandSurface();
        renderWaitPicker();
      });
    } else {
      const ctx = paletteLineCtx();
      const seats = [...ctx.objects.values()]
        .filter(isSeat)
        .map((o) => String(o["seat"]))
        .sort((a, b) => a.localeCompare(b));
      page.nowTarget = ctx.hub !== null && seats.includes(ctx.hub) ? ctx.hub : (seats[0] ?? "");
      renderNowCommandSurface();
      renderWaitPicker();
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
    renderNowTray();
    const pos = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, pos);
    const atMatch = /(?:^|\s)@([^\s]*)$/.exec(before);
    const slashMatch = /(?:^|\n)\/([^\s]*)$/.exec(before);
    if (atMatch !== null) openPopover("at", atMatch[1] ?? "");
    else if (slashMatch !== null) openPopover("slash", slashMatch[1] ?? "");
    else if (page.popover.kind !== null) closePopover();
  });

  ta.addEventListener("keydown", (e) => {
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
        if (page.selectedNodes.size > 0 || page.hoverAccount !== null) {
          page.selectedNodes.clear();
          page.hoverAccount = null;
          syncSelectionBadge();
          draw();
        }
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
      if (v === "now" || v === "collab" || v === "dev") showView(v);
    });
  }

  el("needs-pill").addEventListener("click", () => {
    if (page.view !== "now") showView("now");
    if (page.constellationMode) setConstellationMode(false);
    page.triageOpen = !page.triageOpen;
    el("triage-dock").removeAttribute("data-sig");
    draw();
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

  // Canvas interaction tool pill (Hand Pan H / Marquee Select V) & MiniMap toggle
  el("tool-pan-btn").addEventListener("click", () => setCanvasTool("pan"));
  el("tool-select-btn").addEventListener("click", () => setCanvasTool("select"));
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
  el("ctrl-reset-pos").addEventListener("click", () => {
    currentNodeOffsets().clear();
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
  el("doctor-again").addEventListener("click", () => void loadDoctor());
  el("accounts-again").addEventListener("click", () => void loadAccounts());
  el("default-view-btn").addEventListener("click", () => {
    page.defaultView = page.defaultView === "now" ? "collab" : "now";
    writePref(PREF_DEFAULT_VIEW, page.defaultView);
    updateDefaultViewButton();
  });
  el("new-task").addEventListener("click", () => {
    selectThread(null, true);
    el("composer-text").focus();
  });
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
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void sendFromCollabComposer();
    }
  });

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
    draw();
    if (page.constellationMode) void refreshAllLinesSnapshot();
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
    if ((e.metaKey || e.ctrlKey) && e.key === ".") {
      e.preventDefault();
      if (page.constellationMode) setConstellationMode(false);
      setEntryMode(!page.entryMode);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (page.paletteOpen) closePalette();
      else openPalette();
      return;
    }
    if (e.key === "Escape") {
      if (page.activeProposal !== null || page.activeJoin !== null) closeProposalSheet();
      else if (page.popover.kind !== null) closePopover();
      else if (page.waitPickerOpen) {
        page.waitPickerOpen = false;
        renderWaitPicker();
      } else if (page.paletteOpen) closePalette();
      else if (page.cascadeRoot !== null) {
        page.cascadeRoot = null;
        renderCascadeBar();
      } else if (page.drawerOpen) closeDrawer();
      else if (page.triageOpen) {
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
    const tag = /** @type {HTMLElement | null} */ (e.target)?.tagName ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (e.key === "/") {
      e.preventDefault();
      openPalette();
    } else if (e.key === "g" || e.key === "G") {
      setConstellationMode(!page.constellationMode);
    } else if (e.key === "t" || e.key === "T") {
      if (page.constellationMode) setConstellationMode(false);
      page.triageOpen = !page.triageOpen;
      el("triage-dock").removeAttribute("data-sig");
      draw();
    } else if (page.view === "now" && !page.constellationMode) {
      if (e.key === "f" || e.key === "F") panZoom?.fitToView();
      else if (e.key === "0") panZoom?.resetView();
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

/** @typedef {{ key: string, line: string, seat: string, kind: string, detail: string, bad: boolean, simulated?: boolean, cmd: string, threadId?: string, canAttach?: boolean, proposal?: import("./threads.js").DecisionProposal, join?: import("./threads.js").DecisionJoin }} OverlayBlocker */

const overlayState = {
  /** @type {"hidden" | "pill" | "expanded"} */
  mode: nativeOverlayBridge() !== null ? "pill" : "expanded",
  /** @type {"needs" | "active" | "all"} */
  tab: "needs",
  query: "",
  /** @type {string | null} */
  replyKey: null,
  kbIdx: 0,
  hovered: false,
  mounted: false,
  bootNudged: false,
  retractTimer: 0,
  toastTimer: 0,
  summonTimer: 0,
  simSeq: 1,
  /** @type {Set<string>} */
  seenKeys: new Set(),
  /** @type {Set<string>} */
  resolvedKeys: new Set(),
  /** @type {OverlayBlocker[]} */
  simulated: [],
  /** @type {OverlayBlocker | null} */
  activePill: null,
  lastListSig: "",
};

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
    blockers.push({
      key,
      line: p.kind,
      seat: "治理提案",
      kind: "proposal",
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
      detail: `${j.rejoin ? "重连申请" : "新设备加入"}${j.verification_code ? ` · 核对码 ${j.verification_code}` : ""}`,
      bad: false,
      cmd: "batolin device approve",
      join: j,
    });
  }

  for (const s of snaps) {
    const hub = hubOfRules(s.rules);
    const items = attentionItems(s.objects, s.threads, page.localDevice);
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
        detail: it.detail || it.title,
        bad: it.kind === "failed" || it.kind === "quota",
        cmd: attachCommandFor(seatName || it.badge, obj),
        canAttach: hostCapabilities(obj).canAttach,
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

  seats.sort((a, b) => {
    const rank = (/** @type {string} */ st, /** @type {boolean} */ isHub) =>
      st === "failed" ? 0 : st === "blocked" ? 1 : isHub ? 2 : st === "working" ? 3 : 4;
    return rank(a.state, a.isHub) - rank(b.state, b.isHub) || a.seat.localeCompare(b.seat);
  });
  return { blockers, seats, lineCount: snaps.length };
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
  overlayState.toastTimer = window.setTimeout(() => node.remove(), 1800);
}

/** Triggers the active scheme's signature summon entrance choreography on `#ov-vessel`. */
function replayOverlaySummon() {
  if (prefersReducedMotion()) return;
  const vessel = document.getElementById("ov-vessel");
  if (vessel === null) return;
  vessel.classList.remove("is-summoning");
  void vessel.offsetWidth;
  vessel.classList.add("is-summoning");
  clearTimeout(overlayState.summonTimer);
  overlayState.summonTimer = window.setTimeout(() => vessel.classList.remove("is-summoning"), 480);
}

/** Measures the floating vessel and syncs exact size + badge state to the native macOS NSPanel (Scheme A top-docked flush!). */
function syncOverlayNativeGeometry(pendingCount = 0, workingCount = 0, topBlocker = "") {
  const vessel = document.getElementById("ov-vessel");
  const rect = vessel?.getBoundingClientRect();
  const w = overlayState.mode === "pill" ? 458 : overlayState.mode === "expanded" ? 624 : 458;
  const h =
    overlayState.mode === "hidden"
      ? 68
      : Math.max(74, Math.round((rect?.height ?? (overlayState.mode === "pill" ? 44 : 340)) + 38));
  postNativeOverlay({
    type: "state",
    mode: overlayState.mode,
    topGap: 0,
    width: w,
    height: h,
    pending: pendingCount,
    working: workingCount,
    topBlocker,
  });
}

/** Schedules L1 auto-retract after 7s unless hovered or expanded. */
function armOverlayPillRetract() {
  clearTimeout(overlayState.retractTimer);
  if (overlayState.mode !== "pill") return;
  overlayState.retractTimer = window.setTimeout(() => {
    if (overlayState.mode === "pill" && !overlayState.hovered) {
      setOverlayMode("hidden");
    }
  }, 7000);
}

/** @param {"hidden" | "pill" | "expanded"} nextMode */
function setOverlayMode(nextMode) {
  const prev = overlayState.mode;
  overlayState.mode = nextMode;
  clearTimeout(overlayState.retractTimer);
  if (nextMode !== "expanded") {
    overlayState.replyKey = null;
  }
  renderOverlayShell(true);
  if (nextMode !== "hidden" && prev !== nextMode) {
    replayOverlaySummon();
  }
  if (nextMode === "pill") {
    armOverlayPillRetract();
  } else if (nextMode === "expanded") {
    if (prev !== "expanded") postNativeOverlay({ type: "expand" });
    requestAnimationFrame(() => {
      const inp = /** @type {HTMLInputElement | null} */ (document.getElementById("ov-search"));
      inp?.focus();
    });
  } else if (nextMode === "hidden" && prev !== "hidden") {
    postNativeOverlay({ type: "collapse" });
  }
}

/** Injects a fresh live demo blocker and reveals the L1 Top-Center Dynamic Nudge Pill! */
function simulateOverlayBlocker() {
  const pick =
    DEMO_SIM_EVENTS[(overlayState.simSeq - 1) % DEMO_SIM_EVENTS.length] ?? DEMO_SIM_EVENTS[0];
  if (pick === undefined) return;
  const id = overlayState.simSeq++;
  const b = {
    key: `sim|${id}|${pick.line}|${pick.seat}`,
    line: pick.line,
    seat: pick.seat,
    kind: pick.kind,
    detail: pick.detail,
    bad: pick.bad,
    simulated: true,
    cmd: `batolin attach ${pick.seat}`,
  };
  overlayState.simulated.unshift(b);
  overlayState.activePill = b;
  overlayState.seenKeys.add(b.key);
  overlayState.tab = "needs";
  overlayState.mode = "pill";
  overlayState.lastListSig = "";
  renderOverlayShell(true);
  postNativeOverlay({
    type: "nudge",
    key: b.key,
    seat: b.seat,
    line: b.line,
    summary: `@${b.seat} · ${b.detail}`,
  });
  armOverlayPillRetract();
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
  vessel.addEventListener("mouseenter", () => {
    overlayState.hovered = true;
    clearTimeout(overlayState.retractTimer);
  });
  vessel.addEventListener("mouseleave", () => {
    overlayState.hovered = false;
    if (overlayState.mode === "pill") armOverlayPillRetract();
  });

  // L1 Dynamic Pill Bar
  const pillBar = document.createElement("div");
  pillBar.id = "ov-pill-bar";
  pillBar.className = "ov-pill-bar";
  pillBar.addEventListener("click", () => setOverlayMode("expanded"));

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
  searchInput.placeholder = "搜索席位 / Line，或输入 @seat 指令直接派发…";
  searchInput.autocomplete = "off";
  const quickSendBtn = document.createElement("button");
  quickSendBtn.id = "ov-quick-send";
  quickSendBtn.type = "button";
  quickSendBtn.className = "btn-gold sm";
  quickSendBtn.hidden = true;
  const kbdChip = t("kbd", "⌥B / Esc", { className: "ov-kbd-chip" });
  kbdChip.id = "ov-kbd-chip";
  searchRow.append(searchBeacon, searchInput, quickSendBtn, kbdChip);

  const runQuickDispatch = async () => {
    const raw = searchInput.value.trim();
    const m = /^@([A-Za-z0-9._-]+)\s+(.+)$/.exec(raw);
    if (m === null) return;
    const seatName = m[1] ?? "";
    const msgBody = (m[2] ?? "").trim();
    if (!seatName || !msgBody) return;
    const { seats } = collectOverlayData();
    const hit = seats.find((s) => s.seat === seatName);
    const targetLine = hit?.line ?? page.line ?? "my-fleet";
    const r = await ask(
      "msg.publish",
      { subject: `seat.${seatName}`, body: msgBody, mode: "turn" },
      targetLine,
    );
    if (r.ok) {
      morphButtonInPlace(
        quickSendBtn,
        [iconEl(document, "check", { size: 11 }), t("span", "已派发")],
        {
          morphClass: "is-morphed-gold",
          revertMs: 750,
        },
      );
      searchInput.value = "";
      overlayState.query = "";
      showOverlayToast(`已派发至 ${targetLine} / @${seatName}`);
      window.setTimeout(() => {
        if (searchInput.value.trim() === "") {
          quickSendBtn.hidden = true;
          kbdChip.hidden = false;
        }
        renderOverlayShell(true);
      }, 780);
    } else {
      showOverlayToast(`派发失败: ${r.error.code}`);
    }
  };
  quickSendBtn.addEventListener("click", () => void runQuickDispatch());

  searchInput.addEventListener("input", () => {
    overlayState.query = searchInput.value;
    overlayState.kbIdx = 0;
    const m = /^@([A-Za-z0-9._-]+)\s+(.+)$/.exec(searchInput.value.trim());
    if (m !== null) {
      quickSendBtn.hidden = false;
      quickSendBtn.replaceChildren(
        iconEl(document, "send", { size: 11 }),
        t("span", `派给 @${m[1]}`),
      );
      kbdChip.hidden = true;
    } else {
      quickSendBtn.hidden = true;
      kbdChip.hidden = false;
    }
    renderOverlayShell(true);
  });

  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      if (searchInput.value !== "") {
        searchInput.value = "";
        overlayState.query = "";
        quickSendBtn.hidden = true;
        kbdChip.hidden = false;
        renderOverlayShell(true);
      } else {
        setOverlayMode("hidden");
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
      if (!quickSendBtn.hidden) {
        e.preventDefault();
        void runQuickDispatch();
        return;
      }
      const focused = document.querySelector("#ov-list .ov-row.is-kb-focus button");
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
  /** @type {{ id: "needs" | "active" | "all", label: string }[]} */
  const tabDefs = [
    { id: "needs", label: "待决" },
    { id: "active", label: "活跃" },
    { id: "all", label: "全线" },
  ];
  for (const def of tabDefs) {
    const b = document.createElement("button");
    b.type = "button";
    b.id = `ov-tab-${def.id}`;
    b.className = "ov-tab";
    b.append(t("span", def.label), t("span", "0", { className: "ov-tab-cnt" }));
    b.addEventListener("click", () => {
      overlayState.tab = def.id;
      overlayState.kbIdx = 0;
      overlayState.replyKey = null;
      renderOverlayShell(true);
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
  simBtn.title = "注入一条实时待决，演示 L0 -> L1 顶部居中轻浮岛动画";
  simBtn.append(iconEl(document, "bell", { size: 11 }), t("span", "模拟新卡点"));
  simBtn.addEventListener("click", () => simulateOverlayBlocker());
  const summaryTxt = t("span", "", { className: "hint mono" });
  summaryTxt.id = "ov-summary";
  footLeft.append(simBtn, summaryTxt);

  const openFullBtn = document.createElement("button");
  openFullBtn.id = "ov-open-full";
  openFullBtn.type = "button";
  openFullBtn.className = "ov-foot-btn is-primary";
  openFullBtn.append(iconEl(document, "canvas", { size: 11 }), t("span", "完整画布 ↗"));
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
  vessel.append(pillBar, cardBody);
  shell.append(vessel);

  // Browser-only preview controls mounted on body
  if (nativeOverlayBridge() === null) {
    document.getElementById("ov-preview-dock")?.remove();
    const dock = document.createElement("div");
    dock.id = "ov-preview-dock";
    dock.className = "ov-preview-dock";
    dock.append(t("span", "顶部幕布浮层"));
    const mk = (/** @type {string} */ label, /** @type {() => void} */ fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ov-foot-btn";
      b.textContent = label;
      b.addEventListener("click", fn);
      return b;
    };
    dock.append(
      mk("L1 顶部轻浮岛", () => setOverlayMode("pill")),
      mk("L2 展开 ⌥B", () => setOverlayMode("expanded")),
      mk("模拟新卡点", () => simulateOverlayBlocker()),
      mk("重播唤起", () => replayOverlaySummon()),
      mk("L0 隐形", () => setOverlayMode("hidden")),
    );
    document.body.append(dock);
  }

  // Expose host command receiver for native macOS shell (⌥B hotkey & Menu Bar actions)
  /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (window))["__batolinOverlay"] = {
    /** @param {string} cmd */
    onCommand: (cmd) => {
      if (cmd === "toggle") {
        setOverlayMode(overlayState.mode === "expanded" ? "hidden" : "expanded");
      } else if (cmd === "expand") {
        setOverlayMode("expanded");
      } else if (cmd === "collapse") {
        setOverlayMode("hidden");
      } else if (cmd === "pill") {
        setOverlayMode("pill");
      } else if (cmd === "simulateBlocker") {
        simulateOverlayBlocker();
      } else if (cmd === "replaySummon") {
        replayOverlaySummon();
      }
    },
  };

  window.addEventListener("keydown", (e) => {
    if (!isOverlaySurface) return;
    if (e.altKey && e.code === "KeyB") {
      e.preventDefault();
      setOverlayMode(overlayState.mode === "expanded" ? "hidden" : "expanded");
    } else if (e.key === "Escape" && overlayState.mode !== "hidden") {
      const active = document.activeElement;
      if (active?.id !== "ov-search") {
        e.preventDefault();
        setOverlayMode("hidden");
      }
    }
  });
}

/** @param {boolean} [force] */
function renderOverlayShell(force = false) {
  ensureOverlayDom();
  const { blockers, seats, lineCount } = collectOverlayData();
  const workingSeats = seats.filter(
    (s) => s.state === "working" || s.state === "blocked" || s.state === "failed",
  );

  // First-load dedupe seed so existing blockers don't spam L1 repeatedly, while fresh blockers do!
  if (!overlayState.bootNudged && blockers.length > 0) {
    overlayState.bootNudged = true;
    for (const b of blockers) overlayState.seenKeys.add(b.key);
    overlayState.activePill = blockers[0] ?? null;
    if (overlayState.mode === "pill") armOverlayPillRetract();
  } else {
    for (const b of blockers) {
      if (!overlayState.seenKeys.has(b.key)) {
        overlayState.seenKeys.add(b.key);
        overlayState.activePill = b;
        if (overlayState.mode === "hidden") {
          overlayState.mode = "pill";
          postNativeOverlay({
            type: "nudge",
            key: b.key,
            seat: b.seat,
            line: b.line,
            summary: `@${b.seat} · ${b.detail}`,
          });
          armOverlayPillRetract();
        }
      }
    }
  }

  const vessel = el("ov-vessel");
  const pillBar = el("ov-pill-bar");
  const cardBody = el("ov-card-body");
  const keepSummoning = vessel.classList.contains("is-summoning");
  vessel.className = ["ov-vessel", `is-${overlayState.mode}`, keepSummoning ? "is-summoning" : ""]
    .filter(Boolean)
    .join(" ");
  pillBar.hidden = overlayState.mode !== "pill";
  cardBody.hidden = overlayState.mode !== "expanded";

  // 1. Render L1 Top-Center Dynamic Nudge Pill
  const topB =
    (overlayState.activePill !== null &&
    blockers.some((b) => b.key === overlayState.activePill?.key)
      ? overlayState.activePill
      : blockers[0]) ?? null;

  if (overlayState.mode === "pill") {
    pillBar.replaceChildren();
    const beacon = document.createElement("span");
    beacon.className = `ov-beacon${topB === null ? " is-ok" : ""}`;
    pillBar.append(beacon);
    if (topB !== null) {
      pillBar.append(
        t("span", `@${topB.seat}`, { className: "ov-pill-seat" }),
        t("span", topB.detail, { className: "ov-pill-msg" }),
      );
      if (blockers.length > 1) {
        pillBar.append(t("span", `+${blockers.length - 1}`, { className: "ov-pill-more" }));
      }
      const act = document.createElement("button");
      act.type = "button";
      act.className = "btn-gold sm";
      const isQ = topB.kind === "question" || topB.kind === "person_msg";
      act.append(
        iconEl(document, isQ ? "reply" : "terminal", { size: 11 }),
        t("span", isQ ? "回复" : "进入"),
      );
      act.addEventListener("click", (e) => {
        e.stopPropagation();
        if (isQ) {
          overlayState.tab = "needs";
          overlayState.replyKey = topB.key;
          setOverlayMode("expanded");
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
      const exp = document.createElement("button");
      exp.type = "button";
      exp.className = "ov-pill-expand";
      exp.textContent = "⌥B";
      exp.title = "展开悬浮指令台 (⌥B)";
      exp.addEventListener("click", (e) => {
        e.stopPropagation();
        setOverlayMode("expanded");
      });
      pillBar.append(act, exp);
    } else {
      pillBar.append(
        t("span", "batolin", { className: "ov-pill-seat" }),
        t("span", `${lineCount} 条线运行平稳 · ${workingSeats.length} 席活跃`, {
          className: "ov-pill-msg",
        }),
        t("span", "⌥B", { className: "ov-pill-expand" }),
      );
    }
  }

  // 2. Render L2 Expanded Command & Triage Floating Card
  if (overlayState.mode === "expanded") {
    const sBeacon = el("ov-search-beacon");
    sBeacon.className = `ov-beacon${blockers.length === 0 ? " is-ok" : ""}`;
    const connLbl = el("ov-conn-pill").lastElementChild;
    if (connLbl !== null) connLbl.textContent = page.demo ? "demo" : "online";
    el("ov-summary").textContent = `${lineCount} 线 · ${workingSeats.length} 忙`;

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
            row.className = `ov-row is-blocker${b.bad ? " is-bad" : ""}${idx === overlayState.kbIdx ? " is-kb-focus" : ""}`;
            const mainRow = document.createElement("div");
            mainRow.className = "ov-row-main";
            const dot = document.createElement("span");
            dot.className = `ov-row-dot ${b.bad ? "is-failed" : "is-blocked"}`;
            const acts = document.createElement("div");
            acts.className = "ov-row-acts";

            const isQ = b.kind === "question" || b.kind === "person_msg";
            const isGov = b.kind === "proposal" || b.kind === "join";
            if (isGov) {
              const gBtn = document.createElement("button");
              gBtn.type = "button";
              gBtn.className = "btn-gold sm";
              gBtn.append(
                iconEl(document, b.kind === "proposal" ? "key" : "shield", { size: 11 }),
                t("span", b.kind === "proposal" ? "核对" : "认领"),
              );
              gBtn.addEventListener("click", () => {
                if (b.proposal !== undefined) openProposalSheet(b.proposal);
                else if (b.join !== undefined) openJoinSheet(b.join);
              });
              acts.append(gBtn);
            } else if (isQ) {
              const rBtn = document.createElement("button");
              rBtn.type = "button";
              rBtn.className = "btn-gold sm";
              rBtn.append(
                iconEl(document, "reply", { size: 11 }),
                t("span", overlayState.replyKey === b.key ? "收起" : "回复"),
              );
              rBtn.addEventListener("click", () => {
                overlayState.replyKey = overlayState.replyKey === b.key ? null : b.key;
                renderOverlayShell(true);
              });
              acts.append(rBtn);
            } else {
              const eBtn = document.createElement("button");
              eBtn.type = "button";
              eBtn.className = "btn-gold sm";
              eBtn.append(
                iconEl(document, b.canAttach === false ? "transcript" : "terminal", { size: 11 }),
                t("span", b.canAttach === false ? "看会话" : "进入 ↗"),
              );
              eBtn.addEventListener("click", () => {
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
              });
              acts.append(eBtn);
            }

            mainRow.append(
              dot,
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
              const sendBtn = document.createElement("button");
              sendBtn.type = "submit";
              sendBtn.className = "btn-gold sm";
              sendBtn.append(iconEl(document, "send", { size: 11 }), t("span", "发送 ↵"));
              form.addEventListener("submit", async (e) => {
                e.preventDefault();
                const val = inp.value.trim();
                if (!val) {
                  triggerShake(form);
                  inp.focus();
                  return;
                }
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
            row.className = `ov-row${idx === overlayState.kbIdx ? " is-kb-focus" : ""}`;
            const mainRow = document.createElement("div");
            mainRow.className = "ov-row-main";
            const dot = document.createElement("span");
            dot.className = `ov-row-dot is-${s.state}`;
            const stText = SEAT_STATE_TEXT[s.state] ?? s.state;
            const ctxTxt = s.ctx !== null ? ` · 上下文 ${Math.round(s.ctx * 100)}%` : "";
            const acts = document.createElement("div");
            acts.className = "ov-row-acts";

            const dispBtn = document.createElement("button");
            dispBtn.type = "button";
            dispBtn.className = "ov-foot-btn";
            dispBtn.textContent = "直派";
            dispBtn.addEventListener("click", () => {
              const inp = /** @type {HTMLInputElement | null} */ (
                document.getElementById("ov-search")
              );
              if (inp !== null) {
                inp.value = `@${s.seat} `;
                inp.focus();
                inp.dispatchEvent(new Event("input"));
              }
            });

            const enterBtn = document.createElement("button");
            enterBtn.type = "button";
            enterBtn.className = "ov-foot-btn is-primary";
            enterBtn.textContent = "进入 ↗";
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
            acts.append(dispBtn, enterBtn);

            mainRow.append(
              dot,
              iconEl(document, s.isHub ? "hub" : hostIconName(s.host), { size: 12 }),
              t("span", `@${s.seat}`, { className: "ov-row-seat" }),
              t("span", s.line, { className: "ov-row-line" }),
              t("span", `${stText} · ${s.device}${ctxTxt}`, { className: "ov-row-text" }),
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
