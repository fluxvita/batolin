// The relay (5.3, 5.10 "中继队列"): it takes a device's messages (msg.send), decides which seats
// get them and which devices hold those seats, and keeps a queue per device of what is to be
// pushed down. It works on relay.db and reads lines, rules, names and subscriptions only through
// ControlView (decision 0009). Called in process by the connection layer with a caller already
// identified; transport and authentication are not here.
//
// The checks done here on a device's message (the envelope, taking part in the line, owning the
// name, the holder number, the rules, the users) are boundaries (section 8): a compromised device
// is held by them. The recipient device checks again; that is a guardrail.

import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  instanceHolder,
  isRfc3339,
  PERSON_ENVELOPE,
  type Envelope as ProtocolEnvelope,
  parseEnvelope,
  personVersion,
} from "@fluxvita/batolin-protocol/message.ts";
import { isCanonicalUlid, isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  deliverable,
  INITIAL_LIMITS,
  limitsFor,
  mayPublishByRules,
  type Parties,
  partyOf,
  type Rules,
  reachable,
  routeAcrossUsers,
} from "@fluxvita/batolin-protocol/rules.ts";
import { encodeSegment, parseSubject } from "@fluxvita/batolin-protocol/subjects.ts";
import { ControlError } from "../control/errors.ts";
import type {
  Caller,
  ControlView,
  LineSnapshot,
  NameRecord,
  ReleasedName,
} from "../control/plane.ts";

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
  | "duplicate_id"
  /** A name under a held prefix past that device's max_names (5.10 name.hold). */
  | "limit_reached"
  /** From or to a person, and no device it would go to reads envelope version 2 (0042). */
  | "unsupported_target";

/** A device of the person a message to them skipped, its queue being full (5.10). */
export interface LimitedDevice {
  /** Its name: the sender's user's own device. */
  device: string;
  limited_by: "queue_messages" | "queue_bytes";
}

/** A `msg.send` reply (5.10). A temporary failure is thrown instead (an `ok: false` reply). */
export type SendResult =
  | { accepted: true; limited?: string[]; limited_devices?: LimitedDevice[]; duplicate?: true }
  | { accepted: false; reason: SendRefusal; message?: string };

/** The envelope as the relay passes it on: only the fields 4.14 defines (5.10). */
export type Envelope = ProtocolEnvelope;

/** A `msg.deliver` item's payload: the envelope and the seats on that device it is for. */
export interface DeliverPayload {
  envelope: Envelope;
  to: string[];
}

/** Where a queue item stands: the queue's id and the item's sequence number (5.10). */
export interface QueuePosition {
  id: string;
  seq: number;
}

/** Why a sender is told its message was not taken (5.10 `msg.rejected`). */
export type RejectReason = string;

/** What is pushed down to a device (5.10 下行), in its queue's order. */
export type QueueEvent =
  | {
      event: "msg.deliver";
      queue: QueuePosition;
      line_version: number;
      accepted_at: string;
      to: string[];
      envelope: Envelope;
    }
  | { event: "msg.expired"; queue: QueuePosition; message_id: string; seats: string[] }
  | {
      event: "msg.rejected";
      queue: QueuePosition;
      message_id: string;
      seat: string;
      reason: RejectReason;
    };

export interface RelayOptions {
  db: DatabaseSync;
  view: ControlView;
  now?: () => number;
  /**
   * This start's epoch, from which queue ids are derived (5.10): new at every start, so a
   * restart, a rebuilt queue or a restore from backup makes every device realign. Random by
   * default.
   */
  epoch?: string;
  /** At most this many items pushed and not yet acknowledged per device (5.10: 256). */
  inflight?: number;
  /**
   * While true, nothing is pushed (a LAN hub handing over, 5.11: the relay delivers no more
   * `msg.deliver`; what was pushed and not acknowledged goes over with its position). resume()
   * pushes again once it is false.
   */
  paused?: () => boolean;
  log?: (line: string) => void;
}

/**
 * Where a connection takes its queue (the connection layer): `push` sends one item down;
 * `end` closes the connection: `internal` when the relay cannot go on with it (a push or a
 * check failed), so that the device reconnects from what it acknowledged and nothing is
 * skipped; `replaced` when a newer connection of the device took over; `revoked` when the
 * device was revoked (5.10).
 */
export interface QueueSink {
  push(e: QueueEvent): void;
  end(reason: string): void;
}

/**
 * A device's connection as the relay knows it, from `connect`. Acks and rejects come through
 * it: once it is replaced by a newer connection, or ended, what still arrives on it is dropped
 * (5.10: frames not yet handled on a replaced connection are dropped).
 */
export interface Downlink {
  readonly device: string;
  /** The queue id this connection is pushed under. */
  readonly queue: string;
}

/** A device connected: where its queue is pushed. */
interface Downstream extends Downlink {
  sink: QueueSink;
  /** Pushing starts at `sync.ready` (5.10), not at `hello`. */
  ready: boolean;
  /** This connection's push loop is running (a newer connection has its own). */
  pushing: boolean;
  /** The highest sequence number pushed on this connection (or resumed from). */
  pushed: number;
  /** The sequence numbers pushed and not yet acknowledged. */
  inflight: Set<number>;
}

/** A queue item as read back. */
interface ItemRow {
  seq: number;
  kind: "deliver" | "expired" | "rejected";
  line: string;
  message_id: string;
  sender_device: string | null;
  accepted_at: string;
  payload: string;
  pushed_version: number | null;
}

/** The initial cap on items in flight per device (5.10). */
export const INFLIGHT = 256;

