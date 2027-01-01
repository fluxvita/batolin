// The states of seats (4.7) from what is reported (4.14 "状态上报"), synthesized as 4.11 says,
// and what follows from their changes: the start and end of turns for deliveries (4.14 "收件的
// 各步"), take capabilities that expire, and seats found running in a mode that skips
// confirmation. The outputs (status.get, status.follow, seat.wait, $sys.seat notices) read
// from here through onChange.
//
// Reports are kept per instance and per kind of reporter: the adapter (`adapter`) and the seat's
// own connections (`own`: the hook, a harness, the command line). Each kind keeps only its
// latest report by seq, the later one of two with the same seq; the kinds are combined. Nothing
// here is persisted but capabilities and a turn a host error ended (4.16): after a restart every
// seat is `unknown` until reported again, and one whose last turn a host error ended is blocked
// again once its adapter reports.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { ENTERED_MAX } from "../markers.ts";
import { type Capabilities, parseCapabilityParts, perBatch } from "../protocol/hello.ts";
import type { AdapterDeclarations } from "./adapter-declarations.ts";
import type { Conn, RequestContext } from "./connections.ts";
import type { RawSignals } from "./signals.ts";
import type { InstanceRecord } from "./store/identities.ts";
import type { RunEvent, Store } from "./store/store.ts";

/** The states of 4.7. */
export type SeatState =
  | "starting"
  | "idle"
  | "working"
  | "blocked"
  | "running"
  | "stopped"
  | "failed"
  | "unknown";

/** What a harness with no host session may report as its own state. */
const HARNESS_STATES = new Set(["starting", "idle", "working", "blocked", "running"]);
/** Why a seat is judged to skip confirmation (4.14 `degraded` reasons). */
type SkipReason = "skip_permission_declared" | "skip_permission_hook" | "skip_permission_blocked";

/** The states that mean the seat is in a turn (4.14 "结束"): busy. */
export const BUSY: ReadonlySet<string> = new Set<SeatState>(["working", "blocked", "running"]);

/**
 * How soon after the first push to an idle seat it must turn blocked, with nothing in between,
 * to be judged to skip confirmation (4.11 "立刻"). Later, it is a confirmation asked for in the
 * course of the work, which any seat may ask for.
 */
export const BLOCKED_AFTER_PUSH_MS = 10_000;

/**
 * How long a session with no hook must stay idle as the host reports it before it is taken for
 * idle (4.11: the host may report idle early).
 */
export const IDLE_SETTLE_MS = 5000;

const MAX_TEXT = 256;
/** A permission mode as a session that is no seat may give it: a word, not a text. */
const isMode = (v: string) => /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(v);

interface AdapterReport {
  seq: number;
  /** The host's raw status; null when it gave none (synthesized as unknown). */
  hostStatus: string | null;
  hostState: string | null;
}

interface OwnReport {
  seq: number;
  /** The raw observations for the signals (4.7), passed on as they came; not kept here. */
  signals: RawSignals;
  state: SeatState | null;
  backgroundTasks: number | null;
  turn: "start" | "end" | null;
  permissionMode: string | null;
  /** turn:end only: the class of the host error that ended the turn (4.16), or null. */
  error: HostErrorClass | null;
}

/** The classes of a turn a host error ended (4.16 `error`). */
export type HostErrorClass = "transient" | "request" | "quota" | "account" | "unknown";
const HOST_ERROR_CLASSES: ReadonlySet<string> = new Set([
  "transient",
  "request",
  "quota",
  "account",
  "unknown",
]);

/** What an adapter says of its host at work, for a person to know (4.14 `host_note`). */
export type HostNoteCode = "retrying" | "read_only_for_now";
const HOST_NOTES: ReadonlySet<string> = new Set(["retrying", "read_only_for_now"]);

/** As in the state object: `batches`, how many turns in a row have ended with it. */
export interface HostNote {
  note: HostNoteCode;
  batches: number;
}

/** What is known of one instance. */
interface Tracked {
  line: string;
  seat: string;
  seq: number;
  instance: string;
  adapter: AdapterReport | null;
  own: OwnReport | null;
  /** A hook reports turns for this instance: it has sent a turn start or end. */
  hookTurns: boolean;
  /**
   * Its conversation waits for its messages in its window (4.11): that command is what the host
   * says is still in the background. Until the next turn starts. Null: not known, this process
   * has started since and heard of no turn of it yet.
   */
  listened: boolean | null;
  /** Background tasks the hook reported at the end of the last turn (null: in a turn, or none). */
  tasksAtTurnEnd: number | null;
  /** When the host started reporting idle without a hook to confirm it. */
  idleSince: number | null;
  idleTimer: NodeJS.Timeout | null;
  state: SeatState;
  since: number;
  /** What the seat waits for while blocked, as in the view. */
  waitingFor: string | null;
  /** What each kind of reporter last said the seat waits for; combined in the view. */
  adapterWaitingFor: string | null;
  ownWaitingFor: string | null;
  /** The seq of the adapter's latest report taken, of its status or of signals alone. */
  adapterSeq: number | null;
  /** take expiry: the adapter's raw cycle so far, and whether the hook said turn:start in it. */
  cycle: "none" | "idle" | "busy";
  hookTurnInCycle: boolean;
  /** Judged to run in a mode that skips confirmation (4.11): no push until its hook says otherwise. */
  skipsConfirmation: boolean;
  /**
   * The first push to this instance (4.11): "pending" when it went to the seat idle, until its
   * next change of state (blocked then, soon enough: it skips confirmation); "done" after, or at
   * once when the seat was not idle.
   */
  firstPush: "none" | "pending" | "done";
  /** When the first push went (pending). */
  firstPushAt: number;
  /** When a report for this instance was last taken (the state object's last_active). */
  lastReport: number | null;
  /**
   * The last turn ended with a host error (4.11, 4.16): the seq of the report that said so, and
   * its class; null when it did not, or once cleared (a newer turn start or busy report, the
   * host waiting on a person). Shown as the state object's `attention`.
   */
  hostError: { at: number; error: HostErrorClass } | null;
  /** What its adapter notes of it, and how many turns in a row ended read-only for it. */
  hostNote: HostNoteCode | null;
  readOnlyEnds: number;
  /** Whether the state last set was blocked on a host error (see set()). */
  setOnHostError: boolean;
  /** The seq of the hook's latest turn start and turn end, or null. */
  lastTurnStart: number | null;
  /** A turn the hook said started, not ended, nor the host idle since. */
  turnOpen: boolean;
  /**
   * The hook says which messages entered with each turn start (4.14 `entered`), so nothing is
   * guessed from the turns: its last one did.
   */
  saysEntered: boolean;
  lastTurnEnd: number | null;
}

