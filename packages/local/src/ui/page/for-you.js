// "For you" list across all lines (decision 0055, spec §4.13 & §4.14, #715):
//   - Reads `person.inbox` (`waiting: true` + newest page, paginated via `before: next`) and marks
//     messages via `person.mark` (`as: "read" | "dismissed"`, at most 100 IDs per request).
//   - Driven strictly by `board.follow`'s `for_you: { unread, questions }` result and events
//     (hidden when `for_you` is `null` on an older local process; zero extra `log.follow` streams).
//   - Waiting `question`s come first (oldest first); remaining messages follow newest first;
//     consecutive messages from the same `(line, seat)` fold together.
//   - Renders plain text with 0048 safe HTTPS link confirmation only (no buttons/commands parsed
//     from session prose), clearly separated from verified proposals/joins and terminal prompts.
//   - Reuses the single shared #707 composer (`drawerCtrl.publishToSeat` & per-seat drafts) for
//     inline replies (`reply_to`, keeping the original message alongside) and `"New message"`.

import { te } from "./canvas-shared.js";
import {
  CANNOT_ANSWER_WARNING,
  DELIVER_NOW_NOTE,
  PERMISSION_WAIT_NOTE,
  SENDING_UNAVAILABLE_MESSAGE,
} from "./capabilities.js";
import { isSeat, seatQuestion } from "./graph.js";
import { iconEl } from "./icons.js";
import { textElement, visible } from "./text.js";
import { agoText, clock, parseLinks } from "./threads.js";

export const FOR_YOU_DISCLAIMER = "Written by your sessions — not verified by batolin.";
export const FOR_YOU_MARK_MAX = 100;

/**
 * @typedef {{
 *   id: string,
 *   line: string,
 *   seat: string,
 *   ts: string,
 *   subject: string,
 *   body: string,
 *   mark: "question" | "done" | "progress" | null,
 *   replyTo: string | null,
 *   read: boolean,
 *   answered: boolean,
 *   dismissed: boolean,
 *   isWaitingQuestion: boolean,
 * }} ForYouItem
 *
 * @typedef {{
 *   key: string,
 *   line: string,
 *   seat: string,
 *   lead: ForYouItem,
 *   extra: ForYouItem[],
 *   all: ForYouItem[],
 *   isWaitingSection: boolean,
 *   unreadIds: string[],
 * }} ForYouFoldGroup
 */

/**
 * Parses `for_you` from `board.follow`'s initial result or `{ type: "for_you" }` event.
 * Returns `null` when an older local process omits `for_you` or sets it to `null` (spec §4.13).
 * @param {unknown} raw
 * @returns {{ unread: number, questions: number } | null}
 */
export function parseForYouCounts(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const u = Number(obj["unread"]);
  const q = Number(obj["questions"]);
  if (!Number.isFinite(u) || !Number.isFinite(q)) return null;
  return {
    unread: Math.max(0, Math.floor(u)),
    questions: Math.max(0, Math.floor(q)),
  };
}

/**
 * Normalizes one `person.inbox` page response (`{ messages: [{ message, read, answered, dismissed }], next }`).
 * @param {unknown} raw
 * @returns {{ items: ForYouItem[], next: string | null }}
 */
export function normalizePersonInboxPage(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return { items: [], next: null };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const rawList = Array.isArray(obj["messages"]) ? obj["messages"] : [];
  const next = typeof obj["next"] === "string" && obj["next"] !== "" ? obj["next"] : null;
  /** @type {ForYouItem[]} */
  const items = [];
  for (const row of rawList) {
    if (row === null || typeof row !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (row);
    const msg =
      rec["message"] !== null && typeof rec["message"] === "object"
        ? /** @type {Record<string, unknown>} */ (rec["message"])
        : null;
    if (msg === null) continue;
    const id = typeof msg["id"] === "string" ? msg["id"] : "";
    const line = typeof msg["line"] === "string" ? msg["line"] : "";
    const from =
      msg["from"] !== null && typeof msg["from"] === "object"
        ? /** @type {Record<string, unknown>} */ (msg["from"])
        : null;
    const seat = from?.["kind"] === "seat" && typeof from["name"] === "string" ? from["name"] : "";
    if (id === "" || line === "" || seat === "") continue;
    const rawMark = msg["mark"];
    const mark =
      rawMark === "question" || rawMark === "done" || rawMark === "progress" ? rawMark : null;
    const read = rec["read"] === true;
    const answered = rec["answered"] === true;
    const dismissed = rec["dismissed"] === true;
    items.push({
      id,
      line,
      seat,
      ts: typeof msg["ts"] === "string" ? msg["ts"] : "",
      subject: typeof msg["subject"] === "string" ? msg["subject"] : "",
      body: typeof msg["body"] === "string" ? msg["body"] : "",
      mark,
      replyTo:
        typeof msg["reply_to"] === "string" && msg["reply_to"] !== "" ? msg["reply_to"] : null,
      read,
      answered,
      dismissed,
      isWaitingQuestion: mark === "question" && !answered && !dismissed,
    });
  }
  return { items, next };
}

/** @param {string} a @param {string} b */
function cmpAsc(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Orders and folds `"For you"` messages strictly per spec §4.13 & decision 0055:
 *   1. Waiting questions (`mark === "question" && !answered && !dismissed`) come FIRST, ordered
 *      oldest first (`先来的在前`) so the longest-waiting question is answered first.
 *   2. All other messages follow ordered newest first (`其余按时间，新的在前`).
 *   3. Within each section, consecutive messages from the same `(line, seat)` fold together.
 * @param {Iterable<ForYouItem>} items
 * @param {{ waitingOnly?: boolean }} [opts]
 * @returns {ForYouFoldGroup[]}
 */
export function sortAndFoldForYouItems(items, opts = {}) {
  /** @type {Map<string, ForYouItem>} */
  const dedup = new Map();
  for (const it of items) dedup.set(it.id, it);
  const all = [...dedup.values()];
  const waiting = all
    .filter((it) => it.isWaitingQuestion)
    .sort((a, b) => cmpAsc(a.ts, b.ts) || cmpAsc(a.id, b.id));
  const rest = opts.waitingOnly
    ? []
    : all
        .filter((it) => !it.isWaitingQuestion)
        .sort((a, b) => cmpAsc(b.ts, a.ts) || cmpAsc(b.id, a.id));

  /**
   * @param {ForYouItem[]} list
   * @param {boolean} isWaitingSection
   * @returns {ForYouFoldGroup[]}
   */
  const foldSection = (list, isWaitingSection) => {
    /** @type {ForYouFoldGroup[]} */
    const groups = [];
    for (const item of list) {
      const prev = groups[groups.length - 1];
      if (prev !== undefined && prev.line === item.line && prev.seat === item.seat) {
        prev.extra.push(item);
        prev.all.push(item);
        if (!item.read) prev.unreadIds.push(item.id);
      } else {
        groups.push({
          key: `${isWaitingSection ? "w" : "r"}:${item.id}`,
          line: item.line,
          seat: item.seat,
          lead: item,
          extra: [],
          all: [item],
          isWaitingSection,
          unreadIds: item.read ? [] : [item.id],
        });
      }
    }
    return groups;
  };

  return [...foldSection(waiting, true), ...foldSection(rest, false)];
}

/**
 * Splits message IDs into chunks of at most `FOR_YOU_MARK_MAX` (100) for `person.mark`.
 * @param {readonly string[]} ids
 * @param {number} [maxChunk]
 * @returns {string[][]}
 */
export function chunkMarkIds(ids, maxChunk = FOR_YOU_MARK_MAX) {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id !== ""))];
  /** @type {string[][]} */
  const out = [];
  const step = Math.max(1, Math.min(FOR_YOU_MARK_MAX, maxChunk));
  for (let i = 0; i < unique.length; i += step) {
    out.push(unique.slice(i, i + step));
  }
  return out;
}

