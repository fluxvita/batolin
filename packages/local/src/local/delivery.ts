// Delivery (4.6 "成批", "投递语义"; 4.14 "收件的各步", "取"): forming batches from a seat's
// queue, inbox.take (the take path) and inbox.ack, the start of a turn, and what becomes
// unconfirmed. The push path (adapters, `deliver` events) goes through DeliveryPort, which the adapter interface implements.
//
// A delivery is handed over when the reply carrying it has been completely written; until then
// it is reserved in memory, so it cannot be taken twice, and it goes back to the queue if the
// connection is gone first. Nothing is ever handed over twice (4.6: no automatic redelivery).

import { ProtocolError } from "../protocol/errors.ts";
import type { Capabilities } from "../protocol/hello.ts";
import { LIMITS } from "../protocol/limits.ts";
import { isName } from "../protocol/names.ts";
import { type DeliveryMode, MODES } from "../protocol/rules.ts";
import type { Conn, RequestContext } from "./connections.ts";
import { Written } from "./connections.ts";
import { DEFAULT_TRUNCATE_BYTES, formatBlock, joinBlocks } from "./format.ts";
import { currentMode, type Messages } from "./messages.ts";
import type { Handed, Delivery as Row } from "./store/messaging.ts";
import type { RunEvent, Store, StoredMessage } from "./store/store.ts";

/** inbox.ack: this many failures in a row stop a delivery at `failed` (4.14, initial value). */
export const MAX_ATTEMPTS = 3;
/** inbox.take's wait_ms at most (a client waits longer by calling again). */
export const MAX_WAIT_MS = 10 * 60 * 1000;

/**
 * 4.6 item 5 and 4.10: the usage limits. Once wakes are counted they may lower a mode; until
 * then nothing is limited.
 */
export interface UsageLimits {
  /** The mode after the usage limits (never more intrusive than `mode`). */
  limit(line: string, seat: string, sender: string, mode: DeliveryMode): DeliveryMode;
  /** A batch woke the seat (at: idle, or a push to an idle session): one wake to count. */
  wake(line: string, seat: string, senders: readonly string[]): void;
}

export const NO_USAGE_LIMITS: UsageLimits = {
  limit: (_line, _seat, _sender, mode) => mode,
  wake: () => {},
};

/**
 * The push path (4.14 `deliver` events), implemented by the adapter interface: hands a batch
 * to the adapter serving the seat's instance; resolves with whether every byte was accepted by
 * the socket (then the batch is handed over; otherwise it goes back to the queue).
 */
export interface DeliveryPort {
  push(line: string, seat: string, batch: Batch): Promise<boolean>;
}

/** One batch as inbox.take returns it (and a `deliver` event carries it). */
export interface Batch {
  ids: string[];
  mode: DeliveryMode;
  text: string;
}

/**
 * For the launcher (4.8 `on_message`): whether a seat that has no instance has a queued
 * message that can wake it. 4.6 item 4 goes by `capabilities` (the defaults the seat's host's
 * adapter declared; unknown means nothing can be said to wake it), item 5 by the usage limits,
 * the same ones delivery uses.
 */
export function wakeSource(
  store: Store,
  options: {
    capabilities: (line: string, seat: string) => Capabilities | undefined;
    usage?: UsageLimits;
  },
): { canWake(line: string, seat: string): boolean } {
  const usage = options.usage ?? NO_USAGE_LIMITS;
  return {
    canWake: (line, seat) => {
      const caps = options.capabilities(line, seat);
      if (caps === undefined) return false;
      return store.messaging.queueOf(line, seat, ["queued"]).some((d) => {
        const mode = usage.limit(line, seat, d.sender, currentMode(caps, d.ceiling));
        return mode === "now" || mode === "turn";
      });
    },
  };
}

export interface DeliveryOptions {
  store: Store;
  messages: Messages;
  usage?: UsageLimits;
  /** config.json's delivery.truncate_bytes (4.6). */
  truncateBytes?: () => number;
  now?: () => number;
  /**
   * The clock turn starts are recorded by: the seats' states' (States.clock), so seat.wait's
   * `after` compares one clock. Default `now`.
   */
  turnClock?: () => number;
}

type Key = string;
const key = (messageId: string, seat: string): Key => `${messageId}\u0000${seat}`;

interface Candidate {
  row: Row;
  message: StoredMessage;
  mode: DeliveryMode;
}

