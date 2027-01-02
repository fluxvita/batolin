import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  DEFAULT_LINE,
  isName,
  isReservedSeatName,
  RESERVED_SEAT_REASON,
} from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { runsHeadless, HOST as WINDOW_HOST } from "../adapters/antigravity/declaration.ts";
import type { AskingProcess } from "../cloud/admission-wait.ts";
import type { Upstream } from "../cloud/deployment.ts";
import { NameLocks } from "../cloud/names.ts";
import { quoted } from "../names.ts";
import { CONFIG_DEFAULTS } from "../protocol/config.ts";
import {
  type AdapterDeclaration,
  type Capabilities,
  type Hello,
  parseCapabilities,
  perBatch,
} from "../protocol/hello.ts";
import type { TakenFrom } from "./adapters.ts";
import { listsSome, runsSeveralSessions } from "./builtin-adapters.ts";
import {
  CONNECTION_CAPS,
  type ConnectionCounts,
  checkCap,
  countOpen,
  givesWay,
  type HostProcessRef,
  limitReached,
  type NameOf,
  operatorFull,
  topProcesses,
} from "./connection-caps.ts";
import {
  type Conn,
  type RequestContext,
  type Stream,
  type StreamHandler,
  Written,
} from "./connections.ts";
import type { ClaimedHow } from "./format.ts";
import { BUILTIN_HOST_PROCESS, hostByFeatures, type KnownHost } from "./host-process.ts";
import type { HostSession, HostSessions } from "./host-sessions.ts";
import type { NamesPort } from "./hubs.ts";
import type { JoinRefusal } from "./joined-sessions.ts";
import type { LineGoneTold } from "./line-gone.ts";
import { HookTurns, LOOK_WAIT_MS, type LookFor } from "./look-for.ts";
import { NEAR_LINES_MAX, nearestFirst, othersThan } from "./near-names.ts";
import type { NamePolicy } from "./policy.ts";
import { type ProcessStart, type RecordedStart, sameStart } from "./process-start.ts";
import {
  ancestors,
  type CommandTable,
  looksLikeHostProcess,
  type ProcessSnapshots,
  type ProcessTable,
  startsTheTool,
} from "./proctree.ts";
import { notHere, type SeatElsewhere } from "./seat-elsewhere.ts";
import type {
  Identities,
  InstanceRecord,
  LaunchState,
  RecordedSession,
  SeatRecord,
} from "./store/identities.ts";
import type { RunEvent } from "./store/store.ts";
import type { WindowListens } from "./store/window-listens.ts";
import type { WindowListening } from "./window-listening.ts";

// Who is calling (specification 4.2, 4.14 "callers"), and registration of seats and sources
// (4.1, 4.14 seat.register / source.register). Everything here rests on what the caller says
// about itself (pid, session hint, credential): guardrails (8.1 premise 1), not boundaries.

/** 4.14: a seat registered without capabilities takes what it is sent. */
export const DEFAULT_SEAT_CAPABILITIES: Capabilities = {
  push: [],
  take: ["now", "turn", "passive"],
  confirms: false,
};

/** The single message for every credential that is not accepted (never says why). */
const BAD_CREDENTIAL = "the credential is not valid for this caller";

/**
 * Run log type for a check that degraded because the process walk was unavailable (4.2,
 * "沿进程关系查不了时"). 4.14's list of run log types has none for this yet: to be settled.
 */
export const FALLBACK_EVENT = "degraded";

/**
 * Hellos held while their instance is being launched (4.14), at most per launch and in all
 * (initial values, not in the specification): a client reconnecting in a loop cannot pile them
 * up. Past these, the hello is refused with limit_reached and the connection closed (4.14).
 */
export const MAX_HELD_PER_LAUNCH = 4;
/** config.json's launch_timeout_seconds when nothing else is given (4.15). */
export const DEFAULT_LAUNCH_TIMEOUT_MS = CONFIG_DEFAULTS.launcher.launch_timeout_seconds * 1000;
export const MAX_HELD = 64;

/** How hello chose the line (4.14 `line_from`). */
export type LineFrom = "given" | "current" | "process" | "default";

/**
 * Why nothing tells where a caller comes from (4.2): it gave no pid; one that does not check out;
 * the process table could not be read; or a process above it could not.
 */
export type UnknownOrigin = "no_pid" | "bad_pid" | "no_table" | "unread" | "no_session";

/** Where the caller's process sits: in a host session (claimed or not), or in none. */
interface Location {
  /**
   * Whether the pid was checked. `unchecked`: none given, gone, or not this user's. `no_table`:
   * this computer's processes could not be read, which is nobody's doing.
   */
  pid: "checked" | "unchecked" | "no_table";
  /** The session the hint names, if any (compared even when the pid is unverified). */
  hint: RecordedSession | null;
  /** The host session found, or null when the caller is in none (an operator). */
  session: RecordedSession | null;
  /** The seat that session is (claimed by an adapter, or recorded when a session registered). */
  seat: { line: string; name: string; instance: string } | null;
  /**
   * Set when only a process's features told (4.2): the caller is in some session of this host,
   * which one is not known. `session` then says nothing more. Null when not even the host is: a
   * process above the caller could not be read, and may be a session's.
   */
  someSessionOf?: string | null;
  /** With byFeatures: the process whose features told; its connections count by it (4.14). */
  within?: HostProcessRef;
  /** With someSessionOf null: that process. */
  unread?: number;
  /** The host whose session it is in by a process's features, also when a marker told which. */
  byFeatures?: string;
}

/** What tells little of where a caller comes from, for the requests it matters to (4.13). */
export interface CallerOrigin {
  /**
   * Set for an unclaimed session that is one only because nothing tells where it comes from
   * (4.13 "不知道从哪里来的"): it gave no pid, or one that does not check out; or the process
   * table, or a process above it, could not be read. Not set for a session known to be one.
   * A session it names is not counted as that one's (4.14).
   */
  unknownOrigin?: UnknownOrigin;
  /** With `no_table`: why the processes could not be read then. */
  tableProblem?: string;
  /**
   * Set when a process's features alone told that it is in some session of this host (4.2); which
   * one, if it is known at all, is by a marker, which anyone can write.
   */
  someSessionOf?: string;
  /** The host session it is in, as far as it is known: an unclaimed one's, or its seat's. */
  session?: RecordedSession;
}

/** What identification found for a connection, beyond the Caller sent in the hello reply. */
interface Identity extends CallerOrigin {
  caller: Caller;
  /** The credential the connection was identified by. */
  credentialId?: string;
  /** The pid its hello gave: a rebind retires the connections inside the session it names. */
  pid?: number;
  /**
   * In some session of a host by a process's features only: that process (Location.within), also
   * when a marker says which session, or seat, it is.
   */
  within?: HostProcessRef;
  /** Its line was picked by the seats in that process (4.14 `line_from` process). */
  lineOfProcess?: boolean;
  /** One of the operator's reserved connections (4.14). */
  reserved?: boolean;
  /** The session its marker names (session.cleared). */
  hint?: RecordedSession;
  /** That pid and its ancestors when the hello was identified (it may be reparented since). */
  chain?: number[];
  /**
   * A seat with no host session whose instance exited: the hello starts its next instance,
   * once nothing can refuse it any more.
   */
  startOver?: boolean;
}

/** How many times a hello is identified again when identities changed meanwhile. */
const IDENTIFY_ATTEMPTS = 3;

export interface CallersOptions {
  /**
   * Whether a seat batolin started is to reach it by its own endpoint alone, open or not (4.14
   * `seat_socket_modes`, decision 0044).
   */
  ownEndpointOnly?: (line: string, seat: string) => boolean;
  /** The conversations that wait for their messages in their window (4.11, seat.listen). */
  windows?: Pick<WindowListening, "waits" | "wait" | "end">;
  /** Which conversations have that on, and their window's process. */
  windowListens?: WindowListens;
  /** What a session that is no seat is told of its line removed (LineGone.take). */
  lineGone?: (session: RecordedSession) => LineGoneTold | null;
  /** What this device is joined to, as a person is told (deployment.ts); absent: the cloud. */
  upstream?: (line: string) => Upstream;
  /**
   * The prefix of the local wildcard seat a name falls under (4.8), or null: sessions cannot
   * take such a name (4.2). Absent: none.
   */
  wildcardPrefix?: (line: string, name: string) => string | null;
  identities: Identities | null;
  /**
   * The current line (4.13 "当前 line"): an operator's hello without `line` goes to it; never an
   * unclaimed session's (it stays on `default`). Absent: `default`.
   */
  currentLine?: () => string;
  /** The seats other devices have, for what a person is told of one (#1135). */
  elsewhere?: SeatElsewhere;
  /** Names on the lines taken part in on the cloud (5.0, 5.10); none when not joined. */
  cloudNames?: Pick<NamesPort, "isJoined" | "holds" | "register" | "unregister" | "locks">;
  /**
   * After a seat is unregistered here (seat.unregister): what it leaves in the store goes (its
   * subscriptions, caps and unfinished messages, each with an `expired` run log entry). Called
   * inside `transaction`, with the seat's record removed in it.
   */
  seatUnregistered?: (line: string, name: string) => void;
  /** Before a seat's record goes: waits after a message to it end by what became of it (4.14). */
  seatGoing?: (line: string, name: string) => void;
  /** Runs `fn` in one store transaction (store.transaction); without one, it just runs it. */
  transaction?: <T>(fn: () => T) => T;
  hostSessions: HostSessions;
  snapshots: ProcessSnapshots;
  policy: NamePolicy;
  /**
   * Whether the local configuration (config.json) is invalid (4.15): a session's registration
   * (and an adapter's claim) is then refused; the operator's is not.
   */
  configInvalid?: () => boolean;
  /** Writes a run log event (rejected credentials). */
  record: (event: RunEvent) => void;
  /** Ends a connection whose caller changed: replies in flight first, then caller_changed. */
  retire: (conn: Conn) => void;
  now?: () => number;
  euid?: number;
  /**
   * How long a hello may be held for a launch that nobody settles (config.json's
   * launch_timeout_seconds, read each time; default 60 s). Normally the launcher settles the
   * launch first; this bounds the hold if it never does.
   */
  launchTimeoutMs?: () => number;
  /** The adapters' declarations (`host_process`, to recognise a host session process). */
  declarations?: { all(): AdapterDeclaration[] };
  /** A seat is about to get a new instance: what its earlier one was handed becomes unconfirmed. */
  beforeNewInstance?: (line: string, seat: string) => void;
  /** An instance batolin started is no longer its seat's (seat rebind): Launcher.detach. */
  detach?: (line: string, seat: string, instance: string) => void;
  /** A session is a seat's instance again: a launch detached from it is let go. */
  release?: (sessionId: string) => void;
  /** A seat's new instance is a listed session its adapter serves (Adapters.assign). */
  assign?: (line: string, seat: string, instance: InstanceRecord) => void;
  /** Whether the seat's instance is a session by its record; it leaves the seat (Adapters). */
  isJoined?: (line: string, seat: string) => boolean;
  leaveJoined?: (line: string, seat: string) => void;
  /** What a session joined before is of no more use (Joins.dropSession). */
  dropJoins?: (host: string, sessionId: string) => void;
  /** The seat was taken from this instance's session, which counts as leaving it (4.2). */
  takenFrom?: (
    seat: readonly [line: string, seat: string],
    instance: InstanceRecord,
    why: "left" | "rebound",
    start?: RecordedStart | null,
  ) => void;
  /** The seat was taken away by this computer's user: what they set for it goes too (0061). */
  takenAway?: (line: string, seat: string) => void;
  /** The seat of this instance was unregistered (Adapters.leftByUnregister): its session, when listed. */
  leftByUnregister?: (
    line: string,
    seat: string,
    instance: InstanceRecord | null,
  ) => { host: string; session_name: string | null } | null;
  /** The names of a line's seats on this device (Status.seatNames). */
  seatNames?: (line: string) => string[];
  /** The seat of a session closed for long, taken for one that joins it (Adapters.takeOver). */
  closedHolder?: (line: string, seat: string) => object | null;
  takeOver?: (line: string, seat: string) => TakenFrom | null;
  /** The session an adapter speaks for, open in its last list (Adapters.openSession). */
  openSession?: (
    host: string,
    sessionId: string,
    env: Record<string, string>,
  ) => RecordedSession | null;
  /** Who waits for a seat unregistered just now takes it (Adapters.nextFor). */
  nextFor?: (line: string, seat: string) => { session_name: string | null } | null;
  /** Joining a seat another session has, and leaving (4.13 "加入"): Adapters, of those names. */
  waitToJoin?: (
    session: RecordedSession,
    line: string,
    seat: string,
  ) => JoinRefusal | "unlisted" | "started" | null;
  stopWaiting?: (session: RecordedSession) => { line: string; seat: string } | null;
  /** A session that is no seat is not to be asked about the one it was (Adapters.askNoMore). */
  askNoMore?: (session: RecordedSession) => { line: string; seat: string } | null;
  tellWasSeat?: (session: RecordedSession) => boolean;
  hasLeft?: (session: RecordedSession) => boolean;
  /** Whether `session` left or was displaced from `line:seat` (Adapters.hasDeparted). */
  hasDeparted?: (session: RecordedSession, line: string, seat: string) => boolean;
  /** Whether `session`'s account is taken in for an `explicit` default_account host (Adapters). */
  accountAllowed?: (session: RecordedSession) => boolean;
  /** Asks a host's adapter for a session it does not list (4.14 `look_for`). */
  looking?: LookFor;
  /** Whether a host's adapter takes only what batolin starts, by the configuration (4.15 `claim`). */
  launchedOnly?: (host: string) => boolean;
  /** Seats of sessions listed by now become their adapter's (RecordedSessions.check). */
  handOver?: () => Promise<void>;
  /** A conversation goes on under another id (Adapters.cleared). */
  cleared?: (
    host: string,
    sessionId: string,
    above: readonly { pid: number; start: ProcessStart }[],
  ) => { line: string; seat: string; instance: string }[];
  /** Who waits for a seat of `host` takes one that is free now (JoinedSessions.again). */
  judgeJoined?: (host: string) => void;
  /** The lines a session may be on without making one: this device's, default, the current one. */
  knownLines?: () => string[];
  /** For a session that chooses its own seat (4.13 "加入"): the current line, null while not set; */
  chosenLine?: () => string | null;
  /** whether a session of a host is a seat by its name here (4.2); */
  namesSeats?: (host: string) => boolean;
  /** the seat it joined or was started for, which it is to be again or waits for; */
  seatBefore?: (session: RecordedSession) => { line: string; seat: string } | null;
  /** whether other users are on a line, or it is not known yet that there are none; */
  othersOn?: (line: string) => boolean;
  /** which of its name and its description a seat has not, that the session may write itself. */
  toDescribe?: (line: string, seat: string) => ("title" | "about")[];
  /** An instance whose session is in a turn as it registers (Begun.note). */
  begun?: (seq: number) => void;
  /** The seat's new instance joined it explicitly: kept by its session (Adapters.recordJoin). */
  recordJoin?: (
    line: string,
    seat: string,
    by: "session" | "operator",
    pidStart: RecordedStart | null,
  ) => boolean;
  /** Ends a reserved connection for a new one (Connections.giveWay). */
  giveWay?: (conn: Conn) => void;
  /** The name the host gives the session of the seat's live instance (Adapters.sessionName). */
  sessionName?: (line: string, seat: string) => string | null;
  /** Marks unconfirmed what the seat was handed since `since` and has not finished (4.14). */
  markUnconfirmed?: (line: string, seat: string, since: string) => void;
  /**
   * The adapters that come with batolin (4.13 "端点"): for a host it manages (builtin not
   * false), an adapter connection other than the one it started is refused `taken`.
   */
  builtin?: {
    manages(host: string): boolean;
    /** The adapter started for `host` connected, or its connection is gone. */
    connected(host: string, on: boolean): void;
    /** Another adapter's connection for a host is gone: the builtin one may start now. */
    reconcile(): void;
  };
  /**
   * Whether `host` is one with one login (4.14 `accounts: single`) that the local configuration
   * does not enable (4.13): its sessions register no seat, and none is rebound to one.
   */
  hostOff?: (host: string) => boolean;
  /** The hub of `line`'s star (4.4), or null: its session is not changed from the page (0057). */
  starHub?: (line: string) => string | null;
  /**
   * Whether `host`'s hook cannot bring the hint into a session as it starts (4.14
   * `session_start_hint: false`): each new instance of it is sent a claimed notice instead (4.6).
   */
  hintless?: (host: string) => boolean;
}