/**
 * Builds the privacy-preserving desktop notification copy for a new waiting question (0055 §5):
 * names only the seat and line — never includes any text from the message body.
 * @param {string} seat
 * @param {string} line
 * @returns {{ title: string, body: string }}
 */
export function formatForYouQuestionNotification(seat, line) {
  return {
    title: `@${seat} is asking you`,
    body: `Line ${line}`,
  };
}

/**
 * Computes pre-send caveats for replying or writing to `(line, seat)` from `"For you"` (spec §4.13):
 *   - Seat gone from `line`
 *   - Seat stopped without `waiting_for_message` wake-up
 *   - Seat currently paused on an in-window prompt (`signals.question !== null`)
 *   - Seat waiting on tool permission (`PERMISSION_WAIT_NOTE`)
 *   - Line rules `cannot_answer` (`CANNOT_ANSWER_WARNING`)
 * @param {{
 *   line: string,
 *   seat: string,
 *   seatObj: Record<string, unknown> | undefined,
 *   lineKnown: boolean,
 *   cannotAnswer: boolean,
 * }} input
 * @returns {{
 *   seatGone: string | null,
 *   seatStopped: string | null,
 *   windowPrompt: string | null,
 *   permissionWait: string | null,
 *   cannotAnswer: string | null,
 * }}
 */
export function describeForYouSeatCaveats(input) {
  const { line, seat, seatObj, lineKnown, cannotAnswer } = input;
  if (lineKnown && seatObj === undefined) {
    return {
      seatGone: `@${seat} is no longer on line ${line}. A message cannot reach it unless the seat is added again; you can mark a waiting question as needing no answer.`,
      seatStopped: null,
      windowPrompt: null,
      permissionWait: null,
      cannotAnswer: cannotAnswer ? CANNOT_ANSWER_WARNING : null,
    };
  }
  const state = seatObj?.["state"];
  const isStopped = state === "stopped" || (seatObj !== undefined && seatObj["instance"] === null);
  const launcherCode = /** @type {{ code?: unknown } | null | undefined} */ (seatObj?.["launcher"])
    ?.code;
  const seatStopped =
    seatObj !== undefined && isStopped && launcherCode !== "waiting_for_message"
      ? `@${seat} is stopped and does not start when a message arrives. Start it or open a session so it receives your message.`
      : null;
  const sq = seatObj !== undefined ? seatQuestion(seatObj) : null;
  const att = /** @type {{ kind?: unknown } | undefined} */ (seatObj?.["attention"]);
  const windowPrompt =
    sq !== null
      ? `@${seat} is waiting on a prompt in its own session window. Sending a message here does not answer that prompt — enter the session to answer it.`
      : null;
  const permissionWait =
    sq?.kind === "permission" || att?.kind === "permission" ? PERMISSION_WAIT_NOTE : null;
  return {
    seatGone: null,
    seatStopped,
    windowPrompt,
    permissionWait,
    cannotAnswer: cannotAnswer ? CANNOT_ANSWER_WARNING : null,
  };
}

/**
 * Collects all seats owned by `me` across all followed lines for `"New message"` in `"For you"`.
 * Never includes foreign collaborators' seats or sources.
 * @param {Map<string, { objects?: Map<string, Record<string, unknown>> }>} allLines
 * @param {string | null} activeLine
 * @param {Map<string, Record<string, unknown>>} activeObjects
 * @param {string} me
 * @returns {{ key: string, line: string, seat: string, state: string }[]}
 */
