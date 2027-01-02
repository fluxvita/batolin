// Slide-over seat detail drawer (spec §4.13 "席位详情", §4.13 "进入", 0036 read-only transcript):
//   - Calls `seat.enter` with `{ line, seat }` only; never synthesizes attach CLI commands.
//   - When `seat.enter` returns `{ opened: false, command }`, copies and surfaces `command.shell`.
//   - Supports `seat.start`, `seat.stop`, `seat.clear` with `{ seat }` only.
//   - Follows `seat.transcript.follow` for local seats and displays `queue.list` + state object fields.
//   - Enables the seat composer for the user's own seats (decision 0042, spec §4.13/§4.14):
//     defaults to "When this turn ends" (`deliver: "turn"`), offers "Now" (`deliver: "now"`,
//     `urgent: true`) with an explicit caveat, surfaces `rules.show.cannot_answer`, reflects
//     `log.follow` `rejected` entries in-place, and falls back gracefully if sending is unavailable.
// Pure DOM nodes only; 100% CSP safe.

import { seatStateLabel } from "./canvas-shared.js";
import {
  buildPersonPublishParams,
  canDropQueueStage,
  canShowSeatConversation,
  describeQueueDropReply,
  describeReplyBlocked,
  describeSeatOpenExposure,
  extractHandedLogRecord,
  extractRejectedLogRecord,
  extractTurnEndedLogRecord,
  formatDeliveryLimitNotice,
  formatForeignSeatNote,
  formatPersonPublishError,
  formatQueueAge,
  formatQueueBeginning,
  formatQueueSender,
  formatRejectedReason,
  getTurnEndedForSeat,
  hasArrivedReplyToMessage,
  isCanonicalMessageUlid,
  isDroppedByPersonRecord,
  isSendingUnavailableError,
  parseCannotAnswer,
  parseMsgSentResult,
  parseSeatEnterResult,
  recordTurnEnded,
  rememberSeatDeviceName,
  resolveSeatSandbox,
} from "./capabilities.js";
import { syncMessageJumpRail } from "./collab.js";
import {
  applyInlineMentionCompletion,
  buildDrawerReferenceItems,
  countOtherOwnSeats,
  createTranscriptQuotePart,
  detectReferenceTrigger,
  formatByteSizeShort,
  formatSendButtonLabel,
  MAX_PARTS,
  MAX_PARTS_BYTES,
  MAX_RECIPIENTS,
  normalizeAlsoTo,
  normalizePartsCount,
  readPlainTextFile,
  renderDrawerFanoutBar,
  renderDrawerPartsTray,
  renderDrawerRefPopover,
  renderMessageExtras,
  stripReferenceTriggerToken,
  summarizeMessageContent,
  summarizeStagedParts,
  toAskedParts,
  validatePartsAndBody,
} from "./drawer-compose.js";
import {
  contextReading,
  formatSeatHeading,
  formatTranscriptTime,
  groupTranscriptTurns,
  hostCapabilities,
  isAskQuestionTool,
  isForeignSeat,
  isSeat,
  normalizeTranscript,
  parseAskQuestionPayload,
  resumeTranscript,
  SEAT_ABOUT_MAX,
  SEAT_TITLE_MAX,
  seatBackground,
  seatDisplayInfo,
  seatQuestion,
  seatTitle,
  stateClass,
  validateDescriptionField,
} from "./graph.js";
import { getLanguage, ours } from "./i18n.js";
import { hostIconName, iconEl } from "./icons.js";
import { queueRows, seatRow } from "./model.js";
import {
  hideOverlaySurface,
  morphButtonInPlace,
  showOverlaySurface,
  triggerShake,
  updateSegmentedSlider,
} from "./motion.js";
import { anotherComputerLabel, isElsewhereUnnamed, isSeatHere } from "./not-delivered.js";
import { postNativeOverlay } from "./overlay.js";
import {
  hasUnseenChar,
  quoted,
  renderMarkdown,
  renderPlainText,
  stripMarkdownPlain,
  textElement,
  visible,
} from "./text.js";
import { isSystemNoticeThread, parseLinks, parseSafeLinkUrl, rootOf } from "./threads.js";
import { t as say } from "./words-seat.js";
import { formatHoursUntil, formatSeatClosedBanner, parseSeatClosed } from "./work-hours.js";

/** @param {string} tag @param {unknown} text @param {{ className?: string, multiline?: boolean }} [o] */
function t(tag, text, o) {
  return textElement(document, tag, text, o);
}

const LINK_CONFIRM_ARM_MS = 400;

/** The entries of a conversation kept on the page; as many as one stream gives first (4.14). */
const TX_KEPT = 200;
/** Coalescing window (ms) for rapid `seat.transcript.follow` `entry` bursts. */
export const TX_STREAM_THROTTLE_MS = 85;
/** Concise notice shown in the single-column drawer when a host adapter provides no transcript. */
export const NO_TRANSCRIPT_HOST_NOTE =
  "This host's adapter does not provide a live session transcript.";
/** The first and the longest wait before a conversation is followed again (ms). */
const TX_RETRY_MIN_MS = 1_000;
const TX_RETRY_MAX_MS = 30_000;
/**
 * @typedef {"connection" | "reading" | "noSession" | "gone"} TxBrokenKind
 */
/** @param {TxBrokenKind} kind */
function txBrokenText(kind) {
  switch (kind) {
    case "connection":
      return say("drawer.txBrokenConnection");
    case "reading":
      return say("drawer.txBrokenReading");
    case "noSession":
      return say("drawer.txBrokenNoSession");
    case "gone":
      return say("drawer.txBrokenGone");
  }
}

