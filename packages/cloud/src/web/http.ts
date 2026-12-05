// The small set of web pages the cloud serves to people (5.1, 5.10 "人那一侧"): cookies, the
// Origin check on requests that change state, the headers every page carries, and showing text
// that comes from someone else as data.

import type { IncomingMessage, ServerResponse } from "node:http";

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

/** Headers every page and answer carries. */
export function securityHeaders(): Record<string, string> {
  return {
    "cache-control": "no-store",
    // Scripts only from this origin's own files (WebAuthn needs the browser's API), never inline;
    // requests, forms and links only to this origin; never in a frame.
    "content-security-policy":
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    // A login callback's address carries the authorization code: never sent on.
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
    "strict-transport-security": "max-age=31536000",
  };
}

/** Sends a page (or an empty answer) with the security headers and any extra ones. */
export function send(
  res: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, {
    ...securityHeaders(),
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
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
 * Characters that are not seen as they are: control characters (Cc: C0, DEL, C1), format
 * characters (Cf: bidirectional controls, zero-width ones, U+FFF9–FFFB), the line and paragraph
 * separators, every default-ignorable code point (U+00AD, U+034F, the Hangul fillers, the
 * variation selectors, …) and the tag characters U+E0000–E007F (ASCII hidden in plain sight).
 * Removed by stripUnsafe, written as visible escapes by visible(). By code point (the u flag), so
 * a character beyond the BMP is one match.
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{E0000}-\u{E007F}]/gu;

/** `text` with the characters of UNSAFE removed. */
export function stripUnsafe(text: string): string {
  return text.replace(UNSAFE, "");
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

/** Sends JSON with the security headers. */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, JSON.stringify(body), { "content-type": "application/json" });
}

/** The most a form's body may be (a line's first rules fit easily). */
export const MAX_FORM_BYTES = 16 * 1024;

/**
 * A form-encoded body of at most MAX_FORM_BYTES, every value of each name kept; null when it is
 * not one. Bytes, not characters, decoded once whole (a character split across chunks stays
 * whole).
 */
export async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded")) {
    req.resume();
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_FORM_BYTES) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/** Whether `text` has a character that is not seen as it is (see UNSAFE). */
export function hasUnsafe(text: string): boolean {
  UNSAFE.lastIndex = 0;
  return UNSAFE.test(text);
}

/** A JSON object body of at most `max` bytes, or null when it is not one. */
export async function readJson(
  req: IncomingMessage,
  max: number,
): Promise<Record<string, unknown> | null> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
    req.resume();
    return null;
  }
  // Bytes, not characters, and decoded once whole (a character split across chunks stays whole).
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
