import { createServer, type Server, type Socket } from "node:net";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  encodeFrame,
  FrameDecoder,
  MAX_FRAME_BYTES,
  parseFrame,
} from "@fluxvita/batolin-protocol/frame.ts";
import { LIMITS, PROTOCOL_VERSION } from "@fluxvita/batolin-protocol/limits.ts";
import {
  type Caller,
  errorReply,
  helloReply,
  okReply,
  parseRequest,
  type Request,
  streamEvent,
} from "@fluxvita/batolin-protocol/wire.ts";
import type { LocalLog } from "../log.ts";
import { type Hello, parseHello } from "../protocol/hello.ts";
import { STOPPING } from "../stopping.ts";
import {
  type ClassCount,
  CONNECTION_CAPS,
  limitReached,
  RESERVED_LIFE_MS,
} from "./connection-caps.ts";
import { type GateSeat, gate, shownEvent, shownResult } from "./seat-gate.ts";

// Connections of the local protocol (specification 4.14): framing, the hello handshake,
// dispatching requests by `op`, request ids, and streams. What each request does is up to the
// handlers registered with it.

/** A lossy stream drops events while this much is queued for its connection. */
const LOSSY_HIGH_WATER_BYTES = 1024 * 1024;
/** A lossless stream disconnects its connection past this much queued (4.14: 8 MiB). */
export const LOSSLESS_LIMIT_BYTES = 8 * 1024 * 1024;
/**
 * Backpressure on replies (initial values, not in the specification): stop reading a
 * connection's requests while more than READ_PAUSE_BYTES is queued for it, resume on drain,
 * and disconnect it past WRITE_HARD_CAP_BYTES (above the lossless limit, so a lossless stream
 * is never cut short by this cap).
 */
export const READ_PAUSE_BYTES = 1024 * 1024;
export const WRITE_HARD_CAP_BYTES = 16 * 1024 * 1024;
/** Requests being handled plus open streams, per connection (initial value). */
export const MAX_IN_FLIGHT = 256;
/** A connection that has not said hello by then is closed (initial value). */
export const HELLO_TIMEOUT_MS = 10_000;
/** How long local.stop waits for the requests in flight, and then for replies to be written. */
export const SHUTDOWN_WAIT_MS = 5_000;

export interface Conn {
  id: number;
  socket: Socket;
  hello: Hello | null;
  caller: Caller | null;
  closed: boolean;
  /** Ids of requests still being handled, and of open streams: none may be reused. */
  pending: Set<string>;
  streams: Map<string, Stream>;
  /** False while reading is paused for backpressure. */
  reading: boolean;
  /** Run once on the next drain (lossy streams waiting to report `lost`). */
  drainWaiters: Set<() => void>;
  /** Frames that arrived while hello was being identified, handled in order afterwards. */
  backlog: (string | null)[] | null;
  /** Its caller changed: no new requests; caller_changed once those in flight are answered. */
  retiring: boolean;
  /** One of the operator's reserved ones (4.14): one local.status, and local.stop. */
  reserved: boolean;
  /** Its local.status: asked, and answered (it gives way to a new one then). */
  status: "asked" | "answered" | null;
  /** Its local.stop: asked, and under way. */
  stop: "asked" | "done" | null;
  lifeTimer: NodeJS.Timeout | null;
  /** A hello frame arrived (identification may still be under way, e.g. held for a launch). */
  helloSeen: boolean;
  /** The launch whose own endpoint it came in on (4.14); null: batolin's endpoint. */
  readonly launch: string | null;
}

export interface RequestContext {
  conn: Conn;
  caller: Caller;
  request: Request;
}

/**
 * Handles one request; returns its result (sent as `result`), or throws ProtocolError. A
 * handler that must know whether its reply reached the client returns a `Written`.
 */
export type RequestHandler = (ctx: RequestContext) => unknown;

/**
 * A result whose handler hears whether its reply was written out: `written(true)` once every
 * byte of the reply frame has been accepted by the operating system's socket, `written(false)`
 * if the connection is gone before that (or the reply could not be sent). Called exactly once.
 * inbox.take hands messages over at that moment (4.14 "收件的各步").
 */
