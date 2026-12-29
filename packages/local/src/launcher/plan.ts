// The launcher's planner (specification 4.8): from what should run, what runs, and what has
// happened, the actions to take now. Pure: the clock and the random source are passed in, and
// nothing is read or written. The driver (driver.ts) feeds it and carries the actions out
// through the adapter interface.
//
// The choices settled for the launcher are each in one place below, under "the choices settled".

import { type Digest, envEntries } from "./start-env.ts";

// ---- inputs ----

export type Run = "always" | "on_message" | "manual";
export type Restart = "permanent" | "transient" | "temporary";

/** A declared seat's start, as far as the planner needs it (protocol/config.ts `Start`). */
export interface StartLike {
  argv: readonly string[];
  cwd: string;
  permission_mode: string | null;
  prompt: string | null;
  env: Readonly<Record<string, string>>;
  env_pass: readonly string[];
  requires: readonly string[];
}

/**
 * The fingerprint of a declared seat's start: whether the start "changed since the last launch"
 * (4.8): the host kind and the declared fields, env_pass by name; the values env_pass takes
 * from the local process are not part of it (they follow the local process's environment). Of
 * env's values the digests (start-env.ts): it is kept, and they may be keys.
 */
export function startFingerprint(kind: string, start: StartLike, digest: Digest): string {
  return JSON.stringify([
    kind,
    start.argv,
    start.cwd,
    start.permission_mode,
    start.prompt,
    envEntries(start.env, digest),
    [...start.env_pass].sort(),
    [...start.requires],
  ]);
}

/** A declared seat (local configuration, 4.15), reduced to what the planner uses. */
export interface SeatSpec {
  line: string;
  name: string;
  /** The host (4.15 `kind`): a launch needs an adapter of this kind online (4.14). */
  kind: string;
  run: Run;
  restart: Restart;
  /** startFingerprint of its start; null when run is manual and no start is written. */
  start: string | null;
  requires: readonly string[];
  /**
   * A wildcard seat's (4.8): the seats of one wildcard seat share `key`, and at most `max` of
   * them have an instance at once (its max_running), within max_instances.
   */
  group?: { key: string; prefix: string; max: number };
}

/** The seat's persisted control state. */
export interface SeatControl {
  /** `batolin seat stop` paused automatic starts until `batolin seat start` (4.8). */
  paused: boolean;
  /** Set by mark_failed; cleared by `batolin seat clear`. */
  failed: Reason | null;
}

/** The seat's current instance, if any. */
export interface Current {
  instance: string;
  /** Started by batolin and on record (4.8): only these are stopped or replaced. */
  ours: boolean;
  /** "starting": a launch is out and has no result yet. */
  phase: "starting" | "running";
  /** The start fingerprint it was launched with (ours only). */
  start: string | null;
  /** Its synthesized state is idle (4.7): not in the middle of a turn. */
  idle: boolean;
  /**
   * Its host runs a conversation one batch per process (4.14 `instances: per_batch`): between
   * batches nothing of it runs, so it does not count towards max_instances while idle (4.8).
   */
  perBatch?: boolean;
  /** Ours, and in an account not taken in (4.8): ended once idle, whatever the seat's run. */
  notTakenIn?: AccountNotTakenIn | null;
  /** Ours, and started where its sandbox could write batolin's own (4.8): ended once idle. */
  covers?: StartFailure | null;
  /**
   * Ours, of a per_batch host, and the environment it was started with can no longer be put
   * together: its values were not kept, and what is declared now has others (4.11). No batch of it
   * can run any more: ended, and the next one begins anew.
   */
  envGone?: boolean;
}

