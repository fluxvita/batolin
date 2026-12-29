// Which sessions have begun a turn (4.6; #1154). What is pushed to one just opened may be taken by
// its host and never get into the conversation, so a message that only may wake it waits for its
// first turn. Not known is not begun: late rather than lost. By instance, and by what is kept, so
// that batolin starting again, or an upgrade, does not take a session long open for a new one.

import type { DatabaseSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import type { Identities } from "./identities.ts";

/** Kept in local_settings: no table of its own, so an earlier batolin still opens the store. */
const KEY = "begun";
/** A host may be busy with itself as it opens: a turn seen from outside counts after this. */
export const OPENING_MS = 15_000;
/**
 * How long after a session came to its seat nothing is pushed to it, unless it has begun a turn
 * (4.6, initial value): fewer messages are lost so, and it is not said that none are. Those that were
 * reported lost were pushed within 0.1 s; another version, with a short conversation, lost none.
 */
export const OPENING_WAIT_MS = 5_000;

/** What a queued message waits for (4.14 `waits_for`): some seconds, or somebody writing there. */
export type WaitsFor = "opening" | "first_words";

export class Begun {
  private readonly db: DatabaseSync;
  private readonly identities: Identities;
  /** OPENING_WAIT_MS; tests that are not about it say 0. */
  openingWaitMs = OPENING_WAIT_MS;

  constructor(db: DatabaseSync, identities: Identities) {
    this.db = db;
    this.identities = identities;
  }

  /**
   * How long still nothing is pushed to the seat's session; 0: it may be now. Counted from when it
   * came to the seat: when its process began is not known of one taken by its name, and is earlier.
   */
  opening(line: string, seat: string, now: number = Date.now()): number {
    if (this.has(line, seat)) return 0;
    const i = this.identities.seat(line, seat)?.instance ?? null;
    const age = i === null ? 0 : now - Date.parse(i.created);
    // A clock set back since: from now on, and no longer than that.
    return age < 0 ? this.openingWaitMs : Math.max(0, this.openingWaitMs - age);
  }

  /**
   * The seat's session has begun a turn. True where no session is running, and of a host that starts
   * a process for each batch. By its hook, which tells what it can take with each prompt and never
   * sooner; by what was noted; or, for one without a hook, by the run log.
   */
  has(line: string, seat: string): boolean {
    const i = this.identities.seat(line, seat)?.instance ?? null;
    if (i === null || i.ended !== null || i.host === null) return true;
    if (this.identities.perBatch(i.host)) return true;
    const { take } = i.capabilities;
    if ((take.length === 1 && take[0] === "passive") || this.noted().includes(i.seq)) return true;
    const from = new Date(Date.parse(i.created) + OPENING_MS).toISOString();
    return (
      this.db
        .prepare(
          `SELECT 1 FROM events WHERE seat = ? AND line = ? AND ts >= ?
             AND type = 'state' AND reason = 'working' LIMIT 1`,
        )
        .get(seat, line, from) !== undefined
    );
  }

  /** The instance is of a session in the middle of a turn, or that had begun one as another. */
  note(seq: number): void {
    const live = this.noted().filter((s) => this.identities.instance(s)?.ended === null);
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(KEY, JSON.stringify([...new Set([...live, seq])]));
  }

  private noted(): number[] {
    const r = this.db.prepare("SELECT value FROM local_settings WHERE key = ?").get(KEY) as
      | { value: string }
      | undefined;
    const v = r === undefined ? null : parseJson(r.value);
    return v?.ok === true && Array.isArray(v.value) ? (v.value as number[]) : [];
  }
}
