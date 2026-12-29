// When the local process was last there (4.14 `away`; #897): one place, written over every minute,
// so that a time without entries in the run log can be told from one when nobody was there to write
// any. Kept in local_settings: no table of its own.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";

const KEY = "presence";

/** In ms. `since`: when this began to be kept; nothing is known of an absence before it. */
export interface Kept {
  since: number;
  last: number;
}

export class PresenceRow {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  read(): Kept | null {
    const r = this.db.prepare("SELECT value FROM local_settings WHERE key = ?").get(KEY) as
      | { value: string }
      | undefined;
    const v = r === undefined ? null : parseJson(r.value);
    if (v === null || !v.ok || typeof v.value !== "object" || v.value === null) return null;
    const { since, last } = v.value as Record<string, unknown>;
    return typeof since === "number" && typeof last === "number" ? { since, last } : null;
  }

  write(kept: Kept): void {
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(KEY, JSON.stringify(kept));
  }
}
