// One end of a WebSocket connection (RFC 6455), either role, with no dependency (decision 0014):
// the device connection's client (cloud/websocket.ts) and batolin ui's server. It sends only
// text frames, one frame a message, and receives text messages and control frames:
//
// - binary frames (1003), frames with RSV bits, frames masked the wrong way for the role (a
//   server's masked, a client's not), unknown opcodes, control frames that are fragmented or over
//   125 bytes (all 1002), and text that is not UTF-8 (1007) fail the connection: a close frame
//   with that code is sent and the socket closed;
// - fragmented messages are put together; the size limit is for the whole message, checked as
//   soon as a frame's header gives its length (1009), so nothing over it is ever buffered;
// - a ping is answered at once with a pong of the same payload, and reported;
// - the close handshake follows the RFC: a close is answered with a close carrying its code; a
//   close of our own waits for the peer's, at most closeTimeoutMs, before the socket goes, and
//   once both are sent, for as long at most until the peer ends its side;
// - a send that would put the socket's write buffer over maxBufferedBytes fails the connection
//   instead of queuing without end.
//
// The handshakes are the roles' own (cloud/websocket.ts dials, ui/ accepts).

import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";

/** RFC 6455 1.3: appended to the key for Sec-WebSocket-Accept. */
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
export const CLOSE_TIMEOUT_MS = 5_000;
/** How long a failed connection's last bytes, its close frame with them, may take to go out. */
export const FAIL_FLUSH_MS = 1_000;
/** The write buffer a send may not take the socket over (like the cloud's send buffer). */
export const MAX_BUFFERED_BYTES = 16 * 1024 * 1024;
/** The most frames one message may come in; more fail the connection (1009). */
export const MAX_FRAGMENTS = 1024;
/** A close frame's reason is at most 123 bytes (125 less the code). */
const MAX_REASON_BYTES = 123;

/** Close codes sent or reported (RFC 6455 7.4.1). */
export const CLOSE = {
  normal: 1000,
  protocol: 1002,
  unsupported: 1003,
  /** Reported only: the connection went without a close frame. */
  abnormal: 1006,
  invalidData: 1007,
  /** A message that breaks the receiver's policy. */
  policy: 1008,
  tooBig: 1009,
  /** A handler of ours threw. */
  internal: 1011,
} as const;

export type Role = "client" | "server";

export interface PeerClosed {
  code: number;
  reason: string;
  /** Whether the peer sent the close (else it was ours: asked for, or a failure we found). */
  byPeer: boolean;
}

export interface PeerHandlers {
  message(text: string): void;
  ping(): void;
  /** A pong came (an answer to ping()). */
  pong?(): void;
  /** Once, when the connection is over, whichever way. */
  close(closed: PeerClosed): void;
}

export interface ConnectionOptions {
  role: Role;
  handlers: PeerHandlers;
  maxMessageBytes?: number;
  closeTimeoutMs?: number;
  maxBufferedBytes?: number;
  /** Where a handler that threw is reported (the connection is then closed with 1011). */
  log?: (line: string) => void;
  /**
   * Asked for every frame as soon as its header is in, before anything is done with it (a ping
   * is not answered yet): false fails the connection with 1008 (batolin ui: before the
   * credential, only text is taken).
   */
  accepts?: (opcode: number) => boolean;
  /**
   * Binary messages handed here (put together like text, under the same size limit); without
   * it, a binary frame fails the connection with 1003. The cloud's device connection answers
   * them itself (5.10).
   */
  binary?: (data: Buffer) => void;
}

/**
 * What is wrong with an upgrade request as a WebSocket handshake (RFC 6455 4.2.1: GET, Upgrade
 * websocket, Connection with upgrade, version 13, a key of 16 bytes), or null. The server's own
 * checks (path, authentication, Origin) are the caller's, as is its refusal.
 */
export function upgradeProblem(req: IncomingMessage): string | null {
  if (req.method !== "GET") return "not a GET";
  if ((req.headers.upgrade ?? "").toLowerCase() !== "websocket")
    return "not an upgrade to websocket";
  const connection = (req.headers.connection ?? "").toLowerCase().split(/\s*,\s*/);
  if (!connection.includes("upgrade")) return "Connection does not have upgrade";
  if (req.headers["sec-websocket-version"] !== "13") return "not version 13";
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || !/^[A-Za-z0-9+/]{22}==$/.test(key)) return "no valid key";
  return null;
}

/**
 * Answers a handshake upgradeProblem found nothing wrong with (101, no extension, no
 * subprotocol, `headers` added) and makes the server's end of the connection on `socket`. The
 * caller starts it (`start(head)`) once it has recorded it: frames may come at once. Null, the
 * socket destroyed and nothing written, when the peer has already ended its side or the
 * socket is gone (while the server was checking the request, say).
 */
