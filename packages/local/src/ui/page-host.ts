// What every page batolin opens in the person's browser stands on: a web server on 127.0.0.1 only,
// the page's files under a random path prefix, and a one-time token exchanged for a session
// credential. What a page may ask for is its own (`api`): nothing is answered here but the files and
// the exchange, so that a page is given what it needs, from nothing up. `batolin ui` is ./server.ts.
// What is checked, in order (4.13):
//
// - `Host` must be exactly `127.0.0.1:<port>`, else 421 (DNS rebinding), with nothing of the
//   request echoed;
// - the path must be under `/<prefix>/` and one of the few names served, else 404;
// - a POST (the exchange too) and the WebSocket handshake need `Origin: http://127.0.0.1:<port>`
//   exactly; none, `null` or another is 403;
// - a request needs the credential, `Authorization: Bearer <credential>`; none or a wrong one is 403.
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

/** How long the one-time token can be exchanged (ms, initial value). */
export const TOKEN_TTL_MS = 2 * 60_000;
/** Failed exchanges in a row before the terminal is told (initial value). */
export const FAILURE_HINT = 5;
/** The largest request body taken (bytes). */
export const MAX_BODY_BYTES = 64 * 1024;
/**
 * The largest body of a request that may be `large` (bytes): a rules file's text (256 KiB, 4.14) with room for JSON's
 * escapes. Read only for a request with a session's credential.
 */
export const MAX_LARGE_BODY_BYTES = 1024 * 1024;
/** How long a refused request's body is still thrown away before the connection is cut. */
const UNREAD_MS = 500;

