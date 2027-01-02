// batolin ui coordinator (spec §4.13 & decision 0034):
//   - Exchanges one-time token for session credential (`boot.js`), probes capabilities strictly via
//     `ui.info`, follows `board.follow` + `local.follow` + `log.follow`, and coordinates the board
//     canvas (`overview.js`), decision inbox sheet (`inbox-sheet.js`), seat detail drawer
//     (`seat-drawer.js`), threads view (`collab-view.js`), ops view (`ops-view.js`), popovers
//     (`popovers.js`), and floating overlay (`overlay.js`).
//   - Pure DOM rendering, sessionStorage-only preferences, zero demo bypasses, zero non-spec ops.

import { call, PROBLEM_TEXT, startSession } from "./boot.js";
import {
  collectMarqueeContainedKeys,
  pruneStaleSelectedNodes,
  transitionCanvasModePlane,
} from "./canvas-camera.js";
import {
  describeReplyBlocked,
  extractHandedLogRecord,
  extractRejectedLogRecord,
  extractTurnEndedLogRecord,
  handleBoardEnded,
  hasVersionChanged,
  parseCannotAnswer,
  parseUiInfo,
  recordTurnEnded,
  WRITE_FROM_DETAILS_MESSAGE,
} from "./capabilities.js";
import {
  BOARD_THREADS_EXPANDED_PREF_KEY,
  BOARD_THREADS_WIDTH_PREF_KEY,
  clampBoardThreadsWidth,
  createCollabViewController,
  parseBoardThreadsWidthPref,
  syncBoardThreadsDrawerLayout,
} from "./collab-view.js";
import { isSupportedPlainTextFile, shouldSendOnComposeKeydown } from "./drawer-compose.js";
import { renderEndingLines } from "./ending-lines.js";
import {
  createForYouController,
  formatForYouQuestionNotification,
  mergeLocalNotDelivered,
  parseForYouCounts,
} from "./for-you.js";
import {
  deriveRescueSeats,
  formatSeatHeading,
  hostCapabilities,
  isForeignSeat,
  isSeat,
  isSeatOnThisComputer,
  MORANDI_HUE_KEYS,
  seatBackground,
  seatDisplayInfo,
  stateClass,
} from "./graph.js";
import { createHubNoticesController } from "./hub-notices.js";
import { hostIconName, iconEl } from "./icons.js";
import { createInboxSheetController } from "./inbox-sheet.js";
import {
  classifyLineRole,
  createLineDescribeController,
  formatLineHeading,
  LINE_PENDING_NOTE,
  normalizeLineMeta,
  renderLineAboutBar,
} from "./line-describe.js";
import {
  captureConstellationOrbs,
  capturePoolFlipSnapshot,
  captureRailOrbs,
  playPoolFlipAnimation,
  playSpatialOrbFlight,
  renderLineRail,
  resetRailPeek,
} from "./line-rail.js";
import { createMessageFlights, flightLine } from "./message-flight.js";
import {
  applyStatus,
  beginStatusFetch,
  createStatusLiveTracker,
  evictRemovedSeat,
  latestOnly,
  lineRows,
  logParams,
  markSeatLiveTouched,
  reconcileStatusObjects,
  refresher,
  statusView,
} from "./model.js";
import {
  hideOverlaySurface,
  playNotificationChime as playChime,
  showOverlaySurface,
  updateSegmentedSlider,
} from "./motion.js";
import {
  createLostBlock,
  createRefusedNote,
  failedCountStale,
  isSeatHere,
} from "./not-delivered.js";
import {
  evaluateLiveNudges,
  fireBackgroundDesktopNotification,
  fireForYouDesktopNotification,
  getDesktopNotificationPermission,
  isSnoozed,
  makeAlertSeatOpener,
  recordDecisionHistory,
  renderDesktopNotifyHintBar,
  requestDesktopNotificationPermission,
  shouldShowDesktopNotifyHint,
  showLiveNudgeBar,
} from "./notify.js";
import { applyLogRecord, createOpsViewController } from "./ops-view.js";
import { createOverlayController, isOverlaySurface, postNativeOverlay } from "./overlay.js";
import {
  emitTargetRipple,
  initAmbientCanvas,
  initCanvasPanZoom,
  launchSignalPulse,
  markSeats,
  nextTimelineSize,
  parseTimelineSizePref,
  prefersReducedMotion,
  renderConstellationCosmos,
  renderPermissionInspector,
  renderTerritoryCanvas,
  renderTimelineRail,
  renderTriageDock,
  syncTimelineDockSize,
  TIMELINE_SIZE_PREF_KEY,
} from "./overview.js";
import { createPopoversController } from "./popovers.js";
import { createSeatDrawerController } from "./seat-drawer.js";
import { createSeatFormController } from "./seat-form.js";
import { createSeatRebindController } from "./seat-rebind.js";
import { createDrawerStatsBlock, createOpsStatsController } from "./stats-view.js";
import { quoted, textElement, visible } from "./text.js";
import {
  attentionItems,
  buildThreads,
  classifyWebAlertState,
  computeUrgencyLayoutOffsets,
  dryRunDispatch,
  isSystemNoticeThread,
  nextQuietAt,
  normalizeDecisionInbox,
  normalizeWildcardPools,
  resolveSeatUser,
  STATUS_TEXT,
  sharedResourceGraph,
  shouldNudgeInQuietMode,
  taskTreeSummary,
  threadOrder,
  wildcardPrefixesByDevice,
} from "./threads.js";
import { createWakesNote } from "./wakes.js";
import { createHoursController } from "./work-hours.js";

const MAX_LOG_ROWS = 500;
const MSG_FETCH_CONCURRENCY = 4;
const PREF_DEFAULT_VIEW = "batolin.ui.defaultView";
const PREF_QUIET_MODE = "batolin.ui.quietMode";
const PREF_NOTIFY = "batolin.ui.notifyPrefs";
const PREF_DESKTOP_NOTIFY_HINT_DISMISSED = "batolin.ui.desktopNotifyHintDismissed";
const PREF_OFFSETS_PREFIX = "batolin.ui.offsets.";
const PREF_COSMOS_POS = "batolin.ui.cosmos.pos.v1";
const PREF_ARCHIVED_PREFIX = "batolin.ui.archived.";
const PREF_SEEN_NUDGES_PREFIX = "batolin.ui.seenNudges.";

/** @param {Record<string, unknown> | null | undefined} rules */
function hubOfRules(rules) {
  const star = rules?.["star"];
  return star !== null &&
    typeof star === "object" &&
    typeof (/** @type {any} */ (star).hub) === "string"
    ? /** @type {any} */ (star).hub
    : null;
}

/** @param {string} id */
function el(id) {
  return /** @type {HTMLElement} */ (document.getElementById(id));
}

/** @param {string} tag @param {unknown} text @param {{ multiline?: boolean, className?: string }} [o] */
const t = (tag, text, o) => textElement(document, tag, text, o);

/** @param {KeyboardEvent} e */
function isImeComposing(e) {
  return e.isComposing || e.keyCode === 229;
}

/** @param {EventTarget | null} target */
function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function captureFocusTarget() {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/** @param {HTMLElement | null} node */
function restoreFocusTarget(node) {
  if (node?.isConnected) node.focus({ preventScroll: true });
}

/** @param {string} key */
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
    // Ignore storage unavailability.
  }
}

/** @param {string} key @returns {Set<string>} */
function readSetPref(key) {
  const raw = readPref(key);
  if (!raw) return new Set();
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x) => typeof x === "string")) : new Set();
  } catch {
    return new Set();
  }
}

function loadNotifyPrefs() {
  const raw = readPref(PREF_NOTIFY);
  if (!raw) return { sound: true, desktop: false, forYouDesktop: false, sla: true };
  try {
    const p = JSON.parse(raw);
    return {
      sound: p.sound !== false,
      desktop: p.desktop === true,
      forYouDesktop: p.forYouDesktop === true,
      sla: p.sla !== false,
    };
  } catch {
    return { sound: true, desktop: false, forYouDesktop: false, sla: true };
  }
}

/** @returns {"now" | "collab"} */
function loadDefaultView() {
  return readPref(PREF_DEFAULT_VIEW) === "collab" ? "collab" : "now";
}

/** @returns {Map<string, { x: number, y: number }>} */
function loadCosmosPositions() {
  const raw = readPref(PREF_COSMOS_POS);
  /** @type {Map<string, { x: number, y: number }>} */
  const out = new Map();
  if (!raw) return out;
  try {
    const parsed = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed)) {
        if (
          v !== null &&
          typeof v === "object" &&
          typeof (/** @type {any} */ (v).x) === "number" &&
          typeof (/** @type {any} */ (v).y) === "number" &&
          Number.isFinite(/** @type {any} */ (v).x) &&
          Number.isFinite(/** @type {any} */ (v).y)
        ) {
          out.set(k, {
            x: Math.round(/** @type {any} */ (v).x),
            y: Math.round(/** @type {any} */ (v).y),
          });
        }
      }
    }
  } catch {
    // Ignore malformed session position cache.
  }
  return out;
}

/** @param {Map<string, { x: number, y: number }>} posMap */
function persistCosmosPositions(posMap) {
  /** @type {Record<string, { x: number, y: number }>} */
  const obj = {};
  for (const [k, v] of posMap) {
    obj[k] = { x: Math.round(v.x), y: Math.round(v.y) };
  }
  writePref(PREF_COSMOS_POS, JSON.stringify(obj));
}

/** @param {number} bytes */
function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** @param {ClipboardEvent} e @returns {File[]} */
function extractClipboardFiles(e) {
  /** @type {File[]} */
  const out = [];
  const items = e.clipboardData?.items;
  if (items !== undefined) {
    for (const item of items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f !== null) out.push(f);
      }
    }
  }
  return out;
}

/** @param {File} file @param {boolean} isImage */
function normalizeAttachmentName(file, isImage) {
  return file.name || (isImage ? `image-${Date.now()}.png` : `file-${Date.now()}`);
}

/**
 * @typedef {{
 *   line: string,
 *   objects: Map<string, Record<string, unknown>>,
 *   messages: Map<string, import("./threads.js").Envelope>,
 *   threads: Map<string, import("./threads.js").Thread>,
 *   rules: Record<string, unknown> | null,
 *   msgRev: number,
 *   objRev: number,
 *   threadCacheKey: string,
 *   live: import("./model.js").StatusLiveTracker,
 * }} LineSnapshot
 */

/**
 * Ensures `allLines` holds a snapshot entry for `line`, tracking message/object revisions and the
 * cached `buildThreads` key so untouched lines skip thread rebuilds across draws (#742).
 * @param {Map<string, LineSnapshot>} allLines
 * @param {string} line
 * @returns {LineSnapshot}
 */
export function ensureLineSnapshot(allLines, line) {
  let snap = allLines.get(line);
  if (snap === undefined) {
    snap = {
      line,
      objects: new Map(),
      messages: new Map(),
      threads: new Map(),
      rules: null,
      msgRev: 0,
      objRev: 0,
      threadCacheKey: "",
      live: createStatusLiveTracker(),
    };
    allLines.set(line, snap);
  } else if (!snap.live) {
    snap.live = createStatusLiveTracker();
  }
  return snap;
}

/**
 * Applies a live `board.follow` `status` event for `line`, marking the seat as live-touched so
 * in-flight `status.get` replies never overwrite it (#1207).
 * @param {{
 *   line: string | null,
 *   status: { objects: Map<string, Record<string, unknown>> },
 *   allLines: Map<string, LineSnapshot>,
 * }} targetPage
 * @param {string} line
 * @param {Record<string, unknown>} status
 * @returns {string}
 */
export function applyLiveBoardStatus(targetPage, line, status) {
  const seat = typeof status["seat"] === "string" ? status["seat"] : "";
  if (seat === "") return "";
  const snap = ensureLineSnapshot(targetPage.allLines, line);
  snap.objects.set(seat, status);
  markSeatLiveTouched(snap.live, seat);
  bumpLineObjectsRev(targetPage.allLines, line);
  if (line === targetPage.line) {
    targetPage.status.objects.set(seat, status);
  }
  return seat;
}

/**
 * Returns attention items newly introduced by a post-`synced` live `board.follow` `status` update
 * compared to the seat's previously known state object, so live blockers arriving while line
 * backfill or background `msg.get` queues are still draining are never swallowed as initial
 * baseline (#1315).
 * @param {Record<string, unknown> | null | undefined} prevObj
 * @param {Record<string, unknown>} nextObj
 * @param {{
 *   localDevice: string,
 *   me: string,
 *   priorityOverrides?: ReadonlyMap<string, "P0" | "P1" | "P2">,
 *   localAccounts?: readonly Record<string, unknown>[],
 * }} opts
 * @returns {import("./threads.js").AttentionItem[]}
 */
export function collectNewLiveSeatAlerts(prevObj, nextObj, opts) {
  const seat = typeof nextObj["seat"] === "string" ? nextObj["seat"] : "";
  if (seat === "" || !isSeat(nextObj)) return [];
  const overrides = /** @type {Map<string, "P0" | "P1" | "P2">} */ (
    opts.priorityOverrides ?? new Map()
  );
  const accounts = opts.localAccounts ?? [];
  const nextItems = attentionItems(
    new Map([[seat, nextObj]]),
    new Map(),
    opts.localDevice,
    overrides,
    accounts,
    { skipPersonMessages: true, me: opts.me },
  );
  if (nextItems.length === 0) return [];
  if (prevObj === null || prevObj === undefined || !isSeat(prevObj)) return nextItems;
  const prevItems = attentionItems(
    new Map([[seat, prevObj]]),
    new Map(),
    opts.localDevice,
    overrides,
    accounts,
    { skipPersonMessages: true, me: opts.me },
  );
  const prevKeys = new Set(prevItems.map((it) => it.key));
  return nextItems.filter((it) => !prevKeys.has(it.key));
}

/**
 * Applies a live `board.follow` `gone` event for `(line, seat)`, marking the seat as live-touched
 * so an earlier in-flight `status.get` reply never puts it back (#1207).
 * @param {{
 *   line: string | null,
 *   status: { objects: Map<string, Record<string, unknown>> },
 *   allLines: Map<string, LineSnapshot>,
 * }} targetPage
 * @param {string} line
 * @param {string} seat
 */
export function applyLiveBoardGone(targetPage, line, seat) {
  if (seat === "") return;
  const snap = ensureLineSnapshot(targetPage.allLines, line);
  snap.objects.delete(seat);
  markSeatLiveTouched(snap.live, seat);
  bumpLineObjectsRev(targetPage.allLines, line);
  if (line === targetPage.line) {
    targetPage.status.objects.delete(seat);
  }
}

/**
 * @param {Map<string, LineSnapshot>} allLines
 * @param {string} line
 */
export function bumpLineMessagesRev(allLines, line) {
  const snap = ensureLineSnapshot(allLines, line);
  snap.msgRev += 1;
}

/**
 * @param {Map<string, LineSnapshot>} allLines
 * @param {string} line
 */
export function bumpLineObjectsRev(allLines, line) {
  const snap = ensureLineSnapshot(allLines, line);
  snap.objRev += 1;
}

/**
 * Extracts chronological run-log records from a `log.query` response (`{ events, next }` per spec
 * §4.14, ordered newest-first by `seq`, or a legacy bare array).
 * @param {unknown} raw
 * @returns {Record<string, unknown>[]}
 */
export function logQueryEvents(raw) {
  if (Array.isArray(raw)) {
    return raw.filter((x) => x !== null && typeof x === "object");
  }
  if (raw !== null && typeof raw === "object") {
    const evs = /** @type {Record<string, unknown>} */ (raw)["events"];
    if (Array.isArray(evs)) {
      return evs.filter((x) => x !== null && typeof x === "object").reverse();
    }
  }
  return [];
}

/**
 * Computes a compact structural stamp over the fields of `states` that `buildThreads` reads
 * (`seat`, `state`, and `attention.kind`), so both explicit revision bumps and direct map/object
 * mutations invalidate that line's cached threads while untouched lines skip `buildThreads` (#742).
 * @param {Map<string, Record<string, unknown>>} states
 */
function computeThreadStatesStamp(states) {
  let out = String(states.size);
  for (const [seat, o] of states) {
    const att = /** @type {{ kind?: unknown } | null | undefined} */ (o?.["attention"]);
    const user = o !== undefined && "user" in o ? String(o["user"] ?? "null") : "";
    const dev = o !== undefined && "device_name" in o ? String(o["device_name"] ?? "null") : "";
    const rem = o !== undefined && "remote_reason" in o ? String(o["remote_reason"] ?? "null") : "";
    out += `\0${seat}:${String(o?.["state"] ?? "")}:${String(att?.kind ?? "")}:${user}:${dev}:${rem}`;
  }
  return out;
}

/**
 * Rebuilds `threads` only for lines whose messages, seat states, closed thread IDs, or line
 * `"For you"` question state changed since the last draw (#742).
 * @param {{
 *   line: string | null,
 *   me?: string,
 *   localDevice?: string | null,
 *   messages: Map<string, import("./threads.js").Envelope>,
 *   status: { objects: Map<string, Record<string, unknown>> },
 *   threads: Map<string, import("./threads.js").Thread>,
 *   closedThreads: Set<string>,
 *   allLines: Map<string, LineSnapshot>,
 *   activeThreadCacheKey?: string,
 * }} targetPage
 * @param {(import("./threads.js").ForYouThreadState & { lineStamps?: Map<string, string> }) | null} forYou
 * @param {typeof buildThreads} [buildFn]
 */
export function rebuildAllLineThreads(targetPage, forYou, buildFn = buildThreads) {
  const me = typeof targetPage.me === "string" ? targetPage.me : "";
  const localDevice = typeof targetPage.localDevice === "string" ? targetPage.localDevice : null;
  const closedStamp =
    targetPage.closedThreads.size === 0 ? "" : [...targetPage.closedThreads].sort().join("\0");
  const fallbackFyStamp =
    forYou === null
      ? "null"
      : forYou.lineStamps instanceof Map
        ? null
        : `w:${[...forYou.waitingIds].sort().join(",")}|r:${[...forYou.resolvedIds].sort().join(",")}`;

  /** @param {string} ln */
  const fyStampFor = (ln) => {
    if (forYou === null) return "null";
    if (forYou.lineStamps instanceof Map) return forYou.lineStamps.get(ln) ?? "";
    return fallbackFyStamp ?? "";
  };

  const activeLine = targetPage.line;
  if (activeLine !== null) {
    const activeSnap = ensureLineSnapshot(targetPage.allLines, activeLine);
    const activeKey = [
      activeSnap.msgRev,
      targetPage.messages.size,
      activeSnap.objRev,
      computeThreadStatesStamp(targetPage.status.objects),
      closedStamp,
      fyStampFor(activeLine),
      me,
      localDevice ?? "",
    ].join("§");
    if (targetPage.activeThreadCacheKey !== activeKey) {
      const built = buildFn(targetPage.messages.values(), targetPage.status.objects, {
        closedIds: targetPage.closedThreads,
        forYou,
        me,
        localDevice,
      });
      targetPage.threads = built;
      targetPage.activeThreadCacheKey = activeKey;
      activeSnap.threads = built;
      activeSnap.threadCacheKey = activeKey;
    }
  } else {
    const activeKey = [
      0,
      targetPage.messages.size,
      0,
      computeThreadStatesStamp(targetPage.status.objects),
      closedStamp,
      fallbackFyStamp ?? "",
      me,
      localDevice ?? "",
    ].join("§");
    if (targetPage.activeThreadCacheKey !== activeKey) {
      targetPage.threads = buildFn(targetPage.messages.values(), targetPage.status.objects, {
        closedIds: targetPage.closedThreads,
        forYou,
        me,
        localDevice,
      });
      targetPage.activeThreadCacheKey = activeKey;
    }
  }

  for (const snap of targetPage.allLines.values()) {
    if (snap.line === activeLine) continue;
    const snapKey = [
      snap.msgRev,
      snap.messages.size,
      snap.objRev,
      computeThreadStatesStamp(snap.objects),
      closedStamp,
      fyStampFor(snap.line),
      me,
      localDevice ?? "",
    ].join("§");
    if (snap.threadCacheKey !== snapKey) {
      snap.threads = buildFn(snap.messages.values(), snap.objects, {
        closedIds: targetPage.closedThreads,
        forYou,
        me,
        localDevice,
      });
      snap.threadCacheKey = snapKey;
    }
  }
}

/**
 * Reconciles `line`'s state objects as soon as `status.get` answers — deleting only seat names
 * already present when `status.get` was asked so seats added by the live stream while
 * `status.get` or `log.query` is in flight are never dropped (#729) — and ingests historical
 * `log.query` records when `log.query` finishes.
 * @param {{
 *   page: {
 *     line: string | null,
 *     backfillDone?: boolean,
 *     messages: Map<string, import("./threads.js").Envelope>,
 *     status: { objects: Map<string, Record<string, unknown>> },
 *     threads: Map<string, import("./threads.js").Thread>,
 *     closedThreads: Set<string>,
 *     allLines: Map<string, LineSnapshot>,
 *     activeThreadCacheKey?: string,
 *   },
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   ingestLogRecord: (rec: Record<string, unknown>, line: string, live: boolean) => void,
 *   getForYouThreadState?: () => (import("./threads.js").ForYouThreadState & { lineStamps?: Map<string, string> }) | null,
 *   draw: () => void,
 * }} ctx
 * @param {string} line
 */
export async function backfillLineState(ctx, line) {
  const snap = ensureLineSnapshot(ctx.page.allLines, line);
  const fetchTicket = beginStatusFetch(snap.live);

  const stTask = ctx.ask("status.get", {}, line).then((stRes) => {
    if (stRes?.ok && Array.isArray(stRes.result)) {
      const curSnap = ensureLineSnapshot(ctx.page.allLines, line);
      reconcileStatusObjects(curSnap.objects, stRes.result, fetchTicket);
      if (line === ctx.page.line) {
        reconcileStatusObjects(ctx.page.status.objects, stRes.result, fetchTicket);
      }
      bumpLineObjectsRev(ctx.page.allLines, line);
      rebuildAllLineThreads(ctx.page, ctx.getForYouThreadState?.() ?? null);
      ctx.draw();
    }
  });

  const logTask = ctx.ask("log.query", { limit: 200 }, line).then((logRes) => {
    if (logRes?.ok) {
      for (const rec of logQueryEvents(logRes.result)) {
        ctx.ingestLogRecord(rec, line, false);
      }
    }
  });

  await Promise.all([stTask, logTask]);
  if (line === ctx.page.line) ctx.page.backfillDone = true;
  ctx.draw();
}

/**
 * Builds the `createSeatFormController` options wired in `app.js`, exported so unit tests exercise
 * the real `onSeatRemoved` -> `evictRemovedSeat` eviction path directly (#729).
 * @param {{
 *   page: {
 *     line: string | null,
 *     queueSeat?: string | null,
 *     queueLine?: string | null,
 *     status?: { objects?: Map<string, Record<string, unknown>> },
 *     allLines?: Map<string, { objects?: Map<string, Record<string, unknown>>, objRev?: number }>,
 *     selectedNodes?: Set<string>,
 *   },
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   captureFocusTarget: () => HTMLElement | null,
 *   restoreFocusTarget: (node: HTMLElement | null) => void,
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   loadLines: () => Promise<void> | void,
 *   selectLine: (line: string) => void,
 *   backfillLine: (line: string) => Promise<void> | void,
 *   openSeatDrawer: (seat: string, opts?: { line?: string }) => void,
 *   closeDrawer: () => void,
 *   onAfterSeatRemoved?: (() => void) | undefined,
 *   draw: () => void,
 * }} ctx
 * @returns {Parameters<typeof createSeatFormController>[0]}
 */
