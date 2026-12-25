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