export class Written {
  readonly result: unknown;
  readonly written: (ok: boolean) => void;
  constructor(result: unknown, written: (ok: boolean) => void) {
    this.result = result;
    this.written = written;
  }
}

export interface StreamHandler {
  /**
   * `lossy` streams (log.follow, status.follow) drop events when the client reads slowly and
   * then send `lost`; `lossless` ones (adapter.attach) never drop and disconnect the client
   * when too much is queued.
   */
  policy: "lossy" | "lossless";
  /** Opens the stream; returns the reply's result. Events emitted meanwhile follow the reply. */
  open(ctx: RequestContext, stream: Stream): unknown;
}

export interface Handlers {
  /** Identifies the caller from a valid hello; throws (or rejects with) ProtocolError to refuse. */
  identify(hello: Hello, conn: Conn): Caller | Promise<Caller>;
  /** Runs before a request's own handler; throws ProtocolError to refuse it. */
  guard?(ctx: RequestContext): void;
  /** A refused request's error as this connection is told it. */
  explain?(conn: Conn, error: ProtocolError): ProtocolError;
  /** Runs when a connection has closed. */
  closed?(conn: Conn): void;
  /**
   * Runs when a connection starts retiring (its caller changed): what waits on it must end now,
   * empty-handed, rather than serve the old caller (inbox.take, seat.wait).
   */
  retiring?(conn: Conn): void;
  /**
   * Fields the hello reply carries for this caller beyond its base ones (4.14 `cloud_notices`),
   * and what to do once the reply is written (true) or could not be (false). Null for none.
   */
  helloExtra?(
    caller: Caller,
    conn: Conn,
  ): { fields: Record<string, unknown>; written?(ok: boolean): void } | null;
  /** Whether the hello of `conn` is held for a launch: that has a limit of its own. */
  held?(conn: Conn): boolean;
  /** Whether `conn`, identified, is one of the operator's reserved ones (4.14). */
  reserved?(conn: Conn): boolean;
  /** What a request it may not make is answered; it is closed then. */
  reservedRefusal?(): Promise<ProtocolError>;
  requests: ReadonlyMap<string, RequestHandler>;
  streams: ReadonlyMap<string, StreamHandler>;
}

/** One open stream on a connection. */
export class Stream {
  readonly id: string;
  private readonly conn: Conn;
  private readonly policy: "lossy" | "lossless";
  private readonly send: (
    conn: Conn,
    frame: Record<string, unknown>,
    written?: (ok: boolean) => void,
  ) => void;
  private queued: { frame: Record<string, unknown>; written?: (ok: boolean) => void }[] | null = [];
  private dropped = 0;
  private closedFlag = false;
  private readonly closeHandlers: (() => void)[] = [];
  private lostHandler: (() => void) | null = null;

