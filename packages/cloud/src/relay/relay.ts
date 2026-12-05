// The relay (5.3, 5.10 "中继队列"): it takes a device's messages (msg.send), decides which seats
// get them and which devices hold those seats, and keeps a queue per device of what is to be
// pushed down. It works on relay.db and reads lines, rules, names and subscriptions only through
// ControlView (decision 0009). Called in process by the connection layer with a caller already
// identified; transport and authentication are not here.
//
// The checks done here on a device's message (the envelope, taking part in the line, owning the
// name, the holder number, the rules, the users) are boundaries (section 8): a compromised device
// is held by them. The recipient device checks again; that is a guardrail.

import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@batolin/protocol/errors.ts";
import { type MessageFields, messageFields } from "@batolin/protocol/message.ts";
import { isCanonicalUlid, isName } from "@batolin/protocol/names.ts";
import { limitsFor, mayPublishByRules, type Rules, route } from "@batolin/protocol/rules.ts";
import { parseSubject } from "@batolin/protocol/subjects.ts";
import type { Caller, ControlView, LineSnapshot, NameRecord } from "../control/plane.ts";

/** Why a message is refused for good (5.10 `msg.send`, `accepted: false`). */
export type SendRefusal =
  | "not_owner"
  | "stale_holder"
  | "not_allowed"
  | "not_joined"
  | "expired"
  | "body_too_large"
  | "bad_request"
  | "queue_full"
  | "duplicate_id";

/** A `msg.send` reply (5.10). A temporary failure is thrown instead (an `ok: false` reply). */
export type SendResult =
  | { accepted: true; limited?: string[] }
  | { accepted: false; reason: SendRefusal; message?: string };

/** The envelope as the relay passes it on: only the fields 4.14 defines (5.10). */
export interface Envelope extends MessageFields {
  id: string;
  line: string;
  ts: string;
  from: { kind: "seat"; name: string; instance: string } | { kind: "source"; name: string };
  origin: "session" | "external";
  sig: string | null;
}

/** A `msg.deliver` item's payload: the envelope and the seats on that device it is for. */
export interface DeliverPayload {
  envelope: Envelope;
  to: string[];
}

export interface RelayOptions {
  db: DatabaseSync;
  view: ControlView;
  now?: () => number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** An instance is `<holder>.<local sequence>` (4.14, 5.4). */
const INSTANCE = /^([1-9]\d*)\.(\d+)$/;
/** An RFC 3339 date and time. */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const ENCODER = new TextEncoder();
const byteSize = (value: unknown) => ENCODER.encode(JSON.stringify(value)).length;

/** A message refused for good, before anything is written. */
class Refused extends Error {
  readonly reason: SendRefusal;
  constructor(reason: SendRefusal, message: string) {
    super(message);
    this.reason = reason;
  }
}

export class Relay {
  private readonly db: DatabaseSync;
  private readonly view: ControlView;
  private readonly now: () => number;

  constructor(o: RelayOptions) {
    this.db = o.db;
    this.view = o.view;
    this.now = o.now ?? Date.now;
  }

  // ---- msg.send (5.10 上行) ----

