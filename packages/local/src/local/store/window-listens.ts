// The conversations that wait for their messages in the window they are open in (4.11, decision
// 0050): on from the first `batolin listen` in one until `--off` or `batolin leave`. With the
// window's process as it was then: after a restart of the local process, no hook has said yet which
// conversation it runs, and an idle window has no turn for one to say it in.

import type { DatabaseSync } from "node:sqlite";
import { type RecordedStart, readStart, startText } from "../process-start.ts";

/** How long one that is not used is kept. */
const KEPT_MS = 90 * 24 * 60 * 60 * 1000;

export interface WindowListen {
  pid: number;
  start: RecordedStart | null;
}

export class WindowListens {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  on(host: string, sessionId: string, window: WindowListen, now: number): void {
    this.db.prepare("DELETE FROM window_listens WHERE used < ?").run(now - KEPT_MS);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO window_listens (host, session_id, pid, start, used)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(host, sessionId, window.pid, startText(window.start), now);
  }

  off(host: string, sessionId: string): boolean {
    const r = this.db
      .prepare("DELETE FROM window_listens WHERE host = ? AND session_id = ?")
      .run(host, sessionId);
    return Number(r.changes) > 0;
  }

  of(host: string, sessionId: string): WindowListen | null {
    const r = this.db
      .prepare("SELECT pid, start FROM window_listens WHERE host = ? AND session_id = ?")
      .get(host, sessionId) as { pid: number; start: string | null } | undefined;
    return r === undefined ? null : { pid: r.pid, start: readStart(r.start) };
  }
}
