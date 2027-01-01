// Read-only queries (4.12, 4.13, 4.14, 4.15 "查询"): msg.get, msg.recent, queue.list,
// log.query and log.follow. msg.get by a recipient is also its read receipt (4.14 "收件的各步").
//
// What a caller may see:
// - an operator: everything on its connection's line;
// - an unclaimed session: envelopes only (no body), on its line;
// - a seat: a message whose concrete subject it could subscribe to (4.15's check, deny
//   included; never another seat's seat.* or $sys.notice.*), or, in msg.get only, one it sent
//   or received;
//   in queue.list and log.*, another seat's messages as envelopes only.
// msg.get answers a message the caller may not see exactly as one that does not exist
// (`not_found`), so ids cannot be probed.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { LIMITS } from "@fluxvita/batolin-protocol/limits.ts";
import { isCanonicalUlid } from "@fluxvita/batolin-protocol/names.ts";
import { maySubscribeByRules, NO_PARTIES, type Rules } from "@fluxvita/batolin-protocol/rules.ts";
import {
  isPattern,
  isSubject,
  matches,
  parseSubject,
} from "@fluxvita/batolin-protocol/subjects.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { cutBytes } from "../cut-bytes.ts";
import { markersIn } from "../markers.ts";
import type { Conn, RequestContext, StreamHandler } from "./connections.ts";
import { formatRetrieved, partOf, shortIds } from "./format.ts";
import { GivenMarkers } from "./given-markers.ts";
import type { HoursGate } from "./hours.ts";
import { notTheMarker, resolveMessageId } from "./message-ids.ts";
import { type RulesSource, waitingMode, waitsFor } from "./messages.ts";
import { mayRead } from "./seat-gate.ts";
import { ownSetupEvent, type SessionOf } from "./setup.ts";
import type { Stage } from "./store/messaging.ts";
import type { RunEvent, Store, StoredMessage } from "./store/store.ts";
import { type HeldBy, type UsageLimits, wakes } from "./usage.ts";

/** queue.list's stage values (4.14). `hold` is derived, never stored. */
export const QUEUE_STAGES = [
  "closed",
  "queued",
  "hold",
  "handed",
  "unconfirmed",
  "failed",
] as const;
export type QueueStage = (typeof QUEUE_STAGES)[number];

/**
 * msg.get's parameter naming the message (4.14; no parameter is named `id` or `op`, which are
 * the frame's own fields).
 */
export const MSG_GET_ID = "message_id";

const RECENT_DEFAULT = 20;
/** The most of a body in one part (4.6), in bytes. */
const PART_BYTES = 64 * 1024;
const RECENT_MAX = 200;
const LOG_DEFAULT = 100;
const LOG_MAX = 1000;
/** log.query, log.follow: the most `types` at once. */
const LOG_TYPES_MAX = 32;
/** Room left in a frame for the reply around the listed items. */
export const FRAME_MARGIN = 64 * 1024;
/** Rows read at a time when msg.recent scans a line for a pattern. */
const SCAN_PAGE = 500;

export interface QueriesOptions {
  /** The markers each seat was given (4.6), Messages' own; absent, its own. */
  markers?: GivenMarkers;
  store: Store;
  /** The session a connection was identified as (4.2): whose setup events it sees. */
  sessionOf?: SessionOf;
  /**
   * The frame a page of msg.recent or log.query fits in, reply included (4.14: the frame
   * limit). LIMITS.frame by default; tests give less, to page without writing megabytes.
   */
  frameBytes?: number;
  rules: RulesSource;
  /** Which limit holds a message back (4.10); absent, none does. */
  usage?: Pick<UsageLimits, "heldBy">;
  /** The hours without work (0061): what waits for them is said to. */
  hours?: Pick<HoursGate, "holds" | "of">;
  /** Brings a line in step with its rules before its queues are read (Messages.sync). */
  sync: (line: string) => void;
  now?: () => number;
  /**
   * The clock a read is recorded by as a turn start (States.clock: seat.wait's `after` compares
   * one clock). Default `now`.
   */
  turnClock?: () => number;
  /** A recipient read a message with msg.get, now confirmed (Delivery.read). */
  read?: (line: string, seat: string, messageId: string) => void;
}

type Sight = "full" | "envelope" | "foreign" | "none";
type Reader = Extract<Caller, { kind: "seat" | "unclaimed" | "operator" }>;

/** An entry of queue.list; `cut`: its message is not whole here (msg.get has it). */
export interface Listed {
  message: Partial<StoredMessage>;
  cut?: true;
  [field: string]: unknown;
}

