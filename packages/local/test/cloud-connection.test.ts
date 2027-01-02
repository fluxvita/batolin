import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { cloudAddress } from "../src/cloud/address.ts";
import {
  BACKOFF_MAX_MS,
  CloudConnection,
  type ConnectionLost,
  type ConnectionOptions,
  type ConnectionState,
  LAN_BACKOFF_MAX_MS,
  PING_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
} from "../src/cloud/connection.ts";
import type { RenewResult } from "../src/cloud/token-client.ts";
import type { DialOptions, DialResult } from "../src/cloud/websocket.ts";
import { type DeviceKey, thumbprint } from "../src/device-key.ts";
import { hubSchema } from "../src/hub/lan/hub-schema.ts";

// The device's connection to the cloud (5.10 "连接"), with the token endpoint, the dialling and
// the clock stood in: what it sends, when it tries again, and what each end code does.

const JWK = {
  kty: "EC" as const,
  crv: "P-256" as const,
  x: "E9L9TKYCqGc24mIomJEnrP35Zi1ECu7mChZmmQgYvGg",
  y: "dhkLupQDyk6uzee7VO9ha2s_TGUaNqDF8lFpmSVR8ig",
  d: "qCTKg6RtQRWX-nBLXJX7cAKao8U0MTkU7ayA5jjNUbQ",
};
const KEY: DeviceKey = { jwk: JWK, thumbprint: thumbprint(JWK) };
const ADDRESS = cloudAddress("https://batolin.example.com");
const T0 = 1_800_000_000_000;

/** A fake clock: advance(ms) runs what falls due, in order. */
function clock() {
  let now = T0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    timers: {
      setTimeout(fn: () => void, ms: number) {
        const id = next++;
        due.set(id, { at: now + ms, fn });
        return id;
      },
      clearTimeout(h: unknown) {
        due.delete(h as number);
      },
    },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const first = [...due.entries()].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (first === undefined || first[1].at > until) break;
        due.delete(first[0]);
        now = first[1].at;
        first[1].fn();
      }
      now = until;
    },
    pending: () => due.size,
  };
}

/** `p`, or a failure after 3 s: a test that would wait forever fails fast instead. */
function within<T>(p: Promise<T>): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("nothing within 3 s")), 3_000).unref(),
    ),
  ]);
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/** One socket the fake dial handed out: what was sent on it, and the server's side. */
class FakeSocket {
  readonly localAddress = "192.168.1.5";
  sent: Record<string, unknown>[] = [];
  closes: [number | undefined, string | undefined][] = [];
  readonly o: DialOptions;
  constructor(o: DialOptions) {
    this.o = o;
  }
  send(text: string) {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
    return true;
  }
  close(code?: number, reason?: string) {
    this.closes.push([code, reason]);
  }
  last(op: string) {
    return [...this.sent].reverse().find((f) => f["op"] === op) as Record<string, unknown>;
  }
  reply(op: string, result: Record<string, unknown> = {}) {
    this.o.handlers.message(JSON.stringify({ id: this.last(op)["id"], ok: true, result }));
  }
  /** hello's reply: id null, its fields at the top (4.14, 5.10). */
  helloed = false;
  hello(fields: Record<string, unknown> = {}) {
    this.helloed = true;
    this.o.handlers.message(JSON.stringify({ id: null, ok: true, v: 1, ...fields }));
  }
  event(frame: Record<string, unknown>) {
    this.o.handlers.message(JSON.stringify(frame));
  }
  ping() {
    this.o.handlers.ping();
  }
  /** The cloud ends the connection: an error frame with id null, then the close. */
  end(code: string) {
    this.event({ id: null, ok: false, error: { code, message: code } });
    this.o.handlers.close({ code: 1008, reason: "", byServer: true });
  }
  drop() {
    this.o.handlers.close({ code: 1006, reason: "", byServer: false });
  }
}

function token(n: number, expiresAt: number): RenewResult {
  return { ok: true, token: { token: `tok-${n}`, expiresAt, deviceId: KEY.thumbprint } };
}

