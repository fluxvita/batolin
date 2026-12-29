// The device connection layer (5.10 "连接", decision 0013): devices connect to `/v1/device`
// over WebSocket; the handshake is checked before the upgrade (injected: authentication's);
// the first frame is `hello`; a device has one connection at a time, a newer one replacing the
// older; the cloud pings every connection and, once a device's connection is gone past the
// grace period, tells the control plane it is lost (5.5). The control channel's requests and
// the relay's queue are wired to connections on top of this.

import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { LIMITS, PROTOCOL_VERSION, SUPPORTED_VERSIONS } from "@fluxvita/batolin-protocol/limits.ts";
import { ENVELOPE_VERSIONS } from "@fluxvita/batolin-protocol/message.ts";
import { errorReply, okReply } from "@fluxvita/batolin-protocol/wire.ts";
import { completeUpgrade, upgradeProblem, type WebSocketConnection } from "../../websocket.ts";
import { ControlError } from "../control/errors.ts";
import type { ControlPlane, DeviceEvent, SeatStatus } from "../control/plane.ts";
import { type HubSchema, parseHubSchema, reportedVersion, type Side } from "../lan/hub-schema.ts";
import type { Downlink, QueuePosition, Relay } from "../relay/relay.ts";
import type { DeviceRefusal } from "./auth.ts";
import { CLOSE_CODE, type EndCode, endFrame, readMessage } from "./frames.ts";
import { type Authenticate, DEVICE_PATH } from "./handshake.ts";
import { Grace, Heartbeat, REAL_TIMERS, type Timers } from "./liveness.ts";
import { type BufferedStream, STREAM_EVENTS, StreamEvents } from "./streams.ts";

/** At most this many `msg.send` in flight on a connection (5.10 `hello`, initial value). */
export const INFLIGHT_SENDS = 64;
/** At most this many requests answered later in flight on a connection (5.10, initial). */
export const LATER_PER_CONNECTION = 16;
/** At most this many status.follow open at once on a connection (5.10, initial value). */
export const FOLLOWS_PER_CONNECTION = 64;
/** A handshake not upgraded within this is dropped (authentication taking too long). */
export const HANDSHAKE_TIMEOUT_MS = 10_000;
/** A connection that has not said hello within this is ended (5.10, initial value). */
export const HELLO_TIMEOUT_MS = 10_000;
/** At most this many connections of one device waiting for their hello (5.10, initial). */
export const HELLO_WAITING_PER_DEVICE = 4;
/** A connection whose unsent output passes this is ended: its reader is too far behind. */
export const SEND_BUFFER_LIMIT = 16 * 1024 * 1024;

/** One of a user's devices, as device.list lists it (5.10). */
export interface DeviceListed {
  device: string;
  name: string;
  check_code: string;
  self: boolean;
  /** Its last connection accepted (Unix ms), or null. */
  last_seen: number | null;
  revoked: boolean;
}

/** What the connection layer needs of the control plane. */
export interface DeviceControl {
  /** The lines the device takes part in (the `hello` reply). */
  linesOf(device: string): string[];
  /**
   * The user's stable identifier (`<provider>:<account>`, 5.10 the `hello` reply's `user`), or
   * null: then the reply has no `user`. The connection keeps the internal id for itself.
   */
  stableUser?(user: string): string | null;
  /** The device's last connection is gone past the grace period (5.5). */
  deviceLost(device: string): void;
  /** A connection of the device was accepted (its hello) at `at` (device.list `last_seen`). */
  deviceSeen?(device: string, at: number): void;
  /** The user's devices, as device.list answers them (5.10); `self` the asking device. */
  devicesOfUser?(user: string, self: string): DeviceListed[];
  /** A device was revoked: every connection of it ends (5.10). */
  onRevoked?(listener: (device: string) => void): () => void;
}

/** The control channel's requests (5.10 "控制通道"), as the control plane serves them. */
export type ControlChannel = Pick<
  ControlPlane,
  | "syncPull"
  | "nameRegister"
  | "nameUnregister"
  | "nameHold"
  | "nameUnhold"
  | "lineDescribe"
  | "subAdd"
  | "subRemove"
  | "statusReport"
  | "statusGet"
  | "statusList"
  | "accountReport"
  | "deviceLinesLeave"
  | "accountsReady"
  | "accountList"
  | "statusFollow"
>;

/** The relay's side of a connection (5.10 "中继队列"). */
export type RelayLink = Pick<Relay, "send" | "connect" | "ready" | "ack" | "reject" | "disconnect">;

/** What authentication does for open connections (A3). */
export interface ConnectionAuth {
  /** `auth.renew` (5.10): a new token and proof for the connection's device. */
  renew(
    conn: { device: string },
    params: { access_token: unknown; dpop: unknown },
  ): Promise<{ ok: true; expiresAt: number } | { ok: false; code: DeviceRefusal }>;
  /** A user taken off the admission list: the device's connections end with not_admitted. */
  onEnded(listener: (device: string, code: "not_admitted") => void): () => void;
  /**
   * The device's standing now (checked again at hello, since the handshake may be a while
   * before): `{user}`, or why it may not connect, or null for no such device.
   */
  standing(device: string, options: { offline: false }): { user: string } | DeviceRefusal | null;
}

/** The notices for a user's devices (5.10), as the cloud keeps them (Notices). */
export interface DeviceNotices {
  /** Those the device has not acknowledged, oldest first (hello's `notices`). */
  noticesFor(device: string): unknown[];
  /** What their numbering is called (hello's `notices_id`); null for the first one. */
  numbering(): string | null;
  /** notice.ack: the device has recorded every notice up to `seq` (bad_request otherwise). */
  acknowledge(device: string, seq: unknown): void;
  /** Notices recorded after a position, with their users, and the position to go on from. */
  pollNotices(sinceId: number): { next: number; notices: { user: string; notice: unknown }[] };
  /** The position polling starts from: the latest notice recorded now. */
  latest(): number;
}

/** 5.10: new notices are looked for every second (written from another process too). */
export const NOTICE_POLL_MS = 1000;

/** Proposals a device submits (5.10 proposal.submit, proposal.get, proposal.decided). */
export interface DeviceProposals {
  /** `rulesVersions`: those the device reads, from its hello. */
  submit(
    device: string,
    jws: unknown,
    rulesVersions: readonly number[],
    /** The device knows that it may be carried out with no confirm key (0064), as it gave it. */
    withoutKey?: unknown,
  ): Promise<unknown>;
  state(device: string, proposalId: unknown): Promise<unknown>;
  onDecided(
    listener: (
      device: string,
      proposalId: string,
      decided: { state: string; reason?: string },
    ) => void,
  ): () => void;
}

