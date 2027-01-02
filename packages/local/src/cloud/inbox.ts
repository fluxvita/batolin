// What the relay sends down to this device (5.10 "中继队列" 下行): msg.deliver, msg.expired and
// msg.rejected, each an item of this device's queue there, numbered within the queue's id.
//
// Items are taken one at a time, in the order they come. Each is made durable here, together
// with the queue position (the cursor, which the next hello hands the relay), and then
// acknowledged with msg.ack: the relay drops what is acknowledged. A delivery some seats here
// refuse is first told to the relay (msg.reject, answered) and only then made durable: the
// sender hears of it that way, not by an item left unacknowledged.
//
// - msg.deliver: when its line_version is not the cached one, the line is pulled first; each
//   recipient seat is judged here (Messages.receiveRelayed: held here, the rules, the window,
//   the queue), and what was delivered before is not delivered again (by id and seat, also
//   across a queue realigned with a new id).
// - msg.expired, msg.rejected: about a message this device sent, told to its sender once per
//   (kind, id, seat).
// - An item at or before the cursor of the same queue id (sent again): acknowledged only.
//
// The items wait in memory, at most MAX_WAITING; the connection gone, they are dropped (the
// relay sends again from the cursor). Work under way when it goes stops at its next step: what
// was already made durable stays, and the next hello's cursor acknowledges it.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { parseEnvelope } from "@fluxvita/batolin-protocol/message.ts";
import { isCanonicalUlid, isName } from "@fluxvita/batolin-protocol/names.ts";
import type { CloudLines } from "../local/store/cloud-lines.ts";
import type { StoredMessage } from "../local/store/store.ts";
import type { ConnectionState } from "./connection.ts";
import { ConnectionLost } from "./connection.ts";
import { type HubOp, NOT_HERE } from "./line-names.ts";

/** The most items waiting in memory; the relay has at most 256 in flight (5.10). */
export const MAX_WAITING = 1024;
/** An item that could not be taken is tried again from this, doubling, up to the most. */
export const RETRY_FIRST_MS = 1_000;
export const RETRY_MAX_MS = 60_000;
/** After this many failures in a row, the connection is made again (the relay replays). */
export const MAX_FAILURES = 5;
/**
 * The connection is made again after this at the least, doubling with each time in a row it
 * was for a failing item (an item taken resets it), up to the most.
 */
export const RECONNECT_FIRST_MS = 5_000;
export const RECONNECT_MAX_MS = 30 * 60_000;

export interface InboxTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_TIMERS: InboxTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

type Refused = { seat: string; reason: string };

export interface CloudInboxOptions {
  lines: Pick<CloudLines, "cursor" | "setCursor" | "noteRelayNotice" | "isJoined">;
  /** Whether this device is leaving a line on the cloud (LeavingLines, 0035). */
  leaving?: (line: string) => boolean;
  /** This device's id on the cloud, or null when not joined. */
  deviceId(): string | null;
  /** A request on the connection (CloudLink.request): rejects with offline when unanswered. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /**
   * Pulls `line` unless cached at `version` (CloudSync.ensureVersion); false when the cache
   * could not be brought there (the item waits).
   */
  ensureVersion(line: string, version: unknown): Promise<boolean>;
  /** Whether this device holds `seat` on `line` (CloudNames.holds). */
  holds(line: string, seat: string): boolean;
  /** One store transaction (Store.transaction). */
  transaction<T>(fn: () => T): T;
  /**
   * Makes the connection again after `afterMs` at the least (CloudLink.reconnectLater): the
   * relay replays from the cursor.
   */
  reconnect(afterMs: number): void;
  log(line: string): void;
  now?: () => number;
  timers?: InboxTimers;
}

/** What the inbox needs of Messages: delivering, recording refusals, telling the sender. */
export interface InboxMessages {
  receiveRelayed(
    message: StoredMessage,
    to: readonly string[],
    acceptedAt: number,
    holds: (seat: string) => boolean,
    also: (refused: readonly Refused[]) => void,
  ): Refused[];
  markRefused(
    message: { id: string; line: string },
    refused: readonly Refused[],
    acceptedAt: number,
    also: () => void,
  ): void;
  relayReport(
    kind: "expired" | "rejected",
    messageId: string,
    seats: readonly string[],
    reason: string | null,
  ): { line: string; seats: string[] } | null;
  wake(line: string, seats: readonly string[]): void;
}