  constructor(
    id: string,
    conn: Conn,
    policy: "lossy" | "lossless",
    send: (conn: Conn, frame: Record<string, unknown>, written?: (ok: boolean) => void) => void,
  ) {
    this.id = id;
    this.conn = conn;
    this.policy = policy;
    this.send = send;
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  /** Sends an event on this stream (queued until the opening reply has gone out). */
  emit(event: string, fields: Record<string, unknown> = {}): void {
    if (this.closedFlag) return;
    const frame = streamEvent(this.id, event, fields);
    if (this.queued !== null) {
      this.queued.push({ frame });
      return;
    }
    this.write(frame);
  }

  /**
   * A lossless stream's event whose writing must be known (an adapter's `deliver`: handed over
   * once every byte is taken by the socket, 4.14): `written(true)` then, `written(false)` if it
   * cannot be (the stream closed, the connection gone, the reader too far behind). One emitted
   * before the stream is open waits with the others and is written when it opens. Called
   * exactly once.
   */
  emitWritten(
    event: string,
    fields: Record<string, unknown>,
    written: (ok: boolean) => void,
  ): void {
    if (this.policy !== "lossless" || this.closedFlag) {
      written(false);
      return;
    }
    let called = false;
    const once = (ok: boolean) => {
      if (called) return;
      called = true;
      written(ok);
    };
    const frame = streamEvent(this.id, event, fields);
    if (this.queued !== null) {
      this.queued.push({ frame, written: once });
      return;
    }
    this.writeKnown(frame, once);
  }

  /** A lossless write whose outcome is told (see emitWritten). */
  private writeKnown(frame: Record<string, unknown>, written: (ok: boolean) => void): void {
    if (this.closedFlag) {
      written(false);
      return;
    }
    const socket = this.conn.socket;
    this.send(this.conn, frame, written);
    if (socket.writableLength > LOSSLESS_LIMIT_BYTES) {
      this.close();
      socket.destroy();
      written(false);
    }
  }

  /** Ends the stream from the local process's side: sends `end` with `reason`. */
  end(reason: string): void {
    if (this.closedFlag) return;
    this.emitNow(streamEvent(this.id, "end", { reason }));
    this.close();
  }

  /** Runs when the stream closes: ended, closed by the client, or its connection gone. */
  onClose(handler: () => void): void {
    if (this.closedFlag) handler();
    else this.closeHandlers.push(handler);
  }

  /** Lossy streams: runs after a `lost` event (status.follow re-sends its current value). */
  onLost(handler: () => void): void {
    this.lostHandler = handler;
  }

  /** @internal Called once the reply that opened the stream has been written. */
  opened(): void {
    const queued = this.queued ?? [];
    this.queued = null;
    for (const q of queued) {
      if (q.written !== undefined) this.writeKnown(q.frame, q.written);
      else this.write(q.frame);
    }
  }

  /** @internal */
  close(): void {
    if (this.closedFlag) return;
    this.closedFlag = true;
    // Events whose writing must be known that waited for the stream to open: never written now
    // (the others still go out with the opening reply, an `end` among them).
    if (this.queued !== null) {
      for (const q of this.queued) q.written?.(false);
      this.queued = this.queued.filter((q) => q.written === undefined);
    }
    this.conn.streams.delete(this.id);
    this.conn.pending.delete(this.id);
    for (const handler of this.closeHandlers.splice(0)) handler();
  }

  private emitNow(frame: Record<string, unknown>): void {
    if (this.queued !== null) this.queued.push({ frame });
    else this.send(this.conn, frame);
  }

  private write(frame: Record<string, unknown>): void {
    const socket = this.conn.socket;
    if (this.policy === "lossless") {
      this.send(this.conn, frame);
      if (socket.writableLength > LOSSLESS_LIMIT_BYTES) {
        // Never drops: a reader this far behind is disconnected instead (4.14).
        this.close();
        socket.destroy();
      }
      return;
    }
    if (this.dropped > 0 || socket.writableLength > LOSSY_HIGH_WATER_BYTES) {
      if (this.dropped === 0) this.conn.drainWaiters.add(() => this.reportLost());
      this.dropped++;
      return;
    }
    this.send(this.conn, frame);
  }

  private reportLost(): void {
    if (this.closedFlag) return;
    const count = this.dropped;
    this.dropped = 0;
    this.send(this.conn, streamEvent(this.id, "lost", { count }));
    this.lostHandler?.();
  }
}

export interface ConnectionOptions {
  /** Default HELLO_TIMEOUT_MS. */
  helloTimeoutMs?: number;
  /** Default RESERVED_LIFE_MS. */
  reservedLifeMs?: number;
}

/** What a connection holds, for diagnostics and tests. */
export interface ConnectionStats {
  id: number;
  inFlight: number;
  streams: number;
  queuedBytes: number;
  reading: boolean;
}

export class Connections {
  /** Stopping in order (shutdown): nothing new is read or accepted. */
  private closing = false;
  private readonly log: LocalLog;
  private readonly handlers: Handlers;
  private readonly helloTimeoutMs: number;
  private readonly reservedLifeMs: number;
  private readonly conns = new Set<Conn>();
  private server: Server | null = null;
  private nextConnId = 1;

  constructor(log: LocalLog, handlers: Handlers, options: ConnectionOptions = {}) {
    this.log = log;
    this.handlers = handlers;
    this.helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
    this.reservedLifeMs = options.reservedLifeMs ?? RESERVED_LIFE_MS;
  }

