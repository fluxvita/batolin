// Cleanup (4.10 "队列里的消息有多久", 4.12 "保留"): what has waited too long is expired, finished
// messages past the history limits are removed, and dedup records and run log events past
// their retention go. Runs when the local process starts and then every hour.
//
// - Expiry: a delivery not finished once dedup_days (4.6; initial 14) have passed since its
//   message was accepted is removed, whatever its stage, with an `expired` run log entry whose
//   reason is that stage. A queued one (held ones included) also gets its seat an `expired`
//   notice; an unconfirmed or stopped-failed one, or one still awaiting an ack, does not. A sender
//   told before to wait for it (4.14) is told how it ended. A
//   system notice that expires gets no notice about itself.
// - History: a message is finished when every delivery of it is (confirmed, or handed to a host
//   that cannot confirm with a turn seen after it), or it has none. A finished message is
//   removed once it is not among the newest history_messages (initial 200) of its subject, or
//   older than history_days (initial 14); its deliveries go with it.

import type { DeliveryMode } from "@fluxvita/batolin-protocol/rules.ts";
import { CONFIG_DEFAULTS } from "../protocol/config.ts";
import { type Messages, waitingMode } from "./messages.ts";
import { isSystem, owesOutcome } from "./store/messaging.ts";
import type { Store } from "./store/store.ts";

/** One day in milliseconds (retention settings are in days). */
export const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * The run log entry for an expired delivery (4.14): type `expired`, which is not a
 * delivery failure, with the stage it was in as `reason`.
 */
export const EXPIRED_TYPE = "expired";
export type ExpiredStage = "queued" | "hold" | "handed" | "unconfirmed" | "failed";

/** How often cleanup runs after the first time. */
export const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** config.json's retention (4.15). */
export interface Retention {
  dedup_days: number;
  log_days: number;
  history_messages: number;
  history_days: number;
}

export interface CleanupOptions {
  store: Store;
  messages: Messages;
  retention?: () => Retention;
  /**
   * Deliveries in an inbox.take reply not yet written (Delivery.isReserved): they are being
   * handed over, so expiry leaves them alone.
   */
  reserved?: (messageId: string, seat: string) => boolean;
  /** Writes a line to the local process's log. */
  log?: (line: string) => void;
  /** What else goes when its time is over (the copy from before an upgrade, 4.13). */
  also?: () => void;
  now?: () => number;
}

export interface CleanupResult {
  expired: number;
  notices: number;
  messages: number;
  dedup: number;
  ids: number;
  events: number;
}

export class Cleanup {
  private readonly o: CleanupOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;

  constructor(options: CleanupOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
  }

  private retention(): Retention {
    return this.o.retention?.() ?? { ...CONFIG_DEFAULTS.retention };
  }

  /** Runs now, then every CLEANUP_INTERVAL_MS until stop(). */
  start(): void {
    const all = () => {
      this.quietly(() => void this.run());
      this.quietly(() => this.o.also?.());
    };
    all();
    this.timer = setInterval(all, CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private quietly(f: () => void): void {
    try {
      f();
    } catch (err) {
      // Cleanup failing leaves things as they were; the next run tries again. Said in the log,
      // so a failure every hour does not go unseen.
      this.o.log?.(`cleanup failed: ${(err as Error).stack ?? err}`);
    }
  }

  /** One pass: expiry, then history, then dedup records and run log events. */
  run(): CleanupResult {
    const r = this.retention();
    const store = this.o.store;
    // Dedup records and run log events follow Store.retention, which the local process points
    // at the same live setting.
    const { expired, notices } = this.expire(r);
    const messages = this.history(r);
    return { expired, notices, messages, ...store.prune() };
  }

  /** Removes deliveries not finished within dedup_days of their message's acceptance. */
  private expire(r: Retention): { expired: number; notices: number } {
    const store = this.o.store;
    const cutoff = new Date(this.now() - r.dedup_days * DAY_MS).toISOString();
    const reserved = this.o.reserved ?? (() => false);
    const rows = store.messaging
      .unfinishedBefore(cutoff)
      .filter((d) => !reserved(d.messageId, d.seat));
    if (rows.length === 0) return { expired: 0, notices: 0 };
    const ts = new Date(this.now()).toISOString();
    const noticed = new Map<string, Set<string>>();
    let countNotices = 0;
    store.transaction(() => {
      store.messaging.dropDeliveries(rows);
      const waited = new Set<string>();
      for (const d of rows) {
        const never = d.stage === "queued" || d.stage === "failed";
        const how = never ? ("expired" as const) : ("unknown" as const);
        const ended = this.o.messages.finish?.ended(d.line, [{ id: d.messageId, how }]);
        for (const id of ended?.ids ?? []) waited.add(id);
        for (const seat of ended?.told ?? []) {
          countNotices++;
          noticed.set(d.line, (noticed.get(d.line) ?? new Set<string>()).add(seat));
        }
        store.appendEvent({
          ts,
          type: EXPIRED_TYPE,
          line: d.line,
          seat: d.seat,
          subject: d.subject,
          message_id: d.messageId,
          reason: this.stageOf(d),
        });
        // A queued message that never went out: its seat hears of it (4.10). Not for a
        // system notice itself, which would only beget another.
        if (d.stage === "queued" && !isSystem(d.sender)) {
          this.o.messages.noticeInTransaction(d.line, {
            kind: "expired",
            seat: d.seat,
            id: d.messageId,
          });
          countNotices++;
          const seats = noticed.get(d.line) ?? new Set<string>();
          seats.add(d.seat);
          noticed.set(d.line, seats);
        }
        // Its sender was told to wait for it: how it ended (4.14).
        const sender =
          owesOutcome(d) && !waited.has(d.messageId)
            ? this.o.messages.senderHere(d.line, d.messageId, d.seat)
            : null;
        if (sender !== null) {
          this.o.messages.noticeInTransaction(d.line, {
            ...{ kind: "outcome", seat: sender, id: d.messageId, recipient: d.seat },
            how,
          });
          countNotices++;
          noticed.set(d.line, (noticed.get(d.line) ?? new Set<string>()).add(sender));
        }
      }
    });
    // Once per line, not once per notice: each call plans the launcher again.
    for (const [line, seats] of noticed) this.o.messages.onQueued(line, [...seats]);
    return { expired: rows.length, notices: countNotices };
  }

  /**
   * The stage an expiring delivery was in (the `reason` of its run log entry): a queued one is
   * `hold` when the mode computed now can only hold it (4.14).
   */
  private stageOf(d: {
    line: string;
    seat: string;
    stage: string;
    ceiling: DeliveryMode;
  }): ExpiredStage {
    if (d.stage !== "queued") return d.stage as ExpiredStage;
    const caps = this.o.store.identities.seat(d.line, d.seat)?.instance?.capabilities;
    const begun = this.o.store.begun.has(d.line, d.seat);
    return waitingMode(caps, d.ceiling, begun) === "hold" ? "hold" : "queued";
  }

  /** Removes finished messages past history_messages per subject or history_days. */
  private history(r: Retention): number {
    const store = this.o.store;
    const cutoff = new Date(this.now() - r.history_days * DAY_MS).toISOString();
    return store.transaction(() =>
      store.messaging.removeFinishedMessages(r.history_messages, cutoff),
    );
  }
}