function rig(extra: Partial<ConnectionOptions> = {}) {
  const c = clock();
  const renewals: RenewResult[] = [];
  let renewed = 0;
  const dials: (DialResult | "socket" | Promise<void>)[] = [];
  const sockets: FakeSocket[] = [];
  const states: ConnectionState[] = [];
  const hellos: Record<string, unknown>[] = [];
  const events: Record<string, unknown>[] = [];
  const dialled: DialOptions[] = [];
  const conn = new CloudConnection({
    key: KEY,
    address: ADDRESS,
    version: "0.0.0-test",
    renew: async () => {
      renewed++;
      return renewals.shift() ?? token(renewed, c.now() + 3_600_000);
    },
    dial: async (o) => {
      dialled.push(o);
      const plan = dials.shift() ?? "socket";
      if (plan instanceof Promise) await plan;
      else if (plan !== "socket") return plan;
      const s = new FakeSocket(o);
      sockets.push(s);
      return { ok: true, socket: s as never };
    },
    queue: () => ({ id: "q-1", seq: 7 }),
    onHello: (r) => hellos.push(r),
    onEvent: (f) => events.push(f),
    onState: (s) => states.push(s),
    log: () => {},
    now: c.now,
    timers: c.timers,
    random: () => 0.5,
    ...extra,
  });
  /** Connects and takes hello; the socket. */
  const up = async () => {
    await flush();
    const s = sockets.at(-1) as FakeSocket;
    s.hello({ device_id: KEY.thumbprint, lines: [] });
    await flush();
    return s;
  };
  return {
    c,
    conn,
    renewals,
    dials,
    sockets,
    states,
    hellos,
    events,
    dialled,
    up,
    renewed: () => renewed,
  };
}

function refused(status: number, body: unknown, headers: Record<string, string> = {}): DialResult {
  return {
    ok: false,
    kind: "refused",
    status,
    headers,
    body: JSON.stringify(body),
    truncated: false,
  };
}

function decode(jws: string) {
  return JSON.parse(Buffer.from(jws.split(".")[1] as string, "base64url").toString()) as Record<
    string,
    unknown
  >;
}