/** What a body listed may have at most, tried one after another, in bytes. */
const CUT_TO = [16 * 1024, 4 * 1024, 1024, 256, 0] as const;

/**
 * The entries in one reply (#1152): as they are where they fit, or the messages longer than some
 * length with only the beginning of their bodies, and without what they refer to and carry. None is
 * left out: a person looks here for what waits, and takes it out from here.
 *
 * Nothing else goes on here meanwhile, and a queue may hold 32 MiB: each message is measured once,
 * and only what may fit by that is put together. JSON makes a text no shorter.
 */
export function withinBudget(all: Listed[], budget: number): Listed[] {
  const fits = (l: readonly Listed[]) => Buffer.byteLength(JSON.stringify(l)) <= budget;
  const parts = all.map((entry) => {
    const { refs, parts, body = "", ...rest } = entry.message;
    const size = (v: object) => Buffer.byteLength(JSON.stringify(v));
    const more = size({ refs, parts });
    return { entry, rest, body, bytes: Buffer.byteLength(body), more, least: size(rest) };
  });
  const whole = parts.reduce((n, p) => n + p.least + p.more + p.bytes, 0);
  // `more` has two braces of its own at least.
  if (whole - 2 * all.length <= budget && fits(all)) return all;
  for (const most of CUT_TO) {
    // A cut body may be up to 3 bytes short of it: no character is cut in two.
    const long = (p: (typeof parts)[number]) => p.bytes + p.more > most;
    const least = parts.reduce((n, p) => n + p.least + Math.min(p.bytes, Math.max(0, most - 3)), 0);
    if (least > budget) continue;
    const cut = parts.map((p): Listed => {
      if (!long(p)) return p.entry;
      const start = p.entry.message.body === undefined ? {} : { body: cutBytes(p.body, most) };
      return { ...p.entry, message: { ...p.rest, ...start }, cut: true };
    });
    if (fits(cut)) return cut;
  }
  throw new ProtocolError(
    "limit_reached",
    `the seat has ${all.length} messages not finished: too many to be listed in one reply`,
  );
}

export class Queries {
  private readonly o: QueriesOptions;
  private readonly now: () => number;
  private readonly markers: GivenMarkers;

  constructor(options: QueriesOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.markers = options.markers ?? new GivenMarkers();
  }

