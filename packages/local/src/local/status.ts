// The seats' and sources' state objects (specification 4.7, 4.14 "状态对象") and the requests
// that read them: status.get, status.follow and seat.wait; and the `$sys.seat` notices sent when
// a seat's state changes (4.6, 4.7).
//
// A seat's state comes from States (synthesized from reports, 4.11) while it has an instance;
// `stopped` without one (or, for a seat without a host session, while it has no live instance);
// `failed` while the launcher holds it failed. A source is `connected` while a connection is
// identified by its credential, else `disconnected` (so after a restart, until one is).
//
// Each seat and source keeps a short history of its states (STATUS_HISTORY_MAX changes,
// STATUS_HISTORY_MS): seat.wait's `after` compares the states from the moment a turn started
// after the message was handed over (4.14 "结束"'s rule; on a host that can confirm, once it is
// confirmed too), so "send one and wait until it is done" does not return before the message has
// entered a turn. The history is in memory: after a restart it starts again.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isCanonicalUlid, isName } from "@fluxvita/batolin-protocol/names.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { type LauncherView, launcherForOthers } from "../launcher/view.ts";
import type { SeatClosed } from "../protocol/closed.ts";
import { type DescribedBy, NOT_DESCRIBED } from "../protocol/description.ts";
import type { Capabilities } from "../protocol/hello.ts";
import { accountDir } from "./accounts.ts";
import type { Asks, AsksOf } from "./asks.ts";
import type { Conn, RequestContext, Stream, StreamHandler } from "./connections.ts";
import type { BatchesFull } from "./delivery.ts";
import type { HoursGate } from "./hours.ts";
import { resolveMessageId } from "./message-ids.ts";
import { waitsFor } from "./messages.ts";
import type { OpenedTo } from "./opened-to.ts";
import type { RulesState } from "./rules-store.ts";
import type { SeatSignals } from "./signals.ts";
import type { Attention, HostNote, SeatState, States } from "./states.ts";
import type { InstanceRecord, SeatRecord } from "./store/identities.ts";
import type { Store } from "./store/store.ts";
import type { UsageLeft, UsageLimits } from "./usage.ts";

/**
 * A host id that can go into a command line as one word (4.14 `attach`): never read as an option
 * (no - first).
 */
const HOST_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

/** Whether a host id may be put into an attach command (exported for tests). */
export function hostIdWord(id: string): boolean {
  return HOST_ID.test(id);
}

/** seat.wait's history: at most this many state changes per seat (4.14, initial value). */
export const STATUS_HISTORY_MAX = 64;
/** seat.wait's history: at most this long (4.14, initial value). */
export const STATUS_HISTORY_MS = 60 * 60 * 1000;

/** The states of 4.7, as `until` may name them. */
export const SEAT_STATES: ReadonlySet<string> = new Set([
  "starting",
  "idle",
  "working",
  "blocked",
  "running",
  "stopped",
  "failed",
  "unknown",
]);
const HOUR_MS = 60 * 60 * 1000;
/** A source's states (4.14 "状态对象"). */
const SOURCE_STATES: ReadonlySet<string> = new Set(["connected", "disconnected"]);
/** The launcher's codes that mark a seat failed (4.8, 4.15). */
const FAILED_CODES: ReadonlySet<string> = new Set([
  "too_many_restarts",
  "requires_missing",
  "host_settings_invalid",
  "account_not_taken_in",
  "host_untrusted",
]);

/** A seat's state object (4.14 "状态对象"). */
export interface SeatStatus {
  line: string;
  seat: string;
  state: SeatState;
  since: string;
  instance: string | null;
  host: string | null;
  session_id: string | null;
  last_active: string | null;
  capabilities: Capabilities | null;
  undelivered: number;
  unconfirmed: number;
  /** Messages stopped at `failed`: they could not be put into its session (4.14). */
  failed_deliveries: number;
  /** What is left of the usage limits (4.10). */
  usage: UsageLeft[];
  /**
   * Whose it is (4.14 `user`): the stable identifier of its user, on a line on the cloud only; null
   * when it is not known, and on a line of this computer's alone. Compared with local.status's
   * `user`, never told from the seat's name.
   */
  user?: string | null;
  /**
   * The seat's name and description (0057), and who wrote each last; null for none. To every
   * caller here and the same user's other devices, never to a collaborator's.
   */
  title: string | null;
  about: string | null;
  title_by: DescribedBy | null;
  about_by: DescribedBy | null;
  waiting_for: string | null;
  /** It takes no work for now (0061): until when, and whose messages wait; null while it does. */
  closed: SeatClosed | null;
  /**
   * The error that ended its last turn, while it is blocked on that (4.16), or null. This computer's
   * seats only: not sent to a cloud or a hub, and null for another device's seat.
   */
  attention: Attention | null;
  /** 4.14 `waits_for`: messages wait here until somebody writes in the session; absent: none do. */
  waits_for?: "first_words";
  /** Unclaimed sessions of the same name (4.2). */
  /** `pid` is null for a per_batch host's conversation with no process now (4.14). */
  same_name: { session_id: string; pid: number | null; name: string | null }[];
  /** Its instance's session name when it does not match the seat (4.2, 4.14), or null. */
  name_mismatch: string | null;
  /**
   * Whether the seat goes with its session's name (4.2): true when claimed by that, false when the
   * session joined or was given the seat; null for any other, or none.
   */
  follows_name: boolean | null;
  /**
   * Why its session cannot answer (4.14): the host's sandbox keeps it from batolin, or `no_tool`, a
   * dsh session without batolin's tool; null otherwise, and when it is not known here (another
   * device's).
   */
  reply_blocked: string | null;
  /** Its host's adapter does not find its session: its messages wait (4.14). Absent when it does. */
  session_not_found?: true;
  /** Its batches not finished, once at the limit and nothing more is pushed (4.14), or null. */
  batches_full: BatchesFull | null;
  /** What its adapter notes of its host at work, for a person to know (4.14); null for nothing. */
  host_note: HostNote | null;
  launcher: LauncherView | null;
  /** How to open it the host's own way (4.14 `open`): only an instance batolin started. */
  open: { argv: string[]; env: Record<string, string> } | null;
  /**
   * Operators only (status.get, status.follow; never to a seat or a source, nor to the cloud):
   * the session name its host reports for the live instance, and the instance's account (its
   * configuration directory, as local.status's config_dir), null when not known (4.14).
   */
  session_name?: string | null;
  account?: string | null;
  /**
   * Operators only, as session_name: how to enter the running session the host's own way (4.14
   * `attach`), for any instance here with a host id its adapter's attach_command can take.
   */
  attach?: { argv: string[]; env: Record<string, string> } | null;
  /**
   * Operators of this device only, and never over a hub (decision 0065): whether the session asks a
   * person before it runs commands, and the permission mode its host tells of; null for not known,
   * and for a seat on another device.
   */
  asks?: Asks | null;
  mode?: string | null;
  /**
   * The same: why nothing is pushed to its session, which waits for a turn of its own then:
   * `skips_confirmation` (4.11); null when that is not so.
   */
  push_off?: "skips_confirmation" | null;
  /** The same: which other users it is open to; null when that is not known. */
  opened_to?: OpenedTo[] | null;
  /**
   * The opaque identifier of the account the instance runs in, and its display name (4.13,
   * accounts.json), null when it is in none taken in (or on another device). Added as the
   * object goes to its caller; to every caller here (this user's), never its path.
   */
  account_ref?: string | null;
  account_label?: string | null;
  /**
   * What a manager decides on whether to switch or hand over a session (4.7, 0033): its live
   * instance's question, context and background, and its account's quota level; each unknown
   * when not read. Added as the object goes to its caller.
   */
  signals?: SeatSignals;
}

/** Every signal unknown (4.7): nothing read here (no live instance, or not wired). */
const UNREAD_SIGNALS: SeatSignals = {
  question: null,
  context: { state: "unknown", reason: "not_read" },
  background: { state: "unknown", reason: "not_read" },
  quota_level: "unknown",
};

/** A source's state object (4.14 "状态对象"): `seat` is the source's name. */
export interface SourceStatus {
  line: string;
  seat: string;
  state: "connected" | "disconnected";
  since: string;
  usage: UsageLeft[];
}

export type StatusObject = SeatStatus | SourceStatus;

/** What a `$sys.seat` notice says (4.6): the state and the launcher's account. */
export interface SeatNotice {
  line: string;
  seat: string;
  state: SeatState;
  launcher: LauncherView | null;
}