const EMPTY_SESSION: RecordedSession = {
  host: null,
  sessionId: null,
  hostPid: null,
  hostStart: null,
};

/** The most other seats adapter.join names. */
const SEATS_TOLD_MAX = 20;

/** Of a host whose commands do not tell which session they run in (4.2). */
const notTold = (inDsh: string) =>
  new ProtocolError(
    "bad_request",
    `which session this command runs in cannot be told; in dsh, use the batolin tool there instead; without it, ${inDsh}`,
  );

/** Why `line` or the seat's `name` is none to join, with one that works where a small change does. */
const anotherName = (line: string, seat: string) =>
  new ProtocolError("taken", `there is a seat ${line}:${seat} already: choose another name`);

function notAName(what: string, line: unknown, name: unknown): string {
  const given = what === "line" ? line : name;
  const its = typeof given === "string" && given.length <= 64 ? `: not ${quoted(given)}` : "";
  const as = [line, name].map((v) => (typeof v === "string" ? v.toLowerCase() : ""));
  const example = as.every(isName) ? `; for example: batolin join ${as.join(":")}` : "";
  return `a ${what === "line" ? "line" : "seat"}'s name has only lowercase letters, digits, - and _ (at most 64)${its}${example}`;
}

export class Callers {
  /** Sends a seat the claimed notice (4.6): set by the local process once messages exist. */
  claimedNotice: ((line: string, seat: string, how?: ClaimedHow) => void) | null = null;

  private readonly o: CallersOptions;
  /** What batolin's hooks said their processes run (4.14 `look_for`). */
  private readonly hookTurns = new HookTurns();
  /** What ends the wait of a connection (seat.listen). */
  private readonly listening = new Map<Conn, () => void>();
  private readonly identities = new Map<Conn, Identity>();
  /** host kind → the adapter connection for it (one at a time, 4.14). */
  private readonly adapters = new Map<string, Conn>();
  private readonly euid: number;
  private readonly now: () => number;

  /** The name locks when there is no cloud (CloudNames.locks otherwise, shared). */
  private readonly ownLocks = new NameLocks();

  private locks(): Pick<NameLocks, "run"> {
    return this.o.cloudNames?.locks ?? this.ownLocks;
  }

  /** The connections of the adapters started by this local process (4.13). */
  private readonly builtinConns = new Set<Conn>();
  /** The connections inherited by the adapters started here, by host, before their hello. */
  private readonly inherited = new WeakMap<Conn, string>();

  /** `conn` is the one the builtin adapter of `host` inherited (4.13): its hello is that one. */
  markBuiltin(conn: Conn, host: string): void {
    this.inherited.set(conn, host);
  }

  /** Whether an adapter other than the builtin one is connected for `host`. */
  externalAdapter(host: string): boolean {
    const conn = this.adapters.get(host);
    return conn !== undefined && !this.builtinConns.has(conn);
  }

  /** Whether the adapter connected for `host` is the one that comes with batolin (4.14). */
  isBuiltinAdapter(host: string): boolean {
    const conn = this.adapters.get(host);
    return conn !== undefined && this.builtinConns.has(conn);
  }

  constructor(options: CallersOptions) {
    this.o = options;
    this.euid = options.euid ?? process.geteuid?.() ?? -1;
    this.now = options.now ?? Date.now;
    if (options.identities) options.identities.onRevoked = (ids) => this.retireCredentials(ids);
  }

  /** Identifies the caller of a connection from its hello. Throws ProtocolError to refuse. */
  async identify(hello: Hello, conn: Conn): Promise<Caller> {
    let identity: Identity;
    for (let attempt = 1; ; attempt++) {
      const revision = this.o.identities?.revision ?? 0;
      identity =
        conn.launch === null
          ? await this.resolve(hello, conn)
          : await this.byEndpoint(hello, conn, conn.launch);
      if (hello.pid !== undefined && identity.caller.kind !== "adapter" && conn.launch === null) {
        const t = await this.o.snapshots.current();
        if (t !== null) identity.chain = ancestors(t, hello.pid);
        const hint = this.hintSession(hello);
        if (hint !== null) identity.hint = hint;
      }
      // A registration, rebind or credential change while this hello was being identified (by
      // pid, by hint, by credential) may have made what it read stale: identified again, so it
      // is not registered as a seat's earlier instance that nothing would ever retire. An
      // adapter holds its host's slot from the first time, and is never identified again.
      if (
        identity.caller.kind === "adapter" ||
        (this.o.identities?.revision ?? 0) === revision ||
        attempt >= IDENTIFY_ATTEMPTS
      ) {
        break;
      }
    }
    // Checked again after the last await: a credential revoked while this hello was being
    // identified (held for a launch, or walking the process table) would otherwise be accepted
    // after retireCredentials ran, and nothing would ever retire it.
    if (
      identity.credentialId !== undefined &&
      this.o.identities?.credentialValid(identity.credentialId) !== true
    ) {
      const line = "line" in identity.caller ? identity.caller.line : DEFAULT_LINE;
      this.record({ type: "rejected", line, reason: "bad_credential" });
      throw new ProtocolError("bad_credential", BAD_CREDENTIAL);
    }
    // The last thing that can refuse it: before a seat's next instance is started for it.
    if (hello.pid !== undefined && conn.launch === null) identity.pid = hello.pid;
    const open = this.identities;
    if (identity.caller.kind === "operator" && open.size >= CONNECTION_CAPS.operator) {
      // Names for a refusal: read before the count, nothing is awaited after it.
      const names = await this.processNames();
      try {
        if (checkCap(open.values(), identity, names) === "reserved") identity.reserved = true;
      } catch (err) {
        // The reserved ones taken too: one of them gives way, if any may (4.14).
        const had = givesWay([...open.keys()].filter((c) => this.isReserved(c)));
        if (had === undefined) throw err;
        open.delete(had);
        this.o.giveWay?.(had);
        identity.reserved = true;
      }
    } else checkCap(open.values(), identity);
    this.startOver(identity);
    this.identities.set(conn, identity);
    return identity.caller;
  }

  private async processNames(): Promise<NameOf> {
    const table = await this.o.snapshots.current();
    return (pid) => table?.get(pid)?.exe ?? null;
  }

  /** The identified connections by class (local.status `connections`); `top`: for an operator. */
  async counts(top: boolean): Promise<Omit<ConnectionCounts, "waiting">> {
    const names = top ? await this.processNames() : null;
    return countOpen(this.identities.values(), names);
  }

  /** Whether `conn` is one of the operator's reserved ones (4.14). */
  isReserved(conn: Conn): boolean {
    return this.identities.get(conn)?.reserved === true;
  }

  /** What a request a reserved connection may not make is answered. */
  async reservedRefusal(): Promise<ProtocolError> {
    const top = topProcesses(this.identities.values(), await this.processNames());
    return new ProtocolError("limit_reached", operatorFull(top, "en"));
  }

  /** Whether `conn`'s hello is held for a launch (within MAX_HELD). */
  isHeld(conn: Conn): boolean {
    return this.onClose.has(conn);
  }

  /** What a refusal is answered with: a caller refused for giving no pid is told to give it. */
  explain(conn: Conn, error: ProtocolError): ProtocolError {
    const origin = this.identities.get(conn)?.unknownOrigin;
    if (error.code !== "not_allowed" || origin === undefined) return error;
    // Said already (config-guard.ts).
    if (origin === "no_table" && error.message.includes("processes cannot be read")) return error;
    // The whole table not read: as it was at this connection's hello; it may be read by now.
    const why =
      origin === "no_table"
        ? `this computer's processes could not be read when it connected (${this.identities.get(conn)?.tableProblem}), so it counts as a session: try again`
        : origin === "unread"
          ? "a process above this one could not be read, so it counts as a session: try again"
          : origin === "no_session"
            ? "no session of a host batolin knows is above this process"
            : `this connection's hello ${origin === "no_pid" ? "gave no pid" : "gave a pid that could not be checked"}, so it counts as a session: a program of your own gives its process id as pid in hello`;
    return new ProtocolError(error.code, `${error.message}; ${why}`, error.extra);
  }

  /** What little tells where this connection's caller comes from (4.13). */
  origin(conn: Conn): CallerOrigin {
    const identity = this.identities.get(conn);
    const { unknownOrigin, someSessionOf } = identity ?? {};
    const c = identity?.caller;
    const session =
      c?.kind === "seat"
        ? (this.o.identities?.seat(c.line, c.name)?.instance ?? undefined)
        : identity?.session;
    return {
      ...(session === undefined ? {} : { session }),
      ...(unknownOrigin === undefined ? {} : { unknownOrigin }),
      ...(someSessionOf === undefined ? {} : { someSessionOf }),
    };
  }

  /** Forgets a closed connection. */
  closed(conn: Conn): void {
    this.onClose.get(conn)?.();
    this.onClose.delete(conn);
    const identity = this.identities.get(conn);
    this.identities.delete(conn);
    if (identity?.caller.kind === "adapter" && this.adapters.get(identity.caller.host) === conn) {
      this.adapters.delete(identity.caller.host);
      if (this.builtinConns.delete(conn)) this.o.builtin?.connected(identity.caller.host, false);
      // An external adapter gone: the builtin one starts if builtin became true meanwhile.
      else this.o.builtin?.reconcile();
    }
  }

  private async resolve(hello: Hello, conn: Conn): Promise<Identity> {
    const line = hello.line ?? DEFAULT_LINE;
    if (hello.client.kind === "adapter") {
      // parseHello already refused an adapter with a credential (4.14: bad_request).
      const host = hello.adapter?.host as string;
      // 4.13: the adapter this local process started is the connection it inherited, never one
      // that came in on the endpoint, whatever pid that hello gives (a guardrail, 8.1 premise 1).
      // Its ancestors include this local process, which a client inside a host session may have
      // autospawned (setsid keeps the parent): it is not walked up for a session.
      const builtin = this.o.builtin;
      const ours = this.inherited.get(conn) === host;
      if (!ours) {
        const where = await this.locate(hello, line);
        if (where.session !== null) {
          throw new ProtocolError(
            "not_allowed",
            "a command inside a host session cannot connect as an adapter",
          );
        }
        // Saying nothing of where it comes from is no way around that (4.2); nor is a process
        // table that cannot be read, which a session can bring about (ps's output past its limit).
        if (where.pid !== "checked") {
          const why =
            where.pid === "no_table"
              ? `and this computer's processes cannot be read to check it (${this.o.snapshots.problem ?? "ps failed"})`
              : hello.pid === undefined
                ? "which gave none"
                : "and the one given could not be checked";
          throw new ProtocolError(
            "not_allowed",
            `an adapter gives its own process id as pid in hello, ${why}`,
          );
        }
        // While builtin is true for the host, another adapter is refused, also while the
        // builtin one is in backoff or unavailable.
        if (builtin?.manages(host)) {
          throw new ProtocolError(
            "taken",
            `the adapter for ${host} comes with batolin and is started by the local process; set adapters.${host}.builtin to false in config.json to connect another`,
          );
        }
      }
      // Checked and taken in one step after the last await: two hellos cannot both pass.
      if (this.adapters.has(host)) {
        throw new ProtocolError("taken", `an adapter for ${host} is already connected`);
      }
      // An external adapter names its own host: one per host alone does not bound them.
      if (!ours && this.adapters.size >= CONNECTION_CAPS.adapters) {
        throw limitReached("adapters'", CONNECTION_CAPS.adapters);
      }
      this.adapters.set(host, conn);
      if (ours) {
        this.builtinConns.add(conn);
        builtin?.connected(host, true);
      }
      return { caller: { kind: "adapter", host } };
    }
    if (hello.credential !== undefined) return this.byCredential(hello, hello.credential, conn);
    const where = await this.locate(hello, line);
    if (where.pid === "unchecked") {
      // Nothing that holds says where it comes from (4.2): the smaller rights, and no session of
      // its own; a marker is anyone's to write. A host's sandbox may let a session reach this
      // socket and little else: leaving the pid out must not make it a person, nor a seat.
      const unknownOrigin = hello.pid === undefined ? "no_pid" : "bad_pid";
      return { caller: { kind: "unclaimed", line }, session: EMPTY_SESSION, unknownOrigin };
    }
    if (where.pid === "no_table") {
      // An unclaimed session, never an operator (4.2), whatever the hint says (it is recorded as
      // its session: without that no seat would work on such a computer).
      return {
        caller: { kind: "unclaimed", line },
        session: where.hint ?? EMPTY_SESSION,
        unknownOrigin: "no_table",
        tableProblem: this.o.snapshots.problem ?? "ps failed",
      };
    }
    if (where.unread !== undefined) {
      const caller: Caller = { kind: "unclaimed", line };
      return { caller, session: EMPTY_SESSION, unknownOrigin: "unread" };
    }
    const some = {
      ...(where.byFeatures === undefined ? {} : { someSessionOf: where.byFeatures }),
      ...(where.within === undefined ? {} : { within: where.within }),
    };
    if (where.seat !== null) {
      // A hook on another line than the session's seat, had by its record: its environment says a
      // seat there for this run, which it registers next (4.2, seat.register).
      const its = this.requireIdentities().seat(where.seat.line, where.seat.name)?.instance;
      if (
        hello.client.kind === "hook" &&
        hello.line !== undefined &&
        hello.line !== where.seat.line &&
        its &&
        this.o.isJoined?.(where.seat.line, where.seat.name)
      ) {
        const session = await this.recordedSession(its);
        // It left the seat its environment says, and joined this one since: this one's, whatever
        // line its hooks go on giving.
        if (this.o.hasLeft?.(session) === true) {
          return { caller: { kind: "seat", ...where.seat }, ...some };
        }
        return { caller: { kind: "unclaimed", line: hello.line }, session, ...some };
      }
      if (
        hello.client.agent === true &&
        this.o.ownEndpointOnly?.(where.seat.line, where.seat.name) === true
      ) {
        throw new ProtocolError(
          "not_allowed",
          `seat ${where.seat.name} was started by batolin with a way of its own to send and receive: only by that one, not by a server set up in its host`,
        );
      }
      this.checkLine(hello, where.seat.line);
      return { caller: { kind: "seat", ...where.seat }, ...some };
    }
    if (where.session !== null) {
      // In some session, which is not known (4.14 `line`): with no line given, that of the seats
      // in the same host process, when they are on one. The caller is none of them all the same.
      // Not one its marker names: that one has its own line, whatever process it is in.
      const { within } = where;
      const unknown = typeof where.someSessionOf === "string";
      const picked =
        within === undefined || !unknown || hello.line !== undefined
          ? null
          : (this.o.hostSessions.lineOfProcess?.(within.pid, within.start) ?? null);
      return {
        caller: { kind: "unclaimed", line: picked ?? line },
        session: where.session,
        ...(picked === null ? {} : { lineOfProcess: true }),
        ...some,
      };
    }
    // One that calls for an agent is nobody's terminal: its host may run it apart from any session.
    if (hello.client.agent === true) {
      return {
        caller: { kind: "unclaimed", line },
        session: EMPTY_SESSION,
        unknownOrigin: "no_session",
      };
    }
    // 4.14 hello `line`: an operator without one is on the current line.
    return {
      caller: {
        kind: "operator",
        line: hello.line ?? this.o.currentLine?.() ?? DEFAULT_LINE,
      },
    };
  }