describe("connecting", () => {
  // Fails if the address the open connection goes from is not given (a network change elsewhere
  // would cut it, CloudLink), or one is given without a connection.
  it("the connection's own address: while it is open", async () => {
    const r = rig();
    assert.equal(r.conn.localAddress(), null);
    r.conn.start();
    const s = await r.up();
    assert.equal(r.conn.localAddress(), "192.168.1.5");
    s.drop();
    await flush();
    assert.equal(r.conn.localAddress(), null, "dropped");
  });

  // Fails if the handshake does not carry the token and a proof for GET on the connection's
  // address with that token's ath, or the first frame is not hello with the version and the
  // queue position, or the state and hello's reply are not passed on.
  // Fails if the connection's number (cloud.control binds a challenge to it) does not change
  // with every new connection, or is given while not connected.
  it("the connection's number: one per connection; none while not connected", async () => {
    const r = rig();
    assert.equal(r.conn.connectionId(), null);
    r.conn.start();
    await flush();
    assert.equal(r.conn.connectionId(), null, "connecting");
    const s = await r.up();
    assert.equal(r.conn.connectionId(), 1);
    s.drop();
    await flush();
    assert.equal(r.conn.connectionId(), null, "dropped");
    r.c.advance(1_000);
    await r.up();
    assert.equal(r.conn.connectionId(), 2);
  });

  it("a token, the handshake with its proof, hello with the queue", async () => {
    const r = rig();
    r.conn.start();
    await flush();
    const [o] = r.dialled as [DialOptions];
    assert.equal(o.url, "wss://batolin.example.com/v1/device");
    assert.equal(o.headers["authorization"], "DPoP tok-1");
    const proof = decode(o.headers["dpop"] as string);
    assert.equal(proof["htm"], "GET");
    assert.equal(proof["htu"], "wss://batolin.example.com/v1/device");
    assert.equal(proof["ath"], createHash("sha256").update("tok-1").digest("base64url"));
    const s = r.sockets[0] as FakeSocket;
    assert.deepEqual(s.sent, [
      {
        op: "hello",
        v: 1,
        device: {
          version: "0.0.0-test",
          rules_versions: [1, 2, 3, 4],
          envelope_versions: [1, 2, 3],
          hub_schema: hubSchema(),
        },
        queue: { id: "q-1", seq: 7 },
      },
    ]);
    assert.deepEqual(r.states, ["connecting"]);
    assert.equal(r.conn.hubOfHello(), null, "no reply yet");
    await r.up();
    assert.deepEqual(r.states, ["connecting", "connected"]);
    assert.equal(r.hellos.length, 1);
    assert.equal(r.conn.state, "connected");
    // A reply without `hub` (a public deployment, a hub from before 0040): undefined, kept apart
    // from no reply at all; one with it: as given (hub accept's check, 0040).
    assert.equal(r.conn.hubOfHello(), undefined);
    const lan = { device_name: "box", version: "0.2.0", hub_schema: hubSchema() };
    r.conn.connectNow();
    await flush();
    (r.sockets.at(-1) as FakeSocket).hello({ device_id: KEY.thumbprint, lines: [], hub: lan });
    await flush();
    assert.deepEqual(r.conn.hubOfHello(), lan);
  });

  // Fails if a token with time left is renewed again, or one with under 5 minutes is not.
  it("the token reused while it has time; renewed with under 5 minutes", async () => {
    const r = rig();
    r.conn.start();
    (await r.up()).drop();
    r.c.advance(1_000);
    await flush();
    assert.equal(r.renewed(), 1, "reused");
    assert.equal(r.dialled.at(-1)?.headers["authorization"], "DPoP tok-1");
    (await r.up()).drop();
    // Tries go on (each connection dropped for want of pings) until the token is near its end.
    const renewAt = 3_600_000 - 5 * 60_000;
    // Each connection takes its hello, and is dropped for want of pings.
    const step = async () => {
      r.c.advance(10_000);
      await flush();
      for (const s of r.sockets) if (!s.helloed) s.hello();
      await flush();
    };
    while (r.c.now() - T0 < renewAt - PING_TIMEOUT_MS - 2_000) await step();
    assert.equal(r.renewed(), 1, "not before the last 5 minutes");
    while (r.c.now() - T0 < renewAt + PING_TIMEOUT_MS + 2_000) await step();
    assert.equal(r.renewed(), 2, "renewed");
    assert.equal(r.dialled.at(-1)?.headers["authorization"], "DPoP tok-2");
  });

  // Fails if a LAN hub's connection backs off past a minute (5.11), or doubles otherwise.
  it("a LAN hub's back-off: up to 60 s", async () => {
    const r = rig({ backoffMaxMs: LAN_BACKOFF_MAX_MS });
    for (let i = 0; i < 10; i++) r.dials.push({ ok: false, kind: "failed", reason: "down" });
    r.conn.start();
    await flush();
    for (const d of [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]) {
      const before = r.dialled.length;
      r.c.advance(d - 1);
      await flush();
      assert.equal(r.dialled.length, before, `not before ${d}`);
      r.c.advance(1);
      await flush();
      assert.equal(r.dialled.length, before + 1, `at ${d}`);
    }
  });

  // Fails if failures are not backed off 1 s doubling to 5 minutes, or a hello taken does not
  // reset it.
  it("back-off: 1 s doubling to 5 minutes; reset by a hello taken", async () => {
    const r = rig();
    for (let i = 0; i < 12; i++) r.dials.push({ ok: false, kind: "failed", reason: "down" });
    r.conn.start();
    await flush();
    const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000, 128_000, 256_000];
    for (const d of [...delays, BACKOFF_MAX_MS, BACKOFF_MAX_MS]) {
      const before = r.dialled.length;
      r.c.advance(d - 1);
      await flush();
      assert.equal(r.dialled.length, before, `not before ${d}`);
      r.c.advance(1);
      await flush();
      assert.equal(r.dialled.length, before + 1, `at ${d}`);
    }
    assert.equal(r.conn.state, "offline");
    r.c.advance(BACKOFF_MAX_MS);
    (await r.up()).drop();
    r.c.advance(999);
    await flush();
    const before = r.dialled.length;
    r.c.advance(1);
    await flush();
    assert.equal(r.dialled.length, before + 1, "1 s again after a hello");
  });
});

