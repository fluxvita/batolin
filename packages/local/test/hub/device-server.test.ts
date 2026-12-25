import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { type AddressInfo, type Socket, connect as tcp } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { WebSocket } from "ws";
import type { Authenticate } from "../../src/hub/device/handshake.ts";
import { GRACE_MS, PING_INTERVAL_MS } from "../../src/hub/device/liveness.ts";
import { DeviceServer, type DeviceServerOptions } from "../../src/hub/device/server.ts";
import { fakeTimers } from "./fake-timers.ts";

// The device connection layer over a real socket (5.10 "连接", 5.5): the handshake checked
// before the upgrade, the first frame hello, frames refused, one connection per device, the
// heartbeat and the grace period before a device is lost. Clients are ws; the clock driving
// the heartbeat and the grace period is fake.

const NOW = Date.parse("2026-12-05T10:00:00.000Z");

/** Authentication as a test stands it in: `DPoP <device>` is that device of alice's. */
const authenticate: Authenticate = async (req) => {
  const auth = req.headersDistinct["authorization"]?.[0] ?? "";
  const device = auth.startsWith("DPoP ") ? auth.slice(5) : "";
  if (device === "" || device === "revoked") {
    return {
      ok: false,
      status: 401,
      wwwAuthenticate: 'DPoP error="invalid_token"',
      body: { batolin_error: "revoked", server_time: NOW },
    };
  }
  // Devices named b… are bob's; all others alice's.
  return {
    ok: true,
    device,
    user: device.startsWith("b") ? "bob" : "alice",
    expiresAt: NOW + 3600_000,
  };
};

async function rig(t: TestContext, o: Partial<DeviceServerOptions> = {}) {
  const clock = fakeTimers();
  const lost: string[] = [];
  let linesFail = false;
  const devices = new DeviceServer({
    authenticate,
    control: {
      linesOf: (d) => {
        if (linesFail) throw new Error("no lines");
        return d === "a1" ? ["team"] : [];
      },
      deviceLost: (d) => lost.push(d),
      // The stable identifier is another string than the connection's internal id.
      stableUser: (u) => `corp:${u}`,
    },
    notices: {
      numbering: () => null,
      noticesFor: () => [
        { event: "device.added", at: "x", device_name: "desktop", method: "device_code" },
      ],
      acknowledge: () => {},
      pollNotices: (since) => ({ next: since, notices: [] }),
      latest: () => 0,
    },
    now: () => NOW,
    timers: clock.timers,
    log: () => {},
    ...o,
  });
  const http = createServer((_req, res) => res.end());
  devices.attach(http);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const port = (http.address() as AddressInfo).port;
  t.after(async () => {
    devices.close();
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
  });
  return {
    devices,
    clock,
    lost,
    /** From now on, the lines of a device cannot be read. */
    failLines: () => {
      linesFail = true;
    },
    http,
    port,
    url: (path = "/v1/device") => `ws://127.0.0.1:${port}${path}`,
  };
}

type Rig = Awaited<ReturnType<typeof rig>>;

/** A client: what it was sent, and how it was closed. */
async function client(r: Rig, device: string, path?: string) {
  const ws = new WebSocket(r.url(path), { headers: { authorization: `DPoP ${device}` } });
  const got: Record<string, unknown>[] = [];
  const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
  ws.on("message", (data) => got.push(JSON.parse(String(data)) as Record<string, unknown>));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return {
    ws,
    got,
    closed,
    send: (v: unknown) => ws.send(typeof v === "string" ? v : JSON.stringify(v)),
    /** Waits until `n` frames have come. */
    async frames(n: number) {
      for (let i = 0; i < 200 && got.length < n; i++) await tick(5);
      return got;
    },
  };
}

/** An error reply's code. */
const codeOf = (f: Record<string, unknown> | undefined) =>
  (f?.["error"] as { code?: string } | undefined)?.code;

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hello = (queue: unknown = null) => ({
  op: "hello",
  v: 1,
  device: { version: "0.1.0" },
  queue,
});

