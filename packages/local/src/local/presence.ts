// The local process notes every minute that it is there, and on its return, how long it was not: it
// did not run, or the computer slept (4.14 `away`; #897). Which of the two is not told.

import type { Store } from "./store/store.ts";

/** How often it notes that it is there (initial value). */
export const PRESENCE_MS = 60_000;
/** Not there for longer than this is an absence (initial value): less is a late timer. */
export const AWAY_MS = 2 * 60_000;

export class Presence {
  private readonly store: Store;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private timer: NodeJS.Timeout | null = null;
  private failing = false;

  constructor(store: Store, log: (line: string) => void, now: () => number = Date.now) {
    this.store = store;
    this.log = log;
    this.now = now;
  }

  start(): void {
    this.note();
    this.timer = setInterval(() => this.note(), PRESENCE_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.note();
  }

  /** There, now. Also asked before the statistics: after a sleep the timer may still be to come. */
  note(): void {
    try {
      this.store.transaction(() => {
        const at = this.now();
        const kept = this.store.presence.read();
        // A clock set back leaves no absence, and nothing known from a time still to come.
        const since = Math.min(kept?.since ?? at, at);
        this.store.presence.write({ since, last: at });
        if (kept !== null && at - kept.last > AWAY_MS)
          this.store.appendEvent({
            ts: new Date(at).toISOString(),
            type: "away",
            action: new Date(kept.last).toISOString(),
          });
      });
      this.failing = false;
    } catch (err) {
      // Said once, not every minute.
      if (!this.failing) this.log(`noting that batolin is there failed: ${String(err)}`);
      this.failing = true;
    }
  }
}