export interface StateView {
  line: string;
  seat: string;
  instance: string;
  state: SeatState;
  since: string;
  waitingFor: string | null;
  skipsConfirmation: boolean;
  lastActive: string | null;
  /**
   * blocked because the last turn ended with a host error (4.16): the session takes a new turn,
   * so for delivery, hand-off and stopping once idle it counts as idle. Internal.
   */
  hostError: boolean;
  hostNote: HostNote | null;
  /** Why the last turn ended, while the seat is blocked on that (4.16 `attention`), or null. */
  attention: Attention | null;
}

/**
 * The part of 4.16's `attention` the first version has: a turn a host error ended. What waits on a
 * person's approval or answer is `waiting_for`'s alone.
 */
export interface Attention {
  reason: "host_error" | "quota" | "account";
  since: string;
  error: HostErrorClass;
}

/** Whether a view counts as idle where 4.16 says a host-error blocked does. */
export function idleLike(view: StateView | null): boolean {
  return view !== null && (view.state === "idle" || (view.state === "blocked" && view.hostError));
}

export interface StatesOptions {
  store: Store;
  declarations: AdapterDeclarations;
  /** The permission mode a declared seat is started with (config.json `start.permission_mode`). */
  declaredPermissionMode?: (line: string, seat: string) => string | null;
  now?: () => number;
  /**
   * A seat's own raw observations for its signals and its account's quota (4.7, 4.14), with
   * whether the report ended a turn and the instance's account (account_ref, or null).
   */
  signals?: {
    report(
      instance: number,
      raw: RawSignals,
      turnEnd: boolean,
      accountRef: string | null,
      seat?: { line: string; seat: string },
    ): void;
  };
  /** Whether the adapter of `host` is connected: without it no push comes back (4.14). */
  online?: (host: string) => boolean;
  /** The account_ref of the account of `host` with `hostEnv`, or null (accounts.json, 4.13). */
  accountRefOf?: (host: string, hostEnv: Record<string, string>) => string | null;
}

/** What a hook says entered a seat's session (4.14 "结束"). */
export interface Entered {
  line: string;
  seat: string;
  /** The instance's seq. */
  instance: number;
  markers: string[];
  /** False for what went into a turn that is running. */
  newTurn: boolean;
  /** Now, as the start of a turn is written. */
  at: string;
}

export class States {
  /** Seats whose launch an adapter's started is binding right now (startingWhile). */
  private readonly binding = new Set<string>();
  private readonly o: StatesOptions;
  private readonly now: () => number;
  private readonly tracked = new Map<number, Tracked>();
  /** Told of each turn start whose hook says which messages entered (4.14 `entered`). */
  onEntered: (e: Entered) => void = () => {};
  /** Set by stop(): a late connection-close callback must not write once the store is closed. */
  private stopped = false;
  private readonly listeners = new Set<(view: StateView) => void>();
  private readonly reportListeners = new Set<(line: string, seat: string) => void>();

  /** Whether a command of the seat's waits in its window now (WindowListening.waits, 4.11). */
  listens: ((line: string, seat: string) => boolean) | null = null;

  constructor(options: StatesOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [["seat.report", (ctx) => this.report(ctx)]];
  }

  /** Called with each change of a seat's synthesized state. Returns what removes it. */
  onChange(listener: (view: StateView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Called after each report taken for a seat, whether or not its state changed (a hook's turn
   * start may have finished deliveries). Returns the function that removes it.
   */
  onReport(listener: (line: string, seat: string) => void): () => void {
    this.reportListeners.add(listener);
    return () => this.reportListeners.delete(listener);
  }

  /** The synthesized state of a seat's current instance (4.7); null without one. */
  view(line: string, seat: string): StateView | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null) return null;
    const t = this.track(line, seat, instance);
    return this.toView(t);
  }

