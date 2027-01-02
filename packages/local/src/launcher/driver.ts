// The launcher's driver (specification 4.8, 4.14): feeds the planner from the local
// configuration, the rules, the store and the adapters, carries its actions out through the
// adapter interface, and records what happens to every launch. The adapter side of the
// interface and the identities' launch credentials are injected.
//
// Planning runs when the launcher starts, on a timer (launcher.recheck_seconds, and sooner when
// a backoff or a limit ends), when an adapter reports a result, and on poke() (a change of the
// local configuration or the rules, an adapter coming online, a wakeable message). It is never
// re-entered: a trigger while planning plans once more afterwards.

import { UNSEEN } from "../cloud/join.ts";
import type { Access, ReplyBlocked, SeatAccess } from "../local/seat-access.ts";
import type { LauncherRecords, LaunchRow } from "../local/store/launcher.ts";
import type { RunEvent } from "../local/store/store.ts";
import type { Config, DeclaredSeat, Start } from "../protocol/config.ts";
import { instanceEnv } from "../protocol/config.ts";
import {
  type AccountNotTakenIn,
  type Action,
  type Current,
  HOUR_MS,
  plan,
  type Reason,
  type SeatInput,
  type SeatSpec,
  type StartFailure,
  startFingerprint,
  WAIT_FOR_SESSION,
  type WaitingForSession,
} from "./plan.ts";
import { type Digest, keptAsIs } from "./start-env.ts";
import { type LauncherView, launcherView } from "./view.ts";

/** An instance ended for a stale holder is stopped by then at the latest, busy or not (4.14). */
export const STALE_STOP_MAX_MS = 10 * 60_000;

// ---- the adapter interface (the local process's side of the adapters implements it) ----

/** 4.14's `launch` event, without the stream: `start.env` is assembled (4.11). */
export interface LaunchEvent {
  launch: string;
  line: string;
  seat: string;
  start: {
    argv: string[];
    cwd: string;
    permission_mode: string | null;
    /** Empty when the declaration has none, never null: the adapter then sends its host none. */
    prompt: string;
    env: Record<string, string>;
    /** 4.15 `start.options`, as checked against the adapter's declaration. */
    options: Record<string, string>;
  };
  /** The session to resume, or null for a fresh start. */
  resume: string | null;
  /** The launch that first started this session (4.14): this one for a fresh start. */
  first_launch: string;
  /**
   * For a seat whose sandbox keeps it from batolin's endpoint (4.14 `seat_socket_modes`): its own,
   * which BATOLIN_SOCKET names too, or null, with why. Absent for any other seat.
   */
  seat_socket?: string | null;
  reply_blocked?: string | null;
  /**
   * In the `instances` event, where start.env has a credential issued again (4.11): what names it,
   * said back in seat.report with a batch begun with it, and with that batch's end.
   */
  credential_ref?: string;
}

/** An instance to stop; the adapters' side adds session_id, pid and host_env (4.14 `stop`). */
export interface InstanceRef {
  line: string;
  seat: string;
  instance: string;
}

/** What the local process asks of the adapters. */
export interface AdapterPort {
  /** Whether an adapter of this host kind is online (the callers' adapter slots). */
  online(kind: string): boolean;
  /** Pushes a `launch` event to the adapter of this kind. */
  launch(kind: string, event: LaunchEvent): void;
  /** Pushes a `stop` event to the adapter of this kind. */
  stop(kind: string, ref: InstanceRef): void;
  /**
   * A session as its adapter last listed it: idle, busy, gone (missing from its last two full
   * lists) or unknown (no list yet). For an instance detached from its seat (seat rebind).
   */
  sessionState?(kind: string, sessionId: string): "idle" | "busy" | "gone" | "unknown";
  /** What the instances of this kind start their batches with is known now (`instances`, 4.14). */
  instancesAnew?(kind: string): void;
}

/**
 * No adapter online for any host (until the adapters' side is wired in): declared seats are
 * reported with no_adapter, and nothing is launched or stopped.
 */
export const NO_ADAPTERS: AdapterPort = {
  online: () => false,
  launch: (kind) => {
    throw new Error(`no ${kind} adapter online`);
  },
  stop: () => {},
};

/** 4.14 `adapter.started`, with the host kind of the adapter that reported it. */
export interface StartedReport {
  launch: string;
  host: string;
  session_id: string;
  /** Null for a per_batch host's conversation with no process now (4.14). */
  pid: number | null;
  /** The host process's start time from the process table, when known. */
  start?: number | null;
  capabilities?: { push: string[]; take: string[]; confirms: boolean };
}

/** What the adapters report back (the adapters' side calls these on the launcher). */
export interface AdapterListener {
  /** 4.14 `adapter.started`. Throws when the launch cannot be bound (the identities refuse it). */
  started(report: StartedReport): { instance: string };
  /**
   * 4.14 `adapter.failed`: `reason` is for people, `code` a class of failure with a fixed syntax
   * (as of !265), absent or unknown for an ordinary failure.
   */
  failed(report: { launch: string; reason: string; code?: string }): void;
  /** 4.14 `adapter.exited`. */
  exited(report: InstanceRef): void;
  /** The adapter of this kind went away: its launches with no result have failed. */
  adapterGone(kind: string): void;
  /** A session a launch failed for as `still_running` is in the host's list no more. */
  sessionClosed?(kind: string, sessionId: string): void;
}

/** The identities' launch credentials (store.identities). */
export interface LaunchCredentials {
  /**
   * Returns a new credential: a fresh start revokes the seat's earlier ones, a resume once the
   * resumed run is bound. A resume throws unless the session is the seat's current one.
   */
  issueLaunchCredential(
    line: string,
    seat: string,
    resume: { sessionId: string } | null,
  ): { credential: string; launch: string };
  /**
   * Creates the instance and binds the credential. Idempotent for a launch already started.
   * Throws when the launch failed, its credential was revoked, or it is not the seat's latest
   * launch; a launch that timed out or lost its adapter can still start while it is the latest.
   */
  bindStarted(
    launch: string,
    started: {
      host: string;
      sessionId: string;
      pid: number | null;
      start?: number | null;
      capabilities?: { push: string[]; take: string[]; confirms: boolean };
    },
  ): { instance: string };
  /**
   * `failed` revokes a fresh start's credential; `timeout` and `adapter_gone` leave the launch
   * orphaned (an adapter claiming the instance later binds it). A failed resume leaves the
   * session's previous started launch, and its credential, in effect.
   */
  failLaunch(launch: string, reason: "failed" | "timeout" | "adapter_gone"): void;
}

/** Whether a seat's synthesized state is idle (4.7). Default: never, so nothing is stopped. */
export interface IdleSource {
  isIdle(line: string, seat: string): boolean;
}

/** Whether an on_message seat has a pending message that can wake it (4.8; the delivery layer). */
export interface WakeSource {
  canWake(line: string, seat: string): boolean;
}

/**
 * 4.10: the launches that count as a wake of the seat (an `always` seat's, not one a person
 * asked for with seat start, not an on_message seat's).
 */
export interface Usage {
  chargeStart(line: string, seat: string): void;
}

/** The hours without work (0061): whether batolin starts the seat of its own accord. */
export interface StartHours {
  startsNone(line: string, seat: string): boolean;
}