/** What has happened to the seat's instances, as the driver records it. */
export interface History {
  /** The last session batolin launched for this seat, and the start it was launched with. */
  /** The seat's last session; `first_launch` null for one recorded before it was kept. */
  lastSession: { session_id: string; start: string; first_launch?: string | null } | null;
  /**
   * The start fingerprint of the last launch sent for this seat, whether or not it started.
   * "The first start after start changed" is judged against it, so the exception applies once:
   * a changed start that never comes up is restarted under backoff like any other.
   */
  lastLaunchStart: string | null;
  /** A resume of this session failed: the next launch starts afresh (4.8). */
  resumeFailed: string | null;
  /** The last exit of our instance not followed by a launch yet. */
  lastExit: { at: number; abnormal: boolean } | null;
  /**
   * The last launch (fresh or resumed) failed (4.14 launcher `start_failed`); cleared by the next
   * one that starts and by `batolin seat clear`. Absent: none.
   */
  startFailed?: StartFailure | null;
  /**
   * When each restart (a launch after an abnormal exit) happened. Persisted by the driver,
   * like failed, so a local process that keeps crashing cannot reset the window.
   */
  restarts: readonly number[];
  /** Its session, to be resumed, is open elsewhere (4.8). Absent: not waited for. */
  waiting?: WaitingForSession | null;
}

/** A seat's wait for the session it is to go on in: since when, and not tried again before. */
export interface WaitingForSession {
  session_id: string;
  since: number;
  until: number;
}

export const EMPTY_HISTORY: History = {
  lastSession: null,
  lastLaunchStart: null,
  resumeFailed: null,
  lastExit: null,
  restarts: [],
};

export interface SeatInput {
  line: string;
  name: string;
  /** Null: no longer declared (or never was), but an instance of ours may still run. */
  spec: SeatSpec | null;
  control: SeatControl;
  current: Current | null;
  history: History;
  /** on_message: a pending message that can wake it (4.8: by 4.6 items 1–3 and 5). */
  wake: boolean;
  /** Its previous instance (ours), ended for a stale holder, still runs: not started yet. */
  stoppingPrevious?: boolean;
  /**
   * In its hours without work, held back from the owner's own as well (0061): not started by
   * batolin itself. One that runs goes on, and one a person asked for is started.
   */
  notNow?: boolean;
}

export interface Limits {
  max_instances: number;
  starts_per_hour: number;
}

/** The launcher's fixed values (4.8). */
export const BACKOFF = {
  initialMs: 1_000,
  maxMs: 5 * 60_000,
  windowMs: 10 * 60_000,
  maxRestarts: 5,
} as const;

/**
 * How long until a session open elsewhere is tried again, doubling each time, without an end
 * (4.8): what is left when no list tells that it was closed.
 */
export const WAIT_FOR_SESSION = { initialMs: 30_000, maxMs: 5 * 60_000 } as const;

export const HOUR_MS = 60 * 60_000;

export interface PlanInput {
  now: number;
  /** In [0, 1): only orders seats that compete for too few slots, so none is starved. */
  random: () => number;
  seats: readonly SeatInput[];
  /** Instances that run but are no seat's (detached by a rebind): they count towards the limit. */
  others?: number;
  /** When each launch (fresh or resume, any seat) happened. */
  starts: readonly number[];
  limits: Limits;
  /** The local configuration has no valid version: the launcher starts nothing (4.15). */
  configInvalid: boolean;
  /** The line's rules have no valid version: the launcher starts none of its seats (4.15). */
  rulesInvalid: (line: string) => boolean;
  /**
   * The host's declarations and settings in config.json fail the checks against what its adapter
   * declared (4.15): none of its seats is started, and they show as failed until fixed.
   */
  hostSettingsInvalid: (kind: string) => boolean;
  /** The account a declared seat would start in, when it has to be taken in first (4.8). */
  notTakenIn?: (line: string, seat: string) => AccountNotTakenIn | null;
  /** Why a declared seat may not start: its sandbox could write batolin's own (4.8). */
  covers?: (line: string, seat: string) => StartFailure | null;
  /** Whether a path in `start.requires` exists (4.8). */
  exists: (path: string) => boolean;
  /**
   * Whether an adapter of this host kind is online (4.14): without one no launch is sent, the
   * seat stays stopped with the reason, and it does not count towards its backoff.
   */
  hostReady: (kind: string) => boolean;
  /** The command of this host that was not found, which is why no adapter of it is online. */
  programMissing?: (kind: string) => string | null;
  /**
   * A declared seat on a line on the cloud that the control plane has not registered for this
   * device yet (5.0): not started until it is.
   */
  notRegistered?: (line: string, seat: string) => boolean;
  /** Its last automatic registration's error (launcher.not_registered's last_error, device). */
  lastRegistrationError?: (
    line: string,
    seat: string,
  ) => { code: string; device: string | null } | null;
}