  /** How many bytes of listed items a page takes at most: the frame less the reply's own. */
  pageBudget(): number {
    return (this.o.frameBytes ?? LIMITS.frame) - FRAME_MARGIN;
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["msg.get", (ctx) => this.msgGet(ctx)],
      ["msg.recent", (ctx) => this.msgRecent(ctx)],
      ["queue.list", (ctx) => this.queueList(ctx)],
      ["log.query", (ctx) => this.logQuery(ctx)],
    ];
  }

  streams(): [string, StreamHandler][] {
    return [
      ["log.follow", { policy: "lossy", open: (ctx, stream) => this.logFollow(ctx, stream) }],
    ];
  }

  // ---- msg.get ----

  private msgGet(ctx: RequestContext): unknown {
    const caller = this.reader(ctx.caller);
    const p = ctx.request.frame;
    const given = p[MSG_GET_ID];
    if (typeof given !== "string") throw bad(`${MSG_GET_ID} must be a string`);
    const as = p["as"] ?? "object";
    if (as !== "object" && as !== "text") throw bad("as must be object or text");
    const markRead = p["mark_read"] ?? true;
    if (typeof markRead !== "boolean") throw bad("mark_read must be true or false");
    const { offset, max_bytes: maxBytes } = p;
    const parts = offset !== undefined || maxBytes !== undefined;
    if (parts && as !== "text") throw bad("offset and max_bytes go with as: text");
    const from = offset === 0 ? 0 : count(offset, 0, Number.MAX_SAFE_INTEGER, "offset");
    const most = count(maxBytes, PART_BYTES, PART_BYTES, "max_bytes");
    // A short id (4.6, 0037): a prefix or suffix unique among the messages the caller sees.
    const seat = caller.kind === "seat" ? caller.name : null;
    const { line } = caller;
    const id = notTheMarker(this.o.store, this.markers, { line, seat, given }, () =>
      resolveMessageId(
        given,
        (part, limit) => this.o.store.messageIdsMatching(line, part, limit),
        (found) => {
          const m = this.o.store.getMessage(found);
          return m !== null && this.sight(caller, m) !== "none";
        },
      ),
    );
    const notFound = new ProtocolError("not_found", `no message ${given}`);
    if (!isCanonicalUlid(id)) throw notFound;
    const message = this.o.store.getMessage(id);
    if (message === null) throw notFound;
    const seen = this.sight(caller, message);
    if (seen === "none") throw notFound;
    if (seen === "foreign") {
      throw new ProtocolError(
        "not_allowed",
        `${message.subject} is another seat's; only its own can read it`,
      );
    }
    // On a sandboxed seat's own endpoint (4.14); before anything is marked as read.
    if (ctx.conn.launch !== null && caller.kind === "seat") mayRead(message.subject, caller.name);
    const part = parts && seen === "full" ? partOf(message, from, most) : undefined;
    if (part === null) throw bad(`the message ends before offset ${from}`);
    // A recipient reading it: the read receipt (4.14), and how a held message leaves the queue;
    // not with mark_read false (batolin reply looking up the sender, 4.6).
    if (caller.kind === "seat" && markRead) this.confirm(message, caller.name);
    if (as === "text") {
      const text = formatRetrieved(message, {
        hostTags: this.o.store.messaging.hostTags(),
        envelopeOnly: seen === "envelope",
        ...(part === undefined ? {} : { part }),
        ...shortIds(this.o.store, message.line, caller.kind === "seat" ? caller.name : null),
        ...(caller.kind === "seat" ? { recipient: caller.name } : {}),
      });
      if (text === null) throw notFound;
      if (seat !== null) {
        const marked = markersIn(text).map((m) => [m, message.id] as const);
        this.markers.gave(line, seat, marked);
      }
      return part === undefined || part.to === part.of ? { text } : { text, next: part.to };
    }
    return seen === "full" ? message : envelope(message);
  }

  /** Marks the seat's delivery of `message` confirmed, with its run log entry. */
  private confirm(message: StoredMessage, seat: string): void {
    const d = this.o.store.messaging.delivery(message.id, seat);
    if (d === null) return;
    const store = this.o.store;
    // Read by its recipient: a turn start for seat.wait's `after` (4.14), confirmed or not.
    store.messaging.markRead(
      message.id,
      seat,
      new Date((this.o.turnClock ?? this.now)()).toISOString(),
    );
    if (d.stage === "confirmed") return;
    store.transaction(() => {
      store.messaging.setStage(message.id, seat, "confirmed");
      store.appendEvent({
        ts: new Date(this.now()).toISOString(),
        type: "confirmed",
        line: message.line,
        seat,
        subject: message.subject,
        message_id: message.id,
        reason: "read with msg.get",
      });
    });
    this.o.read?.(message.line, seat, message.id);
  }

  // ---- msg.recent ----

  private msgRecent(ctx: RequestContext): unknown {
    const caller = this.reader(ctx.caller);
    const p = ctx.request.frame;
    const pattern = p["subject"];
    if (typeof pattern !== "string" || !isPattern(pattern))
      throw bad("subject must be a subject or a pattern");
    const limit = count(p["limit"], RECENT_DEFAULT, RECENT_MAX, "limit");
    const beforeId = p["before"];
    if (beforeId !== undefined && typeof beforeId !== "string")
      throw bad("before must be a message id");
    const line = caller.line;
    if (caller.kind === "seat") {
      // 4.15: the pattern itself first goes through the subscription check.
      const verdict = maySubscribeByRules(
        this.rulesOf(line),
        caller.name,
        pattern,
        this.o.rules.rules(line).parties ?? NO_PARTIES,
      );
      if (!verdict.ok) throw new ProtocolError(verdict.code, verdict.reason);
    }
    let before: StoredMessage | undefined;
    if (beforeId !== undefined) {
      const ref = this.o.store.getMessage(beforeId);
      // A `before` the caller may not see gives the same empty page as a missing one, so its
      // existence cannot be probed.
      const refSight = ref === null ? "none" : this.sight(caller, ref);
      if (ref === null || refSight === "none" || refSight === "foreign") {
        return { messages: [], next: null };
      }
      before = ref;
    }
    const out: unknown[] = [];
    let bytes = 0;
    let next: string | null = null;
    const budget = this.pageBudget();
    const take = (m: StoredMessage): boolean => {
      const seen = this.sight(caller, m);
      if (seen === "none" || seen === "foreign") return true;
      const item = seen === "full" ? m : envelope(m);
      const size = Buffer.byteLength(JSON.stringify(item));
      if (out.length >= limit || bytes + size > budget) {
        next = (out.at(-1) as { id: string } | undefined)?.id ?? null;
        return false;
      }
      out.push(item);
      bytes += size;
      return true;
    };
    if (isSubject(pattern)) {
      let page = this.o.store.history(line, pattern, SCAN_PAGE, before?.id);
      scan: while (page.length > 0) {
        for (const m of page) if (!take(m)) break scan;
        page = this.o.store.history(line, pattern, SCAN_PAGE, page.at(-1)?.id);
      }
    } else {
      let page = this.o.store.lineHistory(line, SCAN_PAGE, before);
      scan: while (page.length > 0) {
        for (const m of page) if (matches(pattern, m.subject) && !take(m)) break scan;
        page = this.o.store.lineHistory(line, SCAN_PAGE, page.at(-1));
      }
    }
    return { messages: out, next };
  }

  // ---- queue.list ----

  /**
   * queue.list (4.13, 4.14): the seat's messages not finished, oldest first, with their stage
   * (QUEUE_STAGES) and mode. A queued delivery shows `hold` when the mode computed now can only
   * hold it. Handed deliveries are listed only when the seat's host can confirm; otherwise
   * handing over was the last step.
   */
  private queueList(ctx: RequestContext): unknown {
    const caller = this.reader(ctx.caller);
    const seat = ctx.request.frame["seat"];
    if (typeof seat !== "string") throw bad("seat must be a seat name");
    const line = caller.line;
    const store = this.o.store;
    const record = store.identities.seat(line, seat);
    this.o.sync(line);
    const caps = record?.instance?.capabilities;
    const begun = store.begun.has(line, seat);
    const opening = store.begun.opening(line, seat);
    const stages: Stage[] = ["queued", "handed", "unconfirmed", "failed"];
    const known = new Map<string, HeldBy | null>();
    const heldBy = (sender: string) => {
      const its = known.get(sender);
      if (its !== undefined) return its;
      const held = this.o.usage?.heldBy(line, seat, sender) ?? null;
      known.set(sender, held);
      return held;
    };
    const all = store.messaging.queueOf(line, seat, stages).flatMap((d): Listed[] => {
      const message = store.getMessage(d.messageId);
      if (message === null) return [];
      // Finished ones are not listed (4.14): handed to a host that cannot confirm
      // with a turn seen after it (a take's are at once). A handed one still waiting for its
      // turn, or for an ack, is.
      if (d.stage === "handed" && !d.awaitsAck && d.turnSeen) return [];
      const seen = this.sight(caller, message);
      if (seen === "none") return [];
      const mode = d.modeUsed ?? waitingMode(caps, d.ceiling, begun);
      if (d.stage === "queued" && this.o.hours?.holds(line, seat, d.sender) === true) {
        const until = this.o.hours.of(line, seat).until;
        return [
          {
            message: seen === "full" ? message : envelope(message),
            ...{
              stage: "closed",
              mode,
              until: until === null ? null : new Date(until).toISOString(),
            },
          },
        ];
      }
      const stage: QueueStage =
        d.stage === "queued" && mode === "hold" ? "hold" : (d.stage as QueueStage);
      const shown = seen === "full" ? message : envelope(message);
      // Only what would wake the seat now, but for a limit (4.6 item 5).
      const held = d.stage === "queued" && mode !== null && wakes(mode) ? heldBy(d.sender) : null;
      if (held === null) {
        const waits_for = d.stage === "queued" ? waitsFor(caps, d.ceiling, begun, opening) : null;
        return [{ message: shown, stage, mode, ...(waits_for === null ? {} : { waits_for }) }];
      }
      const { limit, max, resets_at } = held;
      return [{ message: shown, stage, mode, limited_by: limit, max, resets_at }];
    });
    return withinBudget(all, this.pageBudget());
  }

  // ---- log.query and log.follow ----

  private logQuery(ctx: RequestContext): unknown {
    const caller = this.reader(ctx.caller);
    const f = logFilter(ctx.request.frame);
    const limit = count(ctx.request.frame["limit"], LOG_DEFAULT, LOG_MAX, "limit");
    const beforeToken = ctx.request.frame["before"];
    let before: number | undefined;
    if (beforeToken !== undefined) {
      if (typeof beforeToken !== "string" || !/^[0-9]+$/.test(beforeToken)) {
        throw bad("before must be a next token from log.query");
      }
      before = Number(beforeToken);
    }
    const events: RunEvent[] = [];
    let next: string | null = null;
    let bytes = 0;
    const budget = this.pageBudget();
    scan: for (;;) {
      const page = this.o.store.queryEvents({
        line: caller.line,
        ...(f.from === undefined ? {} : { from: f.from }),
        ...(f.to === undefined ? {} : { to: f.to }),
        ...(f.seat === undefined ? {} : { seat: f.seat }),
        ...(f.types === undefined ? {} : { types: f.types }),
        ...(before === undefined ? {} : { before }),
        limit: SCAN_PAGE,
      });
      if (page.length === 0) break;
      for (const { seq, event } of page) {
        before = seq;
        if (!this.showsEvent(caller, event, ctx.conn)) continue;
        if (
          f.subject !== undefined &&
          !(event.subject !== undefined && matches(f.subject, event.subject))
        ) {
          continue;
        }
        let shown = event;
        let size = Buffer.byteLength(JSON.stringify(event));
        // One that alone is over the page (4.14): its stub, so the page always moves on.
        if (size > budget) {
          shown = truncatedEvent(event);
          size = Buffer.byteLength(JSON.stringify(shown));
        }
        if (events.length >= limit || bytes + size > budget) {
          next = String(seq + 1);
          break scan;
        }
        events.push(shown);
        bytes += size;
      }
    }
    return { events, next };
  }

  /**
   * log.follow (4.14): a lossy stream of the run log as it is written, filtered like log.query
   * (the caller's line plus device-wide events without a line).
   */
  private logFollow(
    ctx: RequestContext,
    stream: {
      emit(event: string, fields: Record<string, unknown>): void;
      onClose(h: () => void): void;
    },
  ): unknown {
    const caller = this.reader(ctx.caller);
    const f = logFilter(ctx.request.frame);
    if (f.from !== undefined || f.to !== undefined)
      throw bad("log.follow takes seat and subject only");
    const stop = this.o.store.onEvent((event) => {
      if (!this.showsEvent(caller, event, ctx.conn)) return;
      if (f.seat !== undefined && event.seat !== f.seat) return;
      if (
        f.subject !== undefined &&
        !(event.subject !== undefined && matches(f.subject, event.subject))
      )
        return;
      // `event` names the stream event itself (4.14), so the run log entry goes in `record`;
      // one over a frame goes as its stub.
      const fits = Buffer.byteLength(JSON.stringify(event)) <= this.pageBudget();
      stream.emit("log", { record: fits ? event : truncatedEvent(event) });
    });
    stream.onClose(stop);
    return null;
  }

  // ---- who sees what ----

  /** Seats, unclaimed sessions and operators read; anyone else is refused. */
  private reader(caller: Caller): Reader {
    if (caller.kind === "seat" || caller.kind === "unclaimed" || caller.kind === "operator")
      return caller;
    throw new ProtocolError("not_allowed", `a caller of kind ${caller.kind} cannot query`);
  }

  /**
   * What the caller sees of a message on `subject` (4.15 "调用方是会话时看得到什么", the one
   * rule for msg.get, msg.recent, queue.list and log.*): `full` (the body), `envelope`,
   * `foreign` (another seat's inbox or notices: not_allowed in msg.get and msg.recent, an
   * envelope in queue.list and log.*) or `none` (a Thread the caller's own subscription rules,
   * deny included, would not let it receive: not even its subject or id). The sender and the
   * recipients see the body; an unclaimed session is judged as a seat no `seats` entry
   * matches, and sees envelopes at most; an operator sees everything. The line is the caller's
   * to check.
   */
  private judge(
    caller: Reader,
    subject: string,
    involved: { messageId?: string; from?: StoredMessage["from"] },
  ): Sight {
    if (caller.kind === "operator") return "full";
    const self = caller.kind === "seat" ? caller.name : null;
    if (self !== null) {
      if (involved.from?.kind === "seat" && involved.from.name === self) return "full";
      if (
        involved.messageId !== undefined &&
        this.o.store.messaging.delivery(involved.messageId, self) !== null
      ) {
        return "full";
      }
    }
    const parsed = parseSubject(subject);
    if (parsed.ok) {
      const v = parsed.value;
      if ((v.kind === "seat" || v.kind === "sys_notice") && v.seat !== self) return "foreign";
      // What seats answer a person is the person's (4.15, 0042).
      if (v.kind === "person") return "foreign";
    }
    const view = this.o.rules.rules(caller.line);
    if (view.rules === null) return "none";
    // An unclaimed session has no seat: no `seats` entry matches the empty name.
    const parties = view.parties ?? NO_PARTIES;
    if (!maySubscribeByRules(view.rules, self ?? "", subject, parties).ok) return "none";
    return self === null ? "envelope" : "full";
  }

  /** judge() for a stored message, on the caller's line only. */
  private sight(caller: Reader, m: StoredMessage): Sight {
    if (m.line !== caller.line) return "none";
    return this.judge(caller, m.subject, { messageId: m.id, from: m.from });
  }

  /** Whether a run log event is shown to the caller (log.query, log.follow). */
  private showsEvent(caller: Reader, e: RunEvent, conn: Conn): boolean {
    // setup events (4.14) belong to no line: an operator gets them all; a seat or an unclaimed
    // session only those it made itself (they name files and account directories).
    if (e.type === "setup")
      return (
        caller.kind === "operator" ||
        ownSetupEvent(e, caller, conn, this.o.sessionOf ?? (() => null))
      );
    // Another line's events are not shown. An operator gets every line's `line` events (4.14),
    // as line.list gives an operator every line; a seat or an unclaimed session its own only.
    const anyLine = e.type === "line" && caller.kind === "operator";
    if (e.line !== undefined && e.line !== caller.line && !anyLine) return false;
    if (e.subject === undefined) return true;
    return (
      this.judge(caller, e.subject, {
        ...(e.message_id === undefined ? {} : { messageId: e.message_id }),
        ...(e.from === undefined ? {} : { from: e.from }),
      }) !== "none"
    );
  }

  private rulesOf(line: string): Rules {
    const view = this.o.rules.rules(line);
    if (view.rules === null) throw new ProtocolError("not_allowed", view.refusal);
    return view.rules;
  }
}