export interface StatusOptions {
  store: Store;
  states: States;
  /** Whether a seat has a live instance (Callers.live). */
  live: (seat: SeatRecord) => Promise<boolean>;
  /** The usage limits, for what is left of them (4.14 `usage`). */
  usage?: Pick<UsageLimits, "seatLeft" | "sourceLeft">;
  /** Whether a connection is identified as this seat or source (Callers.connected). */
  connected: (kind: "seat" | "source", line: string, name: string) => boolean;
  /** The launcher's account of a seat (Launcher.view); null without a launcher. */
  launcher: (line: string, seat: string) => LauncherView | null;
  /** The seats the local configuration declares on a line. */
  declared: (line: string) => string[];
  /** The lines the local configuration declares seats on. */
  declaredLines?: () => string[];
  /** The lines with a directory under lines/ (4.15): they exist without seats too. */
  lineDirs?: () => string[];
  /** The lines this device takes part in on the control plane (cloud.lines, 4.15 "列出的 line"). */
  joinedLines?: () => readonly string[];
  /** A line's name and description (0058), as this computer shows them. */
  lineDescribed?: (line: string) => {
    title: string | null;
    about: string | null;
    pending: boolean;
  };
  /** A line's rules, for line.list (RulesStore.state); `ok` since never when absent. */
  rulesState?: (line: string) => RulesState;
  /** Same-name sessions an adapter could not claim for the seat (Adapters.sameName). */
  sameName?: (
    line: string,
    seat: string,
  ) => { session_id: string; pid: number | null; name: string | null }[];
  /** Why the seat's sessions cannot answer (4.14): its instance's mode, or its declaration's. */
  replyBlocked?: (line: string, seat: string, instance: string | null) => string | null;
  /** The session name its host lists for its live instance (Adapters.sessionName). */
  sessionName?: (line: string, seat: string) => string | null;
  /** A seat's signals: its live instance's (by seq, or null) and its account's (4.7). */
  signalsOf?: (instance: number | null, accountRef: string | null) => SeatSignals;
  /** The identifier and display name of the account of `host` with `hostEnv` (accounts.json). */
  accountOf?: (
    host: string,
    hostEnv: Record<string, string>,
  ) => { account_ref: string; label: string } | null;
  /** The session name of its instance when it does not match the seat (Adapters.nameMismatch). */
  nameMismatch?: (line: string, seat: string) => string | null;
  /** Whether the seat goes with its session's name (Adapters.followsName). */
  followsName?: (line: string, seat: string) => boolean | null;
  /** Whether the seat's session asks before it runs commands (asks.ts). */
  asks?: (line: string, seat: string) => AsksOf;
  /** Whom the seat is open to (opened-to.ts). */
  openedTo?: (line: string, seat: string) => OpenedTo[] | null;
  /** Whether its adapter does not find its session (Adapters.sessionNotFound). */
  sessionNotFound?: (line: string, seat: string) => boolean;
  /** Its unfinished batches when at the limit (Delivery.batchesFull). */
  batchesFull?: (line: string, seat: string) => BatchesFull | null;
  /** The `open_command` its adapter declared for a host kind (4.14), or null. */
  openCommand?: (host: string) => readonly string[] | null;
  /** The `attach_command` its adapter declared for a host kind (4.14), or null. */
  attachCommand?: (host: string) => readonly string[] | null;
  /** Sends a `$sys.seat` notice to the seats subscribed to it. */
  notify?: (n: SeatNotice) => void;
  /** Told of each change of a state object followers hear of, as reportedSeat gives it (5.10). */
  changed?: (object: StatusObject) => void;
  /** Whose the seats on a line are, as this device last heard (4.14 `user`). */
  users?: {
    /** This device's user, on the hub that has `line`; null on none. */
    self(line: string): string | null;
    /** Of a seat another device holds; null when it is not said. */
    of(line: string, seat: string): string | null;
  };
  /** Seats on other devices on lines on the cloud (5.10, cloud/status-link.ts). */
  remote?: {
    isRemote(line: string, seat: string): boolean;
    get(line: string, seat: string): Promise<unknown>;
    /**
     * Every name of other devices on a line on the cloud this user sees, with its state as far
     * as it can be had (status.get without a seat, 4.14); none for a line not taken part in.
     */
    list?(line: string): Promise<readonly { seat: string }[]>;
    /** Follows a remote seat (one cloud stream shared); what stops following. */
    follow(
      line: string,
      seat: string,
      listener: { state(object: unknown): void; end(reason: string): void },
    ): Promise<() => void>;
    wait(
      line: string,
      seat: string,
      until: ReadonlySet<string>,
      timeoutMs: number | undefined,
      signal: AbortSignal,
    ): Promise<unknown>;
    /**
     * For a whole-line status.follow (4.14): the names of other devices on a line on the cloud
     * this user may see (the cache's), or null when the line is not one taken part in. Without
     * it, a whole-line follow has only this device's names.
     */
    names?(line: string): { kind: "seat" | "source"; name: string; holder: number }[] | null;
    /** Watches a remote seat within the internal budget (5.10); what stops watching. */
    watch?(
      line: string,
      seat: string,
      watcher: { state(object: unknown): void; unknown(): void },
    ): () => void;
    /** The latest state of a remote seat followed now, or null. */
    latest?(line: string, seat: string): unknown;
  };
  /** The hours without work (0061), and whether the owner's own seats wait then too. */
  hours?: Pick<HoursGate, "of" | "holds">;
  ownSeatsWait?: () => boolean;
  now?: () => number;
  /** Tests only: in place of SIGNALS_EVENT_MS. */
  signalsEventMs?: number;
}

interface Entry {
  ts: number;
  state: string;
}

/** What is known of one seat or source. */
interface Known {
  kind: "seat" | "source";
  line: string;
  name: string;
  /** The last object computed. */
  object: StatusObject | null;
  /** What status.follow last sent of it (state, waiting_for, instance, capabilities, launcher). */
  followed: string | null;
  /** What the last `$sys.seat` notice said of it (state and launcher code), or its baseline. */
  noticed: string | null;
  /** The state and since this module decided (stopped, failed, a source's), when not States'. */
  own: { state: string; since: number } | null;
  history: Entry[];
  /** The latest time of a step pruned from the history (-Infinity while none was). */
  prunedTo: number;
  /** Computations in order: one at a time per seat. */
  chain: Promise<void>;
  followers: Set<(object: StatusObject) => void>;
  waiters: Set<() => void>;
  /**
   * The signals someone was given last (4.14): the last event's, and those of each first value
   * given since. A change is one against any of them.
   */
  given: SeatSignals[];
  /** Runs for SIGNALS_EVENT_MS after an event for signals alone: no other meanwhile. */
  resting: NodeJS.Timeout | null;
}

/** An event for a change of context or background alone: at most this often per seat (4.14). */
export const SIGNALS_EVENT_MS = 10_000;
/** The points of context use that count as a change, and from where on one does (4.14). */
const CONTEXT_STEP = 5;
const CONTEXT_FULL = 80;
/** Token delta that counts as a change when only `used_tokens` is known (no window size). */
const CONTEXT_TOKENS_STEP = 5_000;

/**
 * Whether the signals `now` are to be told to one who was given `was` (4.14): `now`, a question
 * or the quota level; `later`, context or background, at most every SIGNALS_EVENT_MS; or null.
 * When they were read (observed_at) does not count.
 */
export function signalsMoved(was: SeatSignals, now: SeatSignals): "now" | "later" | null {
  if (was.quota_level !== now.quota_level) return "now";
  if (JSON.stringify(was.question) !== JSON.stringify(now.question)) return "now";
  const [c, d] = [was.context, now.context];
  if (c.state !== d.state) return "later";
  if (c.state === "known" && d.state === "known") {
    if (c.window_tokens !== d.window_tokens) return "later";
    const step = Math.max(c.used_percent, d.used_percent) >= CONTEXT_FULL ? 1 : CONTEXT_STEP;
    // The percentages may be fractions: 47.1 - 42.1 is a little under 5.
    if (Math.abs(c.used_percent - d.used_percent) >= step - 1e-9) return "later";
  } else if (c.state === "unknown" && d.state === "unknown") {
    if ((c.used_tokens === undefined) !== (d.used_tokens === undefined)) return "later";
    if (
      c.used_tokens !== undefined &&
      d.used_tokens !== undefined &&
      Math.abs(c.used_tokens - d.used_tokens) >= CONTEXT_TOKENS_STEP
    ) {
      return "later";
    }
  }
  const [b, e] = [was.background, now.background];
  if (b.state !== e.state) return "later";
  if (b.state === "known" && e.state === "known") {
    const kinds = ["shell", "subagent", "other"] as const;
    if (b.count !== e.count || kinds.some((t) => b.by_type[t] !== e.by_type[t])) return "later";
  }
  return null;
}

type Reader = Extract<Caller, { kind: "seat" | "unclaimed" | "operator" }>;

/** A name on a line, with the generation it has been there since (released and back: another). */
interface Named {
  k: Known;
  gen: number;
}

/**
 * A status.follow without `seats` (4.14): every seat and source on its line, those that appear
 * later included. `names` is what it has given the current value of and not said gone since.
 * Its work (the first values, a resend after lost, a change of the names) goes one at a time.
 */
