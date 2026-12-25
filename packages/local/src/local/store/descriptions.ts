// A seat's name and description (4.14 `title`, `about`, decision 0057): the seat's, by its line and
// name, whatever session has it; gone when the name is unregistered, or its line removed.

import type { DatabaseSync } from "node:sqlite";
import { type Description, NOT_DESCRIBED } from "../../protocol/description.ts";

export const SEAT_DESCRIPTIONS = `
  CREATE TABLE seat_descriptions (
    line TEXT NOT NULL,
    seat TEXT NOT NULL,
    title TEXT,
    title_by TEXT CHECK (title_by IN ('person', 'session')),
    about TEXT,
    about_by TEXT CHECK (about_by IN ('person', 'session')),
    PRIMARY KEY (line, seat)
  ) STRICT;
`;

export class Descriptions {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(line: string, seat: string): Description {
    const row = this.db
      .prepare(
        "SELECT title, title_by, about, about_by FROM seat_descriptions WHERE line = ? AND seat = ?",
      )
      .get(line, seat) as Description | undefined;
    return row === undefined ? NOT_DESCRIBED : { ...row };
  }

  set(line: string, seat: string, d: Description): void {
    this.db
      .prepare(
        `INSERT INTO seat_descriptions (line, seat, title, title_by, about, about_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (line, seat) DO UPDATE SET title = excluded.title,
           title_by = excluded.title_by, about = excluded.about, about_by = excluded.about_by`,
      )
      .run(line, seat, d.title, d.title_by, d.about, d.about_by);
  }

  remove(line: string, seat: string): void {
    this.db.prepare("DELETE FROM seat_descriptions WHERE line = ? AND seat = ?").run(line, seat);
  }
}
