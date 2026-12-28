// Thin host adapter shared between the browser page (`batolin ui`) and native desktop shells
// (`Batolin.app` main workspace via `batolinDesktop`, floating overlay via `batolinOverlay`).
// Pure JavaScript with dependency injection so Node unit tests verify every branch without a DOM.

/**
 * @typedef {"web" | "desktop" | "overlay"} HostSurface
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
 *   seatsCount: number,
 *   forYouCount: number,
 *   hasAlert: boolean,
 *   quietMode: boolean,
 *   constellationOn: boolean,
 *   lineName: string,
 *   activeView: string,
 *   connText: string,
 *   connTone: string,
 *   title: string,
 * }} DesktopBadgeSnapshot
 */

/**
 * Returns the main-window native WKWebView handler (`batolinDesktop`) if present.
 * Kept distinct from `batolinOverlay` so `overlay.js` never misclassifies the full board window
 * as the floating mini-overlay surface.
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
 * Creates a deduplicating structured badge emitter for the native desktop shell so menu bar dots
 * and Dock badges never rely on scraping transient DOM text across views.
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
        seatsCount: Math.max(0, Math.min(9999, Math.floor(snap.seatsCount || 0))),
        forYouCount: Math.max(0, Math.min(9999, Math.floor(snap.forYouCount || 0))),
        hasAlert: snap.hasAlert === true,
        quietMode: snap.quietMode === true,
        constellationOn: snap.constellationOn === true,
        lineName: String(snap.lineName || "").slice(0, 80),
        activeView: String(snap.activeView || "now").slice(0, 24),
        connText: String(snap.connText || "").slice(0, 80),
        connTone: String(snap.connTone || "").slice(0, 40),
        title: String(snap.title || "batolin").slice(0, 120),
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
 * Forwards clipboard copy text to whichever native shell bridge is active (`batolinDesktop` or
 * `batolinOverlay`).
 * @param {string} text
 * @param {HostWindowLike | undefined} [win]
 * @returns {boolean}
 */
export function copyToHostClipboard(
  text,
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
) {
  const payload = { type: "copy", text: String(text) };
  if (postDesktopHost(payload, win)) return true;
  const ov = nativeOverlayHandler(win);
  if (ov !== null) {
    try {
      ov.postMessage(payload);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Synchronizes quiet/DND mode state across both native shell surfaces when hosted natively.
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
 * Emits a native desktop notification request when running inside the desktop workspace shell.
 * @param {{ title: string, body: string, urgent: boolean, key?: string }} alert
 * @param {HostWindowLike | undefined} [win]
 * @returns {boolean}
 */
export function notifyDesktopHost(
  alert,
  win = typeof window !== "undefined" ? /** @type {HostWindowLike} */ (window) : undefined,
) {
  return postDesktopHost(
    {
      type: "notify",
      title: String(alert.title || "").slice(0, 80),
      body: String(alert.body || "").slice(0, 200),
      urgent: alert.urgent === true,
      ...(typeof alert.key === "string" ? { key: alert.key.slice(0, 120) } : {}),
    },
    win,
  );
}
