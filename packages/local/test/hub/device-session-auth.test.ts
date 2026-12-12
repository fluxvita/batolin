import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { ControlError } from "../../src/hub/control/errors.ts";
import type { Authenticate } from "../../src/hub/device/handshake.ts";
import {
  AUTH_EXPIRING_MS,
  type ConnectionAuth,
  type DeviceProposals,
  DeviceServer,
} from "../../src/hub/device/server.ts";
import { fakeTimers } from "./fake-timers.ts";

// What authentication does on an open device connection (5.10 "连接", "提案"): the token's
// end (auth_expiring five minutes before, token_expired at it), auth.renew, a user taken off
// the admission list, and proposals submitted, read and decided. Authentication's side is a
// stand-in; the clock is fake.

const NOW = Date.parse("2026-12-05T10:00:00.000Z");
const HOUR = 3600_000;

const authenticate: Authenticate = async (req) => ({
  ok: true,
  device: (req.headersDistinct["authorization"]?.[0] ?? "").slice(5),
  user: "alice",
  expiresAt: NOW + HOUR,
});

async function rig(t: TestContext, o: { laterPerConnection?: number } = {}) {
  const clock = fakeTimers();
  let now = NOW;
  const ended: ((device: string, code: "not_admitted") => void)[] = [];
  const decided: ((device: string, id: string, d: { state: string; reason?: string }) => void)[] =
    [];
  const renewals: unknown[] = [];
  const held: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const revokedListeners: ((device: string) => void)[] = [];
  /** Devices whose standing changed since their handshake. */
  const standings = new Map<string, "revoked" | "not_admitted" | null | "throws">();
  const auth: ConnectionAuth = {
    renew: async (conn, params) => {
      renewals.push({ conn, params });
      if (params.access_token === "good") return { ok: true, expiresAt: now + HOUR };
      return { ok: false, code: "bad_credential" };
    },
    onEnded: (l) => {
      ended.push(l);
      return () => ended.splice(ended.indexOf(l), 1);
    },
    standing: (device) => {
      const st = standings.get(device);
      if (st === "throws") throw new Error("database is locked");
      return st === undefined ? { user: "alice" } : st;
    },
  };
  const proposals: DeviceProposals = {
    submit: (device, jws) => {
      // "hold": answered when the test says (held), as a slow submission would be.
      if (jws === "hold") {
        return new Promise((resolve, reject) => held.push({ resolve, reject }));
      }
      return Promise.resolve({ proposal_id: `p-${device}-${String(jws)}`, confirm_url: "u" });
    },
    state: async (device, id) => {
      if (id !== "p1") throw new ControlError("not_found", "no such proposal");
      // Scoped by device, as the real one is: another device's view would differ.
      return device === "a1" ? { state: "pending" } : { state: `of ${device}` };
    },
    onDecided: (l) => {
      decided.push(l);
      return () => decided.splice(decided.indexOf(l), 1);
    },
  };
  const devices = new DeviceServer({
    authenticate,
    auth,
    proposals,
    control: {
      linesOf: () => [],
      deviceLost: () => {},
      onRevoked: (l) => {
        revokedListeners.push(l);
        return () => revokedListeners.splice(revokedListeners.indexOf(l), 1);
      },
    },
    now: () => now,
    timers: clock.timers,
    log: () => {},
    // The clock jumps hours here, with no pongs in between: keep the heartbeat out of it.
    pingIntervalMs: 100 * HOUR,
    helloTimeoutMs: 100 * HOUR,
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
    port,
    devices,
    /** How many listeners are still subscribed (onEnded, onDecided, onRevoked). */
    subscribed: () => ended.length + decided.length + revokedListeners.length,
    renewals,
    /** Moves both clocks. */
    advance(ms: number) {
      now += ms;
      clock.advance(ms);
    },
    standings,
    held,
    revoke: (device: string) => {
      for (const l of revokedListeners) l(device);
    },
    endUser: (device: string) => {
      for (const l of ended) l(device, "not_admitted");
    },
    decide: (device: string, id: string, d: { state: string; reason?: string }) => {
      for (const l of decided) l(device, id, d);
    },
  };
}

type Rig = Awaited<ReturnType<typeof rig>>;
type Frame = Record<string, unknown>;
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect(r: Rig, device: string, o: { hello?: boolean } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${r.port}/v1/device`, {
    headers: { authorization: `DPoP ${device}` },
  });
  const got: Frame[] = [];
  const closed = new Promise<number>((resolve) => ws.on("close", (code) => resolve(code)));
  ws.on("message", (data) => got.push(JSON.parse(String(data)) as Frame));
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  const until = async (pred: () => boolean) => {
    for (let i = 0; i < 200 && !pred(); i++) await tick(5);
  };
  const hello = () =>
    ws.send(JSON.stringify({ op: "hello", v: 1, device: { version: "0.1.0" }, queue: null }));
  if (o.hello !== false) {
    hello();
    await until(() => got.length > 0);
    got.shift();
  }
  let n = 0;
  return {
    ws,
    got,
    closed,
    hello,
    until,
    async ask(op: string, params: Frame = {}): Promise<Frame> {
      const id = `r${++n}`;
      ws.send(JSON.stringify({ id, op, ...params }));
      await until(() => got.some((f) => f["id"] === id));
      return got.find((f) => f["id"] === id) as Frame;
    },
    events: (name: string) => got.filter((f) => f["event"] === name),
  };
}

/** The close code, or a failure within 2 s (no waiting on the test's timeout). */
async function closeOf(c: { closed: Promise<number> }): Promise<number> {
  const code = await Promise.race([c.closed, tick(2000).then(() => -1)]);
  assert.notEqual(code, -1, "the connection was not closed");
  return code;
}

const codeOf = (f: Frame | undefined) => (f?.["error"] as { code?: string } | undefined)?.code;

describe("the token on a connection (5.10)", () => {
  // Fails if auth_expiring does not come five minutes before the token expires (and not
  // before), or the connection is not ended with token_expired when it does.
  it("auth_expiring 5 min before; token_expired at the end", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    r.advance(HOUR - AUTH_EXPIRING_MS - 1);
    await tick(20);
    assert.deepEqual(a1.events("auth_expiring"), []);
    r.advance(1);
    await a1.until(() => a1.events("auth_expiring").length > 0);
    assert.deepEqual(a1.events("auth_expiring"), [{ event: "auth_expiring" }]);
    r.advance(AUTH_EXPIRING_MS);
    assert.equal(await a1.closed, 1008);
    assert.equal(codeOf(a1.got.at(-1)), "token_expired");
  });

  // Fails if a renewal does not start the token's timers over (the old end still ending the
  // connection), or a refused one is not answered with its code and the connection ended.
  it("auth.renew: renewed, the timers start over; refused, ended", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    r.advance(HOUR - AUTH_EXPIRING_MS);
    const renewed = await a1.ask("auth.renew", { access_token: "good", dpop: "proof" });
    assert.deepEqual(renewed["result"], {});
    assert.deepEqual(r.renewals[0], {
      conn: { device: "a1" },
      params: { access_token: "good", dpop: "proof" },
    });
    r.advance(AUTH_EXPIRING_MS);
    await tick(20);
    assert.equal(a1.ws.readyState, WebSocket.OPEN, "the old end passed: still open");
    r.advance(HOUR - 2 * AUTH_EXPIRING_MS);
    await a1.until(() => a1.events("auth_expiring").length > 1);
    assert.equal(a1.events("auth_expiring").length, 2, "again before the new end");
    const refused = await a1.ask("auth.renew", { access_token: "stolen", dpop: "proof" });
    assert.equal(codeOf(refused), "bad_credential");
    assert.equal(await a1.closed, 1008);
  });
});

describe("ended by authentication (5.10)", () => {
  // Fails if a user taken off the admission list leaves the device's connection open.
  it("not admitted: the connection ends", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    r.endUser("a1");
    assert.equal(await a1.closed, 1008);
    assert.equal(codeOf(a1.got.at(-1)), "not_admitted");
  });
});

describe("proposals (5.10)", () => {
  // Fails if proposal.submit and proposal.get are not answered by authentication (its errors
  // as error replies), or proposal.decided does not reach the device that submitted it.
  it("submit, get, decided", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    const a2 = await connect(r, "a2");
    assert.deepEqual((await a1.ask("proposal.submit", { proposal: "jws" }))["result"], {
      proposal_id: "p-a1-jws",
      confirm_url: "u",
    });
    assert.deepEqual((await a1.ask("proposal.get", { proposal_id: "p1" }))["result"], {
      state: "pending",
    });
    assert.equal(codeOf(await a1.ask("proposal.get", { proposal_id: "p9" })), "not_found");
    r.decide("a1", "p1", { state: "failed", reason: "line_taken" });
    await a1.until(() => a1.events("proposal.decided").length > 0);
    assert.deepEqual(a1.events("proposal.decided"), [
      { event: "proposal.decided", proposal_id: "p1", state: "failed", reason: "line_taken" },
    ]);
    await tick(20);
    assert.deepEqual(a2.events("proposal.decided"), [], "only to the device that submitted it");
  });
});

describe("before hello (5.10: the admission list and revocation are boundaries)", () => {
  // Fails if a connection past its handshake but not yet past hello slips through a user taken
  // off the admission list, or a revocation: ended at once, or at its hello by the check made
  // again then.
  it("not admitted, or revoked, before hello: ended", async (t) => {
    const r = await rig(t);
    const waiting = await connect(r, "a1", { hello: false });
    r.endUser("a1");
    assert.equal(await closeOf(waiting), 1008);
    assert.equal(codeOf(waiting.got.at(-1)), "not_admitted");
    const revoked = await connect(r, "a2", { hello: false });
    r.revoke("a2");
    assert.equal(await closeOf(revoked), 1008);
    assert.equal(codeOf(revoked.got.at(-1)), "revoked");
    // Changed between the handshake and hello, without any event: found at hello.
    // No such device any more (null): refused as a bad credential; a standing that cannot be
    // read: only this connection ends (internal).
    for (const [standing, code] of [
      [null, "bad_credential"],
      ["throws", "internal"],
    ] as const) {
      const odd = await connect(r, `odd-${code}`, { hello: false });
      r.standings.set(`odd-${code}`, standing);
      odd.hello();
      assert.equal(await closeOf(odd), 1008);
      assert.equal(codeOf(odd.got[0]), code);
    }
    for (const code of ["not_admitted", "revoked"] as const) {
      const late = await connect(r, `late-${code}`, { hello: false });
      r.standings.set(`late-${code}`, code);
      late.hello();
      assert.equal(await closeOf(late), 1008);
      assert.equal(codeOf(late.got[0]), code, "no hello reply, the end");
    }
  });

  // Fails if auth_expiring can come before the hello reply (a token near its end when it
  // connects): the reply goes first.
  it("a token near its end: the hello reply first, then auth_expiring", async (t) => {
    const r = await rig(t);
    const c = await connect(r, "a1", { hello: false });
    r.advance(HOUR - AUTH_EXPIRING_MS + 1);
    await tick(20);
    assert.deepEqual(c.got, [], "nothing before hello");
    c.hello();
    await c.until(() => c.got.length > 0);
    // The fake clock runs what is due (auth_expiring, due at once) when it moves.
    r.advance(1);
    await c.until(() => c.got.length > 1);
    assert.equal(c.got[0]?.["ok"], true, "the hello reply first");
    assert.deepEqual(c.got[1], { event: "auth_expiring" });
  });
});

describe("refused renewal, the end (5.10)", () => {
  // Fails if a refused renewal's connection is not ended as 5.10 ends one: the reply, then the
  // error frame with id null and the code, then 1008.
  it("the reply, then the end frame with the code", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    await a1.ask("auth.renew", { access_token: "stolen", dpop: "p" });
    assert.equal(await a1.closed, 1008);
    const end = a1.got.at(-1);
    assert.equal(end?.["id"], null);
    assert.equal(codeOf(end), "bad_credential");
  });
});

describe("who the caller is (5.10)", () => {
  // Fails if renewal or proposals take the device from the request's parameters.
  it("not taken from the parameters", async (t) => {
    const r = await rig(t);
    const a1 = await connect(r, "a1");
    await a1.ask("auth.renew", { access_token: "good", dpop: "p", device: "a2" });
    assert.deepEqual((r.renewals[0] as { conn: unknown }).conn, { device: "a1" });
    const submitted = await a1.ask("proposal.submit", { proposal: "jws", device: "a2" });
    assert.deepEqual(submitted["result"], { proposal_id: "p-a1-jws", confirm_url: "u" });
    const got = await a1.ask("proposal.get", { proposal_id: "p1", device: "a2" });
    assert.deepEqual(got["result"], { state: "pending" });
  });
});

describe("requests answered later (5.10: flow control)", () => {
  // Fails if more than the limit of requests answered later may be in flight on a connection,
  // or one answered (or failed) does not give its place back.
  it("at most so many in flight; answered or failed, room again", async (t) => {
    const r = await rig(t, { laterPerConnection: 2 });
    const a1 = await connect(r, "a1");
    a1.ws.send(JSON.stringify({ id: "h1", op: "proposal.submit", proposal: "hold" }));
    a1.ws.send(JSON.stringify({ id: "h2", op: "proposal.submit", proposal: "hold" }));
    await a1.until(() => r.held.length === 2);
    assert.equal(codeOf(await a1.ask("proposal.get", { proposal_id: "p1" })), "limit_reached");
    r.held[0]?.resolve({ proposal_id: "x", confirm_url: "u" });
    await a1.until(() => a1.got.some((f) => f["id"] === "h1"));
    assert.equal((await a1.ask("proposal.get", { proposal_id: "p1" }))["ok"], true, "room again");
    r.held[1]?.reject(new ControlError("not_found", "gone"));
    await a1.until(() => a1.got.some((f) => f["id"] === "h2"));
    a1.ws.send(JSON.stringify({ id: "h3", op: "proposal.submit", proposal: "hold" }));
    await a1.until(() => r.held.length === 3);
    assert.equal(
      (await a1.ask("proposal.get", { proposal_id: "p1" }))["ok"],
      true,
      "a failed one gave its place back too",
    );
    assert.equal(a1.ws.readyState, WebSocket.OPEN, "the connection stays");
  });
});

describe("closed (5.10)", () => {
  // Fails if a closed server stays subscribed to authentication, proposals or revocations.
  it("unsubscribes from what it listened to", async (t) => {
    const r = await rig(t);
    assert.equal(r.subscribed(), 3);
    r.devices.close();
    assert.equal(r.subscribed(), 0);
  });
});
