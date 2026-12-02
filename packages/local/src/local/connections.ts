import { createServer, type Server, type Socket } from "node:net";
import type { LocalLog } from "../log.ts";
import { encodeFrame, FrameDecoder, MAX_FRAME_BYTES } from "../protocol/frame.ts";
import { ProtocolError, type Reply, type Request } from "../protocol/placeholder.ts";

// Socket handling: accepting connections, framing, and turning thrown ProtocolErrors into
// error frames.

export interface Conn {
  id: number;
  socket: Socket;
  greeted: boolean;
  closed: boolean;
}

export interface ConnectionHandlers {
  /** Handles one request; `undefined` means the reply is deferred. */
  dispatch(conn: Conn, req: Request): Reply;
  closed(conn: Conn): void;
}

// TODO: no cap on the number of connections, and writes ignore backpressure (a client that
// stops reading makes the process buffer without bound). Both need limits before release.
export class Connections {
  private readonly log: LocalLog;
  private readonly handlers: ConnectionHandlers;
  private readonly conns = new Set<Conn>();
  private server: Server | null = null;
  private nextConnId = 1;

  constructor(log: LocalLog, handlers: ConnectionHandlers) {
    this.log = log;
    this.handlers = handlers;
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

  send(conn: Conn, frame: Record<string, unknown>): void {
    if (conn.closed || conn.socket.destroyed) return;
    conn.socket.write(encodeFrame(frame));
  }

  private accept(socket: Socket): void {
    const conn: Conn = { id: this.nextConnId++, socket, greeted: false, closed: false };
    this.conns.add(conn);
    const decoder = new FrameDecoder(
      MAX_FRAME_BYTES,
      (frame) => this.onFrame(conn, frame),
      () => {
        this.send(conn, {
          rid: null,
          ok: false,
          code: "frame_too_large",
          message: `frame exceeds ${MAX_FRAME_BYTES} bytes`,
        });
        socket.end();
      },
    );
    socket.on("data", (data) => decoder.push(data));
    socket.on("error", () => {});
    socket.on("close", () => {
      decoder.stop();
      conn.closed = true;
      this.conns.delete(conn);
      this.handlers.closed(conn);
    });
  }

  private onFrame(conn: Conn, frame: string): void {
    if (conn.closed) return;
    let req: Request;
    try {
      const parsed: unknown = JSON.parse(frame);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("not an object");
      }
      req = parsed as Request;
    } catch {
      this.send(conn, {
        rid: null,
        ok: false,
        code: "bad_request",
        message: "frame is not a JSON object",
      });
      return;
    }
    const rid = req.rid ?? null;
    try {
      const reply = this.handlers.dispatch(conn, req);
      if (reply !== undefined) this.send(conn, { rid, ok: true, ...reply });
    } catch (err) {
      if (err instanceof ProtocolError) {
        this.send(conn, { rid, ok: false, code: err.code, message: err.message });
        if (err.code === "unsupported_version") conn.socket.end();
      } else {
        this.log.write(`internal error on ${String(req.type)}: ${(err as Error).stack ?? err}`);
        this.send(conn, { rid, ok: false, code: "bad_request", message: "internal error" });
      }
    }
  }
}
