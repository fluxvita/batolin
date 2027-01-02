// batolin ui's server (4.13 `batolin ui`): every check a browser would rely on, tested without a
// browser. HTTP through node:http with the Host and Origin headers set by hand, the WebSocket
// handshake on a raw socket, frames through the ws client. The backend is a stand-in that
// records what reached it, so "refused" also means "the local process was never asked". Each
// test says what input makes it fail.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { connect as netConnect } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { WebSocket } from "ws";
import { RequestError } from "../src/client.ts";
import { uiAssets } from "../src/ui/assets.ts";
import {
  CHANGES,
  cspFor,
  FOLLOWS,
  INBOX,
  LISTED,
  MAX_BODY_BYTES,
  MAX_LARGE_BODY_BYTES,
  MAX_SOCKETS_PER_SESSION,
  READ_ONLY,
  sameSecret,
  type Timers,
  type UiBackend,
  UiServer,
  type UpstreamState,
} from "../src/ui/server.ts";

interface Call {
  op: string;
  params: Record<string, unknown>;
  line: string | null;
}

/** A backend that records every request and stream, and whose state a test sets. */
function fakeBackend() {
  const calls: Call[] = [];
  /** The session each request came in. */
  const sessions: string[] = [];
  const streams: {
    op: string;
    onEvent: (e: Record<string, unknown>) => void;
    end: (r: { reason: string }) => void;
    closed: boolean;
    updates: Record<string, unknown>[];
  }[] = [];
  let state: UpstreamState = "connected";
  const listeners = new Set<(s: UpstreamState) => void>();
  const backend: UiBackend = {
    request: async (op, params, line, session) => {
      calls.push({ op, params, line });
      sessions.push(session);
      // An error to answer with, when a test gives one.
      const refusal = params["refusal"] as { code: string; message: string } | undefined;
      if (refusal !== undefined) throw new RequestError(refusal);
      return { answered: op };
    },
    follow: async (op, params, line, onEvent) => {
      calls.push({ op, params, line });
      const refusal = params["refusal"] as { code: string; message: string } | undefined;
      if (refusal !== undefined) throw new RequestError(refusal);
      let end: (r: { reason: string }) => void = () => {};
      const ended = new Promise<{ reason: string }>((r) => {
        end = r;
      });
      const s = { op, onEvent, end, closed: false, updates: [] as Record<string, unknown>[] };
      streams.push(s);
      return {
        result: { following: op },
        ended,
        close: () => {
          s.closed = true;
        },
        // board.follow's only (4.13 update).
        ...(op === "board.follow"
          ? {
              update: async (p: Record<string, unknown>) => {
                s.updates.push(p);
              },
            }
          : {}),
      };
    },
    state: () => state,
    onState: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return {
    backend,
    calls,
    sessions,
    streams,
    setState(s: UpstreamState) {
      state = s;
      for (const l of listeners) l(s);
    },
  };
}

/** Timers run by hand: `fire(ms)` runs those set for `ms`. */
function manualTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  const timers: Timers = {
    setTimeout: (fn, ms) => {
      const id = next++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (h) => {
      pending.delete(h as number);
    },
  };
  return {
    timers,
    fire(ms: number) {
      for (const [id, p] of [...pending]) {
        if (p.ms !== ms) continue;
        pending.delete(id);
        p.fn();
      }
    },
  };
}

async function start(t: TestContext, limits: Record<string, number> = {}) {
  const fake = fakeBackend();
  const clock = { now: 1_000_000 };
  const timers = manualTimers();
  const said: string[] = [];
  let gone = 0;
  const server = new UiServer({
    port: 0,
    backend: fake.backend,
    assets: uiAssets(),
    say: (l) => said.push(l),
    tokenGone: () => {
      gone++;
    },
    now: () => clock.now,
    timers: timers.timers,
    limits,
  });
  const port = await server.listen();
  t.after(() => server.stop());
  const token = /#token=(.+)$/.exec(server.url)?.[1] as string;
  const host = `127.0.0.1:${port}`;
  const origin = `http://${host}`;
  const base = `/${server.prefix}/`;
  return {
    server,
    port,
    token,
    host,
    origin,
    base,
    fake,
    clock,
    timers,
    said,
    gone: () => gone,
  };
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

/** One HTTP request with the headers exactly as given (Host included). */
function http(
  port: number,
  o: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { ...o.headers };
    if (o.body !== undefined) headers["content-length"] = String(Buffer.byteLength(o.body));
    const req = request(
      { host: "127.0.0.1", port, method: o.method ?? "GET", path: o.path, headers, setHost: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(o.body);
  });
}

type Started = Awaited<ReturnType<typeof start>>;

/** POST under the prefix with the right Host and Origin unless replaced. */
function post(s: Started, name: string, body: unknown, headers: Record<string, string> = {}) {
  return http(s.port, {
    method: "POST",
    path: `${s.base}${name}`,
    headers: { host: s.host, origin: s.origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function session(s: Started): Promise<string> {
  const r = await post(s, "session", { token: s.token });
  assert.equal(r.status, 200, r.body);
  return JSON.parse(r.body).credential as string;
}

/** The status line of a WebSocket handshake sent by hand. */
function handshake(port: number, headers: Record<string, string>, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = netConnect(port, "127.0.0.1");
    let got = "";
    sock.on("data", (d) => {
      got += d.toString();
    });
    sock.on("close", () => resolve(got.split("\r\n")[0] ?? ""));
    sock.on("error", reject);
    const lines = [`GET ${path} HTTP/1.1`];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    sock.write(`${lines.join("\r\n")}\r\n\r\n`);
    // A 101 keeps the socket open: end it once the status line is in.
    const check = setInterval(() => {
      if (got.includes("\r\n\r\n")) {
        clearInterval(check);
        sock.destroy();
      }
    }, 5);
  });
}

function wsHeaders(s: Started, extra: Record<string, string> = {}): Record<string, string> {
  return {
    host: s.host,
    origin: s.origin,
    upgrade: "websocket",
    connection: "Upgrade",
    "sec-websocket-version": "13",
    "sec-websocket-key": Buffer.alloc(16, 7).toString("base64"),
    ...extra,
  };
}

/** A ws client with the right Origin; resolves once open. */
function openWs(s: Started) {
  const ws = new WebSocket(`ws://${s.host}${s.base}ws`, { origin: s.origin });
  const messages: Record<string, unknown>[] = [];
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  ws.on("message", (d) => messages.push(JSON.parse(d.toString())));
  const opened = new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("error", reject);
  });
  return { ws, messages, closed, opened };
}

/** Waits until `cond` holds (a few seconds at most). */
async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 3000;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const SECURITY = (port: number) => ({
  "cache-control": "no-store",
  "content-security-policy": cspFor(port),
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
});

function assertSecurityHeaders(r: Reply, port: number, what: string): void {
  for (const [k, v] of Object.entries(SECURITY(port))) {
    assert.equal(r.headers[k], v, `${what}: ${k}`);
  }
  const cors = Object.keys(r.headers).filter((k) => k.startsWith("access-control-"));
  assert.deepEqual(cors, [], `${what}: no CORS header`);
}

describe("batolin ui: Host", () => {
  // Fails if Host is not checked, or only its host part is (another port, localhost), or a
  // request without Host gets through; or the refusal echoes the Host it was sent.
  it("anything but 127.0.0.1:<port> is 421, without echoing it", async (t) => {
    const s = await start(t);
    for (const host of [
      `localhost:${s.port}`,
      `127.0.0.1:${s.port + 1}`,
      "evil.example",
      `evil.example:${s.port}`,
      "127.0.0.1",
      `[::1]:${s.port}`,
    ]) {
      for (const [method, name] of [
        ["GET", ""],
        ["GET", "app.js"],
        ["POST", "session"],
        ["POST", "api"],
      ] as const) {
        const r = await http(s.port, {
          method,
          path: `${s.base}${name}`,
          headers: { host, origin: s.origin },
          ...(method === "POST" ? { body: JSON.stringify({ token: s.token }) } : {}),
        });
        assert.equal(r.status, 421, `${host} ${method} ${name}`);
        assert.ok(!r.body.includes(host), "the Host is not echoed");
        assertSecurityHeaders(r, s.port, `421 ${host}`);
      }
      const status = await handshake(s.port, wsHeaders(s, { host }), `${s.base}ws`);
      assert.match(status, / 421 /, `ws ${host}`);
    }
    const none = await http(s.port, { path: s.base, headers: {} });
    assert.equal(none.status, 421, "no Host");
    assert.equal(s.fake.calls.length, 0);
    assert.equal(s.gone(), 0, "the token was not used");
  });
});

describe("batolin ui: Origin", () => {
  // Fails if a POST (the exchange or a request) or the WebSocket handshake goes through without
  // Origin, with `null`, or with another origin (another port, localhost, https).
  it("POST and the handshake need http://127.0.0.1:<port> exactly", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    const wrong = [
      null,
      "null",
      `http://127.0.0.1:${s.port + 1}`,
      `http://localhost:${s.port}`,
      `https://127.0.0.1:${s.port}`,
      `http://127.0.0.1:${s.port}/`,
    ];
    for (const origin of wrong) {
      const headers: Record<string, string> = { host: s.host, "content-type": "application/json" };
      if (origin !== null) headers["origin"] = origin;
      const ex = await http(s.port, {
        method: "POST",
        path: `${s.base}session`,
        headers,
        body: JSON.stringify({ token: s.token }),
      });
      assert.equal(ex.status, 403, `session, Origin ${origin}`);
      const api = await http(s.port, {
        method: "POST",
        path: `${s.base}api`,
        headers: { ...headers, authorization: `Bearer ${credential}` },
        body: JSON.stringify({ op: "line.list" }),
      });
      assert.equal(api.status, 403, `api, Origin ${origin}`);
      const h = wsHeaders(s);
      if (origin === null) delete h["origin"];
      else h["origin"] = origin;
      assert.match(await handshake(s.port, h, `${s.base}ws`), / 403 /, `ws, Origin ${origin}`);
    }
    assert.equal(s.fake.calls.length, 0, "nothing reached the local process");
    // The wrong-Origin exchanges did not count as uses of the token: none was a second use.
    assert.ok(!s.said.some((l) => l.includes("second time")));
  });
});

describe("batolin ui: the prefix", () => {
  // Fails if anything (the shell, a script, the API) is served outside the random prefix, or a
  // path under it that is not one of the files served reads anything.
  it("outside it, or an unknown name, is 404 with nothing in it", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    for (const path of [
      "/",
      "/app.js",
      `/${s.server.prefix}`,
      `/${s.server.prefix.slice(1)}/`,
      `/x${s.base}`,
      `${s.base}../app.js`,
      `${s.base}%2e%2e/`,
      `${s.base}page/app.js`,
      `${s.base}?a=1`,
      `${s.base}app.js?x`,
      `${s.base}server.ts`,
    ]) {
      const r = await http(s.port, { path, headers: { host: s.host } });
      assert.equal(r.status, 404, path);
      assert.equal(r.body, "not found\n", path);
      assertSecurityHeaders(r, s.port, `404 ${path}`);
    }
    const api = await http(s.port, {
      method: "POST",
      path: "/api",
      headers: { host: s.host, origin: s.origin, authorization: `Bearer ${credential}` },
      body: JSON.stringify({ op: "line.list" }),
    });
    assert.equal(api.status, 404);
    assert.equal(s.fake.calls.length, 0);
  });

  // Fails if the page or its files need a credential, or are served without the security
  // headers, or with a CORS header.
  it("the shell and its files without a credential, every response with the headers", async (t) => {
    const s = await start(t);
    for (const name of ["", "app.js", "boot.js", "model.js", "text.js", "app.css", "icon.svg"]) {
      const r = await http(s.port, { path: `${s.base}${name}`, headers: { host: s.host } });
      assert.equal(r.status, 200, name);
      assertSecurityHeaders(r, s.port, name || "shell");
      assert.equal(r.headers["x-content-type-options"], "nosniff");
    }
    const credential = await session(s);
    const ok = await post(s, "api", { op: "line.list" }, { authorization: `Bearer ${credential}` });
    assert.equal(ok.status, 200);
    assertSecurityHeaders(ok, s.port, "api 200");
    const refused = await post(s, "api", { op: "line.list" });
    assert.equal(refused.status, 403);
    assertSecurityHeaders(refused, s.port, "api 403");
  });

  // Fails if the CSP is not the specification's word for word (an unsafe-inline, a missing
  // directive, another port in connect-src).
  it("the CSP, word for word", () => {
    assert.equal(
      cspFor(4711),
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' ws://127.0.0.1:4711; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
  });

  // Fails if two runs share a prefix or a token, or either is shorter than 128 bits.
  it("a new prefix and token each run, 128 bits each", async (t) => {
    const a = await start(t);
    const b = await start(t);
    assert.notEqual(a.server.prefix, b.server.prefix);
    assert.notEqual(a.token, b.token);
    for (const v of [a.server.prefix, a.token]) {
      assert.ok(Buffer.from(v, "base64url").length >= 16, v);
    }
  });
});

describe("batolin ui: the token", () => {
  // Fails if a wrong token opens a session, or a right one does not.
  it("a wrong token: 403; the right one: a credential", async (t) => {
    const s = await start(t);
    for (const token of ["", "x", s.token.slice(0, -1), `${s.token}x`, s.token.toUpperCase()]) {
      if (token === s.token) continue;
      const r = await post(s, "session", { token });
      assert.equal(r.status, 403, token);
    }
    assert.equal((await post(s, "session", { token: 42 })).status, 403);
    assert.equal(s.gone(), 0);
    const credential = await session(s);
    assert.ok(Buffer.from(credential, "base64url").length >= 16);
    assert.equal(s.gone(), 1, "the launcher file goes once the token is used");
  });

  // Fails if the token can be used a second time, or a second use leaves the sessions already
  // opened working (including a WebSocket), or says nothing in the terminal.
  it("a second use: 403, every session closed, said loudly", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    const c = openWs(s);
    await c.opened;
    c.ws.send(JSON.stringify({ auth: credential }));
    await until(() => c.messages.length > 0, "ready");
    const again = await post(s, "session", { token: s.token });
    assert.equal(again.status, 403);
    assert.ok(s.said.some((l) => l.includes("WARNING") && l.includes("second time")));
    const api = await post(
      s,
      "api",
      { op: "line.list" },
      { authorization: `Bearer ${credential}` },
    );
    assert.equal(api.status, 403, "the first session is gone");
    assert.deepEqual(c.messages.at(-1), { type: "revoked" });
    assert.equal((await c.closed).code, 1008);
    // A third use is refused too.
    assert.equal((await post(s, "session", { token: s.token })).status, 403);
  });

  // Fails if the token still works at or after 2 minutes, or the expiry does not let the
  // launcher file go and tell the terminal.
  it("expired after 2 minutes", async (t) => {
    const s = await start(t);
    s.clock.now += 2 * 60_000;
    assert.equal((await post(s, "session", { token: s.token })).status, 403);
    s.timers.fire(2 * 60_000);
    assert.equal(s.gone(), 1);
    assert.ok(s.said.some((l) => l.includes("expired")));
  });

  // Fails if 5 failures in a row are not told of in the terminal, or a success does not start
  // the count again.
  it("5 failed exchanges in a row: told in the terminal", async (t) => {
    const s = await start(t);
    for (let i = 0; i < 4; i++) await post(s, "session", { token: "wrong" });
    assert.ok(!s.said.some((l) => l.includes("failed attempts")));
    await session(s);
    for (let i = 0; i < 4; i++) await post(s, "session", { token: "wrong" });
    assert.ok(!s.said.some((l) => l.includes("failed attempts")), "the success reset the count");
    await post(s, "session", { token: "wrong" });
    assert.ok(s.said.some((l) => l.includes("5 failed attempts")));
  });

  // Fails if the comparison is not of equal-length digests (timingSafeEqual throws on unequal
  // lengths), or says equal for different values.
  it("constant-time comparison, any length", () => {
    const d = createHash("sha256").update("secret").digest();
    assert.equal(sameSecret("secret", d), true);
    assert.equal(sameSecret("", d), false);
    assert.equal(sameSecret("s", d), false);
    assert.equal(sameSecret("secret-and-much-longer-than-it", d), false);
  });
});