export class Delivery {
  private readonly o: DeliveryOptions;
  private readonly now: () => number;
  private readonly usage: UsageLimits;
  /** Deliveries in a reply not yet written: not to be taken again. */
  private readonly reserved = new Set<Key>();
  /** inbox.take at: idle waiting for a wakeable message, by line and seat. */
  private readonly waiting = new Map<string, Set<() => void>>();
  /** Waiting takes' handlers for each connection closing, and its one close listener. */
  private readonly closeHandlers = new Map<Conn, Set<() => void>>();
  private readonly closeListeners = new Map<Conn, () => void>();
  /** After stop(): the store is closing; late callbacks (closed connections) do nothing. */
  private stopped = false;
  /** Blocks formatted so far (diagnostics, tests: each queued message at most once per pass). */
  formatted = 0;
  /** Shutting down: takes no longer wait. */
  private ending = false;

  constructor(options: DeliveryOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.usage = options.usage ?? NO_USAGE_LIMITS;
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["inbox.take", (ctx) => this.take(ctx)],
      ["inbox.ack", (ctx) => this.ack(ctx)],
    ];
  }

  /**
   * At start-up: deliveries handed by an earlier local process to a host that cannot confirm,
   * with no turn seen after them, become unconfirmed (4.14). Returns how many.
   */
  restarted(): number {
    return this.o.store.messaging.markUnconfirmed().length;
  }

  /**
   * The local process is stopping: waiting takes end, and what connections report as they
   * close afterwards is not written (a restart marks it unconfirmed instead, 4.14).
   */
  stop(): void {
    this.stopped = true;
    this.endWaits();
  }

  /** Ends every waiting take (it answers empty): the local process is shutting down. */
  endWaits(): void {
    this.ending = true;
    for (const set of [...this.waiting.values()]) for (const w of [...set]) w();
  }

  /** Whether a delivery is in an inbox.take reply not yet written (being handed over). */
  isReserved(messageId: string, seat: string): boolean {
    return this.reserved.has(key(messageId, seat));
  }

  /** New deliveries were queued for these seats: wakes waiting takes. */
  queued(line: string, seats: readonly string[]): void {
    for (const seat of seats) {
      const waiters = this.waiting.get(`${line}\u0000${seat}`);
      if (waiters === undefined) continue;
      for (const w of [...waiters]) w();
    }
  }

  /**
   * A turn started for the seat (4.14): an at: turn_start take, and the hook's or the
   * adapter's report. What was handed before it to a host that cannot confirm (on the push
   * path; a take's are finished at once) is finished.
   */
  turnStarted(line: string, seat: string): void {
    this.o.store.messaging.markTurnSeen(line, seat, this.turnAt());
  }

  /** Now on the clock turn starts are recorded by. */
  private turnAt(): string {
    return new Date((this.o.turnClock ?? this.now)()).toISOString();
  }

  // ---- forming batches ----

  /**
   * The batches that can go to `seat` now on the take path (4.6 "成批", 4.14 "取"), within
   * `maxBytes` in all, and whether anything that could go is left. `turn_start`: everything
   * that can go now. `idle`: only if a message can wake the session; then those and the
   * passive ones that go along with the next turn. Each batch: one mode, no `external` mixed
   * with other origins, at most the batch limit in JSON, never `hold`.
   */
  takeBatches(
    line: string,
    seat: string,
    at: "turn_start" | "idle",
    maxBytes: number,
  ): { batches: Batch[]; handed: Handed[]; more: boolean; wakes: string[] } {
    this.o.messages.sync(line);
    const store = this.o.store;
    const caps = store.identities.seat(line, seat)?.instance?.capabilities;
    // The take path cannot insert in the middle of a turn: now goes as turn (4.14).
    const can = new Set<DeliveryMode>((caps?.take ?? []).map((m) => (m === "now" ? "turn" : m)));
    const candidates: Candidate[] = [];
    for (const row of store.messaging.queueOf(line, seat, ["queued"])) {
      if (this.reserved.has(key(row.messageId, seat))) continue;
      const message = store.getMessage(row.messageId);
      if (message === null) continue;
      // `can` holds no `now`, so a now ceiling comes out as turn at most.
      const offered = MODES.slice(MODES.indexOf(row.ceiling)).find((m) => can.has(m)) ?? "hold";
      const mode = this.usage.limit(line, seat, row.sender, offered);
      if (mode === "hold") continue;
      candidates.push({ row, message, mode });
    }
    const wakeable = candidates.filter((c) => c.mode === "turn");
    if (at === "idle" && wakeable.length === 0) {
      return { batches: [], handed: [], more: false, wakes: [] };
    }
    const options = {
      hostTags: store.messaging.hostTags(),
      truncateBytes: this.o.truncateBytes?.() ?? DEFAULT_TRUNCATE_BYTES,
    };
    const batches: Batch[] = [];
    const handed: Handed[] = [];
    let used = 0;
    let more = false;
    // Groups in a fixed order: by mode (turn before passive), external apart from the rest.
    // Each block is formatted once and its size in the JSON reply added up, so forming the
    // batches is linear in the queue.
    for (const mode of ["turn", "passive"] as const) {
      for (const external of [false, true]) {
        const group = candidates.filter(
          (c) => c.mode === mode && (c.message.origin === "external") === external,
        );
        let current: { c: Candidate; block: string; size: number }[] = [];
        let blocksSize = 0;
        const sizeWith = (n: number, blocks: number) => batchJsonSize(seat, line, mode, n, blocks);
        const flushCurrent = () => {
          if (current.length === 0) return;
          const text = joinBlocks(
            seat,
            line,
            current.map((x) => x.block),
          ) as string;
          const batch: Batch = { ids: current.map((x) => x.c.row.messageId), mode, text };
          used += sizeOf(batch);
          batches.push(batch);
          for (const x of current) handed.push({ messageId: x.c.row.messageId, seat, mode });
          current = [];
          blocksSize = 0;
        };
        let stopped = false;
        for (const c of group) {
          const block = formatBlock({ message: c.message, mode }, options);
          this.formatted++;
          if (block === null) continue; // an id that is not a ULID cannot be stored
          const size = Buffer.byteLength(JSON.stringify(block)) - 2;
          // max_bytes is at most the batch limit (checked), so this bounds the batch too.
          if (sizeWith(current.length + 1, blocksSize + size) <= maxBytes - used) {
            current.push({ c, block, size });
            blocksSize += size;
            continue;
          }
          flushCurrent();
          if (sizeWith(1, size) > maxBytes - used) {
            stopped = true;
            break;
          }
          current = [{ c, block, size }];
          blocksSize = size;
        }
        flushCurrent();
        if (stopped) more = true;
      }
    }
    // 4.14: idle answers only with something that can wake the session. If the wakeable ones
    // did not fit in max_bytes, nothing goes.
    if (at === "idle" && !handed.some((h) => h.mode === "turn")) {
      return { batches: [], handed: [], more: false, wakes: [] };
    }
    const wakes =
      at === "idle"
        ? [
            ...new Set(
              handed.filter((h) => h.mode === "turn").map((h) => this.senderOf(h, candidates)),
            ),
          ]
        : [];
    return { batches, handed, more, wakes };
  }

  private senderOf(h: Handed, candidates: Candidate[]): string {
    return candidates.find((c) => c.row.messageId === h.messageId)?.row.sender ?? "";
  }

  // ---- inbox.take and inbox.ack ----

  /**
   * inbox.take (4.14 "取"): `at` turn_start or idle, `max_bytes` (default and at most the batch
   * limit), `wait_ms` (idle: how long to wait for a wakeable message). The messages are handed
   * over when the reply is written.
   */
  private async take(ctx: RequestContext): Promise<unknown> {
    const caller = ctx.caller;
    if (caller.kind !== "seat")
      throw new ProtocolError("not_allowed", "only a seat takes from its inbox");
    const p = ctx.request.frame;
    const at = p["at"];
    if (at !== "turn_start" && at !== "idle") throw bad("at must be turn_start or idle");
    const maxBytes = p["max_bytes"] ?? LIMITS.batch;
    if (
      typeof maxBytes !== "number" ||
      !Number.isInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > LIMITS.batch
    ) {
      throw bad(`max_bytes must be an integer from 1 to ${LIMITS.batch}`);
    }
    const waitMs = p["wait_ms"] ?? 0;
    if (
      typeof waitMs !== "number" ||
      !Number.isInteger(waitMs) ||
      waitMs < 0 ||
      waitMs > MAX_WAIT_MS
    ) {
      throw bad(`wait_ms must be an integer from 0 to ${MAX_WAIT_MS}`);
    }
    if (at === "turn_start" && p["wait_ms"] !== undefined) throw bad("wait_ms is for at: idle");
    const { line, name: seat } = caller;
    // Never to a connection whose caller has changed (retiring, or no longer the seat's current
    // instance): what it would take belongs to the seat's new holder.
    const stale = () =>
      ctx.conn.retiring ||
      this.o.store.identities.seat(line, seat)?.instance?.instance !== caller.instance;
    if (stale()) return { batches: [], more: false };
    // 4.14: a take at the start of a turn is the start of a turn for what was handed before.
    if (at === "turn_start") this.turnStarted(line, seat);
    let r = this.takeBatches(line, seat, at, maxBytes);
    if (at === "idle" && r.batches.length === 0 && waitMs > 0 && !this.ending) {
      await this.waitFor(ctx.conn, line, seat, waitMs);
      if (this.stopped || this.ending || ctx.conn.closed || stale()) {
        return { batches: [], more: false };
      }
      r = this.takeBatches(line, seat, at, maxBytes);
    }
    const awaitsAck =
      this.o.store.identities.seat(line, seat)?.instance?.capabilities.confirms === true;
    for (const h of r.handed) this.reserved.add(key(h.messageId, h.seat));
    return new Written({ batches: r.batches, more: r.more }, (ok) => {
      for (const h of r.handed) this.reserved.delete(key(h.messageId, h.seat));
      // Not written: everything stays queued. Written: handed over at that moment (4.14), even
      // if the connection has closed since; what a take hands over is in a turn already.
      if (!ok || this.stopped) return;
      this.handOver(line, r.handed, awaitsAck);
      if (r.wakes.length > 0) this.usage.wake(line, seat, r.wakes);
    });
  }

  /**
   * Marks deliveries handed, with their run log entries. A take's go into the turn starting
   * (turn_start) or the turn they start (idle), so on a host that cannot confirm they are
   * finished at once and never become unconfirmed (4.14).
   */
  private handOver(line: string, handed: Handed[], awaitsAck: boolean): void {
    if (handed.length === 0) return;
    const store = this.o.store;
    const ts = new Date(this.now()).toISOString();
    store.transaction(() => {
      const changed = store.messaging.markHanded(handed, awaitsAck, this.turnAt());
      for (const h of changed) {
        const m = store.getMessage(h.messageId);
        store.appendEvent({
          ts,
          type: "handed",
          line,
          seat: h.seat,
          ...(m === null ? {} : { subject: m.subject, from: m.from }),
          message_id: h.messageId,
          mode: h.mode,
        });
      }
    });
  }

  private waitFor(conn: Conn, line: string, seat: string, ms: number): Promise<void> {
    const k = `${line}\u0000${seat}`;
    return new Promise((resolve) => {
      let set = this.waiting.get(k);
      if (set === undefined) {
        set = new Set();
        this.waiting.set(k, set);
      }
      const waiters = set;
      let timer: NodeJS.Timeout | undefined;
      const done = () => {
        clearTimeout(timer);
        this.onConnClose(conn, done, false);
        waiters.delete(done);
        // Only this wait's own set: another may have replaced it since.
        if (waiters.size === 0 && this.waiting.get(k) === waiters) this.waiting.delete(k);
        resolve();
      };
      timer = setTimeout(done, ms);
      waiters.add(done);
      this.onConnClose(conn, done, true);
    });
  }

  /** A connection started retiring: its waiting takes end now (empty-handed). */
  connRetiring(conn: Conn): void {
    for (const h of [...(this.closeHandlers.get(conn) ?? [])]) h();
  }

  /**
   * Adds (or removes) a handler for the connection closing: one close listener per connection,
   * however many takes wait on it.
   */
  private onConnClose(conn: Conn, handler: () => void, add: boolean): void {
    let set = this.closeHandlers.get(conn);
    if (!add) {
      set?.delete(handler);
      if (set !== undefined && set.size === 0) {
        this.closeHandlers.delete(conn);
        const l = this.closeListeners.get(conn);
        if (l !== undefined) conn.socket.off("close", l);
        this.closeListeners.delete(conn);
      }
      return;
    }
    if (set === undefined) {
      set = new Set();
      this.closeHandlers.set(conn, set);
      const l = () => {
        this.closeListeners.delete(conn);
        const handlers = this.closeHandlers.get(conn);
        this.closeHandlers.delete(conn);
        for (const h of [...(handlers ?? [])]) h();
      };
      this.closeListeners.set(conn, l);
      conn.socket.once("close", l);
    }
    set.add(handler);
  }

  /**
   * inbox.ack (4.14): `ids` of messages handed to this seat; `confirmed` (it entered
   * the session) or `failed` (it certainly did not; `reason` goes to the run log only, never into
   * a notice). A failed one goes back to the queue; MAX_ATTEMPTS in a row stop it at `failed`,
   * and the seat gets a notice. Only a handed delivery changes (4.14): one in any
   * other stage (confirmed, which is final; queued or held; stopped at failed; unconfirmed) is
   * left as it is, with no error and no attempt counted. An id that is no delivery of this seat
   * on this line (expired and removed, never existed, someone else's) is skipped and listed in
   * `unknown`. A repeated id counts once. An adapter names the instance (`line`, `seat`,
   * `instance`, as in the `deliver` event): one of its host, the seat's current one; an id that
   * is no delivery to it is `unknown`.
   */
  private ack(ctx: RequestContext): unknown {
    const caller = ctx.caller;
    if (caller.kind !== "seat" && caller.kind !== "adapter") {
      throw new ProtocolError("not_allowed", "only a seat or an adapter acknowledges deliveries");
    }
    const p = ctx.request.frame;
    const ids = p["ids"];
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((i) => typeof i === "string")) {
      throw bad("ids must be a non-empty array of message ids");
    }
    const stage = p["stage"];
    if (stage !== "confirmed" && stage !== "failed") throw bad("stage must be confirmed or failed");
    const reason = p["reason"];
    if (stage === "failed" && (typeof reason !== "string" || reason === "")) {
      throw bad("a failed ack needs a reason");
    }
    if (reason !== undefined && (typeof reason !== "string" || Buffer.byteLength(reason) > 1024)) {
      throw bad("reason must be a string of at most 1024 bytes");
    }
    const store = this.o.store;
    const rows: Row[] = [];
    const unknown: string[] = [];
    // Whose deliveries: the seat's own, or those to the instance the adapter names (4.14).
    let target: { line: string; seat: string };
    if (caller.kind === "seat") {
      target = { line: caller.line, seat: caller.name };
    } else {
      const line = p["line"];
      const seat = p["seat"];
      const instance = p["instance"];
      if (!isName(line) || !isName(seat) || typeof instance !== "string" || instance === "") {
        throw bad("an adapter's ack names the instance: line, seat and instance");
      }
      const current = store.identities.seat(line, seat)?.instance ?? null;
      if (current === null || current.instance !== instance || current.ended !== null) {
        throw new ProtocolError("not_found", `${seat} has no instance ${instance}`);
      }
      if (current.host !== caller.host) {
        throw new ProtocolError(
          "not_allowed",
          `instance ${instance} is not served by ${caller.host}`,
        );
      }
      target = { line, seat };
    }
    for (const id of new Set(ids as string[])) {
      const d = store.messaging.delivery(id, target.seat);
      if (d === null || d.line !== target.line) {
        unknown.push(id);
        continue;
      }
      // Only a handed one changes; anything else stays as it is.
      if (d.stage === "handed") rows.push(d);
    }
    const ts = new Date(this.now()).toISOString();
    const requeued = new Set<string>();
    store.transaction(() => {
      for (const d of rows) {
        const { line, seat } = d;
        const m = store.getMessage(d.messageId);
        const event: RunEvent = {
          ts,
          type: stage,
          line,
          seat,
          message_id: d.messageId,
          ...(m === null ? {} : { subject: m.subject }),
          ...(typeof reason === "string" ? { reason } : {}),
        };
        store.appendEvent(event);
        if (stage === "confirmed") {
          store.messaging.setStage(d.messageId, seat, "confirmed");
          continue;
        }
        const now = store.messaging.failAttempt(d.messageId, seat, MAX_ATTEMPTS);
        if (now === "queued") {
          requeued.add(`${line}\u0000${seat}`);
          continue;
        }
        this.o.messages.noticeInTransaction(line, {
          kind: "delivery_failed",
          seat,
          id: d.messageId,
          attempts: MAX_ATTEMPTS,
        });
        requeued.add(`${line}\u0000${seat}`); // the notice is new in the seat's queue
      }
    });
    for (const k of requeued) {
      const [line, seat] = k.split("\u0000") as [string, string];
      this.queued(line, [seat]);
    }
    return { unknown };
  }
}

/**
 * The size of a batch's JSON encoding ({ids, mode, text}) with `n` blocks whose text adds up to
 * `blocks` bytes once escaped for JSON: the fixed parts, n ids of 26 characters, the header
 * and the separators. All of it is ASCII but the blocks.
 */
function batchJsonSize(
  seat: string,
  line: string,
  mode: string,
  n: number,
  blocks: number,
): number {
  const header = `batolin: ${n === 1 ? "1 message" : `${n} messages`} for seat ${seat} on line ${line}`;
  const fixed = Buffer.byteLength(JSON.stringify({ ids: [], mode, text: "" }));
  const ids = n * 28 + (n - 1);
  // header + "\n\n" (escaped: 4) + blocks joined by "\n" (escaped: 2 each)
  return fixed + ids + header.length + 4 + blocks + (n - 1) * 2;
}

/** A batch's size as inbox.take sends it: its JSON encoding (4.14). */
function sizeOf(batch: Batch): number {
  return Buffer.byteLength(JSON.stringify(batch));
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}
