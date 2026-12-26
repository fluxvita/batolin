// The launcher's records in the local store (specification 4.8): what the planner needs to
// survive a restart of the local process. Each seat's control state (paused, failed) and the
// single values of its history; the restarts inside the backoff window; and every launch, so
// that the local process knows which instances it started (only those are stopped or
// replaced), counts the starts of the last hour, and tells an exit it caused from an abnormal
// one. Times are Unix milliseconds.

import type { DatabaseSync } from "node:sqlite";
import { BACKOFF, HOUR_MS, type Reason, type StartFailure } from "../../launcher/plan.ts";
import type { Digest } from "../../launcher/start-env.ts";

/** A seat's persisted state; the defaults when the launcher never recorded anything for it. */
export interface LauncherSeat {
  paused: boolean;
  failed: Reason | null;
  failedAt: number | null;
  /**
   * The last session launched for the seat, with the start fingerprint it was launched with and
   * its first launch (null for a session recorded before that was kept).
   */
  lastSession: { session_id: string; start: string; first_launch: string | null } | null;
  /** The start fingerprint of the last launch sent, whether or not it started. */
  lastLaunchStart: string | null;
  /** A resume of this session failed: the next launch starts afresh. */
  resumeFailed: string | null;
  /** The last exit (or failed launch) not followed by a launch yet. */
  lastExit: { at: number; abnormal: boolean } | null;
  /** The last launch failed (4.14 launcher start_failed), until one starts or seat clear. */
  startFailed: StartFailure | null;
}

const DEFAULT_SEAT: LauncherSeat = {
  paused: false,
  failed: null,
  failedAt: null,
  lastSession: null,
  lastLaunchStart: null,
  resumeFailed: null,
  lastExit: null,
  startFailed: null,
};

export type LaunchResult = "pending" | "started" | "failed" | "timeout" | "adapter_gone";

export interface LaunchRow {
  launch: string;
  line: string;
  seat: string;
  /** The host kind it was sent to. */
  kind: string;
  mode: "fresh" | "resume";
  /** The session a resume was asked to continue. */
  resumeSession: string | null;
  /** The launch that first started its session (null for a launch recorded before it was kept). */
  firstLaunch: string | null;
  /** The start fingerprint it was launched with. */
  start: string;
  /**
   * What it was launched with, without anything secret (RunSpec, JSON), for a per_batch host's
   * later batches; null for a launch recorded before it was kept.
   */
  runSpec: string | null;
  requested: number;
  result: LaunchResult;
  resultAt: number | null;
  instance: string | null;
  sessionId: string | null;
  /** The launcher asked for it to be stopped: its exit is not abnormal. */
  stoppedByUs: boolean;
  /** Its instance is no longer its seat's (seat rebind): stopped once idle. */
  detached: boolean;
  /**
   * Its instance was ended for a stale holder (4.14 `from` as of !245), when: stopped at its next
   * idle, or once its wait is up; its seat is not started meanwhile. Null otherwise.
   */
  staleSince: number | null;
  exitedAt: number | null;
}

type Row = Record<string, string | number | null>;

function toLaunch(r: Row): LaunchRow {
  return {
    launch: r["launch"] as string,
    line: r["line"] as string,
    seat: r["name"] as string,
    kind: r["kind"] as string,
    mode: r["mode"] as "fresh" | "resume",
    resumeSession: r["resume_session"] as string | null,
    firstLaunch: (r["first_launch"] as string | null) ?? null,
    start: r["start"] as string,
    runSpec: (r["run_spec"] as string | null) ?? null,
    requested: r["requested"] as number,
    result: r["result"] as LaunchResult,
    resultAt: r["result_at"] as number | null,
    instance: r["instance"] as string | null,
    sessionId: r["session_id"] as string | null,
    stoppedByUs: r["stopped_by_us"] === 1,
    detached: r["detached"] === 1,
    staleSince: (r["stale_since"] as number | null) ?? null,
    exitedAt: r["exited_at"] as number | null,
  };
}

export class LauncherRecords {
  private readonly db: DatabaseSync;
  /** Of start.env's values, in the place of the values (start-env.ts). */
  readonly digest: Digest;

  constructor(db: DatabaseSync, digest: Digest) {
    this.db = db;
    this.digest = digest;
  }

