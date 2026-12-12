// The WebSocket connection's server role (../src/websocket.ts), which batolin ui uses: frames from
// the client must be masked and are unmasked; frames to it are not masked. The client role is
// websocket.test.ts's.

import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { type PeerClosed, WebSocketConnection } from "../src/websocket.ts";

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
