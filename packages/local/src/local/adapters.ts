// The local process's side of the adapters (specification 4.8, 4.11, 4.14 "适配器"): the
// adapter.attach stream (instances, scan, launch, stop events) and the adapter's requests
// (adapter.sessions, adapter.claim, adapter.started, adapter.failed, adapter.exited).
//
// It is the launcher's AdapterPort (an adapter is online while its attach stream is open) and the
// callers' HostSessions (the sessions the adapters last listed). An instance whose session is
// missing from two full lists in a row has exited (4.14: a session can be missing from a list
// read just before it was reported started); so has one its adapter reports exited. Either way,
// what was handed to it and has not finished becomes unconfirmed before anything else happens to
// the seat (4.14 "未确认"), and the launcher is told.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  isName,
  isReservedSeatName,
  RESERVED_SEAT_REASON,
} from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import type { Upstream } from "../cloud/deployment.ts";
import type { AdapterListener, AdapterPort, InstanceRef, LaunchEvent } from "../launcher/driver.ts";
import { type Config, wildcardMatches } from "../protocol/config.ts";
import { type Capabilities, parseCapabilityParts, perBatch } from "../protocol/hello.ts";
import type { AdapterDeclarations } from "./adapter-declarations.ts";
import { explicitDefault, listsSome, openByStatus, startedOnly } from "./builtin-adapters.ts";
import { ClearedSessions } from "./cleared-sessions.ts";
import { type Away, ClosedHolders } from "./closed-holders.ts";
import type { RequestContext, Stream, StreamHandler } from "./connections.ts";
import type { Batch, DeliveryPort } from "./delivery.ts";
import type { ClaimedHow } from "./format.ts";
import type { HostSession, HostSessions } from "./host-sessions.ts";
import type { NamesPort } from "./hubs.ts";
import {
  JoinedSessions,
  type JoinPort,
  type JoinRefusal,
  type JoinRefused,
  SETTLE_MS,
} from "./joined-sessions.ts";
import { seatNamed, stillLeft } from "./joins.ts";
import { LookFor } from "./look-for.ts";
import { editDistance, othersThan } from "./near-names.ts";
import type { NamePolicy } from "./policy.ts";
import {
  type ProcessStart,
  type RecordedStart,
  readStart,
  sameStart,
  startText,
} from "./process-start.ts";
import { ancestors, isNamedOrAt, type ProcessSnapshots } from "./proctree.ts";
import { SessionTitles } from "./session-titles.ts";
import { IDLE_SETTLE_MS, type States } from "./states.ts";
import type { Identities, InstanceRecord, RecordedSession } from "./store/identities.ts";
import type { DepartureRecord, JoinRecord } from "./store/joins.ts";
import { isSystem } from "./store/messaging.ts";
import type { Store } from "./store/store.ts";
import { accountOnly, canonical, notTakenIn, takenIn } from "./taken-in.ts";
import { type WasSeat, wasSeat } from "./was-seat.ts";

/** An instance's account environment (4.14 "账号环境"). */
export type HostEnv = Record<string, string>;

/** One entry of adapter.sessions (4.14). */
export interface ListedSession {
  session_id: string;
  /** Null only from a per_batch host: a conversation with no process of its own now (4.14). */
  pid: number | null;
  name: string | null;
  status: string | null;
  state: string | null;
  host_env: HostEnv;
  host_id: string | null;
  /** The directory it works in, when the host says; for the operator only (4.14). */
  cwd: string | null;
  /** Its adapter cannot tell that it is closed, though it has no status (4.14 `may_be_open`). */
  may_be_open: boolean;
  /** Why it would receive and not answer (4.14 `reply_blocked`), or null; any value counts. */
  reply_blocked: string | null;
}

/** Why a session named like a seat is none (4.14 `unclaimed_names`). */
const UNCLAIMED_REASONS = ["not_allowed", "offline", "name_taken"] as const;
/** Besides those, a session's `reply_blocked` as its adapter gives it (`no_tool`). */
export type UnclaimedReason = string;

export interface UnclaimedName {
  host: string;
  session_id: string;
  name: string;
  reason: UnclaimedReason;
}

/** The most of them local.status gives (4.14). */
const UNCLAIMED_MAX = 50;

/** The most sessions session.list gives (4.14, initial value). */
export const SESSION_LIST_MAX = 200;

/** An open session on this device, as session.list gives it (4.14, decision 0057). */
export interface OpenSession {
  host: string;
  session_id: string;
  session_name: string | null;
  account_label: string | null;
  cwd: string | null;
  busy: boolean | null;
  seat: { line: string; seat: string } | null;
  /** Why no seat can be given to it (seat.rebind), or null when one can. */
  why_not: "is_seat" | "started_by_batolin" | "host_off" | null;
  /** The seat it is still named for, and is not any more. */
  was_seat?: WasSeat;
}

/** Whose seat a session that joined took, closed for long (4.14 `taken_from`). */
export interface TakenFrom {
  session_name: string | null;
  closed_since: string;
  /** It was open and could not answer, since then (4.11 "dsh"); absent: it was closed. */
  reply_blocked?: true;
  /** The messages that wait in the seat's queue. */
  queued: number;
}

/** An unclaimed session with a seat's name, while the seat has a live instance (4.2). */
export interface SameName {
  session_id: string;
  pid: number | null;
  name: string | null;
}

/** A same-name session, with the host kind whose adapter listed it. */
type NotedSameName = SameName & {
  host: string;
  /** When it first asked for the seat (ms); how many lists came since it last did. */
  since: number;
  lists: number;
};

/** An online adapter, as local.status gives it (4.14). */
export interface OnlineAdapter {
  host: string;
  version: string | null;
  online_since: string;
  scan: HostEnv[];
  /** The scan environments its last adapter.sessions could not list (4.14). */
  unlisted: HostEnv[];
}

export interface AdaptersOptions {
  /**
   * 4.14 adapter.quota: an account's quota from an adapter (the account of `hostEnv`, or the host
   * itself for one login); whether it is an account taken in. Absent: refused.
   */
  quota?: (host: string, hostEnv: Record<string, string>, quota: unknown) => boolean;
  /** What this device is joined to, as a person is told (deployment.ts); absent: the cloud. */
  upstream?: () => Upstream;
  store: Store;
  declarations: AdapterDeclarations;
  states: States | null;
  /** The local configuration in effect (declared seats, adapters' default environments). */
  config: () => Config | null;
  policy: NamePolicy;
  /** Whether the local configuration is invalid: claims are refused then (4.15). */
  configInvalid?: () => boolean;
  /** Whether `host` has one login and is not enabled (4.13): its sessions are not claimed. */
  hostOff?: (host: string) => boolean;
  /**
   * Whether `host`'s adapter is to take only the instances batolin started (4.15 `adapters`
   * `claim: launched`): nothing is claimed by its name, and a person's sessions are not seen.
   */
  launchedOnly?: (host: string) => boolean;
  /** Whether a session of `host` is a seat by its name (4.2; 4.15 `claim`); absent: it is. */
  byName?: (host: string) => boolean;
  /**
   * Whether `host`'s hook cannot bring the hint into a session as it starts (4.14
   * `session_start_hint: false`): an instance batolin starts is sent a claimed notice (4.6).
   */
  hintless?: (host: string) => boolean;

  /** The local process's environment, for declared seats' env_pass (4.11). */
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => number;
  log?: (line: string) => void;
}

/** Missing from this many full lists in a row: exited. */
const MISSING_LISTS = 2;

/** The adapter's side as the launcher needs it, plus a way to plan again. */
type Launcher = AdapterListener & {
  poke(): void;
  /** The instances of this kind detached from their seats that still run (Launcher.detached). */
  detached(kind: string): InstanceRef[];
  /** A session is a seat's instance again: a launch detached from it is let go. */
  release(sessionId: string): void;
  /** A per_batch instance of ours: its latest launch, rebuilt, no credential in it (4.14). */
  perBatchLaunch?(line: string, seat: string, instance: string): LaunchEvent | null;
};

interface Attached {
  stream: Stream;
  since: number;
  /** The scan set last sent, as JSON. */
  scan: string;
  /** The instances (by seq) it is still to be given a credential for (servedBy). */
  owed: Set<number>;
}

/** How long a session that has to ask is not told again that it is not a seat (4.2). */
const TOLD_AGAIN_MS = 24 * 60 * 60 * 1000;

export class Adapters implements AdapterPort, HostSessions, DeliveryPort {
  private readonly o: AdaptersOptions;
  private readonly now: () => number;
  private launcher: Launcher | null = null;
  /** A list of sessions arrived (set by the local process: recorded sessions are looked at). */
  onListed: (host: string) => void = () => {};
  /** The sessions an adapter that lists only some is asked for (4.14 `look_for`). */
  readonly looking = new LookFor((host, event) => {
    this.attached.get(host)?.stream.emit("look_for", { ...event });
  });
  /** The titles its lists leave out, asked of an adapter that gives them (4.14). */
  private readonly titles = new SessionTitles((host, event) => {
    const stream = this.attached.get(host)?.stream;
    stream?.emit("session_titles", { ...event });
    return stream !== undefined;
  });
  /** Whether a line is on this device (4.15; set by the local process): none is made anew. */
  lineExists: (line: string) => boolean = () => true;
  /**
   * What names may be taken: the local process's own from when it is made, with what it closes (a
   * line being removed, one that was: 4.13, 4.2), so that a claim is judged as a registration is.
   */
  policy: NamePolicy;

  /** The lines a session may be on without making one (4.13): a name of another makes it. */
  knownLines: (() => string[]) | null = null;

  /** The lines listed on this device (4.15), for a name that was perhaps meant to be on one. */
  listedLines: (() => string[]) | null = null;

  /** Why a session could not be taken by its name, as last tried (4.14 `unclaimed_names`). */
  private readonly notTaken = new Map<string, { name: string; reason: UnclaimedReason }>();

  /**
   * The open sessions whose name looks like a seat's (one part, a colon, another, no blanks) and
   * that are none, with why (4.14 `unclaimed_names`). Those that wait for the seat, or left it, are
   * told of elsewhere (`same_name`, `joins_refused`). One whose name is none (`bad_name`) only when
   * its line is one here, or nearly: an ordinary title, TODO:fix or an address, is not listed.
   */
  unclaimedNames(): UnclaimedName[] {
    const lines = this.listedLines?.() ?? [];
    const meant = (name: string) => {
      const line = name.slice(0, name.indexOf(":")).toLowerCase();
      return lines.some((l) => editDistance(line, l) <= 1);
    };
    const out: UnclaimedName[] = [];
    for (const [host, list] of this.listed) {
      const byName = this.namesSeats(host);
      const byStatus = openByStatus(host, this.o.declarations.get(host));
      for (const s of list) {
        const { name, session_id } = s;
        if (name === null || !/^[^\s:]+:[^\s:]+$/.test(name)) continue;
        if (byStatus ? s.status === null : s.pid === null && !this.perBatch(host)) continue;
        if (this.o.store.identities.liveInstanceOfSession(session_id) !== null) continue;
        const tried = this.notTaken.get(`${host}\u0000${session_id}`);
        if (!byName && !this.startedAs(host, session_id, seatNamed(name))) {
          // Nothing is wrong: its person may only be used to names that made seats.
          if (seatNamed(name) !== null && meant(name)) {
            out.push({ host, session_id, name, reason: "not_by_name" });
          }
          continue;
        }
        const reason =
          seatNamed(name) === null
            ? meant(name)
              ? "bad_name"
              : null
            : (s.reply_blocked ?? (tried?.name === name ? tried.reason : null));
        if (reason !== null) out.push({ host, session_id, name, reason });
      }
    }
    return out.slice(0, UNCLAIMED_MAX);
  }

  /** What came of a session's claim by its name: kept while it is listed under that name. */
  private triedToTake(
    host: string,
    sessionId: unknown,
    line: unknown,
    seat: unknown,
    err: unknown,
  ) {
    const k = `${host}\u0000${String(sessionId)}`;
    const code = err instanceof ProtocolError ? err.code : null;
    const known = UNCLAIMED_REASONS.find((r) => r === code);
    const gone = typeof line === "string" && this.policy.removed?.(line) === true;
    const reason = known !== undefined && gone ? "line_removed" : known;
    if (reason === undefined) this.notTaken.delete(k);
    else this.notTaken.set(k, { name: `${String(line)}:${String(seat)}`, reason });
  }
  /** caller_changed for the connections of a seat's earlier instances (set by the callers). */
  instanceReplaced: (line: string, seat: string, current: string) => void = () => {};
  /** host kind → its attach stream. */
  private readonly attached = new Map<string, Attached>();
  /** host kind → the version its adapter gave in hello. */
  private readonly versions = new Map<string, string | null>();
  /** host kind → the sessions its adapter last listed, and the list before. */
  private readonly listed = new Map<string, ListedSession[]>();
  /** The control plane's names (process.ts useCloudNames); null until the cloud link is made. */
  private cloudNames: AdapterCloudNames | null = null;
  /** Registrations refused, by line and seat: answered again without asking until `until`. */
  private readonly refused = new Map<string, { until: number; error: ProtocolError }>();
  /** Registrations waited for in the background, by who waits, line and seat. */
  private readonly renaming = new Set<string>();
  /** Names whose registration in the background failed the last time, and why. */
  private readonly unregistered = new Map<string, "name_taken" | "not_allowed" | "offline">();
  private readonly previous = new Map<string, ListedSession[]>();
  /** host kind → the scan environments (canonical) its last list and the one before left out. */
  private readonly unlistedNow = new Map<string, Set<string>>();
  private readonly unlistedBefore = new Map<string, Set<string>>();
  /** host kind → the scan set sent when its previous list came (JSON). */
  private readonly scanAtLastList = new Map<string, string>();
  /** When the last list of each host was begun (ms). */
  private readonly listBegun = new Map<string, number>();
  /** instance seq → how many full lists in a row it was missing from. */
  private readonly missing = new Map<number, number>();
  /**
   * host kind → the processes its adapter reported as running its sessions (4.14
   * `session_processes`), each with its start time. Kept when the adapter goes: a gap in its
   * connection must not make a session an operator.
   */
  private readonly running = new Map<string, Map<number, RunningProcess>>();
  /** By host: batolin's plugins in its processes, as the adapter last reported. */
  private readonly plugins = new Map<string, HostPlugin[]>();
  /** The reports of them, taken one after another. */
  private taking: Promise<void> = Promise.resolve();
  /** The hosts told of in the log for having too many of them; until one is taken again. */
  private readonly runningFull = new Set<string>();
  private snapshots: ProcessSnapshots | null = null;
  /** launch id → the account environment of what it starts (taken from its `start.env`). */
  private readonly launchEnv = new Map<
    string,
    { host: string; env: HostEnv; resume: string | null }
  >();
  /** host\0session → one a resume found still running: its account, and how the lists have it. */
  private readonly awaited = new Map<string, { env: string; seen: boolean; missed: number }>();
  /** host\0session → when its adapter's lists first showed it idle (none: not idle). */
  private readonly idleSince = new Map<string, number>();
  /** line\0seat → same-name sessions an adapter tried to claim. */
  private readonly sameNames = new Map<string, NotedSameName[]>();

  constructor(options: AdaptersOptions) {
    this.policy = options.policy;
    this.o = options;
    this.now = options.now ?? Date.now;
    this.clearings = new ClearedSessions(this.now);
    this.closed = new ClosedHolders(this.now);
    this.joined = new JoinedSessions(options.store.joins, this.joinPort(), this.now, (line) =>
      options.log?.(line),
    );
  }