describe("refusals", () => {
  // Fails if a 401 is not acted on by its batolin_error: token_expired renews and connects at
  // once; revoked and reregister_required stop; not_admitted keeps trying; 429 waits Retry-After.
  it("a refused handshake, by batolin_error", async () => {
    // A token kept from an earlier connection, refused as expired: renewed, again at once.
    const expired = rig();
    expired.conn.start();
    (await expired.up()).drop();
    expired.dials.push(refused(401, { batolin_error: "token_expired", server_time: T0 }));
    expired.c.advance(1_000);
    await flush();
    assert.equal(expired.renewed(), 2, "renewed at once");
    assert.equal(expired.dialled.length, 3, "connected again at once");

    for (const code of ["revoked", "reregister_required"] as const) {
      const r = rig();
      r.dials.push(refused(401, { batolin_error: code, server_time: T0 }));
      r.conn.start();
      await flush();
      r.c.advance(BACKOFF_MAX_MS * 3);
      await flush();
      assert.equal(r.conn.state, code);
      assert.equal(r.dialled.length, 1, `${code}: no more tries`);
      assert.equal(r.c.pending(), 0);
    }

    const suspended = rig();
    suspended.dials.push(refused(401, { batolin_error: "not_admitted", server_time: T0 }));
    suspended.conn.start();
    await flush();
    assert.equal(suspended.conn.state, "not_admitted");
    suspended.c.advance(1_000);
    await flush();
    assert.equal(suspended.dialled.length, 2, "not_admitted: tried again");

    const busy = rig();
    busy.dials.push(refused(429, {}, { "retry-after": "30" }));
    busy.conn.start();
    await flush();
    busy.c.advance(29_999);
    await flush();
    assert.equal(busy.dialled.length, 1, "not before Retry-After");
    busy.c.advance(1);
    await flush();
    assert.equal(busy.dialled.length, 2);
  });

  // Fails if a refused renewal is not acted on the same way, or a connection is dialled
  // without a token.
  it("a refused renewal, by batolin_error", async () => {
    const error = (batolinError: string | null): RenewResult => ({
      ok: false,
      reply: {
        kind: "error",
        status: 400,
        error: "invalid_grant",
        description: null,
        batolinError,
        serverTime: T0,
        retryAfterS: null,
      },
    });
    const revoked = rig();
    revoked.renewals.push(error("revoked"));
    revoked.conn.start();
    await flush();
    assert.equal(revoked.conn.state, "revoked");
    assert.equal(revoked.dialled.length, 0);

    const suspended = rig();
    suspended.renewals.push(error("not_admitted"));
    suspended.conn.start();
    await flush();
    assert.equal(suspended.conn.state, "not_admitted");
    suspended.c.advance(1_000);
    await flush();
    assert.equal(suspended.renewed(), 2);
    assert.equal(suspended.dialled.length, 1, "connected once admitted again");

    const down = rig();
    down.renewals.push({ ok: false, reply: { kind: "unreachable", reason: "down" } });
    down.conn.start();
    await flush();
    assert.equal(down.conn.state, "offline");
    down.c.advance(1_000);
    await flush();
    assert.equal(down.dialled.length, 1);

    // Fails if a hub that has no such device is not told from one that revoked it, or from a
    // refusal of another kind; if that it is only away since takes its word back; or if the word
    // stands once it took this device.
    const unknown = rig();
    const said = () => [unknown.conn.state, unknown.conn.notKnown()];
    const next = async () => {
      unknown.c.advance(60_000);
      await flush();
    };
    unknown.renewals.push(error("bad_credential"));
    unknown.renewals.push({ ok: false, reply: { kind: "unreachable", reason: "down" } });
    unknown.renewals.push(error(null), error("bad_credential"), error("not_admitted"));
    unknown.renewals.push(error("bad_credential"));
    unknown.conn.start();
    await flush();
    assert.deepEqual(said(), ["offline", true]);
    await next();
    assert.deepEqual(said(), ["offline", true], "away: its last word stands");
    await next();
    assert.deepEqual(said(), ["offline", false], "another refusal");
    await next();
    assert.deepEqual(said(), ["offline", true]);
    await next();
    assert.deepEqual(said(), ["not_admitted", false]);
    await next();
    assert.deepEqual(said(), ["offline", true]);
    unknown.c.advance(60_000);
    await unknown.up();
    assert.deepEqual(said(), ["connected", false]);
    unknown.conn.stop();
    assert.equal(revoked.conn.notKnown(), false);
  });
});

