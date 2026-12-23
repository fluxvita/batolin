// 0034 UI page API capability detection & protocol payload helpers (spec §4.13).
// Capabilities are determined strictly from `ui.info` (`api`, `version`, `presence`) and real
// request error codes — never from `local.status` fields or version-string heuristics.

/** Honest message shown wherever sending a message to a seat is not supported by the 0034 API. */
export const SENDING_UNAVAILABLE_MESSAGE =
  "Sending messages from the web UI is not supported yet (requires person-sender protocol). Click Enter to continue in the host terminal.";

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