  /** `seat clear` (4.16): a turn that a host error ended no longer blocks the seat. */
  clearHostError(line: string, seat: string): void {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null) return;
    const t = this.track(line, seat, instance);
    if (t.hostError === null) return;
    this.setHostError(t, null);
    this.synthesize(t);
  }

  /** When the adapter observed what it last reported for the seat's instance (its seq), or null. */
  adapterObservedAt(line: string, seat: string): number | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null) return null;
    return this.tracked.get(instance.seq)?.adapter?.seq ?? null;
  }

  /**
   * The launcher's IdleSource (4.8): the synthesized state is idle, or blocked on a host error
   * (4.16: "stop once idle" counts it as idle).
   */
  isIdle(line: string, seat: string): boolean {
    return idleLike(this.view(line, seat));
  }

  /**
   * The state delivery goes by: idle for a seat blocked on a host error (4.16: batches carry
   * passive messages, and what is handed counts as handed while idle), else the state.
   */
  deliveryState(line: string, seat: string): SeatState | null {
    const view = this.view(line, seat);
    if (view === null) return null;
    return idleLike(view) ? "idle" : view.state;
  }

  /**
   * Runs `bind` (an adapter's started binding the seat's launch, 4.14) with the seat's new
   * instance tracked from `starting` as soon as it exists: whatever looks at the seat while
   * the instance is being bound (the push path, at once) finds it starting, never unknown
   * (4.7). Only during `bind`: a start that binds nothing, or throws, leaves nothing behind, so
   * a session claimed or registered later starts unknown (4.11).
   */
  startingWhile<T>(line: string, seat: string, bind: () => T): T {
    const k = `${line}\u0000${seat}`;
    this.binding.add(k);
    try {
      return bind();
    } finally {
      this.binding.delete(k);
    }
  }

  /** A launched instance whose adapter has not reported yet: starting (4.7). */
  starting(line: string, seat: string): void {
    const instance = this.o.store.identities.seat(line, seat)?.instance;
    if (instance === undefined || instance === null) return;
    const t = this.track(line, seat, instance);
    this.set(t, "starting");
  }

  /**
   * The adapter of `host` went away (4.14): for every seat it serves (each instance of `host`
   * not ended, whether reported since this process started or not), what it reported is void,
   * the seat is `unknown`, push falls to nothing and confirms to false, and what it pushed and
   * no turn has finished becomes unconfirmed.
   */
  adapterGone(host: string): void {
    if (this.stopped) return;
    const store = this.o.store;
    for (const { line, seat, instance } of store.identities.liveInstancesOf(host)) {
      if (instance.hostEnv === null) continue;
      store.identities.updateCapabilities(instance.seq, { push: [], confirms: false });
      store.messaging.markUnconfirmed({ line, seat });
      const t = this.track(line, seat, instance);
      t.adapter = null;
      t.adapterWaitingFor = null;
      t.adapterSeq = null;
      this.clearIdleTimer(t);
      t.cycle = "none";
      this.set(t, "unknown");
    }
  }

  /** A command of the seat's waits in its window from now on (4.11): that is not work of its. */
  listening(line: string, seat: string): void {
    const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (instance === null || instance.ended !== null) return;
    const t = this.track(line, seat, instance);
    t.listened = true;
    this.synthesize(t);
  }

  /**
   * The push path handed the seat's instance a batch. After the first, if the seat was idle, its
   * next change of state tells whether it runs in a mode that skips confirmation (4.11: blocked
   * at once). A first push to a seat not idle tells nothing: it may ask for a confirmation of
   * the work it is doing. Nor does one between turns, where what goes on in the background may ask
   * (#1198): that one does not count, and the next to the idle seat tells.
   */
  pushed(line: string, seat: string): void {
    const instance = this.o.store.identities.seat(line, seat)?.instance;
    if (instance === undefined || instance === null || instance.ended !== null) return;
    const t = this.track(line, seat, instance);
    if (t.firstPush !== "none") return;
    if (t.state !== "idle" && this.noTurnOpen(line, seat)) return;
    t.firstPush = t.state === "idle" ? "pending" : "done";
    t.firstPushAt = this.now();
  }

  // ---- seat.report ----

  /** A session that is no seat said which permission mode it is in (SessionModes). */
  onUnseatedMode: ((conn: Conn, mode: string) => void) | null = null;

  private report(ctx: RequestContext): unknown {
    const caller = ctx.caller;
    const p = ctx.request.frame;
    const seqRaw = p["seq"];
    if (typeof seqRaw !== "number" || !Number.isInteger(seqRaw) || seqRaw < 0) {
      throw bad("seq must be a non-negative integer (Unix milliseconds)");
    }
    // 4.11: a seq clearly ahead of now is cut to now.
    const seq = Math.min(seqRaw, this.now());
    const store = this.o.store;
    let instance: InstanceRecord;
    let line: string;
    let seat: string;
    let kind: "adapter" | "own";
    if (caller.kind === "adapter") {
      for (const f of ["line", "seat", "instance"]) {
        if (typeof p[f] !== "string") throw bad(`an adapter's report names its ${f}`);
      }
      line = p["line"] as string;
      seat = p["seat"] as string;
      const current = store.identities.seat(line, seat)?.instance ?? null;
      if (current === null || current.instance !== p["instance"] || current.ended !== null) {
        throw new ProtocolError("not_found", `${seat} has no instance ${String(p["instance"])}`);
      }
      if (current.host !== caller.host) {
        throw new ProtocolError(
          "not_allowed",
          `instance ${current.instance} is not served by ${caller.host}`,
        );
      }
      instance = current;
      kind = "adapter";
    } else if (caller.kind === "seat") {
      line = caller.line;
      seat = caller.name;
      const current = store.identities.seat(line, seat)?.instance ?? null;
      if (current === null || current.instance !== caller.instance || current.ended !== null) {
        throw new ProtocolError(
          "not_found",
          `${caller.instance} is not ${seat}'s current instance`,
        );
      }
      instance = current;
      kind = "own";
    } else {
      // Refused as ever; but the mode it is in is noted, should it become a seat (0065).
      const mode = (p["observed"] as { permission_mode?: unknown } | undefined)?.permission_mode;
      if (caller.kind === "unclaimed" && typeof mode === "string" && isMode(mode))
        this.onUnseatedMode?.(ctx.conn, mode);
      throw new ProtocolError(
        "not_allowed",
        `a caller of kind ${caller.kind} cannot report a state`,
      );
    }
    const hasSession = instance.host !== null && instance.sessionId !== null;
    const state = p["state"];
    const observed = p["observed"];
    if ((state === undefined) === (observed === undefined)) {
      throw bad("a report carries either state or observed");
    }
    if (state !== undefined && (kind === "adapter" || hasSession)) {
      // 4.14: an instance an adapter serves is synthesized; only a harness reports its state.
      throw new ProtocolError(
        "not_allowed",
        "this instance's state is synthesized; report observed instead",
      );
    }
    const waitingFor = optionalText(p["waiting_for"], "waiting_for");
    const sessionId = optionalText(p["session_id"], "session_id");
    let caps: Partial<Capabilities> | null = null;
    if (p["capabilities"] !== undefined) {
      caps = parseCapabilityParts(p["capabilities"], "capabilities");
      // 4.14 (a guardrail): each reporter reports only its own items. The adapter: push and
      // confirms. A seat's own connection: take, and confirms only without a host session.
      const own: readonly (keyof Capabilities)[] =
        kind === "adapter" ? ["push", "confirms"] : hasSession ? ["take"] : ["take", "confirms"];
      const foreign = (Object.keys(caps) as (keyof Capabilities)[]).find((k) => !own.includes(k));
      if (foreign !== undefined) {
        const who = kind === "adapter" ? "an adapter" : "a seat's own connection";
        throw new ProtocolError("not_allowed", `${who} cannot report capabilities.${foreign}`);
      }
    }
    const entered = kind === "own" ? enteredOf(p["entered"]) : null;
    const t = this.track(line, seat, instance);
    if (kind === "adapter") {
      const o = observedAdapter(observed);
      // Before an older report is dropped: what it says of the credential stays true (4.11).
      const ref = optionalText(p["credential_ref"], "credential_ref");
      if (ref !== null) {
        const done = o.turnEnd !== null && o.turnEnd.error === null;
        store.identities.credentialUsed(line, seat, ref, done);
      }
      // An older report of the adapter's is dropped, whatever it holds; one with the same seq is
      // taken (4.11: two changes seen within one ms, the later one counts).
      if (t.adapterSeq !== null && seq < t.adapterSeq) return null;
      t.adapterSeq = seq;
      // 4.14: the signals of an instance the adapter holds (a host's question only the adapter
      // sees, as dsh's approvals; the context it computes), as from the seat's own connection.
      if (Object.keys(o.signals).length > 0 || o.turnEnd !== null) {
        const accountRef =
          instance.host === null || instance.hostEnv === null
            ? null
            : (this.o.accountRefOf?.(instance.host, instance.hostEnv) ?? null);
        this.o.signals?.report(instance.seq, o.signals, o.turnEnd !== null, accountRef, {
          line,
          seat,
        });
      }
      // One with nothing of the host's status: the last one stands.
      if (!(o.noStatus && waitingFor === null)) {
        const before = t.adapter?.hostStatus ?? null;
        t.adapter = { seq, hostStatus: o.hostStatus, hostState: o.hostState };
        t.adapterWaitingFor = waitingFor;
        if (o.hostStatus !== before) this.trackCycle(t, o.hostStatus ?? "");
        this.hostErrorFromAdapter(t, seq, waitingFor);
        t.hostNote = o.note;
      }
      if (o.turnEnd !== null)
        t.readOnlyEnds = t.hostNote === "read_only_for_now" ? t.readOnlyEnds + 1 : 0;
      // 4.16: as from the seat's own connection. A turn that ended without one clears it.
      if (o.turnEnd !== null) {
        if (o.turnEnd.error !== null) this.setHostError(t, { at: seq, error: o.turnEnd.error });
        else this.setHostError(t, null);
      }
    } else {
      const own = state !== undefined ? ownState(state) : ownObserved(observed);
      if (t.own !== null && seq < t.own.seq) return null;
      // A report of signals alone (a question, a tool call's end, the status line's numbers,
      // sent on their own, 4.14) says nothing of what the seat waits for: that stays.
      const signalsOnly =
        Object.keys(own.signals).length > 0 &&
        own.state === null &&
        own.turn === null &&
        own.backgroundTasks === null &&
        own.permissionMode === null &&
        waitingFor === null;
      if (!signalsOnly) t.ownWaitingFor = waitingFor;
      t.own = { seq, ...own };
      if (own.turn !== null) t.hookTurns = true;
      if (own.turn === "start") {
        this.turnStart(t, entered);
        t.lastTurnStart = seq;
      }
      if (own.turn === "end") {
        t.lastTurnEnd = seq;
        t.turnOpen = false;
        // Told by whether the command waits now, at the turn's end: no other end corrects it.
        t.listened = this.listens?.(line, seat) === true;
      }
      // 4.16: a turn a host error ended; cleared by a newer turn start, or a newer turn end
      // without an error (a turn happened, even if its start was not reported).
      if (own.turn === "end" && own.error !== null) {
        this.setHostError(t, { at: seq, error: own.error });
      } else if (own.turn !== null && t.hostError !== null && seq > t.hostError.at) {
        this.setHostError(t, null);
      }
      if (own.turn === "end" && own.backgroundTasks !== null)
        t.tasksAtTurnEnd = own.backgroundTasks;
      if (own.turn === "end" && own.backgroundTasks === null) t.tasksAtTurnEnd = null;
      if (own.permissionMode !== null) {
        this.checkPermissionMode(t, instance, own.permissionMode);
        this.o.store.reportedModes.set(instance.seq, own.permissionMode);
      }
      // 4.7: the signals and the account's quota, from the same report (a newer one only).
      if (Object.keys(own.signals).length > 0 || own.turn === "end") {
        const accountRef =
          instance.host === null || instance.hostEnv === null
            ? null
            : (this.o.accountRefOf?.(instance.host, instance.hostEnv) ?? null);
        this.o.signals?.report(instance.seq, own.signals, own.turn === "end", accountRef, {
          line,
          seat,
        });
      }
    }
    if (sessionId !== null && !hasSession)
      store.identities.reportSessionId(instance.seq, sessionId);
    if (caps !== null) this.updateCapabilities(t, instance, caps);
    t.lastReport = this.now();
    this.synthesize(t);
    for (const l of [...this.reportListeners]) {
      try {
        l(line, seat);
      } catch {
        // A listener's failure is its own.
      }
    }
    return null;
  }

  /**
   * 4.14: the items reported, each replaced whole (checked to be the reporter's own); push stays
   * off for a seat that skips confirmation.
   */
  private updateCapabilities(
    t: Tracked,
    instance: InstanceRecord,
    caps: Partial<Capabilities>,
  ): void {
    const part = { ...caps };
    // What the adapter reports now is what push comes back to when it reconnects (4.14).
    const reported: Partial<Pick<Capabilities, "push" | "confirms">> = {};
    if (caps.push !== undefined) reported.push = caps.push;
    if (caps.confirms !== undefined) reported.confirms = caps.confirms;
    if (Object.keys(reported).length > 0) {
      this.o.store.identities.setReported(instance.seq, reported);
    }
    // Judged so by an earlier version, before this one knew the host (adapters.ts clears it).
    if (t.skipsConfirmation && this.perBatch(t.seq)) t.skipsConfirmation = false;
    if (part.push !== undefined && t.skipsConfirmation) part.push = [];
    this.o.store.identities.updateCapabilities(instance.seq, part);
  }

  // ---- synthesis (4.11) ----

  private synthesize(t: Tracked): void {
    const instance = this.o.store.identities.instance(t.seq);
    const hasSession = instance !== null && instance.host !== null && instance.sessionId !== null;
    let next: SeatState;
    if (!hasSession) {
      next = t.own?.state ?? t.state;
    } else if (t.adapter === null) {
      next = t.state === "starting" ? "starting" : "unknown";
    } else {
      next = this.fromHost(t);
    }
    this.set(t, next);
  }

  /** The adapter's raw status to a state (4.11). */
  private fromHost(t: Tracked): SeatState {
    const a = t.adapter as AdapterReport;
    // The hook says a turn started after the adapter last observed the host, and has not said
    // it ended: a new turn (4.16 takes the hook's turn start for one), whatever the older report
    // says. The adapter reports only changes, so its busy may come a poll later.
    if (
      t.lastTurnStart !== null &&
      t.lastTurnStart > a.seq &&
      (t.lastTurnEnd === null || t.lastTurnStart > t.lastTurnEnd)
    ) {
      this.clearIdleTimer(t);
      return "working";
    }
    switch (a.hostStatus) {
      case "busy":
        // Only something in the background, and that is its own wait (4.11).
        if (a.hostState === "idle" && t.hostError === null && this.waitsItself(t)) {
          return this.idleOrRunning(t);
        }
        this.clearIdleTimer(t);
        // A busy report from before the turn ended with a host error is behind it.
        return t.hostError !== null ? "blocked" : "working";
      case "waiting":
        this.clearIdleTimer(t);
        return "blocked";
      case "idle":
        // 4.11, 4.16: a turn a host error ended is not done: blocked, not idle.
        if (t.hostError !== null) {
          this.clearIdleTimer(t);
          return "blocked";
        }
        return this.idleOrRunning(t);
      default:
        this.clearIdleTimer(t);
        return "unknown";
    }
  }

  /**
   * Whether what the host says is in the background is the conversation's own wait (4.11). Not
   * known, this process having started since: taken for it when the conversation has that on. The
   * window may be closed by now, and then no turn of it would ever say otherwise; whether it is,
   * or how long its command is given to connect again, WindowListening.gate sees to.
   */
  private waitsItself(t: Tracked): boolean {
    if (t.listened !== null) return t.listened;
    const i = this.o.store.identities.instance(t.seq);
    if (i === null || i.host === null || i.sessionId === null) return false;
    return this.o.store.windowListens.of(i.host, i.sessionId) !== null;
  }

  /**
   * What an adapter's report says of a host error (4.11 as of !268, 4.16): only that it is
   * over. A host error is known from how a turn ended (the hook's StopFailure, or an adapter's
   * `turn`: end), never from a status: a background session the
   * host lists idle with state blocked and no waitingFor may have ended on one (§12.1), but a
   * session taken for a seat lists the same after a normal turn (M1 walkthrough), so that is
   * synthesized as any idle is. A newer busy report (a new turn) clears a host error; so does
   * the host waiting on a person (permission, question: the new reason replaces the old).
   */
  private hostErrorFromAdapter(t: Tracked, seq: number, _waitingFor: string | null): void {
    const a = t.adapter as AdapterReport;
    if (t.hostError === null || seq <= t.hostError.at) return;
    if (a.hostStatus === "waiting" || a.hostStatus === "busy") this.setHostError(t, null);
  }

  /** Records whether the last turn ended with a host error, kept with the instance (4.16). */
  private setHostError(t: Tracked, value: { at: number; error: HostErrorClass } | null): void {
    const before = t.hostError;
    if (before?.at === value?.at && before?.error === value?.error) return;
    t.hostError = value;
    if (!this.stopped) this.o.store.identities.setHostError(t.seq, value);
  }

  /**
   * The host says idle; 4.11 does not take it at its word. A background session: its state must
   * not be working too. With a hook: the last turn end had no background tasks. Without: it has
   * stayed idle a little while (IDLE_SETTLE_MS). Otherwise running.
   */
  private idleOrRunning(t: Tracked): SeatState {
    const a = t.adapter as AdapterReport;
    if (a.hostState !== null) {
      this.clearIdleTimer(t);
      return a.hostState === "working" ? "running" : "idle";
    }
    if (t.hookTurns) {
      this.clearIdleTimer(t);
      return t.tasksAtTurnEnd === 0 || t.listened === true ? "idle" : "running";
    }
    const now = this.now();
    if (t.idleSince === null) t.idleSince = now;
    if (now - t.idleSince >= IDLE_SETTLE_MS) return "idle";
    if (t.idleTimer === null) {
      t.idleTimer = setTimeout(
        () => {
          t.idleTimer = null;
          this.synthesize(t);
        },
        IDLE_SETTLE_MS - (now - t.idleSince),
      );
      t.idleTimer.unref();
    }
    return "running";
  }

  private clearIdleTimer(t: Tracked): void {
    if (t.idleTimer !== null) clearTimeout(t.idleTimer);
    t.idleTimer = null;
    t.idleSince = null;
  }

  /**
   * Moves to `next`, with what the seat waits for combined from both kinds of reporter (the
   * seat's own first): turn boundaries and the run log on a change of state, the listeners on a
   * change of either.
   */
  private set(t: Tracked, next: SeatState): void {
    const prev = t.state;
    const prevWaitingFor = t.waitingFor;
    const prevOnError = t.setOnHostError;
    const onError = next === "blocked" && t.hostError !== null;
    t.waitingFor = next === "blocked" ? (t.ownWaitingFor ?? t.adapterWaitingFor) : null;
    t.setOnHostError = onError;
    if (prev === next && prevWaitingFor === t.waitingFor && prevOnError === onError) return;
    // Blocked for another reason than before (4.16: the new one replaces the old) is a change.
    if (prev !== next || prevOnError !== onError) {
      t.state = next;
      t.since = this.now();
      // Pending only while the seat stays idle since the first push: this is the next step.
      if (t.firstPush === "pending") {
        t.firstPush = "done";
        if (next === "blocked" && t.since - t.firstPushAt <= BLOCKED_AFTER_PUSH_MS) {
          this.skipConfirmation(t, "skip_permission_blocked");
        }
      }
      const store = this.o.store;
      // 4.14 "结束": becoming idle (from whatever state), and becoming busy right after idle.
      // starting, unknown, stopped and failed are neither idle nor busy.
      // A turn that starts here starts at the very moment of this step (turn_started_at equals
      // since): seat.wait's `after` compares the two.
      const at = new Date(t.since).toISOString();
      // 4.16: blocked on a host error counts as idle here (the session takes a new turn), except
      // that a now delivery put into the turn the error ended was likely not handled: it is
      // unconfirmed, not finished.
      const wasIdle = prev === "idle" || (prev === "blocked" && prevOnError);
      const isIdle = next === "idle" || onError;
      // running: the host is idle, but no end was told, as when a person cut the turn short.
      if (next === "idle" || next === "running") t.turnOpen = false;
      // The hook says which messages entered (4.14 `entered`): not guessed from these.
      const guess = !t.saysEntered;
      if (guess && wasIdle && BUSY.has(next) && !isIdle) {
        store.messaging.markBusyAfterIdle(t.line, t.seat, at);
      }
      if (guess && isIdle && !wasIdle) {
        if (onError) store.messaging.markNowUnconfirmed(t.line, t.seat);
        store.messaging.markIdle(t.line, t.seat, at);
      }
      if (prev !== next) this.record({ type: "state", line: t.line, seat: t.seat, reason: next });
    }
    const view = this.toView(t);
    for (const l of [...this.listeners]) {
      try {
        l(view);
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /**
   * The hook said turn:start: a turn started (4.14), and the take cycle saw the hook. What the
   * last turn end said of background tasks no longer holds: idle waits for this turn's end.
   * `entered`: the markers of what went in, when the hook says so; then only those are finished,
   * and it may be said in the middle of a turn, for what goes into it (#613).
   */
  private turnStart(t: Tracked, entered: string[] | null): void {
    const newTurn = !(t.turnOpen && t.state === "working");
    const at = new Date(this.now()).toISOString();
    t.turnOpen = true;
    t.tasksAtTurnEnd = null;
    t.listened = false;
    t.hookTurnInCycle = true;
    t.saysEntered = entered !== null;
    if (entered === null) this.o.store.messaging.markTurnSeen(t.line, t.seat, at);
    else {
      const { line, seat, seq: instance } = t;
      this.onEntered({ line, seat, instance, markers: entered, newTurn, at });
    }
  }

  /** Whether the hook of the seat's session says which messages entered it (4.14 `entered`). */
  saysEntered(line: string, seat: string): boolean {
    const seq = this.o.store.identities.seat(line, seat)?.instance?.seq;
    return seq !== undefined && this.tracked.get(seq)?.saysEntered === true;
  }

  /**
   * Whether it is known that no turn of the seat's session is open: idle, or its hook has told the
   * end of the last turn and the host is idle, or is busy with what that end said goes on in the
   * background (#1198). Not known otherwise: a turn may be, as after one that was cut short.
   */
  noTurnOpen(line: string, seat: string): boolean {
    const state = this.deliveryState(line, seat);
    if (state !== "running" && state !== "working") return state === "idle";
    const seq = this.o.store.identities.seat(line, seat)?.instance?.seq;
    const t = seq === undefined ? undefined : this.tracked.get(seq);
    if (t === undefined || t.lastTurnEnd === null) return false;
    // Null again from the start of a turn on. With none the host is yet to say that it is idle.
    if (state === "working" && (t.tasksAtTurnEnd ?? 0) === 0) return false;
    return t.lastTurnStart === null || t.lastTurnEnd > t.lastTurnStart;
  }

  /**
   * take expiry (4.14 "能力"): a whole idle → busy → idle from the adapter with no turn:start
   * from the hook in it means the hook is gone: take is cleared, with a run log entry. Called
   * only when the adapter's raw status changes.
   */
  private trackCycle(t: Tracked, status: string): void {
    const busy = status === "busy" || status === "waiting";
    if (status === "idle") {
      if (t.cycle === "busy" && !t.hookTurnInCycle) this.expireTake(t);
      t.cycle = "idle";
      t.hookTurnInCycle = false;
    } else if (busy && t.cycle === "idle") {
      t.cycle = "busy";
    }
  }

  private expireTake(t: Tracked): void {
    const store = this.o.store;
    const instance = store.identities.instance(t.seq);
    if (instance === null || instance.capabilities.take.length === 0) return;
    store.identities.updateCapabilities(t.seq, { take: [] });
    // Nobody says any more what entered: guessed from the turns again.
    t.saysEntered = false;
    this.record({ type: "degraded", line: t.line, seat: t.seat, reason: "take_expired" });
  }

  // ---- skipping confirmation (4.11) ----

  private checkPermissionMode(t: Tracked, instance: InstanceRecord, mode: string): void {
    const skip =
      instance.host === null
        ? []
        : (this.o.declarations.get(instance.host)?.skip_permission_modes ?? []);
    if (skip.includes(mode)) this.skipConfirmation(t, "skip_permission_hook");
    else if (t.skipsConfirmation && !this.heldIn(t, mode)) this.asksAgain(t, instance);
  }

  /** Whether the host held what was pushed in this very mode: then the mode says nothing new. */
  private heldIn(t: Tracked, mode: string): boolean {
    const { identities, reportedModes } = this.o.store;
    const why = identities.instance(t.seq)?.skipsConfirmation;
    return why === "skip_permission_blocked" && reportedModes.of(t.seq) === mode;
  }

  /**
   * Its person changed the mode of the running session (#1218): push is what its adapter reported
   * for it again. Should the host still hold what is pushed, the next push tells, as the first did.
   */
  private asksAgain(t: Tracked, instance: InstanceRecord): void {
    const { identities } = this.o.store;
    t.skipsConfirmation = false;
    t.firstPush = "none";
    identities.clearSkipsConfirmation(t.seq);
    this.record({ type: "degraded", line: t.line, seat: t.seat, reason: "skip_permission_over" });
    // With its adapter away there is none; it comes back with that (adapters.ts).
    if (instance.host !== null && this.o.online?.(instance.host) === true) {
      identities.updateCapabilities(t.seq, { push: instance.reported?.push ?? [] });
    }
  }

  /**
   * Once judged to skip confirmation, push is dropped until its hook tells of a mode that asks
   * (4.11, 4.14); the run log says on what grounds (a `degraded` reason of 4.14). Not of a host
   * whose batches each go to a process of their own: nothing holds those for a person to approve.
   */
  private skipConfirmation(t: Tracked, reason: SkipReason): void {
    if (t.skipsConfirmation || this.perBatch(t.seq)) return;
    t.skipsConfirmation = true;
    this.o.store.identities.setSkipsConfirmation(t.seq, reason);
    this.o.store.identities.updateCapabilities(t.seq, { push: [] });
    this.record({ type: "degraded", line: t.line, seat: t.seat, reason });
  }

  private perBatch(seq: number): boolean {
    const host = this.o.store.identities.instance(seq)?.host ?? null;
    return host !== null && perBatch(this.o.declarations.get(host));
  }

  // ---- tracking ----

  private track(line: string, seat: string, instance: InstanceRecord): Tracked {
    let t = this.tracked.get(instance.seq);
    if (t !== undefined) return t;
    // A new instance: whatever was tracked for the seat's earlier ones goes.
    for (const [seq, old] of this.tracked) {
      if (old.line === line && old.seat === seat) {
        this.clearIdleTimer(old);
        this.tracked.delete(seq);
      }
    }
    t = {
      line,
      seat,
      seq: instance.seq,
      instance: instance.instance,
      adapter: null,
      own: null,
      hookTurns: false,
      listened: null,
      tasksAtTurnEnd: null,
      idleSince: null,
      idleTimer: null,
      state: "unknown",
      since: this.now(),
      waitingFor: null,
      adapterWaitingFor: null,
      ownWaitingFor: null,
      adapterSeq: null,
      cycle: "none",
      hookTurnInCycle: false,
      // Judged before a restart: it still holds (push stays off).
      skipsConfirmation: instance.skipsConfirmation !== null,
      firstPush: "none",
      firstPushAt: 0,
      lastReport: null,
      // Kept across a restart (4.16).
      hostError:
        instance.hostError === null
          ? null
          : {
              at: instance.hostError.at,
              error: HOST_ERROR_CLASSES.has(instance.hostError.error)
                ? (instance.hostError.error as HostErrorClass)
                : "unknown",
            },
      hostNote: null,
      readOnlyEnds: 0,
      setOnHostError: false,
      lastTurnStart: null,
      turnOpen: false,
      saysEntered: false,
      lastTurnEnd: null,
    };
    this.tracked.set(instance.seq, t);
    // Being bound by its adapter's started: starting from the first look (4.7).
    if (this.binding.has(`${line}\u0000${seat}`)) this.set(t, "starting");
    // 4.11: an instance the launcher started with a mode that skips confirmation (declared in
    // config.json). A session someone opened and the seat later claimed is not started so.
    const declared = this.o.declaredPermissionMode?.(line, seat) ?? null;
    if (
      declared !== null &&
      instance.host !== null &&
      this.o.store.identities.launched(instance.seq)
    ) {
      const skip = this.o.declarations.get(instance.host)?.skip_permission_modes ?? [];
      // What its hook told of since goes before how it was started, over a restart too.
      const mode = this.o.store.reportedModes.of(instance.seq) ?? declared;
      if (skip.includes(mode)) this.skipConfirmation(t, "skip_permission_declared");
    }
    return t;
  }

  private toView(t: Tracked): StateView {
    const hostError = t.state === "blocked" && t.setOnHostError;
    const error = hostError ? (t.hostError?.error ?? null) : null;
    return {
      line: t.line,
      seat: t.seat,
      instance: t.instance,
      state: t.state,
      since: new Date(t.since).toISOString(),
      waitingFor: t.waitingFor,
      skipsConfirmation: t.skipsConfirmation,
      lastActive: t.lastReport === null ? null : new Date(t.lastReport).toISOString(),
      hostError,
      hostNote:
        t.hostNote === null
          ? null
          : {
              note: t.hostNote,
              batches: t.hostNote === "read_only_for_now" ? t.readOnlyEnds : 0,
            },
      attention:
        error === null
          ? null
          : {
              reason: error === "quota" || error === "account" ? error : "host_error",
              since: new Date(t.since).toISOString(),
              error,
            },
    };
  }

  private record(e: Omit<RunEvent, "ts">): void {
    this.o.store.appendEvent({ ts: new Date(this.now()).toISOString(), ...e });
  }

  /** Now, on the clock states are recorded by (turn starts elsewhere are recorded by it too). */
  clock(): number {
    return this.now();
  }

  /** Stops the idle timers and ignores late adapter closes (the local process stopping). */
  stop(): void {
    this.stopped = true;
    for (const t of this.tracked.values()) this.clearIdleTimer(t);
  }
}

function observedAdapter(value: unknown): {
  hostStatus: string | null;
  hostState: string | null;
  signals: RawSignals;
  /** A turn ended (4.14 `turn`: end), and with which host error, if one ended it. */
  turnEnd: { error: HostErrorClass | null } | null;
  /** 4.14 `host_note`; null for none, and for one not known here. */
  note: HostNoteCode | null;
  /** It holds signals, or how a turn ended, and nothing of the host's status. */
  noStatus: boolean;
} {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw bad("an adapter's observed is {host_status?, host_state?, waiting?, question?, ...}");
  }
  const o = value as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    // 4.14 (a guardrail): what only a seat's own connection says is not an adapter's to say.
    // Any other field this process does not know is dropped.
    if (OWN_FIELDS.includes(k)) {
      throw new ProtocolError("not_allowed", `an adapter does not report observed.${k}`);
    }
  }
  // Absent when the host gave no status: nothing to go by, so unknown (4.7: never idle unsure).
  const hostStatus = optionalText(o["host_status"], "observed.host_status");
  const hostState = optionalText(o["host_state"], "observed.host_state");
  // 4.14 `waiting` (4.16's classification) is known but not used in the first version (v1-scope
  // §3: no attention): checked, a value not one of its own counting as unknown, and dropped. The
  // report is taken all the same: refusing it would lose what else it says.
  void waitingOf(o["waiting"]);
  // The signals of an instance it holds (4.14), checked where they are synthesized (signals.ts).
  const signals: RawSignals = {};
  for (const k of ADAPTER_SIGNAL_FIELDS) {
    if (k in o) (signals as Record<string, unknown>)[k] = o[k];
  }
  // How a turn ended, where only the adapter sees it (a host run a process per batch). Its start
  // is the busy status.
  const turn = o["turn"];
  if (turn !== undefined && turn !== "end") throw bad("an adapter's observed.turn is end");
  const error = turnError(o);
  const turnEnd = turn === undefined ? null : { error };
  const noStatus =
    (Object.keys(signals).length > 0 || turnEnd !== null) &&
    !("host_status" in o) &&
    !("host_state" in o);
  const said = o["host_note"];
  const known = typeof said === "string" && HOST_NOTES.has(said);
  const note = known ? (said as HostNoteCode) : null;
  return { hostStatus, hostState, signals, turnEnd, note, noStatus };
}

