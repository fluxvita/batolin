// The store's messaging tables (4.4, 4.6, 4.10, 4.14): subscriptions, the seats' own caps,
// deliveries (one row per message and recipient seat, with its stage), and the union of the
// adapters' host tags. The message itself and its dedup records are Store's (store.ts); a
// message and its deliveries are written in one transaction there.

import type { DatabaseSync } from "node:sqlite";
import type { DeliveryMode } from "@fluxvita/batolin-protocol/rules.ts";

/** A subscription as stored (4.4): static ones come from the rules file (4.15). */
export interface StoredSubscription {
  seat: string;
  subject: string;
  fallback: boolean;
  static: boolean;
}

/**
 * Where a delivery stands (4.14 "收件的各步"), as stored. `hold` is not one: it is what the mode
 * computed now (4.6 items 1–5) gives, so queue.list derives it from a queued delivery each time.
 */
export type Stage = "queued" | "handed" | "confirmed" | "failed" | "unconfirmed";

/**
 * The stages that count towards a seat's queue limit (4.10): only messages that will
 * still be sent. That is `queued`, which includes what is held now (hold is derived, not
 * stored) and what failed and went back to the queue to be retried. Unconfirmed messages and
 * messages stopped at `failed` do not count; the age-based cleanup removes them (cleanup.ts).
 */
export const COUNTED: readonly Stage[] = ["queued"];

/** Who a delivery counts against in the queue share: a seat, a source, or nobody (system). */
export type Sender =
  | `seat:${string}`
  | `source:${string}`
  | `person:${string}`
  | "system"
  /** A notice that the state of the seat named, another user's, changed (0061): waits as theirs. */
  | `system:${string}`;

/** Whether it is one of batolin's own notices, whoever brought it about. */
export function isSystem(sender: string): boolean {
  return sender === "system" || sender.startsWith("system:");
}

/** A delivery to write when a message is accepted. */
export interface NewDelivery {
  seat: string;
  sender: Sender;
  bytes: number;
  /** 4.6 items 1–3, fixed at accept. */
  ceiling: DeliveryMode;
  /** It does not wait to go along with others (4.6 `urgent`, taken so here). */
  urgent?: boolean;
}

export interface Delivery extends NewDelivery {
  messageId: string;
  line: string;
  stage: Stage;
  attempts: number;
  /** When it was first queued here (4.6 "攒一下再送"); a failed attempt does not change it. */
  queuedAt: string;
  /** The mode it was handed over with; null until handed. */
  modeUsed: DeliveryMode | null;
  /** Handed to a host that confirms: an inbox.ack decides it. */
  awaitsAck: boolean;
  /** A turn started after it was handed (a host that cannot confirm: finished). */
  turnSeen: boolean;
  /** When it was handed over, or null. */
  handedAt: string | null;
  /**
   * When a turn first started after it was handed over (4.14 "结束"'s rule, for a host that
   * can confirm too), or null.
   */
  turnStartedAt: string | null;
  /** Its one more round after it stopped at `failed` (4.14): 1 owed, 2 given; 0 neither. */
  again: number;
  /** Its sender was told that it stopped at `failed` (1), and how it ended (2). */
  told: number;
}

/** A message whose sender is to be told when its recipient has finished (4.14 `notify`). */
export interface FinishWait {
  messageId: string;
  line: string;
  sender: string;
  recipient: string;
  /** Until when it is waited for (Unix ms). */
  until: number;
  /** When the turn it went into started, or null. */
  started: string | null;
  /** The seq of the instance it started in; null until then. */
  instance: number | null;
  /** Its sender was told that the recipient is stuck. */
  stuckTold: boolean;
}

/**
 * Whether the sender was told not to send it again yet (it stopped, and is tried once more) and has
 * not heard how it ended: it is told, whatever way it ends (4.14).
 */
export function owesOutcome(d: Pick<Delivery, "told" | "again">): boolean {
  return d.told === 1 && d.again !== 0;
}

/** Whether it stopped at `failed`, and its sender was told that it will not be delivered (4.14). */
export function knownUndelivered(d: Pick<Delivery, "stage" | "told" | "again">): boolean {
  return d.stage === "failed" && d.told > 0 && d.again !== 1;
}

/** A message of a person, and when the turn it went into began. */
export interface PersonTurn {
  messageId: string;
  line: string;
  seat: string;
  started: string;
}

/** One delivery handed over: which, and with what mode. */
export interface Handed {
  messageId: string;
  seat: string;
  mode: DeliveryMode;
}

/** A seat's queue as the share rule sees it (4.10): all of it, and the part one sender holds. */
export interface QueueUsage {
  messages: number;
  bytes: number;
  senderMessages: number;
  senderBytes: number;
}

/**
 * A delivery (aliased `d`) not finished (4.10, 4.12): anything but confirmed, and handed with no
 * ack awaited and a turn seen after it (a take's are at once). Unconfirmed and held ones finish
 * when the recipient reads them (msg.get confirms them).
 */
const UNFINISHED_SQL =
  "NOT (d.stage = 'confirmed' OR (d.stage = 'handed' AND d.awaits_ack = 0 AND d.turn_seen = 1))";

