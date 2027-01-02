// 0034 UI page API capability detection & protocol payload helpers (spec §4.13).
// Capabilities are determined strictly from `ui.info` (`api`, `version`, `presence`) and real
// request error codes — never from `local.status` fields or version-string heuristics.

import { getLanguage, ours } from "./i18n.js";
import { quoted, visible } from "./text.js";
import { t as say } from "./words-seat.js";

/** Honest message shown wherever sending a message to a seat is not supported by the local process. */
export const SENDING_UNAVAILABLE_MESSAGE =
  "Sending messages from this page is not available on this local process yet. Click Enter to continue in the host terminal.";

/** Shown outside the seat drawer where direct inline sending is not placed (decision 0042). */
export const WRITE_FROM_DETAILS_MESSAGE = "Write to a seat from its details.";

/** Shown whenever the user selects "Now" delivery in the seat composer (decision 0042). */
export const DELIVER_NOW_NOTE =
  "The session sees the message only when the command it is running is done. To stop a running command, enter the session and interrupt it.";

/** Shown when `rules.show.cannot_answer` lists the selected seat (decision 0042). */
export const CANNOT_ANSWER_WARNING =
  "This seat cannot reply to you under the current rules. You can still send; to allow replies, add person.* to its publish.allow in version 4 rules.";

/** Shown in the composer when the seat is waiting at a permission question (decision 0042). */
export const PERMISSION_WAIT_NOTE =
  "This does not answer the question it is waiting for: enter the session for that.";

/**
 * Formats the notice shown when opening another user's seat on a shared line.
 * @param {unknown} owner
 * @returns {string}
 */
export function formatForeignSeatNote(owner) {
  if (typeof owner === "string" && owner !== "") {
    return say("cap.foreignSeatNamed", { owner: quoted(owner) });
  }
  return say("cap.foreignSeatUnknown");
}

/**
 * Resolves and caches a seat's last known non-empty `device_name` so transient hub disconnects
 * do not flip `"laptop"` to `"the remote computer"` and back. Uses the remembered name only when
 * the state object is missing or carries `remote_reason`; once a seat moves to this computer
 * (`obj` present without `device_name` or `remote_reason`), forgets the old name.
 * @param {{ knownDeviceNames?: Map<string, string> }} store
 * @param {string | null | undefined} line
 * @param {string} seat
 * @param {Record<string, unknown> | null | undefined} obj
 * @returns {string | null}
 */
export function rememberSeatDeviceName(store, line, seat, obj) {
  if (!(store.knownDeviceNames instanceof Map)) {
    store.knownDeviceNames = new Map();
  }
  const key = `${line ?? ""}\0${seat}`;
  if (obj === null || obj === undefined) {
    return store.knownDeviceNames.get(key) ?? null;
  }
  const cur =
    typeof obj["device_name"] === "string" && obj["device_name"].trim() !== ""
      ? obj["device_name"].trim()
      : null;
  if (cur !== null) {
    store.knownDeviceNames.set(key, cur);
    return cur;
  }
  if ("remote_reason" in obj && obj["remote_reason"] !== undefined) {
    return store.knownDeviceNames.get(key) ?? null;
  }
  store.knownDeviceNames.delete(key);
  return null;
}

/**
 * Extracts `cannot_answer` seat names strictly from a `rules.show` response.
 * Never parses rules client-side.
 * @param {unknown} raw
 * @returns {Set<string> | null}
 */
export function parseCannotAnswer(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const arr = /** @type {Record<string, unknown>} */ (raw)["cannot_answer"];
  if (!Array.isArray(arr)) return null;
  return new Set(arr.filter((x) => typeof x === "string" && x !== ""));
}

/**
 * Builds the `msg.publish` request params for a person message to a seat (spec §4.14, decisions
 * 0042, 0055, 0059, #771).
 * - "When this turn ends" sends `deliver: "turn"`; "Now" sends `deliver: "now"` with `urgent: true`
 *   (and cannot be combined with `alsoTo`).
 * - Optional `replyTo` sets `reply_to` when replying from `"For you"`.
 * - Optional `parts` carries 1..8 structured `AskedPart` items (`{ kind: "quote", message_id }`,
 *   `{ kind: "quote", seat, text }`, or `{ kind: "file", name, text }`); omitted when empty.
 * - Optional `alsoTo` carries 1..4 other own seat names on the same line (excluding `input.seat`);
 *   omitted when empty.
 * @param {{
 *   seat: string,
 *   body: string,
 *   deliverNow: boolean,
 *   replyTo?: string | null,
 *   parts?: readonly import("./drawer-compose.js").AskedPart[] | null,
 *   alsoTo?: readonly string[] | null,
 * }} input
 * @returns {{
 *   subject: string,
 *   body: string,
 *   deliver: "turn" | "now",
 *   urgent?: true,
 *   reply_to?: string,
 *   parts?: import("./drawer-compose.js").AskedPart[],
 *   also_to?: string[],
 * }}
 */
export function buildPersonPublishParams(input) {
  const subject = `seat.${input.seat}`;
  const reply =
    typeof input.replyTo === "string" && input.replyTo !== "" ? { reply_to: input.replyTo } : {};
  const partsField =
    Array.isArray(input.parts) && input.parts.length > 0 ? { parts: [...input.parts] } : {};
  const others = Array.isArray(input.alsoTo)
    ? [
        ...new Set(
          input.alsoTo.filter((s) => typeof s === "string" && s !== "" && s !== input.seat),
        ),
      ]
    : [];
  const alsoField = others.length > 0 ? { also_to: others } : {};
  if (input.deliverNow && others.length === 0) {
    return {
      subject,
      body: input.body,
      deliver: "now",
      urgent: true,
      ...reply,
      ...partsField,
    };
  }
  return {
    subject,
    body: input.body,
    deliver: "turn",
    ...reply,
    ...partsField,
    ...alsoField,
  };
}

/**
 * Returns true when an error from `msg.publish` indicates the connected UI process does not list
 * `msg.publish` yet (never matches English error text so a single refusal cannot lock the page).
 * @param {{ code?: unknown, message?: unknown } | null | undefined} error
 * @returns {boolean}
 */
export function isSendingUnavailableError(error) {
  return error?.code === "not_listed";
}

/**
 * Formats a `msg.publish` failure for display without exposing cryptic raw codes when avoidable.
 * @param {{ code?: unknown, message?: unknown } | null | undefined} error
 * @returns {string}
 */
export function formatPersonPublishError(error) {
  if (isSendingUnavailableError(error)) return say("cap.sendingUnavailable");
  const code = typeof error?.code === "string" ? error.code : "";
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  switch (code) {
    case "offline":
      return message || say("cap.pubOffline");
    case "queue_full":
      return say("cap.pubQueueFull");
    case "limit_reached":
      return message || say("cap.pubLimitReached");
    case "body_too_large":
      return say("cap.pubBodyTooLarge");
    case "unknown_name":
      return /on this computer/i.test(message) ? message : say("cap.pubUnknownName");
    case "not_found":
      return message ? say("cap.pubNotFoundDetail", { message }) : say("cap.pubNotFound");
    case "hub_unsupported":
      return message || say("cap.pubHubUnsupported");
    case "unsupported_target":
      return message || say("cap.pubUnsupportedTarget");
    case "not_allowed":
      return message || say("cap.pubNotAllowed");
    case "unreachable":
      return say("cap.pubUnreachable");
    default:
      return (
        message || say("cap.pubUnknownError", { code: code || say("cap.unknownErrorFallback") })
      );
  }
}