describe("batolin ui: the lists, as the specification has them", () => {
  // Fails if a request or a stream is added to (or taken from) the forwarded lists without the
  // specification's list changing with it (4.13 "页面的接口": reading, changing this device,
  // entering; the decision inbox comes later).
  it("READ_ONLY, CHANGES and FOLLOWS, word for word", () => {
    assert.deepEqual([...READ_ONLY].sort(), [
      "account.list",
      "collaborator.list",
      "doctor",
      "hours.get",
      "line.list",
      "local.status",
      "log.query",
      "log.stats",
      "msg.get",
      "msg.sent",
      "notice.list",
      "person.inbox",
      "primary.list",
      "queue.list",
      "rules.check",
      "rules.read",
      "rules.show",
      "seat.brief",
      "seat.choices",
      "session.list",
      "status.get",
      "ui.info",
    ]);
    assert.deepEqual([...CHANGES].sort(), [
      "account.add",
      "account.remove",
      "hours.now",
      "hours.set",
      "line.describe",
      "line.use",
      "msg.publish",
      "notice.dismiss",
      "person.mark",
      "queue.drop",
      "rules.write",
      "seat.add",
      "seat.clear",
      "seat.describe",
      "seat.enter",
      "seat.handoff",
      "seat.rebind",
      "seat.remove",
      "seat.start",
      "seat.stop",
    ]);
    assert.deepEqual([...INBOX].sort(), [
      "hub.accept",
      "hub.addresses",
      "join.claim",
      "join.reject",
      "joins.list",
      "proposal.confirm",
      "proposal.reject",
      "proposal.show",
      "proposals.list",
    ]);
    assert.deepEqual([...LISTED].sort(), [...READ_ONLY, ...CHANGES, ...INBOX].sort());
    assert.deepEqual([...FOLLOWS].sort(), [
      "board.follow",
      "local.follow",
      "log.follow",
      "seat.transcript.follow",
      "status.follow",
    ]);
  });
});