// Fails if why the last try failed is not the last one's: not of the handshake, or an earlier
// one's kept though the hub answered since, or once connected (local.status `last_failure`).
it("why the last try failed: of that one, and none once connected", async () => {
  const r = rig();
  const code = () => r.conn.lastFailure()?.code;
  r.dials.push({ ok: false, kind: "failed", reason: "no route", code: "EHOSTUNREACH" });
  r.dials.push(refused(503, {}));
  r.conn.start();
  await flush();
  assert.equal(code(), "EHOSTUNREACH");
  r.c.advance(1_500);
  await flush();
  assert.equal(r.dialled.length, 2);
  assert.equal(code(), null, "it answered");
  r.c.advance(5_000);
  await r.up();
  assert.equal(r.conn.state, "connected");
  assert.equal(r.conn.lastFailure(), null);
  r.conn.stop();
});

describe("reconnectLater", () => {
  // Fails if something failing on the connection (a relay item, sync.ready) makes it again at
  // once (connectNow) rather than after the given wait at the least; or a stopped connection is
  // made again.
  it("dropped, made again after the wait at the least; not when stopped", async () => {
    const r = rig();
    r.conn.start();
    await r.up();
    r.conn.reconnectLater("an item keeps failing", 30_000);
    assert.equal(r.conn.state, "offline");
    r.c.advance(29_000);
    await flush();
    assert.equal(r.dialled.length, 1, "not before the wait");
    r.c.advance(BACKOFF_MAX_MS);
    await r.up();
    assert.equal(r.dialled.length, 2);
    assert.equal(r.conn.state, "connected");
    (r.sockets.at(-1) as FakeSocket).end("replaced");
    await flush();
    r.conn.reconnectLater("again", 1_000);
    r.c.advance(BACKOFF_MAX_MS);
    await flush();
    assert.equal(r.conn.state, "replaced", "stopped: left alone");
  });
});

describe("the cloud ends the connection", () => {
  // Fails if replaced reconnects by itself (waking up included), or connectNow() does not
  // connect again (5.10: only `batolin device connect` or the next start).
  it("replaced: stays down, waking up too, until connectNow()", async () => {
    const r = rig();
    r.conn.start();
    (await r.up()).end("replaced");
    r.c.advance(BACKOFF_MAX_MS * 3);
    await flush();
    assert.equal(r.conn.state, "replaced");
    assert.equal(r.dialled.length, 1);
    r.conn.wake();
    await flush();
    assert.equal(r.dialled.length, 1, "wake() leaves replaced alone");
    r.conn.connectNow();
    await r.up();
    assert.equal(r.conn.state, "connected");
  });

  // Fails if token_expired does not renew and connect again at once, revoked does not stop, or
  // another code is not backed off from.
  it("token_expired renews at once; revoked stops; others back off", async () => {
    const expired = rig();
    expired.conn.start();
    (await expired.up()).end("token_expired");
    await flush();
    assert.equal(expired.renewed(), 2);
    assert.equal(expired.dialled.length, 2);

    const revoked = rig();
    revoked.conn.start();
    (await revoked.up()).end("revoked");
    revoked.c.advance(BACKOFF_MAX_MS);
    await flush();
    assert.equal(revoked.conn.state, "revoked");
    assert.equal(revoked.dialled.length, 1);

    const other = rig();
    other.conn.start();
    (await other.up()).end("internal");
    await flush();
    assert.equal(other.conn.state, "offline");
    assert.equal(other.dialled.length, 1, "not at once");
    other.c.advance(1_000);
    await flush();
    assert.equal(other.dialled.length, 2);
  });

  // Fails if a connection this side gave up on is still listened to (its replaced, its frames).
  it("a connection given up on: not listened to", async () => {
    const r = rig();
    r.conn.start();
    const old = await r.up();
    r.conn.connectNow();
    await r.up();
    assert.deepEqual(old.closes, [[1000, "reconnecting"]]);
    old.event({ event: "sync.changed", line: "ops", version: "v2" });
    old.end("replaced");
    await flush();
    assert.equal(r.conn.state, "connected");
    assert.deepEqual(r.events, []);
  });
});

