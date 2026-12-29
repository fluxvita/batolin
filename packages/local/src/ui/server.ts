// batolin ui's web server (4.13 `batolin ui`): on 127.0.0.1 only, the page and its files under a
// random path prefix, a one-time token exchanged for a session credential, the browser's
// requests forwarded to the local process only from a fixed read-only list, and the live parts
// (state objects, the run log) pushed over a WebSocket. What is checked, in order:
//
// - `Host` must be exactly `127.0.0.1:<port>`, else 421 (DNS rebinding), with nothing of the
//   request echoed;
// - the path must be under `/<prefix>/` and one of the few names served, else 404;
// - a POST (the exchange too) and the WebSocket handshake need `Origin: http://127.0.0.1:<port>`
//   exactly; none, `null` or another is 403;
// - everything but the page shell, its files and the exchange needs the credential: `Authorization:
//   Bearer <credential>`, or for the WebSocket its first frame within 5 seconds; none or a wrong
//   one is 403 (or a close). At most 8 unauthenticated WebSockets at once.
//
// Every response has `Cache-Control: no-store`, the CSP, `Referrer-Policy: no-referrer` and
// `X-Frame-Options: DENY`, and no CORS header. The token and the credentials are compared in
// constant time, and live in this process's memory only. A token used a second time closes every
// session. These are a boundary against other web pages and other OS users when implemented
// correctly; not against processes of the same OS user (8.1 premise 1).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { CLOSE, completeUpgrade, upgradeProblem, type WebSocketConnection } from "../websocket.ts";

/** How long the one-time token can be exchanged (ms, initial value). */
export const TOKEN_TTL_MS = 2 * 60_000;
/** How long a WebSocket has to send the credential (ms, initial value). */
export const AUTH_TIMEOUT_MS = 5_000;
/** The unauthenticated WebSockets open at once (initial value, guardrail). */
export const MAX_UNAUTHENTICATED = 8;
/** Failed exchanges in a row before the terminal is told (initial value). */
export const FAILURE_HINT = 5;
/** The largest request body taken (bytes). */
export const MAX_BODY_BYTES = 64 * 1024;
/**
 * The largest body of LARGE_OPS (bytes): a rules file's text (256 KiB, 4.14) with room for JSON's
 * escapes. Read only for a request with a session's credential.
 */
export const MAX_LARGE_BODY_BYTES = 1024 * 1024;
/** How long a refused request's body is still thrown away before the connection is cut. */
const UNREAD_MS = 500;
/** The requests that carry a rules file's text, or a person's files (0059). */
export const LARGE_OPS: ReadonlySet<string> = new Set([
  "rules.check",
  "rules.write",
  "msg.publish",
]);
/** The streams one WebSocket may follow at once (guardrail). */
export const MAX_FOLLOWS = 16;
/** The WebSockets one session may have open at once (initial value, guardrail; 4.13). */
export const MAX_SOCKETS_PER_SESSION = 4;

/**
 * The reading requests (4.13 "页面的接口"): the local protocol's, as they are, and those this
 * process answers itself: `ui.info`, `account.list` (account ls's rows), `primary.list` (the
 * board's primary seats), `seat.choices` (what a new seat may be given) and `doctor` (doctor
 * --json's checks).
 */
export const READ_ONLY: ReadonlySet<string> = new Set([
  "ui.info",
  "local.status",
  "line.list",
  "status.get",
  // When this computer takes no work (0061): read here, and set below.
  "hours.get",
  "queue.list",
  "msg.get",
  "msg.sent",
  // What seats wrote to the person (0055), over every line.
  "person.inbox",
  // What the hub or the cloud told the person (#1004).
  "notice.list",
  "log.query",
  "log.stats",
  "rules.show",
  "rules.check",
  "rules.read",
  "account.list",
  "primary.list",
  "seat.choices",
  // The sessions a seat can be given to (0057).
  "session.list",
  "doctor",
]);

/**
 * The requests that change this device (4.13 "页面的接口"), the local protocol's as they are, and
 * `seat.enter`, this process's own: it may open a terminal running the seat's attach command,
 * taken only from the state object it reads itself (the page names a seat, never a command).
 * seat.add and seat.remove go through writeSeat: a session's limits, and only what was looked at.
 */