describe("batolin ui: a request Node cannot parse", () => {
  // Fails if Node's own refusal of a malformed request goes out without the headers every
  // response carries (no-store, the CSP, …), or with a CORS header.
  it("400 with every response's headers", async (t) => {
    const s = await start(t);
    for (const bad of [
      "NOT A REQUEST\r\n\r\n",
      `GET / HTTP/1.1\r\nX: ${"a".repeat(20_000)}\r\n\r\n`,
    ]) {
      const reply = await new Promise<string>((resolve, reject) => {
        const sock = netConnect(s.port, "127.0.0.1");
        let got = "";
        sock.on("data", (d) => {
          got += d.toString();
        });
        sock.on("close", () => resolve(got));
        sock.on("error", reject);
        sock.write(bad);
      });
      assert.match(reply.split("\r\n")[0] ?? "", / 400 /);
      const head = reply.split("\r\n\r\n")[0]?.toLowerCase() ?? "";
      for (const [k, v] of Object.entries(SECURITY(s.port))) {
        assert.ok(head.includes(`${k}: ${v.toLowerCase()}`), `${k} in ${JSON.stringify(head)}`);
      }
      assert.ok(!head.includes("access-control-"));
    }
  });
});

describe("batolin ui: the credential and the list", () => {
  // Fails if a request without the credential, with a wrong one, or not as a Bearer, reaches
  // the local process.
  it("none, wrong, or not Bearer: 403, nothing forwarded", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    for (const authorization of [
      undefined,
      "",
      "Bearer",
      "Bearer ",
      `Bearer ${credential}x`,
      `bearer ${credential}`,
      `Basic ${credential}`,
      credential,
      `Bearer ${s.token}`,
    ]) {
      const r = await post(
        s,
        "api",
        { op: "line.list" },
        authorization === undefined ? {} : { authorization },
      );
      assert.equal(r.status, 403, String(authorization));
    }
    assert.equal(s.fake.calls.length, 0);
  });

  // Fails if a rules file as large as may be saved cannot be sent (rules.check, rules.write), or a
  // person's files (msg.publish); or
  // anything may be past its cap: another request 64 KiB, these 1 MiB, the exchange 64 KiB; or a
  // body past 64 KiB is taken from a request without the credential.
  it("the body's cap: 1 MiB for a rules file and a person's files, else 64 KiB", async (t) => {
    const s = await start(t);
    const auth = { authorization: `Bearer ${await session(s)}` };
    /** A request of `op` whose body is `bytes` long. */
    const sized = (op: string, bytes: number) => {
      const body = { op, params: { text: "" } };
      body.params.text = "x".repeat(bytes - JSON.stringify(body).length);
      return body;
    };
    const status = async (op: string, bytes: number, headers: Record<string, string>) =>
      (await post(s, "api", sized(op, bytes), headers)).status;
    for (const op of ["rules.check", "rules.write", "msg.publish"]) {
      assert.equal(await status(op, MAX_LARGE_BODY_BYTES, auth), 200, op);
      assert.equal(await status(op, MAX_LARGE_BODY_BYTES + 1, auth), 413, op);
      assert.equal(await status(op, MAX_BODY_BYTES + 1, {}), 403, op);
    }
    assert.equal(await status("line.list", MAX_BODY_BYTES, auth), 200);
    assert.equal(await status("line.list", MAX_BODY_BYTES + 1, auth), 413);
    assert.deepEqual(
      s.fake.calls.map((c) => c.op),
      ["rules.check", "rules.write", "msg.publish", "line.list"],
    );
    const exchange = { token: "x".repeat(MAX_BODY_BYTES) };
    assert.equal((await post(s, "session", exchange)).status, 413);
  });

  // Fails if a request refused before its body has come (no credential, too large) is not
  // answered at once, or the rest of its body is taken: the connection must be cut although the
  // sender goes on; or if a refusal without a body to come costs the connection.
  it("refused with its body still coming: answered, then cut", async (t) => {
    const s = await start(t);
    const auth = `Authorization: Bearer ${await session(s)}\r\n`;
    const send = async (credential: string, first: number) => {
      const total = 512 * 1024 * 1024;
      const sock = netConnect(s.port, "127.0.0.1");
      t.after(() => sock.destroy());
      sock.on("error", () => {});
      let got = "";
      sock.on("data", (d: Buffer) => {
        got += d.toString();
      });
      sock.write(
        `POST ${s.base}api HTTP/1.1\r\nHost: ${s.host}\r\nOrigin: ${s.origin}\r\n${credential}Content-Length: ${total}\r\n\r\n${"x".repeat(first)}`,
      );
      // A slow sender: a byte now and then, never the end.
      const more = setInterval(() => sock.write("x"), 20);
      const closed = await new Promise<boolean>((res) => {
        const late = setTimeout(() => res(false), 10_000);
        sock.once("close", () => {
          clearTimeout(late);
          res(true);
        });
      });
      clearInterval(more);
      return { closed, got };
    };
    const [without, large] = await Promise.all([
      send("", 10),
      send(auth, MAX_LARGE_BODY_BYTES + 1),
    ]);
    assert.match(without.got, /^HTTP\/1\.1 403 [\s\S]*Connection: close[\s\S]*"session"/i);
    assert.match(large.got, /^HTTP\/1\.1 413 [\s\S]*Connection: close[\s\S]*"too_large"/i);
    assert.deepEqual([without.closed, large.closed], [true, true]);
    const none = await fetch(`${s.origin}${s.base}nothing-here`);
    assert.equal(none.status, 404);
    assert.notEqual(none.headers.get("connection"), "close");
  });

  // Fails if widens_unseen does not bring what is to be shown and its hash, or another error
  // brings more than its code and message.
  it("an error: its code and message; widens_unseen's lines and hash too", async (t) => {
    const s = await start(t);
    const auth = { authorization: `Bearer ${await session(s)}` };
    const error = async (refusal: Record<string, unknown>) =>
      JSON.parse((await post(s, "api", { op: "rules.write", params: { refusal } }, auth)).body)
        .error;
    const unseen = { code: "widens_unseen", message: "m", widens: ["w"], widens_sha256: "h" };
    assert.deepEqual(await error({ ...unseen, more: 1 }), unseen);
    assert.deepEqual(await error({ ...unseen, code: "bad_request" }), {
      code: "bad_request",
      message: "m",
    });
  });

  // Fails if a request off the list is forwarded (an admin request, a rules push or a leave
  // the page has no business with, a stream as a request), or one on it is not.
  it("only the list is forwarded", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    const auth = { authorization: `Bearer ${credential}` };
    for (const op of [
      "local.stop",
      "rules.push",
      "rules.pull",
      "cloud.leave",
      "device.lines",
      "send",
      "status.follow",
      "log.follow",
      "LINE.LIST",
      "__proto__",
      "",
    ]) {
      const r = await post(s, "api", { op }, auth);
      assert.equal(r.status, 403, op);
    }
    assert.equal(s.fake.calls.length, 0, "nothing off the list reached the local process");
    for (const op of LISTED) {
      const r = await post(s, "api", { op, params: { seat: "dev" }, line: "ops" }, auth);
      assert.equal(r.status, 200, op);
      assert.deepEqual(JSON.parse(r.body), { ok: true, result: { answered: op } });
    }
    assert.deepEqual(
      s.fake.calls.map((c) => c.op),
      [...LISTED],
    );
    assert.deepEqual(
      s.fake.calls.find((c) => c.op === "local.status"),
      { op: "local.status", params: { seat: "dev" }, line: "ops" },
    );
    // The session each came in (the inbox counts wrong passphrases by it): the credential's digest,
    // the same for every request of it, never the credential itself.
    const ids = new Set(s.fake.sessions);
    assert.equal(ids.size, 1);
    assert.deepEqual([...ids], [createHash("sha256").update(credential).digest("hex")]);
  });

  // Fails if requests are forwarded while the local process is not connected (disconnected,
  // disabled), or the page is not told which.
  it("not connected: 503 with the state", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    s.fake.setState("disabled");
    const r = await post(s, "api", { op: "line.list" }, { authorization: `Bearer ${credential}` });
    assert.equal(r.status, 503);
    assert.deepEqual(JSON.parse(r.body), { ok: false, error: { code: "disabled" } });
    assert.equal(s.fake.calls.length, 0);
  });
});

