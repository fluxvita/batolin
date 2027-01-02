// Removing a line from this device (4.13 "删除一条 line", decision 0047), what the store keeps of
// it: how far a removal has come, so that one cut short (the local process stopped, the disk
// full) goes on from there at the next start; and the lines that were removed here, so that a
// session still named for one does not make it again (4.2 "删过的 line").

import type { DatabaseSync } from "node:sqlite";

/** What is done of a removal, in the order of 4.13; `begun`: only that it is under way. */
export const REMOVAL_STEPS = ["begun", "let_go", "cleared", "undeclared", "moved"] as const;
export type RemovalStep = (typeof REMOVAL_STEPS)[number];

/** What a removal took away (4.14 line.remove's reply). */
export interface RemovalResult {
  seats: string[];
  sources: string[];
  /** Messages that had not been delivered. */
  dropped: number;
  /** Where the line's rules file went; null when it had none (or not yet). */
  moved_to: string | null;
}

export interface Removal extends RemovalResult {
  line: string;
  step: RemovalStep;
  /** The line that becomes the current one, if this one is it when done; null: none was named. */
  use: string | null;
  since: number;
}

/** The tables a line's rows go from, whole. */
export const CLEARED: readonly string[] = [
  "caps",
  "cloud_declared",
  "cloud_delivered",
  "cloud_holds",
  "cloud_outbox",
  "cloud_sub_queue",
  "declared_names",
  "dedup",
  "deliveries",
  "departures",
  "ending_lines",
  "finish_waits",
  "former_lines",
  "instances",
  "joins",
  "launcher_launches",
  "launcher_restarts",
  "launcher_seats",
  "launches",
  "left_lines",
  "line_descriptions",
  "line_shares",
  "messages",
  "seat_descriptions",
  "seats",
  "sources",
  "subscriptions",
  "wakes",
  "wildcard_names",
];

/**
 * The tables with a line that keep their rows, and why: the run log holds no message's text
 * (4.13); a credential stays, revoked, as its hash alone, so that a program that still has it is
 * refused as after seat.unregister; cloud_lines goes when the line is left, before this; and what
 * is said here. line_gone is what the line's sessions are still to be told (line-gone.ts).
 * removal_proposals: done, so that the hub's late word of one is known for it.
 */
export const KEPT: readonly string[] = [
  "cloud_lines",
  "credentials",
  "events",
  "line_gone",
  "line_removals",
  "removal_proposals",
  "removed_lines",
];

/** How long a proposal submitted here is remembered: as long as the hub keeps its notice (5.10). */
const PROPOSAL_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** A line removed on another computer, still here (5.0; local.status `ending_lines`). */
export interface EndingLine {
  line: string;
  /** The device it was confirmed on, by its name; null when not known, or another user's. */
  by: string | null;
  /** When it was removed, Unix seconds. */
  at: number;
  /** When this computer learnt of it, and when it clears it (null: never by itself), Unix ms. */
  learned_at: number;
  clears_at: number | null;
  /** Another user's line that went with their account (5.11 "删除账号"): which. */
  owner_removed?: string;
}

/** Another person's line this user is no longer on, still here (5.0; local.status `left_lines`). */
export interface LeftLine {
  line: string;
  /** Whose it is, by stable identifier. */
  owner: string;
  /** Since when, Unix seconds, as the hub says. */
  at: number;
}

/** A delivery that will not be made, for the run log. */
export interface Dropped {
  seat: string;
  messageId: string;
  subject: string;
}

export class LineRemovals {
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /** The removals under way, the oldest first. */
  underWay(): Removal[] {
    return (
      this.db.prepare("SELECT * FROM line_removals ORDER BY since, line").all() as {
        line: string;
        step: RemovalStep;
        use_line: string | null;
        since: number;
        result: string;
      }[]
    ).map((r) => ({
      line: r.line,
      step: r.step,
      use: r.use_line,
      since: Number(r.since),
      ...(JSON.parse(r.result) as RemovalResult),
    }));
  }

  get(line: string): Removal | null {
    return this.underWay().find((r) => r.line === line) ?? null;
  }

  /** Begins to remove `line`; one under way already goes on as it was begun. */
  begin(line: string, use: string | null): Removal {
    if (use === line) throw new Error(`${line} cannot be its own successor`);
    const nothing: RemovalResult = { seats: [], sources: [], dropped: 0, moved_to: null };
    this.db
      .prepare(
        `INSERT INTO line_removals (line, step, use_line, since, result)
         VALUES (?, 'begun', ?, ?, ?) ON CONFLICT (line) DO NOTHING`,
      )
      .run(line, use, this.now(), JSON.stringify(nothing));
    return this.get(line) as Removal;
  }