/** 5.11: proposals.changed goes to a device at most once in this long; more are merged. */
export const PROPOSALS_CHANGED_MIN_MS = 1000;

/** 5.10: `auth_expiring` this long before the access token expires. */
export const AUTH_EXPIRING_MS = 5 * 60 * 1000;

/** The versions a device's hello lists under `key`, each once; not given: [1]. bad_request else. */
function versionsOf(info: Record<string, unknown>, key: string): readonly number[] {
  const versions = info[key];
  if (versions === undefined) return [1];
  if (
    !Array.isArray(versions) ||
    versions.length === 0 ||
    versions.some((n) => !Number.isSafeInteger(n) || (n as number) < 1)
  ) {
    throw new ProtocolError(
      "bad_request",
      `device.${key} must be a non-empty list of positive integers`,
    );
  }
  return [...new Set(versions as number[])];
}

/** Whether a peer's address is this machine's loopback: 127.0.0.1, ::1, 127.0.0.1 IPv4-mapped. */
export function isLoopbackPeer(address: string): boolean {
  return /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/i.test(address);
}

/** A LAN operation's result sent before `after` runs (device.withdraw: answered, then revoked). */
export class AfterReply {
  readonly result: unknown;
  readonly after: () => void;
  constructor(result: unknown, after: () => void) {
    this.result = result;
    this.after = after;
  }
}

/**
 * A LAN hub's own control channel operations (5.11 "控制通道里多出来的操作": proposal.list and
 * the rest of the confirmations, join.* later), given by the LAN hub only: a public deployment
 * has none, and they are unknown there. A connection is the key of what is bound to it (a
 * challenge's nonce): `closed` is told when it ends.
 */
export interface LanOps {
  readonly ops: ReadonlySet<string>;
  /** Answers `op`; `streams` opens a stream under this request's id (hub.transfer, 5.11). */
  handle(
    c: DeviceConnection,
    op: string,
    params: Record<string, unknown>,
    streams: LanStreamPort,
  ): unknown;
  closed?(c: DeviceConnection): void;
}

/** Opens a stream on the request being answered (its events after its reply). */
export interface LanStreamPort {
  /** `close`: the device closed it (stream.close), or the connection went. */
  open(close: () => void): LanStream;
}

/**
 * A LAN op's stream: none of its events is dropped (sendPaced: they wait for room), so a
 * reader too slow holds the stream back, never loses part of it.
 */
export interface LanStream {
  /** The request's id: the events' `stream`. */
  readonly id: string;
  /** Resolves once the request's reply is out (events go after it). */
  readonly opened: Promise<void>;
  /** Sends an event once there is room; resolves once it is written. False: the stream is gone. */
  emit(frame: Record<string, unknown>): Promise<boolean>;
  /** Ends the stream with `frame` (an `end` event, or its last). */
  end(frame: Record<string, unknown>): void;
}

/**
 * What a LAN hub handing over refuses (5.11 "移交时交出状态"): every request that would change
 * state answers hub_moving while it is frozen; reading goes on. Its own hub.transfer and
 * hub.transfer.commit are not here: they have their own conditions.
 */
export const FROZEN_OPS: ReadonlySet<string> = new Set([
  "proposal.submit",
  "proposal.confirm",
  "proposal.reject",
  "join.claim",
  "join.reject",
  "device.withdraw",
  "confirm_key.reset",
  // A leave changes the device's lines (0035): the new hub's snapshot must have it.
  "device.lines.leave",
  // As that, of all the devices of the person (0063).
  "line.leave",
  "invite.decline",
  "name.register",
  "name.unregister",
  "name.hold",
  "name.unhold",
  "line.describe",
  "sub.add",
  "sub.remove",
  "msg.send",
  "msg.ack",
  "msg.reject",
  // A device's notice cursor is handed over (device_notice_cursors).
  "notice.ack",
]);

export interface DeviceServerOptions {
  authenticate: Authenticate;
  /**
   * Tests only: a connection's peer address in place of its socket's (fromLoopback), to have a
   * connection from this machine seem another's.
   */
  peerAddress?: (req: IncomingMessage) => string;
  /** A LAN hub handing over (5.11): FROZEN_OPS answer hub_moving while it says so. */
  frozen?: () => boolean;
  /**
   * A LAN hub (decision 0040): what a device says in its hello of the hub's storage version
   * (device.hub_schema; null: not said) recorded, and the hub's own given in hello's reply
   * (`hub`).
   */
  lanHello?: {
    hub(): Side;
    seen(device: string, version: string | null, schema: HubSchema | null): void;
  };
  /**
   * A LAN hub handed over (5.11): its `hub.moved` event, pushed to a connection once it opens,
   * before its hello, which then ends with hub_moving. Null while it is not handed over.
   */
  movedEvent?: () => Record<string, unknown> | null;
  /** A LAN hub's own operations (5.11); without them they are unknown. */
  lanOps?: LanOps;
  auth?: ConnectionAuth;
  proposals?: DeviceProposals;
  control: DeviceControl;
  /** The relay; without it, msg.* requests are unknown. */
  relay?: RelayLink;
  /** The control channel; without it, requests after hello are unknown. */
  channel?: ControlChannel;
  /** At most this many stream events in flight per connection (5.10: 256). */
  streamEvents?: number;
  /** At most this many status.follow open at once on a connection (5.10: 64). */
  followsPerConnection?: number;
  /** At most this many requests answered later in flight on a connection (5.10: 16). */
  laterPerConnection?: number;
  /**
   * The notices for a user's devices (5.10): given at hello, pushed to the devices online as
   * they come, moved past by notice.ack.
   */
  notices?: DeviceNotices;
  /** How often new notices are looked for (they may be written by another process). */
  noticePollMs?: number;
  /**
   * A LAN hub's proposals changing for some accounts (5.11): `{"event":"proposals.changed"}`
   * goes to those accounts' devices online, at most once a PROPOSALS_CHANGED_MIN_MS each.
   */
  onProposalsChanged?: (listener: (users: readonly string[]) => void) => () => void;
  /**
   * A LAN hub's joins waiting for approval changing (5.11): `{"event":"joins.changed"}` to every
   * member device online, at most once a PROPOSALS_CHANGED_MIN_MS each.
   */
  onJoinsChanged?: (listener: () => void) => () => void;
  /**
   * The accounts a device reported changing (5.11): `{"event":"accounts.changed"}` to its user's
   * other devices online, at most once a PROPOSALS_CHANGED_MIN_MS each.
   */
  onAccountsChanged?: (listener: (user: string, device: string) => void) => () => void;
  now?: () => number;
  timers?: Timers;
  log?: (line: string) => void;
  /** The largest frame taken (4.14); a larger one ends the connection. */
  frameLimit?: number;
  pingIntervalMs?: number;
  graceMs?: number;
  handshakeTimeoutMs?: number;
  helloTimeoutMs?: number;
  helloWaitingPerDevice?: number;
  sendBufferLimit?: number;
}