interface Position {
  id: string;
  seq: number;
}

export class CloudInbox {
  private readonly o: CloudInboxOptions;
  private readonly now: () => number;
  private waiting: Record<string, unknown>[] = [];
  /** Moves on with every connection and disconnection: work of an older one stops. */
  private epoch = 0;
  /** The epoch whose items are being taken, or null. */
  private takingFor: number | null = null;
  private messagesNow: InboxMessages | null = null;
  private failures = 0;
  /** Times in a row the connection was made again for failing items (across connections). */
  private giveUps = 0;
  private retry: unknown = null;
  private readonly timers: InboxTimers;

  constructor(o: CloudInboxOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? REAL_TIMERS;
  }

  /** As a CloudHandler: a new connection; whatever waited is the old one's. */
  hello(): void {
    this.reset();
  }

  /** As a CloudHandler: no connection, nothing waits. */
  state(state: ConnectionState): void {
    if (state !== "connected") this.reset();
  }

  /** As a CloudHandler: the relay's items (no stream) are this one's. */
  event(f: Record<string, unknown>): boolean {
    const kind = f["event"];
    if (f["stream"] !== undefined) return false;
    if (kind !== "msg.deliver" && kind !== "msg.expired" && kind !== "msg.rejected") return false;
    if (this.waiting.length >= MAX_WAITING) {
      // Dropping one would let the cursor pass it: the whole connection is dropped instead,
      // and the relay replays from the cursor.
      this.o.log(`cloud: over ${MAX_WAITING} relay items waiting; connecting again`);
      this.giveUp();
      return true;
    }
    this.waiting.push(f);
    void this.take();
    return true;
  }

  /** Set once Messages is made (the local process): until then nothing is taken. */
  get messages(): InboxMessages | null {
    return this.messagesNow;
  }

  set messages(m: InboxMessages | null) {
    this.messagesNow = m;
    // What came meanwhile is taken now.
    if (m !== null) void this.take();
  }

  private reset(): void {
    this.epoch++;
    this.waiting = [];
    this.failures = 0;
    if (this.retry !== null) this.timers.clearTimeout(this.retry);
    this.retry = null;
  }

  /**
   * The connection made again: what waits is dropped, the relay replays from the cursor. Later
   * each time in a row (an item that always fails does not make the connection loop).
   */
  private giveUp(): void {
    this.reset();
    const afterMs = Math.min(RECONNECT_FIRST_MS * 2 ** this.giveUps, RECONNECT_MAX_MS);
    this.giveUps++;
    try {
      this.o.reconnect(afterMs);
    } catch (err) {
      this.o.log(`cloud: connecting again failed: ${String(err)}`);
    }
  }

  /**
   * Takes the items in order. One not taken (the relay did not answer its msg.reject, a pull
   * failed, the store failed) stays first and is tried again, backing off; nothing after it is
   * taken before it (5.10: acknowledgements are contiguous). After MAX_FAILURES in a row the
   * connection is made again.
   */
  private async take(): Promise<void> {
    const epoch = this.epoch;
    if (this.takingFor === epoch || this.retry !== null) return;
    this.takingFor = epoch;
    try {
      while (this.waiting.length > 0 && this.epoch === epoch && this.messagesNow !== null) {
        const f = this.waiting[0] as Record<string, unknown>;
        let done = false;
        try {
          done = await this.one(f, epoch);
        } catch (err) {
          this.o.log(`cloud: taking a relay item failed: ${String(err)}`);
        }
        if (this.epoch !== epoch) return;
        if (!done) {
          this.failed(epoch);
          return;
        }
        this.waiting.shift();
        this.failures = 0;
        this.giveUps = 0;
      }
    } finally {
      if (this.takingFor === epoch) this.takingFor = null;
    }
  }