// ---- outputs ----

/** Why something was not done, or a seat failed, in a fixed format (state objects, run log). */
export type Reason =
  | { code: "config_invalid" }
  | { code: "rules_invalid" }
  /**
   * Declared on a line on the cloud, not registered with the control plane yet (5.0); with the
   * last automatic registration's error and the device holding the name (!213).
   */
  | { code: "not_registered"; last_error: string | null; device: string | null }
  /** The host's settings fail the checks against its adapter's declaration (4.15). */
  | { code: "host_settings_invalid"; kind: string }
  | { code: "paused" }
  | { code: "waiting_for_message" }
  /** Its hours without work (0061). */
  | { code: "closed" }
  /** With its last launch's failure, when that is why. */
  | ({ code: "backoff"; until: number; restarts: number } & Partial<StartFailure>)
  /** The session it is to go on in is open elsewhere (4.8): waited for, no new one started. */
  | { code: "waiting_for_session"; session_id: string; since: number; next_at: number }
  | ({ code: "too_many_restarts"; restarts: number; window_ms: number } & Partial<StartFailure>)
  | { code: "requires_missing"; path: string }
  /**
   * The host refused to start until a person accepts its trust prompt in the working directory
   * (4.8, 4.14 `adapter.failed` `code`): failed, not retried with the backoff.
   */
  | { code: "host_untrusted"; cwd: string }
  /**
   * Its account is one a person has to take in first, and has not (4.8): shown as failed, looked
   * at again whenever the configuration changes; not counted towards its backoff.
   */
  | ({ code: "account_not_taken_in"; kind: string } & AccountNotTakenIn)
  /** No adapter of the seat's host kind is online (4.14); not counted towards its backoff. */
  | { code: "no_adapter"; kind: string; command?: string }
  | { code: "limit_instances"; max: number }
  /** Its wildcard seat has max_running instances already (4.8). */
  | { code: "limit_running"; prefix: string; max: number }
  | { code: "limit_starts_per_hour"; max: number; next_at: number }
  /** Its declared start changed; it takes effect at the next start. */
  | { code: "start_changed" }
  /**
   * Its previous instance was ended for a stale holder; waiting for its session to stop, to
   * resume it (4.14 `from` as of !245). Not a restart: no backoff.
   */
  | { code: "stopping_previous" }
  /** No longer declared; stopped once idle. */
  | { code: "not_declared" }
  /** No longer declared, waiting for it to be idle before stopping it. */
  | { code: "stop_when_idle" }
  /** No longer declared, but not started by batolin: never stopped (4.8). */
  | { code: "not_ours" }
  /**
   * Its last launch failed and the launcher does not try again by itself (4.14): `none`, failed
   * until `batolin seat clear` (run always, restart temporary); `on_message`, stopped until a
   * message can wake it.
   */
  | ({ code: "start_failed"; retry: "on_message" | "none" } & StartFailure);

/** The account a seat would run in (4.14 launcher `account_not_taken_in`). */
export interface AccountNotTakenIn {
  /** The variable that selects it, e.g. DSH_HOME. */
  variable: string;
  /** The directory it names, null for the host's default one; for operators only. */
  wanted: string | null;
  /** The directories of the accounts taken in; for operators only. */
  accounts: readonly string[];
}

