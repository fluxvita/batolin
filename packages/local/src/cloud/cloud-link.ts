// The local process's side of the cloud (4.15 "云端登记", 5.10 "连接"): it looks at cloud.json
// every CHECK_MS (by the file's identity, as config.json is cached) and keeps one connection
// for what it says, made once the file is there, made again when it changes, closed when it
// goes. The same look notices waking up (the clock jumped past the look's own interval) and a
// network change (the machine's addresses changed): both connect again at once with the
// back-off reset (5.10); but an open connection is left alone while the address it goes from is
// still the machine's (macOS gives awdl0 and llw0 a new link-local address every few minutes);
// and except after replaced, revoked or reregister_required, which wait for
// `batolin device connect` (device.connect, 4.14).
//
// local.status's `cloud` (4.14) comes from here: `none` without a usable cloud.json and device
// key, else the connection's state.

import { lstatSync } from "node:fs";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { isErrorCode, ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  DEVICE_KEY_FILE,
  type DeviceKey,
  type DeviceKeyState,
  readDeviceKey,
} from "../device-key.ts";
import { certificateCode } from "../hub/lan/join-check-code.ts";
import { discover, type Found } from "../hub/lan/mdns/service.ts";
import {
  type AddressCheck,
  checkAnyMoved,
  checkMoved,
  type MovedContent,
  movedAddressProblem,
} from "../hub/lan/moved.ts";
import { type ObservedHub, observeHub } from "../hub/lan/observe.ts";
import {
  type Followed,
  GO_BACK_MS,
  type HubFollows,
  type PinnedHub,
} from "../local/store/hub-follows.ts";
import { cloudAddress } from "./address.ts";
import {
  CLOUD_FILE,
  type CloudFile,
  type CloudFileState,
  certificateFingerprint,
  readCloudFile,
  writeCloudFile,
} from "./cloud-file.ts";
import {
  CloudConnection,
  ConnectionLost,
  type ConnectionOptions,
  type ConnectionState,
  type ConnectionTimers,
  LAN_BACKOFF_MAX_MS,
  REAL_TIMERS,
} from "./connection.ts";
import { type Upstream, upstreamOf } from "./deployment.ts";
import {
  byNamesHere,
  type HubOp,
  type Incoming,
  LineNames,
  NotThatLine,
  type Outgoing,
  type TwoNames,
} from "./line-names.ts";
import type { LastFailure } from "./local-network.ts";
import { pinnedFetch, pinnedTls, pinOf } from "./pinned.ts";
import { CloudStreams, type StreamHandlers } from "./streams.ts";
import type { CloudSync } from "./sync.ts";
import { TokenClient } from "./token-client.ts";
import { type DialOptions, dial } from "./websocket.ts";

/** How often cloud.json, the clock and the network are looked at. */
export const CHECK_MS = 2_000;
/** A look this much later than due means the machine slept. */
export const WAKE_GAP_MS = 10_000;

/** none: no cloud.json; unusable: cloud.json there, but it or the device key cannot be used. */
export type CloudState = "none" | "unusable" | ConnectionState;

/** 4.14 local.status `cloud` (as of !220). */
export interface CloudStatus {
  state: CloudState;
  /** cloud.json's, when it can be read (null for none, or a refused cloud.json). */
  origin: string | null;
  device_id: string | null;
  /** Why cloud.json or the device key cannot be used; null otherwise. */
  problem: string | null;
  /** The cloud's clock minus this device's (ms), from the last token reply; null before one. */
  skew_ms: number | null;
  /** cloud.json's mode (cloud, lan), null with none (4.14). */
  mode: string | null;
  /** When a connection was last accepted (RFC 3339), null: never (4.14, 5.11). */
  last_connected_at: string | null;
  /** Why the last try to connect failed; null while connected, and before any (#1183). */
  last_failure: LastFailure | null;
  /**
   * While a LAN hub is not reached: a hub of its network that was found and not followed, and why
   * (decision 0052); null when none was. Waiting does not bring this device to it.
   */
  not_followed: { origin: string; why: string } | null;
  /**
   * The LAN hub is there and waits for a person's answer at its computer (0052): another hub was
   * made with its key. This device stays with it, and nothing goes through meanwhile.
   */
  hub_waiting: boolean;
  /** The LAN hub is there and says it has no such device (5.11); not that it was revoked. */
  not_known: boolean;
  /**
   * While a LAN hub is not reached: the hubs of its network found, each well signed for and with
   * another certificate, that this device does not follow yet (0052).
   */
  other_hubs: OtherHub[];
  /** This device went over to a hub with another certificate, and can still go back; or null. */
  hub_followed: HubFollowed | null;
}

/** A hub that could be followed (4.14 `other_hubs`). */
export interface OtherHub {
  origin: string;
  /** Its certificate's code. */
  certificate: string;
  /**
   * When it is followed at the soonest (RFC 3339), while the pinned one is not seen; null: never
   * by itself, a person went back from it.
   */
  until: string | null;
}

/** That this device went over (4.14 `hub_followed`). */
export interface HubFollowed {
  at: string;
  /** Where the hub before was, and the codes of both certificates. */
  from: string;
  from_certificate: string;
  certificate: string;
  /** Until when it can go back. */
  until: string;
  /** Whether a person was told; when, and when they put it away on the page (Unix ms, null). */
  seen: boolean;
  said_at: number | null;
  put_away_at: number | null;
}

/** What CloudLink needs of a connection (CloudConnection). */
export interface Link {
  readonly state: ConnectionState;
  start(): void;
  stop(): void;
  /** Waking up, a network change: again at once, unless stopped (replaced, revoked, …). */
  wake(): void;
  /** device.connect: again at once, also out of the stopped states. */
  connectNow(): void;
  /** A LAN hub's `hub` in the last hello reply (0040, CloudConnection). */
  hubOfHello?(): unknown;
  /** Whether the last hello reply says messages from and to people are taken (0042). */
  takesPeople?(): boolean;
  takesParts?(): boolean;
  /** Whether the hub answers that it waits for a person (0052, CloudConnection). */
  hubWaits?(): boolean;
  /** Whether the hub last said that it has no such device (connection.ts). */
  notKnown?(): boolean;
  /** Dropped and made again after `afterMs` at the least, backing off (CloudConnection). */
  reconnectLater?(why: string, afterMs: number): void;
  /**
   * A request on the connection (CloudConnection.request): ConnectionLost when not connected.
   * `named` is told the request's id just before it is sent.
   */
  request(op: HubOp, params: Outgoing, named?: (id: string) => void): Promise<Incoming>;
  /** The cloud's clock minus the device's (ms), from the last token reply; null before one. */
  skew(): number | null;
  /** The current connection's number, null while not connected (CloudConnection). */
  connectionId?(): number | null;
  /** The machine's address the open connection goes from; null: none, or not known. */
  localAddress?(): string | null;
  /** Why its last try failed (CloudConnection.lastFailure). */
  lastFailure?(): LastFailure | null;
}