  /**
   * A connection on the endpoint of a sandboxed seat's launch (4.14, decision 0044): the instance
   * that launch started, whatever pid or marker it gives; its hello waits while the launch is
   * under way. One that says to be something else is refused.
   */
  private async byEndpoint(hello: Hello, conn: Conn, launch: string): Promise<Identity> {
    const refuse = (why: string) =>
      new ProtocolError("not_allowed", `this is a sandboxed seat's own endpoint: ${why}`);
    if (hello.client.kind === "adapter" || hello.adapter !== undefined) {
      throw refuse("no adapter connects here");
    }
    const identities = this.requireIdentities();
    if (identities.launch(launch)?.state === "pending") await this.hold(launch, conn);
    const l = identities.launch(launch);
    const instance = l === null ? null : (identities.seat(l.line, l.seat)?.instance ?? null);
    if (
      l === null ||
      l.state !== "started" ||
      instance === null ||
      instance.seq !== l.instanceSeq ||
      instance.ended !== null
    ) {
      throw refuse("its session is not there any more");
    }
    if (hello.line !== undefined && hello.line !== l.line) throw refuse(`it is on line ${l.line}`);
    if (hello.credential !== undefined) {
      const holder = identities.verifyCredential(hello.credential);
      if (holder?.kind !== "seat" || holder.line !== l.line || holder.name !== l.seat) {
        throw refuse("the credential is not its seat's");
      }
    }
    return {
      caller: { kind: "seat", line: l.line, name: l.seat, instance: instance.instance },
    };
  }

  private async byCredential(hello: Hello, credential: string, conn: Conn): Promise<Identity> {
    let holder = this.o.identities?.verifyCredential(credential) ?? null;
    const reject = (line: string): never => {
      this.record({ type: "rejected", line, reason: "bad_credential" });
      throw new ProtocolError("bad_credential", BAD_CREDENTIAL);
    };
    if (holder === null) return reject(hello.line ?? DEFAULT_LINE);
    // A launch's credential: held while the launch is pending (4.14), then valid only if the
    // launch started (an orphaned launch's credential waits for an adapter's claim). After a
    // hold everything is read again: the credential may have been revoked meanwhile, or a new
    // launch issued with it.
    for (;;) {
      const launch = this.o.identities?.launchOfCredential(holder.id) ?? null;
      if (launch === null) break;
      if (launch.state !== "pending") {
        if (launch.state !== "started") return reject(holder.line);
        break;
      }
      const state = await this.hold(launch.id, conn);
      if (state === "expired") return reject(holder.line);
      holder = this.o.identities?.verifyCredential(credential) ?? null;
      if (holder === null) return reject(hello.line ?? DEFAULT_LINE);
    }
    // A valid credential carried into another host session (e.g. a nested session that
    // inherited it) is refused, not downgraded (4.14). The pid or the hint pointing at another
    // session each suffices; when the pid cannot be walked, the hint is still compared.
    const where = await this.locate(hello, holder.line);
    const bound =
      holder.kind === "seat"
        ? (this.o.identities?.seat(holder.line, holder.name)?.instance ?? null)
        : null;
    if (where.someSessionOf !== undefined) {
      // In some session of a host (4.2): a batch of a per_batch seat runs in a process that is
      // on no record, so that alone refuses nothing; another host's session does, and so does a
      // marker that names another session.
      const { someSessionOf: host } = where;
      if (host !== null && bound?.host != null && bound.host !== host) return reject(holder.line);
      if (where.hint !== null && !sameSession(where.hint, bound)) return reject(holder.line);
    } else if (where.session !== null && !sameSession(where.session, bound)) {
      return reject(holder.line);
    }
    this.checkLine(hello, holder.line);
    if (holder.kind === "source") {
      return {
        caller: { kind: "source", line: holder.line, name: holder.name },
        credentialId: holder.id,
      };
    }
    const instance = this.o.identities?.seat(holder.line, holder.name)?.instance ?? null;
    return {
      caller: {
        kind: "seat",
        line: holder.line,
        name: holder.name,
        instance: instance?.instance ?? "",
      },
      credentialId: holder.id,
      startOver: instance !== null && startsOver(instance),
    };
  }

  /**
   * On a line on the cloud, a name this device does not hold there gets no instance (4.14
   * `from` as of !234): not_registered, before anything is done.
   */
  private noInstanceUnregistered(line: string, name: string): void {
    if (this.o.identities?.holderOf(line, name) === null) {
      throw new ProtocolError(
        "not_registered",
        `${name} is not registered on line ${line}, which is on ${this.o.upstream?.(line) ?? "the cloud"}; it has no instance`,
      );
    }
  }

  /**
   * A seat with no host session whose instance exited (its last connection closed, 4.14): the
   * hello that passed every check is its next instance. Read again: nothing may have changed
   * since, but it is cheap to be sure.
   */
  private startOver(identity: Identity): void {
    const c = identity.caller;
    if (identity.startOver !== true || c.kind !== "seat") return;
    const identities = this.o.identities as Identities;
    const seat = identities.seat(c.line, c.name);
    const instance = seat?.instance ?? null;
    if (seat === null || instance === null || !startsOver(instance)) return;
    // 4.14 as of !234: on a line on the cloud, not before the name is registered there.
    this.noInstanceUnregistered(c.line, c.name);
    // What it was registered with, not what the instance before reported or lost (4.14).
    const next = identities.newInstance(
      c.line,
      c.name,
      seat.registeredBy,
      seat.registeredCaps ?? DEFAULT_SEAT_CAPABILITIES,
      EMPTY_SESSION,
    );
    identity.caller = { ...c, instance: next.instance };
  }