  /** `line`'s removal has come to `step`: the next one always, never back or past one. */
  advance(line: string, step: RemovalStep, more: Partial<RemovalResult> = {}): void {
    const r = this.get(line);
    if (r === null) throw new Error(`${line} is not being removed`);
    if (REMOVAL_STEPS.indexOf(step) !== REMOVAL_STEPS.indexOf(r.step) + 1) {
      throw new Error(`the removal of ${line} is at ${r.step}: not ${step} next`);
    }
    const { seats, sources, dropped, moved_to } = { ...r, ...more };
    this.db
      .prepare("UPDATE line_removals SET step = ?, result = ? WHERE line = ?")
      .run(step, JSON.stringify({ seats, sources, dropped, moved_to }), line);
  }

  /**
   * Takes away everything of `line` in the store but what KEPT names, inside the caller's
   * transaction, with the step it is recorded by: all of it or none. Only for a line whose
   * removal has come this far, and that this device no longer takes part in on a hub. Returns
   * the deliveries that will not be made.
   */
  clear(line: string): Dropped[] {
    if (!this.db.isTransaction) throw new Error("clear needs an open transaction");
    if (this.db.prepare("SELECT 1 FROM cloud_lines WHERE line = ?").get(line) !== undefined) {
      throw new Error(`${line} is still shared here: it is left first`);
    }
    const names = (table: "seats" | "sources") =>
      (
        this.db.prepare(`SELECT name FROM ${table} WHERE line = ? ORDER BY name`).all(line) as {
          name: string;
        }[]
      ).map((r) => r.name);
    const dropped = (
      this.db
        .prepare(
          `SELECT d.seat, d.message_id, m.subject FROM deliveries d
           JOIN messages m ON m.id = d.message_id
           WHERE d.line = ? AND d.stage IN ('queued', 'handed', 'unconfirmed', 'failed')
           ORDER BY d.message_id, d.seat`,
        )
        .all(line) as { seat: string; message_id: string; subject: string }[]
    ).map((r) => ({ seat: r.seat, messageId: r.message_id, subject: r.subject }));
    this.advance(line, "cleared", {
      seats: names("seats"),
      sources: names("sources"),
      dropped: new Set(dropped.map((d) => d.messageId)).size,
    });
    this.db
      .prepare("UPDATE credentials SET revoked = ? WHERE line = ? AND revoked IS NULL")
      .run(new Date(this.now()).toISOString(), line);
    // What became of its messages to the person (0055) goes with them.
    const of = "(SELECT id FROM messages WHERE line = ?)";
    this.db.prepare(`DELETE FROM person_answers WHERE question IN ${of}`).run(line);
    this.db.prepare(`DELETE FROM for_person WHERE message_id IN ${of}`).run(line);
    for (const table of CLEARED) this.db.prepare(`DELETE FROM ${table} WHERE line = ?`).run(line);
    // Kept, as done: the hub's word of it can come after this, when there is another of the name.
    this.db
      .prepare("UPDATE removal_proposals SET done = ? WHERE line = ? AND done IS NULL")
      .run(this.now(), line);
    return dropped;
  }

  /** `line` is removed: no longer under way, and remembered. Inside the caller's transaction. */
  finish(line: string): void {
    if (!this.db.isTransaction) throw new Error("finish needs an open transaction");
    if (this.get(line)?.step !== "moved") throw new Error(`${line} is not all removed yet`);
    this.db.prepare("DELETE FROM line_removals WHERE line = ?").run(line);
    this.db
      .prepare("INSERT OR REPLACE INTO removed_lines (line, at) VALUES (?, ?)")
      .run(line, this.now());
  }

  /** `proposal`, submitted here just now, asks the hub to remove `line` (5.10 line.remove). */
  proposed(proposal: string, line: string): void {
    this.db
      .prepare("DELETE FROM removal_proposals WHERE at < ?")
      .run(this.now() - PROPOSAL_KEPT_MS);
    this.db
      .prepare("INSERT OR REPLACE INTO removal_proposals (proposal_id, line, at) VALUES (?, ?, ?)")
      .run(proposal, line, this.now());
  }

  /**
   * The line `proposal`, submitted here, asked to remove, when, and whether the line has been
   * cleared here by it since; null for any other.
   */
  proposalOf(proposal: string): { line: string; at: number; done: boolean } | null {
    const r = this.db
      .prepare("SELECT line, at, done FROM removal_proposals WHERE proposal_id = ?")
      .get(proposal) as { line: string; at: number; done: number | null } | undefined;
    return r === undefined ? null : { line: r.line, at: Number(r.at), done: r.done !== null };
  }