export function completeUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  o: Omit<ConnectionOptions, "role">,
  headers: Record<string, string> = {},
): WebSocketConnection | null {
  if (socket.destroyed || socket.readableEnded || !socket.readable || !socket.writable) {
    socket.destroy();
    return null;
  }
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptOf(req.headers["sec-websocket-key"] as string)}`,
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
  ];
  socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  return new WebSocketConnection(socket, { ...o, role: "server" });
}

/** Sec-WebSocket-Accept for a Sec-WebSocket-Key (RFC 6455 4.2.2). */
export function acceptOf(key: string): string {
  return createHash("sha1")
    .update(key + GUID)
    .digest("base64");
}

/**
 * One end of a WebSocket connection, either role. A client masks what it sends and refuses
 * masked frames; a server the other way round (RFC 6455 5.1).
 */
export class WebSocketConnection {
  private readonly socket: Duplex;
  private readonly role: Role;
  private readonly h: PeerHandlers;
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
  private readonly accepts: (opcode: number) => boolean;
  private readonly binary: ((data: Buffer) => void) | null;
  /** Whether the message being put together is binary. */
  private partsBinary = false;
  private closeSent = false;
  private over = false;
  private reported = false;
  private closeTimer: NodeJS.Timeout | undefined;

  constructor(socket: Duplex, o: ConnectionOptions) {
    this.socket = socket;
    this.role = o.role;
    this.h = o.handlers;
    this.max = o.maxMessageBytes ?? LIMITS.frame;
    this.closeTimeoutMs = o.closeTimeoutMs ?? CLOSE_TIMEOUT_MS;
    this.maxBuffered = o.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
    this.log = o.log ?? (() => {});
    this.accepts = o.accepts ?? (() => true);
    this.binary = o.binary ?? null;
  }

  /** Whether the connection is over or closing (nothing more is sent). */
  get closed(): boolean {
    return this.over || this.closeSent;
  }

  /** @internal Starts reading, with what came after the handshake's answer. */
  start(head: Buffer): void {
    this.socket.on("data", (chunk: Buffer) => this.read(chunk));
    this.socket.on("error", () => {});
    // The peer's end of the stream (a half-close, FIN only): over now, as when the socket goes
    // without a close frame (1006), rather than waiting on a socket that allows half-open.
    this.socket.on("end", () => {
      if (this.over) return;
      this.over = true;
      clearTimeout(this.closeTimer);
      this.socket.destroy();
    });
    this.socket.on("close", () => {
      this.over = true;
      clearTimeout(this.closeTimer);
      // A close of ours the peer never answered is still the close we asked for.
      const ours = this.pending;
      this.report(
        ours === null
          ? { code: CLOSE.abnormal, reason: "", byPeer: false }
          : { ...ours, byPeer: false },
      );
    });
    if (head.length > 0) this.read(head);
  }

  /** What is written and not yet taken by the socket (bytes). */
  get bufferedAmount(): number {
    return this.socket.writableLength;
  }

  /** Sends a ping (a pong comes to handlers.pong); nothing once closing. */
  ping(payload: Buffer = Buffer.alloc(0)): void {
    if (!this.closed) this.socket.write(frame(this.role, 0x9, payload));
  }

  /** Ends at once: no close handshake (the peer is gone, or too far behind). */
  terminate(): void {
    this.over = true;
    clearTimeout(this.closeTimer);
    this.socket.destroy();
  }

  /**
   * Sends a text message; false if the connection is closing or over, or it failed now.
   * `flushed` runs once it is handed to the socket.
   */
  send(text: string, flushed?: () => void): boolean {
    if (this.closed) return false;
    const payload = Buffer.from(text, "utf8");
    if (this.socket.writableLength + payload.length > this.maxBuffered) {
      this.fail(CLOSE.abnormal, "the send buffer is full");
      return false;
    }
    this.socket.write(
      frame(this.role, 0x1, payload),
      flushed === undefined ? undefined : () => flushed(),
    );
    return true;
  }

  /**
   * Starts the close handshake; the socket goes when the peer answers, or after a while. The
   * reason is cut, at a character's end, to the 123 bytes a close frame holds. Throws RangeError
   * for a code that may not be sent (RFC 6455 7.4).
   */
  close(code: number = CLOSE.normal, reason = ""): void {
    if (!validCode(code)) throw new RangeError(`close code ${code} may not be sent`);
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
    if (!this.accepts(opcode)) return this.fail(CLOSE.policy, "a frame not taken now");
    const masked = (b1 & 0x80) !== 0;
    if (this.role === "client" && masked) {
      return this.fail(CLOSE.protocol, "the server masked a frame");
    }
    if (this.role === "server" && !masked) {
      return this.fail(CLOSE.protocol, "the client did not mask a frame");
    }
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
      if (opcode === 0x2 && this.binary === null) {
        return this.fail(CLOSE.unsupported, "binary frames are not taken");
      }
      if (opcode !== 0x0 && opcode !== 0x1 && opcode !== 0x2) {
        return this.fail(CLOSE.protocol, `unknown opcode ${opcode}`);
      }
      if (opcode === 0x0 && this.parts === null) {
        return this.fail(CLOSE.protocol, "a continuation with no message begun");
      }
      if (opcode !== 0x0 && this.parts !== null) {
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
    const maskBytes = masked ? 4 : 0;
    if (this.input.length < 2 + extra + maskBytes + length) return false;
    this.input.take(2 + extra);
    const mask = masked ? Buffer.from(this.input.take(4)) : null;
    const payload = mask === null ? this.input.take(length) : unmask(this.input.take(length), mask);
    if (control) return this.control(opcode, payload);
    if (opcode !== 0x0) {
      this.parts = [];
      this.partsSize = 0;
      this.partsCount = 0;
      this.partsBinary = opcode === 0x2;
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
    if (this.partsBinary) {
      const take = this.binary as (data: Buffer) => void;
      return this.handle("message", () => take(whole));
    }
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
      // Pongs are written whether or not the peer reads: a peer sending pings and reading
      // nothing would grow the write buffer without bound. Past the bound, it is failed.
      if (this.socket.writableLength + payload.length + 2 > this.maxBuffered) {
        return this.fail(CLOSE.abnormal, "pings while not reading");
      }
      if (!this.closed) this.socket.write(frame(this.role, 0xa, payload));
      return this.handle("ping", () => this.h.ping());
    }
    if (opcode === 0xa) return this.handle("pong", () => this.h.pong?.());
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
    // The peer has only to end its side now: one that never does (gone right after its close, the
    // system still answering for it) is not waited for without an end (#1249).
    this.closeTimer = setTimeout(() => this.socket.destroy(), this.closeTimeoutMs);
    this.socket.end();
    this.report(ours === null ? { code, reason, byPeer: true } : { ...ours, byPeer: false });
    return false;
  }

  /** Fails the connection (RFC 6455 7.1.7): a close with `code`, then the socket goes. */
  private fail(code: number, reason: string): false {
    if (!this.over) {
      if (!this.closeSent && code !== CLOSE.abnormal) this.sendClose(code, reason);
      this.over = true;
      clearTimeout(this.closeTimer);
      // The other side need not answer a failure. What is written before, the close frame last,
      // still goes out, unless it does not read. Without a close frame there is nothing it would
      // learn.
      if (code === CLOSE.abnormal) setImmediate(() => this.socket.destroy());
      else this.closeTimer = setTimeout(() => this.socket.destroy(), FAIL_FLUSH_MS);
      this.socket.end();
    }
    this.report({ code, reason, byPeer: false });
    return false;
  }

  private sendClose(code: number, reason: string): void {
    this.closeSent = true;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code, 0);
    this.socket.write(frame(this.role, 0x8, Buffer.concat([body, cutReason(reason)])));
  }

  private report(closed: PeerClosed): void {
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

/**
 * A frame with FIN set: from a client masked with a fresh key (RFC 6455 5.3), from a server not
 * masked.
 */
function frame(role: Role, opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? 2 : n < 65536 ? 4 : 10;
  const maskBit = role === "client" ? 0x80 : 0;
  const out = Buffer.allocUnsafe(head + (maskBit === 0 ? 0 : 4) + n);
  out[0] = 0x80 | opcode;
  if (n < 126) out[1] = maskBit | n;
  else if (n < 65536) {
    out[1] = maskBit | 126;
    out.writeUInt16BE(n, 2);
  } else {
    out[1] = maskBit | 127;
    out.writeBigUInt64BE(BigInt(n), 2);
  }
  if (maskBit === 0) {
    payload.copy(out, head);
    return out;
  }
  const mask = randomBytes(4);
  mask.copy(out, head);
  for (let i = 0; i < n; i++) {
    out[head + 4 + i] = (payload[i] as number) ^ (mask[i & 3] as number);
  }
  return out;
}

/** A masked payload's bytes (a copy: the input's buffer is left as it was). */
function unmask(payload: Buffer, mask: Buffer): Buffer {
  const out = Buffer.allocUnsafe(payload.length);
  for (let i = 0; i < payload.length; i++) {
    out[i] = (payload[i] as number) ^ (mask[i & 3] as number);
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

/** Close codes an endpoint may send (RFC 6455 7.4): 1000–1003, 1007–1014, 3000–4999. */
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