export function createAppSeatFormOptions(ctx) {
  return {
    page: ctx.page,
    ask: ctx.ask,
    captureFocusTarget: ctx.captureFocusTarget,
    restoreFocusTarget: ctx.restoreFocusTarget,
    copyText: ctx.copyText,
    showReceipt: ctx.showReceipt,
    onLinesChanged: async () => {
      await ctx.loadLines();
      if (ctx.page.line !== null) void ctx.backfillLine(ctx.page.line);
      ctx.draw();
    },
    onSeatCreated: async (line, seat, _run) => {
      await ctx.loadLines();
      if (ctx.page.line !== line) ctx.selectLine(line);
      await ctx.backfillLine(line);
      ctx.draw();
      ctx.openSeatDrawer(seat, { line });
    },
    onSeatRemoved: (line, seat, stays = false) => {
      if (ctx.page.queueSeat === seat && (ctx.page.queueLine ?? ctx.page.line) === line) {
        ctx.closeDrawer();
      }
      if (evictRemovedSeat(ctx.page, line, seat, stays) && ctx.page.allLines instanceof Map) {
        const snap = ctx.page.allLines.get(line);
        if (snap !== undefined) snap.objRev = (snap.objRev ?? 0) + 1;
      }
      ctx.onAfterSeatRemoved?.();
      if (line !== ctx.page.line) void ctx.backfillLine(line);
      ctx.draw();
    },
  };
}

/** @type {Record<string, number>} */
const PALETTE_STATE_RANK = {
  failed: 0,
  blocked: 1,
  working: 2,
  idle: 3,
  stopped: 4,
};

/**
 * Wraps keyboard selection index cleanly inside `#cmd-palette`.
 * @param {number} current
 * @param {number} delta
 * @param {number} total
 * @returns {number}
 */
export function nextPaletteIndex(current, delta, total) {
  if (total <= 0) return -1;
  const base = current < 0 || current >= total ? 0 : current;
  return (((base + delta) % total) + total) % total;
}

/**
 * Formats `#pal-use-line-btn` label and disabled state naming the viewed line explicitly
 * (since `"default"` itself can be a line name).
 * @param {string | null} viewedLine
 * @param {string | null} currentLine
 * @returns {{ text: string, disabled: boolean, title: string }}
 */
export function formatPaletteDefaultLineButton(viewedLine, currentLine) {
  const title = "Commands without a line in your terminal act on this one";
  if (viewedLine === null || viewedLine === "") {
    return { text: "Make default line", disabled: true, title };
  }
  const safeLine = visible(viewedLine);
  if (viewedLine === currentLine) {
    return { text: `${safeLine} is the default line`, disabled: true, title };
  }
  return { text: `Make ${safeLine} the default line`, disabled: false, title };
}

/**
 * Formats read-only guidance when clicking a rule edge or seat badge in the blueprint view.
 * `batolin rules check` takes no line argument; `batolin rules push <line>` requires the line name.
 * @param {string} line
 * @param {string} role
 * @param {boolean} isShared
 * @returns {string}
 */
export function formatRuleChangeGuidance(line, role, isShared) {
  const safeLine = visible(line);
  if (role === "collaborator") {
    return `Only the line owner can change rules on ${safeLine}.`;
  }
  return isShared
    ? `Rules are read-only here. Edit the rules file for ${safeLine}, then run: batolin rules check (and batolin rules push ${safeLine} to share it).`
    : `Rules are read-only here. Edit the rules file for ${safeLine}, then run: batolin rules check.`;
}

/**
 * Filters and ranks cross-line seats, threads, and lines for `#cmd-palette` (⌘K).
 * When `query` is empty, lists every seat on `activeLine` without truncation (seats needing
 * attention first), followed by urgent seats from other lines (noting `"and N more"` when capped),
 * recent/matching threads, and lines.
 * @param {{
 *   snaps: readonly {
 *     line: string,
 *     objects: Map<string, Record<string, unknown>>,
 *     threads?: Map<string, import("./threads.js").Thread>,
 *   }[],
 *   lineOrder: readonly string[],
 *   activeLine: string | null,
 *   currentLine?: string | null,
 *   lineMeta: Map<string, import("./line-describe.js").LineMeta>,
 *   localDevice: string,
 *   adapters: readonly unknown[],
 *   query: string,
 *   maxSeats?: number,
 *   maxThreads?: number,
 *   maxLines?: number,
 * }} opts
 */
export function buildPaletteEntries(opts) {
  const q = opts.query.trim().toLowerCase();
  const maxLines = opts.maxLines ?? 12;
  const maxThreads = opts.maxThreads ?? (q !== "" ? 10 : 6);
  const currentLine = opts.currentLine ?? null;
  /** @type {Map<string, { line: string, objects: Map<string, Record<string, unknown>>, threads?: Map<string, import("./threads.js").Thread> }>} */
  const snapByLine = new Map();
  for (const snap of opts.snaps) snapByLine.set(snap.line, snap);

  /** @type {{ line: string, lineLabel: string, seat: string, state: string, heading: string, canAttach: boolean, replyBlocked: import("./capabilities.js").ReplyBlockedDescription | null, needsYou: boolean, _rank: number }[]} */
  const rawSeats = [];
  /** @type {{ line: string, lineLabel: string, threadId: string, title: string, status: string, statusLabel: string, _th: import("./threads.js").Thread }[]} */
  const rawThreads = [];
  for (const snap of opts.snaps) {
    const lMeta = opts.lineMeta.get(snap.line) ?? null;
    const lineLabel = formatLineHeading(snap.line, lMeta, { maxTitleChars: 22 });
    for (const o of snap.objects.values()) {
      if (!isSeat(o)) continue;
      const seat = String(o["seat"]);
      const info = seatDisplayInfo(o, seat, opts.localDevice);
      const heading = formatSeatHeading(o, seat, opts.localDevice);
      const hay =
        `${snap.line} ${lMeta?.title ?? ""} ${lMeta?.about ?? ""} ${seat} ${info.title ?? ""} ${info.sessionName ?? ""} ${info.about ?? ""}`.toLowerCase();
      if (q !== "" && !hay.includes(q)) continue;
      const st = stateClass(o["state"]);
      const sig = o["signals"];
      const rawQuestion =
        sig !== null && typeof sig === "object"
          ? /** @type {Record<string, unknown>} */ (sig)["question"]
          : null;
      const hasQuestion =
        typeof rawQuestion === "string" ? rawQuestion.trim() !== "" : rawQuestion != null;
      const startFailed = o["launcher"] === "start_failed";
      const needsYou = st === "failed" || st === "blocked" || startFailed || hasQuestion;
      const rank =
        st === "failed" || startFailed
          ? 0
          : st === "blocked" || hasQuestion
            ? 1
            : (PALETTE_STATE_RANK[st] ?? 5);
      rawSeats.push({
        line: snap.line,
        lineLabel,
        seat,
        state: st,
        heading,
        canAttach: hostCapabilities(o, opts.adapters).canAttach,
        replyBlocked: describeReplyBlocked(o["reply_blocked"]),
        needsYou,
        _rank: rank,
      });
    }
    if (snap.threads instanceof Map) {
      for (const th of snap.threads.values()) {
        if (th.parent !== null || isSystemNoticeThread(th)) continue;
        const statusLabel = STATUS_TEXT[th.status] ?? th.status;
        const msgText = q !== "" ? th.messages.map((m) => m.body).join(" ") : "";
        const hay =
          `${snap.line} ${lMeta?.title ?? ""} ${th.title} ${th.participants.join(" ")} ${th.status} ${statusLabel} ${msgText}`.toLowerCase();
        if (q !== "" && !hay.includes(q)) continue;
        rawThreads.push({
          line: snap.line,
          lineLabel,
          threadId: th.id,
          title: th.title,
          status: th.status,
          statusLabel,
          _th: th,
        });
      }
    }
  }
  rawSeats.sort((a, b) => {
    const aCur = a.line === opts.activeLine ? 0 : 1;
    const bCur = b.line === opts.activeLine ? 0 : 1;
    if (aCur !== bCur) return aCur - bCur;
    if (a._rank !== b._rank) return a._rank - b._rank;
    return a.line.localeCompare(b.line) || a.seat.localeCompare(b.seat);
  });
  const allSeats = rawSeats.map(({ _rank: _r, ...rest }) => rest);
  /** @type {typeof allSeats} */
  let seats;
  if (typeof opts.maxSeats === "number") {
    seats = allSeats.slice(0, opts.maxSeats);
  } else if (q === "") {
    const activeSeats = allSeats.filter((s) => s.line === opts.activeLine);
    const otherSeats = allSeats.filter((s) => s.line !== opts.activeLine);
    const otherCap = Math.max(4, 12 - activeSeats.length);
    seats = [...activeSeats, ...otherSeats.slice(0, otherCap)];
  } else {
    seats = allSeats.slice(0, 24);
  }
  const moreSeatsCount = Math.max(0, allSeats.length - seats.length);
  const activeSeatTotal = allSeats.filter((s) => s.line === opts.activeLine).length;
  const activeSeatShown = seats.filter((s) => s.line === opts.activeLine).length;
  const moreSeatsOtherLinesOnly = q === "" && activeSeatShown === activeSeatTotal;

  rawThreads.sort((a, b) => {
    const aCur = a.line === opts.activeLine ? 0 : 1;
    const bCur = b.line === opts.activeLine ? 0 : 1;
    if (aCur !== bCur) return aCur - bCur;
    return threadOrder(a._th, b._th);
  });
  const allThreads = rawThreads.map(({ _th: _t, ...rest }) => rest);
  const threads = allThreads.slice(0, maxThreads);
  const moreThreadsCount = Math.max(0, allThreads.length - threads.length);

  const allLineNames = opts.lineOrder.length > 0 ? [...opts.lineOrder] : [...snapByLine.keys()];
  /** @type {{ line: string, lineLabel: string, seatCount: number, isViewing: boolean, isCurrent: boolean }[]} */
  const lines = [];
  if (q !== "" || allLineNames.length > 1) {
    for (const ln of allLineNames) {
      const lMeta = opts.lineMeta.get(ln) ?? null;
      const hay = `${ln} ${lMeta?.title ?? ""} ${lMeta?.about ?? ""}`.toLowerCase();
      if (q !== "" && !hay.includes(q)) continue;
      const snap = snapByLine.get(ln);
      let seatCount = 0;
      if (snap !== undefined) {
        for (const o of snap.objects.values()) {
          if (isSeat(o)) seatCount += 1;
        }
      }
      lines.push({
        line: ln,
        lineLabel: formatLineHeading(ln, lMeta, { maxTitleChars: 28 }),
        seatCount,
        isViewing: ln === opts.activeLine,
        isCurrent: ln === currentLine,
      });
    }
    lines.sort((a, b) => {
      if (lines.length > maxLines) {
        const aPin = a.isCurrent || a.isViewing ? 0 : 1;
        const bPin = b.isCurrent || b.isViewing ? 0 : 1;
        if (aPin !== bPin) return aPin - bPin;
      }
      if (a.isViewing !== b.isViewing) return a.isViewing ? 1 : -1;
      return a.line.localeCompare(b.line);
    });
  }

  return {
    seats,
    moreSeatsCount,
    moreSeatsOtherLinesOnly,
    threads,
    moreThreadsCount,
    lines: lines.slice(0, maxLines),
  };
}

const MAX_DELIVERY_STATUS_ENTRIES = 900;
const MAX_SNAP_MESSAGES = 2400;
const TRIM_SNAP_MESSAGES_TO = 1800;

/**
 * Inserts `(key, value)` into `map` and evicts oldest FIFO entries past `maxSize`.
 * @template K, V
 * @param {Map<K, V>} map
 * @param {K} key
 * @param {V} value
 * @param {number} [maxSize]
 */
function setBoundedMap(map, key, value, maxSize = MAX_DELIVERY_STATUS_ENTRIES) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/**
 * Bounds `turnEndedMessages` (`Map<messageId, ...>`) to `MAX_DELIVERY_STATUS_ENTRIES` FIFO.
 * @param {Map<string, unknown>} map
 */