  /** The sessions that joined a seat (4.2 "加入记录"): back in it when opened again. */
  readonly joined: JoinedSessions;

  /** SETTLE_MS; tests wait less. */
  settleMs = SETTLE_MS;
  /** The seats of sessions a person closed, which keep them (4.2). */
  private readonly closed: ClosedHolders;

  /**
   * The seat's holder, when it is a session a person closed long enough ago for one that joins the
   * seat to take it (4.2), or one that could not answer for as long (4.11 "dsh"), with since when.
   * Never one batolin started.
   */
  closedHolder(
    line: string,
    seat: string,
  ): { instance: InstanceRecord; since: number; why: Away } | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null) return null;
    const away = this.closed.longAway(instance.seq);
    return away === null ? null : { instance, ...away };
  }

  /**
   * Its seat taken from a session closed for long (closedHolder): it exits, its messages stay for
   * the one that takes it, and it is told when it is opened again (its record is void by then).
   */
  takeOver(line: string, seat: string): TakenFrom | null {
    const holder = this.closedHolder(line, seat);
    if (holder === null) return null;
    const { instance, since, why } = holder;
    const from: TakenFrom = {
      session_name:
        this.sessionName(line, seat) ?? this.nameJoined(instance) ?? instance.claimedName,
      closed_since: new Date(since).toISOString(),
      ...(why === "blocked" ? { reply_blocked: true as const } : {}),
      queued: this.o.store.messaging.queueOf(line, seat, ["queued"]).length,
    };
    // One that had it by its name has a record too now, to be told by.
    if (instance.host !== null && instance.sessionId !== null) {
      if (this.joinOf(instance.host, instance.sessionId) === null) {
        this.recordJoin(line, seat, "session", null);
      }
      // Void at once: it may be opened again before a list has it closed beside the new holder.
      const record = this.joinOf(instance.host, instance.sessionId);
      if (record !== null) this.o.store.joins.put({ ...record, since: null, supersededBy: "" });
    }
    this.leave(line, seat, instance);
    const minutes = Math.floor((this.now() - since) / 60_000);
    this.o.store.appendEvent({
      ...{ ts: new Date(this.now()).toISOString(), type: "claimed", line, seat },
      reason: "taken_over",
      message: `from ${from.session_name ?? instance.sessionId ?? "a session"}, ${why === "blocked" ? "unable to answer" : "closed"} for ${minutes} min`,
    });
    return from;
  }

  /** Why the session that is the seat's live instance cannot answer (4.14 `reply_blocked`). */
  replyBlocked(line: string, seat: string): string | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.host === null) return null;
    const { host, seq } = instance;
    if (this.o.store.identities.launched(seq)) return null;
    const s = this.listed.get(host)?.find((x) => listedAs(instance, x, this.perBatch(host)));
    return s?.reply_blocked ?? null;
  }

  /** The name a session had when it was last listed with one, by its record. */
  private nameJoined({ host, sessionId }: InstanceRecord): string | null {
    return host === null || sessionId === null
      ? null
      : (this.joinOf(host, sessionId)?.name ?? null);
  }

  /** The session as its adapter lists it now, open (4.2), for adapter.join and adapter.leave. */
  openSession(host: string, sessionId: string, env: HostEnv): RecordedSession | null {
    const account = this.o.declarations.get(host)?.account_env ?? [];
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    if (s === undefined || this.accountOf(host, s) !== canonical(accountOnly(env, account)))
      return null;
    if (openByStatus(host, this.o.declarations.get(host)) && s.status === null) return null;
    return { host, sessionId, hostPid: s.pid, hostStart: null };
  }

  /** Conversations cleared: seats kept a moment, and moved (4.2 "清空对话"). */
  private readonly clearings: ClearedSessions;

  /**
   * The session listed in this instance's process under another id, if there is one: its
   * conversation was cleared, say. Not in a host whose process runs many, nor of one batolin
   * started, which its launcher sees to.
   */
  private otherInProcess(host: string, instance: InstanceRecord): ListedSession | null {
    const { hostPid, sessionId, seq } = instance;
    if (hostPid === null || sessionId === null || this.perBatch(host)) return null;
    const { identities } = this.o.store;
    if (identities.launched(seq) || identities.startedSession(host, sessionId)) return null;
    const s = this.listed.get(host)?.find((x) => x.pid === hostPid);
    return s === undefined || s.session_id === sessionId ? null : s;
  }

  /** Its id is no more listed, its process is under another: kept for the hook to say so (4.2). */
  private holdSeat(line: string, seat: string, instance: InstanceRecord): void {
    this.clearings.hold(instance.seq, () => {
      const now = this.o.store.identities.seat(line, seat)?.instance;
      if (this.stopped || now?.seq !== instance.seq || now.ended !== null) return;
      this.exit(line, seat, now);
      if (now.host !== null && now.sessionId !== null) this.joined.exited(now.host, now.sessionId);
    });
  }

  /** The seat's session goes on under `sessionId`, in the same process: a new instance of it. */
  private goesOnAs(line: string, seat: string, old: InstanceRecord, sessionId: string): string {
    const { identities, begun } = this.o.store;
    const had = begun.has(line, seat);
    const { host, hostEnv, hostPid } = old as { host: string; hostEnv: HostEnv; hostPid: number };
    const caps = old.reported ?? old.capabilities;
    const next = this.newClaimed(host, line, seat, {
      ...{ sessionId, pid: hostPid, hostEnv },
      caps: { push: caps.push, confirms: caps.confirms },
    });
    if (had) begun.note(next.seq);
    // It came to its seat as before: it follows its name, or stays, as before (4.2).
    identities.setClaimedName(next.seq, old.claimedName);
    identities.setBecame(next.seq, old.became);
    this.clearings.moved(old.seq, next.seq);
    const k = `${line}\u0000${seat}`;
    const others = this.sameNames.get(k)?.filter((x) => x.session_id !== sessionId) ?? [];
    if (others.length === 0) this.sameNames.delete(k);
    else this.sameNames.set(k, others);
    this.o.log?.(`${line}:${seat}: ${old.sessionId} goes on as ${sessionId}`);
    this.attached
      .get(host)
      ?.stream.emit("assigned", this.ref(line, seat, identities.instance(next.seq) ?? next));
    return next.instance;
  }

  /** What a session joined, or left, goes on under another id of its own. */
  private recordsGoOnAs(
    host: string,
    sessionId: string,
    mine: (r: JoinRecord | DepartureRecord) => boolean,
  ) {
    const { joins } = this.o.store;
    for (const d of joins.departuresOf(host).filter(mine)) {
      joins.forgetDeparture(d);
      joins.leave({ ...d, sessionId }, true);
    }
    for (const r of joins.ofHost(host).filter(mine)) {
      joins.drop(r);
      joins.put({ ...r, sessionId });
    }
  }

  /**
   * session.cleared (4.14): the conversation in the caller's process goes on as `sessionId`, as its
   * hook says. `above`: the processes above the hook, the nearest first; the first that is a
   * session's is meant. Its seat, and what it joined or left, go on under the new id.
   */
  cleared(
    host: string,
    sessionId: string,
    above: readonly { pid: number; start: ProcessStart }[],
  ): { line: string; seat: string; instance: string }[] {
    if (this.perBatch(host)) return [];
    const { identities, joins } = this.o.store;
    const list = this.listed.get(host) ?? [];
    const records = [...joins.ofHost(host), ...joins.departuresOf(host)];
    const live = identities.liveInstancesOf(host);
    const known = new Set([...list, ...records].map((x) => x.pid));
    for (const { instance } of live) known.add(instance.hostPid);
    const process = above.find((p) => known.has(p.pid));
    if (process === undefined) return [];
    // An id that has a record is another session's, not what this one became.
    if (records.some((r) => r.sessionId === sessionId)) return [];
    const same = (pid: number | null, start: RecordedStart | null) =>
      pid === process.pid && (start === null || sameStart(start, process.start));
    const old = this.clearings.clearedOne(host, process.pid, sessionId);
    if (old === null || this.clearings.beside(host, sessionId, old)) return [];
    this.clearings.runsAs(host, process.pid, sessionId);
    // Until the next list, the last one says so too.
    this.listed.set(
      host,
      list.map((s) => (s.pid === process.pid ? { ...s, session_id: sessionId } : s)),
    );
    this.joined.goesOnAs(host, process.pid, sessionId);
    this.recordsGoOnAs(
      host,
      sessionId,
      (r) => r.sessionId === old && same(r.pid, readStart(r.pidStart)),
    );
    const moved = [];
    if (identities.liveInstanceOfSession(sessionId) === null) {
      const its = [...live, ...identities.endedSeatsOf(host)].find(
        ({ instance: i }) =>
          same(i.hostPid, i.hostStart) &&
          (i.ended === null || this.clearings.endedLately(i.seq)) &&
          i.hostEnv !== null &&
          i.sessionId === old &&
          !identities.launched(i.seq) &&
          !identities.startedSession(host, old),
      );
      if (its !== undefined) {
        const { line, seat, instance } = its;
        moved.push({ line, seat, instance: this.goesOnAs(line, seat, instance, sessionId) });
      }
    }
    this.joined.again(host);
    return moved;
  }

  private joinPort(): JoinPort {
    const { identities } = this.o.store;
    return {
      seatOf: (s) =>
        identities
          .liveInstancesOf(s.host)
          .find(({ instance }) => instance.sessionId === s.sessionId) ?? null,
      holder: (line, seat) => {
        const instance = identities.seat(line, seat)?.instance ?? null;
        if (instance === null || instance.ended !== null) return null;
        return instance.sessionId ?? "other";
      },
      elsewhere: (line, seat) => {
        const cloud = this.cloudNames;
        if (cloud === null || !cloud.isJoined(line) || cloud.holds(line, "seat", seat))
          return false;
        return cloud.named(line, "seat", seat);
      },
      refusal: (line, seat, { host, account, by }) => {
        if (!this.lineExists(line)) return "line_missing";
        if (this.policy.hasAdmin(line, seat)) return "admin";
        // As a claim (4.13, 4.14): of a host that is on, in an account taken in.
        if (this.o.hostOff?.(host) === true) return "not_allowed";
        if (
          explicitDefault(host, this.o.declarations.get(host)) &&
          !this.configuredEnvs(host).some((e) => canonical(e) === account)
        ) {
          return "not_allowed";
        }
        try {
          this.mayTake(line, seat);
          if (by === "session") this.mayRegister(line, seat);
          return null;
        } catch {
          return "not_allowed";
        }
      },
      // A launch of batolin's left without a result is the seat's to bind.
      // One that joins takes the seat of a session closed for long; one of its name does not (4.2).
      busy: (line, seat, since) =>
        (this.closedHolder(line, seat) === null
          ? this.busy(line, seat)
          : identities.latestLaunch(line, seat)?.state === "pending") ||
        identities.orphanedLaunch(line, seat) !== null ||
        (this.closedHolder(line, seat) === null && this.namedBefore(line, seat, since)),
      registered: (line, seat, then) => {
        const cloud = this.cloudNames;
        if (cloud === null || !cloud.isJoined(line) || cloud.holds(line, "seat", seat)) return true;
        this.registerInBackground("a session that joined", line, seat, then);
        return false;
      },
      unregistered: (line, seat) => this.unregistered.get(`${line}\u0000${seat}`) ?? null,
      become: (r) => this.comesBack(r),
    };
  }

  /**
   * Whether a session of the seat's name has waited since before `since`, and takes it first: its
   * adapter claims it at each scan. One it has stopped claiming holds nobody back.
   */
  private namedBefore(line: string, seat: string, since: number): boolean {
    const named = this.sameNames.get(`${line}\u0000${seat}`) ?? [];
    return named.some((s) => s.since < since && s.lists <= NAMED_WAITS_LISTS);
  }

  /** A session that joined the seat and is open again: the seat's new instance (4.2). */
  private comesBack(r: JoinRecord): void {
    const { identities } = this.o.store;
    const s = this.listed
      .get(r.host)
      ?.find((x) => x.session_id === r.sessionId && this.accountOf(r.host, x) === r.account);
    if (s === undefined) return;
    this.takeOver(r.line, r.seat);
    const defaults = this.o.declarations.get(r.host)?.default_capabilities;
    const caps = { push: defaults?.push ?? [], confirms: defaults?.confirms ?? false };
    const next = this.newClaimed(r.host, r.line, r.seat, {
      ...{ sessionId: r.sessionId, pid: s.pid, hostEnv: s.host_env, caps, again: true },
    });
    // As one that joined: no name moves it (4.2, 0057).
    identities.setClaimedName(next.seq, null);
    identities.setBecame(next.seq, { by: BECAME[r.by], name: s.name });
    if (s.host_id !== null) identities.setHost(next.seq, { hostId: s.host_id });
    this.o.log?.(`${r.line}:${r.seat}: ${r.sessionId}, which joined it, is open again`);
    this.attached
      .get(r.host)
      ?.stream.emit("assigned", this.ref(r.line, r.seat, identities.instance(next.seq) ?? next));
  }

  /** A listed session's account environment, as the records keep it. */
  private accountOf(host: string, s: Pick<ListedSession, "host_env">): string {
    return canonical(accountOnly(s.host_env, this.o.declarations.get(host)?.account_env ?? []));
  }

  /** The account variables an open session of `host` runs with; null: it is not listed. */
  accountEnvOf(host: string, sessionId: string): HostEnv | null {
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    if (s === undefined) return null;
    return accountOnly(s.host_env, this.o.declarations.get(host)?.account_env ?? []);
  }

  /** The record of the session that is this instance, if it joined a seat. */
  private joinOf(host: string, sessionId: string): JoinRecord | null {
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    if (s === undefined) return null;
    const r = this.o.store.joins.get({ host, account: this.accountOf(host, s), sessionId });
    return r?.supersededBy === null ? r : null;
  }

  /** Whether a session of `host` is a seat by its name on this computer (4.2). */
  namesSeats(host: string): boolean {
    return this.o.byName?.(host) !== false;
  }

  /** Whether batolin started this session for that very seat, which its name has it be again. */
  private startedAs(
    host: string,
    sessionId: string,
    to: { line: string; seat: string } | null,
  ): boolean {
    const as = this.o.store.identities.startedAs(host, sessionId);
    return as !== null && as.line === to?.line && as.seat === to.seat;
  }

  /**
   * The seat this session joined and is to be again, or waits for (4.2 "加入记录"), or the one
   * batolin started it for, unless it is that no more; null: none.
   */
  seatBefore(session: RecordedSession): { line: string; seat: string } | null {
    const { host, sessionId } = session;
    if (host === null || sessionId === null) return null;
    const r = this.joinOf(host, sessionId);
    if (r !== null) return { line: r.line, seat: r.seat };
    const as = this.o.store.identities.startedAs(host, sessionId);
    if (as === null || this.hasDeparted(session, as.line, as.seat)) return null;
    const latest = this.o.store.identities.seat(as.line, as.seat)?.instance ?? null;
    if (latest === null || latest.host !== host || latest.sessionId !== sessionId) return null;
    return as;
  }

  /**
   * Whether `session` left `line:seat`, was displaced from it (rebound / unregistered), or was
   * abandoned by `--new-session` / `startAfresh` (`launcher_seats.resume_failed`).
   */
  hasDeparted(session: RecordedSession, line: string, seat: string): boolean {
    const { host, sessionId } = session;
    if (host === null || sessionId === null) return false;
    if (this.hasLeft(session)) return true;
    if (this.o.store.launcher.seat(line, seat).resumeFailed === sessionId) return true;
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    const account = s === undefined ? null : this.accountOf(host, s);
    return this.o.store.joins
      .departuresOf(host)
      .some(
        (d) =>
          d.sessionId === sessionId &&
          (account === null || d.account === account) &&
          d.line === line &&
          d.seat === seat,
      );
  }

  /**
   * Whether `session`'s account is taken in for a host with `default_account: explicit` (4.14):
   * true for any other host, or when its listed `host_env` matches an account taken in.
   */
  accountAllowed({ host, sessionId, hostPid }: RecordedSession): boolean {
    if (host === null || !explicitDefault(host, this.o.declarations.get(host))) return true;
    const s =
      (hostPid === null ? undefined : this.listed.get(host)?.find((x) => x.pid === hostPid)) ??
      (sessionId === null
        ? undefined
        : this.listed.get(host)?.find((x) => x.session_id === sessionId));
    if (s === undefined) return false;
    const account = this.o.declarations.get(host)?.account_env ?? [];
    const asListed = canonical(accountOnly(s.host_env, account));
    return this.configuredEnvs(host).some((e) => canonical(e) === asListed);
  }

  /** Whether the seat's live instance is a session by its record, and not one batolin started. */
  isJoined(line: string, seat: string): boolean {
    const { identities } = this.o.store;
    const instance = identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || identities.launched(instance.seq))
      return false;
    const { host, sessionId } = instance;
    return host !== null && sessionId !== null && this.joinOf(host, sessionId) !== null;
  }

  /**
   * An operator gave the seat of this instance to another session, which for this one counts as
   * leaving it (4.2 "离开"): neither its record nor its name, until that is another, brings it back.
   */
  takenFrom(
    [line, seat]: readonly [string, string],
    instance: InstanceRecord,
    why: "left" | "rebound" | "unregistered",
    start: RecordedStart | null = instance.hostStart,
  ): void {
    const { host, sessionId, hostEnv } = instance;
    if (host === null || sessionId === null) return;
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    const env = s?.host_env ?? hostEnv;
    if (env === null) {
      this.o.store.joins.dropSession(host, sessionId);
      return;
    }
    this.o.store.joins.leave(
      {
        ...{ host, account: this.accountOf(host, { host_env: env }), sessionId },
        ...{ name: s?.name ?? instance.claimedName, pid: instance.hostPid },
        ...{ pidStart: startText(start), seen: this.now(), line, seat, why },
      },
      s !== undefined || instance.ended === null,
    );
  }

  /**
   * A seat was unregistered: for its session that is leaving it (4.2 "离开"), or a session named for the
   * seat would be claimed as it again at the next list: a closed one too, where its host lists those
   * (Antigravity). The same for any other listed by that name now; one that waits for the seat, having
   * joined it, takes it still (nextFor). So too any other that joined it, and is closed: it was the
   * seat, waited for it, or lost it, is in no list now, and with its record only dropped would be the
   * seat again by its name once opened. Not a session that has become another seat since. Its last
   * session, open or closed, by the name it was last known by; null when there is none to tell of.
   * Whether it is open is not said: that is not known in every host.
   */
  leftByUnregister(
    line: string,
    seat: string,
    instance: InstanceRecord | null,
  ): { host: string; session_name: string | null } | null {
    const { identities, joins } = this.o.store;
    const waits = new Set(this.joined.waitingFor(line, seat).map((w) => w.sessionId));
    const records = joins.ofSeat(line, seat).filter((r) => !waits.has(r.sessionId));
    for (const { host, account, sessionId, name, pid, pidStart, since } of records) {
      joins.leave(
        {
          ...{ host, account, sessionId, name, pid, pidStart, line, seat },
          ...{ seen: this.now(), why: "unregistered" },
        },
        since !== null,
      );
    }
    const free = (host: string, sessionId: string) =>
      // One batolin started comes and goes with its launcher (4.8). Of the other two either would do
      // for a session that joined and is open: each is there for the one the other does not know.
      !identities.startedSession(host, sessionId) &&
      !identities.liveInstancesOf(host).some((x) => x.instance.sessionId === sessionId) &&
      this.joinOf(host, sessionId) === null;
    for (const [host, list] of this.listed) {
      for (const s of list.filter(
        (s) => s.name === `${line}:${seat}` && free(host, s.session_id),
      )) {
        joins.leave(
          {
            ...{ host, account: this.accountOf(host, s), sessionId: s.session_id, name: s.name },
            ...{ pid: s.pid, pidStart: null, seen: this.now(), line, seat, why: "unregistered" },
          },
          true,
        );
      }
    }
    const { host, sessionId } = instance ?? { host: null, sessionId: null };
    if (instance === null || host === null || sessionId === null || !free(host, sessionId)) {
      return null;
    }
    // What is kept of it now is of another seat, or of its waiting: that stays, closed or open.
    const elsewhere = (r: JoinRecord) => r.sessionId === sessionId && r.supersededBy === null;
    if (joins.ofHost(host).some(elsewhere)) return null;
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    // One that joined and is closed: left as its record has it, name and all.
    const done = records.find((r) => r.host === host && r.sessionId === sessionId);
    if (s !== undefined || done === undefined) {
      this.takenFrom([line, seat], instance, "unregistered");
    }
    return { host, session_name: s?.name ?? done?.name ?? instance.claimedName };
  }

  /**
   * An open session waits for a seat another one has (4.2 "席位正被占着"): kept, and it takes the
   * seat in its turn, one that waits for it already in the turn it has. Null: it waits, or is the
   * seat by now. Otherwise why not: no list has it (`unlisted`), or it may not be that seat.
   */
  waitToJoin(
    session: RecordedSession,
    line: string,
    seat: string,
  ): JoinRefusal | "unlisted" | "started" | null {
    const { host, sessionId } = session;
    const s = this.listed.get(host ?? "")?.find((x) => x.session_id === sessionId);
    if (host === null || sessionId === null || s === undefined) return "unlisted";
    if (this.o.store.identities.startedSession(host, sessionId)) return "started";
    const key = { host, account: this.accountOf(host, s), sessionId };
    const now = this.now();
    const before = this.o.store.joins.get(key);
    const queued =
      before?.supersededBy === null && before.line === line && before.seat === seat
        ? before.since
        : null;
    const named = this.sameNames
      .get(`${line}\u0000${seat}`)
      ?.find((x) => x.session_id === sessionId)?.since;
    const record: JoinRecord = {
      ...{ ...key, line, seat, by: "session", name: s.name, pid: s.pid },
      ...{ pidStart: startText(session.hostStart), since: queued ?? named ?? now, seen: now },
      supersededBy: null,
    };
    const why = this.joinPort().refusal(line, seat, record);
    if (why !== null) return why;
    this.o.store.joins.put(record);
    this.joined.again(host);
    return null;
  }

  /**
   * A session that is no seat, but waits for one it joined or is named as, waits no more, and is
   * not taken by its name either (4.2 "离开"). The seat it waited for; null when for none.
   */
  stopWaiting(session: RecordedSession): { line: string; seat: string } | null {
    const { host, sessionId } = session;
    const s = this.listed.get(host ?? "")?.find((x) => x.session_id === sessionId);
    if (host === null || sessionId === null || s === undefined) return null;
    const record = this.joinOf(host, sessionId);
    let left = record === null ? null : { line: record.line, seat: record.seat };
    for (const [k, v] of this.sameNames) {
      const others = v.filter((x) => x.session_id !== sessionId || x.host !== host);
      if (others.length === v.length) continue;
      const [line, seat] = k.split("\u0000") as [string, string];
      left ??= { line, seat };
      if (others.length === 0) this.sameNames.delete(k);
      else this.sameNames.set(k, others);
    }
    if (left === null) return null;
    this.o.store.joins.leave(
      {
        ...{ host, account: this.accountOf(host, s), sessionId, name: s.name, pid: s.pid },
        ...{ pidStart: startText(session.hostStart), seen: this.now(), ...left, why: "left" },
      },
      true,
    );
    this.joined.again(host);
    return left;
  }

  /**
   * Whether a session became the seat by itself (`batolin join`, seat.register), and has it now or
   * comes back to it when it is opened again (4.2): the seat is then more than its declaration.
   */
  joinedByItself(line: string, seat: string): boolean {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance !== null && instance.ended === null) {
      return instance.became?.by === "registered";
    }
    const waiting = this.joined.waitingFor(line, seat).map((w) => w.sessionId);
    return this.o.store.joins.comesBack(line, seat).some((id) => !waiting.includes(id));
  }

  /**
   * The seat's name is free (unregistered): the first of the sessions that wait for it, having
   * joined it, takes it, and is returned; null when none does now.
   */
  nextFor(line: string, seat: string): { session_name: string | null } | null {
    for (const host of [...this.listed.keys()]) this.joined.again(host);
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null) return null;
    return { session_name: this.sessionName(line, seat) };
  }

  /**
   * Whether this process's session left its seat (4.2 "离开"): its environment, which says a seat
   * for one run, does not make it that seat again, whatever its id is by now and whatever it
   * joined since. In a host whose process runs many, its session id has to be the same too.
   */
  hasLeft(session: RecordedSession): boolean {
    const { host, sessionId, hostPid, hostStart } = session;
    if (host === null) return false;
    const many = this.perBatch(host);
    return this.o.store.joins.leftProcesses(host).some((d) => {
      if (many && d.sessionId !== sessionId) return false;
      if (d.pid === null || hostPid === null) return d.sessionId === sessionId;
      const start = readStart(d.pidStart);
      return d.pid === hostPid && (start === null || sameStart(start, hostStart));
    });
  }

  /**
   * The seat this session is still named for, and is not any more (4.14 `was_seat`): its name as its
   * host lists it, or as it was then when no list has it yet (a hook at its start).
   */
  wasSeat(host: string, sessionId: string): WasSeat | null {
    const { identities, joins, messaging } = this.o.store;
    if (identities.liveInstancesOf(host).some((x) => x.instance.sessionId === sessionId)) {
      return null;
    }
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    const mine = (r: { sessionId: string; account: string }) =>
      r.sessionId === sessionId && (s === undefined || r.account === this.accountOf(host, s));
    const departure = joins.departuresOf(host).find(mine) ?? null;
    const record = joins.ofHost(host).find(mine) ?? null;
    const name = s === undefined ? (record?.name ?? departure?.name ?? null) : s.name;
    return wasSeat(departure, record, name, {
      held: (line, seat) => {
        const instance = identities.seat(line, seat)?.instance ?? null;
        return instance !== null && instance.ended === null;
      },
      waiting: (line, seat) =>
        identities.seat(line, seat) === null
          ? null
          : // Without batolin's own notices: what somebody sent it.
            messaging.queueOf(line, seat, ["queued"]).filter((d) => !isSystem(d.sender)).length,
    });
  }

  /**
   * local.status `joins_refused` (4.14), each still named for its seat with how that seat is now. Not
   * one whose host does not tell whether it is open: closed ones would stay there for good.
   */
  joinsRefused(): JoinRefused[] {
    return this.joined.refused().flatMap((r) => {
      const was = this.wasSeat(r.host, r.session_id);
      if (was === null) return [r];
      const s = this.listed.get(r.host)?.find((x) => x.session_id === r.session_id);
      if (s?.pid === null && s.may_be_open) return [];
      const { reason, at, held, waiting } = was;
      return [{ ...r, reason, at, held, waiting }];
    });
  }

  /**
   * Its person does not want the seat back that this session is still named for: kept, so that it is
   * not asked again (4.2 "离开"). The seat; null when it is named for none it was.
   */
  askNoMore({ host, sessionId, hostPid }: RecordedSession): {
    line: string;
    seat: string;
  } | null {
    const was = host === null || sessionId === null ? null : this.wasSeat(host, sessionId);
    if (host === null || sessionId === null || was === null) return null;
    const departure = this.departureOf(host, sessionId, was);
    // Of a process it had before, there is nothing to keep.
    if (departure !== null) {
      this.o.store.joins.leave({ ...departure, askedNoMore: true }, departure.pid === hostPid);
    }
    return { line: was.line, seat: was.seat };
  }

  /**
   * Whether a session is to be told now that it is not the seat it is named for (4.14
   * session.tell_was_seat): once in TOLD_AGAIN_MS, and never when its person wants no more of it.
   * That it was told is kept before it is: read and written with nothing in between, so that of
   * several hooks that ask at once one is answered yes.
   */
  tellWasSeat({ host, sessionId, hostPid }: RecordedSession): boolean {
    const was = host === null || sessionId === null ? null : this.wasSeat(host, sessionId);
    if (host === null || sessionId === null || was === null || was.asked_no_more) return false;
    const departure = this.departureOf(host, sessionId, was);
    const now = this.now();
    const told = departure?.toldAt ?? null;
    // A clock set back does not keep it silent.
    if (departure === null || (told !== null && told <= now && now - told < TOLD_AGAIN_MS)) {
      return false;
    }
    try {
      this.o.store.joins.leave({ ...departure, toldAt: now }, departure.pid === hostPid);
    } catch (e) {
      // Not said rather than said at every turn.
      this.o.log?.(
        `${sessionId}: not told that it is no seat, for that could not be kept: ${String(e)}`,
      );
      return false;
    }
    return true;
  }

  /** What is kept of a session that is not the seat `was`, as one that left it. */
  private departureOf(
    host: string,
    sessionId: string,
    { line, seat }: { line: string; seat: string },
  ): DepartureRecord | null {
    const { joins } = this.o.store;
    const record = joins.ofHost(host).find((r) => r.sessionId === sessionId);
    if (record === undefined) {
      return joins.departuresOf(host).find((d) => d.sessionId === sessionId) ?? null;
    }
    const { account, name, pid, pidStart } = record;
    return {
      ...{ host, account, sessionId, name, pid, pidStart, line, seat },
      ...{ seen: this.now(), why: "superseded" },
    };
  }

  /** A session by its record is another seat for this run (BATOLIN_SEAT, 4.2): it leaves this one. */
  leaveJoined(line: string, seat: string): void {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance !== null && instance.ended === null) this.leave(line, seat, instance);
  }

  /**
   * The seat's live instance joined it explicitly (4.2): kept, so that the session is this seat
   * again when it is closed and opened again. Only a session its adapter lists, and that batolin
   * did not start; whether it is
   * recorded. `pidStart` as the caller read it.
   */
  recordJoin(
    line: string,
    seat: string,
    by: JoinRecord["by"],
    pidStart: RecordedStart | null,
  ): boolean {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null) return false;
    const { host, sessionId } = instance;
    if (host === null || sessionId === null) return false;
    // One batolin started comes and goes with its launcher (4.8).
    if (this.o.store.identities.startedSession(host, sessionId)) return false;
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    if (s === undefined) return false;
    const now = this.now();
    this.o.store.joins.put({
      ...{ host, account: this.accountOf(host, s), sessionId, line, seat, by, name: s.name },
      ...{ pid: s.pid, pidStart: startText(pidStart), since: now, seen: now, supersededBy: null },
    });
    return true;
  }

  /** The process table the callers are identified with: the reported processes are checked in it. */
  useSnapshots(snapshots: ProcessSnapshots): void {
    this.snapshots = snapshots;
  }

  /** Set by stop(): a late connection-close callback must not write once the store is closed. */
  private stopped = false;

  /** The local process is stopping: late closes are ignored. */
  shutdown(): void {
    this.stopped = true;
    this.clearings.stop();
    this.attached.clear();
  }

  /** The launcher, once built (it needs this as its AdapterPort first). */
  setLauncher(launcher: Launcher): void {
    this.launcher = launcher;
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["adapter.sessions", (ctx) => this.sessions(ctx)],
      ["adapter.claim", (ctx) => this.claim(ctx)],
      ["adapter.started", (ctx) => this.started(ctx)],
      ["adapter.failed", (ctx) => this.failed(ctx)],
      ["adapter.exited", (ctx) => this.exited(ctx)],
      ["adapter.quota", (ctx) => this.quota(ctx)],
      [
        "adapter.titles",
        (ctx) => {
          this.titles.answer(adapterHost(ctx.caller), ctx.request.frame);
          return {};
        },
      ],
    ];
  }

  streams(): [string, StreamHandler][] {
    return [
      ["adapter.attach", { policy: "lossless", open: (ctx, stream) => this.attach(ctx, stream) }],
    ];
  }

  // ---- the adapter's connection ----

  /** An adapter of `host` said hello (its version for local.status). */
  connected(host: string, version: string | null): void {
    this.versions.set(host, version);
  }

  /**
   * The adapter of `host` went away: it is offline, its launches with no result have failed
   * (the launcher), and what it listed no longer counts.
   */
  gone(host: string): void {
    if (this.stopped) return;
    this.attached.delete(host);
    this.listed.delete(host);
    this.previous.delete(host);
    this.unlistedNow.delete(host);
    this.unlistedBefore.delete(host);
    this.scanAtLastList.delete(host);
    this.listBegun.delete(host);
    for (const p of this.running.get(host)?.values() ?? []) p.sessions = [];
    this.versions.delete(host);
    // What it reported is void (4.14): counts of missing lists, same-name sessions it listed,
    // the environments of its launches, when its sessions went idle.
    for (const { instance } of this.o.store.identities.liveInstancesOf(host)) {
      this.missing.delete(instance.seq);
    }
    for (const [k, v] of this.sameNames) {
      const kept = v.filter((x) => x.host !== host);
      if (kept.length === 0) this.sameNames.delete(k);
      else this.sameNames.set(k, kept);
    }
    this.joined.gone(host);
    this.closed.forget(host);
    for (const [launch, l] of this.launchEnv) if (l.host === host) this.launchEnv.delete(launch);
    for (const [key, a] of this.awaited) if (key.startsWith(`${host}\u0000`)) a.missed = 0;
    for (const k of this.idleSince.keys()) {
      if (k.startsWith(`${host}\u0000`)) this.idleSince.delete(k);
    }
    // Its seats are unknown and push falls away, whether the connection or only the stream went.
    this.o.states?.adapterGone(host);
    this.launcher?.adapterGone(host);
    this.onAdapterGone?.(host);
    this.onlineChanged();
  }

  private readonly onlineListeners = new Set<() => void>();

  /** Called when an adapter attaches or goes (local.status adapters, local.follow). */
  onOnlineChange(listener: () => void): () => void {
    this.onlineListeners.add(listener);
    return () => this.onlineListeners.delete(listener);
  }

  private onlineChanged(): void {
    for (const l of [...this.onlineListeners]) {
      try {
        l();
      } catch {
        // A listener's failure is not the adapters'.
      }
    }
  }

  /** Told when an adapter goes (what it was doing for others ends: records being read, 0036). */
  onAdapterGone: ((host: string) => void) | null = null;

  /** Sends an event on `host`'s adapter.attach stream; false when it is not attached (0036). */
  emitTo(host: string, event: string, fields: Record<string, unknown>): boolean {
    const a = this.attached.get(host);
    if (a === undefined || a.stream.closed) return false;
    a.stream.emit(event, fields);
    return true;
  }

  /** The adapters online, for local.status (4.14). */
  online(kind: string): boolean {
    return this.attached.has(kind);
  }

  onlineAdapters(): OnlineAdapter[] {
    return [...this.attached.entries()].map(([host, a]) => ({
      host,
      version: this.versions.get(host) ?? null,
      online_since: new Date(a.since).toISOString(),
      scan: JSON.parse(a.scan) as HostEnv[],
      unlisted: (JSON.parse(a.scan) as HostEnv[]).filter(
        (e) => !startedOnly(host) && this.unlistedNow.get(host)?.has(canonical(e)),
      ),
    }));
  }

  /**
   * adapter.attach (4.14): an `instances` event with every instance it serves and the scan set,
   * then `assigned`, `scan`, `launch` and `stop` events. One stream per host kind.
   */
  private attach(ctx: RequestContext, stream: Stream): unknown {
    const host = adapterHost(ctx.caller);
    if (this.attached.has(host)) {
      throw new ProtocolError("taken", `an adapter.attach stream for ${host} is open already`);
    }
    const scan = this.scanSet(host);
    // Known by their credential alone (4.11): each instance that goes on has one more, once each
    // time its adapter comes.
    const unmarked = this.o.declarations.get(host)?.session_env.length === 0;
    const going = unmarked
      ? this.o.store.identities
          .liveInstancesOf(host)
          .filter(({ instance }) => instance.hostEnv !== null)
      : [];
    const owed = new Set(going.map(({ instance }) => instance.seq));
    stream.emit("instances", { instances: this.servedBy(host, owed), scan });
    this.attached.set(host, { stream, since: this.now(), scan: JSON.stringify(scan), owed });
    const some = listsSome(host, this.o.declarations.get(host));
    const joined = this.o.store.joins.ofHost(host).filter((r) => r.supersededBy === null);
    this.looking.attached(
      host,
      some && this.o.launchedOnly?.(host) !== true
        ? joined.sort((a, b) => b.seen - a.seen).map((r) => r.sessionId)
        : [],
    );
    // Its instances can be pushed to again (push fell away when it went, 4.14): what each
    // instance's adapter reported for it (or its defaults, for a session handed to it), never
    // more; push stays off for a seat judged to skip confirmation (4.11), which up to 0.4.0 was
    // done to a `per_batch` host's too: taken back.
    const batches = this.perBatch(host);
    for (const { instance } of this.o.store.identities.liveInstancesOf(host)) {
      if (instance.hostEnv === null) continue;
      const reported = instance.reported ?? { push: [], confirms: false };
      if (batches) this.o.store.identities.clearSkipsConfirmation(instance.seq);
      this.o.store.identities.updateCapabilities(instance.seq, {
        push: instance.skipsConfirmation !== null && !batches ? [] : reported.push,
        confirms: reported.confirms,
      });
    }
    stream.onClose(() => {
      if (this.attached.get(host)?.stream === stream) this.gone(host);
    });
    // An adapter of this kind is online: the launcher may start what was waiting for it.
    this.launcher?.poke();
    this.onlineChanged();
    return null;
  }

  /**
   * A host with one login (4.14 `accounts: single`) that the adopted local configuration does not
   * enable: its live instances end as any instance exits (4.1, 4.13 "拿掉一个账号或关掉一种宿主"):
   * the claim is let go, so a session by the same name is claimed again later; the seat keeps its
   * name, queue and subscriptions. Nothing in the host is stopped. With no configuration adopted
   * nothing is judged: an invalid config.json must not end instances.
   */
  endTurnedOff(): void {
    const config = this.o.config();
    if (config === null) return;
    for (const d of this.o.declarations.all()) {
      if (d.accounts !== "single" || config.adapters.get(d.host)?.enabled === true) continue;
      for (const { line, seat, instance } of this.o.store.identities.liveInstancesOf(d.host)) {
        this.o.log?.(`${line}:${seat}: ${d.host} is not enabled; its instance ends`);
        this.exit(line, seat, instance);
      }
    }
  }

  /**
   * An account taken out of the local configuration (4.13 `account rm <配置目录>`): the sessions a
   * person opened in it end as any instance exits (4.1): the claim is let go, the seat keeps its
   * name, queue and subscriptions. Judged against the accounts of the configuration adopted
   * before, kept in the store, so a removal while the local process was not running is found at
   * its start. Only accounts that were there and are gone: a session registered from an account
   * never in the list (its hook installed by hook install) is left alone. With nothing recorded
   * yet (the first time) nothing ends. batolin's own instances are the launcher's to stop.
   */
  endRemovedAccounts(): void {
    const config = this.o.config();
    if (config === null) return;
    const before = this.o.store.adoptedAccounts();
    const now: Record<string, string[]> = Object.create(null);
    for (const d of this.o.declarations.all()) {
      if (d.accounts === "single") continue;
      now[d.host] = this.configuredEnvs(d.host).map(canonical);
    }
    if (before !== null) {
      for (const [host, envs] of Object.entries(now)) {
        const was = before[host];
        if (was === undefined) continue;
        const removed = new Set(was.filter((e) => !envs.includes(e)));
        if (removed.size === 0) continue;
        const account = this.o.declarations.get(host)?.account_env ?? [];
        const identities = this.o.store.identities;
        for (const { line, seat, instance } of identities.liveInstancesOf(host)) {
          if (instance.hostEnv === null || identities.launched(instance.seq)) continue;
          if (!removed.has(canonical(accountOnly(instance.hostEnv, account)))) continue;
          this.o.log?.(`${line}:${seat}: its account left the configuration; its instance ends`);
          this.exit(line, seat, instance);
        }
      }
    }
    // Hosts not declared now (no adapter has said hello yet) keep what was recorded for them.
    const next = JSON.stringify({ ...(before ?? {}), ...now });
    if (before === null || JSON.stringify(before) !== next) {
      this.o.store.setAdoptedAccounts(JSON.parse(next) as Record<string, string[]>);
    }
  }

  /**
   * batolin's own instances in an account not taken in (4.8), of a host that runs one process per
   * batch, while no adapter of it is there: nothing of them runs, and no adapter may ever come
   * (none starts for a host with no account), so they end here. With an adapter there, the
   * launcher stops them through it, once idle.
   */
  endOutsideAccounts(): void {
    for (const d of this.o.declarations.all()) {
      if (this.attached.has(d.host) || !this.perBatch(d.host)) continue;
      if (!explicitDefault(d.host, d)) continue;
      const { identities } = this.o.store;
      for (const { line, seat, instance } of identities.liveInstancesOf(d.host)) {
        if (!identities.launched(instance.seq) || !this.outsideAccounts(instance)) continue;
        this.o.log?.(`${line}:${seat}: its account is not taken in; its instance ends`);
        this.exit(line, seat, instance);
      }
    }
  }

  /** Whether an instance batolin started of this host is live. */
  hasLaunched(host: string): boolean {
    const { identities } = this.o.store;
    return identities.liveInstancesOf(host).some((i) => identities.launched(i.instance.seq));
  }

  /** The configuration or the instances changed: a new scan set goes to each adapter. */
  rescan(): void {
    for (const [host, a] of this.attached) {
      const scan = this.scanSet(host);
      const json = JSON.stringify(scan);
      if (json === a.scan) continue;
      a.scan = json;
      a.stream.emit("scan", { scan });
    }
  }

  /**
   * The environments to list sessions in (4.14 `scan`): the default one, those the local
   * configuration lists in adapters.<host>.scan, those of the declared seats of this host kind,
   * those of its instances; each once.
   */
  private scanSet(host: string): HostEnv[] {
    const account = this.o.declarations.get(host)?.account_env ?? [];
    const envs = this.configuredEnvs(host);
    // An explicit host's instances are all of accounts taken in (adapter.claim checks it).
    const explicit = explicitDefault(host, this.o.declarations.get(host));
    for (const { instance } of explicit ? [] : this.o.store.identities.liveInstancesOf(host)) {
      if (instance.hostEnv !== null) envs.push(accountOnly(instance.hostEnv, account));
    }
    const seen = new Map<string, HostEnv>();
    for (const e of envs) seen.set(canonical(e), e);
    return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, e]) => e);
  }

  /**
   * The account environments the local configuration gives `host`: the default one, those of
   * adapters.<host>.scan, those of the declared seats of this host kind (each once).
   */
  private configuredEnvs(host: string): HostEnv[] {
    const account = this.o.declarations.get(host)?.account_env ?? [];
    const config = this.o.config();
    const settings = config?.adapters.get(host);
    // 4.14 default_account explicit: the default account only once taken in (env written), and
    // only the accounts taken in, never a seat's environment.
    const explicit = explicitDefault(host, this.o.declarations.get(host));
    if (explicit) return config === null ? [] : takenIn(config, host, account);
    const envs: HostEnv[] = [accountOnly(settings?.env ?? {}, account)];
    for (const env of settings?.scan ?? []) envs.push(accountOnly(env, account));
    for (const d of config?.seats ?? []) {
      if (d.kind !== host || d.start === null) continue;
      const env: Record<string, string> = {};
      const local = this.o.env ?? process.env;
      for (const k of d.start.env_pass) {
        const v = local[k];
        if (typeof v === "string") env[k] = v;
      }
      Object.assign(env, d.start.env);
      envs.push(accountOnly(env, account));
    }
    const seen = new Map<string, HostEnv>();
    for (const e of envs) seen.set(canonical(e), e);
    return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, e]) => e);
  }

  // ---- the launcher's AdapterPort ----

  launch(kind: string, event: LaunchEvent): void {
    const a = this.attached.get(kind);
    if (a === undefined) throw new Error(`no ${kind} adapter online`);
    const account = this.o.declarations.get(kind)?.account_env ?? [];
    this.launchEnv.set(event.launch, {
      host: kind,
      env: accountOnly(event.start.env, account),
      resume: event.resume,
    });
    a.stream.emit("launch", { ...event });
  }

  stop(kind: string, ref: InstanceRef): void {
    const a = this.attached.get(kind);
    if (a === undefined) return;
    const instance = this.instanceOf(ref.line, ref.seat, ref.instance);
    if (instance === null) return;
    a.stream.emit("stop", this.ref(ref.line, ref.seat, instance));
  }

  // ---- Delivery's DeliveryPort ----

  /**
   * Pushes a batch to the seat's current instance as a `deliver` event (4.14): resolves true
   * once every byte is taken by the socket, false if its adapter is not attached or the event
   * cannot be written.
   */
  push(line: string, seat: string, batch: Batch): Promise<boolean> {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.host === null) {
      return Promise.resolve(false);
    }
    // In an account not taken in (4.8): it is being ended, its messages stay queued till then.
    if (this.outsideAccounts(instance)) return Promise.resolve(false);
    // Its session goes on under another id, not known yet: its messages wait for that.
    if (this.clearings.holding(instance.seq)) return Promise.resolve(false);
    const a = this.attached.get(instance.host);
    if (a === undefined) return Promise.resolve(false);
    return new Promise((resolve) => {
      a.stream.emitWritten(
        "deliver",
        {
          ...this.ref(line, seat, instance),
          mode: batch.mode,
          ids: batch.ids,
          text: batch.text,
          ...(batch.shown === undefined ? {} : { shown: batch.shown }),
        },
        resolve,
      );
    });
  }

  /** Whether an instance runs in an account its host needs taken in, and that is not (4.8). */
  private outsideAccounts(instance: InstanceRecord): boolean {
    const { host, hostEnv } = instance;
    if (host === null || hostEnv === null) return false;
    return notTakenIn(this.o.config(), host, this.o.declarations.get(host), hostEnv) !== null;
  }

  // ---- the callers' HostSessions ----

  byPid(pid: number): HostSession | null {
    for (const [host, list] of this.listed) {
      const s = list.find((x) => x.pid === pid);
      if (s !== undefined) return this.hostSession(host, s);
    }
    return null;
  }

  bySessionId(host: string, sessionId: string): HostSession | null {
    const s = this.listed.get(host)?.find((x) => x.session_id === sessionId);
    return s === undefined ? null : this.hostSession(host, s);
  }

  /**
   * session.list (4.14): the open sessions here as their adapters last listed them, those a seat
   * can be given to first. `more`: how many are not in it. The names an adapter keeps back are asked
   * of it now, for this answer alone (session-titles.ts).
   */
  async openSessions(o: {
    label(host: string, env: HostEnv): string | null;
    hostOff(host: string): boolean;
  }): Promise<{ sessions: OpenSession[]; more: number }> {
    const all: OpenSession[] = [];
    for (const [host, list] of this.listed) {
      for (const s of list) {
        // Open: a process of its own, a status, or not known to be closed (4.2).
        if (s.pid === null && s.status === null && !s.may_be_open) continue;
        const { claimed } = this.hostSession(host, s);
        const state = this.sessionState(host, s.session_id);
        const was = claimed === null ? this.wasSeat(host, s.session_id) : null;
        all.push({
          host,
          session_id: s.session_id,
          session_name: s.name,
          account_label: o.label(host, s.host_env),
          cwd: s.cwd,
          busy: state === "busy" ? true : state === "idle" ? false : null,
          seat: claimed === null ? null : { line: claimed.line, seat: claimed.seat },
          why_not:
            claimed !== null
              ? "is_seat"
              : this.o.store.identities.startedSession(host, s.session_id)
                ? "started_by_batolin"
                : o.hostOff(host)
                  ? "host_off"
                  : null,
          ...(was === null ? {} : { was_seat: was }),
        });
      }
    }
    const unnamed = new Set(all.filter((s) => s.session_name === null).map((s) => s.host));
    const asked = [...unnamed].filter((h) => this.o.declarations.get(h)?.session_titles === true);
    const titles = new Map(
      await Promise.all(asked.map(async (h) => [h, await this.titles.ask(h)] as const)),
    );
    for (const s of all) s.session_name ??= titles.get(s.host)?.get(s.session_id) ?? null;
    const order = (s: OpenSession) => (s.why_not === null ? 0 : 1);
    const name = (s: OpenSession) => `${s.session_name ?? ""}\u0000${s.session_id}`;
    all.sort((a, b) => order(a) - order(b) || (name(a) < name(b) ? -1 : 1));
    return {
      sessions: all.slice(0, SESSION_LIST_MAX),
      more: Math.max(0, all.length - SESSION_LIST_MAX),
    };
  }

  private hostSession(host: string, s: ListedSession): HostSession {
    const owner = this.o.store.identities
      .liveInstancesOf(host)
      .find(({ instance }) => listedAs(instance, s, this.perBatch(host)));
    return {
      host,
      sessionId: s.session_id,
      pid: s.pid,
      claimed:
        owner === undefined
          ? null
          : { line: owner.line, seat: owner.seat, instance: owner.instance.instance },
    };
  }

  /**
   * A session as its adapter last listed it (the launcher's AdapterPort.sessionState): idle,
   * busy, gone (missing from its last two lists) or unknown (fewer than that).
   */
  sessionState(kind: string, sessionId: string): "idle" | "busy" | "gone" | "unknown" {
    const list = this.listed.get(kind);
    if (list === undefined) return "unknown";
    const s = list.find((x) => x.session_id === sessionId);
    if (s === undefined) {
      const before = this.previous.get(kind);
      if (before === undefined) return "unknown";
      // Only when both lists covered every environment: one left out may hold it.
      if ((this.unlistedNow.get(kind)?.size ?? 0) > 0) return "unknown";
      if ((this.unlistedBefore.get(kind)?.size ?? 0) > 0) return "unknown";
      return before.some((x) => x.session_id === sessionId) ? "unknown" : "gone";
    }
    // As 4.11 takes idle: a background session's by its state (not while working); another's
    // once it has been idle a while (its lists say so for IDLE_SETTLE_MS).
    if (s.status !== "idle") return "busy";
    if (s.state !== null) return s.state === "working" ? "busy" : "idle";
    const since = this.idleSince.get(`${kind}\u0000${sessionId}`);
    return since !== undefined && this.now() - since >= IDLE_SETTLE_MS ? "idle" : "busy";
  }

  hasList(host: string): boolean {
    return this.listed.has(host);
  }

  /**
   * Every instance the adapter of `host` serves (4.14 `instances`): the seats' own, and those
   * detached from their seats that still run (it stops them; it must not claim them back by
   * their names). `owed`: those whose launch is given a credential, and then are so no more. One
   * whose launch is not known yet has it with that.
   */
  private servedBy(host: string, owed: Set<number>): Record<string, unknown>[] {
    const detached = (this.launcher?.detached(host) ?? []).flatMap((r) => {
      const i = this.instanceOf(r.line, r.seat, r.instance);
      return i === null ? [] : [this.ref(r.line, r.seat, i)];
    });
    // A per_batch host's instance batolin started: its latest launch with it, so a restarted
    // adapter goes on starting its batches as launched (4.14 `instances`). Sessions known by a
    // marker or recorded pid alone (hostEnv null) are not served by any adapter (4.2, 4.14).
    const perBatchHost = this.perBatch(host);
    return [
      ...this.o.store.identities
        .liveInstancesOf(host)
        .filter(({ instance }) => instance.hostEnv !== null)
        .map(({ line, seat, instance }) => {
          const ref = this.ref(line, seat, instance);
          const launch = perBatchHost
            ? (this.launcher?.perBatchLaunch?.(line, seat, instance.instance) ?? null)
            : null;
          if (launch === null) return ref;
          if (!owed.delete(instance.seq)) return { ...ref, launch };
          const again = this.o.store.identities.issueCredentialAgain(line, seat);
          const env = { ...launch.start.env, BATOLIN_CREDENTIAL: again.credential };
          const start = { ...launch.start, env };
          return { ...ref, launch: { ...launch, start, credential_ref: again.ref } };
        }),
      ...detached,
    ];
  }

  /**
   * 4.2, a rename after a claim: an instance claimed by its session's name follows the session's
   * rename, judged on every session list. Renamed to another valid `<line>:<seat>` the session may
   * take now (the rules, no live instance or launch out, registered on a line on the cloud): the
   * old instance exits (4.1: the seat keeps its name, queue and subscriptions), the session is
   * claimed by the new name, and its adapter gets `assigned` and a new `instances`. One it may not
   * take: nothing changes (the state object's name_mismatch shows it), judged again next time.
   * Renamed to a name without a colon: the instance exits and the session is unclaimed.
   * Only a session that has its seat by its name (decision 0057): one that joined, registered, was
   * given the seat by an operator or launched stays, whatever it is named.
   */
  private followRenames(host: string, list: readonly ListedSession[]): void {
    const identities = this.o.store.identities;
    let changed = false;
    for (const { line, seat, instance } of identities.liveInstancesOf(host)) {
      if (instance.claimedName === null) continue;
      const s = list.find((x) => listedAs(instance, x, this.perBatch(host)));
      if (s === undefined || s.name === null || s.name === instance.claimedName) continue;
      const sessionId = instance.sessionId ?? s.session_id;
      const joined = this.joinOf(host, sessionId);
      if (joined !== null) {
        // It was given the seat itself, too, by whatever name it had: from now on as such.
        identities.setClaimedName(instance.seq, null);
        identities.setBecame(instance.seq, { by: BECAME[joined.by], name: s.name });
        continue;
      }
      const colon = s.name.indexOf(":");
      if (colon < 0) {
        this.o.log?.(`${line}:${seat} renamed to ${s.name}: no seat's name, it leaves the seat`);
        this.leave(line, seat, instance);
        changed = true;
        continue;
      }
      const to = { line: s.name.slice(0, colon), seat: s.name.slice(colon + 1) };
      if (!isName(to.line) || !isName(to.seat)) continue;
      try {
        this.mayTake(to.line, to.seat);
      } catch {
        continue;
      }
      // 4.2: on a line on the cloud, the new name registered first (5.0), in the background;
      // followed once that succeeds, judged again with the session list then. Offline or
      // refused: nothing changes (name_mismatch shows it), judged again at the next list.
      const cloud = this.cloudNames;
      if (cloud?.isJoined(to.line) && !cloud.holds(to.line, "seat", to.seat)) {
        this.registerForRename(host, sessionId, to.line, to.seat);
        continue;
      }
      try {
        notRegistered(identities, to.line, to.seat, this.o.upstream?.());
      } catch {
        continue;
      }
      // A launch out, or a launch of batolin's left without a result, is the seat's to bind.
      if (this.busy(to.line, to.seat) || identities.orphanedLaunch(to.line, to.seat) !== null) {
        continue;
      }
      this.o.log?.(`${line}:${seat} renamed to ${s.name}: it follows`);
      this.leave(line, seat, instance);
      const next = this.newClaimed(host, to.line, to.seat, {
        sessionId,
        pid: s.pid,
        hostEnv: instance.hostEnv ?? s.host_env,
        caps: instance.reported ?? { push: [], confirms: false },
      });
      this.attached.get(host)?.stream.emit("assigned", this.ref(to.line, to.seat, next));
      changed = true;
    }
    if (changed) this.instancesAnew(host);
  }

  /**
   * Its `instances` once more: what its sessions' next batches are started with is not what it was
   * told (4.14), or which seats they are.
   */
  instancesAnew(host: string): void {
    const to = this.attached.get(host);
    to?.stream.emit("instances", {
      instances: this.servedBy(host, to.owed),
      scan: this.scanSet(host),
    });
  }

  /**
   * The registration a rename waits for (4.2): one at a time per session and new name; when it
   * succeeds, the renames are judged again with the latest session list.
   */
  private registerForRename(host: string, sessionId: string, line: string, seat: string): void {
    this.registerInBackground(`${sessionId}, renamed`, line, seat, () =>
      this.followRenames(host, this.listed.get(host) ?? []),
    );
  }

  /** Registers a name on a line on the cloud, `then` called once it is; one at a time for `who`. */
  private registerInBackground(who: string, line: string, seat: string, then: () => void): void {
    const cloud = this.cloudNames;
    if (cloud === null) return;
    const name = `${line}\u0000${seat}`;
    const k = `${who}\u0000${name}`;
    if (this.renaming.has(k)) return;
    this.renaming.add(k);
    void cloud.locks
      .run(line, seat, async () => {
        if (!cloud.holds(line, "seat", seat)) await this.registerName(line, seat);
      })
      .then(
        () => {
          this.renaming.delete(k);
          this.unregistered.delete(name);
          if (!this.stopped) then();
        },
        (err: unknown) => {
          this.renaming.delete(k);
          const why = err instanceof ProtocolError ? err.code : "";
          this.unregistered.set(
            name,
            why === "name_taken" || why === "not_allowed" ? why : "offline",
          );
          this.o.log?.(`${line}:${seat} not registered for ${who}: ${(err as Error).message}`);
        },
      );
  }

  /** A seat's session goes on as a new instance (5.0): its adapter, when it lists it, is told. */
  renewed(line: string, seat: string, instance: InstanceRecord): void {
    const host = instance.host;
    if (host === null || instance.hostEnv === null || !this.attached.has(host)) return;
    this.attached.get(host)?.stream.emit("assigned", this.ref(line, seat, instance));
    this.rescan();
  }

  /**
   * A renamed session leaves its seat while it still runs: its instance exits, and the
   * connections that are the old seat (a `batolin wait` in the session, say) get caller_changed,
   * as when its holder changes: they must not go on speaking as that seat.
   */
  private leave(line: string, seat: string, instance: InstanceRecord): void {
    this.exit(line, seat, instance);
    this.instanceReplaced(line, seat, "");
  }

  /**
   * The session name the host lists for a seat's live instance (4.14 `session_name`, operators
   * only), from the latest session list; null when none is known.
   */
  sessionName(line: string, seat: string): string | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.host === null) return null;
    const host = instance.host;
    return (
      this.listed.get(host)?.find((x) => listedAs(instance, x, this.perBatch(host)))?.name ?? null
    );
  }

  /**
   * Whether the seat goes with its session's name (4.2, 4.14 `follows_name`): true when it was
   * claimed by that; false when the session joined it, or an operator gave it one; null for any
   * other (batolin started it, its environment says so), and without a live instance of a host.
   */
  followsName(line: string, seat: string): boolean | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.host === null) return null;
    const { host, sessionId } = instance;
    if (instance.became !== null) return false;
    if (sessionId !== null && this.joinOf(host, sessionId) !== null) return false;
    return instance.claimedName === null ? null : true;
  }

  /**
   * The session name of a seat's live instance when it does not match the seat (4.14
   * `name_mismatch`, 4.2), from the latest session list; null when it matches, or none is known.
   */
  nameMismatch(line: string, seat: string): string | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.host === null) return null;
    const host = instance.host;
    const s = this.listed.get(host)?.find((x) => listedAs(instance, x, this.perBatch(host)));
    if (s === undefined || s.name === null || s.name === `${line}:${seat}`) return null;
    // Where names make no seats, any name goes with any seat.
    if (instance.claimedName === null && !this.namesSeats(host)) return null;
    return s.name;
  }

  /**
   * Whether the seat's live instance is a session its host's adapter does not find, so that nothing
   * can be put into it (4.14 `session_not_found`): no adapter has ever had it (it became the seat by
   * its marker alone), and a whole list begun since does not have it. In another account than those
   * taken in, most often. Not said of a host whose sessions share a process, or have none between
   * batches: those are found by other means (4.14 "请适配器找一个会话").
   */
  sessionNotFound(line: string, seat: string): boolean {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.host === null) return false;
    const { host, sessionId, hostEnv, created } = instance;
    if (sessionId === null || hostEnv !== null) return false;
    const declared = this.o.declarations.get(host);
    if (!this.attached.has(host) || this.perBatch(host) || declared?.accounts === "single")
      return false;
    if ((this.unlistedNow.get(host)?.size ?? 0) > 0) return false;
    const begun = this.listBegun.get(host);
    if (begun === undefined || begun <= Date.parse(created)) return false;
    return !this.listed.get(host)?.some((s) => listedAs(instance, s, false));
  }

  /** A session any adapter listed with this id, with its host kind (seat rebind by id). */
  bySessionAnyHost(sessionId: string): HostSession | null {
    for (const [host, list] of this.listed) {
      const s = list.find((x) => x.session_id === sessionId);
      if (s !== undefined) return this.hostSession(host, s);
    }
    return null;
  }

  /**
   * A seat's new instance is a listed session its adapter serves from now on (seat rebind by
   * id, 4.14): its account environment from the list, an `assigned` event to the adapter.
   */
  assign(line: string, seat: string, instance: InstanceRecord): void {
    const host = instance.host;
    if (host === null) return;
    const listed = this.listed.get(host)?.find((s) => s.session_id === instance.sessionId);
    if (listed !== undefined) {
      this.o.store.identities.setHost(instance.seq, { hostEnv: listed.host_env });
      if (listed.host_id !== null) {
        this.o.store.identities.setHost(instance.seq, { hostId: listed.host_id });
      }
    }
    const current = this.o.store.identities.instance(instance.seq) as InstanceRecord;
    this.attached.get(host)?.stream.emit("assigned", this.ref(line, seat, current));
    this.rescan();
  }

  /** Same-name sessions for a seat's state object (4.14 `same_name`). */
  sameName(line: string, seat: string): SameName[] {
    const joined = this.joined.waitingFor(line, seat);
    const named = (this.sameNames.get(`${line}\u0000${seat}`) ?? []).filter(
      (s) => !joined.some((j) => j.sessionId === s.session_id),
    );
    // In the order they take the seat, by its name or having joined it (4.2).
    return [
      ...named.map(({ host: _h, lists: _l, ...s }) => s),
      ...joined.map((j) => ({
        ...{ session_id: j.sessionId, pid: j.pid, name: j.name, since: j.since },
      })),
    ]
      .sort((a, b) => a.since - b.since)
      .map(({ since: _, ...s }) => s);
  }

  // ---- requests ----

  /**
   * adapter.sessions (4.14): the full list of the host's sessions in every scanned
   * environment. An instance of this host missing from MISSING_LISTS lists in a row has exited.
   */
  /** 4.14 adapter.sessions; answered once the processes reported with it are checked. */
  private async sessions(ctx: RequestContext): Promise<unknown> {
    const processes = parseProcesses(ctx.request.frame["session_processes"]);
    const plugins = parsePlugins(ctx.request.frame["host_plugins"]);
    const result = this.takeSessions(ctx);
    const host = adapterHost(ctx.caller);
    this.plugins.set(host, plugins);
    await this.takeProcesses(host, processes);
    return result;
  }

  /**
   * The processes that run sessions of `host`, as reported now (4.14 `session_processes`): each
   * alive, this user's and named as the host's; never this process or one it runs under. They
   * are added to those known. One known counts until its process ends, reported again or not: in
   * a gap (the plugin reconnecting, the adapter just started) a session must not become an
   * operator. One by one: a table read earlier must not drop what a later one added.
   */
  private takeProcesses(host: string, reported: readonly ReportedProcess[]): Promise<void> {
    const taken = this.taking.then(() => this.addProcesses(host, reported));
    this.taking = taken.catch(() => {});
    return taken;
  }

  private async addProcesses(host: string, reported: readonly ReportedProcess[]): Promise<void> {
    const { snapshots } = this;
    const known = this.running.get(host) ?? new Map<number, RunningProcess>();
    if (snapshots === null || (reported.length === 0 && known.size === 0)) return;
    let table = await snapshots.current();
    if (table === null || reported.some((p) => !table?.has(p.pid))) table = await snapshots.fresh();
    if (table === null) return;
    const commands = await snapshots.commandsOf(
      table,
      reported.map((p) => p.pid),
    );
    const ended = new Set<number>();
    for (const [pid, { start }] of known) {
      if (sameStart(table.get(pid)?.start ?? null, start)) continue;
      known.delete(pid);
      ended.add(pid);
    }
    const hostProcess = this.o.declarations.get(host)?.host_process ?? { exe: [] };
    const own = new Set(ancestors(table, process.pid));
    let left = 0;
    // Which sessions are in each is of now (they come and go): in none that is not reported now.
    for (const p of known.values()) p.sessions = [];
    for (const { pid, started_at, sessions } of reported) {
      const there = known.get(pid);
      if (there !== undefined) {
        if (started_at === null || sameStart(there.start, started_at)) there.sessions = sessions;
        continue;
      }
      const e = table.get(pid);
      const now = e?.start ?? null;
      if (started_at !== null && now !== null) {
        // The id is another process's by now than the one the adapter saw.
        if (!sameStart(now, started_at)) continue;
        // Not told when it started: one that has just ended is not taken for the next.
      } else if (ended.has(pid)) continue;
      if (e === undefined || e.uid !== (process.geteuid?.() ?? -1) || own.has(pid)) continue;
      // Without its command line, by the executable alone.
      if (!isNamedOrAt(e.exe, commands.get(pid)?.args ?? "", hostProcess)) continue;
      if (known.size >= SESSION_PROCESSES_MAX) left += 1;
      else known.set(pid, { start: e.start, sessions });
    }
    this.running.set(host, known);
    if (left === 0) this.runningFull.delete(host);
    else if (!this.runningFull.has(host)) {
      this.runningFull.add(host);
      this.o.log?.(
        `${host}: ${SESSION_PROCESSES_MAX} processes running its sessions are known; ${left} more left out`,
      );
    }
  }

  /** 4.14 local.status `host_plugins`: of the adapters attached now, as each last reported. */
  hostPlugins(): (HostPlugin & { host: string })[] {
    return [...this.plugins].flatMap(([host, list]) =>
      this.attached.has(host) ? list.map((p) => ({ host, ...p })) : [],
    );
  }

  /** HostSessions: the host whose sessions this process runs, as its adapter reported. */
  hostRunning(pid: number, start: ProcessStart | null): string | null {
    for (const [host, m] of this.running) {
      if (sameStart(m.get(pid)?.start ?? null, start)) return host;
    }
    return null;
  }

  /**
   * HostSessions: the line of the seats among the sessions in this process now, as its adapter
   * reported them, when they are all on one; null otherwise. It picks a line for a command that
   * names none, and says nothing of which of the sessions the command is in (4.14 hello `line`).
   */
  lineOfProcess(pid: number, start: RecordedStart | null): string | null {
    const lines = new Set<string>();
    for (const [host, m] of this.running) {
      const p = m.get(pid);
      if (p === undefined || !sameStart(p.start, start)) continue;
      const seats = this.o.store.identities.liveInstancesOf(host);
      for (const { line, instance } of seats) {
        if (instance.sessionId !== null && p.sessions.includes(instance.sessionId)) lines.add(line);
      }
    }
    return lines.size === 1 ? ([...lines][0] as string) : null;
  }

  private takeSessions(ctx: RequestContext): unknown {
    const { identities } = this.o.store;
    const host = adapterHost(ctx.caller);
    const all = parseSessions(ctx.request.frame["sessions"], this.perBatch(host));
    // Only batolin's own instances are seen (claim: launched): a person's sessions are not
    // kept, shown or matched to a hook (4.15).
    const list =
      this.o.launchedOnly?.(host) === true
        ? all.filter((s) =>
            this.o.store.identities
              .liveInstancesOf(host)
              .some(({ instance }) => listedAs(instance, s, this.perBatch(host))),
          )
        : all;
    const account = this.o.declarations.get(host)?.account_env ?? [];
    const listedEnvs = new Set(
      parseListed(ctx.request.frame["listed"]).map((e) => canonical(accountOnly(e, account))),
    );
    const before = this.listed.get(host);
    if (before !== undefined) this.previous.set(host, before);
    this.listed.set(host, list);
    this.clearings.listed(host, list);
    for (const k of this.notTaken.keys()) {
      const [h, id] = k.split("\u0000");
      if (h === host && !list.some((s) => s.session_id === id)) this.notTaken.delete(k);
    }
    this.closed.listed(host);
    const started = ctx.request.frame["scan_started_at"];
    if (started !== undefined && !Number.isSafeInteger(started)) {
      throw bad("scan_started_at must be a time in milliseconds");
    }
    this.listBegun.set(host, typeof started === "number" ? started : this.now());
    // The scan environments this list left out: a degraded entry when one stops being listed
    // (not again while it stays so, nor when it comes back).
    // Against the environments both in the scan set already sent when the previous list came
    // and in the one sent now: one added since (a claim just now) may not have reached the
    // adapter before it read this list; one dropped since (its last instance gone) need not be
    // listed any more.
    const sentNow = this.attached.get(host)?.scan ?? "[]";
    const keys = (json: string) =>
      (JSON.parse(json) as HostEnv[]).map((e) => canonical(accountOnly(e, account)));
    const sentKeys = new Set(keys(sentNow));
    const expected = keys(this.scanAtLastList.get(host) ?? sentNow).filter((k) => sentKeys.has(k));
    this.scanAtLastList.set(host, sentNow);
    const unlisted = new Set(expected.filter((k) => !listedEnvs.has(k)));
    const was = this.unlistedNow.get(host) ?? new Set<string>();
    this.unlistedBefore.set(host, was);
    this.unlistedNow.set(host, unlisted);
    if (!startedOnly(host) && [...unlisted].some((k) => !was.has(k))) {
      this.o.store.appendEvent({
        ts: new Date(this.now()).toISOString(),
        type: "degraded",
        reason: "host_list_failed",
      });
    }
    // The host's own id for each instance, as its session is listed (4.14 `host_id`): also for
    // a session claimed by its name, which a person may want to enter (4.14 `attach`).
    for (const { instance } of this.o.store.identities.liveInstancesOf(host)) {
      const s = list.find((x) => listedAs(instance, x, this.perBatch(host)));
      if (s?.host_id != null && s.host_id !== instance.hostId) {
        this.o.store.identities.setHost(instance.seq, { hostId: s.host_id });
      }
    }
    // Every instance's environment is in the scan set; one just added may not have reached the
    // adapter before this list was read, which the second list in a row covers.
    for (const { line, seat, instance } of this.o.store.identities.liveInstancesOf(host)) {
      // Known by neither (registered from a hint-less, pid-less session): no list judges it.
      if (instance.sessionId === null && instance.hostPid === null) continue;
      // Its account environment unknown (registered, or rebound by pid): no list can tell it
      // is gone, as the adapter does not judge it either. In an environment this list could not
      // read: neither missing nor present this time.
      if (instance.hostEnv === null) continue;
      if (!listedEnvs.has(canonical(accountOnly(instance.hostEnv, account)))) {
        this.closed.saw(host, instance.seq, null);
        continue;
      }
      const here = list.some((s) => listedAs(instance, s, this.perBatch(host)));
      if (openByStatus(host, this.o.declarations.get(host))) {
        const s = list.find((x) => listedAs(instance, x, this.perBatch(host)));
        const its = !identities.launched(instance.seq) && instance.sessionId !== null;
        const started = its && identities.startedSession(host, instance.sessionId as string);
        const closed = s?.status === null && !s.may_be_open;
        const blocked = typeof s?.reply_blocked === "string";
        this.closed.saw(
          host,
          instance.seq,
          !its || started ? null : closed ? "closed" : blocked ? "blocked" : null,
        );
      }
      if (here) {
        this.missing.delete(instance.seq);
        this.clearings.proven(instance.seq);
        continue;
      }
      // Under an id its hook gave, which the local process could not check: as the list has it.
      const other = this.otherInProcess(host, instance);
      if (this.clearings.unproven(instance.seq)) {
        if (!this.clearings.countsAgainst(instance.seq, (started as number) ?? null)) continue;
        this.clearings.proven(instance.seq);
        if (other !== null && instance.sessionId !== null) {
          const [was, is] = [instance.sessionId, other.session_id];
          this.recordsGoOnAs(host, is, (r) => r.sessionId === was);
          const next = this.goesOnAs(line, seat, instance, is);
          this.clearings.proven(identities.seat(line, seat)?.instance?.seq ?? -1);
          this.o.log?.(`${line}:${seat} ${next}: ${was} is not listed`);
          continue;
        }
      }
      if (other !== null) {
        this.holdSeat(line, seat, instance);
        continue;
      }
      const n = (this.missing.get(instance.seq) ?? 0) + 1;
      this.missing.set(instance.seq, n);
      if (n >= MISSING_LISTS) {
        this.exit(line, seat, instance);
        this.clearings.ended(instance.seq);
      }
    }
    this.sessionsClosed(host, all, listedEnvs);
    // When each session went idle, for sessionState's settle (4.11).
    const now = this.now();
    for (const s of list) {
      const k = `${host}\u0000${s.session_id}`;
      if (s.status !== "idle") this.idleSince.delete(k);
      else if (!this.idleSince.has(k)) this.idleSince.set(k, now);
    }
    for (const k of [...this.idleSince.keys()]) {
      const [h, sid] = k.split("\u0000") as [string, string];
      if (h === host && !list.some((s) => s.session_id === sid)) this.idleSince.delete(k);
    }
    // An instance detached from its seat is stopped once idle: the launcher looks again.
    this.launcher?.poke();
    // Same-name sessions are those the adapter keeps trying to claim; keep only listed ones.
    // Of this host only; one named otherwise since waits no more.
    for (const [k, v] of this.sameNames) {
      const name = k.replace("\u0000", ":");
      const still = v.filter(
        (x) =>
          x.host !== host ||
          list.some((s) => s.session_id === x.session_id && (s.name === null || s.name === name)),
      );
      for (const x of still) if (x.host === host) x.lists++;
      if (still.length === 0) this.sameNames.delete(k);
      else this.sameNames.set(k, still);
    }
    this.followRenames(host, list);
    this.joined.listed(
      host,
      // Open (4.2): one with a process of its own is listed while it runs; of the others, those with
      // a status where the host's adapter says that this tells.
      list
        .filter((s) => !openByStatus(host, this.o.declarations.get(host)) || s.status !== null)
        .map((s) => ({
          ...{ host, account: this.accountOf(host, s), sessionId: s.session_id },
          ...{ name: s.name, pid: s.pid },
        })),
      // Not in the list tells nothing yet of one that joined, just after the adapter came (4.2).
      this.now() - (this.attached.get(host)?.since ?? this.now()) < this.settleMs
        ? new Set()
        : listedEnvs,
    );
    this.looking.listed(host, (id) => list.some((s) => s.session_id === id), listedEnvs.size > 0);
    this.onListed(host);
    // What a host whose sessions ask through their adapter tells them (4.11 "dsh").
    return { not_seats: this.joined.notSeats(host) };
  }

  /**
   * The sessions a resume found still running (4.8): one that was in the lists and is missing
   * from MISSING_LISTS in a row was closed, and a seat waiting for it goes on in it at once. One
   * never listed tells nothing by not being there: the launcher's own tries are left for it.
   */
  private sessionsClosed(
    host: string,
    sessions: readonly { session_id: string }[],
    listedEnvs: ReadonlySet<string>,
  ): void {
    for (const [key, a] of [...this.awaited]) {
      const [h, id] = key.split("\u0000") as [string, string];
      if (h !== host || !listedEnvs.has(a.env)) continue;
      if (sessions.some((s) => s.session_id === id)) {
        a.seen = true;
        a.missed = 0;
      } else if (a.seen && ++a.missed >= MISSING_LISTS) {
        this.awaited.delete(key);
        this.launcher?.sessionClosed?.(host, id);
      }
    }
  }

  /**
   * Called when a session is taken for a seat by its name (a new instance): the local process
   * sends the seat a claimed notice (4.6, 4.13 as of !270).
   */
  onClaimed: ((line: string, seat: string, how?: ClaimedHow) => void) | null = null;

  /**
   * adapter.claim (4.2, 4.14): a session found by the naming convention becomes the seat's
   * instance. The same session again: its instance. A launch of the seat left without a result
   * (orphaned): this session is its instance, the launch's credential bound to it. A seat with a
   * live instance, or a launch out: `taken`, and the session is noted as a same-name session.
   * Names a session may not take (4.2: a source's, one with management rights, one the rules do
   * not allow): not_allowed.
   */
  private claim(ctx: RequestContext): unknown {
    const host = adapterHost(ctx.caller);
    const { session_id: id, line, seat } = ctx.request.frame;
    const failed = (err: unknown): never => {
      this.triedToTake(host, id, line, seat, err);
      throw err;
    };
    const taken = (r: unknown) => {
      this.triedToTake(host, id, line, seat, null);
      return r;
    };
    try {
      const r = this.claimNow(ctx);
      return r instanceof Promise ? r.then(taken, failed) : taken(r);
    } catch (err) {
      return failed(err);
    }
  }

  private claimNow(ctx: RequestContext): unknown {
    const host = adapterHost(ctx.caller);
    const p = ctx.request.frame;
    const line = p["line"];
    const seat = p["seat"];
    if (!isName(line) || !isName(seat)) throw bad("line and seat must be names");
    const sessionId = text(p["session_id"], "session_id");
    const pid = hostPid(p["pid"], "pid", this.perBatch(host));
    const hostEnv = parseHostEnv(p["host_env"]);
    // A host with one login turned off (4.13): none of its conversations becomes a seat.
    if (this.o.hostOff?.(host) === true) {
      throw new ProtocolError(
        "not_allowed",
        `${host} is not enabled: its sessions are not claimed`,
      );
    }
    // 4.14 default_account explicit: only a session of an account taken in is claimed; a claim
    // never brings a new environment in (a directory not taken in is neither read nor written).
    if (explicitDefault(host, this.o.declarations.get(host))) {
      const account = this.o.declarations.get(host)?.account_env ?? [];
      const asListed = canonical(accountOnly(hostEnv, account));
      if (!this.configuredEnvs(host).some((e) => canonical(e) === asListed)) {
        throw new ProtocolError(
          "not_allowed",
          `host_env is not an account of ${host} taken in: its sessions are not claimed`,
        );
      }
    }
    const caps = this.pushCaps(p["capabilities"]);
    const identities = this.o.store.identities;
    /**
     * This session as it stands: the seat's live instance already (its instance), or another
     * seat's (session_held: 4.2, a session is one seat at a time; a rename is followed from the
     * session list, not by claiming again, and the adapter retries quietly); null otherwise.
     * Judged before anything is asked of the cloud, and again after: a claim of the same
     * session for another seat may have finished while the cloud answered (requests on one
     * connection are handled at once).
     */
    const asItStands = (): { instance: string } | null => {
      const current = identities.seat(line, seat)?.instance ?? null;
      if (
        current !== null &&
        current.ended === null &&
        current.host === host &&
        current.sessionId === sessionId
      ) {
        return { instance: current.instance };
      }
      const held = identities
        .liveInstancesOf(host)
        .find((x) => x.instance.sessionId === sessionId && (x.line !== line || x.seat !== seat));
      if (held !== undefined) {
        throw new ProtocolError(
          "session_held",
          `session ${sessionId} is the instance of ${held.seat} on ${held.line}`,
        );
      }
      return null;
    };
    const already = asItStands();
    if (already !== null) return already;
    // 4.2: what it joined comes before its name, whatever that is now (0057).
    const record = this.o.store.joins.get({
      ...{ host, account: this.accountOf(host, { host_env: hostEnv }), sessionId },
    });
    // It left its seat, or an operator gave that to another session: not by the same name again.
    const key = { host, account: this.accountOf(host, { host_env: hostEnv }), sessionId };
    const departure = this.o.store.joins.departure(key);
    if (departure !== null) {
      const name = this.listed.get(host)?.find((s) => s.session_id === sessionId)?.name;
      if (stillLeft(departure, name ?? `${line}:${seat}`)) {
        throw new ProtocolError("session_held", `session ${sessionId} left its seat`);
      }
      this.o.store.joins.forgetDeparture(key);
    }
    // One superseded holds no more: neither back from its name, nor as joined once it has a seat.
    const its = record?.supersededBy === null ? record : null;
    if (its !== null && (its.line !== line || its.seat !== seat)) {
      throw new ProtocolError(
        "session_held",
        `session ${sessionId} joined ${its.line}:${its.seat}`,
      );
    }
    // Only batolin's own instances (claim: launched, 4.15): none is claimed by its name, before
    // the cloud is asked anything; a launch of batolin's whose instance came up is still bound.
    if (this.o.launchedOnly?.(host) === true && identities.orphanedLaunch(line, seat) === null) {
      throw new ProtocolError(
        "not_allowed",
        `${host} takes only the instances batolin started (claim: launched)`,
      );
    }
    // By its name alone, where that makes no seats: as one that is not there, not as an error.
    // A session batolin started for this seat, opened again by its person, is it as before (4.2).
    const alone =
      its === null &&
      identities.orphanedLaunch(line, seat) === null &&
      !this.startedAs(host, sessionId, { line, seat });
    const byName = this.namesSeats(host);
    if (alone && !byName) {
      throw new ProtocolError(
        "not_allowed",
        "a session is no seat by its name on this computer (claim, in config.json): it joins one",
      );
    }
    const take = () => {
      const now = asItStands();
      if (now !== null) return now;
      // 4.14 as of !234: on a line on the cloud, an instance only for a name registered there.
      notRegistered(identities, line, seat, this.o.upstream?.());
      // A launch of batolin's whose instance came up after all: its credential is bound to
      // this session (4.14), whatever the rules or the configuration say now (a seat with
      // management rights is batolin's to start; an instance on record is claimed while
      // config.json is invalid, 4.15).
      const orphaned = identities.orphanedLaunch(line, seat);
      if (orphaned !== null) {
        return this.bindStarted(host, orphaned, sessionId, pid, caps, hostEnv, null);
      }
      this.mayTake(line, seat);
      if (this.busy(line, seat)) {
        const k = `${line}\u0000${seat}`;
        const listed = this.listed.get(host)?.find((s) => s.session_id === sessionId);
        const noted = this.sameNames.get(k) ?? [];
        const since = noted.find((x) => x.session_id === sessionId)?.since ?? this.now();
        const same = noted.filter((x) => x.session_id !== sessionId);
        same.push({
          session_id: sessionId,
          pid,
          name: listed?.name ?? null,
          host,
          since,
          lists: 0,
        });
        this.sameNames.set(k, same);
        throw new ProtocolError("taken", `${seat} has a live instance`);
      }
      // Free, and one that joined it has waited longer: that one takes it at the next list (4.2).
      const mine =
        this.sameNames.get(`${line}\u0000${seat}`)?.find((x) => x.session_id === sessionId)
          ?.since ?? this.now();
      const ahead = this.joined
        .waitingFor(line, seat)
        .find((j) => j.since <= mine && j.sessionId !== sessionId);
      if (ahead !== undefined) {
        this.joined.again(host);
        throw new ProtocolError("taken", `${ahead.sessionId} joined ${seat} before`);
      }
      const instance = this.newClaimed(host, line, seat, { sessionId, pid, hostEnv, caps });
      if (record !== null && its === null) this.o.store.joins.drop(record);
      // Where names make no seats, it does not go with its name: as one batolin started.
      if (!byName) identities.setClaimedName(instance.seq, null);
      // It joined this seat, and is found by its name before its record: as one that joined.
      if (its !== null) {
        identities.setClaimedName(instance.seq, null);
        identities.setBecame(instance.seq, { by: BECAME[its.by], name: `${line}:${seat}` });
      }
      return { instance: instance.instance };
    };
    // 4.2, 5.0: on a line on the cloud, a name this device does not hold is registered with the
    // control plane first (it judges the name the line's only one), then claimed; offline,
    // neither (offline, the adapter tries again at its next scan). What makes one claim or
    // registration of a seat win is take() judging everything again after the cloud answered;
    // the name's lock, which seat.register takes too, only saves registering it twice. Registered
    // but judged unable to take it here, the name stays this device's on the cloud, on purpose
    // (not unregistered): as a temporary seat's name stays once its instance exits.
    const cloud = this.cloudNames;
    if (cloud?.isJoined(line) && !cloud.holds(line, "seat", seat)) {
      // Nothing asked of the cloud for a seat this session could not take anyway.
      this.mayTake(line, seat);
      return cloud.locks.run(line, seat, async () => {
        if (!cloud.holds(line, "seat", seat)) await this.registerName(line, seat);
        return take();
      });
    }
    return take();
  }

  /**
   * Registers `seat` on `line` with the control plane (5.0), for a claim or a rename followed.
   * A refusal (name_taken, not_allowed) is remembered for REFUSAL_MS, or until the line changes,
   * and answered again without asking (a guardrail: the adapter asks at every scan). Throws
   * ProtocolError: offline, name_taken, not_allowed, internal.
   */
  private async registerName(line: string, seat: string): Promise<void> {
    const cloud = this.cloudNames;
    if (cloud === null) return;
    const k = `${line}\u0000${seat}`;
    const refused = this.refused.get(k);
    const now = (this.o.now ?? Date.now)();
    if (refused !== undefined && now < refused.until) throw refused.error;
    try {
      await cloud.register(line, "seat", seat);
      this.refused.delete(k);
    } catch (err) {
      if (
        err instanceof ProtocolError &&
        (err.code === "name_taken" || err.code === "not_allowed")
      ) {
        this.refused.set(k, { until: now + REFUSAL_MS, error: err });
      }
      throw err;
    }
  }

  /** Lets the control plane's names be registered (process.ts, once the cloud link is made). */
  useCloudNames(cloud: AdapterCloudNames): void {
    this.cloudNames = cloud;
  }

  /**
   * A line's cache changed (a pull landing, a line joined): its names or rules may be another's
   * now, so a refusal remembered for it is asked again.
   */
  lineChanged(line: string): void {
    for (const k of [...this.refused.keys()]) {
      if (k.startsWith(`${line}\u0000`)) this.refused.delete(k);
    }
  }

  /** Names a session may not take by its name (4.2), or config.json invalid: not_allowed. */
  private mayTake(line: string, seat: string): void {
    if (this.policy.removed?.(line) === true) {
      throw new ProtocolError(
        "not_allowed",
        `the line ${line} was removed from this computer: a session's name does not make it again`,
      );
    }
    // 4.3: never a seat by the name system, source or person (0037, 0042). One named so from before
    // (its record still here) goes on working until it is released or unregistered.
    const later = seat === "source" || seat === "person";
    const kept = later && this.o.store.identities.seat(line, seat) !== null;
    if (isReservedSeatName(seat) && !kept) {
      throw new ProtocolError("not_allowed", RESERVED_SEAT_REASON);
    }
    const policy = this.policy;
    if (policy.hasAdmin(line, seat)) {
      throw new ProtocolError("not_allowed", `${seat} has management rights: it is not claimed`);
    }
    // A name under a wildcard seat of this device, declared nowhere plainly (4.2, 4.8): only the
    // wildcard seat makes it a seat, never a session by its name or by a rename.
    const config = this.o.config();
    if (
      config !== null &&
      config.wildcards.some((w) => w.line === line && wildcardMatches(w, seat)) &&
      !config.seats.some((s) => s.line === line && s.name === seat && s.wildcard === undefined)
    ) {
      throw new ProtocolError(
        "not_allowed",
        `${seat} falls under a wildcard seat of the local configuration: a session is not claimed for it`,
      );
    }
    if (!policy.isDeclared(line, seat) && !policy.nameAllowed(line, seat)) {
      throw new ProtocolError("not_allowed", `the rules do not allow the name ${seat} on ${line}`);
    }
    if (this.o.configInvalid?.() === true) {
      throw new ProtocolError("not_allowed", "the local configuration (config.json) is invalid");
    }
  }

  /**
   * As seat.register (4.14): never a declared seat, which has a queue and rights of its own, nor
   * one an operator registered.
   */
  private mayRegister(line: string, seat: string): void {
    const operators = this.o.store.identities.seat(line, seat)?.registeredBy === "operator";
    if (this.policy.isDeclared(line, seat) || operators) {
      throw new ProtocolError("not_allowed", `a session cannot register ${seat}`);
    }
  }

  /** The seat has a live instance, or a launch out. */
  private busy(line: string, seat: string): boolean {
    const current = this.o.store.identities.seat(line, seat)?.instance ?? null;
    const pending = this.o.store.identities.latestLaunch(line, seat);
    return (current !== null && current.ended === null) || pending?.state === "pending";
  }

  /**
   * A session becomes the seat's new instance by its name `<line>:<seat>` (4.2): recorded with
   * that name (it follows a rename), a claimed run log event and notice.
   */
  private newClaimed(
    host: string,
    line: string,
    seat: string,
    s: {
      sessionId: string;
      pid: number | null;
      hostEnv: HostEnv;
      caps: { push: Capabilities["push"]; confirms: boolean };
      /** Back in the seat it joined (4.2). */
      again?: boolean;
    },
  ): InstanceRecord {
    const identities = this.o.store.identities;
    const newLine = othersThan(line, this.knownLines?.() ?? [line]);
    this.beforeNewInstance(line, seat);
    const instance = identities.newInstance(
      line,
      seat,
      this.policy.isDeclared(line, seat) ? "declared" : "session",
      { push: s.caps.push, take: [], confirms: s.caps.confirms },
      { host, sessionId: s.sessionId, hostPid: s.pid, hostStart: null },
    );
    identities.setHost(instance.seq, { hostEnv: s.hostEnv });
    identities.setClaimedName(instance.seq, `${line}:${seat}`);
    this.instanceReplaced(line, seat, instance.instance);
    // The session may have been one detached before: it is a seat's again, not to be stopped.
    this.launcher?.release(s.sessionId);
    this.o.store.appendEvent({
      ts: new Date(this.now()).toISOString(),
      type: "claimed",
      line,
      seat,
      reason: `instance ${instance.instance}`,
    });
    // 4.13 as of !270: the session is told which seat it now is (a claimed notice).
    try {
      this.onClaimed?.(line, seat, {
        ...(s.again === true ? { again: true } : {}),
        ...(newLine === null ? {} : { newLine }),
      });
    } catch (error) {
      this.o.log?.(`claimed notice for ${seat} on ${line}: ${(error as Error).message}`);
    }
    this.rescan();
    return identities.instance(instance.seq) as InstanceRecord;
  }

  /** adapter.started (4.8, 4.14): the launch started as this session. */
  private started(ctx: RequestContext): unknown {
    const host = adapterHost(ctx.caller);
    const p = ctx.request.frame;
    const launch = text(p["launch"], "launch");
    const sessionId = text(p["session_id"], "session_id");
    const pid = hostPid(p["pid"], "pid", this.perBatch(host));
    const caps = this.pushCaps(p["capabilities"]);
    const hostId = p["host_id"] === undefined ? null : text(p["host_id"], "host_id");
    return this.bindStarted(
      host,
      launch,
      sessionId,
      pid,
      caps,
      this.launchEnv.get(launch)?.env ?? null,
      hostId,
    );
  }

  private bindStarted(
    host: string,
    launch: string,
    sessionId: string,
    pid: number | null,
    caps: { push: Capabilities["push"]; confirms: boolean },
    hostEnv: HostEnv | null,
    hostId: string | null,
  ): unknown {
    const launcher = this.requireLauncher();
    const record = this.o.store.identities.launch(launch);
    if (record === null) throw new ProtocolError("not_found", `no launch ${launch}`);
    this.checkKind(launch, host);
    const fresh = record.state !== "started";
    // A new instance only for a name registered there (4.14 as of !234): this launch fails.
    if (fresh) {
      notRegistered(this.o.store.identities, record.line, record.seat, this.o.upstream?.());
    }
    let bound: { instance: string };
    const started = () =>
      launcher.started({
        launch,
        host,
        session_id: sessionId,
        pid,
        // take comes from whoever takes (4.14): none until it reports.
        capabilities: { push: caps.push, take: [], confirms: caps.confirms },
      });
    try {
      // The new instance is starting from the moment it exists (4.7): nothing is pushed to it
      // before its adapter has reported it out of starting.
      bound =
        this.o.states === null
          ? started()
          : this.o.states.startingWhile(record.line, record.seat, started);
    } catch (err) {
      throw new ProtocolError("not_allowed", (err as Error).message);
    }
    // Bound (a late started for a superseded launch is refused above, touching nothing): what
    // the seat's earlier instance was handed and did not finish becomes unconfirmed.
    if (fresh) this.beforeNewInstance(record.line, record.seat);
    const instance = this.instanceOf(record.line, record.seat, bound.instance);
    if (instance !== null) {
      // Always an account environment on record: the mark of an instance its adapter serves.
      this.o.store.identities.setHost(instance.seq, {
        hostEnv: hostEnv ?? instance.hostEnv ?? {},
        ...(hostId === null ? {} : { hostId }),
      });
      this.instanceReplaced(record.line, record.seat, instance.instance);
      // 4.7: starting until its adapter reports a state.
      this.o.states?.starting(record.line, record.seat);
      // 4.6, 4.14: a host whose hook cannot hint at a session's start: the new instance is told
      // its seat by a claimed notice, once (not again when an adapter retries started).
      if (fresh && this.o.hintless?.(host) === true) {
        try {
          this.onClaimed?.(record.line, record.seat);
        } catch (error) {
          this.o.log?.(
            `claimed notice for ${record.seat} on ${record.line}: ${(error as Error).message}`,
          );
        }
      }
    }
    this.launchEnv.delete(launch);
    this.rescan();
    return { instance: bound.instance };
  }

  /** adapter.failed (4.8, 4.14). */
  /**
   * 4.14 adapter.quota: an account's quota, as the adapter read it (Antigravity's `agy usage`,
   * 4.11); kept under the account of `host_env`, checked where it is kept (one that does not
   * pass is unknown). An environment that is no account taken in is refused (not_found).
   */
  private quota(ctx: RequestContext): unknown {
    const host = adapterHost(ctx.caller);
    const p = ctx.request.frame;
    const hostEnv = p["host_env"];
    if (typeof hostEnv !== "object" || hostEnv === null || Array.isArray(hostEnv)) {
      throw new ProtocolError("bad_request", "host_env must be an object");
    }
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(hostEnv as Record<string, unknown>)) {
      if (typeof v !== "string")
        throw new ProtocolError("bad_request", `host_env.${k} must be a string`);
      env[k] = v;
    }
    if (p["quota"] === undefined) throw new ProtocolError("bad_request", "quota is required");
    if (this.o.quota === undefined) {
      throw new ProtocolError("not_allowed", "quotas are not kept by this local process");
    }
    if (!this.o.quota(host, env, p["quota"])) {
      throw new ProtocolError("not_found", `no ${host} account taken in has that environment`);
    }
    return null;
  }

  private failed(ctx: RequestContext): unknown {
    adapterHost(ctx.caller);
    const p = ctx.request.frame;
    const launch = text(p["launch"], "launch");
    const reason = text(p["reason"], "reason");
    // A class of failure (4.14, as of !265): a fixed syntax; another value, or none, is an
    // ordinary failure.
    const code =
      typeof p["code"] === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(p["code"]) ? p["code"] : null;
    this.checkKind(launch, adapterHost(ctx.caller));
    const sent = this.launchEnv.get(launch);
    if (code === "still_running" && sent?.resume != null) {
      const key = `${sent.host}\u0000${sent.resume}`;
      if (!this.awaited.has(key)) {
        this.awaited.set(key, { env: canonical(sent.env), seen: false, missed: 0 });
      }
    }
    this.requireLauncher().failed({ launch, reason, ...(code === null ? {} : { code }) });
    this.launchEnv.delete(launch);
    return null;
  }

  /** adapter.exited (4.8, 4.14): the instance's process is gone. */
  private exited(ctx: RequestContext): unknown {
    const host = adapterHost(ctx.caller);
    const p = ctx.request.frame;
    const line = p["line"];
    const seat = p["seat"];
    if (!isName(line) || !isName(seat)) throw bad("line and seat must be names");
    const name = text(p["instance"], "instance");
    const instance = this.instanceOf(line, seat, name);
    if (instance === null) throw new ProtocolError("not_found", `${seat} has no instance ${name}`);
    if (instance.host !== host) {
      throw new ProtocolError("not_allowed", `instance ${name} is not served by ${host}`);
    }
    if (instance.ended === null) {
      // Judged by a list read before its id changed: the adapter goes on with it.
      if (this.clearings.unproven(instance.seq)) {
        this.attached.get(host)?.stream.emit("assigned", this.ref(line, seat, instance));
        return null;
      }
      if (this.otherInProcess(host, instance) !== null) {
        this.holdSeat(line, seat, instance);
        return null;
      }
    }
    this.exit(line, seat, instance);
    this.clearings.ended(instance.seq);
    if (instance.sessionId !== null) this.joined.exited(host, instance.sessionId);
    return null;
  }

  /**
   * An instance exited: what was handed to it and has not finished becomes unconfirmed (4.14),
   * then it is ended, and the launcher hears of it.
   */
  private exit(line: string, seat: string, instance: InstanceRecord): void {
    // Exited already (an adapter retrying, or a report of an earlier instance, one detached
    // from its seat by a rebind): what the seat's current instance was handed is not this one's
    // to mark; the launcher still hears of it (a detached instance of ours has now exited).
    if (instance.ended !== null) {
      this.launcher?.exited({ line, seat, instance: instance.instance });
      return;
    }
    this.o.store.messaging.markUnconfirmed({ line, seat });
    this.o.store.identities.endInstance(instance.seq);
    this.missing.delete(instance.seq);
    this.launcher?.exited({ line, seat, instance: instance.instance });
    this.rescan();
  }

  /**
   * A seat is about to get a new instance: what its earlier one was handed and has not finished
   * becomes unconfirmed first (deliveries are kept by seat; the new instance's turns must not
   * finish them).
   */
  beforeNewInstance(line: string, seat: string): void {
    this.o.store.messaging.markUnconfirmed({ line, seat });
  }

  // ---- helpers ----

  /** Whether `host` declared per_batch: its sessions may be listed and claimed with no pid. */
  private perBatch(host: string): boolean {
    return perBatch(this.o.declarations.get(host));
  }

  /** A launch is its host kind's adapter's to report (a guardrail): not_allowed otherwise. */
  private checkKind(launch: string, host: string): void {
    const kind = this.o.store.launcher.launch(launch)?.kind;
    if (kind !== undefined && kind !== host) {
      throw new ProtocolError("not_allowed", `launch ${launch} is ${kind}'s, not ${host}'s`);
    }
  }

  private requireLauncher(): Launcher {
    if (this.launcher === null) throw new ProtocolError("internal", "no launcher");
    return this.launcher;
  }

  /** The capabilities an adapter reports in claim and started (4.14): push and confirms. */
  private pushCaps(value: unknown): { push: Capabilities["push"]; confirms: boolean } {
    const part = parseCapabilityParts(value, "capabilities");
    if (part.take !== undefined) {
      throw new ProtocolError("not_allowed", "an adapter cannot report capabilities.take");
    }
    return { push: part.push ?? [], confirms: part.confirms ?? false };
  }

  /** An instance of the seat (current or not) by its name, or null. */
  private instanceOf(line: string, seat: string, name: string): InstanceRecord | null {
    const m = /^\d+\.(\d+)$/.exec(name);
    if (m === null) return null;
    const seq = Number(m[1]);
    const instance = this.o.store.identities.instance(seq);
    if (instance === null || instance.instance !== name) return null;
    const owner = this.o.store.identities.instanceSeat(seq);
    return owner?.line === line && owner.seat === seat ? instance : null;
  }

  /** An instance as adapter events name it (4.14). */
  private ref(line: string, seat: string, instance: InstanceRecord): Record<string, unknown> {
    return {
      line,
      seat,
      instance: instance.instance,
      session_id: instance.sessionId,
      pid: instance.hostPid,
      host_env: instance.hostEnv ?? {},
    };
  }
}

