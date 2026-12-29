// The hours in which this computer, or one of its seats, takes no work (4.13 "接活时间", decision
// 0061): whether that is so now, until when, and whose messages wait then. The one judgement of it;
// delivery, the launcher, the queue's shares and what is shown all ask here.

import { type Parties, partyOf } from "@fluxvita/batolin-protocol/rules.ts";
import { type Hours, noHours } from "../protocol/config.ts";
import { type ClosedNow, closedAt, type Span } from "../protocol/hours.ts";
import { isSystem, type Sender } from "./store/messaging.ts";
import { zoneNow } from "./zone.ts";

/**
 * What a person set for now, over the computer's usual hours: until when, or until changed back.
 */
export interface HoursNow {
  state: "closed" | "open";
  until: number | null;
}

/** The computer's as a whole: what it is now, and why. */
export interface ComputerNow extends ClosedNow {
  why: "spans" | "now" | null;
}

/** The clock is looked at this often at least: a computer that slept, or whose zone changed. */
export const HOURS_LOOK_MS = 60_000;
/** Changes followed, at most, to find when it is otherwise: a week of the most there may be. */
const FOLLOWED = 500;

export interface HoursOptions {
  /** The configuration's, as it is in effect. */
  hours: () => Hours;
  /** Kept over a restart (4.13). */
  kept: { get(): HoursNow | null; set(now: HoursNow | null): void };
  /** Whose each name on `line` is, as this computer was told. */
  parties: (line: string) => Parties;
  /**
   * The person this computer is of on `line`, by their identifier; null: not known, or only here.
   */
  self?: (line: string) => string | null;
  now?: () => number;
  zone?: () => string;
}

/** What delivery and the rest ask. */
export interface HoursGate {
  /** Whether `seat` takes no work now, and when that changes. */
  of(line: string, seat: string): ClosedNow;
  /** Whether what `sender` sent to `seat` waits for the hours to be over (4.6 item 6). */
  holds(line: string, seat: string, sender: Sender): boolean;
  /**
   * Whether batolin starts no seat of its own accord now: only where the owner's own are held too.
   */
  startsNone(line: string, seat: string): boolean;
}

export const NO_HOURS: HoursGate = {
  of: () => ({ closed: false, until: null }),
  holds: () => false,
  startsNone: () => false,
};

export class LocalHours implements HoursGate {
  private readonly o: HoursOptions;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | null = null;
  private stopped = true;
  private last = "";
  private rev = 0;
  /** One answer a second for each seat: a queue asks for every message in it. */
  private seen: { at: number; by: string; of: Map<string, ClosedNow> } | null = null;

  constructor(options: HoursOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
  }

  // ---- what it is ----

  computer(): ComputerNow {
    const { closed } = this.o.hours();
    const set = this.set(this.now());
    const is = this.change([closed], true);
    return { ...is, why: set !== null ? "now" : is.closed ? "spans" : null };
  }

  of(line: string, seat: string): ClosedNow {
    const hours = this.o.hours();
    const own = hours.seats.find((s) => s.line === line && s.seat === seat)?.closed ?? [];
    const set = this.set(this.now());
    if (own.length === 0 && hours.closed.length === 0 && set === null) {
      return { closed: false, until: null };
    }
    const at = Math.floor(this.now() / 1000);
    const by = JSON.stringify([hours, set]);
    if (this.seen === null || this.seen.at !== at || this.seen.by !== by) {
      this.seen = { at, by, of: new Map() };
    }
    const key = own.length === 0 ? "" : `${line}:${seat}`;
    const known = this.seen.of.get(key);
    if (known !== undefined) return known;
    const is = this.change([hours.closed, ...(own.length === 0 ? [] : [own])], true);
    this.seen.of.set(key, is);
    return is;
  }

  holds(line: string, seat: string, sender: Sender): boolean {
    if (sender === "system" || !this.of(line, seat).closed) return false;
    if (isOthers(sender, seat, this.o.parties(line), this.o.self?.(line) ?? null)) return true;
    // What a person writes goes in: they are there (4.6 item 6).
    if (sender.startsWith("person:")) return false;
    const { own_seats } = this.o.hours();
    return sender.startsWith("source:") ? holdsSources(this.o.hours()) : own_seats;
  }

  startsNone(line: string, seat: string): boolean {
    return this.o.hours().own_seats && this.of(line, seat).closed;
  }

  // ---- for now ----