  seat(line: string, name: string): LauncherSeat {
    const r = this.db
      .prepare("SELECT * FROM launcher_seats WHERE line = ? AND name = ?")
      .get(line, name) as Row | undefined;
    if (r === undefined) return { ...DEFAULT_SEAT };
    return {
      paused: r["paused"] === 1,
      failed: r["failed_json"] === null ? null : (JSON.parse(r["failed_json"] as string) as Reason),
      failedAt: r["failed_at"] as number | null,
      lastSession:
        r["last_session_id"] === null
          ? null
          : {
              session_id: r["last_session_id"] as string,
              start: r["last_start"] as string,
              first_launch: r["last_session_first_launch"] as string | null,
            },
      lastLaunchStart: r["last_launch_start"] as string | null,
      resumeFailed: r["resume_failed"] as string | null,
      lastExit:
        r["last_exit_at"] === null
          ? null
          : { at: r["last_exit_at"] as number, abnormal: r["last_exit_abnormal"] === 1 },
      startFailed:
        r["start_failed_json"] == null
          ? null
          : (JSON.parse(r["start_failed_json"] as string) as StartFailure),
    };
  }

  /** Changes the given fields of a seat's state, creating its row if needed. */
  updateSeat(line: string, name: string, patch: Partial<LauncherSeat>): void {
    const s = { ...this.seat(line, name), ...patch };
    this.db
      .prepare(
        `INSERT INTO launcher_seats (line, name, paused, failed_json, failed_at, last_session_id,
           last_start, last_launch_start, resume_failed, last_exit_at, last_exit_abnormal,
           last_session_first_launch, start_failed_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (line, name) DO UPDATE SET paused = excluded.paused,
           failed_json = excluded.failed_json, failed_at = excluded.failed_at,
           last_session_id = excluded.last_session_id, last_start = excluded.last_start,
           last_launch_start = excluded.last_launch_start,
           resume_failed = excluded.resume_failed, last_exit_at = excluded.last_exit_at,
           last_exit_abnormal = excluded.last_exit_abnormal,
           last_session_first_launch = excluded.last_session_first_launch,
           start_failed_json = excluded.start_failed_json`,
      )
      .run(
        line,
        name,
        s.paused ? 1 : 0,
        s.failed === null ? null : JSON.stringify(s.failed),
        s.failedAt,
        s.lastSession?.session_id ?? null,
        s.lastSession?.start ?? null,
        s.lastLaunchStart,
        s.resumeFailed,
        s.lastExit?.at ?? null,
        s.lastExit === null ? null : s.lastExit.abnormal ? 1 : 0,
        s.lastSession?.first_launch ?? null,
        s.startFailed === null ? null : JSON.stringify(s.startFailed),
      );
  }

  /** The seat's restarts inside the backoff window ending at `now`, oldest first. */
  restarts(line: string, name: string, now: number): number[] {
    const rows = this.db
      .prepare(
        "SELECT at FROM launcher_restarts WHERE line = ? AND name = ? AND at > ? ORDER BY at",
      )
      .all(line, name, now - BACKOFF.windowMs) as { at: number }[];
    return rows.map((r) => r.at);
  }

  /** Records a restart, dropping the seat's restarts that fell out of the window. */
  addRestart(line: string, name: string, at: number): void {
    this.db
      .prepare("DELETE FROM launcher_restarts WHERE line = ? AND name = ? AND at <= ?")
      .run(line, name, at - BACKOFF.windowMs);
    this.db
      .prepare("INSERT INTO launcher_restarts (line, name, at) VALUES (?, ?, ?)")
      .run(line, name, at);
  }

  /** Takes back a launch no process came of: it is no start of the hour (startsSince). */
  dropLaunch(id: string): void {
    this.db.prepare("DELETE FROM launcher_launches WHERE launch = ?").run(id);
  }

  /** Takes back the restart recorded at `at`: that launch counts for nothing. */
  dropRestart(line: string, name: string, at: number): void {
    this.db
      .prepare("DELETE FROM launcher_restarts WHERE line = ? AND name = ? AND at = ?")
      .run(line, name, at);
  }

  /** The seat is no more: one declared by its name later begins anew (4.8, 0051). */
  forgetSeat(line: string, name: string): void {
    this.clearRestarts(line, name);
    this.db.prepare("DELETE FROM launcher_seats WHERE line = ? AND name = ?").run(line, name);
  }

  clearRestarts(line: string, name: string): void {
    this.db.prepare("DELETE FROM launcher_restarts WHERE line = ? AND name = ?").run(line, name);
  }

  addLaunch(l: {
    launch: string;
    line: string;
    seat: string;
    kind: string;
    mode: "fresh" | "resume";
    resumeSession: string | null;
    start: string;
    requested: number;
    firstLaunch: string;
    /** RunSpec as JSON, or null. */
    runSpec?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO launcher_launches (launch, line, name, kind, mode, resume_session, start,
           requested, first_launch, run_spec)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        l.launch,
        l.line,
        l.seat,
        l.kind,
        l.mode,
        l.resumeSession,
        l.start,
        l.requested,
        l.firstLaunch,
        l.runSpec ?? null,
      );
  }

