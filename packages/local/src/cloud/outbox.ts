// The messages accepted here for the relay (5.3 "本机待发出", 5.10 "中继队列" 上行): sent with
// msg.send in the order of their ts, kept until the relay answers for them.
//
// - Accepted (also as a duplicate of a source's dedup_key): out of the outbox; recipients in
//   the relay whose queues were full (`limited`) are told to the sender.
// - Refused for good (`accepted: false`): out of the outbox, told to the sender (its reason).
// - An error reply: tried again on this connection, backing off (RETRY_FIRST_MS, doubling, up
//   to RETRY_MAX_MS); the others go on meanwhile, so one the relay keeps refusing for now does
//   not hold up the rest.
// - No reply, or no connection: the round stops; the next connection's step 6 (the ready hook,
//   once sync.ready is sent) sends everything again from the first, whatever its back-off, the
//   back-off counted afresh on each connection.
// - Nothing is sent on a connection before its step 6 (ready): the backlog goes after the pulls,
//   the names, the queued subscription changes and sync.ready (5.10), never ahead of them.
// - Older than the line's retention (from the message's ts): dropped and told to the sender, as
//   the relay would have dropped it (5.3).
//
// Nothing runs while there is no connection: no timer is left waiting then.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { CloudLines, OutboxDropped, OutboxItem } from "../local/store/cloud-lines.ts";
import type { StoredMessage } from "../local/store/store.ts";
import type { ConnectionState } from "./connection.ts";
import { ConnectionLost } from "./connection.ts";
import type { HubOp } from "./line-names.ts";

/** An error reply is tried again after this at the soonest, doubling, up to the most. */
export const RETRY_FIRST_MS = 1_000;
export const RETRY_MAX_MS = 5 * 60_000;
/** A line's retention when its cache has none yet (5.3: 14 days at first). */
export const DEFAULT_RETENTION_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What became of a message the relay answered for, or that expired before it could. */
export type OutboxOutcome =
  | {
      kind: "limited";
      message: StoredMessage;
      seats: string[];
      /** Devices of the person it is to that were skipped (0042). */
      devices?: { device: string; limited_by: string }[];
    }
  | { kind: "rejected"; message: StoredMessage; reason: string }
  | { kind: "expired"; message: StoredMessage }
  /**
   * Taken out unsent: this device left the cloud (or the cache became another's: left_cloud), or
   * no longer takes part in its line (left_line), or the hub does not carry its quotes and files
   * (hub_unsupported, 0059).
   */
  | { kind: "left"; message: StoredMessage; why?: OutboxDropped | "hub_unsupported" };

export interface OutboxTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_TIMERS: OutboxTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export interface CloudOutboxOptions {
  lines: Pick<
    CloudLines,
    "outbox" | "outboxDone" | "outboxTaken" | "outboxLater" | "get" | "isJoined"
  >;
  /** The stored message (Store.getMessage). */
  message(id: string): StoredMessage | null;
  /** A request on the connection (CloudLink.request): rejects with offline when unanswered. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Whether the connection is up now. */
  connected(): boolean;
  /** Whether the hub of this connection takes envelope version 3 (0059). */
  takesParts(): boolean;
  log(line: string): void;
  now?: () => number;
  timers?: OutboxTimers;
}

export class CloudOutbox {
  private readonly o: CloudOutboxOptions;
  private readonly now: () => number;
  private readonly timers: OutboxTimers;
  private running: Promise<void> | null = null;
  private again = false;
  /** Asked again meanwhile by ready(): the next round sends everything. */
  private againAll = false;
  /** This connection's step 6 has run: sending is allowed. */
  private readied = false;
  /** The message out for the relay now, its answer awaited; null: none. */
  private inFlight: string | null = null;
  private timer: unknown = null;
  /** What became of a message: told to its sender (run log, a system notice). */
  onOutcome: (o: OutboxOutcome) => void = () => {};

  constructor(o: CloudOutboxOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? REAL_TIMERS;
  }

  /**
   * Sends what is due now, once this connection's step 6 has run; one round at a time (asked
   * meanwhile: once more after).
   */
  send(): Promise<void> {
    if (!this.readied) return Promise.resolve();
    return this.round(false);
  }

  /**
   * Step 6 (5.10, a ready hook): everything is sent again in the order of its ts, whatever its
   * back-off (a new connection; back-off counted afresh).
   */
  ready(): Promise<void> {
    this.readied = true;
    return this.round(true);
  }

  /** As a CloudHandler: no connection, no timer, and no sending until the next step 6. */
  state(state: ConnectionState): void {
    if (state === "connected") return;
    this.readied = false;
    this.clearTimer();
  }

  private round(all: boolean): Promise<void> {
    if (this.running !== null) {
      this.again = true;
      if (all) this.againAll = true;
      return this.running;
    }
    let started!: () => void;
    const gate = new Promise<void>((r) => {
      started = r;
    });
    const run = (async () => {
      await gate;
      try {
        let everything = all;
        do {
          this.again = false;
          this.againAll = false;
          await this.once(everything);
          everything = this.againAll;
        } while (this.again);
      } catch (err) {
        // The store (closed, full) or a request failing otherwise than offline: logged, the
        // next round tries again.
        this.o.log(`cloud: sending to the relay failed: ${String(err)}`);
      } finally {
        this.running = null;
      }
    })();
    this.running = run;
    started();
    return run;
  }