  /**
   * `msg.send`: checks the envelope and the sender, works out the recipient seats and the
   * devices holding them, and queues one `msg.deliver` per device; the queue items and the
   * dedup record are written in one transaction, before the reply (4.6). The same device
   * sending the same `id` again gets the first reply; another device, `duplicate_id`.
   */
  send(c: Caller, raw: unknown): SendResult {
    const p = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<
      string,
      unknown
    >;
    const id = p["id"];
    if (!isCanonicalUlid(id)) return refusal("bad_request", "id must be a ULID in canonical form");
    let result: SendResult = { accepted: false, reason: "bad_request" };
    this.tx(() => {
      const had = this.db
        .prepare("SELECT sender_device, result FROM accepted WHERE id = ?")
        .get(id) as { sender_device: string; result: string } | undefined;
      if (had !== undefined) {
        result =
          had.sender_device === c.device
            ? (JSON.parse(had.result) as SendResult)
            : refusal("duplicate_id", "another device already used this id");
        return;
      }
      const at = this.now();
      try {
        const env = envelopeOf(p, id);
        result = this.accept(c, env, at);
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        result = refusal(err.reason, err.message);
      }
      const line = typeof p["line"] === "string" ? p["line"] : "";
      this.db
        .prepare(
          "INSERT INTO accepted (sender_device, id, line, result, accepted_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(c.device, id, line, JSON.stringify(result), iso(at));
    });
    return result;
  }

  /** The checks after the envelope's, and the queueing (inside the transaction). */
  private accept(c: Caller, env: Envelope, at: number): SendResult {
    const snap = this.view.snapshot(env.line);
    if (snap === null || !this.view.devicesOf(env.line).includes(c.device)) {
      throw new Refused("not_joined", `not taking part in ${env.line}`);
    }
    if (Date.parse(env.ts) + snap.retention_days * DAY_MS < at) {
      throw new Refused("expired", `older than the line's ${snap.retention_days} days`);
    }
    const own = snap.names.find((n) => n.name === env.from.name);
    if (own === undefined || own.kind !== env.from.kind || own.device !== c.device) {
      throw new Refused("not_owner", `${env.from.name} is not this device's ${env.from.kind}`);
    }
    if (env.from.kind === "seat") {
      const holder = Number((INSTANCE.exec(env.from.instance) as RegExpExecArray)[1]);
      if (holder !== own.holder) {
        throw new Refused("stale_holder", `holder ${holder} is not the current ${own.holder}`);
      }
    }
    const verdict = mayPublishByRules(
      snap.rules,
      { kind: env.from.kind, name: env.from.name },
      env.subject,
    );
    if (!verdict.ok) throw new Refused("not_allowed", verdict.reason);
    const seats = this.recipients(c, snap, env);
    const bytes = byteSize(env);
    // The sender as the queue limits count it: this holder of the name, so that a later holder
    // does not start with an earlier one's share.
    const sender = `${env.from.name}#${own.holder}`;
    const limited: string[] = [];
    const room = seats.filter((s) => {
      const full = this.queueFull(snap.rules, env.line, s.name, sender);
      if (full) limited.push(s.name);
      return !full;
    });
    if (seats.length > 0 && room.length === 0) {
      throw new Refused("queue_full", `the queue of ${limited.join(", ")} is full`);
    }
    this.enqueue(c, snap, env, room, sender, bytes, at);
    return limited.length > 0 ? { accepted: true, limited } : { accepted: true };
  }

  /**
   * The seats a message goes to (5.3, 4.10): `seat.<x>`'s holder; a Thread's subscribers by the
   * subscription table (fallback included), never the publishing seat itself (its own message
   * is not delivered to it; another seat on the sending device is). Another user's seats are
   * not reached (6.2: nothing is opened across users before step 5), and whether a message
   * matched a normal subscription is worked out among this user's subscriptions only (6.2), so
   * another user's subscription cannot take a fallback's message away. `seat.<x>` not
   * registered, or another user's: not_allowed, without telling which; the sender's own seat:
   * nowhere, as the local process does.
   */
  private recipients(c: Caller, snap: LineSnapshot, env: Envelope): NameRecord[] {
    const seatOf = (name: string) => snap.names.find((n) => n.kind === "seat" && n.name === name);
    const sameUser = (n: NameRecord | undefined) =>
      n !== undefined && this.view.deviceInfo(n.device)?.user === c.user;
    const publisher = env.from.kind === "seat" ? env.from.name : null;
    const parsed = parseSubject(env.subject);
    if (parsed.ok && parsed.value.kind === "seat") {
      const to = seatOf(parsed.value.seat);
      if (to === undefined || !sameUser(to)) {
        throw new Refused("not_allowed", `no seat ${parsed.value.seat} this sender may reach`);
      }
      return to.name === publisher ? [] : [to];
    }
    const ours = snap.subscriptions.filter((s) => sameUser(seatOf(s.seat)));
    return route(snap.rules, env.subject, ours, publisher)
      .filter((name) => name !== publisher)
      .map(seatOf)
      .filter((n): n is NameRecord => n !== undefined);
  }

  /**
   * Whether `seat`'s queue here is full for `sender` (4.10, as the local process does it): the
   * queue already is at its count or byte limit, or the sender already holds half of either.
   * What counts is every unacknowledged `msg.deliver` for the seat; bytes are the envelope's.
   */
  private queueFull(rules: Rules, line: string, seat: string, sender: string): boolean {
    const limits = limitsFor(rules, seat);
    const use = this.db
      .prepare(
        `SELECT count(*) AS n, coalesce(sum(bytes), 0) AS b,
                coalesce(sum(sender = ?), 0) AS sn, coalesce(sum(CASE WHEN sender = ? THEN bytes END), 0) AS sb
         FROM item_seats WHERE line = ? AND seat = ?`,
      )
      .get(sender, sender, line, seat) as { n: number; b: number; sn: number; sb: number };
    return (
      Number(use.n) >= limits.queue_messages ||
      Number(use.b) >= limits.queue_bytes ||
      Number(use.sn) >= limits.queue_messages / 2 ||
      Number(use.sb) >= limits.queue_bytes / 2
    );
  }

  /** One `msg.deliver` per device holding some of `seats` (inside the transaction). */
  private enqueue(
    c: Caller,
    snap: LineSnapshot,
    env: Envelope,
    seats: NameRecord[],
    sender: string,
    bytes: number,
    at: number,
  ): void {
    const byDevice = new Map<string, NameRecord[]>();
    for (const s of seats) byDevice.set(s.device, [...(byDevice.get(s.device) ?? []), s]);
    const expires = iso(at + snap.retention_days * DAY_MS);
    for (const [device, to] of byDevice) {
      const seq = this.nextSeq(device);
      const payload: DeliverPayload = { envelope: env, to: to.map((s) => s.name) };
      this.db
        .prepare(
          `INSERT INTO items (device, seq, kind, line, message_id, sender_device, accepted_at,
             expires_at, payload) VALUES (?, ?, 'deliver', ?, ?, ?, ?, ?, ?)`,
        )
        .run(device, seq, env.line, env.id, c.device, iso(at), expires, JSON.stringify(payload));
      const seat = this.db.prepare(
        `INSERT INTO item_seats (device, seq, line, seat, holder, sender, bytes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of to) seat.run(device, seq, env.line, s.name, s.holder, sender, bytes);
    }
  }

  /** The device's next sequence number: one past the highest ever given (kept). */
  private nextSeq(device: string): number {
    const r = this.db
      .prepare(
        `INSERT INTO relay_devices (device, max_seq) VALUES (?, 1)
         ON CONFLICT (device) DO UPDATE SET max_seq = max_seq + 1 RETURNING max_seq`,
      )
      .get(device) as { max_seq: number };
    return Number(r.max_seq);
  }

  private tx(fn: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

/**
 * The envelope a device sent, checked (5.10): `line`, `ts`, `from`, `origin`, the fields of
 * 4.14 (`messageFields`), `sig`. Not `$sys.` subjects, not `system`, `origin` matching
 * `from.kind`. `redelivered` is the relay's own (5.4) and not taken; unknown keys are dropped.
 */
function envelopeOf(p: Record<string, unknown>, id: string): Envelope {
  const bad = (m: string) => new Refused("bad_request", m);
  const line = p["line"];
  if (!isName(line)) throw bad("line must be a name");
  const ts = p["ts"];
  if (typeof ts !== "string" || !isRfc3339(ts)) {
    throw bad("ts must be an RFC 3339 time");
  }
  const f = p["from"];
  if (typeof f !== "object" || f === null || Array.isArray(f)) throw bad("from must be an object");
  const fr = f as Record<string, unknown>;
  const kind = fr["kind"];
  if (kind !== "seat" && kind !== "source") throw bad("from.kind must be seat or source");
  const name = fr["name"];
  if (!isName(name)) throw bad("from.name must be a name");
  const origin = kind === "seat" ? "session" : "external";
  if (p["origin"] !== origin) throw bad(`origin must be ${origin} for a ${kind}`);
  let from: Envelope["from"];
  if (kind === "seat") {
    const instance = fr["instance"];
    if (typeof instance !== "string" || !INSTANCE.test(instance)) {
      throw bad("from.instance must be <holder>.<sequence>");
    }
    from = { kind, name, instance };
  } else {
    from = { kind, name };
  }
  const sig = p["sig"] ?? null;
  if (sig !== null && typeof sig !== "string") throw bad("sig must be a string or null");
  let fields: MessageFields;
  try {
    fields = messageFields(p, kind);
  } catch (err) {
    if (!(err instanceof ProtocolError)) throw err;
    throw new Refused(
      err.code === "body_too_large" ? "body_too_large" : "bad_request",
      err.message,
    );
  }
  return { id, line, ts, from, origin, ...fields, sig };
}

/** An RFC 3339 date and time whose date and time exist (no February 30th, no hour 24). */
function isRfc3339(text: string): boolean {
  const m = RFC3339.exec(text);
  if (m === null) return false;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number) as number[];
  const t = new Date(Date.UTC(y as number, (mo as number) - 1, d, h, mi, s));
  return (
    t.getUTCFullYear() === y &&
    t.getUTCMonth() === (mo as number) - 1 &&
    t.getUTCDate() === d &&
    t.getUTCHours() === h &&
    t.getUTCMinutes() === mi &&
    t.getUTCSeconds() === s
  );
}

function refusal(reason: SendRefusal, message: string): SendResult {
  return { accepted: false, reason, message };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}