/**
 * Extracts a `rejected`, `not_sent`, or `expired` run-log record carrying a `message_id`
 * (`log.query` / `log.follow`).
 * @param {Record<string, unknown> | null | undefined} record
 * @returns {{ type: "rejected" | "not_sent" | "expired", messageId: string, line: string, seat: string | null, reason: string, ts: string } | null}
 */
export function extractRejectedLogRecord(record) {
  if (record === null || record === undefined) return null;
  const type = record["type"];
  if (type !== "rejected" && type !== "not_sent" && type !== "expired") return null;
  const messageId = record["message_id"];
  if (typeof messageId !== "string" || messageId === "") return null;
  const line = typeof record["line"] === "string" ? record["line"] : "";
  const seat = typeof record["seat"] === "string" && record["seat"] !== "" ? record["seat"] : null;
  const fallbackReason =
    type === "expired" ? "expired" : type === "not_sent" ? "not_sent" : "refused";
  const reason =
    typeof record["reason"] === "string" && record["reason"].trim() !== ""
      ? record["reason"].trim()
      : fallbackReason;
  const ts = typeof record["ts"] === "string" ? record["ts"] : "";
  return { type, messageId, line, seat, reason, ts };
}

/**
 * Formats a `rejected`, `not_sent`, or `expired` log entry into a plain-English sentence,
 * branching on record `type` before `reason`, naming the remote computer or refusing seat when
 * known, and preserving unrecognized reasons safely.
 * @param {string} reason
 * @param {{ deviceName?: string | null, type?: string | null, seat?: string | null, hasParts?: boolean }} [opts]
 * @returns {string}
 */
export function formatRejectedReason(reason, opts = {}) {
  const clean = reason.trim();
  const deviceLabel =
    typeof opts.deviceName === "string" && opts.deviceName.trim() !== ""
      ? quoted(opts.deviceName.trim())
      : ours(say("cap.remoteComputer"));
  const seatLabel =
    typeof opts.seat === "string" && opts.seat.trim() !== "" ? opts.seat.trim() : "";
  /** @param {string} text */
  const withSeat = (text) =>
    seatLabel !== "" ? say("cap.forSeatPrefix", { seat: visible(seatLabel), text }) : text;

  if (opts.type === "expired") {
    // The person did it (batolin queue drop): not that it waited too long.
    if (clean === "dropped") return withSeat(say("cap.takenOutByYou"));
    if (/\bunregistered\b/i.test(clean)) {
      return withSeat(say("cap.expUnregistered"));
    }
    if (/not sent to the relay within the line's retention/i.test(clean)) {
      return withSeat(say("cap.expBeforeHub"));
    }
    return withSeat(say("cap.expBeforeDelivered"));
  }
  if (/hub_unsupported/i.test(clean)) {
    return withSeat(say("cap.rejHubUnsupported"));
  }
  if (opts.type === "not_sent") {
    if (/\bleft_line\b/i.test(clean)) {
      return withSeat(say("cap.notSentLeftLine"));
    }
    if (/\bleft_cloud\b/i.test(clean)) {
      return withSeat(say("cap.notSentLeftCloud"));
    }
    return withSeat(say("cap.notSentDropped"));
  }

  if (/rules no longer allow/i.test(clean)) {
    const where =
      typeof opts.deviceName === "string" && opts.deviceName.trim() !== ""
        ? quoted(opts.deviceName.trim())
        : ours(say("cap.thatComputer"));
    return withSeat(say("cap.rejRulesNoLongerAllow", { device: where }));
  }
  if (/unsupported_target/i.test(clean)) {
    if (opts.hasParts === true || /\bparts\b|envelope.*3|quote|file/i.test(clean)) {
      return withSeat(say("cap.rejTargetOldParts", { device: deviceLabel }));
    }
    return withSeat(say("cap.rejTargetOldPerson", { device: deviceLabel }));
  }
  if (/\bexpired\b/i.test(clean)) {
    return withSeat(say("cap.rejExpired"));
  }
  if (/\bleft_line\b/i.test(clean)) {
    return withSeat(say("cap.notSentLeftLine"));
  }
  if (/\bleft_cloud\b/i.test(clean)) {
    return withSeat(say("cap.notSentLeftCloud"));
  }
  if (/\bnot_sent\b/i.test(clean)) {
    return withSeat(say("cap.notSentDropped"));
  }
  if (/\bqueue_full\b/i.test(clean)) {
    return withSeat(say("cap.rejQueueFull"));
  }
  if (/\bnot_allowed\b/i.test(clean)) {
    return withSeat(say("cap.rejNotAllowed"));
  }
  if (/\bunregistered\b/i.test(clean)) {
    return withSeat(say("cap.rejUnregistered"));
  }
  if (/\boffline\b/i.test(clean)) {
    return withSeat(say("cap.rejOffline"));
  }
  if (/\bbad_request\b/i.test(clean)) {
    return withSeat(say("cap.rejBadRequest"));
  }
  return withSeat(
    clean !== "" ? say("cap.rejGenericReason", { reason: visible(clean) }) : say("cap.rejGeneric"),
  );
}

/**
 * Extracts a `handed` run-log record carrying a `message_id` (`log.query` / `log.follow`).
 * @param {Record<string, unknown> | null | undefined} record
 * @returns {{ messageId: string, line: string, seat: string | null, ts: string } | null}
 */
export function extractHandedLogRecord(record) {
  if (record === null || record === undefined || record["type"] !== "handed") return null;
  const messageId = record["message_id"];
  if (typeof messageId !== "string" || messageId === "") return null;
  const line = typeof record["line"] === "string" ? record["line"] : "";
  const seat = typeof record["seat"] === "string" && record["seat"] !== "" ? record["seat"] : null;
  const ts = typeof record["ts"] === "string" ? record["ts"] : "";
  return { messageId, line, seat, ts };
}

/**
 * Quiet action text shown under a person's message to a local seat when the turn that took the
 * message ended in the ordinary way without a `reply_to` answer (spec §4.13, #780).
 * Never says "done" or "finished".
 */
export const TURN_ENDED_NO_ANSWER_MESSAGE = "Its turn ended, with no answer here.";

/**
 * @typedef {{
 *   messageId: string,
 *   line: string,
 *   seat: string,
 *   instance: string | null,
 *   ts: string,
 * }} TurnEndedLogRecord
 * @typedef {Map<string, Map<string, TurnEndedLogRecord>>} TurnEndedStore
 */

/**
 * Extracts a `turn_ended` run-log record (`log.query` / `log.follow`, spec §4.14).
 * @param {Record<string, unknown> | null | undefined} record
 * @returns {TurnEndedLogRecord | null}
 */
export function extractTurnEndedLogRecord(record) {
  if (record === null || record === undefined || record["type"] !== "turn_ended") return null;
  const messageId = record["message_id"];
  if (typeof messageId !== "string" || messageId === "") return null;
  const seat = record["seat"];
  if (typeof seat !== "string" || seat === "") return null;
  const line = typeof record["line"] === "string" ? record["line"] : "";
  const instance =
    typeof record["instance"] === "string" && record["instance"] !== "" ? record["instance"] : null;
  const ts = typeof record["ts"] === "string" ? record["ts"] : "";
  return { messageId, line, seat, instance, ts };
}

/**
 * Records a `turn_ended` entry into `store` keyed by `messageId` and `seat`.
 * Returns `true` when `store` gained or updated an entry.
 * @param {TurnEndedStore | null | undefined} store
 * @param {TurnEndedLogRecord} entry
 * @returns {boolean}
 */
