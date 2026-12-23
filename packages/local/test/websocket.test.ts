import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { type AddressInfo, createServer as createNetServer, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { WebSocketServer } from "ws";
import {
  type Closed,
  dial,
  type Handlers,
  MAX_FRAGMENTS,
  MAX_REFUSAL_BYTES,
  WebSocketClient,
} from "../src/cloud/websocket.ts";
import { makeCertificate, pemOf } from "../src/hub/lan/certificate.ts";

// The device connection's WebSocket client (decision 0014): against a ws server for what goes
// right, and against hand-written bytes for what a server must not send.

const URL_ = "wss://batolin.example.com/v1/device";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** `p`, or a failure after `ms`: a test that would wait forever fails fast instead. */
function within<T>(p: Promise<T>, ms = 20_000): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`nothing within ${ms} ms`)), ms).unref(),
    ),
  ]);
}

/** Waits until `ok()`, failing after `ms`. */
async function until(ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`not so within ${ms} ms`);
    await new Promise((x) => setTimeout(x, 5));
  }
}

/** Handlers that record, and a promise for the close. */
function recorder() {
  const messages: string[] = [];
  let pings = 0;
  let closed!: (c: Closed) => void;
  const done = new Promise<Closed>((r) => {
    closed = r;
  });
  let closes = 0;
  const handlers: Handlers = {
    message: (t) => messages.push(t),
    ping: () => {
      pings++;
    },
    close: (c) => {
      closes++;
      closed(c);
    },
  };
  return { handlers, messages, done, pings: () => pings, closes: () => closes };
}

/** A ws server on loopback; `onConnection` gets each connection and its request. */
async function wsServer(
  t: TestContext,
  onConnection: (ws: import("ws").WebSocket, headers: Record<string, unknown>) => void,
) {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  wss.on("connection", (ws, req) => onConnection(ws, req.headers));
  await new Promise<void>((r) => wss.on("listening", () => r()));
  t.after(() => {
    for (const c of wss.clients) c.terminate();
    wss.close();
  });
  return (wss.address() as AddressInfo).port;
}

async function open(port: number, r: ReturnType<typeof recorder>, max?: number) {
  const got = await dial({
    url: URL_,
    headers: { authorization: "DPoP tok", dpop: "proof" },
    handlers: r.handlers,
    connect: { host: "127.0.0.1", port, tls: false },
    ...(max === undefined ? {} : { maxMessageBytes: max }),
  });
  assert.ok(got.ok, got.ok ? "" : JSON.stringify(got));
  return got.socket;
}