/** One device's connection. */
export interface DeviceConnection {
  readonly device: string;
  readonly user: string;
  /** When its access token expires (Unix milliseconds). */
  expiresAt: number;
  /** Its `hello` was accepted. */
  ready: boolean;
  /** Its batolin's version and the hub storage version it said, from its hello (0040). */
  version: string | null;
  hubSchema: HubSchema | null;
  /** The rules file versions it reads, from its hello (5.10 `rules_versions`; not given: [1]). */
  rulesVersions: readonly number[];
  /** The envelope versions it reads, from its hello (`envelope_versions`; not given: [1]). */
  envelopeVersions: readonly number[];
}

interface Conn extends DeviceConnection {
  /** The peer's address, as the connection's socket gives it. */
  remoteAddress: string;
  ws: WebSocketConnection;
  heartbeat: Heartbeat;
  ended: boolean;
  /** Ends it if hello has not come by then. */
  helloTimer: unknown;
  /** Its requests answered later (auth.renew, proposal.*) still in flight. */
  later: number;
  /** The timers of its token: auth_expiring, then the end. */
  tokenTimers: unknown[];
  /** Its connection as the relay knows it, once hello was accepted. */
  link: Downlink | null;
  /** Its open streams (status.follow), by the id of the request that opened them. */
  streams: Map<string, Follow>;
  events: StreamEvents;
}

/** An open `status.follow`. */
interface Follow extends BufferedStream {
  last: SeatStatus;
  close(): void;
  /** Its reply is out: its current value follows. */
  opened?: () => void;
}

export class DeviceServer {
  private readonly o: DeviceServerOptions;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly log: (line: string) => void;
  private readonly frameLimit: number;
  private readonly grace: Grace;
  /** Each device's current connection (whose hello was accepted). */
  private readonly current = new Map<string, Conn>();
  private readonly all = new Set<Conn>();
  /** Each device's connections past the handshake and waiting for their hello. */
  private readonly waiting = new Map<string, number>();
  /** Per event and device: when it last went, and the one merged to go after it. */
  private readonly changedSent = new Map<string, { at: number; later: unknown | null }>();

  constructor(o: DeviceServerOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? REAL_TIMERS;
    this.log = o.log ?? ((line) => process.stderr.write(`batolin-cloud: devices: ${line}\n`));
    this.frameLimit = o.frameLimit ?? LIMITS.frame;
    this.grace = new Grace(this.timers, (device) => this.lost(device), o.graceMs);
    // Every connection of the device ends, not only the one past hello: one still waiting for
    // its hello must not slip through (the admission list and revocation are boundaries).
    const off = (unsubscribe: (() => unknown) | undefined) => {
      if (unsubscribe !== undefined) this.unsubscribers.push(unsubscribe);
    };
    off(o.auth?.onEnded((device, code) => this.endAll(device, code)));
    off(o.control.onRevoked?.((device) => this.endAll(device, "revoked")));
    if (o.notices !== undefined) {
      this.noticesFrom = o.notices.latest();
      this.scheduleNotices();
    }
    off(
      o.onProposalsChanged?.((users) => {
        for (const c of this.current.values())
          if (users.includes(c.user)) this.tellChanged(c.device, "proposals.changed");
      }),
    );
    off(
      o.onJoinsChanged?.(() => {
        for (const c of this.current.values()) this.tellChanged(c.device, "joins.changed");
      }),
    );
    off(
      o.onAccountsChanged?.((user, device) => {
        for (const c of this.current.values())
          if (c.user === user && c.device !== device)
            this.tellChanged(c.device, "accounts.changed");
      }),
    );
    off(
      o.proposals?.onDecided((device, proposalId, decided) => {
        const c = this.current.get(device);
        if (c !== undefined) {
          this.send(c, { event: "proposal.decided", proposal_id: proposalId, ...decided });
        }
      }),
    );
  }

  /** What close() unsubscribes from. */
  private readonly unsubscribers: (() => unknown)[] = [];

  /**
   * `{"event": <event>}` (proposals.changed, joins.changed, accounts.changed) to the device's
   * current connection (5.11): at once, or, within PROPOSALS_CHANGED_MIN_MS of the last of the
   * same event, once that is up (any more meanwhile merged into it). Flow control, not a security
   * measure.
   */
  private tellChanged(device: string, event: string): void {
    const now = this.now();
    const key = `${event}\u0000${device}`;
    const had = this.changedSent.get(key);
    if (had?.later != null) return;
    const send = () => {
      const c = this.current.get(device);
      if (c !== undefined) this.send(c, { event });
      this.changedSent.set(key, { at: this.now(), later: null });
    };
    const wait = had === undefined ? 0 : had.at + PROPOSALS_CHANGED_MIN_MS - now;
    if (wait <= 0) {
      send();
      return;
    }
    this.changedSent.set(key, {
      at: had?.at ?? now,
      later: this.timers.setTimeout(send, wait),
    });
  }

