// HTTP helpers of the hub's endpoints and the cloud's pages alike (decision 0028): the security
// headers every answer carries, sending a body or JSON, and reading a bounded form or JSON body.
// Nothing here is about web pages (cookies, origins, HTML: the cloud's web/http.ts).

import type { IncomingMessage, ServerResponse } from "node:http";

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