describe("liveness and requests", () => {
  // Fails if 75 s with no ping does not drop the connection and connect again at once, or a
  // ping does not restart the count.
  it("no ping in 75 s: dropped and made again at once", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    r.c.advance(PING_TIMEOUT_MS - 5_000);
    s.ping();
    r.c.advance(PING_TIMEOUT_MS - 1);
    await flush();
    assert.equal(r.dialled.length, 1, "a ping restarts the count");
    r.c.advance(1);
    await flush();
    assert.equal(s.closes.length, 1);
    assert.equal(r.dialled.length, 2);
  });

  // Fails if a request is sent before hello, its reply is not matched by id, or one with no
  // reply in 30 s does not fail and drop the connection.
  it("requests: none before hello; matched by id; 30 s or the connection is dropped", async () => {
    const r = rig();
    r.conn.start();
    await flush();
    await within(
      assert.rejects(
        r.conn.request("sync.pull", {} as never),
        (e) => (e as ConnectionLost).why === "not_connected",
      ),
    );
    const s = await r.up();
    const pull = r.conn.request("sync.pull", { lines: ["ops"] } as never);
    assert.deepEqual(s.last("sync.pull"), { lines: ["ops"], op: "sync.pull", id: "1" });
    s.reply("sync.pull", { snapshots: [] });
    assert.deepEqual(await pull, { id: "1", ok: true, result: { snapshots: [] } });
    const stuck = r.conn.request("sync.ready", {} as never);
    const rejected = assert.rejects(stuck, (e) => (e as ConnectionLost).why === "no_reply");
    r.c.advance(REQUEST_TIMEOUT_MS);
    await rejected;
    await flush();
    assert.equal(s.closes.length, 1);
    assert.equal(r.dialled.length, 2);
  });

  // Fails if a hello refused (an error with id null, then the close) counts as connected, or
  // one never answered is waited on past 30 s, or connected to again at once after that.
  it("hello refused, or never answered: not connected; tried again", async () => {
    const r = rig();
    r.conn.start();
    await flush();
    const s = r.sockets[0] as FakeSocket;
    s.end("bad_request");
    await flush();
    assert.equal(r.conn.state, "offline");
    assert.deepEqual(r.hellos, []);
    r.c.advance(1_000);
    await flush();
    const quiet = r.sockets[1] as FakeSocket;
    r.c.advance(REQUEST_TIMEOUT_MS - 1);
    await flush();
    assert.equal(quiet.closes.length, 0);
    r.c.advance(1);
    await flush();
    assert.equal(quiet.closes.length, 1, "dropped at 30 s");
    assert.equal(r.dialled.length, 2, "not again at once: backed off from");
    r.c.advance(2_000);
    await flush();
    assert.equal(r.dialled.length, 3);
    assert.deepEqual(r.hellos, []);
  });

  // Fails if a request in flight is left hanging when the connection goes.
  it("a request in flight fails when the connection goes", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    const pending = r.conn.request("sync.pull", {} as never);
    s.drop();
    await within(assert.rejects(pending, (e) => (e as ConnectionLost).why === "gone"));
  });

  // Fails if auth_expiring does not renew and hand the new token over with auth.renew and a
  // proof bound to it, or is passed on as an event; or other events are not passed on.
  it("auth_expiring: renewed, auth.renew; other events passed on", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    s.event({ event: "auth_expiring" });
    await flush();
    const renew = s.last("auth.renew");
    assert.equal(renew["access_token"], "tok-2");
    const proof = decode(renew["dpop"] as string);
    assert.equal(proof["htm"], "GET");
    assert.equal(proof["htu"], "wss://batolin.example.com/v1/device");
    assert.equal(proof["ath"], createHash("sha256").update("tok-2").digest("base64url"));
    s.reply("auth.renew");
    s.event({ event: "sync.changed", line: "ops", version: "v2" });
    assert.deepEqual(r.events, [{ event: "sync.changed", line: "ops", version: "v2" }]);
    s.drop();
    r.c.advance(1_000);
    await flush();
    assert.equal(r.dialled.at(-1)?.headers["authorization"], "DPoP tok-2", "the new token next");
  });

  // Fails if stop() leaves the socket open, a timer behind, or tries again.
  it("stop(): closed, no timers, no more tries", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    r.conn.stop();
    assert.deepEqual(s.closes, [[1000, "stopping"]]);
    assert.equal(r.c.pending(), 0);
    r.c.advance(BACKOFF_MAX_MS);
    await flush();
    assert.equal(r.dialled.length, 1);
  });
});