  /** Takes `/v1/device` upgrades on `server`; other upgrades are refused. */
  attach(server: Server): void {
    const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.upgrade(req, socket, head).catch((err) => {
        this.log(`an upgrade failed: ${String(err)}`);
        socket.destroy();
      });
    };
    server.on("upgrade", onUpgrade);
    // A LAN hub listens on several servers (127.0.0.1 and its LAN address): each is detached.
    const before = this.detachServer;
    this.detachServer = () => {
      before();
      server.off("upgrade", onUpgrade);
    };
  }

  private detachServer: () => void = () => {};
  /** Where polling for notices goes on from, and its timer. */
  private noticesFrom = 0;
  private noticeTimer: unknown = null;

  private scheduleNotices(): void {
    this.noticeTimer = this.timers.setTimeout(() => {
      this.pushNotices();
      if (this.noticeTimer !== null) this.scheduleNotices();
    }, this.o.noticePollMs ?? NOTICE_POLL_MS);
  }

  /**
   * Pushes the notices recorded since the last look to their users' devices online (past
   * hello). One not acknowledged is given again at the next hello; the device drops repeats by
   * seq (5.10).
   */
  private pushNotices(): void {
    const notices = this.o.notices;
    if (notices === undefined) return;
    try {
      for (;;) {
        const batch = notices.pollNotices(this.noticesFrom);
        // Nothing past where it got to (a position that does not move on: never loop on it). A
        // page whose notices were all skipped as unreadable still moves it on.
        if (batch.next <= this.noticesFrom) return;
        for (const { user, notice } of batch.notices) {
          for (const c of this.current.values()) if (c.user === user) this.send(c, notice);
        }
        // Past this page only once it is pushed.
        this.noticesFrom = batch.next;
      }
    } catch (err) {
      this.log(`pushing notices failed: ${String(err)}`);
    }
  }

  /** The device's current connection, if any. */
  connectionOf(device: string): DeviceConnection | null {
    return this.current.get(device) ?? null;
  }

  /**
   * Whether `device` is connected now (past its hello) over the loopback interface: from this
   * machine (127.0.0.1, ::1, or 127.0.0.1 IPv4-mapped).
   */
  fromLoopback(device: string): boolean {
    const c = this.current.get(device);
    if (c === undefined || !c.ready) return false;
    return isLoopbackPeer(c.remoteAddress);
  }

  /** How many devices are connected now (past their hello). */
  connectedCount(): number {
    return this.current.size;
  }

  /**
   * Ends every connection (with `code`: `internal` by default, a LAN hub stopping `shutdown`)
   * and stops the timers.
   */
  close(code: EndCode = "internal"): void {
    this.detachServer();
    for (const u of this.unsubscribers.splice(0)) u();
    for (const t of this.changedSent.values()) {
      if (t.later !== null) this.timers.clearTimeout(t.later);
    }
    this.changedSent.clear();
    if (this.noticeTimer !== null) this.timers.clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    for (const c of [...this.all]) this.end(c, code, "the server is stopping");
    this.grace.stop();
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    // Until ws takes the socket, its errors are ours (the HTTP server no longer listens for
    // them): a peer resetting it must not take the process down.
    const onError = () => socket.destroy();
    socket.on("error", onError);
    // After the upgrade request the HTTP server's own timeouts no longer apply.
    const net = socket as Duplex & { setTimeout?: (ms: number, fn?: () => void) => void };
    net.setTimeout?.(this.o.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS, () => socket.destroy());
    const path = (req.url ?? "").split("?")[0];
    if (path !== DEVICE_PATH) {
      reject(socket, 404, {}, "");
      return;
    }
    let checked: Awaited<ReturnType<Authenticate>>;
    try {
      checked = await this.o.authenticate({
        method: req.method as string,
        headersDistinct: req.headersDistinct,
      });
    } catch (err) {
      this.log(`checking a handshake failed: ${String(err)}`);
      reject(socket, 500, {}, "");
      return;
    }
    if (socket.destroyed) return;
    if (!checked.ok) {
      const at = this.now();
      reject(
        socket,
        401,
        {
          "WWW-Authenticate": checked.wwwAuthenticate,
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          Date: new Date(at).toUTCString(),
        },
        JSON.stringify(checked.body),
      );
      return;
    }
    const { device, user, expiresAt } = checked;
    // At most so many connections of a device past the handshake and not yet past hello
    // (5.10: flow control).
    if (
      (this.waiting.get(device) ?? 0) >= (this.o.helloWaitingPerDevice ?? HELLO_WAITING_PER_DEVICE)
    ) {
      reject(socket, 429, {}, "");
      return;
    }
    if (upgradeProblem(req) !== null) {
      reject(socket, 400, {}, "");
      return;
    }
    net.setTimeout?.(0);
    socket.off("error", onError);
    // One byte past the frame limit (or the limit and a trailing newline) still reaches us, to
    // be refused as 5.10 says; beyond that the connection closes itself (1009) without reading
    // it into memory. No compression (decision 0013: limits set explicitly). Binary messages
    // are answered as 5.10 says, not refused by the connection. What is buffered for sending
    // is bounded here (send), not by the connection.
    let c: Conn | null = null;
    const ws = completeUpgrade(req, socket, {
      maxMessageBytes: this.frameLimit + 1,
      // send() ends a reader past sendBufferLimit; the connection's own bound (pongs too) is
      // that and one frame, so a peer sending pings and reading nothing is ended as well.
      maxBufferedBytes: (this.o.sendBufferLimit ?? SEND_BUFFER_LIMIT) + this.frameLimit + 1024,
      log: this.log,
      binary: (data) => {
        if (c !== null) this.message(c, data, true);
      },
      handlers: {
        message: (text) => {
          if (c !== null) this.message(c, text, false);
        },
        ping: () => {},
        pong: () => c?.heartbeat.pong(),
        close: () => {
          if (c !== null) this.closed(c);
        },
      },
    });
    // The peer ended its side while it was being checked: nothing is recorded.
    if (ws === null) return;
    c = this.opened(
      ws,
      device,
      user,
      expiresAt,
      this.o.peerAddress?.(req) ?? req.socket.remoteAddress ?? "",
    );
    // Handed over (5.11): the moved event before anything else, then the end, and only then is
    // what came with the upgrade read: a hello or a request packed in with it is dropped
    // (message() takes nothing on an ended connection), never answered.
    const moved = this.o.movedEvent?.() ?? null;
    if (moved !== null) {
      this.send(c, moved);
      this.end(c, "hub_moving", "this hub moved, or has a new certificate: follow hub.moved");
    }
    ws.start(head);
  }

  /**
   * A LAN hub just handed over (5.11): `event` (hub.moved) to every connection, which then
   * ends with hub_moving.
   */
  movedAll(event: Record<string, unknown>): void {
    for (const c of [...this.all]) {
      if (c.ended) continue;
      this.send(c, event);
      this.end(c, "hub_moving", "this hub moved, or has a new certificate: follow hub.moved");
    }
  }

  private opened(
    ws: WebSocketConnection,
    device: string,
    user: string,
    expiresAt: number,
    remoteAddress: string,
  ): Conn {
    const c: Conn = {
      device,
      user,
      remoteAddress,
      expiresAt,
      ready: false,
      rulesVersions: [1],
      envelopeVersions: [1],
      version: null,
      hubSchema: null,
      ws,
      ended: false,
      helloTimer: this.timers.setTimeout(
        () => this.end(c, "bad_request", "no hello in time"),
        this.o.helloTimeoutMs ?? HELLO_TIMEOUT_MS,
      ),
      link: null,
      tokenTimers: [],
      later: 0,
      streams: new Map(),
      events: new StreamEvents(
        // Under the same bound as every other frame: a reader too far behind is dropped.
        (frame, flushed) => this.send(c, frame, flushed),
        this.o.streamEvents ?? STREAM_EVENTS,
      ),
      heartbeat: new Heartbeat(
        this.timers,
        () => ws.ping(),
        () => this.gone(c),
        this.o.pingIntervalMs === undefined ? {} : { intervalMs: this.o.pingIntervalMs },
      ),
    };
    this.all.add(c);
    this.waiting.set(device, (this.waiting.get(device) ?? 0) + 1);
    c.heartbeat.start();
    this.token(c);
    return c;
  }

  private message(c: Conn, data: Buffer | string, isBinary: boolean): void {
    if (c.ended) return;
    // Handed over (5.11): nothing more is taken, whatever connection it came on.
    if (this.o.movedEvent !== undefined && this.o.movedEvent() !== null) return;
    const m = readMessage(data, isBinary, this.frameLimit);
    if (m.kind === "end") {
      this.end(c, m.error.code, m.error.message);
      return;
    }
    if (!c.ready) {
      // The first frame is hello (5.10); anything else ends the connection.
      if (m.kind === "bad") {
        this.end(c, m.error.code, m.error.message);
        return;
      }
      this.hello(c, m.frame);
      return;
    }
    if (m.kind === "bad") {
      this.send(c, errorReply(null, m.error));
      return;
    }
    this.request(c, m.frame);
  }

  /**
   * `hello` (5.10): `{op: "hello", v, device: {version}, queue}`. Accepted, the device's
   * earlier connection ends with `replaced`; the reply carries the device, the user, the
   * cloud's time, the limits, the lines and the notices kept for it.
   */
  private hello(c: Conn, frame: Record<string, unknown>): void {
    let at: QueuePosition | null = null;
    try {
      if (frame["op"] !== "hello")
        throw new ProtocolError("bad_request", "the first frame is hello");
      const v = frame["v"];
      if (!Number.isInteger(v)) throw new ProtocolError("bad_request", "v must be an integer");
      if (!SUPPORTED_VERSIONS.includes(v as number)) {
        throw new ProtocolError(
          "unsupported_version",
          `protocol version ${String(v)} is not supported`,
          {
            supported: [...SUPPORTED_VERSIONS],
          },
        );
      }
      const info = frame["device"];
      if (
        typeof info !== "object" ||
        info === null ||
        typeof (info as Record<string, unknown>)["version"] !== "string" ||
        (info as Record<string, unknown>)["version"] === ""
      ) {
        throw new ProtocolError("bad_request", "device must be {version}");
      }
      // The rules file versions it reads (4.15): its rules are given in one of them (sync.pull).
      c.rulesVersions = versionsOf(info as Record<string, unknown>, "rules_versions");
      // The envelopes it reads (0042): one from or to a person goes to it only from version 2.
      c.envelopeVersions = versionsOf(info as Record<string, unknown>, "envelope_versions");
      // The hub's storage version its batolin builds a new hub at (0040): never refused (one not
      // of the form is taken as not said), and the version kept only as printable and short.
      c.hubSchema = parseHubSchema((info as Record<string, unknown>)["hub_schema"]);
      c.version = reportedVersion((info as Record<string, unknown>)["version"]);
      const queue = frame["queue"] ?? null;
      if (
        queue !== null &&
        (typeof queue !== "object" ||
          typeof (queue as Record<string, unknown>)["id"] !== "string" ||
          (queue as Record<string, unknown>)["id"] === "" ||
          !Number.isSafeInteger((queue as Record<string, unknown>)["seq"]) ||
          ((queue as Record<string, unknown>)["seq"] as number) < 0)
      ) {
        throw new ProtocolError("bad_request", "queue must be {id, seq} or null");
      }
      at = queue as QueuePosition | null;
    } catch (err) {
      const e = err as ProtocolError;
      this.send(c, errorReply(null, e.body()));
      this.end(c, null, "");
      return;
    }
    // What hello needs, before taking over: a failure here ends only this connection. The
    // device's standing first (revoked or taken off the admission list since its handshake, it
    // does not get in), then what the reply carries.
    let standing: ReturnType<ConnectionAuth["standing"]> | undefined;
    let lines: string[] = [];
    let notices: unknown[] = [];
    let numbering: string | null = null;
    try {
      standing = this.o.auth?.standing(c.device, { offline: false });
      if (standing !== null && typeof standing !== "string") {
        lines = this.o.control.linesOf(c.device);
        notices = this.o.notices?.noticesFor(c.device) ?? [];
        numbering = this.o.notices?.numbering() ?? null;
      }
    } catch (err) {
      this.log(`hello of ${c.device} failed: ${String(err)}`);
      this.end(c, "internal", "internal error");
      return;
    }
    if (standing === null || typeof standing === "string") {
      const code = standing ?? "bad_credential";
      this.end(c, code, ENDS[code] ?? code);
      return;
    }
    // The older connection, if any, as it is now: the relay ends it (replaced) when the new one
    // is connected below, and each replacement is recorded (5.10).
    const older = this.current.get(c.device);
    // The relay's queue for it (pushed from its sync.ready on, 5.10), before taking over: a
    // failure here ends only this connection.
    let link: Downlink | null;
    try {
      link =
        this.o.relay?.connect(
          c.device,
          at,
          {
            push: (e) => this.send(c, e),
            end: (reason) => this.end(c, reason as EndCode, ENDS[reason] ?? reason),
          },
          c.envelopeVersions,
        ) ?? null;
    } catch (err) {
      this.log(`connecting the queue of ${c.device} failed: ${String(err)}`);
      this.end(c, "internal", "internal error");
      return;
    }
    c.link = link;
    this.timers.clearTimeout(c.helloTimer);
    this.current.set(c.device, c);
    this.unwait(c);
    c.ready = true;
    this.grace.back(c.device);
    // device.list's last_seen: the last connection accepted (5.10). Best effort: a failed write
    // (a full disk, say) is logged and the connection goes on, as before last_seen was kept.
    try {
      this.o.control.deviceSeen?.(c.device, this.now());
    } catch (err) {
      this.log(`recording when ${c.device} was last seen failed: ${String(err)}`);
    }
    if (older !== undefined && older !== c) {
      this.log(`${c.device}: a newer connection replaced the older`);
      this.end(older, "replaced", "a newer connection of this device took over");
    }
    // What it said of the hub's storage version (0040), for a hand-over to it. Best effort.
    // Each on its own: a record not written (a full disk) never keeps the hub's own out of the
    // reply, which would have the target blamed on the hub.
    try {
      this.o.lanHello?.seen(c.device, c.version, c.hubSchema);
    } catch (err) {
      this.log(`recording the hub storage version of ${c.device} failed: ${String(err)}`);
    }
    let hub: Side | null = null;
    try {
      hub = this.o.lanHello?.hub() ?? null;
    } catch (err) {
      this.log(`the hub's own storage version not given: ${String(err)}`);
    }
    // The user as 5.10 names one: its stable identifier, never the internal id.
    const stable = this.o.control.stableUser?.(c.user) ?? null;
    this.send(c, {
      id: null,
      ok: true,
      v: PROTOCOL_VERSION,
      device_id: c.device,
      ...(stable === null ? {} : { user: stable }),
      server_time: this.now(),
      limits: { ...LIMITS, inflight_sends: INFLIGHT_SENDS },
      envelope_versions: ENVELOPE_VERSIONS,
      lines,
      notices,
      ...(numbering === null ? {} : { notices_id: numbering }),
      ...(hub === null ? {} : { hub }),
    });
    // Its token's timers, auth_expiring among them now that the reply is out.
    this.token(c);
  }

  /** Ends every connection of the device, past its hello or not. */
  private endAll(device: string, code: EndCode): void {
    for (const c of [...this.all]) {
      if (c.device === device) this.end(c, code, ENDS[code] ?? code);
    }
  }

  /**
   * An event for a device (5.10: `sync.changed`, `lines.changed`): sent on its connection if it
   * has one; a device offline pulls everything when it is back (5.5).
   */
  deliver(device: string, event: DeviceEvent): void {
    const c = this.current.get(device);
    if (c !== undefined) this.send(c, event);
  }

  /** A request after hello: the control channel (5.10). */
  private request(c: Conn, frame: Record<string, unknown>): void {
    const id = frame["id"];
    if (typeof id !== "string" || id === "") {
      this.send(
        c,
        errorReply(null, {
          code: "bad_request",
          message: "a request needs an id: a non-empty string",
        }),
      );
      return;
    }
    if (c.streams.has(id)) {
      // A reply with this id would be taken for the open stream's (4.14).
      this.send(
        c,
        errorReply(null, {
          code: "bad_request",
          message: `request id ${quoted(id)} is an open stream's`,
        }),
      );
      return;
    }
    // Requests answered later (not msg.send): at most so many in flight (5.10: flow control).
    // Every request but msg.send counts while it is answered later (5.10).
    const later = frame["op"] !== "msg.send";
    if (later && c.later >= (this.o.laterPerConnection ?? LATER_PER_CONNECTION)) {
      this.send(
        c,
        errorReply(id, {
          code: "limit_reached",
          message: `at most ${this.o.laterPerConnection ?? LATER_PER_CONNECTION} such requests in flight`,
        }),
      );
      return;
    }
    let answered: unknown;
    try {
      answered = this.answer(c, id, frame);
    } catch (err) {
      this.failed(c, id, frame, err);
      return;
    }
    if (answered instanceof Promise) {
      c.later++;
      answered
        .finally(() => c.later--)
        .then(
          (result) => {
            if (result !== ANSWERED) this.send(c, okReply(id, result));
          },
          (err) => this.failed(c, id, frame, err),
        );
      return;
    }
    if (answered instanceof AfterReply) {
      this.send(c, okReply(id, answered.result));
      try {
        answered.after();
      } catch (err) {
        this.log(
          `${String(frame["op"])} from ${c.device}, after its reply: ${(err as Error).stack ?? err}`,
        );
        this.end(c, "internal", "internal error");
      }
      return;
    }
    this.send(c, okReply(id, answered));
    // A follow's first value goes after its reply (once).
    const opened = c.streams.get(id)?.opened;
    if (opened !== undefined) {
      delete (c.streams.get(id) as Follow).opened;
      opened();
    }
  }

  private failed(c: Conn, id: string, frame: Record<string, unknown>, err: unknown): void {
    if (err instanceof ControlError || err instanceof ProtocolError) {
      this.send(c, errorReply(id, err.body() as never));
      return;
    }
    this.log(`${String(frame["op"])} from ${c.device} failed: ${(err as Error).stack ?? err}`);
    this.send(c, errorReply(id, { code: "internal", message: "internal error" }));
  }

  /**
   * The connection's token (5.10): `{"event":"auth_expiring"}` five minutes before it expires;
   * not renewed by then, the connection ends with token_expired.
   */
  private token(c: Conn): void {
    for (const t of c.tokenTimers) this.timers.clearTimeout(t);
    const left = c.expiresAt - this.now();
    c.tokenTimers = [
      this.timers.setTimeout(
        () => this.end(c, "token_expired", "the access token expired"),
        Math.max(0, left),
      ),
    ];
    // auth_expiring only once hello is answered: never before the reply.
    if (c.ready) {
      c.tokenTimers.push(
        this.timers.setTimeout(
          () => this.send(c, { event: "auth_expiring" }),
          Math.max(0, left - AUTH_EXPIRING_MS),
        ),
      );
    }
  }

  /**
   * `auth.renew` (5.10): authentication checks the new token and proof against the
   * connection's device; renewed, the token's timers start over; refused, the reply carries
   * the code and the connection ends.
   */
  private async renew(
    c: Conn,
    id: string,
    f: Record<string, unknown>,
  ): Promise<Record<string, never> | typeof ANSWERED> {
    const auth = this.o.auth;
    if (auth === undefined) throw new ProtocolError("unknown_op", 'unknown request "auth.renew"');
    const r = await auth.renew(
      { device: c.device },
      { access_token: f["access_token"], dpop: f["dpop"] },
    );
    // The connection may have ended while the renewal was checked: nothing more for it.
    if (c.ended) return ANSWERED;
    if (!r.ok) {
      // The reply first, then the end as 5.10 ends a connection (the code, then 1008).
      this.send(
        c,
        errorReply(id, { code: r.code as never, message: "the access token was not renewed" }),
      );
      this.end(c, r.code, "the access token was not renewed");
      return ANSWERED;
    }
    c.expiresAt = r.expiresAt;
    this.token(c);
    return {};
  }

  /** hub_moving for a request that would change state while the hub is frozen (5.11). */
  private notFrozen(op: string): void {
    if (this.o.frozen?.() === true) {
      throw new ProtocolError(
        "hub_moving",
        `this hub is being handed over: ${op} is taken by the new hub once it is done`,
      );
    }
  }

  /** A stream for a LAN op on `c`, under the request `id`. */
  private streamPort(c: Conn, id: string): LanStreamPort {
    return {
      open: (close) => {
        let opened!: () => void;
        const whenOpened = new Promise<void>((resolve) => {
          opened = resolve;
        });
        let gone = false;
        const entry: Follow = {
          id,
          last: undefined as unknown as SeatStatus,
          current: () => ({ event: "lost", stream: id }),
          close: () => {
            gone = true;
            close();
          },
          opened,
        };
        c.streams.set(id, entry);
        return {
          id,
          opened: whenOpened,
          emit: async (frame) => {
            if (gone || c.ended) return false;
            await c.events.sendPaced(frame);
            return !gone && !c.ended;
          },
          end: (frame) => {
            if (gone || c.ended) return;
            gone = true;
            c.streams.delete(id);
            c.events.end(entry, frame);
          },
        };
      },
    };
  }

  private answer(c: Conn, id: string, f: Record<string, unknown>): unknown {
    const op = f["op"];
    // The control channel's requests need the control plane; without it they are unknown.
    const ch = (): ControlChannel => {
      if (this.o.channel === undefined) {
        throw new ProtocolError("unknown_op", `unknown request ${quoted(op)}`);
      }
      return this.o.channel;
    };
    const caller = { device: c.device, user: c.user, rulesVersions: c.rulesVersions };
    if (op === "hello") throw new ProtocolError("bad_request", "hello is only the first frame");
    // A LAN hub handing over takes no change (5.11): before anything else looks at the request.
    if (typeof op === "string" && FROZEN_OPS.has(op)) this.notFrozen(op);
    // Parameters go to the control plane as sent: it checks each of them (bad_request).
    const p = f as never;
    switch (op) {
      case "sync.pull": {
        const lines = f["lines"];
        const next = f["next"];
        // Each name is checked by the control plane, and what next holds.
        if (lines !== undefined && !Array.isArray(lines)) {
          throw new ProtocolError("bad_request", "lines must be an array of line names");
        }
        if (next !== undefined && typeof next !== "string") {
          throw new ProtocolError("bad_request", "next must be a string");
        }
        return ch().syncPull(caller, {
          ...(lines === undefined ? {} : { lines: lines as string[] }),
          ...(next === undefined ? {} : { next }),
        });
      }
      case "sync.ready":
        // What the relay holds for the device is pushed from here on (5.10).
        if (c.link !== null) this.o.relay?.ready(c.link);
        // Its accounts are reported again from here (account.report): the old ones go.
        ch().accountsReady(caller);
        return {};
      case "msg.send":
      case "msg.ack":
      case "msg.reject":
        return this.queue(c, caller, op, f);
      case "notice.ack": {
        if (this.o.notices === undefined) {
          throw new ProtocolError("unknown_op", 'unknown request "notice.ack"');
        }
        this.o.notices.acknowledge(c.device, f["seq"]);
        return {};
      }
      case "auth.renew":
        return this.renew(c, id, f);
      case "proposal.submit":
        return this.proposals(op).submit(
          c.device,
          f["proposal"],
          c.rulesVersions,
          f["without_key"],
        );
      case "proposal.get":
        return this.proposals(op).state(c.device, f["proposal_id"]);
      case "device.list":
        // Read only (5.10): the asking device's user's devices, revoked ones too.
        if (this.o.control.devicesOfUser === undefined) {
          throw new ProtocolError("unknown_op", 'unknown request "device.list"');
        }
        return this.o.control.devicesOfUser(c.user, c.device);
      case "name.register":
        return ch().nameRegister(caller, p);
      case "name.unregister":
        ch().nameUnregister(caller, p);
        return {};
      case "name.hold":
        ch().nameHold(caller, p);
        return {};
      case "name.unhold":
        ch().nameUnhold(caller, p);
        return {};
      case "line.describe":
        return ch().lineDescribe(caller, p);
      case "sub.add":
        return ch().subAdd(caller, p);
      case "sub.remove":
        ch().subRemove(caller, p);
        return {};
      case "status.report":
        ch().statusReport(caller, f);
        return {};
      case "status.get":
        return ch().statusGet(caller, p);
      case "status.list":
        return ch().statusList(caller, p);
      case "device.lines.leave":
        ch().deviceLinesLeave(caller, p);
        return {};
      case "account.report":
        ch().accountReport(caller, f);
        return {};
      case "account.list":
        return ch().accountList(caller);
      case "status.follow":
        return this.follow(c, id, ch(), caller, p);
      case "stream.close": {
        const target = typeof f["stream"] === "string" ? c.streams.get(f["stream"]) : undefined;
        if (target === undefined) {
          throw new ProtocolError(
            "bad_request",
            "stream must name an open stream of this connection",
          );
        }
        this.closeFollow(c, target);
        return {};
      }
      default:
        // Known to the local protocol (4.14) or a proposal's kind, but not a device's (5.10):
        // not_allowed. Not known at all: unknown_op.
        if (typeof op === "string" && this.o.lanOps?.ops.has(op) === true) {
          return this.o.lanOps.handle(c, op, f, this.streamPort(c, id));
        }
        if (typeof op === "string" && NOT_A_DEVICES.has(op)) {
          throw new ProtocolError("not_allowed", `${quoted(op)} is not a device's request`);
        }
        throw new ProtocolError("unknown_op", `unknown request ${quoted(op)}`);
    }
  }

  /**
   * `status.follow` (5.10): a stream; after the reply, `{"event":"state","stream":…,"status":…}`
   * with the current value, then one per change; it ends (`{"event":"end",…,"reason":…}`) when
   * the seat is released, or the device leaves the line or is revoked.
   */
  private follow(
    c: Conn,
    id: string,
    ch: ControlChannel,
    caller: { device: string; user: string },
    p: { line: string; seat: string },
  ): Record<string, never> {
    // The limit is checked before the control plane sees the request, on purpose: what it
    // answers then tells nothing of the seat.
    if (c.streams.size >= (this.o.followsPerConnection ?? FOLLOWS_PER_CONNECTION)) {
      throw new ProtocolError(
        "limit_reached",
        `at most ${this.o.followsPerConnection ?? FOLLOWS_PER_CONNECTION} follows on a connection`,
      );
    }
    let opened = false;
    const stream: Follow & { opened?: () => void } = {
      id,
      last: undefined as unknown as SeatStatus,
      current: () => ({ event: "state", stream: id, status: stream.last }),
      close: () => {},
    };
    const followed = ch.statusFollow(caller, p, {
      status: (s) => {
        stream.last = s;
        // Before the reply is out, the value is just kept: it goes first after the reply.
        if (opened && !c.ended) c.events.emit(stream, stream.current());
      },
      end: (reason) => {
        c.streams.delete(id);
        c.events.end(stream, { event: "end", stream: id, reason });
      },
    });
    stream.last = followed.status;
    stream.close = followed.close;
    stream.opened = () => {
      opened = true;
      c.events.emit(stream, stream.current());
    };
    c.streams.set(id, stream);
    return {};
  }

  /**
   * The relay's requests (5.10 "中继队列"). msg.send is answered as the relay decides it, at
   * once, so no more than one is in flight on a connection here (inflight_sends is never
   * reached).
   */
  private queue(
    c: Conn,
    caller: { device: string; user: string },
    op: "msg.send" | "msg.ack" | "msg.reject",
    f: Record<string, unknown>,
  ): unknown {
    const relay = this.o.relay;
    if (relay === undefined || c.link === null) {
      throw new ProtocolError("unknown_op", `unknown request ${quoted(op)}`);
    }
    if (op === "msg.send") return relay.send(caller, f["envelope"]);
    if (op === "msg.reject") {
      relay.reject(c.link, {
        message_id: f["message_id"],
        seat: f["seat"],
        reason: f["reason"],
      });
      return {};
    }
    const q = f["queue"] as Record<string, unknown> | undefined;
    if (
      typeof q !== "object" ||
      q === null ||
      typeof q["id"] !== "string" ||
      !Number.isInteger(q["seq"]) ||
      (q["seq"] as number) < 0
    ) {
      throw new ProtocolError("bad_request", "queue must be {id, seq}");
    }
    relay.ack(c.link, { id: q["id"], seq: q["seq"] as number });
    return {};
  }

  private proposals(op: string): DeviceProposals {
    if (this.o.proposals === undefined) {
      throw new ProtocolError("unknown_op", `unknown request ${quoted(op)}`);
    }
    return this.o.proposals;
  }

  private closeFollow(c: Conn, f: Follow): void {
    c.streams.delete(f.id);
    c.events.forget(f);
    f.close();
  }

  /** Sends a frame; `flushed` once it is off to the socket. */
  private send(c: Conn, value: unknown, flushed?: () => void): void {
    if (c.ended) return;
    // Checked before writing, so the most it holds is the limit and one frame.
    if (c.ws.bufferedAmount > (this.o.sendBufferLimit ?? SEND_BUFFER_LIMIT)) {
      // A reader this far behind is not kept: what it is sent would pile up without bound.
      this.gone(c);
      return;
    }
    c.ws.send(JSON.stringify(value), flushed);
  }

  /**
   * Ends a connection: an error frame with id null (unless `code` is null: the reason was
   * already sent), then close 1008 (5.10).
   */
  private end(c: Conn, code: EndCode | null, message: string): void {
    if (c.ended) return;
    if (code !== null) c.ws.send(endFrame(code, message));
    c.ended = true;
    c.ws.close(CLOSE_CODE, code ?? "");
    this.detach(c);
  }

  /** Two pings unanswered: the connection is gone. */
  private gone(c: Conn): void {
    c.ended = true;
    c.ws.terminate();
    this.detach(c);
  }

  private closed(c: Conn): void {
    c.ended = true;
    this.detach(c);
  }

  /** The connection no longer counts; the device's last one gone starts the grace period. */
  private detach(c: Conn): void {
    c.heartbeat.stop();
    this.timers.clearTimeout(c.helloTimer);
    for (const t of c.tokenTimers) this.timers.clearTimeout(t);
    for (const f of [...c.streams.values()]) this.closeFollow(c, f);
    if (c.link !== null) this.o.relay?.disconnect(c.link);
    if (!this.all.delete(c)) return;
    this.o.lanOps?.closed?.(c);
    if (!c.ready) this.unwait(c);
    if (this.current.get(c.device) === c) {
      this.current.delete(c.device);
      this.grace.gone(c.device);
    }
  }

  /** A connection no longer waits for its hello (it said it, or it is gone). */
  private unwait(c: Conn): void {
    const n = (this.waiting.get(c.device) ?? 1) - 1;
    if (n > 0) this.waiting.set(c.device, n);
    else this.waiting.delete(c.device);
  }

  private lost(device: string): void {
    try {
      this.o.control.deviceLost(device);
    } catch (err) {
      this.log(`telling ${device} lost failed: ${String(err)}`);
    }
  }
}

