// "For you" list across all lines (decision 0055, spec §4.13 & §4.14, #715):
//   - Reads `person.inbox` (`waiting: true` + newest page, paginated via `before: next`) and marks
//     messages via `person.mark` (`as: "read" | "dismissed"`, at most 100 IDs per request).
//   - Driven strictly by `board.follow`'s `for_you: { unread, questions }` result and events
//     (hidden when `for_you` is `null` on an older local process; zero extra `log.follow` streams).
//   - Waiting `question`s come first (oldest first) and are NEVER folded; remaining messages
//     follow newest first and fold consecutive messages from the same `(line, seat)`.
//   - Renders plain text with 0048 safe HTTPS link confirmation only (exact host shown alone on
//     each chip; full URL & path in confirmation; never truncates a URL across the 240-char cut),
//     clearly separated from verified proposals/joins and terminal prompts.
//   - Reuses the single shared #707 composer (`drawerCtrl.publishToSeat`), keeping inline reply
//     drafts isolated by `message.id` while `"New message"` shares per-seat drafts with the drawer.

import { seatStateLabel, te } from "./canvas-shared.js";
import { describeReplyBlocked } from "./capabilities.js";
import {
  normalizeAlsoTo,
  normalizePartsCount,
  renderMessageExtras,
  shouldSendOnComposeKeydown,
} from "./drawer-compose.js";
import {
  formatSeatAddressFirst,
  formatSeatHeading,
  hostCapabilities,
  isForeignSeat,
  isSeat,
  seatDisplayInfo,
  stateClass,
} from "./graph.js";
import { getLanguage, ours } from "./i18n.js";
import { iconEl } from "./icons.js";
import { watchSeat } from "./same-seat.js";
import { quoted, textElement, visible } from "./text.js";
import { agoText, clock, parseLinks } from "./threads.js";
import { t as say } from "./words-foryou.js";
import { t as saySeat } from "./words-seat.js";

export const FOR_YOU_DISCLAIMER = "Written by your sessions — not verified by batolin.";
export const FOR_YOU_MARK_MAX = 100;
export const NOT_DELIVERED_SHOWN_DEFAULT = 3;
export const NOT_DELIVERED_TEXT_MAX = 60;
export const NOT_DELIVERED_REASONS = /** @type {const} */ ({
  seat_gone: "the seat is no more",
  too_long: "it waited too long",
  not_allowed: "the line's rules do not allow it any more",
  left: "this computer left the line before it was sent",
  refused: "the hub, or the other computer, did not take it",
});

const WIRE_NAME_RE = /^[a-z0-9_-]{1,64}$/;
const ND_MINUTE_MS = 60_000;
const ND_HOUR_MS = 60 * ND_MINUTE_MS;
const ND_DAY_MS = 24 * ND_HOUR_MS;
export const NOT_DELIVERED_WINDOW_MS = ND_DAY_MS;

/** @param {string} why @returns {string | null} */
function notDeliveredReasonText(why) {
  switch (why) {
    case "seat_gone":
      return say("forYou.ndReasonSeatGone");
    case "too_long":
      return say("forYou.ndReasonTooLong");
    case "not_allowed":
      return say("forYou.ndReasonNotAllowed");
    case "left":
      return say("forYou.ndReasonLeft");
    case "refused":
      return say("forYou.ndReasonRefused");
    default:
      return null;
  }
}

/** @param {unknown} value @returns {value is string} */
function isValidWireName(value) {
  return typeof value === "string" && WIRE_NAME_RE.test(value);
}

/**
 * Formats the first line of an undelivered message body (at most 60 code points, control/bidi
 * characters made visible, and wrapped via `quoted` so embedded quotes cannot close early).
 * @param {unknown} body
 * @returns {string}
 */
export function formatNotDeliveredFirstLine(body) {
  const first = visible(
    String(body ?? "")
      .trim()
      .split(/\r?\n/, 1)[0] ?? "",
  );
  const chars = [...first];
  const clipped =
    chars.length > NOT_DELIVERED_TEXT_MAX
      ? `${chars.slice(0, NOT_DELIVERED_TEXT_MAX - 1).join("")}…`
      : first;
  return quoted(clipped);
}

/**
 * Formats elapsed duration since `writtenIso` using the same two-figure scale as `batolin status`
 * (`1.5 s`, `12 s`, `3 min`, `2 h`, `1 d`).
 * @param {unknown} writtenIso
 * @param {number} [nowMs]
 * @returns {string}
 */
export function formatNotDeliveredAge(writtenIso, nowMs = Date.now()) {
  const writtenMs = Date.parse(String(writtenIso ?? ""));
  if (Number.isNaN(writtenMs)) return "";
  const ms = Math.max(0, nowMs - writtenMs);
  if (ms < 9_950) return say("forYou.ageSeconds", { count: Math.round(ms / 100) / 10 });
  if (ms < 59_500) return say("forYou.ageSeconds", { count: Math.round(ms / 1000) });
  if (ms < 59.5 * ND_MINUTE_MS) {
    return say("forYou.ageMinutes", { count: Math.round(ms / ND_MINUTE_MS) });
  }
  if (ms < 47.5 * ND_HOUR_MS) return say("forYou.ageHours", { count: Math.round(ms / ND_HOUR_MS) });
  return say("forYou.ageDays", { count: Math.round(ms / ND_DAY_MS) });
}

/**
 * @typedef {{
 *   messageId: string,
 *   line: string,
 *   seat: string,
 *   written: string,
 *   writtenMs: number,
 *   at: string,
 *   atMs: number | null,
 *   why: string,
 *   whyText: string | null,
 *   body: string,
 *   snippet: string,
 * }} NormalizedNotDeliveredItem
 */

/**
 * Validates and normalizes `local.status.not_delivered` (#996), mirroring `cli/not-delivered.ts`:
 *   - Returns `{ count: 0, messages: [] }` when missing, malformed, or empty (including on older
 *     local processes that do not expose `not_delivered`).
 *   - Drops entries whose `at` timestamp aged past the 24-hour window (`atMs < nowMs - 24h`) and
 *     lowers `count` with them so a long-open page never keeps showing stale items.
 *   - Preserves rows with an unknown `why` from a newer local process (`whyText: null`).
 * @param {unknown} raw
 * @param {number} [nowMs]
 * @returns {{ count: number, messages: NormalizedNotDeliveredItem[] }}
 */
export function normalizeLocalNotDelivered(raw, nowMs = Date.now()) {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return { count: 0, messages: [] };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const count = obj["count"];
  const rawMessages = obj["messages"];
  if (
    !Array.isArray(rawMessages) ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count <= 0
  ) {
    return { count: 0, messages: [] };
  }
  const cutoffMs = nowMs - NOT_DELIVERED_WINDOW_MS;
  let expiredCount = 0;
  /** @type {NormalizedNotDeliveredItem[]} */
  const messages = [];
  for (const entry of rawMessages) {
    if (entry === null || typeof entry !== "object") continue;
    const rec = /** @type {Record<string, unknown>} */ (entry);
    const line = rec["line"];
    const seat = rec["seat"];
    const written = typeof rec["written"] === "string" ? rec["written"] : "";
    const writtenMs = Date.parse(written);
    if (!isValidWireName(line) || !isValidWireName(seat) || Number.isNaN(writtenMs)) continue;
    const messageId = typeof rec["message_id"] === "string" ? rec["message_id"] : "";
    const rawAt = typeof rec["at"] === "string" ? rec["at"] : "";
    const parsedAtMs = rawAt !== "" ? Date.parse(rawAt) : Number.NaN;
    const atMs = Number.isNaN(parsedAtMs) ? null : parsedAtMs;
    const at = atMs !== null ? rawAt : "";
    if (atMs !== null && atMs < cutoffMs) {
      expiredCount += 1;
      continue;
    }
    const why = typeof rec["why"] === "string" ? rec["why"] : "";
    const whyText = notDeliveredReasonText(why);
    const body = typeof rec["body"] === "string" ? rec["body"] : "";
    messages.push({
      messageId,
      line,
      seat,
      written,
      writtenMs,
      at,
      atMs,
      why,
      whyText,
      body,
      snippet: formatNotDeliveredFirstLine(body),
    });
  }
  if (messages.length === 0) return { count: 0, messages: [] };
  // `local.status.not_delivered.messages` holds the newest entries by `at`; once any listed entry
  // ages past 24 hours, every older omitted overflow entry has aged out too.
  const activeCount = expiredCount > 0 ? messages.length : Math.max(count, messages.length);
  return { count: activeCount, messages };
}

/**
 * Merges only `not_delivered` into `prevRaw` so an asynchronous `local.status` reply never
 * overwrites fresher fields delivered by `local.follow` (such as `left_lines` or `ending_lines`).
 * @param {Record<string, unknown> | null | undefined} prevRaw
 * @param {unknown} nextNotDelivered
 * @returns {Record<string, unknown>}
 */
export function mergeLocalNotDelivered(prevRaw, nextNotDelivered) {
  const base =
    prevRaw !== null && prevRaw !== undefined && typeof prevRaw === "object" ? { ...prevRaw } : {};
  if (nextNotDelivered === undefined) {
    delete base["not_delivered"];
  } else {
    base["not_delivered"] = nextNotDelivered;
  }
  return base;
}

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
 *   parts?: unknown[],
 *   parts_count?: number,
 *   also_to?: string[],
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
      ...(Array.isArray(msg["parts"]) ? { parts: msg["parts"] } : {}),
      ...(typeof msg["parts_count"] === "number" ? { parts_count: msg["parts_count"] } : {}),
      ...(Array.isArray(msg["also_to"]) ? { also_to: normalizeAlsoTo(msg["also_to"]) } : {}),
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
 *      oldest first (`先来的在前`) so the longest-waiting question is answered first, and are
 *      never folded so every unanswered question stands directly visible.
 *   2. All other messages follow ordered newest first (`其余按时间，新的在前`).
 *   3. Within the non-waiting section, consecutive messages from the same `(line, seat)` fold together.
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

  /** @type {ForYouFoldGroup[]} */
  const waitingGroups = waiting.map((item) => ({
    key: `w:${item.id}`,
    line: item.line,
    seat: item.seat,
    lead: item,
    extra: [],
    all: [item],
    isWaitingSection: true,
    unreadIds: item.read ? [] : [item.id],
  }));

  /**
   * @param {ForYouItem[]} list
   * @returns {ForYouFoldGroup[]}
   */
  const foldRest = (list) => {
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
          key: `r:${item.id}`,
          line: item.line,
          seat: item.seat,
          lead: item,
          extra: [],
          all: [item],
          isWaitingSection: false,
          unreadIds: item.read ? [] : [item.id],
        });
      }
    }
    return groups;
  };

  return [...waitingGroups, ...foldRest(rest)];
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
    title: say("forYou.notifyTitle", { seat }),
    body: say("forYou.notifyBody", { line }),
  };
}