  /**
   * A connection closed (after closed()): a seat with no host session whose last connection
   * identified as its current instance it was has exited (4.14: it lives while it has one; a
   * waiting inbox.take is on a connection). What that instance was handed and has not finished
   * becomes unconfirmed, and it ends; the next hello with its credential is a new instance.
   */
  lastConnectionClosed(conn: Conn): void {
    const c = conn.caller;
    if (c?.kind !== "seat" || this.o.identities === null) return;
    if (this.connected("seat", c.line, c.name)) return;
    const instance = this.o.identities.seat(c.line, c.name)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.instance !== c.instance) return;
    if (!noHostSession(instance)) return;
    this.o.markUnconfirmed?.(c.line, c.name, instance.created);
    this.o.identities.endInstance(instance.seq);
  }

  private held = 0;

  /** How many hellos are held for launches right now (diagnostics, tests). */
  heldHellos(): number {
    return this.held;
  }
  /** Called when a connection closes: releases a hello held on it. */
  private readonly onClose = new Map<Conn, () => void>();
  private readonly heldPerLaunch = new Map<string, number>();

  /**
   * Waits for a pending launch to settle, within MAX_HELD_PER_LAUNCH and MAX_HELD. The slot is
   * released as soon as the connection closes, and the wait ends on its own after the launch
   * time limit ("expired": the hello is refused, the launch left as it is; settling it stays
   * the launcher's job).
   */
  private async hold(launch: string, conn: Conn): Promise<LaunchState | "expired"> {
    const here = this.heldPerLaunch.get(launch) ?? 0;
    // 4.14: past either limit, limit_reached (a count limit of the local process, not a rule)
    // and the connection is closed, as for any refused hello.
    if (here >= MAX_HELD_PER_LAUNCH) {
      throw new ProtocolError(
        "limit_reached",
        `already ${MAX_HELD_PER_LAUNCH} hellos are waiting for this launch (the limit per launch)`,
      );
    }
    if (this.held >= MAX_HELD) {
      throw new ProtocolError(
        "limit_reached",
        `already ${MAX_HELD} hellos are waiting for launches (the limit for the local process)`,
      );
    }
    this.held++;
    this.heldPerLaunch.set(launch, here + 1);
    let timer: NodeJS.Timeout | undefined;
    try {
      const expiry = new Promise<"expired">((resolve) => {
        timer = setTimeout(() => resolve("expired"), this.launchTimeoutMs());
      });
      const closed = new Promise<"closed">((resolve) => {
        this.onClose.set(conn, () => resolve("closed"));
      });
      const outcome = await Promise.race([
        (this.o.identities as Identities).settled(launch),
        expiry,
        closed,
      ]);
      if (outcome === "closed") {
        // Nobody reads the answer; the error only ends the identification.
        throw new ProtocolError("bad_request", "the connection closed while its hello was held");
      }
      return outcome;
    } finally {
      clearTimeout(timer);
      this.onClose.delete(conn);
      this.held--;
      const left = (this.heldPerLaunch.get(launch) ?? 1) - 1;
      if (left === 0) this.heldPerLaunch.delete(launch);
      else this.heldPerLaunch.set(launch, left);
    }
  }

  /** 4.14: a seat or source may name only its own line. */
  private checkLine(hello: Hello, line: string): void {
    if (hello.line !== undefined && hello.line !== line) {
      throw new ProtocolError(
        "bad_request",
        `this caller belongs to line ${line}, not ${hello.line}`,
      );
    }
  }

  private hintSession(hello: Hello): RecordedSession | null {
    const hint = hello.session_hint;
    return hint === undefined
      ? null
      : { host: hint.host, sessionId: hint.session_id, hostPid: null, hostStart: null };
  }

  private launchTimeoutMs(): number {
    return this.o.launchTimeoutMs?.() ?? DEFAULT_LAUNCH_TIMEOUT_MS;
  }

  private record(event: Omit<RunEvent, "ts">): void {
    this.o.record({ ts: new Date(this.now()).toISOString(), ...event });
  }

  /**
   * 4.2: walk up from the caller's pid; the first host session process decides. Without one, or
   * with one that tells only the host (its features), the session hint decides, in the latter
   * case one of that host only: another host's was inherited from further out. When the pid
   * cannot be checked the hint is still resolved, so a credential or an adapter can be compared
   * against it.
   */
  private async locate(hello: Hello, line: string): Promise<Location> {
    let checked: Location["pid"] = hello.pid === undefined ? "unchecked" : "checked";
    let someSessionOf: string | null | undefined;
    let within: HostProcessRef | undefined;
    let unread: number | undefined;
    if (hello.pid !== undefined) {
      const walked = await this.walk(hello.pid, hello.client.agent === true);
      if (walked === "ps_failed") {
        // 4.2: the walk is not possible; the checks that need it are skipped, and recorded.
        const { problem } = this.o.snapshots;
        this.record({
          type: FALLBACK_EVENT,
          line,
          reason: "process_lookup_failed",
          ...(problem === null ? {} : { message: problem }),
        });
        checked = "no_table";
      } else if (walked === "unverified") {
        checked = "unchecked";
      } else if (walked !== null && walked.someSessionOf !== undefined) {
        someSessionOf = walked.someSessionOf;
        within = walked.within;
        unread = walked.unread;
        if (unread !== undefined) {
          const message = `the command line of process ${unread}, above the caller, could not be read`;
          this.record({ type: FALLBACK_EVENT, line, reason: "process_lookup_failed", message });
        }
      } else if (walked !== null) {
        return { pid: checked, hint: this.hintSession(hello), ...walked };
      }
    }
    const hint = this.hintSession(hello);
    const byFeatures =
      typeof someSessionOf === "string"
        ? { byFeatures: someSessionOf, ...(within === undefined ? {} : { within }) }
        : {};
    if (someSessionOf !== undefined && hint?.host !== someSessionOf) {
      // Never an operator. Its process is not recorded as the session's: it may run others.
      return {
        pid: checked,
        hint,
        session: EMPTY_SESSION,
        seat: null,
        someSessionOf,
        ...(unread === undefined ? {} : { unread }),
        ...byFeatures,
      };
    }
    if (hint !== null && within !== undefined && hello.client.kind === "hook") {
      // Which conversation that process runs, by batolin's hook in it (4.14 `look_for`).
      if (typeof within.start === "number" && (await this.runsOne(within))) {
        this.hookTurns.ran(within.pid, within.start, hint.sessionId as string);
      }
    }
    if (hint !== null) {
      const listed = this.o.hostSessions.bySessionId(hint.host as string, hint.sessionId as string);
      if (listed?.claimed) {
        return {
          pid: checked,
          hint,
          session: hint,
          seat: claimedRef(listed.claimed),
          ...byFeatures,
        };
      }
      const recorded =
        this.o.identities?.seatByRecordedSession(hint.host as string, hint.sessionId as string) ??
        null;
      if (recorded !== null) {
        return { pid: checked, hint, session: hint, seat: seatRef(recorded), ...byFeatures };
      }
      return { pid: checked, hint, session: hint, seat: null, ...byFeatures };
    }
    return { pid: checked, hint: null, session: null, seat: null };
  }

  /**
   * Walks up from `pid` in the process table. A pid (or an ancestor) missing from a shared
   * snapshot may simply be newer than it: the table is read again once before deciding.
   * `strict`: only past what starts a program for another (4.2, `client.agent`): a host batolin
   * does not know, opened from a session, is not that session.
   */
  private async walk(
    pid: number,
    strict: boolean,
  ): Promise<"ps_failed" | "unverified" | null | Omit<Location, "pid" | "hint">> {
    let table = await this.o.snapshots.current();
    if (table === null) return "ps_failed";
    let refreshed = false;
    const refresh = async (): Promise<boolean> => {
      if (refreshed) return false;
      refreshed = true;
      table = await this.o.snapshots.fresh();
      return table !== null;
    };
    if (!table.has(pid) && !(await refresh())) return "ps_failed";
    let commands: CommandTable | null = null;
    again: for (;;) {
      const t = table as ProcessTable;
      const self = t.get(pid);
      if (self === undefined || self.uid !== this.euid) return "unverified";
      const chain = ancestors(t, pid);
      const top = t.get(chain[chain.length - 1] as number);
      // The walk stopped at a process whose parent is missing (and not init): newer than the
      // snapshot. Read once more.
      if (top !== undefined && top.ppid > 1 && !t.has(top.ppid) && !refreshed) {
        if (!(await refresh())) return "ps_failed";
        continue;
      }
      const hosts = this.knownHosts();
      for (const p of chain) {
        const start = t.get(p)?.start ?? null;
        const listed = this.o.hostSessions.byPid(p);
        const session: RecordedSession = {
          host: listed?.host ?? null,
          sessionId: listed?.sessionId ?? null,
          hostPid: p,
          hostStart: start,
        };
        if (listed?.claimed) return { session, seat: claimedRef(listed.claimed) };
        const recorded = this.o.identities?.seatByRecordedPid(p, start) ?? null;
        if (recorded !== null) {
          return { session: recorded.instance as RecordedSession, seat: seatRef(recorded) };
        }
        if (listed !== null) return { session, seat: null };
        // By its features, never the caller's own process: that is the command itself.
        if (p === pid) continue;
        const running = this.o.hostSessions.hostRunning?.(p, start) ?? null;
        if (running !== null) return someSession(running, p, start);
        if (commands === null) {
          // Read only when it comes to them, and then from the first process on again: what is
          // known of the ones passed may have changed in between.
          commands = await this.o.snapshots.commandsOf(t, chain.slice(1));
          continue again;
        }
        const entry = commands.get(p);
        if (entry === undefined) {
          // Ended in between, perhaps: the table is read once more. Else it may be a session's.
          if (!refreshed) {
            if (!(await refresh())) return "ps_failed";
            commands = null;
            continue again;
          }
          return { session: EMPTY_SESSION, seat: null, someSessionOf: null, unread: p };
        }
        const host = hostByFeatures(entry, hosts);
        if (host !== null) return someSession(host, p, start);
        if (strict && !startsTheTool(entry)) return null;
      }
      return null;
    }
  }

  /**
   * The hosts known by their processes (4.2): those that come with batolin, whether their
   * adapter said hello or not, and those declared (an external adapter's, a newer list).
   */
  private knownHosts(): KnownHost[] {
    return [
      ...BUILTIN_HOST_PROCESS,
      ...(this.o.declarations?.all() ?? []).map((d) => ({
        host: d.host,
        hostProcess: d.host_process,
      })),
    ];
  }

  /**
   * Whether a seat has a live instance: a connection identified as it, its recorded host
   * process still running (the same process: pid and start time), or an adapter's claim.
   */
  /**
   * Whether a connection is identified as this seat or source now (a source's state, 4.7: a
   * connection identified by its credential).
   */
  connected(kind: "seat" | "source", line: string, name: string): boolean {
    for (const identity of this.identities.values()) {
      const c = identity.caller;
      if (c.kind === kind && c.line === line && c.name === name) return true;
    }
    return false;
  }

  /**
   * Whether the seat has a live instance (4.14 seat.register): a connection identified as it,
   * or the host process recorded for it still running.
   */
  async live(seat: SeatRecord): Promise<boolean> {
    const instance = seat.instance;
    if (instance === null || instance.ended !== null) return false;
    for (const identity of this.identities.values()) {
      const c = identity.caller;
      if (c.kind === "seat" && c.line === seat.line && c.name === seat.name) return true;
    }
    // One its adapter serves (claimed, started, rebound by its id: an account environment on
    // record): alive while its adapter lists it. With no list (its adapter offline, or not yet
    // scanned), assumed alive: a session cannot take it over then, which an operator still can
    // (seat.register, seat.rebind); refusing is the safer side.
    if (instance.host !== null && instance.sessionId !== null && instance.hostEnv !== null) {
      if (this.o.hostSessions.hasList?.(instance.host) !== true) return true;
      return this.o.hostSessions.bySessionId(instance.host, instance.sessionId) !== null;
    }
    if (instance.hostPid !== null) {
      const table = await this.o.snapshots.current();
      // If the process table cannot be read, assume it lives: refusing is the safer side.
      if (table === null) return true;
      const running = table.get(instance.hostPid);
      if (running !== undefined && sameStart(running.start, instance.hostStart)) return true;
    }
    return false;
  }

  /** Request handlers of registration. */
  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["seat.register", (ctx) => this.registerSeat(ctx)],
      ["seat.unregister", (ctx) => this.unregisterSeat(ctx)],
      ["session.join", (ctx) => this.joinSeat(ctx)],
      ["session.leave", (ctx) => this.leaveSeat(ctx)],
      ["session.tell_was_seat", (ctx) => this.tellWasSeat(ctx)],
      ["session.cleared", (ctx) => this.sessionCleared(ctx)],
      ["adapter.join", (ctx) => this.adapterJoin(ctx)],
      ["adapter.leave", (ctx) => this.adapterLeave(ctx)],
      ["adapter.line_gone", (ctx) => this.adapterLineGone(ctx)],
      ["seat.rebind", (ctx) => this.rebindSeat(ctx)],
      ["source.register", (ctx) => this.registerSource(ctx)],
    ];
  }

  private requireIdentities(): Identities {
    if (this.o.identities === null) throw new ProtocolError("internal", "no store");
    return this.o.identities;
  }

  private async registerSeat(ctx: RequestContext): Promise<unknown> {
    const frame = ctx.request.frame;
    // 4.2: a session that is a seat by its record, whose environment says a seat for this run
    // (BATOLIN_SEAT, registered by its hook): the environment's. Which of the two comes first,
    // the list that restores it or its hook, is chance.
    const own = ctx.caller;
    if (own.kind === "seat" && frame["via"] === "env" && this.o.isJoined?.(own.line, own.name)) {
      if (frame["name"] === own.name) return { seat: own.name, instance: own.instance };
      const identity = this.identities.get(ctx.conn);
      const instance = this.requireIdentities().seat(own.line, own.name)?.instance ?? null;
      if (identity !== undefined && instance !== null) {
        identity.session = await this.recordedSession(instance);
        ctx = { ...ctx, caller: { kind: "unclaimed", line: own.line } };
      }
    }
    const { caller } = ctx;
    if (caller.kind !== "operator" && caller.kind !== "unclaimed") {
      throw new ProtocolError(
        "not_allowed",
        "only an operator or an unclaimed session can register a seat",
      );
    }
    const name = frame["name"];
    if (!isName(name))
      throw new ProtocolError("bad_request", "name must be a name: [a-z0-9_-]+, at most 64 bytes");
    if (isReservedSeatName(name)) {
      throw new ProtocolError("bad_request", `name: ${RESERVED_SEAT_REASON}`);
    }
    const capabilities =
      frame["capabilities"] === undefined
        ? DEFAULT_SEAT_CAPABILITIES
        : parseCapabilities(frame["capabilities"], "capabilities");
    const via = frame["via"];
    if (via !== undefined && via !== "command" && via !== "env") {
      throw new ProtocolError("bad_request", "via must be command or env");
    }
    const line = caller.line;
    // One removed here is not made anew by an environment that still says it (4.2).
    if (via === "command" || this.o.policy.removed?.(line) === true) {
      this.lineThere(line, frame["new_line"]);
    }
    // 4.2 "离开": its environment says a seat for this run, which it left since.
    if (
      via === "env" &&
      caller.kind === "unclaimed" &&
      this.o.hasLeft?.(this.identities.get(ctx.conn)?.session ?? EMPTY_SESSION) === true
    ) {
      throw new ProtocolError(
        "session_held",
        "this session left its seat (batolin join takes one again)",
      );
    }
    if (caller.kind === "unclaimed") {
      const session = this.identities.get(ctx.conn)?.session ?? EMPTY_SESSION;
      await this.lookFor(ctx.conn, session, via === "command", 0);
    }
    // One registration of a name at a time (seat.register, seat.unregister, the declared
    // seats): the next waits, then is judged afresh. The cloud's answer can take up to 30 s.
    return this.locks().run(line, name, () =>
      this.registerSeatNow(ctx, line, name, capabilities, via),
    );
  }

  /** A line that is not on this device is not made unless that is asked for (4.13 "加入"). */
  private lineThere(line: string, create: unknown): void {
    if (create !== undefined && typeof create !== "boolean") {
      throw new ProtocolError("bad_request", "new_line must be true or false");
    }
    const lines = this.o.knownLines?.();
    if (create === true || lines === undefined || lines.includes(line)) {
      return;
    }
    throw new ProtocolError("unknown_name", `there is no line ${line} on this device`, {
      lines: nearestFirst(line, lines).slice(0, NEAR_LINES_MAX),
    });
  }

  /** The session a request comes from, and whether its process says so, not its marker alone. */
  private async sessionOf(
    ctx: RequestContext,
  ): Promise<{ session: RecordedSession; byProcess: boolean; instance: InstanceRecord | null }> {
    const { caller } = ctx;
    const identity = this.identities.get(ctx.conn);
    if (caller.kind !== "seat") {
      const session = identity?.session ?? EMPTY_SESSION;
      return { session, byProcess: session.hostPid !== null, instance: null };
    }
    const instance = this.requireIdentities().seat(caller.line, caller.name)?.instance ?? null;
    if (instance === null || instance.ended !== null) {
      return { session: EMPTY_SESSION, byProcess: false, instance: null };
    }
    const { hostPid } = instance;
    const byProcess = hostPid !== null && identity?.chain?.includes(hostPid) === true;
    return { session: await this.recordedSession(instance), byProcess, instance };
  }

  /** An instance's session, with its process's start by the process table when none is recorded. */
  private async recordedSession(instance: InstanceRecord): Promise<RecordedSession> {
    const { host, sessionId, hostPid, hostStart } = instance;
    if (hostPid === null || hostStart !== null) return { host, sessionId, hostPid, hostStart };
    const start = (await this.o.snapshots.current())?.get(hostPid)?.start ?? null;
    return { host, sessionId, hostPid, hostStart: start };
  }

  /** Whether batolin started this session: it is its seat's, and neither moves nor leaves. */
  private batolinStarted(instance: InstanceRecord): boolean {
    const identities = this.requireIdentities();
    const { host, sessionId, seq } = instance;
    return (
      identities.launched(seq) ||
      (host !== null && sessionId !== null && identities.startedSession(host, sessionId))
    );
  }

  /** Why the session that is this instance may not become another seat by itself (4.13), or null. */
  private mayNotMove(instance: InstanceRecord, seat: string): ProtocolError | null {
    if (this.batolinStarted(instance)) {
      return new ProtocolError(
        "not_allowed",
        `batolin started this session as seat ${seat}: it stays that seat`,
      );
    }
    if (instance.claimedName === null && instance.became === null) {
      return new ProtocolError(
        "not_allowed",
        `this session is seat ${seat} by its environment (BATOLIN_SEAT) for this run; run batolin leave first to join another`,
      );
    }
    return null;
  }

  /** What the seat's instance can be pushed now: nothing, and its messages wait for its turns. */
  private pushOf(line: string, seat: string): Capabilities["push"] {
    return this.requireIdentities().seat(line, seat)?.instance?.capabilities.push ?? [];
  }

  /**
   * Whether this process of a host that lists only some of its sessions runs one at a time (4.14
   * `look_for`): not when its command line cannot be read.
   */
  private async runsOne({ host, pid }: HostProcessRef): Promise<boolean> {
    const declared = this.o.declarations?.all().find((d) => d.host === host);
    if (!listsSome(host, declared)) return false;
    const table = await this.o.snapshots.current();
    if (table === null) return false;
    const is = (await this.o.snapshots.commandsOf(table, [pid])).get(pid);
    return is !== undefined && !runsSeveralSessions(host, is, declared);
  }

  /**
   * For a session known by its marker alone, of a host whose adapter lists only some (4.14
   * `look_for`): the adapter is asked for it. True once its process has shown that it is that one,
   * and it is listed: then it is as any session its adapter serves. Refused when batolin's hook in
   * that process says that it runs another: its messages would go to who only names it.
   */
  private async lookFor(
    conn: Conn,
    session: RecordedSession,
    joins: boolean,
    waitMs: number,
  ): Promise<boolean> {
    const within = this.identities.get(conn)?.within;
    const { host, sessionId, hostPid } = session;
    if (host === null || sessionId === null || hostPid !== null || within?.host !== host) {
      return false;
    }
    if (typeof within.start !== "number" || !(await this.runsOne(within))) return false;
    const ran = this.hookTurns.of(within.pid, within.start);
    if (ran !== null && ran !== sessionId) {
      throw new ProtocolError(
        "not_allowed",
        "this command says it is in another conversation than the one its process runs (a subagent's is one of its own): run it in the conversation that is to be the seat, not in a subagent",
      );
    }
    const { looking } = this.o;
    if (looking === undefined || this.o.launchedOnly?.(host) === true) return false;
    if (this.requireIdentities().startedSession(host, sessionId)) return false;
    if (this.o.hostSessions.bySessionId(host, sessionId) !== null) {
      return ran !== null || looking.foundJoining(host, sessionId);
    }
    const event = {
      ...{ session_id: sessionId, pid: within.pid, started_at: within.start },
      ...(ran === null ? {} : { by: "hook" as const }),
    };
    return looking.ask(host, event, joins, waitMs);
  }

  /**
   * `session.join` (4.13 "加入", 4.14): the session it comes from becomes the seat, or waits for it
   * while another session has it, and is that seat again when it is opened again (4.2). A session
   * that is another seat leaves that one only once the new one is to be had.
   */
  private async joinSeat(ctx: RequestContext): Promise<unknown> {
    const { caller } = ctx;
    if (caller.kind !== "seat" && caller.kind !== "unclaimed") {
      throw new ProtocolError(
        "not_allowed",
        "only a session joins a seat; an operator gives one with seat rebind",
      );
    }
    const { session, byProcess, instance } = await this.sessionOf(ctx);
    const found = !byProcess && (await this.lookFor(ctx.conn, session, true, LOOK_WAIT_MS));
    let its = instance;
    if (found && caller.kind === "seat") {
      // It was the seat by its marker alone: its adapter's from here on.
      await this.o.handOver?.();
      its = this.requireIdentities().seat(caller.line, caller.name)?.instance ?? null;
      if (its !== null && its.sessionId !== session.sessionId) its = null;
    }
    const r = await this.joinAs(ctx, { session, known: byProcess || found, instance: its });
    const { host, sessionId } = session;
    // So that it is not told to be named for its seat, where that does nothing.
    if (host !== null && this.o.namesSeats?.(host) === false) r["by_name"] = false;
    if (host !== null && sessionId !== null && this.o.looking?.pending(host, sessionId)) {
      // Kept once its adapter has it; not known yet whether it does (4.14).
      if (r["recorded"] === false) return { ...r, recorded: null };
    }
    return r;
  }

  /**
   * session.join for the session `who`: that of the caller, or the one an adapter speaks for
   * (`caller` then is that session as its own request would have it).
   */
  private async joinAs(
    ctx: RequestContext,
    who: { session: RecordedSession; known: boolean; instance: InstanceRecord | null },
    spokenFor?: Caller,
  ): Promise<Record<string, unknown>> {
    const { session, known: byProcess, instance } = who;
    const caller = spokenFor ?? ctx.caller;
    const { line: given, name, new_line: create } = ctx.request.frame;
    if (given === undefined) {
      if (create !== undefined) {
        throw new ProtocolError("bad_request", "a new line is named: <line>:<name>");
      }
      const its = this.itsOwn(caller, session);
      if (its !== null) {
        // Its seat stays: one it had by its name is from now on one it joined (4.2, 0057).
        const frame = { ...ctx.request.frame, line: its.line, name: its.seat };
        const r = await this.joinAs({ ...ctx, request: { ...ctx.request, frame } }, who, spokenFor);
        return {
          ...r,
          line: its.line,
          seat: its.seat,
          kept: true,
          to_describe: this.toDescribe(r),
        };
      }
    }
    const chosen = given === undefined ? this.chooses(name) : null;
    const line = chosen?.line ?? given;
    for (const [what, value] of Object.entries({ line, name })) {
      if (!isName(value)) throw new ProtocolError("bad_request", notAName(what, line, name));
    }
    const [to, seat] = [line as string, name as string];
    if (isReservedSeatName(seat)) {
      throw new ProtocolError("bad_request", `name: ${RESERVED_SEAT_REASON}`);
    }
    this.lineThere(to, create);
    if (session.hostPid === null && session.sessionId === null) {
      throw notTold("title the session <line>:<name>");
    }
    if (caller.kind === "seat") {
      if (instance === null)
        throw new ProtocolError("caller_changed", "the seat changed; try again");
      if (caller.line === to && caller.name === seat) {
        return {
          ...{ joined: true, line: to, seat, instance: instance.instance },
          recorded: this.keepJoined(to, seat, instance, byProcess ? session.hostStart : undefined),
          push: this.pushOf(to, seat),
        };
      }
      const why = this.mayNotMove(instance, `${caller.line}:${caller.name}`);
      if (why !== null) throw why;
    }
    const asSession: RequestContext = { ...ctx, caller: { kind: "unclaimed", line: to } };
    const as = { session, known: byProcess, adapter: spokenFor !== undefined };
    // #1240: a session batolin started for a declared seat, reopened by its person and not yet
    // claimed by its adapter, stays that seat instead of hitting checkName's isDeclared refusal.
    // Runs outside joinAs's catch block so its refusals (hasAdmin, configInvalid, accountAllowed,
    // pending launch, cloud not_registered, etc.) never append a misleading `batolin seat rebind`
    // hint or enter wait-to-join.
    if (
      caller.kind === "unclaimed" &&
      chosen === null &&
      this.isStartedDeclaredTarget(session, to, seat, byProcess)
    ) {
      return await this.locks().run(to, seat, () =>
        this.reclaimStartedSeat(ctx, to, seat, session, spokenFor !== undefined),
      );
    }
    try {
      const { r, from } = await this.locks().run(to, seat, async () => {
        const now = () =>
          this.registerSeatNow(asSession, to, seat, DEFAULT_SEAT_CAPABILITIES, "join", as);
        if (chosen !== null) {
          this.notAnothers(to, seat, session);
          return { r: await now(), from: null };
        }
        try {
          return { r: await now(), from: null };
        } catch (err) {
          // Of a session closed for long: this one's, all else about it checked by then (4.2).
          const free = err instanceof ProtocolError && err.code === "taken" && byProcess;
          if (!free || this.o.closedHolder?.(to, seat) == null) throw err;
          const from = this.o.takeOver?.(to, seat) ?? null;
          return { r: await now(), from };
        }
      });
      return {
        ...{ joined: true, line: to, seat, instance: r.instance, recorded: r.recorded },
        push: this.pushOf(to, seat),
        ...(from === null ? {} : { taken_from: from }),
        ...(chosen === null
          ? {}
          : { line_by: chosen.by, to_describe: this.toDescribe({ joined: true, line: to, seat }) }),
      };
    } catch (err) {
      // A name of its own choice is given up, not waited for: another does as well.
      if (chosen !== null) {
        const held = err instanceof ProtocolError && ["taken", "name_taken"].includes(err.code);
        throw held ? anotherName(to, seat) : err;
      }
      const its = this.requireIdentities().seat(to, seat);
      const held = its?.instance ?? null;
      if (!(err instanceof ProtocolError)) throw err;
      // One only an operator gives (4.13): with the line to run in a terminal.
      const id = session.sessionId;
      const given =
        this.o.policy.isDeclared(to, seat) ||
        this.o.policy.hasAdmin(to, seat) ||
        its?.registeredBy === "operator";
      if (given && caller.kind !== "seat" && id !== null && /^[\w.-]+$/.test(id)) {
        throw new ProtocolError(
          err.code,
          `${err.message}; your user can give it to this session, in a terminal: batolin seat rebind ${seat} ${id} --line ${to}`,
        );
      }
      if (err.code !== "taken") throw err;
      if (its === null || its.registeredBy === "operator" || held === null || held.ended !== null) {
        throw err;
      }
      if (caller.kind === "seat") {
        throw new ProtocolError(
          "taken",
          `${to}:${seat} is another session's now, and this one is still ${caller.line}:${caller.name}: to wait for it, run batolin leave, then join again`,
        );
      }
      if (!byProcess) {
        throw new ProtocolError(
          "taken",
          `${to}:${seat} is another session's now, and this one cannot wait for it: its process does not say which session it is`,
        );
      }
      const why = this.o.waitToJoin?.(session, to, seat) ?? null;
      if (why === "unlisted") {
        throw new ProtocolError(
          "taken",
          `${to}:${seat} is another session's now, and this one is not in its host's session list yet: try again in a few seconds`,
        );
      }
      if (why === "started") {
        throw new ProtocolError(
          "not_allowed",
          "batolin started this session: it waits for no other seat",
        );
      }
      if (why !== null) {
        throw new ProtocolError("not_allowed", `this session may not be ${to}:${seat}`);
      }
      const now = this.requireIdentities().seat(to, seat)?.instance ?? held;
      if (now.ended === null && now.sessionId === session.sessionId) {
        const its = { line: to, seat, instance: now.instance };
        return { joined: true, ...its, recorded: true, push: this.pushOf(to, seat) };
      }
      return {
        ...{ joined: false, waiting: true },
        held_by: { session_name: this.o.sessionName?.(to, seat) ?? null, since: now.created },
      };
    }
  }

  /**
   * Whether `session` is a process-verified session batolin itself started for the declared seat
   * `line:seat`, still its latest recorded instance, and neither departed nor displaced (#1240).
   */
  private isStartedDeclaredTarget(
    session: RecordedSession,
    line: string,
    seat: string,
    byProcess: boolean,
  ): boolean {
    if (!byProcess || session.host === null || session.sessionId === null) return false;
    if (!this.o.policy.isDeclared(line, seat)) return false;
    const identities = this.requireIdentities();
    const started = identities.startedAs(session.host, session.sessionId);
    if (started === null || started.line !== line || started.seat !== seat) return false;
    if (this.o.hasLeft?.(session) === true) return false;
    if (this.o.hasDeparted?.(session, line, seat) === true) return false;
    const latest = identities.seat(line, seat)?.instance ?? null;
    return (
      latest !== null && latest.host === session.host && latest.sessionId === session.sessionId
    );
  }

  /**
   * Reclaims a declared seat for the very process-verified session batolin started for it when
   * reopened before its adapter's next claim scan (#1240). Enforces every admission guardrail of
   * adapter.claim synchronously after `await this.live()` so no TOCTOU window spans the check
   * and `identities.newInstance()`, without loosening checkName's isDeclared refusal for others.
   */
  private async reclaimStartedSeat(
    ctx: RequestContext,
    line: string,
    seat: string,
    session: RecordedSession,
    adapter: boolean,
  ): Promise<Record<string, unknown>> {
    const host = session.host as string;
    const sessionId = session.sessionId as string;
    const identities = this.requireIdentities();
    const initial = identities.seat(line, seat);
    const wasLive = initial !== null && (await this.live(initial));

    // All admission and state guardrails run synchronously in one microtask after the only await.
    if (this.o.configInvalid?.() === true) {
      throw new ProtocolError(
        "not_allowed",
        "the local configuration (config.json) is invalid: sessions cannot register seats until it is fixed",
      );
    }
    const p = this.o.policy;
    if (!p.isDeclared(line, seat)) {
      throw new ProtocolError(
        "not_allowed",
        `${seat} is declared in the local configuration; it is not registered`,
      );
    }
    const closed = p.closed?.(line) ?? null;
    if (closed !== null) throw new ProtocolError("not_allowed", closed);
    if (p.removed?.(line) === true) {
      throw new ProtocolError("not_allowed", `the line ${line} was removed from this computer`);
    }
    if (p.sourceListed(line, seat)) {
      throw new ProtocolError("not_allowed", `${seat} is the name of a source on line ${line}`);
    }
    if (p.hasAdmin(line, seat)) {
      throw new ProtocolError("not_allowed", `${seat} has admin rights; a session cannot take it`);
    }
    const prefix = this.o.wildcardPrefix?.(line, seat) ?? null;
    if (prefix !== null) {
      throw new ProtocolError(
        "not_allowed",
        `${seat} falls under the wildcard seat ${prefix} of the local configuration; a session cannot take it`,
      );
    }
    if (this.o.hostOff?.(host) === true) {
      throw new ProtocolError(
        "not_allowed",
        `${host} is not enabled: its conversations do not take seats (batolin account add --host ${host})`,
      );
    }
    if (this.o.launchedOnly?.(host) === true) {
      throw new ProtocolError(
        "not_allowed",
        `${host} takes only the instances batolin started (claim: launched)`,
      );
    }
    if (this.o.accountAllowed?.(session) === false) {
      throw new ProtocolError(
        "not_allowed",
        `host_env is not an account of ${host} taken in: its sessions are not claimed`,
      );
    }
    const started = identities.startedAs(host, sessionId);
    const again = identities.seat(line, seat);
    if (
      started === null ||
      started.line !== line ||
      started.seat !== seat ||
      again === null ||
      again.instance === null ||
      again.instance.host !== host ||
      again.instance.sessionId !== sessionId ||
      this.o.hasLeft?.(session) === true ||
      this.o.hasDeparted?.(session, line, seat) === true
    ) {
      throw new ProtocolError(
        "not_allowed",
        `${seat} is declared in the local configuration; it is not registered`,
      );
    }
    if (
      wasLive ||
      again.instance.ended === null ||
      identities.latestLaunch(line, seat)?.state === "pending" ||
      identities.orphanedLaunch(line, seat) !== null
    ) {
      throw new ProtocolError("taken", `seat ${seat} is taken`);
    }
    const held = identities.liveInstanceOfSession(sessionId);
    if (held !== null && (held.line !== line || held.seat !== seat)) {
      throw new ProtocolError(
        "session_held",
        `this session is the instance of ${held.seat} on ${held.line} already`,
      );
    }
    const cloud = this.o.cloudNames;
    if (cloud?.isJoined(line) && !cloud.holds(line, "seat", seat)) {
      throw new ProtocolError(
        "not_registered",
        `seat ${seat} on line ${line} is not registered on ${this.o.upstream?.(line) ?? "the cloud"} by this device`,
      );
    }
    const listed = this.listedUnclaimed(session);
    const targetHost = listed?.host ?? host;
    const defaults = this.o.declarations
      ?.all()
      .find((d) => d.host === targetHost)?.default_capabilities;
    const caps: Capabilities =
      defaults === undefined
        ? DEFAULT_SEAT_CAPABILITIES
        : { push: defaults.push ?? [], take: [], confirms: defaults.confirms ?? false };
    const nextSession =
      listed === null
        ? session
        : {
            host: listed.host,
            sessionId: listed.sessionId,
            hostPid: listed.pid,
            hostStart: session.hostStart,
          };
    const prevHostEnv = again.instance.hostEnv;
    const prevHostId = again.instance.hostId;
    this.noInstanceUnregistered(line, seat);
    this.o.beforeNewInstance?.(line, seat);
    const instance = identities.newInstance(line, seat, "declared", caps, nextSession);
    if (listed === null && (prevHostEnv !== null || prevHostId !== null)) {
      identities.setHost(instance.seq, {
        ...(prevHostEnv === null ? {} : { hostEnv: prevHostEnv }),
        ...(prevHostId === null ? {} : { hostId: prevHostId }),
      });
    }
    identities.setClaimedName(instance.seq, null);
    if (nextSession.sessionId !== null) this.o.release?.(nextSession.sessionId);
    if (listed !== null) this.o.assign?.(line, seat, instance);
    this.o.begun?.(instance.seq);
    const revoked = identities.revokeSeatCredentials(line, seat);
    this.retireCredentials(revoked);
    this.retireSeat(line, seat, instance.instance);
    if (!adapter) this.o.retire(ctx.conn);
    this.retireSession(nextSession);
    this.record({ type: "claimed", line, seat, reason: `instance ${instance.instance}` });
    return {
      joined: true,
      line,
      seat,
      instance: instance.instance,
      recorded: false,
      kept: true,
      push: this.pushOf(line, seat),
    };
  }

  /** The seat a session is, or is to be again: what taking part, with nothing named, comes to. */
  private itsOwn(caller: Caller, session: RecordedSession): { line: string; seat: string } | null {
    if (caller.kind === "seat") return { line: caller.line, seat: caller.name };
    return this.o.seatBefore?.(session) ?? null;
  }

  /**
   * The line for a session that chooses its own seat (4.13 "加入"): the current one, or default. Not
   * one with other users on it: seats there may be written to by them, which its user is to say.
   */
  private chooses(name: unknown): { line: string; by: "current" | "default" } {
    const current = this.o.chosenLine?.() ?? null;
    const line = current ?? DEFAULT_LINE;
    if (this.o.othersOn?.(line) === true) {
      const seat = isName(name) ? name : "<name>";
      throw new ProtocolError(
        "not_allowed",
        `other people take part in line ${line}, or may: ask your user whether this session is to be on it, and if so join with the line named, ${line}:${seat}`,
      );
    }
    return { line, by: current === null ? "default" : "current" };
  }

  /** Refuses a name some other session, or a person, has a seat by, open or not. */
  private notAnothers(line: string, seat: string, { sessionId }: RecordedSession): void {
    const its = this.requireIdentities().seat(line, seat);
    const was = sessionId !== null && its?.instance?.sessionId === sessionId;
    if ((its !== null && !was) || this.o.policy.isDeclared(line, seat)) {
      throw anotherName(line, seat);
    }
  }

  /** What the session is to write of its seat by itself: nothing before it is that seat. */
  private toDescribe(r: Record<string, unknown>): ("title" | "about")[] {
    if (r["joined"] !== true) return [];
    return this.o.toDescribe?.(String(r["line"]), String(r["seat"])) ?? [];
  }

  /**
   * A session that is the seat already joins it: kept, unless batolin or its environment made it
   * that seat. `start`: its process's, absent when only a marker says which session it is.
   */
  private keepJoined(
    line: string,
    seat: string,
    instance: InstanceRecord,
    start: RecordedStart | null | undefined,
  ): boolean {
    if (this.o.isJoined?.(line, seat) === true) return true;
    if (this.mayNotMove(instance, seat) !== null || start === undefined) return false;
    if (this.o.recordJoin?.(line, seat, "session", start) !== true) return false;
    // As one that joined: it does not leave with its name (4.2).
    this.requireIdentities().setClaimedName(instance.seq, null);
    this.became(line, seat, instance.seq, "registered");
    return true;
  }

  /**
   * The session an adapter asks for (4.14 adapter.join, adapter.leave): of its host, open in its
   * last list, and neither started by batolin nor declared by its environment. Which of these
   * fails is not said (a guardrail within one user, 8.1).
   */
  private spokenFor(ctx: RequestContext): {
    caller: Caller;
    session: RecordedSession;
    instance: InstanceRecord | null;
  } {
    const refused = () =>
      new ProtocolError("not_allowed", "this adapter has no such session open that may do this");
    const { caller } = ctx;
    const { session_id: id, host_env: env } = ctx.request.frame;
    if (caller.kind !== "adapter") throw refused();
    if (typeof id !== "string" || id === "") throw refused();
    if (typeof env !== "object" || env === null || Array.isArray(env)) throw refused();
    if (Object.values(env).some((v) => typeof v !== "string")) throw refused();
    const session = this.o.openSession?.(caller.host, id, env as Record<string, string>) ?? null;
    const identities = this.requireIdentities();
    if (session === null || identities.startedSession(caller.host, id)) throw refused();
    const held = identities.liveInstanceOfSession(id);
    const instance =
      held === null ? null : (identities.seat(held.line, held.seat)?.instance ?? null);
    if (held === null || instance === null) {
      return { caller: { kind: "unclaimed", line: DEFAULT_LINE }, session, instance: null };
    }
    if (this.mayNotMove(instance, held.seat) !== null) throw refused();
    return {
      caller: { kind: "seat", line: held.line, name: held.seat, instance: instance.instance },
      ...{ session, instance },
    };
  }

  /** `adapter.join` (4.11 "dsh", 4.14): as that session's own session.join. */
  private async adapterJoin(ctx: RequestContext): Promise<unknown> {
    const { caller, session, instance } = this.spokenFor(ctx);
    // Which session it is, its adapter says: as good as its process (4.2 "加入记录").
    const r = (await this.joinAs(ctx, { session, known: true, instance }, caller)) as object;
    // Who else is on the line: the adapter cannot ask as the seat (4.11 "dsh").
    const { line, name } = ctx.request.frame;
    const seats = (this.o.seatNames?.(line as string) ?? []).filter((s) => s !== name);
    const more = Math.max(0, seats.length - SEATS_TOLD_MAX);
    return { ...r, seats: seats.slice(0, SEATS_TOLD_MAX), seats_more: more };
  }

  /** `adapter.leave`: as that session's own session.leave. */
  private adapterLeave(ctx: RequestContext): unknown {
    const { caller, session, instance } = this.spokenFor(ctx);
    return this.leaveAs(caller, { session, instance });
  }

  /**
   * `adapter.line_gone` (4.13 "清掉什么"): what a session that is no seat is to be told of its line
   * removed under it, or null. Told once: for a host whose session asks batolin only by a tool.
   */
  private adapterLineGone(ctx: RequestContext): unknown {
    const { session, instance } = this.spokenFor(ctx);
    const gone = instance !== null ? null : (this.o.lineGone?.(session) ?? null);
    if (gone === null) return null;
    return new Written({ line: gone.line, seat: gone.seat }, (ok) => gone.written(ok));
  }

  /** `session.cleared` (4.2 "清空对话", 4.14): a hook's, its hello with the session's new id. */
  private async sessionCleared(ctx: RequestContext): Promise<unknown> {
    const { kind } = ctx.caller;
    if (kind !== "seat" && kind !== "unclaimed") {
      throw new ProtocolError("not_allowed", "only a session's hook says that it was cleared");
    }
    const identity = this.identities.get(ctx.conn);
    const { host, sessionId } = identity?.hint ?? EMPTY_SESSION;
    const table = await this.o.snapshots.current();
    if (host === null || sessionId === null || table === null) return { moved: [] };
    // Up to the nearest process of a host: a session started inside another, which no list has,
    // is not that one. One that could not be read may be such a process.
    if (identity?.unknownOrigin !== undefined) return { moved: [] };
    const chain = identity?.chain ?? [];
    const nearest = identity?.within === undefined ? -1 : chain.indexOf(identity.within.pid);
    const its = nearest < 0 ? chain : chain.slice(0, nearest + 1);
    const above = its.flatMap((pid) => {
      const start = table.get(pid)?.start;
      return start == null ? [] : [{ pid, start }];
    });
    return { moved: this.o.cleared?.(host, sessionId, above) ?? [] };
  }

  /**
   * `session.leave` (4.13, 4.14): the session leaves its seat, or waits for one no more, and is
   * not taken by its name again until that is another (4.2 "离开"). It goes on.
   */
  private async leaveSeat(ctx: RequestContext): Promise<unknown> {
    const { caller } = ctx;
    if (caller.kind !== "seat" && caller.kind !== "unclaimed") {
      throw new ProtocolError("not_allowed", "only a session leaves its seat");
    }
    return this.leaveAs(caller, await this.sessionOf(ctx));
  }

  /** `session.tell_was_seat` (4.14): whether its hook is to say so now; kept as said, if it is. */
  private async tellWasSeat(ctx: RequestContext): Promise<unknown> {
    if (ctx.caller.kind !== "unclaimed") {
      throw new ProtocolError("not_allowed", "only a session that is no seat asks this");
    }
    const { session } = await this.sessionOf(ctx);
    return { tell: this.o.tellWasSeat?.(session) ?? false };
  }

  /** session.leave for that session, as `caller`: its own request's, or an adapter's for it. */
  private leaveAs(
    caller: Caller,
    { session, instance }: { session: RecordedSession; instance: InstanceRecord | null },
  ): unknown {
    if (caller.kind !== "seat" && caller.kind !== "unclaimed") return { left: null };
    if (caller.kind === "unclaimed" && session.hostPid === null && session.sessionId === null) {
      throw notTold("change the session's title");
    }
    if (caller.kind === "unclaimed") {
      const seat = this.o.stopWaiting?.(session) ?? null;
      if (seat !== null) return { left: { ...seat, waiting: true } };
      // No seat, and none waited for: its person does not want back the one it is named for.
      const was = this.o.askNoMore?.(session) ?? null;
      return was === null ? { left: null } : { left: null, asked_no_more: true, was };
    }
    if (instance === null) return { left: null };
    if (session.host === null) {
      throw new ProtocolError(
        "not_allowed",
        "this seat has no host session: seat unregister gives its name up",
      );
    }
    const { line, name: seat } = caller;
    if (this.batolinStarted(instance)) {
      throw new ProtocolError(
        "not_allowed",
        `batolin started this session as seat ${seat}: it stays that seat`,
      );
    }
    this.listensNoMore(line, seat, instance);
    this.o.takenFrom?.([line, seat], instance, "left", session.hostStart);
    this.o.leaveJoined?.(line, seat);
    // Its credentials go too: nothing of it is the seat any more.
    this.retireCredentials(this.requireIdentities().revokeSeatCredentials(line, seat));
    this.o.judgeJoined?.(session.host);
    return { left: { line, seat, waiting: false } };
  }

  /** Streams of 4.14 the callers have. */
  streams(): [string, StreamHandler][] {
    return [
      ["seat.listen", { policy: "lossless", open: (ctx, stream) => this.listen(ctx, stream) }],
    ];
  }

  /**
   * `seat.listen` (4.11, 4.14, decision 0050): one event, `listen`, once there is a message that
   * may wake the seat, never with the message; its command then ends, and the window starts a turn.
   * It is on for the conversation from then on. `off`: no more, and no stream.
   */
  private async listen(ctx: RequestContext, stream: Stream): Promise<unknown> {
    const { caller, conn } = ctx;
    const { off, due } = ctx.request.frame;
    for (const [name, value] of Object.entries({ off, due })) {
      if (value !== undefined && typeof value !== "boolean") {
        throw new ProtocolError("bad_request", `${name} must be true or false`);
      }
    }
    const { windows, windowListens } = this.o;
    const its = () => {
      if (caller.kind !== "seat" || conn.retiring) return null;
      const i = this.requireIdentities().seat(caller.line, caller.name)?.instance ?? null;
      return i !== null && i.ended === null && i.instance === caller.instance ? i : null;
    };
    const instance = its();
    if (caller.kind !== "seat" || instance === null || windows === undefined || !windowListens) {
      throw new ProtocolError(
        "not_allowed",
        "only a session that is a seat waits for its messages",
      );
    }
    const { line, name: seat } = caller;
    if (off === true) {
      this.listensNoMore(line, seat, instance);
      stream.close();
      return { off: true };
    }
    if (due === true) {
      // The hook at a turn's end: whether to remind the conversation that it waits no more. Not in
      // an agy without a window, nor where it is not known to be the one it waited in.
      stream.close();
      const on = windowListens.of(WINDOW_HOST, instance.sessionId ?? "") !== null;
      if (!on || windows.waits(line, seat)) return { due: false };
      const there = await this.windowOf(conn, instance).catch(() => null);
      return { due: there !== null && !windows.waits(line, seat) };
    }
    const window = await this.windowOf(conn, instance);
    if (its()?.seq !== instance.seq) {
      throw new ProtocolError("caller_changed", "this connection's caller has changed");
    }
    if (windows.waits(line, seat)) {
      throw new ProtocolError("taken", "a command of this conversation waits already");
    }
    const first = windowListens.of(WINDOW_HOST, instance.sessionId as string) === null;
    windowListens.on(WINDOW_HOST, instance.sessionId as string, window, Date.now());
    const gone = windows.wait(line, seat, (end) => {
      this.listening.delete(conn);
      // Nothing to say: the connection goes with this process, or its caller has changed.
      if (end === null) stream.end("closed");
      else stream.emitWritten("listen", { reason: end }, () => stream.end("done"));
    });
    if (windows.waits(line, seat)) this.listening.set(conn, gone);
    stream.onClose(gone);
    return { first };
  }

  /** A connection started retiring: its wait ends (seat.listen). */
  connRetiring(conn: Conn): void {
    this.listening.get(conn)?.();
  }

  private listensNoMore(line: string, seat: string, instance: InstanceRecord): void {
    const { host, sessionId } = instance;
    if (host === null || sessionId === null) return;
    this.o.windowListens?.off(host, sessionId);
    this.o.windows?.end(line, seat);
  }

  /**
   * The window the caller's conversation is open in (4.11): the `agy` process its command runs
   * under, which has said by batolin's hook that it runs this very conversation, now or, before a
   * restart of this process, when it first waited. Refused otherwise: a window woken for a
   * conversation it does not run would leave the messages where nobody sees them. All of it rests
   * on what callers say of themselves: a guardrail.
   */
  private async windowOf(
    conn: Conn,
    instance: InstanceRecord,
  ): Promise<{ pid: number; start: RecordedStart }> {
    const refuse = (why: string) => new ProtocolError("not_allowed", why);
    if (instance.host !== WINDOW_HOST) {
      throw refuse(
        "messages reach this session in its window already: there is nothing to wait for",
      );
    }
    const identity = this.identities.get(conn);
    const within = identity?.within;
    const { sessionId } = instance;
    if (sessionId === null || within?.host !== WINDOW_HOST || typeof within.start !== "number") {
      throw refuse("it is not known which window this conversation is open in");
    }
    const marked = identity?.hint?.sessionId ?? identity?.session?.sessionId ?? null;
    if (marked !== sessionId) {
      throw refuse("this command is not the conversation's that is the seat (a subagent's, say)");
    }
    const { pid, start } = within;
    if (!(await this.runsOne(within))) {
      throw refuse("only a conversation of the command line, in an agy of its own, waits so");
    }
    const table = await this.o.snapshots.current();
    const is =
      table === null ? undefined : (await this.o.snapshots.commandsOf(table, [pid])).get(pid);
    if (is === undefined || runsHeadless(is.args)) {
      const why = "this agy runs without a window: there is none to wake";
      throw new ProtocolError("not_allowed", why, { reason: "no_window" });
    }
    const ran = this.hookTurns.of(pid, start);
    const before = this.o.windowListens?.of(WINDOW_HOST, sessionId) ?? null;
    const known =
      ran === null
        ? before !== null && before.pid === pid && sameStart(before.start, start)
        : ran === sessionId;
    if (!known) {
      throw refuse(
        ran === null
          ? "batolin's hook has not said yet which conversation this window runs: try again in its next turn"
          : "this window runs another conversation",
      );
    }
    return { pid, start };
  }

  /**
   * `seat.unregister` (4.14, as of !208, !217): an operator unregisters any registered seat on its
   * line, a seat only itself; a declared seat is not_allowed (remove it from config.json). On a
   * line on the cloud the control plane unregisters the name first (offline: refused, nothing
   * done here, 5.0). Then its credentials are revoked and their connections get caller_changed
   * (a session a person opened becomes an unclaimed one), its instance ends, the record goes and
   * the name is free; what it leaves in the store goes too (seatUnregistered), in the same
   * transaction as its record, so a seat registered again by the name inherits nothing. One at
   * a time with seat.register of the same name.
   */
  private async unregisterSeat(ctx: RequestContext): Promise<unknown> {
    const { caller } = ctx;
    const name = ctx.request.frame["seat"];
    if (!isName(name)) throw new ProtocolError("bad_request", "seat must be a seat name");
    if (caller.kind === "seat") {
      if (caller.name !== name) {
        throw new ProtocolError("not_allowed", "a seat can unregister only itself");
      }
    } else if (caller.kind !== "operator") {
      throw new ProtocolError(
        "not_allowed",
        "only an operator or the seat itself can unregister it",
      );
    }
    const line = caller.line;
    // Under the name's lock, shared with seat.register and the declared seats.
    return this.locks().run(line, name, async () => {
      const identities = this.requireIdentities();
      const check = () => {
        if (this.o.policy.isDeclared(line, name)) {
          throw new ProtocolError(
            "not_allowed",
            `${name} is declared in the local configuration; remove it from config.json`,
          );
        }
        const seat = identities.seat(line, name);
        if (seat === null) throw new ProtocolError("not_found", `no seat ${name} on line ${line}`);
        return seat;
      };
      if (identities.seat(line, name) === null && !this.o.policy.isDeclared(line, name)) {
        const there = await notHere(this.o.elsewhere, line, name, "unregister it");
        if (there !== null) throw there;
      }
      check();
      const cloud = this.o.cloudNames;
      if (cloud?.isJoined(line) && cloud.holds(line, "seat", name)) {
        await cloud.unregister(line, "seat", name);
        // The cloud has released the name: it goes here too, whatever changed meanwhile (a
        // declaration added since names it again, and is registered on the next look). Only a
        // seat already gone is nothing more to do.
        if (identities.seat(line, name) === null) return { taken_by: null, session: null };
      }
      // Revoked first (its own transaction): should what follows fail, the seat is still there
      // to unregister again, and no one is using it meanwhile.
      const revoked = identities.revokeSeatCredentials(line, name);
      this.o.seatGoing?.(line, name);
      const transaction = this.o.transaction ?? (<T>(fn: () => T) => fn());
      const instance = identities.seat(line, name)?.instance ?? null;
      const session = transaction(() => {
        identities.removeSeat(line, name);
        // Not by the session itself: it could take its user's hours away so, and be that seat again.
        if (caller.kind === "operator") this.o.takenAway?.(line, name);
        // Before what is kept of the sessions that joined it goes (seatUnregistered).
        const its = this.o.leftByUnregister?.(line, name, instance) ?? null;
        this.o.seatUnregistered?.(line, name);
        return its;
      });
      this.retireCredentials(revoked);
      // Every connection identified as the seat, by credential, pid or hint.
      this.retireSeat(line, name, "");
      return { taken_by: this.o.nextFor?.(line, name) ?? null, session };
    });
  }

  /** Whether the caller may take the seat now (4.14), and the session it is recorded with. */
  private async admitSeat(
    ctx: RequestContext,
    line: string,
    name: string,
    /** The session meant, when it is not as the connection's hello found it. */
    meant?: RecordedSession,
  ): Promise<{ existing: SeatRecord | null; session: RecordedSession }> {
    const { caller } = ctx;
    if (caller.kind === "unclaimed" && this.o.configInvalid?.() === true) {
      throw new ProtocolError(
        "not_allowed",
        "the local configuration (config.json) is invalid: sessions cannot register seats until it is fixed",
      );
    }
    this.checkName(line, name, caller.kind === "unclaimed");
    const identities = this.requireIdentities();
    const existing = identities.seat(line, name);
    let session: RecordedSession = EMPTY_SESSION;
    if (caller.kind === "operator") {
      // 4.14: the operator re-registering a seat without a host session replaces its
      // credential, whether or not it has a live instance.
      if (existing !== null && this.adapterManaged(existing)) {
        throw new ProtocolError("taken", `seat ${name} has a host session; use seat rebind`);
      }
    } else {
      session = meant ?? this.identities.get(ctx.conn)?.session ?? EMPTY_SESSION;
      // A host with one login turned off (4.13): its conversations stay sessions, but none of
      // them becomes a seat until it is turned on again.
      if (session.host !== null && this.o.hostOff?.(session.host) === true) {
        throw new ProtocolError(
          "not_allowed",
          `${session.host} is not enabled: its conversations do not take seats (batolin account add --host ${session.host})`,
        );
      }
      // 4.14: an unclaimed session cannot take an operator's seat, or one with a live
      // instance; it can take over a seat whose previous instance was a host session.
      if (
        existing !== null &&
        (existing.registeredBy === "operator" || (await this.live(existing)))
      ) {
        throw new ProtocolError("taken", `seat ${name} is taken`);
      }
      if (session.hostPid === null && session.sessionId === null) {
        // Nothing would identify this session again, and any other session could take the
        // seat over: refused.
        throw new ProtocolError(
          "bad_request",
          "this session cannot be recognised later: register from a session that sends its session marker (session_hint); in dsh, title the session <line>:<seat> instead",
        );
      }
    }
    return { existing, session };
  }

  private async registerSeatNow(
    ctx: RequestContext,
    line: string,
    name: string,
    capabilities: Capabilities,
    /** 4.14 `via`: by the command in the session, or by its hook. */
    via: "command" | "env" | "join" | undefined,
    /**
     * The session meant, and whether its process (or its adapter) says so, not its marker alone; as
     * the hello found them, if absent. `adapter`: asked by its adapter, whose connection stays.
     */
    as?: { session: RecordedSession; known: boolean; adapter: boolean },
  ): Promise<{ seat: string; instance: string; credential?: string; recorded?: boolean }> {
    const follows = via === "command" || via === "join";
    const { caller } = ctx;
    const identities = this.requireIdentities();
    let { session } = await this.admitSeat(ctx, line, name, as?.session);
    // 5.0: a new name on a line taken part in on the cloud needs the control plane to judge it
    // the line's only one (offline: refused, not queued); a name this device already holds
    // goes on by the cache, offline too. The new instance carries the cloud's holder (4.14
    // `from` as of !227, !234). If a step below fails after the cloud registered the
    // name, the name stays this device's there with no seat here: registering again is
    // idempotent on the cloud, so a retry gets the seat.
    const cloud = this.o.cloudNames;
    if (cloud?.isJoined(line) && !cloud.holds(line, "seat", name)) {
      await cloud.register(line, "seat", name);
      // Judged again: while the cloud answered, the seat may have been taken here, the caller
      // gone, or config.json changed.
      ({ session } = await this.admitSeat(ctx, line, name, as?.session));
    }
    // 4.2: a session is one seat at a time. Its adapter may have claimed it by its name since
    // this connection was made (a hook connects, then registers, and a scan can fall between).
    if (caller.kind === "unclaimed" && session.sessionId !== null) {
      const held = identities.liveInstanceOfSession(session.sessionId);
      const other = held !== null && (held.line !== line || held.seat !== name);
      if (other && via === "join") {
        const its = identities.seat(held.line, held.seat)?.instance ?? null;
        const why = its === null ? null : this.mayNotMove(its, `${held.line}:${held.seat}`);
        if (why !== null) throw why;
      }
      if (other && (via === "join" || (via === "env" && this.o.isJoined?.(held.line, held.seat)))) {
        // Everything that may refuse the new seat is checked by now.
        this.noInstanceUnregistered(line, name);
        this.o.leaveJoined?.(held.line, held.seat);
      } else if (other) {
        throw new ProtocolError(
          "session_held",
          `this session is the instance of ${held.seat} on ${held.line} already`,
        );
      }
    }
    // 4.14: a session its host's adapter lists (and no seat claimed) is that adapter's from now
    // on: push and confirms its defaults, take when the hook reports (what the session sent is
    // not taken).
    const listed = caller.kind === "unclaimed" ? this.listedUnclaimed(session) : null;
    // Which session it is, told by its process and not by its marker alone (4.2 "加入记录").
    const byProcess = as?.known ?? session.hostPid !== null;
    const { hostStart: byStart } = session;
    let caps = capabilities;
    if (listed !== null) {
      const defaults = this.o.declarations
        ?.all()
        .find((d) => d.host === listed.host)?.default_capabilities;
      caps = { push: defaults?.push ?? [], take: [], confirms: defaults?.confirms ?? false };
      session = {
        host: listed.host,
        sessionId: listed.sessionId,
        hostPid: listed.pid,
        hostStart: session.hostStart,
      };
    }
    this.noInstanceUnregistered(line, name);
    // What the seat's earlier instance was handed and did not finish becomes unconfirmed.
    this.o.beforeNewInstance?.(line, name);
    // Made by a name in an environment, perhaps mistyped; not one asked to be made (new_line).
    const known = via === "join" || via === "command" ? undefined : this.o.knownLines?.();
    const madeNow = known === undefined ? null : othersThan(line, known);
    const instance = identities.newInstance(
      line,
      name,
      caller.kind === "operator" ? "operator" : "session",
      caps,
      session,
    );
    if (listed !== null) this.o.assign?.(line, name, instance);
    if (follows && caller.kind === "unclaimed" && session.host !== null) {
      // By a command of its own: it is in a turn now, which began before this instance did.
      this.o.begun?.(instance.seq);
      this.became(line, name, instance.seq, "registered");
    }
    // Kept, or whatever it joined before goes: it would come back to that. By its environment it is
    // this seat for this run only, and its record stands (4.2).
    let recorded = false;
    if (caller.kind === "unclaimed" && via !== "env" && session.host !== null) {
      recorded =
        follows &&
        listed !== null &&
        byProcess &&
        this.o.recordJoin?.(line, name, "session", byStart) === true;
      if (!recorded && session.sessionId !== null) {
        this.o.dropJoins?.(session.host, session.sessionId);
      }
    }
    // What it was registered with: what a seat with no host session starts over with (4.14).
    identities.setRegisteredCaps(line, name, capabilities);
    // One that joined is known by its process and its id: no credential to be left in its
    // conversation (4.13).
    const issued =
      via === "join"
        ? { credential: undefined, revoked: identities.revokeSeatCredentials(line, name) }
        : identities.issueCredential("seat", line, name);
    this.retireCredentials(issued.revoked);
    // A session of a host whose hook cannot hint at its start: told which seat it is now, once,
    // with this new instance (4.6, 4.14 `session_start_hint`).
    if (caller.kind === "unclaimed" && session.host !== null && this.o.hintless?.(session.host)) {
      try {
        this.claimedNotice?.(line, name, madeNow === null ? {} : { newLine: madeNow });
      } catch {
        // A notice that cannot be sent does not undo the registration.
      }
    }
    // The instance was replaced: connections identified as the seat's earlier instance (by
    // credential, pid or hint) get caller_changed (4.14).
    this.retireSeat(line, name, instance.instance);
    if (caller.kind === "unclaimed") {
      // This connection, and any other of the same session, is now that seat (4.14).
      if (as?.adapter !== true) this.o.retire(ctx.conn);
      this.retireSession(session);
    }
    // The seat it left for this one is free.
    if (via === "join" && session.host !== null) this.o.judgeJoined?.(session.host);
    return {
      ...{ seat: name, instance: instance.instance },
      ...(issued.credential === undefined ? {} : { credential: issued.credential }),
      ...(follows && caller.kind === "unclaimed" ? { recorded } : {}),
    };
  }

  /**
   * The host session a registering session is, if an adapter lists it (by the process its hello
   * walked to, or by its session id) with an id, and no seat claimed it; null otherwise.
   */
  private listedUnclaimed(session: RecordedSession): HostSession | null {
    const listed =
      session.hostPid !== null
        ? this.o.hostSessions.byPid(session.hostPid)
        : session.host !== null && session.sessionId !== null
          ? this.o.hostSessions.bySessionId(session.host, session.sessionId)
          : null;
    if (listed === null || listed.claimed !== null || listed.sessionId === null) return null;
    return listed;
  }

  /**
   * `seat rebind` (4.2, 4.14): an operator gives a seat to another host session on this device,
   * by its session id (one an adapter listed) or by its process (one that is a host session
   * process). The seat gets a new instance recording that session's process, as when a session
   * registers; its credentials are revoked and their connections get caller_changed; no
   * credential is issued (the session is identified by its process). A declared seat, or one
   * with management rights, may be rebound; a source's name may not.
   */
  private async rebindSeat(ctx: RequestContext): Promise<unknown> {
    const { caller } = ctx;
    if (caller.kind !== "operator") {
      throw new ProtocolError("not_allowed", "only an operator can rebind a seat");
    }
    return this.rebind(caller.line, ctx.request.frame);
  }

  /**
   * The session that the person chose as they joined a hub (5.11) takes `seat`, its process as it
   * was then: the same one ran a command of batolin's, so it has begun a turn; opened again, that is
   * not known (#1154). Nobody is displaced. Not for a request: the local process's own.
   */
  async seatChosen(
    line: string,
    seat: string,
    {
      host,
      sessionId,
      process,
    }: { host: string; sessionId: string; process: AskingProcess | null },
  ): Promise<{ already: boolean; name: string | null }> {
    const identities = this.requireIdentities();
    const its = () => {
      const i = identities.seat(line, seat)?.instance ?? null;
      return i !== null && i.ended === null && i.host === host && i.sessionId === sessionId
        ? i
        : null;
    };
    const done = (already: boolean) => ({
      already,
      name: this.o.sessionName?.(line, seat) ?? null,
    });
    if (its() !== null) return done(true);
    const table = await this.o.snapshots.fresh();
    const pid = this.o.hostSessions.bySessionId(host, sessionId)?.pid ?? null;
    const same =
      process !== null &&
      pid === process.pid &&
      sameStart(table?.get(pid)?.start ?? null, process.start);
    try {
      await this.rebind(line, {
        ...{ seat, session_id: sessionId, create: true, limited: true, expect_instance: null },
      });
    } catch (err) {
      // It took the seat itself meanwhile.
      if (its() !== null) return done(true);
      throw err;
    }
    const instance = its();
    if (instance === null) throw new ProtocolError("not_found", `session ${sessionId} is gone`);
    if (same) this.o.begun?.(instance.seq);
    return done(false);
  }

  private async rebind(line: string, p: Record<string, unknown>): Promise<unknown> {
    const name = p["seat"];
    if (!isName(name)) throw new ProtocolError("bad_request", "seat must be a seat name");
    const sessionId = p["session_id"];
    const pid = p["pid"];
    if ((sessionId === undefined) === (pid === undefined)) {
      throw new ProtocolError("bad_request", "give either session_id or pid");
    }
    const identities = this.requireIdentities();
    const { expect_instance: expected, limited = false } = p;
    if (expected !== undefined && expected !== null && typeof expected !== "string") {
      throw new ProtocolError("bad_request", "expect_instance must be an instance or null");
    }
    if (typeof limited !== "boolean") {
      throw new ProtocolError("bad_request", "limited must be true or false");
    }
    // What the page may do is held to what it can do in other hands (0057, as 0051).
    if (limited && (this.o.policy.hasAdmin(line, name) || this.o.starHub?.(line) === name)) {
      throw new ProtocolError(
        "not_allowed",
        `${name} manages other seats, or is the hub of line ${line}: its session is changed in a terminal: batolin seat rebind ${name} <session> --line ${line}`,
      );
    }
    /** The seat's live instance is still the one that was looked at; else nothing is done. */
    const asExpected = () => {
      if (expected === undefined) return;
      const now = identities.seat(line, name)?.instance ?? null;
      if ((now === null || now.ended !== null ? null : now.instance) === expected) return;
      throw new ProtocolError(
        "instance_changed",
        `seat ${name} has another session than the one looked at: nothing was changed, look again`,
      );
    };
    asExpected();
    if (this.o.policy.sourceListed(line, name)) {
      throw new ProtocolError("not_allowed", `${name} is the name of a source on line ${line}`);
    }
    const existing = identities.seat(line, name);
    const declared = this.o.policy.isDeclared(line, name);
    const create = p["create"] ?? false;
    if (typeof create !== "boolean") {
      throw new ProtocolError("bad_request", "create must be true or false");
    }
    if (existing === null && !declared) {
      const there = await notHere(this.o.elsewhere, line, name, "give it to another session");
      if (there !== null) throw there;
      if (!create) throw new ProtocolError("not_found", `no seat ${name} on line ${line}`);
      // As a seat registered for the moment (4.1): a name the rules allow.
      if (isReservedSeatName(name)) {
        throw new ProtocolError("bad_request", `name: ${RESERVED_SEAT_REASON}`);
      }
      this.checkName(line, name, false);
    }
    let session: RecordedSession;
    /** The session's process, when it has one now (a per_batch host's may not, 4.14). */
    let target: number | null;
    let caps = DEFAULT_SEAT_CAPABILITIES;
    let table: ProcessTable | null;
    let assigned = false;
    if (sessionId !== undefined) {
      if (typeof sessionId !== "string" || sessionId === "") {
        throw new ProtocolError("bad_request", "session_id must be a non-empty string");
      }
      // The process table first: no await between the checks below and the new instance.
      table = await this.o.snapshots.current();
      // Only a session an adapter listed can be named by its id (4.14).
      const listed = this.o.hostSessions.bySessionAnyHost?.(sessionId) ?? null;
      if (listed === null) {
        throw new ProtocolError(
          "not_found",
          `no host session ${sessionId} is listed by an adapter`,
        );
      }
      if (this.o.hostOff?.(listed.host) === true) {
        throw new ProtocolError(
          "not_allowed",
          `${listed.host} is not enabled: its conversations do not take seats (batolin account add --host ${listed.host})`,
        );
      }
      const c = listed.claimed;
      if (c !== null && (c.line !== line || c.seat !== name)) {
        throw new ProtocolError("taken", `session ${sessionId} is ${c.seat}'s instance`);
      }
      // Its adapter serves it from now on: push and confirms its defaults, take when it reports.
      const defaults = this.o.declarations
        ?.all()
        .find((d) => d.host === listed.host)?.default_capabilities;
      caps = { push: defaults?.push ?? [], take: [], confirms: defaults?.confirms ?? false };
      session = { host: listed.host, sessionId, hostPid: listed.pid, hostStart: null };
      target = listed.pid;
      assigned = true;
    } else {
      if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
        throw new ProtocolError("bad_request", "pid must be a positive integer");
      }
      table = await this.o.snapshots.fresh();
      if (table === null) throw new ProtocolError("internal", "the process table cannot be read");
      const entry = (await this.o.snapshots.commandsOf(table, [pid])).get(pid);
      const host =
        entry === undefined || entry.uid !== this.euid
          ? null
          : (this.o.hostSessions.byPid(pid)?.host ??
            this.o.declarations
              ?.all()
              .find((d) => looksLikeHostProcess(entry.exe, entry.args, d.host_process))?.host ??
            null);
      if (entry === undefined || host === null) {
        throw new ProtocolError("bad_request", `process ${pid} is not a host session process`);
      }
      if (this.o.hostOff?.(host) === true) {
        throw new ProtocolError(
          "not_allowed",
          `${host} is not enabled: its conversations do not take seats (batolin account add --host ${host})`,
        );
      }
      // A session that is already another seat's current instance stays so (4.14): taken.
      const other =
        identities.seatByRecordedPid(pid, entry.start) ??
        (() => {
          const c = this.o.hostSessions.byPid(pid)?.claimed;
          return c === null || c === undefined ? null : identities.seat(c.line, c.seat);
        })();
      if (other !== null && (other.line !== line || other.name !== name)) {
        throw new ProtocolError("taken", `process ${pid} is ${other.name}'s instance`);
      }
      const listed = this.o.hostSessions.byPid(pid);
      // A per_batch host's instance is its conversation, known by its id alone (4.14): a process
      // is taken only while its adapter lists it with that id. Otherwise the instance would have
      // neither, and nothing could tell it apart or see it end.
      if (perBatch(this.o.declarations?.all().find((d) => d.host === host)) && !listed?.sessionId) {
        throw new ProtocolError(
          "bad_request",
          `process ${pid} is not listed as a ${host} conversation now: rebind a ${host} seat by its session id`,
        );
      }
      session = {
        host,
        sessionId: listed?.sessionId ?? null,
        hostPid: pid,
        hostStart: entry.start,
      };
      // Listed by its adapter, with an id: the adapter's at once, as when a session registers
      // (4.14): push and confirms its defaults, take when the hook reports.
      if (listed !== null && listed.sessionId !== null) {
        const defaults = this.o.declarations
          ?.all()
          .find((d) => d.host === listed.host)?.default_capabilities;
        caps = { push: defaults?.push ?? [], take: [], confirms: defaults?.confirms ?? false };
        assigned = true;
      }
      target = pid;
    }
    // On a line on the hub, a new seat's name is registered there first (5.0): refused, nothing
    // was done. The seat is its own instance's then, whatever came meanwhile (read again below).
    const cloud = this.o.cloudNames;
    if (existing === null && create && cloud?.isJoined(line)) {
      let made = false;
      await this.locks().run(line, name, async () => {
        if (cloud.holds(line, "seat", name)) return;
        await cloud.register(line, "seat", name);
        made = true;
      });
      // Judged again: its adapter may have claimed the session for another seat meanwhile (a
      // session is one seat at a time, 4.2), or it may be gone.
      const why = this.notToRebind(line, name, session, assigned);
      if (why !== null) {
        if (made) {
          // The name given back, unless a seat has it by now. Not reached: it stays this
          // device's, and registering it again comes to the same.
          await this.locks()
            .run(line, name, async () => {
              if (identities.seat(line, name) === null) await cloud.unregister(line, "seat", name);
            })
            .catch(() => {});
        }
        throw why;
      }
    }
    // From here on nothing is awaited: what was checked still holds. The seat is read again,
    // after the awaits (an adapter's started may have given it an instance meanwhile).
    asExpected();
    const current = identities.seat(line, name)?.instance ?? null;
    // The session it has already: nothing to do.
    if (
      current !== null &&
      current.ended === null &&
      ((session.sessionId !== null && current.sessionId === session.sessionId) ||
        (session.sessionId === null && current.hostPid === session.hostPid))
    ) {
      // Its by its name, say: from now on also closed and opened again, whatever its name (4.2).
      if (assigned && this.o.isJoined?.(line, name) !== true) {
        const start = current.hostStart ?? session.hostStart;
        if (this.o.recordJoin?.(line, name, "operator", start) === true) {
          identities.setClaimedName(current.seq, null);
          this.became(line, name, current.seq, "rebound");
        }
      }
      return {};
    }
    this.noInstanceUnregistered(line, name);
    // An instance batolin started is no longer the seat's: the launcher stops it once idle.
    const detached =
      current !== null && current.ended === null && identities.launched(current.seq)
        ? current.instance
        : null;
    this.o.beforeNewInstance?.(line, name);
    const instance = identities.newInstance(
      line,
      name,
      declared ? "declared" : "session",
      caps,
      session,
    );
    identities.revokeSeatCredentials(line, name);
    if (detached !== null) this.o.detach?.(line, name, detached);
    // The session may have been one detached before: it is a seat's again, not to be stopped.
    if (session.sessionId !== null) this.o.release?.(session.sessionId);
    if (assigned) this.o.assign?.(line, name, instance);
    this.became(line, name, instance.seq, "rebound");
    if (current !== null && current.ended === null) {
      this.o.takenFrom?.([line, name], current, "rebound");
    }
    if (!assigned && session.host !== null && session.sessionId !== null) {
      this.o.dropJoins?.(session.host, session.sessionId);
    }
    if (assigned) {
      const start =
        session.hostStart ?? (target === null ? null : (table?.get(target)?.start ?? null));
      const kept = this.o.recordJoin?.(line, name, "operator", start) === true;
      if (!kept && session.host !== null && session.sessionId !== null) {
        this.o.dropJoins?.(session.host, session.sessionId);
      }
    }
    // Every connection identified as the seat (by credential, pid or hint) was its earlier
    // instance: caller_changed (4.14).
    this.retireSeat(line, name, instance.instance);
    // So is every connection opened from inside the session now given to the seat (an operator
    // or an unclaimed session then, or a credential of another seat): identified again. Inside
    // by the process chain its hello walked, or by the table now.
    for (const [conn, identity] of this.identities) {
      if (identity.caller.kind === "adapter") continue;
      const inside =
        target !== null &&
        (identity.chain?.includes(target) === true ||
          (table !== null &&
            identity.pid !== undefined &&
            ancestors(table, identity.pid).includes(target)));
      if (inside) this.o.retire(conn);
    }
    this.record({ type: "claimed", line, seat: name, reason: "rebind" });
    return {};
  }

  /** Why `session` cannot be given to the seat any more, or null. */
  private notToRebind(
    line: string,
    name: string,
    session: RecordedSession,
    listed: boolean,
  ): ProtocolError | null {
    const { sessionId, hostPid } = session;
    const now =
      sessionId === null ? null : (this.o.hostSessions.bySessionAnyHost?.(sessionId) ?? null);
    if (listed && sessionId !== null && now === null) {
      return new ProtocolError("not_found", `session ${sessionId} is gone`);
    }
    const identities = this.requireIdentities();
    const held =
      now?.claimed ??
      (sessionId === null ? null : identities.liveInstanceOfSession(sessionId)) ??
      (hostPid === null ? null : (this.o.hostSessions.byPid(hostPid)?.claimed ?? null));
    if (held === null || (held.line === line && held.seat === name)) return null;
    return new ProtocolError(
      "taken",
      `session ${sessionId ?? `in process ${hostPid}`} is ${held.seat}'s instance on ${held.line}`,
    );
  }

  /** Records how the instance became its seat, with its session's name now (4.2). */
  private became(line: string, seat: string, seq: number, by: "rebound" | "registered"): void {
    const name = this.o.sessionName?.(line, seat) ?? null;
    this.requireIdentities().setBecame(seq, { by, name });
  }

  private registerSource(ctx: RequestContext): unknown {
    const { caller } = ctx;
    if (caller.kind !== "operator")
      throw new ProtocolError("not_allowed", "only an operator can register a source");
    const name = ctx.request.frame["name"];
    if (!isName(name))
      throw new ProtocolError("bad_request", "name must be a name: [a-z0-9_-]+, at most 64 bytes");
    // 5.10: until the rules' `devices` is defined, name.register of kind source is not_allowed
    // on a line on the cloud, so no source registers there.
    if (this.o.cloudNames?.isJoined(caller.line)) {
      throw new ProtocolError(
        "not_allowed",
        `line ${caller.line} is on ${this.o.upstream?.(caller.line) ?? "the cloud"}, whose rules list no sources yet`,
      );
    }
    const closed = this.o.policy.closed?.(caller.line) ?? null;
    if (closed !== null) throw new ProtocolError("not_allowed", closed);
    if (!this.o.policy.sourceListed(caller.line, name)) {
      throw new ProtocolError(
        "not_allowed",
        `the rules of line ${caller.line} do not list source ${name}`,
      );
    }
    const issued = this.requireIdentities().issueCredential("source", caller.line, name);
    this.retireCredentials(issued.revoked);
    return { credential: issued.credential };
  }

  /** 4.1, 4.2 "names sessions cannot take", 4.14 declared seats and source names. */
  private checkName(line: string, name: string, bySession: boolean): void {
    const p = this.o.policy;
    const closed = p.closed?.(line) ?? null;
    if (closed !== null) throw new ProtocolError("not_allowed", closed);
    if (p.isDeclared(line, name)) {
      throw new ProtocolError(
        "not_allowed",
        `${name} is declared in the local configuration; it is not registered`,
      );
    }
    if (p.sourceListed(line, name)) {
      throw new ProtocolError("not_allowed", `${name} is the name of a source on line ${line}`);
    }
    if (!p.nameAllowed(line, name)) {
      throw new ProtocolError(
        "not_allowed",
        `the rules of line ${line} do not allow the name ${name}`,
      );
    }
    if (bySession && p.hasAdmin(line, name)) {
      throw new ProtocolError("not_allowed", `${name} has admin rights; a session cannot take it`);
    }
    const prefix = bySession ? (this.o.wildcardPrefix?.(line, name) ?? null) : null;
    if (prefix !== null) {
      throw new ProtocolError(
        "not_allowed",
        `${name} falls under the wildcard seat ${prefix} of the local configuration; a session cannot take it`,
      );
    }
  }

  /** A seat whose current instance an adapter claimed (adapters fill HostSessions). */
  private adapterManaged(seat: SeatRecord): boolean {
    const i = seat.instance;
    if (i === null || i.ended !== null || i.hostPid === null) return false;
    const listed = this.o.hostSessions.byPid(i.hostPid);
    return listed?.claimed?.seat === seat.name && listed.claimed.line === seat.line;
  }

  /** Connections identified by a revoked credential get caller_changed. */
  private retireCredentials(revoked: string[]): void {
    if (revoked.length === 0) return;
    const ids = new Set(revoked);
    for (const [conn, identity] of this.identities) {
      if (identity.credentialId !== undefined && ids.has(identity.credentialId))
        this.o.retire(conn);
    }
  }

  /**
   * A seat of a wildcard seat's name let go here (4.8: idle, its wildcard seat gone, or its name
   * no longer allowed): its record, credentials and what was queued go as seat.unregister's do,
   * and every connection identified as it is retired. A wildcard's has no instance and nothing
   * queued by then; one whose name the hub refused (5.0) may have both. `neverHeld`: also one with
   * no record, declared and never started (0051), which may have a queue all the same.
   */
  retireName(line: string, name: string, neverHeld = false): void {
    const identities = this.o.identities;
    if (identities === null) return;
    if (!neverHeld && identities.seat(line, name) === null) return;
    const revoked = identities.revokeSeatCredentials(line, name);
    this.o.seatGoing?.(line, name);
    const transaction = this.o.transaction ?? (<T>(fn: () => T) => fn());
    transaction(() => {
      identities.removeSeat(line, name);
      this.o.seatUnregistered?.(line, name);
    });
    this.retireCredentials(revoked);
    this.retireSeat(line, name, "");
  }

  /** A line was removed (4.13): every connection that was a seat or a source of it is retired. */
  lineRemoved(line: string): void {
    for (const [conn, identity] of this.identities) {
      const c = identity.caller;
      if ((c.kind === "seat" || c.kind === "source") && c.line === line) this.o.retire(conn);
    }
  }

  /** A seat got a new instance elsewhere (an adapter's claim or start): its earlier go. */
  instanceReplaced(line: string, seat: string, current: string): void {
    this.retireSeat(line, seat, current);
  }

  /** Connections identified as this seat but not as `current` (its new instance). */
  private retireSeat(line: string, name: string, current: string): void {
    for (const [conn, identity] of this.identities) {
      const c = identity.caller;
      if (c.kind === "seat" && c.line === line && c.name === name && c.instance !== current) {
        this.o.retire(conn);
      }
    }
  }

  /**
   * How the line of a connection that may choose one was chosen (4.14 hello `line_from`), and
   * whether it is of a session that is not known which; null for a caller that has its own.
   */
  lineChoice(conn: Conn): { from: LineFrom; unknownSession: boolean } | null {
    const identity = this.identities.get(conn);
    const kind = identity?.caller.kind;
    if (identity === undefined || (kind !== "operator" && kind !== "unclaimed")) return null;
    const from: LineFrom =
      conn.hello?.line !== undefined
        ? "given"
        : kind === "operator"
          ? "current"
          : identity.lineOfProcess === true
            ? "process"
            : "default";
    // By its process alone; one that its marker names is known.
    const unknown =
      identity.session?.sessionId == null &&
      (identity.within !== undefined || identity.unknownOrigin === "no_session");
    return { from, unknownSession: kind === "unclaimed" && unknown };
  }

  /**
   * What is known of the session a program calls for (4.14 `client.agent`), when it is no seat:
   * `known`, `none` above it that batolin knows, or `unsure`: which it is cannot be told this time.
   */
  agentSession(conn: Conn): "known" | "none" | "unsure" | null {
    const identity = this.identities.get(conn);
    if (identity?.caller.kind !== "unclaimed") return null;
    const { session, unknownOrigin } = identity;
    if (unknownOrigin === "no_session" || unknownOrigin === "no_pid") return "none";
    return unknownOrigin === undefined && session?.sessionId != null ? "known" : "unsure";
  }

  /**
   * The host session ID a connection was identified as (4.2: the process tree first, the
   * session hint only without one), or null. setup events name an unclaimed caller by it.
   */
  sessionIdOf(conn: Conn): string | null {
    return this.identities.get(conn)?.session?.sessionId ?? null;
  }

  /** The host session a connection was identified as, whole (its id, its process); or null. */
  hostSessionOf(conn: Conn): RecordedSession | null {
    return this.identities.get(conn)?.session ?? null;
  }

  /** Connections of an unclaimed session that just registered get caller_changed. */
  private retireSession(session: RecordedSession): void {
    for (const [conn, identity] of this.identities) {
      if (
        identity.caller.kind === "unclaimed" &&
        identity.session !== undefined &&
        sameSession(identity.session, session)
      ) {
        this.o.retire(conn);
      }
    }
  }
}