  /**
   * The last version of `line` on the hub, when it is one that was shared from here and is not any
   * more (CloudLines keeps it), at registration `hub`; null for a line that never was, or not known.
   */
  formerVersion(line: string, hub = ""): number | null {
    const r = this.db
      .prepare("SELECT version FROM former_lines WHERE line = ? AND hub = ?")
      .get(line, hub) as { version: string | null } | undefined;
    const v: unknown = r?.version == null ? null : JSON.parse(r.version);
    return typeof v === "number" ? v : null;
  }

  /**
   * The registration `line` was last on, of those it is on no more: one shared at another since is
   * that one's, and its line. Null: it was on none.
   */
  lastHubOf(line: string): string | null {
    const r = this.db
      .prepare("SELECT hub FROM former_lines WHERE line = ? ORDER BY seq DESC LIMIT 1")
      .get(line) as { hub: string } | undefined;
    return r?.hub ?? null;
  }

  /**
   * `line` went from here some other way (its directory deleted by hand): one made since under the
   * name was never shared, and does not end.
   */
  notFormer(line: string): void {
    for (const table of ["former_lines", "ending_lines", "left_lines"]) {
      this.db.prepare(`DELETE FROM ${table} WHERE line = ?`).run(line);
    }
  }

  /** `e.line` ends here from now on; false, and as it was, when it did already. */
  ending(e: EndingLine): boolean {
    return (
      Number(
        this.db
          .prepare(
            `INSERT INTO ending_lines (line, removed_by, at, learned_at, clears_at)
             VALUES (?, ?, ?, ?, ?) ON CONFLICT (line) DO NOTHING`,
          )
          .run(e.line, e.owner_removed ?? e.by, e.at, e.learned_at, e.clears_at).changes,
      ) > 0
    );
  }

  endingLines(): EndingLine[] {
    return (
      this.db.prepare("SELECT * FROM ending_lines ORDER BY line").all() as {
        line: string;
        removed_by: string | null;
        at: number;
        learned_at: number;
        clears_at: number | null;
      }[]
    ).map((r) => ({
      line: r.line,
      // Kept in one column: of another user's line, never cleared by itself, no device is said.
      ...(r.clears_at === null && r.removed_by !== null
        ? { by: null, owner_removed: r.removed_by }
        : { by: r.removed_by }),
      at: Number(r.at),
      learned_at: Number(r.learned_at),
      clears_at: r.clears_at === null ? null : Number(r.clears_at),
    }));
  }

  /** `line` does not end here; whether it did. */
  notEnding(line: string): boolean {
    return Number(this.db.prepare("DELETE FROM ending_lines WHERE line = ?").run(line).changes) > 0;
  }

  /** This user is no longer on `l.line`: the last word of it stands. `quiet`: status says nothing. */
  left(l: LeftLine, quiet: boolean): void {
    this.db
      .prepare("INSERT OR REPLACE INTO left_lines (line, owner, at, quiet) VALUES (?, ?, ?, ?)")
      .run(l.line, l.owner, l.at, quiet ? 1 : 0);
  }

  leftOwner(line: string): string | null {
    const r = this.db.prepare("SELECT owner FROM left_lines WHERE line = ?").get(line);
    return (r?.["owner"] as string | undefined) ?? null;
  }

  leftLines(): LeftLine[] {
    return (
      this.db
        .prepare("SELECT line, owner, at FROM left_lines WHERE quiet = 0 ORDER BY line")
        .all() as {
        line: string;
        owner: string;
        at: number;
      }[]
    ).map((r) => ({ ...r, at: Number(r.at) }));
  }

  /** Nothing more is said of having left `line`; whether something was. */
  notLeft(line: string): boolean {
    return Number(this.db.prepare("DELETE FROM left_lines WHERE line = ?").run(line).changes) > 0;
  }

  /**
   * Whether `line` has any recorded former/ending/left cloud history on this device (including
   * dismissed quiet `left_lines` rows): used to fail closed on historical messages without
   * accept-time provenance (8.2).
   */
  hasCloudHistory(line: string): boolean {
    return (
      this.db.prepare("SELECT 1 FROM former_lines WHERE line = ? LIMIT 1").get(line) !==
        undefined ||
      this.db.prepare("SELECT 1 FROM ending_lines WHERE line = ? LIMIT 1").get(line) !==
        undefined ||
      this.db.prepare("SELECT 1 FROM left_lines WHERE line = ? LIMIT 1").get(line) !== undefined
    );
  }

  /** Whether `line` was removed here, and not made again by a person or a session since (4.2). */
  wasRemoved(line: string): boolean {
    return this.db.prepare("SELECT 1 FROM removed_lines WHERE line = ?").get(line) !== undefined;
  }

  /** `line` is made again on purpose: it is a line like any other. */
  madeAgain(line: string): void {
    this.db.prepare("DELETE FROM removed_lines WHERE line = ?").run(line);
  }
}