/** A time of this computer's day, HH:MM. @param {number} ms */
function hourMinute(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * @param {{
 *   page: any,
 *   el: (id: string) => HTMLElement,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   sendWs: (frame: Record<string, unknown>) => boolean,
 *   captureFocusTarget: () => HTMLElement | null,
 *   restoreFocusTarget: (node: HTMLElement | null) => void,
 *   closeMenus: () => void,
 *   copyText: (text: string, btn?: HTMLElement | null) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   recordHistory: (entry: { kind: "gov" | "seat" | "snooze", line: string, seat: string, summary: string }) => void,
 *   openRemoveSeatSheet?: (seat: string, line: string) => void,
 *   openRebindSeatSheet?: (seat: string, line: string) => void,
 *   openSeatThreads?: (seat: string, line: string, threadId: string) => void,
 *   openOpsHours?: () => void,
 *   isHoursSupported?: () => boolean,
 *   hoursSourcesHeld?: () => boolean | null,
 *   whyGone?: (seat: string) => string | null,
 *   onSubject?: () => void,
 *   draw: () => void,
 *   linkConfirmArmMs?: number,
 *   sentPollMs?: number,
 *   sentPollMaxMs?: number,
 * }} deps
 */
export function createSeatDrawerController(deps) {
  const { page, el } = deps;
  /** @type {HTMLElement | null} */
  let lastFocusBeforeDrawer = null;
  let lastTxSig = "";
  /** @type {string | null} */
  let lastTxSeat = null;
  /** @type {import("./graph.js").TranscriptItem | null} */
  let lastFirstEntry = null;
  /** @type {import("./graph.js").TranscriptItem | null} */
  let lastTailEntry = null;
  /** @type {Set<import("./graph.js").TranscriptItem>} */
  const expandedStepEntries = new Set();
  /** @type {Set<string>} */
  const expandedFallbackKeys = new Set();
  /** @type {Set<import("./graph.js").TranscriptItem>} */
  const collapsedLiveEntries = new Set();
  /** @type {Map<HTMLDetailsElement, import("./graph.js").TranscriptItem[]>} */
  let renderedFoldSteps = new Map();
  let lastRenderWasLive = false;
  let transcriptReplaySynced = false;
  let txRenderGen = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let txRenderTimer = null;
  /** @type {number | null} */
  let txLastEntryRenderAt = null;
  let txPendingRender = false;
  /**
   * Hosts discovered via `seat.transcript.follow` `not_available` to have no session transcript
   * reader on the connected local process (complementing `adapter.transcript === false`).
   * @type {Set<string>}
   */
  const nonTranscriptHosts = new Set();
  /** Why the conversation shown is not live now (null: it is, or none is followed). */
  /** @type {TxBrokenKind | null} */
  let txBroken = null;
  /** Since when (ms); kept while it is not, whatever the reason has become. */
  let txBrokenAt = 0;
  /** Whether the page should request `line_breaks: true` on `seat.transcript.follow` (4.13/4.14). */
  let txWantLineBreaks = true;
  /** Whether the active transcript stream confirmed `{ line_breaks: true }` in its `following` result. */
  let txLineBreaksActive = false;
  /** Whether the current `seat.transcript.follow` stream has delivered `synced`. */
  let txStreamSynced = false;
  /** Consecutive `lost` events received before `synced` while requesting `line_breaks: true`. */
  let txLostBeforeSynced = 0;
  /** Since when the page has no connection (null: it has one). */
  /** @type {number | null} */
  let lostAt = null;
  /**
   * What the drawer has of its seat: nothing yet, its state object, or none any more (it was
   * removed, or has another name).
   * @type {"unknown" | "known" | "gone"}
   */
  let subject = "unknown";
  /** The session the seat had last, to tell whether it is the same one that comes back. */
  /** @type {string | null} */
  let lastSession = null;
  /** The computer the seat was on last ("": this one). */
  let lastDevice = "";
  /** Said above the conversation once the name is there again (empty: nothing to say). */
  let backNote = "";
  /** The same beside a draft: it was written to the one before. */
  let backDraftNote = "";
  /** The entries read anew after a break, until all are there (null: not reading anew). */
  /** @type {import("./graph.js").TranscriptItem[] | null} */
  let txAgain = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let txRetry = null;
  let txRetryMs = TX_RETRY_MIN_MS;
  /** The session last asked for after a refusal: followOnceThere. */
  let txAskedFor = "";
  /** When it was last live from its start on (ms). */
  let txLiveAt = 0;
  /** @type {HTMLElement | null} */
  let lastFocusBeforeLinkConfirm = null;
  let linkConfirmOpen = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let linkConfirmArmTimer = null;
  /** @type {((ev: KeyboardEvent) => void) | null} */
  let linkConfirmKeyHandler = null;
  /** @type {Map<string, string>} */
  const draftsBySeat = new Map();
  /**
   * Last draft string filled by clicking an `ask_question` card option per seat, so subsequent
   * option clicks never overwrite a draft typed or edited by the person.
   * @type {Map<string, string>}
   */
  const lastAskFilledBySeat = new Map();
  /** @type {Set<string>} */
  const expandedReplyKeys = new Set();
  /** @type {Map<string, Set<string>>} */
  const extraRecipientsBySeat = new Map();
  /** @type {Map<string, Map<number, Set<string>>>} */
  const askSelectionsBySeg = new Map();
  /**
   * When a multi-seat send succeeds for some seats and fails for others, keeps only the unsent
   * failed seats active for retry of that draft while remembering the full recipient cohort so
   * `also_to` on retry still names every other recipient (including those already reached, 0059 §4).
   * Scoped strictly to that draft: cleared once the text is emptied, once the drawer is closed and
   * a new message is begun, or once `"For you"` sends/clears the shared seat draft.
   * @type {Map<string, { remaining: string[], allRecipients: string[], body: string, closedOnce: boolean }>}
   */
  const retryBySeat = new Map();
  let drawerOpenGen = 0;

  /** @param {string} key */
  function clearComposerExtras(key) {
    partsBySeat.delete(key);
    lastAskFilledBySeat.delete(key);
    pendingSecretsBySeat.delete(key);
    confirmedSecretsBySeat.delete(key);
    extraRecipientsBySeat.delete(key);
    retryBySeat.delete(key);
  }

  /**
   * Clears picked options on any rendered `ask_question` card for `(targetLine, targetSeat)` once
   * a message is sent so picked state resets cleanly and clicking an option again fills the box.
   * @param {string | null} targetLine
   * @param {string} targetSeat
   */
  function clearAskSelectionsForSeat(targetLine, targetSeat) {
    const prefix = `${targetLine ?? ""}|${targetSeat}|`;
    let hadAny = false;
    for (const [k, selMap] of askSelectionsBySeg) {
      if (!k.startsWith(prefix)) continue;
      if (selMap.size > 0) hadAny = true;
      selMap.clear();
      askSelectionsBySeg.delete(k);
    }
    lastAskFilledBySeat.delete(seatKey(targetLine, targetSeat));
    if (
      hadAny &&
      page.queueSeat === targetSeat &&
      drawerLine() === targetLine &&
      document.getElementById("drawer-tx-list") !== null
    ) {
      lastTxSig = "";
      renderSeatTranscript();
    }
  }

  function markActiveRetryClosed() {
    if (page.queueSeat === null) return;
    const curKey = seatKey(drawerLine(), page.queueSeat);
    const curRetry = retryBySeat.get(curKey);
    if (curRetry !== undefined) {
      if (
        (draftsBySeat.get(curKey) ?? "").trim() === "" &&
        (partsBySeat.get(curKey)?.length ?? 0) === 0
      ) {
        clearComposerExtras(curKey);
      } else {
        curRetry.closedOnce = true;
      }
    }
  }
  /** @type {Map<string, import("./drawer-compose.js").StagedComposerPart[]>} */
  const partsBySeat = new Map();
  /** @type {Map<string, Extract<import("./drawer-compose.js").StagedComposerPart, { kind: "file" }>[]>} */
  const pendingSecretsBySeat = new Map();
  /** @type {Map<string, Set<string>>} */
  const confirmedSecretsBySeat = new Map();
  /** @type {{ open: boolean, kind: "at" | "hash", pickerOnly: boolean, trigger: import("./drawer-compose.js").ReferenceTrigger | null, items: import("./drawer-compose.js").DrawerReferenceItem[], idx: number }} */
  const refPopState = {
    open: false,
    kind: "at",
    pickerOnly: false,
    trigger: null,
    items: [],
    idx: 0,
  };
  let composeDeliverNow = false;
  /** @type {Set<string>} */
  const inFlightSeats = new Set();
  /** @type {{ kind: "ok" | "error", text: string } | null} */
  let composeStatus = null;
  /** @type {string | null} */
  let composeStatusMsgId = null;
  let composeRulesSeq = 0;
  let sentPollSeq = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let sentPollTimer = null;
  /** @type {Map<string, { state: "waiting", connected: boolean } | { state: "taken" } | { state: "refused", reason: string } | { state: "unknown" }>} */
  const sentCheckState = new Map();
  /** @type {Map<string, string>} */
  const lastSentRowSig = new Map();
  const DISMISSED_SENT_STORAGE_KEY = "batolin.dismissedSentReceipts";
  const DISMISSED_SENT_MAX = 200;
  /** @type {Set<string>} */
  const dismissedSentReceipts = new Set();
  try {
    const raw = globalThis.sessionStorage?.getItem?.(DISMISSED_SENT_STORAGE_KEY);
    if (typeof raw === "string" && raw !== "") {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const k of parsed) {
          if (typeof k === "string" && k !== "") dismissedSentReceipts.add(k);
        }
      }
    }
  } catch {
    // Ignore restricted storage environments.
  }

  /** @param {string | null} line @param {string} seat @param {string} id */
  function sentReceiptDismissKey(line, seat, id) {
    return `${line ?? ""}\0${seat}\0${id}`;
  }

  /** @param {string | null} line @param {string} seat @param {string} id */
  function dismissSentReceipt(line, seat, id) {
    if (id === "") return;
    const dKey = sentReceiptDismissKey(line, seat, id);
    dismissedSentReceipts.delete(dKey);
    dismissedSentReceipts.add(dKey);
    while (dismissedSentReceipts.size > DISMISSED_SENT_MAX) {
      const oldest = dismissedSentReceipts.values().next().value;
      if (oldest === undefined) break;
      dismissedSentReceipts.delete(oldest);
    }
    try {
      globalThis.sessionStorage?.setItem?.(
        DISMISSED_SENT_STORAGE_KEY,
        JSON.stringify([...dismissedSentReceipts]),
      );
    } catch {
      // Ignore restricted storage environments.
    }
    syncComposer();
  }
  const SENT_POLL_MIN_MS = deps.sentPollMs ?? 1500;
  const SENT_POLL_MAX_MS = deps.sentPollMaxMs ?? 30_000;
  let sentPollDelayMs = SENT_POLL_MIN_MS;
  /** @type {Map<string, { id: string, line: string, seat: string, body: string, ts: string, deliver: "turn" | "now", urgent: boolean, relayed: boolean, fromHistory: boolean, limitNotice: string | null, hasParts?: boolean, also_to?: string[], parts?: unknown[], parts_count?: number }[]>} */
  const sentBySeat = new Map();
  /** @type {string | null} */
  let describeEditKey = null;
  /** @type {string | null} */
  let describeInitialTitle = null;
  /** @type {string | null} */
  let describeInitialAbout = null;
  let describeDraftTitle = "";
  let describeDraftAbout = "";
  let describeSaving = false;
  /** @type {string | null} */
  let describeError = null;

  function stopSentPoll() {
    sentPollSeq += 1;
    if (sentPollTimer !== null) {
      clearTimeout(sentPollTimer);
      sentPollTimer = null;
    }
  }

  /**
   * Queries `log.query` once on `line` to populate `page.rejectedMessages` (`rejected`,
   * `not_sent`, `expired`) and `page.handedMessages` (`handed`), even when `line` is not the
   * currently viewed board line (`log.follow` only follows `page.line`).
   * @param {string | null} line
   * @returns {Promise<boolean>}
   */
  async function refreshLineSentEvents(line) {
    if (!page.connected || line === null || line === "") return false;
    const r = await deps.ask("log.query", { limit: 80 }, line);
    if (!r.ok) return false;
    const raw = /** @type {{ events?: unknown } | unknown[]} */ (r.result);
    const events = Array.isArray(raw) ? raw : Array.isArray(raw?.events) ? raw.events : [];
    let updated = false;
    for (const ev of events) {
      if (ev === null || typeof ev !== "object") continue;
      const rec = /** @type {Record<string, unknown>} */ (ev);
      const rej = extractRejectedLogRecord(rec);
      if (rej !== null && page.rejectedMessages instanceof Map) {
        if (!page.rejectedMessages.has(rej.messageId)) updated = true;
        page.rejectedMessages.set(rej.messageId, { ...rej, line: rej.line || line });
      }
      const handed = extractHandedLogRecord(rec);
      if (handed !== null && page.handedMessages instanceof Map) {
        if (!page.handedMessages.has(handed.messageId)) updated = true;
        page.handedMessages.set(handed.messageId, { ...handed, line: handed.line || line });
      }
      const ended = extractTurnEndedLogRecord(rec);
      if (ended !== null && page.turnEndedMessages instanceof Map) {
        if (recordTurnEnded(page.turnEndedMessages, { ...ended, line: ended.line || line })) {
          updated = true;
        }
      }
    }
    if (updated) {
      if (page.queueSeat !== null && drawerLine() === line) {
        syncComposer();
      }
      deps.draw();
    }
    return updated;
  }

  /** @param {string | null} line @param {string} seat */
  async function refreshOpenDrawerSentEvents(line, seat) {
    if (seat === "") return;
    await refreshLineSentEvents(line);
  }

  /**
   * Opens or focuses `seat`'s Conversation (`seat.transcript.follow`) tab in the Seat Drawer (#780).
   * @param {string} targetSeat
   * @param {string | null} [targetLine]
   */
  function openSeatConversation(targetSeat, targetLine = drawerLine()) {
    const resolvedLine = targetLine && targetLine !== "" ? targetLine : page.line;
    if (page.queueSeat === targetSeat && drawerLine() === resolvedLine) {
      if (page.transcriptId === null || page.transcriptSeat !== targetSeat) {
        followSeatTranscript(targetSeat, resolvedLine);
      }
      setDrawerTab("transcript");
      const txTab = document.getElementById("drawer-tab-transcript");
      if (txTab instanceof HTMLElement && !txTab.hidden) txTab.focus();
      const txPane = document.getElementById("drawer-transcript-pane");
      if (txPane instanceof HTMLElement && typeof txPane.scrollIntoView === "function") {
        txPane.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    openSeatDrawer(targetSeat, {
      ...(resolvedLine ? { line: resolvedLine } : {}),
      tab: "transcript",
    });
  }

  /**
   * Returns true when `(messageId, line, seat)` has a `turn_ended` record without any arrived
   * `reply_to === messageId` answer, on a local seat whose conversation the page can show (#780).
   * @param {string} messageId
   * @param {string | null} line
   * @param {string} seat
   * @param {{
   *   isMultiRecipient?: boolean,
   *   extraReplies?: Iterable<{ id?: string | null, replyTo?: string | null, seat?: string | null }> | null,
   * }} [opts]
   * @returns {boolean}
   */
  function isTurnEndedWithoutAnswer(messageId, line, seat, opts = {}) {
    if (messageId === "" || seat === "") return false;
    if (page.rejectedMessages?.has(messageId) === true) return false;
    if (sentCheckState.get(messageId)?.state === "refused") return false;
    if (getTurnEndedForSeat(page.turnEndedMessages, messageId, seat, line) === null) return false;
    const o = drawerObject(line, seat);
    if (
      !canShowSeatConversation(o, {
        localDevice: page.localDevice,
        me: page.me,
        adapters: adaptersList(),
        knownDeviceNames: page.knownDeviceNames,
        line,
        seat,
      })
    ) {
      return false;
    }
    const lineMsgMap = messagesForLine(line);
    return !hasArrivedReplyToMessage(messageId, lineMsgMap?.values(), {
      seat,
      ...(opts.isMultiRecipient === true ? { isMultiRecipient: true } : {}),
      rejectedMessages: page.rejectedMessages,
      ...(opts.extraReplies ? { extraReplies: opts.extraReplies } : {}),
    });
  }

  /** @param {string | null} line @param {string} seat @param {boolean} forceRefresh */
  async function checkRelayedStatuses(line, seat, forceRefresh = false) {
    if (!page.connected || line === null || line === "" || seat === "") return;
    if (page.queueSeat !== seat || drawerLine() !== line) return;
    const o = drawerObject(line, seat);
    const dev = rememberSeatDeviceName(page, line, seat, o);
    const isRemoteSeat = dev !== null && dev !== "" && dev !== page.localDevice;
    const { items, repliesById } = collectSentAndReplies(line, seat);
    const targets = items.filter((item) => {
      if (item.id === "") return false;
      if (!isRemoteSeat && !item.relayed) return false;
      if ((repliesById.get(item.id) ?? []).length > 0) return false;
      if (page.rejectedMessages?.get(item.id)) return false;
      const cur = sentCheckState.get(item.id);
      if (cur === undefined) return true;
      return forceRefresh ? cur.state === "waiting" : cur.state === "waiting";
    });
    if (targets.length === 0) return;
    const mySeq = ++sentPollSeq;
    if (sentPollTimer !== null) {
      clearTimeout(sentPollTimer);
      sentPollTimer = null;
    }
    let stillWaiting = false;
    let changed = false;
    for (const item of targets) {
      const r = await deps.ask("msg.sent", { message_id: item.id }, line);
      if (mySeq !== sentPollSeq || page.queueSeat !== seat || drawerLine() !== line) return;
      const next = r.ok ? parseMsgSentResult(r.result) : null;
      const resolved = next ?? { state: /** @type {const} */ ("unknown") };
      const prev = sentCheckState.get(item.id);
      if (
        prev?.state !== resolved.state ||
        (prev?.state === "waiting" &&
          resolved.state === "waiting" &&
          prev.connected !== resolved.connected)
      ) {
        changed = true;
      }
      sentCheckState.set(item.id, resolved);
      if (resolved.state === "waiting") stillWaiting = true;
    }
    if (changed) {
      syncComposer();
      deps.draw();
    }
    if (stillWaiting && mySeq === sentPollSeq && page.queueSeat === seat && drawerLine() === line) {
      const delay = sentPollDelayMs;
      sentPollDelayMs = Math.min(SENT_POLL_MAX_MS, delay * 2);
      sentPollTimer = setTimeout(() => {
        sentPollTimer = null;
        void checkRelayedStatuses(line, seat, true);
      }, delay);
    }
  }

  /**
   * Refreshes delivery / refusal outcome for a single sent `messageId` on `(line, seat)` even
   * when the Seat Drawer is closed (e.g., `"New message"` or a cross-line reply in `"For you"`,
   * #742): queries `log.query` when `line !== page.line`, and queries `msg.sent` when relayed or
   * addressed to a seat on another computer while still unsettled.
   * @param {string} messageId
   * @param {string | null} line
   * @param {string} seat
   * @param {boolean} relayed
   * @param {{ skipLineEvents?: boolean }} [opts]
   * @returns {Promise<{ state: "handed" | "taken" | "waiting" | "refused" | "sent", text: string }>}
   */
  async function refreshSentOutcome(messageId, line, seat, relayed, opts = {}) {
    if (!page.connected || messageId === "" || line === null || line === "" || seat === "") {
      return getSentOutcome(messageId, line, seat, relayed);
    }
    if (opts.skipLineEvents !== true && line !== page.line) {
      await refreshLineSentEvents(line);
    }
    const o = drawerObject(line, seat);
    const dev = rememberSeatDeviceName(page, line, seat, o);
    const isRemoteSeat = dev !== null && dev !== "" && dev !== page.localDevice;
    const prev = sentCheckState.get(messageId);
    if (
      (relayed || isRemoteSeat) &&
      !page.rejectedMessages?.has(messageId) &&
      prev?.state !== "taken" &&
      prev?.state !== "refused"
    ) {
      const r = await deps.ask("msg.sent", { message_id: messageId }, line);
      const next = r?.ok ? parseMsgSentResult(r.result) : null;
      const resolved = next ?? { state: /** @type {const} */ ("unknown") };
      const changed =
        prev?.state !== resolved.state ||
        (prev?.state === "waiting" &&
          resolved.state === "waiting" &&
          prev.connected !== resolved.connected);
      sentCheckState.set(messageId, resolved);
      if (changed) {
        if (page.queueSeat !== null && drawerLine() === line) {
          syncComposer();
        }
        deps.draw();
      }
    }
    return getSentOutcome(messageId, line, seat, relayed);
  }

  /** @param {string | null} line @param {string} seat */
  function seatKey(line, seat) {
    return `${line ?? ""}\0${seat}`;
  }

  /** @param {string | null} line @returns {Map<string, Record<string, unknown>> | null} */
  function messagesForLine(line) {
    if (line !== null && line !== page.line) {
      return page.allLines?.get(line)?.messages ?? null;
    }
    return page.messages instanceof Map ? page.messages : null;
  }

  /** @param {string | null} line @returns {Map<string, Record<string, unknown>>} */
  function objectsForLine(line) {
    if (line !== null && line !== page.line) {
      return page.allLines?.get(line)?.objects ?? new Map();
    }
    return page.status.objects;
  }

  /** @param {string | null} line @returns {Set<string> | null} */
  function cannotAnswerSetForLine(line) {
    if (line === null || line === "") return null;
    const set = page.cannotAnswerByLine?.get(line);
    return set instanceof Set ? set : null;
  }

  /**
   * Returns the ordered recipient list for `key` (1..5 own seats on the same line), honoring any
   * partial-failure retry subset so seats that already received the message are never sent twice.
   * @param {string} key
   * @param {string} primarySeat
   * @returns {string[]}
   */
  function activeTargetsForKey(key, primarySeat) {
    const retry = retryBySeat.get(key);
    if (retry !== undefined && retry.remaining.length > 0) {
      return [...retry.remaining];
    }
    const extra = [...(extraRecipientsBySeat.get(key) ?? [])]
      .filter((s) => s !== primarySeat)
      .slice(0, MAX_RECIPIENTS - 1);
    return [primarySeat, ...extra];
  }

  function closeRefPopover() {
    refPopState.open = false;
    refPopState.pickerOnly = false;
    refPopState.trigger = null;
    refPopState.items = [];
    refPopState.idx = 0;
    const popEl = document.getElementById("drawer-ref-popover");
    if (popEl !== null) {
      popEl.hidden = true;
      popEl.replaceChildren();
    }
    document.getElementById("drawer-compose-at")?.setAttribute("aria-expanded", "false");
  }

  function isRefPopoverOpen() {
    return refPopState.open && refPopState.items.length > 0;
  }

  /** @param {import("./drawer-compose.js").DrawerReferenceItem} item */
  function pickRefItem(item) {
    if (item.disabled || item.action === "info") return;
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null) return;
    const key = seatKey(line, seat);
    const inp = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("drawer-compose-input")
    );
    if (item.action === "fanout" && item.seat) {
      toggleFanoutRecipient(item.seat);
      closeRefPopover();
      return;
    }
    if (item.action === "mention" && typeof item.insertText === "string") {
      const cur = inp !== null ? inp.value : (draftsBySeat.get(key) ?? "");
      const caret = inp !== null ? (inp.selectionStart ?? cur.length) : cur.length;
      const next = applyInlineMentionCompletion(cur, caret, refPopState.trigger, item.insertText);
      closeRefPopover();
      setComposeDraft(next.value);
      if (inp !== null) {
        inp.focus();
        if (typeof inp.setSelectionRange === "function") {
          inp.setSelectionRange(next.caret, next.caret);
        }
      }
      return;
    }
    if (
      item.action === "quote_msg" &&
      typeof item.messageId === "string" &&
      item.messageId !== ""
    ) {
      const cur = inp !== null ? inp.value : (draftsBySeat.get(key) ?? "");
      const caret = inp !== null ? (inp.selectionStart ?? cur.length) : cur.length;
      const stripped = stripReferenceTriggerToken(cur, caret, refPopState.trigger);
      closeRefPopover();
      stageMessageQuotePart(line, seat, {
        messageId: item.messageId,
        shortId: item.shortId ?? item.messageId.slice(-4),
        senderLabel: item.senderLabel ?? say("compose.senderMessageFallback"),
        snippet: item.snippet ?? "",
        sizeBytes: item.estimatedBytes ?? 0,
      });
      setComposeDraft(stripped.value);
      if (inp !== null) {
        inp.focus();
        if (typeof inp.setSelectionRange === "function") {
          inp.setSelectionRange(stripped.caret, stripped.caret);
        }
      }
    }
  }

  function syncRefPopoverDom() {
    const popEl = document.getElementById("drawer-ref-popover");
    if (popEl === null) return;
    renderDrawerRefPopover(document, popEl, refPopState, (picked) => pickRefItem(picked));
    const atBtn = document.getElementById("drawer-compose-at");
    if (atBtn !== null) {
      atBtn.setAttribute(
        "aria-expanded",
        String(refPopState.open && refPopState.pickerOnly && refPopState.items.length > 0),
      );
    }
  }

  /**
   * Stages a `{ kind: "quote", message_id }` part onto `seat`'s draft on `line` (never into `body`).
   * @param {string} line
   * @param {string} seat
   * @param {{ messageId: string, shortId: string, senderLabel: string, snippet: string, sizeBytes: number }} info
   */
  function stageMessageQuotePart(line, seat, info) {
    const key = seatKey(line, seat);
    if (retryBySeat.get(key)?.closedOnce === true) {
      clearComposerExtras(key);
    }
    const existing = [...(partsBySeat.get(key) ?? [])];
    const pending = pendingSecretsBySeat.get(key) ?? [];
    if (existing.some((p) => p.kind === "quote_msg" && p.messageId === info.messageId)) {
      syncComposer();
      return true;
    }
    if (existing.length + pending.length >= MAX_PARTS) {
      const msg = say("drawer.maxPartsError", { max: MAX_PARTS });
      composeStatus = { kind: "error", text: msg };
      deps.showReceipt(msg, true);
      syncComposer();
      return false;
    }
    const usedBytes =
      existing.reduce((s, p) => s + p.sizeBytes, 0) + pending.reduce((s, p) => s + p.sizeBytes, 0);
    if (usedBytes + info.sizeBytes > MAX_PARTS_BYTES) {
      const msg = say("drawer.maxPartsBytesError", { limit: formatByteSizeShort(MAX_PARTS_BYTES) });
      composeStatus = { kind: "error", text: msg };
      deps.showReceipt(msg, true);
      syncComposer();
      return false;
    }
    existing.push({
      id: `part-qmsg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: "quote_msg",
      line,
      messageId: info.messageId,
      shortId: info.shortId,
      senderLabel: info.senderLabel,
      snippet: info.snippet,
      sizeBytes: info.sizeBytes,
    });
    partsBySeat.set(key, existing);
    if (composeStatus?.kind === "error") composeStatus = null;
    syncComposer();
    return true;
  }

  /** @param {string} targetSeat */
  function toggleFanoutRecipient(targetSeat) {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null || targetSeat === "") return;
    const key = seatKey(line, seat);

    const retry = retryBySeat.get(key);
    if (retry !== undefined && retry.remaining.length > 0) {
      if (retry.remaining.includes(targetSeat)) {
        const nextRemaining = retry.remaining.filter((s) => s !== targetSeat);
        const nextAll = retry.allRecipients.filter((s) => s !== targetSeat);
        if (nextRemaining.length === 0) {
          clearComposerExtras(key);
        } else {
          retryBySeat.set(key, {
            ...retry,
            remaining: nextRemaining,
            allRecipients: nextAll,
          });
          const nextExtra = new Set(nextRemaining.filter((s) => s !== seat));
          if (nextExtra.size > 0) extraRecipientsBySeat.set(key, nextExtra);
          else extraRecipientsBySeat.delete(key);
        }
        syncComposer();
        return;
      }
      retryBySeat.delete(key);
    }

    if (targetSeat === seat) return;
    const targetObj = drawerObject(line, targetSeat);
    if (!isSeat(targetObj)) return;
    if (isForeignSeat(targetObj, page.me, page.localDevice)) return;
    const set = extraRecipientsBySeat.get(key) ?? new Set();
    if (set.has(targetSeat)) {
      set.delete(targetSeat);
    } else {
      if (composeDeliverNow) {
        const msg = say("drawer.switchToTurnForMulti");
        composeStatus = { kind: "error", text: msg };
        deps.showReceipt(msg, true);
        syncComposer();
        return;
      }
      if (isCannotAnswerSeat(line, targetSeat)) {
        composeStatus = {
          kind: "error",
          text: say("drawer.cannotReplySeat", { seat: targetSeat }),
        };
        syncComposer();
        return;
      }
      if (1 + set.size >= MAX_RECIPIENTS) {
        const msg = say("drawer.maxRecipientsError", { max: MAX_RECIPIENTS });
        composeStatus = { kind: "error", text: msg };
        deps.showReceipt(msg, true);
        syncComposer();
        return;
      }
      set.add(targetSeat);
    }
    if (set.size === 0) extraRecipientsBySeat.delete(key);
    else extraRecipientsBySeat.set(key, set);
    if (composeStatus?.kind === "error") composeStatus = null;
    syncComposer();
  }

  function openFanoutPicker() {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null) return;
    if (composeDeliverNow) {
      const msg = say("drawer.switchToTurnForMulti");
      composeStatus = { kind: "error", text: msg };
      deps.showReceipt(msg, true);
      syncComposer();
      return;
    }
    if (refPopState.open && refPopState.pickerOnly) {
      closeRefPopover();
      return;
    }
    const key = seatKey(line, seat);
    const items = buildDrawerReferenceItems({
      kind: "at",
      query: "",
      pickerOnly: true,
      currentSeat: seat,
      seatLine: line,
      activeBoardLine: page.line,
      localDevice: page.localDevice,
      me: page.me ?? "",
      objects: objectsForLine(line),
      cannotAnswer: cannotAnswerSetForLine(line),
      messages: messagesForLine(line),
      extraTargets: extraRecipientsBySeat.get(key) ?? new Set(),
    });
    const firstEnabled = items.findIndex((x) => !x.disabled);
    refPopState.open = items.length > 0;
    refPopState.kind = "at";
    refPopState.pickerOnly = true;
    refPopState.trigger = null;
    refPopState.items = items;
    refPopState.idx = Math.max(firstEnabled, 0);
    syncRefPopoverDom();
  }

  /**
   * Stages an assistant transcript passage as a structured `{ kind: "quote", seat, text }` part
   * (cut cleanly at 2 KiB, never concatenated into `body`) without altering delivery timing or
   * sending automatically.
   * @param {string} whoSeat seat name (e.g. `"api"` or `"@api"`)
   * @param {string} rawText
   */
  function quoteIntoComposer(whoSeat, rawText) {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null) return false;
    const cleanSeat = whoSeat.startsWith("@") ? whoSeat.slice(1) : whoSeat;
    if (cleanSeat === "" || cleanSeat.toLowerCase() === "you") return false;
    const whoObj = drawerObject(line, cleanSeat);
    if (!isSeatHere(whoObj, page.localDevice ?? null)) {
      const msg = say("drawer.txQuoteLocalOnly", { seat: cleanSeat });
      composeStatus = { kind: "error", text: msg };
      deps.showReceipt(msg, true);
      syncComposer();
      return false;
    }
    const key = seatKey(line, seat);
    if (retryBySeat.get(key)?.closedOnce === true) {
      clearComposerExtras(key);
    }
    const existing = [...(partsBySeat.get(key) ?? [])];
    const pending = pendingSecretsBySeat.get(key) ?? [];
    if (existing.length + pending.length >= MAX_PARTS) {
      const msg = say("drawer.maxPartsError", { max: MAX_PARTS });
      composeStatus = { kind: "error", text: msg };
      deps.showReceipt(msg, true);
      syncComposer();
      return false;
    }
    const part = createTranscriptQuotePart(line, cleanSeat, rawText);
    if (part === null) return false;
    const usedBytes =
      existing.reduce((s, p) => s + p.sizeBytes, 0) + pending.reduce((s, p) => s + p.sizeBytes, 0);
    if (usedBytes + part.sizeBytes > MAX_PARTS_BYTES) {
      const msg = say("drawer.maxPartsBytesError", { limit: formatByteSizeShort(MAX_PARTS_BYTES) });
      composeStatus = { kind: "error", text: msg };
      deps.showReceipt(msg, true);
      syncComposer();
      return false;
    }
    existing.push(part);
    partsBySeat.set(key, existing);
    if (composeStatus?.kind === "error") composeStatus = null;
    syncComposer();
    const inp = /** @type {HTMLTextAreaElement | null} */ (
      document.getElementById("drawer-compose-input")
    );
    if (inp !== null && !inp.disabled) inp.focus();
    return true;
  }

  /**
   * Validates and stages one or more UTF-8 plain-text files as `{ kind: "file", name, text }`
   * parts onto the open seat's draft (asking once when a filename looks like a key or secret).
   * @param {ArrayLike<{ name?: string, type?: string, size?: number, text?: () => Promise<string> }>} files
   */
  async function attachPlainTextFiles(files) {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null || !files || files.length === 0) return false;
    const key = seatKey(line, seat);
    if (retryBySeat.get(key)?.closedOnce === true) {
      clearComposerExtras(key);
    }
    const existing = [...(partsBySeat.get(key) ?? [])];
    const pending = [...(pendingSecretsBySeat.get(key) ?? [])];
    const confirmed = confirmedSecretsBySeat.get(key) ?? new Set();
    let totalBytes =
      existing.reduce((sum, item) => sum + item.sizeBytes, 0) +
      pending.reduce((sum, item) => sum + item.sizeBytes, 0);
    /** @type {string | null} */
    let firstErr = null;
    let added = 0;
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      if (!f) continue;
      const res = await readPlainTextFile(f, totalBytes, existing.length + pending.length);
      if (!res.ok) {
        if (firstErr === null) firstErr = res.error;
        continue;
      }
      const sig = `${res.item.name}\0${res.item.sizeBytes}`;
      if (res.needsSecretConfirm && !confirmed.has(sig)) {
        pending.push(res.item);
      } else {
        existing.push(res.item);
      }
      totalBytes += res.item.sizeBytes;
      added += 1;
    }
    if (existing.length > 0) partsBySeat.set(key, existing);
    if (pending.length > 0) pendingSecretsBySeat.set(key, pending);
    if (firstErr !== null) {
      composeStatus = { kind: "error", text: firstErr };
      deps.showReceipt(firstErr, true);
    } else if (added > 0 && composeStatus?.kind === "error") {
      composeStatus = null;
    }
    syncComposer();
    return added > 0;
  }

  /** @param {string} partId */
  function confirmSecretFile(partId) {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null) return;
    const key = seatKey(line, seat);
    const pending = [...(pendingSecretsBySeat.get(key) ?? [])];
    const idx = pending.findIndex((p) => p.id === partId);
    if (idx < 0) return;
    const [picked] = pending.splice(idx, 1);
    if (picked !== undefined) {
      const existing = [...(partsBySeat.get(key) ?? [])];
      existing.push({ ...picked, secretConfirmed: true });
      partsBySeat.set(key, existing);
      const confirmed = confirmedSecretsBySeat.get(key) ?? new Set();
      confirmed.add(`${picked.name}\0${picked.sizeBytes}`);
      confirmedSecretsBySeat.set(key, confirmed);
    }
    if (pending.length === 0) pendingSecretsBySeat.delete(key);
    else pendingSecretsBySeat.set(key, pending);
    if (composeStatus?.kind === "error") composeStatus = null;
    syncComposer();
  }

  /** @param {string} partId */
  function cancelSecretFile(partId) {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null) return;
    const key = seatKey(line, seat);
    const next = (pendingSecretsBySeat.get(key) ?? []).filter((p) => p.id !== partId);
    if (next.length === 0) pendingSecretsBySeat.delete(key);
    else pendingSecretsBySeat.set(key, next);
    if (
      retryBySeat.has(key) &&
      (draftsBySeat.get(key) ?? "").trim() === "" &&
      (partsBySeat.get(key)?.length ?? 0) === 0 &&
      next.length === 0
    ) {
      clearComposerExtras(key);
    }
    syncComposer();
  }

  /** @param {string} partId */
  function removeAttachment(partId) {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null) return;
    const key = seatKey(line, seat);
    const next = (partsBySeat.get(key) ?? []).filter((item) => item.id !== partId);
    if (next.length === 0) partsBySeat.delete(key);
    else partsBySeat.set(key, next);
    if (
      retryBySeat.has(key) &&
      (draftsBySeat.get(key) ?? "").trim() === "" &&
      next.length === 0 &&
      (pendingSecretsBySeat.get(key)?.length ?? 0) === 0
    ) {
      clearComposerExtras(key);
    }
    syncComposer();
  }

  /**
   * Updates the draft and refreshes `@` / `#` reference autocomplete at `caretPos`.
   * @param {string} value
   * @param {number} [caretPos]
   */
  function handleComposeInputChange(value, caretPos = value.length) {
    setComposeDraft(value);
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat === null || line === null) {
      closeRefPopover();
      return;
    }
    const trig = detectReferenceTrigger(value, caretPos);
    if (trig === null) {
      closeRefPopover();
      return;
    }
    const key = seatKey(line, seat);
    const staged = partsBySeat.get(key) ?? [];
    const pending = pendingSecretsBySeat.get(key) ?? [];
    const items = buildDrawerReferenceItems({
      kind: trig.kind,
      query: trig.query,
      pickerOnly: false,
      currentSeat: seat,
      seatLine: line,
      activeBoardLine: page.line,
      localDevice: page.localDevice,
      me: page.me ?? "",
      objects: objectsForLine(line),
      cannotAnswer: cannotAnswerSetForLine(line),
      messages: messagesForLine(line),
      extraTargets: extraRecipientsBySeat.get(key) ?? new Set(),
      stagedPartsCount: staged.length + pending.length,
      stagedPartsBytes:
        staged.reduce((s, p) => s + p.sizeBytes, 0) + pending.reduce((s, p) => s + p.sizeBytes, 0),
    });
    const firstEnabled = items.findIndex((x) => !x.disabled);
    refPopState.open = items.length > 0;
    refPopState.kind = trig.kind;
    refPopState.pickerOnly = false;
    refPopState.trigger = trig;
    refPopState.items = items;
    refPopState.idx = Math.max(firstEnabled, 0);
    syncRefPopoverDom();
  }

  /**
   * Handles keyboard navigation when `#drawer-ref-popover` is open.
   * @param {KeyboardEvent} ke
   * @returns {boolean}
   */
  function handleComposeKeydown(ke) {
    if (ke.isComposing || ke.keyCode === 229) return false;
    if (!isRefPopoverOpen()) return false;
    const enabledIndices = refPopState.items
      .map((item, idx) => (item.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (ke.key === "Escape") {
      ke.preventDefault();
      ke.stopPropagation();
      closeRefPopover();
      return true;
    }
    if (enabledIndices.length === 0) {
      if (ke.key === "Enter" && !ke.metaKey && !ke.ctrlKey && !ke.shiftKey && !ke.altKey) {
        ke.preventDefault();
        closeRefPopover();
        return true;
      }
      return false;
    }
    if (ke.key === "ArrowDown" || ke.key === "ArrowUp") {
      ke.preventDefault();
      const curPos = enabledIndices.indexOf(refPopState.idx);
      const step = ke.key === "ArrowDown" ? 1 : -1;
      const nextPos =
        curPos < 0 ? 0 : (curPos + step + enabledIndices.length) % enabledIndices.length;
      refPopState.idx = enabledIndices[nextPos] ?? 0;
      syncRefPopoverDom();
      return true;
    }
    if ((ke.key === "Enter" && !ke.metaKey && !ke.ctrlKey && !ke.shiftKey) || ke.key === "Tab") {
      const chosen = refPopState.items[refPopState.idx];
      if (chosen !== undefined && !chosen.disabled) {
        ke.preventDefault();
        pickRefItem(chosen);
        return true;
      }
    }
    return false;
  }

  /** @param {string | null} line @param {string} seat */
  function isCannotAnswerSeat(line, seat) {
    if (line === null || line === "") return false;
    const set = page.cannotAnswerByLine?.get(line);
    return set instanceof Set && set.has(seat);
  }

  /** @param {string | null} line @param {string} seat */
  function syncComposerRules(line, seat) {
    if (!page.connected || line === null || line === "" || seat === "") return;
    const mySeq = ++composeRulesSeq;
    void deps.ask("rules.show", { line }, line).then((r) => {
      if (mySeq !== composeRulesSeq) return;
      if (!r.ok) return;
      const cannot = parseCannotAnswer(r.result);
      if (cannot !== null && page.cannotAnswerByLine instanceof Map) {
        page.cannotAnswerByLine.set(line, cannot);
      }
      if (page.queueSeat === seat && drawerLine() === line) {
        syncComposer();
      }
    });
  }

  /** Returns merged person-sent messages (live sends + fetched history) and their replies from `seat`.
   * @param {string | null} line @param {string} seat */
  function collectSentAndReplies(line, seat) {
    const key = seatKey(line, seat);
    const msgs = messagesForLine(line);
    const allLineIds = msgs !== null ? [...msgs.keys()] : [];
    /** @type {Map<string, { id: string, line: string, seat: string, body: string, ts: string, deliver: "turn" | "now", urgent: boolean, relayed: boolean, fromHistory: boolean, limitNotice: string | null, hasParts?: boolean, also_to?: string[], parts?: unknown[], parts_count?: number }>} */
    const byId = new Map();
    for (const item of sentBySeat.get(key) ?? []) {
      const stored = msgs?.get(item.id);
      if (stored !== undefined) {
        byId.set(item.id, {
          ...item,
          body: summarizeMessageContent(stored, allLineIds) || item.body,
          hasParts: item.hasParts === true || normalizePartsCount(stored) > 0,
          also_to: normalizeAlsoTo(stored["also_to"] ?? item.also_to),
          ...(Array.isArray(stored["parts"])
            ? { parts: stored["parts"] }
            : item.parts !== undefined
              ? { parts: item.parts }
              : {}),
          ...(typeof stored["parts_count"] === "number"
            ? { parts_count: stored["parts_count"] }
            : {}),
        });
      } else {
        byId.set(item.id, item);
      }
    }
    if (msgs !== null) {
      for (const m of msgs.values()) {
        const id = typeof m["id"] === "string" ? m["id"] : "";
        const from = /** @type {{ kind?: unknown } | undefined} */ (m["from"]);
        if (
          id !== "" &&
          !byId.has(id) &&
          from?.kind === "person" &&
          m["subject"] === `seat.${seat}`
        ) {
          byId.set(id, {
            id,
            line: line ?? "",
            seat,
            body: summarizeMessageContent(m, allLineIds),
            ts: typeof m["ts"] === "string" ? m["ts"] : "",
            deliver: m["urgent"] === true ? "now" : "turn",
            urgent: m["urgent"] === true,
            relayed: false,
            fromHistory: true,
            limitNotice: null,
            hasParts: normalizePartsCount(m) > 0,
            also_to: normalizeAlsoTo(m["also_to"]),
            ...(Array.isArray(m["parts"]) ? { parts: m["parts"] } : {}),
            ...(typeof m["parts_count"] === "number" ? { parts_count: m["parts_count"] } : {}),
          });
        }
      }
    }
    const items = [...byId.values()].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    /** @type {Map<string, { id: string, body: string, ts: string }[]>} */
    const repliesById = new Map();
    if (msgs !== null && items.length > 0) {
      for (const m of msgs.values()) {
        const repId = typeof m["id"] === "string" ? m["id"] : "";
        if (repId !== "" && page.rejectedMessages?.has(repId) === true) continue;
        const subj = typeof m["subject"] === "string" ? m["subject"] : "";
        const replyTo = typeof m["reply_to"] === "string" ? m["reply_to"] : "";
        const from = /** @type {{ kind?: unknown, name?: unknown } | undefined} */ (m["from"]);
        if (
          !subj.startsWith("person.") ||
          !byId.has(replyTo) ||
          from?.kind !== "seat" ||
          from?.name !== seat
        ) {
          continue;
        }
        const list = repliesById.get(replyTo) ?? [];
        list.push({
          id: typeof m["id"] === "string" ? m["id"] : "",
          body: typeof m["body"] === "string" ? m["body"] : "",
          ts: typeof m["ts"] === "string" ? m["ts"] : "",
        });
        repliesById.set(replyTo, list);
      }
      for (const list of repliesById.values()) {
        list.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
      }
    }
    return { items: items.slice(-6), repliesById };
  }

  /**
   * Whether the drawer's seat is gone: said already, or its object went and the drawer is not
   * drawn again yet.
   * @param {string | null} line @param {string} seat
   */
  function isGone(line, seat) {
    return subject === "gone" || (subject === "known" && drawerObject(line, seat) === undefined);
  }

  /** Updates only the composer & sent-status rows without clobbering focus or typed draft. */
  function syncComposer() {
    const seat = page.queueSeat;
    if (seat === null) return;
    if (document.getElementById("drawer-compose-input") === null) return;
    const line = drawerLine();
    const key = seatKey(line, seat);
    const o = drawerObject(line, seat);
    const owner = typeof o?.["user"] === "string" ? o["user"] : "";
    const isForeign = isForeignSeat(o, page.me, page.localDevice);
    const foreignNote = isForeign ? formatForeignSeatNote(owner) : "";
    const deviceName = rememberSeatDeviceName(page, line, seat, o);
    const isRemoteSeat =
      deviceName !== null && deviceName !== "" && deviceName !== page.localDevice;
    const draft = draftsBySeat.get(key) ?? "";
    const unavailable = isGone(line, seat)
      ? draft.trim() === ""
        ? say("drawer.seatGone")
        : say("drawer.seatGoneDraftKept")
      : page.sendingUnavailableReason !== null && page.sendingUnavailableReason !== undefined
        ? String(page.sendingUnavailableReason)
        : page.capabilities?.supportsApiV1 === false
          ? say("cap.sendingUnavailable")
          : null;
    const disabled = isForeign || unavailable !== null;
    const sendingHere = inFlightSeats.has(key);
    const sq = !isForeign ? seatQuestion(o) : null;
    const att = /** @type {{ kind?: unknown } | undefined} */ (o?.["attention"]);
    const waitingPermission =
      !disabled && (sq?.kind === "permission" || att?.kind === "permission");

    const inp = /** @type {HTMLTextAreaElement} */ (el("drawer-compose-input"));
    const sendBtn = /** @type {HTMLButtonElement} */ (el("drawer-compose-send"));
    const attachBtn = /** @type {HTMLButtonElement} */ (el("drawer-compose-attach"));
    const atBtn = /** @type {HTMLButtonElement | null} */ (
      document.getElementById("drawer-compose-at")
    );
    const fanoutBarEl = document.getElementById("drawer-fanout-bar");
    const attachTrayEl = document.getElementById("drawer-attach-tray");
    const nowRadio = /** @type {HTMLInputElement} */ (el("drawer-compose-now"));
    const turnRadio = /** @type {HTMLInputElement | null} */ (
      document.getElementById("drawer-compose-turn")
    );
    const warnEl = document.getElementById("drawer-compose-warn");
    const permNoteEl = document.getElementById("drawer-compose-perm-note");
    const nowNoteEl = document.getElementById("drawer-compose-now-note");
    const sentListEl = document.getElementById("drawer-sent-list");
    const hintEl = el("drawer-compose-hint");

    const activeTargets = activeTargetsForKey(key, seat);
    const retryState = retryBySeat.get(key) ?? null;
    const isRetrySubset = retryState !== null;
    const multiRecipient =
      activeTargets.length > 1 || (retryState !== null && retryState.allRecipients.length > 1);
    if (multiRecipient && composeDeliverNow) {
      composeDeliverNow = false;
    }
    const stagedParts = partsBySeat.get(key) ?? [];
    const pendingSecrets = pendingSecretsBySeat.get(key) ?? [];
    const cannotSet = cannotAnswerSetForLine(line);
    const otherOwnSeats = countOtherOwnSeats(
      objectsForLine(line),
      seat,
      page.me ?? "",
      page.localDevice ?? null,
    );

    attachBtn.hidden = disabled;
    attachBtn.disabled = disabled || sendingHere;
    attachBtn.title = say("drawer.attachTitle");
    if (atBtn !== null) {
      atBtn.hidden = disabled || otherOwnSeats === 0;
      atBtn.disabled = disabled || sendingHere || composeDeliverNow;
      atBtn.title = composeDeliverNow
        ? say("drawer.switchToTurnForMultiTitle")
        : say("drawer.alsoToTitle");
    }
    if (fanoutBarEl !== null) {
      renderDrawerFanoutBar(document, fanoutBarEl, {
        primarySeat: seat,
        targets: disabled ? [seat] : activeTargets,
        isRetrySubset: !disabled && isRetrySubset,
        cannotAnswer: cannotSet,
        onRemove: (rmSeat) => toggleFanoutRecipient(rmSeat),
      });
    }
    if (attachTrayEl !== null) {
      renderDrawerPartsTray(document, attachTrayEl, {
        parts: disabled ? [] : stagedParts,
        pendingSecrets: disabled ? [] : pendingSecrets,
        onRemovePart: (rmId) => removeAttachment(rmId),
        onConfirmSecret: (secId) => confirmSecretFile(secId),
        onCancelSecret: (secId) => cancelSecretFile(secId),
      });
    }

    inp.disabled = disabled || sendingHere;
    if (inp.value !== draft) inp.value = draft;
    inp.placeholder = isForeign
      ? foreignNote
      : unavailable !== null
        ? unavailable
        : activeTargets.length > 1
          ? say("drawer.phMessageMulti", {
              targets: activeTargets.map((s) => `@${s}`).join(", "),
            })
          : say("drawer.phMessageSingle", { seat: activeTargets[0] ?? seat });

    const effectiveNow = !disabled && !multiRecipient && composeDeliverNow;
    nowRadio.disabled = disabled || sendingHere || multiRecipient;
    nowRadio.checked = effectiveNow;
    if (nowRadio.parentElement instanceof HTMLElement) {
      nowRadio.parentElement.title = multiRecipient ? say("drawer.nowMultiTitle") : "";
    }
    if (turnRadio !== null) {
      turnRadio.disabled = disabled || sendingHere;
      turnRadio.checked = !effectiveNow;
    }

    const canSend =
      !disabled &&
      !sendingHere &&
      pendingSecrets.length === 0 &&
      (draft.trim() !== "" || stagedParts.length > 0);
    sendBtn.disabled = !canSend;
    sendBtn.title = say("compose.sendShortcutHint");
    const sendLabel = sendBtn.querySelector("span:last-child");
    const nextBtnText =
      unavailable !== null
        ? say("drawer.sendUnavailable")
        : sendingHere
          ? say("drawer.sending")
          : formatSendButtonLabel(activeTargets, seat);
    if (sendLabel !== null) sendLabel.textContent = nextBtnText;
    else sendBtn.textContent = nextBtnText;

    if (nowNoteEl !== null) {
      nowNoteEl.hidden = !effectiveNow;
      nowNoteEl.textContent = effectiveNow ? say("cap.deliverNowNote") : "";
    }

    if (permNoteEl !== null) {
      permNoteEl.hidden = !waitingPermission;
      permNoteEl.textContent = waitingPermission ? say("cap.permissionWaitNote") : "";
    }

    if (warnEl !== null) {
      const rb = !disabled
        ? describeReplyBlocked(o?.["reply_blocked"], {
            cause: replyBlockedCauseFor(line, seat),
          })
        : null;
      const warnings = [
        ...(rb !== null ? [rb.fullText] : []),
        ...(!disabled && isCannotAnswerSeat(line, seat) ? [say("cap.cannotAnswerWarning")] : []),
      ];
      if (warnings.length > 0) {
        warnEl.hidden = false;
        warnEl.textContent = warnings.join(" ");
      } else {
        warnEl.hidden = true;
        warnEl.textContent = "";
      }
    }

    if (sentListEl !== null) {
      const { items, repliesById } = collectSentAndReplies(line, seat);
      if (composeStatusMsgId !== null) {
        const tracked = items.find((x) => x.id === composeStatusMsgId);
        if (tracked !== undefined) {
          const tHasReply = (repliesById.get(tracked.id) ?? []).length > 0;
          const tRej = page.rejectedMessages?.get(tracked.id) ?? null;
          const tHanded = page.handedMessages?.get(tracked.id) ?? null;
          const tIsHanded =
            tHanded !== null && (tHanded.seat === null || tHanded.seat === tracked.seat);
          const tSent = sentCheckState.get(tracked.id) ?? null;
          if (
            tHasReply ||
            tRej !== null ||
            tSent?.state === "refused" ||
            tSent?.state === "taken" ||
            tIsHanded
          ) {
            composeStatus = null;
            composeStatusMsgId = null;
          } else if (tSent?.state === "waiting") {
            composeStatus = { kind: "ok", text: say("cap.relayedWaiting") };
          }
        }
      }
    }

    if (isForeign) {
      hintEl.textContent = foreignNote;
    } else if (unavailable !== null) {
      hintEl.textContent = unavailable;
    } else if (composeStatus !== null) {
      hintEl.textContent = visible(composeStatus.text);
    } else {
      hintEl.textContent = draft.trim() === "" ? "" : backDraftNote;
    }
    hintEl.hidden = hintEl.textContent === "";

    if (sentListEl !== null) {
      const { items, repliesById } = collectSentAndReplies(line, seat);
      const visibleItems = items.filter(
        (item) => !dismissedSentReceipts.has(sentReceiptDismissKey(line, item.seat, item.id)),
      );
      if (visibleItems.length === 0) {
        sentListEl.hidden = true;
        sentListEl.replaceChildren();
        syncSentListPlacement();
      } else {
        sentListEl.hidden = false;
        let scrollTarget = /** @type {HTMLElement | null} */ (null);
        let scrollLast = false;
        const rows = visibleItems.map((item, idx) => {
          const rej = page.rejectedMessages?.get(item.id) ?? null;
          const sentStatus = sentCheckState.get(item.id) ?? null;
          const handed = page.handedMessages?.get(item.id) ?? null;
          const isHanded = handed !== null && (handed.seat === null || handed.seat === item.seat);
          const replies = repliesById.get(item.id) ?? [];
          const hasReply = replies.length > 0;
          const li = document.createElement("li");
          const stateCls = hasReply
            ? " is-delivered"
            : rej !== null || sentStatus?.state === "refused"
              ? " is-rejected"
              : isHanded || sentStatus?.state === "taken"
                ? " is-delivered"
                : item.limitNotice !== null
                  ? " is-limited"
                  : "";
          li.className = `drawer-sent-row${stateCls}`;
          li.setAttribute("data-msg-id", item.id);
          const snippet = item.body.replace(/\s+/g, " ").trim();
          const clipped = snippet.length > 72 ? `${snippet.slice(0, 71)}…` : snippet;
          const hasParts = Boolean(item.hasParts);
          const isRejHubOld = /hub_unsupported/i.test(rej?.reason ?? "");
          const isSentHubOld = /hub_unsupported/i.test(
            sentStatus?.state === "refused" ? sentStatus.reason : "",
          );
          const rejReasonText =
            rej !== null
              ? formatRejectedReason(rej.reason, {
                  deviceName,
                  type: rej.type,
                  seat: rej.seat && rej.seat !== item.seat ? rej.seat : null,
                  hasParts,
                })
              : "";
          const metaText = hasReply
            ? say("drawer.answered")
            : rej !== null
              ? isDroppedByPersonRecord(rej)
                ? rejReasonText
                : isRejHubOld
                  ? say("drawer.notSentReason", { reason: rejReasonText })
                  : say("drawer.notDeliveredReason", { reason: rejReasonText })
              : sentStatus?.state === "refused"
                ? isSentHubOld
                  ? say("drawer.notSentReason", {
                      reason: formatRejectedReason(sentStatus.reason, { deviceName, hasParts }),
                    })
                  : say("drawer.notDeliveredReason", {
                      reason: formatRejectedReason(sentStatus.reason, { deviceName, hasParts }),
                    })
                : isHanded
                  ? say("drawer.delivered")
                  : item.limitNotice !== null
                    ? item.limitNotice
                    : sentStatus?.state === "taken"
                      ? say("cap.relayedTaken")
                      : sentStatus?.state === "waiting"
                        ? say("cap.relayedWaiting")
                        : item.relayed || isRemoteSeat
                          ? say("cap.relayedSent")
                          : item.fromHistory
                            ? ""
                            : item.deliver === "now"
                              ? say("drawer.nowQueued")
                              : say("drawer.queued");
          const head = document.createElement("div");
          head.className = "drawer-sent-head";
          const headCopy = document.createElement("div");
          headCopy.className = "drawer-sent-head-copy";
          headCopy.append(t("span", clipped, { className: "drawer-sent-body" }));
          if (metaText !== "") {
            headCopy.append(t("span", metaText, { className: "drawer-sent-meta" }));
          }
          const dismissBtn = document.createElement("button");
          dismissBtn.type = "button";
          dismissBtn.className = "drawer-sent-dismiss";
          dismissBtn.setAttribute("aria-label", say("drawer.dismissReceiptAria"));
          dismissBtn.title = say("drawer.dismissReceiptTitle");
          dismissBtn.setAttribute("data-dismiss-sent-id", item.id);
          dismissBtn.append(iconEl(document, "close", { size: 11 }));
          dismissBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            dismissSentReceipt(line, item.seat, item.id);
          });
          head.append(headCopy, dismissBtn);
          li.append(head);
          const lineMsgMap = messagesForLine(line);
          const extrasEl = renderMessageExtras(document, item, {
            allLineIds: lineMsgMap !== null ? lineMsgMap.keys() : [],
            compact: true,
          });
          if (extrasEl !== null) li.append(extrasEl);

          const showTurnEnded =
            !hasReply &&
            rej === null &&
            sentStatus?.state !== "refused" &&
            isTurnEndedWithoutAnswer(item.id, line, item.seat, {
              isMultiRecipient: (item.also_to?.length ?? 0) > 0,
            });
          if (showTurnEnded) {
            const turnBtn = document.createElement("button");
            turnBtn.type = "button";
            turnBtn.className = "msg-turn-ended";
            turnBtn.setAttribute("data-turn-ended-for", item.id);
            turnBtn.setAttribute("data-turn-ended-seat", item.seat);
            turnBtn.append(
              iconEl(document, "transcript", { size: 11 }),
              t("span", say("cap.turnEndedNoAnswer")),
            );
            turnBtn.addEventListener("click", () => {
              openSeatConversation(item.seat, line);
            });
            li.append(turnBtn);
          }

          if (hasReply) {
            const repWrap = document.createElement("div");
            repWrap.className = "drawer-sent-replies";
            for (const rep of replies) {
              const repRow = document.createElement("div");
              repRow.className = "drawer-sent-reply";
              repRow.setAttribute("data-reply-id", rep.id);
              const when = rep.ts !== "" ? formatTranscriptTime(rep.ts) : "";
              repRow.append(
                t(
                  "span",
                  when !== ""
                    ? say("drawer.replyWithTime", { time: when })
                    : say("drawer.replyLabel"),
                  {
                    className: "drawer-sent-reply-meta",
                  },
                ),
                renderPlainText(document, rep.body, { className: "drawer-sent-reply-body" }),
              );
              repWrap.append(repRow);
            }
            li.append(repWrap);
          }
          const sigKey = `${key}\0${item.id}`;
          const nextSig = `${metaText}\0${replies.length}\0${showTurnEnded ? 1 : 0}`;
          if (lastSentRowSig.get(sigKey) !== nextSig) {
            lastSentRowSig.set(sigKey, nextSig);
            scrollTarget = li;
            scrollLast = idx === visibleItems.length - 1;
          }
          return li;
        });
        sentListEl.replaceChildren(...rows);
        syncSentListPlacement();
        if (scrollTarget !== null && !sentListEl.hidden) {
          if (typeof scrollTarget.scrollIntoView === "function") {
            scrollTarget.scrollIntoView({ block: "nearest" });
          }
          if (scrollLast) {
            sentListEl.scrollTop = sentListEl.scrollHeight;
          }
        }
      }
    }
  }

  /** @param {string | null} line @param {string} seat */
  function getSeatDraft(line, seat) {
    return draftsBySeat.get(seatKey(line, seat)) ?? "";
  }

  /** @param {string | null} line @param {string} seat @param {string} value */
  function setSeatDraft(line, seat, value) {
    const key = seatKey(line, seat);
    const retry = retryBySeat.get(key);
    if (retry !== undefined) {
      if (value.trim() === "" || (retry.closedOnce && value !== retry.body)) {
        clearComposerExtras(key);
      } else {
        retry.body = value;
      }
    }
    if (value === "") draftsBySeat.delete(key);
    else draftsBySeat.set(key, value);
    if (lastAskFilledBySeat.get(key) !== value) {
      lastAskFilledBySeat.delete(key);
    }
    if (page.queueSeat === seat && drawerLine() === line) {
      if (composeStatus?.kind === "error") composeStatus = null;
      syncComposer();
    }
  }

  /** @param {string | null} line @param {string} seat */
  function isSeatInFlight(line, seat) {
    return inFlightSeats.has(seatKey(line, seat));
  }

  /**
   * Returns live delivery / refusal outcome text for a sent `messageId` (used by both the drawer
   * and `"For you"` so non-delivery refusals surface identically everywhere).
   * @param {string} messageId
   * @param {string | null} line
   * @param {string} seat
   * @param {boolean} relayed
   * @returns {{ state: "handed" | "taken" | "waiting" | "refused" | "sent", text: string }}
   */
  function getSentOutcome(messageId, line, seat, relayed) {
    const o = drawerObject(line, seat);
    const deviceName = rememberSeatDeviceName(page, line, seat, o);
    const sKey = seatKey(line, seat);
    const sentEntry = (sentBySeat.get(sKey) ?? []).find((x) => x.id === messageId);
    const storedMsg = messagesForLine(line)?.get(messageId);
    const hasParts = Boolean(sentEntry?.hasParts) || normalizePartsCount(storedMsg) > 0;
    const rej = page.rejectedMessages?.get(messageId) ?? null;
    if (rej !== null) {
      const reasonText = formatRejectedReason(rej.reason, {
        deviceName,
        type: rej.type,
        seat: rej.seat && rej.seat !== seat ? rej.seat : null,
        hasParts,
      });
      if (isDroppedByPersonRecord(rej)) {
        return { state: "refused", text: reasonText };
      }
      return {
        state: "refused",
        text: /hub_unsupported/i.test(rej.reason)
          ? say("drawer.notSentReason", { reason: reasonText })
          : say("drawer.notDeliveredReason", { reason: reasonText }),
      };
    }
    const sentStatus = sentCheckState.get(messageId) ?? null;
    if (sentStatus?.state === "refused") {
      const reasonText = formatRejectedReason(sentStatus.reason, { deviceName, hasParts });
      return {
        state: "refused",
        text: /hub_unsupported/i.test(sentStatus.reason)
          ? say("drawer.notSentReason", { reason: reasonText })
          : say("drawer.notDeliveredReason", { reason: reasonText }),
      };
    }
    const handed = page.handedMessages?.get(messageId) ?? null;
    if (handed !== null && (handed.seat === null || handed.seat === seat)) {
      return { state: "handed", text: say("drawer.delivered") };
    }
    if (sentStatus?.state === "taken") {
      return { state: "taken", text: say("cap.relayedTaken") };
    }
    if (sentStatus?.state === "waiting") {
      return { state: "waiting", text: say("cap.relayedWaiting") };
    }
    return {
      state: "sent",
      text: relayed ? say("cap.relayedSent") : say("drawer.queued"),
    };
  }

  /** @param {string} value */
  function setComposeDraft(value) {
    const seat = page.queueSeat;
    if (seat === null) return;
    setSeatDraft(drawerLine(), seat, value);
  }

  /** @param {boolean} isNow */
  function setComposeDeliverNow(isNow) {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (isNow && seat !== null && line !== null) {
      const key = seatKey(line, seat);
      const targets = activeTargetsForKey(key, seat);
      const retry = retryBySeat.get(key);
      if (targets.length > 1 || (retry !== undefined && retry.allRecipients.length > 1)) {
        const msg = say("drawer.nowMultiError");
        composeStatus = { kind: "error", text: msg };
        deps.showReceipt(msg, true);
        composeDeliverNow = false;
        syncComposer();
        return;
      }
    }
    composeDeliverNow = Boolean(isNow);
    if (composeStatus?.kind === "error") composeStatus = null;
    syncComposer();
  }

  /**
   * Shared person-to-seat send pipeline (decisions 0042, 0055, 0059; spec §4.13/§4.14): used by
   * both the seat drawer composer (`fromDrawer: true`, carrying structured `parts` and `also_to`)
   * and `"For you"` (inline replies with `replyTo` and `"New message"`), sharing per-seat drafts,
   * `sentBySeat` history, `msg.sent` polling, and refusal reporting.
   * @param {{
   *   line: string | null,
   *   seat: string | null,
   *   body?: string,
   *   deliverNow?: boolean,
   *   replyTo?: string | null,
   *   fromDrawer?: boolean,
   * }} opts
   * @returns {Promise<{ ok: boolean, messageId: string | null, relayed: boolean, limitNotice: string | null, errorText: string | null }>}
   */
  async function publishToSeat(opts) {
    const sentSeat = opts.seat;
    const sentLine = opts.line;
    if (sentSeat === null || sentSeat === "" || sentLine === null || sentLine === "") {
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: null };
    }
    const sendKey = seatKey(sentLine, sentSeat);
    const stillHere = () => page.queueSeat === sentSeat && drawerLine() === sentLine;
    if (inFlightSeats.has(sendKey)) {
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: null };
    }
    if (stillHere() && isGone(sentLine, sentSeat)) {
      syncComposer();
      return {
        ok: false,
        messageId: null,
        relayed: false,
        limitNotice: null,
        errorText: say("drawer.seatGone"),
      };
    }
    const o = drawerObject(sentLine, sentSeat);
    const owner = typeof o?.["user"] === "string" ? o["user"] : "";
    const isForeign = isForeignSeat(o, page.me, page.localDevice);
    if (isForeign) {
      const errText = formatForeignSeatNote(owner);
      if (stillHere()) {
        composeStatus = { kind: "error", text: errText };
        syncComposer();
      }
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: errText };
    }
    if (
      (page.sendingUnavailableReason !== null && page.sendingUnavailableReason !== undefined) ||
      page.capabilities?.supportsApiV1 === false
    ) {
      const msg = String(page.sendingUnavailableReason ?? say("cap.sendingUnavailable"));
      if (stillHere()) {
        composeStatus = { kind: "error", text: msg };
        syncComposer();
      }
      deps.showReceipt(msg, true);
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
    }

    const fromDrawer = opts.fromDrawer === true;
    const explicitBody = typeof opts.body === "string";
    const body = typeof opts.body === "string" ? opts.body : (draftsBySeat.get(sendKey) ?? "");
    const pendingSecrets = fromDrawer ? (pendingSecretsBySeat.get(sendKey) ?? []) : [];
    if (pendingSecrets.length > 0) {
      const msg = say("drawer.pendingSecretBeforeSend", {
        name: pendingSecrets[0]?.name ?? say("drawer.fileFallback"),
      });
      if (stillHere()) {
        composeStatus = { kind: "error", text: msg };
        syncComposer();
      }
      deps.showReceipt(msg, true);
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
    }

    const stagedParts = fromDrawer ? (partsBySeat.get(sendKey) ?? []) : [];
    if (body.trim() === "" && stagedParts.length === 0) {
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: null };
    }

    const retryState = fromDrawer ? (retryBySeat.get(sendKey) ?? null) : null;
    const targets = fromDrawer ? activeTargetsForKey(sendKey, sentSeat) : [sentSeat];
    const allRecipients =
      retryState !== null && retryState.allRecipients.length > 0
        ? [...retryState.allRecipients]
        : [...targets];
    if (
      targets.length === 0 ||
      targets.length > MAX_RECIPIENTS ||
      allRecipients.length > MAX_RECIPIENTS
    ) {
      const msg = say("drawer.maxRecipientsError", { max: MAX_RECIPIENTS });
      if (stillHere()) {
        composeStatus = { kind: "error", text: msg };
        syncComposer();
      }
      deps.showReceipt(msg, true);
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
    }

    const deliverNow = Boolean(opts.deliverNow);
    if ((targets.length > 1 || allRecipients.length > 1) && deliverNow) {
      const msg = say("drawer.nowMultiError");
      if (stillHere()) {
        composeStatus = { kind: "error", text: msg };
        syncComposer();
      }
      deps.showReceipt(msg, true);
      return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
    }

    if (stagedParts.length > 0) {
      for (const p of stagedParts) {
        if ((p.kind === "quote_msg" || p.kind === "quote_tx") && p.line !== sentLine) {
          const msg = say("drawer.quoteSameLineOnly", { line: sentLine, seat: sentSeat });
          if (stillHere()) {
            composeStatus = { kind: "error", text: msg };
            syncComposer();
          }
          deps.showReceipt(msg, true);
          return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
        }
      }
    }
    const sizeErr = validatePartsAndBody(stagedParts, body);
    if (sizeErr !== null) {
      if (stillHere()) {
        composeStatus = { kind: "error", text: sizeErr };
        syncComposer();
      }
      deps.showReceipt(sizeErr, true);
      return {
        ok: false,
        messageId: null,
        relayed: false,
        limitNotice: null,
        errorText: sizeErr,
      };
    }

    if (fromDrawer) {
      for (const targetSeat of targets) {
        if (targetSeat === sentSeat && targets.length === 1) continue;
        const targetObj = drawerObject(sentLine, targetSeat);
        if (!isSeat(targetObj)) {
          const msg = say("drawer.seatNotActiveOnLine", { seat: targetSeat });
          if (stillHere()) {
            composeStatus = { kind: "error", text: msg };
            syncComposer();
          }
          deps.showReceipt(msg, true);
          return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
        }
        const targetOwner = typeof targetObj["user"] === "string" ? targetObj["user"] : "";
        if (isForeignSeat(targetObj, page.me, page.localDevice)) {
          const msg = formatForeignSeatNote(targetOwner);
          if (stillHere()) {
            composeStatus = { kind: "error", text: msg };
            syncComposer();
          }
          deps.showReceipt(msg, true);
          return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
        }
        if (targetSeat !== sentSeat && isCannotAnswerSeat(sentLine, targetSeat)) {
          const msg = say("drawer.cannotReplyRemove", { seat: targetSeat });
          if (stillHere()) {
            composeStatus = { kind: "error", text: msg };
            syncComposer();
          }
          deps.showReceipt(msg, true);
          return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: msg };
        }
        if (targetSeat !== sentSeat && inFlightSeats.has(seatKey(sentLine, targetSeat))) {
          return { ok: false, messageId: null, relayed: false, limitNotice: null, errorText: null };
        }
      }
    }

    const askedParts = stagedParts.length > 0 ? toAskedParts(stagedParts) : null;
    const historyBody =
      body.trim() !== ""
        ? body
        : summarizeStagedParts(stagedParts) || say("drawer.attachmentFallback");
    const targetKeys = [...new Set([sendKey, ...targets.map((s) => seatKey(sentLine, s))])];
    const sendOpenGen = drawerOpenGen;
    if (fromDrawer) closeRefPopover();
    for (const k of targetKeys) inFlightSeats.add(k);
    if (stillHere()) {
      composeStatus = null;
      composeStatusMsgId = null;
      syncComposer();
    }
    try {
      /** @type {{ seat: string, msgId: string, relayed: boolean, limitNotice: string | null }[]} */
      const succeeded = [];
      /** @type {{ seat: string, errorText: string }[]} */
      const failed = [];
      for (const targetSeat of targets) {
        const targetObj = drawerObject(sentLine, targetSeat);
        const others = allRecipients.filter((s) => s !== targetSeat);
        const params = buildPersonPublishParams({
          seat: targetSeat,
          body,
          deliverNow,
          ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
          ...(askedParts !== null ? { parts: askedParts } : {}),
          ...(others.length > 0 ? { alsoTo: others } : {}),
        });
        const r = await deps.ask("msg.publish", params, sentLine);
        if (!r.ok) {
          if (isSendingUnavailableError(r.error)) {
            page.sendingUnavailableReason = say("cap.sendingUnavailable");
          }
          failed.push({ seat: targetSeat, errorText: formatPersonPublishError(r.error) });
          if (targets.length === 1) break;
          continue;
        }
        const res =
          /** @type {{ id?: unknown, relayed?: unknown, deliveries?: unknown, near_limit?: unknown }} */ (
            r.result ?? {}
          );
        const msgId = typeof res.id === "string" ? res.id : "";
        const sentDevice = rememberSeatDeviceName(page, sentLine, targetSeat, targetObj);
        const isRemoteSent =
          sentDevice !== null && sentDevice !== "" && sentDevice !== page.localDevice;
        const relayed = res.relayed === true || isRemoteSent;
        const limitNotice = formatDeliveryLimitNotice({
          seat: targetSeat,
          deliveries: Array.isArray(res.deliveries) ? res.deliveries : [],
          nearLimit:
            res.near_limit !== null && typeof res.near_limit === "object"
              ? /** @type {{ limit?: unknown, resets_at?: unknown }} */ (res.near_limit)
              : null,
        });
        const tKey = seatKey(sentLine, targetSeat);
        if (msgId !== "") {
          const previewParts = stagedParts.map((p) => {
            if (p.kind === "file") return { kind: "file", name: p.name, text: p.text };
            if (p.kind === "quote_tx") {
              return {
                kind: "quote",
                from: { kind: "seat", name: p.seat },
                text: p.text,
                ...(p.cut ? { cut: true } : {}),
              };
            }
            const refMsg = messagesForLine(sentLine)?.get(p.messageId);
            const refFrom = /** @type {Record<string, unknown> | undefined} */ (refMsg?.["from"]);
            return {
              kind: "quote",
              from:
                refFrom?.["kind"] === "source"
                  ? {
                      kind: "source",
                      ...(typeof refFrom["name"] === "string" ? { name: refFrom["name"] } : {}),
                    }
                  : refFrom?.["kind"] === "person"
                    ? { kind: "person" }
                    : {
                        kind: "seat",
                        name:
                          typeof refFrom?.["name"] === "string"
                            ? refFrom["name"]
                            : p.senderLabel.replace(/^@/, ""),
                      },
              message_id: p.messageId,
              text: typeof refMsg?.["body"] === "string" ? refMsg["body"] : p.snippet,
            };
          });
          const list = sentBySeat.get(tKey) ?? [];
          list.push({
            id: msgId,
            line: sentLine,
            seat: targetSeat,
            body: historyBody,
            ts: new Date().toISOString(),
            deliver: deliverNow ? "now" : "turn",
            urgent: deliverNow,
            relayed,
            fromHistory: false,
            limitNotice,
            hasParts: stagedParts.length > 0,
            ...(others.length > 0 ? { also_to: others } : {}),
            ...(previewParts.length > 0 ? { parts: previewParts } : {}),
          });
          sentBySeat.set(tKey, list.slice(-20));
        }
        succeeded.push({ seat: targetSeat, msgId, relayed, limitNotice });
      }

      if (succeeded.length === 0) {
        const errText = failed[0]?.errorText ?? say("cap.sendingUnavailable");
        if (stillHere()) composeStatus = { kind: "error", text: errText };
        deps.showReceipt(errText, true);
        return {
          ok: false,
          messageId: null,
          relayed: false,
          limitNotice: null,
          errorText: errText,
        };
      }

      if (failed.length > 0) {
        // Decision 0059 §4: keep the draft and staged parts with ONLY the unsent failed seats left
        // for this draft, while keeping the full recipient cohort so retry `also_to` still names
        // every other recipient (including those already reached).
        const failedSeats = failed.map((f) => f.seat);
        retryBySeat.set(sendKey, {
          remaining: failedSeats,
          allRecipients,
          body,
          closedOnce: !stillHere() || drawerOpenGen !== sendOpenGen,
        });
        const restExtras = new Set(failedSeats.filter((s) => s !== sentSeat));
        if (restExtras.size > 0) extraRecipientsBySeat.set(sendKey, restExtras);
        else extraRecipientsBySeat.delete(sendKey);
        const okList = succeeded.map((x) => `@${x.seat}`).join(", ");
        const failDesc = failed.map((f) => `@${f.seat} (${f.errorText})`).join("; ");
        const summary =
          failedSeats.length === 1
            ? say("drawer.partialSendFailOne", { failed: failDesc, sent: okList })
            : say("drawer.partialSendFailMany", { failed: failDesc, sent: okList });
        if (stillHere()) composeStatus = { kind: "error", text: summary };
        deps.showReceipt(summary, true);
        return {
          ok: false,
          messageId: null,
          relayed: false,
          limitNotice: null,
          errorText: summary,
        };
      }

      if (!explicitBody) {
        draftsBySeat.delete(sendKey);
        clearComposerExtras(sendKey);
        clearAskSelectionsForSeat(sentLine, sentSeat);
      } else if (fromDrawer) {
        clearComposerExtras(sendKey);
        clearAskSelectionsForSeat(sentLine, sentSeat);
      }

      if (targets.length === 1) {
        const only = succeeded[0];
        const onlySeat = only?.seat ?? sentSeat;
        const msgId = only?.msgId ?? "";
        const relayed = only?.relayed ?? false;
        const limitNotice = only?.limitNotice ?? null;
        if (stillHere()) {
          composeDeliverNow = false;
          if (limitNotice !== null) {
            composeStatus = null;
            composeStatusMsgId = null;
          } else {
            composeStatusMsgId = msgId !== "" ? msgId : null;
            composeStatus = {
              kind: "ok",
              text: relayed
                ? say("cap.relayedSent")
                : deliverNow
                  ? say("drawer.queuedNow")
                  : say("drawer.queuedTurn"),
            };
          }
        }
        deps.showReceipt(
          limitNotice !== null
            ? limitNotice
            : relayed
              ? say("drawer.relayedForSeat", { seat: onlySeat })
              : deliverNow
                ? say("drawer.sentNow", { seat: onlySeat })
                : say("drawer.sentSingle", { seat: onlySeat }),
        );
        if (relayed && msgId !== "") {
          sentPollDelayMs = SENT_POLL_MIN_MS;
          void checkRelayedStatuses(sentLine, onlySeat, true);
        }
        return {
          ok: true,
          messageId: msgId !== "" ? msgId : null,
          relayed,
          limitNotice,
          errorText: null,
        };
      }

      const targetNames = succeeded.map((x) => `@${x.seat}`).join(", ");
      const primaryOk = succeeded.find((x) => x.seat === sentSeat) ?? succeeded[0];
      const msgId = primaryOk?.msgId ?? "";
      const relayed = Boolean(primaryOk?.relayed);
      const limitNotice = primaryOk?.limitNotice ?? null;
      if (stillHere()) {
        composeDeliverNow = false;
        composeStatusMsgId = msgId !== "" ? msgId : null;
        composeStatus = {
          kind: "ok",
          text: say("drawer.queuedMultiTurn", { targets: targetNames }),
        };
      }
      deps.showReceipt(say("drawer.sentMulti", { targets: targetNames }));
      if (relayed && msgId !== "" && stillHere()) {
        sentPollDelayMs = SENT_POLL_MIN_MS;
        void checkRelayedStatuses(sentLine, sentSeat, true);
      }
      return {
        ok: true,
        messageId: msgId !== "" ? msgId : null,
        relayed,
        limitNotice,
        errorText: null,
      };
    } finally {
      for (const k of targetKeys) inFlightSeats.delete(k);
      if (stillHere()) syncComposer();
    }
  }

  /** Sends the current drawer draft as the person (decisions 0042 & 0059, spec §4.14). */
  async function sendSeatMessage() {
    const out = await publishToSeat({
      line: drawerLine(),
      seat: page.queueSeat,
      deliverNow: composeDeliverNow,
      fromDrawer: true,
    });
    return out.ok;
  }

  /**
   * Opens the in-page external link confirmation dialog (spec §4.13 "链接", decision 0048).
   * Never fetches or previews the link and never navigates until the user clicks "Open in new tab"
   * after the double-click arming delay (`LINK_CONFIRM_ARM_MS`).
   * @param {{ url: string, host: string, label: string }} lk
   * @param {{ seat: string, line: string, title: string | null }} src
   */
  function openLinkConfirm(lk, src) {
    const safe = parseSafeLinkUrl(lk.url);
    if (safe === null) return;
    const sheet = document.getElementById("link-confirm-sheet");
    const backdrop = document.getElementById("link-confirm-backdrop");
    if (sheet === null || backdrop === null) return;

    if (linkConfirmArmTimer !== null) {
      clearTimeout(linkConfirmArmTimer);
      linkConfirmArmTimer = null;
    }
    if (linkConfirmKeyHandler !== null && typeof sheet.removeEventListener === "function") {
      sheet.removeEventListener("keydown", linkConfirmKeyHandler);
      linkConfirmKeyHandler = null;
    }

    lastFocusBeforeLinkConfirm = deps.captureFocusTarget();
    linkConfirmOpen = true;

    const head = document.createElement("div");
    head.className = "prop-head";
    const headInfo = document.createElement("div");
    headInfo.append(
      t("p", say("drawer.linkEyebrow"), { className: "eyebrow" }),
      t("h2", say("drawer.linkTitle"), { className: "prop-title" }),
    );
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ic-btn";
    closeBtn.title = say("drawer.linkCloseTitle");
    closeBtn.setAttribute("aria-label", say("drawer.linkCloseAria"));
    closeBtn.append(iconEl(document, "close", { size: 14 }));
    closeBtn.addEventListener("click", () => closeLinkConfirm());
    head.append(headInfo, closeBtn);

    // Put authoritative seat + line first and alone; mark any session-chosen title separately below.
    const meta = document.createElement("dl");
    meta.className = "link-confirm-meta";
    const seatIdentity = src.line ? `@${src.seat} · ${src.line}` : `@${src.seat}`;
    meta.append(t("dt", say("drawer.linkFromSeat")), t("dd", seatIdentity, { className: "mono" }));
    if (src.title !== null && src.title !== "") {
      meta.append(
        t("dt", say("drawer.linkSessionTitle")),
        t("dd", src.title, { className: "link-confirm-session-title" }),
      );
    }
    meta.append(t("dt", say("drawer.linkHost")), t("dd", safe.host, { className: "mono" }));

    const urlBox = document.createElement("div");
    urlBox.className = "link-confirm-url-box";
    urlBox.append(
      t("span", say("drawer.linkFullAddress"), { className: "link-confirm-url-lbl" }),
      t("div", safe.url, { className: "link-confirm-url mono" }),
    );

    const note = t("p", say("drawer.linkSecurityNote"), { className: "link-confirm-note" });

    const foot = document.createElement("div");
    foot.className = "prop-foot";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.setAttribute("data-link-cancel", "1");
    cancelBtn.textContent = say("drawer.linkCancel");
    cancelBtn.addEventListener("click", () => closeLinkConfirm());

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn-subtle sm";
    copyBtn.setAttribute("data-link-copy", "1");
    copyBtn.append(iconEl(document, "copy", { size: 11 }), t("span", say("drawer.linkCopy")));
    copyBtn.addEventListener("click", () => {
      deps.copyText(safe.url, copyBtn);
      deps.showReceipt(say("drawer.linkCopiedReceipt"));
    });

    const armMs =
      typeof deps.linkConfirmArmMs === "number" && deps.linkConfirmArmMs >= 0
        ? deps.linkConfirmArmMs
        : LINK_CONFIRM_ARM_MS;
    let openArmed = armMs === 0;

    const openLink = document.createElement("a");
    openLink.className = `btn-gold sm link-confirm-open${openArmed ? "" : " is-arming"}`;
    openLink.setAttribute("data-link-open", "1");
    openLink.href = safe.url;
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    if (!openArmed) {
      openLink.setAttribute("aria-disabled", "true");
      linkConfirmArmTimer = setTimeout(() => {
        linkConfirmArmTimer = null;
        openArmed = true;
        openLink.removeAttribute("aria-disabled");
        openLink.classList.remove("is-arming");
      }, armMs);
    }
    openLink.append(
      iconEl(document, "external-arrow", { size: 11 }),
      t("span", say("drawer.linkOpenNewTab")),
    );
    openLink.addEventListener("click", (ev) => {
      if (!openArmed) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      closeLinkConfirm();
    });

    foot.append(cancelBtn, copyBtn, openLink);
    sheet.tabIndex = -1;
    sheet.replaceChildren(head, meta, urlBox, note, foot);

    // Keep Tab / Shift+Tab focus trapped inside the modal dialog (`aria-modal="true"`).
    const focusables = /** @type {HTMLElement[]} */ ([closeBtn, cancelBtn, copyBtn, openLink]);
    linkConfirmKeyHandler = (ev) => {
      if (!linkConfirmOpen || ev.key !== "Tab") return;
      ev.preventDefault();
      const active = /** @type {HTMLElement | null} */ (document.activeElement);
      const idx = active !== null ? focusables.indexOf(active) : -1;
      const target = ev.shiftKey
        ? focusables[idx <= 0 ? focusables.length - 1 : idx - 1]
        : focusables[idx < 0 || idx >= focusables.length - 1 ? 0 : idx + 1];
      target?.focus();
    };
    sheet.addEventListener("keydown", linkConfirmKeyHandler);

    showOverlaySurface(sheet, backdrop);
    if (typeof cancelBtn.focus === "function") {
      requestAnimationFrame(() => cancelBtn.focus());
    }
  }

  /** @param {boolean} [restoreFocus] */
  function closeLinkConfirm(restoreFocus = true) {
    if (linkConfirmArmTimer !== null) {
      clearTimeout(linkConfirmArmTimer);
      linkConfirmArmTimer = null;
    }
    const sheet = document.getElementById("link-confirm-sheet");
    const backdrop = document.getElementById("link-confirm-backdrop");
    if (
      sheet !== null &&
      linkConfirmKeyHandler !== null &&
      typeof sheet.removeEventListener === "function"
    ) {
      sheet.removeEventListener("keydown", linkConfirmKeyHandler);
    }
    linkConfirmKeyHandler = null;
    const wasOpen = linkConfirmOpen;
    linkConfirmOpen = false;
    if (sheet !== null) {
      hideOverlaySurface(sheet, backdrop, { immediate: true });
      sheet.replaceChildren();
    } else if (backdrop !== null) {
      backdrop.hidden = true;
    }
    const prev = lastFocusBeforeLinkConfirm;
    lastFocusBeforeLinkConfirm = null;
    if (wasOpen && restoreFocus) {
      deps.restoreFocusTarget(prev);
    }
  }

  function isLinkConfirmOpen() {
    return linkConfirmOpen;
  }

  function cancelTranscriptRender() {
    if (txRenderTimer !== null) {
      clearTimeout(txRenderTimer);
      txRenderTimer = null;
    }
    txPendingRender = false;
  }

  /** @param {{ forceScrollBottom?: boolean, replaySynced?: boolean }} [renderOpts] */
  function flushTranscriptRender(renderOpts) {
    cancelTranscriptRender();
    renderSeatTranscriptWithSent(renderOpts);
  }

  function scheduleTranscriptEntryRender() {
    const now = Date.now();
    // Hold per-entry DOM rebuilds during initial tail replay before `synced` (so `synced` renders
    // the whole tail in one pass); once live, render the leading entry immediately and coalesce
    // rapid bursts within `TX_STREAM_THROTTLE_MS` into a single trailing render.
    if (
      transcriptReplaySynced &&
      (txLastEntryRenderAt === null || now - txLastEntryRenderAt >= TX_STREAM_THROTTLE_MS)
    ) {
      cancelTranscriptRender();
      txLastEntryRenderAt = now;
      renderSeatTranscriptWithSent();
      return;
    }
    txPendingRender = true;
    if (txRenderTimer !== null) return;
    const elapsed =
      transcriptReplaySynced && txLastEntryRenderAt !== null
        ? Math.max(0, now - txLastEntryRenderAt)
        : 0;
    const waitMs = Math.max(1, TX_STREAM_THROTTLE_MS - elapsed);
    txRenderTimer = setTimeout(() => {
      txRenderTimer = null;
      if (!txPendingRender) return;
      txPendingRender = false;
      txLastEntryRenderAt = Date.now();
      renderSeatTranscriptWithSent();
    }, waitMs);
    /** @type {{ unref?: () => void }} */ (/** @type {unknown} */ (txRenderTimer))?.unref?.();
  }

  /**
   * Returns true when `o`'s host supports a session transcript (strictly data-driven via
   * `adapter.transcript` and runtime `seat.transcript.follow` `not_available` discovery, or when
   * fallback `signals.transcript` entries are already present).
   * @param {Record<string, unknown> | undefined} o
   * @returns {boolean}
   */
  function seatSupportsTranscript(o) {
    const adapters = adaptersList();
    const caps = hostCapabilities(o, adapters);
    if (caps.host !== "") {
      const adRaw = adapters.find(
        (a) =>
          a !== null &&
          typeof a === "object" &&
          /** @type {Record<string, unknown>} */ (a)["host"] === caps.host,
      );
      if (
        adRaw !== undefined &&
        adRaw !== null &&
        typeof adRaw === "object" &&
        /** @type {Record<string, unknown>} */ (adRaw)["transcript"] === true
      ) {
        nonTranscriptHosts.delete(caps.host);
        return true;
      }
    }
    if (!caps.supportsTranscript || (caps.host !== "" && nonTranscriptHosts.has(caps.host))) {
      const sig = /** @type {Record<string, unknown> | undefined} */ (o?.["signals"]);
      return normalizeTranscript(sig?.["transcript"]).length > 0;
    }
    return true;
  }

  /**
   * Collapses the drawer into a clean single-column layout when the host provides no transcript,
   * eliminating the empty right-hand grid column and half-empty single-tab segmented track.
   * @param {boolean} supportsTx
   * @param {{ showNotice?: boolean }} [opts]
   */
  function syncDrawerTranscriptChrome(supportsTx, opts = {}) {
    const drawerNode = document.getElementById("seat-drawer");
    drawerNode?.classList.toggle("is-no-transcript", !supportsTx);
    const tabsWrap = document.getElementById("drawer-tabs");
    if (tabsWrap !== null) tabsWrap.hidden = !supportsTx;
    const txTabBtn = document.getElementById("drawer-tab-transcript");
    if (txTabBtn !== null) txTabBtn.hidden = !supportsTx;
    if (!supportsTx) {
      const txPane = document.getElementById("drawer-transcript-pane");
      if (txPane !== null) txPane.hidden = true;
    }
    const overviewPane = document.getElementById("drawer-overview-pane");
    if (overviewPane === null) return;
    let noTxNote = /** @type {HTMLElement | null} */ (
      overviewPane.querySelector("#drawer-no-tx-note") ??
        document.getElementById("drawer-no-tx-note")
    );
    const shouldShowNotice = !supportsTx && opts.showNotice === true;
    if (shouldShowNotice) {
      if (noTxNote === null) {
        noTxNote = document.createElement("div");
        noTxNote.id = "drawer-no-tx-note";
        noTxNote.className = "tx-notice drawer-no-tx-note";
        const healthNode = document.getElementById("drawer-health-sec");
        if (healthNode !== null && healthNode.parentNode === overviewPane) {
          overviewPane.insertBefore(noTxNote, healthNode.nextElementSibling);
        } else {
          overviewPane.append(noTxNote);
        }
      }
      noTxNote.hidden = false;
      const noteText = say("drawer.noTranscriptHostNote");
      if (noTxNote.childNodes.length === 0 || noTxNote.textContent !== noteText) {
        noTxNote.replaceChildren(iconEl(document, "transcript", { size: 12 }), t("span", noteText));
      }
    } else if (noTxNote !== null) {
      noTxNote.hidden = true;
      noTxNote.replaceChildren();
    }
    syncSentListPlacement();
  }

  /**
   * Keeps `#drawer-sent-list` at the bottom of the right-hand Chat pane (`#drawer-transcript-pane`)
   * whenever the transcript pane is visible, and falls back above `#drawer-composer` when the host
   * has no transcript (`.is-no-transcript`, e.g. OpenCode) or on narrow Overview tabs.
   * Also hides the `"No transcript entries yet."` placeholder while sent rows are shown in Chat/All.
   */
  function syncSentListPlacement() {
    const sentListEl = document.getElementById("drawer-sent-list");
    if (sentListEl === null) return;
    const seat = page.queueSeat;
    const line = drawerLine();
    const o = seat !== null ? drawerObject(line, seat) : undefined;
    const supportsTx = seatSupportsTranscript(o);
    const txPane = document.getElementById("drawer-transcript-pane");
    const txList = document.getElementById("drawer-tx-list");
    const notice = document.getElementById("drawer-tx-notice");
    const drawer = document.getElementById("seat-drawer");
    const composer = document.getElementById("drawer-composer");

    const txPaneVisible = supportsTx && txPane !== null && !txPane.hidden;
    const hasSentRows = sentListEl.childNodes.length > 0;
    const canRelocate =
      txPane !== null &&
      drawer !== null &&
      composer !== null &&
      typeof txPane.append === "function" &&
      typeof drawer.insertBefore === "function" &&
      composer.parentNode === drawer;

    if (canRelocate) {
      if (txPaneVisible) {
        if (sentListEl.parentNode !== txPane) txPane.append(sentListEl);
        sentListEl.classList?.add("is-in-chat");
        sentListEl.classList?.remove("is-above-composer");
      } else {
        if (sentListEl.parentNode !== drawer || sentListEl.nextElementSibling !== composer) {
          drawer.insertBefore(sentListEl, composer);
        }
        sentListEl.classList?.remove("is-in-chat");
        sentListEl.classList?.add("is-above-composer");
      }
    }

    const hideForTools = txPaneVisible && page.transcriptFilter === "tools";
    const showSent = hasSentRows && !hideForTools;
    sentListEl.hidden = !showSent;

    const txHasItems = txList !== null && txList.childNodes.length > 0;
    const showingSentInChat = txPaneVisible && showSent;
    if (txPane !== null) {
      txPane.classList?.toggle("has-sent-rows", showingSentInChat);
      txPane.classList?.toggle("has-sent-only", showingSentInChat && !txHasItems);
    }

    if (notice !== null) {
      const ownNoticeText = String(notice.textContent ?? "").trim();
      const noticeText =
        ownNoticeText !== ""
          ? ownNoticeText
          : [...(notice.childNodes ?? [])]
              .map((ch) => String(ch.textContent ?? "").trim())
              .filter((s) => s !== "")
              .join(" ");
      const emptyTxText = say("drawer.txEmpty");
      if (showingSentInChat && !txHasItems && !notice.hidden && noticeText === emptyTxText) {
        notice.hidden = true;
        notice.setAttribute?.("data-suppressed-empty", "1");
      } else if (
        notice.getAttribute?.("data-suppressed-empty") === "1" &&
        (!showingSentInChat || txHasItems)
      ) {
        notice.removeAttribute?.("data-suppressed-empty");
        const isForeign =
          typeof o?.["user"] === "string" && o["user"] !== "" && o["user"] !== page.me;
        if (
          !txHasItems &&
          page.transcriptError === null &&
          supportsTx &&
          !isForeign &&
          noticeText === emptyTxText
        ) {
          notice.hidden = false;
        }
      }
    }
  }

  /** @param {{ forceScrollBottom?: boolean, replaySynced?: boolean }} [renderOpts] */
  function renderSeatTranscriptWithSent(renderOpts = {}) {
    renderSeatTranscript(renderOpts);
    syncSentListPlacement();
  }

  function stopSeatTranscript() {
    cancelTranscriptRender();
    txLastEntryRenderAt = null;
    if (page.transcriptId !== null) {
      deps.sendWs({ unfollow: page.transcriptId });
      page.transcriptId = null;
    }
    page.transcriptSeat = null;
    page.transcriptEntries = [];
    page.transcriptError = null;
    lastTxSig = "";
    lastTxSeat = null;
    lastFirstEntry = null;
    lastTailEntry = null;
    expandedStepEntries.clear();
    expandedFallbackKeys.clear();
    collapsedLiveEntries.clear();
    renderedFoldSteps.clear();
    expandedReplyKeys.clear();
    askSelectionsBySeg.clear();
    lastRenderWasLive = false;
    transcriptReplaySynced = false;
    txRenderGen += 1;
    txAgain = null;
    txWantLineBreaks = true;
    txLineBreaksActive = false;
    txStreamSynced = false;
    txLostBeforeSynced = 0;
    txRetryMs = TX_RETRY_MIN_MS;
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    sayTranscriptBroken(null);
  }

  /** Says above the conversation that it is not live, and why (null: it is again). */
  /** @param {TxBrokenKind | null} why */
  function sayTranscriptBroken(why) {
    if (why !== null && txBroken === null) txBrokenAt = Date.now();
    txBroken = why;
    const box = document.getElementById("drawer-tx-broken");
    if (box === null) return;
    const isPlain = why === null || why === "noSession" || why === "gone";
    const text =
      why === null
        ? backNote
        : isPlain
          ? txBrokenText(why)
          : say("drawer.txNotLiveSince", {
              time: hourMinute(txBrokenAt),
              reason: ours(txBrokenText(why)),
            });
    box.className = isPlain ? "tx-notice" : "tx-notice is-warn";
    if (box.textContent !== text) box.textContent = text;
    box.hidden = text === "";
  }

  /**
   * The stream of the conversation shown broke off: said, what is shown stays, and it is followed
   * again: once the page is (connected), or after a while when it is.
   * @param {TxBrokenKind} why
   */
  function transcriptBroke(why) {
    page.transcriptId = null;
    txAgain = null;
    sayTranscriptBroken(why);
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    if (!page.connected) return;
    // The wait is short again only once it held for a while: one that breaks off as soon as it is
    // there would be read whole every second.
    if (txLiveAt !== 0 && Date.now() - txLiveAt >= TX_RETRY_MAX_MS) txRetryMs = TX_RETRY_MIN_MS;
    txLiveAt = 0;
    txRetry = setTimeout(() => {
      txRetry = null;
      resumeSeatTranscript();
    }, txRetryMs);
    txRetryMs = Math.min(txRetryMs * 2, TX_RETRY_MAX_MS);
  }

  /** The seat's state and figures are as old as the lost connection: greyed, and said. */
  function sayStale() {
    const pane = document.getElementById("drawer-overview-pane");
    const state = document.getElementById("drawer-seat-state");
    if (pane === null || state === null) return;
    const text = lostAt === null ? "" : say("drawer.staleAsOf", { time: hourMinute(lostAt) });
    for (const node of [pane, state]) {
      if (lostAt === null) node.removeAttribute("data-stale");
      else node.setAttribute("data-stale", text);
    }
  }

  /** The page lost its connection: its streams are gone with it. */
  function disconnected() {
    lostAt ??= Date.now();
    stopSentPoll();
    sayStale();
    page.transcriptId = null;
    if (txPendingRender) flushTranscriptRender();
    else cancelTranscriptRender();
    // A gone seat's conversation is over: it is not connected again, and does not say it will be.
    if (page.queueSeat === null || page.transcriptError !== null || subject === "gone") return;
    transcriptBroke("connection");
  }

  /** The page is connected again: the drawer's figures come anew, its conversation goes on. */
  function connected() {
    lostAt = null;
    sayStale();
    resumeSeatTranscript();
    const seat = page.queueSeat;
    const line = drawerLine();
    if (seat !== null && line !== null && line !== "") {
      sentPollDelayMs = SENT_POLL_MIN_MS;
      void checkRelayedStatuses(line, seat, true);
      void refreshOpenDrawerSentEvents(line, seat);
    }
  }

  /** Follows the open drawer's conversation again, going on from what is shown. */
  function resumeSeatTranscript() {
    const seat = page.queueSeat;
    const line = drawerLine();
    if (!page.connected || page.transcriptId !== null || seat === null || subject === "gone") {
      return;
    }
    if (txBroken === null) {
      // Never followed (opened while there was no connection), or refused then: from the start.
      followSeatTranscript(seat, line);
      return;
    }
    if (line === null || line === "") return;
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    txAgain = [];
    txLineBreaksActive = false;
    txStreamSynced = false;
    page.transcriptSeat = seat;
    page.transcriptId = page.nextId++;
    deps.sendWs({
      follow: "seat.transcript.follow",
      id: page.transcriptId,
      params: {
        seat,
        tail: TX_KEPT,
        ...(txWantLineBreaks ? { line_breaks: true } : {}),
      },
      line,
    });
  }

  /**
   * A seat opened before it had a session, as one just added has none: its conversation is asked for
   * once it has one. Once for each, so that one that cannot be read is not asked for again and again.
   * @param {Record<string, unknown>} o its state object
   * @param {string} seat
   * @param {string | null} line
   */
  function followOnceThere(o, seat, line) {
    const err = /** @type {{ code?: string, reason?: unknown } | null} */ (page.transcriptError);
    const nowServed =
      err?.code === "not_available" &&
      (err.reason === "not_served" || err.reason === "offline") &&
      o["state"] !== "unknown";
    if ((err?.code !== "no_instance" && !nowServed) || page.transcriptId !== null) return;
    // One that is being started has an instance before its session is known: too early to ask.
    if (typeof o["instance"] !== "string" || typeof o["session_id"] !== "string") return;
    const session = [line, seat, o["instance"], o["session_id"], nowServed ? "served" : ""].join(
      "\n",
    );
    if (session === txAskedFor) return;
    txAskedFor = session;
    followSeatTranscript(seat, line);
    // What was said of it does not hold any more, whatever comes of asking.
    renderSeatTranscriptWithSent();
  }

  /** The seat is gone: its conversation stays as it is, and is not asked for any more. */
  function transcriptOver() {
    if (page.transcriptId !== null) deps.sendWs({ unfollow: page.transcriptId });
    page.transcriptId = null;
    txAgain = null;
    txLastEntryRenderAt = null;
    if (txRetry !== null) clearTimeout(txRetry);
    txRetry = null;
    sayTranscriptBroken(page.transcriptEntries.length > 0 ? "gone" : null);
    // Drawn again: its last turn is not being worked on any more.
    flushTranscriptRender();
  }

  /** Records a `lost` before `synced` while requesting `line_breaks`: retry once, then drop `line_breaks`. */
  function noteLostBeforeSynced() {
    if (!txWantLineBreaks || txStreamSynced) return;
    if (txLostBeforeSynced >= 1) {
      txWantLineBreaks = false;
      txLineBreaksActive = false;
    } else {
      txLostBeforeSynced += 1;
    }
  }

  /** The followed conversation stream was accepted (`following` frame from server.ts). */
  /** @param {{ result?: unknown }} m */
  function transcriptFollowing(m) {
    const res =
      m?.result !== null && typeof m?.result === "object"
        ? /** @type {Record<string, unknown>} */ (m.result)
        : null;
    const nextActive = res?.["line_breaks"] === true;
    if (txLineBreaksActive !== nextActive) {
      txLineBreaksActive = nextActive;
      if (page.transcriptEntries.length > 0) renderSeatTranscript();
    }
  }

  /** The followed conversation's stream ended (server.ts `ended`). */
  /** @param {{ error?: unknown, reason?: unknown }} m */
  function transcriptEnded(m) {
    page.transcriptId = null;
    const error =
      m.error !== null && typeof m.error === "object"
        ? /** @type {{ code: string, message?: string, reason?: string }} */ (m.error)
        : null;
    if (error?.code === "bad_request" && txWantLineBreaks && !txStreamSynced) {
      // Older local process rejected `line_breaks`: drop it and reopen immediately in plain-text mode.
      txWantLineBreaks = false;
      txLineBreaksActive = false;
      txLostBeforeSynced = 0;
      const curSeat = page.queueSeat;
      const curLine = drawerLine();
      if (txBroken !== null) {
        resumeSeatTranscript();
      } else if (curSeat !== null && curLine !== null && curLine !== "") {
        followSeatTranscript(curSeat, curLine, { preserveLineBreaksChoice: true });
      }
      return;
    }
    if (
      error !== null &&
      (txBroken === null || error.code === "not_local" || error.code === "not_available")
    ) {
      // Refused when asked for: there is nothing to go on from.
      stopSeatTranscript();
      page.transcriptError = error;
      if (error.code === "not_available" && error.reason === "not_declared") {
        const curSeat = page.queueSeat;
        const curObj = curSeat !== null ? drawerObject(drawerLine(), curSeat) : undefined;
        const curHost = typeof curObj?.["host"] === "string" ? curObj["host"].trim() : "";
        if (curHost !== "") {
          nonTranscriptHosts.add(curHost);
          setDrawerTab("overview");
          syncDrawerTranscriptChrome(false, {
            showNotice: subject !== "gone" && curObj !== undefined,
          });
          return;
        }
      }
      renderSeatTranscriptWithSent();
      return;
    }
    if (txPendingRender) flushTranscriptRender();
    else cancelTranscriptRender();
    const code = error?.code ?? String(m.reason ?? "");
    if (code === "lost") noteLostBeforeSynced();
    transcriptBroke(
      code === "no_instance"
        ? "noSession"
        : page.connected && code !== "disconnected"
          ? "reading"
          : "connection",
    );
  }

  /** An event of the followed conversation (4.14 `entry`, `synced`, `lost`). */
  /** @param {Record<string, unknown>} ev */
  function transcriptEvent(ev) {
    if (ev["event"] === "entry" && ev["entry"] && typeof ev["entry"] === "object") {
      const parsed = normalizeTranscript([ev["entry"]]);
      if (parsed.length === 0) return;
      const into = txAgain ?? page.transcriptEntries;
      into.push(...parsed);
      if (into.length > TX_KEPT) into.splice(0, into.length - TX_KEPT);
      if (txAgain === null) scheduleTranscriptEntryRender();
    } else if (ev["event"] === "synced") {
      txStreamSynced = true;
      txLostBeforeSynced = 0;
      const again = txAgain;
      if (again !== null) {
        txAgain = null;
        page.transcriptEntries = resumeTranscript(page.transcriptEntries, again);
      }
      txLiveAt = Date.now();
      txLastEntryRenderAt = null;
      sayTranscriptBroken(null);
      flushTranscriptRender({ forceScrollBottom: again === null, replaySynced: true });
    } else if (ev["event"] === "lost" && page.transcriptId !== null) {
      // Entries were dropped on the way: reopen once with `line_breaks`, then without if `lost`
      // happens again before `synced` (spec §4.13).
      noteLostBeforeSynced();
      if (txPendingRender) flushTranscriptRender();
      else cancelTranscriptRender();
      deps.sendWs({ unfollow: page.transcriptId });
      transcriptBroke("reading");
    }
  }

  /** Resolves the line currently held by the drawer (defaults to the active canvas line). */
  function drawerLine() {
    return page.queueLine ?? page.line ?? null;
  }

  /** Resolves the state object for `{ line, seat }` across all known line snapshots (#7).
   * @param {string | null} line
   * @param {string} seat
   */
  function drawerObject(line, seat) {
    if (line !== null && line !== page.line) {
      return page.allLines?.get(line)?.objects?.get(seat);
    }
    return page.status.objects.get(seat);
  }

  function adaptersList() {
    return Array.isArray(page.localRawStatus?.["adapters"]) ? page.localRawStatus["adapters"] : [];
  }

  function wildcardSeatsList() {
    return Array.isArray(page.localRawStatus?.["wildcard_seats"])
      ? page.localRawStatus["wildcard_seats"]
      : [];
  }

  /** @param {string | null} line @param {string} seat @returns {string | null} */
  function replyBlockedCauseFor(line, seat) {
    if (!(page.replyBlockedCauses instanceof Map)) return null;
    return page.replyBlockedCauses.get(`${line ?? ""}\0${seat}`) ?? null;
  }

  /**
   * @param {string} seat
   * @param {string | null} [line]
   * @param {{ preserveLineBreaksChoice?: boolean }} [opts]
   */
  function followSeatTranscript(seat, line = drawerLine(), opts = {}) {
    const keepChoice = opts.preserveLineBreaksChoice === true;
    const prevWant = txWantLineBreaks;
    const prevLost = txLostBeforeSynced;
    stopSeatTranscript();
    if (keepChoice) {
      txWantLineBreaks = prevWant;
      txLostBeforeSynced = prevLost;
    }
    if (!page.connected || line === null || line === "") return;
    const o = drawerObject(line, seat);
    if (!seatSupportsTranscript(o)) return;
    txLineBreaksActive = false;
    txStreamSynced = false;
    page.transcriptSeat = seat;
    page.transcriptEntries = [];
    page.transcriptError = null;
    page.transcriptId = page.nextId++;
    deps.sendWs({
      follow: "seat.transcript.follow",
      id: page.transcriptId,
      params: {
        seat,
        tail: 80,
        ...(txWantLineBreaks ? { line_breaks: true } : {}),
      },
      line,
    });
  }

  /** @param {"overview" | "transcript"} tab */
  function setDrawerTab(tab) {
    const seat = page.queueSeat;
    const o = seat !== null ? drawerObject(drawerLine(), seat) : undefined;
    const supportsTx = seatSupportsTranscript(o);
    const effectiveTab = !supportsTx && tab === "transcript" ? "overview" : tab;
    page.drawerTab = effectiveTab;
    const wide = window.matchMedia("(min-width: 720px)").matches;
    const txTabBtn = el("drawer-tab-transcript");
    syncDrawerTranscriptChrome(supportsTx, {
      showNotice: subject !== "gone" && o !== undefined,
    });
    el("drawer-tab-overview").classList.toggle("is-on", effectiveTab === "overview");
    el("drawer-tab-overview").setAttribute("aria-selected", String(effectiveTab === "overview"));
    txTabBtn.classList.toggle("is-on", supportsTx && effectiveTab === "transcript");
    txTabBtn.setAttribute("aria-selected", String(supportsTx && effectiveTab === "transcript"));
    el("drawer-overview-pane").hidden = !wide && effectiveTab !== "overview";
    el("drawer-transcript-pane").hidden = !supportsTx || (!wide && effectiveTab !== "transcript");
    syncSentListPlacement();
    if (supportsTx) {
      requestAnimationFrame(() =>
        updateSegmentedSlider("drawer-tab-slider", `#drawer-tab-${effectiveTab}`, ""),
      );
    }
    if (supportsTx && (wide || effectiveTab === "transcript")) {
      flushTranscriptRender({ forceScrollBottom: true });
    }
  }

  /**
   * Calls `seat.enter` with `{ line, seat }` only.
   * Never synthesizes attach CLI commands or runs shell commands from the page.
   * @param {string} seat
   * @param {string} line
   * @param {HTMLButtonElement | null} [btn]
   */
  async function enterSeatAction(seat, line, btn = null) {
    const targetLine = line || page.line || "";
    if (!targetLine || !seat) return;
    const r = await deps.ask("seat.enter", { line: targetLine, seat }, targetLine);
    if (!r.ok) {
      const detail =
        r.error.code === "no_attach"
          ? say("drawer.noAttachMethod", { seat })
          : r.error.message
            ? say("drawer.enterFailedDetail", {
                code: String(r.error.code),
                message: String(r.error.message),
              })
            : say("drawer.enterFailedCode", { code: String(r.error.code) });
      deps.showReceipt(detail, true);
      if (btn !== null) triggerShake(btn);
      return;
    }
    const parsed = parseSeatEnterResult(r.result);
    if (parsed === null) {
      deps.showReceipt(say("drawer.unrecognizedEnterResponse"), true);
      return;
    }
    if (parsed.opened) {
      if (btn !== null) {
        morphButtonInPlace(btn, [
          iconEl(document, "check", { size: 11 }),
          t("span", say("drawer.opened")),
        ]);
      }
      deps.showReceipt(say("drawer.openedInTerminal", { seat }));
      return;
    }
    const shell = parsed.command.shell;
    if (shell !== "") {
      postNativeOverlay({ type: "copy", text: shell });
      if (btn !== null) {
        deps.copyText(shell, btn);
      } else {
        try {
          await navigator.clipboard.writeText(shell);
        } catch {
          // Clipboard may be unavailable in non-secure/background contexts.
        }
      }
      deps.showReceipt(
        parsed.where === "remote" && parsed.command.device_name
          ? say("drawer.runOnRemote", { device: parsed.command.device_name, command: shell })
          : say("drawer.copiedAttachCmd", { command: shell }),
      );
      return;
    }
    deps.showReceipt(say("drawer.noCommandToCopy", { seat }), true);
  }

  /**
   * Calls `seat.start`, `seat.stop`, or `seat.clear` with `{ seat }` only.
   * @param {"seat.start" | "seat.stop" | "seat.clear"} op
   * @param {string} seat
   * @param {string} [line]
   * @param {HTMLButtonElement | null} [btn]
   */
  async function lifecycleSeatAction(op, seat, line = "", btn = null) {
    const targetLine = line || page.line;
    if (targetLine === null || targetLine === "") return;
    if (btn !== null) btn.disabled = true;
    try {
      const r = await deps.ask(op, { seat }, targetLine);
      if (!r.ok) {
        deps.showReceipt(
          r.error.message
            ? say("drawer.opFailedDetail", {
                op,
                code: String(r.error.code),
                message: String(r.error.message),
              })
            : say("drawer.opFailedCode", { op, code: String(r.error.code) }),
          true,
        );
        if (btn !== null) triggerShake(btn);
        return;
      }
      const label =
        op === "seat.start"
          ? say("drawer.started")
          : op === "seat.stop"
            ? say("drawer.stopped")
            : say("drawer.clearedFailure");
      deps.recordHistory({
        kind: "seat",
        line: targetLine,
        seat,
        summary: say("drawer.historySummary", { label, op }),
      });
      deps.showReceipt(say("drawer.lifecycleReceipt", { seat, label }));
      if (btn !== null) {
        morphButtonInPlace(btn, [iconEl(document, "check", { size: 11 }), t("span", label)], {
          morphClass: "is-morphed-gold",
        });
      }
      deps.draw();
    } finally {
      if (btn !== null) btn.disabled = false;
    }
  }

  /** @param {string} seat @param {{ line?: string, tab?: "overview" | "transcript" }} [opts] */
  function openSeatDrawer(seat, opts = {}) {
    closeLinkConfirm(false);
    closeRefPopover();
    lastFocusBeforeDrawer = deps.captureFocusTarget();
    deps.closeMenus();
    if (page.triageOpen) {
      page.triageOpen = false;
      el("triage-dock").removeAttribute("data-sig");
    }
    const targetLine = opts.line && opts.line !== "" ? opts.line : page.line;
    if (page.queueSeat === null || page.queueSeat !== seat || drawerLine() !== targetLine) {
      drawerOpenGen += 1;
      if (
        confirmingQueueDrop !== null &&
        queueDropInFlightBySeat.get(`${confirmingQueueDrop.line}/${confirmingQueueDrop.seat}`) !==
          confirmingQueueDrop.id
      ) {
        confirmingQueueDrop = null;
      }
    }
    if (page.queueSeat !== null && (page.queueSeat !== seat || drawerLine() !== targetLine)) {
      markActiveRetryClosed();
    }
    page.queueLine = targetLine;
    page.queueSeat = seat;
    page.drawerTab = opts.tab ?? "overview";
    subject = "unknown";
    backNote = "";
    backDraftNote = "";
    composeDeliverNow = false;
    composeStatus = null;
    composeStatusMsgId = null;
    sentPollDelayMs = SENT_POLL_MIN_MS;
    stopSentPoll();
    showOverlaySurface(el("seat-drawer"), el("drawer-backdrop"));
    renderSeatDrawer();
    deps.onSubject?.();
    void loadQueue();
    syncComposerRules(targetLine, seat);
    void checkRelayedStatuses(targetLine, seat, true);
    followSeatTranscript(seat, targetLine);
    setDrawerTab(page.drawerTab);
    deps.draw();
  }

  function closeDrawer() {
    drawerOpenGen += 1;
    if (
      confirmingQueueDrop !== null &&
      queueDropInFlightBySeat.get(`${confirmingQueueDrop.line}/${confirmingQueueDrop.seat}`) !==
        confirmingQueueDrop.id
    ) {
      confirmingQueueDrop = null;
    }
    markActiveRetryClosed();
    closeLinkConfirm(false);
    closeRefPopover();
    backNote = "";
    stopSentPoll();
    stopSeatTranscript();
    composeStatus = null;
    composeStatusMsgId = null;
    page.queueSeat = null;
    page.queueLine = null;
    deps.onSubject?.();
    hideOverlaySurface(el("seat-drawer"), el("drawer-backdrop"));
    const prev = lastFocusBeforeDrawer;
    lastFocusBeforeDrawer = null;
    deps.restoreFocusTarget(prev);
    deps.draw();
  }

  /** @type {{ line: string, seat: string, id: string } | null} */
  let confirmingQueueDrop = null;
  /** @type {Map<string, string>} in-flight `queue.drop` message ID keyed by `${line}/${seat}` */
  const queueDropInFlightBySeat = new Map();
  /** @type {Map<string, { kind: "dropped" | "kept" | "error", text: string }>} */
  const queueDropOutcomeBySeat = new Map();
  /** @type {{ line: string, seat: string, raw: Record<string, unknown>[] } | null} */
  let cachedQueueSnapshot = null;

  /** @param {string} line @param {string} seat @param {string} msgId */
  function clearFinishedQueueDropState(line, seat, msgId) {
    const seatKeyStr = `${line}/${seat}`;
    if (queueDropInFlightBySeat.get(seatKeyStr) === msgId) {
      queueDropInFlightBySeat.delete(seatKeyStr);
    }
    if (
      confirmingQueueDrop !== null &&
      confirmingQueueDrop.line === line &&
      confirmingQueueDrop.seat === seat &&
      confirmingQueueDrop.id === msgId
    ) {
      confirmingQueueDrop = null;
    }
  }

  /**
   * Renders `#drawer-queue` from `rawList` (`queue.list` entries) plus any open confirmation or
   * latest `queue.drop` outcome for `{line, seat}` (#966).
   * @param {string} line
   * @param {string} seat
   * @param {Record<string, unknown>[]} rawList
   * @param {{ focusDefaultNoId?: string | null, focusAskId?: string | null }} [focusOpts]
   */
  function renderQueueItems(line, seat, rawList, focusOpts = {}) {
    const list = el("drawer-queue");
    const cnt = el("drawer-queue-cnt");
    const rows = queueRows(/** @type {never} */ (rawList));
    cnt.textContent = String(rows.length);

    const o = drawerObject(line, seat);
    const isForeign = isForeignSeat(o, page.me, page.localDevice);
    const canDropOnSeat =
      !isForeign && (o === undefined || isSeatHere(o, page.localDevice ?? null));
    const seatKeyStr = `${line}/${seat}`;
    const inFlightIdForSeat = queueDropInFlightBySeat.get(seatKeyStr) ?? null;

    // If a background `queue.list` refresh removed or advanced the message currently being confirmed,
    // drop the stale confirmation prompt cleanly unless its `queue.drop` request is already in flight.
    if (
      confirmingQueueDrop !== null &&
      confirmingQueueDrop.line === line &&
      confirmingQueueDrop.seat === seat &&
      inFlightIdForSeat === null
    ) {
      const stillDroppable = rawList.some((entry) => {
        const msg =
          entry["message"] !== null && typeof entry["message"] === "object"
            ? /** @type {Record<string, unknown>} */ (entry["message"])
            : null;
        return msg?.["id"] === confirmingQueueDrop?.id && canDropQueueStage(entry["stage"]);
      });
      if (!stillDroppable) confirmingQueueDrop = null;
    }

    /** @type {HTMLElement[]} */
    const children = [];
    const outcome = queueDropOutcomeBySeat.get(seatKeyStr) ?? null;
    if (outcome !== null) {
      const banner = document.createElement("li");
      banner.className = `q-drop-outcome is-${outcome.kind}`;
      banner.setAttribute("role", "status");
      banner.setAttribute("data-q-drop-outcome", outcome.kind);
      const textSpan = t("span", outcome.text, { className: "q-drop-outcome-text" });
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "ic-btn sm q-drop-outcome-close";
      dismissBtn.title = say("drawer.dismiss");
      dismissBtn.setAttribute("aria-label", say("drawer.dismissNoticeAria"));
      dismissBtn.textContent = "×";
      dismissBtn.addEventListener("click", () => {
        queueDropOutcomeBySeat.delete(seatKeyStr);
        if (
          cachedQueueSnapshot !== null &&
          cachedQueueSnapshot.line === line &&
          cachedQueueSnapshot.seat === seat
        ) {
          renderQueueItems(line, seat, cachedQueueSnapshot.raw);
        }
      });
      banner.append(textSpan, dismissBtn);
      children.push(banner);
    }

    if (rows.length === 0) {
      children.push(t("li", say("drawer.queueEmpty"), { className: "hint" }));
      list.replaceChildren(...children);
      return;
    }

    const lineMsgs = messagesForLine(line);
    const nowMs = Date.now();
    /** @type {HTMLButtonElement | null} */
    let focusTarget = null;

    for (let idx = 0; idx < rows.length; idx += 1) {
      const row = rows[idx];
      if (row === undefined) continue;
      const entry = rawList[idx] ?? {};
      const msg =
        entry["message"] !== null && typeof entry["message"] === "object"
          ? /** @type {Record<string, unknown>} */ (entry["message"])
          : {};
      const msgId = row.messageId;
      const fallbackMsg = msgId !== null ? lineMsgs?.get(msgId) : undefined;
      const fromObj = msg["from"] ?? fallbackMsg?.["from"];
      const tsStr =
        typeof msg["ts"] === "string"
          ? msg["ts"]
          : typeof fallbackMsg?.["ts"] === "string"
            ? fallbackMsg["ts"]
            : "";
      const rawBody =
        typeof msg["body"] === "string"
          ? msg["body"]
          : typeof fallbackMsg?.["body"] === "string"
            ? fallbackMsg["body"]
            : undefined;
      const hasMeta = fromObj !== undefined || tsStr !== "" || rawBody !== undefined;
      const senderLabel = formatQueueSender(fromObj, page.me ?? "");
      const queueFromSender =
        senderLabel === say("cap.queueSenderYou") ||
        senderLabel === say("cap.queueSenderSystem") ||
        senderLabel === say("cap.queueSenderUnknown")
          ? ours(senderLabel)
          : senderLabel;
      const ageLabel = formatQueueAge(tsStr, nowMs);
      const clockLabel = tsStr !== "" ? formatTranscriptTime(tsStr) : "";
      const whenLabel =
        ageLabel !== "" && clockLabel !== ""
          ? `${ageLabel} (${clockLabel})`
          : ageLabel || clockLabel;
      const beginLabel = formatQueueBeginning(rawBody);

      const isDroppable =
        canDropOnSeat && canDropQueueStage(entry["stage"]) && isCanonicalMessageUlid(msgId);
      const isConfirming =
        isDroppable &&
        msgId !== null &&
        ((confirmingQueueDrop !== null &&
          confirmingQueueDrop.line === line &&
          confirmingQueueDrop.seat === seat &&
          confirmingQueueDrop.id === msgId) ||
          inFlightIdForSeat === msgId);

      const stageStr = String(entry["stage"] ?? "");
      const isClosedStage = stageStr === "closed";
      const closedUntilStr =
        isClosedStage && typeof entry["until"] === "string" && entry["until"] !== ""
          ? formatHoursUntil(entry["until"], nowMs)
          : "";

      const li = document.createElement("li");
      li.className = `q-row${isConfirming ? " is-confirming" : ""}${isClosedStage ? " is-closed-stage" : ""}`;
      if (msgId !== null) li.setAttribute("data-q-msg-id", msgId);
      li.setAttribute("data-q-stage", stageStr);

      const top = document.createElement("div");
      top.className = "q-row-top";

      const main = document.createElement("div");
      main.className = "q-main";
      if (isClosedStage) {
        const headRow = document.createElement("div");
        headRow.className = "q-stage-row";
        headRow.append(
          t("span", say("drawer.queueWaitingClosed"), { className: "q-stage-pill is-closed" }),
        );
        if (closedUntilStr !== "") {
          headRow.append(
            t("span", say("drawer.queueUntil", { until: closedUntilStr }), {
              className: "q-stage-until mono",
            }),
          );
        }
        const idBit =
          msg["subject"] === undefined
            ? String(msg["id"] ?? "")
            : say("drawer.queueIdOnSubject", {
                id: String(msg["id"] ?? ""),
                subject: String(msg["subject"]),
              });
        if (idBit.trim() !== "") {
          headRow.append(t("span", idBit, { className: "mono q-stage-id" }));
        }
        main.append(headRow);
      } else {
        main.append(t("span", row.text, { className: "mono" }));
      }
      if (hasMeta) {
        const previewBits = [
          ...(fromObj !== undefined ? [say("drawer.queueFrom", { sender: queueFromSender })] : []),
          ...(whenLabel !== "" ? [whenLabel] : []),
          ...(beginLabel !== null ? [beginLabel] : []),
        ];
        if (previewBits.length > 0) {
          main.append(t("span", previewBits.join(" · "), { className: "q-preview" }));
        }
      }
      top.append(main);

      if (isDroppable && !isConfirming && msgId !== null) {
        const actions = document.createElement("div");
        actions.className = "q-actions";
        const askBtn = document.createElement("button");
        askBtn.type = "button";
        askBtn.className = "btn-subtle sm q-drop-btn";
        askBtn.setAttribute("data-q-drop-ask", msgId);
        askBtn.textContent = say("drawer.queueTakeOut");
        askBtn.disabled = inFlightIdForSeat !== null;
        askBtn.addEventListener("click", () => {
          if (queueDropInFlightBySeat.has(seatKeyStr)) return;
          confirmingQueueDrop = { line, seat, id: msgId };
          renderQueueItems(line, seat, rawList, { focusDefaultNoId: msgId });
        });
        actions.append(askBtn);
        top.append(actions);
        if (focusOpts.focusAskId === msgId) focusTarget = askBtn;
      }

      li.append(top);

      if (isConfirming && msgId !== null) {
        const inFlight = inFlightIdForSeat === msgId;
        const confirmBox = document.createElement("div");
        confirmBox.className = "q-drop-confirm";
        confirmBox.setAttribute("role", "group");
        confirmBox.setAttribute("data-q-drop-confirm", msgId);
        confirmBox.setAttribute("aria-label", say("drawer.queueDropConfirmAria"));

        const summary = document.createElement("div");
        summary.className = "q-drop-summary";
        const whoWhen =
          whenLabel !== ""
            ? say("drawer.queueDropFromWhen", { sender: queueFromSender, when: whenLabel })
            : say("drawer.queueDropFrom", { sender: queueFromSender });
        summary.append(
          t("div", whoWhen, { className: "q-drop-meta" }),
          t(
            "div",
            beginLabel !== null
              ? say("drawer.queueDropBegins", { text: beginLabel })
              : say("drawer.queueDropBeginsHidden"),
            { className: "q-drop-snippet" },
          ),
        );

        const question = t("p", say("drawer.queueDropQuestion", { seat: visible(seat) }), {
          className: "q-drop-question",
        });

        const btnRow = document.createElement("div");
        btnRow.className = "q-drop-btns";

        // "No" is placed first and focused initially so confirming accidentally keeps the message.
        const noBtn = document.createElement("button");
        noBtn.type = "button";
        noBtn.className = "btn-subtle sm q-drop-no is-default-choice";
        noBtn.setAttribute("data-q-drop-no", msgId);
        noBtn.textContent = say("drawer.queueDropNo");
        noBtn.disabled = inFlight;
        noBtn.addEventListener("click", () => {
          if (queueDropInFlightBySeat.has(seatKeyStr)) return;
          confirmingQueueDrop = null;
          renderQueueItems(line, seat, rawList, { focusAskId: msgId });
        });

        const yesBtn = document.createElement("button");
        yesBtn.type = "button";
        yesBtn.className = "btn-subtle sm q-drop-yes";
        yesBtn.setAttribute("data-q-drop-yes", msgId);
        yesBtn.textContent = inFlight ? say("drawer.queueDropWorking") : say("drawer.queueDropYes");
        yesBtn.disabled = inFlight;
        yesBtn.addEventListener("click", () => {
          void submitQueueDrop(line, seat, msgId, rawList);
        });

        confirmBox.addEventListener("keydown", (e) => {
          if (e.key === "Escape" && !queueDropInFlightBySeat.has(seatKeyStr)) {
            e.preventDefault();
            e.stopPropagation();
            confirmingQueueDrop = null;
            renderQueueItems(line, seat, rawList, { focusAskId: msgId });
          }
        });

        btnRow.append(noBtn, yesBtn);
        confirmBox.append(summary, question, btnRow);
        li.append(confirmBox);
        if (focusOpts.focusDefaultNoId === msgId) focusTarget = noBtn;
      }

      children.push(li);
    }

    list.replaceChildren(...children);
    if (focusTarget !== null) {
      focusTarget.focus();
    }
  }

  /**
   * Sends `queue.drop` for a single confirmed waiting `msgId`, records the real `{ dropped, kept }`
   * outcome for `{line, seat}`, and immediately reloads `queue.list` (#966).
   * @param {string} line
   * @param {string} seat
   * @param {string} msgId
   * @param {Record<string, unknown>[]} currentRaw
   */
  async function submitQueueDrop(line, seat, msgId, currentRaw) {
    const seatKeyStr = `${line}/${seat}`;
    if (queueDropInFlightBySeat.has(seatKeyStr)) return;
    queueDropInFlightBySeat.set(seatKeyStr, msgId);
    renderQueueItems(line, seat, currentRaw);
    try {
      const r = await deps.ask("queue.drop", { seat, message_ids: [msgId] }, line);
      clearFinishedQueueDropState(line, seat, msgId);
      if (!r.ok) {
        const code = String(r.error?.code ?? "");
        const text =
          code === "not_listed" || code === "unknown_op"
            ? say("cap.queueDropUnsupported")
            : visible(
                r.error?.message
                  ? `${code || "error"}: ${r.error.message}`
                  : code || say("drawer.queueDropFailed"),
              );
        queueDropOutcomeBySeat.set(seatKeyStr, { kind: "error", text });
      } else {
        const outcome = describeQueueDropReply(r.result, { seat });
        queueDropOutcomeBySeat.set(seatKeyStr, {
          kind: outcome.kind,
          text: outcome.text,
        });
        if (outcome.droppedIds.length > 0 && page.rejectedMessages instanceof Map) {
          const tsNow = new Date().toISOString();
          for (const dId of outcome.droppedIds) {
            page.rejectedMessages.set(dId, {
              messageId: dId,
              line,
              seat,
              type: "expired",
              reason: "dropped",
              ts: tsNow,
            });
          }
          syncComposer();
          deps.draw();
        }
      }
      if (page.queueSeat === seat && drawerLine() === line) {
        await loadQueue();
      }
    } catch {
      clearFinishedQueueDropState(line, seat, msgId);
      queueDropOutcomeBySeat.set(seatKeyStr, {
        kind: "error",
        text: say("drawer.queueDropFailed"),
      });
      if (page.queueSeat === seat && drawerLine() === line) {
        renderQueueItems(line, seat, currentRaw);
      }
    }
  }

  async function loadQueue() {
    const seat = page.queueSeat;
    const line = drawerLine();
    const list = el("drawer-queue");
    const cnt = el("drawer-queue-cnt");
    if (seat === null || line === null || line === "") {
      cachedQueueSnapshot = null;
      list.replaceChildren();
      cnt.textContent = "0";
      return;
    }
    const key = `${line}/${seat}`;
    const ticket = page.queueTickets.begin(key);
    const r = await deps.ask("queue.list", { seat }, line);
    if (!page.queueTickets.current(ticket, `${drawerLine() ?? ""}/${page.queueSeat ?? ""}`)) return;
    if (!r.ok) {
      cachedQueueSnapshot = null;
      list.replaceChildren(
        t("li", `${r.error.code}${r.error.message ? `: ${r.error.message}` : ""}`, {
          className: "error",
        }),
      );
      return;
    }
    const rawList = Array.isArray(r.result)
      ? /** @type {Record<string, unknown>[]} */ (
          r.result.filter((/** @type {unknown} */ x) => x !== null && typeof x === "object")
        )
      : [];
    cachedQueueSnapshot = { line, seat, raw: rawList };
    const activeEl = /** @type {{ getAttribute?: (name: string) => string | null } | null} */ (
      document.activeElement
    );
    const activeNoId =
      typeof activeEl?.getAttribute === "function" ? activeEl.getAttribute("data-q-drop-no") : null;
    renderQueueItems(line, seat, rawList, { focusDefaultNoId: activeNoId });
  }

  /** @param {{ messageCount: number, toolCount: number, active: boolean }} seg */
  function formatFoldLabel(seg) {
    /** @type {string[]} */
    const parts = [];
    if (seg.messageCount > 0) {
      parts.push(say("drawer.foldMessages", { count: seg.messageCount }));
    }
    if (seg.toolCount > 0) {
      parts.push(say("drawer.foldToolCalls", { count: seg.toolCount }));
    }
    const detail = parts.join(" · ");
    if (seg.active) {
      return detail ? say("drawer.foldWorkingDetail", { detail }) : say("drawer.foldWorking");
    }
    return detail || say("drawer.foldSteps");
  }

  /** @param {{ forceScrollBottom?: boolean, replaySynced?: boolean }} [renderOpts] */
  function renderSeatTranscript(renderOpts = {}) {
    const seat = page.queueSeat;
    const list = el("drawer-tx-list");
    const notice = el("drawer-tx-notice");
    const badge = el("drawer-tx-badge");
    const scopeEl = el("drawer-tx-scope");
    const railEl = document.getElementById("drawer-tx-rail");
    if (seat === null) return;

    const clearJumpRail = () => {
      syncMessageJumpRail(document, list, railEl, []);
    };

    const lang = getLanguage();
    const line = drawerLine();
    const o = drawerObject(line, seat);
    const seatDisplayTitle = seatTitle(o, seat, page.localDevice);
    const isRemote =
      typeof o?.["device_name"] === "string" &&
      o["device_name"] !== "" &&
      o["device_name"] !== page.localDevice;
    const isForeign = isForeignSeat(o, page.me, page.localDevice);
    const sig = /** @type {Record<string, unknown> | undefined} */ (o?.["signals"]);
    const usingLiveEntries = page.transcriptEntries.length > 0;
    const rawEntries = usingLiveEntries
      ? page.transcriptEntries
      : normalizeTranscript(sig?.["transcript"]);

    badge.hidden = rawEntries.length === 0;
    badge.textContent = String(rawEntries.length);

    const caps = hostCapabilities(o, adaptersList());
    scopeEl.textContent =
      caps.host !== ""
        ? rawEntries.length > 0
          ? say("drawer.txScopeHostCount", { host: caps.host, count: rawEntries.length })
          : say("drawer.txScopeHost", { host: caps.host })
        : rawEntries.length > 0
          ? say("drawer.txScopePlainCount", { count: rawEntries.length })
          : say("drawer.txScopePlain");

    if (!caps.supportsTranscript && rawEntries.length === 0) {
      const nextSig = `no-tx|${lang}|${line ?? ""}|${seat}|${caps.host}`;
      if (nextSig === lastTxSig) return;
      lastTxSig = nextSig;
      lastTxSeat = seat;
      renderedFoldSteps.clear();
      collapsedLiveEntries.clear();
      lastRenderWasLive = false;
      transcriptReplaySynced = false;
      txRenderGen += 1;
      notice.hidden = false;
      notice.className = "tx-notice";
      notice.replaceChildren(
        iconEl(document, "server", { size: 12 }),
        t("span", say("drawer.txNoAdapterTranscript")),
      );
      list.replaceChildren();
      clearJumpRail();
      return;
    }

    if (isForeign) {
      const nextSig = `foreign|${lang}|${line ?? ""}|${seat}`;
      if (nextSig === lastTxSig) return;
      lastTxSig = nextSig;
      lastTxSeat = seat;
      renderedFoldSteps.clear();
      collapsedLiveEntries.clear();
      lastRenderWasLive = false;
      transcriptReplaySynced = false;
      txRenderGen += 1;
      notice.hidden = false;
      notice.className = "tx-notice is-warn";
      notice.replaceChildren(
        iconEl(document, "lock", { size: 12 }),
        t("span", say("drawer.txCrossUserBoundary")),
      );
      list.replaceChildren();
      clearJumpRail();
      return;
    }

    if (page.transcriptError !== null || (isRemote && rawEntries.length === 0)) {
      const txErr = /** @type {{ code?: string, message?: string, reason?: unknown } | null} */ (
        page.transcriptError
      );
      const errCode = txErr?.code ?? "not_local";
      const errMsg = txErr?.message ?? "";
      const errReason = typeof txErr?.reason === "string" ? txErr.reason : "";
      const rawDev = typeof o?.["device_name"] === "string" ? o["device_name"] : null;
      const dev = rawDev ?? ours(say("drawer.remoteDeviceFallback"));
      const nextSig = `err|${lang}|${line ?? ""}|${seat}|${errCode}|${errReason}|${errMsg}|${rawDev ?? ""}|${caps.canAttach ? 1 : 0}`;
      if (nextSig === lastTxSig) return;
      lastTxSig = nextSig;
      lastTxSeat = seat;
      renderedFoldSteps.clear();
      collapsedLiveEntries.clear();
      lastRenderWasLive = false;
      transcriptReplaySynced = false;
      txRenderGen += 1;
      notice.hidden = false;
      notice.className = "tx-notice";
      const msg =
        errCode === "not_local"
          ? caps.canAttach
            ? say("drawer.txNotLocalAttach", { device: dev })
            : say("drawer.txNotLocalOnly", { device: dev })
          : errCode === "no_instance"
            ? say("drawer.txNoInstance")
            : errCode === "not_available"
              ? errReason === "not_declared"
                ? say("drawer.txNoAdapterTranscript")
                : errReason === "not_served"
                  ? say("drawer.txNotServed")
                  : errReason === "offline"
                    ? say("drawer.txAdapterOffline")
                    : errReason === "no_session"
                      ? say("drawer.txNoSessionId")
                      : say("drawer.txCannotReadHere")
              : errMsg
                ? say("drawer.txReadErrorDetail", { code: errCode, message: errMsg })
                : say("drawer.txReadErrorCode", { code: errCode });
      const children = [iconEl(document, "server", { size: 12 }), t("span", msg)];
      if (caps.canAttach && errCode !== "not_available") {
        const enterBtn = document.createElement("button");
        enterBtn.type = "button";
        enterBtn.className = "btn-subtle sm";
        enterBtn.append(
          iconEl(document, "terminal", { size: 11 }),
          t("span", say("drawer.txGetAttachCmd")),
        );
        enterBtn.addEventListener("click", () => {
          void enterSeatAction(seat, line ?? "", enterBtn);
        });
        children.push(enterBtn);
      }
      notice.replaceChildren(...children);
      list.replaceChildren();
      clearJumpRail();
      return;
    }

    const filter = page.transcriptFilter;
    const isWorking = stateClass(o?.["state"]) === "working";
    const waitingFor = typeof o?.["waiting_for"] === "string" ? o["waiting_for"].trim() : "";
    const firstEntry = rawEntries[0] ?? null;
    const lastEntry = rawEntries[rawEntries.length - 1] ?? null;
    const nextSig = `${lang}|${line ?? ""}|${seat}|${filter}|${isWorking ? 1 : 0}|${txLineBreaksActive ? 1 : 0}|${waitingFor}|${rawEntries.length}|${lastEntry?.at ?? ""}|${lastEntry?.kind ?? ""}|${lastEntry?.tool ?? ""}|${lastEntry?.text.length ?? 0}|${lastEntry?.truncated ? 1 : 0}`;
    const sameEndpoints = firstEntry === lastFirstEntry && lastEntry === lastTailEntry;
    if (renderOpts.replaySynced === true) {
      transcriptReplaySynced = true;
    } else if (!usingLiveEntries && lastRenderWasLive) {
      transcriptReplaySynced = false;
    }
    if (!renderOpts.forceScrollBottom && nextSig === lastTxSig && sameEndpoints) {
      if (
        usingLiveEntries &&
        transcriptReplaySynced &&
        filter === "chat" &&
        expandedFallbackKeys.size > 0
      ) {
        for (const [detEl, foldEntries] of renderedFoldSteps) {
          if (detEl.open) {
            for (const e of foldEntries) {
              expandedStepEntries.add(e);
              collapsedLiveEntries.delete(e);
            }
          } else {
            for (const e of foldEntries) {
              expandedStepEntries.delete(e);
            }
          }
        }
        expandedFallbackKeys.clear();
        collapsedLiveEntries.clear();
      }
      return;
    }

    const scrollH = typeof list.scrollHeight === "number" ? list.scrollHeight : 0;
    const clientH = typeof list.clientHeight === "number" ? list.clientHeight : 0;
    const prevScrollTop = typeof list.scrollTop === "number" ? list.scrollTop : 0;
    const wasNearBottom =
      Boolean(renderOpts.forceScrollBottom) ||
      lastTxSeat !== seat ||
      scrollH - prevScrollTop - clientH < 56;
    lastTxSig = nextSig;
    lastTxSeat = seat;
    lastFirstEntry = firstEntry;
    lastTailEntry = lastEntry;

    /** @param {import("./graph.js").TranscriptItem} entry */
    const fallbackKeyOf = (entry) => `${entry.at}|${entry.kind}|${entry.tool ?? ""}|${entry.text}`;

    // Snapshot live <details> open states before rebuilding DOM (guards against Chromium's async toggle task).
    // Use `lastRenderWasLive` (the source that produced `renderedFoldSteps`), not only the upcoming
    // `usingLiveEntries`, so a pre-toggle click on a fallback fold is captured into `expandedFallbackKeys`
    // before a fallback->live redraw (or a live->fallback redraw) replaces the entry object references (#622).
    const snapshotUsesFallbackKeys = !lastRenderWasLive || !usingLiveEntries;
    for (const [detEl, foldEntries] of renderedFoldSteps) {
      if (detEl.open) {
        for (const e of foldEntries) {
          expandedStepEntries.add(e);
          collapsedLiveEntries.delete(e);
          if (snapshotUsesFallbackKeys) expandedFallbackKeys.add(fallbackKeyOf(e));
        }
      } else {
        for (const e of foldEntries) {
          expandedStepEntries.delete(e);
          expandedFallbackKeys.delete(fallbackKeyOf(e));
          if (lastRenderWasLive && !transcriptReplaySynced) collapsedLiveEntries.add(e);
        }
      }
    }
    if (usingLiveEntries && (expandedStepEntries.size > 0 || collapsedLiveEntries.size > 0)) {
      const liveSet = new Set(rawEntries);
      for (const e of expandedStepEntries) {
        if (!liveSet.has(e)) expandedStepEntries.delete(e);
      }
      for (const e of collapsedLiveEntries) {
        if (!liveSet.has(e)) collapsedLiveEntries.delete(e);
      }
    }
    renderedFoldSteps = new Map();
    lastRenderWasLive = usingLiveEntries;
    const renderGen = ++txRenderGen;

    const turns = groupTranscriptTurns(rawEntries, { isWorking });
    const gone = isGone(line, seat);
    const canEnterSession = caps.canAttach && o?.["instance"] !== null && !isForeign && !gone;
    const kindLabel = {
      batolin: say("drawer.kindBatolin"),
      user: say("drawer.kindUser"),
      assistant: say("drawer.kindAgent"),
      tool_call: say("drawer.kindTool"),
      tool_result: say("drawer.kindOutput"),
      progress: say("drawer.kindAgent"),
      unknown: say("drawer.kindSkipped"),
    };

    /**
     * Checks whether clicking an ask_question option is allowed to populate the composer without
     * overwriting a draft typed or edited by the person.
     */
    const canFillComposerFromAsk = () => {
      const key = seatKey(line, seat);
      const cur = draftsBySeat.get(key) ?? "";
      const prevFill = lastAskFilledBySeat.get(key);
      return cur.trim() === "" || (prevFill !== undefined && cur === prevFill);
    };

    /**
     * Populates `#drawer-compose-input` from picked `ask_question` option(s) without auto-sending
     * and without overwriting any existing user draft.
     * @param {import("./graph.js").AskQuestionItem[]} questions
     * @param {Map<number, Set<string>>} selMap
     * @returns {boolean}
     */
    const fillComposerFromAsk = (questions, selMap) => {
      if (isForeign) return false;
      if (!canFillComposerFromAsk()) {
        deps.showReceipt(say("drawer.keptCurrentDraft"));
        return false;
      }
      /** @type {string[]} */
      const lines = [];
      questions.forEach((_q, qi) => {
        const picked = [...(selMap.get(qi) ?? [])];
        if (picked.length === 0) return;
        const val = picked.join(", ");
        lines.push(questions.length > 1 ? `${qi + 1}. ${val}` : val);
      });
      const text = lines.join("\n");
      const key = seatKey(line, seat);
      if (text === "") lastAskFilledBySeat.delete(key);
      else lastAskFilledBySeat.set(key, text);
      setComposeDraft(text);
      const inp = /** @type {HTMLTextAreaElement | null} */ (
        document.getElementById("drawer-compose-input")
      );
      if (inp !== null) {
        inp.focus?.();
        if (typeof inp.setSelectionRange === "function") {
          inp.setSelectionRange(text.length, text.length);
        }
      }
      return true;
    };

    /** @param {import("./graph.js").TranscriptAskSegment} seg */
    const buildAskQuestionCard = (seg) => {
      const parsed = parseAskQuestionPayload(seg.entry.text);
      const timeText = seg.entry.at !== "" ? formatTranscriptTime(seg.entry.at) : "";
      const rawSnippet = seg.entry.text.replace(/\s+/g, " ").trim();
      const fallbackSummary =
        rawSnippet.length > 72
          ? `${rawSnippet.slice(0, 71)}…`
          : rawSnippet || say("drawer.askFallbackTitle");

      if (seg.status !== "pending") {
        const isAnswered = seg.status === "answered";
        const det = document.createElement("details");
        det.className = `tx-ask-card ${isAnswered ? "is-answered" : "is-unanswered"}${parsed === null ? " is-fallback" : ""}`;
        det.setAttribute("data-ask-id", seg.id);
        const sum = document.createElement("summary");
        sum.className = "tx-ask-answered-sum";
        sum.append(
          t("span", isAnswered ? say("drawer.answered") : say("drawer.askNoAnswerSeen"), {
            className: `tx-ask-badge ${isAnswered ? "is-answered" : "is-unanswered"}`,
          }),
          t("span", parsed?.[0]?.question ?? fallbackSummary, { className: "tx-ask-answered-q" }),
        );
        if (timeText !== "") sum.append(t("span", timeText, { className: "tx-at" }));
        det.append(sum);

        const body = document.createElement("div");
        body.className = "tx-ask-answered-body";
        if (parsed !== null) {
          parsed.forEach((q, qi) => {
            const qBox = document.createElement("div");
            qBox.className = "tx-ask-q";
            qBox.append(
              t("p", parsed.length > 1 ? `${qi + 1}. ${q.question}` : q.question, {
                className: "tx-ask-q-text",
              }),
            );
            if (q.options.length > 0) {
              const ul = document.createElement("ul");
              ul.className = "tx-ask-opts is-readonly";
              q.options.forEach((opt, oi) => {
                const li = document.createElement("li");
                li.className = "tx-ask-opt-ro";
                li.append(
                  t("span", `${oi + 1}.`, { className: "tx-ask-opt-num mono" }),
                  t("span", opt.label, { className: "tx-ask-opt-lbl" }),
                );
                ul.append(li);
              });
              qBox.append(ul);
            }
            body.append(qBox);
          });
        } else {
          body.append(renderPlainText(document, seg.entry.text, { className: "tx-body" }));
        }
        if (isAnswered && seg.answerText !== null && seg.answerText !== "") {
          const ansRow = document.createElement("div");
          ansRow.className = "tx-ask-answer-row";
          ansRow.append(
            t("span", say("drawer.askAnswerBadge"), { className: "tx-ask-badge is-answered" }),
            t("span", seg.answerText, { className: "tx-ask-answer-txt" }),
          );
          body.append(ansRow);
        }
        det.append(body);
        return det;
      }

      const card = document.createElement("div");
      card.className = `tx-ask-card is-pending${parsed === null ? " is-fallback" : ""}`;
      card.setAttribute("data-ask-id", seg.id);
      const top = document.createElement("div");
      top.className = "tx-ask-top";
      top.append(t("span", say("drawer.askWaitingInSession"), { className: "tx-ask-badge" }));
      if (timeText !== "") top.append(t("span", timeText, { className: "tx-at" }));
      card.append(top);

      if (parsed === null) {
        card.append(renderPlainText(document, seg.entry.text, { className: "tx-body" }));
      } else {
        const selKey = `${line ?? ""}|${seat}|${seg.id}`;
        let selMap = askSelectionsBySeg.get(selKey);
        if (selMap === undefined) {
          selMap = new Map();
          askSelectionsBySeg.set(selKey, selMap);
        }

        parsed.forEach((q, qi) => {
          const qBox = document.createElement("div");
          qBox.className = "tx-ask-q";
          const qHead = document.createElement("div");
          qHead.className = "tx-ask-q-head";
          if (parsed.length > 1) {
            qHead.append(t("span", `${qi + 1}/${parsed.length}`, { className: "tx-ask-idx mono" }));
          }
          if (q.header !== "") {
            qHead.append(t("span", q.header, { className: "tx-ask-hdr mono" }));
          }
          if (q.multiSelect) {
            qHead.append(
              t("span", say("drawer.askMultiSelect"), { className: "tx-ask-multi mono" }),
            );
          }
          if (qHead.childNodes.length > 0) qBox.append(qHead);
          qBox.append(t("p", q.question, { className: "tx-ask-q-text" }));

          if (q.options.length > 0) {
            const optsWrap = document.createElement("div");
            optsWrap.className = "tx-ask-opts";
            /** @type {HTMLButtonElement[]} */
            const optBtns = [];
            const pickedSet = selMap.get(qi) ?? new Set();

            const syncBtnStates = () => {
              const curSet = selMap.get(qi);
              optBtns.forEach((b) => {
                const lbl = b.dataset["askOption"] ?? "";
                const on = curSet?.has(lbl) === true;
                b.classList?.toggle("is-picked", on);
                b.setAttribute("aria-pressed", String(on));
              });
            };

            q.options.forEach((opt, oi) => {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = `tx-ask-opt${pickedSet.has(opt.label) ? " is-picked" : ""}`;
              btn.dataset["askOption"] = opt.label;
              btn.setAttribute("data-ask-q", String(qi));
              btn.setAttribute("data-ask-opt", String(oi));
              btn.setAttribute("aria-pressed", String(pickedSet.has(opt.label)));
              btn.disabled = isForeign;

              btn.append(t("span", String(oi + 1), { className: "tx-ask-opt-num mono" }));
              const main = document.createElement("span");
              main.className = "tx-ask-opt-main";
              const line1 = document.createElement("span");
              line1.className = "tx-ask-opt-top";
              line1.append(t("span", opt.label, { className: "tx-ask-opt-lbl" }));
              if (opt.recommended) {
                line1.append(
                  t("span", say("drawer.askRecommended"), { className: "tx-ask-rec mono" }),
                );
              }
              main.append(line1);
              if (opt.description !== "") {
                main.append(t("span", opt.description, { className: "tx-ask-opt-desc" }));
              }
              btn.append(main);
              btn.addEventListener("click", () => {
                if (isForeign) return;
                if (!canFillComposerFromAsk()) {
                  deps.showReceipt(say("drawer.keptCurrentDraft"));
                  return;
                }
                let cur = selMap.get(qi);
                if (cur === undefined) {
                  cur = new Set();
                  selMap.set(qi, cur);
                }
                if (q.multiSelect) {
                  if (cur.has(opt.label)) cur.delete(opt.label);
                  else cur.add(opt.label);
                } else if (cur.has(opt.label)) {
                  cur.clear();
                } else {
                  cur.clear();
                  cur.add(opt.label);
                }
                syncBtnStates();
                fillComposerFromAsk(parsed, selMap);
              });
              optBtns.push(btn);
              optsWrap.append(btn);
            });
            qBox.append(optsWrap);
          }
          card.append(qBox);
        });
      }

      if (!isForeign) {
        const footRow = document.createElement("div");
        footRow.className = "tx-ask-foot-row";
        footRow.append(t("p", say("cap.permissionWaitNote"), { className: "tx-ask-foot" }));
        if (canEnterSession) {
          const enterBtn = document.createElement("button");
          enterBtn.type = "button";
          enterBtn.className = "btn-gold sm tx-ask-enter-btn";
          enterBtn.append(
            iconEl(document, "terminal", { size: 11 }),
            t("span", say("drawer.askEnterSession")),
          );
          enterBtn.addEventListener("click", () => {
            void enterSeatAction(seat, line ?? "", enterBtn);
          });
          footRow.append(enterBtn);
        }
        card.append(footRow);
      }
      return card;
    };

    /**
     * @param {import("./graph.js").TranscriptItem} entry
     * @param {string} [overrideKind]
     * @param {string} [extraCls]
     * @param {{ isLatestTurn?: boolean }} [entryOpts]
     */
    const buildEntryNode = (entry, overrideKind, extraCls = "", entryOpts = {}) => {
      const k = overrideKind ?? entry.kind;
      const isUser = k === "user";
      const isBatolin = k === "batolin";
      const isAgent = k === "assistant";
      const row = document.createElement("div");
      row.className = `tx-row tx-${k}${
        isUser ? " is-user" : isBatolin ? " is-batolin" : isAgent ? " is-agent" : " is-step"
      }${extraCls ? ` ${extraCls}` : ""}`;
      if (k === "unknown") {
        const head = document.createElement("div");
        head.className = "tx-head";
        head.append(t("span", kindLabel.unknown, { className: "tx-role" }));
        if (entry.tool !== null) {
          head.append(t("span", entry.tool, { className: "tx-tool" }));
        }
        if (entry.at !== "") {
          head.append(t("span", formatTranscriptTime(entry.at), { className: "tx-at" }));
        }
        row.append(
          head,
          t(
            "span",
            entry.text ||
              (entry.tool
                ? say("drawer.skippedHostFrameTool", { tool: entry.tool })
                : say("drawer.skippedHostFrame")),
            {
              className: "tx-step-text",
            },
          ),
        );
        return row;
      }
      const head = document.createElement("div");
      head.className = "tx-head";
      head.append(
        t("span", kindLabel[/** @type {keyof typeof kindLabel} */ (k)] ?? k, {
          className: "tx-role",
        }),
      );
      if (entry.tool !== null) {
        head.append(t("span", entry.tool, { className: "tx-tool" }));
      }
      if (entry.at !== "") {
        head.append(t("span", formatTranscriptTime(entry.at), { className: "tx-at" }));
      }
      const localTranscriptSeat = isSeatHere(o, page.localDevice ?? null);
      if (
        !isForeign &&
        localTranscriptSeat &&
        entry.text.trim() !== "" &&
        isAgent &&
        !extraCls.includes("is-nested")
      ) {
        const qBtn = document.createElement("button");
        qBtn.type = "button";
        qBtn.className = "tx-copy-btn tx-quote-btn";
        const quoteLabel = say("drawer.quoteInMessage");
        qBtn.title = quoteLabel;
        qBtn.setAttribute("aria-label", quoteLabel);
        qBtn.append(iconEl(document, "reply", { size: 11 }));
        qBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          quoteIntoComposer(seat, entry.text);
        });
        head.append(qBtn);
      }
      if (
        isAgent &&
        (extraCls.includes("is-final") || extraCls.includes("is-promoted")) &&
        !hasUnseenChar(entry.text, { multiline: true })
      ) {
        const cpBtn = document.createElement("button");
        cpBtn.type = "button";
        cpBtn.className = "tx-copy-btn";
        const copyLabel = say("drawer.copyReply");
        cpBtn.title = copyLabel;
        cpBtn.setAttribute("aria-label", copyLabel);
        cpBtn.append(iconEl(document, "copy", { size: 11 }));
        cpBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          deps.copyText(visible(entry.text, { multiline: true }), cpBtn);
        });
        head.append(cpBtn);
      }
      const isTruncated = entry.truncated === true;
      if (entry.kind === "assistant" && !extraCls.includes("is-nested") && txLineBreaksActive) {
        const isLatestTurn = entryOpts.isLatestTurn === true;
        const replyKey = `${line ?? ""}|${seat}|${entry.at}|${entry.text.length}|${entry.text.slice(0, 48)}`;
        row.append(
          head,
          renderMarkdown(document, entry.text, {
            className: "tx-body",
            collapsible: true,
            expanded: expandedReplyKeys.has(replyKey),
            compactClamp: !isLatestTurn,
            truncated: isTruncated,
            collapseLines: isLatestTurn ? 24 : 10,
            collapseChars: isLatestTurn ? 1800 : 520,
            onToggleExpand: (nextExpanded) => {
              if (nextExpanded) expandedReplyKeys.add(replyKey);
              else expandedReplyKeys.delete(replyKey);
              if (typeof list.dispatchEvent === "function" && typeof Event === "function") {
                list.dispatchEvent(new Event("scroll"));
              }
            },
            onCopy: (txt, btn) => deps.copyText(txt, btn),
            ...(!isForeign
              ? {
                  resolveExternalLink: (url) => parseSafeLinkUrl(url),
                  onExternalLink: (url, label) => {
                    const safe = parseSafeLinkUrl(url);
                    if (safe === null) return;
                    openLinkConfirm(
                      { url: safe.url, host: safe.host, label },
                      { seat, line: line ?? "", title: seatDisplayTitle },
                    );
                  },
                }
              : {}),
          }),
        );
      } else if (entry.kind === "assistant") {
        const isLatestTurn = entryOpts.isLatestTurn === true;
        const replyKey = `${line ?? ""}|${seat}|${entry.at}|${entry.text.length}|${entry.text.slice(0, 48)}`;
        row.append(
          head,
          renderPlainText(document, entry.text, {
            className: "tx-body",
            collapsible: !extraCls.includes("is-nested"),
            expanded: expandedReplyKeys.has(replyKey),
            truncated: isTruncated,
            collapseLines: isLatestTurn ? 24 : 10,
            collapseChars: isLatestTurn ? 1800 : 520,
            onToggleExpand: (nextExpanded) => {
              if (nextExpanded) expandedReplyKeys.add(replyKey);
              else expandedReplyKeys.delete(replyKey);
              if (typeof list.dispatchEvent === "function" && typeof Event === "function") {
                list.dispatchEvent(new Event("scroll"));
              }
            },
          }),
        );
      } else {
        row.append(head, t("p", entry.text, { multiline: true, className: "tx-body" }));
        if (isTruncated) {
          row.append(
            t("p", say("drawer.entryCutOff"), {
              className: "md-truncated-note",
            }),
          );
        }
      }
      return row;
    };

    /** @param {string} waitText */
    const buildWaitingRow = (waitText) => {
      const row = document.createElement("div");
      row.className = "tx-row tx-waiting";
      row.append(
        t("span", say("drawer.waitingForYou"), { className: "tx-waiting-lbl" }),
        renderPlainText(document, waitText, { className: "tx-waiting-text" }),
      );
      return row;
    };

    /** @param {import("./graph.js").TranscriptFoldSegment} seg */
    const buildActivityFold = (seg) => {
      if (seg.steps.length === 0) {
        const indicator = document.createElement("div");
        indicator.className = `tx-fold${seg.active ? " is-live" : ""} is-empty`;
        indicator.setAttribute("data-fold-id", seg.id);
        const sum = document.createElement("div");
        sum.className = "tx-fold-sum";
        if (seg.active) {
          const dot = document.createElement("span");
          dot.className = "tx-live-dot";
          sum.append(dot);
        }
        sum.append(t("span", formatFoldLabel(seg), { className: "tx-fold-lbl" }));
        indicator.append(sum);
        return indicator;
      }
      const det = document.createElement("details");
      det.className = `tx-fold${seg.active ? " is-live" : ""}`;
      det.setAttribute("data-fold-id", seg.id);
      const foldEntries = seg.steps.map((act) => act.entry);
      const foldCollapsedMidReplay =
        usingLiveEntries &&
        !transcriptReplaySynced &&
        collapsedLiveEntries.size > 0 &&
        foldEntries.some((e) => collapsedLiveEntries.has(e));
      const shouldOpen =
        !foldCollapsedMidReplay &&
        foldEntries.some(
          (e) =>
            expandedStepEntries.has(e) ||
            (expandedFallbackKeys.size > 0 && expandedFallbackKeys.has(fallbackKeyOf(e))),
        );
      if (shouldOpen) {
        det.open = true;
        // Relay newly appended steps into expandedStepEntries so single turns past the 200-entry cap stay open.
        for (const e of foldEntries) {
          expandedStepEntries.add(e);
          collapsedLiveEntries.delete(e);
          if (!usingLiveEntries) expandedFallbackKeys.add(fallbackKeyOf(e));
        }
      }
      renderedFoldSteps.set(det, foldEntries);
      det.addEventListener("toggle", () => {
        if (renderGen !== txRenderGen) return;
        if (det.open) {
          for (const e of foldEntries) {
            expandedStepEntries.add(e);
            collapsedLiveEntries.delete(e);
            if (!usingLiveEntries) expandedFallbackKeys.add(fallbackKeyOf(e));
          }
        } else {
          for (const e of foldEntries) {
            expandedStepEntries.delete(e);
            expandedFallbackKeys.delete(fallbackKeyOf(e));
            if (usingLiveEntries && !transcriptReplaySynced) collapsedLiveEntries.add(e);
          }
        }
        if (typeof list.dispatchEvent === "function" && typeof Event === "function") {
          list.dispatchEvent(new Event("scroll"));
        }
      });
      const sum = document.createElement("summary");
      sum.className = "tx-fold-sum";
      if (seg.active) {
        const dot = document.createElement("span");
        dot.className = "tx-live-dot";
        sum.append(dot);
      }
      sum.append(t("span", formatFoldLabel(seg), { className: "tx-fold-lbl" }));
      if (seg.toolNames.length > 0) {
        sum.append(t("span", seg.toolNames.join(" / "), { className: "tx-fold-tools" }));
      }
      det.append(sum);

      if (seg.steps.length > 0) {
        const inner = document.createElement("div");
        inner.className = "tx-fold-list";
        for (const act of seg.steps) {
          inner.append(
            buildEntryNode(
              act.entry,
              act.stepKind === "progress" ? "progress" : act.entry.kind,
              "is-nested",
            ),
          );
        }
        det.append(inner);
      }
      return det;
    };

    /** @type {HTMLLIElement[]} */
    const items = [];
    /** @type {import("./collab.js").MessageRailAnchor[]} */
    const railAnchors = [];

    if (filter === "chat") {
      for (let ti = 0; ti < turns.length; ti++) {
        const turn = /** @type {import("./graph.js").TranscriptTurn} */ (turns[ti]);
        const isLatestTurn = ti === turns.length - 1;
        const turnLi = document.createElement("li");
        turnLi.className = "tx-turn";
        turnLi.setAttribute("data-turn-id", turn.id);
        let hasItems = false;
        if (turn.prompt !== null) {
          turnLi.append(buildEntryNode(turn.prompt));
          hasItems = true;
        }
        for (const seg of turn.segments) {
          if (seg.type === "fold") {
            turnLi.append(buildActivityFold(seg));
            hasItems = true;
          } else if (seg.type === "ask_question") {
            turnLi.append(buildAskQuestionCard(seg));
            hasItems = true;
          } else if (seg.type === "gap") {
            turnLi.append(buildEntryNode(seg.entry, "unknown"));
            hasItems = true;
          } else if (seg.type === "promoted") {
            turnLi.append(buildEntryNode(seg.entry, "assistant", "is-promoted", { isLatestTurn }));
            hasItems = true;
          } else {
            turnLi.append(buildEntryNode(seg.entry, "assistant", "is-final", { isLatestTurn }));
            hasItems = true;
          }
        }
        if (
          isLatestTurn &&
          !turn.active &&
          turn.finalReply === null &&
          turn.askQuestions.every((a) => a.status !== "pending") &&
          waitingFor !== ""
        ) {
          turnLi.append(buildWaitingRow(waitingFor));
          hasItems = true;
        }
        if (hasItems) {
          items.push(turnLi);
          railAnchors.push({
            key: turn.id,
            el: turnLi,
            preview: (txLineBreaksActive ? stripMarkdownPlain : visible)(
              turn.prompt?.text ||
                turn.finalReply?.text ||
                turn.promotedReply?.text ||
                turn.askQuestions[0]?.entry.text ||
                "",
            ),
            time: formatTranscriptTime(
              turn.prompt?.at || turn.finalReply?.at || turn.raw[0]?.at || "",
            ),
            isAsk: turn.askQuestions.some((a) => a.status === "pending"),
          });
        }
      }
      if (usingLiveEntries && transcriptReplaySynced && expandedFallbackKeys.size > 0) {
        expandedFallbackKeys.clear();
        collapsedLiveEntries.clear();
      }
    } else if (filter === "tools") {
      for (const turn of turns) {
        for (const entry of turn.raw) {
          if (entry === turn.finalReply || entry === turn.promotedReply) continue;
          const li = document.createElement("li");
          li.className = "tx-turn is-flat";
          const override =
            entry.kind === "assistant"
              ? "progress"
              : entry.kind === "unknown"
                ? "unknown"
                : entry.kind;
          li.append(buildEntryNode(entry, override));
          items.push(li);
        }
      }
    } else {
      for (let ti = 0; ti < turns.length; ti++) {
        const turn = /** @type {import("./graph.js").TranscriptTurn} */ (turns[ti]);
        const isLatestTurn = ti === turns.length - 1;
        const askByEntry = new Map(turn.askQuestions.map((a) => [a.entry, a]));
        const turnLi = document.createElement("li");
        turnLi.className = "tx-turn";
        turnLi.setAttribute("data-turn-id", turn.id);
        let hasItems = false;
        if (turn.prompt !== null) {
          turnLi.append(buildEntryNode(turn.prompt));
          hasItems = true;
        }
        for (const entry of turn.raw) {
          const askSeg =
            entry.kind === "tool_call" && isAskQuestionTool(entry.tool)
              ? askByEntry.get(entry)
              : undefined;
          if (askSeg !== undefined) {
            turnLi.append(buildAskQuestionCard(askSeg));
          } else if (entry === turn.finalReply) {
            turnLi.append(buildEntryNode(entry, "assistant", "is-final", { isLatestTurn }));
          } else if (entry === turn.promotedReply) {
            turnLi.append(buildEntryNode(entry, "assistant", "is-promoted", { isLatestTurn }));
          } else if (entry.kind === "unknown") {
            turnLi.append(buildEntryNode(entry, "unknown"));
          } else if (entry.kind === "assistant") {
            turnLi.append(buildEntryNode(entry, "progress", "is-nested"));
          } else {
            turnLi.append(buildEntryNode(entry, entry.kind, "is-nested"));
          }
          hasItems = true;
        }
        if (
          isLatestTurn &&
          !turn.active &&
          turn.finalReply === null &&
          turn.askQuestions.every((a) => a.status !== "pending") &&
          waitingFor !== ""
        ) {
          turnLi.append(buildWaitingRow(waitingFor));
          hasItems = true;
        }
        if (hasItems) {
          items.push(turnLi);
          railAnchors.push({
            key: turn.id,
            el: turnLi,
            preview: (txLineBreaksActive ? stripMarkdownPlain : visible)(
              turn.prompt?.text || turn.finalReply?.text || turn.promotedReply?.text || "",
            ),
            time: formatTranscriptTime(
              turn.prompt?.at || turn.finalReply?.at || turn.raw[0]?.at || "",
            ),
            isAsk: turn.askQuestions.some((a) => a.status === "pending"),
          });
        }
      }
    }

    if (items.length === 0) {
      notice.hidden = false;
      notice.className = "tx-notice";
      notice.replaceChildren(
        t("span", rawEntries.length === 0 ? say("drawer.txEmpty") : say("drawer.txNoFilterMatch")),
      );
      list.replaceChildren();
      clearJumpRail();
      return;
    }

    notice.hidden = true;
    notice.replaceChildren();
    list.replaceChildren(...items);
    syncMessageJumpRail(document, list, railEl, railAnchors);

    if (renderOpts.forceScrollBottom || wasNearBottom) {
      requestAnimationFrame(() => {
        if (typeof list.scrollHeight === "number") {
          list.scrollTop = list.scrollHeight;
        }
      });
    } else if (prevScrollTop > 0) {
      list.scrollTop = prevScrollTop;
    }
  }

  function renderSeatDrawer() {
    const seat = page.queueSeat;
    if (seat === null) return;
    const line = drawerLine();
    const o = drawerObject(line, seat);
    if (o === undefined) {
      if (subject === "known") {
        subject = "gone";
        // "Now" was meant for the session that was there.
        composeDeliverNow = false;
        composeStatus = null;
        composeStatusMsgId = null;
        transcriptOver();
      }
    } else {
      const at = typeof o["device_name"] === "string" ? o["device_name"] : "";
      // One of another computer that the hub cannot say now: where it was.
      const known = subject === "unknown" || at !== "" || !("remote_reason" in o);
      const device = !known ? lastDevice : at === page.localDevice ? "" : at;
      const moved = subject !== "unknown" && device !== lastDevice;
      lastDevice = device;
      if (moved && subject === "known") {
        // From one moment to the next the name is another computer's seat's.
        composeDeliverNow = false;
        transcriptOver();
      }
      const back = subject === "gone" || moved;
      const session = typeof o["session_id"] === "string" ? o["session_id"] : null;
      subject = "known";
      if (back) {
        // The name may be another session's now: never changed for the person without a word.
        const same = moved
          ? false
          : session === null || lastSession === null
            ? "unknown"
            : session === lastSession;
        [backNote, backDraftNote] =
          same === true
            ? ["", ""]
            : same === false
              ? [say("drawer.backNoteNewSession"), say("sameSeat.otherSessionDraft")]
              : [say("drawer.backNoteSeatAgain"), say("sameSeat.perhapsOtherDraft")];
        followSeatTranscript(seat, line);
      } else followOnceThere(o, seat, line);
      lastSession = session;
    }
    const gone = subject === "gone";
    // What there was of it (its queue, its fields) is no more: hidden (app.css).
    const pane = document.getElementById("drawer-overview-pane");
    if (gone) pane?.setAttribute("data-gone", "");
    else pane?.removeAttribute("data-gone");
    const st = gone ? "gone" : stateClass(o?.["state"]);
    const adapters = adaptersList();
    const caps = hostCapabilities(o, adapters);
    const supportsTx = seatSupportsTranscript(o);
    syncDrawerTranscriptChrome(supportsTx, { showNotice: !gone && o !== undefined });
    if (!supportsTx && page.drawerTab === "transcript") {
      setDrawerTab("overview");
    }
    const title = seatTitle(o, seat, page.localDevice);
    const seatInfo = seatDisplayInfo(o, seat, page.localDevice);
    const hostName = typeof o?.["host"] === "string" && o["host"] !== "" ? o["host"] : "";
    const elsewhere = o !== undefined && !isSeatHere(o, page.localDevice ?? null);
    const unnamed = isElsewhereUnnamed(o);
    const namedDevice =
      typeof o?.["device_name"] === "string" && o["device_name"] !== "" ? o["device_name"] : null;
    const dev = namedDevice ?? (unnamed ? anotherComputerLabel() : page.localDevice);
    const isForeign = isForeignSeat(o, page.me, page.localDevice);
    const hasUserField = o !== undefined && "user" in o;
    const explicitOwner = typeof o?.["user"] === "string" && o["user"] !== "" ? o["user"] : null;
    const hideDescribeForOwner =
      (explicitOwner !== null && page.me !== "" && explicitOwner !== page.me) ||
      (o?.["user"] === null && isForeign);
    const lineObjs = objectsForLine(line);
    const lineHasForeignSeats =
      isForeign ||
      [...lineObjs.values()].some(
        (cand) => isSeat(cand) && isForeignSeat(cand, page.me, page.localDevice),
      );
    const ownerPillText =
      gone || !lineHasForeignSeats || (!hasUserField && !isForeign)
        ? null
        : explicitOwner !== null
          ? isForeign
            ? say("drawer.ownerNamed", { owner: explicitOwner })
            : say("drawer.ownerNamedYou", { owner: explicitOwner })
          : isForeign
            ? say("drawer.ownerUnknown")
            : page.me && page.me !== "you"
              ? say("drawer.ownerNamedYou", { owner: page.me })
              : say("drawer.ownerYou");
    const sandboxInfo = !isForeign
      ? resolveSeatSandbox(o, {
          line,
          adapters,
          wildcardSeats: wildcardSeatsList(),
        })
      : null;
    const rbCause = replyBlockedCauseFor(line, seat);
    const rb = !isForeign
      ? describeReplyBlocked(o?.["reply_blocked"], {
          cause: rbCause,
          host: hostName,
          adapters,
        })
      : null;

    el("drawer-host-ic").replaceChildren(iconEl(document, hostIconName(hostName), { size: 16 }));
    el("drawer-seat-name").textContent = visible(formatSeatHeading(o, seat, page.localDevice));
    const statePill = el("drawer-seat-state");
    statePill.className = `state-pill st-${st}`;
    statePill.textContent = gone ? say("drawer.stateGone") : seatStateLabel(o, st);
    el("drawer-seat-sub").textContent = visible(
      gone ? `${line ?? ""}` : `${line ?? ""} · ${hostName || say("drawer.unknownHost")} · ${dev}`,
    );

    const actions = el("drawer-actions");
    actions.replaceChildren();
    if (deps.openSeatThreads !== undefined) {
      const lineThreads =
        line === page.line
          ? page.threads
          : page.allLines instanceof Map
            ? (page.allLines.get(line ?? "")?.threads ?? null)
            : null;
      if (lineThreads instanceof Map && lineThreads.size > 0) {
        /** @type {Map<string, import("./threads.js").Thread>} */
        const matchedRoots = new Map();
        for (const th of lineThreads.values()) {
          const involves =
            th.participants.includes(seat) ||
            th.assignees.includes(seat) ||
            (th.openerKind === "seat" && th.opener === seat);
          if (!involves) continue;
          const rId = rootOf(lineThreads, th.id);
          const root = lineThreads.get(rId);
          if (root !== undefined && !isSystemNoticeThread(root)) {
            matchedRoots.set(root.id, root);
          }
        }
        const sortedRoots = [...matchedRoots.values()].sort((a, b) =>
          b.updated < a.updated ? -1 : b.updated > a.updated ? 1 : 0,
        );
        if (sortedRoots.length > 0) {
          const thBtn = document.createElement("button");
          thBtn.type = "button";
          thBtn.id = "drawer-threads-btn";
          thBtn.className = "btn-subtle sm";
          thBtn.title = visible(say("drawer.openThreadsTitle", { seat }));
          thBtn.append(
            iconEl(document, "threads", { size: 11 }),
            t("span", say("drawer.threadsCount", { count: sortedRoots.length })),
          );
          thBtn.addEventListener("click", () => {
            const latestId = sortedRoots[0]?.id ?? "";
            closeDrawer();
            if (latestId !== "") deps.openSeatThreads?.(seat, line ?? "", latestId);
          });
          actions.append(thBtn);
        }
      }
    }
    if (caps.canAttach && o?.["instance"] !== null && !isForeign && !gone) {
      const enterBtn = document.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-gold sm";
      enterBtn.title = say("drawer.enterBtnTitle");
      enterBtn.append(
        iconEl(document, "terminal", { size: 12 }),
        t("span", say("drawer.enterBtn")),
      );
      enterBtn.addEventListener("click", () => {
        void enterSeatAction(seat, line ?? "", enterBtn);
      });
      actions.append(enterBtn);
    }
    if (!isForeign && !gone && !unnamed) {
      if (st === "stopped" || st === "idle") {
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "btn-subtle sm";
        startBtn.title = say("drawer.startBtnTitle");
        startBtn.append(iconEl(document, "play", { size: 11 }), t("span", say("drawer.startBtn")));
        startBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.start", seat, line ?? "", startBtn);
        });
        actions.append(startBtn);
      }
      if (st === "working" || st === "starting" || st === "idle") {
        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "btn-subtle sm";
        stopBtn.title = say("drawer.stopBtnTitle");
        stopBtn.append(iconEl(document, "stop", { size: 11 }), t("span", say("drawer.stopBtn")));
        stopBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.stop", seat, line ?? "", stopBtn);
        });
        actions.append(stopBtn);
      }
      if (st === "failed" || st === "start_failed" || st === "blocked") {
        const clrBtn = document.createElement("button");
        clrBtn.type = "button";
        clrBtn.className = "btn-subtle sm";
        clrBtn.title = say("drawer.clearBtnTitle");
        clrBtn.append(iconEl(document, "refresh", { size: 11 }), t("span", say("drawer.clearBtn")));
        clrBtn.addEventListener("click", () => {
          void lifecycleSeatAction("seat.clear", seat, line ?? "", clrBtn);
        });
        actions.append(clrBtn);
      }
      const launcherCode = /** @type {{ code?: unknown } | null | undefined} */ (o?.["launcher"])
        ?.code;
      if (
        deps.openRebindSeatSheet !== undefined &&
        !elsewhere &&
        page.sessionListSupported === true
      ) {
        const rebindBtn = document.createElement("button");
        rebindBtn.type = "button";
        rebindBtn.id = "drawer-rebind-seat-btn";
        rebindBtn.className = "btn-subtle sm";
        rebindBtn.title = say("drawer.rebindBtnTitle");
        rebindBtn.append(
          iconEl(document, "layers", { size: 11 }),
          t("span", say("drawer.rebindBtn")),
        );
        rebindBtn.addEventListener("click", () => {
          deps.openRebindSeatSheet?.(seat, line ?? "");
        });
        actions.append(rebindBtn);
      }
      const isClearlyUndeclared = launcherCode === "not_declared" || launcherCode === "not_ours";
      if (deps.openRemoveSeatSheet !== undefined && !elsewhere && !isClearlyUndeclared) {
        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.id = "drawer-remove-seat-btn";
        rmBtn.className = "btn-subtle sm";
        rmBtn.title = say("drawer.removeBtnTitle");
        rmBtn.append(iconEl(document, "close", { size: 11 }), t("span", say("drawer.removeBtn")));
        rmBtn.addEventListener("click", () => {
          deps.openRemoveSeatSheet?.(seat, line ?? "");
        });
        actions.append(rmBtn);
      }
    }

    // 0061 Hours without work: calm honest status strip when this seat is not taking work
    const closedSec = document.getElementById("drawer-closed-sec");
    if (closedSec !== null) {
      const closedInfo = !gone && o !== undefined ? parseSeatClosed(o["closed"]) : null;
      if (closedInfo === null) {
        closedSec.hidden = true;
        closedSec.replaceChildren();
      } else {
        const copy = formatSeatClosedBanner(
          closedInfo,
          isForeign,
          Date.now(),
          elsewhere,
          deps.hoursSourcesHeld?.() ?? null,
        );
        closedSec.hidden = false;
        closedSec.className = `drawer-sec drawer-closed-sec${isForeign ? " is-foreign" : ""}`;
        const head = document.createElement("div");
        head.className = "drawer-closed-head";
        head.append(
          iconEl(document, "sleep", { size: 13, className: "drawer-closed-ic" }),
          t("strong", copy.headline, { className: "drawer-closed-title" }),
        );
        const detail = t("p", copy.detail, { className: "drawer-closed-detail" });
        /** @type {Node[]} */
        const nodes = [head, detail];
        if (!isForeign && !elsewhere && deps.isHoursSupported?.() === true && deps.openOpsHours) {
          const manageBtn = document.createElement("button");
          manageBtn.type = "button";
          manageBtn.className = "btn-subtle sm drawer-closed-manage";
          manageBtn.textContent = say("drawer.manageHours");
          manageBtn.addEventListener("click", () => {
            closeDrawer();
            deps.openOpsHours?.();
          });
          nodes.push(manageBtn);
        }
        closedSec.replaceChildren(...nodes);
      }
    }

    // 0057 Seat name & description section (`seat.describe`)
    const descSec = document.getElementById("drawer-describe-sec");
    const curSeatKey = seatKey(line, seat);
    if (descSec !== null) {
      if (gone || hideDescribeForOwner || o === undefined) {
        if (describeEditKey === curSeatKey) {
          describeEditKey = null;
          describeError = null;
        }
        descSec.hidden = true;
        descSec.replaceChildren();
      } else {
        descSec.hidden = false;
        const existingForm =
          describeEditKey === curSeatKey && !elsewhere
            ? descSec.querySelector("#drawer-describe-form")
            : null;
        if (existingForm !== null && existingForm.getAttribute("data-seat-key") === curSeatKey) {
          // Keep live focus and cursor while editing during background status ticks.
          const errNode = /** @type {HTMLElement | null} */ (
            existingForm.querySelector("#drawer-describe-error")
          );
          if (errNode !== null) {
            errNode.hidden = describeError === null;
            errNode.textContent = visible(describeError ?? "");
          }
        } else if (describeEditKey === curSeatKey && !elsewhere) {
          const head = document.createElement("div");
          head.className = "drawer-sec-head";
          head.append(t("span", say("drawer.describeHeading"), { className: "drawer-subhead" }));

          const form = document.createElement("form");
          form.id = "drawer-describe-form";
          form.className = "drawer-describe-form";
          form.setAttribute("data-seat-key", curSeatKey);

          const titleWrap = document.createElement("div");
          titleWrap.className = "sf-field";
          const titleLbl = t(
            "label",
            say("drawer.describeNameLabel", { max: SEAT_TITLE_MAX.chars, seat }),
            {
              className: "sf-label",
            },
          );
          titleLbl.setAttribute("for", "drawer-describe-title");
          const titleInp = document.createElement("input");
          titleInp.type = "text";
          titleInp.id = "drawer-describe-title";
          titleInp.maxLength = SEAT_TITLE_MAX.chars;
          titleInp.autocomplete = "off";
          titleInp.placeholder = say("drawer.describeNamePh", { seat });
          titleInp.value = describeDraftTitle;
          titleInp.disabled = describeSaving;
          titleInp.addEventListener("input", () => {
            describeDraftTitle = titleInp.value;
          });
          titleWrap.append(titleLbl, titleInp);

          const aboutWrap = document.createElement("div");
          aboutWrap.className = "sf-field";
          const aboutLbl = t(
            "label",
            say("drawer.describeAboutLabel", { max: SEAT_ABOUT_MAX.chars }),
            { className: "sf-label" },
          );
          aboutLbl.setAttribute("for", "drawer-describe-about");
          const aboutInp = document.createElement("textarea");
          aboutInp.id = "drawer-describe-about";
          aboutInp.rows = 2;
          aboutInp.maxLength = SEAT_ABOUT_MAX.chars;
          aboutInp.placeholder = say("drawer.describeAboutPh");
          aboutInp.value = describeDraftAbout;
          aboutInp.disabled = describeSaving;
          aboutInp.addEventListener("input", () => {
            describeDraftAbout = aboutInp.value;
          });
          aboutWrap.append(aboutLbl, aboutInp);

          const guardHint = t("p", say("drawer.describeGuardHint"), { className: "sf-hint" });

          const errEl = t("p", describeError ?? "", { className: "sf-field-err" });
          errEl.id = "drawer-describe-error";
          errEl.setAttribute("role", "alert");
          errEl.hidden = describeError === null;

          const foot = document.createElement("div");
          foot.className = "drawer-describe-actions";
          const cancelBtn = document.createElement("button");
          cancelBtn.type = "button";
          cancelBtn.id = "drawer-describe-cancel-btn";
          cancelBtn.className = "btn-subtle sm";
          cancelBtn.textContent = say("drawer.describeCancel");
          cancelBtn.disabled = describeSaving;
          cancelBtn.addEventListener("click", () => {
            describeEditKey = null;
            describeError = null;
            descSec.replaceChildren();
            renderSeatDrawer();
          });

          const saveBtn = document.createElement("button");
          saveBtn.type = "submit";
          saveBtn.id = "drawer-describe-save-btn";
          saveBtn.className = "btn-gold sm";
          saveBtn.disabled = describeSaving;
          saveBtn.textContent = describeSaving
            ? say("drawer.describeSaving")
            : say("drawer.describeSave");
          foot.append(cancelBtn, saveBtn);

          form.append(titleWrap, aboutWrap, guardHint, errEl, foot);
          form.addEventListener("submit", async (ev) => {
            ev.preventDefault();
            if (describeSaving) return;
            const nextTitle = describeDraftTitle === "" ? null : describeDraftTitle;
            const nextAbout = describeDraftAbout === "" ? null : describeDraftAbout;
            const titleChanged = nextTitle !== describeInitialTitle;
            const aboutChanged = nextAbout !== describeInitialAbout;
            if (titleChanged && nextTitle !== null) {
              const prob = validateDescriptionField("title", nextTitle);
              if (prob !== null) {
                describeError = prob;
                errEl.hidden = false;
                errEl.textContent = visible(prob);
                return;
              }
            }
            if (aboutChanged && nextAbout !== null) {
              const prob = validateDescriptionField("about", nextAbout);
              if (prob !== null) {
                describeError = prob;
                errEl.hidden = false;
                errEl.textContent = visible(prob);
                return;
              }
            }
            if (!titleChanged && !aboutChanged) {
              describeEditKey = null;
              describeError = null;
              descSec.replaceChildren();
              renderSeatDrawer();
              return;
            }
            /** @type {Record<string, unknown>} */
            const reqParams = { seat };
            if (titleChanged) reqParams["title"] = nextTitle;
            if (aboutChanged) reqParams["about"] = nextAbout;
            describeSaving = true;
            describeError = null;
            errEl.hidden = true;
            titleInp.disabled = true;
            aboutInp.disabled = true;
            cancelBtn.disabled = true;
            saveBtn.disabled = true;
            saveBtn.textContent = say("drawer.describeSaving");
            const r = await deps.ask("seat.describe", reqParams, line);
            describeSaving = false;
            if (page.queueSeat !== seat || drawerLine() !== line) return;
            if (!r?.ok) {
              const code = r?.error?.code;
              describeError =
                code === "unknown_op" || code === "not_listed"
                  ? say("drawer.describeRestart")
                  : code === "not_local"
                    ? say("drawer.describeNotLocal", {
                        device:
                          namedDevice === null ? ours(anotherComputerLabel()) : quoted(namedDevice),
                      })
                    : String(r?.error?.message || code || say("drawer.describeSaveFailed"));
              titleInp.disabled = false;
              aboutInp.disabled = false;
              cancelBtn.disabled = false;
              saveBtn.disabled = false;
              saveBtn.textContent = say("drawer.describeSave");
              errEl.hidden = false;
              errEl.textContent = visible(describeError);
              return;
            }
            const res = /** @type {{ title?: unknown, about?: unknown } | undefined} */ (r.result);
            const savedTitle = typeof res?.title === "string" ? res.title : null;
            const savedAbout = typeof res?.about === "string" ? res.about : null;
            const targets = new Set();
            const curObj = drawerObject(line, seat);
            if (curObj !== undefined) targets.add(curObj);
            if (line === page.line && page.status?.objects instanceof Map) {
              const direct = page.status.objects.get(seat);
              if (direct !== undefined) targets.add(direct);
            }
            const snapObj =
              line !== null && page.allLines instanceof Map
                ? page.allLines.get(line)?.objects?.get(seat)
                : undefined;
            if (snapObj !== undefined) targets.add(snapObj);
            for (const obj of targets) {
              obj["title"] = savedTitle;
              obj["about"] = savedAbout;
              if (titleChanged) obj["title_by"] = savedTitle === null ? null : "person";
              else if (savedTitle === null) obj["title_by"] = null;
              if (aboutChanged) obj["about_by"] = savedAbout === null ? null : "person";
              else if (savedAbout === null) obj["about_by"] = null;
            }
            describeEditKey = null;
            describeError = null;
            descSec.replaceChildren();
            deps.showReceipt(say("drawer.describeUpdated", { seat }));
            deps.draw();
            renderSeatDrawer();
          });
          descSec.replaceChildren(head, form);
        } else {
          describeEditKey = null;
          const head = document.createElement("div");
          head.className = "drawer-sec-head";
          head.append(t("span", say("drawer.describeHeading"), { className: "drawer-subhead" }));
          if (!elsewhere) {
            const editBtn = document.createElement("button");
            editBtn.type = "button";
            editBtn.id = "drawer-describe-edit-btn";
            editBtn.className = "btn-subtle sm";
            editBtn.textContent =
              seatInfo.title !== null || seatInfo.about !== null
                ? say("drawer.describeEdit")
                : say("drawer.describeAdd");
            editBtn.addEventListener("click", () => {
              describeEditKey = curSeatKey;
              describeInitialTitle = typeof o["title"] === "string" ? o["title"] : null;
              describeInitialAbout = typeof o["about"] === "string" ? o["about"] : null;
              describeDraftTitle = describeInitialTitle ?? "";
              describeDraftAbout = describeInitialAbout ?? "";
              describeError = null;
              renderSeatDrawer();
            });
            head.append(editBtn);
          }

          const content = document.createElement("div");
          content.className = "drawer-describe-body";
          if (seatInfo.title !== null) {
            const nameRow = document.createElement("div");
            nameRow.className = "drawer-describe-row";
            nameRow.append(
              t("strong", quoted(seatInfo.title), { className: "drawer-describe-title" }),
              t("span", `@${seat}`, { className: "mono hint" }),
              ...(seatInfo.titleBy === "session"
                ? [t("span", say("drawer.writtenBySession"), { className: "badge-muted" })]
                : []),
            );
            content.append(nameRow);
          } else if (seatInfo.sessionName !== null) {
            content.append(
              t("p", say("drawer.noSeatNameSessionShown", { name: quoted(seatInfo.sessionName) }), {
                className: "hint",
              }),
            );
          }

          if (seatInfo.about !== null) {
            const aboutRow = document.createElement("div");
            aboutRow.className = "drawer-describe-about-wrap";
            aboutRow.append(
              t("p", seatInfo.about, { className: "drawer-describe-about" }),
              ...(seatInfo.aboutBy === "session"
                ? [t("span", say("drawer.writtenBySession"), { className: "badge-muted" })]
                : []),
            );
            content.append(aboutRow);
          } else if (seatInfo.title === null && seatInfo.sessionName === null) {
            content.append(t("p", say("drawer.noNameOrDesc", { seat }), { className: "hint" }));
          }

          if (elsewhere) {
            content.append(
              t(
                "p",
                say("drawer.describeNotLocal", {
                  device: namedDevice === null ? ours(anotherComputerLabel()) : quoted(namedDevice),
                }),
                { className: "hint drawer-remote-describe-note" },
              ),
            );
          } else if (page.sessionListSupported === false) {
            content.append(
              t("p", say("drawer.rebindRestartHint"), {
                className: "hint drawer-rebind-old-note",
              }),
            );
          }
          descSec.replaceChildren(head, content);
        }
      }
    }

    // Question section
    const qSec = el("drawer-question-sec");
    const refusedHere = line === page.line ? (deps.whyGone?.(seat) ?? null) : null;
    const sq = !isForeign ? seatQuestion(o) : null;
    if (gone) {
      qSec.hidden = false;
      qSec.replaceChildren(
        t("div", say("drawer.seatGoneHeading"), { className: "drawer-subhead" }),
        t(
          "p",
          refusedHere ??
            say("drawer.seatGoneDetail", { seat: visible(seat), line: visible(line ?? "") }),
        ),
      );
    } else if (sq === null && refusedHere !== null) {
      // The seat shown is another computer's; this one's of the same name was refused.
      qSec.hidden = false;
      qSec.replaceChildren(t("p", refusedHere));
    } else if (sq !== null) {
      qSec.hidden = false;
      qSec.replaceChildren(
        t("div", sq.title || say("drawer.waitingForInput"), { className: "drawer-subhead" }),
        t("p", sq.detail || sq.text || "", { multiline: true }),
      );
      if (sq.optionItems.length > 0) {
        const ul = document.createElement("ul");
        for (const opt of sq.optionItems) {
          ul.append(t("li", opt.desc ? `${opt.label} — ${opt.desc}` : opt.label));
        }
        qSec.append(ul);
      }
    } else {
      qSec.hidden = true;
      qSec.replaceChildren();
    }

    // Context health, sandbox mode & reference links (strictly from spec signals and declarations)
    const healthSec = el("drawer-health-sec");
    const openExp = !isForeign
      ? describeSeatOpenExposure(o, { localDevice: page.localDevice })
      : null;
    const ctxRead = !isForeign && o !== undefined ? contextReading(o) : null;
    const refLinks =
      !isForeign && typeof o?.["waiting_for"] === "string" ? parseLinks(o["waiting_for"]) : [];
    if (
      ownerPillText !== null ||
      openExp !== null ||
      ctxRead !== null ||
      sandboxInfo !== null ||
      rb !== null ||
      refLinks.length > 0
    ) {
      healthSec.hidden = false;
      healthSec.replaceChildren();
      if (ownerPillText !== null) {
        const ownerChip = document.createElement("div");
        ownerChip.className = `ctx-health-pill${isForeign ? " is-warm" : ""}`;
        ownerChip.setAttribute(
          "data-seat-owner",
          explicitOwner ?? (isForeign ? "unknown" : page.me),
        );
        ownerChip.append(iconEl(document, "person", { size: 10 }), t("span", ownerPillText));
        healthSec.append(ownerChip);
      }
      if (openExp !== null) {
        const expTone =
          openExp.asks === "never"
            ? "is-unasked"
            : openExp.asks === "host_decides"
              ? "is-host-decides"
              : openExp.asks === "unknown"
                ? "is-unknown"
                : "is-reported";
        const expBox = document.createElement("div");
        expBox.className = `drawer-open-exposure ${expTone}`;
        expBox.setAttribute("data-seat-asks", openExp.asks);
        expBox.append(
          t("div", openExp.heading, { className: "drawer-subhead" }),
          t("p", openExp.fullText),
        );
        healthSec.append(expBox);
      }
      if (sandboxInfo !== null) {
        const sbChip = document.createElement("div");
        const sbTone =
          o?.["asks"] === "never" ||
          sandboxInfo.mode === "danger-full-access" ||
          caps.skipPermissionModes.includes(sandboxInfo.mode)
            ? "is-critical"
            : o?.["asks"] === "host_decides" ||
                sandboxInfo.mode === "workspace-write" ||
                sandboxInfo.mode === "edit" ||
                sandboxInfo.mode === "acceptEdits"
              ? "is-warm"
              : openExp !== null
                ? "is-neutral"
                : "is-healthy";
        sbChip.className = `ctx-health-pill sandbox-pill ${sbTone}`;
        sbChip.setAttribute("data-seat-sandbox", sandboxInfo.mode);
        sbChip.append(
          t(
            "span",
            sandboxInfo.isSandbox
              ? say("drawer.sandboxPill", { mode: sandboxInfo.mode })
              : say("drawer.modePill", { mode: sandboxInfo.mode }),
          ),
        );
        healthSec.append(sbChip);
      }
      if (ctxRead?.kind === "known") {
        const bar = document.createElement("div");
        bar.className = `ctx-health-pill is-${ctxRead.tier}`;
        bar.setAttribute("data-seat-context", "known");
        bar.append(
          t(
            "span",
            say("drawer.contextKnown", { detail: ctxRead.detailLabel, label: ctxRead.label }),
          ),
        );
        healthSec.append(bar);
      } else if (ctxRead?.kind === "tokens_only") {
        const bar = document.createElement("div");
        bar.className = "ctx-health-pill is-neutral";
        bar.setAttribute("data-seat-context", "tokens_only");
        bar.setAttribute("data-seat-context-tokens", String(ctxRead.usedTokens));
        bar.title = say("drawer.contextWindowUnreported");
        bar.append(t("span", say("drawer.contextShort", { short: ctxRead.shortLabel })));
        healthSec.append(bar);
      }
      for (const lk of refLinks.slice(0, 4)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dec-ref-chip safe-link-btn";
        btn.title = visible(lk.url);
        btn.setAttribute("data-safe-link-host", lk.host);
        btn.append(
          iconEl(document, "link", { size: 10 }),
          t("span", lk.host, { className: "safe-link-host" }),
          ...(lk.label !== "" && lk.label !== lk.host
            ? [t("span", lk.label, { className: "safe-link-label" })]
            : []),
        );
        btn.addEventListener("click", () => {
          openLinkConfirm(lk, { seat, line: line ?? "", title });
        });
        healthSec.append(btn);
      }
      if (rb !== null) {
        const rbBox = document.createElement("div");
        rbBox.className = `drawer-reply-blocked${rb.passesByItself ? " is-pending" : ""}`;
        rbBox.setAttribute("data-reply-blocked", rb.reason);
        rbBox.append(t("div", rb.badge, { className: "drawer-subhead" }), t("p", rb.fullText));
        healthSec.append(rbBox);
      }
    } else {
      healthSec.hidden = true;
      healthSec.replaceChildren();
    }

    // Background tasks (read-only from state object)
    const bgSec = el("drawer-bg-sec");
    const bg = !isForeign ? seatBackground(o) : null;
    if (bg !== null) {
      bgSec.hidden = false;
      bgSec.replaceChildren(
        t("div", say("drawer.bgTasksCount", { count: bg.count }), { className: "drawer-subhead" }),
        t("p", bg.summary, { className: "hint" }),
      );
    } else {
      bgSec.hidden = true;
      bgSec.replaceChildren();
    }

    // Steps
    const stepsSec = el("drawer-steps-sec");
    const stepsHost = el("drawer-steps");
    const sig = /** @type {Record<string, unknown> | undefined} */ (o?.["signals"]);
    const stepsObj =
      !isForeign && sig?.["steps"] !== null && typeof sig?.["steps"] === "object"
        ? /** @type {{ items?: { text: string, done?: boolean, active?: boolean }[] }} */ (
            sig["steps"]
          )
        : null;
    if (stepsObj?.items && stepsObj.items.length > 0) {
      stepsSec.hidden = false;
      stepsHost.replaceChildren(
        ...stepsObj.items.map((item) => {
          const row = document.createElement("div");
          row.className = `ov-insp-step${item.done ? " is-done" : item.active ? " is-now" : ""}`;
          row.append(
            iconEl(document, item.done ? "check" : item.active ? "pulse" : "clock", { size: 11 }),
            t("span", item.text),
          );
          return row;
        }),
      );
    } else {
      stepsSec.hidden = true;
      stepsHost.replaceChildren();
    }

    // Latest completion result card (read-only)
    const resSec = el("drawer-result-sec");
    resSec.hidden = true;
    resSec.replaceChildren();

    // Full state object metadata
    const detailDl = el("drawer-detail");
    detailDl.replaceChildren();
    if (o !== undefined) {
      const row = seatRow(/** @type {never} */ (o), {
        line,
        adapters,
        wildcardSeats: wildcardSeatsList(),
        replyBlockedCause: rbCause,
        isForeign,
        elsewhere,
      });
      /** @type {Record<string, () => string>} */
      const fieldLabelMap = {
        state: () => say("drawer.fieldState"),
        hours: () => say("drawer.fieldHours"),
        title: () => say("drawer.fieldTitle"),
        about: () => say("drawer.fieldAbout"),
        host: () => say("drawer.fieldHost"),
        session: () => say("drawer.fieldSession"),
        account: () => say("drawer.fieldAccount"),
        running: () => say("drawer.fieldRunning"),
        context: () => say("drawer.fieldContext"),
        exposure: () => say("drawer.fieldExposure"),
        reply: () => say("drawer.fieldReply"),
        usage: () => say("drawer.fieldUsage"),
        queued: () => say("drawer.fieldQueued"),
        name: () => say("drawer.fieldName"),
        launcher: () => say("drawer.fieldLauncher"),
        open: () => say("drawer.fieldOpen"),
      };
      for (const [k, v] of row.cells) {
        const labelFn = Object.hasOwn(fieldLabelMap, k) ? fieldLabelMap[k] : undefined;
        const label = labelFn !== undefined ? labelFn() : k;
        const val =
          k === "running"
            ? v === "yes"
              ? say("drawer.fieldYes")
              : v === "no"
                ? say("drawer.fieldNo")
                : v
            : v;
        detailDl.append(t("dt", label), t("dd", val));
      }
    }

    // Ephemeral section unused in 0034
    const ephSec = el("drawer-ephemeral-sec");
    ephSec.hidden = true;
    ephSec.replaceChildren();

    // Composer (decision 0042, spec §4.13/§4.14): preserves typed draft and delivery choice across live redraws.
    syncComposer();
  }

  return {
    openSeatDrawer,
    closeDrawer,
    closeLinkConfirm,
    isLinkConfirmOpen,
    setDrawerTab,
    renderSeatDrawer,
    renderSeatTranscript: renderSeatTranscriptWithSent,
    followSeatTranscript,
    stopSeatTranscript,
    connected,
    disconnected,
    transcriptFollowing,
    transcriptEnded,
    transcriptEvent,
    enterSeatAction,
    lifecycleSeatAction,
    loadQueue,
    syncComposer,
    dismissSentReceipt,
    syncComposerRules,
    getSeatDraft,
    setSeatDraft,
    isSeatInFlight,
    getSentOutcome,
    isTurnEndedWithoutAnswer,
    refreshLineSentEvents,
    refreshSentOutcome,
    publishToSeat,
    openLinkConfirm,
    setComposeDraft,
    setComposeDeliverNow,
    sendSeatMessage,
    quoteIntoComposer,
    stageMessageQuotePart,
    toggleFanoutRecipient,
    attachPlainTextFiles,
    confirmSecretFile,
    cancelSecretFile,
    removeAttachment,
    handleComposeInputChange,
    handleComposeKeydown,
    openFanoutPicker,
    closeRefPopover,
    isRefPopoverOpen,
  };
}
