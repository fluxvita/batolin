// The WebSocket connection's server role (../src/websocket.ts), which batolin ui uses: frames from
// the client must be masked and are unmasked; frames to it are not masked. The client role is
// websocket.test.ts's.

import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import {
  completeUpgrade,
  type PeerClosed,
  upgradeProblem,
  WebSocketConnection,
} from "../src/websocket.ts";

/** A server end on a stand-in socket: bytes are fed by hand, what it writes is kept. */
function serverEnd() {
  const written: Buffer[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _enc, cb) {
      written.push(chunk);
      cb();
    },
  });
  const messages: string[] = [];
  let closed: PeerClosed | null = null;
  const conn = new WebSocketConnection(socket, {
    role: "server",
    handlers: {
      message: (t) => messages.push(t),
      ping: () => {},
      close: (c) => {
        closed = c;
      },
    },
    maxMessageBytes: 64,
  });
  conn.start(Buffer.alloc(0));
  return {
    conn,
    feed: (b: Buffer) => socket.emit("data", b),
    written,
    messages,
    closed: () => closed as PeerClosed | null,
  };
}

/** A client's frame: FIN, `opcode`, masked with a fixed key unless `mask` is false. */
function cframe(opcode: number, text: string, mask = true): Buffer {
  const p = Buffer.from(text);
  if (!mask) return Buffer.concat([Buffer.from([0x80 | opcode, p.length]), p]);
  const key = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const body = Buffer.from(p.map((x, i) => x ^ (key[i & 3] as number)));
  return Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | p.length]), key, body]);
}

/** The close code in a close frame the server wrote (unmasked), or null. */
function closeCode(written: Buffer[]): number | null {
  for (const b of written) if (b[0] === 0x88) return b.readUInt16BE(2);
  return null;
}

describe("WebSocketConnection, server role", () => {
  // Fails if the server takes a masked frame without unmasking it (the text comes out scrambled)
  // or does not take a masked frame at all (the client role's rule).
  it("a masked text frame is unmasked", () => {
    const s = serverEnd();
    s.feed(cframe(0x1, '{"auth":"x"}'));
    assert.deepEqual(s.messages, ['{"auth":"x"}']);
    assert.equal(s.closed(), null);
  });

  // Fails if a frame the client did not mask is taken (RFC 6455 5.1: the server must fail it).
  it("an unmasked frame from the client: 1002, nothing taken", () => {
    const s = serverEnd();
    s.feed(cframe(0x1, "hello", false));
    assert.deepEqual(s.messages, []);
    assert.equal(closeCode(s.written), 1002);
    assert.equal(s.closed()?.byPeer, false);
  });

  // Fails if the server masks what it sends (a browser fails the connection on that), or the
  // payload is not the text as given.
  it("what the server sends is not masked", () => {
    const s = serverEnd();
    assert.equal(s.conn.send("hi"), true);
    const f = s.written[0] as Buffer;
    assert.equal(f[0], 0x81);
    assert.equal(f[1], 2, "no mask bit, length 2");
    assert.equal(f.subarray(2).toString(), "hi");
  });

  // Fails if a server may not close with a policy code (1008, a first frame that is not the
  // credential) or may close with a code no endpoint may send.
  it("closes with 1008; refuses 1005", () => {
    const s = serverEnd();
    assert.throws(() => s.conn.close(1005), RangeError);
    s.conn.close(1008, "not authenticated");
    assert.equal(closeCode(s.written), 1008);
  });

  // Fails if a masked message over the size limit is buffered before being refused.
  it("a message over the limit: 1009", () => {
    const s = serverEnd();
    s.feed(cframe(0x1, "x".repeat(100)));
    assert.deepEqual(s.messages, []);
    assert.equal(closeCode(s.written), 1009);
  });

  // Fails if a ping is not answered with an unmasked pong of the same payload.
  it("a masked ping: an unmasked pong", () => {
    const s = serverEnd();
    s.feed(cframe(0x9, "p1"));
    const pong = s.written[0] as Buffer;
    assert.deepEqual(
      [...pong],
      [0x8a, 2, ..."p1"].map((x) => (typeof x === "string" ? x.charCodeAt(0) : x)),
    );
  });
});

