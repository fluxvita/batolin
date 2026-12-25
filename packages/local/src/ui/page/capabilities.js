// 0034 UI page API capability detection & protocol payload helpers (spec §4.13).
// Capabilities are determined strictly from `ui.info` (`api`, `version`, `presence`) and real
// request error codes — never from `local.status` fields or version-string heuristics.

/** Honest message shown wherever sending a message to a seat is not supported by the local process. */
export const SENDING_UNAVAILABLE_MESSAGE =
  "Sending messages from this page is not available on this local process yet. Click Enter to continue in the host terminal.";

/** Shown whenever the user selects "Now" delivery in the seat composer (spec §4.13, decision 0042). */
export const DELIVER_NOW_NOTE =
  "The session sees the message only when the command it is running is done. To stop a running command, enter the session and interrupt it.";

/** Shown when `rules.show.cannot_answer` lists the selected seat (spec §4.13, decision 0042). */
export const CANNOT_ANSWER_WARNING =
  "This seat cannot reply to you under the current rules. You can still send; to allow replies, add person.* to its publish.allow in version 4 rules.";

/** Shown when opening another user's seat on a shared line (spec §6.2). */
export const FOREIGN_SEAT_COMPOSE_NOTE =
  "Cross-user boundary (§6.2): you can only send messages to your own seats.";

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
 * Builds the `msg.publish` request params for a person message to a seat (spec §4.14, decision 0042).
 * "When this turn ends" sends `deliver: "turn"`; "Now" sends `deliver: "now"` with `urgent: true`.
 * @param {{ seat: string, body: string, deliverNow: boolean }} input
 * @returns {{ subject: string, body: string, deliver: "turn" | "now", urgent?: true }}
 */
export function buildPersonPublishParams(input) {
  const subject = `seat.${input.seat}`;
  if (input.deliverNow) {
    return { subject, body: input.body, deliver: "now", urgent: true };
  }
  return { subject, body: input.body, deliver: "turn" };
}

/**
 * Returns true when an error from `msg.publish` indicates the connected UI or local process
 * does not support sending from the page yet (spec §4.13).
 * @param {{ code?: unknown, message?: unknown } | null | undefined} error
 * @returns {boolean}
 */
export function isSendingUnavailableError(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  if (code === "not_listed") return true;
  if (code === "not_allowed" && typeof error?.message === "string") {
    return /cannot publish/i.test(error.message);
  }
  return false;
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
      return "This message is too large to send. Shorten it and try again.";
    case "unknown_name":
      return "This seat is no longer registered on this line.";
    case "not_allowed":
      return message || "This message was refused by the line's rules or ownership boundary.";
    default:
      return message || `Could not send message (${code || "unknown error"}).`;
  }
}

/**
 * Extracts a `rejected` run-log record carrying a `message_id` (`log.query` / `log.follow`).
 * @param {Record<string, unknown> | null | undefined} record
 * @returns {{ messageId: string, line: string, seat: string | null, reason: string, ts: string } | null}
 */
export function extractRejectedLogRecord(record) {
  if (record === null || record === undefined || record["type"] !== "rejected") return null;
  const messageId = record["message_id"];
  if (typeof messageId !== "string" || messageId === "") return null;
  const line = typeof record["line"] === "string" ? record["line"] : "";
  const seat = typeof record["seat"] === "string" && record["seat"] !== "" ? record["seat"] : null;
  const reason =
    typeof record["reason"] === "string" && record["reason"].trim() !== ""
      ? record["reason"].trim()
      : "refused";
  const ts = typeof record["ts"] === "string" ? record["ts"] : "";
  return { messageId, line, seat, reason, ts };
}

/**
 * Formats a `rejected` log reason into concise plain English for the affected message.
 * @param {string} reason
 * @returns {string}
 */
export function formatRejectedReason(reason) {
  const clean = reason.trim();
  if (/unsupported_target/i.test(clean)) {
    return "The remote device's batolin does not accept messages from a person yet; upgrade it there.";
  }
  return clean || "Refused by the hub or receiving device.";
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
