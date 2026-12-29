// A line's name and description as this computer last had them (4.14 `line.describe`, decision
// 0058): a line that is only here has them here alone; of a line on the hub, the hub's are what
// count (cloud_lines), kept here too for when the line is left. Gone when the line is removed.

import type { DatabaseSync } from "node:sqlite";

export const LINE_DESCRIPTIONS = `
  CREATE TABLE line_descriptions (
    line    TEXT PRIMARY KEY,
    title   TEXT,
    about   TEXT,
    by      TEXT,
    at      TEXT NOT NULL,
    to_send INTEGER NOT NULL DEFAULT 0 CHECK (to_send IN (0, 1))
  ) STRICT;
  -- The hub's, as last pulled: JSON {title, about, by, at}; null when it has none.
  ALTER TABLE cloud_lines ADD COLUMN described TEXT;
`;

/**
 * The proposals of this computer's to share a line whose words the person was shown first (0058),
 * until each is decided; then the words are to be sent (`to_send`), or not.
 */
export const LINE_SHARES = `
  CREATE TABLE line_shares (
    proposal_id TEXT PRIMARY KEY,
    line        TEXT NOT NULL,
    at          INTEGER NOT NULL
  ) STRICT;
`;

/** Which registration's hub each was submitted to, by its place (HUBS in schema.ts): no other knows it. */
export const LINE_SHARES_HUB = `
  ALTER TABLE line_shares ADD COLUMN hub TEXT NOT NULL DEFAULT '';
`;

/** How long one not decided is remembered: as long as the hub keeps its notice (5.10). */
const SHARE_KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** Null for what is not set. `by`: the device it was changed on; null here, and when not told. */
export interface LineDescription {
  title: string | null;
  about: string | null;
  by: string | null;
  at: string | null;
}

export const LINE_NOT_DESCRIBED: LineDescription = { title: null, about: null, by: null, at: null };

export class LineDescriptions {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /**
   * What is kept of `line`. `toSend`: the person shared the line with these words before them, and
   * the hub does not have them yet.
   */
  get(line: string): (LineDescription & { toSend: boolean }) | null {
    const r = this.db
      .prepare("SELECT title, about, by, at, to_send FROM line_descriptions WHERE line = ?")
      .get(line) as (LineDescription & { to_send: number }) | undefined;
    if (r === undefined) return null;
    return { title: r.title, about: r.about, by: r.by, at: r.at, toSend: r.to_send === 1 };
  }

  /** By line, what now asks the hub and then writes there, the last in the queue. */
  private readonly turns = new Map<string, Promise<unknown>>();

  /**
   * Runs `fn` once every earlier one of `line` is done: what asks the hub what it has, and then
   * writes by the answer, does so alone, or of two that heard "none" the later would write over the
   * other's.
   */
  inTurn<T>(line: string, fn: () => Promise<T>): Promise<T> {
    const mine = (this.turns.get(line) ?? Promise.resolve()).then(fn, fn);
    const done = mine.then(
      () => {},
      () => {},
    );
    this.turns.set(line, done);
    void done.then(() => {
      if (this.turns.get(line) === done) this.turns.delete(line);
    });
    return mine;
  }

  /** `proposal`, submitted just now to `hub`, shares `line`, whose words the person has seen. */
  shared(proposal: string, line: string, hub = "", now = Date.now()): void {
    this.db.prepare("DELETE FROM line_shares WHERE at < ?").run(now - SHARE_KEPT_MS);
    this.db
      .prepare(
        "INSERT OR REPLACE INTO line_shares (proposal_id, line, at, hub) VALUES (?, ?, ?, ?)",
      )
      .run(proposal, line, now, hub);
  }

  /** Those submitted to `hub` and not known to be decided, the oldest first. */
  shares(hub = ""): { proposal: string; line: string }[] {
    return this.db
      .prepare(
        "SELECT proposal_id AS proposal, line FROM line_shares WHERE hub = ? ORDER BY at, rowid",
      )
      .all(hub) as unknown as { proposal: string; line: string }[];
  }

  /** `proposal` is decided: the words of `line` are to be sent; null: it was not confirmed. */
  decided(proposal: string, line: string | null): void {
    this.db.prepare("DELETE FROM line_shares WHERE proposal_id = ?").run(proposal);
    if (line === null) return;
    this.db
      .prepare(
        `UPDATE line_descriptions SET to_send = 1
         WHERE line = ? AND (title IS NOT NULL OR about IS NOT NULL)`,
      )
      .run(line);
  }

  /** The lines whose words are to be sent. */
  toSend(): string[] {
    const all = this.db
      .prepare("SELECT line FROM line_descriptions WHERE to_send = 1 ORDER BY line")
      .all() as unknown as { line: string }[];
    return all.map((r) => r.line);
  }

  notToSend(line: string): void {
    this.db
      .prepare("UPDATE line_descriptions SET to_send = 0 WHERE line = ? AND to_send = 1")
      .run(line);
  }

  /** Keeps `d` as the line's; with it, nothing is left to send. */
  set(line: string, d: LineDescription & { at: string }): void {
    this.db
      .prepare(
        `INSERT INTO line_descriptions (line, title, about, by, at, to_send) VALUES (?, ?, ?, ?, ?, 0)
         ON CONFLICT (line) DO UPDATE SET title = excluded.title, about = excluded.about,
           by = excluded.by, at = excluded.at, to_send = 0`,
      )
      .run(line, d.title, d.about, d.by, d.at);
  }
}