describe("starting, stopping, starting over", () => {
  // Fails if a 401 bad_credential keeps the token it refused.
  it("a 401 bad_credential: the token dropped", async () => {
    const r = rig();
    r.dials.push(refused(401, { batolin_error: "bad_credential", server_time: T0 }));
    r.conn.start();
    await flush();
    r.c.advance(1_000);
    await flush();
    assert.equal(r.renewed(), 2);
    assert.equal(r.dialled.at(-1)?.headers["authorization"], "DPoP tok-2");
  });

  // Fails if start() after a stopping end code (revoked) does nothing.
  it("start() after revoked connects again", async () => {
    const r = rig();
    r.conn.start();
    (await r.up()).end("revoked");
    await flush();
    r.conn.start();
    await r.up();
    assert.equal(r.conn.state, "connected");
  });

  // Fails if a second frame shaped like hello's reply is taken as another hello.
  it("hello's reply once per connection", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    s.hello({ device_id: "another" });
    await flush();
    assert.equal(r.hellos.length, 1);
  });

  // Fails if wake() does not reset the back-off.
  it("wake() resets the back-off", async () => {
    const r = rig();
    for (let i = 0; i < 5; i++) r.dials.push({ ok: false, kind: "failed", reason: "down" });
    r.conn.start();
    await flush();
    for (const d of [1_000, 2_000, 4_000]) {
      r.c.advance(d);
      await flush();
    }
    r.conn.wake();
    await flush();
    const before = r.dialled.length;
    r.c.advance(1_000);
    await flush();
    assert.equal(r.dialled.length, before + 1, "1 s, not 16");
  });

  // Fails if stop() leaves a pending retry to fire.
  it("stop() cancels a pending retry", async () => {
    const r = rig();
    r.dials.push({ ok: false, kind: "failed", reason: "down" });
    r.conn.start();
    await flush();
    r.conn.stop();
    assert.equal(r.c.pending(), 0);
    r.c.advance(BACKOFF_MAX_MS);
    await flush();
    assert.equal(r.dialled.length, 1);
  });

  // Fails if a connection that opens after it was given up on is left open.
  it("given up while dialling: closed when it opens", async () => {
    const r = rig();
    let release!: () => void;
    r.dials.push(
      new Promise<void>((x) => {
        release = x;
      }),
    );
    r.conn.start();
    await flush();
    r.conn.stop();
    release();
    await flush();
    assert.deepEqual((r.sockets[0] as FakeSocket).closes, [[1000, "given up"]]);
  });
});