/**
 * Whether a listed session is this instance: by what is known of it, its session id and pid,
 * either one when only one is (registered by a hint, or rebound by a pid before any list). For a
 * per_batch host by its session id alone (4.14): a pid recorded before the host declared so is
 * not compared.
 */
function listedAs(instance: InstanceRecord, s: ListedSession, perBatchHost = false): boolean {
  if (perBatchHost) return instance.sessionId !== null && instance.sessionId === s.session_id;
  if (instance.sessionId !== null && instance.sessionId !== s.session_id) return false;
  if (instance.hostPid !== null && instance.hostPid !== s.pid) return false;
  return instance.sessionId !== null || instance.hostPid !== null;
}

/** The host kind of an adapter caller; anyone else is refused. */
function adapterHost(caller: Caller): string {
  if (caller.kind !== "adapter") {
    throw new ProtocolError("not_allowed", "only an adapter can use this request");
  }
  return caller.host;
}

/** The most plugins of a host that are kept (guardrail). */
const PLUGINS_MAX = 50;

/** batolin's plugin as loaded in a host's process that runs (4.14 `host_plugins`). */
export interface HostPlugin {
  version: string;
  profile: string | null;
  home: string;
  refused: boolean;
  /** The host's process it is in, and when that was opened (Unix ms); null: not known. */
  pid: number | null;
  started_at: number | null;
}

