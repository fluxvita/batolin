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
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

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
  /**
   * The conversation's workspace: the first local `file:` path in `workspace_uris`, absolute, or
   * null. A batch of a claimed CLI conversation runs there (4.11); never reported outward.
   */
  workspace: string | null;
}

/**
 * A conversation id as Antigravity makes them: a UUID. Anything else in the index is skipped: an
 * id goes into the host's argv later (`agy --conversation=<id>`), and one that looked like an
 * option would be taken for one.
 */
export const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COLUMNS =
  "conversation_id, title, status, not_fully_idle, killed, app_data_dir, last_modified_time";

/** The first local `file:` URI of a `workspace_uris` value (a JSON array) as a path, or null. */
export function workspaceOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let uris: unknown;
  try {
    uris = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(uris)) return null;
  for (const uri of uris) {
    if (typeof uri !== "string" || !uri.startsWith("file://")) continue;
    try {
      const path = fileURLToPath(uri);
      if (isAbsolute(path)) return path;
    } catch {
      // Not a local file URL (another host's, malformed): the next one.
    }
  }
  return null;
}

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
    // workspace_uris only where the index has it: without it a conversation has no workspace
    // (passive only, 4.11), and the rest is listed as before.
    const columns = db.prepare("PRAGMA table_info(conversation_summaries)").all();
    const hasWorkspace = columns.some((c) => c["name"] === "workspace_uris");
    const rows = db
      .prepare(
        `SELECT ${COLUMNS}${hasWorkspace ? ", workspace_uris" : ""} FROM conversation_summaries`,
      )
      .all();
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
        workspace: workspaceOf(row["workspace_uris"]),
      });
    }
    return out;
  } finally {
    db.close();
  }
}
