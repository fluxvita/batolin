// A minimal WebSocket client (RFC 6455) for the device connection (5.10), on node:https's
// upgrade, with no dependency (decision 0014). It sends only masked text frames, one frame a
// message, and receives text messages and control frames:
//
// - the handshake checks Sec-WebSocket-Accept and refuses any extension or subprotocol; a
//   refusal (any status but 101) is handed back with its headers and body (capped), so the
//   caller can read 401's batolin_error and server_time and 429's Retry-After;
// - binary frames (1003), frames with RSV bits, masked frames from the server, unknown opcodes,
//   control frames that are fragmented or over 125 bytes (all 1002), and text that is not UTF-8
//   (1007) fail the connection: a close frame with that code is sent and the socket closed;
// - fragmented messages are put together; the size limit is for the whole message, checked as
//   soon as a frame's header gives its length (1009), so nothing over it is ever buffered;
// - a ping is answered at once with a pong of the same payload, and reported (5.10's 75-second
//   watch is the connection's);
// - the close handshake follows the RFC: a close is answered with a close carrying its code; a
//   close of our own waits for the server's, at most closeTimeoutMs, before the socket goes;
// - a send that would put the socket's write buffer over maxBufferedBytes fails the connection
//   instead of queuing without end.
//
// TLS only (wss), with Node's certificate checks; tests may reach a server on a loopback address
// in plain text (`connect`), as the cloud only listens on loopback itself (0009). Heartbeats,
// timeouts, reconnecting and what the cloud's close means are the connection layer's.

import { createHash, randomBytes } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";