export const CHANGES: ReadonlySet<string> = new Set([
  "rules.write",
  "line.use",
  "hours.set",
  "hours.now",
  "account.add",
  "account.remove",
  "seat.start",
  "seat.stop",
  "seat.clear",
  "seat.enter",
  "seat.add",
  "seat.remove",
  // A seat's name and description, and its session changed: four things only (0057, rebindSeat).
  "seat.describe",
  // A line's: the page is its person's (0058). Without either of the two, it only reads.
  "line.describe",
  "seat.rebind",
  // A person's message to a seat (0042): the local process holds it to that.
  "msg.publish",
  // Taking one waiting message out of a seat's queue (#966, queueDropParams).
  "queue.drop",
  // What the person has read of what seats wrote to them.
  "person.mark",
  // Putting a hub or cloud notice away, one at a time (#1004).
  "notice.dismiss",
]);

/**
 * The decision inbox (4.13; a LAN hub's): the proposals and joins to decide, decided with a
 * proof of presence. This process's own (UiInbox), through cloud.control.
 */
export const INBOX: ReadonlySet<string> = new Set([
  "proposals.list",
  "proposal.show",
  "proposal.confirm",
  "proposal.reject",
  "joins.list",
  "join.claim",
  "join.reject",
  "hub.addresses",
  "hub.accept",
]);

/** Every request the page may make: nothing outside these is forwarded (not_listed). */
export const LISTED: ReadonlySet<string> = new Set([...READ_ONLY, ...CHANGES, ...INBOX]);

/** The streams a WebSocket may follow. */
export const FOLLOWS: ReadonlySet<string> = new Set([
  "board.follow",
  "status.follow",
  "log.follow",
  "seat.transcript.follow",
  "local.follow",
]);

export type UpstreamState = "connected" | "disconnected" | "disabled";

/** What the server forwards to: the local process, as an operator (the command's). */
export interface UiBackend {
  /**
   * One request of LISTED, its params as the page gave them, asked on `line`'s connection
   * (null: the current line's), for `session` (the page's session it came in, an opaque id).
   */
  request(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
    session: string,
  ): Promise<unknown>;
  /**
   * One stream of FOLLOWS on `line`; `onEvent` gets its events, `ended` resolves at its end.
   * board.follow's may be updated (the page's `update` frame).
   */
  follow(
    op: string,
    params: Record<string, unknown>,
    line: string | null,
    onEvent: (event: Record<string, unknown>) => void,
  ): Promise<{
    result: unknown;
    ended: Promise<{ reason: string }>;
    close(): void;
    update?(params: Record<string, unknown>): Promise<void>;
  }>;
  state(): UpstreamState;
  onState(listener: (state: UpstreamState) => void): () => void;
}

