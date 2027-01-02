// batolin ui's web server (4.13 `batolin ui`): on 127.0.0.1 only, the page and its files under a
// random path prefix, a one-time token exchanged for a session credential, the browser's
// requests forwarded to the local process only from a fixed read-only list, and the live parts
// (state objects, the run log) pushed over a WebSocket. What it stands on, the checks of every
// request (`Host`, the path, `Origin`, the credential), the token and the headers of every response,
// is ./page-host.ts's. Of the WebSocket, here: its first frame is the credential, within 5 seconds,
// else it is closed; at most 8 unauthenticated ones at once.

import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { CLOSE, completeUpgrade, upgradeProblem, type WebSocketConnection } from "../websocket.ts";
import {
  type Asset,
  isObject,
  MAX_BODY_BYTES,
  type PageAnswer,
  PageHost,
  realTimers,
  refusal,
  type Timers,
} from "./page-host.ts";

export {
  type Asset,
  cspFor,
  FAILURE_HINT,
  MAX_BODY_BYTES,
  MAX_LARGE_BODY_BYTES,
  sameSecret,
  type Timers,
  TOKEN_TTL_MS,
} from "./page-host.ts";

/** How long a WebSocket has to send the credential (ms, initial value). */
export const AUTH_TIMEOUT_MS = 5_000;
/** The unauthenticated WebSockets open at once (initial value, guardrail). */
export const MAX_UNAUTHENTICATED = 8;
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
  // Who takes part in a line, with a seat or without (#705).
  "collaborator.list",
  // What the hub or the cloud told the person (#1004).
  "notice.list",
  "log.query",
  "log.stats",
  "rules.show",
  "rules.check",
  "rules.read",
  "account.list",
  "primary.list",
  "seat.brief",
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
  "seat.handoff",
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
  private readonly timers: Timers;
  private readonly limits: { authTimeoutMs: number; maxUnauthenticated: number };
  private readonly host: PageHost;
  private readonly sockets = new Set<Socketed>();
  private unauthenticated = 0;
  private stopState: (() => void) | null = null;

  constructor(options: UiServerOptions) {
    this.o = options;
    this.timers = options.timers ?? realTimers;
    this.limits = {
      authTimeoutMs: options.limits?.authTimeoutMs ?? AUTH_TIMEOUT_MS,
      maxUnauthenticated: options.limits?.maxUnauthenticated ?? MAX_UNAUTHENTICATED,
    };
    const { tokenTtlMs, failureHint } = options.limits ?? {};
    this.host = new PageHost({
      port: options.port,
      assets: options.assets,
      say: options.say,
      words: {
        reused:
          "batolin ui: WARNING: the one-time link was used a second time; someone else may have used it first. Every session is closed: run batolin ui again for a new link.",
        failures: (n) =>
          `batolin ui: ${n} failed attempts in a row to open a session; something other than your browser may be trying this address`,
        broken: (why) => `batolin ui: a request failed: ${why}`,
        expired: "batolin ui: the link expired unused; run batolin ui again for a new one",
      },
      api: (value, session) => this.api(value, session),
      large: (value) => LARGE_OPS.has(String(value["op"])),
      revoked: () => this.revoked(),
      upgrade: (req, socket, head) => this.onUpgrade(req, socket, head),
      ...(options.tokenGone === undefined ? {} : { tokenGone: options.tokenGone }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.random === undefined ? {} : { random: options.random }),
      timers: this.timers,
      ...(tokenTtlMs === undefined ? {} : { tokenTtlMs }),
      ...(failureHint === undefined ? {} : { failureHint }),
    });
  }

  /** The random path segment everything is under. */
  get prefix(): string {
    return this.host.prefix;
  }

  /** Listens on 127.0.0.1; resolves with the port, rejects as listen does (EADDRINUSE). */
  async listen(): Promise<number> {
    const port = await this.host.listen();
    this.stopState = this.o.backend.onState((state) => {
      for (const s of this.sockets) if (s.authed) this.push(s, { type: "state", state });
    });
    return port;
  }

  /** The port listened on (after listen). */
  get listeningPort(): number {
    return this.host.listeningPort;
  }

  /** The address with the token, for the launcher file or the terminal. */
  get url(): string {
    return this.host.url;
  }

  async stop(): Promise<void> {
    this.stopState?.();
    for (const s of [...this.sockets]) this.drop(s, CLOSE.normal, "batolin ui stopped");
    await this.host.stop();
  }

  private async api(value: Record<string, unknown>, session: string): Promise<PageAnswer> {
    const op = value["op"];
    const params = value["params"] ?? {};
    const line = value["line"] ?? null;
    if (typeof op !== "string" || !LISTED.has(op)) return refusal(403, "not_listed");
    if (!isObject(params) || (line !== null && typeof line !== "string")) {
      return refusal(400, "bad_request");
    }
    const state = this.o.backend.state();
    if (state !== "connected") return refusal(503, state);
    try {
      const result = await this.o.backend.request(op, params, line, session);
      return { status: 200, value: { ok: true, result } };
    } catch (err) {
      return { status: 200, value: { ok: false, error: errorOf(err) } };
    }
  }

  /** The token was used twice: every session is over (4.13). */
  private revoked(): void {
    for (const s of [...this.sockets]) {
      if (!s.authed) continue;
      this.push(s, { type: "revoked" });
      this.drop(s, CLOSE.policy, "revoked");
    }
  }

  // --- WebSocket -----------------------------------------------------------------------------

  private onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    // Its Host, path and Origin are checked by then (PageHost).
    if (upgradeProblem(req) !== null) {
      this.host.raw(socket, 400, "bad handshake\n");
      return;
    }
    if (this.unauthenticated >= this.limits.maxUnauthenticated) {
      this.host.raw(socket, 503, "too many connections\n");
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
      const session = typeof credential === "string" ? this.host.sessionOf(credential) : null;
      if (
        typeof credential !== "string" ||
        Object.keys(value as object).length !== 1 ||
        session === null
      ) {
        this.drop(s, CLOSE.policy, "not authenticated");
        return;
      }
      // At most MAX_SOCKETS_PER_SESSION per session (4.13): the session is known only now, from
      // its credential, so one more is closed here rather than refused at the handshake.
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