/** A run log event too large for a frame (4.14): its time and type, marked truncated. */
function truncatedEvent(e: RunEvent): RunEvent {
  return {
    ts: e.ts,
    type: e.type,
    ...(e.line === undefined ? {} : { line: e.line }),
    truncated: true,
  };
}

/**
 * The fields an envelope-only view keeps (4.14). A list of what is kept, not of what
 * is dropped, so a field added later stays out until it is listed here. body, refs, author and
 * dedup_key are left out: each can carry outside content.
 */
export const ENVELOPE_FIELDS = [
  "id",
  "line",
  "ts",
  "subject",
  "from",
  "origin",
  "deliver",
  "urgent",
  "mark",
  "also_to",
  "reply_to",
  "sig",
  "redelivered",
] as const;

/** A message as an envelope-only caller gets it (4.13, 4.14). */
export function envelope(m: StoredMessage): Partial<StoredMessage> {
  const out: Record<string, unknown> = {};
  for (const k of ENVELOPE_FIELDS) if (m[k] !== undefined) out[k] = m[k];
  // How many quotes and files, nothing of them: they are seen as the body is (0059).
  if (m.parts !== undefined) out["parts_count"] = m.parts.length;
  return out as Partial<StoredMessage>;
}

function logFilter(p: Record<string, unknown>): {
  from?: string;
  to?: string;
  seat?: string;
  subject?: string;
  types?: string[];
} {
  const out: {
    from?: string;
    to?: string;
    seat?: string;
    subject?: string;
    types?: string[];
  } = {};
  for (const k of ["from", "to"] as const) {
    const v = p[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || Number.isNaN(Date.parse(v)))
      throw bad(`${k} must be an RFC 3339 time`);
    out[k] = new Date(v).toISOString();
  }
  const seat = p["seat"];
  if (seat !== undefined) {
    if (typeof seat !== "string") throw bad("seat must be a seat name");
    out.seat = seat;
  }
  const subject = p["subject"];
  if (subject !== undefined) {
    if (typeof subject !== "string" || !isPattern(subject))
      throw bad("subject must be a subject or a pattern");
    out.subject = subject;
  }
  const types = p["types"];
  if (types !== undefined) {
    if (
      !Array.isArray(types) ||
      types.length === 0 ||
      types.length > LOG_TYPES_MAX ||
      !types.every((x) => typeof x === "string" && /^[a-z_]{1,32}$/.test(x))
    ) {
      throw bad(`types must be 1 to ${LOG_TYPES_MAX} types of run log events`);
    }
    out.types = types as string[];
  }
  return out;
}

export function count(v: unknown, dflt: number, max: number, name: string): number {
  if (v === undefined) return dflt;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max) {
    throw bad(`${name} must be an integer from 1 to ${max}`);
  }
  return v;
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}