/** A file served under the prefix without a credential. */
export interface Asset {
  type: string;
  body: Buffer;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface UiServerOptions {
  /** 0: any free port. */
  port: number;
  backend: UiBackend;
  /** By name under the prefix; "" is the page shell. */
  assets: ReadonlyMap<string, Asset>;
  /** A line for the terminal. */
  say(line: string): void;
  /** The token is no longer usable (used or expired): the launcher file goes. */
  tokenGone?: () => void;
  now?: () => number;
  timers?: Timers;
  random?: (bytes: number) => Buffer;
  limits?: Partial<{
    tokenTtlMs: number;
    authTimeoutMs: number;
    maxUnauthenticated: number;
    failureHint: number;
  }>;
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

/** sha256 of a string: what the constant-time comparisons compare (equal lengths always). */
function digest(s: string): Buffer {
  return createHash("sha256").update(s, "utf8").digest();
}

/** Whether `given` is `expected`, in time that does not depend on where they differ. */
export function sameSecret(given: string, expected: Buffer): boolean {
  return timingSafeEqual(digest(given), expected);
}

/** The Content-Security-Policy for a port (4.13, word for word). */
export function cspFor(port: number): string {
  return `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' ws://127.0.0.1:${port}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

interface Socketed {
  conn: WebSocketConnection;
  authed: boolean;
  timer: unknown;
  follows: Map<
    number,
    { close(): void; update?(params: Record<string, unknown>): Promise<void> } | null
  >;
  /** The session it authenticated as (its credential's digest, hex); null before. */
  session: string | null;
}

export class UiServer {
  private readonly o: UiServerOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly random: (bytes: number) => Buffer;
  private readonly limits: {
    tokenTtlMs: number;
    authTimeoutMs: number;
    maxUnauthenticated: number;
    failureHint: number;
  };
  private server: Server | null = null;
  private port = 0;
  /** The random path segment everything is under. */
  readonly prefix: string;
  private readonly token: string;
  private readonly tokenDigest: Buffer;
  private readonly issuedAt: number;
  private tokenUsed = false;
  private tokenGoneSaid = false;
  private tokenTimer: unknown = null;
  /** The sessions' credentials, as digests. */
  private sessions: Buffer[] = [];
  private failures = 0;
  private readonly sockets = new Set<Socketed>();
  private unauthenticated = 0;
  private stopState: (() => void) | null = null;

  constructor(options: UiServerOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? realTimers;
    this.random = options.random ?? randomBytes;
    this.limits = {
      tokenTtlMs: options.limits?.tokenTtlMs ?? TOKEN_TTL_MS,
      authTimeoutMs: options.limits?.authTimeoutMs ?? AUTH_TIMEOUT_MS,
      maxUnauthenticated: options.limits?.maxUnauthenticated ?? MAX_UNAUTHENTICATED,
      failureHint: options.limits?.failureHint ?? FAILURE_HINT,
    };
    this.prefix = this.random(16).toString("base64url");
    this.token = this.random(16).toString("base64url");
    this.tokenDigest = digest(this.token);
    this.issuedAt = this.now();
  }

  /** Listens on 127.0.0.1; resolves with the port, rejects as listen does (EADDRINUSE). */
  async listen(): Promise<number> {
    // A request without Host reaches the check below (421) rather than Node's own 400.
    const server = createServer({ requireHostHeader: false }, (req, res) => {
      void this.onRequest(req, res);
    });
    server.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket, head));
    // A request Node cannot parse (a header too large, a malformed line): 400 with the same
    // headers as every response, and nothing else.
    server.on("clientError", (_err, socket) => {
      if (socket.writable) this.raw(socket, 400, "bad request\n");
      else socket.destroy();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port: this.o.port, exclusive: true }, () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.server = server;
    this.port = (server.address() as { port: number }).port;
    this.tokenTimer = this.timers.setTimeout(() => this.expire(), this.limits.tokenTtlMs);
    this.stopState = this.o.backend.onState((state) => {
      for (const s of this.sockets) if (s.authed) this.push(s, { type: "state", state });
    });
    return this.port;
  }

  /** The port listened on (after listen). */
  get listeningPort(): number {
    return this.port;
  }

  /** The address with the token, for the launcher file or the terminal. */
  get url(): string {
    return `http://127.0.0.1:${this.port}/${this.prefix}/#token=${this.token}`;
  }

  async stop(): Promise<void> {
    this.timers.clearTimeout(this.tokenTimer);
    this.stopState?.();
    for (const s of [...this.sockets]) this.drop(s, CLOSE.normal, "batolin ui stopped");
    const server = this.server;
    this.server = null;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    this.gone();
  }

  // --- HTTP ---------------------------------------------------------------------------------

  private headers(type: string, extra: OutgoingHttpHeaders = {}): OutgoingHttpHeaders {
    return {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "Content-Security-Policy": cspFor(this.port),
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    };
  }

  private send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
    const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
    const length = { "Content-Length": bytes.length };
    if (status < 400 || !bodyToCome(res.req)) {
      res.writeHead(status, this.headers(type, length));
      res.end(bytes);
      return;
    }
    // Refused before its body was all here: the rest is not taken. Answered whole now, but cut
    // only a little later: closed with data unread, the answer would be lost to the page.
    res.writeHead(status, this.headers(type, { ...length, Connection: "close" }));
    res.write(bytes);
    const cut = () => {
      clearTimeout(timer);
      res.end();
    };
    const timer = setTimeout(cut, UNREAD_MS);
    res.req.once("end", cut).once("close", cut).resume();
  }

  private json(res: ServerResponse, status: number, value: unknown): void {
    this.send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
  }

  /** A refusal: `code` for the page, nothing of the request in it. */
  private refuse(res: ServerResponse, status: number, code: string): void {
    this.json(res, status, { ok: false, error: { code } });
  }

  private hostOk(req: IncomingMessage): boolean {
    return req.headers.host === `127.0.0.1:${this.port}`;
  }

  private originOk(req: IncomingMessage): boolean {
    return req.headers.origin === `http://127.0.0.1:${this.port}`;
  }

