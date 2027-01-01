// Delivery (4.6 "成批", "投递语义"; 4.14 "收件的各步", "取"): forming batches from a seat's
// queue, inbox.take (the take path) and inbox.ack, the start of a turn, and what becomes
// unconfirmed. The push path (adapters, `deliver` events) goes through DeliveryPort, which the
// adapter interface implements.
//
// A delivery is handed over when the reply carrying it has been completely written; until then
// it is reserved in memory, so it cannot be taken twice, and it goes back to the queue if the
// connection is gone first. Nothing is ever handed over twice (4.6: no automatic redelivery).

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";
import { isCanonicalUlid, isName } from "@fluxvita/batolin-protocol/names.ts";
import { type DeliveryMode, type LimitName, MODES } from "@fluxvita/batolin-protocol/rules.ts";
import type { Shown } from "../adapters/claude-code/types.ts";
import { markersIn } from "../markers.ts";
import type { Capabilities } from "../protocol/hello.ts";
import type { Conn, RequestContext } from "./connections.ts";
import { Written } from "./connections.ts";
import {
  BATCH_KINDS,
  batchKind,
  DEFAULT_TRUNCATE_BYTES,
  formatBlock,
  isFailureReason,
  joinBlocks,
  lineGoneBatch,
  NOTE,
  shortIds,
} from "./format.ts";
import { type HoursGate, NO_HOURS } from "./hours.ts";
import type { LineGoneTold } from "./line-gone.ts";
import { currentMode, type Dropped, idleMode, type Messages } from "./messages.ts";
import { shownOf } from "./shown.ts";
import { BUSY, type Entered } from "./states.ts";
import type { Handed, Delivery as Row } from "./store/messaging.ts";
import {
  DROPPED,
  type RunEvent,
  type Store,
  type StoredMessage,
  urgentFields,
} from "./store/store.ts";
import { NO_USAGE_LIMITS, type UsageLimits, wakes } from "./usage.ts";
import type { WindowListening } from "./window-listening.ts";

/** inbox.ack: this many failures in a row stop a delivery at `failed` (4.14, initial value). */
export const MAX_ATTEMPTS = 3;
/**
 * How long nothing is pushed to the seat after a failed attempt, by how many the message has had
 * (4.14 "送不进去", initial values): a host that takes nothing for a moment must not use them all up.
 */
export const RETRY_MS: readonly number[] = [5_000, 30_000];
/** inbox.take's wait_ms at most (a client waits longer by calling again). */
export const MAX_WAIT_MS = 10 * 60 * 1000;

/**
 * The push path (4.14 `deliver` events), implemented by the adapter interface: hands a batch
 * to the adapter serving the seat's instance; resolves with whether every byte was accepted by
 * the socket (then the batch is handed over; otherwise it goes back to the queue).
 */
export interface DeliveryPort {
  push(line: string, seat: string, batch: Batch): Promise<boolean>;
}

/** The most messages one queue.drop takes. */
const DROP_MAX = 200;
/** One that queue.drop left as it is: with the session (`handed`), perhaps, or in this queue no more. */
export interface Kept {
  id: string;
  stage: "handed" | "unconfirmed" | "gone";
}

/** One batch as inbox.take returns it (and a `deliver` event carries it). */
export interface Batch {
  ids: string[];
  mode: DeliveryMode;
  text: string;
  /** A pushed batch as a person is shown it (4.14 `deliver`); not in inbox.take's reply. */
  shown?: Shown;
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
    hours?: HoursGate;
  },
): { canWake(line: string, seat: string): boolean } {
  const usage = options.usage ?? NO_USAGE_LIMITS;
  const judge = { store, usage, hours: options.hours ?? NO_HOURS };
  return {
    canWake: (line, seat) => {
      // None declared for its host, no adapter of it ever here: by the messages' own ceiling. It
      // is then the adapter that is missing, and is said to be (`no_adapter`).
      const caps = options.capabilities(line, seat);
      // One answer per sender for this look (the limits may have changed since the last).
      const cache = newLook();
      return store.messaging.queueOf(line, seat, ["queued"]).some((d) => {
        // It is to be started: what waits is there when its first turn begins.
        const mode = usageMode(judge, line, seat, d, idleMode(caps, d.ceiling, true), cache);
        return wakes(mode);
      });
    },
  };
}

export interface DeliveryOptions {
  /** A person took these out of a seat's queue: who waits for one of them hears it. */
  takenOut?: (line: string, seat: string, ids: readonly string[]) => void;
  store: Store;
  messages: Messages;
  usage?: UsageLimits;
  /** The hours without work (4.6 item 6). */
  hours?: HoursGate;
  /** config.json's delivery.truncate_bytes (4.6). */
  truncateBytes?: () => number;
  now?: () => number;
  /** A seat no longer declared, on its way out (4.8): nothing of its queue is handed over. */
  withdrawn?: (line: string, seat: string) => boolean;
  /** What comes for the seat is to wait for the launcher (Launcher.holds, 4.11). */
  held?: (line: string, seat: string) => boolean;
  /**
   * The clock turn starts are recorded by: the seats' states' (States.clock), so seat.wait's
   * `after` compares one clock. Default `now`.
   */
  turnClock?: () => number;
  /** What a session that is no seat is told of its line removed (LineGone.take); null: nothing. */
  lineGone?: (conn: Conn) => LineGoneTold | null;
  /** The push path (the adapters'); without it nothing is pushed. */
  port?: DeliveryPort;
  /** A seat's synthesized state (States.view), or null without a current instance. */
  stateOf?: (line: string, seat: string) => string | null;
  /** A batch was pushed to the seat's instance (States.pushed: the first one is watched). */
  pushed?: (line: string, seat: string) => void;
  /**
   * When the seat's adapter last observed the state it reported (its `seq`, Unix ms; States),
   * or null: a report observed after a push shows whether the state has caught up with it.
   */
  adapterObservedAt?: (line: string, seat: string) => number | null;
  /** The seats whose conversation waits for its messages in its window (4.11, 0050). */
  windows?: Pick<WindowListening, "gate" | "takesTurns" | "turn">;
  /** How long messages wait for each other (default GATHER_MS; tests). */
  gather?: GatherMs;
  /** Whether the seat's hook says which messages entered its session (States.saysEntered). */
  saysEntered?: (line: string, seat: string) => boolean;
  /** Whether no turn is known to be open in the seat's session (States.noTurnOpen). */
  noTurnOpen?: (line: string, seat: string) => boolean;
  /** How long a seat at the limit of batches, no turn open, is waited for (default FULL_MS; tests). */
  fullMs?: number;
  /** How long a seat's pushes wait after a failed attempt (default RETRY_MS; tests). */
  retryMs?: readonly number[];
  /** The local process's log (a push that failed for an error of its own). */
  log?: (line: string) => void;
}

type Key = string;
const key = (messageId: string, seat: string): Key => `${messageId}\u0000${seat}`;

interface Candidate {
  row: Row;
  message: StoredMessage;
  mode: DeliveryMode;
}

/**
 * How many pushed batches may be handed and not finished on one instance at a time (4.14
 * "送入", an initial value): the host's inbox queue has a limit past which it drops what is
 * written without a word (Claude Code: about 30). A guardrail.
 */