describe("WebSocketConnection, what a server needs", () => {
  /** A server end with a binary handler, recording what came. */
  function withBinary() {
    const written: Buffer[] = [];
    const socket = new Duplex({
      read() {},
      write(chunk: Buffer, _enc, cb) {
        written.push(chunk);
        cb();
      },
    });
    const binaries: Buffer[] = [];
    let pongs = 0;
    let closed: PeerClosed | null = null;
    const conn = new WebSocketConnection(socket, {
      role: "server",
      maxMessageBytes: 64,
      binary: (d) => binaries.push(d),
      handlers: {
        message: () => {},
        ping: () => {},
        pong: () => {
          pongs++;
        },
        close: (c) => {
          closed = c;
        },
      },
    });
    conn.start(Buffer.alloc(0));
    return {
      conn,
      socket,
      feed: (b: Buffer) => socket.emit("data", b),
      written,
      binaries,
      pongs: () => pongs,
      closed: () => closed as PeerClosed | null,
    };
  }

  // Fails if, with a binary handler, a binary message is refused (1003) instead of handed over
  // (the cloud answers it as 5.10 says), or handed over garbled; or one over the limit is.
  it("binary messages handed over when asked", () => {
    const s = withBinary();
    s.feed(cframe(0x2, "{}"));
    assert.deepEqual(s.binaries.map(String), ["{}"]);
    assert.equal(closeCode(s.written), null);
    s.feed(cframe(0x2, "x".repeat(100)));
    assert.equal(s.binaries.length, 1);
    assert.equal(closeCode(s.written), 1009);
  });

  // Fails if ping() does not send an unmasked ping, or a pong does not reach the handler.
  it("ping and pong", () => {
    const s = withBinary();
    s.conn.ping();
    assert.deepEqual([...(s.written[0] as Buffer)], [0x89, 0]);
    s.feed(cframe(0xa, ""));
    assert.equal(s.pongs(), 1);
  });

  // Fails if send's callback does not run once written, or terminate does not end the
  // connection at once (no close frame) and report it.
  it("send's callback; terminate", async () => {
    const s = withBinary();
    let flushed = 0;
    s.conn.send("hi", () => {
      flushed++;
    });
    await new Promise((r) => setImmediate(r));
    assert.equal(flushed, 1);
    assert.equal(typeof s.conn.bufferedAmount, "number");
    s.conn.terminate();
    await new Promise((r) => setImmediate(r));
    assert.equal(s.socket.destroyed, true);
    assert.equal(closeCode(s.written), null, "no close frame");
    assert.equal(s.closed()?.code, 1006);
  });
});

describe("upgradeProblem", () => {
  const req = (headers: Record<string, string>, method = "GET") =>
    ({ method, headers }) as unknown as IncomingMessage;
  const good = {
    upgrade: "websocket",
    connection: "keep-alive, Upgrade",
    "sec-websocket-version": "13",
    "sec-websocket-key": Buffer.alloc(16, 1).toString("base64"),
  };

  // Fails if a valid handshake is refused, or one missing any of RFC 6455 4.2.1's parts is taken.
  it("RFC 6455's handshake, and nothing less", () => {
    assert.equal(upgradeProblem(req(good)), null);
    assert.notEqual(upgradeProblem(req(good, "POST")), null);
    for (const [k, v] of [
      ["upgrade", "h2c"],
      ["connection", "keep-alive"],
      ["sec-websocket-version", "8"],
      ["sec-websocket-key", "short"],
      ["sec-websocket-key", Buffer.alloc(17).toString("base64")],
    ] as const) {
      assert.notEqual(upgradeProblem(req({ ...good, [k]: v })), null, `${k}: ${v}`);
    }
  });
});

describe("a peer that does not read", () => {
  // Fails if pings from a peer that reads nothing make the server write pongs without bound
  // (the pongs pile up in the write buffer): past maxBufferedBytes the connection is failed.
  it("pings while not reading: failed at the bound", () => {
    const socket = new Duplex({
      read() {},
      // Never completes: everything written stays buffered, as with a peer not reading.
      write() {},
      highWaterMark: 1,
    });
    let closed: PeerClosed | null = null;
    const conn = new WebSocketConnection(socket, {
      role: "server",
      maxBufferedBytes: 2000,
      handlers: {
        message: () => {},
        ping: () => {},
        close: (c) => {
          closed = c;
        },
      },
    });
    conn.start(Buffer.alloc(0));
    const ping = cframe(0x9, "p".repeat(100));
    for (let i = 0; i < 100 && closed === null && !socket.destroyed; i++) socket.emit("data", ping);
    assert.ok(socket.writableLength <= 2000 + 102, `buffered ${socket.writableLength}`);
    assert.equal((closed as PeerClosed | null)?.code ?? (socket.destroyed ? 1006 : null), 1006);
  });

  // Fails if a socket whose peer already ended its side (while the server checked the request)
  // is answered 101 and kept: it would hold its place until a timeout.
  it("a peer that already ended: not upgraded", () => {
    const written: Buffer[] = [];
    const socket = new Duplex({
      read() {},
      write(chunk: Buffer, _enc, cb) {
        written.push(chunk);
        cb();
      },
    });
    socket.push(null);
    socket.resume();
    return new Promise<void>((resolve) => {
      socket.once("end", () => {
        const req = {
          method: "GET",
          headers: { "sec-websocket-key": Buffer.alloc(16, 1).toString("base64") },
        } as unknown as IncomingMessage;
        const conn = completeUpgrade(req, socket, {
          handlers: { message() {}, ping() {}, close() {} },
        });
        assert.equal(conn, null);
        assert.equal(written.length, 0, "no 101");
        assert.equal(socket.destroyed, true);
        resolve();
      });
    });
  });
});

// Fails if a peer that answers the close and never ends its side of the connection is waited for
// without an end (#1249): the socket stays, and whatever stops with it.
it("closed by both, the peer's side never ended: the socket goes after the close timeout", async () => {
  const socket = new Duplex({ allowHalfOpen: true, read() {}, write: (_c, _e, done) => done() });
  const c = new WebSocketConnection(socket, {
    role: "client",
    handlers: { message: () => {}, ping: () => {}, close: () => {} },
    closeTimeoutMs: 50,
  });
  c.start(Buffer.from([0x88, 0x02, 0x03, 0xe8]));
  assert.equal(socket.destroyed, false, "its time to end first");
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(socket.destroyed, true);
});
