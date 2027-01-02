// The device's connection to the cloud (5.10 "连接"): a token, the handshake, hello, requests
// and events on one WebSocket, kept up across sleeps and networks, and what the cloud's end
// codes mean for it.
//
// - A token is had by renewing with the device key (token-client.ts) when there is none or it
//   has less than RENEW_AHEAD_MS left; on `auth_expiring` it is renewed and handed over with
//   `auth.renew` on the open connection.
// - The handshake carries `Authorization: DPoP <token>` and a proof for GET on the connection's
//   address with the token's ath. A 401 says why (batolin_error): token_expired drops the token
//   and tries again at once; revoked, reregister_required and not_admitted are the states of the
//   same names; anything else is a failure to back off from.
// - The first frame is hello, with the queue position the caller keeps (5.10 "中继队列").
// - A request has REQUEST_TIMEOUT_MS for its reply, and no ping for PING_TIMEOUT_MS means the
//   connection is gone (a lid closed and opened can leave one that looks open): either way the
//   connection is dropped and made again at once. hello with no reply in time is backed off
//   from instead.
// - Failures back off from BACKOFF_FIRST_MS, doubling up to BACKOFF_MAX_MS (the jitter and a
//   Retry-After included), with jitter; a hello taken, wake() or connectNow() resets it.
// - wake() (waking up, a network change) connects again at once unless stopped; connectNow()
//   (`batolin device connect`) also out of the stopped states.
// - The cloud ends a connection with an error frame whose id is null, then closes it (this side
//   closes it too). replaced: stopped until connectNow() (5.10: only `batolin device connect`
//   or the next start; a connection this side already gave up on is never listened to, so its
//   `replaced` is ignored). revoked and reregister_required: stopped likewise. not_admitted:
//   renewing is tried again with the back-off, since the user may be put back on the list (5.10
//   "人那一侧"). token_expired: renewed and connected again at once, unless the token was
//   renewed for that very connection (then backed off from: no loop on a token refused again).
//   Anything else: backed off from.
// - Nothing that throws (the renewal, the dialling, a caller's callback) escapes: it is logged,
//   and a connection being made is backed off from.
//
// What the connection is for (sync, names, messages, status, notices) is the caller's: it gets
// hello's reply and the events, and makes requests.

import { ENVELOPE_VERSIONS, PERSON_ENVELOPE } from "@fluxvita/batolin-protocol/message.ts";
import { PARTS_ENVELOPE } from "@fluxvita/batolin-protocol/parts.ts";
import type { DeviceKey } from "../device-key.ts";
import { hubSchema } from "../hub/lan/hub-schema.ts";

/** The rules versions this device acts on, reported in hello (5.10 rules_versions). */
export const DEVICE_RULES_VERSIONS: readonly number[] = [1, 2, 3, 4];

import type { CloudAddress } from "./address.ts";
import type { HubOp, Incoming, Outgoing } from "./line-names.ts";
import type { LastFailure } from "./local-network.ts";
import { dpopProof } from "./proofs.ts";
import type { AccessToken, RenewResult } from "./token-client.ts";
import type { Closed, DialOptions, DialResult, Handlers } from "./websocket.ts";

/** A token with less than this left is renewed before connecting (auth_expiring comes at 5). */
export const RENEW_AHEAD_MS = 5 * 60 * 1000;
/** 5.10: a request with no reply in 30 s means the connection is gone. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** 5.10: no ping in 75 s means the connection is gone. */
export const PING_TIMEOUT_MS = 75_000;
/** 5.10: the back-off, 1 s doubling up to 5 minutes, with jitter. */
export const BACKOFF_FIRST_MS = 1_000;
export const BACKOFF_MAX_MS = 5 * 60 * 1000;
/** A LAN hub's (5.11: initial value 60 s): one on the same network comes back sooner. */
export const LAN_BACKOFF_MAX_MS = 60 * 1000;
/** After auth_expiring, a failed renewal is tried again from 10 s, up to a minute apart. */
export const RENEW_RETRY_FIRST_MS = 10_000;
export const RENEW_RETRY_MAX_MS = 60_000;

/** The connection's state as `local.status` reports it (4.14), less `none` (no cloud.json). */
export type ConnectionState =
  | "connecting"
  | "connected"
  | "offline"
  | "replaced"
  | "revoked"
  | "reregister_required"
  | "not_admitted";

