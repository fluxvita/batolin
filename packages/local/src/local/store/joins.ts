// Which session joined which seat (4.2 "加入记录", 0045), and which left one: kept by session id, so
// that a session closed and opened again is the seat it was. A session has at most one of each.

import type { DatabaseSync } from "node:sqlite";

/** A session of an account of a host, as its adapter lists it. */
export interface SessionKey {
  host: string;
  /** Its account environment, canonical (taken-in.ts). */
  account: string;
  sessionId: string;
}

/** What tells its process: the pid with that process's start; null when it has none of its own. */
interface SessionProcess {
  pid: number | null;
  pidStart: string | null;
}

export interface JoinRecord extends SessionKey, SessionProcess {
  line: string;
  seat: string;
  by: "session" | "operator";
  /** The session's name then; null until the host gives one. */
  name: string | null;
  /** When it was first seen open since it was last closed (ms); null while closed. */
  since: number | null;
  /** When it was last seen open (ms). */
  seen: number;
  /**
   * The session that took the seat since ("" when not known): this one does not come back to it.
   * Null while the record holds. `since` then says that it has been opened again, and told.
   */
  supersededBy: string | null;
}

export interface DepartureRecord extends SessionKey, SessionProcess {
  /** Its name when it left: it may be taken by its name again once that is another. */
  name: string | null;
  seen: number;
  /** The seat it left; null when not recorded. */
  line: string | null;
  seat: string | null;
  /** By itself, an operator gave its seat to another session, or the seat was unregistered. */
  why: "left" | "rebound" | "unregistered" | "superseded" | null;
  /** Its person does not want to be asked about that seat again. */
  askedNoMore?: boolean;
  /** When it was last told that it is not that seat (ms; session.tell_was_seat). */
  toldAt?: number | null;
}

/** How long a process that left is remembered: none runs for longer, to speak of. */
const LEFT_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

type Row = Record<string, string | number | null>;

const key = (k: SessionKey) => [k.host, k.account, k.sessionId] as const;
const WHERE = "host = ? AND account = ? AND session_id = ?";

