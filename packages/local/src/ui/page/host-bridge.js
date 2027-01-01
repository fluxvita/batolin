// Thin host adapter shared between the browser page (`batolin ui`) and the native macOS desktop
// shell (`Batolin.app` via `batolinDesktop`, decision 0060 / spec 4.13).
// Messages sent to `batolinDesktop` carry strictly numbers, booleans, and fixed words — no free
// text, no clipboard writes, no file operations, and no external URL opening.

/**
 * @typedef {"web" | "desktop" | "overlay"} HostSurface
 *
 * @typedef {"question" | "permission" | "proposal" | "join" | "alert" | "attention"} DesktopNotifyKind
 *
 * @typedef {{
 *   postMessage: (payload: Record<string, unknown>) => void,
 * }} NativeMessageHandler
 *
 * @typedef {{
 *   name?: string,
 *   webkit?: {
 *     messageHandlers?: {
 *       batolinDesktop?: NativeMessageHandler,
 *       batolinOverlay?: NativeMessageHandler,
 *     },
 *   },
 * }} HostWindowLike
 *
 * @typedef {{
 *   documentElement?: {
 *     dataset?: Record<string, string | undefined>,
 *   } | null,
 * }} HostDocumentLike
 *
 * @typedef {{
 *   pending: number,
 *   working: number,
 *   hasAlert: boolean,
 *   offline: boolean,
 *   quietMode: boolean,
 * }} DesktopBadgeSnapshot
 */

/**
 * Returns the main-window native WKWebView handler (`batolinDesktop`) if present.
 * Kept distinct from `batolinOverlay` so `overlay.js` never misclassifies the full board window
 * as a floating overlay surface.
 * @param {HostWindowLike | undefined} [win]
 * @returns {NativeMessageHandler | null}
 */
export function nativeDesktopBridge(
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
) {
  return win?.webkit?.messageHandlers?.batolinDesktop ?? null;
}

/**
 * Returns the floating-overlay native WKWebView handler (`batolinOverlay`) if present.
 * @param {HostWindowLike | undefined} [win]
 * @returns {NativeMessageHandler | null}
 */
export function nativeOverlayHandler(
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
) {
  return win?.webkit?.messageHandlers?.batolinOverlay ?? null;
}

/**
 * Detects which host surface is rendering this page (`"web" | "desktop" | "overlay"`).
 * @param {HostWindowLike | undefined} [win]
 * @param {HostDocumentLike | undefined} [doc]
 * @returns {HostSurface}
 */
export function detectHostSurface(
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
  doc = typeof document !== "undefined" ? /** @type {HostDocumentLike} */ (document) : undefined,
) {
  const explicit = doc?.documentElement?.dataset?.["batolinSurface"];
  if (
    explicit === "overlay" ||
    win?.name === "batolin-overlay" ||
    nativeOverlayHandler(win) !== null
  ) {
    return "overlay";
  }
  if (explicit === "desktop" || nativeDesktopBridge(win) !== null) {
    return "desktop";
  }
  return "web";
}

/**
 * Stamps `document.documentElement.dataset.batolinSurface` so external stylesheet rules adapt
 * cleanly without inline style mutations (100% CSP `style-src 'self'` compliant).
 * @param {HostWindowLike | undefined} [win]
 * @param {HostDocumentLike | undefined} [doc]
 * @returns {HostSurface}
 */
export function initHostSurface(
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
  doc = typeof document !== "undefined" ? /** @type {HostDocumentLike} */ (document) : undefined,
) {
  const surface = detectHostSurface(win, doc);
  if (surface !== "web" && doc?.documentElement?.dataset !== undefined) {
    doc.documentElement.dataset["batolinSurface"] = surface;
  }
  return surface;
}

/**
 * Posts a strictly whitelisted payload to the native desktop workspace shell (`batolinDesktop`).
 * Safe no-op in standard web browsers.
 * @param {Record<string, unknown>} payload
 * @param {HostWindowLike | undefined} [win]
 * @returns {boolean}
 */
export function postDesktopHost(
  payload,
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
) {
  const handler = nativeDesktopBridge(win);
  if (handler === null) return false;
  try {
    handler.postMessage(payload);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a deduplicating badge emitter for `batolinDesktop` carrying strictly numbers and booleans
 * (decision 0060 / spec 4.13 — zero free-text fields).
 * @param {HostWindowLike | undefined} [defaultWin]
 */
export function createDesktopBadgeSync(defaultWin) {
  let lastSignature = "";
  return {
    /**
     * @param {DesktopBadgeSnapshot} snap
     * @param {HostWindowLike | undefined} [win]
     * @returns {boolean}
     */
    sync(snap, win = defaultWin) {
      const target =
        win ?? (typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined);
      if (nativeDesktopBridge(target) === null) return false;
      const payload = {
        type: "badge",
        pending: Math.max(0, Math.min(9999, Math.floor(snap.pending || 0))),
        working: Math.max(0, Math.min(9999, Math.floor(snap.working || 0))),
        hasAlert: snap.hasAlert === true,
        offline: snap.offline === true,
        quietMode: snap.quietMode === true,
      };
      const sig = JSON.stringify(payload);
      if (sig === lastSignature) return false;
      lastSignature = sig;
      return postDesktopHost(payload, target);
    },
    reset() {
      lastSignature = "";
    },
  };
}

/**
 * Synchronizes quiet/DND mode boolean to whichever native shell bridge is active.
 * @param {boolean} enabled
 * @param {HostWindowLike | undefined} [win]
 * @returns {boolean}
 */
export function syncHostQuietMode(
  enabled,
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
) {
  const payload = { type: "quietMode", enabled: enabled === true };
  let sent = postDesktopHost(payload, win);
  const ov = nativeOverlayHandler(win);
  if (ov !== null) {
    try {
      ov.postMessage(payload);
      sent = true;
    } catch {
      // Ignore bridge failure.
    }
  }
  return sent;
}

/**
 * Maps an internal attention/inbox kind to the fixed desktop notification category enum.
 * @param {unknown} rawKind
 * @param {boolean} [urgent]
 * @returns {DesktopNotifyKind}
 */
export function normalizeDesktopNotificationKind(rawKind, urgent = false) {
  switch (String(rawKind || "")) {
    case "question":
    case "person_msg":
      return "question";
    case "permission":
      return "permission";
    case "proposal":
      return "proposal";
    case "join":
      return "join";
    case "failed":
    case "quota":
    case "alert":
      return "alert";
    default:
      return urgent ? "alert" : "attention";
  }
}

/**
 * Emits a lock-screen-safe native desktop notification request (decisions 0055 & 0060).
 * Strictly sends `{ type: "notify", kind, count, urgent }` — never session words, seat names, or
 * line names.
 * @param {{
 *   kind?: unknown,
 *   count?: number,
 *   urgent?: boolean,
 * }} alert
 * @param {HostWindowLike | undefined} [win]
 * @returns {boolean}
 */
export function notifyDesktopHost(
  alert,
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
) {
  const urgent = alert.urgent === true;
  const kind = normalizeDesktopNotificationKind(alert.kind, urgent);
  const rawCount =
    typeof alert.count === "number" && Number.isFinite(alert.count) ? alert.count : 1;
  const count = Math.max(1, Math.min(9999, Math.floor(rawCount)));
  return postDesktopHost(
    {
      type: "notify",
      kind,
      count,
      urgent,
    },
    win,
  );
}
