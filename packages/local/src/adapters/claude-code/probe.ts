// `batolin doctor --probe` (specification 4.11): whether `"priority":"later"` waits for the end of
// the turn on the current host version. A test session is started and kept in a turn; a line
// with `"priority":"later"` asking it to run a batolin command (with a one-time token) is written
// to its inbox socket meanwhile; the probe passes when that command runs after the turn ended,
// in a new turn (research/claude-code-probes §10.4). Any step that fails or times out ends the
// probe with that step named, and nothing is recorded; the test session is cleaned up whatever
// happened.
//
// Everything that touches the host, the clock or files comes in through ProbeDeps, so the flow
// is tested with a played host.

/** The steps of a probe, in order: a failure names the one it stopped at. */
export type ProbeStep =
  /** Starting the test session. */
  | "start"
  /** The session's turns: the first one starting and ending, the command running. */
  | "turn"
  /** Writing the `later` line while the first turn runs. */
  | "send"
  /** Comparing when the command ran with when the turn ended. */
  | "compare";

/** What the test session's hooks and the batolin command it runs record, with their times. */
export type ProbeEvent =
  | { kind: "turn_start"; at: number }
  | { kind: "turn_end"; at: number }
  /** The wait command that keeps the first turn running started, and ended. */
  | { kind: "hold_start"; at: number }
  | { kind: "hold_end"; at: number }
  | { kind: "command"; at: number; token: string };

/** The test session, as started. */
export interface ProbeSession {
  sessionId: string;
  pid: number;
}

