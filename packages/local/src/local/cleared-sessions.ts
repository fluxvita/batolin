// A conversation cleared (4.2 "清空对话"): the same process goes on under another session id. What is
// known of it that no record holds: which ids were listed when, the seats kept a moment for a hook
// that says so (session.cleared), and those moved, until a list bears it out. adapters.ts moves them.

/** How long a seat is kept when its session's process is listed under another id (4.2, initial). */
export const CLEARED_HOLD_MS = 5_000;
/** How long after such a seat's instance has ended it may still be moved (4.14, initial). */
export const CLEARED_LATE_MS = 60_000;
/** Ids not listed for so many lists are forgotten. */
const SEEN_LISTS = 100;

export class ClearedSessions {
  private readonly now: () => number;
  /** CLEARED_HOLD_MS; tests wait less. */
  holdMs = CLEARED_HOLD_MS;
  private readonly lists = new Map<string, number>();
  /** By host and id: the lists it was first and last in. */
  private readonly seen = new Map<string, { host: string; first: number; last: number }>();
  /** By host and process: the id it runs under, as last known, and the one before. */
  private readonly runs = new Map<
    string,
    { host: string; id: string; before: string | null; last: number }
  >();
  private readonly held = new Map<number, NodeJS.Timeout>();
  private readonly gone = new Map<number, number>();
  /** Instances moved to an id their hook gave, by when; how many lists have come since. */
  private readonly moves = new Map<number, { at: number; lists: number }>();

  constructor(now: () => number) {
    this.now = now;
  }

  /** The process goes on under `id`, by a list or by its hook. */
  runsAs(host: string, pid: number, id: string): void {
    const k = `${host}\u0000${pid}`;
    const was = this.runs.get(k);
    const before = was === undefined ? null : was.id === id ? was.before : was.id;
    this.runs.set(k, { host, id, before, last: this.lists.get(host) ?? 0 });
  }

  /**
   * The session that went on as `id` in this process: the last one there before it, and none
   * earlier (a person may have gone from one conversation to another in the same window, and
   * cleared that one). Null when not known.
   */
  clearedOne(host: string, pid: number, id: string): string | null {
    const run = this.runs.get(`${host}\u0000${pid}`);
    return run === undefined ? null : run.id === id ? run.before : run.id;
  }

  /** A session list of `host` came: its ids, and the processes they run in. */
  listed(host: string, sessions: readonly { session_id: string; pid: number | null }[]): void {
    const n = (this.lists.get(host) ?? 0) + 1;
    this.lists.set(host, n);
    for (const { session_id: id, pid } of sessions) {
      const k = `${host}\u0000${id}`;
      this.seen.set(k, { host, first: this.seen.get(k)?.first ?? n, last: n });
      if (pid !== null) this.runsAs(host, pid, id);
    }
    for (const m of [this.seen, this.runs]) {
      for (const [k, s] of m) if (s.host === host && s.last < n - SEEN_LISTS) m.delete(k);
    }
  }

  /** Whether `id` was listed while `old` still was: another session, not what `old` became. */
  beside(host: string, id: string, old: string): boolean {
    const [a, b] = [this.seen.get(`${host}\u0000${id}`), this.seen.get(`${host}\u0000${old}`)];
    return a !== undefined && b !== undefined && a.first <= b.last;
  }

  /** Keeps the instance's seat for CLEARED_HOLD_MS, then `end`; once for an instance. */
  hold(seq: number, end: () => void): void {
    if (this.held.has(seq)) return;
    const timer = setTimeout(() => {
      this.held.delete(seq);
      end();
      this.ended(seq);
    }, this.holdMs);
    timer.unref();
    this.held.set(seq, timer);
  }

  holding(seq: number): boolean {
    return this.held.has(seq);
  }

  /** The instance ended because its id was no more listed, not by leaving its seat. */
  ended(seq: number): void {
    const now = this.now();
    for (const [s, at] of this.gone) if (now - at > CLEARED_LATE_MS) this.gone.delete(s);
    this.gone.set(seq, now);
  }

  endedLately(seq: number): boolean {
    const at = this.gone.get(seq);
    return at !== undefined && this.now() - at <= CLEARED_LATE_MS;
  }

  /** `from` goes on as `to`, under the id its hook gave. */
  moved(from: number, to: number): void {
    clearTimeout(this.held.get(from));
    this.held.delete(from);
    this.gone.delete(from);
    this.moves.delete(from);
    this.moves.set(to, { at: this.now(), lists: 0 });
  }

  /** Whether no list has borne out the instance's new id yet. */
  unproven(seq: number): boolean {
    return this.moves.has(seq);
  }

  proven(seq: number): void {
    this.moves.delete(seq);
  }

  /**
   * Whether a list counts against an instance's new id: only one whose scan started after the move
   * (one half read then has the old id); not said when it started, from the second list on.
   */
  countsAgainst(seq: number, scanStarted: number | null): boolean {
    const m = this.moves.get(seq);
    if (m === undefined) return true;
    m.lists++;
    return scanStarted === null ? m.lists >= 2 : scanStarted >= m.at;
  }

  /** The local process stops: nothing is ended any more. */
  stop(): void {
    for (const t of this.held.values()) clearTimeout(t);
    this.held.clear();
  }
}