  /**
   * The first launches of the sessions whose settings files are kept (4.11): the last session
   * of each seat `declared` says is still declared, also when resuming it failed (it may be
   * resumed later, or be running still); every launch not settled, or started and not exited;
   * and each seat's latest launch if it timed out or was cut short (an adapter may still claim
   * what it started, 4.14).
   */
  liveFirstLaunches(declared: (line: string, seat: string) => boolean): Set<string> {
    const live = new Set<string>();
    const seats = this.db
      .prepare(
        `SELECT line, name, last_session_first_launch AS f FROM launcher_seats
           WHERE last_session_first_launch IS NOT NULL`,
      )
      .all() as { line: string; name: string; f: string }[];
    for (const r of seats) if (declared(r.line, r.name)) live.add(r.f);
    const launches = this.db
      .prepare(
        `SELECT COALESCE(first_launch, launch) AS f FROM launcher_launches AS l
           WHERE result = 'pending'
              OR (result = 'started' AND exited_at IS NULL)
              OR (result IN ('timeout', 'adapter_gone')
                  AND requested = (SELECT MAX(requested) FROM launcher_launches AS m
                                   WHERE m.line = l.line AND m.name = l.name))`,
      )
      .all() as { f: string }[];
    for (const r of launches) live.add(r.f);
    return live;
  }

  launch(id: string): LaunchRow | null {
    const r = this.db.prepare("SELECT * FROM launcher_launches WHERE launch = ?").get(id) as
      | Row
      | undefined;
    return r === undefined ? null : toLaunch(r);
  }

  /** The launch's result: started (with its instance and session) or one of the failures. */
  settle(
    id: string,
    result: Exclude<LaunchResult, "pending">,
    at: number,
    started: { instance: string; sessionId: string } | null = null,
  ): void {
    this.db
      .prepare(
        "UPDATE launcher_launches SET result = ?, result_at = ?, instance = ?, session_id = ? WHERE launch = ?",
      )
      .run(result, at, started?.instance ?? null, started?.sessionId ?? null, id);
  }

  markStopping(id: string): void {
    this.db.prepare("UPDATE launcher_launches SET stopped_by_us = 1 WHERE launch = ?").run(id);
  }

  /** Takes the mark back: the launch is not one batolin stops (any more). */
  unmarkStopping(id: string): void {
    this.db.prepare("UPDATE launcher_launches SET stopped_by_us = 0 WHERE launch = ?").run(id);
  }

  markDetached(id: string): void {
    this.db.prepare("UPDATE launcher_launches SET detached = 1 WHERE launch = ?").run(id);
  }

  /** Detached for a stale holder, at `at` (4.14 `from` as of !245). */
  markStale(id: string, at: number): void {
    this.db
      .prepare("UPDATE launcher_launches SET detached = 1, stale_since = ? WHERE launch = ?")
      .run(at, id);
  }

  markExited(id: string, at: number): void {
    this.db.prepare("UPDATE launcher_launches SET exited_at = ? WHERE launch = ?").run(at, id);
  }

  /** The started launch whose instance this is and that has not exited: ours and running. */
  running(line: string, seat: string, instance: string): LaunchRow | null {
    const r = this.db
      .prepare(
        `SELECT * FROM launcher_launches WHERE line = ? AND name = ? AND instance = ?
           AND result = 'started' AND exited_at IS NULL`,
      )
      .get(line, seat, instance) as Row | undefined;
    return r === undefined ? null : toLaunch(r);
  }

  /** Launches with no result yet, and started ones whose instance has not exited. */
  active(): LaunchRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM launcher_launches
         WHERE result = 'pending' OR (result = 'started' AND exited_at IS NULL)
         ORDER BY requested, rowid`,
      )
      .all() as Row[];
    return rows.map(toLaunch);
  }

  /** When each launch of the last hour before `now` was requested, oldest first. */
  startsSince(now: number): number[] {
    const rows = this.db
      .prepare("SELECT requested FROM launcher_launches WHERE requested > ? ORDER BY requested")
      .all(now - HOUR_MS) as { requested: number }[];
    return rows.map((r) => r.requested);
  }

  /**
   * Drops what the launcher no longer needs: launches older than an hour that are settled and
   * not running, except each seat's latest; restarts out of the window. Returns the rows removed.
   */
  prune(now: number): number {
    const launches = this.db
      .prepare(
        `DELETE FROM launcher_launches
         WHERE requested <= ?
           AND result <> 'pending'
           AND NOT (result = 'started' AND exited_at IS NULL)
           AND launch NOT IN (
             SELECT launch FROM launcher_launches AS l
             WHERE l.requested = (SELECT MAX(requested) FROM launcher_launches AS m
                                  WHERE m.line = l.line AND m.name = l.name)
           )`,
      )
      .run(now - HOUR_MS).changes;
    const restarts = this.db
      .prepare("DELETE FROM launcher_restarts WHERE at <= ?")
      .run(now - BACKOFF.windowMs).changes;
    return Number(launches) + Number(restarts);
  }
}
