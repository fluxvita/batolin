// Reading Antigravity's list of conversations (research/antigravity-probes §3).
//
// Antigravity keeps an index of its conversations in `conversation_summaries.db`, a SQLite
// database in WAL mode under each data directory (`~/.gemini/antigravity-cli` for the CLI, which
// also indexes the desktop app's conversations, `~/.gemini/antigravity` for the app). The table
// also holds a preview of each conversation's content; only the columns the adapter uses are
// selected, so no conversation content is read.
//
// The database is opened read-only but not as immutable: an immutable open ignores the WAL and
// would miss whatever the host wrote since its last checkpoint. Opening a WAL database read-only
// creates its `-shm` and `-wal` files when they are missing, as the host's own opens do; the
// adapter writes nothing else there.

import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/** One row of the host's conversation index, as the adapter uses it. */
export interface Conversation {
  /** The conversation id (a UUID): the session id of 4.2. */
  id: string;
  /** The title a person gave the conversation, or the host's own; "" when none. */
  title: string;
  /** The host's run status, as written (`CASCADE_RUN_STATUS_IDLE`, …); "" when none. */
  status: string;
  /** Set while the conversation still has work after its turn (background steps). */
  notFullyIdle: boolean;
  killed: boolean;
  /** Which program the conversation belongs to: `antigravity` (app) or `antigravity-cli`. */
  appDataDir: string;
  /** When the host last changed the conversation, as written. */
  lastModified: string;
}

/**
 * A conversation id as Antigravity makes them: a UUID. Anything else in the index is skipped: an
 * id goes into the host's argv later (`agy --conversation=<id>`), and one that looked like an
 * option would be taken for one.
 */
export const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLUMNS =
  "conversation_id, title, status, not_fully_idle, killed, app_data_dir, last_modified_time";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function flag(value: unknown): boolean {
  return value === 1 || value === 1n || value === true || value === "1" || value === "true";
}

/**
 * The conversations in the index at `path`, or null when there is no index yet (the host has not
 * been used with that data directory). Rows whose id is not a UUID are skipped. Throws when the
 * file is there but cannot be read as the index (another schema, a broken file).
 */
export function readConversations(path: string): Conversation[] | null {
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT ${COLUMNS} FROM conversation_summaries`).all();
    const out: Conversation[] = [];
    for (const row of rows) {
      const id = text(row["conversation_id"]);
      if (!CONVERSATION_ID.test(id)) continue;
      out.push({
        id,
        title: text(row["title"]),
        status: text(row["status"]),
        notFullyIdle: flag(row["not_fully_idle"]),
        killed: flag(row["killed"]),
        appDataDir: text(row["app_data_dir"]),
        lastModified: text(row["last_modified_time"]),
      });
    }
    return out;
  } finally {
    db.close();
  }
}