describe("batolin ui: the WebSocket", () => {
  // Fails if a board's update frame does not reach its stream (4.13), or an update of a stream
  // that is not a board's (here status.follow) does not close the connection.
  it("update: a board's taken; another's closes the connection", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    const c = openWs(s);
    await c.opened;
    c.ws.send(JSON.stringify({ auth: credential }));
    await until(() => c.messages.length > 0, "ready");
    c.ws.send(JSON.stringify({ follow: "board.follow", id: 1, params: { lines: ["a"] } }));
    c.ws.send(JSON.stringify({ follow: "status.follow", id: 2, params: {} }));
    await until(
      () => c.messages.filter((m) => m["type"] === "following").length === 2,
      "following",
    );
    c.ws.send(JSON.stringify({ update: 1, params: { lines: ["a", "b"] } }));
    await until(() => (s.fake.streams[0]?.updates.length ?? 0) === 1, "the board's update");
    assert.deepEqual(s.fake.streams[0]?.updates, [{ lines: ["a", "b"] }]);
    c.ws.send(JSON.stringify({ update: 2, params: {} }));
    assert.equal((await c.closed).code, 1008);
  });

  // Fails if one session may keep more than MAX_SOCKETS_PER_SESSION WebSockets open (4.13), or
  // a closed one keeps counting. (A second session needs a second token, which only batolin ui
  // gives: the token is used once.)
  it("at most MAX_SOCKETS_PER_SESSION per session", async (t) => {
    const s = await start(t);
    const one = await session(s);
    const ready = async (credential: string) => {
      const c = openWs(s);
      await c.opened;
      c.ws.send(JSON.stringify({ auth: credential }));
      const end = Date.now() + 3000;
      let closed: { code: number } | null = null;
      void c.closed.then((x) => {
        closed = x;
      });
      while (c.messages.length === 0 && closed === null && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 5));
      }
      return { c, ok: c.messages[0]?.["type"] === "ready", closed: () => closed };
    };
    const open = [];
    for (let i = 0; i < MAX_SOCKETS_PER_SESSION; i++) {
      const r = await ready(one);
      assert.equal(r.ok, true, `socket ${i + 1}`);
      open.push(r.c);
    }
    const extra = await ready(one);
    assert.equal(extra.ok, false, "one more of the same session");
    assert.equal(((await extra.c.closed) as { code: number }).code, 1008);
    // One closed: room for one again.
    open[0]?.ws.close();
    await open[0]?.closed;
    await new Promise((r) => setTimeout(r, 50));
    assert.equal((await ready(one)).ok, true, "after one closed");
  });

  // Fails if a first frame that is not the credential is answered, forwarded or left open.
  it("a first frame that is not the credential: closed, nothing pushed", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    for (const first of [
      JSON.stringify({ follow: "log.follow", id: 1 }),
      JSON.stringify({ auth: "wrong" }),
      JSON.stringify({ auth: credential, follow: "log.follow" }),
      JSON.stringify(credential),
      "not json",
    ]) {
      const c = openWs(s);
      await c.opened;
      c.ws.send(first);
      assert.equal((await c.closed).code, 1008, first);
      assert.deepEqual(c.messages, [], first);
    }
    assert.equal(s.fake.calls.length, 0);
  });

  // Fails if a ping before the credential is answered instead of closing.
  it("a ping or a pong before the credential: closed, no pong sent", async (t) => {
    const s = await start(t);
    for (const send of ["ping", "pong"] as const) {
      const c = openWs(s);
      let pongs = 0;
      c.ws.on("pong", () => {
        pongs++;
      });
      await c.opened;
      c.ws[send]();
      assert.equal((await c.closed).code, 1008, send);
      assert.equal(pongs, 0, `${send}: nothing sent back`);
    }
  });

  // Fails if a connection whose client only half-closes (FIN, no close frame) is kept until the
  // timeout: its place among the 8 unauthenticated would stay taken.
  it("a half-closed connection is let go at once", async (t) => {
    const s = await start(t);
    for (let i = 0; i < 8; i++) {
      await new Promise<void>((resolve, reject) => {
        const sock = netConnect(s.port, "127.0.0.1");
        let got = "";
        sock.on("error", reject);
        sock.on("data", (d) => {
          got += d.toString();
          if (got.includes("\r\n\r\n")) {
            assert.match(got, / 101 /);
            sock.end();
            resolve();
          }
        });
        const lines = [`GET ${s.base}ws HTTP/1.1`];
        for (const [k, v] of Object.entries(wsHeaders(s))) lines.push(`${k}: ${v}`);
        sock.write(`${lines.join("\r\n")}\r\n\r\n`);
      });
    }
    let status = "";
    for (let i = 0; i < 100 && !status.includes(" 101 "); i++) {
      await new Promise((r) => setTimeout(r, 10));
      status = await handshake(s.port, wsHeaders(s), `${s.base}ws`);
    }
    assert.match(status, / 101 /, "places freed without the 5-second timer");
  });

  // Fails if a WebSocket that sends nothing stays open past 5 seconds.
  it("no credential within 5 seconds: closed", async (t) => {
    const s = await start(t);
    const c = openWs(s);
    await c.opened;
    s.timers.fire(5_000);
    assert.equal((await c.closed).code, 1008);
  });

  // Fails if more than 8 unauthenticated WebSockets can be open at once, or the count does not
  // go down when one authenticates.
  it("at most 8 unauthenticated at once", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    const open = [];
    for (let i = 0; i < 8; i++) {
      const c = openWs(s);
      await c.opened;
      open.push(c);
    }
    assert.match(await handshake(s.port, wsHeaders(s), `${s.base}ws`), / 503 /);
    const first = open[0] as ReturnType<typeof openWs>;
    first.ws.send(JSON.stringify({ auth: credential }));
    await until(() => first.messages.length > 0, "ready");
    assert.match(await handshake(s.port, wsHeaders(s), `${s.base}ws`), / 101 /);
    for (const c of open) c.ws.terminate();
  });

  // Fails if, once authenticated, a stream off the list can be followed, or a listed one does
  // not push its events, or a frame of another kind is taken.
  it("after the credential: only the listed streams", async (t) => {
    const s = await start(t);
    const credential = await session(s);
    const c = openWs(s);
    await c.opened;
    c.ws.send(JSON.stringify({ auth: credential }));
    await until(() => c.messages.length > 0, "ready");
    assert.deepEqual(c.messages[0], { type: "ready", state: "connected" });
    c.ws.send(JSON.stringify({ follow: "log.follow", id: 1, line: "ops", params: {} }));
    await until(() => s.fake.streams.length === 1, "the stream");
    s.fake.streams[0]?.onEvent({ event: "log", record: { type: "line" } });
    await until(() => c.messages.length >= 3, "the event");
    assert.deepEqual(c.messages.slice(1), [
      { type: "following", id: 1, result: { following: "log.follow" } },
      { type: "event", id: 1, event: { event: "log", record: { type: "line" } } },
    ]);
    assert.deepEqual(s.fake.calls[0], { op: "log.follow", params: {}, line: "ops" });
    c.ws.send(
      JSON.stringify({
        follow: "seat.transcript.follow",
        id: 2,
        params: {
          seat: "dev",
          refusal: {
            code: "not_available",
            message: "not served",
            reason: "not_served",
            unlisted: "dropped",
          },
        },
      }),
    );
    await until(() => c.messages.length >= 4, "the refused stream");
    assert.deepEqual(c.messages[3], {
      type: "ended",
      id: 2,
      error: { code: "not_available", message: "not served", reason: "not_served" },
    });
    s.fake.setState("disconnected");
    await until(() => c.messages.length >= 5, "the state");
    assert.deepEqual(c.messages[4], { type: "state", state: "disconnected" });
    c.ws.send(JSON.stringify({ follow: "msg.get", id: 3 }));
    assert.equal((await c.closed).code, 1008);
    assert.equal(s.fake.calls.length, 2);
    assert.equal(s.fake.streams[0]?.closed, true, "its stream closed with it");
  });

  // Fails if the handshake is taken outside the prefix or on another name.
  it("the handshake only at <prefix>/ws", async (t) => {
    const s = await start(t);
    for (const path of ["/ws", `${s.base}api`, `${s.base}`, `${s.base}ws/`]) {
      assert.match(await handshake(s.port, wsHeaders(s), path), / 404 /, path);
    }
  });
});