/** A file served under the prefix without a credential. */
export interface Asset {
  type: string;
  body: Buffer;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** What a request is answered with: `value` as JSON. */
export interface PageAnswer {
  status: number;
  value: unknown;
}

/** A refusal: `code` for the page, nothing of the request in it. */
export function refusal(status: number, code: string): PageAnswer {
  return { status, value: { ok: false, error: { code } } };
}

export interface PageHostOptions {
  /** 0: any free port. */
  port: number;
  /**
   * The name it is opened by. `localhost` for a page that asks for a passkey, which an address cannot:
   * a browser may take it for ::1 as well as for 127.0.0.1, so the port is held on both.
   */
  name?: "127.0.0.1" | "localhost";
  /** Tests only: the ports tried first, where any will do. */
  first?: number[];
  /** By name under the prefix, served without a credential; "" is the page shell. */
  assets: ReadonlyMap<string, Asset>;
  /**
   * One request (POST api) of a session (an opaque id), its body a JSON object. What the page may
   * ask for is held to here: whatever is not known is refused.
   */
  api(value: Record<string, unknown>, session: string): Promise<PageAnswer>;
  /** Which requests may be up to MAX_LARGE_BODY_BYTES; none without it. */
  large?: (value: Record<string, unknown>) => boolean;
  /**
   * A WebSocket's handshake at the name "ws", its Host and Origin checked, its credential not yet:
   * whoever takes it does. Without it there is none.
   */
  upgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  /** Every session is over: the token was used twice. */
  revoked?: () => void;
  /** A line for whoever runs this. */
  say(line: string): void;
  words: {
    reused: string;
    expired: string;
    failures(n: number): string;
    /** The page's own code failed, and why: for the terminal or the log, never the page. */
    broken(why: string): string;
  };
  /** The token is no longer usable (used or expired): the launcher file goes. */
  tokenGone?: () => void;
  now?: () => number;
  timers?: Timers;
  random?: (bytes: number) => Buffer;
  tokenTtlMs?: number;
  failureHint?: number;
}

/** How many ports are tried for one that is free on both addresses (initial value). */
const PORTS_TRIED = 10;

export const realTimers: Timers = {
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
export function cspFor(port: number, name = "127.0.0.1"): string {
  return `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' ws://${name}:${port}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`;
}

export class PageHost {
  private readonly o: PageHostOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly random: (bytes: number) => Buffer;
  private readonly tokenTtlMs: number;
  private readonly failureHint: number;
  /** One, or two for `localhost` (IPv4 and IPv6). */
  private servers: Server[] = [];
  private readonly name: string;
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

  constructor(options: PageHostOptions) {
    this.o = options;
    this.name = options.name ?? "127.0.0.1";
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? realTimers;
    this.random = options.random ?? randomBytes;
    this.tokenTtlMs = options.tokenTtlMs ?? TOKEN_TTL_MS;
    this.failureHint = options.failureHint ?? FAILURE_HINT;
    this.prefix = this.random(16).toString("base64url");
    this.token = this.random(16).toString("base64url");
    this.tokenDigest = digest(this.token);
    this.issuedAt = this.now();
  }

  private server(): Server {
    // A request without Host reaches the check below (421) rather than Node's own 400.
    const server = createServer({ requireHostHeader: false }, (req, res) => {
      this.onRequest(req, res).catch((err: unknown) => {
        this.broken(err);
        // Nothing of the error goes to the page.
        if (res.headersSent) res.destroy();
        else this.refuse(res, 500, "error");
      });
    });
    // Without one, Node takes such a request as any other: there is no name "ws" for it.
    if (this.o.upgrade !== undefined) {
      server.on("upgrade", (req, socket, head) => this.onUpgrade(req, socket, head));
    }
    // A request Node cannot parse (a header too large, a malformed line): 400 with the same
    // headers as every response, and nothing else.
    server.on("clientError", (_err, socket) => {
      if (socket.writable) this.raw(socket, 400, "bad request\n");
      else socket.destroy();
    });
    return server;
  }

  /** Listens there; resolves with the port it has, rejects as listen does (EADDRINUSE). */
  private async on(host: string, port: number): Promise<number> {
    const server = this.server();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host, port, exclusive: true }, () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.servers.push(server);
    return (server.address() as { port: number }).port;
  }

  /** The same port on ::1; false: another program has it there. Without IPv6 there is none to hold. */
  private async onIpv6(port: number): Promise<boolean> {
    try {
      await this.on("::1", port);
      return true;
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT") return true;
      if (code === "EADDRINUSE") return false;
      throw err;
    }
  }

  private async closeServers(): Promise<void> {
    const servers = this.servers;
    this.servers = [];
    for (const s of servers) s.closeAllConnections();
    await Promise.all(servers.map((s) => new Promise<void>((done) => s.close(() => done()))));
  }

  /** Listens on loopback only; resolves with the port, rejects as listen does (EADDRINUSE). */
  async listen(): Promise<number> {
    const first = [...(this.o.first ?? [])];
    for (let n = 1; ; n++) {
      this.port = await this.on("127.0.0.1", first.shift() ?? this.o.port);
      if (this.name !== "localhost" || (await this.onIpv6(this.port))) break;
      // Whoever has it on ::1 would be sent the address with its token: another port, on both.
      await this.closeServers();
      if (this.o.port !== 0 || n === PORTS_TRIED) {
        throw new Error("no port is free on both 127.0.0.1 and ::1");
      }
    }
    this.tokenTimer = this.timers.setTimeout(() => this.expire(), this.tokenTtlMs);
    return this.port;
  }

  /** The port listened on (after listen). */
  get listeningPort(): number {
    return this.port;
  }

  /** The address with the token, for the launcher file or the terminal. */
  get url(): string {
    return `http://${this.name}:${this.port}/${this.prefix}/#token=${this.token}`;
  }

  async stop(): Promise<void> {
    this.timers.clearTimeout(this.tokenTimer);
    if (this.servers.length === 0) return;
    await this.closeServers();
    this.gone();
  }

  headers(type: string, extra: OutgoingHttpHeaders = {}): OutgoingHttpHeaders {
    return {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "Content-Security-Policy": cspFor(this.port, this.name),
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
    this.json(res, status, refusal(status, code).value);
  }

  private hostOk(req: IncomingMessage): boolean {
    return req.headers.host === `${this.name}:${this.port}`;
  }

  private originOk(req: IncomingMessage): boolean {
    return req.headers.origin === `http://${this.name}:${this.port}`;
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
    const session = name === "api" ? this.bearer(req.headers.authorization) : null;
    if (name === "api" && session === null) return this.refuse(res, 403, "session");
    const large = this.o.large;
    const body = await readBody(
      req,
      session === null || large === undefined ? MAX_BODY_BYTES : MAX_LARGE_BODY_BYTES,
    );
    if (body === null) return this.refuse(res, 413, "too_large");
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch {
      return this.refuse(res, 400, "bad_request");
    }
    if (!isObject(value)) return this.refuse(res, 400, "bad_request");
    if (session === null) return this.exchange(res, value);
    if (Buffer.byteLength(body) > MAX_BODY_BYTES && large?.(value) !== true) {
      return this.refuse(res, 413, "too_large");
    }
    const answer = await this.o.api(value, session);
    return this.json(res, answer.status, answer.value);
  }

  /** POST session: the one-time token for a credential. */
  private exchange(res: ServerResponse, value: Record<string, unknown>): void {
    const given = value["token"];
    const matches = typeof given === "string" && sameSecret(given, this.tokenDigest);
    if (matches && this.tokenUsed) {
      // Used before: maybe by someone else first. Every session goes (4.13).
      this.o.say(this.o.words.reused);
      this.sessions = [];
      this.told(this.o.revoked);
      this.failed(res, "token_used");
      return;
    }
    if (!matches) {
      this.failed(res, "bad_token");
      return;
    }
    if (this.now() - this.issuedAt >= this.tokenTtlMs) {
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
    if (this.failures % this.failureHint === 0) {
      this.o.say(this.o.words.failures(this.failures));
    }
    this.refuse(res, 403, code);
  }

  private bearer(header: string | undefined): string | null {
    if (header === undefined || !header.startsWith("Bearer ")) return null;
    return this.sessionOf(header.slice("Bearer ".length));
  }

  /**
   * The session `credential` is of (its digest, hex), or null: compared with every session's, each
   * in constant time.
   */
  sessionOf(credential: string): string | null {
    const d = digest(credential);
    let found = false;
    for (const s of this.sessions) if (timingSafeEqual(d, s)) found = true;
    return found ? d.toString("hex") : null;
  }

  private expire(): void {
    if (!this.tokenUsed) this.o.say(this.o.words.expired);
    this.gone();
  }

  private gone(): void {
    if (this.tokenGoneSaid) return;
    this.tokenGoneSaid = true;
    this.told(this.o.tokenGone);
  }

  /**
   * The page's own code failed. It may run in the local process, which an error nobody takes would
   * end, with everything it does: whatever a page is asked or told is taken here.
   */
  private broken(err: unknown): void {
    this.o.say(this.o.words.broken(err instanceof Error ? err.message : String(err)));
  }

  /** Tells the page something, from a request or a timer. */
  private told(callback: (() => void) | undefined): void {
    try {
      callback?.();
    } catch (err) {
      this.broken(err);
    }
  }

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => {});
    if (!this.hostOk(req)) this.raw(socket, 421, "misdirected\n");
    else if (this.nameOf(req) !== "ws" || req.method !== "GET") {
      this.raw(socket, 404, "not found\n");
    } else if (!this.originOk(req)) this.raw(socket, 403, "origin\n");
    else {
      try {
        this.o.upgrade?.(req, socket, head);
      } catch (err) {
        this.broken(err);
        socket.destroy();
      }
    }
  }

  /** A refusal written on the raw socket (no WebSocket yet), then the socket goes. */
  raw(socket: Duplex, status: number, body: string): void {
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
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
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