/** RFC 6455 1.3: appended to the key for Sec-WebSocket-Accept. */
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** The longest refusal body read (a 401's JSON is small). */
export const MAX_REFUSAL_BYTES = 64 * 1024;
export const HANDSHAKE_TIMEOUT_MS = 30_000;
export const CLOSE_TIMEOUT_MS = 5_000;
/** The write buffer a send may not take the socket over (like the cloud's send buffer). */
export const MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
/** The most frames one message may come in; more fail the connection (1009). */
export const MAX_FRAGMENTS = 1024;
/** A close frame's reason is at most 123 bytes (125 less the code). */
const MAX_REASON_BYTES = 123;

/** Close codes this client sends or reports (RFC 6455 7.4.1). */
export const CLOSE = {
  normal: 1000,
  protocol: 1002,
  unsupported: 1003,
  /** Reported only: the connection went without a close frame. */
  abnormal: 1006,
  invalidData: 1007,
  tooBig: 1009,
  /** A handler of ours threw. */
  internal: 1011,
} as const;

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
  | { ok: false; kind: "failed"; reason: string };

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
    host: o.connect?.host ?? url.hostname,
    port: o.connect?.port ?? (url.port === "" ? 443 : Number(url.port)),
    path: `${url.pathname}${url.search}`,
    method: "GET",
    headers,
    servername: url.hostname,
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
    req.on("error", (err) => settle({ ok: false, kind: "failed", reason: err.message }));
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
  const accept = createHash("sha1")
    .update(key + GUID)
    .digest("base64");
  if (res.headers["sec-websocket-accept"] !== accept) return "Sec-WebSocket-Accept is wrong";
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
export class WebSocketClient {
  private readonly socket: Duplex;
  private readonly h: Handlers;
  private readonly max: number;
  private readonly closeTimeoutMs: number;
  private readonly maxBuffered: number;
  private readonly input = new ByteQueue();
  /** The fragments of a message being put together, or null between messages. */
  private parts: Buffer[] | null = null;
  private partsSize = 0;
  /** How many frames the message being put together came in so far (empty ones too). */
  private partsCount = 0;
  private readonly log: (line: string) => void;
  private closeSent = false;
  private over = false;
  private reported = false;
  private closeTimer: NodeJS.Timeout | undefined;

  constructor(socket: Duplex, o: DialOptions) {
    this.socket = socket;
    this.h = o.handlers;
    this.max = o.maxMessageBytes ?? LIMITS.frame;
    this.closeTimeoutMs = o.closeTimeoutMs ?? CLOSE_TIMEOUT_MS;
    this.maxBuffered = o.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
    this.log = o.log ?? (() => {});
  }

  /** Whether the connection is over or closing (nothing more is sent). */
  get closed(): boolean {
    return this.over || this.closeSent;
  }

  /** @internal Starts reading, with what came after the handshake's answer. */
  start(head: Buffer): void {
    this.socket.on("data", (chunk: Buffer) => this.read(chunk));
    this.socket.on("error", () => {});
    this.socket.on("close", () => {
      this.over = true;
      clearTimeout(this.closeTimer);
      // A close of ours the server never answered is still the close we asked for.
      const ours = this.pending;
      this.report(
        ours === null
          ? { code: CLOSE.abnormal, reason: "", byServer: false }
          : { ...ours, byServer: false },
      );
    });
    if (head.length > 0) this.read(head);
  }

  /** Sends a text message; false if the connection is closing or over, or it failed now. */
  send(text: string): boolean {
    if (this.closed) return false;
    const payload = Buffer.from(text, "utf8");
    if (this.socket.writableLength + payload.length > this.maxBuffered) {
      this.fail(CLOSE.abnormal, "the send buffer is full");
      return false;
    }
    this.socket.write(frame(0x1, payload));
    return true;
  }

  /**
   * Starts the close handshake; the socket goes when the server answers, or after a while.
   * `code` is 1000 or 3000–4999 (the codes a client may choose); the reason is cut, at a
   * character's end, to the 123 bytes a close frame holds. Throws RangeError for another code.
   */
  close(code: number = CLOSE.normal, reason = ""): void {
    if (code !== CLOSE.normal && !(code >= 3000 && code <= 4999)) {
      throw new RangeError(`a client closes with 1000 or 3000-4999, not ${code}`);
    }
    if (this.closed) return;
    this.sendClose(code, reason);
    this.pending = { code, reason };
    this.closeTimer = setTimeout(() => this.socket.destroy(), this.closeTimeoutMs);
  }

  /** The close we asked for, reported once the connection is over. */
  private pending: { code: number; reason: string } | null = null;

  private read(chunk: Buffer): void {
    if (this.over) return;
    this.input.push(chunk);
    while (!this.over && this.step()) {
      // One frame at a time, while whole frames are there.
    }
  }

  /** Takes one frame off the input; false when it is not all there yet (or the end came). */
  private step(): boolean {
    const head = this.input.peek(2);
    if (head === null) return false;
    const b0 = head[0] as number;
    const b1 = head[1] as number;
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    if ((b0 & 0x70) !== 0) return this.fail(CLOSE.protocol, "a reserved bit is set");
    if ((b1 & 0x80) !== 0) return this.fail(CLOSE.protocol, "the server masked a frame");
    const short = b1 & 0x7f;
    const extra = short === 126 ? 2 : short === 127 ? 8 : 0;
    const full = this.input.peek(2 + extra);
    if (full === null) return false;
    let length: number;
    if (short === 126) length = full.readUInt16BE(2);
    else if (short === 127) {
      // RFC 6455 5.2: the most significant bit of a 64-bit length must be 0.
      if (((full[2] as number) & 0x80) !== 0) {
        return this.fail(CLOSE.protocol, "a 64-bit length with its top bit set");
      }
      // Past 2^53 it loses precision here, but is far over any limit all the same.
      length = Number(full.readBigUInt64BE(2));
    } else length = short;
    const control = opcode >= 0x8;
    if (control) {
      if (opcode > 0xa) return this.fail(CLOSE.protocol, `unknown opcode ${opcode}`);
      if (!fin) return this.fail(CLOSE.protocol, "a fragmented control frame");
      if (length > 125) return this.fail(CLOSE.protocol, "a control frame over 125 bytes");
    } else {
      if (opcode === 0x2) return this.fail(CLOSE.unsupported, "binary frames are not taken");
      if (opcode !== 0x0 && opcode !== 0x1) {
        return this.fail(CLOSE.protocol, `unknown opcode ${opcode}`);
      }
      if (opcode === 0x0 && this.parts === null) {
        return this.fail(CLOSE.protocol, "a continuation with no message begun");
      }
      if (opcode === 0x1 && this.parts !== null) {
        return this.fail(CLOSE.protocol, "a new message before the last one ended");
      }
      // Over the limit as a whole: refused before any of it is buffered.
      const sofar = opcode === 0x0 ? this.partsSize : 0;
      if (sofar + length > this.max) {
        return this.fail(CLOSE.tooBig, `a message over ${this.max} bytes`);
      }
      if (opcode === 0x0 && this.partsCount >= MAX_FRAGMENTS) {
        return this.fail(CLOSE.tooBig, `a message in over ${MAX_FRAGMENTS} frames`);
      }
    }
    if (this.input.length < 2 + extra + length) return false;
    this.input.take(2 + extra);
    const payload = this.input.take(length);
    if (control) return this.control(opcode, payload);
    if (opcode === 0x1) {
      this.parts = [];
      this.partsSize = 0;
      this.partsCount = 0;
    }
    const parts = this.parts as Buffer[];
    if (length > 0) parts.push(payload);
    this.partsSize += length;
    this.partsCount++;
    if (!fin) return true;
    const whole = parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts);
    this.parts = null;
    this.partsSize = 0;
    this.partsCount = 0;
    const text = utf8(whole);
    if (text === null) return this.fail(CLOSE.invalidData, "a message that is not UTF-8");
    return this.handle("message", () => this.h.message(text));
  }

  /** Runs a handler; one that throws is logged and closes the connection with 1011. */
  private handle(what: string, fn: () => void): boolean {
    try {
      fn();
      return !this.over;
    } catch (err) {
      this.log(`websocket: the ${what} handler threw: ${String(err)}`);
      return this.fail(CLOSE.internal, `the ${what} handler failed`);
    }
  }

  private control(opcode: number, payload: Buffer): boolean {
    if (opcode === 0x9) {
      if (!this.closed) this.socket.write(frame(0xa, payload));
      return this.handle("ping", () => this.h.ping());
    }
    if (opcode === 0xa) return true;
    // A close (RFC 6455 5.5.1): its code, if any, and a UTF-8 reason.
    if (payload.length === 1) return this.fail(CLOSE.protocol, "a close with a 1-byte body");
    let code = 1005;
    let reason = "";
    if (payload.length >= 2) {
      code = payload.readUInt16BE(0);
      if (!validCode(code)) return this.fail(CLOSE.protocol, `close code ${code}`);
      const text = utf8(payload.subarray(2));
      if (text === null) return this.fail(CLOSE.invalidData, "a close reason that is not UTF-8");
      reason = text;
    }
    const ours = this.pending;
    if (!this.closeSent) this.sendClose(code === 1005 ? CLOSE.normal : code, "");
    this.over = true;
    clearTimeout(this.closeTimer);
    this.socket.end();
    this.report(ours === null ? { code, reason, byServer: true } : { ...ours, byServer: false });
    return false;
  }

  /** Fails the connection (RFC 6455 7.1.7): a close with `code`, then the socket goes. */
  private fail(code: number, reason: string): false {
    if (!this.over) {
      if (!this.closeSent && code !== CLOSE.abnormal) this.sendClose(code, reason);
      this.over = true;
      clearTimeout(this.closeTimer);
      this.socket.end();
      // The other side need not answer a failure: do not wait for it.
      setImmediate(() => this.socket.destroy());
    }
    this.report({ code, reason, byServer: false });
    return false;
  }

  private sendClose(code: number, reason: string): void {
    this.closeSent = true;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code, 0);
    this.socket.write(frame(0x8, Buffer.concat([body, cutReason(reason)])));
  }

  private report(closed: Closed): void {
    if (this.reported) return;
    this.reported = true;
    try {
      this.h.close(closed);
    } catch (err) {
      // The connection is over already: only logged.
      this.log(`websocket: the close handler threw: ${String(err)}`);
    }
  }
}