export const MAX_PENDING_BATCHES = 8;

/** After this many turns begun without it, a pushed message is unconfirmed (4.14 "结束"). */
const MISSED_TURNS = 2;

/**
 * How long a session at MAX_PENDING_BATCHES may have no turn open before what it was pushed is
 * unconfirmed (4.14 "结束", an initial value): nothing more is pushed that would start one, so its
 * turns would never tell.
 */
export const FULL_MS = 10_000;

/**
 * How long what can be pushed waits for more to go along in one batch (4.6 "攒一下再送", initial
 * values), from when the first of it was queued: while no turn of the seat is open, and at most while
 * it is in one (its end sends them).
 */
export interface GatherMs {
  idle: number;
  busy: number;
}
export const GATHER_MS: GatherMs = { idle: 1500, busy: 2 * 60 * 1000 };

/**
 * How long at most, and at least, until a seat whose messages wait for a usage limit is looked at
 * again (initial values): the time it frees up may be a day off, and a computer sleeps meanwhile.
 */
const LIMIT_LOOK_MS = { most: 10 * 60 * 1000, least: 1000 };

/** A seat at that limit: how many, and since when nothing more is pushed (4.14 `batches_full`). */
export interface BatchesFull {
  batches: number;
  since: string;
  /** Whether batolin started the instance, and so can stop it and start it again. */
  launched: boolean;
}

export class Delivery {
  /**
   * The batches pushed to each seat's instance (its seq), as their message ids, while any of them
   * may still be handed and not finished: the 4.14 limit on what the host has been given. `last`
   * is when the latest was pushed.
   */
  private readonly pushedTo = new Map<
    string,
    { instance: number; batches: { ids: string[]; at: string }[]; last: number }
  >();
  private readonly o: DeliveryOptions;
  private readonly now: () => number;
  private readonly usage: UsageLimits;
  private readonly judge: Judge;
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
  /** Seats with a push under way (line\0seat), and those to look at again after it. */
  private readonly pushing = new Set<string>();
  private readonly pushAgain = new Set<string>();
  /**
   * When the latest batch known to have entered the seat's session (line\0seat; confirmed, or a
   * turn seen after it) was pushed. Only what is pushed: a session that takes its messages may
   * still not be one that can be pushed to.
   */
  private readonly entered = new Map<string, string>();
  /**
   * Seats pushed to while idle, with when: the state lags the push, so a second batch is not
   * pushed as if to an idle seat. Until the state is seen to change, or the adapter reports
   * what it observed after the push (idle still: the turn ran between two of its scans).
   */
  private readonly woken = new Map<
    string,
    { at: number; ids: readonly string[]; pushedAt: string }
  >();
  /**
   * Seats idle still when first looked at after such a push, with when that was. Idle again at the
   * next look, and no failure told in between (notWoken): it went in, for a turn too short to be
   * seen. Enough for what stopped at failed to be tried (4.14); the batch itself waits for a turn.
   */
  private readonly quiet = new Map<
    string,
    { at: number; ids: readonly string[]; pushedAt: string }
  >();
  private readonly gather: GatherMs;
  /** Seats (line\0seat) whose queued messages wait for more: when to look again. */
  private readonly gathering = new Map<string, NodeJS.Timeout>();
  /**
   * Seats (line\0seat) whose pushes wait after a failed attempt (4.14 "送不进去"): to which
   * instance, from when and how long, and the timer that looks at them again. In memory only: after
   * a restart it is tried at once.
   */
  private readonly retrying = new Map<
    string,
    { instance: number; from: number; ms: number; timer: NodeJS.Timeout }
  >();