describe("the handshake (5.10)", () => {
  // Fails if a refused handshake is upgraded, or its refusal is not sent as authentication
  // worded it (401, WWW-Authenticate, the body); or a path other than /v1/device is taken.
  it("refused: 401 as worded, not upgraded; another path: 404", async (t) => {
    const r = await rig(t);
    const refused = await new Promise<{ res: IncomingMessage; body: string }>((resolve) => {
      const ws = new WebSocket(r.url(), { headers: { authorization: "DPoP revoked" } });
      ws.on("error", () => {});
      ws.on("unexpected-response", (_req, res) => {
        let body = "";
        res.on("data", (d) => {
          body += String(d);
        });
        res.on("end", () => resolve({ res, body }));
      });
    });
    assert.equal(refused.res.statusCode, 401);
    assert.equal(refused.res.headers["www-authenticate"], 'DPoP error="invalid_token"');
    assert.equal(refused.res.headers["date"], new Date(NOW).toUTCString());
    assert.deepEqual(JSON.parse(refused.body), { batolin_error: "revoked", server_time: NOW });
    const other = await new Promise<number>((resolve) => {
      const ws = new WebSocket(r.url("/v1/other"), { headers: { authorization: "DPoP a1" } });
      ws.on("error", () => {});
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    });
    assert.equal(other, 404);
  });
});

describe("hello (5.10)", () => {
  // Fails if hello's reply lacks the device, the user (its stable identifier, 5.10, never the
  // internal id), the cloud's time (Unix ms), the limits (with inflight_sends), the lines or the
  // notices; or a second hello is taken.
  it("the reply; a second hello: bad_request", async (t) => {
    const r = await rig(t);
    const a1 = await client(r, "a1");
    a1.send(hello({ id: "q.1", seq: 3 }));
    const [reply] = await a1.frames(1);
    assert.deepEqual(reply, {
      id: null,
      ok: true,
      v: 1,
      device_id: "a1",
      user: "corp:alice",
      server_time: NOW,
      limits: { frame: 4194304, body: 262144, batch: 1048576, inflight_sends: 64 },
      envelope_versions: [1, 2, 3],
      lines: ["team"],
      notices: [{ event: "device.added", at: "x", device_name: "desktop", method: "device_code" }],
    });
    assert.equal(r.devices.connectionOf("a1")?.ready, true);
    a1.send({ ...hello(), id: "h2" });
    const [, again] = await a1.frames(2);
    assert.equal(codeOf(again), "bad_request");
    assert.equal(again?.["id"], "h2");
    a1.send({ id: "r1", op: "x".repeat(100) });
    const [, , unknown] = await a1.frames(3);
    assert.equal(codeOf(unknown), "unknown_op");
    assert.equal(
      (unknown?.["error"] as { message?: string } | undefined)?.message,
      `unknown request "${"x".repeat(64)}…"`,
      "the op quoted, at most 64 characters of it",
    );
    // A LAN hub's own operations (5.11) are not a public deployment's: unknown here.
    const lanOnly = [
      "proposal.list",
      "proposal.show",
      "proposal.challenge",
      "proposal.confirm",
      "proposal.reject",
    ];
    for (const [i, op] of lanOnly.entries()) a1.send({ id: `l${i}`, op, proposal_id: "x" });
    const lan = (await a1.frames(3 + lanOnly.length)).slice(3);
    assert.deepEqual(
      lan.map((f) => codeOf(f)),
      lanOnly.map(() => "unknown_op"),
    );
    assert.equal(r.devices.connectionOf("a1")?.ready, true, "still connected");
  });

  // Fails if a frame other than hello first, or a hello of an unknown version or shape, does
  // not end the connection with its error (and close 1008).
  it("not hello first, an unknown version, a bad shape: refused and closed", async (t) => {
    const r = await rig(t);
    const cases: [unknown, string][] = [
      [{ id: "1", op: "sync.pull" }, "bad_request"],
      ["[]", "bad_request"],
      [{ ...hello(), v: 9 }, "unsupported_version"],
      [{ ...hello(), device: "x" }, "bad_request"],
      [hello({ id: "q", seq: -1 }), "bad_request"],
      [hello({ id: "q", seq: 1e300 }), "bad_request"],
      [hello({ id: "", seq: 1 }), "bad_request"],
      [{ ...hello(), v: 1.5 }, "bad_request"],
      [{ ...hello(), device: { version: "" } }, "bad_request"],
      // 5.10 rules_versions: a non-empty list of positive integers when given.
      [{ ...hello(), device: { version: "1", rules_versions: [] } }, "bad_request"],
      [{ ...hello(), device: { version: "1", rules_versions: [0] } }, "bad_request"],
      [{ ...hello(), device: { version: "1", rules_versions: "2" } }, "bad_request"],
      [{ ...hello(), device: { version: "1", envelope_versions: [] } }, "bad_request"],
    ];
    for (const [frame, code] of cases) {
      const c = await client(r, "a1");
      c.send(frame);
      const close = await c.closed;
      const [reply] = c.got;
      assert.equal(codeOf(reply), code, JSON.stringify(frame));
      assert.equal(reply?.["id"], null);
      assert.equal(close, 1008);
      if (code === "unsupported_version") {
        assert.deepEqual(
          (reply?.["error"] as { supported?: number[] } | undefined)?.supported,
          [1],
        );
      }
    }
    assert.equal(r.devices.connectionOf("a1"), null);
  });
});