const whole = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;

/** adapter.sessions `host_plugins` (4.14), optional: what is not of its shape is left out. */
function parsePlugins(value: unknown): HostPlugin[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, PLUGINS_MAX).flatMap((p: unknown) => {
    if (typeof p !== "object" || p === null) return [];
    const { version, profile, home, refused, pid, started_at } = p as Record<string, unknown>;
    if (typeof version !== "string" || typeof home !== "string") return [];
    return [
      {
        version,
        profile: typeof profile === "string" ? profile : null,
        home,
        refused: refused === true,
        pid: whole(pid),
        started_at: whole(started_at),
      },
    ];
  });
}

/** A listed session's `reply_blocked` (4.14): a value not known here still says that it is. */
function replyBlocked(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && /^[a-z_]{1,64}$/.test(value) ? value : "unknown";
}

/** The longest directory kept of a session. */
const CWD_MAX = 4096;

function parseSessions(value: unknown, perBatchHost: boolean): ListedSession[] {
  if (!Array.isArray(value)) throw bad("sessions must be an array");
  return value.map((v, i) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      throw bad(`sessions[${i}] must be an object`);
    }
    const o = v as Record<string, unknown>;
    return {
      session_id: text(o["session_id"], `sessions[${i}].session_id`),
      pid: hostPid(o["pid"], `sessions[${i}].pid`, perBatchHost),
      name: nullableText(o["name"], `sessions[${i}].name`),
      status: nullableText(o["status"], `sessions[${i}].status`),
      state: nullableText(o["state"], `sessions[${i}].state`),
      host_env: o["host_env"] === undefined ? {} : parseHostEnv(o["host_env"]),
      host_id: o["host_id"] === undefined ? null : text(o["host_id"], `sessions[${i}].host_id`),
      cwd: typeof o["cwd"] === "string" && o["cwd"] !== "" ? o["cwd"].slice(0, CWD_MAX) : null,
      may_be_open: o["may_be_open"] === true,
      reply_blocked: replyBlocked(o["reply_blocked"]),
    };
  });
}