/** A launch that failed (4.14 launcher `start_failed`). */
export interface StartFailure {
  at: number;
  /** The adapter's code (4.14 adapter.failed), `launch_timeout`, or null when it gave none. */
  reason: string | null;
  /** The adapter's account for a person (at most 256 characters, no control characters). */
  message: string;
}

export type LaunchMode =
  /** Resume the session: the adapter passes only the fixed startup prompt (4.8). */
  | { kind: "resume"; session_id: string }
  /** Start afresh from the declared start. */
  | { kind: "fresh" };

export type Action =
  | { kind: "launch"; line: string; seat: string; mode: LaunchMode; restart: boolean }
  | { kind: "stop"; line: string; seat: string; instance: string; reason: Reason }
  | { kind: "mark_failed"; line: string; seat: string; reason: Reason }
  | { kind: "report"; line: string; seat: string; reason: Reason };

export interface Plan {
  actions: Action[];
  /** When to plan again at the latest (a backoff or a limit ends); null if nothing waits. */
  next_at: number | null;
}

// ---- the choices settled (4.8) ----

/**
 * A changed start takes effect at the next start: our instance keeps running while its declared
 * start changed (a fresh start after a failed resume counts as the next start too); reported
 * meanwhile.
 */
export const ON_START_CHANGED: "report" | "replace" = "report";

/**
 * A seat no longer declared is stopped once idle: our instance of it is stopped the next time it
 * is idle, never in the middle of a turn. One whose run became manual is not stopped: it runs on,
 * and is not started again once it ends.
 */
export const STOP_UNDECLARED_WHEN_IDLE = true;

/**
 * `restart: temporary` does not stop a wake: an on_message seat is started by a wakeable message
 * whatever its restart; temporary only means no immediate restart after an exit.
 */
export const WAKE_STARTS_TEMPORARY = true;

/**
 * Starting an instance again after it exited counts as a restart, under backoff and the window
 * limit, whether the exit was normal or abnormal: otherwise a seat that exits normally right
 * after every start would be started again with no gap, until it spent the shared starts an hour
 * of every seat (4.8). Not a restart: the first start, the first start after the
 * declared start changed (the last session was launched with another start), a start a person
 * asked for with `batolin seat start` (the driver clears `lastExit` then), and the exception below.
 */
export const RESTART_AFTER_NORMAL_EXIT_COUNTS = true;

/**
 * The exception (4.8): an on_message seat started by a message after its previous instance
 * exited normally is not a restart. That is how on_message works, and those starts are already
 * capped by the wake limit of 4.10 (spent, it drops to passive, which starts nothing). After an
 * abnormal exit it is a restart.
 */
export const ON_MESSAGE_WAKE_AFTER_NORMAL_EXIT_IS_RESTART = false;

// ---- the plan ----

/** The restarts inside the window, oldest first. */
function recentRestarts(history: History, now: number): number[] {
  return history.restarts.filter((t) => now - t < BACKOFF.windowMs).sort((a, b) => a - b);
}

/** Whether the seat's next launch resumes this session (4.8). */
function resumes(seat: SeatInput, sessionId: string): boolean {
  const last = seat.history.lastSession;
  return (
    last !== null &&
    last.session_id === sessionId &&
    last.first_launch !== null &&
    last.start === seat.spec?.start &&
    seat.history.resumeFailed !== sessionId
  );
}