/**
 * Returns true strictly when `seatObj.signals.question` is non-null (spec §4.13: an active prompt
 * inside the session's own window that a batolin message cannot answer).
 * @param {Record<string, unknown> | undefined} seatObj
 * @returns {boolean}
 */
export function hasInWindowPrompt(seatObj) {
  if (seatObj === undefined || seatObj === null || typeof seatObj !== "object") return false;
  const sig = /** @type {Record<string, unknown> | undefined} */ (seatObj["signals"]);
  if (sig === undefined || sig === null || typeof sig !== "object") return false;
  return sig["question"] !== null && sig["question"] !== undefined;
}

/**
 * Computes pre-send caveats for replying or writing to `(line, seat)` from `"For you"` (spec §4.13):
 *   - Seat gone from `line`
 *   - Seat stopped without `waiting_for_message` wake-up
 *   - Seat currently paused on an in-window prompt (`signals.question !== null`)
 *   - Seat waiting on tool permission (`PERMISSION_WAIT_NOTE`, suppressed when `windowPrompt` already warns)
 *   - Line rules `cannot_answer` (`CANNOT_ANSWER_WARNING`)
 * @param {{
 *   line: string,
 *   seat: string,
 *   seatObj: Record<string, unknown> | undefined,
 *   lineKnown: boolean,
 *   cannotAnswer: boolean,
 *   replyBlockedCause?: string | null,
 * }} input
 * @returns {{
 *   seatGone: string | null,
 *   seatStopped: string | null,
 *   windowPrompt: string | null,
 *   permissionWait: string | null,
 *   replyBlocked: string | null,
 *   cannotAnswer: string | null,
 * }}
 */
export function describeForYouSeatCaveats(input) {
  const { line, seat, seatObj, lineKnown, cannotAnswer } = input;
  if (lineKnown && seatObj === undefined) {
    return {
      seatGone: say("forYou.caveatSeatGone", { seat, line }),
      seatStopped: null,
      windowPrompt: null,
      permissionWait: null,
      replyBlocked: null,
      cannotAnswer: cannotAnswer ? saySeat("cap.cannotAnswerWarning") : null,
    };
  }
  const state = seatObj?.["state"];
  const isStopped = state === "stopped" || (seatObj !== undefined && seatObj["instance"] === null);
  const launcherCode = /** @type {{ code?: unknown } | null | undefined} */ (seatObj?.["launcher"])
    ?.code;
  const seatStopped =
    seatObj !== undefined && isStopped && launcherCode !== "waiting_for_message"
      ? say("forYou.caveatSeatStopped", { seat })
      : null;
  const att = /** @type {{ kind?: unknown } | undefined} */ (seatObj?.["attention"]);
  const windowPrompt = hasInWindowPrompt(seatObj)
    ? say("forYou.caveatWindowPrompt", { seat })
    : null;
  const permissionWait =
    windowPrompt === null && att?.kind === "permission" ? saySeat("cap.permissionWaitNote") : null;
  const rb = describeReplyBlocked(seatObj?.["reply_blocked"], {
    cause: input.replyBlockedCause ?? null,
  });
  return {
    seatGone: null,
    seatStopped,
    windowPrompt,
    permissionWait,
    replyBlocked: rb !== null ? rb.fullText : null,
    cannotAnswer: cannotAnswer ? saySeat("cap.cannotAnswerWarning") : null,
  };
}

/**
 * Collects all seats owned by `me` across all followed lines for `"New message"` in `"For you"`,
 * placing seats of `activeLine` first. Never includes foreign collaborators' seats or sources.
 * @param {Map<string, { objects?: Map<string, Record<string, unknown>> }>} allLines
 * @param {string | null} activeLine
 * @param {Map<string, Record<string, unknown>>} activeObjects
 * @param {string} me
 * @param {string | null} [localDevice]
 * @returns {{ key: string, line: string, seat: string, state: string }[]}
 */
export function collectOwnedSeatsAcrossLines(
  allLines,
  activeLine,
  activeObjects,
  me,
  localDevice = null,
) {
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
      if (isForeignSeat(o, me, localDevice)) continue;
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
  return [...found.values()].sort(
    (a, b) =>
      (a.line === activeLine ? 0 : 1) - (b.line === activeLine ? 0 : 1) ||
      cmpAsc(a.line, b.line) ||
      cmpAsc(a.seat, b.seat),
  );
}

/**
 * Renders `fullBody` strictly as plain text with 0048-validated HTTPS link chips that show the
 * exact host alone (decision 0048; full address & path in the confirmation sheet). Parses links on
 * the complete text before applying `opts.maxChars`, leaving any link that crosses the cut as plain
 * text so a truncated URL never opens a wrong address.
 * @param {Document} doc
 * @param {HTMLElement} host
 * @param {string} fullBody
 * @param {{
 *   line: string,
 *   seat: string,
 *   openLinkConfirm?: (lk: { url: string, host: string, label: string }, src: { seat: string, line: string, title: string | null }) => void,
 * }} ctx
 * @param {{ maxChars?: number | null }} [opts]
 */
export function renderForYouMessageBody(doc, host, fullBody, ctx, opts = {}) {
  host.replaceChildren();
  const maxChars =
    typeof opts.maxChars === "number" && Number.isFinite(opts.maxChars) && opts.maxChars > 0
      ? Math.floor(opts.maxChars)
      : null;
  const isTruncated = maxChars !== null && fullBody.length > maxChars;
  const safeLinks = parseLinks(fullBody);
  if (safeLinks.length === 0 || ctx.openLinkConfirm === undefined) {
    const shown = isTruncated ? `${fullBody.slice(0, maxChars).trimEnd()}…` : fullBody;
    host.append(textElement(doc, "p", shown, { className: "fy-body-text", multiline: true }));
    return;
  }
  const limit = isTruncated ? maxChars : fullBody.length;
  const p = doc.createElement("p");
  p.className = "fy-body-text";
  let cursor = 0;
  let appendedEllipsis = false;
  for (const lk of safeLinks) {
    const idx = fullBody.indexOf(lk.url, cursor);
    if (idx < 0) continue;
    if (idx >= limit) break;
    if (idx > cursor) {
      p.append(doc.createTextNode(visible(fullBody.slice(cursor, idx), { multiline: true })));
    }
    if (idx + lk.url.length > limit) {
      // Link crosses the preview cut: leave the clipped prefix as plain text rather than a broken URL.
      p.append(
        doc.createTextNode(
          visible(`${fullBody.slice(idx, limit).trimEnd()}…`, { multiline: true }),
        ),
      );
      cursor = limit;
      appendedEllipsis = true;
      break;
    }
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "dec-ref-chip safe-link-btn fy-safe-link";
    btn.setAttribute("data-safe-link-host", lk.host);
    btn.title = visible(lk.url);
    btn.append(
      iconEl(doc, "external-arrow", { size: 10 }),
      te(doc, "span", lk.host, { className: "safe-link-host" }),
    );
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.openLinkConfirm?.(lk, {
        seat: ctx.seat,
        line: ctx.line,
        title: say("forYou.linkSourceTitle"),
      });
    });
    p.append(btn);
    cursor = idx + lk.url.length;
  }
  if (cursor < limit) {
    const tail = isTruncated
      ? `${fullBody.slice(cursor, limit).trimEnd()}…`
      : fullBody.slice(cursor);
    p.append(doc.createTextNode(visible(tail, { multiline: true })));
    if (isTruncated) appendedEllipsis = true;
  } else if (isTruncated && !appendedEllipsis) {
    p.append(doc.createTextNode("…"));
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
 *     isTurnEndedWithoutAnswer?: (messageId: string, line: string | null, seat: string, opts?: { isMultiRecipient?: boolean, extraReplies?: Iterable<{ id?: string | null, replyTo?: string | null, seat?: string | null }> | null }) => boolean,
 *     refreshLineSentEvents?: (line: string | null) => Promise<boolean>,
 *     refreshSentOutcome?: (messageId: string, line: string | null, seat: string, relayed: boolean, opts?: { skipLineEvents?: boolean }) => Promise<{ state: string, text: string }>,
 *     publishToSeat: (opts: { line: string | null, seat: string | null, body?: string, deliverNow?: boolean, replyTo?: string | null }) => Promise<{ ok: boolean, messageId: string | null, relayed: boolean, limitNotice: string | null, errorText: string | null }>,
 *     openLinkConfirm: (lk: { url: string, host: string, label: string }, src: { seat: string, line: string, title: string | null }) => void,
 *     openSeatDrawer: (seat: string, opts?: { line?: string, tab?: "overview" | "transcript" }) => void,
 *     enterSeatAction: (seat: string, line: string, btn: HTMLButtonElement) => Promise<void> | void,
 *   },
 *   maxWaitingPages?: number,
 *   sentPollMs?: number,
 *   sentPollMaxMs?: number,
 *   now?: () => number,
 *   onNotifyQuestion?: (item: ForYouItem) => void,
 *   onNotDelivered?: (nextNotDelivered: unknown) => void,
 *   draw: () => void,
 * }} deps
 */
