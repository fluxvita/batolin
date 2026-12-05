// The device connection layer (5.10 "连接", decision 0013): devices connect to `/v1/device`
// over WebSocket; the handshake is checked before the upgrade (injected: authentication's);
// the first frame is `hello`; a device has one connection at a time, a newer one replacing the
// older; the cloud pings every connection and, once a device's connection is gone past the
// grace period, tells the control plane it is lost (5.5). The control channel's requests and
// the relay's queue are wired to connections on top of this.

import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { ProtocolError } from "@batolin/protocol/errors.ts";
import { LIMITS, PROTOCOL_VERSION, SUPPORTED_VERSIONS } from "@batolin/protocol/limits.ts";
import { errorReply } from "@batolin/protocol/wire.ts";
import { type WebSocket, WebSocketServer } from "ws";
import { CLOSE_CODE, type EndCode, endFrame, readMessage } from "./frames.ts";
import { type Authenticate, DEVICE_PATH } from "./handshake.ts";
import { Grace, Heartbeat, REAL_TIMERS, type Timers } from "./liveness.ts";

/** At most this many `msg.send` in flight on a connection (5.10 `hello`, initial value). */
export const INFLIGHT_SENDS = 64;
/** A handshake not upgraded within this is dropped (authentication taking too long). */
export const HANDSHAKE_TIMEOUT_MS = 10_000;
/** A connection that has not said hello within this is ended (5.10, initial value). */
export const HELLO_TIMEOUT_MS = 10_000;
/** At most this many connections of one device waiting for their hello (5.10, initial). */
export const HELLO_WAITING_PER_DEVICE = 4;
/** A connection whose unsent output passes this is ended: its reader is too far behind. */
export const SEND_BUFFER_LIMIT = 16 * 1024 * 1024;

/** What the connection layer needs of the control plane. */
export interface DeviceControl {
  /** The lines the device takes part in (the `hello` reply). */
  linesOf(device: string): string[];
  /** The device's last connection is gone past the grace period (5.5). */
  deviceLost(device: string): void;
}

export interface DeviceServerOptions {
  authenticate: Authenticate;
  control: DeviceControl;
  /** The notices kept for the device while it was offline (the `hello` reply's `notices`). */
  notices?: (device: string) => unknown[];
  now?: () => number;
  timers?: Timers;
  log?: (line: string) => void;
  /** The largest frame taken (4.14); a larger one ends the connection. */
  frameLimit?: number;
  pingIntervalMs?: number;
  graceMs?: number;
  handshakeTimeoutMs?: number;
  helloTimeoutMs?: number;
  helloWaitingPerDevice?: number;
  sendBufferLimit?: number;
}

/** One device's connection. */
export interface DeviceConnection {
  readonly device: string;
  readonly user: string;
  /** When its access token expires (Unix milliseconds). */
  expiresAt: number;
  /** Its `hello` was accepted. */
  ready: boolean;
}

interface Conn extends DeviceConnection {
  ws: WebSocket;
  heartbeat: Heartbeat;
  ended: boolean;
  /** Ends it if hello has not come by then. */
  helloTimer: unknown;
}

export class DeviceServer {
  private readonly o: DeviceServerOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly log: (line: string) => void;
  private readonly frameLimit: number;
  private readonly wss: WebSocketServer;
  private readonly grace: Grace;
  /** Each device's current connection (whose hello was accepted). */
  private readonly current = new Map<string, Conn>();
  private readonly all = new Set<Conn>();
  /** Each device's connections past the handshake and waiting for their hello. */
  private readonly waiting = new Map<string, number>();