  private failed(epoch: number): void {
    this.failures++;
    if (this.failures >= MAX_FAILURES) {
      this.o.log(`cloud: a relay item failed ${this.failures} times; connecting again`);
      this.giveUp();
      return;
    }
    const delay = Math.min(RETRY_FIRST_MS * 2 ** (this.failures - 1), RETRY_MAX_MS);
    this.retry = this.timers.setTimeout(() => {
      this.retry = null;
      if (this.epoch === epoch) void this.take();
    }, delay);
  }

  /** One item; false when taking stops (the connection gone, or the relay not answering). */
  private async one(f: Record<string, unknown>, epoch: number): Promise<boolean> {
    const device = this.o.deviceId();
    const q = position(f["queue"]);
    if (this.messagesNow === null) return false;
    if (device === null || q === null) {
      this.o.log(`cloud: a relay item without a queue position; ignored`);
      return true;
    }
    const cur = this.o.lines.cursor(device);
    if (cur !== null && cur.id === q.id && q.seq <= cur.seq) {
      await this.ack(q);
      return true;
    }
    const move = () => this.o.lines.setCursor(device, q.id, q.seq);
    if (f["event"] === "msg.deliver") {
      const done = await this.deliver(f, move, epoch);
      if (!done) return false;
    } else {
      this.notice(f, move);
    }
    if (this.epoch !== epoch) return false;
    await this.ack(q);
    return true;
  }

  private async deliver(
    f: Record<string, unknown>,
    move: () => void,
    epoch: number,
  ): Promise<boolean> {
    const to = Array.isArray(f["to"])
      ? f["to"].filter((s): s is string => typeof s === "string")
      : [];
    const parsed = envelope(f["envelope"]);
    // Its name there is another line's here (0043): never stored as that one's.
    const nowhere = f[NOT_HERE] === true;
    if (!parsed.ok || nowhere || !this.o.lines.isJoined(parsed.message.line)) {
      // The relay's check is the boundary; this one, a guardrail (5.10): what is malformed, or
      // for a line not taken part in, is refused (the sender hears of it), never stored.
      // A line this device is leaving (0035): not_joined, whatever line of that name is here.
      const reason = parsed.ok
        ? nowhere || this.o.leaving?.(parsed.message.line) === true
          ? "not_joined"
          : "not_allowed"
        : parsed.reason;
      const id = parsed.ok ? parsed.message.id : parsed.id;
      this.o.log(
        `cloud: a msg.deliver refused here: ${parsed.ok ? "not taken part in" : parsed.why}`,
      );
      // Refused only by a message id and seats the relay can take (a canonical ULID, names):
      // anything else would never be answered and hold up the rest; it is passed over.
      if (id !== null && isCanonicalUlid(id)) {
        for (const seat of to.filter((s) => isName(s))) {
          const answered = await this.reject(id, { seat, reason });
          if (!answered || this.epoch !== epoch) return false;
        }
      }
      this.o.transaction(move);
      return true;
    }
    const message = parsed.message;
    if (f["line_version"] !== undefined) {
      // 5.10: judged by the new rules: a cache that could not be pulled judges nothing.
      const pulled = await this.o.ensureVersion(message.line, f["line_version"]);
      if (this.epoch !== epoch || !pulled) return false;
    }
    const at = Date.parse(typeof f["accepted_at"] === "string" ? f["accepted_at"] : "");
    const acceptedAt = Number.isFinite(at) ? at : this.now();
    const holds = (seat: string) => this.o.holds(message.line, seat);
    const messages = this.messages as InboxMessages;
    const refused = messages.receiveRelayed(message, to, acceptedAt, holds, (r) => {
      if (r.length === 0) move();
    });
    if (refused.length === 0) return true;
    for (const r of refused) {
      const answered = await this.reject(message.id, r);
      if (!answered || this.epoch !== epoch) return false;
      // Recorded as soon as the relay has it (the sender is told): tried again, this seat is
      // refused again with the same reason, never judged afresh (5.10).
      messages.markRefused(message, [r], acceptedAt, () => {});
    }
    this.o.transaction(move);
    return true;
  }