  private async once(all: boolean): Promise<void> {
    this.clearTimer();
    for (const listed of this.o.lines.outbox()) {
      // A new connection counts the back-off afresh.
      const item = all ? { ...listed, attempts: 0, nextAt: 0 } : listed;
      const message = this.o.message(item.messageId);
      if (message === null) {
        this.o.lines.outboxDone(item.messageId);
        continue;
      }
      if (this.expired(item)) {
        this.o.lines.outboxDone(item.messageId);
        this.o.log(`cloud: message ${item.messageId} expired before the relay took it`);
        this.tell({ kind: "expired", message });
        continue;
      }
      // Its line left while it was out for the relay (0035): it goes, its sender told.
      if (!this.o.lines.isJoined(item.line)) {
        this.o.lines.outboxDone(item.messageId);
        this.tell({ kind: "left", message, why: "left_line" });
        continue;
      }
      if (!all && item.nextAt > this.now()) continue;
      if (!this.o.connected()) return;
      // Looked at before each sending: written while offline, or for a hub that has since gone back
      // to an earlier batolin or moved. That one would take it, and drop its parts unsaid (0059).
      if (message.parts !== undefined && !this.o.takesParts()) {
        this.o.lines.outboxDone(item.messageId);
        this.o.log(`cloud: message ${item.messageId} not sent: the hub takes no quotes and files`);
        this.tell({ kind: "left", message, why: "hub_unsupported" });
        continue;
      }
      this.inFlight = item.messageId;
      let reply: Record<string, unknown> | "offline";
      try {
        reply = await this.ask(message);
      } finally {
        this.inFlight = null;
      }
      if (reply === "offline") {
        // Its line left while it was out (0035): with no answer, it goes now, its sender told.
        if (!this.o.lines.isJoined(item.line)) {
          this.o.lines.outboxDone(item.messageId);
          this.tell({ kind: "left", message, why: "left_line" });
        }
        return;
      }
      if (reply["ok"] !== true) {
        // For now: tried again later on this connection; the others go on.
        const attempts = item.attempts + 1;
        const delay = Math.min(RETRY_FIRST_MS * 2 ** (attempts - 1), RETRY_MAX_MS);
        this.o.lines.outboxLater(item.messageId, attempts, this.now() + delay);
        continue;
      }
      const result = (reply["result"] ?? {}) as Record<string, unknown>;
      if (result["accepted"] === false) this.o.lines.outboxDone(item.messageId);
      // Taken by the relay now: out, and what was delivered here of it kept from now on, as
      // long as the relay may send it back (one transaction).
      else this.o.lines.outboxTaken(item.messageId, this.now());
      if (result["accepted"] === false) {
        const reason = typeof result["reason"] === "string" ? result["reason"] : "unknown";
        this.o.log(`cloud: the relay refused message ${item.messageId}: ${reason}`);
        this.tell({ kind: "rejected", message, reason });
        continue;
      }
      const limited = Array.isArray(result["limited"])
        ? result["limited"].filter((s): s is string => typeof s === "string")
        : [];
      const devices = limitedDevices(result["limited_devices"]);
      if (limited.length > 0 || devices.length > 0) {
        this.tell({ kind: "limited", message, seats: limited, devices });
      }
    }
    this.schedule();
  }

  /** Older than its line's retention, from its ts (5.3). */
  private expired(item: OutboxItem): boolean {
    const days = this.o.lines.get(item.line)?.retentionDays ?? DEFAULT_RETENTION_DAYS;
    const ts = Date.parse(item.ts);
    return Number.isFinite(ts) && this.now() - ts > days * DAY_MS;
  }

  /** Whether `messageId` is out for the relay now, its answer awaited (CloudLines.sending). */
  sending(messageId: string): boolean {
    return this.inFlight === messageId;
  }

  private async ask(message: StoredMessage): Promise<Record<string, unknown> | "offline"> {
    try {
      return await this.o.request("msg.send", { envelope: envelopeOf(message) });
    } catch (err) {
      if (
        err instanceof ConnectionLost ||
        (err instanceof ProtocolError && err.code === "offline")
      ) {
        return "offline";
      }
      throw err;
    }
  }

  /** The earliest back-off still waiting, while connected (past step 6). */
  private schedule(): void {
    if (!this.o.connected() || !this.readied) return;
    const waiting = this.o.lines.outbox().map((i) => i.nextAt);
    if (waiting.length === 0) return;
    const at = Math.min(...waiting);
    this.timer = this.timers.setTimeout(
      () => {
        this.timer = null;
        void this.send();
      },
      Math.max(0, at - this.now()),
    );
  }

  private clearTimer(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  private tell(o: OutboxOutcome): void {
    try {
      this.onOutcome(o);
    } catch (err) {
      this.o.log(`cloud: telling what became of message ${o.message.id} failed: ${String(err)}`);
    }
  }
}

/** `limited_devices` of the relay's answer (5.10), whatever is not of its form left out. */
function limitedDevices(v: unknown): { device: string; limited_by: string }[] {
  return (Array.isArray(v) ? v : []).flatMap((d: { device?: unknown; limited_by?: unknown }) =>
    typeof d?.device === "string" && typeof d.limited_by === "string"
      ? [{ device: d.device, limited_by: d.limited_by }]
      : [],
  );
}

/** The envelope msg.send carries (5.10): the message as accepted here, but `redelivered`. */
export function envelopeOf(m: StoredMessage): Record<string, unknown> {
  const { redelivered: _, ...envelope } = m;
  return envelope;
}