export interface ProbeDeps {
  /**
   * Starts the test session, already asked to stay in a turn, allowed to run the command with
   * `token` only. Throws if it does not start, after removing whatever it made (the session if
   * it came up, its files): runProbe cleans up only a session that started.
   */
  start(token: string, limits: ProbeLimits): Promise<ProbeSession>;
  /** Writes the `later` line asking the session to run the command with `token`. */
  write(session: ProbeSession, token: string): Promise<void>;
  /** What was recorded so far (hooks and the command), in any order. */
  events(): Promise<ProbeEvent[]>;
  /** Stops and removes the test session. */
  cleanup(session: ProbeSession): Promise<void>;
  /** A fresh one-time token. */
  token(): string;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** How long each waiting step may take, and how often the records are read. */
export interface ProbeTimeouts {
  turnStartedMs: number;
  turnEndedMs: number;
  commandMs: number;
  pollMs: number;
  /**
   * How long the first turn must still run after the line was written: the turn end is recorded
   * by a hook that takes a moment to start, and a line written to an idle session starts a new
   * turn at once (§10.4), which would look like a pass.
   */
  marginMs: number;
}

/** What bounds a probe as a whole: a deadline (on deps.now's clock) and an interruption. */
export interface ProbeLimits {
  deadline: number;
  signal?: AbortSignal;
}

export type ProbeResult = (
  | { ok: true }
  | {
      ok: false;
      step: ProbeStep;
      detail: string;
      /** What went wrong with the wait that keeps the first turn running, when that is known. */
      warning?: string;
    }
) & {
  /** Whether the test session was cleaned up; the error if not, null if none was started. */
  cleanup: { ok: true } | { ok: false; detail: string } | null;
};

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Runs a probe. Never throws: every outcome is a ProbeResult. Waiting stops at the deadline or
 * when the signal aborts (the step it stopped at is reported); the test session is cleaned up
 * then too.
 */
export async function runProbe(
  deps: ProbeDeps,
  timeouts: ProbeTimeouts,
  limits: ProbeLimits = { deadline: Number.POSITIVE_INFINITY },
): Promise<ProbeResult> {
  // Nothing is started once interrupted or out of time: a session uses the person's usage.
  if (limits.signal?.aborted) {
    return { ok: false, step: "start", detail: "interrupted", cleanup: null };
  }
  if (deps.now() >= limits.deadline) {
    return { ok: false, step: "start", detail: "the probe's time limit passed", cleanup: null };
  }
  const token = deps.token();
  let session: ProbeSession;
  try {
    session = await deps.start(token, limits);
  } catch (error) {
    return { ok: false, step: "start", detail: message(error), cleanup: null };
  }
  let outcome: { ok: true } | { ok: false; step: ProbeStep; detail: string; warning?: string };
  try {
    outcome = await probeSession(deps, timeouts, limits, session, token);
  } catch (error) {
    // Something went wrong while watching the session (its records could not be read): the
    // measurement did not happen, which is not a finding about later.
    outcome = { ok: false, step: "turn", detail: message(error) };
  }
  let cleanup: ProbeResult["cleanup"];
  try {
    await deps.cleanup(session);
    cleanup = { ok: true };
  } catch (error) {
    cleanup = { ok: false, detail: message(error) };
  }
  return { ...outcome, cleanup };
}

async function probeSession(
  deps: ProbeDeps,
  timeouts: ProbeTimeouts,
  limits: ProbeLimits,
  session: ProbeSession,
  token: string,
): Promise<{ ok: true } | { ok: false; step: ProbeStep; detail: string; warning?: string }> {
  let stopped: string | null = null;
  /**
   * Polls the records until `found` gives a value, or `ms` pass, the probe's deadline passes or
   * it is interrupted (`stopped` then says which).
   */
  const waitFor = async <T>(ms: number, found: (events: ProbeEvent[]) => T | null) => {
    const deadline = Math.min(deps.now() + ms, limits.deadline);
    for (;;) {
      const value = found(await deps.events());
      if (value !== null) return value;
      if (limits.signal?.aborted) {
        stopped = "interrupted";
        return null;
      }
      if (deps.now() >= deadline) {
        if (deps.now() >= limits.deadline) stopped = "the probe's time limit passed";
        return null;
      }
      await deps.sleep(timeouts.pollMs);
    }
  };
  const why = (detail: string) => (stopped === null ? detail : `${detail} (${stopped})`);
  const first = <K extends ProbeEvent["kind"]>(
    events: ProbeEvent[],
    kind: K,
    after: number,
    token?: string,
  ): Extract<ProbeEvent, { kind: K }> | null => {
    const hits = events
      .filter(
        (e): e is Extract<ProbeEvent, { kind: K }> =>
          e.kind === kind &&
          e.at >= after &&
          (token === undefined || (e as { token?: string }).token === token),
      )
      .sort((a, b) => a.at - b.at);
    return hits[0] ?? null;
  };

  // The session is in its first turn.
  const started = await waitFor(timeouts.turnStartedMs, (es) => first(es, "turn_start", 0));
  if (started === null) {
    return {
      ok: false,
      step: "turn",
      detail: why("the test session's first turn did not start"),
    };
  }
  // The wait that keeps it running has started (or the turn ended without it).
  const NOT_RUN = "the wait command did not run in the turn (blocked by the host, or not executed)";
  const BACKGROUND = "the wait command did not keep the turn running (moved to the background)";
  const hold = await waitFor(timeouts.turnStartedMs, (es) => {
    const h = first(es, "hold_start", started.at);
    const end = first(es, "turn_end", started.at);
    if (h !== null && (end === null || h.at <= end.at)) return { started: h, endedFirst: false };
    return end !== null ? { started: null, endedFirst: true } : null;
  });
  if (hold === null || hold.started === null) {
    return {
      ok: false,
      step: "turn",
      detail: why("the wait command that keeps the first turn running did not start"),
      warning: NOT_RUN,
    };
  }
  const holdStart = hold.started;
  if (first(await deps.events(), "turn_end", started.at) !== null) {
    return {
      ok: false,
      step: "turn",
      detail: "the test session's first turn ended while the wait command was still running",
      warning: BACKGROUND,
    };
  }

  // The `later` line, written while the wait runs.
  const writtenAt = deps.now();
  try {
    await deps.write(session, token);
  } catch (error) {
    return { ok: false, step: "send", detail: message(error) };
  }
  const writeDoneAt = deps.now();

  // The turn ends, clearly after the line was in; the command runs.
  const turnEnd = await waitFor(timeouts.turnEndedMs, (es) => first(es, "turn_end", started.at));
  if (turnEnd === null) {
    return {
      ok: false,
      step: "turn",
      detail: why("the test session's first turn did not end"),
    };
  }
  // A turn start between the first turn's start and this end: the first turn's end was not
  // recorded, and this end is a later turn's.
  const between = (await deps.events()).some(
    (e) => e.kind === "turn_start" && e.at > started.at && e.at < turnEnd.at,
  );
  if (between) {
    return {
      ok: false,
      step: "turn",
      detail: "the end of the test session's first turn was not recorded",
    };
  }
  // The wait ran to its end in the foreground: the turn ended only after it (4.11).
  const holdEnd = first(await deps.events(), "hold_end", holdStart.at);
  if (holdEnd === null || turnEnd.at <= holdEnd.at) {
    return {
      ok: false,
      step: "turn",
      detail: "the test session's first turn ended before the wait command did",
      warning: BACKGROUND,
    };
  }
  if (turnEnd.at <= writeDoneAt + timeouts.marginMs) {
    return {
      ok: false,
      step: "send",
      detail:
        "the test session's first turn ended before the line was written (or too close to it to tell)",
    };
  }
  const command = await waitFor(timeouts.commandMs, (es) => first(es, "command", writtenAt, token));
  if (command === null) {
    return {
      ok: false,
      step: "turn",
      detail: why("the test session did not run the command the line asked for"),
    };
  }

  // After the turn ended, and in a new turn.
  const events = await deps.events();
  const newTurn = first(events, "turn_start", turnEnd.at);
  // A new turn that started after the first one ended, and no later than the command.
  if (newTurn === null || newTurn.at > command.at) {
    return {
      ok: false,
      step: "compare",
      detail: 'the command ran in the same turn: "priority":"later" did not wait for its end',
    };
  }
  return { ok: true };
}