export function recordTurnEnded(store, entry) {
  if (!(store instanceof Map)) return false;
  let bySeat = store.get(entry.messageId);
  if (bySeat === undefined) {
    bySeat = new Map();
    store.set(entry.messageId, bySeat);
  }
  const prev = bySeat.get(entry.seat);
  const changed =
    prev === undefined ||
    prev.line !== entry.line ||
    prev.instance !== entry.instance ||
    prev.ts !== entry.ts;
  bySeat.set(entry.seat, entry);
  return changed;
}

/**
 * Looks up a `turn_ended` record for `(messageId, seat)` (matching `line` when both are non-empty).
 * @param {ReadonlyMap<string, ReadonlyMap<string, TurnEndedLogRecord>> | null | undefined} store
 * @param {string} messageId
 * @param {string} seat
 * @param {string | null | undefined} [line]
 * @returns {TurnEndedLogRecord | null}
 */
export function getTurnEndedForSeat(store, messageId, seat, line = null) {
  if (store === null || store === undefined || messageId === "" || seat === "") return null;
  const rec = store.get(messageId)?.get(seat) ?? null;
  if (rec === null) return null;
  if (typeof line === "string" && line !== "" && rec.line !== "" && rec.line !== line) {
    return null;
  }
  return rec;
}

/**
 * Returns true when an arrived (non-rejected) message has `reply_to === messageId` (spec §4.13 &
 * §4.14: any `mark` or `subject` counts as an answer, while a refused/not-sent/expired reply does
 * not; for multi-recipient `also_to` messages, each recipient seat is judged independently).
 * @param {string} messageId
 * @param {Iterable<Record<string, unknown>> | null | undefined} messages
 * @param {{
 *   seat?: string | null | undefined,
 *   isMultiRecipient?: boolean | undefined,
 *   rejectedMessages?: ReadonlyMap<string, unknown> | null | undefined,
 *   extraReplies?: Iterable<{ id?: string | null | undefined, replyTo?: string | null | undefined, seat?: string | null | undefined }> | null | undefined,
 * }} [opts]
 * @returns {boolean}
 */
export function hasArrivedReplyToMessage(messageId, messages, opts = {}) {
  if (messageId === "") return false;
  const rejMap = opts.rejectedMessages ?? null;
  const targetSeat = typeof opts.seat === "string" && opts.seat !== "" ? opts.seat : null;
  const perSeat = opts.isMultiRecipient === true && targetSeat !== null;

  if (messages !== null && messages !== undefined) {
    for (const m of messages) {
      if (m === null || typeof m !== "object") continue;
      const replyTo = typeof m["reply_to"] === "string" ? m["reply_to"] : "";
      if (replyTo !== messageId) continue;
      const id = typeof m["id"] === "string" ? m["id"] : "";
      if (id !== "" && rejMap?.has(id) === true) continue;
      const from =
        m["from"] !== null && typeof m["from"] === "object"
          ? /** @type {Record<string, unknown>} */ (m["from"])
          : null;
      if (from?.["kind"] === "person") continue;
      if (perSeat) {
        if (
          from?.["kind"] === "seat" &&
          typeof from["name"] === "string" &&
          from["name"] !== "" &&
          from["name"] !== targetSeat
        ) {
          continue;
        }
      }
      return true;
    }
  }

  if (opts.extraReplies !== null && opts.extraReplies !== undefined) {
    for (const r of opts.extraReplies) {
      if (r === null || typeof r !== "object") continue;
      if (r.replyTo !== messageId) continue;
      const id = typeof r.id === "string" ? r.id : "";
      if (id !== "" && rejMap?.has(id) === true) continue;
      if (perSeat && typeof r.seat === "string" && r.seat !== "" && r.seat !== targetSeat) {
        continue;
      }
      return true;
    }
  }

  return false;
}

/**
 * Returns true when `obj` is an own seat on this computer whose conversation the page can show
 * (`seat.transcript.follow`, spec §4.13, #780).
 * @param {Record<string, unknown> | null | undefined} obj
 * @param {{
 *   localDevice?: string | null | undefined,
 *   me?: string | null | undefined,
 *   adapters?: readonly unknown[] | null | undefined,
 *   knownDeviceNames?: Map<string, string> | null | undefined,
 *   line?: string | null | undefined,
 *   seat?: string | null | undefined,
 * }} [opts]
 * @returns {boolean}
 */
export function canShowSeatConversation(obj, opts = {}) {
  if (obj === null || obj === undefined || typeof obj !== "object" || !("instance" in obj)) {
    return false;
  }
  const owner = typeof obj["user"] === "string" ? obj["user"] : "";
  const me = typeof opts.me === "string" ? opts.me : "";
  if (owner !== "" && me !== "" && owner !== me) return false;
  if ("remote_reason" in obj && obj["remote_reason"] !== undefined) return false;
  const localDev = typeof opts.localDevice === "string" ? opts.localDevice : "";
  const seatName =
    typeof opts.seat === "string" && opts.seat !== ""
      ? opts.seat
      : typeof obj["seat"] === "string"
        ? obj["seat"]
        : "";
  const dev =
    opts.knownDeviceNames instanceof Map && seatName !== ""
      ? rememberSeatDeviceName(
          { knownDeviceNames: opts.knownDeviceNames },
          opts.line,
          seatName,
          obj,
        )
      : typeof obj["device_name"] === "string" && obj["device_name"].trim() !== ""
        ? obj["device_name"].trim()
        : null;
  if (dev !== null && dev !== "" && localDev !== "" && dev !== localDev) return false;
  const host = typeof obj["host"] === "string" ? obj["host"] : "";
  const ad = findAdapterDeclaration(host, opts.adapters);
  if (ad !== null && ad.transcript === false) return false;
  return true;
}

/** Shown while `msg.sent` reports `waiting` for the hub to accept a relayed message. */
export const RELAYED_WAITING_MESSAGE = "Accepted here, waiting for the hub";

/** Shown once `msg.sent` reports `taken` (the hub accepted the relayed message). */
export const RELAYED_TAKEN_MESSAGE = "Sent on to the other computer";

/** Fallback shown when `msg.sent` returns `unknown` or is unavailable for a remote seat (decision 0042). */
export const RELAYED_SENT_MESSAGE = "Passed on to the hub. If it is refused, this says so.";

/**
 * Parses a `msg.sent` response (spec §4.14, decision 0042).
 * @param {unknown} raw
 * @returns {{ state: "waiting", connected: boolean } | { state: "taken" } | { state: "refused", reason: string } | { state: "unknown" } | null}
 */
export function parseMsgSentResult(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  switch (obj["state"]) {
    case "waiting":
      return { state: "waiting", connected: obj["connected"] === true };
    case "taken":
      return { state: "taken" };
    case "refused":
      return {
        state: "refused",
        reason:
          typeof obj["reason"] === "string" && obj["reason"].trim() !== ""
            ? obj["reason"].trim()
            : "refused",
      };
    case "unknown":
      return { state: "unknown" };
    default:
      return null;
  }
}

/**
 * Formats a timestamp as local HH:MM, prefixed with "tomorrow " when not on `now`'s local date
 * (matching #712).
 * @param {unknown} at
 * @param {number} [now]
 * @returns {string | null}
 */
function clock(at, now = Date.now()) {
  const ms = typeof at === "string" ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const time = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === new Date(now).toDateString()
    ? time
    : say("cap.tomorrowTime", { time });
}