/** A frame from the client: FIN set, masked with a fresh key (RFC 6455 5.3). */
function frame(opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const out = Buffer.allocUnsafe(head + 4 + n);
  out[0] = 0x80 | opcode;
  if (n < 126) out[1] = 0x80 | n;
  else if (n < 65536) {
    out[1] = 0x80 | 126;
    out.writeUInt16BE(n, 2);
  } else {
    out[1] = 0x80 | 127;
    out.writeBigUInt64BE(BigInt(n), 2);
  }
  const mask = randomBytes(4);
  mask.copy(out, head);
  for (let i = 0; i < n; i++) {
    out[head + 4 + i] = (payload[i] as number) ^ (mask[i & 3] as number);
  }
  return out;
}

/** `reason` in UTF-8, cut at a character's end to fit a close frame (123 bytes). */
function cutReason(reason: string): Buffer {
  let bytes = 0;
  let end = 0;
  for (const ch of reason) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > MAX_REASON_BYTES) break;
    bytes += n;
    end += ch.length;
  }
  return Buffer.from(reason.slice(0, end));
}

/** Close codes a server may send (RFC 6455 7.4): 1000–1003, 1007–1014, 3000–4999. */
function validCode(code: number): boolean {
  return (
    (code >= 1000 && code <= 1003) ||
    (code >= 1007 && code <= 1014) ||
    (code >= 3000 && code <= 4999)
  );
}

