// Subscriptions on the lines this device takes part in on the cloud (5.0, 5.10 sub.add,
// sub.remove, "重连之后的顺序" step 4): the control plane's table is the authority.
//
// - The table a line works by is the cached snapshot's subscriptions, then the changes the
//   cloud answered that no pull begun after the answer has brought yet (kept in memory, by
//   device and line, as the names' answers are), then the changes queued while offline. (A
//   restart before that pull loses an answered change from the table until the next pull:
//   offline in that gap, delivering here by the cache misses it, as for names.)
// - A change is sent at once when connected and nothing is queued for its line: what the cloud
//   refuses is the caller's error. Offline (not connected, or no reply), it is queued and
//   counts as made (5.10: subscription changes do not answer offline); so is one made while
//   changes are still queued for its line, to keep their order.
// - After each hello, once the names are done (step 3), the queue is sent in order (step 4);
//   so it is for lines joined while connected, once pulled. A change the cloud refuses is
//   taken off the queue and reported (onRefused: a `subscription` run log entry and a
//   subscription_rejected notice to the seat); offline stops it until the next hello.
// - A change of a seat here whose name is not registered there yet waits in the queue for it (a
//   line joined with seats on it, 5.0), whatever the others' do.
// - A static subscription (from the rules, as the control plane marks it) is not changed by a
//   queued or answered change: it is the rules'.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { matches } from "@fluxvita/batolin-protocol/subjects.ts";
import type {
  CachedSubscription,
  CloudLines,
  QueuedSubChange,
  SubChange,
} from "../local/store/cloud-lines.ts";
import type { Store } from "../local/store/store.ts";
import { ConnectionLost } from "./connection.ts";
import type { Upstream } from "./deployment.ts";
import type { HubOp } from "./line-names.ts";

export interface CloudSubsOptions {
  /** What this device is joined to, as a person is told (deployment.ts); absent: the cloud. */
  upstream?: () => Upstream;
  lines: CloudLines;
  /** This device's id on the cloud (cloud.json's device_id), or null when not joined. */
  deviceId(): string | null;
  /** A request on the connection (CloudLink.request): rejects with offline when unanswered. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /**
   * Whether `seat` is a seat here whose name is not registered there yet (5.0): its changes stay
   * queued until it is (sent before, the control plane refuses them, not_owner, and they are
   * lost). Absent: none.
   */
  unregistered?(line: string, seat: string): boolean;
  log(line: string): void;
}

/** What a change came to: made (the cloud saying it is a static one: "static"), or queued. */
export type ChangeResult = "done" | "static" | "queued";

export class CloudSubs {
  private readonly o: CloudSubsOptions;
  /**
   * Changes the cloud answered, not yet pulled, in the order answered, by device and line,
   * each with the last pull begun when it was answered (CloudLines.lastPullBegun).
   */
  private readonly answered = new Map<
    string,
    { change: SubChange; mark: number; static: boolean }[]
  >();
  /** The queued changes (seq) that came along with a line joined, not answered yet. */
  private readonly brought = new Set<number>();
  private running: Promise<void> | null = null;
  /** The table of `line` may have changed (a change answered, queued, dropped, forgotten). */
  onChanged: (line: string) => void = () => {};
  /** A queued change the cloud refused (step 4), with its code. */
  onRefused: (line: string, change: SubChange, code: string) => void = () => {};

  constructor(o: CloudSubsOptions) {
    this.o = o;
  }

  /** Whether `line` is one this device takes part in on the cloud. */
  isJoined(line: string): boolean {
    return this.o.lines.isJoined(line);
  }

  /** The subscriptions `line` works by; empty when it is not taken part in. */
  table(line: string): CachedSubscription[] {
    const cached = this.o.lines.get(line);
    if (cached === null) return [];
    let table = cached.subscriptions;
    for (const a of this.standing(line)) table = apply(table, a.change, a.static);
    for (const q of this.o.lines.queued(line)) table = apply(table, q);
    return table;
  }

  /**
   * What is queued for `lines` came along with them, just joined (5.0): until each is answered,
   * its seat is one `unreached` gives. A change queued while offline is not such a one.
   */
  bring(lines: readonly string[]): void {
    for (const line of lines) for (const q of this.o.lines.queued(line)) this.brought.add(q.seq);
  }

  /** As bring, at a hello: what still waits for its seat's name from a join before it. */
  bringWaiting(): void {
    for (const q of this.o.lines.queued()) {
      if (this.o.unregistered?.(q.line, q.seat) === true) this.brought.add(q.seq);
    }
  }

  /**
   * The seats here that subscribe to `subject` on `line`, just joined, and that the relay does
   * not reach by it yet (5.0): their name is on its way (`pending`; the rules' subscriptions
   * count too), or it is in (`holds`) and what came along is not answered yet.
   */
  unreached(
    line: string,
    subject: string,
    pending: (seat: string) => boolean,
    holds: (seat: string) => boolean,
  ): string[] {
    const seats = new Set<string>();
    for (const s of this.table(line)) {
      if (matches(s.subject, subject) && pending(s.seat)) seats.add(s.seat);
    }
    // Off the queue only once answered (flushOnce).
    for (const q of this.o.lines.queued(line)) {
      if (!this.brought.has(q.seq) || q.action !== "add") continue;
      if (matches(q.subject, subject) && holds(q.seat)) seats.add(q.seat);
    }
    return [...seats];
  }