/**
 * Formats a `msg.publish` wake-up limit notice from `deliveries[].limited_by` and `near_limit`,
 * matching `packages/local/src/near-limit.ts`. Returns `null` when the seat was not rate-limited.
 * @param {{
 *   seat: string,
 *   deliveries?: readonly { seat?: unknown, mode?: unknown, limited_by?: unknown }[] | null,
 *   nearLimit?: { limit?: unknown, resets_at?: unknown } | null,
 *   now?: number,
 * }} input
 * @returns {string | null}
 */
export function formatDeliveryLimitNotice(input) {
  const deliveries = Array.isArray(input.deliveries) ? input.deliveries : [];
  const d = deliveries.find((row) => row?.seat === input.seat);
  const limitedBy = typeof d?.limited_by === "string" && d.limited_by !== "" ? d.limited_by : null;
  if (limitedBy === null) return null;
  switch (limitedBy) {
    case "seat_hour":
      return say("cap.limitSeatHour");
    case "sender_seat_hour":
      return say("cap.limitSenderSeatHour");
    case "person_seat_hour":
      return say("cap.limitPersonSeatHour");
    case "line_day": {
      const back = clock(input.nearLimit?.resets_at, input.now);
      return back !== null
        ? say("cap.limitLineDayBack", { time: ours(back) })
        : say("cap.limitLineDay");
    }
    default:
      return say("cap.limitOther");
  }
}

/**
 * @typedef {{
 *   api: number,
 *   version: string,
 *   presence: string[],
 *   supportsApiV1: boolean,
 *   supportsPassphrase: boolean,
 * }} UiCapabilities
 */

/**
 * Parses a `ui.info` response into page capabilities.
 * @param {unknown} raw
 * @returns {UiCapabilities}
 */
export function parseUiInfo(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return {
      api: 0,
      version: "",
      presence: [],
      supportsApiV1: false,
      supportsPassphrase: false,
    };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const api = typeof obj["api"] === "number" && Number.isFinite(obj["api"]) ? obj["api"] : 0;
  const version = typeof obj["version"] === "string" ? obj["version"] : "";
  const presence = Array.isArray(obj["presence"])
    ? obj["presence"].filter((x) => typeof x === "string" && x !== "")
    : [];
  return {
    api,
    version,
    presence,
    supportsApiV1: api >= 1,
    supportsPassphrase: presence.includes("passphrase"),
  };
}

/**
 * Extracts the UI language (`"en"` | `"zh"`) from a `ui.info` response (spec §4.13, decision 0054).
 * Defaults to `"en"` when absent or unrecognized (older UI servers).
 * @param {unknown} raw
 * @returns {"en" | "zh"}
 */
export function parseUiLanguage(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return "en";
  return /** @type {Record<string, unknown>} */ (raw)["language"] === "zh" ? "zh" : "en";
}

/**
 * Returns true when `ui.info`'s `version` changed compared to the initial version loaded by this
 * tab, signaling that the user should refresh (spec §4.13).
 * @param {string} initialVersion
 * @param {string} nextVersion
 */
export function hasVersionChanged(initialVersion, nextVersion) {
  return initialVersion !== "" && nextVersion !== "" && initialVersion !== nextVersion;
}

/**
 * @typedef {{
 *   where: "local" | "remote",
 *   opened: boolean,
 *   command: {
 *     argv: string[],
 *     env: Record<string, string>,
 *     shell: string,
 *     device_name: string | null,
 *   },
 * }} SeatEnterResult
 */

/**
 * Parses a `seat.enter` response without synthesizing fallback shell commands.
 * @param {unknown} raw
 * @returns {SeatEnterResult | null}
 */
export function parseSeatEnterResult(raw) {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const cmdRaw = obj["command"];
  if (cmdRaw === null || cmdRaw === undefined || typeof cmdRaw !== "object") return null;
  const cmd = /** @type {Record<string, unknown>} */ (cmdRaw);
  const shell = typeof cmd["shell"] === "string" ? cmd["shell"] : "";
  const argv = Array.isArray(cmd["argv"]) ? cmd["argv"].filter((x) => typeof x === "string") : [];
  /** @type {Record<string, string>} */
  const env = {};
  if (cmd["env"] !== null && typeof cmd["env"] === "object" && !Array.isArray(cmd["env"])) {
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (cmd["env"]))) {
      if (typeof v === "string") env[k] = v;
    }
  }
  const device_name = typeof cmd["device_name"] === "string" ? cmd["device_name"] : null;
  const where = obj["where"] === "remote" ? "remote" : "local";
  return {
    where,
    opened: obj["opened"] === true,
    command: { argv, env, shell, device_name },
  };
}

/**
 * Offline fallback account variables for built-in hosts whose adapter has not said `hello` yet
 * (matching `builtinSeatFacts` in `packages/local/src/local/seat-session.ts`). Whenever an adapter
 * is present in `local.status.adapters`, its declared `accounts` and `account_env` take precedence.
 */
const OFFLINE_SINGLE_ACCOUNT_HOSTS = new Set(["antigravity", "opencode"]);
const OFFLINE_DIR_ENV = {
  "claude-code": "CLAUDE_CONFIG_DIR",
  dsh: "DSH_HOME",
  codex: "CODEX_HOME",
};

/**
 * @typedef {{
 *   host: string,
 *   accounts: "single" | "config_dir",
 *   accountEnv: string[],
 *   instances: "per_batch" | "resident",
 *   defaultCapabilities: { push: string[], take: string[], confirms: boolean } | null,
 *   permissionModes: string[],
 *   skipPermissionModes: string[],
 *   sessionPermissionModes: string[],
 *   readOnlyPermissionModes: string[],
 *   sandboxWriteModes: string[],
 *   guardedWriteModes: string[],
 *   seatSocketModes: string[],
 *   seatSocketFor: "sandbox" | "tool" | null,
 *   defaultPermissionMode: string | null,
 *   openCommand: string[] | null,
 *   attachCommand: string[] | null,
 *   transcript: boolean | null,
 *   defaultAccount: "explicit" | "implicit" | null,
 *   startOptions: string[],
 * }} NormalizedAdapterDeclaration
 */

/** @param {unknown} list @returns {string[]} */
function stringArray(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((v) => typeof v === "string" && v !== "");
}

/**
 * Looks up and normalizes `host`'s declaration from `local.status.adapters` (spec §4.14).
 * Returns `null` when `host` is empty or no online adapter entry matches `host`.
 * @param {string | null | undefined} host
 * @param {readonly unknown[] | null | undefined} [adapters]
 * @returns {NormalizedAdapterDeclaration | null}
 */