/** End codes that stop the connection until connectNow(). */
const STOPPING = new Set<string>(["replaced", "revoked", "reregister_required"]);

export interface ConnectionTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const REAL_TIMERS: ConnectionTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

/** The part of a WebSocketClient the connection uses. */
export interface Socket {
  /** This machine's address the connection goes from (WebSocketClient); null: not known. */
  readonly localAddress?: string | null;
  send(text: string): boolean;
  close(code?: number, reason?: string): void;
}

export interface ConnectionOptions {
  key: DeviceKey;
  address: CloudAddress;
  /** The local process's version, for hello. */
  version: string;
  renew(): Promise<RenewResult>;
  dial(o: DialOptions): Promise<DialResult>;
  /** Tests only: where dial() connects (see DialOptions.connect). */
  connect?: DialOptions["connect"];
  /** A LAN hub's pinned certificate: every dial takes these TLS options (4.15, 5.11). */
  tls?: DialOptions["tls"];
  /** The relay queue position last acknowledged (hello's `queue`), or null. */
  queue(): { id: string; seq: number } | null;
  /** hello's reply (its top-level fields), once per connection. */
  onHello(reply: Incoming): void;
  /** A frame that is neither a reply nor auth_expiring: events, stream events. */
  onEvent(frame: Incoming): void;
  onState(state: ConnectionState): void;
  log(line: string): void;
  now?: () => number;
  timers?: ConnectionTimers;
  random?: () => number;
  /** The most the back-off waits (BACKOFF_MAX_MS by default; a LAN hub's is shorter). */
  backoffMaxMs?: number;
  /** The token client's clock difference (TokenClient.skew), handed on by skew(). */
  skew?: () => number | null;
}

/** A request failed without a reply: the connection went, or the reply took too long. */
export class ConnectionLost extends Error {
  /**
   * Why: not connected (nothing was sent); no reply in time, or the connection went, after it
   * was sent (the cloud may or may not have carried it out).
   */
  readonly why: "not_connected" | "no_reply" | "gone";
  constructor(message: string, why: ConnectionLost["why"] = "gone") {
    super(message);
    this.why = why;
  }
}

interface Pending {
  resolve(frame: Record<string, unknown>): void;
  reject(err: Error): void;
  timer: unknown;
}

/** One live WebSocket and what goes with it; a new one for every connection made. */
interface Link {
  socket: Socket | null;
  /** The end code of the cloud's error frame (id null), when one came. */
  endCode: string | null;
  helloDone: boolean;
  /** hello's reply has REQUEST_TIMEOUT_MS to come. */
  helloTimer: unknown;
  /** The token this link was made with was renewed for it (a token_expired then backs off). */
  freshToken: boolean;
  /** A renewal tried again after auth_expiring, while the old token lasts. */
  renewTimer: unknown;
  pingTimer: unknown;
  gone: boolean;
  /** When its renewal, or then its handshake, was begun. */
  stepAt: number;
}

export class CloudConnection {
  private readonly o: ConnectionOptions;
  private readonly now: () => number;
  private readonly timers: ConnectionTimers;
  private readonly random: () => number;
  private token: AccessToken | null = null;
  private link: Link | null = null;
  private stateNow: ConnectionState = "offline";
  private running = false;
  private backoff = BACKOFF_FIRST_MS;
  /** The most the back-off waits (BACKOFF_MAX_MS; LAN_BACKOFF_MAX_MS for a LAN hub). */
  private readonly backoffMax: number;
  private retryTimer: unknown = null;
  private nextId = 1;
  private readonly pending = new Map<string, Pending>();

  constructor(o: ConnectionOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? REAL_TIMERS;
    this.random = o.random ?? Math.random;
    this.backoffMax = o.backoffMaxMs ?? BACKOFF_MAX_MS;
  }

  get state(): ConnectionState {
    return this.stateNow;
  }

  /** The cloud's clock minus the device's (ms), from the last token reply; null before one. */
  skew(): number | null {
    return this.o.skew?.() ?? null;
  }

  /** The last hello reply taken; null before one. */
  private helloReply: Record<string, unknown> | null = null;
  /** What the last try ended with (finish's code); null once connected, or without a code. */
  private refusedWith: string | null = null;
  /** Why the last try failed; null once connected, and before any. */
  private failure: LastFailure | null = null;

  /** The hub's own last word on this device: that there is no such device. */
  private noSuchDevice = false;