interface LineFollow {
  line: string;
  stream: Stream;
  names: Map<string, Named>;
  /** The names of other devices it follows (a line on the cloud, 5.10). */
  remote: Map<string, RemoteName>;
  emit: (object: StatusObject) => void;
  /** How a state object goes to this follow's caller (Status.shownTo). */
  shown: (object: StatusObject) => StatusObject;
  chain: Promise<void>;
}

/** A name of another device a whole-line follow has given and not said gone since. */
interface RemoteName {
  kind: "seat" | "source";
  /** Its holder code (5.0): another one is the name released and registered again. */
  holder: number;
  /** The last object given of it. */
  last: unknown;
  /** Whose it was then. */
  user: string | null;
  /** Stops watching it (a seat); null for a source. */
  unwatch: (() => void) | null;
}

/** A name of another device as the cache has it: its kind and holder code. */
interface RemoteKey {
  kind: "seat" | "source";
  holder: number;
}

/** Whether the cache's name is still the one a follow gives (the same kind and holder code). */
function sameRemote(now: RemoteKey | undefined, r: RemoteName): boolean {
  return now !== undefined && now.kind === r.kind && now.holder === r.holder;
}

/** A seat on another device not followed now, or a source on one (4.14): unknown, all null. */
function unknownObject(line: string, seat: string, kind: "seat" | "source"): unknown {
  if (kind === "source") return { line, seat, state: "unknown", since: null, usage: null };
  return {
    line,
    seat,
    state: "unknown",
    since: null,
    instance: null,
    host: null,
    session_id: null,
    last_active: null,
    capabilities: null,
    undelivered: null,
    unconfirmed: null,
    failed_deliveries: null,
    usage: null,
    ...NOT_DESCRIBED,
    waiting_for: null,
    closed: null,
    attention: null,
    same_name: null,
    name_mismatch: null,
    follows_name: null,
    reply_blocked: null,
    batches_full: null,
    host_note: null,
    launcher: null,
    open: null,
  };
}

const key = (line: string, name: string) => `${line}\u0000${name}`;
const iso = (ms: number) => new Date(ms).toISOString();

export class Status {
  private readonly o: StatusOptions;
  private readonly now: () => number;
  private readonly startedAt: number;
  private readonly known = new Map<string, Known>();
  private readonly lastLauncher = new Map<string, string>();
  private readonly unsubscribe: (() => void)[] = [];
  /** seat.wait's handlers for each connection closing, and the one listener per connection. */
  private readonly closeHandlers = new Map<Conn, Set<() => void>>();
  private readonly closeListeners = new Map<Conn, () => void>();
  /** The status.follow streams following a whole line. */
  private readonly lineFollows = new Set<LineFollow>();
  /** Lines whose names may have changed, looked at once the current work is done. */
  private readonly namesDirty = new Set<string>();
  /**
   * Each name's generation: one more each time it is seen gone (a seat unregistered and not
   * declared), so that a name released and registered again between two looks is told gone,
   * then there again (4.14).
   */
  private readonly gens = new Map<string, number>();
  private stopped = false;