describe("frames (5.10)", () => {
  // Fails if a binary message or one over the frame limit does not end the connection with
  // frame_too_large and 1008, or a frame that is not a JSON object ends it (it is answered).
  it("binary or too big: frame_too_large and closed; not an object: answered", async (t) => {
    const r = await rig(t, { frameLimit: 200 });
    const a1 = await client(r, "a1");
    a1.send(hello());
    await a1.frames(1);
    a1.send("{nope");
    const [, bad] = await a1.frames(2);
    assert.deepEqual(bad, {
      id: null,
      ok: false,
      error: { code: "bad_request", message: "a frame must be a JSON object" },
    });
    // One byte over the limit: refused as 5.10 says. (Far over it, ws closes with 1009
    // before reading it.)
    const base = JSON.stringify({ id: "x", op: "y", pad: "" }).length;
    a1.send(JSON.stringify({ id: "x", op: "y", pad: "p".repeat(201 - base) }));
    assert.equal(await a1.closed, 1008);
    assert.equal(codeOf(a1.got[2]), "frame_too_large");
    const a2 = await client(r, "a2");
    a2.send(hello());
    await a2.frames(1);
    a2.ws.send(Buffer.from("{}"), { binary: true });
    assert.equal(await a2.closed, 1008);
    assert.equal(codeOf(a2.got[1]), "frame_too_large");
  });
});

describe("one connection per device (5.10)", () => {
  // Fails if a newer connection's hello does not end the older with replaced (and 1008), or
  // the older ending then takes the newer's place.
  it("the newer replaces the older", async (t) => {
    const r = await rig(t);
    const older = await client(r, "a1");
    older.send(hello());
    await older.frames(1);
    const newer = await client(r, "a1");
    assert.equal(older.got.length, 1, "not before the newer's hello");
    newer.send(hello());
    await newer.frames(1);
    assert.equal(await older.closed, 1008);
    assert.equal(codeOf(older.got[1]), "replaced");
    await tick(20);
    assert.equal(r.devices.connectionOf("a1")?.ready, true, "the newer stays");
    r.clock.advance(GRACE_MS);
    assert.deepEqual(r.lost, [], "the device never went");
  });
});

describe("liveness (5.10, 5.5)", () => {
  // Fails if a connection answering pings is dropped, one not answering two in a row is kept,
  // the device is told lost before the grace period runs out, or a reconnect within it does
  // not prevent the loss.
  it("pings answered: kept; two unanswered: gone; lost after the grace period", async (t) => {
    const r = await rig(t);
    const a1 = await client(r, "a1");
    a1.send(hello());
    await a1.frames(1);
    for (let i = 0; i < 4; i++) {
      r.clock.advance(PING_INTERVAL_MS);
      await tick(20);
    }
    assert.equal(r.devices.connectionOf("a1")?.ready, true, "pongs came: kept");
    // It stops answering.
    a1.ws.pong = () => {};
    for (let i = 0; i < 3; i++) {
      r.clock.advance(PING_INTERVAL_MS);
      await tick(20);
    }
    assert.equal(r.devices.connectionOf("a1"), null, "two unanswered: gone");
    r.clock.advance(GRACE_MS - 1);
    assert.deepEqual(r.lost, []);
    r.clock.advance(1);
    assert.deepEqual(r.lost, ["a1"]);
    // Gone again, and back within the period: not lost.
    const again = await client(r, "a1");
    again.send(hello());
    await again.frames(1);
    again.ws.close();
    await again.closed;
    await tick(20);
    r.clock.advance(GRACE_MS / 2);
    const back = await client(r, "a1");
    back.send(hello());
    await back.frames(1);
    r.clock.advance(GRACE_MS);
    assert.deepEqual(r.lost, ["a1"], "back within the grace period");
  });

  // Fails if a connection that never said hello starts a grace period (it never counted).
  it("never said hello: no grace period", async (t) => {
    const r = await rig(t);
    const c = await client(r, "a3");
    c.ws.close();
    await c.closed;
    await tick(20);
    r.clock.advance(GRACE_MS);
    assert.deepEqual(r.lost, []);
  });
});

