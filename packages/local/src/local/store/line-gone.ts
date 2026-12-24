// What a session is to be told of a line removed under it (4.13 "清掉什么", step 2): kept by the
// session, not in its seat's queue, which goes with the line. One told keeps its row, so that a
// removal cut short and gone on with does not have it told again.

import type { DatabaseSync } from "node:sqlite";
import { readStart, startText } from "../process-start.ts";
import type { RecordedSession } from "./identities.ts";

/** How long one not told is kept (4.13), and one told. */
const KEPT_MS = 90 * 24 * 60 * 60 * 1000;

/** A session that a line was removed under: its seat there. */
export interface LineGoneNote {
  id: number;
  line: string;
  seat: string;
  /** The instance (seq) it was there. */
  instance: number;
}

export class LineGoneNotes {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** One for each instance: a second time, the first stands, told or not. */
  add(line: string, seat: string, instance: number, session: RecordedSession, now: number): void {
    this.db.prepare("DELETE FROM line_gone WHERE noted < ?").run(now - KEPT_MS);
    this.db
      .prepare(
        `INSERT INTO line_gone (instance, line, seat, host, session_id, host_pid, host_start, noted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (instance) DO NOTHING`,
      )
      .run(
        ...[instance, line, seat, session.host, session.sessionId, session.hostPid],
        ...[startText(session.hostStart), now],
      );
  }

  /** Those that may be the session's, by its id or its process's: `same` decides. */
  of(
    session: RecordedSession,
    same: (noted: RecordedSession) => boolean,
    now: number,
  ): (LineGoneNote & { told: boolean })[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM line_gone WHERE (session_id = ? OR host_pid = ?) AND noted >= ?
         ORDER BY noted DESC, instance DESC`,
      )
      .all(session.sessionId, session.hostPid, now - KEPT_MS) as Record<string, string | number>[];
    return rows
      .filter((r) =>
        same({
          host: (r["host"] ?? null) as string | null,
          sessionId: (r["session_id"] ?? null) as string | null,
          hostPid: (r["host_pid"] ?? null) as number | null,
          hostStart: readStart((r["host_start"] ?? null) as string | null),
        }),
      )
      .map((r) => ({
        id: r["instance"] as number,
        instance: r["instance"] as number,
        line: r["line"] as string,
        seat: r["seat"] as string,
        told: r["told"] === 1,
      }));
  }

  told(id: number): void {
    this.db.prepare("UPDATE line_gone SET told = 1 WHERE instance = ?").run(id);
  }

  drop(id: number): void {
    this.db.prepare("DELETE FROM line_gone WHERE instance = ?").run(id);
  }
}
