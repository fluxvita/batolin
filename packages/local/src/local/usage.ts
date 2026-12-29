// The usage limits, counted (4.10). A wake is counted against the seat's tier, each waking
// sender's tier to that seat (a person's its own, person_seat_hour), the line's, and the line's external tier when a source's message
// woke it. Every tier looks back over a sliding window (the last hour, the last 24 hours), so
// each refills on its own. The finest tier is checked first; once any tier a message would
// count against is used up, it goes as passive and wakes nothing, so it spends nothing of the
// coarser tiers. A spent wake comes back when it leaves the window. All of it is a guardrail.

import type { DeliveryMode, LimitName } from "@fluxvita/batolin-protocol/rules.ts";
import { DEFAULT_RULES, limitsFor, NO_PARTIES } from "@fluxvita/batolin-protocol/rules.ts";
import { nearStep } from "../near-limit.ts";
import type { RulesSource } from "./messages.ts";
import { isSystem } from "./store/messaging.ts";
import type { Store } from "./store/store.ts";
import type { WakeScope } from "./store/usage.ts";

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

/** What is left of one tier (the state object's `usage`, 4.14). */
export interface UsageLeft {
  limit: LimitName;
  left: number;
  /** The limit in effect. */
  max: number;
  /**
   * When the next spent wake comes back (the oldest one counted leaves the window); null when
   * nothing is spent, and always for the queue tiers.
   */
  resets_at: string | null;
}

/** What a message waits for because of the limits (queue.list, 4.14). */
export interface HeldBy {
  /** The finest tier used up. */
  limit: LimitName;
  /** The limit in effect. */
  max: number;
  /** From when none is used up any more, if nothing else wakes the seat; null: not by time. */
  resets_at: string | null;
}

/**
 * 4.6 item 5 and 4.10: the usage limits as delivery, publishing, the launcher and the state
 * objects see them.
 */
export interface UsageLimits {
  /**
   * The finest tier a wake of `seat` by `sender` would count against that is used up, or null:
   * now and turn go as passive then (4.6 item 5).
   */
  limitedBy(line: string, seat: string, sender: string): LimitName | null;
  /** The same, with until when: every tier that is used up has to have a wake back. */
  heldBy(line: string, seat: string, sender: string): HeldBy | null;
  /** A wake (4.10): any push, now or turn; an inbox.take at idle; with the waking senders. */
  wake(line: string, seat: string, senders: readonly string[]): void;
  /**
   * The seat was started in a way 4.10 counts as a wake (an `always` seat's start or restart):
   * its tier and the line's, no sender's.
   */
  chargeStart(line: string, seat: string): void;
  /** What is left for a seat: seat_hour, line_day, queue_messages, queue_bytes (4.14). */
  seatLeft(line: string, seat: string): UsageLeft[];
  /** What is left for a source: line_external_day, line_day (4.14). */
  sourceLeft(line: string): UsageLeft[];
  /** The line's day once 80 % of it is used, or all of it (4.10); null before. */
  nearDay(line: string): UsageLeft | null;
}

export const NO_USAGE_LIMITS: UsageLimits = {
  limitedBy: () => null,
  heldBy: () => null,
  wake: () => {},
  chargeStart: () => {},
  seatLeft: () => [],
  sourceLeft: () => [],
  nearDay: () => null,
};

/** Whether a mode wakes the seat, and so counts against the usage limits (4.10). */
export function wakes(mode: DeliveryMode): boolean {
  return mode === "now" || mode === "turn";
}

export interface CountedUsageOptions {
  store: Store;
  rules: RulesSource;
  now?: () => number;
}

/** One tier a wake counts against: its name, what it counts, over how long. */
interface Tier {
  name: LimitName;
  scope: WakeScope;
  windowMs: number;
}

export class CountedUsage implements UsageLimits {
  private readonly o: CountedUsageOptions;
  private readonly now: () => number;

  constructor(o: CountedUsageOptions) {
    this.o = o;
    // The store's clock, which the wakes are recorded on.
    this.now = o.now ?? o.store.usage.now;
  }

  limitedBy(line: string, seat: string, sender: string): LimitName | null {
    const limits = this.limits(line, seat);
    // The local process's own notices have no sender's tier; the seat's and the line's count
    // them like any other wake (4.10, 4.16: a push is a wake, and is not made past the limit).
    for (const t of this.tiers(line, seat, isSystem(sender) ? [] : [sender])) {
      if (this.used(t) >= limits[t.name]) return t.name;
    }
    return null;
  }