  constructor(options: DeliveryOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.usage = options.usage ?? NO_USAGE_LIMITS;
    this.judge = {
      ...{ store: options.store, usage: this.usage, hours: options.hours ?? NO_HOURS },
    };
    this.gather = options.gather ?? GATHER_MS;
    // Once the transaction it may be in is committed.
    options.store.messaging.onUnconfirmed = () => this.tellUnknownSoon();
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["inbox.take", (ctx) => this.take(ctx)],
      ["inbox.ack", (ctx) => this.ack(ctx)],
      ["queue.drop", (ctx) => this.queueDrop(ctx)],
    ];
  }

  /**
   * At start-up: deliveries handed by an earlier local process to a host that cannot confirm,
   * with no turn seen after them, become unconfirmed (4.14). Returns how many. The senders owed how
   * one ended are told, also when an earlier process did not get to it.
   */
  restarted(): number {
    this.tellUnknownSoon();
    return this.o.store.messaging.markUnconfirmed().length;
  }

  /**
   * The local process is stopping: waiting takes end, and what connections report as they
   * close afterwards is not written (a restart marks it unconfirmed instead, 4.14).
   */
  stop(): void {
    this.stopped = true;
    for (const timer of this.gathering.values()) clearTimeout(timer);
    this.gathering.clear();
    for (const k of [...this.retrying.keys()]) this.retryNow(k);
    this.endWaits();
  }

  /** Ends every waiting take (it answers empty): the local process is shutting down. */
  endWaits(): void {
    this.ending = true;
    for (const set of [...this.waiting.values()]) for (const w of [...set]) w();
  }

  /** The seat's session read a message with msg.get: its sender may have been told it would not. */
  read(line: string, seat: string, messageId: string): void {
    this.tellArrived(line, seat, messageId);
  }

  /**
   * Tells the senders that were told a message to `seat` had stopped at `failed`, and that has
   * arrived since (4.14 "结束", not when it is handed over): once. `read`: the one its recipient has
   * just read itself, said as that.
   */
  private tellArrived(line: string, seat: string, read?: string): void {
    const { store, messages } = this.o;
    if (this.stopped) return;
    const ids = store.messaging.arrivedAfterAll(line, seat);
    if (ids.length === 0) return;
    const told: string[] = [];
    store.transaction(() => {
      for (const id of ids) {
        store.messaging.setTold(id, seat, 2);
        const sender = messages.senderHere(line, id, seat);
        if (sender === null) continue;
        messages.noticeInTransaction(line, {
          kind: "delivered_late",
          seat: sender,
          id,
          recipient: seat,
          read: id === read,
        });
        told.push(sender);
      }
    });
    messages.wake(line, told);
  }

  /** tellUnknown, once what runs now (a transaction, the start) is done. */
  private tellUnknownSoon(): void {
    setImmediate(() => {
      try {
        this.tellUnknown();
      } catch (err) {
        // The store failed (busy, closed): said the next time, the process goes on.
        this.o.log?.(`senders not told of unconfirmed messages: ${String(err)}`);
      }
    });
  }

  /**
   * Tells the senders that were told to wait for a message, tried once more since, that it is not
   * known whether it arrived: it became unconfirmed (4.14). Once: nothing more is said of it.
   */
  private tellUnknown(): void {
    const { store, messages } = this.o;
    if (this.stopped) return;
    const rows = store.messaging.unconfirmedOwed();
    if (rows.length === 0) return;
    const told = new Map<string, string[]>();
    store.transaction(() => {
      for (const { line, seat: recipient, messageId: id } of rows) {
        store.messaging.setTold(id, recipient, 2);
        const seat = messages.senderHere(line, id, recipient);
        if (seat === null) continue;
        messages.noticeInTransaction(line, {
          kind: "outcome",
          seat,
          id,
          recipient,
          how: "unknown",
        });
        told.set(line, [...(told.get(line) ?? []), seat]);
      }
    });
    for (const [line, seats] of told) messages.wake(line, seats);
  }

  /**
   * Puts back in the queue what stopped at `failed` because the seat's session could not take it,
   * once it can (4.14): a batch pushed since has entered it, or it is another instance.
   */
  private tryAgain(line: string, seat: string, instance: number): void {
    const entered = this.entered.get(`${line}\u0000${seat}`) ?? null;
    this.o.store.messaging.tryAgain(line, seat, instance, entered);
  }

  /** Whether a delivery is in an inbox.take reply not yet written (being handed over). */
  isReserved(messageId: string, seat: string): boolean {
    return this.reserved.has(key(messageId, seat));
  }

  /** New deliveries were queued for these seats: wakes waiting takes. */
  queued(line: string, seats: readonly string[]): void {
    for (const seat of seats) this.pushFor(line, seat);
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
    if (this.o.withdrawn?.(line, seat) === true) {
      return { batches: [], handed: [], more: false, wakes: [] };
    }
    this.o.messages.sync(line);
    const store = this.o.store;
    const instance = store.identities.seat(line, seat)?.instance;
    if (instance) this.tryAgain(line, seat, instance.seq);
    const caps = instance?.capabilities;
    // The take path cannot insert in the middle of a turn: now goes as turn (4.14).
    const can = new Set<DeliveryMode>((caps?.take ?? []).map((m) => (m === "now" ? "turn" : m)));
    // 4.11: a window that waits, or was woken for them, takes at its turn's start what wakes it.
    if (at === "turn_start" && this.o.windows?.takesTurns(line, seat) === true) can.add("turn");
    const candidates: Candidate[] = [];
    // One answer per sender while the batch is formed (4.6 item 5).
    const cache = newLook();
    for (const row of store.messaging.queueOf(line, seat, ["queued"])) {
      if (this.reserved.has(key(row.messageId, seat))) continue;
      const message = store.getMessage(row.messageId);
      if (message === null) continue;
      // `can` holds no `now`, so a now ceiling comes out as turn at most.
      const offered = MODES.slice(MODES.indexOf(row.ceiling)).find((m) => can.has(m)) ?? "hold";
      const mode = usageMode(this.judge, line, seat, row, offered, cache);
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
      // Short ids (4.6, 0037), unique among the seat's line's messages.
      ...shortIds(store, line, seat),
    };
    const batches: Batch[] = [];
    const handed: Handed[] = [];
    let used = 0;
    let more = false;
    // Groups in a fixed order: by mode (turn before passive), then by kind (4.6: a person's and
    // sources' each apart from the rest).
    // Each block is formatted once and its size in the JSON reply added up, so forming the
    // batches is linear in the queue.
    for (const mode of ["turn", "passive"] as const) {
      for (const kind of BATCH_KINDS) {
        const group = candidates.filter((c) => c.mode === mode && batchKind(c.message) === kind);
        let current: { c: Candidate; block: string; size: number }[] = [];
        let blocksSize = 0;
        const sizeWith = (n: number, blocks: number) => batchJsonSize(seat, line, mode, n, blocks);
        const flushCurrent = () => {
          if (current.length === 0) return;
          const text = joinBlocks(
            seat,
            line,
            current.map((x) => x.block),
            kind,
          ) as string;
          const batch: Batch = { ids: current.map((x) => x.c.row.messageId), mode, text };
          used += sizeOf(batch);
          batches.push(batch);
          for (const x of current) handed.push({ messageId: x.c.row.messageId, seat, mode });
          const marked = current.flatMap((x) =>
            markersIn(x.block).map((m) => [m, x.c.row.messageId] as const),
          );
          this.o.messages.markers.gave(line, seat, marked);
          current = [];
          blocksSize = 0;
        };
        let stopped = false;
        for (const c of group) {
          const block = formatBlock(
            { message: c.message, mode, late: c.row.again === 2 },
            { ...options, recipient: seat },
          );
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

  // ---- what entered the session, as its hook says (4.14 "结束" `entered`) ----

  /**
   * Which marker each message pushed to the seat's instance (its seq) went out with, until it is
   * finished; `early`: said to have entered before its push was noted as handed over; `missed`: how
   * many turns began since without it; `lost`: unconfirmed as nothing said it entered. In memory:
   * after a restart what was handed is unconfirmed.
   */
  private readonly out = new Map<
    string,
    {
      instance: number;
      ids: Map<string, string>;
      early: Map<string, string>;
      missed: Map<string, number>;
      lost: Set<string>;
    }
  >();
  /** Seats (line\0seat) at the limit of batches with no turn open: since when (performance.now). */
  private readonly fullSince = new Map<string, number>();

  /** `marked` ([marker, id]) go out to the instance; a marker an earlier push gave one is over. */
  private goingOut(k: string, instance: number, marked: readonly [string, string][]): void {
    let out = this.out.get(k);
    if (out?.instance !== instance) {
      out = { instance, ids: new Map(), early: new Map(), missed: new Map(), lost: new Set() };
      this.out.set(k, out);
    }
    this.notOut(
      k,
      marked.map(([, id]) => id),
    );
    for (const [marker, id] of marked) out.ids.set(marker, id);
  }

  /** These are finished, or did not go: their markers say nothing any more. */
  private notOut(k: string, ids: readonly string[]): void {
    const out = this.out.get(k);
    if (out === undefined) return;
    const gone = new Set(ids);
    for (const [marker, id] of [...out.ids]) if (gone.has(id)) out.ids.delete(marker);
    for (const id of ids) {
      out.early.delete(id);
      out.missed.delete(id);
      out.lost.delete(id);
    }
  }

  /**
   * The seat's hook says what entered its session. Those are finished; the others wait on, but not
   * for ever, or they would keep the host's queue counted as full: after two turns begun without
   * them, unconfirmed (finished after all if said to have entered later still). A turn that took in
   * one pushed before it does not count: it is behind that.
   */
  enteredSession(e: Entered): void {
    const k = `${e.line}\u0000${e.seat}`;
    const out = this.out.get(k);
    if (this.stopped || out === undefined || out.instance !== e.instance) return;
    const { store } = this.o;
    const handedAt = (id: string) => {
      const d = store.messaging.delivery(id, e.seat);
      return d?.stage === "handed" && !d.turnSeen ? (d.handedAt ?? "") : null;
    };
    const entered: string[] = [];
    let first: string | null = null;
    for (const id of new Set(e.markers.flatMap((m) => out.ids.get(m) ?? []))) {
      if (out.lost.has(id)) {
        store.messaging.markEnteredLate(id, e.seat, e.at);
        this.notOut(k, [id]);
        continue;
      }
      const at = handedAt(id);
      if (at === null) {
        if (this.reserved.has(key(id, e.seat))) out.early.set(id, e.at);
        continue;
      }
      entered.push(id);
      if (first === null || at < first) first = at;
    }
    store.messaging.markEntered(entered, e.seat, e.at);
    this.notOut(k, entered);
    if (!e.newTurn) return;
    const lost: string[] = [];
    for (const id of new Set(out.ids.values())) {
      if (out.lost.has(id) || this.reserved.has(key(id, e.seat))) continue;
      const at = handedAt(id);
      if (at === null) {
        this.notOut(k, [id]); // finished otherwise (read, say), or back in the queue
        continue;
      }
      if (first !== null && first < at) continue;
      const missed = (out.missed.get(id) ?? 0) + 1;
      out.missed.set(id, missed);
      if (missed >= MISSED_TURNS) lost.push(id);
    }
    this.notSeen(e.line, e.seat, e.instance, lost);
  }

  /**
   * Whether the seat, at the limit of batches, may be pushed to again: they are unconfirmed once no
   * turn was open for FULL_MS, when its hook says what enters (else the turns' own ends finish
   * them). Until then it is looked at again.
   */
  private fullGivenUp(line: string, seat: string, instance: number): boolean {
    const k = `${line}\u0000${seat}`;
    const open = this.o.noTurnOpen?.(line, seat) !== true;
    const out = this.out.get(k);
    if (open || out === undefined || this.o.saysEntered?.(line, seat) !== true) {
      this.fullSince.delete(k);
      return false;
    }
    const since = this.fullSince.get(k) ?? performance.now();
    this.fullSince.set(k, since);
    const left = since + (this.o.fullMs ?? FULL_MS) - performance.now();
    if (left > 0) {
      this.lookLater(k, left);
      return false;
    }
    this.fullSince.delete(k);
    const waiting = [...new Set(out.ids.values())].filter((id) => {
      const d = this.o.store.messaging.delivery(id, seat);
      return d?.stage === "handed" && !d.turnSeen;
    });
    this.notSeen(line, seat, instance, waiting);
    return waiting.length > 0;
  }

  /** Nothing said that these entered the session, and it is not waited for any longer. */
  private notSeen(line: string, seat: string, seq: number, lost: readonly string[]): void {
    if (lost.length === 0) return;
    const { store } = this.o;
    for (const id of lost) this.out.get(`${line}\u0000${seat}`)?.lost.add(id);
    const instance = store.identities.instance(seq)?.instance;
    store.transaction(() => {
      store.messaging.markUnconfirmed({ only: lost.map((messageId) => ({ messageId, seat })) });
      for (const id of lost) {
        const m = store.getMessage(id);
        store.appendEvent({
          ts: new Date(this.now()).toISOString(),
          type: "unconfirmed",
          line,
          seat,
          message_id: id,
          ...(m === null ? {} : { subject: m.subject }),
          reason: "not_seen",
          ...(instance === undefined ? {} : { instance }),
        });
      }
    });
  }

  // ---- the push path (4.14 "适配器" `deliver`) ----

  /** The hours without work are otherwise (0061): what waits is looked at, as if it came now. */
  hoursChanged(): void {
    for (const { line, seat } of this.o.store.messaging.seatsQueued()) this.queued(line, [seat]);
  }

  /**
   * Looks at what can be pushed to the seat now (new messages, a change of its state or
   * capabilities), and pushes it batch by batch, one at a time per seat. Nothing is pushed
   * before the instance has left `starting`; a batch is handed over once every byte of its
   * `deliver` event is taken by the socket, and stays queued otherwise.
   */
  pushFor(line: string, seat: string): void {
    this.tellArrived(line, seat);
    if (this.o.port === undefined || this.stopped) return;
    const k = `${line}\u0000${seat}`;
    // Unregistered: nothing kept of it.
    if (this.o.store.identities.seat(line, seat) === null) {
      this.pushedTo.delete(k);
      this.out.delete(k);
      this.fullSince.delete(k);
      this.woken.delete(k);
      this.quiet.delete(k);
      this.entered.delete(k);
      this.lookLater(k, null);
      this.retryNow(k);
      return;
    }
    if (this.pushing.has(k)) {
      this.pushAgain.add(k);
      return;
    }
    this.pushing.add(k);
    void this.pushLoop(line, seat)
      .catch((err: unknown) => {
        // The store failed (busy, full, closed): the messages stay queued, the process goes on.
        this.o.log?.(`push to ${seat} on ${line} failed: ${String(err)}`);
      })
      .finally(() => {
        this.pushing.delete(k);
        if (this.pushAgain.delete(k)) this.pushFor(line, seat);
      });
  }

  /** The seat's state changed (States.onChange): what it was pushed while idle is behind it. */
  stateChanged(line: string, seat: string, state: string): void {
    if (state !== "idle") {
      this.woken.delete(`${line}\u0000${seat}`);
      this.quiet.delete(`${line}\u0000${seat}`);
    } else this.o.windows?.turn(line, seat, "ended");
    this.pushFor(line, seat);
  }

  /**
   * A report was taken for the seat, its state changed or not (States.onReport). Idle still after a
   * push: a turn too short to be seen has ended, and what waited for its end can go. The report may
   * also have ended what was pushed (a turn's start).
   */
  reported(line: string, seat: string): void {
    const k = `${line}\u0000${seat}`;
    // A turn ended with something still in the background: the state may be as it was (#1198).
    if (this.woken.has(k) || this.pushedTo.has(k) || this.o.noTurnOpen?.(line, seat) === true) {
      this.pushFor(line, seat);
    }
  }

  /** Looks at the seat again in `ms`, instead of any time set before; null: at no set time. */
  private lookLater(k: string, ms: number | null): void {
    clearTimeout(this.gathering.get(k));
    this.gathering.delete(k);
    if (ms === null || this.stopped) return;
    const timer = setTimeout(() => {
      this.gathering.delete(k);
      const [line, seat] = k.split("\u0000") as [string, string];
      this.pushFor(line, seat);
    }, ms);
    timer.unref();
    this.gathering.set(k, timer);
  }

  /**
   * How long still until what can be pushed goes (4.6 "攒一下再送"): from when the first of it was
   * queued, so what comes later does not put it off. 0 or less: now. A clock set back since does
   * not hold it up.
   */
  private waitLeft(pushable: readonly Candidate[], idle: boolean): number {
    const waited = this.now() - Math.min(...pushable.map((c) => Date.parse(c.row.queuedAt)));
    return waited >= 0 ? (idle ? this.gather.idle : this.gather.busy) - waited : 0;
  }

  /**
   * An attempt failed. When nothing of the push that woke the seat reached its session, it woke
   * nothing: what comes next waits as for an idle one, not as for a turn (4.6).
   */
  private notWoken(line: string, seat: string): void {
    const k = `${line}\u0000${seat}`;
    const out = (id: string) => {
      const stage = this.o.store.messaging.delivery(id, seat)?.stage;
      return stage === "queued" || stage === "failed";
    };
    for (const marks of [this.woken, this.quiet]) {
      if (marks.get(k)?.ids.every(out) === true) marks.delete(k);
    }
  }

  /**
   * How long still until the first of `senders` may wake the seat again (4.10): nothing else tells
   * that a limit has freed up, and the message would wait for the next event of the seat's.
   * Undefined when none will by itself.
   */
  private limitLeft(line: string, seat: string, senders: ReadonlySet<string>): number | undefined {
    const at = [...senders].flatMap((s) => {
      const back = this.usage.heldBy(line, seat, s)?.resets_at ?? null;
      return back === null ? [] : [Date.parse(back)];
    });
    if (at.length === 0) return undefined;
    const { least, most } = LIMIT_LOOK_MS;
    return Math.min(most, Math.max(least, Math.min(...at) - this.now()));
  }

  /** An attempt failed, the message's `attempts`th: nothing is pushed to the seat for a while. */
  private retryLater(line: string, seat: string, attempts: number): void {
    const instance = this.o.store.identities.seat(line, seat)?.instance?.seq;
    const waits = this.o.retryMs ?? RETRY_MS;
    const ms = waits[Math.min(attempts, waits.length) - 1];
    if (instance === undefined || ms === undefined) return;
    const k = `${line}\u0000${seat}`;
    const from = this.now();
    const before = this.retrying.get(k);
    // Several failed: until the last of them may go again.
    if (before?.instance === instance && before.from + before.ms >= from + ms) return;
    this.retryNow(k);
    const timer = setTimeout(() => {
      this.retryNow(k);
      this.pushFor(line, seat);
    }, ms);
    timer.unref();
    this.retrying.set(k, { instance, from, ms, timer });
  }

  /**
   * Whether an urgent message (4.6) that can be pushed waits, not tried yet: one that failed itself
   * waits as any other, or its attempts would be used up at once.
   */
  private newUrgent(line: string, seat: string, caps: Capabilities): boolean {
    const { store } = this.o;
    const cache = newLook();
    return store.messaging.queueOf(line, seat, ["queued"]).some((d) => {
      if (d.urgent !== true || d.attempts > 0) return false;
      const offered = currentMode(caps, d.ceiling);
      return wakes(usageMode(this.judge, line, seat, d, offered, cache));
    });
  }

  /** The seat's pushes no longer wait for a failed attempt. */
  private retryNow(k: string): void {
    clearTimeout(this.retrying.get(k)?.timer);
    this.retrying.delete(k);
  }

  private async pushLoop(line: string, seat: string): Promise<void> {
    const port = this.o.port as DeliveryPort;
    const k = `${line}\u0000${seat}`;
    // Waited long enough: everything that can go does, batch by batch, not only the first.
    let released = false;
    this.lookLater(k, null);
    for (;;) {
      if (this.stopped) return;
      const state = this.o.stateOf?.(line, seat) ?? null;
      // 4.14: not before the instance has first left starting.
      if (state === null || state === "starting") return;
      const instance = this.o.store.identities.seat(line, seat)?.instance ?? null;
      if (instance === null || instance.ended !== null) return;
      if (this.o.withdrawn?.(line, seat) === true) return;
      if (this.o.held?.(line, seat) === true) return;
      // Just opened: its host would take it, and it would not get into the conversation (#1154).
      // Urgent ones too. Its first turn, or the end of that time, has it looked at again.
      const opening = this.o.store.begun.opening(line, seat, this.now());
      if (opening > 0) {
        this.lookLater(k, opening);
        return;
      }
      // 4.14 "送不进去": what failed goes first, after a while; to another instance, or with an
      // urgent message, at once.
      const retry = this.retrying.get(k);
      if (retry !== undefined) {
        const same = retry.instance === instance.seq;
        if (same && !this.newUrgent(line, seat, instance.capabilities)) return;
        this.retryNow(k);
      }
      // Idle, and not already woken by a push the state has not caught up with.
      const observedAt = this.o.adapterObservedAt?.(line, seat) ?? -1;
      const quiet = this.quiet.get(k);
      if (quiet !== undefined && observedAt > quiet.at) {
        this.quiet.delete(k);
        // Not when any of it may not have gone in (unconfirmed), or its host says so itself (an ack).
        const taken = quiet.ids.every((id) => {
          const d = this.o.store.messaging.delivery(id, seat);
          return d?.stage === "handed" && !d.awaitsAck;
        });
        if (state === "idle" && taken) this.hasEntered(k, quiet.pushedAt);
      }
      const woken = this.woken.get(k);
      if (woken !== undefined && observedAt > woken.at) {
        this.woken.delete(k);
        if (state === "idle") this.quiet.set(k, { ...woken, at: observedAt });
      }
      // Between turns with something still in the background is as good (#1198).
      const between = state !== "idle" && this.o.noTurnOpen?.(line, seat) === true;
      const idle = (state === "idle" && !this.woken.has(k)) || between;
      // 4.14: no more batches while MAX_PENDING_BATCHES are handed and not finished; the next
      // goes once one of them is (a turn seen, an ack).
      const pending = this.pendingBatches(line, seat, instance.seq);
      this.tryAgain(line, seat, instance.seq);
      if (pending >= MAX_PENDING_BATCHES) {
        if (this.fullGivenUp(line, seat, instance.seq)) continue;
        return;
      }
      this.fullSince.delete(k);
      const next = this.nextPush(line, seat, instance.capabilities, idle, released);
      if (next === undefined) return;
      if (typeof next === "number") {
        this.lookLater(k, next);
        return;
      }
      // 4.11: open in a window that waits, the window is woken for it, and takes it itself.
      const gate =
        this.o.windows?.gate(line, seat, idle, () => this.usage.wake(line, seat, next.senders)) ??
        "push";
      if (gate !== "push") {
        if (gate !== "leave") this.lookLater(k, gate.ms);
        return;
      }
      // An urgent one goes ahead of what waits; the rest waits on.
      if (!next.urgent) released = true;
      for (const h of next.handed) this.reserved.add(key(h.messageId, h.seat));
      this.goingOut(k, instance.seq, next.marked);
      this.o.messages.markers.gave(line, seat, next.marked);
      const at = new Date(this.now()).toISOString();
      const turns = this.o.store.messaging.turnsSeen(line, seat).n;
      let ok: boolean;
      try {
        ok = await port.push(line, seat, next.batch);
      } finally {
        for (const h of next.handed) this.reserved.delete(key(h.messageId, h.seat));
      }
      const ids = next.handed.map((h) => h.messageId);
      if (!ok) this.notOut(k, ids);
      if (!ok || this.stopped) return;
      // 4.14 "结束": busy is working, blocked or running; unknown is neither idle nor busy. Still
      // idle after a push that woke it: in the turn that push starts.
      const busy = !between && (BUSY.has(state) || (state === "idle" && !idle));
      // Taken by the socket: handed (4.14), never pushed again. If the instance it went to is no
      // longer the seat's, it went before that instance did: unconfirmed at once.
      const replaced = this.o.store.identities.seat(line, seat)?.instance?.seq !== instance.seq;
      this.handOver(line, next.handed, instance.capabilities.confirms, null, busy, replaced);
      if (replaced) return;
      // The turn may have started before this went on (a busy computer): it was marked on what was
      // handed by then, so not on this batch, and there would be no other start to see.
      const { messaging } = this.o.store;
      const seen = messaging.turnsSeen(line, seat);
      if (this.o.saysEntered?.(line, seat) === true) {
        const early = this.out.get(k)?.early;
        const before = ids.filter((id) => early?.has(id) === true);
        for (const id of before) messaging.markEntered([id], seat, early?.get(id) as string);
        this.notOut(k, before);
      } else if (!busy && seen.n > turns) messaging.markTurnSeen(line, seat, seen.at);
      const last = this.pushedTo.get(k);
      const batches = last?.instance === instance.seq ? last.batches : [];
      batches.push({ ids, at });
      this.pushedTo.set(k, { instance: instance.seq, batches, last: this.now() });
      // Not when that turn is under way already: its end is then seen by the state. On the clock
      // reports' seq is cut to (States'), to be compared with it.
      if (idle && this.o.stateOf?.(line, seat) === "idle") {
        this.woken.set(k, {
          at: (this.o.turnClock ?? this.now)(),
          ids: next.batch.ids,
          pushedAt: at,
        });
      }
      // Every push counts as a wake (4.10), idle or busy, now or turn.
      this.usage.wake(line, seat, next.senders);
      this.o.pushed?.(line, seat);
    }
  }

  /**
   * The seat's batches handed and not finished when they are at the limit, so that nothing more is
   * pushed to it, and since when (the latest push: the one that filled it); null below the limit
   * (4.14 state object, `batches_full`).
   */
  batchesFull(line: string, seat: string): BatchesFull | null {
    const instance = this.o.store.identities.seat(line, seat)?.instance;
    if (!instance || instance.ended !== null) return null;
    const batches = this.pendingBatches(line, seat, instance.seq);
    const last = this.pushedTo.get(`${line}\u0000${seat}`)?.last;
    if (batches < MAX_PENDING_BATCHES || last === undefined) return null;
    const launched = this.o.store.identities.launched(instance.seq);
    return { batches, since: new Date(last).toISOString(), launched };
  }

  /**
   * How many batches pushed to the instance are still handed and not finished: a batch counts
   * while any of its deliveries is (awaiting an ack, or its turn). Those that ended, went back
   * to the queue or became unconfirmed are no longer in the host's queue, and are forgotten;
   * so are an earlier instance's batches.
   */
  private pendingBatches(line: string, seat: string, instance: number): number {
    const k = `${line}\u0000${seat}`;
    const pushed = this.pushedTo.get(k);
    if (pushed === undefined) return 0;
    const { messaging } = this.o.store;
    const batches =
      pushed.instance === instance
        ? pushed.batches.filter((b) => {
            if (messaging.unfinishedOf(seat, b.ids) > 0) return true;
            // Finished by a turn seen: it entered the session. By an ack: see ack().
            const seen = b.ids.some((id) => messaging.delivery(id, seat)?.stage === "handed");
            if (seen) this.hasEntered(k, b.at);
            return false;
          })
        : [];
    if (batches.length === 0) this.pushedTo.delete(k);
    else this.pushedTo.set(k, { ...pushed, batches });
    return batches.length;
  }

  /** A batch pushed at `at` entered the session of the seat `k` (line\0seat). */
  private hasEntered(k: string, at: string): void {
    if (at > (this.entered.get(k) ?? "")) this.entered.set(k, at);
  }

  /**
   * The batch to push to the seat next (4.6, 4.14 `deliver`), if any. Each message's mode from
   * its capabilities (push and take, 4.6 item 4) and the usage limits: now and turn go by push
   * when push can do them (otherwise they are the taker's); passive ones only go along, while
   * the seat is idle and its taker can take them, or its push can have them (4.14: they are the
   * next turn's, and are never pushed on their own). One mode per batch, now before turn,
   * `external` apart, within the batch limit. For a host whose push has the passive ones, those
   * of the other kind go in a batch of their own after it, in the same push (4.6). A number: how
   * long still they wait for more to go along (not when `released`). `urgent`: it holds only what
   * does not wait (4.6), the rest waiting on. `marked`: each message's marker, with its id.
   */
  private nextPush(
    line: string,
    seat: string,
    caps: Capabilities,
    idle: boolean,
    released: boolean,
  ):
    | {
        batch: Batch;
        handed: Handed[];
        senders: string[];
        urgent: boolean;
        marked: [string, string][];
      }
    | number
    | undefined {
    this.o.messages.sync(line);
    const store = this.o.store;
    if (!caps.push.includes("now") && !caps.push.includes("turn")) return undefined;
    // 4.6 item 4: what either path can do. A passive one rides along, if the taker takes those.
    const either = new Set<DeliveryMode>([...caps.push, ...caps.take]);
    const begun = store.begun.has(line, seat);
    const candidates: Candidate[] = [];
    /** Whose messages would wake it, were it not for a limit. */
    const limited = new Set<string>();
    // One answer per sender while the batch is formed (4.6 item 5).
    const cache = newLook();
    for (const row of store.messaging.queueOf(line, seat, ["queued"])) {
      if (this.reserved.has(key(row.messageId, seat))) continue;
      const message = store.getMessage(row.messageId);
      if (message === null) continue;
      // The state was read in this same step, so it is what it is as this goes out.
      const offered = idle ? idleMode(caps, row.ceiling, begun) : currentMode(caps, row.ceiling);
      const mode = usageMode(this.judge, line, seat, row, offered, cache);
      if (wakes(offered) && mode === "passive") limited.add(row.sender);
      if (mode === "hold") continue;
      // now and turn only by push (otherwise they are the taker's).
      if (mode === "passive" ? !either.has("passive") : !caps.push.includes(mode)) continue;
      candidates.push({ row, message, mode });
    }
    const wakeable = candidates.filter((c) => c.mode !== "passive");
    if (wakeable.length === 0) return idle ? this.limitLeft(line, seat, limited) : undefined;
    let going = wakeable;
    let urgent = false;
    if (!released) {
      const left = this.waitLeft(wakeable, idle);
      if (left > 0) {
        going = hurried(wakeable);
        if (going.length === 0) return left;
        urgent = true;
      }
    }
    const options = {
      hostTags: store.messaging.hostTags(),
      truncateBytes: this.o.truncateBytes?.() ?? DEFAULT_TRUNCATE_BYTES,
      // Short ids (4.6, 0037), unique among the seat's line's messages.
      ...shortIds(store, line, seat),
    };
    /** One batch of the first of `from` that fit in `max` bytes of JSON; null when none does. */
    const fill = (from: readonly Candidate[], mode: DeliveryMode, max: number) => {
      const taken: Candidate[] = [];
      const blocks: string[] = [];
      const marked: [string, string][] = [];
      let blocksSize = 0;
      for (const c of from) {
        const block = formatBlock(
          { message: c.message, mode: c.mode, late: c.row.again === 2 },
          { ...options, recipient: seat },
        );
        this.formatted++;
        if (block === null) continue;
        const size = Buffer.byteLength(JSON.stringify(block)) - 2;
        if (batchJsonSize(seat, line, mode, taken.length + 1, blocksSize + size) > max) break;
        taken.push(c);
        blocks.push(block);
        for (const marker of markersIn(block)) marked.push([marker, c.row.messageId]);
        blocksSize += size;
      }
      if (taken.length === 0) return null;
      return {
        taken,
        marked,
        text: joinBlocks(seat, line, blocks, batchKind((taken[0] as Candidate).message)) as string,
        size: batchJsonSize(seat, line, mode, taken.length, blocksSize),
      };
    };
    for (const mode of ["now", "turn"] as const) {
      for (const kind of BATCH_KINDS) {
        const pushable = going.filter((c) => c.mode === mode && batchKind(c.message) === kind);
        if (pushable.length === 0) continue;
        // While idle the passive ones of the same kind go along with what wakes the session
        // (they belong to its next turn); a passive one that does not fit waits for the next.
        const along = idle
          ? candidates.filter((c) => c.mode === "passive" && batchKind(c.message) === kind)
          : [];
        const first = fill([...pushable, ...along], mode, LIMITS.batch);
        if (first === null) continue;
        // 4.6: what may not go in the same batch goes along as one of its own, after it, where
        // nothing takes the passive ones at the turn's start (a hook takes them in batches).
        const others: NonNullable<ReturnType<typeof fill>>[] = [];
        let left = LIMITS.batch - first.size;
        for (const k of idle && caps.push.includes("passive") ? BATCH_KINDS : []) {
          if (k === kind) continue;
          const its = candidates.filter((c) => c.mode === "passive" && batchKind(c.message) === k);
          const other = fill(its, "passive", left - BETWEEN_BATCHES_JSON);
          if (other === null) continue;
          others.push(other);
          left -= other.size + BETWEEN_BATCHES_JSON;
        }
        const current = [...first.taken, ...others.flatMap((o) => o.taken)];
        return {
          batch: {
            ids: current.map((c) => c.row.messageId),
            mode,
            text: [first, ...others].map((o) => o.text).join(BETWEEN_BATCHES),
            shown: shownOf(
              line,
              current.map((c) => c.message),
              options,
            ),
          },
          handed: current.map((c) => ({ messageId: c.row.messageId, seat, mode: c.mode })),
          senders: [
            ...new Set(current.filter((c) => c.mode !== "passive").map((c) => c.row.sender)),
          ],
          urgent,
          marked: [first, ...others].flatMap((o) => o.marked),
        };
      }
    }
    return undefined;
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
    const p = ctx.request.frame;
    // 4.13: no seat any more, its line removed under it: told that once, at its turn's start.
    if (caller.kind === "unclaimed" && p["at"] === "turn_start") {
      const gone = this.o.lineGone?.(ctx.conn) ?? null;
      if (gone !== null) {
        const text = lineGoneBatch(gone.line, gone.seat);
        return new Written({ batches: [{ ids: [], mode: "passive", text }], more: false }, (ok) => {
          if (!this.stopped) gone.written(ok);
        });
      }
    }
    if (caller.kind !== "seat")
      throw new ProtocolError("not_allowed", "only a seat takes from its inbox");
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
    // Not where the hook has just said itself which of them entered (`entered`).
    if (at === "turn_start" && this.o.saysEntered?.(line, seat) !== true) {
      this.turnStarted(line, seat);
    }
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
    if (at === "turn_start") this.o.windows?.turn(line, seat, "taken");
    return new Written({ batches: r.batches, more: r.more }, (ok) => {
      for (const h of r.handed) this.reserved.delete(key(h.messageId, h.seat));
      // Not written: everything stays queued. Written: handed over at that moment (4.14), even
      // if the connection has closed since; what a take hands over is in a turn already.
      if (!ok || this.stopped) return;
      this.handOver(line, r.handed, awaitsAck);
      this.tellArrived(line, seat);
      // The session takes what there is itself: nothing to wait for any more (4.14 "送不进去").
      if (r.handed.length > 0 && this.retrying.has(`${line}\u0000${seat}`)) {
        this.retryNow(`${line}\u0000${seat}`);
        this.pushFor(line, seat);
      }
      if (r.wakes.length > 0) this.usage.wake(line, seat, r.wakes);
    });
  }

  /**
   * `queue.drop` (4.14, #951): a person takes messages out of a seat's queue that have not gone to its
   * session. What has, or is on its way there this moment, stays as it is, and is said to. Which of
   * them went is settled here, all at once: nothing is awaited between looking and taking out.
   */
  private queueDrop(ctx: RequestContext): { dropped: Dropped[]; kept: Kept[] } {
    const { caller, request } = ctx;
    if (caller.kind !== "operator") throw new ProtocolError("not_allowed", "for a person only");
    const { seat, message_ids: ids } = request.frame;
    if (!isName(seat)) throw new ProtocolError("bad_request", "seat must be a seat name");
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > DROP_MAX ||
      !ids.every(isCanonicalUlid)
    ) {
      throw new ProtocolError("bad_request", `message_ids must be 1 to ${DROP_MAX} message ids`);
    }
    const { store, messages } = this.o;
    const { line } = caller;
    const kept: Kept[] = [];
    const rows: Row[] = [];
    const { dropped, told } = store.transaction(() => {
      for (const id of new Set(ids as string[])) {
        const d = store.messaging.delivery(id, seat);
        if (d === null || d.line !== line) kept.push({ id, stage: "gone" });
        else if (this.reserved.has(key(id, seat))) kept.push({ id, stage: "handed" });
        else if (d.stage === "queued" || d.stage === "failed") rows.push(d);
        else kept.push({ id, stage: d.stage === "unconfirmed" ? "unconfirmed" : "handed" });
      }
      const out = messages.takenOut(line, seat, rows);
      store.messaging.dropDeliveries(rows);
      const ts = new Date(this.now()).toISOString();
      for (const { messageId: id } of rows) {
        const m = store.getMessage(id);
        store.appendEvent({
          ...{ ts, type: "expired", line, seat, message_id: id, reason: DROPPED },
          ...(m === null ? {} : { subject: m.subject, from: m.from }),
        });
      }
      return out;
    });
    this.o.takenOut?.(
      line,
      seat,
      rows.map((d) => d.messageId),
    );
    messages.wake(line, told);
    return { dropped, kept };
  }

  /**
   * Marks deliveries handed, with their run log entries. A take's go into the turn starting
   * (turn_start) or the turn they start (idle), so on a host that cannot confirm they are
   * finished at once and never become unconfirmed (4.14).
   */
  private handOver(
    line: string,
    handed: Handed[],
    awaitsAck: boolean,
    atTurnStart: string | null = this.turnAt(),
    busy = false,
    unconfirmed = false,
  ): void {
    if (handed.length === 0) return;
    const store = this.o.store;
    const ts = new Date(this.now()).toISOString();
    store.transaction(() => {
      const changed = store.messaging.markHanded(handed, awaitsAck, atTurnStart, busy);
      if (unconfirmed) store.messaging.markUnconfirmed({ only: changed });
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
          ...urgentFields(m, [store.messaging.delivery(h.messageId, h.seat) ?? {}]),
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
   * the session) or `failed` (it certainly did not; `reason` goes to the run log, and into a notice
   * only when it is one batolin knows). A failed one goes back to the queue; MAX_ATTEMPTS in a row stop it at
   * `failed`, and the seat gets a notice, its sender too. An adapter's `can_retry` with it: only
   * because the session could not take it, so one more round is owed it (tryAgain). An adapter's `unconfirmed`: given to the host, and no telling any
   * more whether it entered the session; marked so, not sent again, its place among the batches
   * not finished free. Only a handed delivery changes (4.14): one in any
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
    if (stage === "unconfirmed" && caller.kind !== "adapter") {
      throw bad("only an adapter acknowledges as unconfirmed");
    }
    if (stage !== "confirmed" && stage !== "failed" && stage !== "unconfirmed") {
      throw bad("stage must be confirmed, failed or unconfirmed");
    }
    const reason = p["reason"];
    if (stage !== "confirmed" && (typeof reason !== "string" || reason === "")) {
      throw bad(`an ack as ${stage} needs a reason`);
    }
    if (reason !== undefined && (typeof reason !== "string" || Buffer.byteLength(reason) > 1024)) {
      throw bad("reason must be a string of at most 1024 bytes");
    }
    const canRetry = p["can_retry"];
    if (canRetry !== undefined && typeof canRetry !== "boolean") {
      throw bad("can_retry must be true or false");
    }
    const store = this.o.store;
    const rows: Row[] = [];
    const unknown: string[] = [];
    // Whose deliveries: the seat's own, or those to the instance the adapter names (4.14).
    let target: { line: string; seat: string };
    /** The instance that could not take them, when the adapter says that is why. */
    let unable: number | null = null;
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
      if (canRetry === true) unable = current.seq;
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
    /** The most attempts a message that goes back to the queue has had. */
    let attempts = 0;
    /** Senders told that theirs stopped. */
    const told: string[] = [];
    const pushed = this.pushedTo.get(`${target.line}\u0000${target.seat}`);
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
          // Which instance it was given to: a later one may hold the seat by the time it is read.
          ...(stage === "unconfirmed" ? { instance: p["instance"] as string } : {}),
        };
        store.appendEvent(event);
        if (stage === "confirmed") {
          store.messaging.setStage(d.messageId, seat, "confirmed");
          const batch = pushed?.batches.find((b) => b.ids.includes(d.messageId));
          if (batch !== undefined) this.hasEntered(`${line}\u0000${seat}`, batch.at);
          continue;
        }
        if (stage === "unconfirmed") {
          store.messaging.markUnconfirmed({ only: [{ messageId: d.messageId, seat }] });
          continue;
        }
        const now = store.messaging.failAttempt(d.messageId, seat, MAX_ATTEMPTS, unable);
        if (now === "queued") {
          requeued.add(`${line}\u0000${seat}`);
          attempts = Math.max(attempts, d.attempts + 1);
          continue;
        }
        const again = unable !== null && d.again !== 2;
        this.o.messages.noticeInTransaction(line, {
          kind: "delivery_failed",
          seat,
          id: d.messageId,
          attempts: MAX_ATTEMPTS,
          again,
        });
        // Its sender, at most twice: that it stopped, then how it ended (stopped again: here; but
        // one that sent it with `notify` is told that by its own notice).
        const sender =
          d.told === 2 ? null : this.o.messages.senderHere(line, d.messageId, seat, again);
        if (sender !== null) {
          this.o.messages.noticeInTransaction(line, {
            kind: "not_delivered",
            seat: sender,
            id: d.messageId,
            recipient: seat,
            reason: isFailureReason(reason) ? reason : null,
            again,
          });
          store.messaging.setTold(d.messageId, seat, d.told === 0 ? 1 : 2);
          told.push(sender);
        }
        requeued.add(`${line}\u0000${seat}`); // the notice is new in the seat's queue
      }
    });
    if (stage === "failed") this.notWoken(target.line, target.seat);
    if (attempts > 0) this.retryLater(target.line, target.seat, attempts);
    for (const k of requeued) {
      const [line, seat] = k.split("\u0000") as [string, string];
      this.queued(line, [seat]);
    }
    this.o.messages.wake(target.line, told);
    this.o.messages.finish?.soon();
    this.o.messages.endedTurns?.soon();
    // An acknowledged batch is no longer pending on the instance: the next may go (4.14).
    if (rows.length > 0) this.pushFor(target.line, target.seat);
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
  // The head as joinBlocks writes it (0037: no seat or line in it; checked there all the same).
  void seat;
  void line;
  const header = `[batolin] ${n === 1 ? "1 message" : `${n} messages`} ${NOTE}`;
  const fixed = Buffer.byteLength(JSON.stringify({ ids: [], mode, text: "" }));
  const ids = n * 28 + (n - 1);
  // header + "\n\n" (escaped: 4) + blocks joined by "\n" (escaped: 2 each)
  return fixed + ids + header.length + 4 + blocks + (n - 1) * 2;
}

