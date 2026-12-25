// 0034 UI page API capability detection & protocol payload helpers (spec §4.13).
// Capabilities are determined strictly from `ui.info` (`api`, `version`, `presence`) and real
// request error codes — never from `local.status` fields or version-string heuristics.

import { quoted, visible } from "./text.js";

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
  const name = typeof owner === "string" && owner !== "" ? quoted(owner) : "another user";
  return `This is ${name}'s seat. You can write only to your own.`;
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
 * Checks whether structured `parts` (envelope version 3, decision 0059 §3) can be sent to the
 * active target seat(s), returning `{ supported: false, reason }` naming the hub or remote computer
 * to upgrade whenever an older batolin is detected along the path.
 * @param {{
 *   targets: readonly string[],
 *   objects: ReadonlyMap<string, Record<string, unknown>>,
 *   localDevice: string,
 *   localRawStatus?: Record<string, unknown> | null,
 *   knownDeviceNames?: Map<string, string>,
 *   line?: string | null,
 * }} opts
 * @returns {{ supported: boolean, reason: string | null }}
 */
export function resolvePartsSupport(opts) {
  const rawCloud =
    opts.localRawStatus !== null &&
    opts.localRawStatus !== undefined &&
    typeof opts.localRawStatus["cloud"] === "object"
      ? /** @type {Record<string, unknown> | null} */ (opts.localRawStatus["cloud"])
      : null;

  /** @param {unknown} versions */
  const lacksEnvelopeV3 = (versions) =>
    Array.isArray(versions) && versions.length > 0 && !versions.includes(3);

  const hubComputer =
    typeof rawCloud?.["hub_device_name"] === "string" && rawCloud["hub_device_name"].trim() !== ""
      ? rawCloud["hub_device_name"].trim()
      : typeof rawCloud?.["hub_device"] === "string" && rawCloud["hub_device"].trim() !== ""
        ? rawCloud["hub_device"].trim()
        : null;
  const hubTooOld =
    rawCloud !== null &&
    (rawCloud["takes_parts"] === false ||
      lacksEnvelopeV3(rawCloud["envelope_versions"]) ||
      lacksEnvelopeV3(rawCloud["hub_envelope_versions"]));

  for (const seat of opts.targets) {
    const obj = opts.objects.get(seat);
    const dev = rememberSeatDeviceName(
      { knownDeviceNames: opts.knownDeviceNames },
      opts.line ?? null,
      seat,
      obj,
    );
    const isRemote =
      (dev !== null && dev !== "" && dev !== opts.localDevice) ||
      Boolean(obj && "remote_reason" in obj && obj["remote_reason"] !== undefined);
    if (isRemote && hubTooOld) {
      const where =
        hubComputer !== null ? `${quoted(hubComputer)} (the hub)` : "the hub's computer";
      return {
        supported: false,
        reason: `Quotes and attached files are not supported on the way to @${seat}: upgrade batolin on ${where}.`,
      };
    }
    const caps =
      obj !== undefined && obj["capabilities"] !== null && typeof obj["capabilities"] === "object"
        ? /** @type {Record<string, unknown>} */ (obj["capabilities"])
        : null;
    const seatTooOld =
      obj?.["takes_parts"] === false ||
      lacksEnvelopeV3(obj?.["envelope_versions"]) ||
      lacksEnvelopeV3(caps?.["envelope_versions"]);
    if (isRemote && seatTooOld) {
      const where = dev !== null && dev !== "" ? quoted(dev) : "that computer";
      return {
        supported: false,
        reason: `Quotes and attached files are not supported for @${seat}: upgrade batolin on ${where}.`,
      };
    }
  }
  return { supported: true, reason: null };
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
  if (isSendingUnavailableError(error)) return SENDING_UNAVAILABLE_MESSAGE;
  const code = typeof error?.code === "string" ? error.code : "";
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  switch (code) {
    case "offline":
      return message || "This shared line is offline right now. Try again once connected.";
    case "queue_full":
      return "This seat's message queue is full right now. Try again after it processes queued messages.";
    case "limit_reached":
      return message || "Rate or naming limit reached for this seat. Try again later.";
    case "body_too_large":
      return "This message (with its quotes and files) exceeds the 256 KiB limit. Shorten it and try again.";
    case "unknown_name":
      return /on this computer/i.test(message)
        ? message
        : "This seat is no longer registered on this line.";
    case "not_found":
      return message
        ? `A quoted message could not be found on this line (${message}).`
        : "A quoted message could not be found on this line.";
    case "hub_unsupported":
      return (
        message ||
        "Not sent: the hub's batolin is too old for quotes and files. Upgrade batolin on the hub's computer, then send it again."
      );
    case "unsupported_target":
      return (
        message ||
        "The receiving computer's batolin is too old for this message; upgrade batolin on that computer, then send it again."
      );
    case "not_allowed":
      return message || "This message was refused by the line's rules or ownership boundary.";
    case "unreachable":
      return "The local process did not answer — the message may have been sent all the same. Check this seat before sending it again.";
    default:
      return message || `Could not send message (${code || "unknown error"}).`;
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
      : "the remote computer";
  const seatLabel =
    typeof opts.seat === "string" && opts.seat.trim() !== "" ? opts.seat.trim() : "";
  /** @param {string} text */
  const withSeat = (text) => (seatLabel !== "" ? `For @${visible(seatLabel)}: ${text}` : text);

  if (opts.type === "expired") {
    if (/\bunregistered\b/i.test(clean)) {
      return withSeat("The seat was removed before it got the message.");
    }
    if (/not sent to the relay within the line's retention/i.test(clean)) {
      return withSeat("The message expired before it could be sent to the hub.");
    }
    return withSeat("The message expired before it was delivered.");
  }
  if (/hub_unsupported/i.test(clean)) {
    return withSeat(
      "The hub's batolin is too old for quotes and files. Upgrade batolin on the hub's computer, then send it again.",
    );
  }
  if (opts.type === "not_sent") {
    if (/\bleft_line\b/i.test(clean)) {
      return withSeat("The message was not sent because this computer left the shared line.");
    }
    if (/\bleft_cloud\b/i.test(clean)) {
      return withSeat("The message was not sent because this computer left the cloud.");
    }
    return withSeat("The message was dropped before it reached the hub.");
  }

  if (/rules no longer allow/i.test(clean)) {
    const where =
      typeof opts.deviceName === "string" && opts.deviceName.trim() !== ""
        ? quoted(opts.deviceName.trim())
        : "that computer";
    return withSeat(`The rules on ${where} no longer allow this seat to receive it.`);
  }
  if (/unsupported_target/i.test(clean)) {
    if (opts.hasParts === true || /\bparts\b|envelope.*3|quote|file/i.test(clean)) {
      return withSeat(
        `The batolin on ${deviceLabel} is too old for quotes and files. Upgrade batolin on ${deviceLabel}, then send it again.`,
      );
    }
    return withSeat(
      `The batolin on ${deviceLabel} does not accept messages from a person yet; upgrade it there.`,
    );
  }
  if (/\bexpired\b/i.test(clean)) {
    return withSeat("The message expired before it could be delivered.");
  }
  if (/\bleft_line\b/i.test(clean)) {
    return withSeat("The message was not sent because this computer left the shared line.");
  }
  if (/\bleft_cloud\b/i.test(clean)) {
    return withSeat("The message was not sent because this computer left the cloud.");
  }
  if (/\bnot_sent\b/i.test(clean)) {
    return withSeat("The message was dropped before it reached the hub.");
  }
  if (/\bqueue_full\b/i.test(clean)) {
    return withSeat("The recipient's message queue was full.");
  }
  if (/\bnot_allowed\b/i.test(clean)) {
    return withSeat("The rules or ownership settings did not allow this message.");
  }
  if (/\bunregistered\b/i.test(clean)) {
    return withSeat("The seat is no longer registered on that computer.");
  }
  if (/\boffline\b/i.test(clean)) {
    return withSeat("The hub could not be reached in time.");
  }
  if (/\bbad_request\b/i.test(clean)) {
    return withSeat("The hub or receiving device rejected the message format.");
  }
  return withSeat(
    clean !== ""
      ? `The hub or receiving device refused the message (${visible(clean)}).`
      : "The hub or receiving device refused the message.",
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
  return d.toDateString() === new Date(now).toDateString() ? time : `tomorrow ${time}`;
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
      return "Accepted, but it cannot wake this seat now: woken as often as the limit for one hour allows. It can wake again within the hour.";
    case "sender_seat_hour":
      return "Accepted, but it cannot wake this seat now: woken by you as often as the limit for one hour allows. It can wake again within the hour.";
    case "person_seat_hour":
      return "Accepted, but it cannot wake this seat now: woken by your own messages as often as the limit for one hour allows. It can wake again within the hour.";
    case "line_day": {
      const back = clock(input.nearLimit?.resets_at, input.now);
      return back !== null
        ? `Accepted, but it cannot wake this seat now: this line has used all wake-ups for the last 24 hours. The earliest comes back at ${back}.`
        : "Accepted, but it cannot wake this seat now: this line has used all wake-ups for the last 24 hours.";
    }
    default:
      return "Accepted, but it cannot wake this seat right now because a queue or rate limit was reached.";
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

/** Default account environment variable names for built-in multi-account hosts. */
const BUILTIN_DIR_ENV = {
  "claude-code": "CLAUDE_CONFIG_DIR",
  dsh: "DSH_HOME",
};

/**
 * Builds the `account.add` / `account.remove` request params (`{ host, env }`) matching
 * `packages/local/src/local/accounts.ts`.
 * @param {string} host
 * @param {string} configDir
 * @param {readonly { host?: unknown, account_env?: unknown, accounts?: unknown }[]} [adapters]
 * @returns {{ host: string, env: Record<string, string> }}
 */
export function accountEnvPayload(host, configDir, adapters = []) {
  const cleanHost = host.trim();
  const cleanDir = configDir.trim();
  const ad = adapters.find((a) => a?.host === cleanHost);
  if (cleanHost === "antigravity" || ad?.accounts === "single") {
    return { host: cleanHost, env: {} };
  }
  const declaredVars = Array.isArray(ad?.account_env)
    ? ad.account_env.filter((v) => typeof v === "string" && v !== "")
    : [];
  const envVar =
    declaredVars[0] ??
    BUILTIN_DIR_ENV[/** @type {keyof typeof BUILTIN_DIR_ENV} */ (cleanHost)] ??
    "";
  if (envVar === "" || cleanDir === "") {
    return { host: cleanHost, env: {} };
  }
  return { host: cleanHost, env: { [envVar]: cleanDir } };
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
  const msg = typeof err?.message === "string" && err.message !== "" ? `: ${err.message}` : "";
  page.boardEndReason = code;
  deps.say(`stopped (${code})`, "off");
  deps.showReceipt(`Board follow ended (${code}${msg}); live updates stopped.`, true);
  deps.draw();
  return true;
}