/** An instance on a declared seat that batolin did not start (a claimed session). */
export interface ClaimedInstances {
  current(line: string, seat: string): string | null;
  /** The host kind of that instance, when known (for per_batch, 4.8). */
  host?(line: string, seat: string): string | null;
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const NODE_TIMERS: Timers = {
  set: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clear: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface LauncherOptions {
  /**
   * The data directory's disabled mark (4.13 uninstall): while it is there no instance is
   * started, whatever its seat's run (a local process doctor started must not bring back what
   * uninstall stopped). Checked at each launch; the plan is rechecked regularly.
   */
  disabled?: () => boolean;
  /** A line being removed from this device (4.13): nothing is started there. */
  closed?: (line: string) => boolean;
  /** The local configuration (ConfigStore). */
  config: { view(): { config: Config | null }; configInvalid(): boolean };
  /** A declared seat on a line on the cloud not registered there yet (5.0): not started. */
  notRegistered?: (line: string, seat: string) => boolean;
  /** Its last automatic registration's error (launcher.not_registered, !213). */
  lastRegistrationError?: (
    line: string,
    seat: string,
  ) => { code: string; device: string | null } | null;
  /** The rules (RulesStore): a line's rules with no valid version start none of its seats. */
  rules: { view(line: string): { rules: unknown } };
  records: LauncherRecords;
  credentials: LaunchCredentials;
  adapters: AdapterPort;
  /** Writes a run log event (store.appendEvent). */
  record: (event: RunEvent) => void;
  /** The local protocol's socket, for the instances' BATOLIN_SOCKET. */
  socket: string;
  /** The local process's environment, for the base variables and env_pass (4.11). */
  env?: Readonly<Record<string, string | undefined>>;
  /**
   * The session-only variables the adapters declared, kept while they are offline (4.11): an
   * instance never gets them, beside the built-in list.
   */
  sessionOnlyEnv?: () => readonly string[];
  /** A host's account variables (4.14 `account_env`): an empty one is not handed on (4.11). */
  accountEnv?: (host: string) => readonly string[];
  /**
   * The environment a seat's instance gets, PATH without what its session can write (4.11), and
   * what is recorded of the entries left out; empty for none.
   */
  seatEnv?: (
    host: string,
    start: { argv: readonly string[]; cwd: string; permission_mode: string | null },
    env: Record<string, string>,
  ) => { env: Record<string, string>; left: string };
  idle?: IdleSource;
  wake?: WakeSource;
  hours?: StartHours;
  usage?: Usage;
  claimed?: ClaimedInstances;
  /** Whether a host kind declared `instances: per_batch` (4.14); default never. */
  perBatch?: (kind: string) => boolean;
  exists?: (path: string) => boolean;
  /**
   * Whether a host's settings in config.json fail the checks against what its adapter declared
   * (4.15); default never. Its seats are not started and show as failed until fixed.
   */
  hostSettingsInvalid?: (kind: string, config: Config) => boolean;
  /**
   * Why what runs with `env` may not: its account has to be taken in first and is not (4.8);
   * null when it may (the default).
   */
  notTakenIn?: (
    kind: string,
    env: Readonly<Record<string, string>>,
    config: Config,
  ) => AccountNotTakenIn | null;
  /**
   * The variables to give what starts with `env`, its account being the host's default one, taken
   * in by its directory's name (4.8); null when it needs none (the default).
   */
  accountName?: (
    kind: string,
    env: Readonly<Record<string, string>>,
    config: Config,
  ) => Record<string, string> | null;
  /**
   * Why a seat of `kind` started like this may not be (4.8 "沙箱改得了 batolin 自己的，不启动"), for a
   * person; null when it may (the default).
   */
  covers?: (
    kind: string,
    start: Pick<Start, "argv" | "cwd" | "permission_mode" | "env" | "env_pass">,
  ) => string | null;
  now?: () => number;
  random?: () => number;
  timers?: Timers;
  log?: (line: string) => void;
  /** Called after each plan: the seats' reports (view()) may have changed. */
  onPlanned?: () => void;
}

const seatKey = (line: string, seat: string) => `${line}\u0000${seat}`;

/** The reason of a seat whose sandbox could write batolin's own (local/sandbox-cover.ts). */
const SANDBOX_COVERS = "sandbox_covers_batolin";

/** The longest `message` of a start_failed (4.14), in characters. */
export const START_FAILED_MESSAGE_MAX = 256;

/** A launch's failure as the state object keeps it (4.14 launcher `start_failed`). */
function startFailure(at: number, reason: string | null, message: string): StartFailure {
  const clean = [...message.replace(new RegExp(`[${UNSEEN}]`, "gu"), "")];
  return { at, reason, message: clean.slice(0, START_FAILED_MESSAGE_MAX).join("") };
}

/** The working directory in a launch's start fingerprint (startFingerprint: its third item). */
function cwdOf(fingerprint: string): string {
  try {
    const cwd = (JSON.parse(fingerprint) as unknown[])[2];
    return typeof cwd === "string" ? cwd : "";
  } catch {
    return "";
  }
}

/** A reason in words, for the run log's `reason` (free text on these events, 4.14). */
export function describeReason(r: Reason): string {
  switch (r.code) {
    case "too_many_restarts":
      return `restarted ${r.restarts} times within ${r.window_ms / 60_000} minutes`;
    case "requires_missing":
      return `required path missing: ${r.path}`;
    case "host_untrusted":
      return `the host has not been trusted in ${r.cwd}: open it there once and accept the trust prompt, then seat clear`;
    case "waiting_for_session":
      return `session ${r.session_id} is open elsewhere: waiting for it to be closed`;
    case "account_not_taken_in":
      return `the ${r.kind} account it runs in is not taken in`;
    case "no_adapter":
      return `no ${r.kind} adapter online`;
    case "host_settings_invalid":
      return `the ${r.kind} settings in config.json fail the checks against its adapter (see batolin rules check)`;
    case "start_failed":
      return `its launch failed (${r.reason ?? "no code"}): ${r.message}; ${
        r.retry === "none" ? "not tried again until seat clear" : "tried again on a message"
      }`;
    default:
      return r.code;
  }
}

/** A seat's wait for its session: the host's kind, and how long between the last two tries. */
type Waiting = WaitingForSession & { kind: string; wait: number };

export class Launcher implements AdapterListener {
  /** The launches stopAll marked as stopped by batolin (unmarkUnstopped takes it back). */
  private readonly markedByStopAll = new Set<string>();
  /** Seats waiting for the session they are to go on in, open elsewhere (4.8), by seatKey. */
  private readonly waiting = new Map<string, Waiting>();
  /** The launches asked to stop because their account is not taken in, until they exit. */
  private readonly stoppedForAccount = new Set<string>();
  /**
   * Seats a person asked to start with seat start, not started yet only because their adapter
   * is offline: that start, once it goes out, is no wake (4.10). Kept only while the seat waits
   * for its adapter; see dropStaleAsks.
   */
  private readonly askedFor = new Set<string>();
  /** What was left out of each seat's PATH the last time: the same is recorded once. */
  private readonly shortened = new Map<string, string>();
  private readonly o: Required<
    Pick<LauncherOptions, "env" | "idle" | "wake" | "usage" | "claimed" | "exists" | "now">
  > &
    LauncherOptions;
  private readonly timers: Timers;
  private readonly random: () => number;
  private readonly log: (line: string) => void;
  /** The current report for each seat (the state object's `launcher`, through view()). */
  /** Since when each such seat is known not to start: its report's `at` stays the same. */
  private readonly coveredSince = new Map<string, number>();
  private readonly reports = new Map<string, Reason>();
  /**
   * The stops this process has pushed, by launch handle, with the host kind. A stop recorded but
   * not pushed (the adapter was offline, or an earlier local process went down first) is pushed
   * at the next plan with the adapter online.
   */
  private readonly sentStops = new Map<string, string>();
  /** Launch timers by launch handle. */
  /**
   * start.env of each launch that runs, with its values: in memory alone (4.11). What was launched
   * before this process began is put together again (startEnv).
   */
  private readonly startEnvs = new Map<string, Readonly<Record<string, string>>>();
  /** The host's command that was not found here (plan.ts): set by who starts the adapters. */
  programMissing: (kind: string) => string | null = () => null;
  /** What waited for the seat (holds) can go now: set by who hands it over. */
  released: (line: string, seat: string) => void = () => {};
  /** The launches an adapter was told of without their environment, which was not known. */
  private readonly toldWithout = new Set<string>();
  private readonly launchTimers = new Map<string, unknown>();
  /** Which of the two shared limits held the last plan back (degraded is written on a change). */
  private limitsHit = { instances: false, starts: false };
  private timer: unknown = null;
  private planning = false;
  private again = false;
  private stopped = true;
  private lastPrune = Number.NEGATIVE_INFINITY;

  constructor(options: LauncherOptions) {
    this.o = {
      env: process.env,
      idle: { isIdle: () => false },
      wake: { canWake: () => false },
      usage: { chargeStart: () => {} },
      claimed: { current: () => null },
      exists: () => true,
      now: Date.now,
      ...options,
    };
    this.timers = options.timers ?? NODE_TIMERS;
    this.random = options.random ?? Math.random;
    this.log = options.log ?? (() => {});
  }

  /**
   * Starts planning. Launches an earlier local process left without a result are failures: no
   * adapter will report them to this one (an adapter that claims the instance later binds the
   * orphaned launch).
   */
  start(): void {
    this.stopped = false;
    const now = this.o.now();
    for (const l of this.o.records.active()) {
      if (l.result === "pending") {
        this.settleFailure(
          l,
          "adapter_gone",
          now,
          "the local process restarted before the launch started",
        );
      }
    }
    this.poke();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = null;
    for (const t of this.launchTimers.values()) this.timers.clear(t);
    this.launchTimers.clear();
  }

  /**
   * local.stop with instances (4.14, 4.13 uninstall): planning stops (nothing more is started),
   * and every launch not over, started or still pending, detached or not, is recorded as stopped
   * by batolin, so its exit is not abnormal and the next start brings an always seat up as
   * usual. A started one is asked to stop now (while its adapter is online); a pending one is
   * asked as soon as it starts (started()). Returns them, with whether their adapter is online.
   */
  stopAll(): {
    launch: string;
    line: string;
    seat: string;
    instance: string | null;
    online: boolean;
  }[] {
    this.stop();
    const out: {
      launch: string;
      line: string;
      seat: string;
      instance: string | null;
      online: boolean;
    }[] = [];
    for (const l of this.o.records.active()) {
      const online = this.o.adapters.online(l.kind);
      // Marked only where a stop can be pushed: one whose adapter is offline is left to the
      // person (4.14), and the next local process must not stop it in their place.
      if (online && !l.stoppedByUs) {
        this.o.records.markStopping(l.launch);
        this.markedByStopAll.add(l.launch);
      }
      if (online && l.result === "started") this.requestStop({ ...l, stoppedByUs: true });
      out.push({ launch: l.launch, line: l.line, seat: l.seat, instance: l.instance, online });
    }
    return out;
  }

  /**
   * A line being removed (4.13 "清掉什么", step 2): every instance of ours on it is asked to stop,
   * as seat.stop does, one still starting as soon as it has; nobody's else. Returns how many are
   * not over yet: asked again, it asks no instance twice.
   */
  stopLine(line: string): number {
    const mine = this.o.records.active().filter((l) => l.line === line);
    for (const l of mine) {
      if (!l.stoppedByUs) this.o.records.markStopping(l.launch);
      if (l.result === "started") this.requestStop({ ...l, stoppedByUs: true });
    }
    return mine.length;
  }

  /**
   * The launches stopAll marked that did not stop in time: the mark taken back, so the next
   * local process leaves them running (they are the person's to close, 4.14). A launch marked
   * before stopAll keeps its mark.
   */
  unmarkUnstopped(launches: readonly string[]): void {
    for (const id of launches) {
      if (this.markedByStopAll.delete(id)) this.o.records.unmarkStopping(id);
    }
  }

  /** Which of these launches are not over yet (pending, or started and not exited). */
  running(
    launches: readonly string[],
  ): { launch: string; line: string; seat: string; instance: string | null }[] {
    const ids = new Set(launches);
    return this.o.records
      .active()
      .filter((l) => ids.has(l.launch))
      .map((l) => ({ launch: l.launch, line: l.line, seat: l.seat, instance: l.instance }));
  }

  /** Plans now (or right after the plan in progress). */
  poke(): void {
    if (this.stopped) return;
    if (this.planning) {
      this.again = true;
      return;
    }
    this.planning = true;
    try {
      do {
        this.again = false;
        this.planOnce();
      } while (this.again && !this.stopped);
      this.dropStaleAsks();
    } finally {
      this.planning = false;
    }
    this.o.onPlanned?.();
  }

  /** The seat's current report (why it is not running, or not as declared), if any. */
  reason(line: string, seat: string): Reason | null {
    return this.reports.get(seatKey(line, seat)) ?? null;
  }
  /**
   * The state object's `launcher` for the seat (4.14): the reason it was marked failed while it
   * is failed (persisted), else its current report.
   */
  view(line: string, seat: string): LauncherView | null {
    const failed = this.o.records.seat(line, seat).failed;
    return launcherView(failed ?? this.reason(line, seat));
  }

  // ---- seat controls (the seat.start / seat.stop / seat.clear requests, seat-control.ts) ----

  /** `batolin seat stop`: stops our instance and pauses automatic starts (4.8). */
  pauseSeat(line: string, seat: string): void {
    // The planner stops our instance of a paused seat, also one whose launch is still out.
    this.o.records.updateSeat(line, seat, { paused: true });
    this.poke();
  }

  /**
   * `batolin seat start`: resumes automatic starts; a start a person asked for is not a restart.
   */
  resumeSeat(line: string, seat: string): void {
    // Only the launch this seat start brings about is one a person asked for (4.10): the plan
    // runs here, at once, and the mark goes after it unless the seat now waits for its adapter.
    this.askedFor.add(seatKey(line, seat));
    this.tryNow(line, seat);
    this.o.records.updateSeat(line, seat, { paused: false, lastExit: null });
    this.poke();
  }

  /**
   * `batolin seat start --new-session`: gives the seat's last session up, whose conversation is
   * not carried over, and starts afresh, whatever kept the seat down.
   *
   * Optional `beforeResume` runs after `resumeFailed` and `paused: true` are recorded and before
   * `resumeSeat` pokes the planner, so a handoff brief can be queued without prematurely waking
   * the previous session and is already in the queue when `resumeSeat` runs with `askedFor` set
   * (covering both `on_message` seats during closed hours and `always` seats on first turn).
   */
  startAfresh(line: string, seat: string, beforeResume?: () => void): void {
    const last = this.o.records.seat(line, seat).lastSession;
    this.o.records.updateSeat(line, seat, {
      ...(beforeResume === undefined ? {} : { paused: true }),
      failed: null,
      failedAt: null,
      startFailed: null,
      ...(last === null ? {} : { resumeFailed: last.session_id }),
    });
    this.o.records.clearRestarts(line, seat);
    try {
      beforeResume?.();
    } finally {
      this.resumeSeat(line, seat);
    }
  }

  /**
   * After a plan: a seat start's mark stays only while its seat still waits for its adapter
   * (no_adapter) and has not been started. Anything else (it was started, stopped again, is
   * failed, running, gone from the configuration) ends it, so no mark lingers for a later,
   * unrelated start.
   */
  private dropStaleAsks(): void {
    for (const k of this.askedFor) {
      if (this.reports.get(k)?.code !== "no_adapter") this.askedFor.delete(k);
    }
  }

  /**
   * `batolin seat clear`: clears failed, and the restarts that led to it. The start that follows
   * is one a person asked for, so not a restart either.
   */
  clearSeat(line: string, seat: string): void {
    this.o.records.updateSeat(line, seat, {
      failed: null,
      failedAt: null,
      lastExit: null,
      startFailed: null,
    });
    this.o.records.clearRestarts(line, seat);
    this.tryNow(line, seat);
    this.poke();
  }

  // ---- what the adapters report ----

  started(report: StartedReport): { instance: string } {
    const l = this.o.records.launch(report.launch);
    if (l === null) throw new Error(`unknown launch ${report.launch}`);
    if (l.result === "started" && l.instance !== null) return { instance: l.instance };
    // The identities decide whether the launch can still start (a late report after a timeout
    // can, unless a newer launch was issued); their refusal reaches the adapter.
    const bound = this.o.credentials.bindStarted(report.launch, {
      host: report.host,
      sessionId: report.session_id,
      pid: report.pid,
      ...(report.start !== undefined ? { start: report.start } : {}),
      ...(report.capabilities !== undefined ? { capabilities: report.capabilities } : {}),
    });
    const now = this.o.now();
    this.clearLaunchTimer(l.launch);
    this.o.records.settle(l.launch, "started", now, {
      instance: bound.instance,
      sessionId: report.session_id,
    });
    // Asked to stop while it was pending (stopAll): stopped now that it runs.
    const settled = this.o.records.launch(l.launch);
    if (settled?.stoppedByUs === true) this.requestStop(settled);
    const waited = this.waiting.get(seatKey(l.line, l.seat));
    this.waiting.delete(seatKey(l.line, l.seat));
    // The session's first launch, as the launch event named it.
    this.o.records.updateSeat(l.line, l.seat, {
      lastSession: {
        session_id: report.session_id,
        start: l.start,
        first_launch: l.firstLaunch ?? l.launch,
      },
      resumeFailed: null,
      lastExit: null,
      startFailed: null,
    });
    this.o.record({
      ts: new Date(now).toISOString(),
      type: "started",
      line: l.line,
      seat: l.seat,
      reason:
        (l.mode === "resume"
          ? `instance ${bound.instance} resumed`
          : `instance ${bound.instance}`) +
        (waited === undefined
          ? ""
          : `, after waiting since ${new Date(waited.since).toISOString()} for session ${waited.session_id} to be closed`),
    });
    this.poke();
    return bound;
  }

  failed(report: { launch: string; reason: string; code?: string }): void {
    const l = this.o.records.launch(report.launch);
    if (l === null || l.result !== "pending") return;
    const now = this.o.now();
    if (report.code === "host_untrusted") {
      // 4.14: the seat is failed until a person accepts the trust prompt and clears it; not an
      // abnormal exit, so not counted towards the backoff.
      const reason: Reason = { code: "host_untrusted", cwd: cwdOf(l.start) };
      this.clearLaunchTimer(l.launch);
      this.o.credentials.failLaunch(l.launch, "failed");
      this.o.records.settle(l.launch, "failed", now);
      this.o.records.updateSeat(l.line, l.seat, { failed: reason, failedAt: now });
      this.o.record({
        ts: new Date(now).toISOString(),
        type: "failed",
        line: l.line,
        seat: l.seat,
        reason: `launch failed: ${describeReason(reason)}`,
      });
      this.poke();
      return;
    }
    if (report.code === "still_running" && l.resumeSession !== null) {
      this.sessionOpen(l, l.resumeSession, now);
      this.poke();
      return;
    }
    this.settleFailure(
      l,
      "failed",
      now,
      `launch failed: ${report.reason}`,
      startFailure(now, report.code ?? null, report.reason),
    );
    this.poke();
  }

  exited(report: InstanceRef): void {
    const l = this.o.records.running(report.line, report.seat, report.instance);
    // Not an instance of ours, or already exited. An exit reported before the instance's started
    // (a race in the adapter) finds no running launch either; the adapters' side corrects it from
    // the host's full session list, where the instance is missing.
    if (l === null) return;
    const now = this.o.now();
    this.o.records.markExited(l.launch, now);
    this.sentStops.delete(l.launch);
    if (l.detached) {
      // No longer its seat's instance (seat rebind): its exit is not the seat's, and is no
      // restart of it (nor an abnormal exit) when the seat is started next.
      this.o.record({
        ts: new Date(now).toISOString(),
        type: "exited",
        line: l.line,
        seat: l.seat,
        reason: `instance ${report.instance}, detached from the seat, ${
          l.stoppedByUs ? "stopped by batolin" : "exited"
        }`,
      });
      this.poke();
      return;
    }
    // Gone without the launcher stopping it: abnormal (4.8), even if a person stopped it with
    // the host's own command.
    const abnormal = !l.stoppedByUs;
    // Stopped for its account (4.8): no exit of the seat's own, after which run always with
    // restart transient would not start it again; it goes on once the account is taken in.
    const forAccount =
      this.stoppedForAccount.delete(l.launch) || (!abnormal && this.launchedOutside(l) !== null);
    this.o.records.updateSeat(l.line, l.seat, {
      lastExit: forAccount ? null : { at: now, abnormal },
    });
    this.o.record({
      ts: new Date(now).toISOString(),
      type: "exited",
      line: l.line,
      seat: l.seat,
      reason: abnormal
        ? `instance ${report.instance} exited without batolin stopping it`
        : `instance ${report.instance} stopped by batolin`,
    });
    this.poke();
  }

  adapterGone(kind: string): void {
    const now = this.o.now();
    for (const l of this.o.records.active()) {
      if (l.kind === kind && l.result === "pending") {
        this.settleFailure(
          l,
          "adapter_gone",
          now,
          "the adapter went away before the launch started",
        );
      }
    }
    // Stops it was sent may be lost with it: pushed again once an adapter of the kind is back.
    for (const [launch, k] of this.sentStops) if (k === kind) this.sentStops.delete(launch);
    this.poke();
  }

  // ---- planning ----

  /** The endpoints of sandboxed seats (4.14): given once the local process has them. */
  private access: Pick<SeatAccess, "open" | "keep" | "blocked" | "has" | "needs"> | null = null;

  useSeatAccess(access: Pick<SeatAccess, "open" | "keep" | "blocked" | "has" | "needs">): void {
    this.access = access;
  }

  /** Why the seat's instance of ours cannot reach batolin (4.14 `reply_blocked`), or null. */
  replyBlocked(line: string, seat: string, instance: string | null): ReplyBlocked | null {
    const l = instance === null ? null : this.o.records.running(line, seat, instance);
    return l === null ? null : (this.access?.blocked(l.launch) ?? null);
  }

  /** Whether the seat's instance of ours reaches batolin on an endpoint of its own (4.14). */
  ownEndpoint(line: string, seat: string): boolean {
    const l = this.o.records.active().find((r) => r.line === line && r.seat === seat);
    return l !== undefined && this.access?.has(l.launch) === true;
  }

  /** Whether the seat is ours and is to reach batolin by an endpoint of its own alone (4.2). */
  ownEndpointOnly(line: string, seat: string): boolean {
    const l = this.o.records.active().find((r) => r.line === line && r.seat === seat);
    const spec = l === undefined ? null : parseRunSpec(l.runSpec);
    if (l === undefined) return false;
    // Not known how it was started: not let in, rather than past what decides whether it may send.
    if (spec === null) return true;
    return this.access?.needs(l.kind, spec.permission_mode) === true;
  }

  /** The adapters whose instances' environments are known now are told; what is over is let go. */
  private lookForEnvs(running: readonly LaunchRow[]): void {
    const ids = new Set(running.map((l) => l.launch));
    for (const id of this.startEnvs.keys()) if (!ids.has(id)) this.startEnvs.delete(id);
    for (const id of this.toldWithout) if (!ids.has(id)) this.toldWithout.delete(id);
    const found = running.filter(
      (l) => this.toldWithout.has(l.launch) && this.envLacks(l) === null,
    );
    for (const l of found) this.toldWithout.delete(l.launch);
    for (const kind of new Set(found.map((l) => l.kind))) this.o.adapters.instancesAnew?.(kind);
    for (const l of found) this.released(l.line, l.seat);
  }

  private planOnce(): void {
    const now = this.o.now();
    // Before anything is started: the endpoints of what is over go.
    const running = this.o.records.active();
    this.access?.keep(running.map((l) => l.launch));
    this.lookForEnvs(running);
    if (now - this.lastPrune >= HOUR_MS / 6) {
      this.o.records.prune(now);
      this.lastPrune = now;
    }
    const config = this.o.config.view().config;
    // No valid version of the local configuration: nothing is declared, so nothing is started,
    // and the instances on record are left alone (they are still claimed, 4.15).
    if (config === null) {
      this.reports.clear();
      this.schedule(now, null, CONFIG_RECHECK_MS);
      return;
    }
    const declared = new Map<string, DeclaredSeat>();
    for (const s of config.seats) {
      // On a line being removed nothing starts (4.13); what runs there is stopped as asked.
      if (this.o.closed?.(s.line) !== true) declared.set(seatKey(s.line, s.name), s);
    }
    const active = new Map<string, LaunchRow>();
    /** Seats whose previous instance (ours) was ended for a stale holder and still runs. */
    const stale = new Set<string>();
    /** The earliest such instance's wait to be up (it is stopped then, busy or not). */
    let staleUntil: number | null = null;
    for (const l of this.o.records.active()) {
      if (l.stoppedByUs && l.result === "started") this.requestStop(l);
      // No longer its seat's instance: stopped once idle, and not the seat's current one.
      if (l.detached) {
        this.retireDetached(l);
        if (l.staleSince !== null && l.result === "started") {
          stale.add(seatKey(l.line, l.seat));
          const up = l.staleSince + STALE_STOP_MAX_MS;
          staleUntil = staleUntil === null ? up : Math.min(staleUntil, up);
        }
        continue;
      }
      active.set(seatKey(l.line, l.seat), l);
    }
    const keys = new Set([...declared.keys(), ...active.keys()]);

    const seats: SeatInput[] = [];
    for (const key of keys) {
      const d = declared.get(key) ?? null;
      const l = active.get(key) ?? null;
      const line = d?.line ?? (l as LaunchRow).line;
      const name = d?.name ?? (l as LaunchRow).seat;
      const rec = this.o.records.seat(line, name);
      seats.push({
        line,
        name,
        spec: d === null ? null : specOf(d, this.o.records.digest),
        control: { paused: rec.paused, failed: rec.failed },
        current: this.currentOf(line, name, l),
        history: {
          lastSession: rec.lastSession,
          lastLaunchStart: rec.lastLaunchStart,
          resumeFailed: rec.resumeFailed,
          lastExit: rec.lastExit,
          startFailed: rec.startFailed,
          restarts: this.o.records.restarts(line, name, now),
          waiting: this.waiting.get(seatKey(line, name)) ?? null,
        },
        wake: d?.run === "on_message" && this.o.wake.canWake(line, name),
        notNow: !this.askedFor.has(key) && this.o.hours?.startsNone(line, name) === true,
        // Its previous session (ended for a stale holder) still runs: waited for, then resumed.
        stoppingPrevious: l === null && stale.has(key),
      });
    }

    const hostInvalid = new Map<string, boolean>();
    const p = plan({
      now,
      random: this.random,
      seats,
      // Detached instances still run: they count towards max_instances until they exit.
      others: this.o.records.active().filter((l) => l.detached).length,
      starts: this.o.records.startsSince(now),
      limits: config.launcher,
      configInvalid: this.o.config.configInvalid(),
      rulesInvalid: (line) => this.o.rules.view(line).rules === null,
      ...(this.o.notRegistered === undefined ? {} : { notRegistered: this.o.notRegistered }),
      ...(this.o.lastRegistrationError === undefined
        ? {}
        : { lastRegistrationError: this.o.lastRegistrationError }),
      hostSettingsInvalid: (kind) => {
        // Once per host kind and plan: the checks read the store.
        let invalid = hostInvalid.get(kind);
        if (invalid === undefined) {
          invalid = this.o.hostSettingsInvalid?.(kind, config) ?? false;
          hostInvalid.set(kind, invalid);
        }
        return invalid;
      },
      notTakenIn: (line, name) => {
        const d = declared.get(seatKey(line, name));
        return d === undefined || d.start === null
          ? null
          : this.outside(d.kind, line, name, d.start, config);
      },
      covers: (line, name) => {
        const key = seatKey(line, name);
        const d = declared.get(key);
        const why = d === undefined || d.start === null ? null : this.o.covers?.(d.kind, d.start);
        if (why == null) {
          this.coveredSince.delete(key);
          return null;
        }
        const at = this.coveredSince.get(key) ?? now;
        this.coveredSince.set(key, at);
        return startFailure(at, SANDBOX_COVERS, why);
      },
      exists: this.o.exists,
      hostReady: (kind) => this.o.adapters.online(kind),
      programMissing: this.programMissing,
    });

    this.reports.clear();
    const hit = { instances: false, starts: false };
    for (const a of p.actions) {
      if (a.kind === "report") {
        this.reports.set(seatKey(a.line, a.seat), a.reason);
        if (a.reason.code === "limit_instances") hit.instances = true;
        if (a.reason.code === "limit_starts_per_hour") hit.starts = true;
      }
    }
    for (const a of p.actions) this.carryOut(a, declared, active, now);
    const instances =
      this.o.records.active().length +
      seats.filter((s) => s.current !== null && !s.current.ours).length;
    this.recordLimits(now, hit, {
      instances: instances < config.launcher.max_instances,
      starts: this.o.records.startsSince(now).length < config.launcher.starts_per_hour,
    });
    // A stale holder's wait to be up, if still ahead (one up is stopped above, at each plan).
    const due = staleUntil !== null && staleUntil > now ? staleUntil : null;
    const nextAt = p.next_at === null ? due : due === null ? p.next_at : Math.min(p.next_at, due);
    this.schedule(now, nextAt, config.launcher.recheck_seconds * 1000);
  }

  /** The account an instance of this start runs in, when it has to be taken in and is not (4.8). */
  private outside(
    kind: string,
    line: string,
    seat: string,
    start: Parameters<typeof instanceEnv>[0],
    config: Config | null,
  ): AccountNotTakenIn | null {
    if (config === null || this.o.notTakenIn === undefined) return null;
    const socket = this.o.socket;
    const env = instanceEnv(start, this.o.env, { line, seat, socket }, this.o.sessionOnlyEnv?.());
    return this.o.notTakenIn(kind, env, config);
  }

  /**
   * The environment a launch was given in start.env, its values from memory; after a restart of
   * this process from what the seat declares now, each by its digest (4.11). `waits`: nothing is
   * declared to look at (config.json is not valid, or the seat is not in it at the moment);
   * `gone`: what is declared has other values.
   */
  private startEnv(l: LaunchRow, spec: RunSpec): Record<string, string> | "waits" | "gone" {
    const names = Object.keys(spec.env_digests);
    if (names.length === 0) return spec.env;
    const known = this.startEnvs.get(l.launch);
    if (known !== undefined) return { ...known };
    const seats = this.o.config.view().config?.seats;
    const now = seats?.find((d) => d.line === l.line && d.name === l.seat)?.start?.env;
    if (now === undefined) return "waits";
    const env = { ...spec.env };
    for (const k of names) {
      const value = Object.hasOwn(now, k) ? now[k] : undefined;
      if (value === undefined || this.o.records.digest(k, value) !== spec.env_digests[k])
        return "gone";
      env[k] = value;
    }
    this.startEnvs.set(l.launch, env);
    return env;
  }

  /** What a launch was started with, as far as it is known now: without the values that are not. */
  private launchedWith(l: LaunchRow): RunSpec | null {
    const spec = parseRunSpec(l.runSpec);
    if (spec === null) return null;
    const env = this.startEnv(l, spec);
    return typeof env === "string" ? spec : { ...spec, env };
  }

  /** Whether no batch can be started for it: its environment is not known, or not any more. */
  private envLacks(l: LaunchRow): "waits" | "gone" | null {
    if (l.result !== "started" || this.o.perBatch?.(l.kind) !== true) return null;
    const spec = parseRunSpec(l.runSpec);
    const env = spec === null ? null : this.startEnv(l, spec);
    return typeof env === "string" ? env : null;
  }

  /**
   * Whether what comes for the seat is to wait (4.11): the environment of its instance's batches
   * is not known at the moment, or is no more and a new one is to begin.
   */
  holds(line: string, seat: string): boolean {
    const l = this.o.records
      .active()
      .find((r) => !r.detached && r.line === line && r.seat === seat);
    return l !== undefined && this.envLacks(l) !== null;
  }

  /** The same of one running: whether where it was launched its sandbox could write batolin's own. */
  private launchedCovering(l: LaunchRow): StartFailure | null {
    const spec = l.result === "started" ? this.launchedWith(l) : null;
    const why = spec === null ? null : (this.o.covers?.(l.kind, spec) ?? null);
    return why === null ? null : startFailure(l.requested, SANDBOX_COVERS, why);
  }

  /** The variables that name the account of this start, when it is taken in by name only (4.8). */
  private accountName(
    d: DeclaredSeat,
    start: Parameters<typeof instanceEnv>[0],
  ): Record<string, string> | null {
    const { config } = this.o.config.view();
    if (config === null || this.o.accountName === undefined) return null;
    const { socket } = this.o;
    const place = { line: d.line, seat: d.name, socket };
    const env = instanceEnv(start, this.o.env, place, this.o.sessionOnlyEnv?.());
    return this.o.accountName(d.kind, env, config);
  }

  /** The same of one running, by what it was launched with. */
  private launchedOutside(l: LaunchRow): AccountNotTakenIn | null {
    const spec = l.result === "started" ? this.launchedWith(l) : null;
    if (spec === null) return null;
    const { config } = this.o.config.view();
    return this.outside(l.kind, l.line, l.seat, { ...spec, requires: [] }, config);
  }

  private currentOf(line: string, seat: string, l: LaunchRow | null): Current | null {
    if (l !== null) {
      return {
        instance: l.instance ?? "",
        ours: true,
        phase: l.result === "pending" ? "starting" : "running",
        // Emptied: a record of an older version that could not be read. As one not changed.
        start: l.start === "" ? null : l.start,
        idle: l.result === "started" && this.o.idle.isIdle(line, seat),
        ...(this.o.perBatch?.(l.kind) === true ? { perBatch: true } : {}),
        notTakenIn: this.launchedOutside(l),
        covers: this.launchedCovering(l),
        envGone: this.envLacks(l) === "gone",
      };
    }
    const other = this.o.claimed.current(line, seat);
    if (other === null) return null;
    const host = this.o.claimed.host?.(line, seat) ?? null;
    return {
      instance: other,
      ours: false,
      phase: "running",
      start: null,
      idle: this.o.idle.isIdle(line, seat),
      ...(host !== null && this.o.perBatch?.(host) === true ? { perBatch: true } : {}),
    };
  }

  /**
   * degraded (no line, 4.14) when a shared limit starts holding launches back. Written once per
   * episode: the limit counts as holding until it has room again, not merely until a plan has no
   * seat waiting on it (a seat in backoff, say).
   */
  private recordLimits(
    now: number,
    hit: { instances: boolean; starts: boolean },
    room: { instances: boolean; starts: boolean },
  ): void {
    const ts = new Date(now).toISOString();
    if (hit.instances && !this.limitsHit.instances) {
      this.o.record({ ts, type: "degraded", reason: "launcher_instances" });
    }
    if (hit.starts && !this.limitsHit.starts) {
      this.o.record({ ts, type: "degraded", reason: "launcher_starts" });
    }
    this.limitsHit = {
      instances: hit.instances || (this.limitsHit.instances && !room.instances),
      starts: hit.starts || (this.limitsHit.starts && !room.starts),
    };
  }

  private carryOut(
    a: Action,
    declared: Map<string, DeclaredSeat>,
    active: Map<string, LaunchRow>,
    now: number,
  ): void {
    const key = seatKey(a.line, a.seat);
    switch (a.kind) {
      case "report":
        return;
      case "mark_failed":
        this.o.records.updateSeat(a.line, a.seat, { failed: a.reason, failedAt: now });
        this.o.record({
          ts: new Date(now).toISOString(),
          type: "failed",
          line: a.line,
          seat: a.seat,
          reason: describeReason(a.reason),
        });
        return;
      case "stop": {
        const l = active.get(key);
        if (l === undefined) return;
        // Kept too, as the account may be taken in again before the exit is reported.
        if (a.reason.code === "account_not_taken_in") this.stoppedForAccount.add(l.launch);
        this.requestStop(l);
        return;
      }
      case "launch": {
        const d = declared.get(key);
        if (d === undefined || d.start === null) return;
        if (this.o.disabled?.() === true) return;
        this.launch(d, a, now);
        return;
      }
    }
  }

  /**
   * `seat rebind` gave the seat another session while our instance was running (4.14): that
   * instance is no longer the seat's, and is stopped once it is idle, as a seat removed from the
   * configuration is (4.8).
   */
  detach(line: string, seat: string, instance: string): void {
    const l = this.o.records.running(line, seat, instance);
    if (l === null) return;
    this.o.records.markDetached(l.launch);
    this.poke();
  }

  /**
   * An instance of ours ended for a stale holder (4.14 `from` as of !245): stopped at its next
   * idle, or once STALE_STOP_MAX_MS is up; its seat waits for it (stopping_previous), then
   * resumes the session.
   */
  detachStale(line: string, seat: string, instance: string): void {
    const l = this.o.records.running(line, seat, instance);
    if (l === null) return;
    this.o.records.markStale(l.launch, this.o.now());
    this.poke();
  }

  /** The instances of this host kind detached from their seats that still run. */
  detached(kind: string): InstanceRef[] {
    return this.o.records
      .active()
      .filter((l) => l.detached && l.kind === kind && l.result === "started" && l.instance !== null)
      .map((l) => ({ line: l.line, seat: l.seat, instance: l.instance as string }));
  }

  /**
   * A session is a seat's instance again (a rebind or a claim gave it one): a detached launch
   * of it is let go. It is not stopped, not counted any more, and its end is not the seat's.
   */
  release(sessionId: string): void {
    const now = this.o.now();
    for (const l of this.o.records.active()) {
      if (!l.detached || l.sessionId !== sessionId) continue;
      this.o.records.markExited(l.launch, now);
      this.sentStops.delete(l.launch);
      this.o.record({
        ts: new Date(now).toISOString(),
        type: "claimed",
        line: l.line,
        seat: l.seat,
        reason: `instance ${l.instance}, detached from the seat, is a seat's instance again`,
      });
    }
  }

  /**
   * A detached instance: stopped once its session is idle (one ended for a stale holder also once
   * STALE_STOP_MAX_MS is up, busy or not, 4.14 as of !245); exited once it is gone.
   */
  private retireDetached(l: LaunchRow): void {
    if (l.result !== "started" || l.instance === null || l.sessionId === null) return;
    const state = this.o.adapters.sessionState?.(l.kind, l.sessionId) ?? "unknown";
    const up = l.staleSince !== null && this.o.now() >= l.staleSince + STALE_STOP_MAX_MS;
    if (state === "idle" || (up && state !== "gone")) this.requestStop(l);
    else if (state === "gone") this.exited({ line: l.line, seat: l.seat, instance: l.instance });
  }

  /**
   * Records that batolin stops the instance (its exit is then not abnormal), and pushes the stop
   * once per process while an adapter of its kind is online; planOnce pushes it again after a
   * restart of the local process or of the adapter.
   */
  private requestStop(l: LaunchRow): void {
    if (l.instance === null) return;
    if (!l.stoppedByUs) this.o.records.markStopping(l.launch);
    if (this.sentStops.has(l.launch) || !this.o.adapters.online(l.kind)) return;
    this.sentStops.set(l.launch, l.kind);
    this.o.adapters.stop(l.kind, { line: l.line, seat: l.seat, instance: l.instance });
  }

  /**
   * The start a per_batch host's running instance of ours runs its later batches with (4.14
   * `instances`): what it was launched with (its RunSpec), the environment made again as at its
   * launch, env_pass from the local process's environment now, without a credential (one is not
   * issued again; the instance is known by its session marker, 4.2). Null when it is not ours or
   * was launched before the RunSpec was kept.
   */
  perBatchLaunch(line: string, seat: string, instance: string): LaunchEvent | null {
    const l = this.o.records.running(line, seat, instance);
    const kept = l === null ? null : parseRunSpec(l.runSpec);
    if (l === null || kept === null) return null;
    const env = this.startEnv(l, kept);
    if (typeof env === "string") {
      // Told again once it is known (planOnce); what comes meanwhile waits (holds).
      this.toldWithout.add(l.launch);
      return null;
    }
    const spec = { ...kept, env };
    const access = this.access?.open({ ...spec, launch: l.launch, line, seat, kind: l.kind });
    return {
      launch: l.launch,
      line,
      seat,
      start: {
        argv: [...spec.argv],
        cwd: spec.cwd,
        permission_mode: spec.permission_mode,
        prompt: spec.prompt ?? "",
        options: { ...spec.options },
        env: this.outsideWritable(
          l,
          spec,
          instanceEnv(
            { ...spec, requires: [] },
            this.o.env,
            { line, seat, socket: access?.socket ?? this.o.socket },
            this.o.sessionOnlyEnv?.() ?? [],
            this.o.accountEnv?.(l.kind) ?? [],
          ),
        ),
      },
      resume: null,
      first_launch: l.firstLaunch ?? l.launch,
      ...accessFields(access),
    };
  }

  /**
   * The environment made for a start or a later batch, PATH without what the session can write
   * (4.11). What was left out is recorded when it is not what it was the last time: also for an
   * instance that ran on past a restart of this process, and once, with an empty message, when it
   * is nothing any more.
   */
  private outsideWritable(
    d: { kind: string; line: string; seat: string },
    start: { argv: readonly string[]; cwd: string; permission_mode: string | null },
    made: Record<string, string>,
  ): Record<string, string> {
    const { env, left } = this.o.seatEnv?.(d.kind, start, made) ?? { env: made, left: "" };
    const key = seatKey(d.line, d.seat);
    if ((this.shortened.get(key) ?? "") !== left) {
      this.o.record({
        ts: new Date(this.o.now()).toISOString(),
        type: "degraded",
        line: d.line,
        seat: d.seat,
        reason: "path_shortened",
        message: left,
      });
    }
    this.shortened.set(key, left);
    return env;
  }

  private launch(d: DeclaredSeat, a: Action & { kind: "launch" }, now: number): void {
    const declared = d.start as NonNullable<DeclaredSeat["start"]>;
    const { digest } = this.o.records;
    const fingerprint = startFingerprint(d.kind, declared, digest);
    // The default account taken in by its directory's name: started under that name, its later
    // batches too (runSpec). Not a changed start: the session goes on.
    const named = this.accountName(d, declared);
    const start = named === null ? declared : { ...declared, env: { ...declared.env, ...named } };
    const resume = a.mode.kind === "resume" ? a.mode.session_id : null;
    let issued: { credential: string; launch: string };
    try {
      issued = this.o.credentials.issueLaunchCredential(
        d.line,
        d.name,
        resume === null ? null : { sessionId: resume },
      );
    } catch (error) {
      // The session cannot be resumed (it is no longer the seat's current one): start afresh
      // at the next plan.
      this.log(`launcher: ${d.line}/${d.name}: ${(error as Error).message}`);
      if (resume === null) return;
      this.o.records.updateSeat(d.line, d.name, { resumeFailed: resume });
      this.again = true;
      return;
    }
    const { launch } = issued;
    const access = this.access?.open({
      ...{ launch, line: d.line, seat: d.name, kind: d.kind },
      ...{ permission_mode: start.permission_mode, options: start.options },
    });
    const env = this.outsideWritable(
      { kind: d.kind, line: d.line, seat: d.name },
      start,
      instanceEnv(
        start,
        this.o.env,
        {
          line: d.line,
          seat: d.name,
          socket: access?.socket ?? this.o.socket,
          credential: issued.credential,
        },
        this.o.sessionOnlyEnv?.() ?? [],
        this.o.accountEnv?.(d.kind) ?? [],
      ),
    );
    // A resume names the session's first launch, under which the adapter keeps its settings; a
    // session recorded without one is named by this launch.
    const last = this.o.records.seat(d.line, d.name).lastSession;
    const firstLaunch =
      resume !== null && last?.session_id === resume
        ? (last.first_launch ?? issued.launch)
        : issued.launch;
    this.o.records.addLaunch({
      launch: issued.launch,
      line: d.line,
      seat: d.name,
      kind: d.kind,
      mode: resume === null ? "fresh" : "resume",
      resumeSession: resume,
      start: fingerprint,
      requested: now,
      firstLaunch,
      // What it was launched with, nothing secret in it: the values of env by digest, env_pass by
      // name (its values are taken again for each later batch), no credential (4.14).
      runSpec: JSON.stringify(runSpecOf(start, digest, named)),
    });
    this.startEnvs.set(launch, start.env);
    if (a.restart) this.o.records.addRestart(d.line, d.name, now);
    // The start of the last launch sent, started or not: the exception for the first start after
    // start changed applies once (plan.ts, History.lastLaunchStart).
    this.o.records.updateSeat(d.line, d.name, { lastExit: null, lastLaunchStart: fingerprint });
    // 4.10: an always seat's start or restart is a wake (its tier and the line's); one a person
    // asked for with seat start is not, nor an on_message seat's (the message that woke it
    // counts when it is delivered). Charged as the launch is sent: one that then fails or times
    // out has counted all the same; its backoff bounds how often that happens.
    // A try for a session still open was charged when the wait began.
    const asked = this.askedFor.delete(seatKey(d.line, d.name));
    const waiting = this.waiting.has(seatKey(d.line, d.name));
    if (d.run === "always" && !asked && !waiting) this.o.usage.chargeStart(d.line, d.name);
    const timeoutMs = (this.o.config.view().config?.launcher.launch_timeout_seconds ?? 60) * 1000;
    this.launchTimers.set(
      issued.launch,
      this.timers.set(() => this.timedOut(issued.launch), timeoutMs),
    );
    this.o.adapters.launch(d.kind, {
      launch: issued.launch,
      line: d.line,
      seat: d.name,
      start: {
        argv: [...start.argv],
        cwd: start.cwd,
        permission_mode: start.permission_mode,
        prompt: start.prompt ?? "",
        env,
        options: { ...start.options },
      },
      resume,
      first_launch: firstLaunch,
      ...accessFields(access),
    });
  }

  private timedOut(launch: string): void {
    this.launchTimers.delete(launch);
    const l = this.o.records.launch(launch);
    if (l === null || l.result !== "pending") return;
    const now = this.o.now();
    this.settleFailure(
      l,
      "timeout",
      now,
      "launch timed out",
      startFailure(now, "launch_timeout", "the launch timed out"),
    );
    this.poke();
  }

  /**
   * A launch did not start: every failure counts towards the backoff (4.14), and a resume that
   * failed is not tried again (the next launch starts afresh, 4.8).
   */
  private settleFailure(
    l: LaunchRow,
    result: "failed" | "timeout" | "adapter_gone",
    now: number,
    why: string,
    /** The launch failed (4.14 start_failed); none when it was cut short (adapter_gone). */
    failure?: StartFailure,
  ): void {
    this.clearLaunchTimer(l.launch);
    if (result !== "adapter_gone") this.waiting.delete(seatKey(l.line, l.seat));
    this.o.credentials.failLaunch(l.launch, result);
    this.o.records.settle(l.launch, result, now);
    // A resume the adapter refused or that never answered is not tried again; one cut short by
    // the adapter or the local process going away may be.
    const resumeFailed = l.resumeSession !== null && result !== "adapter_gone";
    // A launch batolin was stopping (stopAll) that fails is not an abnormal exit: the next start
    // brings the seat up without backing off.
    this.o.records.updateSeat(l.line, l.seat, {
      lastExit: { at: now, abnormal: !l.stoppedByUs },
      ...(resumeFailed ? { resumeFailed: l.resumeSession } : {}),
      ...(failure !== undefined ? { startFailed: failure } : {}),
    });
    this.o.record({
      ts: new Date(now).toISOString(),
      type: "failed",
      line: l.line,
      seat: l.seat,
      reason: why,
    });
  }

  /**
   * The session to resume is open elsewhere (4.8 "要续接的会话正开着"; mostly a person has it
   * open): waited for, as a new one would go on without what was said in it. No process was
   * started, so the launch is as if it had not been: no failure, no restart, no start of the hour.
   */
  private sessionOpen(l: LaunchRow, session: string, now: number): void {
    this.clearLaunchTimer(l.launch);
    this.o.credentials.failLaunch(l.launch, "failed");
    this.o.records.dropLaunch(l.launch);
    this.o.records.dropRestart(l.line, l.seat, l.requested);
    const key = seatKey(l.line, l.seat);
    const before = this.waiting.get(key);
    const again = before?.session_id === session ? before : undefined;
    const wait =
      again === undefined
        ? WAIT_FOR_SESSION.initialMs
        : Math.min(again.wait * 2, WAIT_FOR_SESSION.maxMs);
    const since = again?.since ?? now;
    this.waiting.set(key, { kind: l.kind, session_id: session, since, until: now + wait, wait });
    // Once as the wait begins, once as it ends (started); not for each try in between.
    if (again !== undefined) return;
    this.o.record({
      ts: new Date(now).toISOString(),
      type: "failed",
      line: l.line,
      seat: l.seat,
      reason: `not resumed: session ${session} is open elsewhere; waiting for it to be closed`,
    });
  }

  /** The next try of a seat waiting for its session is now, still the same wait. */
  private tryNow(line: string, seat: string): void {
    const w = this.waiting.get(seatKey(line, seat));
    if (w !== undefined) w.until = 0;
  }

  /** An adapter's list no longer has a session: a seat waiting for it goes on in it at once. */
  sessionClosed(kind: string, sessionId: string): void {
    for (const w of this.waiting.values()) {
      if (w.kind === kind && w.session_id === sessionId) w.until = 0;
    }
    this.poke();
  }

  private clearLaunchTimer(launch: string): void {
    const t = this.launchTimers.get(launch);
    if (t !== undefined) this.timers.clear(t);
    this.launchTimers.delete(launch);
  }

  private schedule(now: number, nextAt: number | null, recheckMs: number): void {
    if (this.stopped) return;
    if (this.timer !== null) this.timers.clear(this.timer);
    const at = nextAt === null ? now + recheckMs : Math.min(nextAt, now + recheckMs);
    this.timer = this.timers.set(
      () => {
        this.timer = null;
        this.poke();
      },
      Math.max(0, at - now),
    );
  }
}

/** How often to look again while the local configuration has no valid version. */
const CONFIG_RECHECK_MS = 60_000;

function specOf(d: DeclaredSeat, digest: Digest): SeatSpec {
  return {
    line: d.line,
    name: d.name,
    kind: d.kind,
    run: d.run,
    restart: d.restart,
    start: d.start === null ? null : startFingerprint(d.kind, d.start, digest),
    requires: d.start?.requires ?? [],
    ...(d.wildcard === undefined
      ? {}
      : {
          group: {
            key: `${d.line}\u0000${d.wildcard.prefix}`,
            prefix: d.wildcard.prefix,
            max: d.wildcard.max_running,
          },
        }),
  };
}

/** What a launch started with, without anything secret (stored with the launch, 4.14). */
export interface RunSpec {
  argv: string[];
  cwd: string;
  permission_mode: string | null;
  prompt: string | null;
  /** The variables kept with their values: directories (start-env.ts). */
  env: Record<string, string>;
  /** The others, by name, each with its value's digest. */
  env_digests: Record<string, string>;
  /** By name only: the values are taken again for each batch. */
  env_pass: string[];
  options: Record<string, string>;
}

/** `named`: the account's variables batolin put into start.env itself (4.8), directories too. */
export function runSpecOf(
  start: NonNullable<DeclaredSeat["start"]>,
  digest: Digest,
  named: Readonly<Record<string, string>> | null = null,
): RunSpec {
  const env: Record<string, string> = {};
  const digests: Record<string, string> = {};
  for (const [k, v] of Object.entries(start.env)) {
    if (keptAsIs(k) || (named !== null && Object.hasOwn(named, k))) env[k] = v;
    else digests[k] = digest(k, v);
  }
  return {
    argv: [...start.argv],
    cwd: start.cwd,
    permission_mode: start.permission_mode,
    prompt: start.prompt,
    env,
    env_digests: digests,
    env_pass: [...start.env_pass],
    options: { ...start.options },
  };
}

/** What a launch says of a sandboxed seat's own endpoint (4.14); nothing for any other seat. */
function accessFields(a: Access | null | undefined): Partial<LaunchEvent> {
  return a ? { seat_socket: a.socket, reply_blocked: a.blocked } : {};
}

/** A stored RunSpec, or null when there is none or it is not one. */
export function parseRunSpec(text: string | null): RunSpec | null {
  if (text === null) return null;
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
    const env = o["env"];
    if (
      !strings(o["argv"]) ||
      typeof o["cwd"] !== "string" ||
      !strings(o["env_pass"]) ||
      typeof env !== "object" ||
      env === null ||
      !Object.values(env).every((v) => typeof v === "string")
    ) {
      return null;
    }
    return {
      argv: o["argv"] as string[],
      cwd: o["cwd"],
      permission_mode: typeof o["permission_mode"] === "string" ? o["permission_mode"] : null,
      prompt: typeof o["prompt"] === "string" ? o["prompt"] : null,
      env: env as Record<string, string>,
      env_digests: stringsOnly(o["env_digests"]),
      env_pass: o["env_pass"] as string[],
      // A RunSpec kept before options were: none.
      options: stringsOnly(o["options"]),
    };
  } catch {
    return null;
  }
}

/** An object of strings as kept, or none when it is not one. */
function stringsOnly(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === "string") out[k] = v;
  return out;
}