const COUNTED_SQL = COUNTED.map((s) => `'${s}'`).join(", ");

export class Messaging {
  /** Deliveries were marked unconfirmed (4.14); maybe inside a transaction not committed yet. */
  onUnconfirmed: () => void = () => {};
  /** Told of each message removed as finished, in the transaction (removeFinishedMessages). */
  onRemoved: (messageId: string) => void = () => {};
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  private ts(): string {
    return new Date(this.now()).toISOString();
  }

  // ---- subscriptions ----

  subscriptions(line: string): StoredSubscription[] {
    const rows = this.db
      .prepare(
        "SELECT seat, pattern, fallback, static FROM subscriptions WHERE line = ? ORDER BY seat, pattern",
      )
      .all(line) as { seat: string; pattern: string; fallback: number; static: number }[];
    return rows.map((r) => ({
      seat: r.seat,
      subject: r.pattern,
      fallback: r.fallback === 1,
      static: r.static === 1,
    }));
  }

  subscription(line: string, seat: string, pattern: string): StoredSubscription | null {
    const r = this.db
      .prepare(
        "SELECT fallback, static FROM subscriptions WHERE line = ? AND seat = ? AND pattern = ?",
      )
      .get(line, seat, pattern) as { fallback: number; static: number } | undefined;
    return r === undefined
      ? null
      : { seat, subject: pattern, fallback: r.fallback === 1, static: r.static === 1 };
  }

  /** Adds a subscription, or changes the fallback of an existing one (by seat and pattern). */
  putSubscription(line: string, seat: string, pattern: string, fallback: boolean): void {
    this.db
      .prepare(
        `INSERT INTO subscriptions (line, seat, pattern, fallback, static, created) VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT (line, seat, pattern) DO UPDATE SET fallback = excluded.fallback`,
      )
      .run(line, seat, pattern, fallback ? 1 : 0, this.ts());
  }

  /** Removes a subscription; whether there was one. */
  removeSubscription(line: string, seat: string, pattern: string): boolean {
    return (
      Number(
        this.db
          .prepare("DELETE FROM subscriptions WHERE line = ? AND seat = ? AND pattern = ?")
          .run(line, seat, pattern).changes,
      ) > 0
    );
  }

  /** Removes the line's dynamic subscriptions (it is on the cloud now, 5.0). */
  clearDynamic(line: string): void {
    this.db.prepare("DELETE FROM subscriptions WHERE line = ? AND static = 0").run(line);
  }

  /**
   * Makes the line's static subscriptions exactly `statics` (4.15 `subscriptions`): new ones
   * added (a dynamic one with the same seat and pattern becomes static), changed ones updated,
   * ones no longer in the file deleted. Inside the caller's transaction (a rules sync).
   */
  replaceStatic(
    line: string,
    statics: readonly { seat: string; subject: string; fallback: boolean }[],
  ): void {
    const ts = this.ts();
    this.db.prepare("DELETE FROM subscriptions WHERE line = ? AND static = 1").run(line);
    const put = this.db.prepare(
      `INSERT INTO subscriptions (line, seat, pattern, fallback, static, created) VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT (line, seat, pattern) DO UPDATE SET fallback = excluded.fallback, static = 1`,
    );
    for (const s of statics) put.run(line, s.seat, s.subject, s.fallback ? 1 : 0, ts);
  }

  // ---- caps (cap.set, 4.6 item 2) ----

  caps(line: string, seat: string): { pattern: string; mode: DeliveryMode }[] {
    return this.db
      .prepare("SELECT pattern, mode FROM caps WHERE line = ? AND seat = ? ORDER BY pattern")
      .all(line, seat)
      .map((r) => ({ pattern: r["pattern"] as string, mode: r["mode"] as DeliveryMode }));
  }