  stats(): ConnectionStats[] {
    return [...this.conns].map((c) => ({
      id: c.id,
      inFlight: c.pending.size,
      streams: c.streams.size,
      queuedBytes: c.socket.writableLength,
      reading: c.reading,
    }));
  }

  listen(path: string): Promise<void> {
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    return new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
  }

  close(): void {
    if (this.server?.listening) this.server.close();
    for (const conn of this.conns) conn.socket.destroy();
  }

  /**
   * Refuses from now on: a new connection gets an error frame and is closed, and a frame on an
   * open one gets an error reply. The socket stays bound, so a client does not take the local
   * process for gone and start another while this one is still stopping (close() unbinds).
   */
  refuse(): void {
    this.closing = true;
  }

  /**
   * Stops in order (4.13 `local.stop`): new connections and requests are refused with an error;
   * the requests
   * in flight are answered (for at most `timeoutMs`); every stream gets `end` with `reason`
   * shutdown; then each connection is ended once its replies are written (for at most
   * `timeoutMs`). The socket stays bound until close(). `afterStreams` runs once the streams
   * have ended and before any connection is ended (4.13: the builtin adapters are stopped
   * there, while their connections are still up).
   */
  async shutdown(
    timeoutMs = SHUTDOWN_WAIT_MS,
    afterStreams: () => Promise<void> = async () => {},
  ): Promise<void> {
    // Connections keep being read: each new request gets an error reply with its own id
    // (onFrame), rather than waiting unanswered until its connection ends.
    this.refuse();
    const busy = () =>
      [...this.conns].some((c) => !c.closed && [...c.pending].some((id) => !c.streams.has(id)));
    const deadline = Date.now() + timeoutMs;
    while (busy() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    for (const conn of this.conns) {
      for (const stream of [...conn.streams.values()]) stream.end("shutdown");
    }
    await afterStreams();
    const ended = [...this.conns].map(
      (conn) =>
        new Promise<void>((resolve) => {
          if (conn.socket.destroyed) return resolve();
          conn.socket.once("close", () => resolve());
          conn.socket.end();
        }),
    );
    await Promise.race([Promise.all(ended), new Promise((r) => setTimeout(r, timeoutMs).unref())]);
    for (const conn of this.conns) conn.socket.destroy();
  }

  /**
   * Writes a frame, applying backpressure: past READ_PAUSE_BYTES queued the connection's
   * requests stop being read until its replies drain; past WRITE_HARD_CAP_BYTES it is dropped.
   */
  send(conn: Conn, frame: Record<string, unknown>, written?: (ok: boolean) => void): void {
    const socket = conn.socket;
    if (conn.closed || socket.destroyed || socket.writableEnded) {
      written?.(false);
      return;
    }
    // The callback runs once the operating system has taken the bytes, or with an error if the
    // socket is destroyed first.
    socket.write(encodeFrame(frame), written === undefined ? undefined : (err) => written(!err));
    if (socket.writableLength > WRITE_HARD_CAP_BYTES) {
      socket.destroy();
    } else if (socket.writableLength > READ_PAUSE_BYTES && conn.reading) {
      conn.reading = false;
      socket.pause();
    }
  }

  /**
   * Serves a connection made elsewhere (the builtin adapter's inherited one, 4.13) as if it had
   * come in on the endpoint. Null while stopping (it is ended then).
   */
  adopt(socket: Socket): Conn | null {
    return this.accept(socket);
  }

  /**
   * Serves a connection on the endpoint of a sandboxed seat's launch (4.14): whatever it says of
   * itself it is that seat's, and it is asked and told what seat-gate.ts lets through.
   */
  acceptSeat(socket: Socket, launch: string): void {
    this.accept(socket, launch);
  }

  /** The connections whose hello is not answered yet, but for those held for a launch. */
  private unanswered(): Conn[] {
    return [...this.conns].filter(
      (c) =>
        c.caller === null &&
        !c.closed &&
        !c.socket.writableEnded &&
        this.handlers.held?.(c) !== true,
    );
  }

  /** How many wait for their hello's answer (local.status `connections`). */
  waiting(top = false): ClassCount {
    const open = this.unanswered().length;
    return { open, max: CONNECTION_CAPS.waiting, ...(top ? { top: [] } : {}) };
  }

  /**
   * Room for `conn` among those not answered yet (4.14): the oldest that has not said hello goes
   * instead, so that silent connections keep nobody out; all of them being answered, `conn` is
   * refused.
   */
  private makeRoom(conn: Conn): void {
    const waiting = this.unanswered();
    if (waiting.length <= CONNECTION_CAPS.waiting) return;
    const over = waiting.find((c) => !c.helloSeen && c !== conn) ?? conn;
    this.fail(over, null, limitReached("not answered yet", CONNECTION_CAPS.waiting));
  }

  /** A seat's launch is over: a hello there still waiting for it is answered, not cut off. */
  endSeat(launch: string): void {
    for (const conn of this.conns) {
      if (conn.launch !== launch || conn.caller !== null || !conn.helloSeen) continue;
      this.fail(conn, null, new ProtocolError("not_allowed", "its seat's session did not start"));
    }
  }

  private accept(socket: Socket, launch: string | null = null): Conn | null {
    if (this.closing) {
      socket.on("error", () => {});
      socket.end(encodeFrame(errorReply(null, STOPPING)));
      return null;
    }
    const conn: Conn = {
      id: this.nextConnId++,
      socket,
      hello: null,
      caller: null,
      closed: false,
      pending: new Set(),
      streams: new Map(),
      reading: true,
      drainWaiters: new Set(),
      backlog: null,
      retiring: false,
      helloSeen: false,
      reserved: false,
      status: null,
      stop: null,
      lifeTimer: null,
      launch,
    };
    this.conns.add(conn);
    // Only for a connection that sends nothing: identifying a hello may take longer (a hello
    // held for its instance's launch waits until the launch settles, at most the launch time
    // limit, 4.14).
    const helloTimer = setTimeout(() => {
      if (!conn.helloSeen) {
        this.fail(
          conn,
          null,
          new ProtocolError("bad_request", `no hello within ${this.helloTimeoutMs} ms`),
        );
      }
    }, this.helloTimeoutMs);
    helloTimer.unref();
    socket.on("drain", () => {
      if (!conn.reading && !conn.closed && !this.closing) {
        conn.reading = true;
        socket.resume();
      }
      const waiters = [...conn.drainWaiters];
      conn.drainWaiters.clear();
      for (const w of waiters) w();
    });
    const decoder = new FrameDecoder(
      MAX_FRAME_BYTES,
      (frame) => this.onFrame(conn, frame),
      () =>
        this.fail(
          conn,
          null,
          new ProtocolError("frame_too_large", `frame exceeds ${MAX_FRAME_BYTES} bytes`),
        ),
    );
    socket.on("data", (data) => decoder.push(data));
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(helloTimer);
      if (conn.lifeTimer !== null) clearTimeout(conn.lifeTimer);
      decoder.stop();
      conn.closed = true;
      this.conns.delete(conn);
      // Cancels the connection's streams; pending requests' replies are dropped by send().
      for (const stream of [...conn.streams.values()]) stream.close();
      this.handlers.closed?.(conn);
    });
    this.makeRoom(conn);
    return conn;
  }