function claimedRef(c: { line: string; seat: string; instance: string }): {
  line: string;
  name: string;
  instance: string;
} {
  return { line: c.line, name: c.seat, instance: c.instance };
}

function seatRef(seat: SeatRecord): { line: string; name: string; instance: string } {
  return { line: seat.line, name: seat.name, instance: seat.instance?.instance ?? "" };
}

/** In some session of `host`, by the features of its process `pid`; which one is not known. */
function someSession(
  host: string,
  pid: number,
  start: ProcessStart | null,
): Omit<Location, "pid" | "hint"> {
  const within = { host, pid, start };
  return { session: EMPTY_SESSION, seat: null, someSessionOf: host, within };
}

/**
 * Two records of a host session are the same session (4.2), in this order:
 * - both start times known: the same process (pid and start), so a reused pid is told apart;
 * - else both session ids known: the same session id (and host kind);
 * - else not shown to be the same session. A pid alone never is: it may be reused (4.14).
 * An instance its adapter serves records the pid its adapter listed but often no start time
 * (claimed, started, handed over by session id): it is identified by its session id then, as
 * the adapter lists it. What is compared comes from the caller and the adapter: a guardrail.
 */
export function sameSession(a: RecordedSession, b: RecordedSession | null): boolean {
  if (b === null) return false;
  if (a.hostPid !== null && b.hostPid !== null && a.hostStart !== null && b.hostStart !== null)
    return a.hostPid === b.hostPid && sameStart(a.hostStart, b.hostStart);
  if (a.sessionId !== null && b.sessionId !== null)
    return a.host === b.host && a.sessionId === b.sessionId;
  // Nothing known about either: not shown to be the same session.
  return false;
}

/** An instance with no host session recorded: a harness, or a seat an operator registered. */
function noHostSession(i: InstanceRecord): boolean {
  return i.host === null && i.sessionId === null && i.hostPid === null;
}

/** An ended instance of a seat with no host session: the next hello starts it over. */
function startsOver(i: InstanceRecord): boolean {
  return i.ended !== null && noHostSession(i);
}