  /** sub.add or sub.remove of a seat of this device on `line`, made or queued. */
  async change(line: string, change: SubChange): Promise<ChangeResult> {
    // Behind what is queued for the seat: after it, in order (another seat's, waiting for its
    // name, does not hold this one's back). Its own name not there yet: queued too.
    const waiting = this.o.unregistered?.(line, change.seat) === true;
    const before = this.o.lines.queued(line).filter((q) => q.seat === change.seat);
    if (waiting || before.length > 0) {
      this.enqueue(line, change);
      // Made while the seat's others that came along wait: one of them.
      if (waiting || before.some((q) => this.brought.has(q.seq))) {
        const last = this.o.lines.queued(line).findLast((q) => q.seat === change.seat);
        if (last !== undefined) this.brought.add(last.seq);
      }
      return "queued";
    }
    const reply = await this.send(line, change);
    if (reply === "offline") {
      this.enqueue(line, change);
      return "queued";
    }
    if (reply.ok) {
      this.note(line, change, reply.static);
      return reply.static ? "static" : "done";
    }
    throw refusal(change, reply.code, reply.message, this.o.upstream?.());
  }

  /**
   * Step 4 (5.10): sends the queued changes in order, until none is left (one queued
   * meanwhile goes in the same run) or offline stops it; one run at a time (asked meanwhile,
   * the run going is the answer). A change sent before whose reply never came (offline with
   * `sent`) is sent again: the cloud may have made it already, and making it again comes to
   * the same (sub.add and sub.remove set the subscription whole, 5.10).
   */
  flush(): Promise<void> {
    if (this.running !== null) return this.running;
    let started!: () => void;
    const gate = new Promise<void>((r) => {
      started = r;
    });
    const run = (async () => {
      await gate;
      try {
        await this.flushOnce();
      } finally {
        this.running = null;
      }
    })();
    this.running = run;
    started();
    return run;
  }

  /** A seat's name is no longer this device's on `line`: its changes are nothing to send. */
  forgetSeat(line: string, seat: string): void {
    this.o.lines.dequeueSeat(line, seat);
    this.changed(line);
    const list = this.answered.get(this.key(line));
    if (list !== undefined) {
      this.answered.set(
        this.key(line),
        list.filter((a) => a.change.seat !== seat),
      );
    }
  }

  /**
   * Queues a change of a line still taken part in. One left meanwhile (while the cloud did not
   * answer) is not queued: what was queued for the line went with it, this goes too.
   */
  private enqueue(line: string, change: SubChange): void {
    if (!this.o.lines.isJoined(line)) return;
    this.o.lines.enqueue(line, change);
    this.changed(line);
  }

  private changed(line: string): void {
    try {
      this.onChanged(line);
    } catch (err) {
      this.o.log(`cloud: telling of a subscription change failed: ${String(err)}`);
    }
  }

  private async flushOnce(): Promise<void> {
    for (;;) {
      const next: QueuedSubChange | undefined = this.o.lines
        .queued()
        .find((q) => this.o.unregistered?.(q.line, q.seat) !== true);
      if (next === undefined) return;
      const reply = await this.send(next.line, next);
      if (reply === "offline") return;
      if (reply.ok) {
        // Answered: over the cache until pulled, and off the queue (in that order, so the
        // table never misses it).
        this.note(next.line, next, reply.static);
        this.o.lines.dequeue(next.seq);
        this.brought.delete(next.seq);
        continue;
      }
      this.o.lines.dequeue(next.seq);
      this.brought.delete(next.seq);
      this.changed(next.line);
      this.o.log(
        `cloud: queued sub.${next.action} of ${next.subject} for seat ${next.seat} on line ` +
          `${next.line} refused: ${reply.code}`,
      );
      try {
        const { action, seat, subject, fallback } = next;
        this.onRefused(next.line, { action, seat, subject, fallback }, reply.code);
      } catch (err) {
        this.o.log(`cloud: reporting a refused subscription change failed: ${String(err)}`);
      }
    }
  }