  /** The name under the prefix, or null when the path is not under it. */
  private nameOf(req: IncomingMessage): string | null {
    const base = `/${this.prefix}/`;
    const url = req.url ?? "";
    return url.startsWith(base) ? url.slice(base.length) : null;
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.hostOk(req)) return this.send(res, 421, "text/plain; charset=utf-8", "misdirected\n");
    const name = this.nameOf(req);
    if (name === null) return this.send(res, 404, "text/plain; charset=utf-8", "not found\n");
    if (req.method === "GET" || req.method === "HEAD") {
      const asset = this.o.assets.get(name);
      if (asset === undefined)
        return this.send(res, 404, "text/plain; charset=utf-8", "not found\n");
      return this.send(res, 200, asset.type, asset.body);
    }
    if (req.method !== "POST") {
      return this.send(res, 405, "text/plain; charset=utf-8", "method not allowed\n");
    }
    if (name !== "session" && name !== "api") {
      return this.send(res, 404, "text/plain; charset=utf-8", "not found\n");
    }
    if (!this.originOk(req)) return this.refuse(res, 403, "origin");
    // The credential before the body: only a session's request may send a large one.
    const session = name === "api" ? this.sessionOf(req.headers.authorization) : null;
    if (name === "api" && session === null) return this.refuse(res, 403, "session");
    const body = await readBody(req, session === null ? MAX_BODY_BYTES : MAX_LARGE_BODY_BYTES);
    if (body === null) return this.refuse(res, 413, "too_large");
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return this.refuse(res, 400, "bad_request");
    }
    if (!isObject(value)) return this.refuse(res, 400, "bad_request");
    if (session === null) return this.exchange(res, value);
    if (Buffer.byteLength(body) > MAX_BODY_BYTES && !LARGE_OPS.has(String(value["op"]))) {
      return this.refuse(res, 413, "too_large");
    }
    return this.api(res, value, session);
  }

  /** POST session: the one-time token for a credential. */
  private exchange(res: ServerResponse, value: Record<string, unknown>): void {
    const given = value["token"];
    const matches = typeof given === "string" && sameSecret(given, this.tokenDigest);
    if (matches && this.tokenUsed) {
      // Used before: maybe by someone else first. Every session goes (4.13).
      this.o.say(
        "batolin ui: WARNING: the one-time link was used a second time; someone else may have used it first. Every session is closed: run batolin ui again for a new link.",
      );
      this.revokeAll();
      this.failed(res, "token_used");
      return;
    }
    if (!matches) {
      this.failed(res, "bad_token");
      return;
    }
    if (this.now() - this.issuedAt >= this.limits.tokenTtlMs) {
      this.failed(res, "expired");
      return;
    }
    this.tokenUsed = true;
    this.failures = 0;
    this.gone();
    const credential = this.random(16).toString("base64url");
    this.sessions.push(digest(credential));
    this.json(res, 200, { ok: true, credential });
  }

  private failed(res: ServerResponse, code: string): void {
    this.failures++;
    if (this.failures % this.limits.failureHint === 0) {
      this.o.say(
        `batolin ui: ${this.failures} failed attempts in a row to open a session; something other than your browser may be trying this address`,
      );
    }
    this.refuse(res, 403, code);
  }

  /** The session a request's credential is of (as the WebSocket's: its digest), or null. */
  private sessionOf(header: string | undefined): string | null {
    if (header === undefined || !header.startsWith("Bearer ")) return null;
    const credential = header.slice("Bearer ".length);
    return this.validCredential(credential) ? digest(credential).toString("hex") : null;
  }

  /** Compared with every session's, each in constant time. */
  private validCredential(given: string): boolean {
    const d = digest(given);
    let found = false;
    for (const s of this.sessions) if (timingSafeEqual(d, s)) found = true;
    return found;
  }

  private async api(
    res: ServerResponse,
    value: Record<string, unknown>,
    session: string,
  ): Promise<void> {
    const op = value["op"];
    const params = value["params"] ?? {};
    const line = value["line"] ?? null;
    if (typeof op !== "string" || !LISTED.has(op)) return this.refuse(res, 403, "not_listed");
    if (!isObject(params) || (line !== null && typeof line !== "string")) {
      return this.refuse(res, 400, "bad_request");
    }
    const state = this.o.backend.state();
    if (state !== "connected") return this.refuse(res, 503, state);
    try {
      const result = await this.o.backend.request(op, params, line, session);
      this.json(res, 200, { ok: true, result });
    } catch (err) {
      this.json(res, 200, { ok: false, error: errorOf(err) });
    }
  }

  private expire(): void {
    if (!this.tokenUsed) {
      this.o.say("batolin ui: the link expired unused; run batolin ui again for a new one");
    }
    this.gone();
  }

  private gone(): void {
    if (this.tokenGoneSaid) return;
    this.tokenGoneSaid = true;
    this.o.tokenGone?.();
  }

  private revokeAll(): void {
    this.sessions = [];
    for (const s of [...this.sockets]) {
      if (!s.authed) continue;
      this.push(s, { type: "revoked" });
      this.drop(s, CLOSE.policy, "revoked");
    }
  }

  // --- WebSocket -----------------------------------------------------------------------------

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => {});
    if (!this.hostOk(req)) {
      this.raw(socket, 421, "misdirected\n");
      return;
    }
    if (this.nameOf(req) !== "ws" || req.method !== "GET") {
      this.raw(socket, 404, "not found\n");
      return;
    }
    if (!this.originOk(req)) {
      this.raw(socket, 403, "origin\n");
      return;
    }
    if (upgradeProblem(req) !== null) {
      this.raw(socket, 400, "bad handshake\n");
      return;
    }
    if (this.unauthenticated >= this.limits.maxUnauthenticated) {
      this.raw(socket, 503, "too many connections\n");
      return;
    }
    const s: Socketed = {
      conn: null as unknown as WebSocketConnection,
      authed: false,
      timer: null,
      follows: new Map(),
      session: null,
    };
    const conn = completeUpgrade(
      req,
      socket,
      {
        maxMessageBytes: MAX_BODY_BYTES,
        // Before the credential only a text frame is taken: a ping (not answered), a pong, a
        // close or anything else ends the connection, nothing pushed (4.13).
        accepts: (opcode) => s.authed || opcode === 0x1 || opcode === 0x0,
        handlers: {
          message: (text) => this.onFrame(s, text),
          ping: () => {},
          close: () => this.forget(s),
        },
      },
      { "Cache-Control": "no-store" },
    );
    // The peer ended its side meanwhile: nothing is recorded.
    if (conn === null) return;
    s.conn = conn;
    this.sockets.add(s);
    this.unauthenticated++;
    s.timer = this.timers.setTimeout(() => {
      if (!s.authed) this.drop(s, CLOSE.policy, "not authenticated");
    }, this.limits.authTimeoutMs);
    s.conn.start(head);
  }

  /** A refusal written on the raw socket (no WebSocket yet), then the socket goes. */
  private raw(socket: Duplex, status: number, body: string): void {
    const reason =
      {
        400: "Bad Request",
        403: "Forbidden",
        404: "Not Found",
        421: "Misdirected Request",
        503: "Service Unavailable",
      }[status] ?? "Error";
    const headers = this.headers("text/plain; charset=utf-8", {
      "Content-Length": Buffer.byteLength(body),
      Connection: "close",
    });
    const lines = [`HTTP/1.1 ${status} ${reason}`];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${String(v)}`);
    socket.end(`${lines.join("\r\n")}\r\n\r\n${body}`);
    socket.destroy();
  }

  private onFrame(s: Socketed, text: string): void {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = null;
    }
    if (!s.authed) {
      // The first frame is the credential, and nothing else is taken before it (4.13).
      const credential = isObject(value) ? value["auth"] : undefined;
      if (
        typeof credential !== "string" ||
        Object.keys(value as object).length !== 1 ||
        !this.validCredential(credential)
      ) {
        this.drop(s, CLOSE.policy, "not authenticated");
        return;
      }
      // At most MAX_SOCKETS_PER_SESSION per session (4.13): the session is known only now, from
      // its credential, so one more is closed here rather than refused at the handshake.
      const session = digest(credential).toString("hex");
      let open = 0;
      for (const other of this.sockets) if (other.session === session) open++;
      if (open >= MAX_SOCKETS_PER_SESSION) {
        this.drop(s, CLOSE.policy, "too many connections for this session");
        return;
      }
      s.session = session;
      s.authed = true;
      this.unauthenticated--;
      this.timers.clearTimeout(s.timer);
      this.push(s, { type: "ready", state: this.o.backend.state() });
      return;
    }
    if (!isObject(value)) {
      this.drop(s, CLOSE.policy, "not understood");
      return;
    }
    if (typeof value["follow"] === "string") return void this.follow(s, value);
    if (typeof value["unfollow"] === "number") {
      const id = value["unfollow"];
      s.follows.get(id)?.close();
      s.follows.delete(id);
      return;
    }
    // board.follow's lines changed (4.13): only a board's stream takes it; anything else closes.
    if (typeof value["update"] === "number") {
      const id = value["update"];
      const stream = s.follows.get(id);
      const params = value["params"] ?? {};
      if (stream?.update === undefined || !isObject(params)) {
        this.drop(s, CLOSE.policy, "update is a board's");
        return;
      }
      void stream.update(params).catch((err: unknown) => {
        if (s.follows.get(id) !== stream) return;
        s.follows.delete(id);
        stream.close();
        this.push(s, { type: "ended", id, error: errorOf(err) });
      });
      return;
    }
    this.drop(s, CLOSE.policy, "not understood");
  }

  private async follow(s: Socketed, value: Record<string, unknown>): Promise<void> {
    const op = value["follow"] as string;
    const id = value["id"];
    const params = value["params"] ?? {};
    const line = value["line"] ?? null;
    if (
      !FOLLOWS.has(op) ||
      !Number.isSafeInteger(id) ||
      !isObject(params) ||
      (line !== null && typeof line !== "string")
    ) {
      return this.drop(s, CLOSE.policy, "not a stream this page may follow");
    }
    const n = id as number;
    if (s.follows.has(n)) return this.drop(s, CLOSE.policy, "id in use");
    if (s.follows.size >= MAX_FOLLOWS) {
      this.push(s, { type: "ended", id: n, error: { code: "too_many" } });
      return;
    }
    if (this.o.backend.state() !== "connected") {
      this.push(s, { type: "ended", id: n, error: { code: this.o.backend.state() } });
      return;
    }
    s.follows.set(n, null);
    try {
      const stream = await this.o.backend.follow(op, params, line, (event) =>
        this.push(s, { type: "event", id: n, event }),
      );
      if (!s.follows.has(n) || !this.sockets.has(s)) {
        stream.close();
        return;
      }
      s.follows.set(n, stream);
      this.push(s, { type: "following", id: n, result: stream.result });
      void stream.ended.then(({ reason }) => {
        if (s.follows.get(n) !== stream) return;
        s.follows.delete(n);
        this.push(s, { type: "ended", id: n, reason });
      });
    } catch (err) {
      s.follows.delete(n);
      this.push(s, { type: "ended", id: n, error: errorOf(err) });
    }
  }

  private push(s: Socketed, value: unknown): void {
    if (!s.conn.closed) s.conn.send(JSON.stringify(value));
  }

  private drop(s: Socketed, code: number, reason: string): void {
    s.conn.close(code, reason);
    this.forget(s);
  }

  private forget(s: Socketed): void {
    if (!this.sockets.delete(s)) return;
    this.timers.clearTimeout(s.timer);
    if (!s.authed) this.unauthenticated--;
    for (const f of s.follows.values()) f?.close();
    s.follows.clear();
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * An error as the page gets it: the local process's code, message and reason (if any), nothing
 * else; and for this process's own widens_unseen, what is to be shown and its hash (4.13).
 */
function errorOf(err: unknown): { code: string; message: string; [field: string]: unknown } {
  const e = err as { code?: unknown; message?: unknown; details?: Record<string, unknown> };
  const reason = e?.details?.["reason"];
  return {
    code: typeof e?.code === "string" ? e.code : "error",
    message: typeof e?.message === "string" ? e.message : String(err),
    ...(typeof reason === "string" ? { reason } : {}),
    ...(e?.code === "widens_unseen"
      ? { widens: e.details?.["widens"], widens_sha256: e.details?.["widens_sha256"] }
      : {}),
  };
}

/** Whether some of `req`'s body has not come yet. */
function bodyToCome(req: IncomingMessage): boolean {
  const none = (req.headers["content-length"] ?? "0") === "0";
  return !req.complete && !(none && req.headers["transfer-encoding"] === undefined);
}

/** The body as UTF-8, or null past `max` bytes. */
function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on("data", (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > max) {
        over = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!over) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", () => resolve(null));
  });
}