describe("against a ws server", () => {
  // Fails if the handshake does not carry the caller's headers to the server, the frames sent
  // are not masked (ws closes on an unmasked client frame), text does not go both ways, or the
  // address the connection goes from is not said, or is forgotten once closed.
  it("the handshake with the caller's headers; text both ways", async (t) => {
    let seen: Record<string, unknown> = {};
    const port = await wsServer(t, (ws, headers) => {
      seen = headers;
      ws.on("message", (data) => ws.send(`echo:${String(data)}`));
    });
    const r = recorder();
    const ws = await open(port, r);
    assert.equal(seen["authorization"], "DPoP tok");
    assert.equal(seen["dpop"], "proof");
    assert.equal(seen["host"], "batolin.example.com");
    const big = "é".repeat(70_000);
    assert.equal(ws.send("hi"), true);
    assert.equal(ws.send(big), true);
    await until(() => r.messages.length >= 2);
    assert.deepEqual(r.messages, ["echo:hi", `echo:${big}`]);
    assert.equal(ws.localAddress, "127.0.0.1");
    ws.close();
    assert.equal((await within(r.done)).code, 1000);
    assert.equal(ws.localAddress, "127.0.0.1");
  });

  // Fails if a ping is not answered with a pong carrying its payload, or not reported.
  it("a ping: answered with its payload, and reported", async (t) => {
    let pong: Promise<string> = Promise.resolve("");
    const port = await wsServer(t, (ws) => {
      pong = new Promise((r) => ws.on("pong", (d) => r(String(d))));
      ws.ping("are-you-there");
    });
    const r = recorder();
    await open(port, r);
    assert.equal(await within(pong), "are-you-there");
    assert.equal(r.pings(), 1);
  });

  // Fails if a message ws sends in fragments is not put together.
  it("a fragmented message is put together", async (t) => {
    const port = await wsServer(t, (ws) => {
      ws.send("one,", { fin: false });
      ws.send("two,", { fin: false });
      ws.send("three", { fin: true });
    });
    const r = recorder();
    await open(port, r);
    await until(() => r.messages.length >= 1);
    assert.deepEqual(r.messages, ["one,two,three"]);
  });

  // Fails if the server's close is not reported with its code and reason, once, or not answered
  // (ws reports the client's answer as the code it got).
  it("the server closes: its code and reason, answered", async (t) => {
    let answered: Promise<number> = Promise.resolve(0);
    const port = await wsServer(t, (ws) => {
      answered = new Promise((r) => ws.on("close", (code) => r(code)));
      ws.close(1008, "token_expired");
    });
    const r = recorder();
    const ws = await open(port, r);
    assert.deepEqual(await within(r.done), { code: 1008, reason: "token_expired", byServer: true });
    assert.equal(await within(answered), 1008);
    assert.equal(ws.closed, true);
    assert.equal(ws.send("late"), false);
    await new Promise((x) => setTimeout(x, 20));
    assert.equal(r.closes(), 1);
  });

  // Fails if our close does not reach the server with its code, or is not reported once.
  it("we close: the server gets our code", async (t) => {
    let got: Promise<[number, string]> = Promise.resolve([0, ""]);
    const port = await wsServer(t, (ws) => {
      got = new Promise((r) => ws.on("close", (code, reason) => r([code, String(reason)])));
    });
    const r = recorder();
    const ws = await open(port, r);
    ws.close(1000, "bye");
    assert.deepEqual(await within(got), [1000, "bye"]);
    assert.deepEqual(await within(r.done), { code: 1000, reason: "bye", byServer: false });
  });

  // Fails if a refused handshake does not hand back the status, headers and body.
  it("a refusal: status, headers and body handed back", async (t) => {
    const server = createHttpServer();
    server.on("upgrade", (_req, socket) => {
      const body = JSON.stringify({ batolin_error: "revoked", server_time: 1_800_000_000_000 });
      socket.end(
        `HTTP/1.1 401 Unauthorized\r\nwww-authenticate: DPoP error="invalid_token"\r\n` +
          `content-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\n` +
          `connection: close\r\n\r\n${body}`,
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => server.close());
    const got = await dial({
      url: URL_,
      headers: {},
      handlers: recorder().handlers,
      connect: { host: "127.0.0.1", port: (server.address() as AddressInfo).port, tls: false },
    });
    assert.equal(got.ok, false);
    assert.equal(!got.ok && got.kind, "refused");
    if (!got.ok && got.kind === "refused") {
      assert.equal(got.status, 401);
      assert.equal(got.truncated, false);
      assert.equal(got.headers["www-authenticate"], 'DPoP error="invalid_token"');
      assert.deepEqual(JSON.parse(got.body), {
        batolin_error: "revoked",
        server_time: 1_800_000_000_000,
      });
    }
  });

  // Fails if a wss:// URL whose host is an IPv6 address (a LAN hub on one, 5.11) is dialled with
  // its brackets: no host to connect to, the TLS connection never made.
  it("wss://[IPv6]: connected over TLS to that address", async (t) => {
    const cert = makeCertificate("v6");
    const server = createHttpsServer({ cert: pemOf(cert.der), key: cert.keyPem });
    const wss = new WebSocketServer({ server });
    wss.on("connection", (ws) => ws.on("message", (d) => ws.send(`echo:${String(d)}`)));
    const bound = await new Promise<boolean>((res) => {
      server.once("error", () => res(false));
      server.listen(0, "::1", () => res(true));
    });
    if (!bound) return t.skip("no ::1 here");
    t.after(() => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.close();
    });
    const port = (server.address() as AddressInfo).port;
    const r = recorder();
    const got = await dial({
      url: `wss://[::1]:${port}/v1/device`,
      headers: {},
      handlers: r.handlers,
      tls: {
        ca: [pemOf(cert.der)],
        checkServerIdentity: () => undefined,
        rejectUnauthorized: true,
        minVersion: "TLSv1.3",
      },
    });
    assert.ok(got.ok, got.ok ? "" : JSON.stringify(got));
    got.socket.send("hi");
    await until(() => r.messages.length >= 1);
    assert.deepEqual(r.messages, ["echo:hi"]);
    assert.equal(got.socket.localAddress, "::1", "over TLS too");
    got.socket.close();
  });

  // Fails if ws:// or plain text to anything but loopback is ever dialled.
  it("wss only; plain text only to loopback", async () => {
    const h = recorder().handlers;
    const ws = await dial({ url: "ws://batolin.example.com/v1/device", headers: {}, handlers: h });
    assert.deepEqual(ws, { ok: false, kind: "failed", reason: "only wss:// is used" });
    const plain = await dial({
      url: URL_,
      headers: {},
      handlers: h,
      connect: { host: "192.0.2.1", port: 1, tls: false },
    });
    assert.deepEqual(plain, {
      ok: false,
      kind: "failed",
      reason: "plain text is only for a loopback address",
    });
  });
});

/** A raw server: answers the upgrade as `answer` says, then writes `bytes`; records what came. */
async function raw(
  t: TestContext,
  bytes: Buffer,
  answer: (key: string) => string = (key) => accept(key),
  then: "keep" | "end" = "keep",
) {
  const received: Buffer[] = [];
  const sockets: Socket[] = [];
  let over!: () => void;
  /** The connection is over at the server: all the client sent is in `received`. */
  const ended = new Promise<void>((r) => {
    over = r;
  });
  const server = createNetServer((socket) => {
    sockets.push(socket);
    socket.on("close", over);
    let head = "";
    let upgraded = false;
    socket.on("data", (d) => {
      if (upgraded) {
        received.push(d);
        return;
      }
      head += d.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      upgraded = true;
      const key = /sec-websocket-key: *(\S+)/i.exec(head)?.[1] ?? "";
      socket.write(answer(key));
      socket.write(bytes);
      if (then === "end") socket.end();
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return { port: (server.address() as AddressInfo).port, received, ended };
}

function accept(key: string, extra = ""): string {
  const value = createHash("sha1")
    .update(key + GUID)
    .digest("base64");
  return (
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${value}\r\n${extra}\r\n`
  );
}

/** A server frame: `b0` as given, the length encoded, optionally masked. */
function sframe(b0: number, payload: Buffer | string, o: { mask?: boolean; length?: number } = {}) {
  const p = typeof payload === "string" ? Buffer.from(payload) : payload;
  const n = o.length ?? p.length;
  const len =
    n < 126
      ? Buffer.from([n | (o.mask ? 0x80 : 0)])
      : n < 65536
        ? Buffer.from([126 | (o.mask ? 0x80 : 0), n >> 8, n & 0xff])
        : (() => {
            const b = Buffer.alloc(9);
            b[0] = 127 | (o.mask ? 0x80 : 0);
            b.writeBigUInt64BE(BigInt(n), 1);
            return b;
          })();
  if (!o.mask) return Buffer.concat([Buffer.from([b0]), len, p]);
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.from(p.map((x, i) => x ^ (mask[i & 3] as number)));
  return Buffer.concat([Buffer.from([b0]), len, mask, masked]);
}

/** The close code in the first close frame the client sent (unmasked here), or null. */
function closeCodeSent(received: Buffer[]): number | null {
  const all = Buffer.concat(received);
  if (all.length < 8 || ((all[0] as number) & 0x0f) !== 0x8) return null;
  if (((all[1] as number) & 0x80) === 0) return -1; // not masked: wrong in itself
  const mask = all.subarray(2, 6);
  return (
    (((all[6] as number) ^ (mask[0] as number)) << 8) | ((all[7] as number) ^ (mask[1] as number))
  );
}

describe("hand-written server bytes", () => {
  async function run(t: TestContext, bytes: Buffer, max = 1024, then: "keep" | "end" = "keep") {
    const s = await raw(t, bytes, undefined, then);
    const r = recorder();
    const got = await dial({
      url: URL_,
      headers: {},
      handlers: r.handlers,
      maxMessageBytes: max,
      connect: { host: "127.0.0.1", port: s.port, tls: false },
    });
    assert.ok(got.ok, got.ok ? "" : JSON.stringify(got));
    const closed = await within(r.done);
    // What the client sent is known once the server's end of it is over, however long it takes.
    await within(s.ended);
    return { closed, messages: r.messages, sent: closeCodeSent(s.received) };
  }

  // Fails if an unmasked server frame (the normal case) is not taken.
  it("an unmasked server frame is taken", async (t) => {
    const r = await run(
      t,
      Buffer.concat([sframe(0x81, "hello"), sframe(0x88, Buffer.from([3, 232]))]),
    );
    assert.deepEqual(r.messages, ["hello"]);
    assert.deepEqual(r.closed, { code: 1000, reason: "", byServer: true });
  });

  // Fails if any of these is not refused with its close code, sent to the server (masked) and
  // reported, with no message delivered.
  const cases: [string, Buffer, number][] = [
    ["a reserved bit", sframe(0x81 | 0x40, "x"), 1002],
    ["a binary frame", sframe(0x82, "x"), 1003],
    ["a masked server frame", sframe(0x81, "x", { mask: true }), 1002],
    ["an unknown data opcode", sframe(0x83, "x"), 1002],
    ["an unknown control opcode", sframe(0x8b, ""), 1002],
    ["a continuation with nothing begun", sframe(0x80, "x"), 1002],
    [
      "a new text before the last ended",
      Buffer.concat([sframe(0x01, "a"), sframe(0x81, "b")]),
      1002,
    ],
    ["a fragmented ping", sframe(0x09, ""), 1002],
    ["a ping over 125 bytes", sframe(0x89, "p".repeat(126)), 1002],
    ["a close with a 1-byte body", sframe(0x88, Buffer.from([3])), 1002],
    ["a close with code 1005", sframe(0x88, Buffer.from([3, 237])), 1002],
    ["text that is not UTF-8", sframe(0x81, Buffer.from([0xc3, 0x28])), 1007],
    [
      "a header saying over the limit (nothing else sent)",
      sframe(0x81, "", { length: 5000 }),
      1009,
    ],
    [
      "a 64-bit length with its top bit set",
      Buffer.from([0x81, 127, 0x80, 0, 0, 0, 0, 0, 0, 0]),
      1002,
    ],
    ["a 64-bit length past 2^53", Buffer.from([0x81, 127, 0x00, 0x40, 0, 0, 0, 0, 0, 0]), 1009],
    ["a close reason that is not UTF-8", sframe(0x88, Buffer.from([3, 232, 0xc3, 0x28])), 1007],
    [
      "fragments over the limit together",
      Buffer.concat([sframe(0x01, "a".repeat(600)), sframe(0x80, "b".repeat(600))]),
      1009,
    ],
  ];
  for (const [what, bytes, code] of cases) {
    it(what, async (t) => {
      const r = await run(t, bytes);
      assert.equal(r.closed.code, code);
      assert.equal(r.closed.byServer, false);
      assert.equal(r.sent, code, "the close sent, masked");
      assert.deepEqual(r.messages, []);
    });
  }

  // Fails if a frame cut short by the end of the connection is delivered, or the end is not
  // reported as abnormal.
  it("a truncated frame, then the end: nothing delivered, 1006", async (t) => {
    const r = await run(t, sframe(0x81, "hello").subarray(0, 4), 1024, "end");
    assert.deepEqual(r.messages, []);
    assert.equal(r.closed.code, 1006);
  });

  // Fails if a handshake whose answer is wrong in any part RFC 6455 has the client check is
  // taken.
  it("a wrong handshake answer: failed", async (t) => {
    const answers: [string, (key: string) => string][] = [
      ["a wrong accept", () => accept("not-the-key")],
      ["an extension", (key) => accept(key, "Sec-WebSocket-Extensions: permessage-deflate\r\n")],
      ["a subprotocol", (key) => accept(key, "Sec-WebSocket-Protocol: chat\r\n")],
      ["not to websocket", (key) => accept(key).replace("Upgrade: websocket", "Upgrade: h2c")],
    ];
    for (const [what, answer] of answers) {
      const s = await raw(t, Buffer.alloc(0), answer);
      const got = await dial({
        url: URL_,
        headers: {},
        handlers: recorder().handlers,
        connect: { host: "127.0.0.1", port: s.port, tls: false },
      });
      assert.equal(!got.ok && got.kind, "failed", what);
    }
  });

  // Fails if a handshake that never answers is waited on forever.
  it("no answer to the handshake: failed in time", async (t) => {
    const server = createNetServer(() => {});
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => {
      server.close();
    });
    const got = await within(
      dial({
        url: URL_,
        headers: {},
        handlers: recorder().handlers,
        handshakeTimeoutMs: 100,
        connect: { host: "127.0.0.1", port: (server.address() as AddressInfo).port, tls: false },
      }),
    );
    assert.deepEqual(got, { ok: false, kind: "failed", reason: "the handshake took too long" });
  });

  // Fails if our close is waited on forever when the server never answers it.
  it("our close unanswered: the socket goes after the close timeout", async (t) => {
    const s = await raw(t, Buffer.alloc(0));
    const r = recorder();
    const got = await dial({
      url: URL_,
      headers: {},
      handlers: r.handlers,
      closeTimeoutMs: 50,
      connect: { host: "127.0.0.1", port: s.port, tls: false },
    });
    assert.ok(got.ok);
    got.socket.close(1000, "bye");
    assert.deepEqual(await within(r.done), { code: 1000, reason: "bye", byServer: false });
  });

  /** A server that reads nothing after the handshake, a client with 4 MB for it, then failed. */
  async function failedBehind(t: TestContext) {
    let peer: Socket | undefined;
    const received: Buffer[] = [];
    let over!: () => void;
    const ended = new Promise<void>((r) => {
      over = r;
    });
    const server = createNetServer((socket) => {
      peer = socket;
      socket.on("error", () => {});
      socket.on("close", over);
      socket.once("data", (d) => {
        socket.pause();
        const key = /sec-websocket-key: *(\S+)/i.exec(d.toString("latin1"))?.[1] ?? "";
        socket.on("data", (x) => received.push(x));
        socket.pause();
        socket.write(accept(key));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => {
      peer?.destroy();
      server.close();
    });
    const r = recorder();
    const got = await dial({
      url: URL_,
      headers: {},
      handlers: r.handlers,
      maxBufferedBytes: 64 << 20,
      connect: { host: "127.0.0.1", port: (server.address() as AddressInfo).port, tls: false },
    });
    assert.ok(got.ok);
    const text = "m".repeat(4 << 20);
    assert.equal(got.socket.send(text), true);
    assert.ok(got.socket.bufferedAmount > 0, "not all of it taken by the socket");
    peer?.write(sframe(0x81, "x", { mask: true }));
    assert.equal((await within(r.done)).code, 1002);
    return { got, peer: peer as Socket, received, ended, size: text.length };
  }

  // Fails if a connection failed while what was sent before is still going out is cut there: the
  // other side gets neither that nor the close frame that says why.
  it("failed with a message still going out: it and the close arrive", async (t) => {
    const f = await failedBehind(t);
    f.peer.resume();
    await within(f.ended);
    const all = Buffer.concat(f.received);
    // The message's frame (a 64-bit length: 14 bytes before it), then the close's.
    assert.ok(all.length > 14 + f.size, `${all.length} bytes`);
    assert.equal(closeCodeSent([all.subarray(14 + f.size)]), 1002);
  });

  // Fails if a failed connection waits for ever on a side that reads nothing.
  it("failed, the other side reading nothing: gone all the same", async (t) => {
    const f = await failedBehind(t);
    const { socket } = f.got.socket as unknown as { socket: Socket };
    assert.equal(socket.destroyed, false, "given time for what is going out");
    const gone = until(() => socket.destroyed).then(
      () => true,
      () => false,
    );
    assert.equal(await gone, true, "gone");
  });

  // Fails if a send past the write buffer's limit is queued instead of failing the connection.
  it("a send past the buffer limit fails the connection", async (t) => {
    const s = await raw(t, Buffer.alloc(0));
    const r = recorder();
    const got = await dial({
      url: URL_,
      headers: {},
      handlers: r.handlers,
      maxBufferedBytes: 10,
      connect: { host: "127.0.0.1", port: s.port, tls: false },
    });
    assert.ok(got.ok);
    assert.ok(got.socket instanceof WebSocketClient);
    assert.equal(got.socket.send("x".repeat(100)), false);
    assert.equal((await within(r.done)).code, 1006);
  });
});

/** A client on a stand-in socket: bytes are fed by hand, what it writes is kept. */
function onDuplex(
  o: { max?: number; handlers?: Partial<Handlers>; log?: (l: string) => void } = {},
) {
  const written: Buffer[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _enc, cb) {
      written.push(chunk);
      cb();
    },
  });
  const messages: string[] = [];
  let pings = 0;
  let closed: Closed | null = null;
  const client = new WebSocketClient(socket, {
    url: URL_,
    headers: {},
    handlers: {
      message: (t) => messages.push(t),
      ping: () => {
        pings++;
      },
      close: (c) => {
        closed = c;
      },
      ...o.handlers,
    },
    ...(o.max === undefined ? {} : { maxMessageBytes: o.max }),
    ...(o.log === undefined ? {} : { log: o.log }),
  });
  client.start(Buffer.alloc(0));
  return {
    client,
    feed: (b: Buffer) => socket.emit("data", b),
    written,
    result: () => ({ messages, pings, closed }),
  };
}

/** A 64-bit length frame (not the shortest form, which the client takes all the same). */
function long64(b0: number, payload: string): Buffer {
  const p = Buffer.from(payload);
  const head = Buffer.alloc(10);
  head[0] = b0;
  head[1] = 127;
  head.writeBigUInt64BE(BigInt(p.length), 2);
  return Buffer.concat([head, p]);
}

/**
 * A valid stream: a 16-bit length message, a 64-bit length one, "a€b" with € split over three
 * continuations and a ping and a pong between them, then a close with a UTF-8 reason.
 */
const STREAM = Buffer.concat([
  sframe(0x81, "x".repeat(300)),
  long64(0x81, "sixty-four"),
  sframe(0x01, Buffer.from([0x61, 0xe2])),
  sframe(0x89, "p"),
  sframe(0x00, Buffer.from([0x82])),
  sframe(0x8a, "q"),
  sframe(0x80, Buffer.from([0xac, 0x62])),
  sframe(0x88, Buffer.concat([Buffer.from([3, 232]), Buffer.from("bye ✓")])),
]);
const EXPECTED = {
  messages: ["x".repeat(300), "sixty-four", "a€b"],
  pings: 1,
  closed: { code: 1000, reason: "bye ✓", byServer: true },
};

describe("bytes in any pieces", () => {
  // Fails if the result depends on how the bytes are cut: a peek that looks only at the first
  // chunk, a 16-bit length read the wrong way round, a character split over fragments, control
  // frames between fragments.
  it("the same result cut at every place, byte by byte, and at random", () => {
    for (let at = 0; at <= STREAM.length; at++) {
      const c = onDuplex();
      c.feed(STREAM.subarray(0, at));
      c.feed(STREAM.subarray(at));
      assert.deepEqual(c.result(), EXPECTED, `cut at ${at}`);
    }
    const bytes = onDuplex();
    for (let i = 0; i < STREAM.length; i++) bytes.feed(STREAM.subarray(i, i + 1));
    assert.deepEqual(bytes.result(), EXPECTED, "byte by byte");
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let run = 0; run < 200; run++) {
      const c = onDuplex();
      let i = 0;
      while (i < STREAM.length) {
        const n = 1 + Math.floor(random() * 40);
        c.feed(STREAM.subarray(i, i + n));
        i += n;
      }
      assert.deepEqual(c.result(), EXPECTED, `random run ${run}`);
    }
  });

  // Fails if bytes coming one at a time cost more than linear time (a peek joining the whole
  // queue, a shift per chunk): 1 MiB a byte at a time.
  it("a large message a byte at a time, in linear time", () => {
    const payload = "z".repeat(1 << 20);
    const bytes = sframe(0x81, payload);
    const c = onDuplex({ max: 2 << 20 });
    const start = Date.now();
    for (let i = 0; i < bytes.length; i++) c.feed(bytes.subarray(i, i + 1));
    assert.equal(c.result().messages[0]?.length, payload.length);
    assert.ok(Date.now() - start < 5_000, `${Date.now() - start} ms`);
  });

  // Fails if a leading U+FEFF is dropped from a message.
  it("a leading byte order mark is kept", () => {
    const c = onDuplex();
    c.feed(sframe(0x81, "\uFEFFhi"));
    assert.deepEqual(c.result().messages, ["\uFEFFhi"]);
  });

  // Fails if empty continuations can go on without end (they add nothing to the size), or the
  // count of frames is not limited.
  it("a message in too many frames: 1009, empty ones counted", () => {
    const c = onDuplex();
    c.feed(sframe(0x01, "a"));
    for (let i = 0; i < MAX_FRAGMENTS + 5; i++) c.feed(sframe(0x00, ""));
    assert.equal(c.result().closed?.code, 1009);
    assert.deepEqual(c.result().messages, []);
  });

  // Fails if a frame header cut short by the end is taken, or the end not reported as 1006.
  it("a truncated frame header, then the end: 1006", async (t) => {
    const s = await raw(t, Buffer.from([0x81, 126, 0x01]), undefined, "end");
    const r = recorder();
    const got = await dial({
      url: URL_,
      headers: {},
      handlers: r.handlers,
      connect: { host: "127.0.0.1", port: s.port, tls: false },
    });
    assert.ok(got.ok);
    assert.equal((await within(r.done)).code, 1006);
    assert.deepEqual(r.messages, []);
  });
});

describe("what the client sends", () => {
  /** The mask key of each frame the client wrote. */
  function masks(written: Buffer[]): string[] {
    return written.map((f) => {
      const n = (f[1] as number) & 0x7f;
      const at = n < 126 ? 2 : n === 126 ? 4 : 10;
      return f.subarray(at, at + 4).toString("hex");
    });
  }

  // Fails if a mask key is used again: each frame gets a fresh one.
  it("a fresh mask for every frame", () => {
    const c = onDuplex();
    for (let i = 0; i < 8; i++) c.client.send("same text");
    const keys = masks(c.written);
    assert.equal(keys.length, 8);
    assert.equal(new Set(keys).size, 8);
  });

  // Fails if close() takes a code a client may not send, or a reason cut inside a character.
  it("close(): only 1000 and 3000-4999; the reason cut at a character's end", async (t) => {
    const c = onDuplex();
    for (const code of [1001, 1005, 1006, 1011, 2999, 5000]) {
      assert.throws(() => c.client.close(code), RangeError, String(code));
    }
    let got: Promise<[number, string]> = Promise.resolve([0, ""]);
    const port = await wsServer(t, (ws) => {
      got = new Promise((r) => ws.on("close", (code, reason) => r([code, String(reason)])));
    });
    const r = recorder();
    const ws = await open(port, r);
    ws.close(4000, "é".repeat(100));
    const [code, reason] = await within(got);
    assert.equal(code, 4000, "ws took the close: its reason is valid UTF-8");
    assert.equal(reason, "é".repeat(61));
  });

  // Fails if a handler that throws escapes (an uncaught exception in the local process), or the
  // connection is not closed with 1011 and the throw logged.
  it("a handler that throws: logged, closed with 1011", () => {
    const logs: string[] = [];
    const c = onDuplex({
      handlers: {
        message: () => {
          throw new Error("boom");
        },
      },
      log: (l) => logs.push(l),
    });
    c.feed(sframe(0x81, "hi"));
    assert.equal(c.result().closed?.code, 1011);
    assert.equal(logs.length, 1);
    assert.match(logs[0] as string, /boom/);
    const last = c.written.at(-1) as Buffer;
    assert.equal((last[0] as number) & 0x0f, 0x8, "a close frame sent");
    const closer = onDuplex({
      handlers: {
        close: () => {
          throw new Error("late");
        },
      },
      log: (l) => logs.push(l),
    });
    closer.feed(sframe(0x88, Buffer.from([3, 232])));
    assert.match(logs.at(-1) as string, /late/);
  });

  // Fails if a refusal's body past the limit is handed back empty instead of its prefix, or
  // without saying it was cut.
  it("a refusal's body past the limit: the prefix, truncated", async (t) => {
    const server = createHttpServer();
    server.on("upgrade", (_req, socket) => {
      const body = "y".repeat(MAX_REFUSAL_BYTES + 1000);
      socket.end(
        `HTTP/1.1 401 Unauthorized\r\ncontent-length: ${body.length}\r\n` +
          `connection: close\r\n\r\n${body}`,
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => server.close());
    const got = await dial({
      url: URL_,
      headers: {},
      handlers: recorder().handlers,
      connect: { host: "127.0.0.1", port: (server.address() as AddressInfo).port, tls: false },
    });
    assert.ok(!got.ok && got.kind === "refused");
    assert.equal(got.truncated, true);
    assert.equal(got.body, "y".repeat(MAX_REFUSAL_BYTES));
  });
});