export function findAdapterDeclaration(host, adapters = []) {
  const cleanHost = typeof host === "string" ? host.trim() : "";
  if (cleanHost === "" || !Array.isArray(adapters)) return null;
  const raw = adapters.find(
    (a) =>
      a !== null &&
      typeof a === "object" &&
      /** @type {Record<string, unknown>} */ (a)["host"] === cleanHost,
  );
  if (raw === undefined || raw === null || typeof raw !== "object") return null;
  const ad = /** @type {Record<string, unknown>} */ (raw);
  const capsRaw =
    ad["default_capabilities"] !== null && typeof ad["default_capabilities"] === "object"
      ? /** @type {Record<string, unknown>} */ (ad["default_capabilities"])
      : null;
  const openCmd = Array.isArray(ad["open_command"]) ? stringArray(ad["open_command"]) : null;
  const attachCmd = Array.isArray(ad["attach_command"]) ? stringArray(ad["attach_command"]) : null;
  return {
    host: cleanHost,
    accounts: ad["accounts"] === "single" ? "single" : "config_dir",
    accountEnv: stringArray(ad["account_env"]),
    instances: ad["instances"] === "per_batch" ? "per_batch" : "resident",
    defaultCapabilities:
      capsRaw !== null
        ? {
            push: stringArray(capsRaw["push"]),
            take: stringArray(capsRaw["take"]),
            confirms: capsRaw["confirms"] === true,
          }
        : null,
    permissionModes: stringArray(ad["permission_modes"]),
    skipPermissionModes: stringArray(ad["skip_permission_modes"]),
    sessionPermissionModes: stringArray(ad["session_permission_modes"]),
    readOnlyPermissionModes: stringArray(ad["read_only_permission_modes"]),
    sandboxWriteModes: stringArray(ad["sandbox_write_modes"]),
    guardedWriteModes: stringArray(ad["guarded_write_modes"]),
    seatSocketModes: stringArray(ad["seat_socket_modes"]),
    seatSocketFor:
      ad["seat_socket_for"] === "tool"
        ? "tool"
        : ad["seat_socket_for"] === "sandbox"
          ? "sandbox"
          : null,
    defaultPermissionMode:
      typeof ad["default_permission_mode"] === "string" && ad["default_permission_mode"] !== ""
        ? ad["default_permission_mode"]
        : null,
    openCommand: openCmd !== null && openCmd.length > 0 ? openCmd : null,
    attachCommand: attachCmd !== null && attachCmd.length > 0 ? attachCmd : null,
    transcript: typeof ad["transcript"] === "boolean" ? ad["transcript"] : null,
    defaultAccount:
      ad["default_account"] === "explicit"
        ? "explicit"
        : ad["default_account"] === "implicit"
          ? "implicit"
          : null,
    startOptions: stringArray(ad["start_options"]),
  };
}

/**
 * Returns true when `host` uses a single global login (`accounts: "single"`, no `config_dir`),
 * reading `local.status.adapters` first and falling back to offline built-in knowledge only when
 * no adapter entry is online.
 * @param {string} host
 * @param {readonly unknown[] | null | undefined} [adapters]
 * @returns {boolean}
 */
export function isSingleAccountHost(host, adapters = []) {
  const cleanHost = host.trim();
  const ad = findAdapterDeclaration(cleanHost, adapters);
  if (ad !== null) return ad.accounts === "single";
  return OFFLINE_SINGLE_ACCOUNT_HOSTS.has(cleanHost);
}

/**
 * Collects all host identifiers known on this device for the Operations `#acct-add-host` picker,
 * preserving external or ACP host names alongside built-in adapters.
 * @param {Record<string, unknown> | null | undefined} localRawStatus
 * @param {readonly { host?: unknown }[] | null | undefined} [rawAccountsList]
 * @returns {string[]}
 */
export function collectAccountHostOptions(localRawStatus, rawAccountsList = []) {
  /** @type {Set<string>} */
  const seen = new Set();
  /** @param {unknown} h */
  const add = (h) => {
    if (typeof h === "string" && h.trim() !== "") seen.add(h.trim());
  };
  for (const key of ["adapters", "builtin_adapters", "configured_accounts"]) {
    const arr = localRawStatus?.[key];
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (item !== null && typeof item === "object") {
          add(/** @type {Record<string, unknown>} */ (item)["host"]);
        }
      }
    }
  }
  if (Array.isArray(localRawStatus?.["declared_hosts"])) {
    for (const h of localRawStatus["declared_hosts"]) add(h);
  }
  if (Array.isArray(rawAccountsList)) {
    for (const item of rawAccountsList) add(item?.host);
  }
  for (const builtin of ["claude-code", "codex", "dsh", "antigravity", "opencode"]) {
    add(builtin);
  }
  return [...seen];
}

/**
 * Builds the `account.add` / `account.remove` request params (`{ host, env }`) matching
 * `packages/local/src/local/accounts.ts`, driven by `local.status.adapters`.
 * @param {string} host
 * @param {string} configDir
 * @param {readonly { host?: unknown, account_env?: unknown, accounts?: unknown }[]} [adapters]
 * @returns {{ host: string, env: Record<string, string> }}
 */
export function accountEnvPayload(host, configDir, adapters = []) {
  const cleanHost = host.trim();
  const cleanDir = configDir.trim();
  const ad = findAdapterDeclaration(cleanHost, adapters);
  if (ad !== null) {
    if (ad.accounts === "single" || ad.accountEnv.length === 0 || cleanDir === "") {
      return { host: cleanHost, env: {} };
    }
    const envVar = ad.accountEnv[0] ?? "";
    return envVar === ""
      ? { host: cleanHost, env: {} }
      : { host: cleanHost, env: { [envVar]: cleanDir } };
  }
  if (OFFLINE_SINGLE_ACCOUNT_HOSTS.has(cleanHost)) {
    return { host: cleanHost, env: {} };
  }
  const fallbackVar =
    OFFLINE_DIR_ENV[/** @type {keyof typeof OFFLINE_DIR_ENV} */ (cleanHost)] ?? "";
  if (fallbackVar === "" || cleanDir === "") {
    return { host: cleanHost, env: {} };
  }
  return { host: cleanHost, env: { [fallbackVar]: cleanDir } };
}

const SANDBOX_ONLY_MODES = new Set(["workspace-write", "danger-full-access"]);
const OFFLINE_SANDBOX_HOSTS = new Set(["codex", "dsh"]);

/**
 * Resolves a seat's known sandbox or permission mode strictly from live reported data (never
 * guessing by prefix, never fabricating a mode when unreported, and distinguishing OS sandboxes
 * from rule-based permission modes such as OpenCode's `seat_socket_for: "tool"`):
 *   1. `o.sandbox` or `o.permission_mode` on the seat's state object;
 *   2. an entry in `local.status.wildcard_seats` on `line` whose `names` list explicitly contains
 *      `seat` and whose `kind` equals `o.host` (`w.permission_mode`, or the online adapter's
 *      `default_permission_mode` when the wildcard omitted `permission_mode`).
 * @param {Record<string, unknown> | null | undefined} o
 * @param {{
 *   line?: string | null,
 *   adapters?: readonly unknown[] | null,
 *   wildcardSeats?: readonly Record<string, unknown>[] | null,
 * }} [opts]
 * @returns {{ mode: string, isSandbox: boolean } | null}
 */
