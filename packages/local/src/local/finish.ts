// "做完了告诉发件方" (4.14, decision 0046): a seat that sent a message with `notify` is told once how
// it ended, and once before that when the recipient is stuck. What is waited for is in the store, so
// a restart goes on with it. Which turn is judged as for seat.wait's `after`: from the delivery's
// turn_started_at on, once it is finished.

import type { Finish } from "./format.ts";
import type { Messages } from "./messages.ts";
import type { StateView } from "./states.ts";
import type { FinishWait } from "./store/messaging.ts";
import type { Store } from "./store/store.ts";

/** The most messages one seat waits for at a time (4.14, initial value; a guardrail). */
export const FINISH_WAITS_MAX = 20;
/** How long a result is waited for, from when the message was accepted (4.14, initial value). */
export const FINISH_WAIT_MS = 24 * 60 * 60 * 1000;
/** How long the recipient is blocked before its sender is told (4.14, initial value). */
export const STUCK_MS = 2 * 60 * 1000;

export interface FinishWaitsOptions {
  store: Store;
  messages: Messages;
  /** The seat's state now; null without a live instance. */
  view: (line: string, seat: string) => StateView | null;
  /** What a person is asked in the session of an instance (its seq) now (4.7); null: not known. */
  asked?: (instance: number) => "permission" | "question" | null;
  now?: () => number;
  stuckMs?: number;
  waitMs?: number;
  log?: (line: string) => void;
}

export class FinishWaits {
  private readonly o: FinishWaitsOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private queued = false;
  private stopped = false;

  constructor(options: FinishWaitsOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearTimeout(this.timer);
  }

  /** Whether `sender` waits for as many as it may. */
  full(line: string, sender: string): boolean {
    return this.o.store.messaging.finishWaitsOf(line, sender) >= FINISH_WAITS_MAX;
  }

  /** `messageId` is waited for, in the transaction that accepts it. */
  add(line: string, messageId: string, sender: string, recipient: string): void {
    const until = this.now() + (this.o.waitMs ?? FINISH_WAIT_MS);
    this.o.store.messaging.addFinishWait({ messageId, line, sender, recipient, until });
    this.soon();
  }

  /**
   * `from` answered `to`: what `to` waits for along the chain of reply_to is not told of any more,
   * the reply says it.
   */
  replied(line: string, from: string, to: string, replyTo: string | null): void {
    const { store } = this.o;
    const seen = new Set<string>();
    for (let id = replyTo; id !== null && !seen.has(id); ) {
      seen.add(id);
      const w = store.messaging.finishWait(id);
      if (w !== null && w.line === line && w.sender === to && w.recipient === from) this.drop(w);
      id = store.getMessage(id)?.reply_to ?? null;
    }
  }

  /**
   * How messages ended whose deliveries go now (dropped by the rules, expired, their seat
   * unregistered), in the caller's transaction: the ids that were waited for, which are not told of
   * otherwise, and the seats told, to be woken after the commit.
   */
  ended(
    line: string,
    items: readonly { id: string; how: Finish }[],
  ): { ids: Set<string>; told: string[] } {
    const found = items.flatMap(({ id, how }) => {
      const w = this.o.store.messaging.finishWait(id);
      return w === null ? [] : [{ w, how: w.started === null ? how : ("gone" as const) }];
    });
    return { ids: new Set(found.map(({ w }) => w.messageId)), told: this.tell(line, found) };
  }

  /** `seat` is unregistered, `rows` its deliveries that went with it: as ended(). */
  seatGone(
    line: string,
    seat: string,
    rows: readonly { messageId: string; never: boolean }[],
  ): { ids: Set<string>; told: string[] } {
    this.o.store.messaging.dropFinishWaitsOf(line, seat);
    const never = new Set(rows.filter((r) => r.never).map((r) => r.messageId));
    const items = this.o.store.messaging.finishWaits(line, seat).map(({ messageId: id }) => ({
      id,
      how: never.has(id) ? ("unregistered" as const) : ("unknown" as const),
    }));
    return this.ended(line, items);
  }

  /** The recipient's state changed: at once, or a short idle between two turns would be missed. */
  lookAt(line: string, seat: string): void {
    if (this.stopped) return;
    try {
      this.look(this.o.store.messaging.finishWaits(line, seat));
    } catch (err) {
      this.failed(err);
    }
  }

  /** Looks at all of them once what runs now is done. */
  soon(): void {
    if (this.queued || this.stopped) return;
    this.queued = true;
    setImmediate(() => {
      this.queued = false;
      if (!this.stopped) this.look(null);
    });
  }