/**
 * Of what waits to go in together (oldest first), what goes now (4.6 `urgent`): the urgent ones,
 * and before each what its sender sent the seat earlier in the same mode. Without those, "stop"
 * would arrive before the "do it" it is about. What failed before goes along (4.14 "送不进去").
 */
function hurried(waiting: readonly Candidate[]): Candidate[] {
  const of = (c: Candidate) => `${c.mode} ${c.row.sender}`;
  const last = new Map<string, number>();
  waiting.forEach((c, i) => {
    if (c.row.urgent === true) last.set(of(c), i);
  });
  if (last.size === 0) return [];
  return waiting.filter((c, i) => i <= (last.get(of(c)) ?? -1) || c.row.attempts > 0);
}

/**
 * Between the batches of one push (4.14 `deliver`): an empty line, as a block ends with its line's
 * end; and its size in JSON.
 */
const BETWEEN_BATCHES = "\n";
const BETWEEN_BATCHES_JSON = 2;

/** A batch's size as inbox.take sends it: its JSON encoding (4.14). */
function sizeOf(batch: Batch): number {
  return Buffer.byteLength(JSON.stringify(batch));
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

/** What says whether a waiting message wakes a seat now. */
interface Judge {
  store: Store;
  usage: UsageLimits;
  hours: HoursGate;
}

/** The answers of one look, for each sender one. */
interface Look {
  held: Map<string, boolean>;
  limited: Map<string, LimitName | null>;
}

const newLook = (): Look => ({ held: new Map(), limited: new Map() });

/**
 * 4.6 item 5: `offered` after the usage limits (now and turn go as passive once a tier is used
 * up). The first time a delivery is lowered so, its `limited` entry is written (4.10: once per
 * message and seat, whether or not it is ever handed over). `cache`: one answer per sender.
 */
function usageMode(
  { store, usage, hours }: Judge,
  line: string,
  seat: string,
  row: Row,
  offered: DeliveryMode,
  cache: Look,
): DeliveryMode {
  // Item 6 before the limits: what waits for the hours goes along with nothing either.
  let held = cache.held.get(row.sender);
  if (held === undefined) {
    held = hours.holds(line, seat, row.sender);
    cache.held.set(row.sender, held);
  }
  if (held) return "hold";
  if (!wakes(offered)) return offered;
  let limitedBy = cache.limited.get(row.sender);
  if (limitedBy === undefined) {
    limitedBy = usage.limitedBy(line, seat, row.sender);
    cache.limited.set(row.sender, limitedBy);
  }
  if (limitedBy === null) return offered;
  if (store.messaging.firstLimited(row.messageId, seat)) {
    const m = store.getMessage(row.messageId);
    store.appendEvent({
      ts: new Date(store.usage.now()).toISOString(),
      type: "limited",
      line,
      seat,
      ...(m === null ? {} : { subject: m.subject, from: m.from }),
      message_id: row.messageId,
      mode: "passive",
      limited_by: limitedBy,
    });
  }
  return "passive";
}