  /**
   * Closed or open for now, or as usual again. Without `until`: up to when the usual hours next
   * take work, as it was at that moment; where there are none, until it is changed back.
   */
  setNow(state: "closed" | "open" | "normal", until?: number): void {
    const { closed } = this.o.hours();
    // With no hours of its own a computer is open anyway: nothing to keep.
    if (state === "normal" || (state === "open" && until === undefined && closed.length === 0)) {
      this.o.kept.set(null);
    } else {
      this.o.kept.set({ state, until: until ?? this.nextOpening(closed) });
    }
    this.look();
  }

  /** When the usual spans next end; null: there are none, or they never do. */
  private nextOpening(spans: readonly Span[]): number | null {
    const at = this.now();
    const zone = this.zone();
    const is = closedAt(spans, at, zone);
    if (is.closed || is.until === null) return is.until;
    return closedAt(spans, is.until, zone).until;
  }

  private set(at: number): HoursNow | null {
    const set = this.o.kept.get();
    return set === null || (set.until !== null && set.until <= at) ? null : set;
  }

  /**
   * Whether any of `lists` is closed now, and when all of them together are otherwise. The first is
   * the computer's, which what is set for now goes over.
   */
  private change(lists: readonly (readonly Span[])[], withSet: boolean): ClosedNow {
    const zone = this.zone();
    const at = (when: number) => {
      const set = withSet ? this.set(when) : null;
      const each = lists.map((spans, i) =>
        i === 0 && set !== null
          ? { closed: set.state === "closed", until: set.until }
          : closedAt(spans, when, zone),
      );
      const next = each.flatMap((e) => (e.until === null ? [] : [e.until]));
      return {
        closed: each.some((e) => e.closed),
        next: next.length === 0 ? null : Math.min(...next),
      };
    };
    const first = at(this.now());
    let { next } = first;
    for (let n = 0; n < FOLLOWED && next !== null; n += 1) {
      const then = at(next);
      if (then.closed !== first.closed) return { closed: first.closed, until: next };
      next = then.next;
    }
    return { closed: first.closed, until: null };
  }

  private zone(): string {
    return (this.o.zone ?? zoneNow)();
  }

  // ---- when it changes ----

  /** Called when the computer or a seat starts or stops taking work. */
  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }

  start(): void {
    this.stopped = false;
    this.last = this.signature();
    this.later();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Looks at the clock now, and says so if anything is otherwise than it was. */
  look(): void {
    const is = this.signature();
    const changed = is !== this.last;
    this.last = is;
    this.later();
    if (!changed) return;
    this.rev += 1;
    for (const listener of this.listeners) listener();
  }

  /**
   * What local.status shows of it (4.14): `rev` is another once hours.get would answer otherwise but
   * for how many wait, and is so by what is set, and is now, as this is asked.
   */
  view(): ComputerNow & { rev: number } {
    this.look();
    return { ...this.computer(), rev: this.rev };
  }

  /** What is set, and what is closed by it now and until when: all that is shown or judged by. */
  private signature(): string {
    const hours = this.o.hours();
    const seats = hours.seats.map((s) => this.of(s.line, s.seat));
    return JSON.stringify([hours, this.computer(), seats]);
  }

  private later(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped) return;
    const changes = [this.computer(), ...this.o.hours().seats.map((s) => this.of(s.line, s.seat))];
    const left = changes.flatMap(({ until }) => (until === null ? [] : [until - this.now()]));
    // Never at once again: a moment's difference of two clocks is not to turn it into a loop.
    const ms = Math.max(50, Math.min(HOURS_LOOK_MS, ...left));
    this.timer = setTimeout(() => this.look(), ms);
    this.timer.unref();
  }
}

/** Whether the owner's own sources are held back too (4.6 item 6): apart from their seats. */
function holdsSources(hours: Hours): boolean {
  return hours.own_seats;
}

/** Whether `sender` is another user's than `seat` is (4.6 item 6, 4.10), or is of what one did. */
export function isOthers(
  sender: Sender,
  seat: string,
  parties: Parties,
  self: string | null,
): boolean {
  if (sender === "system") return false;
  if (isSystem(sender)) return true;
  const of = sender.slice(sender.indexOf(":") + 1);
  // One of this computer's own is the only person who can write to its seats (6.2).
  if (sender.startsWith("person:")) return self !== null && of !== self;
  return partyOf(of, parties) !== partyOf(seat, parties);
}

/** The hours when there is no configuration to go by. */
export const hoursOf = (config: { hours: Hours } | null | undefined): Hours =>
  config?.hours ?? noHours();