/**
 * What a part of the local process hangs on the cloud connection: each connection's hello
 * reply (with the port to make requests on), its events, and its state. Every handler gets the
 * hello and the states; an event goes to the handlers in order until one takes it (true).
 */
export interface CloudHandler {
  hello?(reply: Record<string, unknown>, port: CloudPort): void | Promise<void>;
  event?(frame: Record<string, unknown>): boolean;
  state?(state: ConnectionState): void;
}

/** A handler as a connection has it: what comes in is as the hub says it (line-names.ts). */
export interface LinkHandler {
  hello?(reply: Incoming, port: Pick<Link, "request">): void | Promise<void>;
  event?(frame: Incoming): boolean;
  state?(state: ConnectionState): void;
}

/** Requests on the connection a hello came on (CloudConnection.request). */
export interface CloudPort {
  request(op: HubOp, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export interface LinkParams {
  key: DeviceKey;
  file: CloudFile;
  version: string;
  log(line: string): void;
  /** Given each connection's hello, events and states, in order (CloudHandler). */
  handlers?: readonly LinkHandler[];
  /** The relay queue position made durable, for hello's `queue` (5.10); null: from the start. */
  queue?: () => { id: string; seq: number } | null;
}

export interface CloudLinkOptions {
  /** The checked data directory. */
  home: string;
  version: string;
  log(line: string): void;
  now?: () => number;
  timers?: ConnectionTimers;
  checkMs?: number;
  readFile?: (home: string) => CloudFileState;
  readKey?: (home: string) => DeviceKeyState;
  /** The machine's addresses as one string; a change is a network change. */
  addresses?: () => string;
  makeLink?: (p: LinkParams) => Link;
  /** The lines that have one name here and another on this hub (0043). */
  lineNames?: () => readonly TwoNames[];
  /** An event was refused, as its line has no name here. */
  refused?: (event: string) => void;
  /** Given each connection's hello, events and states, in order (CloudHandler). */
  handlers?: readonly CloudHandler[];
  /**
   * The cache of the cloud's lines (CloudSync): made this cloud's and device's when cloud.json
   * names them, cleared when cloud.json goes.
   */
  cache?: Pick<CloudSync, "clear" | "claim">;
  /** Called at each look while connected (the declared seats, reconciled when they change). */
  onConnectedLook?: () => void;
  /** The relay queue position made durable for this device (hello's `queue`, 5.10). */
  queue?: (deviceId: string) => { id: string; seq: number } | null;
  /**
   * A checked hub.moved this device takes as the new hub's own (the target of the hand-over,
   * 5.11): the origin it reaches its own hub at instead of the address; null when not its own.
   * Asked before cloud.json is written.
   */
  ownMoved?: (moved: unknown, content: MovedContent) => string | null;
  /** How a hub.moved's address is checked (moved.ts AddressCheck); in-process only (tests). */
  movedAddress?: AddressCheck;
  /** What this device went over to, and back from, kept (the store; 0052). */
  follows?: HubFollows;
  /** How long the pinned hub is looked for before another is followed (tests). */
  followAfterMs?: number;
  /** When a connection was last accepted, kept (the store; across restarts). */
  lastConnected?: { get(link: string): number | null; set(link: string, ms: number): void };
  /**
   * Finding a LAN hub again by mDNS (5.11 "地址变了"): the hubs found nearby, and a connection
   * observing one's certificate. The real ones by default; tests give their own.
   */
  findHub?: {
    discover?: () => Promise<Found[]>;
    observe?: (origin: string) => Promise<ObservedHub>;
  };
}

/**
 * The connections a real device makes. Tests reach a cloud on a loopback address with `reach`:
 * where the connection dials, and a fetch that sends the cloud's addresses there.
 */
export function realLink(
  p: LinkParams,
  reach?: { connect: NonNullable<DialOptions["connect"]>; fetch: typeof fetch },
): Link {
  const address = cloudAddress(p.file.origin);
  // A LAN hub: its certificate pinned, for the token endpoint and the device connection alike.
  const pin = pinOf(p.file);
  const fetcher = reach?.fetch ?? (pin === null ? undefined : pinnedFetch(pin));
  const tokens = new TokenClient({
    key: p.key,
    address,
    ...(fetcher === undefined ? {} : { fetch: fetcher }),
    // A LAN hub's renewal names its network (5.11).
    ...(p.file.mode === "lan" ? { audience: `lan:${p.file.network_id}` } : {}),
  });
  const connect = reach?.connect;
  const handlers = p.handlers ?? [];
  const conn: CloudConnection = new CloudConnection({
    key: p.key,
    address,
    version: p.version,
    renew: () => tokens.renew(),
    dial,
    ...(connect === undefined ? {} : { connect }),
    ...connectionOptionsFor(p.file),
    // Where the relay's queue was made durable to (5.10 hello `queue`).
    queue: () => p.queue?.() ?? null,
    onHello: (reply) => dispatchHello(handlers, reply, conn, p.log),
    onEvent: (f) => dispatchEvent(handlers, f, p.log),
    onState: (state) => {
      dispatchState(handlers, state, p.log);
      p.log(`cloud: ${state}`);
    },
    log: p.log,
    skew: () => tokens.skew(),
  });
  return conn;
}

/**
 * What the last connection is recorded against (local.status's last_connected_at): a LAN hub's
 * network (the same across a hand-over, as the hub is), a public deployment's origin. Joined
 * elsewhere, the time recorded for the other is not shown as this one's.
 */
export function linkOf(file: CloudFile): string {
  return file.mode === "lan" && typeof file.network_id === "string"
    ? `lan:${file.network_id}`
    : file.origin;
}

/**
 * What a connection takes from cloud.json: a LAN hub's certificate pinned (pinned.ts), and its
 * reconnections backed off to a minute at most (5.11: a hub on the same network comes back
 * sooner); a public deployment's, neither.
 */
export function connectionOptionsFor(
  file: CloudFile,
): Pick<ConnectionOptions, "tls" | "backoffMaxMs"> {
  const pin = pinOf(file);
  return {
    ...(pin === null ? {} : { tls: pinnedTls(pin) }),
    ...(file.mode === "lan" ? { backoffMaxMs: LAN_BACKOFF_MAX_MS } : {}),
  };
}

/**
 * Whether a link made for `a` serves `b` as it is: the same cloud and device, and the same of
 * what the link was made with (a LAN hub's pinned certificate, its fingerprint, the network its
 * renewals name, the epoch). Only the name may differ (device_name).
 */
function sameLink(a: CloudFile, b: CloudFile): boolean {
  return (
    a.origin === b.origin &&
    a.device_id === b.device_id &&
    (a.mode ?? "cloud") === (b.mode ?? "cloud") &&
    a.certificate === b.certificate &&
    a.fingerprint === b.fingerprint &&
    a.network_id === b.network_id &&
    a.epoch === b.epoch
  );
}

/** hello to every handler; what one throws or rejects is logged, the others still get it. */
export function dispatchHello(
  handlers: readonly LinkHandler[],
  reply: Incoming,
  port: Pick<Link, "request">,
  log: (line: string) => void,
): void {
  for (const h of handlers) {
    try {
      Promise.resolve(h.hello?.(reply, port)).catch((err: unknown) =>
        log(`cloud: a hello handler failed: ${String(err)}`),
      );
    } catch (err) {
      log(`cloud: a hello handler failed: ${String(err)}`);
    }
  }
}

/** An event to the handlers in order until one takes it; false when none did. */
export function dispatchEvent(
  handlers: readonly LinkHandler[],
  frame: Incoming,
  log: (line: string) => void,
): boolean {
  for (const h of handlers) {
    try {
      if (h.event?.(frame) === true) return true;
    } catch (err) {
      log(`cloud: an event handler failed: ${String(err)}`);
    }
  }
  return false;
}

/** A state to every handler; what one throws is logged. */
export function dispatchState(
  handlers: readonly LinkHandler[],
  state: ConnectionState,
  log: (line: string) => void,
): void {
  for (const h of handlers) {
    try {
      h.state?.(state);
    } catch (err) {
      log(`cloud: a state handler failed: ${String(err)}`);
    }
  }
}

/**
 * Whether `address`, a connection's own end, is still the machine's: one of `addresses` (as
 * machineAddresses gives them), or loopback, which does not go.
 */
export function stillHere(address: string, addresses: string): boolean {
  // A socket may give an IPv4 address as IPv6 (::ffff:), and a link-local one with its zone.
  const bare = address.replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");
  if (bare === "::1" || (isIPv4(bare) && bare.startsWith("127."))) return true;
  return addresses.split(",").includes(bare);
}

/** The machine's non-internal addresses; "" when they cannot be read (a restricted sandbox). */
function machineAddresses(): string {
  try {
    const all = Object.values(networkInterfaces()).flatMap((list) =>
      (list ?? []).filter((a) => !a.internal).map((a) => a.address),
    );
    return all.sort().join(",");
  } catch {
    return "";
  }
}

/** What device.connect found: connecting again, or why it cannot. */
export type ConnectResult = "connecting" | "not_joined" | "unusable";

/** The states only `batolin device connect` leaves (5.10). */
const WAITING = new Set<CloudState>(["replaced", "revoked", "reregister_required"]);

/** 5.11 "地址变了" (initial values): failures in a row before looking, and the looks' backoff. */
export const SEEK_AFTER = 3;
export const SEEK_FIRST_MS = 30_000;
export const SEEK_MAX_MS = 5 * 60_000;
/** The most one try (or the discovery) may take, and a whole look. */
export const SEEK_TRY_MS = 12_000;
export const SEEK_DEADLINE_MS = 60_000;
/**
 * How long this device looks for the pinned hub, in a row and without seeing it once, before it
 * follows one with another certificate (0052, initial value): longer than a hub takes to start anew.
 */
export const FOLLOW_AFTER_MS = 10 * 60_000;
/** The most other hubs told of. */
const OTHERS_MAX = 8;
const TIMED_OUT = Symbol("timed out");

/** One try of a hub found: whether it still counts, what may be followed, and what it found. */
interface Try {
  on: boolean;
  /** The certificate a person said to follow, at once. */
  asked: string | null;
  others: (OtherHub & { fingerprint: string })[];
}

/** Test-only: `discover` finds the hubs of the network, by mDNS; how long before another is followed. */
export const seekHooks = { discover: () => discover(), followAfterMs: FOLLOW_AFTER_MS };

/** An event refused for its line's name is said at most this often. */
const REFUSED_SAID_MS = 10 * 60_000;

export class CloudLink {
  private readonly o: CloudLinkOptions;
  /** When an event was last said to be refused: the hub may send one after the other. */
  private refusedAt = -Infinity;
  /** What its hub calls the lines that have another name here. */
  readonly names: LineNames;
  private readonly now: () => number;
  private readonly timers: ConnectionTimers;
  private readonly checkMs: number;
  private readonly addresses: () => string;
  private current: { file: CloudFile; link: Link } | null = null;
  /**
   * The identities of cloud.json and the device key at the last look, so unchanged files are
   * not read again; undefined until the first look, which always reads.
   */
  private identity: string | undefined = undefined;
  /** Without a connection: whether cloud.json was missing, or it (or the key) unusable. */
  private lastRead: "absent" | "unusable" = "absent";
  /**
   * The link a hub.moved was followed on, until it is read anew: a second one on it (the same
   * turn of the event loop, before the reading) is not followed, whatever its epoch.
   */
  private followedOn: { file: CloudFile; link: Link } | null = null;
  /** Connections failed in a row since the last one that connected (5.11 "地址变了"). */
  private failures = 0;
  /** When the hub may be looked for by mDNS next, and the gap after that (a backoff). */
  private nextSeek = 0;
  private seekGap = SEEK_FIRST_MS;
  private seeking = false;
  /** Since when `file`'s hub is looked for, not seen once; null: it is not looked for. */
  private search: { file: CloudFile; since: number } | null = null;
  /** What the last look found, this device could follow, and did not. */
  private others: Try["others"] = [];
  /** cloud.json's contents when it is read but cannot be used (the key), else null. */
  private unusableFile: CloudFile | null = null;
  private lastLook = 0;
  private lastAddresses = "";
  private timer: unknown = null;
  private problemNow: string | null = null;
  private readonly streams: CloudStreams;
  /** Whether the connection last accepted was the first to its network. */
  private first = false;
  private notFollowed: CloudStatus["not_followed"] = null;

  /**
   * A LAN hub's hub.moved (5.10 event, 5.11 "移交中枢"): checked against what cloud.json pins
   * (moved.ts checkMoved: the pinned hub's signature over the bytes as they came, this network,
   * a later epoch, not expired, an IP's address, a certificate a hub makes and its fingerprint);
   * followed: cloud.json rewritten with the new address, certificate, fingerprint and epoch, and
   * read again at once, so that the link is made anew with the new pin. Anything else, not
   * followed, logged; cloud.json as it was.
   */
  /** The connection's states, counted: after SEEK_AFTER failures in a row, the hub looked for. */
  private readonly lost: CloudHandler = {
    state: (s) => {
      if (s === "connected") {
        try {
          const file = this.current?.file;
          if (file !== undefined) {
            this.first = this.o.lastConnected?.get(linkOf(file)) == null;
            this.o.lastConnected?.set(linkOf(file), this.now());
          }
        } catch (err) {
          this.o.log(`cloud: recording the connection: ${String(err)}`);
        }
        this.failures = 0;
        this.searchOver();
        this.notFollowed = null;
        this.nextSeek = 0;
        this.seekGap = SEEK_FIRST_MS;
        return;
      }
      if (s !== "offline") return;
      // The pinned hub answers, and waits for a person (0052): it is not lost, and not left for
      // another made with its key.
      if (this.current?.link.hubWaits?.() === true) {
        this.failures = 0;
        this.searchOver();
        return;
      }
      this.failures += 1;
      if (this.failures >= SEEK_AFTER) void this.seek();
    },
  };

  private readonly moved: CloudHandler = {
    event: (f) => {
      if (f["event"] !== "hub.moved") return false;
      this.followMoved(f["moved"]);
      return true;
    },
  };

  constructor(o: CloudLinkOptions) {
    this.o = o;
    this.names = new LineNames(() => this.o.lineNames?.() ?? []);
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? REAL_TIMERS;
    this.checkMs = o.checkMs ?? CHECK_MS;
    this.addresses = o.addresses ?? machineAddresses;
    this.streams = new CloudStreams(o.log);
  }

  start(): void {
    if (this.timer !== null) return;
    this.lastAddresses = this.guard("reading the addresses", () => this.addresses()) ?? "";
    this.lastLook = this.now();
    this.look();
  }

  stop(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.current?.link.stop();
    this.current = null;
    this.identity = undefined;
  }

  /**
   * A request to the cloud on the current connection, for the local process's requests that
   * the cloud decides (names, subscriptions, proposals): resolves with the reply frame (`{id,
   * ok, result}` or `{id, ok, error}`, 4.14). Without an answer it rejects with ProtocolError
   * `offline` (5.10 "离线时"), whose `sent` says whether the request went out: false when
   * there is no connection (no cloud.json, or not past hello), true when the reply did not
   * come in time or the connection went after it was sent (the cloud may have carried it out).
   */
  async request(op: HubOp, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.current === null) {
      throw new ProtocolError("offline", "this device has not joined a cloud or a LAN hub", {
        sent: false,
      });
    }
    return this.ask(this.current.link, op, params);
  }

  /** Something of a line the hub has under a name that is another line's here: not taken (0043). */
  private refused(frame: Incoming): void {
    const at = this.now();
    if (at - this.refusedAt < REFUSED_SAID_MS) return;
    this.refusedAt = at;
    this.o.log(`cloud: ${String(frame["event"])} of a line whose name is another's here: refused`);
    this.o.refused?.(String(frame["event"]));
  }

  /** What this device is joined to, as a person is told: "the hub" (a LAN hub) or "the cloud". */
  upstream(): Upstream {
    return upstreamOf(this.current?.file.mode ?? this.unusableFile?.mode ?? null);
  }

  /** A request on `link`; ConnectionLost becomes ProtocolError offline (with `sent`). */
  private async ask(
    link: Link,
    op: HubOp,
    params: Record<string, unknown>,
    named?: (id: string) => void,
  ): Promise<Record<string, unknown>> {
    try {
      const there = this.names.out(op, params);
      return this.names.reply(op, await link.request(op, there, named));
    } catch (err) {
      if (err instanceof NotThatLine) throw new ProtocolError("not_joined", err.message);
      if (!(err instanceof ConnectionLost)) throw err;
      const sent = err.why !== "not_connected";
      const message =
        err.why === "not_connected"
          ? `${this.upstream()} cannot be reached now`
          : err.why === "no_reply"
            ? `${this.upstream()} did not answer ${op} in time; it may have been carried out`
            : `the connection went before ${this.upstream()} answered ${op}; it may have been carried out`;
      throw new ProtocolError("offline", message, { sent });
    }
  }

  /**
   * Opens a stream (5.10 status.follow): resolves once the cloud answers, with close(), which
   * sends stream.close. The stream's events go to `handlers.onEvent` in order, those the cloud
   * sent before its reply included (kept, and handed over just after this resolves), never to
   * the connection's handlers; `onEnd` is told once: the cloud's `end` reason, or offline when
   * the connection goes. Rejects with ProtocolError: offline (as request), or the cloud's
   * refusal (a code 4.14 does not have is internal, with cloud_code).
   */
  async openStream(
    op: HubOp,
    params: Record<string, unknown>,
    handlers: StreamHandlers,
  ): Promise<{ close(): void }> {
    if (this.current === null) {
      throw new ProtocolError("offline", "this device has not joined a cloud or a LAN hub", {
        sent: false,
      });
    }
    const link = this.current.link;
    const sent: { id: string | null } = { id: null };
    let reply: Record<string, unknown>;
    try {
      reply = await this.ask(link, op, params, (id) => {
        sent.id = id;
        this.streams.opening(id, handlers);
      });
    } catch (err) {
      if (sent.id !== null) this.streams.failed(sent.id);
      throw err;
    }
    const stream = sent.id ?? "";
    if (reply["ok"] !== true) {
      this.streams.failed(stream);
      const error = (reply["error"] ?? {}) as Record<string, unknown>;
      const code = typeof error["code"] === "string" ? error["code"] : "internal";
      const message = typeof error["message"] === "string" ? error["message"] : code;
      throw isErrorCode(code)
        ? new ProtocolError(code, message)
        : new ProtocolError("internal", `${this.upstream()} refused ${op}: ${code}: ${message}`, {
            cloud_code: code,
          });
    }
    // Handed over once the caller has the stream: after this resolves, before what comes next.
    setImmediate(() => this.streams.opened(stream));
    return {
      close: () => {
        if (!this.streams.closed(stream)) return;
        link.request("stream.close", this.names.out("stream.close", { stream })).catch(() => {
          // Gone with the connection: the stream went with it.
        });
      },
    };
  }

  /**
   * Something keeps failing on the connection (a relay item, sync.ready): it is made again
   * after `afterMs` at the least, backing off, not at once.
   */
  reconnectLater(why: string, afterMs: number): void {
    this.current?.link.reconnectLater?.(why, afterMs);
  }

  /** This device's id on the cloud (cloud.json's device_id), or null when not joined. */
  /** The control connection's number now: it changes with every new connection; null: none. */
  connectionId(): number | null {
    return this.current?.link.connectionId?.() ?? null;
  }

  deviceId(): string | null {
    return this.current?.file.device_id ?? null;
  }

  /**
   * Why this device does not connect though cloud.json is there (refused, no device key, or
   * another key's device_id), for local.status and doctor; null when nothing stands in the way
   * (or there is no cloud.json).
   */
  lastProblem(): string | null {
    return this.problemNow;
  }

  /**
   * The cloud's clock minus this device's, in milliseconds, from the last token reply (5.10:
   * a proof more than 60 s off is refused); null before one, or without a connection.
   */
  skew(): number | null {
    return this.current?.link.skew() ?? null;
  }

  /**
   * What the LAN hub said of itself in the last hello reply (0040: its device's name, batolin
   * version and hub storage version), as given; null before a reply, undefined when it had none.
   */
  hubOfHello(): unknown {
    const link = this.current?.link;
    // Kept apart: null (no reply yet) and undefined (a reply without `hub`).
    return link?.hubOfHello === undefined ? null : link.hubOfHello();
  }

  /** Whether the hub said, on the last connection, that it takes people's messages (0042). */
  takesPeople(): boolean {
    return this.current?.link?.takesPeople?.() === true;
  }

  /** Whether it said that it takes quotes and files with them (0059). */
  takesParts(): boolean {
    return this.current?.link?.takesParts?.() === true;
  }

  /** The certificate of the LAN hub that says it has no such device as this one; else null. */
  knownNotBy(): string | null {
    const now = this.current;
    if (now === null || now.file.mode !== "lan" || now.link.notKnown?.() !== true) return null;
    return now.file.fingerprint ?? null;
  }

  status(): CloudStatus {
    if (this.current !== null) {
      return {
        state: this.current.link.state,
        origin: this.current.file.origin,
        device_id: this.current.file.device_id,
        problem: null,
        skew_ms: this.current.link.skew(),
        mode: this.current.file.mode ?? "cloud",
        last_connected_at: this.lastConnectedIso(this.current.file),
        last_failure:
          this.current.link.state === "connected"
            ? null
            : (this.current.link.lastFailure?.() ?? null),
        not_followed: this.current.link.state === "connected" ? null : this.notFollowed,
        hub_waiting:
          this.current.link.state !== "connected" && this.current.link.hubWaits?.() === true,
        not_known: this.knownNotBy() !== null,
        other_hubs:
          this.current.link.state === "connected"
            ? []
            : this.others.map(({ fingerprint: _, ...o }) => o),
        hub_followed: this.hubFollowed(this.current.file),
      };
    }
    // Unusable while a problem stands (lastRead is "unusable" for any cloud.json that is read).
    if (this.problemNow !== null) {
      return {
        state: "unusable",
        origin: this.unusableFile?.origin ?? null,
        device_id: this.unusableFile?.device_id ?? null,
        problem: this.problemNow,
        skew_ms: null,
        mode: this.unusableFile?.mode ?? null,
        last_connected_at: this.lastConnectedIso(this.unusableFile ?? null),
        last_failure: null,
        not_followed: null,
        hub_waiting: false,
        not_known: false,
        other_hubs: [],
        hub_followed: null,
      };
    }
    return {
      state: "none",
      origin: null,
      device_id: null,
      problem: null,
      skew_ms: null,
      mode: null,
      last_connected_at: null,
      last_failure: null,
      not_followed: null,
      hub_waiting: false,
      not_known: false,
      other_hubs: [],
      hub_followed: null,
    };
  }

  private hubFollowed(file: CloudFile): HubFollowed | null {
    const step = this.guard("reading what was followed", () => this.lastStep(file)) ?? null;
    if (step === null) return null;
    return {
      at: new Date(step.at).toISOString(),
      from: step.from.origin,
      from_certificate: certificateCode(step.from.fingerprint),
      certificate: certificateCode(file.fingerprint as string),
      until: new Date(step.at + GO_BACK_MS).toISOString(),
      seen: step.seen,
      said_at: step.seen ? (step.said_at ?? step.at) : null,
      put_away_at: step.put_away_at ?? null,
    };
  }

  /** A person was told that this device went over, or put it away on the page. False: before. */
  hubFollowedSeen(putAway = false): boolean {
    const file = this.current?.file;
    if (file?.fingerprint === undefined) return false;
    return this.o.follows?.markSeen(linkOf(file), file.fingerprint, putAway) ?? false;
  }

  private lastStep(file: CloudFile): Followed | null {
    if (file.mode !== "lan" || file.fingerprint === undefined) return null;
    return this.o.follows?.last(linkOf(file), file.fingerprint) ?? null;
  }

  /** The pinned hub was seen, or looking for it begins anew: nobody else's turn comes nearer. */
  private searchOver(): void {
    this.search = null;
    this.others = [];
  }

  /**
   * device.connect with `certificate` (4.14): a person at this device, shown that code, says to
   * follow that hub now. Of those found at the last look; tried once more, as seek() does.
   */
  async follow(certificate: string): Promise<"followed" | "pinned" | "gone"> {
    const code = (s: string) => s.replace(/-/g, "").toUpperCase();
    const file = this.current?.file;
    const other = this.others.find((o) => code(o.certificate) === code(certificate));
    if (file === undefined || other === undefined) return "gone";
    const live: Try = { on: true, asked: other.fingerprint, others: [] };
    const r = await this.within(this.tryFound(file, other.origin, live), SEEK_TRY_MS);
    live.on = false;
    return r === "followed" || r === "pinned" ? r : "gone";
  }

  /**
   * device.connect with `back` (4.14): pins again what was pinned before this device went over;
   * what it went over to is not followed again. Null when there is nothing to go back to.
   */
  goBack(): PinnedHub | null {
    const file = this.current?.file;
    const step = file === undefined ? null : this.lastStep(file);
    if (file === undefined || step === null) return null;
    const disk = (this.o.readFile ?? readCloudFile)(this.o.home);
    if (disk.kind !== "present" || disk.file.fingerprint !== file.fingerprint) return null;
    this.o.follows?.goBack(linkOf(file), file.device_id, step);
    writeCloudFile(this.o.home, { ...file, ...step.from });
    this.o.log(`cloud: gone back to the hub at ${step.from.origin} (epoch ${step.from.epoch})`);
    this.read(true);
    return step.from;
  }

  /** The pinned certificate's fingerprint, a LAN hub's; null without one. */
  pinned(): string | null {
    return this.current?.file.fingerprint ?? null;
  }

  /** What the connection is to (linkOf); null without one. */
  linkName(): string | null {
    return this.current === null ? null : linkOf(this.current.file);
  }

  /** Whether this device was never connected to its cloud or network before this connection. */
  firstConnection(): boolean {
    return this.first;
  }

  /**
   * device.connect (4.14): connects again now, whatever the state; false when this device has
   * not joined a cloud (no usable cloud.json), which the request answers with not_found.
   */
  connect(): ConnectResult {
    const made = this.guard("reading cloud.json", () => this.read(true)) ?? false;
    if (this.current === null) return this.lastRead === "unusable" ? "unusable" : "not_joined";
    // Asked by a person: a LAN hub not reached is looked for at once too (5.11), the looks'
    // backoff anew.
    this.nextSeek = 0;
    this.seekGap = SEEK_FIRST_MS;
    const lost = this.failures >= SEEK_AFTER && this.current.link.state !== "connected";
    // A connection made just now is connecting already.
    if (!made) this.guard("connecting again", () => this.current?.link.connectNow());
    // Lost already: not only once this connection has failed as well.
    if (lost && !made) void this.seek();
    return "connecting";
  }

  /** Runs `fn`; what it throws is logged (the next look tries again), never thrown on. */
  private guard<T>(what: string, fn: () => T): T | undefined {
    try {
      return fn();
    } catch (err) {
      this.o.log(`cloud: ${what} failed: ${String(err)}`);
      return undefined;
    }
  }

  /** Whether the machine slept since the last look: that one is long overdue. */
  private slept(now: number): boolean {
    return now - this.lastLook > this.checkMs + WAKE_GAP_MS;
  }

  private look(): void {
    try {
      const now = this.now();
      const slept = this.slept(now);
      this.lastLook = now;
      const addresses = this.guard("reading the addresses", () => this.addresses());
      const moved = addresses !== undefined && addresses !== this.lastAddresses;
      if (addresses !== undefined) this.lastAddresses = addresses;
      this.read(false);
      // Woken, or another network: the hub may be found at once (5.11), the looks' backoff anew.
      if (slept || moved) {
        this.nextSeek = 0;
        this.seekGap = SEEK_FIRST_MS;
        this.searchOver();
      }
      // The wait for the pinned hub is over (0052): looked for once more, and another followed.
      const state = this.current?.link.state;
      if (
        this.others.some((o) => o.until !== null && now >= Date.parse(o.until)) &&
        (state === "offline" || state === "connecting")
      ) {
        void this.seek();
      }
      // An address that came or went elsewhere does not touch an open connection: dropping it
      // would lose the requests on their way.
      const own = this.current?.link.localAddress?.() ?? null;
      const cut = moved && (own === null || !stillHere(own, addresses));
      if ((slept || cut) && this.current !== null && !WAITING.has(this.current.link.state)) {
        this.o.log(`cloud: ${slept ? "woke up" : "the network changed"}; connecting again`);
        this.current.link.wake();
      }
      if (this.current?.link.state === "connected") this.o.onConnectedLook?.();
    } catch (err) {
      this.o.log(`cloud: looking at cloud.json failed: ${String(err)}`);
    } finally {
      // The next look is always due, whatever this one met.
      this.timer = this.timers.setTimeout(() => this.look(), this.checkMs);
    }
  }

  /**
   * 5.11 "地址变了": a LAN hub not reached at its pinned address, looked for (at most once a
   * backoff interval): first at that very address, where a hub that moved away and came back
   * presents another certificate, then by mDNS, which not every network lets pass. While a hub
   * presents the certificate pinned, wherever it is, none other is followed: whoever has the key
   * from a backup of it could show a hub.moved as good (0052). Each hub
   * found for this network is tried on a connection that only observes: the certificate
   * pinned, only the address is changed; another, its GET /lan/moved must be a hub.moved the
   * pinned hub signed, later, unexpired, for this very certificate, and only then is it
   * pinned. Until one of these holds, nothing else goes on that connection (no token, no
   * proof). What is followed is written to cloud.json and read again. A hub with another
   * certificate is followed only once the pinned one was looked for FOLLOW_AFTER_MS in a row: it
   * may be starting anew, and the other somebody's who has its key.
   */
  private async seek(): Promise<void> {
    const file = this.current?.file;
    if (
      file === undefined ||
      file.mode !== "lan" ||
      file.certificate === undefined ||
      file.network_id === undefined
    ) {
      return;
    }
    // The hub's own machine reaches it on 127.0.0.1: that address is never changed.
    if (/^https:\/\/(127\.0\.0\.1|\[::1\]):/.test(file.origin)) return;
    const now = this.now();
    if (this.seeking || now < this.nextSeek) return;
    this.seeking = true;
    this.nextSeek = now + this.seekGap;
    this.seekGap = Math.min(this.seekGap * 2, SEEK_MAX_MS);
    if (this.search?.file !== file || now < this.search.since) this.search = { file, since: now };
    const search = this.search;
    const others: Try["others"] = [];
    const addressCheck = this.o.movedAddress ?? movedAddressProblem;
    /** Tried within its time; true when the look is over. */
    const tried = async (origin: string): Promise<boolean> => {
      // Each bounded: one that holds the connection, or never answers, gives way to the next;
      // whatever it does after its time is not taken.
      const live: Try = { on: true, asked: null, others };
      const r = await this.within(this.tryFound(file, origin, live), SEEK_TRY_MS);
      live.on = false;
      if (r === "pinned" && this.search === search) this.searchOver();
      return r === "followed" || r === "pinned";
    };
    try {
      if (addressCheck(file.origin) === null && (await tried(file.origin))) return;
      const found = await this.within(
        (this.o.findHub?.discover ?? (() => seekHooks.discover()))(),
        SEEK_TRY_MS,
      );
      if (found === TIMED_OUT) return;
      const deadline = this.now() + SEEK_DEADLINE_MS;
      const pinned10 = (file.fingerprint ?? "").slice(0, 10);
      // Those advertising the pinned certificate first (the cheap case), then the others.
      const ordered = [...found].sort(
        (a, b) => Number(b.fingerprint10 === pinned10) - Number(a.fingerprint10 === pinned10),
      );
      for (const hub of ordered) {
        if (this.now() >= deadline) break;
        if (hub.networkId !== file.network_id) continue;
        const host = hub.address.includes(":") ? `[${hub.address}]` : hub.address;
        const origin = `https://${host}:${hub.port}`;
        // Only an address a hub may be at (moved.ts: not loopback, multicast, link-local, …).
        if (addressCheck(origin) !== null) continue;
        if (await tried(origin)) return;
      }
    } catch (err) {
      this.o.log(`cloud: looking for the hub failed: ${String(err)}`);
    } finally {
      this.seeking = false;
      if (this.search === search) {
        this.others = others;
        // Looked again no later than the wait is over.
        for (const o of others) {
          if (o.until !== null) this.nextSeek = Math.min(this.nextSeek, Date.parse(o.until));
        }
      }
    }
  }

  private lastConnectedIso(file: CloudFile | null): string | null {
    if (file === null) return null;
    try {
      const ms = this.o.lastConnected?.get(linkOf(file)) ?? null;
      return ms === null ? null : new Date(ms).toISOString();
    } catch {
      return null;
    }
  }

  /** `p`, or TIMED_OUT after `ms` (on this link's timers). */
  private within<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => resolve(TIMED_OUT), ms);
      p.then(
        (v) => {
          this.timers.clearTimeout(timer);
          resolve(v);
        },
        (err: unknown) => {
          this.timers.clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  /**
   * One hub found at `origin`, tried as seek() says: followed; or the pinned one, with nothing to
   * change; or neither. Nothing is written once `live.on` is false (its time ran out).
   */
  private async tryFound(
    file: CloudFile,
    origin: string,
    live: Try,
  ): Promise<"followed" | "pinned" | "no"> {
    let seen: ObservedHub;
    try {
      seen = await (this.o.findHub?.observe ?? ((o) => observeHub(o)))(origin);
    } catch {
      return "no";
    }
    let pinned = false;
    try {
      const fingerprint = certificateFingerprint(seen.certificate);
      let next: CloudFile;
      pinned = fingerprint === file.fingerprint;
      if (pinned) {
        // The hub pinned, where it was: nothing to follow there.
        if (origin === file.origin) return "pinned";
        // The hub pinned, at another address: only the address changes.
        next = { ...file, origin };
      } else {
        const moved = await seen.moved();
        const checked = checkAnyMoved(
          moved,
          {
            certificate: Buffer.from(file.certificate as string, "base64url"),
            network_id: file.network_id as string,
            epoch: file.epoch as number,
          },
          Math.floor(this.now() / 1000),
          this.o.movedAddress,
        );
        if (typeof checked === "string") {
          this.o.log(`cloud: the hub at ${origin} not followed: ${checked}`);
          if (this.current?.file === file) this.notFollowed = { origin, why: checked };
          return "no";
        }
        // The certificate it presented must be the one its hub.moved hands over to.
        if (checked.fingerprint !== fingerprint) {
          this.o.log(`cloud: the hub at ${origin} not followed: it is not the hub.moved's`);
          return "no";
        }
        if (live.asked !== fingerprint && !this.mayFollow(file, origin, fingerprint, live)) {
          return "no";
        }
        // The pinned one may have been away for a moment only (started anew): looked at once more
        // where it was, before anything is given up for another certificate.
        if (origin !== file.origin && (await this.pinnedIsBack(file))) return "pinned";
        next = {
          ...file,
          origin,
          certificate: checked.certificate,
          fingerprint: checked.fingerprint,
          epoch: checked.epoch,
        };
      }
      // cloud.json still the one looked for (nothing followed meanwhile, on this link or on
      // disk): never back to an older pin or epoch.
      if (!live.on || this.current?.file !== file || this.followedOn === this.current) {
        return pinned ? "pinned" : "no";
      }
      const disk = (this.o.readFile ?? readCloudFile)(this.o.home);
      if (disk.kind !== "present") return pinned ? "pinned" : "no";
      const same = next.fingerprint === file.fingerprint;
      if (
        same
          ? disk.file.epoch !== file.epoch || disk.file.fingerprint !== file.fingerprint
          : (disk.file.epoch ?? 0) >= (next.epoch ?? 0)
      ) {
        this.o.log(`cloud: the hub at ${origin} not followed: cloud.json changed meanwhile`);
        return pinned ? "pinned" : "no";
      }
      if (!same) {
        this.o.follows?.follow(
          linkOf(file),
          file.device_id,
          {
            origin: file.origin,
            certificate: file.certificate as string,
            fingerprint: file.fingerprint as string,
            epoch: file.epoch as number,
          },
          next.fingerprint as string,
          live.asked !== null,
        );
      }
      writeCloudFile(this.o.home, next);
      this.o.log(
        `cloud: the hub found at ${origin}${next.fingerprint === file.fingerprint ? "" : ` (epoch ${next.epoch})`}: following`,
      );
      setImmediate(() => this.read(true));
      return "followed";
    } catch (err) {
      this.o.log(`cloud: the hub at ${origin} not followed: ${String(err)}`);
      return pinned ? "pinned" : "no";
    } finally {
      seen.close();
    }
  }

  /**
   * Whether the hub at `origin`, well signed for and with another certificate, is followed now:
   * not while the wait lasts, nor one a person went back from. Told of in `live.others`.
   */
  private mayFollow(file: CloudFile, origin: string, fingerprint: string, live: Try): boolean {
    const back = this.o.follows?.isUnwanted(linkOf(file), fingerprint) === true;
    // Just woken, a connection's own timer may come before the look.
    const counts = this.search?.file === file && !this.slept(this.now());
    const since = counts && this.search !== null ? this.search.since : this.now();
    const until = since + (this.o.followAfterMs ?? seekHooks.followAfterMs);
    if (!back && this.now() >= until) return true;
    const known = live.others.some((o) => o.fingerprint === fingerprint);
    if (!live.on || known || live.others.length >= OTHERS_MAX) return false;
    const certificate = certificateCode(fingerprint);
    if (!this.others.some((o) => o.fingerprint === fingerprint)) {
      this.o.log(
        `cloud: the hub at ${origin} (certificate ${certificate}) not followed: ${back ? "this device went back from it" : "the pinned one is looked for first"}`,
      );
    }
    const soonest = back ? null : new Date(until).toISOString();
    live.others.push({ origin, certificate, until: soonest, fingerprint });
    return false;
  }

  /** Whether the pinned certificate is presented at the address this device has. */
  private async pinnedIsBack(file: CloudFile): Promise<boolean> {
    if ((this.o.movedAddress ?? movedAddressProblem)(file.origin) !== null) return false;
    try {
      const at = await (this.o.findHub?.observe ?? ((o) => observeHub(o)))(file.origin);
      at.close();
      return certificateFingerprint(at.certificate) === file.fingerprint;
    } catch {
      return false;
    }
  }

  private followMoved(moved: unknown): void {
    if (this.current !== null && this.followedOn === this.current) {
      this.o.log("cloud: hub.moved not followed: one was followed on this link already");
      return;
    }
    const file = this.current?.file;
    if (file === undefined || file.mode !== "lan" || file.certificate === undefined) {
      this.o.log("cloud: a hub.moved from a hub not pinned in lan mode: not followed");
      return;
    }
    const checked = checkMoved(
      moved,
      {
        certificate: Buffer.from(file.certificate, "base64url"),
        network_id: file.network_id as string,
        epoch: file.epoch as number,
      },
      Math.floor(this.now() / 1000),
      this.o.movedAddress,
    );
    if (typeof checked === "string") {
      this.o.log(`cloud: hub.moved not followed: ${checked}`);
      return;
    }
    if (this.o.follows?.isUnwanted(linkOf(file), checked.fingerprint) === true) {
      this.o.log("cloud: hub.moved not followed: this device went back from that hub");
      return;
    }
    // The target of the hand-over reaches its own new hub here, not at its LAN address.
    let origin = checked.address;
    try {
      origin = this.o.ownMoved?.(moved, checked) ?? checked.address;
    } catch (err) {
      this.o.log(`cloud: hub.moved not followed: ${String(err)}`);
      return;
    }
    try {
      // What is on disk could be later already (another process followed one): never back.
      const disk = (this.o.readFile ?? readCloudFile)(this.o.home);
      if (disk.kind === "present" && (disk.file.epoch ?? 0) >= checked.epoch) {
        this.o.log("cloud: hub.moved not followed: cloud.json's epoch is not earlier");
        return;
      }
      this.o.follows?.ledOn(linkOf(file), file.fingerprint as string, checked.fingerprint);
      writeCloudFile(this.o.home, {
        ...file,
        origin,
        certificate: checked.certificate,
        fingerprint: checked.fingerprint,
        epoch: checked.epoch,
      });
    } catch (err) {
      this.o.log(`cloud: hub.moved not followed: cloud.json not written: ${String(err)}`);
      return;
    }
    this.followedOn = this.current;
    this.o.log(`cloud: the hub moved to ${origin} (epoch ${checked.epoch}): following`);
    // After this event's dispatch (the link it came on is stopped by the reading).
    setImmediate(() => this.read(true));
  }

  /**
   * Reads cloud.json and the device key if either changed (or `force`), and follows what they
   * say. True when a new connection was made.
   */
  private read(force: boolean): boolean {
    // 4.15: cached by the files' identity, as config.json is; the key's too, so a key that
    // appears or is mended after cloud.json is noticed.
    const identity = `${fingerprint(join(this.o.home, CLOUD_FILE))}|${fingerprint(join(this.o.home, DEVICE_KEY_FILE))}`;
    if (!force && identity === this.identity) return false;
    this.identity = identity;
    const wanted = this.wanted();
    const cur = this.current;
    if (cur !== null && wanted !== null && sameLink(cur.file, wanted.file)) {
      cur.file = wanted.file;
      return false;
    }
    cur?.link.stop();
    this.current = null;
    this.notFollowed = null;
    this.searchOver();
    if (wanted === null) {
      // cloud.json gone: what was cached of that cloud's lines goes too. (Refused for now is not
      // gone: a chmod may mend it.)
      if (this.lastRead === "absent") this.o.cache?.clear();
      return false;
    }
    // The cache is this cloud's and device's from now on (another's is forgotten).
    this.o.cache?.claim(linkOf(wanted.file), wanted.file.device_id, wanted.file.origin);
    const link = (this.o.makeLink ?? realLink)({
      key: wanted.key,
      file: wanted.file,
      version: this.o.version,
      log: this.o.log,
      // The streams first: an event with a stream is never another handler's.
      // hub.moved first (5.11): a LAN hub handed over, followed before anything else sees it.
      // By the names lines have here, whatever the hub calls them (line-names.ts).
      handlers: [this.moved, this.streams, this.lost, ...(this.o.handlers ?? [])].map((h) =>
        byNamesHere(this.names, h, (frame) => this.refused(frame)),
      ),
      ...(this.o.queue === undefined
        ? {}
        : {
            queue: () => this.o.queue?.(wanted.file.device_id) ?? null,
          }),
    });
    this.current = { file: wanted.file, link };
    this.o.log(`cloud: joined to ${wanted.file.origin} as ${wanted.file.device_id}; connecting`);
    link.start();
    return true;
  }

  /** What cloud.json and the device key say to connect to, or null (logged once per reason). */
  private wanted(): { file: CloudFile; key: DeviceKey } | null {
    const file = (this.o.readFile ?? readCloudFile)(this.o.home);
    this.lastRead = file.kind === "absent" ? "absent" : "unusable";
    // What a cloud.json that is there but cannot be used names, for local.status.
    this.unusableFile = file.kind === "present" ? file.file : null;
    if (file.kind === "absent") return this.problem(null);
    if (file.kind === "unusable") return this.problem(`cloud.json refused: ${file.reason}`);
    const key = (this.o.readKey ?? readDeviceKey)(this.o.home);
    if (key.kind !== "present") {
      const why = key.kind === "absent" ? "there is no device key" : key.reason;
      return this.problem(`cloud.json is there but ${why}`);
    }
    if (key.key.thumbprint !== file.file.device_id) {
      return this.problem("cloud.json's device_id is not this device key's");
    }
    this.problem(null);
    return { file: file.file, key: key.key };
  }

  private problem(why: string | null): null {
    if (why !== null && why !== this.problemNow) this.o.log(`cloud: not connecting: ${why}`);
    this.problemNow = why;
    return null;
  }
}

/**
 * A file's identity as config.json's is taken (config-store.ts): device, inode, size, times,
 * mode, links and owner, so a chmod or a new link is a change; or why there is none.
 */
function fingerprint(path: string): string {
  try {
    const st = lstatSync(path, { bigint: true });
    return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs, st.mode, st.nlink, st.uid].join(":");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? "missing" : `error:${code}`;
  }
}