export function createForYouController(deps) {
  const doc = deps.doc ?? document;
  const { page, drawerCtrl } = deps;
  const nowFn = deps.now ?? Date.now;
  const maxWaitingPages = Math.max(1, deps.maxWaitingPages ?? 20);
  const SENT_POLL_MIN_MS = Math.max(10, deps.sentPollMs ?? 1500);
  const SENT_POLL_MAX_MS = Math.max(SENT_POLL_MIN_MS, deps.sentPollMaxMs ?? 30_000);
  /** Covers spec §4.6's 2-minute max turn hold (`1.5+3+6+12+24+30+30+30s`), then yields to `board.follow` status events. */
  const MAX_OUTCOME_POLL_ATTEMPTS = 8;
  const rootEl = doc.createElement("section");
  rootEl.id = "for-you-sec";
  rootEl.className = "tr-foryou-sec";

  /** @type {Map<string, ForYouItem>} */
  const itemsById = new Map();
  let threadDecisionRev = 1;
  /** @type {{ rev: number, waitingIds: Set<string>, resolvedIds: Set<string>, lineStamps: Map<string, string> } | null} */
  let cachedThreadDecision = null;
  function bumpItemsRev() {
    threadDecisionRev += 1;
    cachedThreadDecision = null;
  }
  /** @type {string | null} */
  let nextCursor = null;
  let loadedOlderPages = false;
  let unshownWaitingCount = 0;
  let loading = false;
  let loadingMore = false;
  let fetchSeq = 0;
  let waitingOnly = false;
  let newMsgOpen = false;
  /** @type {string} `"<line>\0<seat>"` or `""` when not yet chosen */
  let newMsgTarget = "";
  let newMsgDeliverNow = false;
  /** @type {{ messageId: string, line: string, seat: string, relayed: boolean, limitNotice: string | null } | null} */
  let newMsgSent = null;
  /** @type {string | null} */
  let newMsgError = null;

  /** @type {string | null} message ID whose inline reply box is currently open */
  let activeReplyId = null;
  let replyDeliverNow = false;
  /** @type {string | null} */
  let replyError = null;
  /** @type {Map<string, string>} reply drafts isolated per `message.id` */
  const replyDraftsByMessageId = new Map();
  /** @type {Map<string, { messageId: string, line: string, seat: string, relayed: boolean, limitNotice: string | null }>} */
  const replySentByQuestion = new Map();
  /** @type {Set<string>} tracks one-shot `log.query` checks per `(messageId, answeredState)` */
  const queriedLogStates = new Set();
  /** @type {Map<string, string>} last observed seat status signature for pending sent messages */
  const lastSeatStatusByMsg = new Map();
  /** @type {Map<string, HTMLElement>} mounted `.fy-sent-note` elements keyed by `messageId` */
  const mountedSentNotes = new Map();
  let outcomePollSeq = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let outcomePollTimer = null;
  let outcomePollInFlight = false;
  let outcomePollQueued = false;
  let outcomePollDelayMs = SENT_POLL_MIN_MS;
  let outcomePollAttempts = 0;

  /** @param {string} state */
  function isOutcomeSettled(state) {
    return state === "handed" || state === "taken" || state === "refused";
  }

  function stopOutcomePoll() {
    outcomePollSeq += 1;
    outcomePollQueued = false;
    outcomePollAttempts = 0;
    if (outcomePollTimer !== null) {
      clearTimeout(outcomePollTimer);
      outcomePollTimer = null;
    }
  }

  /**
   * Checks whether `(messageId, line, seat)` ended its turn without a `reply_to` answer, also
   * considering `"For you"` inbox items on `line` (#780).
   * @param {string} messageId
   * @param {string} line
   * @param {string} seat
   * @returns {boolean}
   */
  function isSentTurnEnded(messageId, line, seat) {
    if (typeof drawerCtrl.isTurnEndedWithoutAnswer !== "function") return false;
    /** @type {{ id: string, replyTo: string | null, seat: string }[]} */
    const extraReplies = [];
    for (const fy of itemsById.values()) {
      if (fy.line === line && fy.replyTo !== null) {
        extraReplies.push({ id: fy.id, replyTo: fy.replyTo, seat: fy.seat });
      }
    }
    return drawerCtrl.isTurnEndedWithoutAnswer(messageId, line, seat, { extraReplies });
  }

  /**
   * Refreshes `log.query` once on `line` when a message sent from `"For you"` to a seat on another
   * line (`line !== page.line`) sees that seat become `"idle"` via `board.follow`, so `turn_ended`
   * appears without switching the active board line (#780).
   * @param {string} messageId
   * @param {string} line
   * @param {string} seat
   */
  function maybeRefreshCrossLineTurnEnded(messageId, line, seat) {
    if (
      messageId === "" ||
      line === "" ||
      line === page.line ||
      typeof drawerCtrl.refreshLineSentEvents !== "function"
    ) {
      return;
    }
    const { seatObj } = seatObjectFor(line, seat);
    if (seatObj?.["state"] !== "idle") return;
    const idleKey = `idle:${messageId}:${String(seatObj["since"] ?? "idle")}`;
    if (queriedLogStates.has(idleKey)) return;
    queriedLogStates.add(idleKey);
    void drawerCtrl.refreshLineSentEvents(line);
  }

  /**
   * Builds the quiet clickable `"Its turn ended, with no answer here."` action button opening
   * `seat`'s Conversation (`seat.transcript.follow`) tab (#780).
   * @param {string} messageId
   * @param {string} line
   * @param {string} seat
   * @returns {HTMLButtonElement}
   */
  function buildTurnEndedButton(messageId, line, seat) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "msg-turn-ended fy-turn-ended";
    btn.setAttribute("data-turn-ended-for", messageId);
    btn.setAttribute("data-turn-ended-seat", seat);
    btn.append(
      iconEl(doc, "transcript", { size: 11 }),
      te(doc, "span", saySeat("cap.turnEndedNoAnswer")),
    );
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      drawerCtrl.openSeatDrawer(seat, { line, tab: "transcript" });
    });
    return btn;
  }

  /** @type {Set<string>} */
  const expandedFolds = new Set();
  /** @type {Set<string>} */
  const expandedItems = new Set();
  let ndExpanded = false;
  let ndRefreshing = false;
  let ndRefreshQueued = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let ndRefreshTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let ndExpiryTimer = null;
  let ndExpiryTargetMs = 0;
  /** @type {Set<string>} */
  const seenQuestionIds = new Set();
  let questionsSeeded = false;
  /** @type {Set<string>} */
  const rulesRequestedLines = new Set();
  let lastRenderSig = "";
  /**
   * The seat each draft is written to, as it was when its box was opened (same-seat.js): kept as
   * long as the draft, by the question answered or the seat written to.
   * @type {Map<string, { line: string, seat: string, watch: ReturnType<typeof watchSeat>, draft: () => string, told: number }>}
   */
  const watches = new Map();
  /**
   * The boxes shown now, by the same keys: what to do when their seat was looked at again.
   * @type {Map<string, () => void>}
   */
  const shownBoxes = new Map();

  /**
   * Collects cross-line or relayed sent messages in `"For you"` whose delivery outcome has not yet
   * reached a terminal state (`handed`, `taken`, or `refused`, #742).
   * @returns {{ messageId: string, line: string, seat: string, relayed: boolean, limitNotice: string | null }[]}
   */
  function collectPendingTrackedOutcomes() {
    /** @type {{ messageId: string, line: string, seat: string, relayed: boolean, limitNotice: string | null }[]} */
    const out = [];
    if (
      newMsgOpen &&
      newMsgSent !== null &&
      newMsgSent.messageId !== "" &&
      newMsgSent.line !== "" &&
      (newMsgSent.line !== page.line || newMsgSent.relayed)
    ) {
      const cur = drawerCtrl.getSentOutcome(
        newMsgSent.messageId,
        newMsgSent.line,
        newMsgSent.seat,
        newMsgSent.relayed,
      );
      if (!isOutcomeSettled(cur.state)) {
        out.push(newMsgSent);
      }
    }
    for (const [qId, tracked] of replySentByQuestion.entries()) {
      if (
        tracked.messageId === "" ||
        tracked.line === "" ||
        (tracked.line === page.line && !tracked.relayed)
      ) {
        continue;
      }
      const qItem = itemsById.get(qId);
      if (!tracked.relayed && qItem?.answered === true) continue;
      const cur = drawerCtrl.getSentOutcome(
        tracked.messageId,
        tracked.line,
        tracked.seat,
        tracked.relayed,
      );
      if (!isOutcomeSettled(cur.state)) {
        out.push(tracked);
      }
    }
    return out;
  }

  /**
   * Computes a compact status signature for `(line, seat)` so `board.follow` updates on another
   * line immediately trigger an outcome lookup without waiting for the next poll tick (#742).
   * @param {string} line
   * @param {string} seat
   */
  function seatOutcomeStatusSig(line, seat) {
    const { seatObj } = seatObjectFor(line, seat);
    if (seatObj === undefined) return "gone";
    return `${String(seatObj["state"] ?? "")}:${String(seatObj["since"] ?? "")}:${String(seatObj["undelivered"] ?? "")}:${String(seatObj["unconfirmed"] ?? "")}`;
  }

  /**
   * Updates mounted `.fy-sent-note` elements in place when focus is inside a composer control so
   * live outcome changes remain visible without disturbing active typing (#742).
   */
  function syncMountedSentNotesInPlace() {
    for (const [msgId, elNote] of mountedSentNotes.entries()) {
      const tracked =
        newMsgSent?.messageId === msgId
          ? newMsgSent
          : [...replySentByQuestion.values()].find((r) => r.messageId === msgId);
      if (tracked === undefined) continue;
      const out = drawerCtrl.getSentOutcome(
        tracked.messageId,
        tracked.line,
        tracked.seat,
        tracked.relayed,
      );
      const nextText = visible(tracked.limitNotice ?? out.text);
      const nextCls = `fy-sent-note${out.state === "refused" ? " is-error" : ""}`;
      if (elNote.textContent !== nextText) elNote.textContent = nextText;
      if (elNote.className !== nextCls) elNote.className = nextCls;
    }
  }

  /**
   * Refreshes `log.query` (for other lines) and `msg.sent` (for relayed/remote seats) for all
   * unsettled sent messages in `"For you"`, then schedules the next bounded backoff poll if any
   * remain unsettled (#742).
   */
  async function pollPendingOutcomes() {
    if (
      !page.forYouSupported ||
      page.connected === false ||
      page.over === true ||
      page.triageOpen === false
    ) {
      return;
    }
    if (outcomePollInFlight) {
      outcomePollQueued = true;
      return;
    }
    const pending = collectPendingTrackedOutcomes();
    if (pending.length === 0) {
      stopOutcomePoll();
      return;
    }
    const mySeq = ++outcomePollSeq;
    outcomePollQueued = false;
    if (outcomePollTimer !== null) {
      clearTimeout(outcomePollTimer);
      outcomePollTimer = null;
    }
    outcomePollInFlight = true;
    try {
      if (typeof drawerCtrl.refreshSentOutcome === "function") {
        /** @type {Set<string>} */
        const refreshedLines = new Set();
        for (const item of pending) {
          if (
            item.line !== page.line &&
            !refreshedLines.has(item.line) &&
            typeof drawerCtrl.refreshLineSentEvents === "function"
          ) {
            refreshedLines.add(item.line);
            await drawerCtrl.refreshLineSentEvents(item.line);
            if (mySeq !== outcomePollSeq) return;
          }
          await drawerCtrl.refreshSentOutcome(item.messageId, item.line, item.seat, item.relayed, {
            skipLineEvents: refreshedLines.has(item.line),
          });
          if (mySeq !== outcomePollSeq) return;
        }
      } else if (typeof drawerCtrl.refreshLineSentEvents === "function") {
        /** @type {Set<string>} */
        const lines = new Set();
        for (const item of pending) {
          if (item.line !== page.line) lines.add(item.line);
        }
        await Promise.all([...lines].map((ln) => drawerCtrl.refreshLineSentEvents?.(ln)));
        if (mySeq !== outcomePollSeq) return;
      }
      syncMountedSentNotesInPlace();
      lastRenderSig = "";
      render();
      deps.draw();
    } finally {
      outcomePollInFlight = false;
    }
    if (mySeq === outcomePollSeq) {
      if (outcomePollQueued) {
        outcomePollQueued = false;
        void pollPendingOutcomes();
      } else {
        syncOutcomePoll();
      }
    }
  }

  /**
   * Ensures the bounded backoff poll timer is running when `"For you"` is open with unsettled
   * cross-line or relayed sent messages, and stopped otherwise (#742).
   * @param {{ resetDelay?: boolean }} [opts]
   */
  function syncOutcomePoll(opts = {}) {
    if (opts.resetDelay === true) {
      outcomePollDelayMs = SENT_POLL_MIN_MS;
      outcomePollAttempts = 0;
    }
    if (
      !page.forYouSupported ||
      page.connected === false ||
      page.over === true ||
      page.triageOpen === false
    ) {
      stopOutcomePoll();
      return;
    }
    const pending = collectPendingTrackedOutcomes();
    if (pending.length === 0) {
      stopOutcomePoll();
      return;
    }
    for (const item of pending) {
      if (!lastSeatStatusByMsg.has(item.messageId)) {
        lastSeatStatusByMsg.set(item.messageId, seatOutcomeStatusSig(item.line, item.seat));
      }
    }
    if (
      outcomePollTimer !== null ||
      outcomePollInFlight ||
      outcomePollAttempts >= MAX_OUTCOME_POLL_ATTEMPTS
    ) {
      return;
    }
    const mySeq = outcomePollSeq;
    const delay = outcomePollDelayMs;
    outcomePollDelayMs = Math.min(SENT_POLL_MAX_MS, delay * 2);
    outcomePollAttempts += 1;
    outcomePollTimer = setTimeout(() => {
      outcomePollTimer = null;
      if (mySeq !== outcomePollSeq) return;
      void pollPendingOutcomes();
    }, delay);
    const maybeHandle = /** @type {{ unref?: () => void } | null} */ (
      /** @type {unknown} */ (outcomePollTimer)
    );
    maybeHandle?.unref?.();
  }

  /**
   * Looks at the seats of all drafts again; a box shown says it in place, also while typed in.
   * At every draw of the page, the list shown or not: a seat gone for a moment is seen only then.
   */
  function lookAtSeats() {
    for (const w of watches.values()) {
      const { seatObj, lineKnown } = seatObjectFor(w.line, w.seat);
      if (seatObj !== undefined || lineKnown) w.watch.see(seatObj, page.localDevice);
    }
    for (const update of shownBoxes.values()) update();
    if (
      page.forYouSupported &&
      page.connected !== false &&
      page.over !== true &&
      page.triageOpen !== false
    ) {
      let statusMoved = false;
      for (const item of collectPendingTrackedOutcomes()) {
        const nextSig = seatOutcomeStatusSig(item.line, item.seat);
        const prevSig = lastSeatStatusByMsg.get(item.messageId);
        lastSeatStatusByMsg.set(item.messageId, nextSig);
        if (prevSig !== undefined && prevSig !== nextSig) {
          statusMoved = true;
        }
      }
      if (statusMoved) {
        outcomePollDelayMs = SENT_POLL_MIN_MS;
        outcomePollAttempts = 0;
        void pollPendingOutcomes();
      }
    }
  }

  /** Once the boxes are made anew: a seat nobody writes to any more is not watched. */
  function forgetUnwritten() {
    for (const [key, w] of watches) {
      if (!shownBoxes.has(key) && w.draft().trim() === "") watches.delete(key);
    }
  }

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

  /**
   * Returns `"For you"`'s authoritative waiting vs resolved message IDs for `buildThreads`
   * (spec §4.13, #715): answered or `"No answer needed"` waits nowhere; read-and-not-answered still
   * waits. Cached by `threadDecisionRev` with per-line stamps so untouched lines skip `buildThreads` (#742).
   * @returns {{ rev: number, waitingIds: Set<string>, resolvedIds: Set<string>, lineStamps: Map<string, string> } | null}
   */
  function getThreadDecisionState() {
    if (!page.forYouSupported) return null;
    if (cachedThreadDecision !== null && cachedThreadDecision.rev === threadDecisionRev) {
      return cachedThreadDecision;
    }
    /** @type {Set<string>} */
    const waitingIds = new Set();
    /** @type {Set<string>} */
    const resolvedIds = new Set();
    /** @type {Map<string, { w: string[], r: string[] }>} */
    const perLine = new Map();
    for (const item of itemsById.values()) {
      let bucket = perLine.get(item.line);
      if (bucket === undefined) {
        bucket = { w: [], r: [] };
        perLine.set(item.line, bucket);
      }
      if (item.isWaitingQuestion) {
        waitingIds.add(item.id);
        bucket.w.push(item.id);
      } else {
        resolvedIds.add(item.id);
        bucket.r.push(item.id);
      }
    }
    /** @type {Map<string, string>} */
    const lineStamps = new Map();
    for (const [ln, b] of perLine) {
      b.w.sort();
      b.r.sort();
      lineStamps.set(ln, `w:${b.w.join(",")}|r:${b.r.join(",")}`);
    }
    cachedThreadDecision = {
      rev: threadDecisionRev,
      waitingIds,
      resolvedIds,
      lineStamps,
    };
    return cachedThreadDecision;
  }

  /** @param {readonly string[]} ids @param {"read" | "dismissed"} as */
  async function markMessages(ids, as) {
    const chunks = chunkMarkIds(ids);
    if (chunks.length === 0) return;
    /** @type {Map<string, { read: boolean, dismissed: boolean, isWaitingQuestion: boolean }>} */
    const prevById = new Map();
    for (const id of ids) {
      const cur = itemsById.get(id);
      if (cur !== undefined && !prevById.has(id)) {
        prevById.set(id, {
          read: cur.read,
          dismissed: cur.dismissed,
          isWaitingQuestion: cur.isWaitingQuestion,
        });
        cur.read = true;
        if (as === "dismissed") cur.dismissed = true;
        cur.isWaitingQuestion = cur.mark === "question" && !cur.answered && !cur.dismissed;
      }
    }
    if (prevById.size > 0) bumpItemsRev();
    render({ force: true });
    deps.draw();
    let rolledBack = false;
    for (let idx = 0; idx < chunks.length; idx++) {
      const chunk = chunks[idx];
      if (chunk === undefined) continue;
      let ok = false;
      try {
        const r = await deps.ask("person.mark", { message_ids: chunk, as });
        ok = Boolean(r?.ok);
      } catch {
        ok = false;
      }
      if (!ok) {
        for (let restIdx = idx; restIdx < chunks.length; restIdx++) {
          for (const id of chunks[restIdx] ?? []) {
            const cur = itemsById.get(id);
            const prev = prevById.get(id);
            if (cur !== undefined && prev !== undefined) {
              cur.read = prev.read;
              cur.dismissed = prev.dismissed;
              cur.isWaitingQuestion = prev.isWaitingQuestion;
            }
          }
        }
        rolledBack = true;
        break;
      }
    }
    if (rolledBack) {
      bumpItemsRev();
      render({ force: true });
      deps.draw();
    }
  }

  function clearNotDeliveredExpiryTimer() {
    if (ndExpiryTimer !== null) {
      clearTimeout(ndExpiryTimer);
      ndExpiryTimer = null;
    }
    ndExpiryTargetMs = 0;
  }

  /**
   * Computes the current active (<=24h by `at`) `not_delivered` count and arms a single timer for
   * the soonest item expiry so an idle page drops expired rows and lowers counts automatically.
   * @param {number} [nowMs]
   * @returns {number}
   */
  function syncNotDeliveredExpiry(nowMs = nowFn()) {
    if (!page.forYouSupported) {
      clearNotDeliveredExpiryTimer();
      return 0;
    }
    const nd = normalizeLocalNotDelivered(page.localRawStatus?.["not_delivered"], nowMs);
    if (nd.count === 0 || nd.messages.length === 0) {
      clearNotDeliveredExpiryTimer();
      return 0;
    }
    let soonest = Number.POSITIVE_INFINITY;
    for (const item of nd.messages) {
      if (item.atMs !== null) {
        const exp = item.atMs + NOT_DELIVERED_WINDOW_MS;
        if (exp < soonest) soonest = exp;
      }
    }
    if (!Number.isFinite(soonest)) {
      clearNotDeliveredExpiryTimer();
      return nd.count;
    }
    if (ndExpiryTimer === null || soonest !== ndExpiryTargetMs) {
      clearNotDeliveredExpiryTimer();
      ndExpiryTargetMs = soonest;
      const delay = Math.min(60_000, Math.max(20, soonest - nowMs + 25));
      ndExpiryTimer = setTimeout(() => {
        ndExpiryTimer = null;
        ndExpiryTargetMs = 0;
        const currentNow = nowFn();
        const latest = normalizeLocalNotDelivered(
          page.localRawStatus?.["not_delivered"],
          currentNow,
        );
        if (latest.count > latest.messages.length && page.connected !== false) {
          void refreshNotDelivered();
        }
        render();
        deps.draw();
      }, delay);
      /** @type {{ unref?: () => void }} */ (/** @type {unknown} */ (ndExpiryTimer))?.unref?.();
    }
    return nd.count;
  }

  /**
   * Re-queries `local.status` to refresh `not_delivered` (`local.follow` does not push it, #996).
   * Single in-flight coalescing ensures bursts of seat/log events issue at most one follow-up call,
   * and only `not_delivered` is merged so newer `local.follow` fields are never overwritten.
   */
  async function refreshNotDelivered() {
    if (!page.forYouSupported || page.connected === false) return;
    if (ndRefreshing) {
      ndRefreshQueued = true;
      return;
    }
    ndRefreshing = true;
    try {
      do {
        ndRefreshQueued = false;
        let res = null;
        try {
          res = await deps.ask("local.status");
        } catch {
          res = null;
        }
        if (res?.ok && res.result !== null && typeof res.result === "object") {
          const reply = /** @type {Record<string, unknown>} */ (res.result);
          const nextNotDelivered = Object.hasOwn(reply, "not_delivered")
            ? reply["not_delivered"]
            : undefined;
          if (typeof deps.onNotDelivered === "function") {
            deps.onNotDelivered(nextNotDelivered);
          } else {
            page.localRawStatus = mergeLocalNotDelivered(page.localRawStatus, nextNotDelivered);
            syncNotDeliveredExpiry();
            render();
            deps.draw();
          }
        }
      } while (ndRefreshQueued);
    } finally {
      ndRefreshing = false;
    }
  }

  /**
   * Schedules a coalesced `local.status` refresh after a seat disappearance or non-delivery log event.
   * @param {number} [delayMs]
   */
  function scheduleNotDeliveredRefresh(delayMs = 250) {
    if (!page.forYouSupported || page.connected === false) return;
    if (ndRefreshTimer !== null) clearTimeout(ndRefreshTimer);
    ndRefreshTimer = setTimeout(
      () => {
        ndRefreshTimer = null;
        void refreshNotDelivered();
      },
      Math.max(0, delayMs),
    );
    /** @type {{ unref?: () => void }} */ (/** @type {unknown} */ (ndRefreshTimer))?.unref?.();
  }

  /** @param {{ initial?: boolean }} [opts] */
  async function refreshInbox(opts = {}) {
    if (!page.forYouSupported) return;
    if (opts.initial === true) {
      itemsById.clear();
      bumpItemsRev();
      nextCursor = null;
      loadedOlderPages = false;
      queriedLogStates.clear();
    }
    const mySeq = ++fetchSeq;
    loading = true;
    render();
    const [firstWaitRes, allRes] = await Promise.all([
      deps.ask("person.inbox", { waiting: true, limit: 50 }),
      deps.ask("person.inbox", { limit: 50 }),
    ]);
    if (mySeq !== fetchSeq) return;
    if (!firstWaitRes?.ok && !allRes?.ok) {
      loading = false;
      render();
      return;
    }
    const firstWaitPage = firstWaitRes?.ok
      ? normalizePersonInboxPage(firstWaitRes.result)
      : { items: [], next: null };
    /** @type {ForYouItem[]} */
    const allWaitingItems = [...firstWaitPage.items];
    let waitNext = firstWaitPage.next;
    let pagesFetched = 1;
    while (waitNext !== null && pagesFetched < maxWaitingPages) {
      const moreWaitRes = await deps.ask("person.inbox", {
        waiting: true,
        limit: 50,
        before: waitNext,
      });
      if (mySeq !== fetchSeq) return;
      if (!moreWaitRes?.ok) break;
      const moreWaitPage = normalizePersonInboxPage(moreWaitRes.result);
      pagesFetched++;
      if (moreWaitPage.items.length === 0) {
        waitNext = null;
        break;
      }
      for (const it of moreWaitPage.items) allWaitingItems.push(it);
      waitNext = moreWaitPage.next;
    }
    loading = false;
    const allPage = allRes?.ok
      ? normalizePersonInboxPage(allRes.result)
      : { items: [], next: null };

    // Merge fresh pages into `itemsById` without dropping older paginated messages or the item
    // currently being answered.
    /** @type {Set<string>} */
    const freshIds = new Set();
    /** @type {Set<string>} */
    const freshWaitingIds = new Set();
    for (const it of allPage.items) {
      freshIds.add(it.id);
      itemsById.set(it.id, it);
    }
    for (const it of allWaitingItems) {
      freshIds.add(it.id);
      freshWaitingIds.add(it.id);
      itemsById.set(it.id, it);
    }
    if (waitNext === null) {
      for (const [oldId, oldItem] of itemsById.entries()) {
        if (!freshIds.has(oldId) && oldItem.isWaitingQuestion && !freshWaitingIds.has(oldId)) {
          oldItem.isWaitingQuestion = false;
          if (!oldItem.dismissed) oldItem.answered = true;
        }
      }
    }
    bumpItemsRev();
    if (!loadedOlderPages) {
      nextCursor = allPage.next;
    }

    // `log.follow` only follows `page.line`: query any sent message's own line (and `msg.sent` when
    // relayed) whenever its delivery outcome is still unsettled so `not_sent` / `rejected` /
    // `handed` / `taken` surface without switching lines (#742).
    if (
      typeof drawerCtrl.refreshSentOutcome === "function" ||
      typeof drawerCtrl.refreshLineSentEvents === "function"
    ) {
      /** @type {Set<string>} */
      const linesToQuery = new Set();
      /** @type {{ messageId: string, line: string, seat: string, relayed: boolean }[]} */
      const relayedToQuery = [];
      for (const [qId, tracked] of replySentByQuestion.entries()) {
        const qItem = itemsById.get(qId);
        const out = drawerCtrl.getSentOutcome(
          tracked.messageId,
          tracked.line,
          tracked.seat,
          tracked.relayed,
        );
        const stateKey = `${tracked.messageId}:${qItem?.answered ? "1" : "0"}`;
        if (
          tracked.line !== "" &&
          !isOutcomeSettled(out.state) &&
          (tracked.line !== page.line || qItem?.answered === false || tracked.relayed)
        ) {
          if (
            tracked.line !== page.line &&
            (qItem?.answered !== true || !queriedLogStates.has(stateKey))
          ) {
            queriedLogStates.add(stateKey);
            linesToQuery.add(tracked.line);
          } else if (
            tracked.line === page.line &&
            qItem?.answered === false &&
            !queriedLogStates.has(stateKey)
          ) {
            queriedLogStates.add(stateKey);
            linesToQuery.add(tracked.line);
          }
          if (tracked.relayed) relayedToQuery.push(tracked);
        }
      }
      if (newMsgSent !== null && newMsgSent.line !== "") {
        const nmOut = drawerCtrl.getSentOutcome(
          newMsgSent.messageId,
          newMsgSent.line,
          newMsgSent.seat,
          newMsgSent.relayed,
        );
        if (!isOutcomeSettled(nmOut.state)) {
          if (newMsgSent.line !== page.line) {
            linesToQuery.add(newMsgSent.line);
          }
          if (newMsgSent.relayed) {
            relayedToQuery.push(newMsgSent);
          }
        }
      }
      if (linesToQuery.size > 0 && typeof drawerCtrl.refreshLineSentEvents === "function") {
        await Promise.all([...linesToQuery].map((ln) => drawerCtrl.refreshLineSentEvents?.(ln)));
        if (mySeq !== fetchSeq) return;
      }
      if (relayedToQuery.length > 0 && typeof drawerCtrl.refreshSentOutcome === "function") {
        await Promise.all(
          relayedToQuery.map((tr) =>
            drawerCtrl.refreshSentOutcome?.(tr.messageId, tr.line, tr.seat, tr.relayed, {
              skipLineEvents: linesToQuery.has(tr.line),
            }),
          ),
        );
        if (mySeq !== fetchSeq) return;
      }
    }

    const currentWaiting = [...itemsById.values()].filter((it) => it.isWaitingQuestion);
    const totalExpectedWaiting = Math.max(0, page.forYouCounts?.questions ?? 0);
    unshownWaitingCount =
      waitNext !== null ? Math.max(1, totalExpectedWaiting - currentWaiting.length) : 0;

    // Seed pre-existing questions on initial fetch; notify only for newly arrived waiting questions.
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
    render({ force: true });
    const r = await deps.ask("person.inbox", { limit: 50, before: cursor });
    if (mySeq !== fetchSeq) {
      loadingMore = false;
      return;
    }
    loadingMore = false;
    if (r?.ok) {
      const pg = normalizePersonInboxPage(r.result);
      for (const it of pg.items) itemsById.set(it.id, it);
      if (pg.items.length > 0) bumpItemsRev();
      nextCursor = pg.next;
      loadedOlderPages = true;
    }
    render({ force: true });
  }

  /**
   * Opens `"New message"`, empty (`"Choose a seat"`) unless explicitly opened from a seat's details.
   * @param {{ line: string, seat: string } | null} [target]
   */
  function openNewMessage(target = null) {
    newMsgOpen = true;
    newMsgTarget = target?.line && target.seat ? `${target.line}\0${target.seat}` : "";
    newMsgDeliverNow = false;
    newMsgError = null;
    newMsgSent = null;
    render({ force: true });
  }

  /**
   * Builds a disabled composer placeholder shown in `"New message"` while `"Choose a seat"` is selected.
   * @param {() => void} onCancel
   */
  function buildUnchosenSeatComposer(onCancel) {
    const form = doc.createElement("form");
    form.className = "fy-composer is-unchosen";
    form.dataset["fyComposeSeat"] = "";
    const ta = doc.createElement("textarea");
    ta.className = "drawer-compose-input fy-compose-input";
    ta.rows = 2;
    ta.disabled = true;
    ta.placeholder = say("forYou.phChooseSeatAbove");
    const foot = doc.createElement("div");
    foot.className = "drawer-compose-foot fy-compose-foot";
    const left = doc.createElement("div");
    left.className = "drawer-compose-left fy-compose-left";
    const right = doc.createElement("div");
    right.className = "dec-actions fy-compose-actions";
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn-subtle sm";
    cancelBtn.textContent = say("forYou.cancel");
    cancelBtn.addEventListener("click", onCancel);
    const sendBtn = doc.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn-gold sm fy-send-btn";
    sendBtn.disabled = true;
    sendBtn.append(iconEl(doc, "send", { size: 11 }), te(doc, "span", say("forYou.send")));
    right.append(cancelBtn, sendBtn);
    foot.append(left, right);
    form.append(ta, foot);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
    });
    return form;
  }

  /**
   * Builds the shared #707 composer widget for `(line, seat)` (used both for inline `reply_to`
   * replies and for `"New message"`).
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
    const rbCause =
      page.replyBlockedCauses instanceof Map
        ? (page.replyBlockedCauses.get(`${cfg.line}\0${cfg.seat}`) ?? null)
        : null;
    const caveats = describeForYouSeatCaveats({
      line: cfg.line,
      seat: cfg.seat,
      seatObj,
      lineKnown,
      cannotAnswer,
      replyBlockedCause: rbCause,
    });
    const unavailable =
      page.sendingUnavailableReason !== null && page.sendingUnavailableReason !== undefined
        ? String(page.sendingUnavailableReason)
        : page.capabilities?.supportsApiV1 === false
          ? saySeat("cap.sendingUnavailable")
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
      caveats.replyBlocked,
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

    const replyMsgId = cfg.replyTo;
    const getDraft = () =>
      replyMsgId !== null
        ? (replyDraftsByMessageId.get(replyMsgId) ?? "")
        : drawerCtrl.getSeatDraft(cfg.line, cfg.seat);
    const setDraft = (/** @type {string} */ val) => {
      if (replyMsgId !== null) {
        if (val === "") replyDraftsByMessageId.delete(replyMsgId);
        else replyDraftsByMessageId.set(replyMsgId, val);
      } else {
        drawerCtrl.setSeatDraft(cfg.line, cfg.seat, val);
      }
    };

    const watchKey = replyMsgId ?? `new\0${cfg.line}\0${cfg.seat}`;
    if (!watches.has(watchKey)) {
      const { line, seat } = cfg;
      watches.set(watchKey, { line, seat, watch: watchSeat(), draft: getDraft, told: 0 });
      lookAtSeats();
    }
    const watched = watches.get(watchKey);
    const otherSeat = textElement(doc, "div", "", { className: "fy-other-seat" });
    otherSeat.setAttribute("role", "alert");
    const tellOther = () => {
      const note = getDraft().trim() === "" ? "" : (watched?.watch.note() ?? "");
      const times = watched?.watch.times() ?? 0;
      if (watched !== undefined && note !== "" && times !== watched.told) {
        watched.told = times;
        // "Now" was meant for the session that was there.
        cfg.onDeliverChange(false);
        turnInp.checked = true;
        nowInp.checked = false;
        nowNote.hidden = true;
      }
      if (otherSeat.textContent !== note) otherSeat.textContent = note;
      otherSeat.className = note === "" ? "fy-other-seat" : "fy-other-seat drawer-compose-warn";
      otherSeat.hidden = note === "";
    };

    const ta = doc.createElement("textarea");
    ta.className = "drawer-compose-input fy-compose-input";
    ta.rows = 2;
    ta.disabled = disabled;
    ta.placeholder =
      unavailable !== null
        ? unavailable
        : replyMsgId !== null
          ? say("forYou.phReplyToSeat", { seat: cfg.seat, line: cfg.line })
          : say("forYou.phMessageSeat", { seat: cfg.seat, line: cfg.line });
    ta.value = getDraft();

    const nowNote = textElement(doc, "p", cfg.deliverNow ? saySeat("cap.deliverNowNote") : "", {
      className: "drawer-compose-now-note",
    });
    nowNote.hidden = !cfg.deliverNow;

    const radioName = `fy-deliver-${cfg.replyTo ?? "new"}-${cfg.line}-${cfg.seat}`;
    const deliveryWrap = doc.createElement("div");
    deliveryWrap.className = "drawer-compose-delivery fy-compose-delivery";
    deliveryWrap.setAttribute("role", "radiogroup");
    deliveryWrap.setAttribute("aria-label", say("forYou.ariaDeliveryTiming"));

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
    turnLbl.append(turnInp, te(doc, "span", say("forYou.whenTurnEnds")));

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
        nowNote.textContent = saySeat("cap.deliverNowNote");
      }
    });
    nowLbl.append(nowInp, te(doc, "span", say("forYou.deliverNow")));
    deliveryWrap.append(turnLbl, nowLbl);

    const sendBtn = doc.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn-gold sm fy-send-btn";
    sendBtn.title = saySeat("compose.sendShortcutHint");
    sendBtn.disabled = disabled || ta.value.trim() === "";
    sendBtn.append(
      iconEl(doc, "send", { size: 11 }),
      te(doc, "span", sending ? say("forYou.sending") : say("forYou.send")),
    );

    ta.addEventListener("input", () => {
      setDraft(ta.value);
      tellOther();
      sendBtn.disabled = disabled || ta.value.trim() === "";
    });

    const hintEl = textElement(doc, "span", cfg.errorText ?? "", { className: "hint error" });
    hintEl.hidden = cfg.errorText === null || cfg.errorText === "";

    const foot = doc.createElement("div");
    foot.className = "drawer-compose-foot fy-compose-foot";
    const left = doc.createElement("div");
    left.className = "drawer-compose-left fy-compose-left";
    left.append(deliveryWrap, hintEl);

    const right = doc.createElement("div");
    right.className = "dec-actions fy-compose-actions";
    const fyAdapters = Array.isArray(page.localRawStatus?.["adapters"])
      ? page.localRawStatus["adapters"]
      : [];
    if (caveats.windowPrompt !== null && hostCapabilities(seatObj, fyAdapters).canAttach) {
      const enterBtn = doc.createElement("button");
      enterBtn.type = "button";
      enterBtn.className = "btn-subtle sm";
      enterBtn.append(
        iconEl(doc, "terminal", { size: 11 }),
        te(doc, "span", say("forYou.enterSession")),
      );
      enterBtn.addEventListener("click", () => {
        void drawerCtrl.enterSeatAction(cfg.seat, cfg.line, enterBtn);
      });
      right.append(enterBtn);
    }
    if (cfg.onCancel !== undefined) {
      const cancelBtn = doc.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "btn-subtle sm";
      cancelBtn.textContent = say("forYou.cancel");
      cancelBtn.addEventListener("click", cfg.onCancel);
      right.append(cancelBtn);
    }
    right.append(sendBtn);
    foot.append(left, right);

    form.append(otherSeat, ta, nowNote, foot);
    shownBoxes.set(watchKey, tellOther);
    tellOther();
    const submitComposer = async () => {
      if (disabled || ta.value.trim() === "") return;
      // Told only at this moment that the name is another's: read first, then sent.
      const before = watched?.told;
      lookAtSeats();
      if (watched?.told !== before) return;
      cfg.onError(null);
      sendBtn.disabled = true;
      const res = await drawerCtrl.publishToSeat({
        line: cfg.line,
        seat: cfg.seat,
        ...(replyMsgId !== null ? { body: ta.value } : {}),
        deliverNow: nowInp.checked,
        replyTo: replyMsgId,
      });
      if (!res.ok) {
        cfg.onError(res.errorText);
        render({ force: true });
        return;
      }
      if (replyMsgId !== null) {
        replyDraftsByMessageId.delete(replyMsgId);
      }
      watches.delete(watchKey);
      cfg.onSent({
        messageId: res.messageId,
        relayed: res.relayed,
        limitNotice: res.limitNotice,
      });
      void refreshInbox();
    };
    ta.addEventListener("keydown", (e) => {
      const ke = /** @type {KeyboardEvent} */ (e);
      if (shouldSendOnComposeKeydown(ke)) {
        ke.preventDefault();
        void submitComposer();
      }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void submitComposer();
    });
    return form;
  }

  /**
   * Computes a deterministic signature of all state rendered inside `#for-you-sec` so background
   * board draws do not rebuild the DOM (preserving text selection and button focus) when unchanged.
   * @param {number} nowMs
   * @param {ForYouFoldGroup[]} groups
   * @param {{ key: string, line: string, seat: string, state: string }[]} owned
   */
  function computeRenderSignature(nowMs, groups, owned) {
    const counts = page.forYouCounts ?? { unread: 0, questions: 0 };
    const ageBucket = Math.floor(nowMs / 30_000);
    const ownedSig = newMsgOpen
      ? owned
          .map((s) => {
            const cannot =
              page.cannotAnswerByLine instanceof Map &&
              page.cannotAnswerByLine.get(s.line)?.has(s.seat)
                ? 1
                : 0;
            const { seatObj: ownObj } = seatObjectFor(s.line, s.seat);
            const ownInfo = seatDisplayInfo(ownObj, s.seat, page.localDevice);
            return `${s.key}:${s.state}:${ownInfo.title ?? ""}:${ownInfo.sessionName ?? ""}:${cannot}:${drawerCtrl.isSeatInFlight(s.line, s.seat) ? 1 : 0}`;
          })
          .join(",")
      : "";
    const newTurnEnded =
      newMsgOpen && newMsgSent !== null && newMsgSent.messageId !== ""
        ? isSentTurnEnded(newMsgSent.messageId, newMsgSent.line, newMsgSent.seat)
        : false;
    const newOutSig =
      newMsgOpen && newMsgSent !== null
        ? `${
            drawerCtrl.getSentOutcome(
              newMsgSent.messageId,
              newMsgSent.line,
              newMsgSent.seat,
              newMsgSent.relayed,
            ).text
          }:${newTurnEnded ? 1 : 0}`
        : "";
    const groupSig = groups
      .map((g) =>
        g.all
          .map((it) => {
            const { seatObj, lineKnown } = seatObjectFor(it.line, it.seat);
            const sInfo = seatDisplayInfo(seatObj, it.seat, page.localDevice);
            const cannot =
              page.cannotAnswerByLine instanceof Map &&
              page.cannotAnswerByLine.get(it.line)?.has(it.seat)
                ? 1
                : 0;
            const win = hasInWindowPrompt(seatObj) ? 1 : 0;
            const perm =
              /** @type {{ kind?: unknown } | undefined} */ (seatObj?.["attention"])?.kind ===
              "permission"
                ? 1
                : 0;
            const st = String(seatObj?.["state"] ?? (lineKnown ? "gone" : "unk"));
            const pSig = `${normalizePartsCount(it)}:${it.also_to?.length ?? 0}`;
            const tr = replySentByQuestion.get(it.id);
            const trEnded =
              tr !== undefined ? isSentTurnEnded(tr.messageId, tr.line, tr.seat) : false;
            const outText =
              tr !== undefined
                ? `${drawerCtrl.getSentOutcome(tr.messageId, tr.line, tr.seat, tr.relayed).text}:${trEnded ? 1 : 0}`
                : "";
            return `${it.id}:${it.read ? 1 : 0}:${it.answered ? 1 : 0}:${it.dismissed ? 1 : 0}:${it.isWaitingQuestion ? 1 : 0}:${st}:${sInfo.title ?? ""}:${sInfo.sessionName ?? ""}:${win}:${perm}:${cannot}:${pSig}:${outText}`;
          })
          .join(";"),
      )
      .join("|");
    const nd = normalizeLocalNotDelivered(page.localRawStatus?.["not_delivered"], nowMs);
    const ndSig = `${nd.count}:${ndExpanded ? 1 : 0}:${nd.messages
      .map((m) => `${m.messageId}:${m.line}:${m.seat}:${m.written}:${m.at}:${m.why}:${m.snippet}`)
      .join(",")}`;
    return [
      getLanguage(),
      page.line ?? "",
      counts.unread,
      counts.questions,
      loading ? 1 : 0,
      loadingMore ? 1 : 0,
      waitingOnly ? 1 : 0,
      newMsgOpen ? 1 : 0,
      newMsgTarget,
      newMsgDeliverNow ? 1 : 0,
      newMsgError ?? "",
      newOutSig,
      activeReplyId ?? "",
      replyDeliverNow ? 1 : 0,
      replyError ?? "",
      unshownWaitingCount,
      nextCursor ?? "",
      String(page.sendingUnavailableReason ?? ""),
      page.capabilities?.supportsApiV1 === false ? 0 : 1,
      [...expandedFolds].sort().join(","),
      [...expandedItems].sort().join(","),
      ageBucket,
      ownedSig,
      ndSig,
      groupSig,
    ].join("§");
  }

  /** @param {{ force?: boolean }} [opts] */
  function render(opts = {}) {
    if (!page.forYouSupported) {
      stopOutcomePoll();
      clearNotDeliveredExpiryTimer();
      mountedSentNotes.clear();
      rootEl.hidden = true;
      rootEl.replaceChildren();
      lastRenderSig = "";
      return;
    }
    lookAtSeats();
    syncOutcomePoll();
    if (opts.force !== true) {
      const activeEl = /** @type {{ tagName?: string, tag?: string } | null} */ (doc.activeElement);
      const activeTag = String(activeEl?.tagName ?? activeEl?.tag ?? "").toUpperCase();
      if (
        activeEl !== null &&
        typeof rootEl.contains === "function" &&
        rootEl.contains(/** @type {Node} */ (activeEl)) &&
        (activeTag === "TEXTAREA" || activeTag === "SELECT")
      ) {
        syncMountedSentNotesInPlace();
        return;
      }
    }

    const nowMs = nowFn();
    syncNotDeliveredExpiry(nowMs);
    const groups = sortAndFoldForYouItems(itemsById.values(), { waitingOnly });
    const owned = newMsgOpen
      ? collectOwnedSeatsAcrossLines(
          page.allLines instanceof Map ? page.allLines : new Map(),
          page.line,
          page.status?.objects instanceof Map ? page.status.objects : new Map(),
          page.me,
          page.localDevice ?? null,
        )
      : [];
    const sig = computeRenderSignature(nowMs, groups, owned);
    if (opts.force !== true && sig === lastRenderSig && rootEl.childNodes.length > 0) {
      return;
    }
    lastRenderSig = sig;

    rootEl.hidden = false;
    shownBoxes.clear();
    mountedSentNotes.clear();
    rootEl.replaceChildren();

    const counts = page.forYouCounts ?? { unread: 0, questions: 0 };
    const headWrap = doc.createElement("div");
    headWrap.className = "fy-head";

    const titleRow = doc.createElement("div");
    titleRow.className = "fy-title-row";
    const filterGroup = doc.createElement("div");
    filterGroup.className = "fy-filter-seg";
    filterGroup.setAttribute("role", "group");
    filterGroup.setAttribute("aria-label", say("forYou.ariaFilterMessages"));

    const filterAllBtn = doc.createElement("button");
    filterAllBtn.type = "button";
    filterAllBtn.id = "fy-filter-all-btn";
    filterAllBtn.className = `fy-seg-btn${!waitingOnly ? " is-on" : ""}`;
    filterAllBtn.setAttribute("aria-pressed", String(!waitingOnly));
    filterAllBtn.textContent = say("forYou.filterAll");
    filterAllBtn.addEventListener("click", () => {
      if (waitingOnly) {
        waitingOnly = false;
        render({ force: true });
      }
    });
    const filterWaitingBtn = doc.createElement("button");
    filterWaitingBtn.type = "button";
    filterWaitingBtn.id = "fy-filter-waiting-btn";
    filterWaitingBtn.className = `fy-seg-btn${waitingOnly ? " is-on" : ""}`;
    filterWaitingBtn.setAttribute("aria-pressed", String(waitingOnly));
    filterWaitingBtn.textContent =
      counts.questions > 0
        ? say("forYou.filterWaitingCount", { count: counts.questions })
        : say("forYou.filterWaiting");
    filterWaitingBtn.addEventListener("click", () => {
      if (!waitingOnly) {
        waitingOnly = true;
        render({ force: true });
      }
    });
    filterGroup.append(filterAllBtn, filterWaitingBtn);

    const headActs = doc.createElement("div");
    headActs.className = "fy-head-acts";

    // "Mark read" marks ONLY unread items currently shown (never inside closed folds or filtered out).
    /** @type {string[]} */
    const unreadShownIds = [];
    for (const grp of groups) {
      if (!grp.lead.read) unreadShownIds.push(grp.lead.id);
      if (expandedFolds.has(grp.key)) {
        for (const ex of grp.extra) {
          if (!ex.read) unreadShownIds.push(ex.id);
        }
      }
    }
    if (unreadShownIds.length > 0) {
      const markAllBtn = doc.createElement("button");
      markAllBtn.type = "button";
      markAllBtn.id = "fy-mark-all-read-btn";
      markAllBtn.className = "ic-btn sm";
      markAllBtn.title = say("forYou.titleMarkVisibleRead");
      markAllBtn.setAttribute("aria-label", say("forYou.markRead"));
      markAllBtn.append(iconEl(doc, "check", { size: 12 }));
      markAllBtn.addEventListener("click", () => {
        void markMessages(unreadShownIds, "read");
      });
      headActs.append(markAllBtn);
    }

    const refreshBtn = doc.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.id = "fy-refresh-btn";
    refreshBtn.className = "ic-btn sm";
    refreshBtn.title = say("forYou.titleRefresh");
    refreshBtn.setAttribute("aria-label", say("forYou.ariaRefresh"));
    refreshBtn.append(iconEl(doc, "refresh", { size: 11 }));
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      try {
        await Promise.all([refreshInbox(), refreshNotDelivered()]);
      } finally {
        refreshBtn.disabled = false;
      }
    });
    headActs.append(refreshBtn);

    const newMsgBtn = doc.createElement("button");
    newMsgBtn.type = "button";
    newMsgBtn.id = "fy-new-msg-btn";
    newMsgBtn.className = "btn-subtle sm";
    newMsgBtn.setAttribute("aria-expanded", String(newMsgOpen));
    newMsgBtn.append(iconEl(doc, "plus", { size: 10 }), te(doc, "span", say("forYou.newMessage")));
    newMsgBtn.addEventListener("click", () => {
      newMsgOpen = !newMsgOpen;
      if (newMsgOpen) {
        newMsgTarget = "";
        newMsgDeliverNow = false;
        newMsgSent = null;
      }
      newMsgError = null;
      render({ force: true });
    });
    headActs.append(newMsgBtn);
    titleRow.append(filterGroup, headActs);

    headWrap.append(titleRow);
    rootEl.append(headWrap);

    if (newMsgOpen) {
      const box = doc.createElement("div");
      box.className = "fy-new-box";
      if (owned.length === 0) {
        box.append(textElement(doc, "p", say("forYou.noSeatsYet"), { className: "hint" }));
      } else {
        if (newMsgTarget !== "" && !owned.some((s) => s.key === newMsgTarget)) {
          newMsgTarget = "";
        }
        const chosen = owned.find((s) => s.key === newMsgTarget);
        const pickRow = doc.createElement("div");
        pickRow.className = "fy-seat-pick-row";
        const lbl = textElement(doc, "label", say("forYou.toSeat"), { className: "fy-pick-lbl" });
        lbl.setAttribute("for", "fy-new-seat-select");
        const sel = doc.createElement("select");
        sel.id = "fy-new-seat-select";
        sel.className = "fy-seat-select";
        const emptyOpt = doc.createElement("option");
        emptyOpt.value = "";
        emptyOpt.textContent = say("forYou.chooseSeat");
        emptyOpt.selected = chosen === undefined;
        sel.append(emptyOpt);
        for (const s of owned) {
          const { seatObj: ownObj } = seatObjectFor(s.line, s.seat);
          const seatRecipient = formatSeatAddressFirst(ownObj, s.seat, page.localDevice);
          const rawSt =
            ownObj !== undefined && typeof ownObj["state"] === "string" ? ownObj["state"] : s.state;
          const normSt =
            rawSt === "start_failed" || rawSt === "offline" ? rawSt : stateClass(rawSt);
          const stLabel = seatStateLabel(ownObj, normSt);
          const opt = doc.createElement("option");
          opt.value = s.key;
          opt.textContent = visible(`${s.line} · ${seatRecipient} (${stLabel})`);
          opt.selected = s.key === newMsgTarget;
          sel.append(opt);
        }
        sel.addEventListener("change", () => {
          const hadFocus = doc.activeElement === sel;
          newMsgTarget = sel.value;
          newMsgDeliverNow = false;
          newMsgError = null;
          newMsgSent = null;
          render({ force: true });
          if (hadFocus) {
            const nextSel = /** @type {{ focus?: () => void } | null} */ (
              rootEl.querySelector("#fy-new-seat-select")
            );
            nextSel?.focus?.();
          }
        });
        const openSeatBtn = doc.createElement("button");
        openSeatBtn.type = "button";
        openSeatBtn.className = "btn-subtle sm";
        openSeatBtn.disabled = chosen === undefined;
        openSeatBtn.textContent = say("forYou.openDetails");
        openSeatBtn.addEventListener("click", () => {
          const cur = owned.find((s) => s.key === newMsgTarget);
          if (cur !== undefined) drawerCtrl.openSeatDrawer(cur.seat, { line: cur.line });
        });
        pickRow.append(lbl, sel, openSeatBtn);
        box.append(pickRow);

        if (chosen === undefined) {
          box.append(
            buildUnchosenSeatComposer(() => {
              newMsgOpen = false;
              render({ force: true });
            }),
          );
        } else {
          if (chosen.line !== page.line) {
            box.append(
              textElement(
                doc,
                "p",
                say("forYou.crossLineQuoteNote", { seat: chosen.seat, line: chosen.line }),
                { className: "hint fy-cross-line-quote-note" },
              ),
            );
          }
          if (newMsgSent !== null && newMsgSent.messageId !== "") {
            maybeRefreshCrossLineTurnEnded(newMsgSent.messageId, chosen.line, chosen.seat);
            const out = drawerCtrl.getSentOutcome(
              newMsgSent.messageId,
              chosen.line,
              chosen.seat,
              newMsgSent.relayed,
            );
            const noteEl = textElement(doc, "p", newMsgSent.limitNotice ?? out.text, {
              className: `fy-sent-note${out.state === "refused" ? " is-error" : ""}`,
            });
            mountedSentNotes.set(newMsgSent.messageId, noteEl);
            box.append(noteEl);
            if (
              out.state !== "refused" &&
              isSentTurnEnded(newMsgSent.messageId, chosen.line, chosen.seat)
            ) {
              box.append(buildTurnEndedButton(newMsgSent.messageId, chosen.line, chosen.seat));
            }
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
                newMsgSent =
                  res.messageId !== null
                    ? {
                        messageId: res.messageId,
                        line: chosen.line,
                        seat: chosen.seat,
                        relayed: res.relayed,
                        limitNotice: res.limitNotice,
                      }
                    : null;
                if (newMsgSent !== null) {
                  lastSeatStatusByMsg.set(
                    newMsgSent.messageId,
                    seatOutcomeStatusSig(chosen.line, chosen.seat),
                  );
                }
                syncOutcomePoll({ resetDelay: true });
                render({ force: true });
              },
              onCancel: () => {
                newMsgOpen = false;
                syncOutcomePoll();
                render({ force: true });
              },
            }),
          );
        }
      }
      rootEl.append(box);
    }

    const nd = normalizeLocalNotDelivered(page.localRawStatus?.["not_delivered"], nowMs);
    if (nd.count > 0 && nd.messages.length > 0) {
      const ndSec = doc.createElement("div");
      ndSec.id = "fy-not-delivered";
      ndSec.className = "fy-nd-box";
      ndSec.setAttribute("data-fy-not-delivered", String(nd.count));

      const ndHead = doc.createElement("div");
      ndHead.className = "fy-nd-head";
      const ndHeadLeft = doc.createElement("div");
      ndHeadLeft.className = "fy-nd-head-left";
      ndHeadLeft.append(
        iconEl(doc, "alert", { size: 12 }),
        textElement(doc, "strong", say("forYou.ndHeading", { count: nd.count }), {
          className: "fy-nd-title",
        }),
      );
      ndHead.append(ndHeadLeft);

      if (nd.messages.length > NOT_DELIVERED_SHOWN_DEFAULT) {
        const toggleBtn = doc.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.id = "fy-nd-toggle-btn";
        toggleBtn.className = "btn-subtle sm fy-nd-toggle";
        toggleBtn.setAttribute("aria-expanded", String(ndExpanded));
        const hiddenCount = nd.messages.length - NOT_DELIVERED_SHOWN_DEFAULT;
        toggleBtn.textContent = ndExpanded
          ? say("forYou.ndShowFewer")
          : say("forYou.ndShowMore", { count: hiddenCount });
        toggleBtn.addEventListener("click", () => {
          ndExpanded = !ndExpanded;
          render({ force: true });
        });
        ndHead.append(toggleBtn);
      }
      ndSec.append(ndHead);

      const shownMessages = ndExpanded
        ? nd.messages
        : nd.messages.slice(0, NOT_DELIVERED_SHOWN_DEFAULT);
      const ndList = doc.createElement("div");
      ndList.className = "fy-nd-list";
      for (const item of shownMessages) {
        const row = doc.createElement("div");
        row.className = "fy-nd-row";
        if (item.messageId !== "") row.setAttribute("data-nd-id", item.messageId);
        row.setAttribute("data-nd-target", `${item.line}:${item.seat}`);

        const rowMeta = doc.createElement("div");
        rowMeta.className = "fy-nd-meta";
        const targetChip = textElement(doc, "span", `${item.line}:${item.seat}`, {
          className: "fy-nd-target",
        });
        const ageStr = formatNotDeliveredAge(item.written, nowMs);
        const ageChip = textElement(
          doc,
          "span",
          ageStr !== "" ? say("forYou.ndAgeAgo", { age: ours(ageStr) }) : say("forYou.ndEarlier"),
          {
            className: "fy-nd-age",
          },
        );
        ageChip.title =
          item.at !== ""
            ? visible(say("forYou.ndTitleWrittenGivenUp", { written: item.written, at: item.at }))
            : visible(say("forYou.ndTitleWritten", { written: item.written }));
        rowMeta.append(targetChip, ageChip);
        if (item.whyText !== null) {
          const whyEl = textElement(doc, "span", item.whyText, { className: "fy-nd-why" });
          whyEl.setAttribute("data-nd-why", item.why);
          rowMeta.append(whyEl);
        }

        const snippetEl = textElement(doc, "p", item.snippet, { className: "fy-nd-text" });
        row.append(rowMeta, snippetEl);
        ndList.append(row);
      }
      ndSec.append(ndList);

      if (nd.count > nd.messages.length) {
        ndSec.append(
          textElement(doc, "p", say("forYou.ndMoreLog", { count: nd.count - nd.messages.length }), {
            className: "fy-nd-more hint",
          }),
        );
      }
      rootEl.append(ndSec);
    }

    if (groups.length === 0) {
      rootEl.append(
        textElement(
          doc,
          "p",
          loading
            ? say("forYou.loadingMessages")
            : waitingOnly
              ? say("forYou.emptyWaiting")
              : say("forYou.emptyAll"),
          { className: "fy-empty hint" },
        ),
        textElement(doc, "p", say("forYou.disclaimer"), { className: "fy-disclaimer is-foot" }),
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
        dot.title = say("forYou.unread");
        leftMeta.append(dot);
      }
      const { seatObj } = seatObjectFor(item.line, item.seat);
      const seatHeading = formatSeatHeading(seatObj, item.seat, page.localDevice);
      leftMeta.append(te(doc, "span", item.line, { className: "tl-line-pill" }));
      const seatBtn = doc.createElement("button");
      seatBtn.type = "button";
      seatBtn.className = "tr-seat-tag";
      seatBtn.textContent = visible(seatHeading);
      seatBtn.title = visible(
        say("forYou.titleOpenSeatDetails", { seat: seatHeading, line: item.line }),
      );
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
              ? say("forYou.badgeQuestionAnswered")
              : item.dismissed
                ? say("forYou.badgeQuestionDismissed")
                : say("forYou.badgeNeedsAnswer"),
            { className: item.isWaitingQuestion ? "prio-tag is-p1" : "badge-muted" },
          ),
        );
      } else if (item.mark === "done") {
        leftMeta.append(te(doc, "span", say("forYou.badgeDone"), { className: "badge-ok" }));
      } else if (item.mark === "progress") {
        leftMeta.append(te(doc, "span", say("forYou.badgeProgress"), { className: "badge-muted" }));
      }

      const timeEl = te(doc, "span", agoText(item.ts, nowMs) || clock(item.ts), {
        className: "tr-card-age",
      });
      timeEl.title = visible(clock(item.ts));
      meta.append(leftMeta, timeEl);
      card.append(meta);

      // Surface active in-window prompt caveat right on the item when the reply composer is closed
      // (while open, buildSharedComposer displays the warning + "Enter session" once inside the box).
      if (item.isWaitingQuestion && activeReplyId !== item.id && hasInWindowPrompt(seatObj)) {
        card.append(
          textElement(doc, "p", say("forYou.windowCaveatShort", { seat: item.seat }), {
            className: "fy-window-caveat",
          }),
        );
      }

      const isLong = item.body.length > 260 || item.body.split("\n").length > 5;
      const isExpanded =
        !isLong ||
        item.isWaitingQuestion ||
        activeReplyId === item.id ||
        expandedItems.has(item.id);
      const bodyWrap = doc.createElement("div");
      bodyWrap.className = "fy-body-wrap";
      const extrasEl = renderMessageExtras(doc, item);
      if (item.body.trim() !== "" || extrasEl === null) {
        renderForYouMessageBody(
          doc,
          bodyWrap,
          item.body,
          {
            line: item.line,
            seat: item.seat,
            openLinkConfirm: drawerCtrl.openLinkConfirm,
          },
          { maxChars: isExpanded ? null : 240 },
        );
      }
      if (extrasEl !== null) {
        bodyWrap.append(extrasEl);
      }
      card.append(bodyWrap);

      // Show live delivery / non-delivery outcome if a reply was sent in this session (including
      // when an answer failed to arrive and `answered` flipped back to false!).
      const trackedReply = replySentByQuestion.get(item.id);
      if (trackedReply !== undefined) {
        maybeRefreshCrossLineTurnEnded(
          trackedReply.messageId,
          trackedReply.line,
          trackedReply.seat,
        );
        const outcome = drawerCtrl.getSentOutcome(
          trackedReply.messageId,
          trackedReply.line,
          trackedReply.seat,
          trackedReply.relayed,
        );
        if (outcome.state === "refused" || !item.answered) {
          const replyNoteEl = textElement(doc, "p", trackedReply.limitNotice ?? outcome.text, {
            className: `fy-sent-note${outcome.state === "refused" ? " is-error" : ""}`,
          });
          mountedSentNotes.set(trackedReply.messageId, replyNoteEl);
          card.append(replyNoteEl);
        }
        if (
          outcome.state !== "refused" &&
          isSentTurnEnded(trackedReply.messageId, trackedReply.line, trackedReply.seat)
        ) {
          card.append(
            buildTurnEndedButton(trackedReply.messageId, trackedReply.line, trackedReply.seat),
          );
        }
      }

      const acts = doc.createElement("div");
      acts.className = "fy-card-acts";
      if (isLong && !item.isWaitingQuestion && activeReplyId !== item.id) {
        const expBtn = doc.createElement("button");
        expBtn.type = "button";
        expBtn.className = "btn-subtle sm";
        expBtn.textContent = expandedItems.has(item.id)
          ? say("forYou.showLess")
          : say("forYou.readFullMessage");
        expBtn.addEventListener("click", () => {
          if (expandedItems.has(item.id)) expandedItems.delete(item.id);
          else {
            expandedItems.add(item.id);
            if (!item.read) void markMessages([item.id], "read");
          }
          render({ force: true });
        });
        acts.append(expBtn);
      } else if (!item.read && !item.isWaitingQuestion) {
        const readBtn = doc.createElement("button");
        readBtn.type = "button";
        readBtn.className = "btn-subtle sm";
        readBtn.textContent = say("forYou.markRead");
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
        te(doc, "span", activeReplyId === item.id ? say("forYou.closeReply") : say("forYou.reply")),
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
        render({ force: true });
      });
      acts.append(replyBtn);

      if (item.isWaitingQuestion) {
        const dismissBtn = doc.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "btn-subtle sm fy-dismiss-btn";
        dismissBtn.textContent = say("forYou.noAnswerNeeded");
        dismissBtn.addEventListener("click", () => {
          if (activeReplyId === item.id) activeReplyId = null;
          void markMessages([item.id], "dismissed");
        });
        acts.append(dismissBtn);
      }
      card.append(acts);

      // Inline reply composer: keeps the full original message directly above while writing.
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
                lastSeatStatusByMsg.set(res.messageId, seatOutcomeStatusSig(item.line, item.seat));
              }
              activeReplyId = null;
              replyDeliverNow = false;
              syncOutcomePoll({ resetDelay: true });
              render({ force: true });
            },
            onCancel: () => {
              activeReplyId = null;
              replyError = null;
              render({ force: true });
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
          ? say("forYou.foldHide", { count: grp.extra.length, seat: grp.seat })
          : unreadExtra > 0
            ? say("forYou.foldShowUnread", {
                count: grp.extra.length,
                seat: grp.seat,
                unread: unreadExtra,
              })
            : say("forYou.foldShow", { count: grp.extra.length, seat: grp.seat });
        foldBtn.addEventListener("click", () => {
          if (expandedFolds.has(grp.key)) {
            expandedFolds.delete(grp.key);
          } else {
            expandedFolds.add(grp.key);
            const extraUnread = grp.extra.filter((e) => !e.read).map((e) => e.id);
            if (extraUnread.length > 0) void markMessages(extraUnread, "read");
          }
          render({ force: true });
        });
        grpWrap.append(foldBtn);
        if (foldOpen) {
          for (const ex of grp.extra) grpWrap.append(renderItemCard(ex, true));
        }
      }
      listEl.append(grpWrap);
    }
    rootEl.append(listEl);

    if (unshownWaitingCount > 0) {
      rootEl.append(
        textElement(doc, "p", say("forYou.olderWaitingNote", { count: unshownWaitingCount }), {
          className: "fy-older-waiting-note hint",
        }),
      );
    }

    if (nextCursor !== null && !waitingOnly) {
      const moreWrap = doc.createElement("div");
      moreWrap.className = "fy-more-row";
      const moreBtn = doc.createElement("button");
      moreBtn.type = "button";
      moreBtn.id = "fy-load-more-btn";
      moreBtn.className = "btn-subtle sm";
      moreBtn.disabled = loadingMore;
      moreBtn.textContent = loadingMore ? say("forYou.loading") : say("forYou.loadOlder");
      moreBtn.addEventListener("click", () => void loadMore());
      moreWrap.append(moreBtn);
      rootEl.append(moreWrap);
    }
    rootEl.append(
      textElement(doc, "p", say("forYou.disclaimer"), { className: "fy-disclaimer is-foot" }),
    );
    forgetUnwritten();
  }

  return {
    element: rootEl,
    refreshInbox,
    refreshNotDelivered,
    scheduleNotDeliveredRefresh,
    syncNotDeliveredExpiry,
    loadMore,
    markMessages,
    openNewMessage,
    getThreadDecisionState,
    lookAtSeats,
    stopOutcomePoll,
    render,
  };
}