/** adapter.sessions `listed` (4.14): required, the environments listed this time. */
/** The most `session_processes` one report may hold, and a host may have known (4.14, initial). */
const SESSION_PROCESSES_MAX = 64;

/** One of `session_processes` (4.14); `started_at` null from an adapter that does not say. */
interface ReportedProcess {
  pid: number;
  started_at: number | null;
  /** The ids of all the sessions in it now; none when they are not known, or too many. */
  sessions: string[];
}

/** A process known to run a host's sessions, until it ends. */
interface RunningProcess {
  start: ProcessStart | null;
  sessions: string[];
}

/** Up to how many sessions of one process are told (4.14, initial value): past it, not known. */
const PROCESS_SESSIONS_MAX = 64;

/** `session_processes` (4.14): `[{pid, started_at?, sessions?}]`, optional. */
function parseProcesses(value: unknown): ReportedProcess[] {
  if (value === undefined) return [];
  const field = "session_processes";
  if (!Array.isArray(value) || value.length > SESSION_PROCESSES_MAX) {
    throw bad(`${field} must be an array of at most ${SESSION_PROCESSES_MAX}`);
  }
  return value.map((v: unknown) => {
    const pid = typeof v === "object" && v !== null ? (v as { pid?: unknown }).pid : undefined;
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1) {
      throw bad(`${field} must hold {pid}, a process id`);
    }
    const at = (v as { started_at?: unknown }).started_at;
    if (at !== undefined && !Number.isSafeInteger(at)) {
      throw bad(`${field}'s started_at must be a time in Unix milliseconds`);
    }
    const ids = (v as { sessions?: unknown }).sessions ?? [];
    if (!Array.isArray(ids) || ids.some((s) => typeof s !== "string" || s.length > 200)) {
      throw bad(`${field}'s sessions must be an array of session ids`);
    }
    return {
      pid,
      started_at: (at as number | undefined) ?? null,
      sessions: ids.length > PROCESS_SESSIONS_MAX ? [] : (ids as string[]),
    };
  });
}

