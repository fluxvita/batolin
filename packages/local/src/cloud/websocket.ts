// A minimal WebSocket client (RFC 6455) for the device connection (5.10), on node:https's
// upgrade, with no dependency (decision 0014). The frames are ../websocket.ts's (masked text
// frames out; what a server must not send fails the connection); here, the handshake: it checks
// Sec-WebSocket-Accept and refuses any extension or subprotocol; a refusal (any status but 101)
// is handed back with its headers and body (capped), so the caller can read 401's batolin_error
// and server_time and 429's Retry-After. A ping is reported (5.10's 75-second watch is the
// connection's). A client closes with 1000 or 3000–4999.
//
// TLS only (wss), with Node's certificate checks; tests may reach a server on a loopback address
// in plain text (`connect`), as the cloud only listens on loopback itself (0009). Heartbeats,
// timeouts, reconnecting and what the cloud's close means are the connection layer's.

import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Socket } from "node:net";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import type { PinnedTls } from "../hub/lan/observe.ts";
import { acceptOf, CLOSE, WebSocketConnection } from "../websocket.ts";
import { systemCode } from "./local-network.ts";

export { CLOSE, CLOSE_TIMEOUT_MS, MAX_BUFFERED_BYTES, MAX_FRAGMENTS } from "../websocket.ts";

/** The longest refusal body read (a 401's JSON is small). */
export const MAX_REFUSAL_BYTES = 64 * 1024;
export const HANDSHAKE_TIMEOUT_MS = 30_000;

export interface Closed {
  code: number;
  reason: string;
  /** Whether the server sent the close (else it was ours: asked for, or a failure we found). */
  byServer: boolean;
}

export interface Handlers {
  message(text: string): void;
  ping(): void;
  /** Once, when the connection is over, whichever way. */
  close(closed: Closed): void;
}

export interface DialOptions {
  /** wss://host[:port]/path. */
  url: string;
  headers: Record<string, string>;
  handlers: Handlers;
  maxMessageBytes?: number;
  handshakeTimeoutMs?: number;
  closeTimeoutMs?: number;
  maxBufferedBytes?: number;
  /** Tests only: reach this server instead; plain text only to a loopback address. */
  connect?: { host: string; port: number; tls: boolean };
  /** A LAN hub's pinned certificate (pinned.ts pinnedTls): the TLS options it takes. */
  tls?: PinnedTls;
  /** Where a handler that threw is reported (the connection is then closed with 1011). */
  log?: (line: string) => void;
}

export type DialResult =
  | { ok: true; socket: WebSocketClient }
  /**
   * The server answered with another status than 101; `body` is at most MAX_REFUSAL_BYTES,
   * `truncated` when there was more.
   */
  | {
      ok: false;
      kind: "refused";
      status: number;
      headers: IncomingHttpHeaders;
      body: string;
      truncated: boolean;
    }
  /** No connection: the network, TLS, a timeout, or a handshake that is not RFC 6455's. */
  | { ok: false; kind: "failed"; reason: string; code?: string };