  heldBy(line: string, seat: string, sender: string): HeldBy | null {
    const limits = this.limits(line, seat);
    const used = this.tiers(line, seat, isSystem(sender) ? [] : [sender]).filter(
      (t) => this.used(t) >= limits[t.name],
    );
    const [first] = used;
    if (first === undefined) return null;
    // The oldest wake may not be the one: after a limit was lowered more have to go.
    const back = used.map((t) => {
      const max = limits[t.name];
      const ts = max < 1 ? null : this.o.store.usage.latest(t.scope, this.since(t.windowMs), max);
      return ts === null ? null : Date.parse(ts) + t.windowMs;
    });
    const never = back.includes(null);
    return {
      limit: first.name,
      max: limits[first.name],
      resets_at: never ? null : new Date(Math.max(...(back as number[]))).toISOString(),
    };
  }

  wake(line: string, seat: string, senders: readonly string[]): void {
    this.o.store.usage.record(line, seat, senders, senders.some(isSource));
  }

  chargeStart(line: string, seat: string): void {
    this.wake(line, seat, []);
  }

  seatLeft(line: string, seat: string): UsageLeft[] {
    const limits = this.limits(line, seat);
    const queue = this.o.store.messaging.queueUsage(line, seat, "system");
    return [
      this.left(SEAT_HOUR(line, seat), limits.seat_hour),
      this.left(LINE_DAY(line), limits.line_day),
      // The queue refills as it is read, not with time: no resets_at (4.14).
      {
        limit: "queue_messages",
        left: Math.max(0, limits.queue_messages - queue.messages),
        max: limits.queue_messages,
        resets_at: null,
      },
      {
        limit: "queue_bytes",
        left: Math.max(0, limits.queue_bytes - queue.bytes),
        max: limits.queue_bytes,
        resets_at: null,
      },
    ];
  }

  sourceLeft(line: string): UsageLeft[] {
    const limits = this.limits(line, null);
    return [
      this.left(LINE_EXTERNAL_DAY(line), limits.line_external_day),
      this.left(LINE_DAY(line), limits.line_day),
    ];
  }

  nearDay(line: string): UsageLeft | null {
    const day = this.left(LINE_DAY(line), this.limits(line, null).line_day);
    return nearStep(day) === null ? null : day;
  }

  /** The tiers a wake of `seat` by `senders` counts against, finest first. */
  private tiers(line: string, seat: string, senders: readonly string[]): Tier[] {
    return [
      ...senders.map(
        (sender): Tier => ({
          name: sender.startsWith("person:") ? "person_seat_hour" : "sender_seat_hour",
          scope: { kind: "sender", line, seat, sender },
          windowMs: HOUR_MS,
        }),
      ),
      SEAT_HOUR(line, seat),
      ...(senders.some(isSource) ? [LINE_EXTERNAL_DAY(line)] : []),
      LINE_DAY(line),
    ];
  }

  private used(t: Tier): number {
    return this.o.store.usage.count(t.scope, this.since(t.windowMs)).n;
  }

  private left(t: Tier, limit: number): UsageLeft {
    const { n, oldest } = this.o.store.usage.count(t.scope, this.since(t.windowMs));
    return {
      limit: t.name,
      left: Math.max(0, limit - n),
      max: limit,
      resets_at: oldest === null ? null : new Date(Date.parse(oldest) + t.windowMs).toISOString(),
    };
  }

  private since(windowMs: number): string {
    return new Date(this.now() - windowMs).toISOString();
  }

  /** The limits that apply to `seat` (the line's, tightened by its entries; 4.15). */
  private limits(line: string, seat: string | null): Record<LimitName, number> {
    const { rules, parties = NO_PARTIES } = this.o.rules.rules(line);
    return limitsFor(rules ?? DEFAULT_RULES, seat ?? "", parties);
  }
}

const SEAT_HOUR = (line: string, seat: string): Tier => ({
  name: "seat_hour",
  scope: { kind: "seat", line, seat },
  windowMs: HOUR_MS,
});
const LINE_DAY = (line: string): Tier => ({
  name: "line_day",
  scope: { kind: "line", line, external: false },
  windowMs: DAY_MS,
});
const LINE_EXTERNAL_DAY = (line: string): Tier => ({
  name: "line_external_day",
  scope: { kind: "line", line, external: true },
  windowMs: DAY_MS,
});

/** A source's message: external (4.6: every source's origin is). */
function isSource(sender: string): boolean {
  return sender.startsWith("source:");
}