  /**
   * Sends an error frame and closes the connection: destroyed once the frame is written, so a
   * peer keeping its side half-open cannot hold it.
   */
  private fail(conn: Conn, id: string | null, err: ProtocolError): void {
    this.send(conn, errorReply(id, err.body()));
    conn.socket.destroySoon();
  }

  private onFrame(conn: Conn, text: string | null): void {
    if (conn.closed || conn.socket.writableEnded || conn.retiring) return;
    if (this.closing) {
      // Stopping: each frame is refused with an error, not dropped in silence.
      const id = parseFrame(text)?.["id"];
      const usable = conn.caller !== null && typeof id === "string" && id !== "";
      this.send(conn, errorReply(usable ? id : null, STOPPING));
      return;
    }
    if (conn.backlog !== null) {
      // Hello is still being identified: keep the frame for afterwards.
      if (conn.backlog.length >= MAX_IN_FLIGHT) {
        this.fail(
          conn,
          null,
          new ProtocolError("bad_request", "too many frames before the hello reply"),
        );
        return;
      }
      conn.backlog.push(text);
      return;
    }
    const frame = parseFrame(text);
    if (conn.caller === null) {
      void this.onHello(conn, frame);
      return;
    }
    if (frame === null) {
      this.send(
        conn,
        errorReply(null, { code: "bad_request", message: "a frame must be a JSON object" }),
      );
      return;
    }
    const id = frame["id"];
    if (typeof id === "string" && id !== "" && conn.pending.has(id)) {
      // Replying with this id would be paired with the earlier request still using it.
      this.send(
        conn,
        errorReply(null, {
          code: "bad_request",
          message: `request id ${JSON.stringify(id)} is still in use on this connection`,
        }),
      );
      return;
    }
    let request: Request;
    try {
      request = parseRequest(frame);
    } catch (err) {
      // A usable id gets its answer even when the rest of the request is malformed.
      const replyId = typeof id === "string" && id !== "" ? id : null;
      this.send(conn, errorReply(replyId, (err as ProtocolError).body()));
      return;
    }
    if (conn.pending.size >= MAX_IN_FLIGHT) {
      this.send(
        conn,
        errorReply(request.id, {
          code: "bad_request",
          message: `too many requests and streams in flight on this connection (${MAX_IN_FLIGHT})`,
        }),
      );
      return;
    }
    void this.dispatch(conn, request);
  }

