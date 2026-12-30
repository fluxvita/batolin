// One value of the local process's own, by its key in local_settings: no table for it, so an earlier
// batolin still opens the store.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";

export class Setting {
  private readonly db: DatabaseSync;
  private readonly key: string;

  constructor(db: DatabaseSync, key: string) {
    this.db = db;
    this.key = key;
  }

  /** An object by its keys; empty when there is none, or it cannot be read. */
  read<T>(): Record<string, T> {
    const r = this.db.prepare("SELECT value FROM local_settings WHERE key = ?").get(this.key) as
      | { value: string }
      | undefined;
    const v = r === undefined ? null : parseJson(r.value);
    return v?.ok === true && typeof v.value === "object" && v.value !== null
      ? (v.value as Record<string, T>)
      : {};
  }

  write(value: object): void {
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(this.key, JSON.stringify(value));
  }
}