// A leading U+FEFF is part of the text, handed on as it came.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function utf8(bytes: Buffer): string | null {
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Bytes as they arrive, read from the front. A peek joins only the chunks it needs (and keeps
 * them joined), and taking moves an index rather than shifting the array, so bytes arriving
 * one at a time cost no more than bytes arriving at once.
 */
export class ByteQueue {
  private chunks: Buffer[] = [];
  /** The index of the first chunk not yet taken. */
  private head = 0;
  length = 0;

  push(chunk: Buffer): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.length += chunk.length;
  }

  /** The first `n` bytes without taking them, or null if fewer are there. */
  peek(n: number): Buffer | null {
    if (this.length < n) return null;
    const first = this.chunks[this.head] as Buffer;
    if (first.length >= n) return first.subarray(0, n);
    let count = 0;
    let size = 0;
    while (size < n) {
      size += (this.chunks[this.head + count] as Buffer).length;
      count++;
    }
    const joined = Buffer.concat(this.chunks.slice(this.head, this.head + count), size);
    this.head += count - 1;
    this.chunks[this.head] = joined;
    return joined.subarray(0, n);
  }

  /** Takes the first `n` bytes (there must be as many). */
  take(n: number): Buffer {
    const first = this.chunks[this.head] as Buffer | undefined;
    let out: Buffer;
    if (first !== undefined && first.length === n) {
      out = first;
      this.head++;
    } else if (first !== undefined && first.length > n) {
      out = first.subarray(0, n);
      this.chunks[this.head] = first.subarray(n);
    } else {
      out = Buffer.allocUnsafe(n);
      let filled = 0;
      while (filled < n) {
        const c = this.chunks[this.head] as Buffer;
        const want = n - filled;
        if (c.length <= want) {
          c.copy(out, filled);
          filled += c.length;
          this.head++;
        } else {
          c.copy(out, filled, 0, want);
          filled += want;
          this.chunks[this.head] = c.subarray(want);
        }
      }
    }
    this.length -= n;
    // Taken chunks are let go now and then, not one by one.
    if (this.head > 1024 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
    return out;
  }
}
