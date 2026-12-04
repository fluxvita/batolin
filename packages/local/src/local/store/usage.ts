// The wakes the usage limits count (4.10), kept across restarts (a restart must not give the
// limits back). Each wake is one row with no sender (what the seat's, the line's and, when a
// source's message woke it, the line's external tier count) and one row per sender whose
// message could wake (what each sender's tier to that seat counts). Older than a day: pruned.

import type { DatabaseSync, StatementSync } from "node:sqlite";

/** The longest window a usage limit looks back over (4.10: per day). */
export const WAKES_KEPT_MS = 24 * 60 * 60 * 1000;

/** What one tier counts: the seat's wakes, one sender's to it, the line's, its external ones. */
export type WakeScope =
  | { kind: "seat"; line: string; seat: string }
  | { kind: "sender"; line: string; seat: string; sender: string }
  | { kind: "line"; line: string; external: boolean };

export class UsageRecords {
  private readonly db: DatabaseSync;
  /** The store's clock: what the usage limits' windows are measured on. */
  readonly now: () => number;
  private readonly put: StatementSync;
  private readonly bySeat: StatementSync;
  private readonly bySender: StatementSync;
  private readonly byLine: StatementSync;
  private readonly byLineExternal: StatementSync;
  private readonly pruneBefore: StatementSync;

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
    // Prepared once: delivery asks for every candidate message (4.6 item 5).
    this.put = db.prepare(
      "INSERT INTO wakes (ts, line, seat, sender, external) VALUES (?, ?, ?, ?, ?)",
    );
    const count = "SELECT count(*) AS n, min(ts) AS oldest FROM wakes WHERE";
    this.bySeat = db.prepare(`${count} line = ? AND seat = ? AND sender IS NULL AND ts > ?`);
    this.bySender = db.prepare(`${count} line = ? AND seat = ? AND sender = ? AND ts > ?`);
    this.byLine = db.prepare(`${count} line = ? AND sender IS NULL AND ts > ?`);
    this.byLineExternal = db.prepare(
      `${count} line = ? AND sender IS NULL AND external = 1 AND ts > ?`,
    );
    this.pruneBefore = db.prepare("DELETE FROM wakes WHERE ts < ?");
  }

  /** A wake of `seat` (4.10), with the senders whose messages could wake it; now. */
  record(line: string, seat: string, senders: readonly string[], external: boolean): void {
    const ts = new Date(this.now()).toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.put.run(ts, line, seat, null, external ? 1 : 0);
      for (const s of new Set(senders)) this.put.run(ts, line, seat, s, external ? 1 : 0);
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * How many wakes `scope` counts after `since` (one spent exactly a window ago is back), and
   * the oldest of them (ISO), if any.
   */
  count(scope: WakeScope, since: string): { n: number; oldest: string | null } {
    const r = (
      scope.kind === "seat"
        ? this.bySeat.get(scope.line, scope.seat, since)
        : scope.kind === "sender"
          ? this.bySender.get(scope.line, scope.seat, scope.sender, since)
          : scope.external
            ? this.byLineExternal.get(scope.line, since)
            : this.byLine.get(scope.line, since)
    ) as { n: number; oldest: string | null };
    return { n: Number(r.n), oldest: r.oldest };
  }

  /** Drops the wakes older than `before` (ISO). Returns how many. */
  prune(before: string): number {
    return Number(this.pruneBefore.run(before).changes);
  }
}