export function resolveSeatSandbox(o, opts = {}) {
  if (o === null || o === undefined || typeof o !== "object") return null;
  const seat = typeof o["seat"] === "string" ? o["seat"] : "";
  const line =
    typeof opts.line === "string" && opts.line !== ""
      ? opts.line
      : typeof o["line"] === "string"
        ? o["line"]
        : "";
  const host = typeof o["host"] === "string" ? o["host"] : "";
  const ad = findAdapterDeclaration(host, opts.adapters);

  /** @type {string | null} */
  let mode = null;
  let fromExplicitSandbox = false;
  if (typeof o["sandbox"] === "string" && o["sandbox"].trim() !== "") {
    mode = o["sandbox"].trim();
    fromExplicitSandbox = true;
  } else if (typeof o["permission_mode"] === "string" && o["permission_mode"].trim() !== "") {
    mode = o["permission_mode"].trim();
  } else if (typeof o["mode"] === "string" && o["mode"].trim() !== "") {
    mode = o["mode"].trim();
  } else if (
    seat !== "" &&
    host !== "" &&
    !("remote_reason" in o) &&
    Array.isArray(opts.wildcardSeats)
  ) {
    const wc = opts.wildcardSeats.find(
      (w) =>
        w !== null &&
        typeof w === "object" &&
        (line === "" || w["line"] === line) &&
        w["kind"] === host &&
        Array.isArray(w["names"]) &&
        w["names"].includes(seat),
    );
    if (wc !== undefined) {
      mode =
        typeof wc["permission_mode"] === "string" && wc["permission_mode"].trim() !== ""
          ? wc["permission_mode"].trim()
          : (ad?.defaultPermissionMode ?? null);
    }
  }
  if (mode === null || mode === "") return null;

  let isSandbox = false;
  if (fromExplicitSandbox || SANDBOX_ONLY_MODES.has(mode)) {
    isSandbox = true;
  } else if (ad !== null) {
    if (ad.seatSocketFor === "tool") {
      isSandbox = false;
    } else if (
      ad.sandboxWriteModes.length > 0 ||
      ad.seatSocketFor === "sandbox" ||
      ad.permissionModes.some((m) => SANDBOX_ONLY_MODES.has(m)) ||
      (ad.seatSocketModes.length > 0 &&
        ad.guardedWriteModes.length === 0 &&
        ad.permissionModes.length === 0)
    ) {
      isSandbox = true;
    }
  } else {
    isSandbox = OFFLINE_SANDBOX_HOSTS.has(host);
  }
  return { mode, isSandbox };
}

/**
 * Resolves localized reason + remedy for a known sandbox / tool `reply_blocked` code
 * (spec §4.11 "Codex", §4.14 `reply_blocked`, matching `packages/local/src/cli/reply-blocked.ts`).
 * @param {string} reason
 * @param {boolean} byTool
 * @returns {{ why: string, action: string } | null}
 */
function replyBlockedCopy(reason, byTool) {
  switch (reason) {
    case "declared":
      return { why: say("cap.rbDeclaredWhy"), action: say("cap.rbDeclaredAction") };
    case "collaborators":
      return { why: say("cap.rbCollabWhy"), action: say("cap.rbCollabAction") };
    case "line_pending":
      return { why: say("cap.rbLinePendingWhy"), action: say("cap.rbLinePendingAction") };
    case "platform":
      return byTool
        ? { why: say("cap.rbToolPlatformWhy"), action: say("cap.rbToolPlatformAction") }
        : { why: say("cap.rbPlatformWhy"), action: say("cap.rbPlatformAction") };
    case "socket_path":
      return { why: say("cap.rbSocketPathWhy"), action: say("cap.rbSocketPathAction") };
    case "socket_failed":
      return { why: say("cap.rbSocketFailedWhy"), action: say("cap.rbSocketFailedAction") };
    default:
      return null;
  }
}

/**
 * @typedef {{
 *   reason: string,
 *   receives: boolean,
 *   passesByItself: boolean,
 *   badge: string,
 *   summary: string,
 *   action: string,
 *   fullText: string,
 * }} ReplyBlockedDescription
 */

/**
 * Explains why a seat with `reply_blocked` cannot answer, and what to do (spec §4.11, §4.14).
 * Returns `null` when `reason` is null/empty. Unknown non-empty strings still surface clearly.
 * @param {unknown} reason
 * @param {{
 *   cause?: string | null | undefined,
 *   host?: string | null | undefined,
 *   adapters?: readonly unknown[] | null | undefined,
 *   seatSocketFor?: "sandbox" | "tool" | null | undefined,
 * }} [opts]
 * @returns {ReplyBlockedDescription | null}
 */
export function describeReplyBlocked(reason, opts = {}) {
  if (typeof reason !== "string" || reason.trim() === "") return null;
  const r = reason.trim();
  const sep = getLanguage() === "zh" ? "" : " ";
  const cleanCause =
    typeof opts.cause === "string" && opts.cause.trim() !== ""
      ? visible(opts.cause.trim()).slice(0, 200)
      : null;

  if (r === "no_tool") {
    const summary = say("cap.rbNoToolSummary");
    const action = say("cap.rbNoToolAction");
    return {
      reason: r,
      receives: false,
      passesByItself: false,
      badge: say("cap.rbBadgeCannotAnswer"),
      summary,
      action,
      fullText: `${summary}${sep}${action}`,
    };
  }

  const ad = findAdapterDeclaration(opts.host, opts.adapters);
  const byTool =
    opts.seatSocketFor === "tool" ||
    ad?.seatSocketFor === "tool" ||
    (ad === null && opts.host === "opencode");
  const entry = replyBlockedCopy(r, byTool);
  if (entry !== null) {
    const passesByItself = r === "line_pending";
    const summary = passesByItself
      ? say("cap.rbPendingSummary", { why: ours(entry.why) })
      : byTool
        ? r === "socket_failed" && cleanCause !== null
          ? say("cap.rbToolSummaryCause", { why: ours(entry.why), cause: cleanCause })
          : say("cap.rbToolSummary", { why: ours(entry.why) })
        : r === "socket_failed" && cleanCause !== null
          ? say("cap.rbSandboxSummaryCause", { why: ours(entry.why), cause: cleanCause })
          : say("cap.rbSandboxSummary", { why: ours(entry.why) });
    return {
      reason: r,
      receives: true,
      passesByItself,
      badge: passesByItself ? say("cap.rbBadgeAnswerPending") : say("cap.rbBadgeReceivesOnly"),
      summary,
      action: entry.action,
      fullText: `${summary}${sep}${entry.action}`,
    };
  }

  const safeReason = visible(r);
  const summary = say("cap.rbUnknownSummary", { reason: safeReason });
  const action = say("cap.rbUnknownAction");
  return {
    reason: r,
    receives: true,
    passesByItself: false,
    badge: say("cap.rbBadgeCannotAnswer"),
    summary,
    action,
    fullText: `${summary}${sep}${action}`,
  };
}

/**
 * @typedef {"never" | "host_decides" | "reported" | "unknown"} SeatAsksKind
 * @typedef {{
 *   user: string,
 *   name: string,
 *   deliver: "now" | "turn" | "passive" | "hold",
 * }} SeatOpenedToPeer
 * @typedef {{
 *   asks: SeatAsksKind,
 *   rawAsks: "never" | "host_decides" | "reported" | null,
 *   mode: string | null,
 *   openedTo: SeatOpenedToPeer[],
 *   namesText: string,
 *   peersWithDeliverText: string,
 *   opensUnasked: boolean,
 *   badge: string | null,
 *   heading: string,
 *   summary: string,
 *   action: string | null,
 *   fullText: string,
 * }} SeatOpenExposureDescription
 */

/**
 * Returns true when `o` is a seat on this computer that is open to at least one other user AND
 * runs commands without asking (`asks === "never"` and non-empty `opened_to`, spec §4.14, §5.11,
 * decision 0065, matching `cli/opened.ts` `opensUnasked`). Never true for off-computer seats or
 * unknown `asks` (`null`).
 * @param {Record<string, unknown> | null | undefined} o
 * @param {{ localDevice?: string | null | undefined }} [opts]
 * @returns {boolean}
 */
export function isSeatOpenUnasked(o, opts = {}) {
  if (o === null || o === undefined || typeof o !== "object" || "remote_reason" in o) {
    return false;
  }
  const dev = typeof o["device_name"] === "string" ? o["device_name"].trim() : "";
  if (
    dev !== "" &&
    typeof opts.localDevice === "string" &&
    opts.localDevice !== "" &&
    dev !== opts.localDevice
  ) {
    return false;
  }
  return o["asks"] === "never" && Array.isArray(o["opened_to"]) && o["opened_to"].length > 0;
}