export function collectOwnedSeatsAcrossLines(allLines, activeLine, activeObjects, me) {
  /** @type {Map<string, { key: string, line: string, seat: string, state: string }>} */
  const found = new Map();
  /**
   * @param {string} ln
   * @param {Map<string, Record<string, unknown>> | undefined} objs
   */
  const ingest = (ln, objs) => {
    if (!ln || !(objs instanceof Map)) return;
    for (const [name, o] of objs.entries()) {
      if (!isSeat(o)) continue;
      const owner = typeof o["user"] === "string" ? o["user"] : "";
      if (owner !== "" && owner !== me) continue;
      const key = `${ln}\0${name}`;
      found.set(key, {
        key,
        line: ln,
        seat: name,
        state: typeof o["state"] === "string" ? o["state"] : "unknown",
      });
    }
  };
  for (const [ln, snap] of allLines.entries()) ingest(ln, snap.objects);
  if (activeLine !== null && activeLine !== "") ingest(activeLine, activeObjects);
  return [...found.values()].sort((a, b) => cmpAsc(a.line, b.line) || cmpAsc(a.seat, b.seat));
}

/**
 * Renders `body` strictly as plain text with 0048-validated HTTPS link buttons that open the
 * in-page link confirmation sheet. Never extracts action buttons, commands, or options from prose.
 * @param {Document} doc
 * @param {HTMLElement} host
 * @param {string} body
 * @param {{
 *   line: string,
 *   seat: string,
 *   openLinkConfirm?: (lk: { url: string, host: string, label: string }, src: { seat: string, line: string, title: string | null }) => void,
 * }} ctx
 */
export function renderForYouMessageBody(doc, host, body, ctx) {
  host.replaceChildren();
  const safeLinks = parseLinks(body, false);
  if (safeLinks.length === 0 || ctx.openLinkConfirm === undefined) {
    host.append(textElement(doc, "p", body, { className: "fy-body-text", multiline: true }));
    return;
  }
  const p = doc.createElement("p");
  p.className = "fy-body-text";
  let cursor = 0;
  for (const lk of safeLinks) {
    const idx = body.indexOf(lk.url, cursor);
    if (idx < 0) continue;
    if (idx > cursor) {
      p.append(doc.createTextNode(visible(body.slice(cursor, idx), { multiline: true })));
    }
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "safe-link-btn";
    btn.setAttribute("data-safe-link-host", lk.host);
    btn.title = visible(`Review external link (${lk.host})`);
    btn.append(
      iconEl(doc, "external-arrow", { size: 10 }),
      te(doc, "span", lk.host, { className: "safe-link-host" }),
      ...(lk.label !== "" && lk.label !== lk.host
        ? [te(doc, "span", lk.label, { className: "safe-link-label" })]
        : []),
    );
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.openLinkConfirm?.(lk, {
        seat: ctx.seat,
        line: ctx.line,
        title: "For you message",
      });
    });
    p.append(btn);
    cursor = idx + lk.url.length;
  }
  if (cursor < body.length) {
    p.append(doc.createTextNode(visible(body.slice(cursor), { multiline: true })));
  }
  host.append(p);
}

/**
 * Controller for the `"For you"` section inside `#triage-dock` (decision 0055, #715).
 * @param {{
 *   doc?: Document,
 *   page: any,
 *   ask: (op: string, params?: Record<string, unknown>, line?: string | null) => Promise<any>,
 *   drawerCtrl: {
 *     getSeatDraft: (line: string | null, seat: string) => string,
 *     setSeatDraft: (line: string | null, seat: string, val: string) => void,
 *     isSeatInFlight: (line: string | null, seat: string) => boolean,
 *     syncComposerRules: (line: string | null, seat: string) => void,
 *     getSentOutcome: (messageId: string, line: string | null, seat: string, relayed: boolean) => { state: string, text: string },
 *     publishToSeat: (opts: { line: string | null, seat: string | null, deliverNow?: boolean, replyTo?: string | null }) => Promise<{ ok: boolean, messageId: string | null, relayed: boolean, limitNotice: string | null, errorText: string | null }>,
 *     openLinkConfirm: (lk: { url: string, host: string, label: string }, src: { seat: string, line: string, title: string | null }) => void,
 *     openSeatDrawer: (seat: string, opts?: { line?: string }) => void,
 *     enterSeatAction: (seat: string, line: string, btn: HTMLButtonElement) => Promise<void> | void,
 *   },
 *   onNotifyQuestion?: (item: ForYouItem) => void,
 *   draw: () => void,
 * }} deps
 */