/**
 * Requests a device may not make (5.10: what its token can do is a closed list): those of the
 * local protocol (4.14) that are not on it, and the kinds of proposals.
 */
const NOT_A_DEVICES: ReadonlySet<string> = new Set([
  "adapter.attach",
  "adapter.claim",
  "adapter.exited",
  "adapter.failed",
  "adapter.sessions",
  "adapter.started",
  "cap.set",
  "inbox.ack",
  "inbox.take",
  "line.list",
  "local.status",
  "local.stop",
  "log.follow",
  "log.query",
  "msg.get",
  "msg.publish",
  "msg.recent",
  "queue.list",
  "rules.check",
  "rules.explain",
  "rules.forget",
  "seat.leave",
  "seat.rebind",
  "seat.register",
  "seat.report",
  "seat.start",
  "seat.wait",
  "source.register",
  "sub.exists",
  "sub.list",
  "device.approve",
  "device.revoke",
  "join_key.issue",
  "line.create",
  "device.lines",
  "passkey.add",
  "passkey.remove",
]);

/** A value from a frame, quoted for a message: at most 64 characters of it. */
function quoted(value: unknown): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return JSON.stringify(text.length > 64 ? `${text.slice(0, 64)}…` : text);
}

/** A request whose reply was already sent by its handler. */
const ANSWERED = Symbol("answered");

/** What a connection is told when the relay ends it. */
const ENDS: Record<string, string> = {
  replaced: "a newer connection of this device took over",
  revoked: "this device is revoked",
  not_admitted: "this device's user is not admitted",
  internal: "the relay could not go on with this connection; reconnect",
  bad_credential: "this device's credential is not valid",
  token_expired: "the access token expired",
  reregister_required: "this device must register again",
};

/** Refuses an upgrade with a plain HTTP reply and closes the socket. */
function reject(
  socket: Duplex,
  status: number,
  headers: Record<string, string>,
  body: string,
): void {
  const reason =
    { 400: "Bad Request", 401: "Unauthorized", 404: "Not Found", 429: "Too Many Requests" }[
      status
    ] ?? "Internal Server Error";
  const lines = [
    `HTTP/1.1 ${status} ${reason}`,
    ...Object.entries({
      ...headers,
      "Content-Length": String(Buffer.byteLength(body)),
      Connection: "close",
    }).map(([k, v]) => `${k}: ${v}`),
  ];
  // Closed for good once written, so a peer keeping its side open does not hold it (as ws
  // does when it refuses a handshake).
  socket.once("finish", () => socket.destroy());
  socket.end(`${lines.join("\r\n")}\r\n\r\n${body}`);
}
