// batolin ui's page: opening a session (4.13 "换会话"). The token is read from the address's
// fragment and wiped from the address bar at once; when a Service Worker is registered on this
// origin (batolin registers none) no session is opened; otherwise the token is exchanged for a
// credential kept in this tab's sessionStorage. Requests carry the credential in the
// Authorization header, the WebSocket in its first frame.
//
// Plain JavaScript taking the browser's objects as arguments, so the tests run it in Node with
// stand-ins.

/**
 * @typedef {{ serviceWorker?: { getRegistrations?: () => Promise<readonly unknown[]> } }} Nav
 * @typedef {{ getItem(k: string): string | null, setItem(k: string, v: string): void,
 *   removeItem(k: string): void }} Storage
 * @typedef {{ status: number, json(): Promise<unknown> }} Reply
 * @typedef {(url: string, init: Record<string, unknown>) => Promise<Reply>} Fetch
 * @typedef {{ ok: true, result: unknown }
 *   | { ok: false, status: number, error: { code: string, message?: string, widens?: string[], widens_sha256?: string } }} Called
 */

/** Where this tab keeps its credential (sessionStorage: this tab, this origin, port included). */
export const STORAGE_KEY = "batolin-ui-credential";

/**
 * The token in a fragment `#token=<token>`, or null.
 * @param {string} hash
 */
export function tokenFromHash(hash) {
  const m = /^#token=([A-Za-z0-9_-]{16,})$/.exec(hash);
  return m === null ? null : (m[1] ?? null);
}

/**
 * Whether a Service Worker is registered on this origin (best effort: no API, or one that
 * fails, counts as none).
 * @param {Nav | undefined} nav
 */
export async function serviceWorkersPresent(nav) {
  const sw = nav?.serviceWorker;
  if (sw === undefined || typeof sw.getRegistrations !== "function") return false;
  try {
    return (await sw.getRegistrations()).length > 0;
  } catch {
    return false;
  }
}

/**
 * @typedef {"service_worker" | "no_token" | "refused" | "unreachable"} Problem
 * @typedef {{ credential: string } | { problem: Problem }} Started
 */

/**
 * Opens this tab's session: the token in the address if there is one (wiped from the address
 * first), else the credential this tab kept (a reload).
 * @param {{
 *   location: { hash: string, pathname: string },
 *   history: { replaceState(data: unknown, unused: string, url: string): void },
 *   sessionStorage: Storage,
 *   navigator: Parameters<typeof serviceWorkersPresent>[0],
 *   fetch: Fetch,
 * }} env
 * @returns {Promise<Started>}
 */
export async function startSession(env) {
  const token = tokenFromHash(env.location.hash);
  if (env.location.hash !== "") env.history.replaceState(null, "", env.location.pathname);
  if (await serviceWorkersPresent(env.navigator)) return { problem: "service_worker" };
  if (token === null) {
    const kept = env.sessionStorage.getItem(STORAGE_KEY);
    return kept === null ? { problem: "no_token" } : { credential: kept };
  }
  let res;
  try {
    res = await env.fetch("session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    return { problem: "unreachable" };
  }
  const body = /** @type {{ ok?: unknown, credential?: unknown }} */ (
    await res.json().catch(() => ({}))
  );
  if (res.status !== 200 || body.ok !== true || typeof body.credential !== "string") {
    env.sessionStorage.removeItem(STORAGE_KEY);
    return { problem: "refused" };
  }
  env.sessionStorage.setItem(STORAGE_KEY, body.credential);
  return { credential: body.credential };
}

/**
 * One request of the read-only list.
 * @param {Fetch} fetch
 * @param {string} credential
 * @param {string} op
 * @param {Record<string, unknown>} [params]
 * @param {string | null} [line] the line to ask on (null: the current line)
 * @returns {Promise<Called>}
 */
export async function call(fetch, credential, op, params = {}, line = null) {
  let res;
  try {
    res = await fetch("api", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential}` },
      body: JSON.stringify({ op, params, line }),
      credentials: "omit",
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 0, error: { code: "unreachable" } };
  }
  const body = /** @type {Record<string, unknown>} */ (await res.json().catch(() => ({})));
  if (res.status === 200 && body["ok"] === true) return { ok: true, result: body["result"] };
  const error =
    /** @type {{ code?: unknown, message?: unknown, widens?: unknown, widens_sha256?: unknown } | undefined} */ (
      body["error"]
    );
  const code = typeof error?.code === "string" ? error.code : "error";
  const widens =
    code === "widens_unseen" && Array.isArray(error?.widens)
      ? error.widens.filter((x) => typeof x === "string")
      : undefined;
  const widensSha =
    code === "widens_unseen" && typeof error?.widens_sha256 === "string"
      ? error.widens_sha256
      : undefined;
  return {
    ok: false,
    status: res.status,
    error: {
      code,
      ...(typeof error?.message === "string" ? { message: error.message } : {}),
      ...(widens !== undefined ? { widens } : {}),
      ...(widensSha !== undefined ? { widens_sha256: widensSha } : {}),
    },
  };
}

/** What the page says for each problem; a 403 always means running batolin ui again. */
export const PROBLEM_TEXT = {
  service_worker:
    "A Service Worker is registered on this address, and batolin registers none: someone may have tampered with this port. No session was opened. Run batolin ui again with another port.",
  no_token: "This page has no session. Run batolin ui again for a new link.",
  refused: "This link no longer works (used, expired, or from another run). Run batolin ui again.",
  unreachable: "batolin ui is not running. Run batolin ui again.",
  forbidden: "This page's session is no longer valid. Run batolin ui again.",
};