function trimTurnEndedStore(map) {
  while (map.size > MAX_DELIVERY_STATUS_ENTRIES) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/**
 * Evicts oldest completed/unreferenced messages when a line snapshot grows past `MAX_SNAP_MESSAGES`,
 * pinning every message belonging to an `active` or `needs_you` thread so live causal chains stay intact.
 * @param {{ messages: Map<string, import("./threads.js").Envelope>, threads: Map<string, import("./threads.js").Thread> }} snap
 */
function trimLineMessagesIfNeeded(snap) {
  if (snap.messages.size <= MAX_SNAP_MESSAGES) return false;
  /** @type {Set<string>} */
  const pinned = new Set();
  for (const th of snap.threads.values()) {
    if (th.status === "active" || th.status === "needs_you") {
      pinned.add(th.id);
      for (const m of th.messages) pinned.add(m.id);
    }
  }
  let removed = false;
  for (const msgId of snap.messages.keys()) {
    if (snap.messages.size <= TRIM_SNAP_MESSAGES_TO) break;
    if (pinned.has(msgId)) continue;
    snap.messages.delete(msgId);
    removed = true;
  }
  return removed;
}

function startBrowserApp() {
  const page = {
    credential: "",
    over: false,
    connected: false,
    /** @type {WebSocket | null} */
    ws: null,
    wsFailCount: 0,
    nextId: 1,
    capabilities: parseUiInfo(null),
    initialUiVersion: "",
    versionRefreshNotified: false,
    /** @type {string | null} */
    current: null,
    /** @type {string | null} */
    line: null,
    /** @type {string[]} */
    lineOrder: [],
    /** @type {Map<string, import("./line-describe.js").LineMeta>} */
    lineMeta: new Map(),
    /** @type {Map<string, import("./line-describe.js").LineRole>} */
    lineRoles: new Map(),
    /** @type {Map<string, LineSnapshot>} */
    allLines: new Map(),
    activeThreadCacheKey: "",
    /** @type {Map<string, Set<string>>} */
    primarySeats: new Map(),
    /** @type {Record<string, unknown> | null} */
    localRawStatus: null,
    localDevice: "local",
    me: "operator",
    status: statusView(),
    /** @type {Record<string, unknown> | null} */
    rules: null,
    /** @type {Map<string, Set<string>>} */
    cannotAnswerByLine: new Map(),
    /** @type {Map<string, string>} */
    replyBlockedCauses: new Map(),
    /** @type {Map<string, { messageId: string, line: string, seat: string | null, reason: string, ts: string }>} */
    rejectedMessages: new Map(),
    /** @type {Map<string, { messageId: string, line: string, seat: string | null, ts: string }>} */
    handedMessages: new Map(),
    /** @type {import("./capabilities.js").TurnEndedStore} */
    turnEndedMessages: new Map(),
    /** @type {string | null} */
    sendingUnavailableReason: null,
    rulesRev: 0,
    rulesSourceHeading: "",
    rulesRawJson: "",
    rulesEditText: "",
    rulesEditing: false,
    /** @type {{ host?: string, config_dir?: string, default?: boolean, hook?: string, sessions?: string | number, label?: string | null, account_label?: string | null, account_ref?: string | null, quota?: unknown }[]} */
    rawAccountsList: [],
    /** @type {{ host: string, config_dir?: string, hook?: string }[]} */
    localAccounts: [],
    /** @type {{ level: string, code: string, message: string }[]} */
    doctorWarnings: [],
    /** @type {Map<string, import("./threads.js").Envelope>} */
    messages: new Map(),
    /** @type {Map<string, import("./threads.js").Thread>} */
    threads: new Map(),
    /** @type {Set<string>} */
    closedThreads: new Set(),
    /** @type {Set<string>} */
    seenPairs: new Set(),
    /** @type {import("./threads.js").DecisionInbox} */
    inbox: { rev: null, proposals: [], joins: [] },
    forYouSupported: false,
    /** @type {{ unread: number, questions: number } | null} */
    forYouCounts: null,
    /** @type {any} */
    activeProposal: null,
    /** @type {import("./threads.js").DecisionJoin | null} */
    activeJoin: null,
    /** @type {any} */
    activeDecision: null,
    decisionCtxExpanded: false,
    /** @type {Map<string, "P0" | "P1" | "P2">} */
    priorityOverrides: new Map(),
    /** @type {Map<string, number>} */
    snoozedUntil: new Map(),
    /** @type {import("./notify.js").DecisionHistoryEntry[]} */
    decisionHistory: [],
    historyPopoverOpen: false,
    notifyPopoverOpen: false,
    bgPopoverOpen: false,
    hoursPopoverOpen: false,
    notifyPrefs: loadNotifyPrefs(),
    desktopNotifyHintDismissed: readPref(PREF_DESKTOP_NOTIFY_HINT_DISMISSED) === "1",
    desktopNotifyHintTriggered: false,
    desktopNotifyHintRequesting: false,
    quietMode: readPref(PREF_QUIET_MODE) === "1",
    liveNudgeState: { liveNudgeTimer: 0, liveNudgeSeq: 0 },
    /** @type {Set<string>} */
    seenNudgeKeys: new Set(),
    seenNudgesSeeded: false,
    /** @type {Set<string>} */
    seenBoardNeedKeys: new Set(),
    seenBoardNeedsSeeded: false,
    /** @type {Set<string>} */
    boardSyncedLines: new Set(),
    /** @type {Set<string>} */
    pendingLiveAlertKeys: new Set(),
    /** @type {Set<string>} */
    pendingLiveBoardNeedKeys: new Set(),
    pendingLineSnapshots: 0,
    boardFollowingReceived: false,
    backfillDone: false,
    lineActivatedAt: Date.now(),
    /** @type {number | null} */
    boardId: null,
    /** @type {number | null} */
    localFollowId: null,
    /** @type {number | null} */
    statusId: null,
    /** @type {number | null} */
    logId: null,
    /** @type {number | null} */
    watchId: null,
    /** @type {number | null} */
    transcriptId: null,
    /** @type {string | null} */
    transcriptSeat: null,
    /** @type {import("./graph.js").TranscriptItem[]} */
    transcriptEntries: [],
    /** @type {{ code: string, message?: string } | null} */
    transcriptError: null,
    /** @type {"all" | "chat" | "tools"} */
    transcriptFilter: "chat",
    filters: { seat: "", subject: "" },
    /** @type {string | null} */
    queueSeat: null,
    /** @type {string | null} */
    queueLine: null,
    /** @type {number | null} */
    inboxExpiryTimer: null,
    /** @type {string | null} */
    boardEndReason: null,
    /** @type {"overview" | "transcript"} */
    drawerTab: "overview",
    /** @type {ReturnType<typeof refresher> | null} */
    queueRefresh: null,
    queueTickets: latestOnly(),
    /** @type {"now" | "collab" | "dev"} */
    view: loadDefaultView(),
    /** @type {"now" | "collab"} */
    defaultView: loadDefaultView(),
    entryMode: false,
    constellationMode: !isOverlaySurface,
    boardThreadsOpen: false,
    /** @type {number | null} */
    boardThreadsWidth: parseBoardThreadsWidthPref(
      readPref(BOARD_THREADS_WIDTH_PREF_KEY),
      typeof window !== "undefined" ? window.innerWidth : 1440,
    ),
    boardThreadsExpanded: readPref(BOARD_THREADS_EXPANDED_PREF_KEY) === "1",
    /** @type {"list" | "detail"} */
    boardThreadsMobilePane: "list",
    paletteOpen: false,
    paletteQuery: "",
    paletteActiveIndex: 0,
    /** @type {"pan" | "select"} */
    canvasTool: "pan",
    /** @type {"flow" | "perm"} */
    canvasLens: "flow",
    permActor: "__person__",
    permDryTarget: "",
    /** @type {string[]} */
    permActorMembers: [],
    /** @type {"passive" | "turn" | "now"} */
    permDryTier: "turn",
    /** @type {"allow" | "warn" | "deny" | null} */
    permDryVerdict: null,
    /** @type {Map<string, { dx: number, dy: number }>} */
    cosmosOffsets: new Map(),
    /** @type {Map<string, { x: number, y: number }>} */
    cosmosPositions: loadCosmosPositions(),
    /** @type {string | null} */
    cosmosFocusKey: null,
    lineRailExpanded: false,
    pendingRailAnimateBus: false,
    showRules: true,
    activeOnly: false,
    showMiniMap: true,
    triageOpen: false,
    triageFocusForYou: false,
    /** @type {"all" | "for_you" | "attention" | "account"} */
    triageTab: "all",
    /** @type {"all" | "needs" | "mine"} */
    timelineFilter: "all",
    /** @type {"normal" | "compact" | "expanded"} */
    timelineSize: parseTimelineSizePref(readPref(TIMELINE_SIZE_PREF_KEY)),
    /** @type {string | null} */
    highlightedThread: null,
    /** @type {string | null} */
    highlightAccount: null,
    /** @type {Set<string>} */
    selectedNodes: new Set(),
    /** Per-line expanded wildcard pool keys (`line -> Set<poolKey>`). @type {Map<string, Set<string>>} */
    expandedPoolsByLine: new Map(),
    /** @type {Map<string, "blackbox" | "transparent">} */
    collabVisibility: new Map(),
    /** @type {Map<string, Map<string, { dx: number, dy: number }>>} */
    offsetsByLine: new Map(),
    /** @type {Set<string>} */
    archivedAlerts: new Set(),
    /** @type {string | null} */
    selectedThread: null,
    selectedExplicit: false,
    collabSearch: "",
    /** @type {"all" | "needs_you" | "active" | "done"} */
    collabStatus: "all",
    /** @type {{ id: string, line: string }[]} */
    msgFetchQueue: [],
    /** @type {Set<string>} */
    msgFetching: new Set(),
    msgFetchActive: 0,
    lastLayout: /** @type {import("./graph.js").TerritoryLayout | null} */ (null),
    receiptTimer: 0,
  };

  /** @type {ReturnType<typeof initAmbientCanvas> | null} */
  let ambient = null;
  /** @type {ReturnType<typeof initCanvasPanZoom> | null} */
  let panZoom = null;
  let drawPending = false;
  let cameraInteracting = false;

  /** Messages seen going from seat to seat, on the board that is seen now (message-flight.js). */
  const flights = createMessageFlights({
    follow: (line) => {
      const id = page.nextId++;
      return sendWs({ follow: "log.follow", id, params: {}, line }) ? id : null;
    },
    unfollow: (id) => void sendWs({ unfollow: id }),
    sent: (from, to, ts) => {
      const line = page.line ?? "";
      const sent = sentOn.get(line) ?? new Map();
      sentOn.set(line, sent.set(`${from}->${to}`, { from, to, ts }));
      draw();
    },
    fly: (f, onLanded) => {
      const line = () => flowLine(f.from, f.to);
      const tone = f.urgent ? "gold" : "blue";
      if (!prefersReducedMotion()) {
        launchSignalPulse(fxLayer(), line, { tone, count: f.count, onLanded });
        return;
      }
      if (line() !== null) markSeats(fxLayer(), page.lastLayout, [f.from, f.to], tone);
      onLanded();
    },
    ripple: (seat, urgent) => {
      const tone = urgent ? "gold" : "blue";
      if (prefersReducedMotion()) markSeats(fxLayer(), page.lastLayout, [seat], tone);
      else emitTargetRipple(fxLayer(), page.lastLayout, seat, tone);
    },
    clear: () => fxLayer()?.replaceChildren(),
  });
  const fxLayer = () =>
    /** @type {SVGElement | null} */ (
      /** @type {unknown} */ (document.getElementById("canvas-fx-layer"))
    );
  /**
   * The last message of each pair told of just now, by line: the line between them is drawn at once,
   * before the message itself is fetched.
   * @type {Map<string, Map<string, { from: string, to: string, ts: number }>>}
   */
  const sentOn = new Map();
  /** The single merged line between two cards on the board now, forward or reverse (#1149). @param {string} from @param {string} to */
  const flowLine = (from, to) => {
    const fwd = /** @type {SVGPathElement | null} */ (
      document.querySelector(
        `#territory-graph .t-flow[data-from="${CSS.escape(from)}"][data-to="${CSS.escape(to)}"]`,
      )
    );
    if (fwd !== null) return { path: fwd, reverse: false };
    const rev = /** @type {SVGPathElement | null} */ (
      document.querySelector(
        `#territory-graph .t-flow[data-from="${CSS.escape(to)}"][data-to="${CSS.escape(from)}"]`,
      )
    );
    return rev !== null ? { path: rev, reverse: true } : null;
  };
  let quietTimer = 0;
  /** Draws the board again when the next line on it is to fade. */
  function drawWhenQuiet() {
    clearTimeout(quietTimer);
    const at = nextQuietAt(page.lastLayout?.flowPaths ?? [], Date.now());
    if (at !== null) quietTimer = window.setTimeout(draw, at - Date.now() + 20);
  }
  let occludedDirty = false;
  const isWindowOccluded = () =>
    !isOverlaySurface && document.documentElement.dataset["batolinOccluded"] === "1";

  function syncTopNotesClasses() {
    const topNotesEl = document.querySelector(".top-notes");
    if (topNotesEl === null) return;
    let hasAny = false;
    for (const child of topNotesEl.children) {
      if (child instanceof HTMLElement && !child.hidden) {
        hasAny = true;
        break;
      }
    }
    topNotesEl.classList.toggle("has-notes", hasAny);
    topNotesEl.classList.toggle("is-board-active", page.view === "now");
  }

  const syncFlights = () =>
    flights.sync(isOverlaySurface ? null : flightLine(page, document.hidden || isWindowOccluded()));
  const handleVisibilityChange = () => {
    syncFlights();
    if (!document.hidden) {
      syncDesktopNotifyHint();
      if (page.notifyPopoverOpen) popoversCtrl.renderNotifyPopover();
    }
    if (!isWindowOccluded()) {
      if (occludedDirty) {
        occludedDirty = false;
        draw();
      }
      if (page.queueSeat !== null) {
        void drawerCtrl.loadQueue();
      }
    }
  };
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("batolin:visibility", handleVisibilityChange);

  function draw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(() => {
      drawPending = false;
      renderAll();
      syncFlights();
      drawWhenQuiet();
    });
  }

  /** @param {string} text @param {string} [tone] */
  function say(text, tone = "") {
    const s = el("status");
    s.textContent = visible(text);
    s.className = `conn${tone ? ` ${tone}` : ""}`;
  }

  /** @param {string} text */
  function end(text) {
    page.over = true;
    page.ws?.close();
    say(text, "off");
  }

  /**
   * Sends a single 0034 API request via `POST api`.
   * A 403 `session` error ends the session; a 403 `not_listed` is returned to the caller as an error.
   * @param {string} op
   * @param {Record<string, unknown>} [params]
   * @param {string | null} [line]
   */
  async function ask(op, params = {}, line = null) {
    const r = await call((u, o) => fetch(u, o), page.credential, op, params, line);
    if (!r.ok && r.status === 403 && r.error.code === "session") {
      end(PROBLEM_TEXT.forbidden);
    }
    return r;
  }

  /** @param {Record<string, unknown>} frame */
  function sendWs(frame) {
    if (page.ws === null || page.ws.readyState !== WebSocket.OPEN) return false;
    page.ws.send(JSON.stringify(frame));
    return true;
  }

  /** @param {HTMLElement} target @param {{ ok: false, error: { code: string, message?: string } }} r */
  function showError(target, r) {
    target.replaceChildren(
      t("p", `${r.error.code}${r.error.message ? `: ${r.error.message}` : ""}`, {
        className: "error",
      }),
    );
  }

  /** @param {string} msg @param {boolean} [isError] */
  function showReceipt(msg, isError = false) {
    const box = el("now-receipt");
    clearTimeout(page.receiptTimer);
    box.hidden = false;
    box.className = `toast-receipt${isError ? " is-error" : ""}`;
    box.textContent = visible(msg);
    page.receiptTimer = window.setTimeout(
      () => {
        box.hidden = true;
      },
      isError ? 5200 : 3200,
    );
  }

  /** @param {string} text @param {HTMLElement | null} [btn] */
  function copyText(text, btn = null) {
    postNativeOverlay({ type: "copy", text });
    void navigator.clipboard?.writeText(text).catch(() => {});
    if (btn !== null) {
      const prev = btn.textContent;
      btn.textContent = "Copied";
      window.setTimeout(() => {
        if (btn.textContent === "Copied") btn.textContent = prev;
      }, 1100);
    }
  }

  /** @param {string | null} line */
  function currentNodeOffsets(line = page.line) {
    const ln = line ?? "default";
    let map = page.offsetsByLine.get(ln);
    if (map === undefined) {
      map = new Map();
      const raw = readPref(`${PREF_OFFSETS_PREFIX}${ln}`);
      if (raw) {
        try {
          const obj = JSON.parse(raw);
          if (obj && typeof obj === "object") {
            for (const [k, v] of Object.entries(obj)) {
              if (
                v &&
                typeof v === "object" &&
                typeof v.dx === "number" &&
                typeof v.dy === "number"
              ) {
                map.set(k, { dx: v.dx, dy: v.dy });
              }
            }
          }
        } catch {
          // Ignore invalid stored offsets.
        }
      }
      page.offsetsByLine.set(ln, map);
    }
    return map;
  }

  function persistNodeOffsets() {
    if (page.line === null) return;
    const map = currentNodeOffsets(page.line);
    writePref(`${PREF_OFFSETS_PREFIX}${page.line}`, JSON.stringify(Object.fromEntries(map)));
  }

  /** @param {Record<string, unknown>} patch */
  function saveNotifyPrefs(patch) {
    page.notifyPrefs = { ...page.notifyPrefs, ...patch };
    writePref(PREF_NOTIFY, JSON.stringify(page.notifyPrefs));
    if (Object.hasOwn(patch, "desktop") || Object.hasOwn(patch, "forYouDesktop")) {
      syncDesktopNotifyHint();
    }
  }

  function dismissDesktopNotifyHint() {
    page.desktopNotifyHintDismissed = true;
    page.desktopNotifyHintTriggered = false;
    page.desktopNotifyHintRequesting = false;
    writePref(PREF_DESKTOP_NOTIFY_HINT_DISMISSED, "1");
    syncDesktopNotifyHint();
  }

  function syncDesktopNotifyHint() {
    const canShow = shouldShowDesktopNotifyHint({
      isOverlay: isOverlaySurface,
      desktopEnabled: Boolean(page.notifyPrefs.desktop),
      forYouDesktopEnabled: Boolean(page.notifyPrefs.forYouDesktop),
      dismissed: page.desktopNotifyHintDismissed,
    });
    if (!canShow) {
      if (
        (page.notifyPrefs.desktop || page.notifyPrefs.forYouDesktop) &&
        !page.desktopNotifyHintDismissed
      ) {
        page.desktopNotifyHintDismissed = true;
        writePref(PREF_DESKTOP_NOTIFY_HINT_DISMISSED, "1");
      }
      page.desktopNotifyHintTriggered = false;
      page.desktopNotifyHintRequesting = false;
    }
    renderDesktopNotifyHintBar({
      el: document.getElementById("desktop-notify-hint"),
      visible: canShow && page.desktopNotifyHintTriggered,
      requesting: page.desktopNotifyHintRequesting,
      onEnable: () => void enableDesktopNotificationsFromHint(),
      onDismiss: dismissDesktopNotifyHint,
    });
  }

  function maybeTriggerDesktopNotifyHint() {
    if (page.desktopNotifyHintTriggered || page.desktopNotifyHintDismissed) {
      syncDesktopNotifyHint();
      return;
    }
    if (
      shouldShowDesktopNotifyHint({
        isOverlay: isOverlaySurface,
        desktopEnabled: Boolean(page.notifyPrefs.desktop),
        forYouDesktopEnabled: Boolean(page.notifyPrefs.forYouDesktop),
        dismissed: page.desktopNotifyHintDismissed,
      })
    ) {
      page.desktopNotifyHintTriggered = true;
      syncDesktopNotifyHint();
    }
  }

  async function enableDesktopNotificationsFromHint() {
    if (page.desktopNotifyHintRequesting) return;
    const current = getDesktopNotificationPermission();
    if (current === "unsupported" || current === "denied") {
      dismissDesktopNotifyHint();
      if (page.notifyPopoverOpen) popoversCtrl.renderNotifyPopover();
      return;
    }
    if (current === "granted") {
      saveNotifyPrefs({ desktop: true, forYouDesktop: true });
      dismissDesktopNotifyHint();
      if (page.notifyPopoverOpen) popoversCtrl.renderNotifyPopover();
      showReceipt("Desktop notifications turned on");
      return;
    }
    page.desktopNotifyHintRequesting = true;
    syncDesktopNotifyHint();
    const res = await requestDesktopNotificationPermission();
    page.desktopNotifyHintRequesting = false;
    if (res === "granted") {
      saveNotifyPrefs({ desktop: true, forYouDesktop: true });
      dismissDesktopNotifyHint();
      if (page.notifyPopoverOpen) popoversCtrl.renderNotifyPopover();
      showReceipt("Desktop notifications turned on");
    } else if (res === "denied") {
      saveNotifyPrefs({ desktop: false, forYouDesktop: false });
      dismissDesktopNotifyHint();
      if (page.notifyPopoverOpen) popoversCtrl.renderNotifyPopover();
      showReceipt(
        "Browser blocked notifications for this site. Allow them in browser site settings.",
        true,
      );
    } else {
      dismissDesktopNotifyHint();
      if (page.notifyPopoverOpen) popoversCtrl.renderNotifyPopover();
    }
  }

  /** @param {boolean} urgent */
  function playNotificationChime(urgent) {
    playChime(urgent, page.notifyPrefs.sound && !page.quietMode);
  }

  /** @param {boolean} enabled */
  function setQuietMode(enabled) {
    page.quietMode = enabled;
    writePref(PREF_QUIET_MODE, enabled ? "1" : "0");
    const btn = el("quiet-toggle-btn");
    btn.classList.toggle("is-on", enabled);
    btn.setAttribute("aria-pressed", String(enabled));
    postNativeOverlay({ type: "quietMode", enabled });
    draw();
  }

  function effectiveHiddenAlertKeys(nowMs = Date.now()) {
    const merged = new Set(page.archivedAlerts);
    for (const [k] of page.snoozedUntil) {
      if (isSnoozed(page.snoozedUntil, k, nowMs)) merged.add(k);
    }
    return merged;
  }

  function scheduleInboxExpiryTimer() {
    if (page.inboxExpiryTimer !== null) {
      window.clearTimeout(page.inboxExpiryTimer);
      page.inboxExpiryTimer = null;
    }
    const nowMs = Date.now();
    let soonest = Number.POSITIVE_INFINITY;
    for (const p of page.inbox.proposals) {
      if (
        typeof p.expires_at_ms === "number" &&
        p.expires_at_ms > nowMs &&
        p.expires_at_ms < soonest
      ) {
        soonest = p.expires_at_ms;
      }
    }
    if (!Number.isFinite(soonest)) return;
    const delay = Math.min(60_000, Math.max(50, soonest - nowMs + 25));
    page.inboxExpiryTimer = window.setTimeout(() => {
      page.inboxExpiryTimer = null;
      draw();
      scheduleInboxExpiryTimer();
    }, delay);
  }

  /** @param {import("./threads.js").DecisionInbox} nextInbox */
  function applyDecisionInbox(nextInbox) {
    page.inbox = nextInbox;
    scheduleInboxExpiryTimer();
  }

  function visibleDecisionInbox() {
    const nowMs = Date.now();
    return {
      rev: page.inbox.rev,
      proposals: page.inbox.proposals.filter((p) => {
        if (typeof p.expires_at_ms === "number" && p.expires_at_ms <= nowMs) return false;
        return !isSnoozed(page.snoozedUntil, `proposal|${p.proposal_id}`, nowMs);
      }),
      joins: page.inbox.joins.filter(
        (j) => !isSnoozed(page.snoozedUntil, `join|${j.index}`, nowMs),
      ),
    };
  }

  /** @param {string} line */
  function ensureLineSnap(line) {
    return ensureLineSnapshot(page.allLines, line);
  }

  function collectAllLineSnapshots() {
    /** @type {{ line: string, objects: Map<string, Record<string, unknown>>, threads: Map<string, import("./threads.js").Thread>, rules: Record<string, unknown> | null }[]} */
    const out = [];
    const names = page.lineOrder.length > 0 ? page.lineOrder : page.line ? [page.line] : [];
    for (const ln of names) {
      if (ln === page.line) {
        out.push({
          line: ln,
          objects: page.status.objects,
          threads: page.threads,
          rules: page.rules,
        });
      } else {
        const snap = page.allLines.get(ln);
        if (snap !== undefined) {
          out.push({
            line: ln,
            objects: snap.objects,
            threads: snap.threads,
            rules: snap.rules,
          });
        }
      }
    }
    return out;
  }

  function collectLiveQuotaAccounts() {
    return [
      ...(Array.isArray(page.localRawStatus?.["accounts"])
        ? /** @type {Record<string, unknown>[]} */ (page.localRawStatus["accounts"])
        : []),
      ...(Array.isArray(page.localRawStatus?.["remote_accounts"])
        ? /** @type {Record<string, unknown>[]} */ (page.localRawStatus["remote_accounts"])
        : []),
    ];
  }

  function collectOtherLineBlockers() {
    const nowMs = Date.now();
    const liveAccounts = collectLiveQuotaAccounts();
    /** @type {{ line: string, seat: string, kind: string, detail: string }[]} */
    const out = [];
    for (const snap of collectAllLineSnapshots()) {
      if (snap.line === page.line) continue;
      const archived = readSetPref(`${PREF_ARCHIVED_PREFIX}${snap.line}`);
      const items = attentionItems(
        snap.objects,
        snap.threads,
        page.localDevice,
        page.priorityOverrides,
        liveAccounts,
        { skipPersonMessages: page.forYouSupported, me: page.me },
      ).filter((it) => !archived.has(it.key) && !isSnoozed(page.snoozedUntil, it.key, nowMs));
      for (const it of items) {
        out.push({
          line: snap.line,
          seat: it.seat ?? it.badge,
          kind: it.kind,
          detail: it.detail || it.title,
        });
      }
    }
    return out;
  }

  async function refreshInbox() {
    if (!page.connected || !page.capabilities.supportsApiV1) return;
    const [pRes, jRes] = await Promise.all([ask("proposals.list"), ask("joins.list")]);
    if (!pRes.ok && pRes.error.code === "not_lan") {
      applyDecisionInbox({ rev: null, proposals: [], joins: [] });
      return;
    }
    const proposals = pRes.ok && Array.isArray(pRes.result) ? pRes.result : page.inbox.proposals;
    const joins = jRes.ok && Array.isArray(jRes.result) ? jRes.result : page.inbox.joins;
    applyDecisionInbox(normalizeDecisionInbox({ rev: page.inbox.rev, proposals, joins }));
  }

  // --- Instantiate View Controllers --------------------------------------------------------------

  const opsCtrl = createOpsViewController({
    page,
    el,
    ask,
    showError,
    showReceipt,
    draw,
    maxLogRows: MAX_LOG_ROWS,
  });

  const popoversCtrl = createPopoversController({
    page,
    el,
    isOverlaySurface,
    saveNotifyPrefs,
    onDesktopNotifyChange: () => syncDesktopNotifyHint(),
    playNotificationChime,
    showLiveNudge: (cfg) =>
      showLiveNudgeBar({ isOverlay: isOverlaySurface, state: page.liveNudgeState, cfg }),
    showReceipt,
    recordHistory: (entry) => {
      recordDecisionHistory(page.decisionHistory, entry);
      popoversCtrl.syncHistoryDot();
    },
    draw,
    renderOverlay: (force) => overlayCtrl.render(force),
    renderSeatDrawer: () => drawerCtrl.renderSeatDrawer(),
    setQuietMode,
    closeHoursPopover: () => hoursCtrl.closePopover(),
  });

  const hoursCtrl = createHoursController({
    page,
    ask,
    showReceipt,
    closeOtherTopPopovers: () => popoversCtrl.closeAllTopPopovers("hours"),
    hideUiTooltip: () => popoversCtrl.hideUiTooltip(),
    openOpsHours: () => {
      showView("dev");
      hoursCtrl.renderOpsPanel();
      hoursCtrl.focusPanel();
    },
    onViewChange: () => {
      if (page.queueSeat !== null) drawerCtrl.renderSeatDrawer();
    },
    listLocalSeats: () => {
      /** @type {{ line: string, seat: string }[]} */
      const out = [];
      const seen = new Set();
      /** @param {string} ln @param {Map<string, Record<string, unknown>>} objs */
      const collect = (ln, objs) => {
        for (const [name, o] of objs) {
          if (!isSeat(o) || isForeignSeat(o, page.me, page.localDevice)) continue;
          if (!isSeatOnThisComputer(o, page.localDevice)) continue;
          const k = `${ln}:${name}`;
          if (seen.has(k)) continue;
          seen.add(k);
          out.push({ line: ln, seat: name });
        }
      };
      for (const [ln, snap] of page.allLines) collect(ln, snap.objects);
      if (page.line !== null) collect(page.line, page.status.objects);
      return out.sort((a, b) => `${a.line}:${a.seat}`.localeCompare(`${b.line}:${b.seat}`));
    },
  });

  const refusedNote = createRefusedNote({
    ask,
    box: el("refused-names"),
    line: () => page.line,
    // Until the line's seats have come none of them is known to be missing.
    isHere: (seat) =>
      !page.backfillDone || isSeatHere(page.status.objects.get(seat), page.localDevice),
  });

  const lostBlock = createLostBlock({
    ask,
    box: el("drawer-lost"),
    open: () => ({ line: page.queueLine ?? page.line, seat: page.queueSeat }),
  });

  const opsStatsCtrl = createOpsStatsController({
    page,
    el: (id) => document.getElementById(id),
    ask,
    onOpenSeat: (seat, line) => {
      drawerCtrl.openSeatDrawer(seat, { line });
    },
  });

  const drawerStatsBlock = createDrawerStatsBlock({
    ask,
    box: document.getElementById("drawer-stats-sec"),
    open: () => {
      const line = page.queueLine ?? page.line;
      const seat = page.queueSeat;
      const seatObj =
        seat === null || line === null
          ? undefined
          : line === page.line
            ? page.status.objects.get(seat)
            : page.allLines.get(line)?.objects.get(seat);
      return {
        line,
        seat,
        seatObj,
        localDevice: page.localDevice,
        me: page.me,
        connected: page.connected,
      };
    },
    onOpenOpsStats: (targetLine) => {
      drawerCtrl.closeDrawer();
      if (targetLine && targetLine !== page.line) {
        selectLine(targetLine);
      }
      showView("dev");
      opsStatsCtrl.focusPanel();
    },
  });

  const wakesNote = createWakesNote({
    ask,
    box: el("wakes-note"),
    line: () => page.line,
    connected: () => page.connected,
  });

  const drawerCtrl = createSeatDrawerController({
    page,
    whyGone: (seat) => refusedNote.whyGone(seat),
    onSubject: () => {
      lostBlock.changed();
      drawerStatsBlock.changed();
    },
    el,
    ask,
    sendWs,
    captureFocusTarget,
    restoreFocusTarget,
    closeMenus: () => {
      popoversCtrl.closeAllTopPopovers();
      popoversCtrl.hideUiTooltip();
    },
    copyText,
    showReceipt,
    recordHistory: (entry) => {
      recordDecisionHistory(page.decisionHistory, entry);
      popoversCtrl.syncHistoryDot();
    },
    openRemoveSeatSheet: (seat, line) => void seatFormCtrl.openRemoveSeatSheet(seat, line),
    openRebindSeatSheet: (seat, line) => void seatRebindCtrl.openRebindSeatSheet(seat, line),
    openSeatThreads: (_seat, line, threadId) => {
      if (line && line !== page.line) selectLine(line);
      openBoardThreadsDrawer(threadId);
    },
    openOpsHours: () => {
      showView("dev");
      hoursCtrl.renderOpsPanel();
      hoursCtrl.focusPanel();
    },
    isHoursSupported: () => hoursCtrl.isSupported(),
    hoursSourcesHeld: () => hoursCtrl.hoursSourcesHeld(),
    draw,
  });

  const forYouCtrl = createForYouController({
    page,
    ask,
    drawerCtrl,
    onNotDelivered: (nextNotDelivered) => {
      page.localRawStatus = mergeLocalNotDelivered(page.localRawStatus, nextNotDelivered);
      forYouCtrl.syncNotDeliveredExpiry();
      el("triage-dock").removeAttribute("data-sig");
      draw();
    },
    onNotifyQuestion: (item) => {
      maybeTriggerDesktopNotifyHint();
      const copy = formatForYouQuestionNotification(item.seat, item.line);
      fireForYouDesktopNotification({
        enabled: Boolean(page.notifyPrefs.forYouDesktop),
        isOverlay: isOverlaySurface,
        title: copy.title,
        body: copy.body,
        tag: `for-you:${item.id}`,
        onAction: () => {
          showView("now");
          setEntryMode(false);
          setConstellationMode(false);
          page.triageOpen = true;
          page.triageTab = "for_you";
          page.triageFocusForYou = true;
          el("triage-dock").removeAttribute("data-sig");
          void forYouCtrl.refreshNotDelivered();
          draw();
        },
      });
    },
    draw,
  });

  const hubNoticesCtrl = createHubNoticesController({
    page,
    ask,
    topEl: () => document.getElementById("hub-notices"),
    opsEl: () => document.getElementById("hub-notices-panel"),
    pillEl: () =>
      /** @type {HTMLButtonElement | null} */ (document.getElementById("hub-notices-pill")),
    showReceipt,
  });

  const seatFormCtrl = createSeatFormController(
    createAppSeatFormOptions({
      page,
      ask,
      captureFocusTarget,
      restoreFocusTarget,
      copyText,
      showReceipt,
      loadLines,
      selectLine,
      backfillLine,
      openSeatDrawer: (seat, opts) => drawerCtrl.openSeatDrawer(seat, opts),
      closeDrawer: () => drawerCtrl.closeDrawer(),
      onAfterSeatRemoved: () => forYouCtrl.scheduleNotDeliveredRefresh(),
      draw,
    }),
  );

  const seatRebindCtrl = createSeatRebindController({
    page,
    ask,
    captureFocusTarget,
    restoreFocusTarget,
    copyText,
    showReceipt,
    onSeatRebound: async (line, seat) => {
      await backfillLine(line);
      if (page.queueSeat === seat && (page.queueLine ?? page.line) === line) {
        drawerCtrl.renderSeatDrawer();
      }
      draw();
    },
    draw,
  });

  /**
   * Returns the line-scoped set of expanded wildcard pool keys so pool state never leaks across lines.
   * @param {string | null} line
   * @returns {Set<string>}
   */
  function expandedPoolsForLine(line) {
    const key = line ?? "";
    let set = page.expandedPoolsByLine.get(key);
    if (set === undefined) {
      set = new Set();
      page.expandedPoolsByLine.set(key, set);
    }
    return set;
  }

  const lineDescribeCtrl = createLineDescribeController({
    page,
    ask,
    captureFocusTarget,
    restoreFocusTarget,
    showReceipt,
    onLineDescribed: async () => {
      syncLinePickerButton();
      await loadLines();
      draw();
    },
  });

  const inboxCtrl = createInboxSheetController({
    page,
    el,
    ask,
    isOverlaySurface,
    captureFocusTarget,
    restoreFocusTarget,
    closeMenus: () => {
      popoversCtrl.closeAllTopPopovers();
      popoversCtrl.hideUiTooltip();
    },
    draw,
    renderOverlay: (force) => overlayCtrl.render(force),
    refreshInbox,
    recordHistory: (entry) => {
      recordDecisionHistory(page.decisionHistory, entry);
      popoversCtrl.syncHistoryDot();
    },
    showReceipt,
    enterSeatAction: (seat, line, btn) => drawerCtrl.enterSeatAction(seat, line, btn),
    openSeatDrawer: (seat, opts) => drawerCtrl.openSeatDrawer(seat, opts),
    snoozeBlocker: (key, seat, line, detail) => popoversCtrl.snoozeBlocker(key, seat, line, detail),
  });

  const collabCtrl = createCollabViewController({
    page,
    el,
    effectiveHiddenAlertKeys,
    enterSeatAction: (seat, line, btn) => drawerCtrl.enterSeatAction(seat, line, btn),
    clearSeat: (seat) => drawerCtrl.lifecycleSeatAction("seat.clear", seat, page.line ?? ""),
    openSeatDrawer: (seat, opts) => drawerCtrl.openSeatDrawer(seat, opts),
    closeThreadLocally: (rootId) => {
      if (page.closedThreads.has(rootId)) page.closedThreads.delete(rootId);
      else page.closedThreads.add(rootId);
      draw();
    },
    getForYouThreadState: () => forYouCtrl.getThreadDecisionState(),
    draw,
  });

  const overlayCtrl = createOverlayController({
    page,
    el,
    isImeComposing,
    isEditableTarget,
    fmtSize,
    extractClipboardFiles,
    normalizeAttachmentName,
    ask,
    hubOfRules,
    collectAllLineSnapshots,
    visibleDecisionInbox,
    openProposalSheet: (p) => void inboxCtrl.openProposalSheet(p),
    openJoinSheet: (j) => inboxCtrl.openJoinSheet(j),
    openDecisionSheet: (dec) => inboxCtrl.openDecisionSheet(dec),
    closeProposalSheet: () => inboxCtrl.closeProposalSheet(),
    renderProposalSheet: () => inboxCtrl.renderProposalSheet(),
    syncOverlaySheetBodyClass: () => inboxCtrl.syncOverlaySheetBodyClass(),
    enterSeatAction: (seat, line, btn) => drawerCtrl.enterSeatAction(seat, line, btn),
    lifecycleSeatAction: (op, seat, line, btn) =>
      drawerCtrl.lifecycleSeatAction(op, seat, line, btn),
    copyText,
    setQuietMode,
    snoozeBlocker: (key, seat, line, detail) => popoversCtrl.snoozeBlocker(key, seat, line, detail),
    unsnoozeAllBlockers: () => popoversCtrl.unsnoozeAllBlockers(),
    stepDecisionQueue: () => {},
  });

  // --- Lines, Streams & Backfill -----------------------------------------------------------------

  /** @param {string | null} [lineName] */
  function currentLineMeta(lineName = page.line) {
    return lineName ? (page.lineMeta.get(lineName) ?? null) : null;
  }

  function syncPaletteDefaultLineButton() {
    const btn = /** @type {HTMLButtonElement | null} */ (
      document.getElementById("pal-use-line-btn")
    );
    if (btn === null) return;
    const state = formatPaletteDefaultLineButton(page.line, page.current);
    btn.textContent = state.text;
    btn.disabled = state.disabled;
    btn.title = state.title;
  }

  function syncLinePickerButton() {
    const meta = currentLineMeta();
    const compact = formatLineHeading(page.line, meta, { maxTitleChars: 18 });
    const full = formatLineHeading(page.line, meta);
    const lbl = el("line-picker-label");
    if (page.constellationMode) {
      lbl.textContent = "All lines";
      el("line-picker-btn").title = "Switch active line (All lines)";
    } else {
      lbl.textContent = compact;
      el("line-picker-btn").title = visible(
        meta?.about ? `${full} — ${quoted(meta.about)}` : `Switch active line (${full})`,
      );
    }
    const palLbl = el("pal-line-label");
    palLbl.textContent = compact;
    syncPaletteDefaultLineButton();
  }

  function hydrateStaticIcons() {
    for (const node of document.querySelectorAll("[data-icon]")) {
      const name = node.getAttribute("data-icon");
      if (!name) continue;
      const size = node.classList.contains("ui-picker-chev") ? 11 : 14;
      node.replaceChildren(iconEl(document, name, { size }));
    }
  }

  async function loadPrimarySeats() {
    if (!page.capabilities.supportsApiV1) return;
    const r = await ask("primary.list");
    if (!r.ok || !Array.isArray(r.result)) return;
    page.primarySeats.clear();
    for (const item of r.result) {
      if (item === null || typeof item !== "object") continue;
      const rec = /** @type {{ line?: unknown, seat?: unknown }} */ (item);
      if (typeof rec.line !== "string" || typeof rec.seat !== "string") continue;
      const set = page.primarySeats.get(rec.line) ?? new Set();
      set.add(rec.seat);
      page.primarySeats.set(rec.line, set);
    }
    draw();
  }

  /** @param {string} line */
  async function fetchLineSnapshot(line) {
    page.pendingLineSnapshots++;
    try {
      const snap = ensureLineSnap(line);
      const fetchTicket = beginStatusFetch(snap.live);
      const stTask = ask("status.get", {}, line).then((stRes) => {
        if (stRes.ok && Array.isArray(stRes.result)) {
          reconcileStatusObjects(snap.objects, stRes.result, fetchTicket);
          if (line === page.line) {
            reconcileStatusObjects(page.status.objects, stRes.result, fetchTicket);
          }
          bumpLineObjectsRev(page.allLines, line);
        }
      });
      const [, rulesRes, logRes] = await Promise.all([
        stTask,
        ask("rules.show", { line }, line),
        ask("log.query", { limit: 80 }, line),
      ]);
      if (rulesRes.ok && rulesRes.result !== null && typeof rulesRes.result === "object") {
        const rObj = /** @type {{ rules?: Record<string, unknown> | null }} */ (rulesRes.result);
        snap.rules = rObj.rules ?? null;
        page.lineRoles.set(line, classifyLineRole(rulesRes.result));
        const cannot = parseCannotAnswer(rulesRes.result);
        if (cannot !== null) page.cannotAnswerByLine.set(line, cannot);
      } else {
        page.lineRoles.set(line, "unknown");
      }
      if (logRes.ok) {
        const events = logQueryEvents(logRes.result);
        for (const rec of events) {
          const rej = extractRejectedLogRecord(rec);
          if (rej !== null) {
            setBoundedMap(page.rejectedMessages, rej.messageId, { ...rej, line: rej.line || line });
          }
          const handed = extractHandedLogRecord(rec);
          if (handed !== null) {
            setBoundedMap(page.handedMessages, handed.messageId, {
              ...handed,
              line: handed.line || line,
            });
          }
          const ended = extractTurnEndedLogRecord(rec);
          if (ended !== null) {
            recordTurnEnded(page.turnEndedMessages, { ...ended, line: ended.line || line });
            trimTurnEndedStore(page.turnEndedMessages);
          }
          if (
            rec["type"] === "degraded" &&
            rec["reason"] === "reply_blocked" &&
            typeof rec["seat"] === "string" &&
            rec["seat"] !== "" &&
            typeof rec["message"] === "string" &&
            rec["message"].trim() !== ""
          ) {
            page.replyBlockedCauses.set(`${line}\0${rec["seat"]}`, rec["message"].trim());
          }
          const msgId = typeof rec["message_id"] === "string" ? rec["message_id"] : null;
          if (msgId !== null && !snap.messages.has(msgId)) {
            queueMsgFetch(msgId, line);
          }
        }
      }
      rebuildAllLineThreads(page, forYouCtrl.getThreadDecisionState());
    } finally {
      page.pendingLineSnapshots = Math.max(0, page.pendingLineSnapshots - 1);
    }
  }

  async function loadLines() {
    const r = await ask("line.list");
    if (!r.ok) {
      if (page.line === null && !page.over) selectLine(page.current ?? "default");
      return;
    }
    const rawList = Array.isArray(r.result) ? r.result : [];
    const nextMeta = new Map();
    for (const item of rawList) {
      if (item !== null && typeof item === "object" && typeof item.line === "string") {
        nextMeta.set(item.line, normalizeLineMeta(item));
      }
    }
    page.lineMeta = nextMeta;
    const rows = lineRows(/** @type {never} */ (r.result), page.current);
    page.lineOrder = rows.map((row) => row.line);

    const sel = /** @type {HTMLSelectElement} */ (el("line-select"));
    const palSel = /** @type {HTMLSelectElement} */ (el("pal-line-select"));
    const makeOpts = () =>
      rows.map((row) => {
        const opt = document.createElement("option");
        opt.value = row.line;
        opt.textContent = row.text;
        return opt;
      });
    sel.replaceChildren(...makeOpts());
    palSel.replaceChildren(...makeOpts());

    if (page.line === null || !page.lineOrder.includes(page.line)) {
      const target =
        page.current !== null && page.lineOrder.includes(page.current)
          ? page.current
          : (page.lineOrder[0] ?? "default");
      selectLine(target);
    } else {
      sel.value = page.line;
      palSel.value = page.line;
      syncLinePickerButton();
    }

    for (const ln of page.lineOrder) {
      if (ln !== page.line && !page.allLines.has(ln)) {
        void fetchLineSnapshot(ln).then(() => draw());
      }
    }
    draw();
  }

  /** @param {string} line */
  function selectLine(line) {
    if (page.line === line) return;
    const sel = /** @type {HTMLSelectElement} */ (el("line-select"));
    const palSel = /** @type {HTMLSelectElement} */ (el("pal-line-select"));
    opsCtrl.stashRulesDraft();
    page.line = line;
    sel.value = line;
    palSel.value = line;
    syncLinePickerButton();

    page.archivedAlerts = readSetPref(`${PREF_ARCHIVED_PREFIX}${line}`);
    page.seenNudgeKeys = readSetPref(`${PREF_SEEN_NUDGES_PREFIX}${line}`);
    page.seenNudgesSeeded = false;
    page.pendingLiveAlertKeys.clear();
    page.backfillDone = false;
    page.lineActivatedAt = Date.now();
    page.selectedNodes.clear();
    syncSelectionBadge();
    page.highlightedThread = null;
    page.highlightAccount = null;
    page.selectedThread = null;
    page.selectedExplicit = false;
    page.boardThreadsMobilePane = "list";

    const snap = ensureLineSnap(line);
    page.status = statusView();
    for (const [k, v] of snap.objects) page.status.objects.set(k, v);
    page.messages = snap.messages;
    page.threads = snap.threads;
    page.activeThreadCacheKey = "";
    page.rules = snap.rules;
    el("log").replaceChildren();
    opsCtrl.closeMessageInspector();

    if (page.queueSeat !== null) drawerCtrl.closeDrawer();

    void opsCtrl.loadRules();
    void opsStatsCtrl.refresh();
    wakesNote.lineChanged();
    void refusedNote.refresh();
    void backfillLine(line);
    followLineLog();
    draw();
  }

  /** @param {string} id @param {string} line */
  function queueMsgFetch(id, line) {
    const key = `${line}|${id}`;
    if (page.msgFetching.has(key)) return;
    const snap = ensureLineSnap(line);
    if (snap.messages.has(id)) return;
    page.msgFetching.add(key);
    page.msgFetchQueue.push({ id, line });
    pumpMsgFetchQueue();
  }

  function pumpMsgFetchQueue() {
    while (page.msgFetchActive < MSG_FETCH_CONCURRENCY && page.msgFetchQueue.length > 0) {
      const job = page.msgFetchQueue.shift();
      if (job === undefined) break;
      page.msgFetchActive++;
      void ask("msg.get", { message_id: job.id }, job.line)
        .then((r) => {
          if (r.ok && r.result !== null && typeof r.result === "object") {
            const snap = ensureLineSnap(job.line);
            const env = /** @type {import("./threads.js").Envelope} */ (r.result);
            snap.messages.set(job.id, env);
            bumpLineMessagesRev(page.allLines, job.line);
            if (job.line === page.line) {
              page.messages = snap.messages;
            }
            rebuildAllLineThreads(page, forYouCtrl.getThreadDecisionState());
            if (trimLineMessagesIfNeeded(snap)) {
              bumpLineMessagesRev(page.allLines, job.line);
            }
            if (job.line === (page.queueLine ?? page.line)) drawerCtrl.syncComposer();
            draw();
          }
        })
        .finally(() => {
          page.msgFetching.delete(`${job.line}|${job.id}`);
          page.msgFetchActive--;
          pumpMsgFetchQueue();
          const linePrefix = `${job.line}|`;
          let lineStillPending = false;
          if (job.line === page.line) {
            for (const k of page.msgFetching) {
              if (k.startsWith(linePrefix)) {
                lineStillPending = true;
                break;
              }
            }
            if (!lineStillPending) {
              lineStillPending = page.msgFetchQueue.some((q) => q.line === job.line);
            }
          }
          if (
            (page.msgFetchActive === 0 && page.msgFetchQueue.length === 0) ||
            (job.line === page.line && !lineStillPending)
          ) {
            draw();
          }
        });
    }
  }

  /** @param {string} line */
  async function backfillLine(line) {
    await backfillLineState(
      {
        page,
        ask,
        ingestLogRecord,
        getForYouThreadState: () => forYouCtrl.getThreadDecisionState(),
        draw,
      },
      line,
    );
  }

  /** @param {Record<string, unknown>} record @param {string} line @param {boolean} live */
  function ingestLogRecord(record, line, live) {
    if (live) {
      if (line === page.line) wakesNote.onRecord(record);
      refusedNote.onRecord(line, record);
      lostBlock.onRecord(line, record);
      drawerStatsBlock.onRecord(line, record);
      opsStatsCtrl.onRecord(line, record);
      void refreshFailedCount(line, record);
    }
    applyLogRecord(record, line, live, {
      currentLine: page.line,
      queueSeat: page.queueSeat,
      addLogRow: opsCtrl.addLogRow,
      queueMsgFetch,
      onRejected: (rej) => {
        setBoundedMap(page.rejectedMessages, rej.messageId, rej);
        drawerCtrl.syncComposer();
        draw();
      },
      onHanded: (handed) => {
        setBoundedMap(page.handedMessages, handed.messageId, handed);
        drawerCtrl.syncComposer();
      },
      onTurnEnded: (ended) => {
        recordTurnEnded(page.turnEndedMessages, ended);
        trimTurnEndedStore(page.turnEndedMessages);
        drawerCtrl.syncComposer();
        draw();
      },
      onReplyBlockedCause: ({ line: rLine, seat, cause }) => {
        page.replyBlockedCauses.set(`${rLine}\0${seat}`, cause);
        if (rLine === (page.queueLine ?? page.line) && page.queueSeat === seat) {
          drawerCtrl.renderSeatDrawer();
        }
        draw();
      },
      onLineChange: (lc) => {
        if (lc.current !== undefined) page.current = lc.current;
        void loadLines();
      },
      refreshQueue: () => page.queueRefresh?.soon(),
    });
    if (live) {
      const recType = record["type"];
      if (
        ((recType === "rejected" || recType === "expired" || recType === "not_sent") &&
          record["reason"] !== "dropped") ||
        (recType === "line" && record["action"] === "removed")
      ) {
        forYouCtrl.scheduleNotDeliveredRefresh();
      }
    }
  }

  function followLineLog() {
    if (!page.connected || page.line === null) return;
    if (page.logId !== null) {
      sendWs({ unfollow: page.logId });
      page.logId = null;
    }
    page.logId = page.nextId++;
    sendWs({
      follow: "log.follow",
      id: page.logId,
      params: logParams(page.filters),
      line: page.line,
    });
  }

  function followStreams() {
    if (!page.connected) return;
    if (page.capabilities.supportsApiV1) {
      if (page.boardId !== null) sendWs({ unfollow: page.boardId });
      page.boardEndReason = null;
      page.boardFollowingReceived = false;
      page.boardSyncedLines.clear();
      page.pendingLiveAlertKeys.clear();
      page.pendingLiveBoardNeedKeys.clear();
      page.boardId = page.nextId++;
      sendWs({ follow: "board.follow", id: page.boardId, params: { lines: "all" } });

      if (page.localFollowId !== null) sendWs({ unfollow: page.localFollowId });
      page.localFollowId = page.nextId++;
      sendWs({ follow: "local.follow", id: page.localFollowId, params: {} });
    } else if (page.line !== null) {
      if (page.statusId !== null) sendWs({ unfollow: page.statusId });
      page.statusId = page.nextId++;
      sendWs({ follow: "status.follow", id: page.statusId, params: {}, line: page.line });
    }
    followLineLog();
  }

  /** @param {Record<string, unknown>} m */
  function onPush(m) {
    if (flights.push(m)) return;
    const type = m["type"];
    const id = m["id"];

    if (type === "following" && id === page.boardId) {
      page.boardFollowingReceived = true;
      const res =
        /** @type {{ lines?: unknown, inbox?: unknown, for_you?: unknown, notices?: unknown } | null} */ (
          m["result"] ?? null
        );
      if (res?.inbox !== undefined) {
        applyDecisionInbox(normalizeDecisionInbox(res.inbox));
      }
      const fy = parseForYouCounts(res?.for_you);
      if (fy !== null) {
        page.forYouSupported = true;
        page.forYouCounts = fy;
        void forYouCtrl.refreshInbox({ initial: true });
      } else {
        page.forYouSupported = false;
        page.forYouCounts = null;
        forYouCtrl.render();
      }
      hubNoticesCtrl.applySummary(res?.notices ?? null, { initial: true, reset: true });
      void seatRebindCtrl.probeSupport();
      el("triage-dock").removeAttribute("data-sig");
      draw();
      return;
    }

    if (type === "following" && id === page.localFollowId) {
      if (m["result"] !== null && typeof m["result"] === "object") {
        applyLocalStatus(/** @type {Record<string, unknown>} */ (m["result"]));
      }
      return;
    }

    if (type === "following" && id === page.transcriptId) {
      drawerCtrl.transcriptFollowing(m);
      return;
    }

    if (handleBoardEnded(page, m, { say, showReceipt, draw })) return;

    if (type === "ended" && id === page.transcriptId) {
      drawerCtrl.transcriptEnded(m);
      return;
    }

    if (type !== "event") return;
    const ev = /** @type {Record<string, unknown> | undefined} */ (m["event"]);
    if (ev === undefined || ev === null) return;

    if (id === page.boardId) {
      const kind = ev["type"];
      if (
        kind === "status" &&
        typeof ev["line"] === "string" &&
        ev["status"] &&
        typeof ev["status"] === "object"
      ) {
        const ln = ev["line"];
        const st = /** @type {Record<string, unknown>} */ (ev["status"]);
        const seatName = typeof st["seat"] === "string" ? st["seat"] : "";
        const prevObj = seatName !== "" ? page.allLines.get(ln)?.objects.get(seatName) : undefined;
        if (seatName !== "" && page.boardSyncedLines.has(ln)) {
          const freshLive = collectNewLiveSeatAlerts(prevObj, st, {
            localDevice: page.localDevice,
            me: page.me,
            priorityOverrides: page.priorityOverrides,
            localAccounts: collectLiveQuotaAccounts(),
          });
          for (const it of freshLive) {
            if (ln === page.line) {
              page.pendingLiveAlertKeys.add(it.key);
            } else {
              page.pendingLiveBoardNeedKeys.add(`other:${ln}:${it.seat ?? it.badge}:${it.kind}`);
            }
          }
        }
        const seat = applyLiveBoardStatus(page, ln, st);
        if (seat !== "") {
          if (ln === (page.queueLine ?? page.line) && page.queueSeat === seat) {
            drawerCtrl.renderSeatDrawer();
          }
          draw();
        }
      } else if (
        kind === "gone" &&
        typeof ev["line"] === "string" &&
        typeof ev["seat"] === "string"
      ) {
        applyLiveBoardGone(page, ev["line"], ev["seat"]);
        // Seen now, not at the next draw: a tab in the background draws nothing, and the name may be
        // another session's by then.
        forYouCtrl.lookAtSeats();
        forYouCtrl.scheduleNotDeliveredRefresh();
        if (ev["line"] === (page.queueLine ?? page.line) && page.queueSeat === ev["seat"]) {
          drawerCtrl.renderSeatDrawer();
        }
        draw();
      } else if (kind === "inbox") {
        const prevProposalIds = new Set(page.inbox.proposals.map((p) => p.proposal_id));
        const prevJoinIds = new Set(page.inbox.joins.map((j) => j.index));
        const nextInbox = normalizeDecisionInbox(ev);
        if (page.boardFollowingReceived) {
          for (const p of nextInbox.proposals) {
            if (!prevProposalIds.has(p.proposal_id)) {
              page.pendingLiveBoardNeedKeys.add(`proposal:${p.proposal_id}`);
            }
          }
          for (const j of nextInbox.joins) {
            if (!prevJoinIds.has(j.index)) {
              page.pendingLiveBoardNeedKeys.add(`join:${j.index}`);
            }
          }
        }
        applyDecisionInbox(nextInbox);
        el("triage-dock").removeAttribute("data-sig");
        draw();
      } else if (kind === "for_you") {
        const fy = parseForYouCounts(ev);
        if (fy !== null) {
          page.forYouSupported = true;
          page.forYouCounts = fy;
          el("triage-dock").removeAttribute("data-sig");
          void forYouCtrl.refreshInbox();
          draw();
        }
      } else if (kind === "notices") {
        hubNoticesCtrl.applySummary(ev);
      } else if (kind === "lines") {
        void loadLines();
      } else if (kind === "lost") {
        if (typeof ev["line"] === "string") page.boardSyncedLines.delete(ev["line"]);
        draw();
      } else if (kind === "synced") {
        if (typeof ev["line"] === "string") page.boardSyncedLines.add(ev["line"]);
        draw();
      }
      return;
    }

    if (id === page.localFollowId) {
      if (ev["status"] !== null && typeof ev["status"] === "object") {
        applyLocalStatus({
          ...(page.localRawStatus ?? {}),
          .../** @type {Record<string, unknown>} */ (ev["status"]),
        });
      }
      return;
    }

    if (id === page.statusId) {
      const snap = page.line !== null ? ensureLineSnap(page.line) : null;
      applyStatus(page.status, /** @type {never} */ (ev), snap?.live ?? null);
      if (snap !== null && page.line !== null) {
        snap.objects = new Map(page.status.objects);
        bumpLineObjectsRev(page.allLines, page.line);
      }
      draw();
      return;
    }

    if (id === page.logId) {
      if (ev["event"] === "log" && ev["record"] && typeof ev["record"] === "object") {
        ingestLogRecord(
          /** @type {Record<string, unknown>} */ (ev["record"]),
          page.line ?? "default",
          true,
        );
      }
      return;
    }

    if (id === page.transcriptId) {
      drawerCtrl.transcriptEvent(ev);
    }
  }

  /** @param {Record<string, unknown>} raw */
  function applyLocalStatus(raw) {
    page.localRawStatus = raw;
    if (typeof raw["current_line"] === "string") page.current = raw["current_line"];
    if (typeof raw["user"] === "string" && raw["user"] !== "") page.me = raw["user"];
    if (typeof raw["device_name"] === "string" && raw["device_name"] !== "") {
      page.localDevice = raw["device_name"];
    }
    opsCtrl.syncAccountHostSelect();
    if (page.rawAccountsList.length > 0) opsCtrl.renderAccountsRack();
    hoursCtrl.applyLocalHours(raw["hours"]);
    hubNoticesCtrl.render();
    drawEndingLines();
    draw();
  }

  /**
   * A seat's count of messages that could not be put into its session, on its card: read again when
   * it may have changed.
   * @param {string} line @param {Record<string, unknown>} record
   */
  async function refreshFailedCount(line, record) {
    const seat = typeof record["seat"] === "string" ? record["seat"] : "";
    const objects = line === page.line ? page.status.objects : ensureLineSnap(line).objects;
    if (!failedCountStale(record, objects.get(seat))) return;
    const r = await ask("status.get", { seat }, line);
    const now = r.ok && Array.isArray(r.result) ? r.result[0] : undefined;
    const before = objects.get(seat);
    if (now === undefined || before === undefined || now["seat"] !== seat) return;
    objects.set(seat, { ...before, failed_deliveries: now["failed_deliveries"] });
    draw();
  }

  /** The lines this computer is about to clear or no longer takes part in, at the top of the page. */
  function drawEndingLines() {
    renderEndingLines(el("ending-lines"), page.localRawStatus?.["ending_lines"], {
      left: page.localRawStatus?.["left_lines"],
      cloud: page.localRawStatus?.["cloud"],
      now: Date.now(),
      copyText,
    });
  }

  const STATE_TEXT = { connected: "live", disconnected: "reconnecting", disabled: "off" };

  /** @param {string} state */
  async function onState(state) {
    const was = page.connected;
    page.connected = state === "connected";
    if (!page.connected) {
      say(STATE_TEXT[/** @type {keyof typeof STATE_TEXT} */ (state)] ?? state, "off");
      hubNoticesCtrl.resetStream();
      drawerCtrl.disconnected();
      return;
    }
    if (was) return;

    // Spec §4.13: ALWAYS query `ui.info` first; derive capabilities strictly from it.
    const infoRes = await ask("ui.info");
    if (infoRes.ok) {
      page.capabilities = parseUiInfo(infoRes.result);
      if (page.initialUiVersion === "" && page.capabilities.version !== "") {
        page.initialUiVersion = page.capabilities.version;
      } else if (
        hasVersionChanged(page.initialUiVersion, page.capabilities.version) &&
        !page.versionRefreshNotified
      ) {
        page.versionRefreshNotified = true;
        showReceipt(
          `UI process updated (${page.initialUiVersion} -> ${page.capabilities.version}); please reload this page.`,
          true,
        );
      }
    } else {
      page.capabilities = parseUiInfo(null);
    }

    const localRes = await ask("local.status");
    if (localRes.ok && localRes.result !== null && typeof localRes.result === "object") {
      applyLocalStatus(/** @type {Record<string, unknown>} */ (localRes.result));
    }

    say("live", "on");
    await loadLines();
    followStreams();
    void wakesNote.refresh();
    void refusedNote.refresh();
    void lostBlock.refresh();
    void drawerStatsBlock.refresh();
    void opsStatsCtrl.refresh();
    drawerCtrl.connected();
    void loadPrimarySeats();
    void refreshInbox().then(() => draw());
    void opsCtrl.loadAccounts();
    void opsCtrl.loadDoctor();
  }

  /** @param {number} delay */
  function connect(delay) {
    if (page.over) return;
    const url = new URL("ws", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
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
      } else if (m["type"] === "revoked") {
        end(PROBLEM_TEXT.forbidden);
      } else {
        onPush(m);
      }
    });
    ws.addEventListener("close", () => {
      page.ws = null;
      page.connected = false;
      page.boardId = null;
      page.boardSyncedLines.clear();
      page.pendingLiveAlertKeys.clear();
      page.pendingLiveBoardNeedKeys.clear();
      page.localFollowId = null;
      page.statusId = null;
      page.logId = null;
      page.transcriptId = null;
      flights.disconnected();
      if (page.over) return;
      drawerCtrl.disconnected();
      page.wsFailCount += 1;
      if (isOverlaySurface && page.wsFailCount >= 2) {
        postNativeOverlay({ type: "reconnect", reason: "ws_closed" });
      } else if (!isOverlaySurface && page.wsFailCount >= 2) {
        showReceipt("Disconnected from local UI process; reconnecting…", true);
      }
      say("reconnecting", "off");
      setTimeout(() => connect(Math.min(delay * 2, 30_000)), delay);
    });
  }

  // --- Entry Desk, Left Line Rail & Quick Jump Palette -------------------------------------------

  /** @type {(() => void) | null} */
  let finishCanvasModeTransition = null;
  /** @type {(() => void) | null} */
  let finishSpatialFlight = null;

  /**
   * Builds ordered Left Line-Relation Rail entries with deterministic hues matching `All lines`.
   * @param {ReturnType<typeof collectAllLineSnapshots>} snaps
   */
  function buildRailEntries(snaps) {
    return snaps.map((s, idx) => {
      const objs = [...s.objects.values()];
      const seats = objs.filter(isSeat);
      const roots = [...s.threads.values()].filter(
        (th) => th.parent === null && !isSystemNoticeThread(th),
      );
      const users = new Set(
        seats.map((o) => resolveSeatUser(o, page.me, page.localDevice)).filter((u) => u !== ""),
      );
      let failedCount = 0;
      let blockedCount = 0;
      for (const o of seats) {
        if (isForeignSeat(o, page.me)) continue;
        const st = stateClass(o["state"]);
        if (st === "failed" || st === "start_failed") failedCount += 1;
        else if (st === "blocked") blockedCount += 1;
      }
      const lMeta = page.lineMeta.get(s.line) ?? null;
      const hueKey = MORANDI_HUE_KEYS[idx % MORANDI_HUE_KEYS.length] ?? "sky";
      return {
        line: s.line,
        ...(lMeta?.title ? { displayName: lMeta.title } : {}),
        hueKey,
        seatCount: seats.length,
        workingCount: seats.filter((o) => stateClass(o["state"]) === "working").length,
        failedCount,
        blockedCount,
        waitCount: roots.filter((r) => r.status === "needs_you").length,
        team: users.size > 1,
      };
    });
  }

  /**
   * Highlights shared device enclosures and quota chips inside the Factory board when hovering
   * a sibling line in the Left Line-Relation Rail.
   * @param {string[]} sharedDevices
   * @param {string[]} sharedQuotas
   */
  function highlightRailSharedResources(sharedDevices, sharedQuotas) {
    const graphHost = document.getElementById("territory-graph");
    if (graphHost !== null) {
      const devSet = new Set(sharedDevices);
      for (const g of graphHost.querySelectorAll(".t-encl-group[data-encl]")) {
        const name = g.getAttribute("data-encl") ?? "";
        g.classList.toggle("is-rail-shared", devSet.size > 0 && devSet.has(name));
      }
    }
    const acctRail = document.getElementById("account-rail");
    if (acctRail !== null) {
      const qSet = new Set(sharedQuotas);
      for (const chip of acctRail.querySelectorAll(".ar-chip[data-acct-label]")) {
        const lbl = chip.getAttribute("data-acct-label") ?? "";
        chip.classList.toggle("is-rail-shared", qSet.size > 0 && qSet.has(lbl));
      }
    }
  }

  /** @param {string | null} lineName @returns {{ x: number, y: number } | null} */
  function resolveLineIslandCenter(lineName) {
    if (lineName === null || lineName === "") return null;
    const constEl = document.getElementById("constellation-view");
    if (constEl === null || typeof constEl.querySelector !== "function") return null;
    const esc =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(lineName)
        : lineName;
    const isl = constEl.querySelector(`[data-const-line="${esc}"]`);
    if (isl !== null && typeof isl.getBoundingClientRect === "function") {
      const r = isl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return null;
  }

  function renderEntryDesk() {
    const desk = el("entry-desk");
    desk.hidden = !page.entryMode;
    el("entry-plus-btn").setAttribute("aria-pressed", String(page.entryMode));
    if (!page.entryMode) return;

    const pres = el("entry-presence");
    const allObjs = [...page.status.objects.values()].filter(isSeat);
    const working = allObjs.filter((o) => stateClass(o["state"]) === "working").length;
    const lMeta = currentLineMeta();
    const activeRole =
      page.line !== null ? (page.lineRoles.get(page.line) ?? "unknown") : "unknown";
    pres.replaceChildren(
      t("h2", `line: ${formatLineHeading(page.line ?? "—", lMeta)}`),
      ...(lMeta?.about
        ? [
            t(
              "p",
              activeRole === "collaborator"
                ? `${quoted(lMeta.about)} (from the line's owner)`
                : quoted(lMeta.about),
              { className: "hint" },
            ),
          ]
        : []),
      ...(lMeta?.pending ? [t("p", LINE_PENDING_NOTE, { className: "hint" })] : []),
      t("p", `${allObjs.length} seats · ${working} working`, { className: "hint" }),
    );
    el("entry-note").replaceChildren(t("span", WRITE_FROM_DETAILS_MESSAGE, { className: "hint" }));

    const zeroBar = el("entry-zero-bar");
    zeroBar.hidden = allObjs.length > 0;
    if (allObjs.length === 0) {
      zeroBar.replaceChildren(
        t(
          "span",
          "No active seats on this line yet. Run `batolin start` in a terminal or declare a seat and it will appear here.",
          {
            className: "hint",
          },
        ),
      );
    }

    const doors = el("entry-doorways");
    const primarySet = page.primarySeats.get(page.line ?? "") ?? new Set();
    const adapters = Array.isArray(page.localRawStatus?.["adapters"])
      ? page.localRawStatus["adapters"]
      : [];
    const sorted = [...allObjs].sort((a, b) => {
      const aP = primarySet.has(String(a["seat"])) ? 0 : 1;
      const bP = primarySet.has(String(b["seat"])) ? 0 : 1;
      return aP - bP || String(a["seat"]).localeCompare(String(b["seat"]));
    });
    doors.replaceChildren(
      ...sorted.slice(0, 8).map((o) => {
        const sName = String(o["seat"]);
        const st = stateClass(o["state"]);
        const rb = describeReplyBlocked(o["reply_blocked"]);
        const card = document.createElement("div");
        card.className = "ed-door-card";
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "btn-subtle sm";
        if (rb !== null) openBtn.title = visible(rb.fullText);
        openBtn.append(
          iconEl(document, hostIconName(typeof o["host"] === "string" ? o["host"] : null), {
            size: 12,
          }),
          t(
            "span",
            `${formatSeatHeading(o, sName, page.localDevice)} (${rb !== null ? `${st} · ${rb.badge}` : st})`,
          ),
        );
        openBtn.addEventListener("click", () => {
          setEntryMode(false);
          drawerCtrl.openSeatDrawer(sName);
        });
        card.append(openBtn);
        if (hostCapabilities(o, adapters).canAttach) {
          const enterBtn = document.createElement("button");
          enterBtn.type = "button";
          enterBtn.className = "btn-gold sm";
          enterBtn.append(iconEl(document, "terminal", { size: 11 }), t("span", "Enter"));
          enterBtn.addEventListener("click", () => {
            void drawerCtrl.enterSeatAction(sName, page.line ?? "", enterBtn);
          });
          card.append(enterBtn);
        }
        return card;
      }),
    );
  }

  function syncCanvasModeVisibility() {
    if (finishCanvasModeTransition !== null) {
      finishCanvasModeTransition();
      finishCanvasModeTransition = null;
    }
    if (finishSpatialFlight !== null) {
      finishSpatialFlight();
      finishSpatialFlight = null;
    }
    const cosmos = page.constellationMode;
    el("constellation-view").hidden = !cosmos;
    el("territory-viewport").hidden = cosmos;
    el("overview-toggle-btn").classList.toggle("is-on", cosmos);
    el("zoom-const-btn").classList.toggle("is-on", cosmos);
    document.body.classList.toggle("is-constellation-mode", cosmos);
    if (cosmos) {
      const railEl = document.getElementById("line-rail");
      const popEl = document.getElementById("line-rail-popover");
      resetRailPeek(railEl);
      if (railEl !== null) railEl.hidden = true;
      if (popEl !== null) popEl.hidden = true;
      document.body.classList.remove("has-line-rail");
    }
    syncLinePickerButton();
  }

  function syncBoardThreadsVisibility() {
    const drawerEl = document.getElementById("board-threads-drawer");
    const btn = document.getElementById("board-threads-btn");
    const expandBtn = document.getElementById("board-threads-expand");
    const visibleDrawer =
      page.view === "now" && page.boardThreadsOpen && !page.entryMode && !page.constellationMode;
    if (drawerEl !== null) drawerEl.hidden = !visibleDrawer;
    syncBoardThreadsDrawerLayout(
      drawerEl,
      expandBtn,
      page.boardThreadsWidth,
      page.boardThreadsExpanded,
    );
    if (btn !== null) {
      btn.classList.toggle("is-on", visibleDrawer);
      btn.setAttribute("aria-expanded", String(visibleDrawer));
      if (visibleDrawer) popoversCtrl.hideUiTooltip();
    }
  }

  function scheduleBoardRefitIfUnadjusted() {
    requestAnimationFrame(() => {
      ambient?.redraw();
      if (
        panZoom !== null &&
        !panZoom.hasUserAdjusted() &&
        page.view === "now" &&
        !page.constellationMode &&
        !page.entryMode
      ) {
        panZoom.fitToView();
      }
    });
  }

  /** @param {string | null} [threadId] */
  function openBoardThreadsDrawer(threadId = null) {
    const wasOpen = page.boardThreadsOpen && page.view === "now";
    if (page.view !== "now") {
      page.view = "now";
      for (const v of /** @type {const} */ (["now", "dev"])) {
        el(`view-${v}`).hidden = v !== "now";
      }
      for (const b of document.querySelectorAll("nav.views button[data-view]")) {
        b.classList.toggle("selected", b.getAttribute("data-view") === "now");
      }
      requestAnimationFrame(() =>
        updateSegmentedSlider("nav-slider", 'nav.views button[data-view="now"]', ""),
      );
    }
    if (page.entryMode || page.constellationMode) {
      page.entryMode = false;
      page.constellationMode = false;
      page.cosmosFocusKey = null;
      syncCanvasModeVisibility();
      renderEntryDesk();
    }
    if (page.triageOpen) {
      page.triageOpen = false;
      page.triageFocusForYou = false;
      el("triage-dock").removeAttribute("data-sig");
    }
    page.boardThreadsOpen = true;
    if (threadId !== null) {
      page.selectedThread = threadId;
      page.selectedExplicit = true;
      page.boardThreadsMobilePane = "detail";
    } else if (!wasOpen) {
      page.boardThreadsMobilePane = "list";
    }
    syncBoardThreadsVisibility();
    draw();
    if (!wasOpen) scheduleBoardRefitIfUnadjusted();
  }

  function closeBoardThreadsDrawer() {
    const wasOpen = page.boardThreadsOpen;
    page.boardThreadsOpen = false;
    page.highlightedThread = null;
    syncBoardThreadsVisibility();
    draw();
    if (wasOpen) scheduleBoardRefitIfUnadjusted();
  }

  /** @param {boolean} on */
  function setEntryMode(on) {
    page.entryMode = on;
    if (on) {
      page.constellationMode = false;
      page.cosmosFocusKey = null;
      if (page.boardThreadsOpen) {
        page.boardThreadsOpen = false;
        page.highlightedThread = null;
      }
    }
    syncCanvasModeVisibility();
    syncBoardThreadsVisibility();
    renderEntryDesk();
    draw();
  }

  /**
   * @param {boolean} on
   * @param {{ animate?: boolean, originPoint?: { x: number, y: number } | null, startScale?: number }} [opts]
   */
  function setConstellationMode(on, opts = {}) {
    const next = Boolean(on);
    const wasConstellation = page.constellationMode;
    const wantAnimate =
      Boolean(opts.animate) && wasConstellation !== next && page.view === "now" && !page.entryMode;

    let resolvedOrigin = opts.originPoint ?? null;
    const preSnaps = wantAnimate ? collectAllLineSnapshots() : [];
    const preEntries = wantAnimate ? buildRailEntries(preSnaps) : [];
    const fromOrbs = wantAnimate
      ? !next
        ? captureConstellationOrbs(document.getElementById("constellation-view"), preEntries)
        : captureRailOrbs(document.getElementById("line-rail"))
      : new Map();
    if (wantAnimate && !next && resolvedOrigin === null) {
      resolvedOrigin = resolveLineIslandCenter(page.line);
    }

    if (finishCanvasModeTransition !== null) {
      finishCanvasModeTransition();
      finishCanvasModeTransition = null;
    }
    if (finishSpatialFlight !== null) {
      finishSpatialFlight();
      finishSpatialFlight = null;
    }

    page.constellationMode = next;
    page.pendingRailAnimateBus = wantAnimate && !next;
    if (next) {
      page.entryMode = false;
      resetRailPeek(document.getElementById("line-rail"));
      if (page.canvasLens === "perm") setCanvasLens("flow");
      if (page.boardThreadsOpen) {
        page.boardThreadsOpen = false;
        page.highlightedThread = null;
      }
    } else {
      page.cosmosFocusKey = null;
    }

    syncBoardThreadsVisibility();

    if (!wantAnimate) {
      syncCanvasModeVisibility();
      if (next) renderAll();
      else draw();
      return;
    }

    const constViewEl = el("constellation-view");
    const viewportEl = el("territory-viewport");
    const railEl = document.getElementById("line-rail");
    el("overview-toggle-btn").classList.toggle("is-on", next);
    el("zoom-const-btn").classList.toggle("is-on", next);
    document.body.classList.toggle("is-constellation-mode", next);
    syncLinePickerButton();

    constViewEl.hidden = !next;
    viewportEl.hidden = next;
    // Render synchronously so `#line-rail` / `#constellation-view` layout geometry is live for
    // exact shared-element FLIP orb flight measurements and self-drawing orthogonal bus lines.
    renderAll();
    syncFlights();
    page.pendingRailAnimateBus = false;

    if (!next) {
      panZoom?.fitToView({}, false);
    }

    const toOrbs = !next
      ? captureRailOrbs(railEl)
      : captureConstellationOrbs(constViewEl, preEntries);

    finishCanvasModeTransition = transitionCanvasModePlane({
      stageEl: document.getElementById("canvas-stage"),
      viewportEl,
      constViewEl,
      toConstellation: next,
      animate: true,
      originPoint: resolvedOrigin,
      ...(opts.startScale !== undefined ? { startScale: opts.startScale } : {}),
    });

    if (fromOrbs.size > 0 && toOrbs.size > 0) {
      finishSpatialFlight = playSpatialOrbFlight({
        doc: document,
        flightLayerEl: document.getElementById("spatial-flight-layer"),
        scanBeamEl: document.getElementById("rail-scan-beam"),
        railEl,
        constViewEl,
        viewportEl,
        toConstellation: next,
        activeLine: page.line,
        fromOrbs,
        toOrbs,
      });
    }
  }

  /** @param {number} idx @param {{ scroll?: boolean }} [opts] */
  function setPaletteActiveIndex(idx, opts = {}) {
    const rows = [...el("pal-results").querySelectorAll(".pal-res-row")];
    if (rows.length === 0) {
      page.paletteActiveIndex = -1;
      return;
    }
    const clamped = Math.max(0, Math.min(rows.length - 1, idx));
    page.paletteActiveIndex = clamped;
    rows.forEach((row, i) => {
      const active = i === clamped;
      row.classList.toggle("is-active", active);
      row.setAttribute("aria-selected", String(active));
      if (active && opts.scroll === true && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function renderPaletteResults() {
    const host = el("pal-results");
    syncPaletteDefaultLineButton();
    const noteRow = document.getElementById("now-note-row");
    const noteEl = document.getElementById("now-note");
    if (noteEl !== null) noteEl.textContent = "";
    if (noteRow !== null) noteRow.hidden = true;
    const adapters = Array.isArray(page.localRawStatus?.["adapters"])
      ? page.localRawStatus["adapters"]
      : [];
    const { seats, moreSeatsCount, moreSeatsOtherLinesOnly, threads, moreThreadsCount, lines } =
      buildPaletteEntries({
        snaps: collectAllLineSnapshots(),
        lineOrder: page.lineOrder,
        activeLine: page.line,
        currentLine: page.current,
        lineMeta: page.lineMeta,
        localDevice: page.localDevice,
        adapters,
        query: page.paletteQuery,
      });
    const total = seats.length + threads.length + lines.length;
    if (total === 0) {
      page.paletteActiveIndex = -1;
      host.replaceChildren(
        t("p", "No matching seats, threads, or lines", { className: "pal-empty hint" }),
      );
      return;
    }
    const clampedActive =
      page.paletteActiveIndex >= 0 && page.paletteActiveIndex < total ? page.paletteActiveIndex : 0;
    page.paletteActiveIndex = clampedActive;

    /** @type {HTMLElement[]} */
    const nodes = [];
    let rowIdx = 0;

    if (seats.length > 0) {
      nodes.push(t("div", "Seats", { className: "pal-sec-label" }));
      for (const m of seats) {
        const myIdx = rowIdx++;
        const row = document.createElement("div");
        row.className = `pal-res-row${myIdx === clampedActive ? " is-active" : ""}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(myIdx === clampedActive));
        row.dataset["palIdx"] = String(myIdx);
        row.addEventListener("pointerenter", () => setPaletteActiveIndex(myIdx));

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "pal-row-main";
        const left = document.createElement("span");
        left.className = "pal-row-left";
        left.append(
          t("span", m.lineLabel, { className: "pal-line-chip" }),
          t("span", m.heading, { className: "pal-row-title" }),
        );
        if (m.replyBlocked !== null) {
          const warn = t("span", m.replyBlocked.badge, { className: "pal-row-warn" });
          warn.title = visible(m.replyBlocked.fullText);
          left.append(warn);
        }
        const meta = document.createElement("span");
        meta.className = "pal-row-meta";
        const dot = document.createElement("span");
        dot.className = `pal-st-dot is-${m.state}`;
        meta.append(dot, t("span", m.state, { className: "pal-st-lbl" }));
        openBtn.append(left, meta);
        openBtn.addEventListener("click", () => {
          closePalette();
          if (m.line !== page.line) selectLine(m.line);
          showView("now");
          setEntryMode(false);
          setConstellationMode(false);
          drawerCtrl.openSeatDrawer(m.seat);
        });
        row.append(openBtn);
        if (m.canAttach) {
          const enterBtn = document.createElement("button");
          enterBtn.type = "button";
          enterBtn.className = "btn-subtle sm pal-row-enter";
          enterBtn.title = "Open host session in terminal";
          enterBtn.append(iconEl(document, "terminal", { size: 11 }), t("span", "Enter session"));
          enterBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            void drawerCtrl.enterSeatAction(m.seat, m.line, enterBtn);
          });
          row.append(enterBtn);
        }
        nodes.push(row);
      }
      if (moreSeatsCount > 0) {
        nodes.push(
          t(
            "div",
            moreSeatsOtherLinesOnly
              ? `and ${moreSeatsCount} more on other lines — type to search`
              : `and ${moreSeatsCount} more matching seats — refine search`,
            { className: "pal-more-note" },
          ),
        );
      }
    }

    if (threads.length > 0) {
      nodes.push(t("div", "Threads", { className: "pal-sec-label" }));
      for (const tm of threads) {
        const myIdx = rowIdx++;
        const row = document.createElement("div");
        row.className = `pal-res-row is-thread${myIdx === clampedActive ? " is-active" : ""}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(myIdx === clampedActive));
        row.setAttribute("data-pal-thread", tm.threadId);
        row.dataset["palIdx"] = String(myIdx);
        row.addEventListener("pointerenter", () => setPaletteActiveIndex(myIdx));

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "pal-row-main";
        const left = document.createElement("span");
        left.className = "pal-row-left";
        left.append(
          t("span", tm.lineLabel, { className: "pal-line-chip" }),
          iconEl(document, "threads", { size: 12, className: "pal-line-ic" }),
          t("span", tm.title, { className: "pal-row-title" }),
        );
        const meta = document.createElement("span");
        meta.className = "pal-row-meta";
        const dot = document.createElement("span");
        const dotTone =
          tm.status === "needs_you" ? "blocked" : tm.status === "active" ? "working" : "stopped";
        dot.className = `pal-st-dot is-${dotTone}`;
        meta.append(dot, t("span", tm.statusLabel, { className: "pal-st-lbl" }));
        openBtn.append(left, meta);
        openBtn.addEventListener("click", () => {
          closePalette();
          if (tm.line !== page.line) selectLine(tm.line);
          openBoardThreadsDrawer(tm.threadId);
        });
        row.append(openBtn);
        nodes.push(row);
      }
      if (moreThreadsCount > 0) {
        nodes.push(
          t("div", `and ${moreThreadsCount} more threads — type to filter`, {
            className: "pal-more-note",
          }),
        );
      }
    }

    if (lines.length > 0) {
      nodes.push(t("div", "Lines", { className: "pal-sec-label" }));
      for (const ln of lines) {
        const myIdx = rowIdx++;
        const row = document.createElement("div");
        row.className = `pal-res-row is-line${myIdx === clampedActive ? " is-active" : ""}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(myIdx === clampedActive));
        row.dataset["palIdx"] = String(myIdx);
        row.addEventListener("pointerenter", () => setPaletteActiveIndex(myIdx));

        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "pal-row-main";
        const left = document.createElement("span");
        left.className = "pal-row-left";
        left.append(
          iconEl(document, "orbit", { size: 12, className: "pal-line-ic" }),
          t("span", ln.lineLabel, { className: "pal-row-title" }),
          ...(ln.isCurrent ? [t("span", "current", { className: "pal-cur-badge" })] : []),
          ...(ln.isViewing ? [t("span", "viewing", { className: "pal-view-badge" })] : []),
        );
        const meta = document.createElement("span");
        meta.className = "pal-row-meta";
        meta.append(
          t("span", `${ln.seatCount} ${ln.seatCount === 1 ? "seat" : "seats"}`, {
            className: "pal-st-lbl",
          }),
        );
        openBtn.append(left, meta);
        openBtn.addEventListener("click", () => {
          closePalette();
          if (ln.line !== page.line) selectLine(ln.line);
          showView("now");
          setEntryMode(false);
          setConstellationMode(false);
        });
        row.append(openBtn);
        nodes.push(row);
      }
    }

    host.replaceChildren(...nodes);
  }

  function openPalette() {
    popoversCtrl.hideUiTooltip();
    popoversCtrl.closeAllTopPopovers();
    page.paletteOpen = true;
    page.paletteQuery = "";
    page.paletteActiveIndex = 0;
    const inp = /** @type {HTMLInputElement} */ (el("now-text"));
    inp.value = "";
    showOverlaySurface(el("cmd-palette"), el("palette-backdrop"));
    renderPaletteResults();
    requestAnimationFrame(() => inp.focus());
  }

  function closePalette() {
    if (!page.paletteOpen) return;
    popoversCtrl.closePorcelainMenu();
    page.paletteOpen = false;
    hideOverlaySurface(el("cmd-palette"), el("palette-backdrop"));
  }

  // --- Master Render -----------------------------------------------------------------------------

  function renderBackgroundPill() {
    const pill = el("bg-pill");
    let totalBg = 0;
    for (const snap of collectAllLineSnapshots()) {
      for (const o of snap.objects.values()) {
        if (!isSeat(o)) continue;
        const bg = seatBackground(o);
        if (bg !== null) totalBg += bg.count;
      }
    }
    pill.hidden = totalBg === 0;
    if (totalBg > 0) {
      pill.replaceChildren(iconEl(document, "cloud", { size: 12 }), t("span", String(totalBg)));
    }
  }

  function renderAll() {
    const now = Date.now();
    const aboutBarEl = document.getElementById("line-about-bar");
    if (page.constellationMode) {
      if (aboutBarEl !== null) aboutBarEl.hidden = true;
    } else {
      renderLineAboutBar(
        aboutBarEl,
        page.line,
        currentLineMeta(),
        (ln) => void lineDescribeCtrl.openLineDescribeSheet(ln),
        { role: page.line !== null ? (page.lineRoles.get(page.line) ?? "unknown") : "unknown" },
      );
    }
    drawEndingLines();
    refusedNote.draw();
    forYouCtrl.lookAtSeats();
    rebuildAllLineThreads(page, forYouCtrl.getThreadDecisionState());
    const hiddenAlerts = effectiveHiddenAlertKeys(now);
    const gov = visibleDecisionInbox();
    const otherBlockers = collectOtherLineBlockers();

    // Tab title & favicon alert classification
    const liveQuotaAccounts = collectLiveQuotaAccounts();
    const lineItems = attentionItems(
      page.status.objects,
      page.threads,
      page.localDevice,
      page.priorityOverrides,
      liveQuotaAccounts,
      { skipPersonMessages: page.forYouSupported, me: page.me },
    ).filter((it) => !hiddenAlerts.has(it.key));
    const workingCount = [...page.status.objects.values()].filter(
      (o) => isSeat(o) && stateClass(o["state"]) === "working",
    ).length;
    const fyQuestions = page.forYouSupported ? (page.forYouCounts?.questions ?? 0) : 0;
    const alertState = classifyWebAlertState(
      lineItems,
      gov,
      otherBlockers.length,
      workingCount,
      fyQuestions,
    );
    if (document.title !== alertState.title) document.title = alertState.title;
    const fav = /** @type {HTMLLinkElement | null} */ (document.getElementById("app-favicon"));
    if (fav !== null && !fav.href.endsWith(alertState.favicon)) fav.href = alertState.favicon;

    // Gate live nudge / desktop notification seeding until initial backfill & msg.get drain finish,
    // persist bounded seen IDs in sessionStorage, and ignore historical threads predating activation.
    const activeLine = page.line ?? "default";
    /** @type {{ key: string, threadId: string, title: string, updatedMs: number }[]} */
    const doneThreads = [];
    for (const th of page.threads.values()) {
      if (th.status === "done") {
        doneThreads.push({
          key: `done:${activeLine}:${th.id}`,
          threadId: th.id,
          title: th.title,
          updatedMs: Date.parse(th.updated || ""),
        });
      }
    }
    const activeLinePrefix = `${activeLine}|`;
    let activeMsgInFlight = 0;
    for (const k of page.msgFetching) {
      if (k.startsWith(activeLinePrefix)) activeMsgInFlight += 1;
    }
    let activeMsgQueued = 0;
    for (const job of page.msgFetchQueue) {
      if (job.line === activeLine) activeMsgQueued += 1;
    }
    const nudgeEval = evaluateLiveNudges({
      seeded: page.seenNudgesSeeded,
      backfillDone: page.backfillDone,
      inFlightCount: activeMsgInFlight,
      queueLength: activeMsgQueued,
      seenKeys: page.seenNudgeKeys,
      liveAlertKeys: page.pendingLiveAlertKeys,
      lineActivatedAt: page.lineActivatedAt,
      alerts: lineItems,
      doneThreads,
    });
    const wasSeeded = page.seenNudgesSeeded;
    page.seenNudgesSeeded = nudgeEval.nextSeeded;
    for (const it of lineItems) page.pendingLiveAlertKeys.delete(it.key);
    if (page.seenNudgesSeeded) page.pendingLiveAlertKeys.clear();
    if (nudgeEval.changed && page.line !== null) {
      writePref(`${PREF_SEEN_NUDGES_PREFIX}${page.line}`, JSON.stringify([...page.seenNudgeKeys]));
    }
    const boardNeedKeys = [
      ...otherBlockers.map((b) => `other:${b.line}:${b.seat}:${b.kind}`),
      ...gov.proposals.map((p) => `proposal:${p.proposal_id}`),
      ...gov.joins.map((j) => `join:${j.index}`),
    ];
    let hasFreshBoardNeed = false;
    const readyToSeedBoardNeeds =
      page.connected &&
      page.seenNudgesSeeded &&
      page.pendingLineSnapshots === 0 &&
      page.msgFetching.size === 0 &&
      page.msgFetchQueue.length === 0 &&
      (page.boardFollowingReceived || !page.capabilities.supportsApiV1);
    if (
      !wasSeeded ||
      !page.seenBoardNeedsSeeded ||
      page.pendingLineSnapshots > 0 ||
      page.msgFetching.size > 0 ||
      page.msgFetchQueue.length > 0
    ) {
      for (const k of boardNeedKeys) {
        const isLiveNeed = page.pendingLiveBoardNeedKeys.has(k);
        page.pendingLiveBoardNeedKeys.delete(k);
        if (isLiveNeed && !page.seenBoardNeedKeys.has(k)) {
          page.seenBoardNeedKeys.add(k);
          hasFreshBoardNeed = true;
        } else {
          page.seenBoardNeedKeys.add(k);
        }
      }
      if (readyToSeedBoardNeeds) {
        page.seenBoardNeedsSeeded = true;
        page.pendingLiveBoardNeedKeys.clear();
      }
    } else {
      for (const k of boardNeedKeys) {
        page.pendingLiveBoardNeedKeys.delete(k);
        if (!page.seenBoardNeedKeys.has(k)) {
          page.seenBoardNeedKeys.add(k);
          hasFreshBoardNeed = true;
        }
      }
    }
    const notifyLine = page.line;
    let triggeredHintFromNudge = false;
    for (const it of nudgeEval.freshAlerts) {
      if (!shouldNudgeInQuietMode(it.priority, page.quietMode)) continue;
      if (!triggeredHintFromNudge) {
        triggeredHintFromNudge = true;
        maybeTriggerDesktopNotifyHint();
      }
      playChime(it.priority === "P0", page.notifyPrefs.sound);
      const openAlertSeat = it.seat
        ? makeAlertSeatOpener(drawerCtrl.openSeatDrawer, it.seat, notifyLine)
        : undefined;
      showLiveNudgeBar({
        isOverlay: isOverlaySurface,
        state: page.liveNudgeState,
        cfg: {
          tone: it.priority === "P0" ? "alert" : "question",
          priority: it.priority,
          seat: it.seat ?? "",
          title: it.badge,
          sub: it.detail || it.title,
          ...(openAlertSeat === undefined
            ? {}
            : { actionLabel: "Open seat", onAction: openAlertSeat }),
        },
      });
      fireBackgroundDesktopNotification({
        enabled: page.notifyPrefs.desktop,
        isOverlay: isOverlaySurface,
        title: `batolin · @${it.seat ?? it.badge}`,
        body: it.detail || it.title,
        tag: it.key,
        urgent: it.priority === "P0",
        ...(openAlertSeat === undefined ? {} : { onAction: openAlertSeat }),
      });
    }
    if (
      !triggeredHintFromNudge &&
      hasFreshBoardNeed &&
      (!page.quietMode || alertState.tone === "alert")
    ) {
      maybeTriggerDesktopNotifyHint();
    } else if (!triggeredHintFromNudge) {
      syncDesktopNotifyHint();
    }
    if (nudgeEval.freshAlerts.length === 0 && !page.quietMode) {
      const freshDone = nudgeEval.freshDone[0];
      if (freshDone !== undefined) {
        showLiveNudgeBar({
          isOverlay: isOverlaySurface,
          state: page.liveNudgeState,
          cfg: {
            tone: "done",
            priority: "Done",
            seat: "",
            title: freshDone.title,
            actionLabel: "Open thread",
            onAction: () => {
              showView("collab");
              collabCtrl.selectThread(freshDone.threadId, true);
            },
          },
        });
      }
    }

    renderBackgroundPill();
    popoversCtrl.syncHistoryDot();
    syncTopNotesClasses();

    if (isOverlaySurface) {
      overlayCtrl.render(false);
      return;
    }

    if (isWindowOccluded()) {
      occludedDirty = true;
      return;
    }

    // Line summary badges (single-line Board renders topology chips inside `syncHudChrome` instead)
    const badgesEl = el("line-badges");
    const badgesEmpty = (badgesEl.children?.length ?? badgesEl.childNodes?.length ?? 0) === 0;
    if (page.constellationMode) {
      const snaps = collectAllLineSnapshots();
      let totalWorking = 0;
      for (const s of snaps) {
        for (const o of s.objects.values()) {
          if (isSeat(o) && stateClass(o["state"]) === "working") totalWorking += 1;
        }
      }
      const lineCount = Math.max(page.lineOrder.length, snaps.length);
      const badgeSig = `constellation:${lineCount}:${totalWorking}`;
      if (badgesEmpty || badgesEl.dataset["badgeSig"] !== badgeSig) {
        badgesEl.dataset["badgeSig"] = badgeSig;
        badgesEl.replaceChildren(
          ...(lineCount > 0 ? [t("span", `${lineCount} lines`, { className: "badge-muted" })] : []),
          ...(totalWorking > 0
            ? [t("span", `${totalWorking} working`, { className: "badge-ok" })]
            : []),
        );
      }
    } else if (page.view !== "now" || page.entryMode) {
      const seatCount = [...page.status.objects.values()].filter(isSeat).length;
      const badgeSig = `summary:${seatCount}:${workingCount}`;
      if (badgesEmpty || badgesEl.dataset["badgeSig"] !== badgeSig) {
        badgesEl.dataset["badgeSig"] = badgeSig;
        badgesEl.replaceChildren(
          t("span", `${seatCount} seats`, { className: "badge-muted" }),
          ...(workingCount > 0
            ? [t("span", `${workingCount} working`, { className: "badge-ok" })]
            : []),
        );
      }
    }

    // Triage dock & top-bar needs pill
    if (page.forYouSupported && page.triageOpen) {
      forYouCtrl.render();
    }
    const liveAdapters = Array.isArray(page.localRawStatus?.["adapters"])
      ? page.localRawStatus["adapters"]
      : [];
    renderTriageDock({
      doc: document,
      dockEl: el("triage-dock"),
      needsPill: /** @type {HTMLButtonElement} */ (el("needs-pill")),
      forYouPill: /** @type {HTMLButtonElement | null} */ (document.getElementById("for-you-pill")),
      objects: page.status.objects,
      threads: page.threads,
      localDevice: page.localDevice,
      me: page.me,
      localAccounts: liveQuotaAccounts,
      adapters: liveAdapters,
      archivedAlerts: hiddenAlerts,
      otherLineBlockers: otherBlockers,
      inbox: gov,
      forYouSupported: page.forYouSupported,
      forYouCounts: page.forYouCounts,
      notDeliveredCount: forYouCtrl.syncNotDeliveredExpiry(now),
      forYouElement: forYouCtrl.element,
      focusForYou: page.triageFocusForYou,
      activeTab: page.triageTab,
      onSelectTab: (tab) => {
        page.triageTab = tab;
        page.triageFocusForYou = tab === "for_you";
        if (tab === "for_you") void forYouCtrl.refreshNotDelivered();
        el("triage-dock").removeAttribute("data-sig");
        draw();
      },
      priorityOverrides: page.priorityOverrides,
      triageOpen: page.triageOpen,
      suppressDock: page.entryMode || (page.constellationMode && !page.triageOpen),
      activeIndex: 0,
      now,
      onToggleOpen: () => {
        page.triageOpen = !page.triageOpen;
        if (!page.triageOpen) page.triageFocusForYou = false;
        else {
          popoversCtrl.hideUiTooltip();
          void forYouCtrl.refreshNotDelivered();
        }
        el("triage-dock").removeAttribute("data-sig");
        draw();
      },
      onClear: (seat) => void drawerCtrl.lifecycleSeatAction("seat.clear", seat, page.line ?? ""),
      onOpenThread: (tid) => {
        showView("collab");
        collabCtrl.selectThread(tid, true);
      },
      onInspectSeat: (seat) => drawerCtrl.openSeatDrawer(seat),
      onEnterSeat: (seat, btn) => void drawerCtrl.enterSeatAction(seat, page.line ?? "", btn),
      onJumpOtherLine: (ln, seat) => {
        selectLine(ln);
        setConstellationMode(false);
        setEntryMode(false);
        drawerCtrl.openSeatDrawer(seat);
      },
      onOpenProposal: (p) => void inboxCtrl.openProposalSheet(p),
      onOpenJoin: (j) => inboxCtrl.openJoinSheet(j),
      onOpenDecision: (it) => {
        if (it.question === undefined) return;
        inboxCtrl.openDecisionSheet({
          key: it.key,
          line: page.line ?? "",
          seat: it.seat ?? it.badge,
          priority: it.priority,
          title: it.question.title ?? it.detail ?? it.title,
          detail: it.question.detail ?? it.question.text ?? it.detail,
          ...(it.threadId !== undefined ? { threadId: it.threadId } : {}),
          question: it.question,
        });
      },
      onCyclePriority: (key, cur) => {
        const next = cur === "P0" ? "P1" : cur === "P1" ? "P2" : "P0";
        page.priorityOverrides.set(key, next);
        draw();
      },
    });

    if (page.view === "now") {
      pruneStaleSelectedNodes(page.selectedNodes, page.status.objects);
      syncSelectionBadge();
      renderEntryDesk();

      const lineRootThreads = [...page.threads.values()].filter(
        (th) => th.parent === null && !isSystemNoticeThread(th),
      );
      const openThreadCount = lineRootThreads.filter((r) => r.status !== "done").length;
      const needsThreadCount = lineRootThreads.filter((r) => r.status === "needs_you").length;
      const btdBadge = document.getElementById("board-threads-badge");
      if (btdBadge !== null) {
        const shownCount = openThreadCount > 0 ? openThreadCount : lineRootThreads.length;
        btdBadge.hidden = shownCount === 0;
        btdBadge.textContent = shownCount > 0 ? String(shownCount) : "";
        btdBadge.classList.toggle("has-needs", needsThreadCount > 0);
      }
      syncBoardThreadsVisibility();
      if (page.boardThreadsOpen && !page.constellationMode && !page.entryMode) {
        collabCtrl.renderCollabView(now);
      }

      const activeLineRole = page.lineRoles.get(page.line ?? "") ?? "unknown";
      const activeRuleOpts = {
        localDevice: page.localDevice,
        ...(activeLineRole === "owner" || activeLineRole === "collaborator"
          ? { role: activeLineRole }
          : {}),
      };

      document.body.classList.toggle("has-seat-drawer", page.queueSeat !== null);

      const allSnaps = collectAllLineSnapshots();
      const lineRailEl = document.getElementById("line-rail");
      const lineRailPopEl = document.getElementById("line-rail-popover");
      const showLineRail =
        !page.constellationMode &&
        !page.entryMode &&
        !isOverlaySurface &&
        allSnaps.length >= 2 &&
        page.line !== null;
      document.body.classList.toggle("has-line-rail", showLineRail);
      if (lineRailEl !== null) {
        if (showLineRail) {
          const railEntries = buildRailEntries(allSnaps);
          const railResources = sharedResourceGraph(
            allSnaps,
            page.localDevice,
            page.me,
            liveQuotaAccounts,
          );
          renderLineRail({
            doc: document,
            railEl: lineRailEl,
            popoverEl: lineRailPopEl,
            currentLine: page.line,
            lines: railEntries,
            resources: railResources,
            expandedAll: page.lineRailExpanded,
            animateBus: page.pendingRailAnimateBus,
            onToggleExpandedAll: () => {
              page.lineRailExpanded = !page.lineRailExpanded;
              draw();
            },
            onSelectLine: (ln, dir) => {
              highlightRailSharedResources([], []);
              selectLine(ln);
              const worldEl = document.getElementById("territory-world");
              if (
                dir !== 0 &&
                worldEl !== null &&
                typeof worldEl.animate === "function" &&
                !(
                  typeof globalThis.matchMedia === "function" &&
                  globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
                )
              ) {
                const base = worldEl.style.transform || "";
                worldEl.animate(
                  [
                    { opacity: 0.38, transform: `${base} translateY(${dir * 26}px)` },
                    { opacity: 1, transform: base || "translateY(0px)" },
                  ],
                  { duration: 270, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
                );
              }
              requestAnimationFrame(() => panZoom?.fitToView({}, true));
            },
            onBackToAllLines: () => {
              highlightRailSharedResources([], []);
              setConstellationMode(true, { animate: true });
            },
            onHoverLine: (_ln, sharedDevs, sharedQuotas) => {
              highlightRailSharedResources(sharedDevs, sharedQuotas);
            },
          });
        } else {
          resetRailPeek(lineRailEl);
          lineRailEl.hidden = true;
          lineRailEl.dataset["railSig"] = "";
          if (lineRailPopEl !== null) lineRailPopEl.hidden = true;
          highlightRailSharedResources([], []);
        }
      }

      if (page.constellationMode) {
        const snaps = collectAllLineSnapshots();
        const resources = sharedResourceGraph(snaps, page.localDevice, page.me, liveQuotaAccounts);
        const islands = snaps.map((s) => {
          const objs = [...s.objects.values()];
          const seats = objs.filter(isSeat);
          const hubName = hubOfRules(s.rules);
          const roots = [...s.threads.values()].filter(
            (th) => th.parent === null && !isSystemNoticeThread(th),
          );
          const users = new Set(
            seats.map((o) => resolveSeatUser(o, page.me, page.localDevice)).filter((u) => u !== ""),
          );
          const lMeta = page.lineMeta.get(s.line) ?? null;
          const lRole = page.lineRoles.get(s.line) ?? "unknown";
          return {
            line: s.line,
            ...(lMeta?.title ? { displayName: lMeta.title } : {}),
            about: lMeta?.about ?? null,
            pending: lMeta?.pending ?? false,
            canEdit: lRole !== "collaborator",
            mode: /** @type {"star" | "mesh"} */ (hubName !== null ? "star" : "mesh"),
            team: users.size > 1,
            hubName,
            seats,
            workingCount: seats.filter((o) => stateClass(o["state"]) === "working").length,
            blockedCount: seats.filter((o) => {
              if (isForeignSeat(o, page.me, page.localDevice)) return false;
              const st = stateClass(o["state"]);
              return st === "blocked" || st === "failed";
            }).length,
            waitCount: roots.filter((r) => r.status === "needs_you").length,
            doneTasks: roots.filter((r) => r.status === "done").length,
            totalTasks: roots.length,
          };
        });
        renderConstellationCosmos({
          doc: document,
          viewportEl: el("cosmos-viewport"),
          stageEl: el("cosmos-stage"),
          tooltipEl: el("cosmos-tooltip"),
          currentLine: page.line,
          me: page.me,
          localDevice: page.localDevice,
          islands,
          resources,
          offsets: page.cosmosOffsets,
          savedPositions: page.cosmosPositions,
          focusKey: page.cosmosFocusKey,
          onPositionsChange: (posMap) => {
            page.cosmosPositions = new Map(posMap);
            persistCosmosPositions(page.cosmosPositions);
          },
          onFocusChange: (k) => {
            page.cosmosFocusKey = k;
          },
          onSelectLine: (ln, origin) => {
            selectLine(ln);
            setConstellationMode(false, {
              animate: true,
              originPoint: origin ? { x: origin.cx, y: origin.cy } : null,
            });
          },
          onQuickDispatchLine: (ln) => {
            selectLine(ln);
            setConstellationMode(false, { animate: true });
            openPalette();
          },
          onEditProject: (ln) => {
            void lineDescribeCtrl.openLineDescribeSheet(ln);
          },
        });
      } else if (!page.entryMode && !cameraInteracting) {
        const wildcards = normalizeWildcardPools(page.localRawStatus, page.line ?? "");
        const wcDevices = wildcardPrefixesByDevice(wildcards, page.status.objects.values(), {
          localDevice: page.localDevice,
          me: page.me,
        });
        page.lastLayout = renderTerritoryCanvas({
          doc: document,
          viewportEl: el("territory-viewport"),
          graphHost: el("territory-graph"),
          minimapEl: el("canvas-minimap"),
          tooltipEl: el("canvas-tooltip"),
          metaEl: el("canvas-meta"),
          accountRailEl: el("account-rail"),
          lineBadgesEl: el("line-badges"),
          clearFocusBtn: /** @type {HTMLButtonElement} */ (el("ctrl-clear-focus")),
          resetPosBtn: /** @type {HTMLButtonElement} */ (el("ctrl-reset-pos")),
          objects: page.status.objects,
          line: page.line,
          rules: page.rules,
          messages: page.messages,
          threads: page.threads,
          seenPairs: page.seenPairs,
          rejectedMessages: page.rejectedMessages.values(),
          sent: sentOn.get(page.line ?? "")?.values() ?? [],
          localDevice: page.localDevice,
          me: page.me,
          localAccounts: liveQuotaAccounts,
          lineRole: activeLineRole,
          lens: page.canvasLens,
          permActor: page.permActor,
          permActorMembers: page.permActorMembers,
          permReadOnly: page.lineRoles.get(page.line ?? "") === "collaborator",
          permDryTarget: page.permDryTarget,
          permDryVerdict: page.permDryVerdict,
          showRules: page.showRules,
          activeOnly: page.activeOnly,
          selectedSeat: (page.queueLine ?? page.line) === page.line ? page.queueSeat : null,
          selectedNodes: page.selectedNodes,
          highlightedThread: page.highlightedThread,
          highlightAccount: page.highlightAccount,
          expandedPools: expandedPoolsForLine(page.line),
          ephemeralSeats: deriveRescueSeats(page.status.objects, page.me, page.localDevice),
          collabVisibility: page.collabVisibility,
          nodeOffsets: currentNodeOffsets(),
          primarySeats: page.primarySeats.get(page.line ?? "") ?? new Set(),
          wildcardDevices: wcDevices,
          replyBlockedCauses: page.replyBlockedCauses,
          getCamera: () => panZoom?.getCamera() ?? { tx: 0, ty: 0, scale: 1 },
          onPanToSvg: (x, y, w, h) => panZoom?.panToSvgPoint(x, y, w, h),
          onInteractionChange: (active) => {
            cameraInteracting = active;
          },
          onOffsetsChanged: () => {
            persistNodeOffsets();
            el("ctrl-reset-pos").hidden = currentNodeOffsets().size === 0;
          },
          onSelectSeat: (seat) => drawerCtrl.openSeatDrawer(seat),
          onCustomizeAvatar: (seat, triggerEl) => popoversCtrl.openAvatarPopover(seat, triggerEl),
          onClickOperator: () => openPalette(),
          onSelectPermActor: (actor, dryTarget) => {
            page.permActor = actor;
            page.permActorMembers = [];
            page.permDryTarget = dryTarget ?? "";
            if (dryTarget) {
              const v = dryRunDispatch(
                page.rules,
                page.status.objects,
                page.me,
                actor,
                dryTarget,
                "turn",
                activeRuleOpts,
              );
              page.permDryVerdict = v.verdict;
            } else {
              page.permDryVerdict = null;
            }
            draw();
          },
          onSelectPermGroup: (groupKey, members) => {
            page.permActor = groupKey;
            page.permActorMembers = members;
            page.permDryTarget = "";
            page.permDryVerdict = null;
            draw();
          },
          onInspectRuleAction: () => {
            showRuleChangeGuidance();
          },
          onInspectAirlock: (gate) => {
            showReceipt(
              `Cross-user gate: ${gate.fromUser} -> ${gate.toUser} (max ${gate.maxDeliver})`,
            );
          },
          onToggleNodeSelect: (key) => {
            if (page.selectedNodes.has(key)) page.selectedNodes.delete(key);
            else page.selectedNodes.add(key);
            syncSelectionBadge();
            draw();
          },
          onPortConnect: (_fromSeat, toSeat) => {
            drawerCtrl.openSeatDrawer(toSeat);
          },
          onTogglePool: (poolKey) => {
            const graphHost = document.getElementById("territory-graph");
            const camScale = panZoom?.getScale() ?? 1;
            const before = capturePoolFlipSnapshot(graphHost, camScale);
            const set = expandedPoolsForLine(page.line);
            const isExpanding = !set.has(poolKey);
            if (isExpanding) set.add(poolKey);
            else set.delete(poolKey);
            renderAll();
            syncFlights();
            playPoolFlipAnimation({
              doc: document,
              graphHost,
              flightLayerEl: document.getElementById("spatial-flight-layer"),
              before,
              poolKey,
              isExpanding,
              camScale: panZoom?.getScale() ?? camScale,
            });
          },
          onFoldPools: (poolKeys) => {
            if (poolKeys.length === 0) return;
            const graphHost = document.getElementById("territory-graph");
            const camScale = panZoom?.getScale() ?? 1;
            const before = capturePoolFlipSnapshot(graphHost, camScale);
            const set = expandedPoolsForLine(page.line);
            for (const k of poolKeys) set.delete(k);
            renderAll();
            syncFlights();
            playPoolFlipAnimation({
              doc: document,
              graphHost,
              flightLayerEl: document.getElementById("spatial-flight-layer"),
              before,
              poolKey: poolKeys.length === 1 ? (poolKeys[0] ?? null) : null,
              isExpanding: false,
              camScale: panZoom?.getScale() ?? camScale,
            });
          },
          onCollapseAllPools: () => {
            const graphHost = document.getElementById("territory-graph");
            const camScale = panZoom?.getScale() ?? 1;
            const before = capturePoolFlipSnapshot(graphHost, camScale);
            expandedPoolsForLine(page.line).clear();
            renderAll();
            syncFlights();
            playPoolFlipAnimation({
              doc: document,
              graphHost,
              flightLayerEl: document.getElementById("spatial-flight-layer"),
              before,
              poolKey: null,
              isExpanding: false,
              camScale: panZoom?.getScale() ?? camScale,
            });
          },
          onToggleCollabVis: (user) => {
            const cur = page.collabVisibility.get(user) ?? "blackbox";
            page.collabVisibility.set(user, cur === "blackbox" ? "transparent" : "blackbox");
            draw();
          },
          onHoverAccount: () => {},
          onClickAccount: (acctId) => {
            page.highlightAccount = page.highlightAccount === acctId ? null : acctId;
            draw();
          },
        });

        const permRes = renderPermissionInspector({
          doc: document,
          el: el("perm-inspector"),
          visible: false,
          rules: page.rules,
          objects: page.status.objects,
          me: page.me,
          localDevice: page.localDevice,
          lineRole: activeLineRole,
          actor: page.permActor,
          dryTarget: page.permDryTarget,
          dryTier: page.permDryTier,
          onChangeTarget: (tgt) => {
            page.permDryTarget = tgt;
            const v = dryRunDispatch(
              page.rules,
              page.status.objects,
              page.me,
              page.permActor,
              tgt,
              page.permDryTier,
              activeRuleOpts,
            );
            page.permDryVerdict = v.verdict;
            draw();
          },
          onChangeTier: (tier) => {
            page.permDryTier = tier;
            if (page.permDryTarget) {
              const v = dryRunDispatch(
                page.rules,
                page.status.objects,
                page.me,
                page.permActor,
                page.permDryTarget,
                tier,
                activeRuleOpts,
              );
              page.permDryVerdict = v.verdict;
            }
            draw();
          },
          onExitPermLens: () => setCanvasLens("flow"),
        });
        if (page.canvasLens === "perm") {
          page.permDryTarget = permRes.target;
          page.permDryVerdict = permRes.verdict;
        }
        syncRulesEditChrome();
        if (
          pruneStaleSelectedNodes(page.selectedNodes, page.status.objects, page.lastLayout.pools)
        ) {
          syncSelectionBadge();
        }
      }

      // Bottom thread timeline rail
      const multiRows = page.constellationMode
        ? collectAllLineSnapshots().flatMap((s) =>
            [...s.threads.values()]
              .filter((th) => th.parent === null)
              .sort(threadOrder)
              .map((r) => taskTreeSummary(r.id, s.threads, s.objects))
              .filter((x) => x !== null)
              .map((summary) => ({
                line: s.line,
                summary,
                threads: s.threads,
                objects: s.objects,
              })),
          )
        : undefined;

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
        filter: page.timelineFilter,
        highlightedThread: page.highlightedThread,
        selectedSeat: (page.queueLine ?? page.line) === page.line ? page.queueSeat : null,
        constellationMode: page.constellationMode,
        ...(multiRows !== undefined ? { multiLineRows: multiRows } : {}),
        onFilterChange: (f) => {
          page.timelineFilter = f;
          applyTimelineSize(nextTimelineSize(page.timelineSize, "filter"));
          draw();
        },
        onHighlightThread: (rootId) => {
          if (rootId === null) closeBoardThreadsDrawer();
          else openBoardThreadsDrawer(rootId);
        },
        onOpenThread: (tid) => {
          openBoardThreadsDrawer(tid);
        },
        onInspectSeat: (seat) => drawerCtrl.openSeatDrawer(seat),
        onCloseThread: (rootId) => {
          page.closedThreads.add(rootId);
          draw();
        },
        onJumpLineThread: (ln, rootId) => {
          selectLine(ln);
          setConstellationMode(false);
          openBoardThreadsDrawer(rootId);
        },
      });
    }

    if (page.queueSeat !== null) drawerCtrl.renderSeatDrawer();
  }

  // --- View & Lens Controls ----------------------------------------------------------------------

  /** @param {"now" | "collab" | "dev"} view */
  function showView(view) {
    if (view === "collab") {
      openBoardThreadsDrawer();
      return;
    }
    page.view = view;
    for (const v of /** @type {const} */ (["now", "dev"])) {
      el(`view-${v}`).hidden = v !== view;
    }
    syncTopNotesClasses();
    syncBoardThreadsVisibility();
    for (const b of document.querySelectorAll("nav.views button[data-view]")) {
      b.classList.toggle("selected", b.getAttribute("data-view") === view);
    }
    requestAnimationFrame(() =>
      updateSegmentedSlider("nav-slider", `nav.views button[data-view="${view}"]`, ""),
    );
    if (view === "now") ambient?.redraw();
    if (view === "dev") {
      void opsStatsCtrl.refresh();
      hoursCtrl.renderOpsPanel();
      if (hoursCtrl.isSupported()) void hoursCtrl.refresh();
    }
    draw();
  }

  function syncRulesEditChrome() {
    const isPerm = page.canvasLens === "perm";
    const isCollaborator = page.lineRoles.get(page.line ?? "") === "collaborator";
    document.documentElement.dataset["canvasLens"] = isPerm ? "perm" : "flow";
    const editBtn = document.getElementById("lens-perm-btn");
    if (editBtn !== null) {
      editBtn.classList.toggle("is-on", isPerm);
      editBtn.setAttribute("aria-pressed", String(isPerm));
      editBtn.title = isPerm
        ? "Exit communication rules view (P / Esc)"
        : isCollaborator
          ? "View communication rules (P · read-only)"
          : "View communication rules (P)";
    }
  }

  /**
   * Read-only guidance shown when a user clicks a rule edge or seat badge in the blueprint view.
   * Direct on-canvas rule editing waits for `rules.edit` (#1150).
   */
  function showRuleChangeGuidance() {
    const line = page.line;
    if (line === null) return;
    const role = page.lineRoles.get(line) ?? "unknown";
    const hasOpen = Array.isArray(page.rules?.["open"]) && page.rules["open"].length > 0;
    const hasNonLocalSeat = [...page.status.objects.values()].some(
      (o) =>
        isSeat(o) &&
        !isSeatOnThisComputer(o, page.localDevice) &&
        !(typeof o["user"] === "string" && o["user"] === page.me),
    );
    const isShared = role === "owner" || hasOpen || hasNonLocalSeat;
    showReceipt(formatRuleChangeGuidance(line, role, isShared));
  }

  /** @param {"flow" | "perm"} lens */
  function setCanvasLens(lens) {
    const prev = page.canvasLens;
    page.canvasLens = lens;
    if (prev !== lens) {
      document.documentElement.dataset["tidePhase"] = lens === "perm" ? "rising" : "ebbing";
    }
    if (lens === "perm") {
      const curExists =
        page.permActor !== "__person__" &&
        (page.status.objects.has(page.permActor) || page.permActorMembers.length > 0);
      if (!curExists) {
        const ownSeat = [...page.status.objects.values()].find(
          (o) => isSeat(o) && isSeatOnThisComputer(o, page.localDevice),
        );
        const anySeat = ownSeat ?? [...page.status.objects.values()].find((o) => isSeat(o));
        if (anySeat !== undefined) {
          page.permActor = String(anySeat["seat"]);
          page.permActorMembers = [];
        }
      }
    } else {
      page.permActorMembers = [];
    }
    document.getElementById("lens-flow-btn")?.classList.toggle("is-on", lens === "flow");
    syncRulesEditChrome();
    draw();
  }

  function syncSelectionBadge() {
    const badge = document.getElementById("sel-count-badge");
    if (badge === null) return;
    const count = page.selectedNodes.size;
    badge.hidden = count === 0;
    badge.textContent = count > 0 ? `${count} selected ×` : "";
  }

  /** @param {"pan" | "select"} tool */
  function setCanvasTool(tool) {
    page.canvasTool = tool;
    el("tool-pan-btn").classList.toggle("is-on", tool === "pan");
    el("tool-select-btn").classList.toggle("is-on", tool === "select");
    if (panZoom !== null) {
      panZoom.syncToolMode();
    } else {
      el("territory-viewport").classList.toggle("is-select-mode", tool === "select");
    }
    requestAnimationFrame(() => updateSegmentedSlider("tool-slider", `#tool-${tool}-btn`, ""));
  }

  function updateDefaultViewButton() {
    el("default-view-btn").textContent =
      page.defaultView === "now" ? "Default view: Board" : "Default view: Threads";
  }

  let timelineResizeTimer = 0;
  /** @type {((e: TransitionEvent) => void) | null} */
  let timelineTransitionHandler = null;

  /**
   * Updates `#timeline-dock` height state and, once its layout settles, re-fits the board to view
   * unless the person has moved or zoomed the board themselves (#739).
   * @param {"normal" | "compact" | "expanded"} nextSize
   */
  function applyTimelineSize(nextSize) {
    if (page.timelineSize === nextSize) return;
    page.timelineSize = nextSize;
    if (nextSize !== "compact") popoversCtrl.hideUiTooltip();
    writePref(TIMELINE_SIZE_PREF_KEY, nextSize);
    const dock = el("timeline-dock");
    syncTimelineDockSize(
      document,
      dock,
      el("tl-body"),
      el("tl-toggle-size"),
      page.timelineSize,
      document.getElementById("tl-toggle-tall"),
    );
    if (timelineResizeTimer !== 0) {
      window.clearTimeout(timelineResizeTimer);
      timelineResizeTimer = 0;
    }
    if (timelineTransitionHandler !== null) {
      dock.removeEventListener("transitionend", timelineTransitionHandler);
      timelineTransitionHandler = null;
    }
    const settle = () => {
      if (timelineResizeTimer !== 0) {
        window.clearTimeout(timelineResizeTimer);
        timelineResizeTimer = 0;
      }
      if (timelineTransitionHandler !== null) {
        dock.removeEventListener("transitionend", timelineTransitionHandler);
        timelineTransitionHandler = null;
      }
      ambient?.redraw();
      draw();
      if (
        panZoom !== null &&
        !panZoom.hasUserAdjusted() &&
        page.view === "now" &&
        !page.constellationMode &&
        !page.entryMode
      ) {
        panZoom.fitToView();
      }
    };
    timelineTransitionHandler = (e) => {
      if (e.target === dock && e.propertyName === "flex-basis") {
        settle();
      }
    };
    dock.addEventListener("transitionend", timelineTransitionHandler);
    timelineResizeTimer = window.setTimeout(settle, 250);
  }

  // --- Wiring ------------------------------------------------------------------------------------

  function wire() {
    hydrateStaticIcons();
    popoversCtrl.wireGlobalTooltips();
    syncRulesEditChrome();
    updateSegmentedSlider("tool-slider", `#tool-${page.canvasTool}-btn`);

    // View nav tabs
    for (const b of document.querySelectorAll("nav.views button[data-view]")) {
      b.addEventListener("click", () => {
        const v = b.getAttribute("data-view");
        if (v === "now" || v === "collab" || v === "dev") showView(v);
      });
    }

    // Brand & top controls
    el("brand-home-btn").addEventListener("click", () => {
      showView("now");
      setConstellationMode(!page.constellationMode, { animate: true });
    });
    el("overview-toggle-btn").addEventListener("click", () => {
      showView("now");
      setConstellationMode(!page.constellationMode, { animate: true });
    });
    el("const-exit-btn").addEventListener("click", () =>
      setConstellationMode(false, { animate: true }),
    );
    el("entry-plus-btn").addEventListener("click", () => {
      showView("now");
      setEntryMode(!page.entryMode);
    });
    el("entry-open-board-btn").addEventListener("click", () => setEntryMode(false));
    el("entry-form").addEventListener("submit", (e) => {
      e.preventDefault();
      showReceipt(WRITE_FROM_DETAILS_MESSAGE);
    });

    // Line selector menu (refresh line.list on open so newly created lines appear without reload)
    const buildLineMenuItems = (/** @type {boolean} */ forPalette) => {
      const activeRole =
        page.line !== null ? (page.lineRoles.get(page.line) ?? "unknown") : "unknown";
      return [
        ...(!forPalette
          ? [
              {
                value: "__all_lines__",
                label: "All lines",
                meta: page.lineOrder.length > 0 ? `${page.lineOrder.length}` : "",
                selected: page.constellationMode,
                onSelect: () => {
                  showView("now");
                  if (!page.constellationMode) setConstellationMode(true);
                },
              },
            ]
          : []),
        ...page.lineOrder.map((ln) => {
          const meta = page.lineMeta.get(ln) ?? null;
          const tags = [];
          if (ln === page.current) tags.push("current");
          if (meta?.pending) tags.push("not on the hub yet");
          return {
            value: ln,
            label: formatLineHeading(ln, meta, { maxTitleChars: 24 }),
            meta: tags.join(" · "),
            selected: forPalette ? ln === page.line : !page.constellationMode && ln === page.line,
            onSelect: () => {
              selectLine(ln);
              if (!forPalette && page.constellationMode) setConstellationMode(false);
              if (page.paletteOpen) renderPaletteResults();
            },
          };
        }),
        ...(!page.constellationMode && page.line !== null && activeRole !== "collaborator"
          ? [
              {
                value: "__describe__",
                label: `Name & description (${page.line})…`,
                meta: "",
                selected: false,
                onSelect: () => {
                  if (page.paletteOpen) closePalette();
                  void lineDescribeCtrl.openLineDescribeSheet(page.line ?? "default");
                },
              },
            ]
          : []),
      ];
    };
    const openLineMenu = (
      /** @type {HTMLElement} */ trigger,
      /** @type {boolean} */ forPalette,
    ) => {
      popoversCtrl.openPorcelainMenu(trigger, buildLineMenuItems(forPalette));
      if (trigger.getAttribute("aria-expanded") !== "true") return;
      void loadLines().then(() => {
        popoversCtrl.updatePorcelainMenu(trigger, buildLineMenuItems(forPalette));
      });
    };
    el("line-picker-btn").addEventListener("click", () =>
      openLineMenu(el("line-picker-btn"), false),
    );
    el("pal-line-btn").addEventListener("click", () => openLineMenu(el("pal-line-btn"), true));
    el("line-select").addEventListener("change", (e) => {
      const ln = /** @type {HTMLSelectElement} */ (e.target).value;
      if (ln) {
        selectLine(ln);
        if (page.constellationMode) setConstellationMode(false);
      }
    });
    el("pal-line-select").addEventListener("change", (e) => {
      const ln = /** @type {HTMLSelectElement} */ (e.target).value;
      if (ln) {
        selectLine(ln);
        if (page.paletteOpen) renderPaletteResults();
      }
    });

    // Topbar popovers
    document.getElementById("for-you-pill")?.addEventListener("click", () => {
      showView("now");
      if (page.entryMode) setEntryMode(false);
      if (page.constellationMode) setConstellationMode(false);
      if (page.triageOpen && page.triageTab === "for_you") {
        page.triageOpen = false;
        page.triageFocusForYou = false;
      } else {
        page.triageOpen = true;
        page.triageTab = "for_you";
        page.triageFocusForYou = true;
        void forYouCtrl.refreshNotDelivered();
      }
      el("triage-dock").removeAttribute("data-sig");
      draw();
      if (page.triageOpen) {
        popoversCtrl.hideUiTooltip();
        const stackEl = el("triage-dock").querySelector(".triage-stack");
        if (stackEl instanceof HTMLElement) stackEl.scrollTop = 0;
      }
    });
    el("needs-pill").addEventListener("click", () => {
      showView("now");
      if (page.entryMode) setEntryMode(false);
      if (page.constellationMode) setConstellationMode(false);
      if (page.triageOpen && page.triageTab !== "for_you") {
        page.triageOpen = false;
        page.triageFocusForYou = false;
      } else {
        page.triageOpen = true;
        page.triageTab = "all";
        page.triageFocusForYou = false;
        popoversCtrl.hideUiTooltip();
        void forYouCtrl.refreshNotDelivered();
      }
      el("triage-dock").removeAttribute("data-sig");
      draw();
    });
    el("hours-btn").addEventListener("click", () => {
      hoursCtrl.togglePopover();
    });
    el("history-toggle-btn").addEventListener("click", () => {
      const next = !page.historyPopoverOpen;
      popoversCtrl.closeAllTopPopovers(next ? "history" : null);
      page.historyPopoverOpen = next;
      el("history-toggle-btn").setAttribute("aria-expanded", String(next));
      popoversCtrl.renderHistoryPopover();
    });
    el("notify-toggle-btn").addEventListener("click", () => {
      const next = !page.notifyPopoverOpen;
      popoversCtrl.closeAllTopPopovers(next ? "notify" : null);
      page.notifyPopoverOpen = next;
      el("notify-toggle-btn").setAttribute("aria-expanded", String(next));
      popoversCtrl.renderNotifyPopover();
    });
    el("quiet-toggle-btn").addEventListener("click", () => setQuietMode(!page.quietMode));
    el("quick-dispatch-btn").addEventListener("click", () => openPalette());
    el("skydive-pill").addEventListener("click", () => openPalette());

    // Quick jump palette
    el("palette-backdrop").addEventListener("click", closePalette);
    el("pal-close-btn").addEventListener("click", closePalette);
    el("now-text").addEventListener("input", (e) => {
      page.paletteQuery = /** @type {HTMLInputElement} */ (e.target).value;
      page.paletteActiveIndex = 0;
      renderPaletteResults();
    });
    el("now-text").addEventListener("keydown", (e) => {
      const ke = /** @type {KeyboardEvent} */ (e);
      if (isImeComposing(ke)) return;
      if (ke.key === "ArrowDown" || ke.key === "ArrowUp") {
        const count = el("pal-results").querySelectorAll(".pal-res-row").length;
        if (count === 0) return;
        ke.preventDefault();
        setPaletteActiveIndex(
          nextPaletteIndex(page.paletteActiveIndex, ke.key === "ArrowDown" ? 1 : -1, count),
          { scroll: true },
        );
      }
    });
    el("now-composer").addEventListener("submit", (e) => {
      e.preventDefault();
      const targetBtn =
        el("pal-results").querySelector(".pal-res-row.is-active .pal-row-main") ??
        el("pal-results").querySelector(".pal-res-row button");
      if (targetBtn instanceof HTMLButtonElement) targetBtn.click();
    });
    el("pal-use-line-btn").addEventListener("click", async () => {
      const targetLine = page.line;
      if (targetLine === null || targetLine === page.current) return;
      const r = await ask("line.use", { line: targetLine });
      if (r.ok) {
        page.current = targetLine;
        syncPaletteDefaultLineButton();
        if (page.paletteOpen) renderPaletteResults();
        showReceipt(`Made ${visible(targetLine)} the default line`);
        void loadLines();
      } else {
        showReceipt(`The default line was not changed (${r.error.code})`, true);
      }
    });

    // Canvas lens & tools (single wrench icon toggles read-only blueprint rules view)
    document
      .getElementById("lens-flow-btn")
      ?.addEventListener("click", () => setCanvasLens("flow"));
    el("lens-perm-btn").addEventListener("click", () =>
      setCanvasLens(page.canvasLens === "perm" ? "flow" : "perm"),
    );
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
      if (page.lastLayout === null) return;
      const offsets = computeUrgencyLayoutOffsets(page.lastLayout.nodes, hubOfRules(page.rules));
      const cur = currentNodeOffsets();
      cur.clear();
      for (const [k, v] of offsets) cur.set(k, v);
      persistNodeOffsets();
      draw();
    });
    el("ctrl-reset-pos").addEventListener("click", () => {
      currentNodeOffsets().clear();
      persistNodeOffsets();
      draw();
    });
    el("ctrl-clear-focus").addEventListener("click", () => {
      if (page.boardThreadsOpen) {
        page.boardThreadsOpen = false;
        syncBoardThreadsVisibility();
        scheduleBoardRefitIfUnadjusted();
      }
      page.highlightedThread = null;
      page.highlightAccount = null;
      page.activeOnly = false;
      el("ctrl-active-only").classList.remove("is-on");
      draw();
    });
    document.getElementById("board-threads-btn")?.addEventListener("click", () => {
      if (page.boardThreadsOpen) closeBoardThreadsDrawer();
      else openBoardThreadsDrawer();
    });
    document.getElementById("board-threads-close")?.addEventListener("click", () => {
      closeBoardThreadsDrawer();
    });
    document.getElementById("board-threads-expand")?.addEventListener("click", () => {
      page.boardThreadsExpanded = !page.boardThreadsExpanded;
      writePref(BOARD_THREADS_EXPANDED_PREF_KEY, page.boardThreadsExpanded ? "1" : "0");
      syncBoardThreadsVisibility();
      scheduleBoardRefitIfUnadjusted();
    });
    document.getElementById("board-threads-back")?.addEventListener("click", () => {
      page.boardThreadsMobilePane = "list";
      document.getElementById("board-threads-drawer")?.setAttribute("data-mobile-pane", "list");
    });
    const btdResizer = document.getElementById("board-threads-resizer");
    if (btdResizer !== null) {
      /** @type {{ pointerId: number, startX: number, startWidth: number } | null} */
      let activeResize = null;
      const applyResizedWidth = (/** @type {number} */ rawPx) => {
        const nextW = clampBoardThreadsWidth(rawPx, window.innerWidth);
        page.boardThreadsWidth = nextW;
        if (page.boardThreadsExpanded) {
          page.boardThreadsExpanded = false;
          writePref(BOARD_THREADS_EXPANDED_PREF_KEY, "0");
        }
        writePref(BOARD_THREADS_WIDTH_PREF_KEY, String(nextW));
        syncBoardThreadsVisibility();
      };
      btdResizer.addEventListener("pointerdown", (e) => {
        const pe = /** @type {PointerEvent} */ (e);
        if (pe.button !== 0) return;
        const drawerEl = document.getElementById("board-threads-drawer");
        if (drawerEl === null || window.innerWidth <= 900) return;
        pe.preventDefault();
        activeResize = {
          pointerId: pe.pointerId,
          startX: pe.clientX,
          startWidth: Math.round(drawerEl.getBoundingClientRect().width),
        };
        drawerEl.classList.add("is-resizing");
        try {
          btdResizer.setPointerCapture(pe.pointerId);
        } catch {
          // Synthetic pointer events without live browser capture still resize via window/element move.
        }
      });
      btdResizer.addEventListener("pointermove", (e) => {
        const pe = /** @type {PointerEvent} */ (e);
        if (activeResize === null || pe.pointerId !== activeResize.pointerId) return;
        applyResizedWidth(activeResize.startWidth + (activeResize.startX - pe.clientX));
      });
      const finishResize = (/** @type {PointerEvent} */ pe) => {
        if (activeResize === null || pe.pointerId !== activeResize.pointerId) return;
        activeResize = null;
        document.getElementById("board-threads-drawer")?.classList.remove("is-resizing");
        try {
          if (btdResizer.hasPointerCapture?.(pe.pointerId)) {
            btdResizer.releasePointerCapture(pe.pointerId);
          }
        } catch {
          // Ignore synthetic pointer release errors.
        }
        scheduleBoardRefitIfUnadjusted();
      };
      btdResizer.addEventListener("pointerup", (e) =>
        finishResize(/** @type {PointerEvent} */ (e)),
      );
      btdResizer.addEventListener("pointercancel", (e) =>
        finishResize(/** @type {PointerEvent} */ (e)),
      );
      btdResizer.addEventListener("keydown", (e) => {
        const ke = /** @type {KeyboardEvent} */ (e);
        if (ke.key !== "ArrowLeft" && ke.key !== "ArrowRight") return;
        const drawerEl = document.getElementById("board-threads-drawer");
        if (drawerEl === null || window.innerWidth <= 900) return;
        ke.preventDefault();
        const curW = Math.round(drawerEl.getBoundingClientRect().width);
        applyResizedWidth(curW + (ke.key === "ArrowLeft" ? 28 : -28));
        scheduleBoardRefitIfUnadjusted();
      });
      window.addEventListener("resize", () => {
        if (page.boardThreadsWidth !== null && window.innerWidth > 900) {
          const clamped = clampBoardThreadsWidth(page.boardThreadsWidth, window.innerWidth);
          if (clamped !== page.boardThreadsWidth) {
            page.boardThreadsWidth = clamped;
            syncBoardThreadsVisibility();
          }
        }
      });
    }
    el("tool-pan-btn").addEventListener("click", () => setCanvasTool("pan"));
    el("tool-select-btn").addEventListener("click", () => setCanvasTool("select"));
    el("sel-count-badge").addEventListener("click", () => {
      if (page.selectedNodes.size === 0) return;
      page.selectedNodes.clear();
      syncSelectionBadge();
      draw();
    });
    el("zoom-out-btn").addEventListener("click", () => panZoom?.zoomBy(0.84));
    el("zoom-in-btn").addEventListener("click", () => panZoom?.zoomBy(1.18));
    el("zoom-pct-btn").addEventListener("click", () => panZoom?.resetView());
    el("zoom-fit-btn").addEventListener("click", () => panZoom?.fitToView());
    el("zoom-map-btn").addEventListener("click", () => {
      page.showMiniMap = !page.showMiniMap;
      el("canvas-minimap").hidden = !page.showMiniMap;
      el("zoom-map-btn").classList.toggle("is-on", page.showMiniMap);
    });
    el("zoom-const-btn").addEventListener("click", () =>
      setConstellationMode(true, { animate: true }),
    );

    // Timeline dock collapse / expand controls
    syncTimelineDockSize(
      document,
      el("timeline-dock"),
      el("tl-body"),
      el("tl-toggle-size"),
      page.timelineSize,
      document.getElementById("tl-toggle-tall"),
    );
    el("tl-toggle-tall").addEventListener("click", (e) => {
      e.stopPropagation();
      applyTimelineSize(nextTimelineSize(page.timelineSize, "tall"));
    });
    el("tl-toggle-size").addEventListener("click", (e) => {
      e.stopPropagation();
      applyTimelineSize(nextTimelineSize(page.timelineSize, "toggle"));
    });
    document.querySelector("#timeline-dock .tl-head")?.addEventListener("dblclick", (e) => {
      const target = /** @type {Element | null} */ (e.target);
      if (target !== null && target.closest("button") !== null) return;
      applyTimelineSize(nextTimelineSize(page.timelineSize, "dblclick"));
    });

    // Seat Drawer
    el("drawer-backdrop").addEventListener("click", () => drawerCtrl.closeDrawer());
    el("drawer-close").addEventListener("click", () => drawerCtrl.closeDrawer());
    el("drawer-tab-overview").addEventListener("click", () => drawerCtrl.setDrawerTab("overview"));
    el("drawer-tab-transcript").addEventListener("click", () =>
      drawerCtrl.setDrawerTab("transcript"),
    );
    for (const b of el("drawer-tx-filters").querySelectorAll("button[data-tx-filter]")) {
      b.addEventListener("click", () => {
        const f = b.getAttribute("data-tx-filter");
        if (f === "all" || f === "chat" || f === "tools") {
          page.transcriptFilter = f;
          for (const x of el("drawer-tx-filters").querySelectorAll("button[data-tx-filter]")) {
            x.classList.toggle("is-on", x === b);
          }
          drawerCtrl.renderSeatTranscript();
        }
      });
    }
    el("drawer-compose-input").addEventListener("input", (e) => {
      const ta = /** @type {HTMLTextAreaElement} */ (e.target);
      drawerCtrl.handleComposeInputChange(ta.value, ta.selectionStart ?? ta.value.length);
    });
    el("drawer-compose-input").addEventListener("keydown", (e) => {
      const ke = /** @type {KeyboardEvent} */ (e);
      if (isImeComposing(ke)) return;
      if (drawerCtrl.handleComposeKeydown(ke)) return;
      if (shouldSendOnComposeKeydown(ke)) {
        ke.preventDefault();
        void drawerCtrl.sendSeatMessage();
      }
    });
    el("drawer-compose-input").addEventListener("paste", (e) => {
      const ce = /** @type {ClipboardEvent} */ (e);
      const dt = ce.clipboardData;
      if (dt === null || dt.files.length === 0) return;
      const hasPlainText = dt.getData("text/plain") !== "";
      let anyTextFile = false;
      for (let i = 0; i < dt.files.length; i += 1) {
        const f = dt.files[i];
        if (f !== undefined && isSupportedPlainTextFile(f)) {
          anyTextFile = true;
          break;
        }
      }
      if (!hasPlainText || anyTextFile) {
        ce.preventDefault();
        void drawerCtrl.attachPlainTextFiles(dt.files);
      }
    });
    el("drawer-compose-attach").addEventListener("click", () => {
      const fileInp = /** @type {HTMLInputElement | null} */ (
        document.getElementById("drawer-compose-file")
      );
      fileInp?.click();
    });
    el("drawer-compose-file").addEventListener("change", (e) => {
      const fileInp = /** @type {HTMLInputElement} */ (e.target);
      if (fileInp.files && fileInp.files.length > 0) {
        void drawerCtrl.attachPlainTextFiles(fileInp.files);
      }
      fileInp.value = "";
    });
    el("drawer-compose-at").addEventListener("click", () => {
      popoversCtrl.hideUiTooltip();
      drawerCtrl.openFanoutPicker();
    });
    el("drawer-composer").addEventListener("dragover", (e) => {
      const de = /** @type {DragEvent} */ (e);
      if (de.dataTransfer?.types?.includes("Files")) {
        de.preventDefault();
        el("drawer-composer").classList.add("drag-over");
      }
    });
    el("drawer-composer").addEventListener("dragleave", (e) => {
      const de = /** @type {DragEvent} */ (e);
      const related = de.relatedTarget instanceof Node ? de.relatedTarget : null;
      if (related === null || !el("drawer-composer").contains(related)) {
        el("drawer-composer").classList.remove("drag-over");
      }
    });
    el("drawer-composer").addEventListener("drop", (e) => {
      const de = /** @type {DragEvent} */ (e);
      el("drawer-composer").classList.remove("drag-over");
      if (de.dataTransfer?.files && de.dataTransfer.files.length > 0) {
        de.preventDefault();
        void drawerCtrl.attachPlainTextFiles(de.dataTransfer.files);
      }
    });
    el("drawer-compose-turn").addEventListener("change", (e) => {
      if (/** @type {HTMLInputElement} */ (e.target).checked)
        drawerCtrl.setComposeDeliverNow(false);
    });
    el("drawer-compose-now").addEventListener("change", (e) => {
      if (/** @type {HTMLInputElement} */ (e.target).checked) drawerCtrl.setComposeDeliverNow(true);
    });
    el("drawer-composer").addEventListener("submit", (e) => {
      e.preventDefault();
      void drawerCtrl.sendSeatMessage();
    });

    // Decision Inbox, External Link & Seat Form confirmation backdrops
    el("proposal-backdrop").addEventListener("click", () => inboxCtrl.closeProposalSheet());
    el("link-confirm-backdrop").addEventListener("click", () => drawerCtrl.closeLinkConfirm());
    el("seat-form-backdrop").addEventListener("click", () => {
      if (!seatFormCtrl.isSeatFormWriting()) seatFormCtrl.closeSeatFormSheet();
    });
    document.getElementById("seat-rebind-backdrop")?.addEventListener("click", () => {
      if (!seatRebindCtrl.isRebindSeatWriting()) seatRebindCtrl.closeRebindSeatSheet();
    });
    document.getElementById("line-describe-backdrop")?.addEventListener("click", () => {
      if (!lineDescribeCtrl.isLineDescribeWriting()) lineDescribeCtrl.closeLineDescribeSheet();
    });
    el("new-seat-btn").addEventListener("click", () => void seatFormCtrl.openNewSeatSheet());

    // Board threads drawer search
    el("tasks-search").addEventListener("input", (e) => {
      page.collabSearch = /** @type {HTMLInputElement} */ (e.target).value;
      draw();
    });

    // Ops view (`#view-dev`)
    updateDefaultViewButton();
    el("default-view-btn").addEventListener("click", () => {
      page.defaultView = page.defaultView === "now" ? "collab" : "now";
      writePref(PREF_DEFAULT_VIEW, page.defaultView);
      updateDefaultViewButton();
    });
    el("log-filter").addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(/** @type {HTMLFormElement} */ (e.target));
      page.filters = {
        seat: String(fd.get("seat") ?? "").trim(),
        subject: String(fd.get("subject") ?? "").trim(),
      };
      el("log").replaceChildren();
      followLineLog();
    });
    el("rules-check-btn").addEventListener("click", () => void opsCtrl.checkCurrentRules());
    el("rules-edit-btn").addEventListener("click", () => void opsCtrl.startRulesEdit());
    el("rules-save-btn").addEventListener("click", () => void opsCtrl.saveEditedRules());
    el("rules-cancel-btn").addEventListener("click", () => opsCtrl.cancelRulesEdit());
    el("accounts-again").addEventListener("click", () => void opsCtrl.loadAccounts());
    el("account-add-btn").addEventListener("click", () => {
      opsCtrl.syncAccountHostSelect();
      el("account-add-form").hidden = !el("account-add-form").hidden;
    });
    el("acct-add-host").addEventListener("change", () => opsCtrl.syncAccountHostSelect());
    el("acct-add-cancel").addEventListener("click", () => {
      el("account-add-form").hidden = true;
    });
    el("account-add-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const host = /** @type {HTMLSelectElement} */ (el("acct-add-host")).value;
      const dir = /** @type {HTMLInputElement} */ (el("acct-add-dir")).value.trim();
      const ok = await opsCtrl.addAccount(host, dir);
      if (ok) {
        /** @type {HTMLInputElement} */ (el("acct-add-dir")).value = "";
        el("account-add-form").hidden = true;
      }
    });
    el("doctor-again").addEventListener("click", () => void opsCtrl.loadDoctor());
    document.getElementById("stats-again")?.addEventListener("click", () => {
      void opsStatsCtrl.refresh({ force: true });
    });
    for (const btn of document.querySelectorAll("#stats-windows button[data-stats-win]")) {
      btn.addEventListener("click", () => {
        const win = btn.getAttribute("data-stats-win");
        if (win === "1h" || win === "24h" || win === "7d") {
          opsStatsCtrl.setWindow(win);
        }
      });
    }

    // Outside-click dismissal for top popovers
    document.addEventListener("pointerdown", (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target === null) return;
      if (
        target.closest(
          "#ui-menu, #line-picker-btn, #pal-line-btn, #avatar-popover, #history-popover, #history-toggle-btn, #notify-popover, #notify-toggle-btn, #hours-popover, #hours-btn, #bg-popover, #bg-pill",
        ) === null
      ) {
        popoversCtrl.closeAllTopPopovers();
      }
      if (
        target.closest("#drawer-ref-popover, #drawer-compose-at, #drawer-compose-input") === null
      ) {
        drawerCtrl.closeRefPopover();
      }
      if (page.triageOpen && popoversCtrl.shouldDismissTriageOutside(target)) {
        page.triageOpen = false;
        page.triageFocusForYou = false;
        el("triage-dock").removeAttribute("data-sig");
        draw();
      }
      if (hubNoticesCtrl.isTopListOpen() && target.closest("#hub-notices") === null) {
        hubNoticesCtrl.collapseTopList();
      }
    });

    // Global keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      if (isOverlaySurface || isImeComposing(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (page.paletteOpen) closePalette();
        else openPalette();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ".") {
        e.preventDefault();
        showView("now");
        setEntryMode(!page.entryMode);
        return;
      }
      if (e.key === "Escape") {
        if (popoversCtrl.isPorcelainMenuOpen()) {
          e.preventDefault();
          popoversCtrl.closePorcelainMenu();
        } else if (popoversCtrl.isAvatarPopoverOpen()) {
          e.preventDefault();
          popoversCtrl.closeAvatarPopover();
        } else if (hoursCtrl.isPopoverOpen()) {
          e.preventDefault();
          hoursCtrl.closePopover({ restoreFocus: true });
        } else if (seatRebindCtrl.isRebindSeatOpen()) {
          e.preventDefault();
          if (!seatRebindCtrl.isRebindSeatWriting()) seatRebindCtrl.closeRebindSeatSheet();
        } else if (lineDescribeCtrl.isLineDescribeOpen()) {
          e.preventDefault();
          if (!lineDescribeCtrl.isLineDescribeWriting()) lineDescribeCtrl.closeLineDescribeSheet();
        } else if (seatFormCtrl.isSeatFormOpen()) {
          e.preventDefault();
          if (!seatFormCtrl.isSeatFormWriting()) seatFormCtrl.closeSeatFormSheet();
        } else if (drawerCtrl.isLinkConfirmOpen()) {
          e.preventDefault();
          drawerCtrl.closeLinkConfirm();
        } else if (
          page.activeProposal !== null ||
          page.activeJoin !== null ||
          page.activeDecision !== null
        ) {
          e.preventDefault();
          inboxCtrl.closeProposalSheet();
        } else if (page.paletteOpen) {
          e.preventDefault();
          closePalette();
        } else if (drawerCtrl.isRefPopoverOpen()) {
          e.preventDefault();
          drawerCtrl.closeRefPopover();
        } else if (page.queueSeat !== null) {
          e.preventDefault();
          drawerCtrl.closeDrawer();
        } else if (page.triageOpen) {
          e.preventDefault();
          page.triageOpen = false;
          page.triageFocusForYou = false;
          el("triage-dock").removeAttribute("data-sig");
          draw();
        } else if (hubNoticesCtrl.isTopListOpen()) {
          e.preventDefault();
          hubNoticesCtrl.collapseTopList();
        } else if (page.selectedNodes.size > 0) {
          e.preventDefault();
          page.selectedNodes.clear();
          syncSelectionBadge();
          draw();
        } else if (page.canvasLens === "perm") {
          e.preventDefault();
          setCanvasLens("flow");
        } else if (page.boardThreadsOpen) {
          e.preventDefault();
          closeBoardThreadsDrawer();
        } else {
          popoversCtrl.closeAllTopPopovers();
        }
        return;
      }
      if (isEditableTarget(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "g") setConstellationMode(!page.constellationMode, { animate: true });
      else if (k === "p") setCanvasLens(page.canvasLens === "perm" ? "flow" : "perm");
      else if (k === "f") panZoom?.fitToView();
      else if (k === "0") panZoom?.resetView();
      else if (k === "h") setCanvasTool("pan");
      else if (k === "v") setCanvasTool("select");
      else if (k === "t") {
        page.triageOpen = !page.triageOpen;
        if (page.triageOpen) void forYouCtrl.refreshNotDelivered();
        el("triage-dock").removeAttribute("data-sig");
        draw();
      }
    });

    // Ambient canvas & pan/zoom controller
    if (!isOverlaySurface) {
      ambient = initAmbientCanvas(/** @type {HTMLCanvasElement} */ (el("canvas-ambient")));
      panZoom = initCanvasPanZoom(
        el("territory-viewport"),
        el("territory-world"),
        el("constellation-view"),
        el("marquee-box"),
        {
          isConstellation: () => page.constellationMode,
          getToolMode: () => page.canvasTool,
          onEnterConstellation: () => {
            if (!page.constellationMode && page.lineOrder.length > 1) {
              setConstellationMode(true, { animate: true });
            }
          },
          onExitConstellation: () => {
            if (page.constellationMode) setConstellationMode(false, { animate: true });
          },
          onCameraChange: (cam) => {
            ambient?.setCamera(cam.tx, cam.ty, cam.scale);
            el("zoom-pct-btn").textContent = `${Math.round(cam.scale * 100)}%`;
          },
          onMarqueeSelect: (rect, additive) => {
            const next = additive ? new Set(page.selectedNodes) : new Set();
            for (const key of collectMarqueeContainedKeys(el("territory-graph"), rect)) {
              next.add(key);
            }
            page.selectedNodes = next;
            syncSelectionBadge();
            draw();
          },
          onClearSelection: () => {
            if (page.selectedNodes.size > 0) {
              page.selectedNodes.clear();
              syncSelectionBadge();
              draw();
            }
          },
        },
      );
    }

    const topNotesEl = document.querySelector(".top-notes");
    if (topNotesEl !== null && typeof MutationObserver !== "undefined") {
      const topNotesObserver = new MutationObserver(() => syncTopNotesClasses());
      for (const child of topNotesEl.children) {
        topNotesObserver.observe(child, { attributes: true, attributeFilter: ["hidden"] });
      }
      syncTopNotesClasses();
    }

    page.queueRefresh = refresher(
      {
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: (h) => window.clearTimeout(/** @type {number} */ (h)),
        setInterval: (fn, ms) => window.setInterval(fn, ms),
        clearInterval: (h) => window.clearInterval(/** @type {number} */ (h)),
      },
      () => {
        if (page.queueSeat !== null && !isWindowOccluded()) void drawerCtrl.loadQueue();
      },
    );
    if (!isOverlaySurface) {
      syncCanvasModeVisibility();
    }
    showView(page.view);
  }

  async function main() {
    wire();
    const s = await startSession({
      location,
      history,
      sessionStorage,
      navigator,
      fetch: (u, o) => fetch(u, o),
    });
    if ("problem" in s) {
      end(PROBLEM_TEXT[s.problem]);
      return;
    }
    page.credential = s.credential;
    connect(1000);
  }

  void main();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  startBrowserApp();
}
