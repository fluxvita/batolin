// The run log's `line` events (4.14, decision 0022): a line appeared on this device, was removed,
// or became the current line. Whether a line exists is line.list's: it has a declared seat, a
// registered seat or source, or a directory under lines/ (4.15). The set is looked at again
// where it may have changed (a seat or source, the local configuration, a rules file) and every
// few seconds (a directory made or removed by hand is told of by nothing), and compared with the
// last; at startup the lines there are taken as they are, with no event.

import type { RunEvent } from "./store/store.ts";

/** How often the set is looked at when nothing else told of a change (ms). */
export const LINE_CHECK_MS = 5000;

export interface LineEventsOptions {
  /** The lines that exist now (line.list's). */
  lines: () => readonly string[];
  /** Writes a run log event. */
  append: (event: RunEvent) => void;
  /** A line is there: at the start, each that is; then each that appears. */
  there?: (line: string) => void;
  /** A line is there no more. */
  gone?: (line: string) => void;
  now?: () => number;
  /** Timers (tests); none to check only when told. */
  timers?: {
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (h: unknown) => void;
  } | null;
}

export class LineEvents {
  private readonly o: LineEventsOptions;
  private known: Set<string>;
  private readonly timer: unknown;

  constructor(options: LineEventsOptions) {
    this.o = options;
    this.known = new Set(options.lines());
    for (const line of this.known) options.there?.(line);
    const timers =
      options.timers === undefined
        ? {
            setInterval: (fn: () => void, ms: number) => {
              const t = setInterval(fn, ms);
              t.unref();
              return t;
            },
            clearInterval: (h: unknown) => clearInterval(h as NodeJS.Timeout),
          }
        : options.timers;
    this.timer = timers === null ? null : timers.setInterval(() => this.check(), LINE_CHECK_MS);
    this.stopTimer = () => {
      if (timers !== null && this.timer !== null) timers.clearInterval(this.timer);
    };
  }

  private readonly stopTimer: () => void;

  /** Looks at the set again: an `appeared` event per new line, a `removed` per line gone. */
  check(): void {
    let now: Set<string>;
    try {
      now = new Set(this.o.lines());
    } catch {
      // The store closing, or a directory not readable this once: the next check sees it.
      return;
    }
    const ts = this.ts();
    for (const line of [...now].sort()) {
      if (this.known.has(line)) continue;
      this.o.append({ ts, type: "line", line, action: "appeared" });
      this.o.there?.(line);
    }
    for (const line of [...this.known].sort()) {
      if (now.has(line)) continue;
      this.o.append({ ts, type: "line", line, action: "removed" });
      this.o.gone?.(line);
    }
    this.known = now;
  }

  /** `line` was removed, and its event written with it (Store.finishRemoval): not told again. */
  gone(line: string): void {
    this.known.delete(line);
  }

  /** The current line became `line` (4.13 line.use). */
  current(line: string): void {
    this.o.append({ ts: this.ts(), type: "line", line, action: "current" });
  }

  stop(): void {
    this.stopTimer();
  }

  private ts(): string {
    return new Date((this.o.now ?? Date.now)()).toISOString();
  }
}