/** Whether a seat with no instance should have one now, and whether it would be a restart. */
function wanted(seat: SeatInput): {
  want: boolean;
  restart: boolean;
  waiting?: Reason;
  fail?: Reason;
} {
  const spec = seat.spec as SeatSpec;
  const exit = seat.history.lastExit;
  const startFailed = seat.history.startFailed ?? null;
  // A failed launch the launcher will not try again by itself is failed until seat clear.
  const failed =
    startFailed === null
      ? undefined
      : ({ code: "start_failed", retry: "none", ...startFailed } as const);
  const abnormal = exit?.abnormal === true;
  // Whether starting again now is a restart (see RESTART_AFTER_NORMAL_EXIT_COUNTS).
  const lastStart = seat.history.lastLaunchStart ?? seat.history.lastSession?.start ?? null;
  const startChanged = lastStart !== null && lastStart !== spec.start;
  const restart = exit !== null && !startChanged && (abnormal || RESTART_AFTER_NORMAL_EXIT_COUNTS);
  // Never started by batolin (4.8), so no launch of it fails.
  if (spec.run === "manual") return { want: false, restart: false };
  if (spec.run === "on_message") {
    // It waits for a message, after an exit as well (4.8); after a failed launch, saying so.
    if (!seat.wake) {
      const waiting: Reason =
        startFailed === null
          ? { code: "waiting_for_message" }
          : { code: "start_failed", retry: "on_message", ...startFailed };
      return { want: false, restart: false, waiting };
    }
    if (exit !== null && spec.restart === "temporary" && !WAKE_STARTS_TEMPORARY)
      return { want: false, restart: false };
    return {
      want: true,
      restart: restart && (abnormal || ON_MESSAGE_WAKE_AFTER_NORMAL_EXIT_IS_RESTART),
    };
  }
  // always
  if (seat.notNow === true) return { want: false, restart: false, waiting: { code: "closed" } };
  if (exit === null) return { want: true, restart: false };
  if (spec.restart === "temporary") {
    return failed === undefined
      ? { want: false, restart: false }
      : { want: false, restart: false, fail: failed };
  }
  if (spec.restart === "transient" && !abnormal) return { want: false, restart: false };
  return { want: true, restart };
}