export class Joins {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** The session is this seat's from now on: in place of any it joined, or left, before. */
  put(r: JoinRecord): void {
    this.db.prepare(`DELETE FROM departures WHERE ${WHERE}`).run(...key(r));
    this.db
      .prepare(
        `INSERT OR REPLACE INTO joins
           (host, account, session_id, line, seat, joined_by, name, pid, pid_start, since, seen,
            superseded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ...key(r),
        ...[r.line, r.seat, r.by, r.name, r.pid, r.pidStart, r.since, r.seen, r.supersededBy],
      );
  }

  get(k: SessionKey): JoinRecord | null {
    const row = this.db.prepare(`SELECT * FROM joins WHERE ${WHERE}`).get(...key(k));
    return row === undefined ? null : joined(row as Row);
  }

  /** Those of a host, oldest seen first. */
  ofHost(host: string): JoinRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM joins WHERE host = ? ORDER BY seen, session_id")
      .all(host);
    return (rows as Row[]).map(joined);
  }

  /** The seat that went to another session while this one, by its id alone, was closed. */
  supersededSeat(sessionId: string): { line: string; seat: string } | null {
    const row = this.db
      .prepare(
        "SELECT line, seat FROM joins WHERE session_id = ? AND superseded_by IS NOT NULL LIMIT 1",
      )
      .get(sessionId) as { line: string; seat: string } | undefined;
    return row === undefined ? null : { line: row.line, seat: row.seat };
  }

  /** The sessions that joined the seat by themselves and are it again once open, by their ids. */
  comesBack(line: string, seat: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT session_id FROM joins
           WHERE line = ? AND seat = ? AND joined_by = 'session' AND superseded_by IS NULL`,
        )
        .all(line, seat) as { session_id: string }[]
    ).map((r) => r.session_id);
  }

  drop(k: SessionKey): boolean {
    return this.db.prepare(`DELETE FROM joins WHERE ${WHERE}`).run(...key(k)).changes > 0;
  }

  /** The session is a seat by something else now: what it joined, or left, goes, by its id alone. */
  dropSession(host: string, sessionId: string): void {
    this.db.prepare("DELETE FROM joins WHERE host = ? AND session_id = ?").run(host, sessionId);
    this.db
      .prepare("DELETE FROM departures WHERE host = ? AND session_id = ?")
      .run(host, sessionId);
  }

  /** The records of a seat, of whatever host. */
  ofSeat(line: string, seat: string): JoinRecord[] {
    const rows = this.db.prepare("SELECT * FROM joins WHERE line = ? AND seat = ?").all(line, seat);
    return (rows as Row[]).map(joined);
  }

  /**
   * The seat is no more (unregistered): nothing comes back to it, but the sessions `waiting` for
   * it, which take the name anew (4.2 "什么时候作废").
   */
  dropSeat(line: string, seat: string, waiting: readonly string[] = []): void {
    for (const r of this.ofSeat(line, seat)) if (!waiting.includes(r.sessionId)) this.drop(r);
  }

  dropLine(line: string): void {
    this.db.prepare("DELETE FROM joins WHERE line = ?").run(line);
  }

  /**
   * The session leaves its seat: its record goes, and it is not taken by its name again. `runs`: the
   * process of `r` is one that left, whose environment says that seat no more. Not of a session that
   * is closed: its process is over, and another may have that number by now.
   */
  leave(r: DepartureRecord, runs: boolean): void {
    this.drop(r);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO departures
           (host, account, session_id, name, pid, pid_start, seen, line, seat, why, asked_no_more,
            told_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ...key(r),
        ...[r.name, r.pid, r.pidStart, r.seen, r.line, r.seat, r.why, r.askedNoMore ? 1 : 0],
        r.toldAt ?? null,
      );
    this.db.prepare("DELETE FROM left_processes WHERE seen < ?").run(r.seen - LEFT_KEPT_MS);
    if (!runs) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO left_processes (host, session_id, pid, pid_start, seen)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(r.host, r.sessionId, r.pid, r.pidStart, r.seen);
  }

  /** The processes of a host whose session left its seat, whatever it joined since. */
  leftProcesses(host: string): (SessionProcess & { sessionId: string })[] {
    const rows = this.db
      .prepare("SELECT session_id, pid, pid_start FROM left_processes WHERE host = ?")
      .all(host);
    return (rows as Row[]).map((r) => ({ ...process(r), sessionId: r["session_id"] as string }));
  }

  departure(k: SessionKey): DepartureRecord | null {
    const row = this.db.prepare(`SELECT * FROM departures WHERE ${WHERE}`).get(...key(k));
    return row === undefined ? null : left(row as Row);
  }

  departuresOf(host: string): DepartureRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM departures WHERE host = ? ORDER BY seen, session_id")
      .all(host);
    return (rows as Row[]).map(left);
  }

  forgetDeparture(k: SessionKey): void {
    this.db.prepare(`DELETE FROM departures WHERE ${WHERE}`).run(...key(k));
  }
}

const process = (r: Row): SessionProcess => ({
  pid: r["pid"] === null ? null : Number(r["pid"]),
  pidStart: r["pid_start"] as string | null,
});
const session = (r: Row): SessionKey => ({
  host: r["host"] as string,
  account: r["account"] as string,
  sessionId: r["session_id"] as string,
});
const joined = (r: Row): JoinRecord => ({
  ...session(r),
  ...process(r),
  line: r["line"] as string,
  seat: r["seat"] as string,
  by: r["joined_by"] as JoinRecord["by"],
  name: r["name"] as string | null,
  since: r["since"] === null ? null : Number(r["since"]),
  seen: Number(r["seen"]),
  supersededBy: r["superseded_by"] as string | null,
});
const left = (r: Row): DepartureRecord => ({
  ...session(r),
  ...process(r),
  name: r["name"] as string | null,
  seen: Number(r["seen"]),
  line: r["line"] as string | null,
  seat: r["seat"] as string | null,
  why: r["why"] as DepartureRecord["why"],
  askedNoMore: r["asked_no_more"] === 1,
  toldAt: r["told_at"] === null ? null : Number(r["told_at"]),
});