const DAY_MS = 24 * 60 * 60 * 1000;
/** A line's retention when the line is no longer there to ask (5.3: 14 days). */
const DEFAULT_RETENTION_DAYS = 14;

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
  private readonly epoch: string;
  private readonly inflightCap: number;
  private readonly paused: () => boolean;
  private readonly log: (line: string) => void;
  /** Each device's queue generation this start: the id is `<epoch>.<n>` (kept in memory). */
  private readonly generation = new Map<string, number>();
  private readonly down = new Map<string, Downstream>();
  /** The highest sequence number pushed under each device's current queue id (in memory). */
  private readonly pushedHigh = new Map<string, number>();
  /** Devices given new items in the transaction under way: pushed to after it commits. */
  private touched = new Set<string>();

  constructor(o: RelayOptions) {
    this.db = o.db;
    this.view = o.view;
    this.now = o.now ?? Date.now;
    this.epoch = o.epoch ?? randomBytes(8).toString("hex");
    this.inflightCap = o.inflight ?? INFLIGHT;
    this.paused = o.paused ?? (() => false);
    this.log = o.log ?? ((line) => process.stderr.write(`batolin-cloud: relay: ${line}\n`));
    this.view.onReleased((line, released) => this.released(line, released));
    this.view.onRevoked((device) => this.revoked(device));
    this.view.onCollaboratorRemoved((line, devices) => this.collaboratorRemoved(line, devices));
    this.view.onLineRemoved((line) => this.lineRemoved(line));
    // The two databases commit apart: stopped between them, the queue still holds a line that is
    // gone (its messages' text with it). Cleared at the next start.
    for (const { line } of this.db
      .prepare(
        "SELECT line FROM items WHERE kind = 'deliver' UNION SELECT line FROM source_dedup ORDER BY line",
      )
      .all() as { line: string }[]) {
      if (this.view.snapshot(line) === null) this.lineRemoved(line);
    }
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
      const had = this.db.prepare("SELECT sender_device, result FROM sends WHERE id = ?").get(id) as
        | { sender_device: string; result: string }
        | undefined;
      if (had !== undefined) {
        result =
          had.sender_device === c.device
            ? (JSON.parse(had.result) as SendResult)
            : refusal("duplicate_id", "another device already used this id");
        return;
      }
      const at = this.now();
      const line = typeof p["line"] === "string" ? p["line"] : "";
      // Kept for the line's retention as it is now (5.10), from the later of when the relay
      // took it and the time the device gave it, so that a retry within that is still known.
      const days =
        (isName(line) ? this.view.snapshot(line)?.retention_days : undefined) ??
        DEFAULT_RETENTION_DAYS;
      const ts = typeof p["ts"] === "string" && isRfc3339(p["ts"]) ? Date.parse(p["ts"]) : at;
      const expires = iso(Math.max(at, ts) + days * DAY_MS);
      try {
        const env = envelopeOf(p);
        result = this.accept(c, env, at);
        if (result.accepted && result.duplicate !== true) this.noteSource(env, expires);
      } catch (err) {
        if (!(err instanceof Refused)) throw err;
        result = refusal(err.reason, err.message);
      }
      this.db
        .prepare(
          `INSERT INTO sends (sender_device, id, line, result, accepted_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(c.device, id, line, JSON.stringify(result), iso(at), expires);
    });
    this.pumpTouched();
    return result;
  }

  /** The first message from the source with the envelope's dedup_key, still kept, or null. */
  private sourceDuplicate(env: Envelope, at: number): string | null {
    if (env.from.kind !== "source" || typeof env.dedup_key !== "string") return null;
    const r = this.db
      .prepare(
        `SELECT message_id FROM source_dedup
         WHERE line = ? AND source = ? AND subject = ? AND dedup_key = ? AND expires_at > ?`,
      )
      .get(env.line, env.from.name, env.subject, env.dedup_key, iso(at)) as
      | { message_id: string }
      | undefined;
    return r?.message_id ?? null;
  }

  /** A source's message accepted: its dedup_key kept until `expires` (inside the transaction). */
  private noteSource(env: Envelope, expires: string): void {
    if (env.from.kind !== "source" || typeof env.dedup_key !== "string") return;
    this.db
      .prepare(
        `INSERT INTO source_dedup (line, source, subject, dedup_key, message_id, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET message_id = excluded.message_id, expires_at = excluded.expires_at`,
      )
      .run(env.line, env.from.name, env.subject, env.dedup_key, env.id, expires);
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
    if (env.from.kind === "person") return this.acceptPerson(c, snap, env, env.from.user, at);
    const own = snap.names.find((n) => n.name === (env.from as { name: string }).name);
    if (own === undefined || own.kind !== env.from.kind || own.device !== c.device) {
      throw new Refused("not_owner", `${env.from.name} is not this device's ${env.from.kind}`);
    }
    if (env.from.kind === "seat") {
      const holder = instanceHolder(env.from.instance) as number;
      if (holder !== own.holder) {
        throw new Refused("stale_holder", `holder ${holder} is not the current ${own.holder}`);
      }
    }
    const parties = this.view.parties(env.line);
    const verdict = mayPublishByRules(
      snap.rules,
      { kind: env.from.kind, name: env.from.name },
      env.subject,
      parties,
    );
    if (!verdict.ok) throw new Refused("not_allowed", verdict.reason);
    const target = parseSubject(env.subject);
    if (target.ok && target.value.kind === "person") {
      return this.acceptToPerson(
        c,
        snap,
        env,
        target.value.id,
        `${env.from.name}#${own.holder}`,
        at,
      );
    }
    // `seat.<x>` registered by no device, under a prefix a device holds (5.10 name.hold):
    // registered for that device first, then routed to as any seat. The control plane's database
    // is not the relay's: it is committed before this transaction is.
    let routed = snap;
    if (
      target.ok &&
      target.value.kind === "seat" &&
      !snap.names.some(
        (n) => n.kind === "seat" && n.name === (target.value as { seat: string }).seat,
      )
    ) {
      // Whether the sender may reach the name is judged first (6.2, a boundary), by whose it
      // would be (its prefix: a collaborator's or the owner's): nothing is registered for a
      // sender that may not send there.
      if (!reachable(snap.rules, parties, env.from.name, target.value.seat)) {
        throw new Refused("not_allowed", `no seat ${target.value.seat} this sender may reach`);
      }
      routed = this.registerHeld(snap, target.value.seat);
    }
    const seats = this.recipients(routed, env, parties);
    // 4.6 (after the rules and the recipient's name, 4.15's order): a source's dedup_key seen
    // within the retention is taken as accepted and goes nowhere again.
    if (this.sourceDuplicate(env, at) !== null) return { accepted: true, duplicate: true };
    const bytes = byteSize(env);
    // The sender as the queue limits count it: this holder of the name, so that a later holder
    // does not start with an earlier one's share.
    const sender = `${env.from.name}#${own.holder}`;
    const limited: string[] = [];
    const room = seats.filter((s) => {
      const full = this.queueFull(snap.rules, env.line, s.name, sender, parties);
      if (full) limited.push(s.name);
      return !full;
    });
    if (seats.length > 0 && room.length === 0) {
      throw new Refused("queue_full", `the queue of ${limited.join(", ")} is full`);
    }
    this.enqueue(c, snap, env, room, sender, bytes, at);
    return limited.length > 0 ? { accepted: true, limited } : { accepted: true };
  }

  /** `seat` of no device registered for the device holding its prefix, if one does (name.hold). */
  private registerHeld(
    snap: LineSnapshot,
    seat: string,
    takes?: (device: string) => boolean,
  ): LineSnapshot {
    const held = this.view.registerHeld?.(snap.line, seat, takes) ?? null;
    if (held === null) return snap;
    if ("refused" in held) {
      // As a message to a name registered nowhere: not_allowed, or limit_reached (5.10).
      const { refused, message } = held;
      const said = refused === "limit_reached" || refused === "unsupported_target";
      throw new Refused(said ? refused : "not_allowed", message);
    }
    return this.view.snapshot(snap.line) ?? snap;
  }

  /**
   * A person's message (envelope version 2, 0042): theirs whose device sends it, to a seat of
   * their own, whatever `open` says (6.2, a boundary), on a device that reads such envelopes.
   */
  private acceptPerson(
    c: Caller,
    snap: LineSnapshot,
    env: Envelope,
    user: string,
    at: number,
  ): SendResult {
    if (this.view.stableUser(c.user) !== user) {
      throw new Refused("not_allowed", "a person's message is sent from their own devices only");
    }
    const parsed = parseSubject(env.subject);
    const seat = parsed.ok && parsed.value.kind === "seat" ? parsed.value.seat : "";
    const parties = this.view.parties(env.line);
    const version = personVersion(env);
    const none = new Refused("not_allowed", `no seat ${seat} this sender may reach`);
    if (!this.isUsers(env.line, user, seat, parties)) throw none;
    const seatIn = (s: LineSnapshot) => s.names.find((n) => n.kind === "seat" && n.name === seat);
    const to = seatIn(snap) ?? seatIn(this.registerHeld(snap, seat, (d) => this.reads(d, version)));
    if (to === undefined) throw none;
    if (!this.reads(to.device, version)) {
      const what = env.parts === undefined ? "messages from a person" : "quotes and files";
      throw new Refused(
        "unsupported_target",
        `the batolin on the device of ${seat} does not take ${what} yet`,
      );
    }
    const sender = `person:${user}`;
    if (this.queueFull(snap.rules, env.line, seat, sender, parties)) {
      throw new Refused("queue_full", `the queue of ${seat} is full`);
    }
    this.enqueue(c, snap, env, [to], sender, byteSize(env), at);
    return { accepted: true };
  }

  /**
   * A seat's message to a person (`person.<id>`, 0042): only to the seat's own user (6.2, a
   * boundary), queued for each of their devices on the line that reads such envelopes, for no seat
   * (`to` empty). A device with a full queue is skipped, and said.
   */
  private acceptToPerson(
    c: Caller,
    snap: LineSnapshot,
    env: Envelope,
    id: string,
    sender: string,
    at: number,
  ): SendResult {
    const user = this.view.stableUser(c.user);
    if (user === null || encodeSegment(user) !== id) {
      throw new Refused("not_allowed", "a seat writes to its own user only");
    }
    const devices = this.view.devicesOf(env.line).filter((d) => this.isTheirs(d, c.user));
    if (devices.length === 0) {
      throw new Refused(
        "unsupported_target",
        "no device of the user takes messages to a person yet",
      );
    }
    const limited: LimitedDevice[] = [];
    const room = devices.filter((d) => {
      const full = this.personQueueFull(d);
      if (full !== null) {
        limited.push({ device: this.view.deviceInfo(d)?.name ?? d, limited_by: full });
      }
      return full === null;
    });
    if (room.length === 0) {
      throw new Refused("queue_full", "the queue of every device of the user is full");
    }
    for (const d of room) this.queueItem(c, snap, env, d, [], sender, byteSize(env), at);
    return limited.length > 0 ? { accepted: true, limited_devices: limited } : { accepted: true };
  }

  /**
   * Whether the name `seat` is of `user` (6.2, a boundary): the line's owner by their own
   * identifier, never whoever is no collaborator, as one removed since is neither.
   */
  private isUsers(line: string, user: string, seat: string, parties: Parties): boolean {
    const party = partyOf(seat, parties);
    if (party !== null) return party === user;
    return this.view.ownerOf(line) === user;
  }

  /** Whether `device` is `user`'s, not revoked, and reads messages from and to people. */
  private isTheirs(device: string, user: string): boolean {
    const info = this.view.deviceInfo(device);
    return (
      info !== null && !info.revoked && info.user === user && this.reads(device, PERSON_ENVELOPE)
    );
  }

  /** Whether `device` said in its last hello that it reads this envelope version (5.10). */
  private reads(device: string, version: number): boolean {
    const r = this.db
      .prepare("SELECT envelope_versions FROM relay_devices WHERE device = ?")
      .get(device) as { envelope_versions: string } | undefined;
    return r !== undefined && (JSON.parse(r.envelope_versions) as number[]).includes(version);
  }

  /**
   * Which limit the messages to a person waiting for `device` are at, or null (5.10): they count
   * for no seat (`to` empty), so apart, at a seat's initial limits (4.10).
   */
  private personQueueFull(device: string): LimitedDevice["limited_by"] | null {
    const use = this.db
      .prepare(
        `SELECT count(*) AS n, coalesce(sum(length(CAST(payload AS BLOB))), 0) AS b FROM items i
         WHERE i.device = ? AND i.kind = 'deliver' AND NOT EXISTS
           (SELECT 1 FROM item_seats s WHERE s.device = i.device AND s.seq = i.seq)`,
      )
      .get(device) as { n: number; b: number };
    if (Number(use.n) >= INITIAL_LIMITS.queue_messages) return "queue_messages";
    return Number(use.b) >= INITIAL_LIMITS.queue_bytes ? "queue_bytes" : null;
  }

  /**
   * The seats a message goes to (5.3, 4.10, 6.2): `seat.<x>`'s holder; a Thread's subscribers by
   * the subscription table (fallback included). Across users only where an `open` entry lets the
   * sender reach the seat (6.2, a boundary): `seat.<x>` not registered, or another user's not
   * opened to this sender, is not_allowed without telling which. For a Thread, the publishing
   * seat's own subscriptions and the seats it cannot reach are taken out first; then, for each
   * user, their normal subscriptions that match (not filtered by `deny`) get it, or if there is
   * none their fallback ones: one user's subscriptions never take another's fallback's message.
   */
  private recipients(snap: LineSnapshot, env: Envelope, parties: Parties): NameRecord[] {
    if (env.from.kind === "person") return [];
    const from = env.from.name;
    const seatOf = (name: string) => snap.names.find((n) => n.kind === "seat" && n.name === name);
    const publisher = env.from.kind === "seat" ? env.from.name : null;
    const reaches = (seat: string) => reachable(snap.rules, parties, from, seat);
    const parsed = parseSubject(env.subject);
    if (parsed.ok && parsed.value.kind === "seat") {
      const to = seatOf(parsed.value.seat);
      if (to === undefined || !reaches(to.name)) {
        throw new Refused("not_allowed", `no seat ${parsed.value.seat} this sender may reach`);
      }
      return to.name === publisher ? [] : [to];
    }
    // Only the seats registered now: a subscription of one released is not routed to.
    const registered = snap.subscriptions.filter((s) => seatOf(s.seat) !== undefined);
    return routeAcrossUsers(snap.rules, env.subject, registered, from, publisher, parties)
      .map(seatOf)
      .filter((n): n is NameRecord => n !== undefined);
  }

  /**
   * Whether `seat`'s queue here is full for `sender` (4.10, as the local process does it): the
   * queue already is at its count or byte limit, or the sender, or all of other users' senders
   * together, already hold half of either. What counts is every unacknowledged `msg.deliver` for
   * the seat; bytes are the envelope's.
   */
  private queueFull(
    rules: Rules,
    line: string,
    seat: string,
    sender: string,
    parties: Parties,
  ): boolean {
    const limits = limitsFor(rules, seat, parties);
    const use = this.db
      .prepare(
        `SELECT count(*) AS n, coalesce(sum(bytes), 0) AS b,
                coalesce(sum(sender = ?), 0) AS sn, coalesce(sum(CASE WHEN sender = ? THEN bytes END), 0) AS sb
         FROM item_seats WHERE line = ? AND seat = ?`,
      )
      .get(sender, sender, line, seat) as { n: number; b: number; sn: number; sb: number };
    if (
      Number(use.n) >= limits.queue_messages ||
      Number(use.b) >= limits.queue_bytes ||
      Number(use.sn) >= limits.queue_messages / 2 ||
      Number(use.sb) >= limits.queue_bytes / 2
    ) {
      return true;
    }
    // Other users' than the seat's, all of them together: half at most, so that they do not keep
    // its own user's messages out while its computer is off (4.10, 0061).
    const user = partyOf(seat, parties);
    const others = (s: string) =>
      !s.startsWith("person:") && partyOf(s.slice(0, s.lastIndexOf("#")), parties) !== user;
    if (!others(sender)) return false;
    const theirs = this.db
      .prepare(
        `SELECT sender, count(*) AS n, coalesce(sum(bytes), 0) AS b
         FROM item_seats WHERE line = ? AND seat = ? GROUP BY sender`,
      )
      .all(line, seat)
      .filter((r) => others(String(r["sender"])));
    const sum = (of: "n" | "b") => theirs.reduce((all, r) => all + Number(r[of]), 0);
    return sum("n") >= limits.queue_messages / 2 || sum("b") >= limits.queue_bytes / 2;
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
    for (const [device, to] of byDevice) {
      this.queueItem(c, snap, env, device, to, sender, bytes, at);
    }
  }

  /** One `msg.deliver` for `device`, for the seats `to` there (none: to a person). */
  private queueItem(
    c: Caller,
    snap: LineSnapshot,
    env: Envelope,
    device: string,
    to: NameRecord[],
    sender: string,
    bytes: number,
    at: number,
  ): void {
    const expires = iso(at + snap.retention_days * DAY_MS);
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
    this.touched.add(device);
  }

  // ---- 下行 (5.10): connect, push, ack, msg.reject ----

  /**
   * A device's connection was accepted (its `hello`), replacing an earlier connection's: its
   * queue will be pushed to `sink`, once `ready` is called (at its `sync.ready`, 5.10). `at` is
   * where it last acknowledged: the same queue id and a sequence number not past the highest
   * pushed under it go on after it, and what it covers counts as acknowledged (as an ack
   * would); otherwise (another id, past that, or null) the queue gets a new id and is pushed
   * from its start, the device absorbing what it already has by dedup. `envelopes`: the envelope
   * versions its hello says it reads (not given: [1]), kept for when it is not connected.
   */
  connect(
    device: string,
    at: QueuePosition | null,
    sink: QueueSink,
    envelopes: readonly number[] = [1],
  ): Downlink {
    // Not while handing over (5.11): the new hub is told by the device's hello there.
    if (!this.paused()) {
      this.db
        .prepare(
          `INSERT INTO relay_devices (device, max_seq, envelope_versions) VALUES (?, 0, ?)
           ON CONFLICT (device) DO UPDATE SET envelope_versions = excluded.envelope_versions
           WHERE envelope_versions != excluded.envelope_versions`,
        )
        .run(device, JSON.stringify(envelopes));
    }
    const current = this.queueId(device);
    const resume =
      at !== null &&
      this.generation.has(device) &&
      at.id === current &&
      Number.isInteger(at.seq) &&
      at.seq >= 0 &&
      at.seq <= (this.pushedHigh.get(device) ?? 0);
    let queue = current;
    let from = 0;
    if (resume) {
      from = at.seq;
      // Paused (a LAN hub handing over, 5.11): its queue is handed over as it is; what the
      // position covers is acknowledged later, on the new hub (the device gives the same one).
      if (!this.paused()) {
        this.db.prepare("DELETE FROM items WHERE device = ? AND seq <= ?").run(device, from);
      }
    } else {
      queue = this.renewQueue(device);
    }
    const d: Downstream = {
      device,
      queue,
      sink,
      ready: false,
      pushing: false,
      pushed: from,
      inflight: new Set(),
    };
    const older = this.down.get(device);
    this.down.set(device, d);
    // The older connection ends with `replaced` (5.10); the connection layer closes it.
    if (older !== undefined) this.end(older, "replaced");
    return d;
  }

  /** The device sent `sync.ready` on this connection: its queue is pushed from here on. */
  ready(link: Downlink): void {
    const d = this.live(link);
    if (d === null) return;
    d.ready = true;
    this.pump(link.device);
  }

  /** The connection ended: nothing more is pushed on it. A newer one is left alone. */
  disconnect(link: Downlink): void {
    if (this.live(link) !== null) this.down.delete(link.device);
  }

  /**
   * `msg.ack` on this connection: every item of the queue up to `at.seq` is done and goes. An
   * ack for another queue id, past what was pushed, or on a connection replaced or ended, is
   * ignored whole (5.10).
   */
  ack(link: Downlink, at: QueuePosition): void {
    const d = this.live(link);
    if (d === null || at.id !== d.queue || !Number.isInteger(at.seq) || at.seq > d.pushed) {
      return;
    }
    this.db.prepare("DELETE FROM items WHERE device = ? AND seq <= ?").run(d.device, at.seq);
    for (const seq of [...d.inflight]) if (seq <= at.seq) d.inflight.delete(seq);
    this.pump(d.device);
  }

  /** The connection behind `link`, if it is still the device's current one. */
  private live(link: Downlink): Downstream | null {
    const d = this.down.get(link.device);
    return d === link ? d : null;
  }

  /**
   * `msg.reject` on this connection: the device would not take a message queued for one of its
   * seats; the sending device is told (`msg.rejected`), once per (message, seat), persisted
   * before the reply. A seat not the device's: not_owner. A message not queued for that seat on
   * this device (it expired, or was never for it): ok, and no one is told, so the device's acks
   * do not stall (5.10). On a connection replaced or ended: dropped.
   */
  reject(link: Downlink, p: { message_id: unknown; seat: unknown; reason: unknown }): null {
    if (!isCanonicalUlid(p.message_id)) {
      throw new ControlError("bad_request", "message_id must be a ULID in canonical form");
    }
    if (!isName(p.seat)) throw new ControlError("bad_request", "seat must be a name");
    if (typeof p.reason !== "string" || !/^[a-z][a-z_]{0,63}$/.test(p.reason)) {
      throw new ControlError("bad_request", "reason must be a reason code");
    }
    if (this.live(link) === null) return null;
    const device = link.device;
    const messageId = p.message_id;
    const seat = p.seat;
    const reason = p.reason;
    this.tx(() => {
      const known = this.db.prepare("SELECT line FROM sends WHERE id = ?").get(messageId) as
        | { line: string }
        | undefined;
      const snap = known === undefined ? null : this.view.snapshot(known.line);
      if (snap !== null) {
        const own = snap.names.find((n) => n.kind === "seat" && n.name === seat);
        if (own === undefined || own.device !== device) {
          throw new ControlError("not_owner", `${seat} is not this device's seat`);
        }
      }
      const queued = this.db
        .prepare(
          `SELECT i.line, i.sender_device FROM item_seats s
           JOIN items i ON i.device = s.device AND i.seq = s.seq
           WHERE s.device = ? AND s.seat = ? AND i.message_id = ? AND i.kind = 'deliver'`,
        )
        .get(device, seat, messageId) as { line: string; sender_device: string | null } | undefined;
      if (queued === undefined) return;
      this.rejected(queued.sender_device, queued.line, snap, messageId, seat, reason);
    });
    this.pumpTouched();
    return null;
  }

  /**
   * Tells the sender a seat did not take its message, once per (message, seat) whichever way
   * it comes (a device's reject, or the check before a push), inside a transaction (5.10).
   */
  private rejected(
    sender: string | null,
    line: string,
    snap: LineSnapshot | null,
    messageId: string,
    seat: string,
    reason: RejectReason,
  ): void {
    const fresh = this.db
      .prepare("INSERT INTO rejects (message_id, seat, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
      .run(messageId, seat, iso(this.now()));
    if (Number(fresh.changes) === 0) return;
    this.notify(sender, line, snap, messageId, { kind: "rejected", seat, reason });
  }

  // ---- clearing: released names, revoked devices, expiry (5.10) ----

  /**
   * Names of a line were released: what the relay holds for them (as they were held: that
   * device, that holder number or an older one) goes, and each sender is told
   * (`msg.rejected`, `unregistered`). A later holder of the same name keeps what is its own.
   */
  private released(line: string, released: ReleasedName[]): void {
    const snap = this.view.snapshot(line);
    this.tx(() => {
      for (const r of released) {
        const held = this.db
          .prepare(
            `SELECT s.device, s.seq, i.message_id, i.sender_device, i.pushed_version
             FROM item_seats s JOIN items i ON i.device = s.device AND i.seq = s.seq
             WHERE s.line = ? AND s.seat = ? AND s.device = ? AND s.holder <= ?`,
          )
          .all(line, r.name, r.device, r.holder) as {
          device: string;
          seq: number;
          message_id: string;
          sender_device: string | null;
          pushed_version: number | null;
        }[];
        for (const h of held) {
          this.dropSeat(h.device, Number(h.seq), r.name);
          // One already pushed goes without a notice: the device may have taken it (5.10).
          if (h.pushed_version !== null) continue;
          this.rejected(h.sender_device, line, snap, h.message_id, r.name, "unregistered");
        }
      }
    });
    this.pumpTouched();
  }

  /**
   * A collaborator removed from `line` (5.10 collaborator.remove): what any of their devices sent
   * there (one that left the line before, or was revoked, too) and still waits in others' queues,
   * never pushed, goes, without a notice (they are the sender). What was pushed already is not
   * taken back.
   */
  private collaboratorRemoved(line: string, devices: readonly string[]): void {
    const drop = this.db.prepare(
      `DELETE FROM items WHERE line = ? AND kind = 'deliver' AND sender_device = ?
       AND pushed_version IS NULL`,
    );
    this.tx(() => {
      for (const d of devices) drop.run(line, d);
    });
  }

  /**
   * A line was removed (5.10 line.remove, decision 0047): every message of it still queued goes,
   * text and all, pushed or not; the sender of one never pushed is told (`unregistered`), as for
   * a released name. Its sources' dedup keys go too, or a new line of the same name would take
   * its first messages for repeats. Notices to senders stay, and so do the records of what was
   * sent: the same id sent again is answered as before, never queued on the new line.
   */
  private lineRemoved(line: string): void {
    this.tx(() => {
      const held = this.db
        .prepare(
          `SELECT s.seat, i.message_id, i.sender_device FROM item_seats s
           JOIN items i ON i.device = s.device AND i.seq = s.seq
           WHERE i.line = ? AND i.kind = 'deliver' AND i.pushed_version IS NULL`,
        )
        .all(line) as { seat: string; message_id: string; sender_device: string | null }[];
      this.db.prepare("DELETE FROM items WHERE line = ? AND kind = 'deliver'").run(line);
      this.db.prepare("DELETE FROM source_dedup WHERE line = ?").run(line);
      for (const h of held) {
        this.rejected(h.sender_device, line, null, h.message_id, h.seat, "unregistered");
      }
    });
    this.pumpTouched();
  }

  /** A device was revoked: its queue goes whole, and nothing more is pushed to it (5.10). */
  private revoked(device: string): void {
    this.db.prepare("DELETE FROM items WHERE device = ?").run(device);
    // Its connection ends with `revoked` (5.10).
    const d = this.down.get(device);
    if (d !== undefined) this.end(d, "revoked");
  }

  /**
   * Expiry (5.10): an item not acknowledged within the line's retention since the relay took
   * it goes. A `msg.deliver` going tells its sender (`msg.expired`, with the seats it was for);
   * notices going are silent. Dedup records go once the retention has passed, with the
   * rejections of their messages. Called by the connection layer on a timer.
   */
  sweep(): void {
    const at = this.now();
    this.tx(() => {
      const due = this.db
        .prepare(
          `SELECT device, seq, kind, line, message_id, sender_device, payload FROM items
           WHERE expires_at <= ? ORDER BY device, seq`,
        )
        .all(iso(at)) as {
        device: string;
        seq: number;
        kind: string;
        line: string;
        message_id: string;
        sender_device: string | null;
        payload: string;
      }[];
      for (const d of due) {
        this.db.prepare("DELETE FROM items WHERE device = ? AND seq = ?").run(d.device, d.seq);
        if (d.kind !== "deliver") continue;
        // A seat its sender was already told rejected it is not told again as expired.
        const told = this.db.prepare("SELECT 1 FROM rejects WHERE message_id = ? AND seat = ?");
        const seats = (JSON.parse(d.payload) as DeliverPayload).to.filter(
          (seat) => told.get(d.message_id, seat) === undefined,
        );
        if (seats.length === 0) continue;
        this.notify(d.sender_device, d.line, this.view.snapshot(d.line), d.message_id, {
          kind: "expired",
          seats,
        });
      }
      this.db.prepare("DELETE FROM sends WHERE expires_at <= ?").run(iso(at));
      this.db.prepare("DELETE FROM source_dedup WHERE expires_at <= ?").run(iso(at));
      this.db.prepare("DELETE FROM rejects WHERE message_id NOT IN (SELECT id FROM sends)").run();
    });
    this.pumpTouched();
  }

  /** Drops one seat from a queued `msg.deliver`; the item goes with its last seat. */
  private dropSeat(device: string, seq: number, seat: string): void {
    this.db
      .prepare("DELETE FROM item_seats WHERE device = ? AND seq = ? AND seat = ?")
      .run(device, seq, seat);
    const row = this.db
      .prepare("SELECT payload FROM items WHERE device = ? AND seq = ?")
      .get(device, seq) as { payload: string } | undefined;
    if (row === undefined) return;
    const payload = JSON.parse(row.payload) as DeliverPayload;
    const to = payload.to.filter((s) => s !== seat);
    if (to.length === 0) {
      this.db.prepare("DELETE FROM items WHERE device = ? AND seq = ?").run(device, seq);
    } else {
      this.db
        .prepare("UPDATE items SET payload = ? WHERE device = ? AND seq = ?")
        .run(JSON.stringify({ ...payload, to }), device, seq);
    }
  }

  /** The queue id this start gives the device now. */
  private queueId(device: string): string {
    return `${this.epoch}.${this.generation.get(device) ?? 0}`;
  }

  /** A new queue id for the device: it realigns from the start. */
  private renewQueue(device: string): string {
    this.generation.set(device, (this.generation.get(device) ?? 0) + 1);
    this.pushedHigh.delete(device);
    return this.queueId(device);
  }

  /**
   * Queues a notice for the sending device (inside a transaction): none when there is no such
   * device or it is revoked (5.10). It goes when the line's retention has passed since.
   */
  private notify(
    sender: string | null,
    line: string,
    snap: LineSnapshot | null,
    messageId: string,
    n:
      | { kind: "rejected"; seat: string; reason: RejectReason }
      | { kind: "expired"; seats: string[] },
  ): void {
    if (sender === null) return;
    const info = this.view.deviceInfo(sender);
    if (info === null || info.revoked) return;
    const at = this.now();
    const days = snap?.retention_days ?? DEFAULT_RETENTION_DAYS;
    const payload = n.kind === "rejected" ? { seat: n.seat, reason: n.reason } : { seats: n.seats };
    this.db
      .prepare(
        `INSERT INTO items (device, seq, kind, line, message_id, sender_device, accepted_at,
           expires_at, payload) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      )
      .run(
        sender,
        this.nextSeq(sender),
        n.kind,
        line,
        messageId,
        iso(at),
        iso(at + days * DAY_MS),
        JSON.stringify(payload),
      );
    this.touched.add(sender);
  }

  /** How many messages of `line` wait here for a device (line.contents, 5.11). */
  queuedOn(line: string): number {
    const r = this.db
      .prepare(
        "SELECT count(DISTINCT message_id) AS n FROM items WHERE line = ? AND kind = 'deliver'",
      )
      .get(line) as { n: number };
    return Number(r.n);
  }

  /** Pushes again to every device connected (paused no more). */
  resume(): void {
    for (const device of [...this.down.keys()]) this.pump(device);
  }

  /** Pushes to every device given new items; one that fails does not hold up the others. */
  private pumpTouched(): void {
    for (let n = this.touched.values().next(); !n.done; n = this.touched.values().next()) {
      this.touched.delete(n.value);
      this.pushNext(n.value);
    }
  }

  /**
   * Pushes the device's next items while fewer than the cap are in flight. A `msg.deliver` is
   * checked again first against the line as it is now (5.10: the rules, the recipient name's
   * device and holder number): seats no longer allowed are dropped from it and their senders
   * told (`not_allowed`, or `unregistered` for a name no longer the one it was queued for); an
   * item left with no seat goes.
   */
  private pump(device: string): void {
    this.pushNext(device);
    // Notices queued by the checks: pushed once this device's turn is over, keeping its order.
    this.pumpTouched();
  }

  /**
   * The push loop. If pushing or checking an item fails, the connection is ended rather than
   * the item skipped (the device reconnects from what it acknowledged), so a later ack never
   * covers an item the device did not get.
   */
  private pushNext(device: string): void {
    const d = this.down.get(device);
    // A sink calling back into the relay from inside a push (an ack, a reject) does not start
    // a second loop: the one running goes on with whatever that freed.
    if (d === undefined || !d.ready || d.pushing) return;
    if (this.paused()) return;
    d.pushing = true;
    try {
      const next = this.db.prepare(
        `SELECT seq, kind, line, message_id, sender_device, accepted_at, payload, pushed_version
         FROM items WHERE device = ? AND seq > ? ORDER BY seq LIMIT 1`,
      );
      while (this.down.get(device) === d && d.inflight.size < this.inflightCap) {
        const row = next.get(device, d.pushed) as ItemRow | undefined;
        if (row === undefined) return;
        const seq = Number(row.seq);
        const event = this.eventOf(d, seq, row);
        // Counted as pushed before the push, so that an ack of it from inside the push is
        // taken; if the push fails, the connection ends and none of this outlives it.
        d.pushed = seq;
        if (event !== null) {
          d.inflight.add(seq);
          d.sink.push(event);
          this.pushedHigh.set(device, Math.max(this.pushedHigh.get(device) ?? 0, seq));
        }
      }
    } catch (err) {
      this.log(`pushing to ${device} failed: ${err instanceof Error ? err.message : String(err)}`);
      this.end(d, "internal");
    } finally {
      d.pushing = false;
    }
  }

  /**
   * What an item is pushed as; null when the check before the push leaves nothing of it. A
   * `msg.deliver` pushed before (on any connection, before a restart too) is pushed again as it
   * was, not checked again (5.10): the device may hold it already with only its ack lost, and
   * checks it itself (5.3), rejecting it if it does not.
   */
  private eventOf(d: Downstream, seq: number, row: ItemRow): QueueEvent | null {
    const position = { id: d.queue, seq };
    if (row.kind === "deliver" && row.pushed_version !== null) {
      const payload = JSON.parse(row.payload) as DeliverPayload;
      return {
        event: "msg.deliver",
        queue: position,
        line_version: Number(row.pushed_version),
        accepted_at: row.accepted_at,
        to: payload.to,
        envelope: payload.envelope,
      };
    }
    if (row.kind === "deliver") {
      let event: QueueEvent | null = null;
      // Marked as pushed in the transaction of its check, before the push (5.10): from then on
      // it goes as it is, the device checking it itself, even if this push fails.
      this.tx(() => {
        const checked = this.recheck(d.device, seq, row);
        if (checked === null) return;
        event = { event: "msg.deliver", queue: position, ...checked };
        this.db
          .prepare("UPDATE items SET pushed_version = ? WHERE device = ? AND seq = ?")
          .run(checked.line_version, d.device, seq);
      });
      return event;
    }
    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    return row.kind === "expired"
      ? {
          event: "msg.expired",
          queue: position,
          message_id: row.message_id,
          seats: payload["seats"] as string[],
        }
      : {
          event: "msg.rejected",
          queue: position,
          message_id: row.message_id,
          seat: payload["seat"] as string,
          reason: payload["reason"] as string,
        };
  }

  /** Ends a connection the relay cannot go on with; the connection layer closes it. */
  private end(d: Downstream, reason: string): void {
    if (this.down.get(d.device) === d) this.down.delete(d.device);
    try {
      d.sink.end(reason);
    } catch (err) {
      this.log(`ending ${d.device} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * A `msg.deliver` checked again before it is pushed (inside a transaction): what is left of
   * it, or null when nothing is (the item is then gone). The rules as they are now, with the
   * line's collaborators: the sender may still publish it, each seat may still take it, and one
   * of another user's is still reached by an `open` entry (6.2); otherwise not_allowed.
   */
  private recheck(
    device: string,
    seq: number,
    row: ItemRow,
  ): Omit<Extract<QueueEvent, { event: "msg.deliver" }>, "event" | "queue"> | null {
    const payload = JSON.parse(row.payload) as DeliverPayload;
    const env = payload.envelope;
    const snap = this.view.snapshot(row.line);
    const queued = new Map(
      (
        this.db
          .prepare("SELECT seat, holder FROM item_seats WHERE device = ? AND seq = ?")
          .all(device, seq) as { seat: string; holder: number }[]
      ).map((r) => [r.seat, Number(r.holder)]),
    );
    const parties = this.view.parties(row.line);
    const { from } = env;
    const publishOk =
      snap !== null &&
      (from.kind === "person" ||
        mayPublishByRules(snap.rules, { kind: from.kind, name: from.name }, env.subject, parties)
          .ok);
    if (payload.to.length === 0) {
      // To a person (0042): the device still theirs, on the line, and reading it. No seat of the
      // sender's is told: the answer is in the run log of the device that sent it.
      const user =
        row.sender_device === null ? null : this.view.deviceInfo(row.sender_device)?.user;
      const theirs =
        user != null &&
        this.view.devicesOf(row.line).includes(device) &&
        this.isTheirs(device, user);
      if (publishOk && theirs) {
        return { line_version: snap.version, accepted_at: row.accepted_at, to: [], envelope: env };
      }
      this.db.prepare("DELETE FROM items WHERE device = ? AND seq = ?").run(device, seq);
      return null;
    }
    /** Whether the sender may reach `seat`: a person their own only, whatever `open` says. */
    const reaches = (rules: Rules, seat: string) =>
      from.kind === "person"
        ? this.isUsers(row.line, from.user, seat, parties)
        : reachable(rules, parties, from.name, seat);
    const keep: string[] = [];
    for (const seat of payload.to) {
      const held = snap?.names.find((n) => n.kind === "seat" && n.name === seat);
      let why: RejectReason | null = null;
      if (held === undefined || held.device !== device || held.holder !== queued.get(seat)) {
        why = "unregistered";
      } else if (
        !publishOk ||
        !deliverable((snap as LineSnapshot).rules, seat, env.subject, parties) ||
        !reaches((snap as LineSnapshot).rules, seat)
      ) {
        why = "not_allowed";
      } else if (from.kind === "person" && !this.reads(device, personVersion(env))) {
        // Its batolin went back to an earlier one since.
        why = "unsupported_target";
      }
      if (why === null) {
        keep.push(seat);
        continue;
      }
      this.db
        .prepare("DELETE FROM item_seats WHERE device = ? AND seq = ? AND seat = ?")
        .run(device, seq, seat);
      this.rejected(row.sender_device, row.line, snap, row.message_id, seat, why);
    }
    if (keep.length === 0) {
      this.db.prepare("DELETE FROM items WHERE device = ? AND seq = ?").run(device, seq);
      return null;
    }
    if (keep.length !== payload.to.length) {
      this.db
        .prepare("UPDATE items SET payload = ? WHERE device = ? AND seq = ?")
        .run(JSON.stringify({ ...payload, to: keep }), device, seq);
    }
    return {
      line_version: (snap as LineSnapshot).version,
      accepted_at: row.accepted_at,
      to: keep,
      envelope: env,
    };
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
function envelopeOf(p: Record<string, unknown>): Envelope {
  try {
    return parseEnvelope(p);
  } catch (err) {
    if (!(err instanceof ProtocolError)) throw err;
    throw new Refused(
      err.code === "body_too_large" ? "body_too_large" : "bad_request",
      err.message,
    );
  }
}

function refusal(reason: SendRefusal, message: string): SendResult {
  return { accepted: false, reason, message };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}