export function plan(input: PlanInput): Plan {
  const { now } = input;
  const actions: Action[] = [];
  let nextAt: number | null = null;
  const later = (t: number) => {
    nextAt = nextAt === null ? t : Math.min(nextAt, t);
  };
  const report = (seat: SeatInput, reason: Reason) =>
    actions.push({ kind: "report", line: seat.line, seat: seat.name, reason });

  // A per_batch instance counts only while a batch runs (4.8): not once it is idle.
  const counts = (c: Current) => !(c.perBatch === true && c.phase === "running" && c.idle);
  let active =
    input.seats.filter((s) => s.current !== null && counts(s.current)).length + (input.others ?? 0);
  /** Per wildcard seat (4.8): its seats with an instance now. */
  const running = new Map<string, number>();
  for (const s of input.seats) {
    const g = s.spec?.group;
    if (g !== undefined && s.current !== null) running.set(g.key, (running.get(g.key) ?? 0) + 1);
  }
  const starts = input.starts.filter((t) => now - t < HOUR_MS).sort((a, b) => a - b);

  // Seats with an instance: only ours are ever stopped.
  for (const seat of input.seats) {
    const cur = seat.current;
    if (cur === null) continue;
    if (seat.spec === null) {
      if (!cur.ours) report(seat, { code: "not_ours" });
      else if (cur.phase === "running" && (cur.idle || !STOP_UNDECLARED_WHEN_IDLE)) {
        actions.push({
          kind: "stop",
          line: seat.line,
          seat: seat.name,
          instance: cur.instance,
          reason: { code: "not_declared" },
        });
      } else if (cur.phase === "running") {
        report(seat, { code: "stop_when_idle" });
      }
      continue;
    }
    // Paused by `batolin seat stop`: our instance is stopped, including one whose launch was
    // still out when the seat was paused (4.8).
    if (seat.control.paused && cur.ours && cur.phase === "running") {
      actions.push({
        kind: "stop",
        line: seat.line,
        seat: seat.name,
        instance: cur.instance,
        reason: { code: "paused" },
      });
      continue;
    }
    // Its account is not one taken in (4.8, 4.13): ended as one no longer declared, once idle.
    const outside = cur.ours && cur.phase === "running" ? (cur.notTakenIn ?? null) : null;
    if (outside !== null) {
      // With no adapter there no batch runs (per_batch), whatever its state is not known to be.
      if (cur.idle || (cur.perBatch === true && !input.hostReady(seat.spec.kind))) {
        actions.push({
          kind: "stop",
          line: seat.line,
          seat: seat.name,
          instance: cur.instance,
          reason: { code: "account_not_taken_in", kind: seat.spec.kind, ...outside },
        });
      } else report(seat, { code: "stop_when_idle" });
      continue;
    }
    const covers = cur.ours && cur.phase === "running" ? (cur.covers ?? null) : null;
    if (covers !== null) {
      if (cur.idle || (cur.perBatch === true && !input.hostReady(seat.spec.kind))) {
        actions.push({
          kind: "stop",
          line: seat.line,
          seat: seat.name,
          instance: cur.instance,
          reason: { code: "start_failed", retry: "none", ...covers },
        });
      } else report(seat, { code: "stop_when_idle" });
      continue;
    }
    if (cur.ours && cur.phase === "running" && cur.envGone === true) {
      if (cur.idle || !input.hostReady(seat.spec.kind)) {
        actions.push({
          kind: "stop",
          line: seat.line,
          seat: seat.name,
          instance: cur.instance,
          reason: { code: "start_changed" },
        });
      } else report(seat, { code: "start_changed" });
      continue;
    }
    // Run became manual: it runs on, and is not started again once it ends (4.8).
    if (seat.spec.run === "manual") continue;
    if (
      cur.ours &&
      cur.phase === "running" &&
      cur.start !== null &&
      seat.spec !== null &&
      cur.start !== seat.spec.start
    ) {
      if (ON_START_CHANGED === "replace") {
        actions.push({
          kind: "stop",
          line: seat.line,
          seat: seat.name,
          instance: cur.instance,
          reason: { code: "start_changed" },
        });
      } else {
        report(seat, { code: "start_changed" });
      }
    }
  }

  // Seats without an instance that should have one, after the checks that do not involve the
  // shared limits.
  const candidates: { seat: SeatInput; restart: boolean }[] = [];
  for (const seat of input.seats) {
    if (seat.current !== null || seat.spec === null) continue;
    if (seat.control.failed !== null) continue;
    // Where it would start its sandbox could write batolin's own (4.8). Said whether it is wanted
    // or not, not only once a message waits for it; judged at each plan, so that another working
    // directory in the configuration is enough.
    const covers =
      seat.spec.run === "manual" ? null : (input.covers?.(seat.line, seat.name) ?? null);
    if (covers !== null) {
      report(seat, { code: "start_failed", retry: "none", ...covers });
      continue;
    }
    // Waiting for the previous session to stop, to resume it (4.14 as of !245): not a restart.
    if (seat.stoppingPrevious === true) {
      report(seat, { code: "stopping_previous" });
      continue;
    }
    const w = wanted(seat);
    if (w.fail !== undefined) {
      actions.push({ kind: "mark_failed", line: seat.line, seat: seat.name, reason: w.fail });
      continue;
    }
    if (!w.want) {
      if (w.waiting) report(seat, w.waiting);
      continue;
    }
    if (input.configInvalid) {
      report(seat, { code: "config_invalid" });
      continue;
    }
    if (input.rulesInvalid(seat.line)) {
      report(seat, { code: "rules_invalid" });
      continue;
    }
    if (input.notRegistered?.(seat.line, seat.name)) {
      const e = input.lastRegistrationError?.(seat.line, seat.name) ?? null;
      report(seat, {
        code: "not_registered",
        last_error: e?.code ?? null,
        device: e?.device ?? null,
      });
      continue;
    }
    if (input.hostSettingsInvalid(seat.spec.kind)) {
      report(seat, { code: "host_settings_invalid", kind: seat.spec.kind });
      continue;
    }
    if (seat.control.paused) {
      report(seat, { code: "paused" });
      continue;
    }
    const outside = input.notTakenIn?.(seat.line, seat.name) ?? null;
    if (outside !== null) {
      report(seat, { code: "account_not_taken_in", kind: seat.spec.kind, ...outside });
      continue;
    }
    // Only while it is that session the seat would go on in.
    const waiting = seat.history.waiting ?? null;
    if (waiting !== null && now < waiting.until && resumes(seat, waiting.session_id)) {
      const { session_id, since, until } = waiting;
      report(seat, { code: "waiting_for_session", session_id, since, next_at: until });
      later(until);
      continue;
    }
    if (w.restart) {
      const recent = recentRestarts(seat.history, now);
      if (recent.length >= BACKOFF.maxRestarts) {
        actions.push({
          kind: "mark_failed",
          line: seat.line,
          seat: seat.name,
          reason: {
            code: "too_many_restarts",
            restarts: recent.length,
            window_ms: BACKOFF.windowMs,
            ...seat.history.startFailed,
          },
        });
        continue;
      }
      // 1 s, doubling with every restart inside the window, at most 5 min, from the exit.
      const delay = Math.min(BACKOFF.initialMs * 2 ** recent.length, BACKOFF.maxMs);
      const until = (seat.history.lastExit?.at ?? now) + delay;
      if (now < until) {
        const failure = seat.history.startFailed;
        report(seat, { code: "backoff", until, restarts: recent.length, ...failure });
        later(until);
        continue;
      }
    }
    const missing = (seat.spec.requires ?? []).find((p) => !input.exists(p));
    if (missing !== undefined) {
      actions.push({
        kind: "mark_failed",
        line: seat.line,
        seat: seat.name,
        reason: { code: "requires_missing", path: missing },
      });
      continue;
    }
    if (!input.hostReady(seat.spec.kind)) {
      const { kind } = seat.spec;
      const command = input.programMissing?.(kind) ?? null;
      report(seat, { code: "no_adapter", kind, ...(command === null ? {} : { command }) });
      continue;
    }
    candidates.push({ seat, restart: w.restart });
  }

  // The shared limits (4.8): not counted against any seat's backoff. When there are fewer slots
  // than candidates, the order is random so no seat is starved by its name.
  const order = candidates
    .map((c) => ({ c, k: input.random() }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.c);
  for (const { seat, restart } of order) {
    if (active >= input.limits.max_instances) {
      report(seat, { code: "limit_instances", max: input.limits.max_instances });
      continue;
    }
    const group = seat.spec?.group;
    if (group !== undefined && (running.get(group.key) ?? 0) >= group.max) {
      report(seat, { code: "limit_running", prefix: group.prefix, max: group.max });
      continue;
    }
    if (starts.length >= input.limits.starts_per_hour) {
      const oldest = starts[starts.length - input.limits.starts_per_hour] ?? now;
      const nextAtLimit = oldest + HOUR_MS;
      report(seat, {
        code: "limit_starts_per_hour",
        max: input.limits.starts_per_hour,
        next_at: nextAtLimit,
      });
      later(nextAtLimit);
      continue;
    }
    const last = seat.history.lastSession;
    // Resume when there is a session and the start did not change since; afresh otherwise, or
    // when resuming it failed (4.8). A resume counts as a start too. A session recorded without
    // its first launch (before it was kept) starts afresh: the host would read its old settings
    // file, which the resume's credential never reaches (4.11).
    const mode: LaunchMode =
      last !== null && resumes(seat, last.session_id)
        ? { kind: "resume", session_id: last.session_id }
        : { kind: "fresh" };
    actions.push({ kind: "launch", line: seat.line, seat: seat.name, mode, restart });
    active++;
    if (group !== undefined) running.set(group.key, (running.get(group.key) ?? 0) + 1);
    starts.push(now);
  }

  return { actions, next_at: nextAt };
}