/** The signals an adapter may report for an instance it holds (4.14). */
const ADAPTER_SIGNAL_FIELDS = ["question", "tool_done", "context_window"];

/** What only a seat's own connection reports (4.14): refused from an adapter (a guardrail). */
const OWN_FIELDS = ["background_tasks", "background", "permission_mode", "rate_limits"];

/** The raw observations of the signals a seat's own connection may report (4.7, 4.14). */
const SIGNAL_FIELDS = ["question", "tool_done", "background", "context_window", "rate_limits"];

/** What only an adapter reports (4.14): refused from a seat's own connection (a guardrail). */
const ADAPTER_FIELDS = ["host_status", "host_state", "waiting", "host_note"];

/**
 * 4.16: a turn a host error ended reports turn: end with the error's class; a class this process
 * does not know counts as unknown. host_error (the host's own category, only for people to read)
 * is checked and, with no attention to show it in the first version, dropped.
 */
function turnError(o: Record<string, unknown>): HostErrorClass | null {
  const error = o["error"];
  const hostError = o["host_error"];
  if ((error !== undefined || hostError !== undefined) && o["turn"] !== "end") {
    throw bad("observed.error and observed.host_error come with turn: end");
  }
  if (error !== undefined && (typeof error !== "string" || error === "")) {
    throw bad("observed.error must be a non-empty string");
  }
  if (hostError !== undefined && typeof hostError !== "string") {
    throw bad("observed.host_error must be a string");
  }
  if (error === undefined) return null;
  return HOST_ERROR_CLASSES.has(error as string) ? (error as HostErrorClass) : "unknown";
}

