// Tells the person once when a seat that is open to others comes to run commands without asking
// (5.11, decision 0065): its session went into another mode, it is declared otherwise, or it is new
// and a prefix opened to somebody covers it. Nothing is stopped: a seat in use would fall silent.
// Opening one that does not ask is asked about on the spot, and not told here.

import type { AsksOf } from "./asks.ts";
import type { OpenedTo } from "./opened-to.ts";
import type { Store } from "./store/store.ts";

export const UNASKED_CHECK_MS = 60_000;
/** The same seat is told of at most once in this (initial value). */
export const UNASKED_TELL_MS = 24 * 60 * 60 * 1000;

/** What a seat was at the last look: `told`, when it was last told of (Unix ms). */
interface Was {
  never: boolean;
  told?: number;
}

export interface UnaskedOptions {
  store: Store;
  seats: () => { line: string; seat: string }[];
  asks: (line: string, seat: string) => AsksOf;
  openedTo: (line: string, seat: string) => OpenedTo[] | null;
  /** This device on its hub, whose person it is; null: on none, and nothing is open to anybody. */
  deviceId: () => string | null;
  log: (line: string) => void;
  now?: () => number;
}

export class Unasked {
  private readonly o: UnaskedOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: UnaskedOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  start(): void {
    this.timer = setInterval(() => this.checkQuietly(), UNASKED_CHECK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private checkQuietly(): void {
    try {
      this.check();
    } catch (err) {
      // As it was: looked at again at the next.
      this.o.log(`looking for open seats that do not ask failed: ${String(err)}`);
    }
  }

  check(): void {
    const device = this.o.deviceId();
    if (device === null) return;
    const { store } = this.o;
    const kept = store.unasked.read<Was>();
    const next: Record<string, Was> = {};
    const tell: { line: string; seat: string; users: { user: string; name: string }[] }[] = [];
    const at = this.now();
    for (const { line, seat } of this.o.seats()) {
      const k = `${line}:${seat}`;
      const was = Object.hasOwn(kept, k) ? kept[k] : undefined;
      const to = this.o.openedTo(line, seat);
      const { asks } = this.o.asks(line, seat);
      const is: Was = {
        ...was,
        // Not known is as it was: closed and opened again, it is no other than before.
        never: asks === null ? (was?.never ?? false) : asks === "never",
      };
      const came = was?.never !== true;
      const due = was?.told === undefined || at - was.told >= UNASKED_TELL_MS || was.told > at;
      if (to !== null && to.length > 0 && asks === "never" && came && due) {
        tell.push({ line, seat, users: to.map(({ user, name }) => ({ user, name })) });
        is.told = at;
      }
      next[k] = is;
    }
    if (JSON.stringify(next) === JSON.stringify(kept)) return;
    // Kept and told at once, or neither.
    store.transaction(() => {
      store.unasked.write(next);
      for (const t of tell)
        store.cloudNotices.keepOwn(device, {
          ...{ event: "seat_stopped_asking", at: Math.floor(at / 1000), unasked: t },
        });
    });
  }
}