/** Opens a WebSocket connection; resolves once the handshake is done or has failed. */
export function dial(o: DialOptions): Promise<DialResult> {
  let url: URL;
  try {
    url = new URL(o.url);
  } catch {
    return Promise.resolve({ ok: false, kind: "failed", reason: `not an address: ${o.url}` });
  }
  if (url.protocol !== "wss:") {
    return Promise.resolve({ ok: false, kind: "failed", reason: "only wss:// is used" });
  }
  const tls = o.connect?.tls ?? true;
  if (!tls && !isLoopback(o.connect?.host ?? "")) {
    return Promise.resolve({
      ok: false,
      kind: "failed",
      reason: "plain text is only for a loopback address",
    });
  }
  const key = randomBytes(16).toString("base64");
  const headers = {
    ...o.headers,
    host: url.host,
    connection: "Upgrade",
    upgrade: "websocket",
    "sec-websocket-version": "13",
    "sec-websocket-key": key,
  };
  const target = {
    // An IPv6 address without its URL brackets: with them it is no host to connect to.
    host: o.connect?.host ?? url.hostname.replace(/^\[|\]$/g, ""),
    port: o.connect?.port ?? (url.port === "" ? 443 : Number(url.port)),
    path: `${url.pathname}${url.search}`,
    method: "GET",
    headers,
    // SNI names a host, never an address (RFC 6066): a LAN hub is reached by its address.
    ...(isIP(url.hostname.replace(/^\[|\]$/g, "")) === 0 ? { servername: url.hostname } : {}),
    ...(o.tls ?? {}),
  };
  return new Promise((resolve) => {
    let settled = false;
    const settle = (r: DialResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const req = tls ? httpsRequest(target) : httpRequest(target);
    const timer = setTimeout(() => {
      req.destroy();
      settle({ ok: false, kind: "failed", reason: "the handshake took too long" });
    }, o.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);
    req.on("error", (err) => {
      const code = systemCode(err);
      settle({
        ...{ ok: false, kind: "failed", reason: err.message },
        ...(code === null ? {} : { code }),
      });
    });
    req.on("response", (res) => {
      readRefusal(res, (body, truncated) =>
        settle({
          ok: false,
          kind: "refused",
          status: res.statusCode ?? 0,
          headers: res.headers,
          body,
          truncated,
        }),
      );
    });
    req.on("upgrade", (res, socket, head) => {
      const wrong = handshakeProblem(res, key);
      if (wrong !== null) {
        socket.destroy();
        settle({ ok: false, kind: "failed", reason: wrong });
        return;
      }
      if (settled) {
        socket.destroy();
        return;
      }
      const client = new WebSocketClient(socket, o);
      settle({ ok: true, socket: client });
      client.start(head);
    });
    req.end();
  });
}

/** What is wrong with a 101 answer, or null (RFC 6455 4.1, the client's checks). */
function handshakeProblem(res: IncomingMessage, key: string): string | null {
  if (res.statusCode !== 101) return `the upgrade answered ${res.statusCode}`;
  if ((res.headers.upgrade ?? "").toLowerCase() !== "websocket") {
    return "the upgrade is not to websocket";
  }
  const connection = (res.headers.connection ?? "").toLowerCase().split(/\s*,\s*/);
  if (!connection.includes("upgrade")) return "the answer's Connection is not Upgrade";
  if (res.headers["sec-websocket-accept"] !== acceptOf(key)) return "Sec-WebSocket-Accept is wrong";
  if (res.headers["sec-websocket-extensions"] !== undefined) return "an extension was not asked";
  if (res.headers["sec-websocket-protocol"] !== undefined) return "a subprotocol was not asked";
  return null;
}

/** A refusal's body, up to MAX_REFUSAL_BYTES; past that, the prefix and `truncated`. */
function readRefusal(res: IncomingMessage, done: (body: string, truncated: boolean) => void): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;
  const finish = (truncated: boolean) => {
    if (finished) return;
    finished = true;
    done(Buffer.concat(chunks).subarray(0, MAX_REFUSAL_BYTES).toString("utf8"), truncated);
  };
  res.on("data", (chunk: Buffer) => {
    if (finished) return;
    chunks.push(chunk);
    size += chunk.length;
    if (size > MAX_REFUSAL_BYTES) {
      res.destroy();
      finish(true);
    }
  });
  res.on("end", () => finish(false));
  res.on("error", () => finish(false));
}

function isLoopback(host: string): boolean {
  if (host === "localhost") return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  return host === "::1";
}

/** An open connection. Created by dial(). */
export class WebSocketClient extends WebSocketConnection {
  /** This machine's address the connection goes from; null when the socket does not say. */
  readonly localAddress: string | null;

  constructor(socket: Duplex, o: DialOptions) {
    const h = o.handlers;
    super(socket, {
      role: "client",
      handlers: {
        message: (text) => h.message(text),
        ping: () => h.ping(),
        close: (c) => h.close({ code: c.code, reason: c.reason, byServer: c.byPeer }),
      },
      ...(o.maxMessageBytes === undefined ? {} : { maxMessageBytes: o.maxMessageBytes }),
      ...(o.closeTimeoutMs === undefined ? {} : { closeTimeoutMs: o.closeTimeoutMs }),
      ...(o.maxBufferedBytes === undefined ? {} : { maxBufferedBytes: o.maxBufferedBytes }),
      ...(o.log === undefined ? {} : { log: o.log }),
    });
    // Read now: a socket that has gone no longer says it.
    this.localAddress = (socket as Partial<Socket>).localAddress ?? null;
  }

  /**
   * Starts the close handshake; the socket goes when the server answers, or after a while.
   * `code` is 1000 or 3000–4999 (the codes a client may choose); the reason is cut, at a
   * character's end, to the 123 bytes a close frame holds. Throws RangeError for another code.
   */
  override close(code: number = CLOSE.normal, reason = ""): void {
    if (code !== CLOSE.normal && !(code >= 3000 && code <= 4999)) {
      throw new RangeError(`a client closes with 1000 or 3000-4999, not ${code}`);
    }
    super.close(code, reason);
  }
}