/** A raw TCP client sending an upgrade request for `path`, its side kept open after an end. */
function rawUpgrade(r: Rig, path: string, device = "a1"): Promise<Socket> {
  return new Promise((resolve) => {
    const sock = tcp({ host: "127.0.0.1", port: r.port, allowHalfOpen: true }, () => {
      sock.write(
        `GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          `Authorization: DPoP ${device}\r\n\r\n`,
      );
      resolve(sock);
    });
    sock.on("error", () => {});
    // Read what comes, so that its end is seen.
    sock.resume();
  });
}

const connections = (r: Rig) =>
  new Promise<number>((resolve) => r.http.getConnections((_e, n) => resolve(n)));

/** The cloud holds no connection (within a second). */
async function waitNoConnections(r: Rig): Promise<void> {
  for (let i = 0; i < 100 && (await connections(r)) > 0; i++) await tick(10);
  assert.equal(await connections(r), 0);
}

describe("before the upgrade: a peer cannot take the cloud down or hold it (5.10)", () => {
  // Fails if a socket reset while its handshake is checked, while it is refused, or on another
  // path takes the process down (an unhandled error event fails the test run), a refused
  // socket the peer keeps open is held, or a handshake checked for too long is kept.
  it("reset at any point: nothing; too slow: dropped", async (t) => {
    let release: () => void = () => {};
    const slow: Authenticate = (req) =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            ok: false,
            status: 401,
            wwwAuthenticate: "x",
            body: { batolin_error: "revoked", server_time: NOW },
          });
        void req;
      });
    const r = await rig(t, { authenticate: slow, handshakeTimeoutMs: 200 });
    // Reset while authentication is under way.
    const waiting = await rawUpgrade(r, "/v1/device");
    await tick(20);
    waiting.resetAndDestroy();
    await tick(20);
    release();
    // Reset on another path, as its 404 is written.
    for (let i = 0; i < 5; i++) (await rawUpgrade(r, "/v1/other")).resetAndDestroy();
    await tick(50);
    // Authentication that never answers: dropped after the handshake timeout.
    const stuck = await rawUpgrade(r, "/v1/device");
    await new Promise<void>((resolve) => stuck.on("end", () => resolve()));
    await waitNoConnections(r);
  });

  // Fails if a refused socket whose peer keeps its side open is left half open (held by the
  // cloud). The handshake timeout is long here, so that only the refusal can close it.
  it("refused, the peer keeping its side open: the cloud's end is gone", async (t) => {
    const r = await rig(t, { handshakeTimeoutMs: 60_000 });
    // (The client keeps its side open, so its own socket never closes: what counts is that
    // the cloud's end of it is gone.)
    const held = await rawUpgrade(r, "/v1/other");
    await new Promise<void>((resolve) => held.on("end", () => resolve()));
    await waitNoConnections(r);
    // Writing to it now finds no one: the cloud's end is destroyed, not left half open.
    const reset = new Promise<boolean>((resolve) => {
      held.on("error", () => resolve(true));
      held.on("close", () => resolve(true));
      setTimeout(() => resolve(false), 1000);
    });
    held.write("still here?\r\n");
    setTimeout(() => held.write("and now?\r\n"), 100);
    assert.equal(await reset, true, "the cloud's end is gone");
  });

  // Fails if authentication cannot see a repeated Authorization header (RFC 9449: one).
  it("authentication sees every value of a header", async (t) => {
    let seen: unknown = null;
    const r = await rig(t, {
      authenticate: async (req) => {
        seen = req.headersDistinct["authorization"];
        return {
          ok: false,
          status: 401,
          wwwAuthenticate: "x",
          body: { batolin_error: "bad_credential", server_time: NOW },
        };
      },
    });
    const sock = tcp({ host: "127.0.0.1", port: r.port }, () => {
      sock.write(
        "GET /v1/device HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          "Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
          "Authorization: DPoP a1\r\nAuthorization: DPoP a2\r\n\r\n",
      );
    });
    sock.on("error", () => {});
    sock.resume();
    await new Promise((resolve) => sock.on("end", resolve));
    assert.deepEqual(seen, ["DPoP a1", "DPoP a2"]);
  });
});

describe("after the upgrade: bounded (5.10)", () => {
  // Fails if a connection that never says hello is kept past the hello timeout, or what it
  // sends after it was ended is still taken (a late hello making it the device's).
  it("no hello in time: ended; a late frame: ignored", async (t) => {
    const r = await rig(t);
    const c = await client(r, "a1");
    r.clock.advance(10_000);
    c.send(hello());
    assert.equal(await c.closed, 1008);
    assert.equal(codeOf(c.got[0]), "bad_request");
    await tick(20);
    assert.equal(r.devices.connectionOf("a1"), null, "the late hello was not taken");
  });

  // Fails if a device may hold more than 4 connections waiting for their hello (5.10), or one
  // ending (here by its hello) does not make room again.
  it("at most 4 waiting for hello per device; the next: 429", async (t) => {
    const r = await rig(t);
    const waiting = [];
    for (let i = 0; i < 4; i++) waiting.push(await client(r, "a1"));
    const status = () =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(r.url(), { headers: { authorization: "DPoP a1" } });
        ws.on("error", () => {});
        ws.on("open", () => {
          ws.close();
          resolve(101);
        });
        ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      });
    assert.equal(await status(), 429);
    assert.equal((await client(r, "a2")).ws.readyState, WebSocket.OPEN, "another device: fine");
    waiting[0]?.send(hello());
    await waiting[0]?.frames(1);
    assert.equal(await status(), 101, "one past hello: room again");
  });

  // Fails if a reader that never reads lets its replies pile up without bound.
  it("a reader too far behind: dropped", async (t) => {
    const r = await rig(t, { sendBufferLimit: 64 * 1024 });
    const c = await client(r, "a1");
    c.send(hello());
    await c.frames(1);
    // It stops reading; each request is answered with its 1 MiB id.
    (c.ws as unknown as { _socket: Socket })._socket.pause();
    const big = "i".repeat(1024 * 1024);
    for (let i = 0; i < 40; i++) c.send({ id: `${big}${i}`, op: "nothing.here" });
    for (let i = 0; i < 200 && r.devices.connectionOf("a1") !== null; i++) await tick(10);
    assert.equal(r.devices.connectionOf("a1"), null);
  });

  // Fails if what hello's reply needs failing takes the device over (the older connection
  // replaced) or the process down; only the new connection is to end.
  it("the reply's data failing: only the new connection ends", async (t) => {
    const r = await rig(t);
    const older = await client(r, "a1");
    older.send(hello());
    await older.frames(1);
    const before = r.devices.connectionOf("a1");
    r.failLines();
    const newer = await client(r, "a1");
    newer.send(hello());
    assert.equal(await newer.closed, 1008);
    assert.equal(codeOf(newer.got[0]), "internal");
    await tick(20);
    assert.equal(r.devices.connectionOf("a1"), before, "the older is still the device's");
    assert.equal(older.got.length, 1, "and was told nothing (not replaced)");
    assert.equal(older.ws.readyState, WebSocket.OPEN);
  });

  // Fails if close() leaves a grace period running (a device told lost after it).
  it("closed: no device told lost afterwards", async (t) => {
    const r = await rig(t);
    const c = await client(r, "a1");
    c.send(hello());
    await c.frames(1);
    c.ws.close();
    await c.closed;
    await tick(20);
    r.devices.close();
    r.clock.advance(GRACE_MS);
    assert.deepEqual(r.lost, []);
  });
});

describe("notices (5.10)", () => {
  // Fails if polling for notices starts anywhere but at the latest one recorded when the server
  // starts (those before are given at hello, not pushed), or does not go on from where the last
  // look ended.
  it("polled from the latest at start, then from where it got to", async (t) => {
    const seen: number[] = [];
    const r = await rig(t, {
      notices: {
        numbering: () => null,
        noticesFor: () => [],
        acknowledge: () => {},
        latest: () => 7,
        pollNotices: (since) => {
          seen.push(since);
          if (seen.length > 50) throw new Error("looping");
          return since === 7
            ? { next: 9, notices: [{ user: "nobody", notice: { seq: 1, event: "x" } }] }
            : { next: since, notices: [] };
        },
      },
    });
    r.clock.advance(1000);
    r.clock.advance(1000);
    assert.deepEqual(seen, [7, 9, 9]);
  });

  /**
   * Notices stood in: pollNotices answering as `poll` says, acknowledge recorded. Past 50 polls
   * it throws: the server is looping on a position, and the test is to fail, not hang.
   */
  const stub = (
    poll: (since: number) => { next: number; notices: { user: string; notice: unknown }[] },
    acks: [string, unknown][] = [],
  ) => {
    let polls = 0;
    return {
      numbering: () => "n".repeat(22),
      noticesFor: () => [],
      acknowledge: (device: string, seq: unknown) => {
        acks.push([device, seq]);
      },
      latest: () => 0,
      pollNotices: (since: number) => {
        if (++polls > 50) throw new Error("looping");
        return poll(since);
      },
    };
  };

  // Fails if a notice is not pushed to every device of its user that is past hello, or is
  // pushed to another user's device or to one still waiting for its hello.
  it("pushed to each of the user's devices past hello, and only those", async (t) => {
    const notice = { seq: 1, event: "passkey.added", at: 1 };
    const r = await rig(t, {
      notices: stub((since) =>
        since === 0
          ? { next: 1, notices: [{ user: "alice", notice }] }
          : { next: since, notices: [] },
      ),
    });
    const ready = async (device: string) => {
      const c = await client(r, device);
      c.send(hello());
      await c.frames(1);
      return c;
    };
    const a1 = await ready("a1");
    const a2 = await ready("a2");
    const b1 = await ready("b1");
    const waiting = await client(r, "a3");
    r.clock.advance(1000);
    await a1.frames(2);
    await a2.frames(2);
    await tick(30);
    assert.equal(a1.got[0]?.["notices_id"], "n".repeat(22), "its numbering's name, in hello");
    assert.deepEqual(a1.got[1], notice);
    assert.deepEqual(a2.got[1], notice);
    assert.equal(b1.got.length, 1, "another user's device: nothing");
    assert.equal(waiting.got.length, 0, "not past hello: nothing");
  });

  // Fails if pages of notices are not all pushed in one look, or a look loops on a position
  // that does not move on.
  it("every page in one look; a position not moving on: one call", async (t) => {
    const n = (seq: number) => ({ user: "alice", notice: { seq, event: "x", at: 1 } });
    const pages: Record<number, { next: number; notices: ReturnType<typeof n>[] }> = {
      0: { next: 5, notices: [n(1), n(2)] },
      5: { next: 9, notices: [n(3)] },
    };
    let looks = 0;
    const r = await rig(t, {
      notices: stub((since) => {
        // More looks than pages: it is not moving on; stop it, so the test fails, not hangs.
        if (++looks > 10) throw new Error("looping");
        return pages[since] ?? { next: since, notices: [] };
      }),
    });
    const a1 = await client(r, "a1");
    a1.send(hello());
    await a1.frames(1);
    r.clock.advance(1000);
    await a1.frames(4);
    assert.deepEqual(
      a1.got.slice(1).map((f) => f["seq"]),
      [1, 2, 3],
    );
    let calls = 0;
    const stuck = await rig(t, {
      notices: stub((since) => {
        // Past a few calls it is looping: stop it here, so the test fails rather than hangs.
        if (++calls > 3) throw new Error("looping");
        return { next: since, notices: [n(1)] };
      }),
    });
    stuck.clock.advance(1000);
    assert.equal(calls, 1, "next === since: looked at once, not looped on");
  });

  // Fails if notice.ack moves another device's cursor named in the parameters (the device is
  // the connection's), or close() leaves the polling timer behind.
  it("notice.ack: the connection's device; closed: no timer left", async (t) => {
    const acks: [string, unknown][] = [];
    const r = await rig(t, { notices: stub((since) => ({ next: since, notices: [] }), acks) });
    const a1 = await client(r, "a1");
    a1.send(hello());
    await a1.frames(1);
    a1.send({ id: "k", op: "notice.ack", seq: 3, device: "a2" });
    await a1.frames(2);
    assert.deepEqual(acks, [["a1", 3]]);
    a1.ws.close();
    await a1.closed;
    await tick(20);
    r.devices.close();
    assert.equal(r.clock.pending(), 0, "nothing left scheduled");
  });
});

/** A client's frame: FIN, masked (as a client must). */
function masked(opcode: number, payload: Buffer | string): Buffer {
  const p = typeof payload === "string" ? Buffer.from(payload) : payload;
  const key = Buffer.from([7, 1, 3, 5]);
  const len =
    p.length < 126
      ? Buffer.from([0x80 | p.length])
      : Buffer.from([0x80 | 126, p.length >> 8, p.length & 0xff]);
  const body = Buffer.from(p.map((x, i) => x ^ (key[i & 3] as number)));
  return Buffer.concat([Buffer.from([0x80 | opcode]), len, key, body]);
}

/** A handshake written by hand on a raw socket, `after` written in the same write. */
function rawHandshake(
  r: Rig,
  o: { device?: string; key?: string; after?: Buffer; end?: boolean } = {},
): { sock: Socket; got: () => string; closed: Promise<void> } {
  const sock = tcp(r.port, "127.0.0.1");
  let got = "";
  sock.on("data", (d) => {
    got += d.toString("latin1");
  });
  sock.on("error", () => {});
  const closed = new Promise<void>((resolve) => sock.once("close", () => resolve()));
  const request = [
    "GET /v1/device HTTP/1.1",
    `Host: 127.0.0.1:${r.port}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Key: ${o.key ?? Buffer.alloc(16, 9).toString("base64")}`,
    "Sec-WebSocket-Version: 13",
    `Authorization: DPoP ${o.device ?? "a1"}`,
    "",
    "",
  ].join("\r\n");
  sock.write(Buffer.concat([Buffer.from(request), o.after ?? Buffer.alloc(0)]));
  if (o.end === true) sock.end();
  return { sock, got: () => got, closed };
}

describe("the handshake on a raw socket", () => {
  // Fails if a frame that comes in the same packet as the handshake (the HTTP server hands it
  // over as `head`) is lost: here the hello, answered.
  it("a hello in the handshake's packet is answered", async (t) => {
    const r = await rig(t);
    const c = rawHandshake(r, { after: masked(0x1, JSON.stringify(hello())) });
    t.after(() => c.sock.destroy());
    for (let i = 0; i < 200 && !c.got().includes('"ok":true'); i++) await tick(5);
    assert.match(c.got(), /^HTTP\/1\.1 101 /);
    assert.match(c.got(), /"ok":true/);
  });

  // Fails if the cloud takes a handshake that is not RFC 6455's (here: a key that is not 16
  // bytes) once authenticated, or refuses it with another status than 400 Bad Request.
  it("not RFC 6455's handshake: 400 Bad Request", async (t) => {
    const r = await rig(t);
    const c = rawHandshake(r, { key: "c2hvcnQ=" });
    await c.closed;
    assert.match(c.got(), /^HTTP\/1\.1 400 Bad Request\r\n/);
  });

  // Fails if a client that ends its side while its handshake is checked is still answered 101
  // and kept, holding its place among those waiting for hello (here: the only one).
  it("a peer gone during the check holds no place", async (t) => {
    // The check takes a while (as a real one, with the database), and the peer ends meanwhile.
    const slow: Authenticate = async (req) => {
      await tick(100);
      return authenticate(req);
    };
    const r = await rig(t, { helloWaitingPerDevice: 1, authenticate: slow });
    const gone = rawHandshake(r, { end: true });
    await gone.closed;
    assert.doesNotMatch(gone.got(), / 101 /);
    const next = await client(r, "a1");
    t.after(() => next.ws.close());
    next.send(hello());
    const [reply] = await next.frames(1);
    assert.equal(reply?.["ok"], true, "the place was free");
  });

  // Fails if a device that sends pings and reads nothing makes the cloud buffer pongs without
  // bound: past the send buffer's limit and a frame, the connection is ended.
  it("pings while not reading: ended", async (t) => {
    const r = await rig(t, { sendBufferLimit: 1000, frameLimit: 1000 });
    const c = rawHandshake(r);
    t.after(() => c.sock.destroy());
    for (let i = 0; i < 200 && !c.got().includes(" 101 "); i++) await tick(5);
    c.sock.pause();
    const ping = masked(0x9, Buffer.alloc(125, 1));
    let ended = false;
    void c.closed.then(() => {
      ended = true;
    });
    for (let i = 0; i < 40_000 && !ended; i++) {
      c.sock.write(ping);
      if (i % 500 === 0) await tick(1);
    }
    for (let i = 0; i < 400 && !ended; i++) await tick(5);
    assert.equal(ended, true, "the connection was ended");
  });
});