describe("nothing escapes, nothing loops", () => {
  // Fails if a renewal or a dialling that rejects, or a queue position that throws, escapes
  // (an unhandled rejection) or leaves the connection stuck connecting, never tried again.
  it("a renewal, dialling or queue that throws: logged, backed off from", async () => {
    for (const what of ["renew", "dial", "queue"] as const) {
      const c = clock();
      const logs: string[] = [];
      let dials = 0;
      let calls = 0;
      const conn = new CloudConnection({
        key: KEY,
        address: ADDRESS,
        version: "0.0.0-test",
        renew: async () => {
          calls++;
          if (what === "renew" && calls === 1) throw new Error("renew broke");
          return token(calls, c.now() + 3_600_000);
        },
        dial: async (o) => {
          dials++;
          if (what === "dial" && dials === 1) throw new Error("dial broke");
          return { ok: true, socket: new FakeSocket(o) as never };
        },
        queue: () => {
          if (what === "queue" && dials === 1) throw new Error("queue broke");
          return null;
        },
        onHello: () => {},
        onEvent: () => {},
        onState: () => {},
        log: (l) => logs.push(l),
        now: c.now,
        timers: c.timers,
        random: () => 0.5,
      });
      conn.start();
      await flush();
      assert.equal(conn.state, "offline", what);
      assert.match(logs.join("\n"), /broke/, what);
      c.advance(1_000);
      await flush();
      assert.equal(conn.state, "connecting", `${what}: tried again`);
      conn.stop();
    }
  });

  // Fails if a token renewed for this connection and refused with token_expired is renewed
  // and tried again at once (a loop), rather than backed off from.
  it("token_expired with a token just renewed: backed off from", async () => {
    const r = rig();
    r.dials.push(refused(401, { batolin_error: "token_expired", server_time: T0 }));
    r.dials.push(refused(401, { batolin_error: "token_expired", server_time: T0 }));
    r.conn.start();
    await flush();
    assert.equal(r.dialled.length, 1, "the token was renewed for it: not again at once");
    r.c.advance(1_000);
    await flush();
    assert.equal(r.dialled.length, 2);
    assert.equal(r.renewed(), 2);
  });

  // Fails if stop() leaves the state as it was, a Retry-After past the back-off's most is
  // waited on, or the jitter takes a delay past it.
  it("stop() is offline; Retry-After and jitter capped at 5 minutes", async () => {
    const r = rig();
    r.conn.start();
    await r.up();
    r.conn.stop();
    assert.equal(r.conn.state, "offline");

    const busy = rig();
    busy.dials.push(refused(429, {}, { "retry-after": "999999999" }));
    busy.conn.start();
    await flush();
    busy.c.advance(BACKOFF_MAX_MS);
    await flush();
    assert.equal(busy.dialled.length, 2, "not past 5 minutes");
  });

  // Fails if auth.renew refused leaves its token to be tried at the next handshake.
  it("auth.renew refused: its token dropped", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    s.event({ event: "auth_expiring" });
    await flush();
    s.o.handlers.message(
      JSON.stringify({
        id: s.last("auth.renew")["id"],
        ok: false,
        error: { code: "bad_credential", message: "" },
      }),
    );
    await flush();
    s.end("bad_credential");
    r.c.advance(1_000);
    await flush();
    assert.equal(r.dialled.at(-1)?.headers["authorization"], "DPoP tok-3", "renewed again");
  });

  // Fails if a renewal after auth_expiring that fails is not tried again while the old token
  // lasts.
  it("auth_expiring, renewal failing: tried again while the token lasts", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    r.renewals.push({ ok: false, reply: { kind: "unreachable", reason: "down" } });
    s.event({ event: "auth_expiring" });
    await flush();
    assert.equal(r.renewed(), 2);
    r.c.advance(10_000);
    await flush();
    assert.equal(r.renewed(), 3, "tried again");
    assert.equal(s.last("auth.renew")["access_token"], "tok-3");
    // A retry pending when the connection goes is not left behind.
    r.renewals.push({ ok: false, reply: { kind: "unreachable", reason: "down" } });
    s.event({ event: "auth_expiring" });
    await flush();
    r.conn.stop();
    assert.equal(r.c.pending(), 0);
  });

  // Fails if the cloud's end frame does not make this side close the connection too, or a
  // callback that throws escapes.
  it("the end frame closes from this side; callbacks that throw are logged", async () => {
    const r = rig();
    r.conn.start();
    const s = await r.up();
    s.event({ id: null, ok: false, error: { code: "internal", message: "" } });
    assert.deepEqual(s.closes, [[1000, "internal"]]);

    const c = clock();
    const logs: string[] = [];
    const conn = new CloudConnection({
      key: KEY,
      address: ADDRESS,
      version: "0.0.0-test",
      renew: async () => token(1, c.now() + 3_600_000),
      dial: async (o) => {
        const sock = new FakeSocket(o);
        setImmediate(() => sock.hello({}));
        return { ok: true, socket: sock as never };
      },
      queue: () => null,
      onHello: () => {
        throw new Error("hello handler broke");
      },
      onEvent: () => {},
      onState: () => {
        throw new Error("state handler broke");
      },
      log: (l) => logs.push(l),
      now: c.now,
      timers: c.timers,
    });
    conn.start();
    await flush();
    assert.equal(conn.state, "connected");
    assert.match(logs.join("\n"), /hello handler broke/);
    assert.match(logs.join("\n"), /state handler broke/);
    conn.stop();
  });
});

// Fails if skew() does not hand on the token client's clock difference.
it("skew(): the token client's", () => {
  const c = clock();
  const conn = new CloudConnection({
    key: KEY,
    address: ADDRESS,
    version: "0.0.0-test",
    renew: async () => token(1, c.now() + 3_600_000),
    dial: async () => ({ ok: false, kind: "failed", reason: "x" }),
    queue: () => null,
    onHello: () => {},
    onEvent: () => {},
    onState: () => {},
    log: () => {},
    skew: () => 2_500,
  });
  assert.equal(conn.skew(), 2_500);
});