  /**
   * Whether the hub says that it has no such device, which is not that it was revoked: most likely
   * a backup from before this device was restored (4.14 `not_known`). By what it last said itself:
   * that it cannot be reached since does not change it.
   */
  notKnown(): boolean {
    return this.noSuchDevice;
  }

  lastFailure(): LastFailure | null {
    return this.failure;
  }

  private failed(link: Link, code: string | undefined): void {
    this.failure = {
      code: code ?? null,
      after_ms: Math.max(0, this.now() - link.stepAt),
      at: new Date(this.now()).toISOString(),
    };
  }

  /**
   * Whether the pinned LAN hub is there and waits for a person's answer (0052, `hub_waiting`): it
   * takes nothing meanwhile.
   */
  hubWaits(): boolean {
    return this.refusedWith === "hub_waiting";
  }

  /**
   * A LAN hub's `hub` in the last hello reply (0040): null before any reply, undefined when the
   * reply had none (a hub from before 0040).
   */
  hubOfHello(): unknown {
    return this.helloReply === null ? null : this.helloReply["hub"];
  }

  /** Whether the last hello reply says the hub takes messages from and to people (0042). */
  takesPeople(): boolean {
    return this.hubReads(PERSON_ENVELOPE);
  }

  /** Whether it says so of what goes with a person's message: quotes and files (0059). */
  takesParts(): boolean {
    return this.hubReads(PARTS_ENVELOPE);
  }

  private hubReads(version: number): boolean {
    const versions = this.helloReply?.["envelope_versions"];
    return Array.isArray(versions) && versions.includes(version);
  }

