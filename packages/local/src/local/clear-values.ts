// Clearing the store of the values of start.env that older versions kept in it (4.8,
// store/start-values.ts): once the local process answers, for everything waits while it is done. A
// store that takes longer is left until nothing batolin started is at work.

import type { NotCleared, StartValues } from "./store/start-values.ts";

/** From the start: what a person who starts batolin asks first is answered before. */
export const CLEAR_AFTER_MS = 5_000;
/** How soon it is looked at again whether something is at work. */
export const CLEAR_AGAIN_MS = 60_000;
/** A store up to this takes about a second (measured: 15 MB in 0.3 s, 150 MB in 2.5 s). */
export const CLEAR_AT_ONCE_BYTES = 50_000_000;

export interface ClearValuesOptions {
  values: Pick<StartValues, "toClear" | "bytes" | "clear" | "notCleared">;
  /** Whether a batch or a turn of what batolin started runs now. */
  busy: () => boolean;
  log: (line: string) => void;
  afterMs?: number;
  againMs?: number;
}

export class ClearValues {
  private readonly o: ClearValuesOptions;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: ClearValuesOptions) {
    this.o = o;
  }

  start(): void {
    if (this.o.values.toClear) this.wait(this.o.afterMs ?? CLEAR_AFTER_MS);
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Why they are there still, at the last try; null when they are not, or none was made yet. */
  notCleared(): NotCleared | null {
    return this.o.values.notCleared;
  }

  private wait(ms: number): void {
    this.timer = setTimeout(() => this.look(), ms);
    this.timer.unref();
  }

  private look(): void {
    const { values, log } = this.o;
    if (values.bytes > CLEAR_AT_ONCE_BYTES && this.o.busy()) {
      this.wait(this.o.againMs ?? CLEAR_AGAIN_MS);
      return;
    }
    const left = values.clear();
    // Tried again at the next start (4.8): a full disk is not looked at every minute.
    log(
      left === null
        ? "the values start.env had are cleared from the store"
        : `the values start.env had are still in the store: ${left.why === "space" ? `${left.mb} MB free are needed` : left.message}`,
    );
  }
}
