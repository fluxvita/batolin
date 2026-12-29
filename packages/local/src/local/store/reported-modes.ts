// The permission mode each live session last said it is in (4.14 `mode`; decision 0065), as its
// hook gives it with every prompt and at every turn's end. By instance, and kept, so that batolin
// starting again does not forget it.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import type { Identities } from "./identities.ts";

/** Kept in local_settings: no table of its own, so an earlier batolin still opens the store. */
const KEY = "reported_modes";

export class ReportedModes {
  private readonly db: DatabaseSync;
  private readonly identities: Identities;

  constructor(db: DatabaseSync, identities: Identities) {
    this.db = db;
    this.identities = identities;
  }

  of(seq: number): string | null {
    return this.read()[String(seq)] ?? null;
  }

  /** False when it is what was kept: nothing is written then. */
  set(seq: number, mode: string): boolean {
    const kept = this.read();
    if (kept[String(seq)] === mode) return false;
    const live = Object.entries(kept).filter(
      ([s]) => this.identities.instance(Number(s))?.ended === null,
    );
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(KEY, JSON.stringify({ ...Object.fromEntries(live), [String(seq)]: mode }));
    return true;
  }

  private read(): Record<string, string> {
    const r = this.db.prepare("SELECT value FROM local_settings WHERE key = ?").get(KEY) as
      | { value: string }
      | undefined;
    const v = r === undefined ? null : parseJson(r.value);
    return v?.ok === true && typeof v.value === "object" && v.value !== null
      ? (v.value as Record<string, string>)
      : {};
  }
}