  private async onHello(conn: Conn, frame: Record<string, unknown> | null): Promise<void> {
    conn.helloSeen = true;
    conn.backlog = [];
    try {
      if (frame === null) throw new ProtocolError("bad_request", "a frame must be a JSON object");
      const hello = parseHello(frame);
      const caller = await this.handlers.identify(hello, conn);
      if (conn.closed) {
        this.handlers.closed?.(conn);
        return;
      }
      conn.hello = hello;
      conn.caller = caller;
      conn.reserved = this.handlers.reserved?.(conn) === true;
      const extra = this.handlers.helloExtra?.(caller, conn) ?? null;
      // The base fields last: an extra never replaces them.
      this.send(
        conn,
        {
          ...extra?.fields,
          ...helloReply(PROTOCOL_VERSION, caller, { ...LIMITS }),
          ...(conn.reserved ? { reserved: true } : {}),
        },
        extra?.written,
      );
      if (conn.reserved) {
        const over = `a reserved connection is kept ${this.reservedLifeMs} ms at most`;
        conn.lifeTimer = setTimeout(() => {
          // Stopping: shutdown ends it, its answer written.
          if (!this.closing && conn.stop !== "asked")
            this.fail(conn, null, new ProtocolError("limit_reached", over));
        }, this.reservedLifeMs);
        conn.lifeTimer.unref();
      }
    } catch (err) {
      conn.backlog = null;
      this.fail(conn, null, this.asProtocolError(err, "hello"));
      return;
    }
    const backlog = conn.backlog;
    conn.backlog = null;
    for (const text of backlog) this.onFrame(conn, text);
  }

  /** A reserved connection gives way to a new one (4.14, givesWay). */
  giveWay(conn: Conn): void {
    const why = "this reserved connection gave way to a new one: too many connections of yours";
    this.fail(conn, null, new ProtocolError("limit_reached", why));
  }

  /**
   * The connection's caller changed (4.14): it takes no new requests; once those in flight
   * have been answered it gets `caller_changed` (id null) and is closed. Its streams end.
   */
  retire(conn: Conn): void {
    if (conn.closed || conn.retiring) return;
    conn.retiring = true;
    for (const stream of [...conn.streams.values()]) stream.close();
    this.handlers.retiring?.(conn);
    this.finishRetiring(conn);
  }