  constructor(options: StatusOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    const store = options.store;
    this.unsubscribe.push(
      options.states.onChange((v) => this.touch("seat", v.line, v.seat, true)),
      options.states.onReport((line, seat) => this.touch("seat", line, seat)),
      store.identities.onSeatChange((line, seat) => this.touch("seat", line, seat)),
      store.onEvent((e) => {
        if (e.line !== undefined && e.seat !== undefined) this.touch("seat", e.line, e.seat);
      }),
      store.identities.onSourceAdded((line) => this.namesChanged(line)),
    );
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["status.get", (ctx) => this.get(ctx)],
      ["line.list", (ctx) => this.lineList(ctx)],
      ["seat.wait", (ctx) => this.wait(ctx)],
    ];
  }

  streams(): [string, StreamHandler][] {
    return [
      ["status.follow", { policy: "lossy", open: (ctx, stream) => this.follow(ctx, stream) }],
    ];
  }

  /**
   * A seat's or source's state may have changed (a connection identified as it came or went,
   * its instance changed): computes it again; followers hear of a change.
   */
  touch(kind: "seat" | "source", line: string, name: string, stateChanged = false): void {
    if (this.stopped) return;
    // Run log events name a source in `seat` too: they are not a seat's.
    if (this.known.get(key(line, name))?.kind === "source" && kind === "seat") return;
    const k = this.knownOf(kind, line, name);
    k.chain = k.chain.then(() => this.recompute(k, stateChanged)).catch(() => {});
    // A seat gone from the line (unregistered, not declared): a later one of that name is new.
    if (
      kind === "seat" &&
      this.o.store.identities.seat(line, name) === null &&
      !this.o.declared(line).includes(name)
    ) {
      const g = key(line, name);
      this.gens.set(g, (this.gens.get(g) ?? 0) + 1);
    }
    // A seat registered or unregistered, a source registering: the line's names may change.
    this.namesChanged(line);
  }

  /** Waiters check `k` again (a delivery's stage or turn start may have changed). */
  private poke(k: Known): void {
    for (const w of [...k.waiters]) w();
  }

  /** A person took these out of the queue of `seat` (queue.drop): waits after one end with that. */
  takenOut(line: string, seat: string, ids: readonly string[]): void {
    this.goneFrom(line, seat, new Map(ids.map((id) => [id, "taken_out"])));
  }

  /** Messages dropped with a seat let go, or taken out, by line, seat and id: a wait on one says so. */
  private readonly dropped = new Map<
    string,
    "delivery_failed" | "delivery_unconfirmed" | "taken_out"
  >();

  /**
   * What becomes of the messages to `seat`, being let go (5.0): waits after one never handed to it
   * end with delivery_failed, after one that may be in its session with delivery_unconfirmed.
   * Before the seat goes.
   */
  letGo(line: string, seat: string, left: { never: readonly string[]; maybe: readonly string[] }) {
    this.goneFrom(
      line,
      seat,
      new Map([
        ...left.never.map((id) => [id, "delivery_failed"] as const),
        ...left.maybe.map((id) => [id, "delivery_unconfirmed"] as const),
      ]),
    );
  }

  private goneFrom(
    line: string,
    seat: string,
    ids: ReadonlyMap<string, "delivery_failed" | "delivery_unconfirmed" | "taken_out">,
  ): void {
    for (const [id, how] of ids) this.dropped.set(`${key(line, seat)}\0${id}`, how);
    // Only to answer the waits there are and those just coming: not kept without end.
    for (const old of this.dropped.keys()) {
      if (this.dropped.size <= 1000) break;
      this.dropped.delete(old);
    }
    this.poke(this.knownOf("seat", line, seat));
  }

  /**
   * The quota level of the account `accountRef` changed (4.7 `quota_level`): the signals of the
   * seats whose live instance here runs in it.
   */
  quotaLevelChanged(accountRef: string): void {
    if (this.stopped) return;
    const { identities } = this.o.store;
    for (const line of this.lines()) {
      for (const seat of this.seatNames(line)) {
        const i = identities.seat(line, seat)?.instance;
        if (i == null || i.ended !== null || i.host === null || i.hostEnv === null) continue;
        if (this.o.accountOf?.(i.host, i.hostEnv)?.account_ref !== accountRef) continue;
        this.signalsChanged(line, seat);
      }
    }
  }

  /**
   * A seat's signals may have changed, its state not (4.14): followers and the reporter are given
   * its object when signalsMoved says so. Nothing else is told: no notice, no waiter.
   */
  signalsChanged(line: string, seat: string): void {
    if (this.stopped) return;
    const k = this.knownOf("seat", line, seat);
    k.chain = k.chain.then(() => this.tellSignals(k)).catch(() => {});
  }

  private async tellSignals(k: Known): Promise<void> {
    const now = this.signalsNow(k);
    if (now === null || this.stopped) return;
    const moved = k.given.map((was) => signalsMoved(was, now));
    const atOnce = moved.includes("now");
    // While resting, looked at again at its end, against the values of then.
    if (!atOnce && (k.resting !== null || !moved.includes("later"))) return;
    const object = await this.compute(k, true);
    if (object === null || this.stopped) return;
    if (!atOnce) {
      k.resting = setTimeout(() => {
        k.resting = null;
        this.signalsChanged(k.line, k.name);
      }, this.o.signalsEventMs ?? SIGNALS_EVENT_MS);
      k.resting.unref();
    }
    this.tell(k, object);
  }

  /** The signals `k`'s object would be given with now; null for a source, or none known. */
  private signalsNow(k: Known): SeatSignals | null {
    if (k.object === null || !("instance" in k.object)) return null;
    return (this.asReported(k.object) as SeatStatus).signals ?? null;
  }

  /** Whose `seat` is (4.14 `user`): one here this device's user's, registered yet or not. */
  private userOf(line: string, seat: string): string | null {
    const { users, remote, store, declared } = this.o;
    if (users === undefined) return null;
    const here = store.identities.seat(line, seat) !== null || declared(line).includes(seat);
    return here && remote?.isRemote(line, seat) !== true ? users.self(line) : users.of(line, seat);
  }

  /** `line`'s users may have changed (pulled, joined, left): its seats followed look again. */
  usersChanged(line: string): void {
    if (this.stopped) return;
    for (const k of this.known.values()) {
      if (k.line !== line || k.kind !== "seat" || k.object === null) continue;
      const was = (k.object as SeatStatus).user ?? null;
      if (was !== this.userOf(line, k.name)) this.touch("seat", line, k.name);
    }
    this.namesChanged(line);
  }

  /** `k`'s object was given to one follower, or to the reporter: a change is one to it too. */
  private gave(k: Known): void {
    const now = this.signalsNow(k);
    if (now === null) return;
    // Those read at another time only are the same: a list no longer than the values are many.
    const said = (s: SeatSignals) =>
      JSON.stringify(s, (name, v) => (name === "observed_at" ? undefined : v));
    if (!k.given.some((was) => said(was) === said(now))) k.given.push(now);
  }

  /** Gives `object` to `k`'s followers and the reporter; its signals count anew from here. */
  private tell(k: Known, object: StatusObject): void {
    const now = this.signalsNow(k);
    k.given = now === null ? [] : [now];
    for (const f of [...k.followers]) f(object);
    try {
      this.o.changed?.(this.asReported(object));
    } catch {
      // The reporter's failure does not hold back the notices and waiters.
    }
  }

  /** The launcher planned: seats whose account changed are computed again. */
  launcherPlanned(): void {
    if (this.stopped) return;
    // The local configuration may declare other seats now (4.14 status.follow of a line).
    for (const f of this.lineFollows) this.namesChanged(f.line);
    for (const line of this.lines()) {
      for (const seat of this.seatNames(line)) {
        const view = JSON.stringify(this.o.launcher(line, seat));
        const k = key(line, seat);
        const before = this.lastLauncher.get(k);
        this.lastLauncher.set(k, view);
        if (before !== undefined && before !== view) this.touch("seat", line, seat);
      }
    }
  }

  /** The current state of a seat, for a `$sys.seat` notice to a new subscriber; null if none. */
  async notice(line: string, seat: string): Promise<SeatNotice | null> {
    const object = await this.current(this.knownOf("seat", line, seat));
    if (object === null || !("instance" in object)) return null;
    return { line, seat, state: object.state, launcher: object.launcher };
  }

  /**
   * Every seat name on a line that is this device's, registered or declared. Not one another
   * device holds there (5.10): a record of it from before, or a declaration its name was refused
   * for, says nothing of the seat; its own device does.
   */
  seatNames(line: string): string[] {
    const names = new Set([...this.o.store.identities.seatsOf(line), ...this.o.declared(line)]);
    return [...names].filter((s) => this.o.remote?.isRemote(line, s) !== true).sort();
  }

  stop(): void {
    this.stopped = true;
    // Their remote seats unwatched now, while the store is open: the connections close later,
    // after it (LocalProcess.stop), and an unwatch then would read the closed cache.
    for (const f of this.lineFollows) {
      for (const r of f.remote.values()) r.unwatch?.();
      f.remote.clear();
    }
    this.lineFollows.clear();
    for (const u of this.unsubscribe.splice(0)) u();
    for (const k of this.known.values()) {
      if (k.resting !== null) clearTimeout(k.resting);
      k.resting = null;
      for (const w of [...k.waiters]) w();
    }
  }

  // ---- computing ----

  private knownOf(kind: "seat" | "source", line: string, name: string): Known {
    const k = key(line, name);
    let known = this.known.get(k);
    if (known === undefined || known.kind !== kind) {
      known = {
        kind,
        line,
        name,
        object: null,
        followed: null,
        noticed: null,
        own: null,
        history: [],
        prunedTo: Number.NEGATIVE_INFINITY,
        chain: Promise.resolve(),
        given: [],
        resting: null,
        followers: known?.followers ?? new Set(),
        waiters: known?.waiters ?? new Set(),
      };
      this.known.set(k, known);
    }
    return known;
  }

  /**
   * After a change: followers get the object if what they follow changed since the last event
   * sent (only here: reads compute too, and must not hide a change from them); `$sys.seat` if
   * its state or launcher code changed; waiters check again.
   */
  private async recompute(k: Known, stateChanged: boolean): Promise<void> {
    const hadNotice = k.noticed;
    const object = await this.compute(k, false);
    if (object !== null) {
      const followed = followSignature(object);
      if (followed !== k.followed) {
        k.followed = followed;
        this.tell(k, object);
      }
    }
    if (object !== null && "instance" in object) {
      const noticed = noticeSignature(object);
      // The first account of a seat is a notice only when its state itself changed.
      if (noticed !== hadNotice && (hadNotice !== null || stateChanged)) {
        try {
          this.o.notify?.({
            line: k.line,
            seat: k.name,
            state: object.state,
            launcher: object.launcher,
          });
        } catch {
          // A notice that could not be sent does not hold back the followers and waiters.
        }
      }
      k.noticed = noticed;
    }
    this.poke(k);
  }

  /**
   * Computes the object and records its state in the history; null if none. `reading`: for a
   * read, not after a change (a state this module decides was then in place since the start).
   */
  private async compute(k: Known, reading: boolean): Promise<StatusObject | null> {
    const object =
      k.kind === "source"
        ? this.sourceObject(k)
        : await this.seatObject(k.line, k.name, k, reading);
    if (object === null) return null;
    k.object = object;
    const last = k.history.at(-1);
    const since = Date.parse(object.since);
    if (last === undefined || last.state !== object.state) {
      k.history.push({ ts: since, state: object.state });
    }
    this.prune(k);
    // The baseline for $sys.seat: a later change of state or account is noticed against it.
    if (k.noticed === null && "instance" in object) k.noticed = noticeSignature(object);
    return object;
  }

  /** At most STATUS_HISTORY_MAX changes, none older than STATUS_HISTORY_MS but the current. */
  private prune(k: Known): void {
    const oldest = this.now() - STATUS_HISTORY_MS;
    while (
      k.history.length > STATUS_HISTORY_MAX ||
      (k.history.length > 1 && (k.history[1] as Entry).ts <= oldest)
    ) {
      k.prunedTo = Math.max(k.prunedTo, (k.history.shift() as Entry).ts);
    }
  }

  private async seatObject(
    line: string,
    seat: string,
    k: Known,
    reading: boolean,
  ): Promise<SeatStatus | null> {
    const store = this.o.store;
    const record = store.identities.seat(line, seat);
    const declared = this.o.declared(line).includes(seat);
    if (record === null && !declared) return null;
    const launcher = this.o.launcher(line, seat);
    const instance =
      record?.instance !== null && record?.instance?.ended === null ? record.instance : null;
    const view = instance === null ? null : this.o.states.view(line, seat);
    let state: SeatState;
    let since: number;
    if (
      launcher !== null &&
      (FAILED_CODES.has(launcher.code) ||
        (launcher.code === "start_failed" && launcher.retry === "none"))
    ) {
      ({ state, since } = this.ownState(k, "failed", reading));
    } else if (instance === null || view === null) {
      ({ state, since } = this.ownState(k, "stopped", reading));
    } else if (
      (instance.host === null || instance.sessionId === null) &&
      !(await this.o.live(record as SeatRecord))
    ) {
      // A seat without a host session lives while a connection or its process does (4.14).
      ({ state, since } = this.ownState(k, "stopped", reading));
    } else {
      k.own = null;
      state = view.state;
      since = Date.parse(view.since);
    }
    const counts = store.messaging.counts(line, seat);
    return {
      line,
      seat,
      state,
      since: iso(since),
      instance: instance?.instance ?? null,
      host: instance?.host ?? null,
      session_id: instance?.sessionId ?? null,
      last_active: view?.lastActive ?? null,
      capabilities: instance?.capabilities ?? null,
      undelivered: counts.undelivered,
      unconfirmed: counts.unconfirmed,
      ...(this.waitsForWords(line, seat, instance) ? { waits_for: "first_words" as const } : {}),
      failed_deliveries: counts.failed,
      usage: this.o.usage?.seatLeft(line, seat) ?? [],
      user: this.userOf(line, seat),
      ...store.descriptions.get(line, seat),
      closed: this.closedOf(line, seat),
      waiting_for: state === "blocked" ? (view?.waitingFor ?? null) : null,
      attention: state === "blocked" ? (view?.attention ?? null) : null,
      same_name: this.o.sameName?.(line, seat) ?? [],
      name_mismatch: this.o.nameMismatch?.(line, seat) ?? null,
      follows_name: this.o.followsName?.(line, seat) ?? null,
      reply_blocked: this.o.replyBlocked?.(line, seat, instance?.instance ?? null) ?? null,
      ...(this.o.sessionNotFound?.(line, seat) === true ? { session_not_found: true } : {}),
      batches_full: this.o.batchesFull?.(line, seat) ?? null,
      host_note: view?.hostNote ?? null,
      launcher,
      open: instance === null ? null : this.openOf(instance),
    };
  }

  private closedOf(line: string, seat: string): SeatClosed | null {
    const { closed, until } = this.o.hours?.of(line, seat) ?? { closed: false, until: null };
    if (!closed) return null;
    return {
      until: until === null ? null : iso(until),
      others_only: this.o.ownSeatsWait?.() !== true,
    };
  }

  /** The hours without work are otherwise (0061): every seat's object is computed again. */
  hoursChanged(): void {
    if (this.stopped) return;
    for (const line of this.lines()) {
      for (const seat of this.seatNames(line)) this.touch("seat", line, seat);
    }
  }

  /**
   * Something waits that would wake the seat, until somebody writes in its session (#1154). Not what
   * waits for the hours without work (0061): that does not go in with those words.
   */
  private waitsForWords(line: string, seat: string, instance: InstanceRecord | null): boolean {
    const { store } = this.o;
    if (instance === null || store.begun.has(line, seat)) return false;
    return store.messaging
      .queueOf(line, seat, ["queued"])
      .some(
        (d) =>
          waitsFor(instance.capabilities, d.ceiling, false, 0) === "first_words" &&
          this.o.hours?.holds(line, seat, d.sender) !== true,
      );
  }

  /**
   * 4.14 `open`: the adapter's open_command with this instance's session id or the host's own id
   * for it put in, and its account environment. Only for an instance batolin started; null
   * without a host session, an open_command, or the host_id it needs.
   */
  private openOf(instance: InstanceRecord): SeatStatus["open"] {
    const { host, sessionId } = instance;
    if (host === null || sessionId === null) return null;
    if (!this.o.store.identities.launched(instance.seq)) return null;
    const template = this.o.openCommand?.(host) ?? null;
    if (template === null) return null;
    const argv: string[] = [];
    for (const a of template) {
      if (a.includes("{host_id}")) {
        if (instance.hostId === null) return null;
        argv.push(a.replaceAll("{host_id}", instance.hostId));
      } else {
        argv.push(a.replaceAll("{session_id}", sessionId));
      }
    }
    return { argv, env: { ...(instance.hostEnv ?? {}) } };
  }

  /**
   * 4.14 `attach`: the adapter's attach_command with this instance's host id put in, and its
   * account environment; for any instance here, whoever started it. Null without a host id, or
   * one not shaped as a single word ([A-Za-z0-9_-]{1,64}: it goes into a command line, and must
   * never become another option there), or without an attach_command.
   */
  private attachOf(instance: InstanceRecord): NonNullable<SeatStatus["attach"]> | null {
    const { host, hostId } = instance;
    if (host === null || hostId === null || !hostIdWord(hostId)) return null;
    const template = this.o.attachCommand?.(host) ?? null;
    if (template === null) return null;
    return {
      argv: template.map((a) => a.replaceAll("{host_id}", hostId)),
      env: { ...(instance.hostEnv ?? {}) },
    };
  }

  private sourceObject(k: Known): SourceStatus | null {
    if (!this.o.store.identities.sourceExists(k.line, k.name)) return null;
    const before = k.own?.state ?? "disconnected";
    // After a restart every source is disconnected (4.14), since the start.
    const { state, since } = this.ownState(
      k,
      this.o.connected("source", k.line, k.name) ? "connected" : "disconnected",
      k.own === null && !this.o.connected("source", k.line, k.name),
    );
    if (state !== before) {
      // A source connecting or disconnecting is in the run log (4.14): a state event.
      this.o.store.appendEvent({
        ts: iso(since),
        type: "state",
        line: k.line,
        seat: k.name,
        reason: state,
      });
    }
    return {
      line: k.line,
      seat: k.name,
      state: state as "connected" | "disconnected",
      since: iso(since),
      usage: this.o.usage?.sourceLeft(k.line) ?? [],
    };
  }

  /**
   * A state this module decides (stopped, failed, a source's), since it was first seen: now, or
   * the start when `fromStart` and it is the first known of this seat or source (a read finding
   * it so, or a source still disconnected).
   */
  private ownState<S extends string>(
    k: Known,
    state: S,
    fromStart: boolean,
  ): { state: S; since: number } {
    if (k.own === null || k.own.state !== state) {
      const first = k.own === null && k.history.length === 0;
      k.own = { state, since: first && fromStart ? this.startedAt : this.now() };
    }
    return { state, since: k.own.since };
  }

  // ---- requests ----

  private reader(caller: Caller): Reader {
    if (caller.kind === "seat" || caller.kind === "unclaimed" || caller.kind === "operator")
      return caller;
    throw new ProtocolError("not_allowed", `a caller of kind ${caller.kind} cannot read states`);
  }

  /** A seat or source on the caller's line, or not_found. */
  private target(line: string, name: unknown): Known {
    if (!isName(name)) throw bad("seat must be a seat or source name");
    if (this.seatNames(line).includes(name)) return this.knownOf("seat", line, name);
    if (this.o.store.identities.sourceExists(line, name)) {
      return this.knownOf("source", line, name);
    }
    throw new ProtocolError("not_found", `no seat or source ${name}`);
  }

  /** The lines with a seat, registered or declared. */
  private lines(): string[] {
    return [
      ...new Set([...this.o.store.identities.seatLines(), ...(this.o.declaredLines?.() ?? [])]),
    ];
  }

  /**
   * The lines that exist on this device (4.15 "一个 line 存在"): a declared seat, a registered
   * seat or source, or a directory under lines/. line.list's, and the `line` events' (4.14).
   */
  existingLines(): string[] {
    return [
      ...new Set([
        ...this.lines(),
        ...this.o.store.identities.sourceLines(),
        ...(this.o.lineDirs?.() ?? []),
      ]),
    ].sort();
  }

  /**
   * The lines listed on this device (4.15 "列出的 line"): those that exist, and those this device
   * takes part in on the control plane though nothing of them is here. line.list's, and the
   * `line` events' (4.14).
   */
  listedLines(): string[] {
    return [...new Set([...this.existingLines(), ...(this.o.joinedLines?.() ?? [])])].sort();
  }

  /** The first `max` lines here with a seat, by name (4.14 hello `lines`). */
  linesWithSeats(max: number): string[] {
    return this.existingLines()
      .filter((l) => this.seatNames(l).length > 0)
      .sort()
      .slice(0, max);
  }

  /**
   * line.list (4.14): an operator sees every listed line, a seat or an unclaimed session its own.
   * `local`: the line exists here; `joined`: this device takes part in it on the control plane.
   * Counts: seats (registered or declared) and sources; the run log's accepted and limited events
   * of the last hour (sliding); the seats whose state is blocked, and failed. A line only joined
   * counts 0 of each; its rules as 5.0 has them (pending before the first pull).
   */
  private async lineList(ctx: RequestContext): Promise<unknown> {
    const caller = this.reader(ctx.caller);
    const all = this.listedLines();
    const here = new Set(this.existingLines());
    const joined = new Set(this.o.joinedLines?.() ?? []);
    const lines = caller.kind === "operator" ? all : all.filter((l) => l === caller.line);
    const hourAgo = new Date(this.now() - HOUR_MS).toISOString();
    const out = [];
    for (const line of lines) {
      const local = here.has(line);
      const described = this.o.lineDescribed?.(line);
      const seats = local ? this.seatNames(line) : [];
      let blocked = 0;
      let failed = 0;
      for (const seat of seats) {
        const state = (await this.current(this.knownOf("seat", line, seat)))?.state;
        if (state === "blocked") blocked++;
        if (state === "failed") failed++;
      }
      out.push({
        line,
        local,
        joined: joined.has(line),
        seats: seats.length,
        sources: local ? this.o.store.identities.sourcesOf(line).length : 0,
        messages_hour: local ? this.o.store.countEvents(line, "accepted", hourAgo) : 0,
        limited_hour: local ? this.o.store.countEvents(line, "limited", hourAgo) : 0,
        blocked,
        failed,
        rules: this.o.rulesState?.(line) ?? { state: "ok", since: null },
        title: described?.title ?? null,
        about: described?.about ?? null,
        pending: described?.pending ?? false,
      });
    }
    return out;
  }

  /** status.get (4.14): one seat or source, or every one on the caller's line. */
  private async get(ctx: RequestContext): Promise<unknown> {
    const line = this.reader(ctx.caller).line;
    const name = ctx.request.frame["seat"];
    // A seat on another device, named (4.14, !227: not among a line's own).
    if (isName(name) && this.o.remote?.isRemote(line, name)) {
      const object = await this.o.remote.get(line, name);
      return [isSeatObject(object) ? this.shownTo(ctx.caller)(object) : object];
    }
    const targets =
      name === undefined
        ? [
            ...this.seatNames(line).map((s) => this.knownOf("seat", line, s)),
            ...this.o.store.identities.sourcesOf(line).map((s) => this.knownOf("source", line, s)),
          ]
        : [this.target(line, name)];
    const out: unknown[] = [];
    const shown = this.shownTo(ctx.caller);
    for (const k of targets) {
      const object = await this.current(k);
      if (object !== null) out.push(shown(object));
    }
    // Without a seat, the whole line (4.14): then the names of other devices on a line on the
    // cloud, those this device has here left out.
    if (name === undefined && this.o.remote?.list !== undefined) {
      const here = new Set(out.map((o) => (o as { seat: string }).seat));
      for (const object of await this.o.remote.list(line)) {
        if (here.has(object.seat)) continue;
        out.push(isSeatObject(object) ? shown(object) : object);
      }
    }
    return out;
  }

  /**
   * How state objects go to `caller`: to an operator, a seat's with session_name and account
   * added (4.14: an account's path is for operators, 4.2), both null for a seat on another
   * device or without a live instance here; to others as they are.
   */
  private shownTo(caller: Caller): (o: StatusObject) => StatusObject {
    const instanceOf = (o: SeatStatus) => {
      const record = this.o.store.identities.seat(o.line, o.seat);
      return record?.instance !== null && record?.instance?.ended === null ? record.instance : null;
    };
    // The account the live instance here runs in (4.13), null for none or another device's seat.
    const accountOf = (o: SeatStatus) => {
      const instance = instanceOf(o);
      if (instance === null || instance.host === null || instance.hostEnv === null) return null;
      return this.o.accountOf?.(instance.host, instance.hostEnv) ?? null;
    };
    // A seat on another device brings its own (its device's report, 0033); one here is read here.
    const signalsOf = (o: SeatStatus, accountRef: string | null): SeatSignals => {
      const instance = instanceOf(o);
      if (instance === null && o.signals !== undefined) return o.signals;
      return this.o.signalsOf?.(instance?.seq ?? null, accountRef) ?? UNREAD_SIGNALS;
    };
    // The account and signals: of the live instance here, or, for a seat on another device, as
    // its device reported them (its account's identifier; its display name is not known here).
    const accountPart = (o: SeatStatus) => {
      const a = accountOf(o);
      const remoteRef = instanceOf(o) === null ? (o.account_ref ?? null) : null;
      const ref = a?.account_ref ?? remoteRef;
      return {
        account_ref: ref,
        account_label: a?.label ?? null,
        signals: signalsOf(o, ref),
      };
    };
    // Not an operator: never session_name and account, also from an object that came with them
    // (a remote seat's, from a peer of another version or one that should not have sent them).
    // The account's identifier and display name, as to an operator: a caller here is this user's
    // (0033: the display name is for the same user's devices; its path for operators only).
    const whose = (o: SeatStatus) => ({ user: this.userOf(o.line, o.seat) });
    if (caller.kind !== "operator") {
      return (o) => {
        if (!("instance" in o)) return o;
        const {
          session_name: _n,
          account: _a,
          attach: _e,
          asks: _q,
          mode: _m,
          push_off: _p,
          opened_to: _o,
          account_ref: _r,
          account_label: _l,
          ...rest
        } = o as SeatStatus;
        return {
          ...rest,
          launcher: launcherForOthers(rest.launcher),
          ...accountPart(o),
          ...whose(o),
        };
      };
    }
    return (o) => {
      if (!("instance" in o)) return o;
      const instance = instanceOf(o);
      const ref = { ...accountPart(o), ...whose(o) };
      // Of a seat of this device, by what is known here: never what another device sent.
      const here = this.seatNames(o.line).includes(o.seat);
      const asked = {
        ...((here ? this.o.asks?.(o.line, o.seat) : null) ?? { asks: null, mode: null }),
        push_off:
          here && this.o.states.view(o.line, o.seat)?.skipsConfirmation === true
            ? ("skips_confirmation" as const)
            : null,
        opened_to: here ? (this.o.openedTo?.(o.line, o.seat) ?? null) : null,
      };
      if (instance === null) {
        return { ...o, session_name: null, account: null, attach: null, ...asked, ...ref };
      }
      return {
        ...o,
        session_name: this.o.sessionName?.(o.line, o.seat) ?? null,
        attach: this.attachOf(instance),
        ...asked,
        account:
          instance.host === null || instance.hostEnv === null
            ? null
            : accountDir(instance.host, instance.hostEnv),
        ...ref,
      };
    };
  }

  /** A seat's current state object (the status reporter's), or null when it has none here. */
  async currentSeat(line: string, seat: string): Promise<SeatStatus | null> {
    if (!this.seatNames(line).includes(seat)) return null;
    const object = await this.current(this.knownOf("seat", line, seat));
    return object !== null && "instance" in object ? object : null;
  }

  /**
   * A seat's current state object as this device reports it (5.10 status.report): as an
   * operator is given it here, with its signals and account (0033); null when it has none.
   */
  async reportedSeat(line: string, seat: string): Promise<SeatStatus | null> {
    const o = await this.currentSeat(line, seat);
    if (o === null) return null;
    this.gave(this.knownOf("seat", line, seat));
    return this.asReported(o) as SeatStatus;
  }

  /**
   * `object` as this device reports it: whole at each change of state too, for the hub keeps the
   * last report alone, and what one leaves out is unknown on the other devices. Not which seats run
   * commands without asking: whoever reads that on the hub would know which to turn to (0065).
   */
  private asReported(object: StatusObject): StatusObject {
    const o = this.shownTo({ kind: "operator", line: object.line })(object);
    if (!("instance" in o)) return o;
    const { asks: _q, mode: _m, push_off: _p, opened_to: _o, ...rest } = o as SeatStatus;
    return rest;
  }

  /** The current object, computed in turn with the seat's other computations. */
  private current(k: Known): Promise<StatusObject | null> {
    const result = k.chain.then(() => this.compute(k, true));
    k.chain = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  /**
   * status.follow (4.14): the current object of each seat first, then each change of its state,
   * waiting_for, instance, capabilities or launcher account. Lossy: after `lost`, the current
   * objects again.
   */
  private async follow(ctx: RequestContext, stream: Stream): Promise<unknown> {
    const line = this.reader(ctx.caller).line;
    // Without `seats`: the whole line, those that appear later included (4.14).
    const shown = this.shownTo(ctx.caller);
    if (!("seats" in ctx.request.frame)) return this.followLine(line, stream, shown);
    const seats = ctx.request.frame["seats"];
    if (!Array.isArray(seats) || seats.length === 0) {
      throw bad("seats must be a non-empty array of seat or source names");
    }
    const remote = this.o.remote;
    const isRemote = (s: unknown) => isName(s) && remote?.isRemote(line, s) === true;
    const targets = [...new Set(seats)]
      .filter((s) => !isRemote(s))
      .map((s) => this.target(line, s));
    // Seats on other devices (5.10): the cloud's stream, its end this stream's end.
    const stops: (() => void)[] = [];
    stream.onClose(() => {
      for (const stop of stops.splice(0)) stop();
    });
    for (const s of [...new Set(seats)].filter(isRemote) as string[]) {
      // Closed meanwhile (its connection, or another remote seat's end): nothing more opened.
      if (stream.closed) break;
      try {
        const stop = await (remote as NonNullable<typeof remote>).follow(line, s, {
          state: (object) => {
            const status = isSeatObject(object) ? shown(object) : object;
            if (!stream.closed) stream.emit("state", { status });
          },
          end: (reason) => {
            if (!stream.closed) stream.end(reason);
          },
        });
        // Closed while the cloud answered: its close handler has run, so stop here.
        if (stream.closed) stop();
        else stops.push(stop);
      } catch (err) {
        for (const stop of stops.splice(0)) stop();
        throw err;
      }
    }
    const emit = (object: StatusObject) => stream.emit("state", { status: shown(object) });
    const sendAll = async () => {
      for (const k of targets) {
        const object = await this.current(k);
        if (object === null || stream.closed) continue;
        emit(object);
        this.gave(k);
      }
    };
    for (const k of targets) k.followers.add(emit);
    stream.onClose(() => {
      for (const k of targets) k.followers.delete(emit);
    });
    stream.onLost(() => void sendAll());
    await sendAll();
    return null;
  }

  /**
   * status.follow without `seats` (4.14): the current value of every seat and source on `line`,
   * then `synced` (alone while there is none), then their changes; one that appears later gets
   * its current value, one no longer there a `gone`. After `lost`, the current values again and
   * `synced`, without `gone`: a name not sent again is gone. Ends only when closed.
   */
  private async followLine(
    line: string,
    stream: Stream,
    shown: (o: StatusObject) => StatusObject,
  ): Promise<unknown> {
    const f: LineFollow = {
      line,
      stream,
      names: new Map(),
      remote: new Map(),
      emit: (object) => {
        if (!stream.closed) stream.emit("state", { status: shown(object) });
      },
      shown,
      chain: Promise.resolve(),
    };
    this.lineFollows.add(f);
    stream.onClose(() => {
      this.lineFollows.delete(f);
      for (const n of f.names.values()) n.k.followers.delete(f.emit);
      f.names.clear();
      for (const r of f.remote.values()) r.unwatch?.();
      f.remote.clear();
    });
    stream.onLost(() => this.queue(f, () => this.sendLine(f)));
    await this.queue(f, () => this.sendLine(f));
    return null;
  }

  /** Runs `work` for `f` once its earlier work is done. */
  private queue(f: LineFollow, work: () => Promise<void>): Promise<void> {
    const run = f.chain.then(() => (f.stream.closed ? undefined : work()));
    f.chain = run.catch(() => {});
    return f.chain;
  }

  /** The seats (registered or declared) and sources on `line` now, by name. */
  private namesOf(line: string): Map<string, Named> {
    const out = new Map<string, Named>();
    const named = (kind: "seat" | "source", name: string): Named => ({
      k: this.knownOf(kind, line, name),
      gen: this.gens.get(key(line, name)) ?? 0,
    });
    for (const s of this.seatNames(line)) out.set(s, named("seat", s));
    for (const s of this.o.store.identities.sourcesOf(line)) {
      if (!out.has(s)) out.set(s, named("source", s));
    }
    return out;
  }

  /** Whether two looks at a name see the same one (the same kind, not released between). */
  private static same(a: Named | undefined, b: Named | undefined): boolean {
    return a !== undefined && b !== undefined && a.k === b.k && a.gen === b.gen;
  }

  /**
   * Starts following `n` as `name` for `f` and gives its current value. False when the stream
   * closed meanwhile: nothing of it is left behind then (its close has cleaned up already).
   */
  private async give(f: LineFollow, name: string, n: Named, add: boolean): Promise<boolean> {
    if (add) {
      f.names.set(name, n);
      n.k.followers.add(f.emit);
    }
    const object = await this.current(n.k);
    // Closed meanwhile (or before): its close has cleaned up already, so this one goes too.
    if (f.stream.closed) {
      n.k.followers.delete(f.emit);
      return false;
    }
    if (object !== null && f.names.get(name) === n) {
      f.emit(object);
      this.gave(n.k);
    }
    return true;
  }

  /** Stops following `name` for `f`. */
  private forget(f: LineFollow, name: string): void {
    f.names.get(name)?.k.followers.delete(f.emit);
    f.names.delete(name);
  }

  /** The current value of every name on the line, then `synced`; names gone are dropped. */
  private async sendLine(f: LineFollow): Promise<void> {
    const now = this.namesOf(f.line);
    for (const [name, n] of [...f.names]) {
      if (!Status.same(now.get(name), n)) this.forget(f, name);
    }
    for (const [name, n] of now) {
      const had = f.names.get(name);
      if (!(await this.give(f, name, had ?? n, had === undefined))) return;
    }
    const remote = this.remoteOf(f.line, now);
    for (const [name, r] of [...f.remote]) {
      if (!sameRemote(remote.get(name), r)) this.dropRemote(f, name, null);
    }
    for (const [name, n] of remote) {
      const r = f.remote.get(name) ?? this.addRemote(f, name, n);
      this.emitRaw(f, r.last);
    }
    if (!f.stream.closed) f.stream.emit("synced", {});
  }

  /**
   * The names of other devices on `line` a whole-line follow gives (5.10, 4.14): by name, its
   * kind and holder code; none of those this device has (`local`).
   */
  private remoteOf(line: string, local: ReadonlyMap<string, unknown>): Map<string, RemoteKey> {
    const out = new Map<string, RemoteKey>();
    for (const n of this.o.remote?.names?.(line) ?? []) {
      if (!local.has(n.name) && !out.has(n.name)) {
        out.set(n.name, { kind: n.kind, holder: n.holder });
      }
    }
    return out;
  }

  /**
   * Starts giving a name of another device: a seat watched within the internal budget, its
   * latest state or unknown first; a source unknown, then only whether it is there.
   */
  private addRemote(f: LineFollow, name: string, { kind, holder }: RemoteKey): RemoteName {
    const remote = this.o.remote;
    const r: RemoteName = {
      kind,
      holder,
      last:
        (kind === "seat" ? remote?.latest?.(f.line, name) : null) ??
        unknownObject(f.line, name, kind),
      user: this.userOf(f.line, name),
      unwatch: null,
    };
    f.remote.set(name, r);
    if (kind === "seat" && remote?.watch !== undefined) {
      r.unwatch = remote.watch(f.line, name, {
        state: (object) => {
          if (f.remote.get(name) !== r) return;
          r.last = object;
          this.emitRaw(f, object);
        },
        unknown: () => {
          if (f.remote.get(name) !== r) return;
          // One unknown while it is not followed: not again until a state came between.
          if ((r.last as { state?: unknown }).state === "unknown") return;
          r.last = unknownObject(f.line, name, "seat");
          this.emitRaw(f, r.last);
        },
      });
    }
    return r;
  }

  /** Stops giving a name of another device; with a reason, says it is gone. */
  private dropRemote(f: LineFollow, name: string, reason: string | null): void {
    const r = f.remote.get(name);
    if (r === undefined) return;
    f.remote.delete(name);
    r.unwatch?.();
    if (reason !== null && !f.stream.closed) {
      f.stream.emit("gone", { line: f.line, seat: name, reason });
    }
  }

  private emitRaw(f: LineFollow, object: unknown): void {
    const status = isSeatObject(object) ? f.shown(object) : object;
    if (!f.stream.closed) f.stream.emit("state", { status });
  }

  /**
   * `line`'s names may have changed (also: a pull of a line on the cloud landed, or the lines
   * taken part in changed): its whole-line follows look again, after their work.
   */
  namesChanged(line: string): void {
    if (this.stopped || this.namesDirty.has(line)) return;
    let any = false;
    for (const f of this.lineFollows) if (f.line === line) any = true;
    if (!any) return;
    this.namesDirty.add(line);
    // Later: a registration's transaction is done by then, and changes in a burst look once.
    queueMicrotask(() => {
      this.namesDirty.delete(line);
      for (const f of this.lineFollows) {
        if (f.line === line) void this.queue(f, () => this.updateLine(f));
      }
    });
  }

  /** The names that appeared get their current value; those no longer there, `gone`. */
  private async updateLine(f: LineFollow): Promise<void> {
    const now = this.namesOf(f.line);
    const remote = this.remoteOf(f.line, now);
    // The gone first, then those that appeared: a name moving between this device and another
    // is gone from the one before it appears on the other.
    for (const [name, n] of [...f.names]) {
      if (Status.same(now.get(name), n)) continue;
      this.forget(f, name);
      if (!f.stream.closed) {
        f.stream.emit("gone", { line: f.line, seat: name, reason: "released" });
      }
    }
    // Names of other devices: `not_joined` when this device left the line (4.14), else
    // `released`.
    const joined = (this.o.remote?.names?.(f.line) ?? null) !== null;
    for (const [name, r] of [...f.remote]) {
      if (sameRemote(remote.get(name), r)) continue;
      // Still there under another holder code: released and registered again (4.14).
      this.dropRemote(f, name, joined ? "released" : "not_joined");
    }
    for (const [name, r] of f.remote) {
      const user = this.userOf(f.line, name);
      if (r.kind !== "seat" || r.user === user) continue;
      r.user = user;
      this.emitRaw(f, r.last);
    }
    for (const [name, n] of now) {
      if (f.names.has(name)) continue;
      if (!(await this.give(f, name, n, true))) return;
    }
    for (const [name, n] of remote) {
      if (f.remote.has(name) || f.names.has(name)) continue;
      this.emitRaw(f, this.addRemote(f, name, n).last);
    }
  }

  /**
   * seat.wait (4.14): until the seat's state is one of `until`. With `after` (a message id), the
   * states from the moment that message finished on (4.14 "结束"); its history must reach back
   * there, or not_found. The object returned is the current one, with the state and since of the
   * step that met the condition.
   */
  private async wait(ctx: RequestContext): Promise<unknown> {
    const line = this.reader(ctx.caller).line;
    const p = ctx.request.frame;
    // A seat not on this device (another device's, or another user's, 6.2): after needs its
    // delivery history, which is not reported (5.10).
    if (isName(p["seat"]) && this.o.remote?.isRemote(line, p["seat"]) && p["after"] !== undefined) {
      throw new ProtocolError(
        "not_allowed",
        `${p["seat"]} is not on this device: seat.wait with after is not available for it`,
      );
    }
    if (isName(p["seat"]) && this.o.remote?.isRemote(line, p["seat"])) {
      return this.waitRemote(ctx, line, p["seat"]);
    }
    const k = this.target(line, p["seat"]);
    const allowed = k.kind === "source" ? SOURCE_STATES : SEAT_STATES;
    const until = p["until"];
    if (
      !Array.isArray(until) ||
      until.length === 0 ||
      !until.every((s) => typeof s === "string" && allowed.has(s))
    ) {
      throw bad(`until must be a non-empty array of ${[...allowed].join(", ")}`);
    }
    const timeout = p["timeout_ms"];
    if (
      timeout !== undefined &&
      (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout < 0)
    ) {
      throw bad("timeout_ms must be a non-negative integer");
    }
    let after = p["after"];
    if (after !== undefined) {
      if (typeof after !== "string") throw bad("after must be a message id");
      if (k.kind === "source") throw bad("a source is handed nothing: after applies to seats");
      // A short id (4.6, 0037): among the messages handed to this seat.
      after = resolveMessageId(
        after,
        (part, limit) => this.o.store.messageIdsMatching(line, part, limit),
        (id) => this.o.store.messaging.delivery(id, k.name) !== null,
      );
    }
    const wanted = new Set(until as string[]);
    // Without `after`, from the state the seat is in now.
    const now = await this.current(k);
    if (now === null) throw new ProtocolError("not_found", `no seat or source ${k.name}`);
    let start: number | null = after === undefined ? Date.parse(now.since) : null;
    // Without `after`, the step the seat is in now, as an entry (its state and since, looked for
    // from the latest back): a step before it with the same time (two changes within one
    // millisecond) is history, not a change since (#90).
    const from =
      after === undefined
        ? k.history.findLast((e) => e.state === now.state && e.ts === start)
        : undefined;
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const finish = () => {
        clearTimeout(timer);
        this.onConnClose(ctx.conn, cancel, false);
        k.waiters.delete(check);
      };
      const cancel = () => {
        finish();
        reject(
          ctx.conn.retiring
            ? new ProtocolError("caller_changed", "this connection's caller has changed")
            : new ProtocolError("internal", "the connection closed"),
        );
      };
      const check = () => {
        if (this.stopped) {
          finish();
          reject(new ProtocolError("internal", "the local process is stopping"));
          return;
        }
        if (start === null) {
          try {
            // Once known, the moment stays: the history it needs is checked only then.
            start = this.turnStart(line, k, after as string);
          } catch (err) {
            finish();
            reject(err);
            return;
          }
          if (start === null) return;
        }
        const met = this.met(k, start, wanted, from);
        if (met === null) return;
        finish();
        resolve({ ...(k.object as StatusObject), state: met.state, since: iso(met.ts) });
      };
      k.waiters.add(check);
      this.onConnClose(ctx.conn, cancel, true);
      if (timeout !== undefined) {
        timer = setTimeout(() => {
          finish();
          reject(new ProtocolError("timeout", `${k.name} did not reach ${[...wanted].join(", ")}`));
        }, timeout);
      }
      check();
    });
  }

  /** seat.wait without after on a seat on another device (5.10): by the cloud's stream. */
  private async waitRemote(ctx: RequestContext, line: string, seat: string): Promise<unknown> {
    const p = ctx.request.frame;
    const until = p["until"];
    if (
      !Array.isArray(until) ||
      until.length === 0 ||
      !until.every((s) => typeof s === "string" && SEAT_STATES.has(s))
    ) {
      throw bad(`until must be a non-empty array of ${[...SEAT_STATES].join(", ")}`);
    }
    const timeout = p["timeout_ms"];
    if (
      timeout !== undefined &&
      (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout < 0)
    ) {
      throw bad("timeout_ms must be a non-negative integer");
    }
    // The caller's connection closing (or changing caller) ends the wait, as for a local seat.
    const aborted = new AbortController();
    const cancel = () =>
      aborted.abort(
        ctx.conn.retiring
          ? new ProtocolError("caller_changed", "this connection's caller has changed")
          : new ProtocolError("internal", "the connection closed"),
      );
    this.onConnClose(ctx.conn, cancel, true);
    try {
      const object = await (this.o.remote as NonNullable<StatusOptions["remote"]>).wait(
        line,
        seat,
        new Set(until as string[]),
        timeout as number | undefined,
        aborted.signal,
      );
      return isSeatObject(object) ? { ...object, user: this.userOf(line, seat) } : object;
    } finally {
      this.onConnClose(ctx.conn, cancel, false);
    }
  }

  /** A connection started retiring: its waits end now (caller_changed). */
  connRetiring(conn: Conn): void {
    for (const h of [...(this.closeHandlers.get(conn) ?? [])]) h();
  }

  /**
   * Adds (or removes) a handler for the connection closing: one close listener per connection,
   * however many waits it has.
   */
  private onConnClose(conn: Conn, handler: () => void, add: boolean): void {
    let set = this.closeHandlers.get(conn);
    if (!add) {
      set?.delete(handler);
      if (set !== undefined && set.size === 0) {
        this.closeHandlers.delete(conn);
        const l = this.closeListeners.get(conn);
        if (l !== undefined) conn.socket.off("close", l);
        this.closeListeners.delete(conn);
      }
      return;
    }
    if (set === undefined) {
      set = new Set();
      this.closeHandlers.set(conn, set);
      const l = () => {
        this.closeListeners.delete(conn);
        const handlers = this.closeHandlers.get(conn);
        this.closeHandlers.delete(conn);
        for (const h of [...(handlers ?? [])]) h();
      };
      this.closeListeners.set(conn, l);
      conn.socket.once("close", l);
    }
    set.add(handler);
  }

  /**
   * When a turn started for the seat after the message `id` was handed over (4.14 "结束"'s rule;
   * on a host that can confirm, only once it is confirmed too), or null while not yet. Throws
   * not_found (no such delivery; or the states from that moment are not all kept: before this
   * process, pruned, or older than STATUS_HISTORY_MS), not_allowed (held by items 1–3 of 4.6:
   * never handed), delivery_failed, delivery_unconfirmed.
   */
  private turnStart(line: string, k: Known, id: string): number | null {
    const notFound = new ProtocolError("not_found", `no message ${id} to ${k.name}`);
    if (!isCanonicalUlid(id)) throw notFound;
    const dropped = this.dropped.get(`${key(line, k.name)}\0${id}`);
    if (dropped === "taken_out") {
      throw new ProtocolError(
        "delivery_failed",
        `message ${id} will not be delivered: a person took it out of the queue of ${k.name}`,
      );
    }
    if (dropped !== undefined) {
      throw new ProtocolError(
        dropped,
        dropped === "delivery_failed"
          ? `message ${id} will not be delivered: seat ${k.name} was let go`
          : `message ${id} may or may not have entered ${k.name}: the seat was let go`,
      );
    }
    const d = this.o.store.messaging.delivery(id, k.name);
    if (d === null || d.line !== line) throw notFound;
    if (d.ceiling === "hold") {
      throw new ProtocolError("not_allowed", `message ${id} is held: it is never handed over`);
    }
    if (d.stage === "failed") {
      throw new ProtocolError("delivery_failed", `message ${id} could not be put into ${k.name}`);
    }
    if (d.stage === "unconfirmed") {
      throw new ProtocolError(
        "delivery_unconfirmed",
        `message ${id} was marked unconfirmed: it may not have entered ${k.name}`,
      );
    }
    const gone = new ProtocolError(
      "not_found",
      `the states of ${k.name} are no longer kept back to message ${id}`,
    );
    if (d.turnStartedAt === null) {
      // Handed before this process: a turn start since cannot be told from the states kept.
      if (d.handedAt !== null && Date.parse(d.handedAt) < this.startedAt) throw gone;
      return null;
    }
    if (d.awaitsAck && d.stage !== "confirmed") return null;
    const started = Date.parse(d.turnStartedAt);
    if (
      started < this.startedAt ||
      k.prunedTo >= started ||
      started < this.now() - STATUS_HISTORY_MS
    ) {
      throw gone;
    }
    return started;
  }

  /**
   * The first step whose state is in `wanted`: from the entry `from` on when it is given and
   * still in the history (by place, not time: steps may share a millisecond); otherwise at or
   * after `start`. A state the seat was in before does not count: after a message's turn
   * started, or from the state the wait began in, only what came after.
   */
  private met(k: Known, start: number, wanted: ReadonlySet<string>, from?: Entry): Entry | null {
    const at = from === undefined ? -1 : k.history.indexOf(from);
    const steps = at === -1 ? k.history.filter((e) => e.ts >= start) : k.history.slice(at);
    return steps.find((e) => wanted.has(e.state)) ?? null;
  }
}

/** What status.follow follows of an object (4.14): a change of any of these is an event. */
function followSignature(o: StatusObject): string {
  return "instance" in o
    ? JSON.stringify([
        ...[o.state, o.waiting_for, o.attention, o.instance, o.capabilities, o.launcher],
        ...[o.title, o.title_by, o.about, o.about_by, o.user ?? null, o.closed],
      ])
    : JSON.stringify([o.state, o.since]);
}

/** What a `$sys.seat` notice is sent on (4.7): the state and the launcher's code. */
function noticeSignature(o: SeatStatus): string {
  return JSON.stringify([o.state, o.launcher?.code ?? null]);
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

/** Whether a state object (as it came, maybe from the cloud) is a seat's: it has `instance`. */
function isSeatObject(o: unknown): o is SeatStatus {
  return typeof o === "object" && o !== null && "instance" in o && "seat" in o;
}