/**
 * Describes a local seat's cross-user exposure and command-asking posture (spec §4.14 `asks`,
 * `mode`, `opened_to`, decision 0065).
 *
 * Strict security invariants:
 * - Only applies to seats on this computer that have a non-empty `opened_to` array; returns `null`
 *   for off-computer seats, `opened_to: []`, `opened_to: null`, or older local processes omitting
 *   the 0065 fields.
 * - `asks === null` (or any unrecognized value) is classified as `"unknown"` and NEVER described
 *   or styled as safe or asking.
 * - `asks === "reported"` states only the reported `mode` without claiming it is safe or limited.
 *
 * @param {Record<string, unknown> | null | undefined} o
 * @param {{ localDevice?: string | null | undefined }} [opts]
 * @returns {SeatOpenExposureDescription | null}
 */
export function describeSeatOpenExposure(o, opts = {}) {
  if (o === null || o === undefined || typeof o !== "object" || "remote_reason" in o) {
    return null;
  }
  const dev = typeof o["device_name"] === "string" ? o["device_name"].trim() : "";
  if (
    dev !== "" &&
    typeof opts.localDevice === "string" &&
    opts.localDevice !== "" &&
    dev !== opts.localDevice
  ) {
    return null;
  }
  const rawList = o["opened_to"];
  if (!Array.isArray(rawList) || rawList.length === 0) return null;

  /** @type {SeatOpenedToPeer[]} */
  const openedTo = [];
  for (const item of rawList) {
    if (item === null || item === undefined || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const rec = /** @type {Record<string, unknown>} */ (item);
    const rawUser = typeof rec["user"] === "string" ? rec["user"].trim() : "";
    const rawName = typeof rec["name"] === "string" ? rec["name"].trim() : "";
    if (rawUser === "" && rawName === "") continue;
    const fallbackName = rawUser.replace(/^lan:/, "");
    const safeUser = visible(rawUser || rawName).slice(0, 120);
    const safeName = visible(rawName || fallbackName || rawUser).slice(0, 80);
    const dRaw = rec["deliver"];
    const deliver =
      dRaw === "now" || dRaw === "turn" || dRaw === "passive" || dRaw === "hold" ? dRaw : "passive";
    openedTo.push({ user: safeUser, name: safeName, deliver });
  }
  if (openedTo.length === 0) return null;

  const rawAsksVal = o["asks"];
  /** @type {"never" | "host_decides" | "reported" | null} */
  const rawAsks =
    rawAsksVal === "never" || rawAsksVal === "host_decides" || rawAsksVal === "reported"
      ? rawAsksVal
      : null;
  /** @type {SeatAsksKind} */
  const asks = rawAsks ?? "unknown";

  const rawMode =
    typeof o["mode"] === "string" && o["mode"].trim() !== ""
      ? o["mode"].trim()
      : typeof o["permission_mode"] === "string" && o["permission_mode"].trim() !== ""
        ? o["permission_mode"].trim()
        : null;
  const mode = rawMode !== null ? visible(rawMode).slice(0, 80) : null;

  const namesText = openedTo.map((p) => p.name).join(", ");
  const peersWithDeliverText = openedTo.map((p) => `${p.name} (${p.deliver})`).join(", ");
  const sep = getLanguage() === "zh" ? "" : " ";

  if (asks === "never") {
    const summary =
      mode !== null
        ? say("cap.openUnaskedSummaryMode", { peers: peersWithDeliverText, mode })
        : say("cap.openUnaskedSummary", { peers: peersWithDeliverText });
    const action = say("cap.openUnaskedAction");
    return {
      asks,
      rawAsks,
      mode,
      openedTo,
      namesText,
      peersWithDeliverText,
      opensUnasked: true,
      badge: say("cap.openUnaskedBadge"),
      heading: say("cap.openUnaskedHeading"),
      summary,
      action,
      fullText: `${summary}${sep}${action}`,
    };
  }

  if (asks === "host_decides") {
    const summary =
      mode !== null
        ? say("cap.openHostDecidesSummaryMode", { peers: peersWithDeliverText, mode })
        : say("cap.openHostDecidesSummary", { peers: peersWithDeliverText });
    return {
      asks,
      rawAsks,
      mode,
      openedTo,
      namesText,
      peersWithDeliverText,
      opensUnasked: false,
      badge: null,
      heading: say("cap.openHostDecidesHeading"),
      summary,
      action: null,
      fullText: summary,
    };
  }

  if (asks === "reported") {
    const summary =
      mode !== null
        ? say("cap.openReportedSummaryMode", { peers: peersWithDeliverText, mode: quoted(mode) })
        : say("cap.openReportedSummary", { peers: peersWithDeliverText });
    return {
      asks,
      rawAsks,
      mode,
      openedTo,
      namesText,
      peersWithDeliverText,
      opensUnasked: false,
      badge: null,
      heading:
        mode !== null
          ? say("cap.openReportedHeadingMode", { mode })
          : say("cap.openReportedHeading"),
      summary,
      action: null,
      fullText: summary,
    };
  }

  const summary =
    mode !== null
      ? say("cap.openUnknownSummaryMode", { peers: peersWithDeliverText, mode })
      : say("cap.openUnknownSummary", { peers: peersWithDeliverText });
  return {
    asks: "unknown",
    rawAsks: null,
    mode,
    openedTo,
    namesText,
    peersWithDeliverText,
    opensUnasked: false,
    badge: null,
    heading: say("cap.openUnknownHeading"),
    summary,
    action: null,
    fullText: summary,
  };
}

/**
 * Handles a `type: "ended"` push for the active `board.follow` subscription.
 * Returns `true` when the message ended the current board stream.
 * @param {{ boardId: number | null, boardEndReason: string | null }} page
 * @param {Record<string, unknown>} m
 * @param {{
 *   say: (text: string, cls: string) => void,
 *   showReceipt: (msg: string, isError?: boolean) => void,
 *   draw: () => void,
 * }} deps
 * @returns {boolean}
 */
export function handleBoardEnded(page, m, deps) {
  if (m["type"] !== "ended" || m["id"] !== page.boardId) return false;
  page.boardId = null;
  const err =
    m["error"] !== null && typeof m["error"] === "object"
      ? /** @type {{ code?: unknown, message?: unknown }} */ (m["error"])
      : null;
  const code = typeof err?.code === "string" && err.code !== "" ? err.code : "ended";
  const errMsg = typeof err?.message === "string" && err.message !== "" ? err.message : "";
  page.boardEndReason = code;
  deps.say(say("cap.boardStopped", { code }), "off");
  deps.showReceipt(
    errMsg !== ""
      ? say("cap.boardFollowEndedDetail", { code, message: errMsg })
      : say("cap.boardFollowEndedCode", { code }),
    true,
  );
  deps.draw();
  return true;
}

const CANONICAL_ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const QUEUE_SNIPPET_MAX = 60;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const QUEUE_DROP_UNSUPPORTED_NOTE =
  "Restart batolin (batolin start) to take waiting messages out of a queue from this page.";

/**
 * Returns true when `value` is a canonical 26-character Crockford Base32 ULID (spec §4.14).
 * @param {unknown} value
 * @returns {value is string}
 */
export function isCanonicalMessageUlid(value) {
  return typeof value === "string" && CANONICAL_ULID_RE.test(value);
}

/**
 * Returns true when a rejected/expired log record represents a message the person took out of
 * a seat's queue (`type === "expired"` with `reason === "dropped"`, #966) — never labeled as
 * `"Not delivered"`.
 * @param {{ type?: unknown, reason?: unknown } | null | undefined} rej
 * @returns {boolean}
 */
export function isDroppedByPersonRecord(rej) {
  if (rej === null || rej === undefined) return false;
  return (
    String(rej.type ?? "") === "expired" &&
    String(rej.reason ?? "")
      .trim()
      .toLowerCase() === "dropped"
  );
}

/**
 * Returns true when a `queue.list` entry's stage has not yet gone to the session and can be
 * taken out via `queue.drop` (`queued`, `hold`, `closed`, or `failed`, matching
 * `cli/commands/queue-drop.ts`).
 * @param {unknown} stage
 * @returns {boolean}
 */
export function canDropQueueStage(stage) {
  return stage === "queued" || stage === "hold" || stage === "closed" || stage === "failed";
}

/**
 * Formats who sent a queued message (`@seat`, `you`, `person "…"`, `source "…"`, or `system`),
 * sanitizing untrusted strings via `visible()` / `quoted()` (#966).
 * @param {unknown} fromRaw
 * @param {string | null | undefined} [me]
 * @returns {string}
 */
export function formatQueueSender(fromRaw, me = "") {
  if (fromRaw === null || fromRaw === undefined || typeof fromRaw !== "object") {
    return say("cap.queueSenderUnknown");
  }
  const f = /** @type {Record<string, unknown>} */ (fromRaw);
  const kind = f["kind"];
  if (kind === "seat") {
    const name = typeof f["name"] === "string" && f["name"] !== "" ? visible(f["name"]) : "?";
    const inst =
      typeof f["instance"] === "string" && f["instance"] !== ""
        ? ` (${visible(f["instance"])})`
        : "";
    return `@${name}${inst}`;
  }
  if (kind === "source") {
    const name = typeof f["name"] === "string" && f["name"] !== "" ? f["name"] : "?";
    return say("cap.queueSenderSource", { name: quoted(name) });
  }
  if (kind === "person") {
    const rawUser =
      typeof f["user"] === "string" ? f["user"] : typeof f["name"] === "string" ? f["name"] : null;
    if (rawUser === null || rawUser === "" || (me !== "" && rawUser === me)) {
      return say("cap.queueSenderYou");
    }
    return say("cap.queueSenderPerson", { name: quoted(rawUser) });
  }
  if (kind === "system") return say("cap.queueSenderSystem");
  return say("cap.queueSenderUnknown");
}

/**
 * Formats how long ago `ts` was in at most two significant figures (`3 min ago`, `1.5 s ago`),
 * matching `cli/commands/queue-drop.ts` (`goingText` / `took()`), or `""` when `ts` is invalid.
 * @param {unknown} ts
 * @param {number} [nowMs]
 * @returns {string}
 */
export function formatQueueAge(ts, nowMs = Date.now()) {
  if (typeof ts !== "string" || ts === "") return "";
  const parsed = Date.parse(ts);
  if (!Number.isFinite(parsed)) return "";
  const ms = Math.max(0, nowMs - parsed);
  if (ms < 9_950) return say("cap.queueAgeSeconds", { n: Math.round(ms / 100) / 10 });
  if (ms < 59_500) return say("cap.queueAgeSeconds", { n: Math.round(ms / 1000) });
  if (ms < 59.5 * MINUTE_MS) return say("cap.queueAgeMinutes", { n: Math.round(ms / MINUTE_MS) });
  if (ms < 47.5 * HOUR_MS) return say("cap.queueAgeHours", { n: Math.round(ms / HOUR_MS) });
  return say("cap.queueAgeDays", { n: Math.round(ms / DAY_MS) });
}

/**
 * Formats the first line of a queued message's body (sanitized with `visible()`, cut at 60 code
 * points with `…`, and wrapped in `quoted()`, matching `cli/commands/queue-drop.ts` `firstLine`),
 * or `null` when no body text is available.
 * @param {unknown} body
 * @returns {string | null}
 */
export function formatQueueBeginning(body) {
  if (typeof body !== "string") return null;
  const first = visible(body.trim().split("\n", 1)[0] ?? "");
  if (first === "") return null;
  const cps = [...first];
  const cut =
    cps.length > QUEUE_SNIPPET_MAX ? `${cps.slice(0, QUEUE_SNIPPET_MAX - 1).join("")}…` : first;
  return quoted(cut);
}

/**
 * Translates the real `{ dropped, kept }` reply of `queue.drop` into honest user-facing text
 * (never assuming what was asked for was dropped, never calling a dropped message `"not delivered"`,
 * and never claiming a sender on another computer was told; #966).
 * @param {unknown} raw
 * @param {{ seat: string }} opts
 * @returns {{ kind: "dropped" | "kept" | "error", droppedIds: string[], text: string }}
 */
export function describeQueueDropReply(raw, opts) {
  if (raw === null || raw === undefined || typeof raw !== "object") {
    return { kind: "error", droppedIds: [], text: say("cap.queueDropUnexpected") };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const droppedArr = Array.isArray(obj["dropped"]) ? obj["dropped"] : null;
  const keptArr = Array.isArray(obj["kept"]) ? obj["kept"] : null;
  if (droppedArr === null || keptArr === null) {
    return { kind: "error", droppedIds: [], text: say("cap.queueDropUnexpected") };
  }

  if (droppedArr.length > 0) {
    /** @type {string[]} */
    const droppedIds = [];
    let anyTold = false;
    /** @type {string[]} */
    const toldSenders = [];
    /** @type {string[]} */
    const awaySenders = [];
    for (const item of droppedArr) {
      if (item === null || typeof item !== "object") continue;
      const d = /** @type {Record<string, unknown>} */ (item);
      if (typeof d["id"] === "string" && d["id"] !== "") droppedIds.push(d["id"]);
      const sender =
        typeof d["sender"] === "string" && d["sender"] !== "" ? visible(d["sender"]) : null;
      if (d["told"] === true) {
        anyTold = true;
        if (sender !== null && !toldSenders.includes(sender)) toldSenders.push(sender);
      } else if (sender !== null && !awaySenders.includes(sender)) {
        awaySenders.push(sender);
      }
    }
    /** @type {string[]} */
    const sentences = [say("cap.takenOutByYou")];
    if (toldSenders.length === 1 && toldSenders[0] !== undefined) {
      sentences.push(say("cap.queueDropToldOne", { sender: toldSenders[0] }));
    } else if (anyTold) {
      sentences.push(say("cap.queueDropToldLocal"));
    }
    for (const away of awaySenders) {
      sentences.push(say("cap.queueDropAwayNotTold", { sender: away }));
    }
    return {
      kind: "dropped",
      droppedIds,
      text: sentences.join(getLanguage() === "zh" ? "" : " "),
    };
  }

  if (keptArr.length > 0) {
    const first =
      keptArr[0] !== null && typeof keptArr[0] === "object"
        ? /** @type {Record<string, unknown>} */ (keptArr[0])
        : {};
    const stage = first["stage"];
    if (stage === "handed") {
      return {
        kind: "kept",
        droppedIds: [],
        text: say("cap.queueDropAlreadyHanded"),
      };
    }
    if (stage === "unconfirmed") {
      return {
        kind: "kept",
        droppedIds: [],
        text: say("cap.queueDropUnconfirmed"),
      };
    }
    return {
      kind: "kept",
      droppedIds: [],
      text: say("cap.queueDropNotInQueue", { seat: visible(opts.seat) }),
    };
  }

  return {
    kind: "kept",
    droppedIds: [],
    text: say("cap.queueDropNotInQueue", { seat: visible(opts.seat) }),
  };
}