function parseListed(value: unknown): HostEnv[] {
  if (!Array.isArray(value)) throw bad("listed must be an array of host_env objects");
  return value.map((v) => parseHostEnv(v));
}

function parseHostEnv(value: unknown): HostEnv {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw bad("host_env must be an object of strings");
  }
  const out: HostEnv = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "string") throw bad("host_env must be an object of strings");
    out[k] = v;
  }
  return out;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value === "") throw bad(`${field} must be a non-empty string`);
  return value;
}

function nullableText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw bad(`${field} must be a string or null`);
  return value;
}

/**
 * A session's pid (4.14): a positive integer; also null from a per_batch host, whose conversation
 * may have no process now. Any other host must give one.
 */
function hostPid(value: unknown, field: string, perBatchHost: boolean): number | null {
  if (value === null && perBatchHost) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw bad(
      perBatchHost
        ? `${field} must be a positive integer, or null`
        : `${field} must be a positive integer`,
    );
  }
  return value;
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

/**
 * On a line on the cloud, a name this device does not hold there gets no instance (4.14
 * `from` as of !234): not_registered, before anything is done.
 */
/**
 * How long a refused registration (name_taken, not_allowed) is answered again without asking
 * the control plane (initial value; a guardrail, 4.2): the adapter claims at every scan.
 */
export const REFUSAL_MS = 30_000;

/** What claims and renames need of the control plane's names (cloud/names.ts CloudNames). */
export type AdapterCloudNames = Pick<
  NamesPort,
  "isJoined" | "holds" | "named" | "register" | "locks"
>;

/** For so many lists one of a seat's name that is not claimed again still goes first. */
const NAMED_WAITS_LISTS = 2;

/** How an instance that joined came to its seat (4.2): no rename moves it (0057). */
const BECAME = { session: "registered", operator: "rebound" } as const;

function notRegistered(
  identities: Identities,
  line: string,
  seat: string,
  upstream: Upstream = "the cloud",
): void {
  if (identities.holderOf(line, seat) === null) {
    throw new ProtocolError(
      "not_registered",
      `${seat} is not registered on line ${line}, which is on ${upstream}; it has no instance yet`,
    );
  }
}