  /** msg.reject (5.10): true once the relay has it (ok; not_owner: nothing to tell). */
  private async reject(messageId: string, r: Refused): Promise<boolean> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request("msg.reject", {
        message_id: messageId,
        seat: r.seat,
        reason: r.reason,
      });
    } catch (err) {
      if (
        err instanceof ConnectionLost ||
        (err instanceof ProtocolError && err.code === "offline")
      ) {
        return false;
      }
      throw err;
    }
    if (reply["ok"] === true) return true;
    const code = ((reply["error"] ?? {}) as Record<string, unknown>)["code"];
    if (code === "not_owner") return true;
    this.o.log(`cloud: msg.reject of ${messageId} for ${r.seat} refused: ${String(code)}`);
    return false;
  }

  /** msg.expired, msg.rejected: told once per (kind, id, seat), with the cursor. */
  private notice(f: Record<string, unknown>, move: () => void): void {
    const kind = f["event"] === "msg.expired" ? "expired" : "rejected";
    const id = f["message_id"];
    const seats =
      kind === "expired"
        ? Array.isArray(f["seats"])
          ? f["seats"].filter((s): s is string => typeof s === "string")
          : []
        : typeof f["seat"] === "string"
          ? [f["seat"]]
          : [];
    const reason = typeof f["reason"] === "string" ? f["reason"] : null;
    if (typeof id !== "string") {
      this.o.transaction(move);
      return;
    }
    // An expiry naming no seats is noted once for the message as a whole ("").
    const keys = seats.length === 0 && kind === "expired" ? [""] : seats;
    // Noted as told, reported (run log, notice) and the cursor moved in one transaction.
    const woken = this.o.transaction(() => {
      const told = keys.filter((s) => this.o.lines.noteRelayNotice(kind, id, s, this.now()));
      const report =
        told.length > 0
          ? (this.messages?.relayReport(
              kind,
              id,
              told.filter((s) => s !== ""),
              reason,
            ) ?? null)
          : null;
      move();
      return report;
    });
    if (woken !== null) this.messages?.wake(woken.line, woken.seats);
  }

  private async ack(q: Position): Promise<void> {
    try {
      await this.o.request("msg.ack", { queue: { id: q.id, seq: q.seq } });
    } catch {
      // Gone with the connection: the next hello's queue acknowledges it.
    }
  }
}

function position(v: unknown): Position | null {
  const o = v as Record<string, unknown> | null;
  if (o === null || typeof o !== "object") return null;
  const id = o["id"];
  const seq = o["seq"];
  if (typeof id !== "string" || typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
    return null;
  }
  return { id, seq };
}

/**
 * The envelope checked as the relay checks it (parseEnvelope), as a message to store; or why
 * not (with its id when it has a string one, to refuse it by).
 */
function envelope(
  v: unknown,
):
  | { ok: true; message: StoredMessage }
  | { ok: false; reason: string; why: string; id: string | null } {
  const e = (typeof v === "object" && v !== null && !Array.isArray(v) ? v : {}) as Record<
    string,
    unknown
  >;
  try {
    const env = parseEnvelope(e);
    return {
      ok: true,
      message: {
        id: env.id,
        line: env.line,
        ts: env.ts,
        subject: env.subject,
        from: env.from,
        origin: env.origin,
        deliver: env.deliver,
        reply_to: env.reply_to,
        refs: env.refs,
        body: env.body,
        sig: env.sig,
        ...(env.urgent === undefined ? {} : { urgent: env.urgent }),
        ...(env.mark === undefined ? {} : { mark: env.mark }),
        ...(env.author === undefined ? {} : { author: env.author }),
        ...(env.dedup_key === undefined ? {} : { dedup_key: env.dedup_key }),
        ...(env.parts === undefined ? {} : { parts: env.parts }),
        ...(env.also_to === undefined ? {} : { also_to: env.also_to }),
        ...(e["redelivered"] === true ? { redelivered: true } : {}),
      },
    };
  } catch (err) {
    if (!(err instanceof ProtocolError)) throw err;
    const id = typeof e["id"] === "string" && e["id"].length <= 64 ? e["id"] : null;
    return {
      ok: false,
      reason: err.code === "body_too_large" ? "body_too_large" : "bad_request",
      why: err.message,
      id,
    };
  }
}