/** The markers of 4.14 `entered`; null when the report has none. Those not of a marker's form match nothing. */
function enteredOf(value: unknown): string[] | null {
  if (value === undefined) return null;
  const ok =
    Array.isArray(value) &&
    value.length <= ENTERED_MAX &&
    value.every((m) => typeof m === "string" && m.length <= 64);
  if (!ok) throw bad(`entered must be at most ${ENTERED_MAX} markers`);
  return value as string[];
}

function ownObserved(value: unknown): Omit<OwnReport, "seq"> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw bad("a seat's observed is an object");
  }
  const o = value as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    // 4.14 (a guardrail): what an adapter reports is not a seat's own connection's to say.
    // Any other field this process does not know is dropped: it gives nothing, and refusing
    // the whole report over it would lose the turn's end with it (#326).
    if (ADAPTER_FIELDS.includes(k)) {
      throw new ProtocolError(
        "not_allowed",
        `a seat's own connection does not report observed.${k}`,
      );
    }
  }
  // The signals' raw observations: checked where they are synthesized (signals.ts), one that
  // does not pass counting as unknown, never refusing the report.
  const signals: RawSignals = {};
  for (const k of SIGNAL_FIELDS) {
    if (k in o) (signals as Record<string, unknown>)[k] = o[k];
  }
  const tasks = o["background_tasks"];
  if (tasks !== undefined && (typeof tasks !== "number" || !Number.isInteger(tasks) || tasks < 0)) {
    throw bad("observed.background_tasks must be a non-negative integer");
  }
  const turn = o["turn"];
  if (turn !== undefined && turn !== "start" && turn !== "end") {
    throw bad("observed.turn must be start or end");
  }
  const error = turnError(o);
  return {
    signals,
    state: null,
    backgroundTasks: (tasks as number | undefined) ?? null,
    turn: (turn as "start" | "end" | undefined) ?? null,
    permissionMode: optionalText(o["permission_mode"], "observed.permission_mode"),
    error,
  };
}

function ownState(value: unknown): Omit<OwnReport, "seq"> {
  if (typeof value !== "string" || !HARNESS_STATES.has(value)) {
    throw bad(`state must be one of ${[...HARNESS_STATES].join(", ")}`);
  }
  return {
    signals: {},
    state: value as SeatState,
    backgroundTasks: null,
    turn: null,
    permissionMode: null,
    error: null,
  };
}

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value === "" || Buffer.byteLength(value) > MAX_TEXT) {
    throw bad(`${field} must be a string of 1 to ${MAX_TEXT} bytes`);
  }
  return value;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return requiredText(value, field);
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

/** An adapter's `waiting` (4.16): permission, question or other; anything else unknown. */
export function waitingOf(value: unknown): "permission" | "question" | "other" | "unknown" | null {
  if (value === undefined || value === null) return null;
  return value === "permission" || value === "question" || value === "other" ? value : "unknown";
}