  constructor(o: DeviceServerOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? REAL_TIMERS;
    this.log = o.log ?? ((line) => process.stderr.write(`batolin-cloud: devices: ${line}\n`));
    this.frameLimit = o.frameLimit ?? LIMITS.frame;
    // One byte past the frame limit (or the limit and a trailing newline) still reaches us, to
    // be refused as 5.10 says; beyond that, ws itself closes the connection (1009) without
    // reading it into memory. No compression (decision 0013: limits set explicitly).
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: this.frameLimit + 1,
      perMessageDeflate: false,
    });
    this.grace = new Grace(this.timers, (device) => this.lost(device), o.graceMs);
  }

  /** Takes `/v1/device` upgrades on `server`; other upgrades are refused. */
  attach(server: Server): void {
    const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.upgrade(req, socket, head).catch((err) => {
        this.log(`an upgrade failed: ${String(err)}`);
        socket.destroy();
      });
    };
    server.on("upgrade", onUpgrade);
    this.detachServer = () => server.off("upgrade", onUpgrade);
  }

  private detachServer: () => void = () => {};

  /** The device's current connection, if any. */
  connectionOf(device: string): DeviceConnection | null {
    return this.current.get(device) ?? null;
  }

  /** Ends every connection and stops the timers. */
  close(): void {
    this.detachServer();
    for (const c of [...this.all]) this.end(c, "internal", "the cloud is stopping");
    this.grace.stop();
    this.wss.close();
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    // Until ws takes the socket, its errors are ours (the HTTP server no longer listens for
    // them): a peer resetting it must not take the process down.
    const onError = () => socket.destroy();
    socket.on("error", onError);
    // After the upgrade request the HTTP server's own timeouts no longer apply.
    const net = socket as Duplex & { setTimeout?: (ms: number, fn?: () => void) => void };
    net.setTimeout?.(this.o.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS, () => socket.destroy());
    const path = (req.url ?? "").split("?")[0];
    if (path !== DEVICE_PATH) {
      reject(socket, 404, {}, "");
      return;
    }
    let checked: Awaited<ReturnType<Authenticate>>;
    try {
      checked = await this.o.authenticate({
        method: req.method as string,
        headersDistinct: req.headersDistinct,
      });
    } catch (err) {
      this.log(`checking a handshake failed: ${String(err)}`);
      reject(socket, 500, {}, "");
      return;
    }
    if (socket.destroyed) return;
    if (!checked.ok) {
      const at = this.now();
      reject(
        socket,
        401,
        {
          "WWW-Authenticate": checked.wwwAuthenticate,
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          Date: new Date(at).toUTCString(),
        },
        JSON.stringify(checked.body),
      );
      return;
    }
    const { device, user, expiresAt } = checked;
    // At most so many connections of a device past the handshake and not yet past hello
    // (5.10: flow control).
    if (
      (this.waiting.get(device) ?? 0) >= (this.o.helloWaitingPerDevice ?? HELLO_WAITING_PER_DEVICE)
    ) {
      reject(socket, 429, {}, "");
      return;
    }
    net.setTimeout?.(0);
    socket.off("error", onError);
    this.wss.handleUpgrade(req, socket, head, (ws) => this.opened(ws, device, user, expiresAt));
  }

  private opened(ws: WebSocket, device: string, user: string, expiresAt: number): void {
    const c: Conn = {
      device,
      user,
      expiresAt,
      ready: false,
      ws,
      ended: false,
      helloTimer: this.timers.setTimeout(
        () => this.end(c, "bad_request", "no hello in time"),
        this.o.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
      ),
      heartbeat: new Heartbeat(
        this.timers,
        () => ws.ping(),
        () => this.gone(c),
        this.o.pingIntervalMs === undefined ? {} : { intervalMs: this.o.pingIntervalMs },
      ),
    };
    this.all.add(c);
    this.waiting.set(device, (this.waiting.get(device) ?? 0) + 1);
    c.heartbeat.start();
    ws.on("pong", () => c.heartbeat.pong());
    ws.on("message", (data, isBinary) => this.message(c, data as Buffer, isBinary));
    ws.on("error", (err) => this.log(`connection of ${device}: ${err.message}`));
    ws.on("close", () => this.closed(c));
  }

  private message(c: Conn, data: Buffer, isBinary: boolean): void {
    if (c.ended) return;
    const m = readMessage(data, isBinary, this.frameLimit);
    if (m.kind === "end") {
      this.end(c, m.error.code, m.error.message);
      return;
    }
    if (!c.ready) {
      // The first frame is hello (5.10); anything else ends the connection.
      if (m.kind === "bad") {
        this.end(c, m.error.code, m.error.message);
        return;
      }
      this.hello(c, m.frame);
      return;
    }
    if (m.kind === "bad") {
      this.send(c, errorReply(null, m.error));
      return;
    }
    this.request(c, m.frame);
  }

  /**
   * `hello` (5.10): `{op: "hello", v, device: {version}, queue}`. Accepted, the device's
   * earlier connection ends with `replaced`; the reply carries the device, the user, the
   * cloud's time, the limits, the lines and the notices kept for it.
   */
  private hello(c: Conn, frame: Record<string, unknown>): void {
    try {
      if (frame["op"] !== "hello")
        throw new ProtocolError("bad_request", "the first frame is hello");
      const v = frame["v"];
      if (!Number.isInteger(v)) throw new ProtocolError("bad_request", "v must be an integer");
      if (!SUPPORTED_VERSIONS.includes(v as number)) {
        throw new ProtocolError(
          "unsupported_version",
          `protocol version ${String(v)} is not supported`,
          {
            supported: [...SUPPORTED_VERSIONS],
          },
        );
      }
      const info = frame["device"];
      if (
        typeof info !== "object" ||
        info === null ||
        typeof (info as Record<string, unknown>)["version"] !== "string" ||
        (info as Record<string, unknown>)["version"] === ""
      ) {
        throw new ProtocolError("bad_request", "device must be {version}");
      }
      const queue = frame["queue"] ?? null;
      if (
        queue !== null &&
        (typeof queue !== "object" ||
          typeof (queue as Record<string, unknown>)["id"] !== "string" ||
          (queue as Record<string, unknown>)["id"] === "" ||
          !Number.isSafeInteger((queue as Record<string, unknown>)["seq"]) ||
          ((queue as Record<string, unknown>)["seq"] as number) < 0)
      ) {
        throw new ProtocolError("bad_request", "queue must be {id, seq} or null");
      }
    } catch (err) {
      const e = err as ProtocolError;
      this.send(c, errorReply(null, e.body()));
      this.end(c, null, "");
      return;
    }
    // What the reply needs, before taking over: a failure here ends only this connection.
    let lines: string[];
    let notices: unknown[];
    try {
      lines = this.o.control.linesOf(c.device);
      notices = this.o.notices?.(c.device) ?? [];
    } catch (err) {
      this.log(`hello of ${c.device} failed: ${String(err)}`);
      this.end(c, "internal", "internal error");
      return;
    }
    this.timers.clearTimeout(c.helloTimer);
    const older = this.current.get(c.device);
    this.current.set(c.device, c);
    this.unwait(c);
    c.ready = true;
    this.grace.back(c.device);
    if (older !== undefined && older !== c) {
      this.log(`${c.device}: a newer connection replaced the older`);
      this.end(older, "replaced", "a newer connection of this device took over");
    }
    this.send(c, {
      id: null,
      ok: true,
      v: PROTOCOL_VERSION,
      device_id: c.device,
      user: c.user,
      server_time: this.now(),
      limits: { ...LIMITS, inflight_sends: INFLIGHT_SENDS },
      lines,
      notices,
    });
  }

  /** A request after hello. The control channel and the queue are wired in on top of this. */
  private request(c: Conn, frame: Record<string, unknown>): void {
    const id = typeof frame["id"] === "string" && frame["id"] !== "" ? frame["id"] : null;
    if (frame["op"] === "hello") {
      this.send(
        c,
        errorReply(id, { code: "bad_request", message: "hello is only the first frame" }),
      );
      return;
    }
    this.send(
      c,
      errorReply(id, {
        code: "unknown_op",
        message: `unknown request ${quoted(frame["op"])}`,
      }),
    );
  }

  private send(c: Conn, value: unknown): void {
    if (c.ended) return;
    if (c.ws.bufferedAmount > (this.o.sendBufferLimit ?? SEND_BUFFER_LIMIT)) {
      // A reader this far behind is not kept: its replies would pile up without bound.
      this.gone(c);
      return;
    }
    c.ws.send(JSON.stringify(value));
  }

  /**
   * Ends a connection: an error frame with id null (unless `code` is null: the reason was
   * already sent), then close 1008 (5.10).
   */
  private end(c: Conn, code: EndCode | null, message: string): void {
    if (c.ended) return;
    if (code !== null) c.ws.send(endFrame(code, message));
    c.ended = true;
    c.ws.close(CLOSE_CODE, code ?? "");
    this.detach(c);
  }

  /** Two pings unanswered: the connection is gone. */
  private gone(c: Conn): void {
    c.ended = true;
    c.ws.terminate();
    this.detach(c);
  }

  private closed(c: Conn): void {
    c.ended = true;
    this.detach(c);
  }

  /** The connection no longer counts; the device's last one gone starts the grace period. */
  private detach(c: Conn): void {
    c.heartbeat.stop();
    this.timers.clearTimeout(c.helloTimer);
    if (!this.all.delete(c)) return;
    if (!c.ready) this.unwait(c);
    if (this.current.get(c.device) === c) {
      this.current.delete(c.device);
      this.grace.gone(c.device);
    }
  }

  /** A connection no longer waits for its hello (it said it, or it is gone). */
  private unwait(c: Conn): void {
    const n = (this.waiting.get(c.device) ?? 1) - 1;
    if (n > 0) this.waiting.set(c.device, n);
    else this.waiting.delete(c.device);
  }

  private lost(device: string): void {
    try {
      this.o.control.deviceLost(device);
    } catch (err) {
      this.log(`telling ${device} lost failed: ${String(err)}`);
    }
  }
}

/** A value from a frame, quoted for a message: at most 64 characters of it. */
function quoted(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return JSON.stringify(text.length > 64 ? `${text.slice(0, 64)}…` : text);
}

/** Refuses an upgrade with a plain HTTP reply and closes the socket. */
function reject(
  socket: Duplex,
  status: number,
  headers: Record<string, string>,
  body: string,
): void {
  const reason =
    { 401: "Unauthorized", 404: "Not Found", 429: "Too Many Requests" }[status] ??
    "Internal Server Error";
  const lines = [
    `HTTP/1.1 ${status} ${reason}`,
    ...Object.entries({
      ...headers,
      "Content-Length": String(Buffer.byteLength(body)),
      Connection: "close",
    }).map(([k, v]) => `${k}: ${v}`),
  ];
  // Closed for good once written, so a peer keeping its side open does not hold it (as ws
  // does when it refuses a handshake).
  socket.once("finish", () => socket.destroy());
  socket.end(`${lines.join("\r\n")}\r\n\r\n${body}`);
}