  private look(some: FinishWait[] | null): void {
    if (this.stopped || some?.length === 0) return;
    const { store } = this.o;
    try {
      const results = new Map<string, { w: FinishWait; how: Finish }[]>();
      for (const w of some ?? store.messaging.finishWaits()) {
        const how = this.resultOf(w);
        if (how !== null) results.set(w.line, [...(results.get(w.line) ?? []), { w, how }]);
      }
      for (const [line, found] of results) {
        const told = store.transaction(() => this.tell(line, found));
        // Not within the state change that brought it here.
        setImmediate(() => {
          if (!this.stopped) this.o.messages.wake(line, told);
        });
      }
      this.next();
    } catch (err) {
      this.failed(err);
    }
  }

  /** The store failed (busy, full, closed): they are still waited for. */
  private failed(err: unknown): void {
    this.o.log?.(`looking at what senders wait for failed: ${String(err)}`);
  }

  /** What is to be told of it now, or null. */
  private resultOf(found: FinishWait): Finish | null {
    const { messaging, identities } = this.o.store;
    const instance = identities.seat(found.line, found.recipient)?.instance ?? null;
    let w = found;
    if (w.started === null) {
      const d = messaging.delivery(w.messageId, w.recipient);
      if (d === null || d.stage === "unconfirmed") return "unknown";
      // One more round is owed it: how that ends is the result.
      if (d.stage === "failed" && d.again !== 1) return "failed";
      if (d.turnStartedAt !== null && (!d.awaitsAck || d.stage === "confirmed")) {
        w = { ...w, started: d.turnStartedAt, instance: instance?.seq ?? null };
        messaging.setFinishStarted(w.messageId, d.turnStartedAt, w.instance);
      }
    }
    if (w.started !== null) {
      if (instance === null || instance.ended !== null || instance.seq !== w.instance) {
        return "gone";
      }
      const view = this.o.view(w.line, w.recipient);
      if (view?.state === "idle" && Date.parse(view.since) >= Date.parse(w.started)) return "done";
      const stuckAt = this.stuckAt(w, view);
      if (stuckAt !== null && stuckAt <= this.now()) {
        if (view?.hostError === true) return "stuck_error";
        const asked = this.o.asked?.(instance.seq) ?? null;
        return asked === null ? "stuck" : `stuck_${asked}`;
      }
    }
    return w.until <= this.now() ? "gave_up" : null;
  }

  /** When its sender is to be told that the recipient is stuck; null: not stuck, or told. */
  private stuckAt(w: FinishWait, view: StateView | null): number | null {
    if (w.started === null || w.stuckTold || view?.state !== "blocked") return null;
    const since = Math.max(Date.parse(view.since), Date.parse(w.started));
    return since + (this.o.stuckMs ?? STUCK_MS);
  }

  /** Tells each sender in one notice, in a transaction; the seats told. */
  private tell(line: string, found: readonly { w: FinishWait; how: Finish }[]): string[] {
    const { store, messages } = this.o;
    const bySender = new Map<string, { id: string; recipient: string; how: Finish }[]>();
    for (const { w, how } of found) {
      if (how.startsWith("stuck")) store.messaging.setFinishStuck(w.messageId);
      else this.drop(w);
      const item = { id: w.messageId, recipient: w.recipient, how };
      bySender.set(w.sender, [...(bySender.get(w.sender) ?? []), item]);
    }
    for (const [seat, items] of bySender) {
      messages.noticeInTransaction(line, { kind: "finish", seat, items });
    }
    return [...bySender.keys()];
  }

  private drop(w: FinishWait): void {
    const { messaging } = this.o.store;
    messaging.removeFinishWait(w.messageId);
    // It was told to wait for it (4.14 "停下时告诉发件方"): this was how it ended.
    if (messaging.delivery(w.messageId, w.recipient)?.told === 1) {
      messaging.setTold(w.messageId, w.recipient, 2);
    }
  }

  /** Looks again when the next time limit is up. */
  private next(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const times = this.o.store.messaging.finishWaits().flatMap((w) => {
      const stuck = this.stuckAt(w, this.o.view(w.line, w.recipient));
      return stuck === null ? [w.until] : [w.until, stuck];
    });
    if (times.length === 0 || this.stopped) return;
    this.timer = setTimeout(
      () => this.look(null),
      Math.max(Math.min(...times) - this.now(), 0) + 1,
    );
    this.timer.unref();
  }
}
