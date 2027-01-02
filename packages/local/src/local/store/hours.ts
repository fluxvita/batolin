// The hours without work (4.13 "接活时间", decision 0061) as they are kept: what is set for good, and
// for now. In local_settings, not in config.json: an earlier batolin refuses a configuration with a
// key it does not know, and would not work at all once put back; a setting it passes over.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import { type Hours, readHours } from "../../protocol/hours-set.ts";
import type { HoursNow } from "../hours.ts";

const USUAL = "hours";
const NOW = "hours_now";

export class KeptHours {
  private readonly db: DatabaseSync;
  /** What was read last, by its text: asked for with every message. */
  private last: { text: string | null; is: { hours: Hours; ignored: string[] } } | null = null;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** What is in effect; `ignored`: what is written besides and is not, as it is not understood. */
  usual(): { hours: Hours; ignored: string[] } {
    const text = this.read(USUAL);
    if (this.last === null || this.last.text !== text) {
      this.last = { text, is: readHours(text === null ? {} : parsed(text)) };
    }
    return this.last.is;
  }

  /** The object written, for a change of a part of it: what is not understood stays there. */
  written(): Record<string, unknown> & { seats: Record<string, unknown>[] } {
    const text = this.read(USUAL);
    const v = text === null ? {} : parsed(text);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return { seats: [] };
    const { seats, ...rest } = v as Record<string, unknown>;
    const all = Array.isArray(seats)
      ? seats.filter((s) => typeof s === "object" && s !== null)
      : [];
    return { ...rest, seats: all };
  }

  /** Nothing is kept of what is as with none. That sources go through is: seats may not. */
  write(all: Record<string, unknown>): void {
    const some = Object.entries(all).filter(
      ([k, v]) =>
        v !== null && (v !== false || k === "sources") && !(Array.isArray(v) && v.length === 0),
    );
    this.put(USUAL, some.length === 0 ? null : JSON.stringify(Object.fromEntries(some)));
  }

  /** The seat, or with none named every seat of the line, is gone: so are its own hours. */
  forget(line: string, seat?: string): void {
    const all = this.written();
    const gone = (s: Record<string, unknown>) =>
      s["line"] === line && (seat === undefined || s["seat"] === seat);
    if (all.seats.some(gone)) this.write({ ...all, seats: all.seats.filter((s) => !gone(s)) });
  }

  /** What was set for now over the usual hours; null: nothing. */
  now(): HoursNow | null {
    const text = this.read(NOW);
    const { state, until } = (text === null ? {} : (parsed(text) ?? {})) as Partial<HoursNow>;
    if (state !== "closed" && state !== "open") return null;
    return { state, until: typeof until === "number" ? until : null };
  }

  setNow(now: HoursNow | null): void {
    this.put(NOW, now === null ? null : JSON.stringify(now));
  }

  private read(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM local_settings WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return r?.value ?? null;
  }

  private put(key: string, value: string | null): void {
    if (value === null) {
      this.db.prepare("DELETE FROM local_settings WHERE key = ?").run(key);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }
}

/** The value, or its text where it is no JSON: which readHours says is not in effect. */
function parsed(text: string): unknown {
  const v = parseJson(text);
  return v.ok ? v.value : text;
}
