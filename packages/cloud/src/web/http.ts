// The small set of web pages the cloud serves to people (5.1, 5.10 "人那一侧"): cookies, the
// Origin check on requests that change state, the headers every page carries, and showing text
// that comes from someone else as data.

import type { IncomingMessage } from "node:http";
import { stripUnsafe, UNSAFE } from "@fluxvita/batolin/src/hub/text.ts";

export {
  MAX_FORM_BYTES,
  readForm,
  readJson,
  securityHeaders,
  send,
  sendJson,
} from "@fluxvita/batolin/src/hub/http.ts";
export { hasUnsafe, stripUnsafe } from "@fluxvita/batolin/src/hub/text.ts";

/** The web session's cookie (5.10): `__Host-`, so only this host sets it, over https, at `/`. */
export const SESSION_COOKIE = "__Host-batolin-session";
/** The cookie a login sets before going to the provider; `state` is bound to it (5.10). */
export const LOGIN_COOKIE = "__Host-batolin-login";

export interface CookieOptions {
  /** Seconds; 0 removes the cookie. */
  maxAge: number;
}

/**
 * A `Set-Cookie` value as 5.10 asks: HttpOnly, Secure, SameSite=Lax, Path=/ and no Domain (the
 * `__Host-` prefix requires the last three). `value` is base64url, so nothing needs escaping.
 */
export function setCookie(name: string, value: string, options: CookieOptions): string {
  if (!name.startsWith("__Host-")) throw new Error(`cookie ${name} must have the __Host- prefix`);
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("a cookie value must be base64url");
  return `${name}=${value}; Path=/; Max-Age=${Math.max(0, Math.floor(options.maxAge))}; Secure; HttpOnly; SameSite=Lax`;
}

/**
 * The value of cookie `name` in the request, or null. A request carrying it twice gets null:
 * which of two it would be is not something to guess.
 */
export function cookieOf(req: IncomingMessage, name: string): string | null {
  const header = req.headers.cookie;
  if (header === undefined) return null;
  let found: string | null = null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    if (found !== null) return null;
    found = part.slice(eq + 1).trim();
  }
  return found !== null && /^[A-Za-z0-9_-]+$/.test(found) ? found : null;
}

/**
 * Whether a request that changes state comes from the cloud's own pages: its Origin header is
 * exactly the configured origin (5.10). A request without one is refused.
 */
export function sameOrigin(req: IncomingMessage, origin: string): boolean {
  return req.headers.origin === origin;
}

/**
 * Text from someone else (a device name, a line name, a provider's display name) as it is shown:
 * control characters and characters that change the direction of writing removed (5.10), then
 * escaped for HTML.
 */
export function shown(text: string): string {
  return escapeHtml(stripUnsafe(text));
}

/**
 * Text that is about to be acted on (a line's first rules on a confirmation page) as it is
 * shown, escaped for HTML: nothing removed, so what is shown is what is performed. Each
 * character of UNSAFE is written as an escape (`\u202e`, `\u{e0041}`) in a
 * `<span class="esc">`, styled apart, so it is not taken for the same text written literally;
 * line feeds and tabs are kept for the layout.
 */
export function visible(text: string): string {
  let out = "";
  let last = 0;
  for (const m of text.matchAll(UNSAFE)) {
    const c = m[0];
    out += escapeHtml(text.slice(last, m.index));
    if (c === "\n" || c === "\t") out += c;
    else {
      const cp = c.codePointAt(0) as number;
      const hex = cp.toString(16);
      out += `<span class="esc">${cp > 0xffff ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`}</span>`;
    }
    last = m.index + c.length;
  }
  return out + escapeHtml(text.slice(last));
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Where to go after a login: a path on this origin only (`/…`, not `//…` or `/\\…`, which
 * browsers take for another host), else `/`.
 */
export function localPath(value: string | null): string {
  if (
    value === null ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.startsWith("/\\")
  ) {
    return "/";
  }
  // Only printable ASCII: it goes into a Location header as it is.
  if (!/^[!-~]+$/.test(value) || value.includes("\\")) return "/";
  return value;
}