  /** Starts connecting (and keeping connected). */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.attempt();
  }

  /** Stops: the connection is closed and nothing more is tried. */
  stop(): void {
    this.running = false;
    this.cancelRetry();
    this.drop(1000, "stopping");
    this.setState("offline");
  }

  /**
   * Waking up or a network change (5.10): connects again now with the back-off reset, unless
   * stopped (replaced, revoked, reregister_required: those wait for connectNow()).
   */
  wake(): void {
    if (!this.running || STOPPING.has(this.stateNow)) return;
    this.connectNow();
  }

  /**
   * `batolin device connect` (device.connect): connects again now with the back-off reset,
   * also out of replaced, revoked and reregister_required.
   */
  connectNow(): void {
    this.running = true;
    this.backoff = BACKOFF_FIRST_MS;
    this.cancelRetry();
    this.drop(1000, "reconnecting");
    this.attempt();
  }

  /**
   * Something on this connection keeps failing (a relay item, sync.ready): it is dropped and
   * made again after `afterMs` at the least, backing off as after any loss (not at once, as
   * connectNow would). Unless stopped.
   */
  reconnectLater(why: string, afterMs: number): void {
    if (!this.running || STOPPING.has(this.stateNow)) return;
    this.log(`cloud: connecting again later: ${why}`);
    this.drop(1000, why);
    this.setState("offline");
    this.retryLater(afterMs);
  }

  /**
   * A request on the connection; resolves with the reply frame (ok or not: `{id, ok, result}`
   * or `{id, ok, error}`, 4.14). Rejects with
   * ConnectionLost when there is no connection past hello, it goes, or no reply comes in time
   * (and then the connection is made again).
   */
  /**
   * A request; `named` is told its id just before it is sent (a stream's events carry it, and
   * may come before the reply).
   */
  request(op: HubOp, params: Outgoing, named?: (id: string) => void): Promise<Incoming> {
    const link = this.link;
    if (link === null || !link.helloDone || link.socket === null) {
      return Promise.reject(new ConnectionLost("not connected", "not_connected"));
    }
    return this.send(link, op, params, named) as Promise<Incoming>;
  }

  private send(
    link: Link,
    op: string,
    params: Record<string, unknown>,
    named?: (id: string) => void,
  ): Promise<Record<string, unknown>> {
    // 4.14: a request's id is a string the client picks, unique among those in flight.
    const id = String(this.nextId++);
    named?.(id);
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(id);
        reject(new ConnectionLost(`no reply to ${op} in ${REQUEST_TIMEOUT_MS} ms`, "no_reply"));
        this.lost(link, `no reply to ${op} in time`);
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      if (!(link.socket as Socket).send(JSON.stringify({ ...params, op, id }))) {
        this.settle(id, null, new ConnectionLost("the connection is closing", "not_connected"));
      }
    });
  }

  private settle(id: string, frame: Record<string, unknown> | null, err?: Error): void {
    const p = this.pending.get(id);
    if (p === undefined) return;
    this.pending.delete(id);
    this.timers.clearTimeout(p.timer);
    if (frame !== null) p.resolve(frame);
    else p.reject(err ?? new ConnectionLost("the connection went"));
  }

  /** How many connections have been made (each hello taken counts one). */
  private connections = 0;

  /**
   * The current connection's number (4.14 cloud.control: a proposal's challenge is bound to the
   * connection it was given on), or null while not connected.
   */
  connectionId(): number | null {
    return this.stateNow === "connected" ? this.connections : null;
  }

  /**
   * This machine's address the open connection goes from (before hello's reply too); null
   * without a connection, or when it is not known.
   */
  localAddress(): string | null {
    return this.link?.socket?.localAddress ?? null;
  }

  private setState(state: ConnectionState): void {
    if (state === this.stateNow) return;
    this.stateNow = state;
    this.call("onState", () => this.o.onState(state));
  }

  /** Runs a caller's callback; what it throws is logged, never thrown on (timers call these). */
  private call(what: string, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log(`cloud: ${what} threw: ${String(err)}`);
    }
  }

  private log(line: string): void {
    try {
      this.o.log(line);
    } catch {
      // Nowhere left to say it.
    }
  }

  /**
   * One try: a token, the handshake, hello. Whatever it meets that throws (the renewal, the
   * dialling, the caller's queue position) is logged and backed off from: it never leaves a
   * link half made, nor a rejection unhandled.
   */
  private attempt(): void {
    if (!this.running || this.link !== null) return;
    const link: Link = {
      socket: null,
      endCode: null,
      helloDone: false,
      helloTimer: null,
      freshToken: false,
      renewTimer: null,
      pingTimer: null,
      gone: false,
      stepAt: this.now(),
    };
    this.link = link;
    this.setState("connecting");
    this.make(link).catch((err: unknown) => {
      this.log(`cloud: connecting failed: ${String(err)}`);
      if (link.gone) return;
      link.socket?.close(1000, "failed");
      this.finish(link, null, 0);
    });
  }

  private async make(link: Link): Promise<void> {
    if (this.token === null || this.token.expiresAt - this.now() < RENEW_AHEAD_MS) {
      this.token = null;
      link.stepAt = this.now();
      const renewed = await this.o.renew();
      if (link.gone) return;
      if (!renewed.ok) {
        this.refusedRenewal(link, renewed.reply);
        return;
      }
      this.token = renewed.token;
      link.freshToken = true;
    }
    const token = this.token.token;
    const handlers: Handlers = {
      message: (text) => this.frame(link, text),
      ping: () => this.pinged(link),
      close: (closed) => this.closed(link, closed),
    };
    link.stepAt = this.now();
    const dialled = await this.o.dial({
      url: this.o.address.deviceSocket,
      headers: {
        authorization: `DPoP ${token}`,
        dpop: dpopProof(this.o.key, {
          htm: "GET",
          htu: this.o.address.deviceSocket,
          accessToken: token,
          now: this.now(),
        }),
      },
      handlers,
      log: this.o.log,
      ...(this.o.connect === undefined ? {} : { connect: this.o.connect }),
      ...(this.o.tls === undefined ? {} : { tls: this.o.tls }),
    });
    if (link.gone) {
      if (dialled.ok) dialled.socket.close(1000, "given up");
      return;
    }
    if (!dialled.ok) {
      this.refusedHandshake(link, dialled);
      return;
    }
    link.socket = dialled.socket;
    this.pinged(link);
    // hello carries no id; its reply is the first frame with id null (4.14, 5.10). With no
    // reply in time, connecting again at once would not do better: backed off from.
    link.helloTimer = this.timers.setTimeout(() => {
      if (link.gone) return;
      this.log(`cloud: no reply to hello in ${REQUEST_TIMEOUT_MS} ms`);
      link.socket?.close(1000, "no reply to hello");
      this.finish(link, null, 0);
    }, REQUEST_TIMEOUT_MS);
    link.socket.send(
      JSON.stringify({
        op: "hello",
        v: 1,
        // The rules versions this device acts on (4.15, 5.10): the cloud gives no newer. 3: a
        // collaborator's view, and whose each name is (parties) in every decision (6.2).
        // hub_schema: the hub storage version this batolin builds a new hub at (0040), for a
        // LAN hub's hand-over to this device.
        device: {
          version: this.o.version,
          rules_versions: DEVICE_RULES_VERSIONS,
          // 2: messages from and to people (0042).
          envelope_versions: ENVELOPE_VERSIONS,
          hub_schema: hubSchema(),
        },
        queue: this.o.queue(),
      }),
    );
  }

  /** hello's reply: the connection is up. */
  private helloTaken(link: Link, reply: Record<string, unknown>): void {
    this.timers.clearTimeout(link.helloTimer);
    link.helloDone = true;
    this.refusedWith = null;
    this.failure = null;
    this.helloReply = reply;
    this.connections += 1;
    this.backoff = BACKOFF_FIRST_MS;
    this.noSuchDevice = false;
    this.setState("connected");
    this.call("onHello", () => this.o.onHello(reply as Incoming));
  }

  private refusedRenewal(link: Link, reply: Exclude<RenewResult, { ok: true }>["reply"]): void {
    const why = reply.kind === "error" ? (reply.batolinError ?? reply.error) : reply.reason;
    this.log(`cloud: renewal failed: ${why}`);
    this.failed(link, reply.kind === "error" ? undefined : reply.code);
    const code = reply.kind === "error" ? reply.batolinError : null;
    if (reply.kind === "error") {
      this.noSuchDevice = reply.error === "invalid_grant" && code === "bad_credential";
    }
    const retryAfterMs =
      reply.kind === "error" && reply.retryAfterS !== null ? reply.retryAfterS * 1000 : 0;
    this.finish(link, code, retryAfterMs);
  }

  private refusedHandshake(link: Link, r: Exclude<DialResult, { ok: true }>): void {
    if (r.kind === "failed") {
      this.log(`cloud: cannot connect: ${r.reason}`);
      this.failed(link, r.code);
      this.finish(link, null, 0);
      return;
    }
    // It answered: what an earlier try met is over.
    this.failed(link, undefined);
    let code: string | null = null;
    try {
      const body = JSON.parse(r.body) as Record<string, unknown>;
      if (typeof body["batolin_error"] === "string") code = body["batolin_error"];
    } catch {
      // Not batolin's refusal: backed off from.
    }
    this.log(`cloud: handshake refused with ${r.status}${code === null ? "" : ` (${code})`}`);
    const retry = Number(r.headers["retry-after"]);
    const retryAfterMs = r.status === 429 && Number.isSafeInteger(retry) ? retry * 1000 : 0;
    // token_expired drops it too, in finish().
    if (code === "bad_credential") this.token = null;
    this.finish(link, code, retryAfterMs);
  }

  private frame(link: Link, text: string): void {
    if (link.gone) return;
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      this.log("cloud: a frame that is not JSON, ignored");
      return;
    }
    if (frame === null || typeof frame !== "object" || Array.isArray(frame)) return;
    const f = frame as Record<string, unknown>;
    if (typeof f["id"] === "string" && "ok" in f) {
      this.settle(f["id"], f);
      return;
    }
    if (f["id"] === null && f["ok"] === true && !link.helloDone) {
      this.helloTaken(link, f);
      return;
    }
    // An error with id null: hello refused, or the cloud ending the connection; the close
    // follows, and what comes next goes by its code.
    if (f["id"] === null && f["ok"] === false) {
      const error = f["error"] as Record<string, unknown> | undefined;
      link.endCode = typeof error?.["code"] === "string" ? error["code"] : "unknown";
      // Closed from this side too, not only when the cloud's close comes.
      link.socket?.close(1000, link.endCode);
      return;
    }
    if (f["event"] === "auth_expiring") {
      this.renewOnLink(link, 0);
      return;
    }
    this.call("onEvent", () => this.o.onEvent(f as Incoming));
  }

  /**
   * auth_expiring: a new token, handed over with auth.renew. A renewal that fails is tried
   * again, backing off from RENEW_RETRY_FIRST_MS, while the old token lasts; after that the
   * connection ends with token_expired and what the renewal says is acted on then.
   */
  private renewOnLink(link: Link, tries: number): void {
    this.renewAndHandOver(link, tries).catch((err: unknown) => {
      this.log(`cloud: renewing on the connection failed: ${String(err)}`);
    });
  }

  private async renewAndHandOver(link: Link, tries: number): Promise<void> {
    const renewed = await this.o.renew();
    if (link.gone) return;
    if (!renewed.ok) {
      const r = renewed.reply;
      this.log(
        `cloud: renewal failed: ${r.kind === "error" ? (r.batolinError ?? r.error) : r.reason}`,
      );
      const delay = Math.min(RENEW_RETRY_FIRST_MS * 2 ** tries, RENEW_RETRY_MAX_MS);
      const left = (this.token?.expiresAt ?? 0) - this.now();
      if (delay < left) {
        link.renewTimer = this.timers.setTimeout(() => {
          if (!link.gone) this.renewOnLink(link, tries + 1);
        }, delay);
      }
      return;
    }
    this.token = renewed.token;
    const token = renewed.token.token;
    let reply: Record<string, unknown>;
    try {
      reply = await this.send(link, "auth.renew", {
        access_token: token,
        dpop: dpopProof(this.o.key, {
          htm: "GET",
          htu: this.o.address.deviceSocket,
          accessToken: token,
          now: this.now(),
        }),
      });
    } catch {
      // The connection went: the next one uses the new token.
      return;
    }
    if (reply["ok"] === false) {
      this.log(`cloud: auth.renew refused: ${JSON.stringify(reply["error"])}`);
      // Refused (the cloud ends the connection with bad_credential): the next handshake must
      // not try the same token.
      if (this.token?.token === token) this.token = null;
    }
  }

  private pinged(link: Link): void {
    if (link.gone) return;
    this.timers.clearTimeout(link.pingTimer);
    link.pingTimer = this.timers.setTimeout(
      () => this.lost(link, `no ping in ${PING_TIMEOUT_MS} ms`),
      PING_TIMEOUT_MS,
    );
  }

  /** The connection is taken for gone (no ping, no reply): dropped and made again at once. */
  private lost(link: Link, why: string): void {
    if (link.gone) return;
    this.log(`cloud: connection lost: ${why}`);
    this.drop(1000, why);
    this.setState("offline");
    this.attempt();
  }

  private closed(link: Link, closed: Closed): void {
    if (link.gone) return;
    const why = link.endCode === null ? "" : `, ${link.endCode}`;
    this.log(`cloud: connection closed (${closed.code}${why})`);
    this.finish(link, link.endCode, 0);
  }

  /**
   * This link is over, for `code` (an end code or a refusal's batolin_error, or null): what
   * comes next follows from it.
   */
  private finish(link: Link, code: string | null, retryAfterMs: number): void {
    this.forget(link);
    this.refusedWith = code;
    if (code === "token_expired") {
      this.token = null;
      this.setState("offline");
      // At once, unless the token was renewed for this very link and refused before its hello
      // was taken: a fresh token refused (a clock off, a token voided by another renewal) is
      // backed off from, not looped on.
      if (!link.freshToken || link.helloDone) {
        this.attempt();
        return;
      }
      this.retryLater(0);
      return;
    }
    if (code !== null && STOPPING.has(code)) {
      this.running = false;
      this.setState(code as ConnectionState);
      return;
    }
    this.setState(code === "not_admitted" ? "not_admitted" : "offline");
    this.retryLater(retryAfterMs);
  }

  private retryLater(atLeastMs: number): void {
    if (!this.running) return;
    const jittered = Math.round(this.backoff * (0.75 + this.random() * 0.5));
    // Never past the most the back-off waits, jitter and Retry-After included (a delay past
    // 2^31 - 1 ms would make Node's timer fire at once).
    const delay = Math.min(Math.max(jittered, atLeastMs), this.backoffMax);
    this.backoff = Math.min(this.backoff * 2, this.backoffMax);
    this.cancelRetry();
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      this.attempt();
    }, delay);
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /** Gives up the current link: closed, never listened to again, its requests failed. */
  private drop(code: number, reason: string): void {
    const link = this.link;
    if (link === null) return;
    const socket = link.socket;
    this.forget(link);
    socket?.close(code, reason);
  }

  private forget(link: Link): void {
    if (link.gone) return;
    link.gone = true;
    this.timers.clearTimeout(link.pingTimer);
    this.timers.clearTimeout(link.helloTimer);
    this.timers.clearTimeout(link.renewTimer);
    if (this.link === link) this.link = null;
    for (const id of [...this.pending.keys()]) this.settle(id, null);
  }
}