  private finishRetiring(conn: Conn): void {
    if (!conn.retiring || conn.pending.size > 0 || conn.closed) return;
    this.send(
      conn,
      errorReply(null, {
        code: "caller_changed",
        message: "this connection's caller has changed; reconnect",
      }),
    );
    conn.socket.destroySoon();
  }

  private async dispatch(conn: Conn, request: Request): Promise<void> {
    const { id, op } = request;
    const status = op === "local.status" && conn.status === null;
    const stop = op === "local.stop" && conn.stop === null;
    if (status) conn.status = "asked";
    if (stop) conn.stop = "asked";
    if (conn.reserved && !status && !stop) {
      const refusal = await this.handlers.reservedRefusal?.();
      this.fail(conn, id, refusal ?? limitReached("reserved", CONNECTION_CAPS.reserved));
      return;
    }
    const caller = conn.caller as Caller;
    const ctx: RequestContext = { conn, caller, request };
    conn.pending.add(id);
    let stream: Stream | null = null;
    try {
      let result: unknown;
      const seat = gated(conn, caller);
      if (seat !== null) ctx.request = { ...request, frame: gate(op, request.frame, seat) };
      if (op === "hello") {
        throw new ProtocolError("bad_request", "hello is only the first frame");
      } else if (op === "stream.close") {
        result = this.closeStream(conn, request, seat !== null);
      } else if (this.handlers.streams.has(op)) {
        const handler = this.handlers.streams.get(op) as StreamHandler;
        stream = new Stream(id, conn, handler.policy, (c, f, w) => {
          const event = seat === null ? f : shownEvent(f, seat);
          if (event === null) w?.(false);
          else this.send(c, event, w);
        });
        conn.streams.set(id, stream);
        result = await handler.open(ctx, stream);
      } else if (this.handlers.requests.has(op)) {
        this.handlers.guard?.(ctx);
        result = await (this.handlers.requests.get(op) as RequestHandler)(ctx);
      } else {
        throw new ProtocolError("unknown_op", `unknown request ${JSON.stringify(op)}`);
      }
      const shown = (r: unknown) => (seat === null ? r : shownResult(op, r, seat)) ?? {};
      if (result instanceof Written) {
        this.send(conn, okReply(id, shown(result.result)), once(result.written));
      } else {
        this.send(conn, okReply(id, shown(result)));
      }
      // Flushes events emitted while opening (an `end` included, if it ended at once).
      stream?.opened();
      if (stream === null || stream.closed) conn.pending.delete(id);
      this.finishRetiring(conn);
    } catch (err) {
      stream?.close();
      conn.pending.delete(id);
      const error = this.asProtocolError(err, op);
      this.send(conn, errorReply(id, (this.handlers.explain?.(conn, error) ?? error).body()));
      this.finishRetiring(conn);
    } finally {
      if (status) conn.status = "answered";
      if (stop) conn.stop = "done";
    }
  }

  private closeStream(conn: Conn, request: Request, gated: boolean): Record<string, never> {
    const target = request.frame["stream"];
    const stream = typeof target === "string" ? conn.streams.get(target) : undefined;
    if (stream === undefined) {
      const why = "stream must name an open stream of this connection";
      throw new ProtocolError(gated ? "not_allowed" : "bad_request", why);
    }
    stream.close();
    return {};
  }

  private asProtocolError(err: unknown, op: string): ProtocolError {
    if (err instanceof ProtocolError) return err;
    this.log.write(`internal error on ${op}: ${(err as Error).stack ?? err}`);
    return new ProtocolError("internal", "internal error");
  }
}

/** The seat a connection on a seat's own endpoint is; null for one on batolin's endpoint. */
function gated(conn: Conn, caller: Caller): GateSeat | null {
  if (conn.launch === null) return null;
  // Identified as nothing else (callers.ts); were it, nothing would be taken.
  if (caller.kind !== "seat") throw new ProtocolError("not_allowed", "not this endpoint's seat");
  return { line: caller.line, name: caller.name };
}

/** `fn`, but only its first call counts. */
function once(fn: (ok: boolean) => void): (ok: boolean) => void {
  let done = false;
  return (ok) => {
    if (done) return;
    done = true;
    fn(ok);
  };
}