export function createForYouController(deps) {
  const doc = deps.doc ?? document;
  const { page, drawerCtrl } = deps;
  const rootEl = doc.createElement("section");
  rootEl.id = "for-you-sec";
  rootEl.className = "tr-foryou-sec";

  /** @type {Map<string, ForYouItem>} */
  const itemsById = new Map();
  /** @type {string | null} */
  let nextCursor = null;
  let loading = false;
  let loadingMore = false;
  let fetchSeq = 0;
  let waitingOnly = false;
  let newMsgOpen = false;
  /** @type {string} `"<line>\0<seat>"` */
  let newMsgTarget = "";
  let newMsgDeliverNow = false;
  /** @type {{ messageId: string, relayed: boolean, limitNotice: string | null } | null} */
  let newMsgSent = null;
  /** @type {string | null} */
  let newMsgError = null;

  /** @type {string | null} message ID whose inline reply box is currently open */
  let activeReplyId = null;
  let replyDeliverNow = false;
  /** @type {string | null} */
  let replyError = null;
  /** @type {Map<string, { messageId: string, line: string, seat: string, relayed: boolean, limitNotice: string | null }>} */
  const replySentByQuestion = new Map();

  /** @type {Set<string>} */
  const expandedFolds = new Set();
  /** @type {Set<string>} */
  const expandedItems = new Set();
  /** @type {Set<string>} */
  const seenQuestionIds = new Set();
  let questionsSeeded = false;
  /** @type {Set<string>} */
  const rulesRequestedLines = new Set();

  /** @param {string} line @param {string} seat */
  function seatObjectFor(line, seat) {
    if (line === page.line && page.status?.objects instanceof Map) {
      const direct = page.status.objects.get(seat);
      if (direct !== undefined) return { seatObj: direct, lineKnown: true };
    }
    const snap = page.allLines instanceof Map ? page.allLines.get(line) : undefined;
    if (snap?.objects instanceof Map) {
      return {
        seatObj: snap.objects.get(seat),
        lineKnown: snap.objects.size > 0 || line === page.line,
      };
    }
    return {
      seatObj: undefined,
      lineKnown:
        Array.isArray(page.lineOrder) &&
        page.lineOrder.length > 0 &&
        !page.lineOrder.includes(line),
    };
  }

  /** @param {string} line @param {string} seat */
  function ensureLineRules(line, seat) {
    if (!line || !seat || !page.connected) return;
    if (page.cannotAnswerByLine instanceof Map && page.cannotAnswerByLine.has(line)) return;
    if (rulesRequestedLines.has(line)) return;
    rulesRequestedLines.add(line);
    drawerCtrl.syncComposerRules(line, seat);
  }

  /** @param {readonly string[]} ids @param {"read" | "dismissed"} as */
  async function markMessages(ids, as) {
    const chunks = chunkMarkIds(ids);
    if (chunks.length === 0) return;
    for (const id of ids) {
      const cur = itemsById.get(id);
      if (cur !== undefined) {
        cur.read = true;
        if (as === "dismissed") cur.dismissed = true;
        cur.isWaitingQuestion = cur.mark === "question" && !cur.answered && !cur.dismissed;
      }
    }
    render();
    for (const chunk of chunks) {
      await deps.ask("person.mark", { message_ids: chunk, as });
    }
  }

  /** @param {{ initial?: boolean }} [opts] */
  async function refreshInbox(opts = {}) {
    if (!page.forYouSupported) return;
    const mySeq = ++fetchSeq;
    loading = true;
    render();
    const [waitRes, allRes] = await Promise.all([
      deps.ask("person.inbox", { waiting: true, limit: 50 }),
      deps.ask("person.inbox", { limit: 50 }),
    ]);
    if (mySeq !== fetchSeq) return;
    loading = false;
    if (!waitRes?.ok && !allRes?.ok) {
      render();
      return;
    }
    const waitPage = waitRes?.ok
      ? normalizePersonInboxPage(waitRes.result)
      : { items: [], next: null };
    const allPage = allRes?.ok
      ? normalizePersonInboxPage(allRes.result)
      : { items: [], next: null };

    itemsById.clear();
    for (const it of allPage.items) itemsById.set(it.id, it);
    for (const it of waitPage.items) itemsById.set(it.id, it);
    nextCursor = allPage.next;

    // Seed pre-existing questions on initial fetch; notify only for newly arrived waiting questions.
    const currentWaiting = [...itemsById.values()].filter((it) => it.isWaitingQuestion);
    if (!questionsSeeded || opts.initial === true) {
      for (const it of currentWaiting) seenQuestionIds.add(it.id);
      questionsSeeded = true;
    } else {
      for (const it of currentWaiting) {
        if (!seenQuestionIds.has(it.id)) {
          seenQuestionIds.add(it.id);
          deps.onNotifyQuestion?.(it);
        }
      }
    }
    render();
    deps.draw();
  }

  async function loadMore() {
    if (loadingMore || nextCursor === null || !page.forYouSupported) return;
    const cursor = nextCursor;
    const mySeq = fetchSeq;
    loadingMore = true;
    render();
    const r = await deps.ask("person.inbox", { limit: 50, before: cursor });
    if (mySeq !== fetchSeq) {
      loadingMore = false;
      return;
    }
    loadingMore = false;
    if (r?.ok) {
      const pg = normalizePersonInboxPage(r.result);
      for (const it of pg.items) itemsById.set(it.id, it);
      nextCursor = pg.next;
    }
    render();
  }

  /**
   * Builds the shared #707 composer widget for `(line, seat)` (used both for inline `reply_to`
   * replies and for `"New message"`). Preserves focus if re-rendered while not actively typing.
   * @param {{
   *   line: string,
   *   seat: string,
   *   replyTo: string | null,
   *   deliverNow: boolean,
   *   onDeliverChange: (isNow: boolean) => void,
   *   errorText: string | null,
   *   onSent: (res: { messageId: string | null, relayed: boolean, limitNotice: string | null }) => void,
   *   onError: (msg: string | null) => void,
   *   onCancel?: () => void,
   * }} cfg
   */
  function buildSharedComposer(cfg) {
    ensureLineRules(cfg.line, cfg.seat);
    const { seatObj, lineKnown } = seatObjectFor(cfg.line, cfg.seat);
    const cannotSet =
      page.cannotAnswerByLine instanceof Map ? page.cannotAnswerByLine.get(cfg.line) : null;
    const cannotAnswer = cannotSet instanceof Set && cannotSet.has(cfg.seat);
    const caveats = describeForYouSeatCaveats({
      line: cfg.line,
      seat: cfg.seat,
      seatObj,
      lineKnown,
      cannotAnswer,
    });
    const unavailable =
      page.sendingUnavailableReason !== null && page.sendingUnavailableReason !== undefined
        ? String(page.sendingUnavailableReason)
        : page.capabilities?.supportsApiV1 === false
          ? SENDING_UNAVAILABLE_MESSAGE
          : null;
    const sending = drawerCtrl.isSeatInFlight(cfg.line, cfg.seat);
    const disabled = unavailable !== null || sending;

    const form = doc.createElement("form");
    form.className = "fy-composer";
    form.dataset["fyComposeSeat"] = `${cfg.line}:${cfg.seat}`;

    for (const warnText of [
      caveats.seatGone,
      caveats.seatStopped,
      caveats.windowPrompt,
      caveats.cannotAnswer,
    ]) {
      if (warnText !== null) {
        const w = textElement(doc, "div", warnText, { className: "drawer-compose-warn" });
        w.setAttribute("role", "alert");
        form.append(w);
      }
    }
    if (caveats.permissionWait !== null) {
      form.append(
        textElement(doc, "p", caveats.permissionWait, { className: "drawer-compose-perm-note" }),
      );
    }

    const ta = doc.createElement("textarea");
    ta.className = "drawer-compose-input fy-compose-input";
    ta.rows = 2;
    ta.disabled = disabled;
    ta.placeholder =
      unavailable !== null
        ? unavailable
        : cfg.replyTo !== null
          ? `Reply to @${cfg.seat} on ${cfg.line}…`
          : `Message @${cfg.seat} on ${cfg.line}…`;
    ta.value = drawerCtrl.getSeatDraft(cfg.line, cfg.seat);

    const nowNote = textElement(doc, "p", cfg.deliverNow ? DELIVER_NOW_NOTE : "", {
      className: "drawer-compose-now-note",
    });
    nowNote.hidden = !cfg.deliverNow;

    const radioName = `fy-deliver-${cfg.replyTo ?? "new"}-${cfg.line}-${cfg.seat}`;
    const deliveryWrap = doc.createElement("div");
    deliveryWrap.className = "drawer-compose-delivery";
    deliveryWrap.setAttribute("role", "radiogroup");
    deliveryWrap.setAttribute("aria-label", "Delivery timing");

    const turnLbl = doc.createElement("label");
    turnLbl.className = "radio-inline";
    const turnInp = doc.createElement("input");
    turnInp.type = "radio";
    turnInp.name = radioName;
    turnInp.value = "turn";
    turnInp.checked = !cfg.deliverNow;
    turnInp.disabled = disabled;
    turnInp.addEventListener("change", () => {
      if (turnInp.checked) {
        cfg.onDeliverChange(false);
        nowNote.hidden = true;
        nowNote.textContent = "";
      }
    });
    turnLbl.append(turnInp, te(doc, "span", "When this turn ends"));

    const nowLbl = doc.createElement("label");
    nowLbl.className = "radio-inline";
    const nowInp = doc.createElement("input");
    nowInp.type = "radio";
    nowInp.name = radioName;
    nowInp.value = "now";
    nowInp.checked = cfg.deliverNow;
    nowInp.disabled = disabled;
    nowInp.addEventListener("change", () => {
      if (nowInp.checked) {
        cfg.onDeliverChange(true);
        nowNote.hidden = false;
        nowNote.textContent = DELIVER_NOW_NOTE;
      }
    });
    nowLbl.append(nowInp, te(doc, "span", "Now"));
    deliveryWrap.append(turnLbl, nowLbl);

    const sendBtn = doc.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn-gold sm fy-send-btn";
    sendBtn.disabled = disabled || ta.value.trim() === "";
    sendBtn.append(
      iconEl(doc, "send", { size: 11 }),
      te(doc, "span", sending ? "Sending…" : "Send"),
    );

    ta.addEventListener("input", () => {
      drawerCtrl.setSeatDraft(cfg.line, cfg.seat, ta.value);
      sendBtn.disabled = disabled || ta.value.trim() === "";
    });

    const hintEl = textElement(doc, "span", cfg.errorText ?? "", { className: "hint error" });
    hintEl.hidden = cfg.errorText === null || cfg.errorText === "";

    const foot = doc.createElement("div");
    foot.className = "drawer-compose-foot";
    const left = doc.createElement("div");
    left.className = "drawer-compose-left";
    left.append(deliveryWrap, hintEl);

    const right = doc.createElement("div");
    right.className = "dec-actions";
    if (caveats.windowPrompt !== null) {
      const enterBtn = doc.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-subtle sm";
      enterBtn.append(iconEl(doc, "terminal", { size: 11 }), te(doc, "span", "Enter session"));
      enterBtn.addEventListener("click", () => {
        void drawerCtrl.enterSeatAction(cfg.seat, cfg.line, enterBtn);
      });
      right.append(enterBtn);
    }
    if (cfg.onCancel !== undefined) {
      const cancelBtn = doc.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-subtle sm";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", cfg.onCancel);
      right.append(cancelBtn);
    }
    right.append(sendBtn);
    foot.append(left, right);

    form.append(ta, nowNote, foot);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (ta.value.trim() === "") return;
      cfg.onError(null);
      sendBtn.disabled = true;
      const res = await drawerCtrl.publishToSeat({
        line: cfg.line,
        seat: cfg.seat,
        deliverNow: nowInp.checked,
        replyTo: cfg.replyTo,
      });
      if (!res.ok) {
        cfg.onError(res.errorText);
        render();
        return;
      }
      cfg.onSent({
        messageId: res.messageId,
        relayed: res.relayed,
        limitNotice: res.limitNotice,
      });
      void refreshInbox();
    });
    return form;
  }

  function render() {
    if (!page.forYouSupported) {
      rootEl.hidden = true;
      rootEl.replaceChildren();
      return;
    }
    // Never destroy an actively focused textarea inside For you during background redraws.
    const activeEl = /** @type {{ tagName?: string, tag?: string } | null} */ (doc.activeElement);
    const activeTag = String(activeEl?.tagName ?? activeEl?.tag ?? "").toUpperCase();
    if (
      activeEl !== null &&
      typeof rootEl.contains === "function" &&
      rootEl.contains(/** @type {Node} */ (activeEl)) &&
      (activeTag === "TEXTAREA" || activeTag === "SELECT")
    ) {
      return;
    }

    rootEl.hidden = false;
    rootEl.replaceChildren();

    const counts = page.forYouCounts ?? { unread: 0, questions: 0 };
    const headWrap = doc.createElement("div");
    headWrap.className = "fy-head";

    const titleRow = doc.createElement("div");
    titleRow.className = "fy-title-row";
    const titleLeft = doc.createElement("div");
    titleLeft.className = "fy-title-left";
    titleLeft.append(
      te(doc, "strong", "For you", { className: "fy-title" }),
      ...(counts.questions > 0
        ? [te(doc, "span", `${counts.questions} waiting`, { className: "prio-tag is-p1" })]
        : []),
      ...(counts.unread > 0
        ? [te(doc, "span", `${counts.unread} unread`, { className: "badge-muted" })]
        : []),
    );

    const headActs = doc.createElement("div");
    headActs.className = "fy-head-acts";
    const filterBtn = doc.createElement("button");
    filterBtn.type = "button";
    filterBtn.id = "fy-filter-waiting-btn";
    filterBtn.className = `btn-subtle sm${waitingOnly ? " is-on" : ""}`;
    filterBtn.setAttribute("aria-pressed", String(waitingOnly));
    filterBtn.textContent = waitingOnly ? "Waiting only" : "All";
    filterBtn.title = "Toggle showing waiting questions only";
    filterBtn.addEventListener("click", () => {
      waitingOnly = !waitingOnly;
      render();
    });
    headActs.append(filterBtn);

    const unreadVisibleIds = [...itemsById.values()].filter((i) => !i.read).map((i) => i.id);
    if (unreadVisibleIds.length > 0) {
      const markAllBtn = doc.createElement("button");
      markAllBtn.type = "button";
      markAllBtn.id = "fy-mark-all-read-btn";
      markAllBtn.className = "btn-subtle sm";
      markAllBtn.textContent = "Mark read";
      markAllBtn.addEventListener("click", () => {
        void markMessages(unreadVisibleIds, "read");
      });
      headActs.append(markAllBtn);
    }

    const newMsgBtn = doc.createElement("button");
    newMsgBtn.type = "button";
    newMsgBtn.id = "fy-new-msg-btn";
    newMsgBtn.className = "btn-subtle sm";
    newMsgBtn.setAttribute("aria-expanded", String(newMsgOpen));
    newMsgBtn.append(iconEl(doc, "plus", { size: 10 }), te(doc, "span", "New message"));
    newMsgBtn.addEventListener("click", () => {
      newMsgOpen = !newMsgOpen;
      newMsgError = null;
      render();
    });
    headActs.append(newMsgBtn);
    titleRow.append(titleLeft, headActs);

    const disclaimer = textElement(doc, "p", FOR_YOU_DISCLAIMER, { className: "fy-disclaimer" });
    headWrap.append(titleRow, disclaimer);
    rootEl.append(headWrap);

    if (newMsgOpen) {
      const owned = collectOwnedSeatsAcrossLines(
        page.allLines instanceof Map ? page.allLines : new Map(),
        page.line,
        page.status?.objects instanceof Map ? page.status.objects : new Map(),
        page.me,
      );
      const box = doc.createElement("div");
      box.className = "fy-new-box";
      if (owned.length === 0) {
        box.append(
          textElement(doc, "p", "No seats of your own are declared yet.", { className: "hint" }),
        );
      } else {
        if (!owned.some((s) => s.key === newMsgTarget)) {
          newMsgTarget = owned[0]?.key ?? "";
        }
        const pickRow = doc.createElement("div");
        pickRow.className = "fy-seat-pick-row";
        const lbl = textElement(doc, "label", "To seat", { className: "fy-pick-lbl" });
        lbl.setAttribute("for", "fy-new-seat-select");
        const sel = doc.createElement("select");
        sel.id = "fy-new-seat-select";
        sel.className = "fy-seat-select";
        for (const s of owned) {
          const opt = doc.createElement("option");
          opt.value = s.key;
          opt.textContent = visible(`${s.line} · @${s.seat} (${s.state})`);
          opt.selected = s.key === newMsgTarget;
          sel.append(opt);
        }
        sel.addEventListener("change", () => {
          newMsgTarget = sel.value;
          newMsgDeliverNow = false;
          newMsgError = null;
          newMsgSent = null;
          render();
        });
        const openSeatBtn = doc.createElement("button");
        openSeatBtn.type = "button";
        openSeatBtn.className = "btn-subtle sm";
        openSeatBtn.textContent = "Open details";
        openSeatBtn.addEventListener("click", () => {
          const chosen = owned.find((s) => s.key === newMsgTarget);
          if (chosen !== undefined) drawerCtrl.openSeatDrawer(chosen.seat, { line: chosen.line });
        });
        pickRow.append(lbl, sel, openSeatBtn);
        box.append(pickRow);

        const chosen = owned.find((s) => s.key === newMsgTarget) ?? owned[0];
        if (chosen !== undefined) {
          if (newMsgSent !== null && newMsgSent.messageId !== null) {
            const out = drawerCtrl.getSentOutcome(
              newMsgSent.messageId,
              chosen.line,
              chosen.seat,
              newMsgSent.relayed,
            );
            box.append(
              textElement(doc, "p", newMsgSent.limitNotice ?? out.text, {
                className: `fy-sent-note${out.state === "refused" ? " is-error" : ""}`,
              }),
            );
          }
          box.append(
            buildSharedComposer({
              line: chosen.line,
              seat: chosen.seat,
              replyTo: null,
              deliverNow: newMsgDeliverNow,
              onDeliverChange: (v) => {
                newMsgDeliverNow = v;
              },
              errorText: newMsgError,
              onError: (err) => {
                newMsgError = err;
              },
              onSent: (res) => {
                newMsgDeliverNow = false;
                newMsgSent = res;
                render();
              },
              onCancel: () => {
                newMsgOpen = false;
                render();
              },
            }),
          );
        }
      }
      rootEl.append(box);
    }

    const groups = sortAndFoldForYouItems(itemsById.values(), { waitingOnly });
    if (groups.length === 0) {
      rootEl.append(
        textElement(
          doc,
          "p",
          loading
            ? "Loading messages…"
            : waitingOnly
              ? "No questions waiting for your answer."
              : "No messages from your sessions yet.",
          { className: "fy-empty hint" },
        ),
      );
      return;
    }

    const listEl = doc.createElement("div");
    listEl.className = "fy-list";

    /** @param {ForYouItem} item @param {boolean} isNested */
    const renderItemCard = (item, isNested) => {
      const card = doc.createElement("div");
      card.className = `fy-card${!item.read ? " is-unread" : ""}${item.isWaitingQuestion ? " is-waiting" : ""}${isNested ? " is-nested" : ""}`;
      card.dataset["forYouId"] = item.id;
      card.addEventListener("click", (e) => {
        const tgt = /** @type {Element | null} */ (e.target instanceof Element ? e.target : null);
        if (tgt !== null && tgt.closest("button, textarea, input, select, label, form") !== null) {
          return;
        }
        if (!item.read) void markMessages([item.id], "read");
      });

      const meta = doc.createElement("div");
      meta.className = "fy-card-meta";
      const leftMeta = doc.createElement("div");
      leftMeta.className = "fy-meta-left";
      if (!item.read) {
        const dot = doc.createElement("span");
        dot.className = "fy-unread-dot";
        dot.title = "Unread";
        leftMeta.append(dot);
      }
      leftMeta.append(te(doc, "span", item.line, { className: "tl-line-pill" }));
      const seatBtn = doc.createElement("button");
      seatBtn.type = "button";
      seatBtn.className = "tr-seat-tag";
      seatBtn.textContent = visible(`@${item.seat}`);
      seatBtn.title = visible(`Open @${item.seat} details (${item.line})`);
      seatBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!item.read) void markMessages([item.id], "read");
        drawerCtrl.openSeatDrawer(item.seat, { line: item.line });
      });
      leftMeta.append(seatBtn);

      if (item.mark === "question") {
        leftMeta.append(
          te(
            doc,
            "span",
            item.answered
              ? "Question · Answered"
              : item.dismissed
                ? "Question · No answer needed"
                : "Needs answer",
            { className: item.isWaitingQuestion ? "prio-tag is-p1" : "badge-muted" },
          ),
        );
      } else if (item.mark === "done") {
        leftMeta.append(te(doc, "span", "Done", { className: "badge-ok" }));
      } else if (item.mark === "progress") {
        leftMeta.append(te(doc, "span", "Progress", { className: "badge-muted" }));
      }

      const timeEl = te(doc, "span", `${clock(item.ts)} · ${agoText(item.ts)}`, {
        className: "tr-card-age",
      });
      meta.append(leftMeta, timeEl);
      card.append(meta);

      // Surface active in-window prompt caveat right on the item even before clicking Reply.
      const { seatObj } = seatObjectFor(item.line, item.seat);
      if (item.isWaitingQuestion && seatObj !== undefined && seatQuestion(seatObj) !== null) {
        card.append(
          textElement(
            doc,
            "p",
            `@${item.seat} also has an active prompt in its own session window — enter the session to answer that prompt.`,
            { className: "fy-window-caveat" },
          ),
        );
      }

      const isLong = item.body.length > 260 || item.body.split("\n").length > 5;
      const isExpanded =
        !isLong ||
        item.isWaitingQuestion ||
        activeReplyId === item.id ||
        expandedItems.has(item.id);
      const shownBody = isExpanded ? item.body : `${item.body.slice(0, 240).trimEnd()}…`;
      const bodyWrap = doc.createElement("div");
      bodyWrap.className = "fy-body-wrap";
      renderForYouMessageBody(doc, bodyWrap, shownBody, {
        line: item.line,
        seat: item.seat,
        openLinkConfirm: drawerCtrl.openLinkConfirm,
      });
      card.append(bodyWrap);

      // Show live delivery / non-delivery outcome if a reply was sent in this session (including
      // when an answer failed to arrive and `answered` flipped back to false!).
      const trackedReply = replySentByQuestion.get(item.id);
      if (trackedReply !== undefined) {
        const outcome = drawerCtrl.getSentOutcome(
          trackedReply.messageId,
          trackedReply.line,
          trackedReply.seat,
          trackedReply.relayed,
        );
        if (outcome.state === "refused" || !item.answered) {
          card.append(
            textElement(doc, "p", trackedReply.limitNotice ?? outcome.text, {
              className: `fy-sent-note${outcome.state === "refused" ? " is-error" : ""}`,
            }),
          );
        }
      }

      const acts = doc.createElement("div");
      acts.className = "fy-card-acts";
      if (isLong && !item.isWaitingQuestion && activeReplyId !== item.id) {
        const expBtn = doc.createElement("button");
        expBtn.type = "button";
        expBtn.className = "btn-subtle sm";
        expBtn.textContent = expandedItems.has(item.id) ? "Show less" : "Read full message";
        expBtn.addEventListener("click", () => {
          if (expandedItems.has(item.id)) expandedItems.delete(item.id);
          else {
            expandedItems.add(item.id);
            if (!item.read) void markMessages([item.id], "read");
          }
          render();
        });
        acts.append(expBtn);
      } else if (!item.read) {
        const readBtn = doc.createElement("button");
        readBtn.type = "button";
        readBtn.className = "btn-subtle sm";
        readBtn.textContent = "Mark read";
        readBtn.addEventListener("click", () => {
          void markMessages([item.id], "read");
        });
        acts.append(readBtn);
      }

      const replyBtn = doc.createElement("button");
      replyBtn.type = "button";
      replyBtn.className = `${item.isWaitingQuestion ? "btn-gold sm" : "btn-subtle sm"} fy-reply-btn`;
      replyBtn.append(
        iconEl(doc, "send", { size: 10 }),
        te(doc, "span", activeReplyId === item.id ? "Close reply" : "Reply"),
      );
      replyBtn.addEventListener("click", () => {
        if (activeReplyId === item.id) {
          activeReplyId = null;
          replyError = null;
        } else {
          activeReplyId = item.id;
          replyDeliverNow = false;
          replyError = null;
          if (!item.read) void markMessages([item.id], "read");
        }
        render();
      });
      acts.append(replyBtn);

      if (item.isWaitingQuestion) {
        const dismissBtn = doc.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "btn-subtle sm fy-dismiss-btn";
        dismissBtn.textContent = "No answer needed";
        dismissBtn.addEventListener("click", () => {
          if (activeReplyId === item.id) activeReplyId = null;
          void markMessages([item.id], "dismissed");
        });
        acts.append(dismissBtn);
      }
      card.append(acts);

      // Inline reply composer: keeps the full original message directly above/beside while writing.
      if (activeReplyId === item.id) {
        card.append(
          buildSharedComposer({
            line: item.line,
            seat: item.seat,
            replyTo: item.id,
            deliverNow: replyDeliverNow,
            onDeliverChange: (v) => {
              replyDeliverNow = v;
            },
            errorText: replyError,
            onError: (err) => {
              replyError = err;
            },
            onSent: (res) => {
              if (res.messageId !== null) {
                replySentByQuestion.set(item.id, {
                  messageId: res.messageId,
                  line: item.line,
                  seat: item.seat,
                  relayed: res.relayed,
                  limitNotice: res.limitNotice,
                });
              }
              activeReplyId = null;
              replyDeliverNow = false;
              render();
            },
            onCancel: () => {
              activeReplyId = null;
              replyError = null;
              render();
            },
          }),
        );
      }

      return card;
    };

    for (const grp of groups) {
      const grpWrap = doc.createElement("div");
      grpWrap.className = "fy-fold-group";
      grpWrap.append(renderItemCard(grp.lead, false));
      if (grp.extra.length > 0) {
        const foldOpen = expandedFolds.has(grp.key);
        const foldBtn = doc.createElement("button");
        foldBtn.type = "button";
        foldBtn.className = "fy-fold-toggle";
        foldBtn.setAttribute("aria-expanded", String(foldOpen));
        const unreadExtra = grp.extra.filter((e) => !e.read).length;
        foldBtn.textContent = foldOpen
          ? `Hide ${grp.extra.length} consecutive from @${grp.seat}`
          : `+${grp.extra.length} more from @${grp.seat}${unreadExtra > 0 ? ` (${unreadExtra} unread)` : ""}`;
        foldBtn.addEventListener("click", () => {
          if (expandedFolds.has(grp.key)) {
            expandedFolds.delete(grp.key);
          } else {
            expandedFolds.add(grp.key);
            const extraUnread = grp.extra.filter((e) => !e.read).map((e) => e.id);
            if (extraUnread.length > 0) void markMessages(extraUnread, "read");
          }
          render();
        });
        grpWrap.append(foldBtn);
        if (foldOpen) {
          for (const ex of grp.extra) grpWrap.append(renderItemCard(ex, true));
        }
      }
      listEl.append(grpWrap);
    }
    rootEl.append(listEl);

    if (nextCursor !== null && !waitingOnly) {
      const moreWrap = doc.createElement("div");
      moreWrap.className = "fy-more-row";
      const moreBtn = doc.createElement("button");
      moreBtn.type = "button";
      moreBtn.id = "fy-load-more-btn";
      moreBtn.className = "btn-subtle sm";
      moreBtn.disabled = loadingMore;
      moreBtn.textContent = loadingMore ? "Loading…" : "Load older messages";
      moreBtn.addEventListener("click", () => void loadMore());
      moreWrap.append(moreBtn);
      rootEl.append(moreWrap);
    }
  }

  return {
    element: rootEl,
    refreshInbox,
    loadMore,
    markMessages,
    render,
  };
}