  /** Sets the seat's cap for a pattern; null removes it. */
  setCap(line: string, seat: string, pattern: string, mode: DeliveryMode | null): void {
    if (mode === null) {
      this.db
        .prepare("DELETE FROM caps WHERE line = ? AND seat = ? AND pattern = ?")
        .run(line, seat, pattern);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO caps (line, seat, pattern, mode) VALUES (?, ?, ?, ?)
         ON CONFLICT (line, seat, pattern) DO UPDATE SET mode = excluded.mode`,
      )
      .run(line, seat, pattern, mode);
  }

  // ---- deliveries ----

  /**
   * The seat's queue as the limit counts it (4.10, COUNTED), and the part `sender` holds.
   * System notices count towards neither (they are not limited and take no share).
   */
  queueUsage(line: string, seat: string, sender: Sender): QueueUsage {
    const r = this.db
      .prepare(
        `SELECT count(*) AS messages, coalesce(sum(bytes), 0) AS bytes,
                coalesce(sum(sender = ?), 0) AS sender_messages,
                coalesce(sum(CASE WHEN sender = ? THEN bytes ELSE 0 END), 0) AS sender_bytes
         FROM deliveries
         WHERE line = ? AND seat = ? AND sender NOT GLOB 'system*' AND stage IN (${COUNTED_SQL})`,
      )
      .get(sender, sender, line, seat) as Record<string, number>;
    return {
      messages: Number(r["messages"]),
      bytes: Number(r["bytes"]),
      senderMessages: Number(r["sender_messages"]),
      senderBytes: Number(r["sender_bytes"]),
    };
  }

  /** What is queued and not handed over, on every line, by seat and sender; `old`: before then. */
  queuedBySender(
    before = "",
  ): { line: string; seat: string; sender: Sender; messages: number; old: number }[] {
    return this.db
      .prepare(
        `SELECT line, seat, sender, count(*) AS messages, sum(queued_at < ?) AS old FROM deliveries
         WHERE stage = 'queued' GROUP BY line, seat, sender`,
      )
      .all(before)
      .map((r) => ({
        line: String(r["line"]),
        seat: String(r["seat"]),
        sender: String(r["sender"]) as Sender,
        messages: Number(r["messages"]),
        old: Number(r["old"]),
      }));
  }

  /** The seats something is queued for. */
  seatsQueued(): { line: string; seat: string }[] {
    return this.db
      .prepare("SELECT DISTINCT line, seat FROM deliveries WHERE stage = 'queued'")
      .all()
      .map((r) => ({ line: String(r["line"]), seat: String(r["seat"]) }));
  }

  /** The same, by sender (4.10: what several of them hold together). */
  queueBySender(line: string, seat: string): { sender: Sender; messages: number; bytes: number }[] {
    return this.db
      .prepare(
        `SELECT sender, count(*) AS messages, coalesce(sum(bytes), 0) AS bytes FROM deliveries
         WHERE line = ? AND seat = ? AND sender NOT GLOB 'system*' AND stage IN (${COUNTED_SQL})
         GROUP BY sender`,
      )
      .all(line, seat)
      .map((r) => ({
        sender: String(r["sender"]) as Sender,
        messages: Number(r["messages"]),
        bytes: Number(r["bytes"]),
      }));
  }

  /**
   * A usage limit lowered the delivery (4.10): whether this is the first time (its `limited`
   * entry is to be written now; once per message and seat).
   */
  firstLimited(messageId: string, seat: string): boolean {
    return (
      Number(
        this.db
          .prepare(
            `UPDATE deliveries SET limited_logged = 1
             WHERE message_id = ? AND seat = ? AND limited_logged = 0`,
          )
          .run(messageId, seat).changes,
      ) > 0
    );
  }

  /**
   * How many of `ids` to `seat` are handed and not finished (awaiting an ack, or the turn after
   * them): what a pushed batch still holds in the host's queue (4.14).
   */
  unfinishedOf(seat: string, ids: readonly string[]): number {
    if (ids.length === 0) return 0;
    const r = this.db
      .prepare(
        `SELECT count(*) AS n FROM deliveries WHERE seat = ? AND message_id IN (${ids.map(() => "?").join(", ")})
           AND stage = 'handed' AND NOT (awaits_ack = 0 AND turn_seen = 1)`,
      )
      .get(seat, ...ids) as { n: number };
    return Number(r.n);
  }

  /** The ids of the messages to `seat` not finished (4.14 "结束"), oldest first. */
  unfinishedTo(line: string, seat: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT message_id FROM deliveries WHERE line = ? AND seat = ?
             AND (stage IN ('queued', 'unconfirmed')
               OR (stage = 'handed' AND NOT (awaits_ack = 0 AND turn_seen = 1)))
           ORDER BY message_id`,
        )
        .all(line, seat) as { message_id: string }[]
    ).map((r) => r.message_id);
  }

  /**
   * What a seat let go leaves (5.0), the ids: `never` handed to it (queued, held, or given up as
   * failed), and `maybe` in its session (handed and not finished, or unconfirmed).
   */
  leftTo(line: string, seat: string): { never: string[]; maybe: string[] } {
    const of = (stages: string) =>
      (
        this.db
          .prepare(
            `SELECT message_id FROM deliveries WHERE line = ? AND seat = ? AND (${stages})
             ORDER BY message_id`,
          )
          .all(line, seat) as { message_id: string }[]
      ).map((r) => r.message_id);
    return {
      never: of("stage IN ('queued', 'failed')"),
      maybe: of(
        "stage = 'unconfirmed' OR (stage = 'handed' AND NOT (awaits_ack = 0 AND turn_seen = 1))",
      ),
    };
  }

  /** Writes deliveries for an accepted message (inside Store.accept's transaction). */
  insertDeliveries(messageId: string, line: string, deliveries: readonly NewDelivery[]): void {
    const ts = this.ts();
    const put = this.db.prepare(
      `INSERT INTO deliveries (message_id, line, seat, sender, bytes, ceiling, stage, updated, queued_at, urgent)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
    );
    for (const d of deliveries) {
      put.run(
        messageId,
        line,
        d.seat,
        d.sender,
        d.bytes,
        d.ceiling,
        ts,
        ts,
        d.urgent === true ? 1 : 0,
      );
    }
  }

  /**
   * The messages of a person whose turn began at `from` or later and that are finished (4.14
   * "结束"), of one seat or of all: whose turn's end is looked for (`turn_ended`).
   */
  personTurns(from: string, at: { line: string; seat: string } | null): PersonTurn[] {
    return this.db
      .prepare(
        `SELECT message_id AS messageId, line, seat, turn_started_at AS started FROM deliveries
         WHERE sender LIKE 'person:%' AND turn_started_at >= ?
           AND (stage = 'confirmed' OR (stage = 'handed' AND awaits_ack = 0))
           ${at === null ? "" : "AND line = ? AND seat = ?"} ORDER BY message_id`,
      )
      .all(from, ...(at === null ? [] : [at.line, at.seat])) as unknown as PersonTurn[];
  }

  /**
   * Whether `seat` answered the message: with one that has it as `reply_to`, whatever it says it is
   * (`mark`), but for one that did not arrive.
   */
  answeredBy(line: string, seat: string, messageId: string): boolean {
    const r = this.db
      .prepare(
        `SELECT 1 FROM messages m
         WHERE m.line = ? AND m.reply_to = ? AND m.from_kind = 'seat' AND m.from_name = ?
           AND NOT EXISTS (SELECT 1 FROM events e WHERE e.message_id = m.id
             AND e.type IN ('rejected', 'not_sent', 'expired')) LIMIT 1`,
      )
      .get(line, messageId, seat);
    return r !== undefined;
  }

  /** A message's deliveries. */
  deliveriesOf(messageId: string): Delivery[] {
    const rows = this.db
      .prepare("SELECT * FROM deliveries WHERE message_id = ? ORDER BY seat")
      .all(messageId) as Record<string, string | number>[];
    return rows.map(toDelivery);
  }

  /** The line's deliveries in the given stages, oldest message first (for the rules' re-check). */
  deliveriesIn(line: string, stages: readonly Stage[]): (Delivery & { subject: string })[] {
    const list = stages.map((s) => `'${s}'`).join(", ");
    const rows = this.db
      .prepare(
        `SELECT d.*, m.subject FROM deliveries d JOIN messages m ON m.id = d.message_id
         WHERE d.line = ? AND d.stage IN (${list}) ORDER BY d.message_id, d.seat`,
      )
      .all(line) as Record<string, string | number>[];
    return rows.map((r) => ({ ...toDelivery(r), subject: r["subject"] as string }));
  }

  /**
   * What an unregistered seat leaves (seat.unregister, 4.14), inside the caller's transaction:
   * its subscriptions (the dynamic ones; a static one is the rules', 4.15) and caps go, and its
   * unfinished deliveries (queued, held, handed, unconfirmed, failed) are removed and returned.
   */
  forgetSeat(line: string, seat: string): (Delivery & { subject: string })[] {
    this.db
      .prepare("DELETE FROM subscriptions WHERE line = ? AND seat = ? AND static = 0")
      .run(line, seat);
    this.db.prepare("DELETE FROM caps WHERE line = ? AND seat = ?").run(line, seat);
    const rows = (
      this.db
        .prepare(
          `SELECT d.*, m.subject FROM deliveries d JOIN messages m ON m.id = d.message_id
           WHERE d.line = ? AND d.seat = ? AND d.stage IN ('queued', 'handed', 'unconfirmed', 'failed')
           ORDER BY d.message_id`,
        )
        .all(line, seat) as Record<string, string | number>[]
    ).map((r) => ({ ...toDelivery(r), subject: r["subject"] as string }));
    this.dropDeliveries(rows);
    return rows;
  }

  /** How many messages on `line` have a delivery not finished (line.remove's `queued`). */
  unfinishedOn(line: string): number {
    const r = this.db
      .prepare(
        `SELECT count(DISTINCT message_id) AS n FROM deliveries
         WHERE line = ? AND stage IN ('queued', 'handed', 'unconfirmed', 'failed')`,
      )
      .get(line) as { n: number };
    return Number(r.n);
  }

  /** Removes deliveries (the rules no longer allow them, 4.4); inside the caller's transaction. */
  dropDeliveries(rows: readonly { messageId: string; seat: string }[]): void {
    const del = this.db.prepare("DELETE FROM deliveries WHERE message_id = ? AND seat = ?");
    for (const r of rows) del.run(r.messageId, r.seat);
  }

  /** What takes the place of an earlier delivery waited since then (4.6 "攒一下再送"). */
  queuedSince(messageId: string, seat: string, at: string): void {
    this.db
      .prepare("UPDATE deliveries SET queued_at = ? WHERE message_id = ? AND seat = ?")
      .run(at, messageId, seat);
  }

  /**
   * A seat's counts for its state object (4.7): `undelivered` (queued, held ones included),
   * `unconfirmed`, and `failed` (stopped there).
   */
  counts(line: string, seat: string): { undelivered: number; unconfirmed: number; failed: number } {
    const r = this.db
      .prepare(
        `SELECT coalesce(sum(stage = 'queued'), 0) AS undelivered,
           coalesce(sum(stage = 'unconfirmed'), 0) AS unconfirmed,
           coalesce(sum(stage = 'failed'), 0) AS failed
         FROM deliveries
         WHERE line = ? AND seat = ? AND stage IN ('queued', 'unconfirmed', 'failed')`,
      )
      .get(line, seat) as { undelivered: number; unconfirmed: number; failed: number };
    return {
      undelivered: Number(r.undelivered),
      unconfirmed: Number(r.unconfirmed),
      failed: Number(r.failed),
    };
  }

  /** One delivery, or null. */
  delivery(messageId: string, seat: string): Delivery | null {
    const r = this.db
      .prepare("SELECT * FROM deliveries WHERE message_id = ? AND seat = ?")
      .get(messageId, seat) as Record<string, string | number> | undefined;
    return r === undefined ? null : toDelivery(r);
  }

  /** Moves a delivery to `stage`; whether it changed. */
  setStage(messageId: string, seat: string, stage: Stage): boolean {
    return (
      Number(
        this.db
          .prepare(
            "UPDATE deliveries SET stage = ?1, updated = ?2 WHERE message_id = ?3 AND seat = ?4 AND stage != ?1",
          )
          .run(stage, this.ts(), messageId, seat).changes,
      ) > 0
    );
  }

  /** Whether a message waits in `line`, for any seat. */
  waitsIn(line: string): boolean {
    const sql = "SELECT 1 FROM deliveries WHERE line = ? AND stage = 'queued' LIMIT 1";
    return this.db.prepare(sql).get(line) !== undefined;
  }

  /** A seat's deliveries in the given stages, oldest message first (queue.list). */
  queueOf(line: string, seat: string, stages: readonly Stage[]): Delivery[] {
    const list = stages.map((s) => `'${s}'`).join(", ");
    const rows = this.db
      .prepare(
        `SELECT * FROM deliveries WHERE line = ? AND seat = ? AND stage IN (${list}) ORDER BY message_id`,
      )
      .all(line, seat) as Record<string, string | number>[];
    return rows.map(toDelivery);
  }

  /**
   * Hands deliveries over (4.14 "交出"): stage handed, with the mode used, the time and whether
   * the host can confirm. `atTurnStart` (a take's: taken as a turn starts, or to start one,
   * given as the time of that turn start): the turn has started for them then, and on a host
   * that cannot confirm they are finished. `busy` (a push's): whether the seat was in a turn
   * when it was handed over (4.14 "结束": what then ends its turn), in the same statement.
   * Only deliveries still queued change; returns those that did.
   */
  markHanded(
    handed: readonly Handed[],
    awaitsAck: boolean,
    atTurnStart: string | null = null,
    busy = false,
  ): Handed[] {
    const ts = this.ts();
    const put = this.db.prepare(
      `UPDATE deliveries SET stage = 'handed', mode_used = ?, handed_at = ?, awaits_ack = ?,
         turn_seen = ?, turn_started_at = ?, handed_busy = ?, idle_after = 0, updated = ?
         WHERE message_id = ? AND seat = ? AND stage = 'queued'`,
    );
    return handed.filter(
      (h) =>
        Number(
          put.run(
            h.mode,
            ts,
            awaitsAck ? 1 : 0,
            atTurnStart !== null && !awaitsAck ? 1 : 0,
            atTurnStart,
            busy ? 1 : 0,
            ts,
            h.messageId,
            h.seat,
          ).changes,
        ) > 0,
    );
  }

  /** Each seat's turn starts since this process began (line\0seat): how many, the last one's time. */
  private readonly turns = new Map<string, { n: number; at: string }>();

  private noteTurn(line: string, seat: string, at: string): void {
    const k = `${line}\u0000${seat}`;
    this.turns.set(k, { n: (this.turns.get(k)?.n ?? 0) + 1, at });
  }

  /** The seat's turn starts seen so far, to be compared with a later look; the last one's time. */
  turnsSeen(line: string, seat: string): { n: number; at: string } {
    return this.turns.get(`${line}\u0000${seat}`) ?? { n: 0, at: "" };
  }

  /**
   * A turn started for the seat (4.14), at `at`: its deliveries handed before now to a host that
   * cannot confirm are finished; for every delivery handed and not yet past a turn start (one
   * awaiting an ack too), this is its turn start. Returns how many were finished.
   */
  markTurnSeen(line: string, seat: string, at: string = this.ts()): number {
    this.noteTurn(line, seat, at);
    this.db
      .prepare(
        `UPDATE deliveries SET turn_started_at = ? WHERE line = ? AND seat = ?
           AND stage IN ('handed', 'confirmed') AND handed_at IS NOT NULL
           AND turn_started_at IS NULL`,
      )
      .run(at, line, seat);
    return Number(
      this.db
        .prepare(
          `UPDATE deliveries SET turn_seen = 1, updated = ? WHERE line = ? AND seat = ?
             AND stage = 'handed' AND awaits_ack = 0 AND turn_seen = 0`,
        )
        .run(at, line, seat).changes,
    );
  }

  /**
   * Marks unconfirmed (4.14 "未确认"): deliveries handed and not finished, whether they await an
   * ack (a host that confirms) or a turn (one that cannot). Within `scope`: the seat's (its
   * instance or its adapter went), handed since `since` (only that instance's), or `only` these
   * deliveries; without one, all of them (the local process restarted). Returns those marked.
   */
  markUnconfirmed(
    scope: {
      line?: string;
      seat?: string;
      since?: string;
      only?: readonly { messageId: string; seat: string }[];
    } = {},
  ): Delivery[] {
    const where = ["stage = 'handed'", "NOT (awaits_ack = 0 AND turn_seen = 1)"];
    const args: string[] = [];
    if (scope.line !== undefined) {
      where.push("line = ?");
      args.push(scope.line);
    }
    if (scope.seat !== undefined) {
      where.push("seat = ?");
      args.push(scope.seat);
    }
    if (scope.since !== undefined) {
      where.push("handed_at >= ?");
      args.push(scope.since);
    }
    const put = this.db.prepare(
      `UPDATE deliveries SET stage = 'unconfirmed', updated = ?
       WHERE ${where.join(" AND ")} AND message_id = ? AND seat = ? RETURNING *`,
    );
    const all = this.db.prepare(
      `UPDATE deliveries SET stage = 'unconfirmed', updated = ? WHERE ${where.join(" AND ")}
       RETURNING *`,
    );
    const ts = this.ts();
    const rows =
      scope.only === undefined
        ? (all.all(ts, ...args) as Record<string, string | number>[])
        : scope.only.flatMap(
            (k) => put.all(ts, ...args, k.messageId, k.seat) as Record<string, string | number>[],
          );
    if (rows.length > 0) this.onUnconfirmed();
    return rows.map(toDelivery);
  }

  /** How many of the seat's messages are unconfirmed, batolin's own notices aside. */
  unconfirmedOf(line: string, seat: string): number {
    const r = this.db
      .prepare(
        `SELECT count(*) AS n FROM deliveries
         WHERE line = ? AND seat = ? AND stage = 'unconfirmed' AND sender NOT GLOB 'system*'`,
      )
      .get(line, seat) as { n: number };
    return Number(r.n);
  }

  /**
   * An inbox.ack of `failed` (4.14): back to the queue with one more attempt, or stopped at
   * `failed` once `limit` attempts in a row have failed. `instance` (its seq) when it stops because
   * that instance could not take it: one more round is owed it, unless it had it. Returns the new
   * stage.
   */
  failAttempt(
    messageId: string,
    seat: string,
    limit: number,
    instance: number | null = null,
  ): "queued" | "failed" {
    const d = this.delivery(messageId, seat);
    const attempts = (d?.attempts ?? 0) + 1;
    const stage = attempts >= limit ? "failed" : "queued";
    this.db
      .prepare(
        `UPDATE deliveries SET stage = ?, attempts = ?, mode_used = NULL, handed_at = NULL,
           awaits_ack = 0, updated = ? WHERE message_id = ? AND seat = ?`,
      )
      .run(stage, attempts, this.ts(), messageId, seat);
    if (stage === "failed") {
      this.db
        .prepare(
          `UPDATE deliveries SET failed_instance = ?1,
             again = CASE WHEN again = 2 THEN 2 WHEN ?1 IS NULL THEN 0 ELSE 1 END
           WHERE message_id = ?2 AND seat = ?3`,
        )
        .run(instance, messageId, seat);
    }
    return stage;
  }

  /**
   * Back to the queue for their one more round (4.14): the seat's deliveries that are owed it, when
   * its instance (`instance`, a seq) is not the one they stopped at, or they stopped before
   * `entered`, when a batch that entered its session was pushed. Returns how many.
   */
  tryAgain(line: string, seat: string, instance: number, entered: string | null): number {
    return Number(
      this.db
        .prepare(
          `UPDATE deliveries SET stage = 'queued', attempts = 0, again = 2, updated = ?1
           WHERE line = ?2 AND seat = ?3 AND again = 1 AND stage = 'failed'
             AND (failed_instance IS NOT ?4 OR updated <= ?5)`,
        )
        .run(this.ts(), line, seat, instance, entered).changes,
    );
  }

  /** The seat's deliveries that arrived after their sender was told they had not (4.14). */
  arrivedAfterAll(line: string, seat: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT message_id FROM deliveries d WHERE line = ? AND seat = ? AND told = 1
             AND NOT (${UNFINISHED_SQL}) ORDER BY message_id`,
        )
        .all(line, seat) as { message_id: string }[]
    ).map((r) => r.message_id);
  }

  /** Deliveries now unconfirmed whose senders are owed how they ended (owesOutcome), any seat's. */
  unconfirmedOwed(): Delivery[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM deliveries WHERE told = 1 AND again <> 0 AND stage = 'unconfirmed'
           ORDER BY message_id, seat`,
        )
        .all() as Record<string, string | number>[]
    ).map(toDelivery);
  }

  /** The delivery's sender was told that it stopped (1), or how it ended (2). */
  setTold(messageId: string, seat: string, told: 1 | 2): void {
    this.db
      .prepare("UPDATE deliveries SET told = ? WHERE message_id = ? AND seat = ?")
      .run(told, messageId, seat);
  }

  /**
   * Deliveries not finished whose message was accepted before `before` (4.10 expiry), with
   * their message's subject. Finished: confirmed, or handed with no ack awaited and a turn seen.
   */
  unfinishedBefore(before: string): (Delivery & { subject: string })[] {
    const rows = this.db
      .prepare(
        `SELECT d.*, m.subject FROM deliveries d JOIN messages m ON m.id = d.message_id
         WHERE m.ts < ? AND ${UNFINISHED_SQL} ORDER BY d.message_id, d.seat`,
      )
      .all(before) as Record<string, string | number>[];
    return rows.map((r) => ({ ...toDelivery(r), subject: r["subject"] as string }));
  }

  /**
   * Removes finished messages (every delivery finished, or none) that are not among the newest
   * `keep` finished messages of their subject on their line, or were accepted before `before`
   * (4.12); their
   * deliveries go with them. Inside the caller's transaction. Returns how many.
   */
  removeFinishedMessages(keep: number, before: string): number {
    const ids = (
      this.db
        .prepare(
          // Ranked among the finished messages only (4.12): unfinished ones neither
          // count towards the subject's number nor are removed.
          `SELECT id FROM (
             SELECT id, ts, ROW_NUMBER() OVER (PARTITION BY line, subject ORDER BY ts DESC, id DESC) AS rn
             FROM messages m
             WHERE NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.message_id = m.id AND ${UNFINISHED_SQL})
           ) AS ranked
           WHERE rn > ? OR ts < ?`,
        )
        .all(keep, before) as { id: string }[]
    ).map((x) => x.id);
    const delDeliveries = this.db.prepare("DELETE FROM deliveries WHERE message_id = ?");
    const delMessage = this.db.prepare("DELETE FROM messages WHERE id = ?");
    for (const id of ids) {
      delDeliveries.run(id);
      delMessage.run(id);
      this.onRemoved(id);
    }
    return ids.length;
  }

  /**
   * The seat's turn ended with a host error (4.16): a delivery pushed in mode now while it was
   * busy, handed and not past a turn start, went into that turn and was likely not handled. It
   * becomes unconfirmed (4.14 "未确认"). Returns those marked.
   */
  markNowUnconfirmed(line: string, seat: string): Delivery[] {
    const rows = this.db
      .prepare(
        `UPDATE deliveries SET stage = 'unconfirmed', updated = ?
         WHERE line = ? AND seat = ? AND stage = 'handed' AND handed_at IS NOT NULL
           AND turn_started_at IS NULL AND handed_busy = 1 AND mode_used = 'now'
         RETURNING *`,
      )
      .all(this.ts(), line, seat) as Record<string, string | number>[];
    return rows.map(toDelivery);
  }

  /**
   * The seat became idle (4.14), at `at`. A delivery pushed while busy in mode now has seen its
   * turn start (the turn it was put into ended), and on a host that cannot confirm is finished;
   * any other pushed while busy is marked as having seen an idle since. Deliveries handed and
   * not yet past a turn start change (one awaiting an ack too); unconfirmed ones do not.
   */
  markIdle(line: string, seat: string, at: string = this.ts()): void {
    const where = `line = ?2 AND seat = ?3 AND stage IN ('handed', 'confirmed')
      AND handed_at IS NOT NULL AND turn_started_at IS NULL AND handed_busy = 1`;
    this.db
      .prepare(
        `UPDATE deliveries SET turn_started_at = ?1,
           turn_seen = CASE WHEN stage = 'handed' AND awaits_ack = 0 THEN 1 ELSE turn_seen END,
           updated = ?1
         WHERE ${where} AND mode_used = 'now'`,
      )
      .run(at, line, seat);
    this.db
      .prepare(`UPDATE deliveries SET idle_after = 1, updated = ?1 WHERE ${where}`)
      .run(at, line, seat);
  }

  /**
   * The seat went from idle to busy (4.14: the start of a turn), at `at`: a delivery pushed
   * while idle, or pushed while busy and idle since, has seen its turn start, and on a host that
   * cannot confirm is finished.
   */
  markBusyAfterIdle(line: string, seat: string, at: string = this.ts()): void {
    this.noteTurn(line, seat, at);
    this.db
      .prepare(
        `UPDATE deliveries SET turn_started_at = ?1,
           turn_seen = CASE WHEN stage = 'handed' AND awaits_ack = 0 THEN 1 ELSE turn_seen END,
           updated = ?1
         WHERE line = ?2 AND seat = ?3 AND stage IN ('handed', 'confirmed')
           AND handed_at IS NOT NULL AND turn_started_at IS NULL
           AND (handed_busy = 0 OR idle_after = 1)`,
      )
      .run(at, line, seat);
  }

  /**
   * The host said that these entered the session (4.14 "结束", `entered`), in a turn that `at` is in:
   * on a host that cannot confirm they are finished. Unconfirmed ones do not change.
   */
  markEntered(ids: readonly string[], seat: string, at: string): void {
    const put = this.db.prepare(
      `UPDATE deliveries SET turn_started_at = COALESCE(turn_started_at, ?1),
         turn_seen = CASE WHEN stage = 'handed' AND awaits_ack = 0 THEN 1 ELSE turn_seen END,
         updated = ?1
       WHERE message_id = ?2 AND seat = ?3 AND stage IN ('handed', 'confirmed')`,
    );
    for (const id of ids) put.run(at, id, seat);
  }

  /** As markEntered, for one marked unconfirmed only because nothing said so in time. */
  markEnteredLate(id: string, seat: string, at: string): void {
    this.db
      .prepare(
        `UPDATE deliveries SET stage = 'handed', turn_seen = 1,
           turn_started_at = COALESCE(turn_started_at, ?1), updated = ?1
         WHERE message_id = ?2 AND seat = ?3 AND stage = 'unconfirmed' AND awaits_ack = 0`,
      )
      .run(at, id, seat);
  }

  /**
   * The recipient read the message (msg.get, 4.14): for seat.wait's `after` that counts as a
   * turn start, at `at`, whether or not it was handed over; an earlier turn start stays.
   */
  markRead(messageId: string, seat: string, at: string): void {
    this.db
      .prepare(
        `UPDATE deliveries SET turn_started_at = ? WHERE message_id = ? AND seat = ?
           AND turn_started_at IS NULL`,
      )
      .run(at, messageId, seat);
  }

  // ---- what is waited for to finish (4.14 `notify`) ----

  addFinishWait(w: Omit<FinishWait, "started" | "instance" | "stuckTold">): void {
    this.db
      .prepare(
        "INSERT INTO finish_waits (message_id, line, sender, recipient, until) VALUES (?, ?, ?, ?, ?)",
      )
      .run(w.messageId, w.line, w.sender, w.recipient, w.until);
  }

  finishWait(messageId: string): FinishWait | null {
    const r = this.db.prepare("SELECT * FROM finish_waits WHERE message_id = ?").get(messageId);
    return r === undefined ? null : toFinishWait(r);
  }

  /** Those of messages to `recipient`, or all, oldest first. */
  finishWaits(line?: string, recipient?: string): FinishWait[] {
    const rows =
      line === undefined || recipient === undefined
        ? this.db.prepare("SELECT * FROM finish_waits ORDER BY message_id").all()
        : this.db
            .prepare(
              "SELECT * FROM finish_waits WHERE line = ? AND recipient = ? ORDER BY message_id",
            )
            .all(line, recipient);
    return rows.map(toFinishWait);
  }

  /** How many `sender` waits for. */
  finishWaitsOf(line: string, sender: string): number {
    const r = this.db
      .prepare("SELECT count(*) AS n FROM finish_waits WHERE line = ? AND sender = ?")
      .get(line, sender) as { n: number };
    return Number(r.n);
  }

  setFinishStarted(messageId: string, started: string, instance: number | null): void {
    this.db
      .prepare("UPDATE finish_waits SET started = ?, instance = ? WHERE message_id = ?")
      .run(started, instance, messageId);
  }

  setFinishStuck(messageId: string): void {
    this.db.prepare("UPDATE finish_waits SET stuck_told = 1 WHERE message_id = ?").run(messageId);
  }

  removeFinishWait(messageId: string): void {
    this.db.prepare("DELETE FROM finish_waits WHERE message_id = ?").run(messageId);
  }

  /** `sender` is unregistered: nobody waits. */
  dropFinishWaitsOf(line: string, sender: string): void {
    this.db.prepare("DELETE FROM finish_waits WHERE line = ? AND sender = ?").run(line, sender);
  }

  // ---- host tags (4.6, 4.14 adapter.host_tags) ----

  /** The union of every host tag an adapter has declared, kept across restarts. */
  hostTags(): string[] {
    return (
      this.db.prepare("SELECT tag FROM host_tags ORDER BY tag").all() as { tag: string }[]
    ).map((r) => r.tag);
  }

  addHostTags(tags: readonly string[]): void {
    const put = this.db.prepare("INSERT INTO host_tags (tag) VALUES (?) ON CONFLICT DO NOTHING");
    for (const t of tags) if (t !== "") put.run(t);
  }
}

function toFinishWait(row: Record<string, unknown>): FinishWait {
  const r = row as Record<string, string | number | null>;
  return {
    messageId: r["message_id"] as string,
    line: r["line"] as string,
    sender: r["sender"] as string,
    recipient: r["recipient"] as string,
    until: Number(r["until"]),
    started: r["started"] as string | null,
    instance: r["instance"] === null ? null : Number(r["instance"]),
    stuckTold: r["stuck_told"] === 1,
  };
}

function toDelivery(r: Record<string, string | number | null>): Delivery {
  return {
    modeUsed: (r["mode_used"] as DeliveryMode | null) ?? null,
    awaitsAck: r["awaits_ack"] === 1,
    turnSeen: r["turn_seen"] === 1,
    handedAt: (r["handed_at"] as string | null) ?? null,
    turnStartedAt: (r["turn_started_at"] as string | null) ?? null,
    messageId: r["message_id"] as string,
    line: r["line"] as string,
    seat: r["seat"] as string,
    sender: r["sender"] as Sender,
    bytes: Number(r["bytes"]),
    ceiling: r["ceiling"] as DeliveryMode,
    stage: r["stage"] as Stage,
    attempts: Number(r["attempts"]),
    queuedAt: r["queued_at"] as string,
    urgent: r["urgent"] === 1,
    again: Number(r["again"]),
    told: Number(r["told"]),
  };
}