  private async send(
    line: string,
    c: SubChange,
  ): Promise<
    "offline" | { ok: true; static: boolean } | { ok: false; code: string; message: string }
  > {
    const params: Record<string, unknown> = { line, seat: c.seat, subject: c.subject };
    if (c.action === "add") params["fallback"] = c.fallback;
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request(`sub.${c.action}`, params);
    } catch (err) {
      if (
        err instanceof ConnectionLost ||
        (err instanceof ProtocolError && err.code === "offline")
      ) {
        return "offline";
      }
      throw err;
    }
    if (reply["ok"] === true) {
      // sub.add of one the rules have: the cloud says so (static: true, 4.15).
      const result = (reply["result"] ?? {}) as Record<string, unknown>;
      return { ok: true, static: c.action === "add" && result["static"] === true };
    }
    const error = (reply["error"] ?? {}) as Record<string, unknown>;
    const code = typeof error["code"] === "string" ? error["code"] : "internal";
    const message = typeof error["message"] === "string" ? error["message"] : code;
    return { ok: false, code, message };
  }

  /** Answered changes of `line` that no pull begun since has brought. */
  private standing(line: string): { change: SubChange; mark: number; static: boolean }[] {
    const list = this.answered.get(this.key(line));
    if (list === undefined) return [];
    const kept = list.filter((a) => !this.o.lines.pulledSince(line, a.mark));
    if (kept.length !== list.length) this.answered.set(this.key(line), kept);
    return kept;
  }

  private note(line: string, change: SubChange, isStatic: boolean): void {
    const list = this.standing(line);
    list.push({
      static: isStatic,
      change: {
        action: change.action,
        seat: change.seat,
        subject: change.subject,
        fallback: change.fallback,
      },
      mark: this.o.lines.lastPullBegun(),
    });
    this.answered.set(this.key(line), list);
    this.changed(line);
  }

  private key(line: string): string {
    return `${this.o.deviceId()}\0${line}`;
  }
}

/**
 * The table with a change made: a static subscription stays as the rules have it; one the
 * cloud answered as static (rules newer than the cache) goes in as static.
 */
function apply(table: CachedSubscription[], c: SubChange, isStatic = false): CachedSubscription[] {
  const same = (s: CachedSubscription) => s.seat === c.seat && s.subject === c.subject;
  if (table.some((s) => same(s) && s.static)) return table;
  const out = table.filter((s) => !same(s));
  if (c.action === "add") {
    out.push({ seat: c.seat, subject: c.subject, fallback: c.fallback, static: isStatic });
  }
  return out;
}

/**
 * The cloud's refusal of a change made at once, as the local protocol's error: not_allowed
 * and bad_request as they are; not_owner (the seat is not this device's on the cloud) as
 * not_allowed; anything else internal, with the cloud's code.
 */
function refusal(
  c: SubChange,
  code: string,
  message: string,
  upstream: Upstream = "the cloud",
): ProtocolError {
  if (code === "not_allowed" || code === "bad_request") return new ProtocolError(code, message);
  if (code === "not_owner") {
    return new ProtocolError(
      "not_allowed",
      `seat ${c.seat} is not this device's on ${upstream}: ${message}`,
    );
  }
  return new ProtocolError("internal", `${upstream} refused sub.${c.action}: ${code}: ${message}`, {
    cloud_code: code,
  });
}

/**
 * Lines newly taken part in (5.0 "第一次参加一条 line"): their dynamic subscriptions here
 * become requests to the control plane, queued (sent at step 4, or at once when joined while
 * connected; a refused one reported to its seat), and the local table keeps none for them.
 * Adopting a line again finds none: it is also done at each hello, for a line joined before a
 * crash in between, or by an older version.
 */
export function adoptLocalSubscriptions(store: Store, lines: readonly string[]): void {
  store.transaction(() => {
    for (const line of lines) {
      for (const s of store.messaging.subscriptions(line)) {
        if (s.static) continue;
        store.cloudLines.enqueue(line, {
          action: "add",
          seat: s.seat,
          subject: s.subject,
          fallback: s.fallback,
        });
      }
      // The static ones stay: the rules file's, in effect again once the line is left (5.0).
      store.messaging.clearDynamic(line);
    }
  });
}

/**
 * Lines about to be left (4.13 `device lines remove`): what the seats of this device subscribe to
 * on them goes back to the local table, for the line only here that each is from now on. Of a
 * name this device holds there, the table's; of one still waiting for its name, or refused it
 * (another device's by that name may be in the table), only what is queued here. The rules' own
 * (static) stay behind; the local rules are judged by Messages.lineLeft, which takes away what
 * they do not allow and tells the seat.
 */
export function keepSubscriptions(
  store: Store,
  subs: Pick<CloudSubs, "table">,
  holds: (line: string, seat: string) => boolean,
  lines: readonly string[],
): void {
  store.transaction(() => {
    // Another hub joined: this device's id is another by now, the cache's owner is the one then.
    for (const line of lines) {
      const owner = store.cloudLines.ownerDeviceOn(line);
      const names = store.cloudLines.get(line)?.names ?? [];
      const held = (seat: string) =>
        holds(line, seat) ||
        (owner !== null &&
          names.some((n) => n.kind === "seat" && n.name === seat && n.device === owner));
      let mine = subs.table(line).filter((s) => held(s.seat));
      for (const q of store.cloudLines.queued(line)) if (!held(q.seat)) mine = apply(mine, q);
      for (const s of mine) {
        if (s.static || store.identities.seat(line, s.seat) === null) continue;
        store.messaging.putSubscription(line, s.seat, s.subject, s.fallback);
      }
    }
  });
}
