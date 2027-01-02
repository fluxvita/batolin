// Publishing and subscribing (4.4, 4.6, 4.10, 4.14, 4.15): msg.publish, sub.add, sub.remove,
// sub.list, sub.exists and cap.set, the static subscriptions kept in step with the rules file,
// and what happens when the rules tighten. Delivery (batches, inbox.take, the push path) is
// delivery.ts's; queries and the run log (msg.get, msg.recent, log.*, queue.list) are queries.ts's.
//
// Everything here is synchronous between reading the state and writing it (node:sqlite is
// synchronous and nothing awaits), so two publishes cannot both pass the same queue check.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { messageFields } from "@fluxvita/batolin-protocol/message.ts";
import { isCanonicalUlid, isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  ceiling,
  DEFAULT_RULES,
  type DeliveryMode,
  deliverable,
  exists,
  type LimitName,
  limitsFor,
  type MessageOrigin,
  MODES,
  mayAskExists,
  mayPublishByRules,
  maySubscribeByRules,
  NO_PARTIES,
  nameMatches,
  openedCap,
  openedFor,
  type Parties,
  partyOf,
  type Rules,
  reachable,
  route,
  routeAcrossUsers,
  type Subscription,
} from "@fluxvita/batolin-protocol/rules.ts";
import {
  type Actor,
  encodeSegment,
  isPattern,
  LOCAL_PERSON,
  matches,
  OWN_PERSON,
  parseSubject,
} from "@fluxvita/batolin-protocol/subjects.ts";
import type { Caller } from "@fluxvita/batolin-protocol/wire.ts";
import { wasSeatNote } from "../cli/was-seat.ts";
import type { Upstream } from "../cloud/deployment.ts";
import type { OutboxOutcome } from "../cloud/outbox.ts";
import { isUnknownUser } from "../cloud/parties.ts";
import type { CloudSubs } from "../cloud/subscriptions.ts";
import { type LauncherView, launcherNoticeFields } from "../launcher/view.ts";
import type { Capabilities } from "../protocol/hello.ts";
import { ulid } from "../ulid.ts";
import type { Conn, RequestContext } from "./connections.ts";
import type { EndedTurns } from "./ended-turns.ts";
import { FINISH_WAITS_MAX, type FinishWaits } from "./finish.ts";
import { type ClaimedHow, type Notice, notice, refusedIn, type Unopened } from "./format.ts";
import { GivenMarkers } from "./given-markers.ts";
import { type HoursGate, isOthers } from "./hours.ts";
import { notTheMarker, resolveMessageId } from "./message-ids.ts";
import { type NamePolicy, removingRefusal } from "./policy.ts";
import { wholeParts } from "./quoted.ts";
import type { SeatState } from "./states.ts";
import type { WaitsFor } from "./store/begun.ts";
import type { SubChange } from "./store/cloud-lines.ts";
import { ALL_HOUR_MAX, type OverLimit, SEAT_HOUR_MAX } from "./store/for-person.ts";
import type { Delivery, NewDelivery, Sender, StoredSubscription } from "./store/messaging.ts";
import { isSystem, knownUndelivered, owesOutcome } from "./store/messaging.ts";
import {
  type MessageProvenance,
  messageBytes,
  type RunEvent,
  type Store,
  type StoredMessage,
} from "./store/store.ts";
import { type UsageLimits, wakes } from "./usage.ts";
import type { WasSeat } from "./was-seat.ts";

/**
 * The `limited_by` values of the queue limit (4.10, 4.14): the queue as a whole is full, or this
 * sender has used up its half. Kept in one place.
 */
export const QUEUE_LIMITED_BY = {
  messages: "queue_messages",
  bytes: "queue_bytes",
  senderMessages: "sender_queue_messages",
  senderBytes: "sender_queue_bytes",
} as const;
export type QueueLimitedBy = (typeof QUEUE_LIMITED_BY)[keyof typeof QUEUE_LIMITED_BY];

const ENCODER = new TextEncoder();
const bytes = (text: string) => ENCODER.encode(text).length;

/** The rules of a line: null when the line's rules are invalid (everything is refused, 4.15). */
export interface RulesSource {
  /** `parties`: whose the names are (6.2); none (NO_PARTIES) when not given. */
  rules(line: string): { rules: Rules | null; refusal: string; parties?: Parties };
}

/**
 * `rules` with the lines being removed closed (4.13): nothing is sent or subscribed to there, as
 * on a line whose rules cannot be read. Only for what comes new; what waits is judged by `rules`.
 */
export function refuseWhileRemoving(
  rules: RulesSource,
  isRemoving: (line: string) => boolean,
): RulesSource {
  return {
    rules: (line) =>
      isRemoving(line) ? { rules: null, refusal: removingRefusal(line) } : rules.rules(line),
  };
}

/** No rules file loaded (in-process tests): every line has the defaults. */
export const DEFAULT_RULES_SOURCE: RulesSource = {
  rules: () => ({ rules: DEFAULT_RULES, refusal: "" }),
};

/** What a `$sys.seat` notice says of a seat (4.6, 4.7). */
export interface SeatStateNotice {
  line: string;
  seat: string;
  state: SeatState;
  launcher: LauncherView | null;
}

/**
 * One that queue.drop took out. `sender`: the seat to be told of it, when there is one; `told`:
 * whether it was, or knows already; not when it is on another computer.
 */
export interface Dropped {
  id: string;
  sender: string | null;
  told: boolean;
}

export interface MessagesOptions {
  /** The seat a connection's session is still named for, and is not (Adapters.wasSeat). */
  wasSeat?: (conn: Conn) => WasSeat | null;
  /** What a line is on, as a person is told (deployment.ts); absent: the cloud. */
  upstream?: (line: string) => Upstream;
  store: Store;
  /** Whose `line` was, which this user is no longer on (5.0); null for any other. */
  leftLine?: (line: string) => string | null;
  rules: RulesSource;
  /** Whether a seat is declared in the local configuration (4.1: such a name exists). */
  policy: Pick<NamePolicy, "isDeclared">;
  /** A seat no longer declared, on its way out (4.8): no message is taken for it. */
  withdrawn?: (line: string, seat: string) => boolean;
  /** Whether a queued delivery is on its way to its session at this moment (Delivery). */
  goingOut?: (messageId: string, seat: string) => boolean;
  /** The usage limits, for what msg.publish estimates (4.6 item 5). */
  usage?: Pick<UsageLimits, "limitedBy" | "nearDay">;
  /** The hours without work: what waits for them holds half a queue at most (4.10). */
  hours?: HoursGate;
  /**
   * A seat here whose name is not registered on the cloud its line is on (5.0): declared, or
   * there before the line was joined and being registered ("pending": a little later it is).
   * It cannot send, nor be sent to here (not_registered). Null for any other name.
   */
  notRegistered?: (line: string, seat: string) => "declared" | "pending" | null;
  /**
   * A source here whose name is not registered on the hub its line is on (5.0): "pending" while
   * it may come in a moment, "refused" until the line's rules bind it to this device; else null.
   */
  sourceState?: (line: string, source: string) => "pending" | "refused" | null;
  /**
   * The seats here that subscribe to `subject` and that the relay does not reach by it yet, a
   * line just joined (5.0, CloudSubs.unreached): published now, they would miss it, unsaid.
   */
  unreached?: (line: string, subject: string) => string[];
  /**
   * Subscriptions on lines on the cloud (5.0): the control plane's table, changed through it;
   * the local table is for the other lines.
   */
  cloudSubs?: Pick<CloudSubs, "isJoined" | "table" | "change">;
  /** The relay, for messages on lines on the cloud (5.3, 5.10 msg.send). */
  relay?: RelayPort;
  /** The wildcard seats of the lines not on the cloud (4.8, LocalWildcards). */
  wildcards?: {
    claim(line: string, name: string): "claimed" | "not_allowed" | "limit" | null;
    touch(line: string, name: string): void;
    withdrawn(line: string, name: string): boolean;
  };
  now?: () => number;
}

/** A finish wait asked for on a message (4.14 `notify`): only a seat's, to another seat. */
function notifyAsked(value: unknown, caller: { kind: string; name: string }, subject: string) {
  if (value === undefined) return false;
  if (caller.kind !== "seat") throw bad("notify is for seats");
  if (typeof value !== "boolean") throw bad("notify must be true or false");
  if (!value) return false;
  if (!subject.startsWith("seat.")) throw bad("notify is for a message to a seat, not to a Thread");
  if (subject === `seat.${caller.name}`) throw bad("notify is for a message to another seat");
  return true;
}

/** How many of a person's messages msg.sent can tell of: it is asked right after. */
const OF_PERSON_KEPT = 256;

/** What msg.publish needs of the relay (5.3 "谁决定一条消息投给谁"). */
export interface RelayPort {
  /** Whether `line` is one this device takes part in on the cloud. */
  isJoined(line: string): boolean;
  /** Whether its hub is connected now (else what the relay would decide is unknown). */
  connected(line: string): boolean;
  /** Whether `seat` is a name on `line` as cached (any device's). */
  named(line: string, seat: string): boolean;
  /** Whether this device holds `seat` there. */
  holds(line: string, seat: string): boolean;
  /**
   * Whether `seat`, a name no device has, falls under a prefix a device holds there as cached
   * (5.10 sync.pull `holds`, name.hold): the relay registers it for that device. Absent: never.
   */
  held?(line: string, seat: string): boolean;
  /**
   * Whether `line` is shared with collaborators as far as this device knows (6.2): names not in
   * the cache are then not seen, and answered as not there. Absent: never.
   */
  shared?(line: string): boolean;
  /** Messages of `line` were put out for the relay (after their commit): send them. */
  sent(line: string): void;
  /** The user this device is of there, by their stable identifier; null: not told yet. */
  user(line: string): string | null;
  /** The party of `user` on `line` (6.2): null its owner, undefined not known there. */
  partyOfUser(line: string, user: string): string | null | undefined;
  /** Whether what `user`'s invitation to `line` opens waits for this user (5.11 "放开"). */
  opensWaiting?(line: string, user: string): boolean;
  /** Whether its hub said on this connection that it takes envelope version 2 (0042). */
  takesPeople(line: string): boolean;
  /** Whether it said that it takes version 3, with quotes and files (0059). */
  takesParts(line: string): boolean;
}

/** `at` as a clock on this computer shows it, at most a day on from `now`. */
function clockTime(at: number, now: number): string {
  const d = new Date(at);
  const time = d.toTimeString().slice(0, 5);
  return d.toDateString() === new Date(now).toDateString() ? time : `${time} tomorrow`;
}

/** Rolls back a message to the seat's user that is over the limit (4.10). */
class OverUserLimit extends Error {}

/** One delivery as msg.publish reports it (4.14): an estimate at accept time. */
export interface DeliveryReport {
  seat: string;
  mode: DeliveryMode | null;
  limited_by: QueueLimitedBy | LimitName | null;
  /** It waits, as the seat takes no work now (0061): until when, if that is by itself. */
  closed?: { until: string | null };
}

export class Messages {
  private readonly o: MessagesOptions;
  private readonly now: () => number;
  /** Told after a commit that queued deliveries for these seats (wakes waiting takes). */
  onQueued: (line: string, seats: readonly string[]) => void = () => {};
  /** The markers each seat was given lately (4.6): what a wrong id may be. */
  readonly markers = new GivenMarkers();
  /** What senders wait for to finish (4.14 `notify`); set once the states are served. */
  finish: FinishWaits | null = null;
  /** Whose turn took a person's message and ended (4.14 `turn_ended`); set with it. */
  endedTurns: EndedTurns | null = null;
  /**
   * The seats' current states, for `$sys.seat` (4.7: a subscriber first gets the current
   * value); set once the states are served. `seats` lists the seat names on a line.
   */
  seatStates: {
    seats(line: string): string[];
    isSource(line: string, name: string): boolean;
    current(line: string, seat: string): Promise<SeatStateNotice | null>;
    /** Seats on other devices on a line on the cloud (their `$sys.seat` too, 4.7, 5.10). */
    remoteSeats?(line: string): string[];
    /** A remote seat's current value, or null when it cannot be had now (offline, unknown). */
    remoteCurrent?(line: string, seat: string): Promise<SeatStateNotice | null>;
  } | null = null;
  /**
   * The subscriptions a line works by may have changed: sub.add, sub.remove, the rules' static
   * ones, and on a line on the cloud the control plane's table (answered, queued, pulled). Told
   * after the change; does nothing by default.
   */
  onSubscriptionsChanged: (line: string) => void = () => {};
  /** The rules each line was last brought in step with (static subscriptions, tightening). */
  private readonly synced = new Map<string, Rules>();

  constructor(options: MessagesOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
  }

  handlers(): [string, (ctx: RequestContext) => unknown][] {
    return [
      ["msg.publish", (ctx) => this.publish(ctx)],
      ["msg.sent", (ctx) => this.sent(ctx)],
      ["adapter.publish", (ctx) => this.adapterPublish(ctx)],
      ["sub.add", (ctx) => this.subAdd(ctx)],
      ["sub.remove", (ctx) => this.subRemove(ctx)],
      ["sub.list", (ctx) => this.subList(ctx)],
      ["sub.exists", (ctx) => this.subExists(ctx)],
      ["cap.set", (ctx) => this.capSet(ctx)],
    ];
  }

  /** Operator-only publish entry point for local handoff orchestration (seat.handoff). */
  publishAsOperator(ctx: RequestContext, frame: Record<string, unknown>): Record<string, unknown> {
    if (ctx.caller.kind !== "operator") {
      throw new ProtocolError("not_allowed", "only an operator can publish a handoff brief");
    }
    return this.publish({ ...ctx, request: { ...ctx.request, frame } }) as Record<string, unknown>;
  }

  // ---- adapter.publish ----

  /**
   * adapter.publish (4.14, decision 0039): an adapter sends as a seat whose live instance it
   * holds, for a host that tells only it which session called (dsh's plugin tool, 4.11). Every
   * check that fails is the same not_allowed, naming none (a guardrail within one OS user, 8.1).
   * Then it is that seat's own msg.publish: rules, limits, from, origin, short ids, the cloud's
   * checks. Only reply_to, no subject: to the original's sending seat, as batolin reply.
   */
  private adapterPublish(ctx: RequestContext): unknown {
    const caller = ctx.caller;
    const refused = () =>
      new ProtocolError("not_allowed", "this adapter holds no such live instance of that seat");
    if (caller.kind !== "adapter") throw refused();
    const { line, seat, instance, ...rest } = ctx.request.frame;
    if (!isName(line) || !isName(seat) || typeof instance !== "string" || instance === "") {
      throw bad("line, seat and instance name the instance sent as");
    }
    const current = this.o.store.identities.seat(line, seat)?.instance ?? null;
    if (
      current === null ||
      current.ended !== null ||
      current.instance !== instance ||
      current.host !== caller.host
    ) {
      throw refused();
    }
    const as = { kind: "seat" as const, line, name: seat, instance };
    const frame: Record<string, unknown> = { ...rest };
    if (frame["subject"] === undefined && typeof frame["reply_to"] === "string") {
      const id = this.replyTarget(line, seat, frame["reply_to"]);
      const from = this.o.store.getMessage(id)?.from;
      const back = from === undefined ? null : answerTo(from);
      if (back === null) throw bad("a message from a source or the system cannot be replied to");
      frame["subject"] = back;
      frame["reply_to"] = id;
    }
    return this.publish({ ...ctx, caller: as, request: { ...ctx.request, frame } });
  }

  /**
   * The message a seat replies to (4.6, 0037): a whole id or a short one, among the messages on
   * its line it was handed or sent (`seat` null, an operator: any on the line); any other, or none, is not_found, as batolin reply's msg.get
   * says. A whole id is checked as a short one is: it never tells of a message the seat does not
   * see, or one on another line.
   */
  private replyTarget(line: string, seat: string | null, given: string): string {
    const id = notTheMarker(this.o.store, this.markers, { line, seat, given }, () =>
      resolveMessageId(
        given,
        (part, limit) => this.o.store.messageIdsMatching(line, part, limit),
        (m) => seat === null || this.handedOrSent(m, seat),
      ),
    );
    // Not an id at all: the fields' own check refuses it (bad_request).
    if (!isCanonicalUlid(id)) return id;
    const m = this.o.store.getMessage(id);
    if (m === null || m.line !== line || (seat !== null && !this.handedOrSent(id, seat))) {
      throw new ProtocolError("not_found", `no message ${given}`);
    }
    return id;
  }

  /** Whether message `id` was handed to `seat`, or sent by it (a short id's scope, 0037). */
  private handedOrSent(id: string, seat: string): boolean {
    if (this.o.store.messaging.delivery(id, seat) !== null) return true;
    const from = this.o.store.getMessage(id)?.from;
    return from?.kind === "seat" && from.name === seat;
  }

  // ---- msg.sent ----

  /**
   * A person's messages given to the relay since this process started, the last ones: why each did
   * not go, or null (none known). No notice tells a person of it.
   */
  private readonly ofPerson = new Map<string, string | null>();

  /** Kept of a person's message `id`: given to the relay (null), or why it did not go. */
  private noteOfPerson(id: string, reason: string | null): void {
    const [oldest] = this.ofPerson.keys();
    if (oldest !== undefined && !this.ofPerson.has(id) && this.ofPerson.size >= OF_PERSON_KEPT) {
      this.ofPerson.delete(oldest);
    }
    this.ofPerson.set(id, reason);
  }

  /**
   * msg.sent (4.14, 0042): what became of a person's message on its way to another computer. An
   * operator asks, as no seat of theirs is told: `waiting` for the hub's answer (`connected`:
   * whether it can come now), `taken`, `refused` with its reason (never sent, too: `expired`,
   * `hub_unsupported`, `not_sent`), or `unknown`: given to it before this process started, or too long ago.
   */
  private sent(ctx: RequestContext): unknown {
    const { caller } = ctx;
    if (caller.kind !== "operator") throw new ProtocolError("not_allowed", "for a person only");
    const id = ctx.request.frame["message_id"];
    if (!isCanonicalUlid(id)) throw bad("message_id must be a message's whole id");
    const m = this.o.store.getMessage(id);
    if (m === null || m.line !== caller.line || m.from.kind !== "person") {
      throw new ProtocolError("not_found", `no message ${id} of yours`);
    }
    const reason = this.ofPerson.get(id);
    if (typeof reason === "string") return { state: "refused", reason };
    if (this.o.store.cloudLines.outbox().some((i) => i.messageId === id)) {
      return { state: "waiting", connected: this.o.relay?.connected(m.line) === true };
    }
    // Delivered to a seat here, it was never the relay's to take.
    const here = this.o.store.messaging.deliveriesOf(id).length > 0;
    return { state: reason === null || here ? "taken" : "unknown" };
  }

  // ---- msg.publish ----

  /**
   * msg.publish (4.14), its checks in 4.15's order: the subject's shape (`bad_request`), the
   * body's size (`body_too_large`), on a shared line on the cloud whether the recipient is seen
   * (`not_allowed`, 6.2), the rules (`not_allowed`), the recipient's name
   * (`unknown_name`), dedup (the original's id, `duplicate: true`), the recipients' queues
   * (`queue_full` only when every recipient is full, 4.10). An operator's is a person's (0042): to a
   * seat only, `from` and `origin` filled in here, whatever the request says.
   */
  private publish(ctx: RequestContext): unknown {
    const { caller } = ctx;
    if (caller.kind === "unclaimed") {
      // Named for a seat it is not any more: why, and what to do (4.2 "离开", #866). Its person asks
      // for the seat again, not the session by itself.
      const was = this.o.wasSeat?.(ctx.conn) ?? null;
      throw new ProtocolError(
        "not_allowed",
        was === null
          ? "this session is not a seat, so it cannot send: join first, batolin join <line>:<name>"
          : `this session is named like a seat, and is none, so it cannot send: ${wasSeatNote(was, "en")}. Join only if your user has asked for it, or says yes when you ask`,
      );
    }
    if (caller.kind !== "seat" && caller.kind !== "source" && caller.kind !== "operator") {
      throw new ProtocolError("not_allowed", `a caller of kind ${caller.kind} cannot publish`);
    }
    const person = caller.kind === "operator";
    const name = person ? "" : caller.name;
    // Read as it is given, not from a copy: a test records which fields are (seat-gate.test.ts).
    let frame = ctx.request.frame;
    // A short reply_to (4.6, 0037): among the messages the seat was handed or sent, or the
    // person's line holds.
    if (caller.kind !== "source" && typeof frame["reply_to"] === "string") {
      const reply_to = this.replyTarget(caller.line, person ? null : name, frame["reply_to"]);
      frame = { ...frame, reply_to };
    }
    const {
      subject: given,
      body,
      deliver,
      reply_to: replyTo,
      refs,
      dedup_key: dedupKey,
      author,
      urgent,
      mark,
      asked_parts: asked,
      also_to: alsoTo,
    } = messageFields(frame, person ? "person" : caller.kind);
    const subject = given === OWN_PERSON ? this.ownPerson(caller) : given;
    const notify = notifyAsked(frame["notify"], { kind: caller.kind, name }, subject);

    const line = caller.line;
    const toPerson = subject.startsWith("person.");
    // Who the person is (0042): the user this device is of, on a line on the cloud; nobody else's
    // on a line only here.
    const user = person || toPerson ? this.userOn(line) : null;
    const from = caller.kind === "operator" ? { kind: "person" as const, user } : fromOf(caller);
    if (caller.kind === "seat") this.registered(line, caller.name);
    else if (caller.kind === "source") this.sourceRegistered(line, caller.name);
    // 4.15 "发布的判断顺序", 6.2: on a line on the cloud shared with collaborators, a recipient
    // name not in the cache is not seen, answered as not there (not_allowed, before the rules,
    // never unknown_name). A name this device holds, or declares, is not this step's.
    const seen = parseSubject(subject);
    const to = seen.ok && seen.value.kind === "seat" ? seen.value.seat : null;
    // Here, its name not in yet: it exists, so never unknown_name. One another device has there
    // is that device's: the relay's to deliver.
    if (to !== null && this.o.relay?.named(line, to) !== true) this.registered(line, to);
    if (to !== null && this.unseen(line, to)) {
      const reason = `no seat ${to} on line ${line} that this sender may reach`;
      this.record({
        ts: new Date(this.now()).toISOString(),
        type: "rejected",
        line,
        subject,
        from,
        reason,
      });
      throw new ProtocolError("not_allowed", reason);
    }
    const rules = this.rulesOf(line);
    const parties = this.partiesOf(line);
    const actor: Actor = person
      ? { kind: "operator" }
      : { kind: caller.kind as "seat" | "source", name: caller.name };
    const verdict = mayPublishByRules(rules, actor, subject, parties);
    if (!verdict.ok) {
      this.record({
        ts: new Date(this.now()).toISOString(),
        type: "rejected",
        line,
        subject,
        from,
        reason: verdict.reason,
      });
      throw new ProtocolError("not_allowed", verdict.reason);
    }
    // Only to its own user (6.2), who on a line only here is this one.
    if (toPerson && subject !== personSubject(user)) {
      throw new ProtocolError(
        "not_allowed",
        `on line ${line} a seat here writes to its own user only: ${personSubject(user)}`,
      );
    }
    // And a person to their own seats only, whatever the rules open (the relay's to hold to).
    if (person && to !== null && !this.isUsers(line, user, to, parties)) {
      throw new ProtocolError("not_allowed", `${to} on line ${line} is another user's seat`);
    }
    const parsed = parseSubject(subject);
    const inbox = parsed.ok && parsed.value.kind === "seat" ? parsed.value.seat : null;
    // 5.3 on a line on the cloud: a seat this device holds is delivered to here; another seat,
    // and every Thread, is the relay's to deliver (a Thread also to the subscribers here while
    // the relay cannot be reached, by the cached table: it does not count them twice).
    const relay = this.o.relay?.isJoined(line) === true ? this.o.relay : null;
    /** A seat delivered to here: it exists here and, on a line on the cloud, is held here. */
    const ours = (seat: string) =>
      this.seatExists(line, seat) && (relay?.holds(line, seat) ?? true);
    let here = inbox !== null && ours(inbox);
    // A name on no seat here, under a wildcard seat of a line not on the cloud (4.8): registered
    // now, then delivered to as the seat it is declared as; its max_names reached: refused.
    if (inbox !== null && !here && relay === null && this.o.wildcards !== undefined) {
      const claimed = this.o.wildcards.claim(line, inbox);
      if (claimed === "not_allowed") {
        throw new ProtocolError(
          "not_allowed",
          `the rules of line ${line} do not allow the name ${inbox} (a wildcard seat would take it)`,
        );
      }
      if (claimed === "limit") {
        throw new ProtocolError(
          "limit_reached",
          `${inbox} would be a new name of a wildcard seat on line ${line}, which has all the names it may have (max_names)`,
        );
      }
      here = claimed === "claimed" && ours(inbox);
    }
    // A wildcard seat's name no longer made a seat (its wildcard seat gone, or the rules no
    // longer allowing it): refused until it is let go, never queued for a seat nothing starts.
    if (inbox !== null && this.o.wildcards?.withdrawn(line, inbox) === true) {
      throw new ProtocolError(
        "not_allowed",
        `${inbox} on line ${line} is no longer a seat of a wildcard seat (the rules or config.json changed)`,
      );
    }
    if (inbox !== null && here) this.o.wildcards?.touch(line, inbox);
    // Another device's seat goes to the relay; a name this device holds there but has no seat
    // for here, or a name on no device, is unknown_name (as before the relay).
    // A name on no device but under a prefix a device holds (5.10 name.hold): the relay's to
    // register for that device, so it goes to the relay; which needs the cloud (offline).
    const underHold =
      inbox !== null &&
      !here &&
      relay !== null &&
      !relay.holds(line, inbox) &&
      !relay.named(line, inbox) &&
      relay.held?.(line, inbox) === true;
    if (underHold && relay?.connected(line) !== true) {
      throw new ProtocolError(
        "offline",
        `${inbox} on line ${line} is for the hub to register (a wildcard seat's prefix), and ${this.o.upstream?.(line) ?? "the cloud"} cannot be reached`,
      );
    }
    if (
      inbox !== null &&
      !here &&
      !underHold &&
      (relay === null || relay.holds(line, inbox) || !relay.named(line, inbox))
    ) {
      const owner = this.o.leftLine?.(line) ?? null;
      const why =
        owner === null ? "" : `: this computer takes part in the line of ${owner} no more`;
      throw new ProtocolError("unknown_name", `there is no seat ${inbox} on line ${line}${why}`);
    }
    // A hub of an earlier batolin takes neither (0042): a person is told now, and a seat's answer
    // stays here, where its person may read it. Not connected, it is not known: kept, and the
    // refusal told when it comes.
    const oldHub = relay?.connected(line) && !relay.takesPeople(line);
    if (person && !here && oldHub) {
      throw new ProtocolError(
        "not_allowed",
        `${inbox} is on another computer, and the batolin on the hub's computer does not carry a person's messages yet: upgrade batolin there`,
      );
    }
    const parts =
      asked === undefined
        ? null
        : wholeParts(asked, body, {
            message: (given) => {
              const m = this.o.store.getMessage(this.replyTarget(line, null, given));
              if (m === null) throw new ProtocolError("not_found", `no message ${given}`);
              return m;
            },
            user,
            here: ours,
          });
    // It would pass the message on without its parts, and say nothing (0059). Not connected, the
    // outbox looks before it sends.
    if (parts !== null && !here && relay?.connected(line) === true && !relay.takesParts(line)) {
      throw new ProtocolError(
        "not_allowed",
        `${inbox} is on another computer, and the batolin on the hub's computer does not carry quotes and files yet: upgrade batolin there`,
      );
    }
    const relayed = relay !== null && !here && !(toPerson && oldHub);
    if (notify && relayed) {
      throw new ProtocolError(
        "not_allowed",
        `${inbox} is on another device, which does not report when it has finished with a message: send it without notify (--notify)`,
      );
    }
    if (notify && this.finish === null) throw new ProtocolError("internal", "no states are kept");
    if (notify && this.finish?.full(line, name) === true) {
      throw new ProtocolError(
        "limit_reached",
        `${name} waits for ${FINISH_WAITS_MAX} messages sent with notify already, the most at a time`,
      );
    }
    // A Thread the relay delivers: not taken while a subscriber here is not one there yet. With
    // the relay out of reach it is delivered here by the table, those subscriptions included.
    if (relayed && inbox === null && !toPerson && relay?.connected(line) === true) {
      const missing = this.o.unreached?.(line, subject) ?? [];
      if (missing.length > 0) {
        throw new ProtocolError(
          "not_registered",
          `${missing.join(", ")} on line ${line} ${missing.length === 1 ? "subscribes" : "subscribe"} to ${subject}, and ${missing.length === 1 ? "is" : "are"} being registered on ${this.o.upstream?.(line) ?? "the cloud"} now: try again in a moment`,
          { pending: true },
        );
      }
    }

    const ts = new Date(this.now()).toISOString();
    const message: StoredMessage = {
      id: ulid(this.now()),
      line,
      ts,
      subject,
      from,
      origin: ORIGIN[from.kind],
      deliver: deliver as DeliveryMode,
      reply_to: replyTo as string | null,
      refs: refs as string[],
      body,
      // 4.14: filled by the sending device's local process (5.6), never taken from the caller
      // (an unknown parameter, ignored as 4.14 says); null on the local layer.
      sig: null,
      ...(urgent === undefined ? {} : { urgent }),
      ...(mark === undefined ? {} : { mark }),
      ...(typeof author === "string" ? { author } : {}),
      ...(typeof dedupKey === "string" ? { dedup_key: dedupKey } : {}),
      ...(parts === null ? {} : { parts }),
      ...(alsoTo === undefined ? {} : { also_to: alsoTo }),
    };
    const size = messageBytes(message);
    const store = this.o.store;
    const original = store.duplicateOf(message);
    if (original !== null) {
      return { id: original, duplicate: true, deliveries: [], relayed: false };
    }

    this.sync(line);
    const publisher = caller.kind === "seat" ? caller.name : null;
    // A Thread on a line on the cloud while the relay cannot be reached: routed by the whole
    // cached table (as the relay would, fallbacks included), then delivered to the seats held
    // here only; the others are the relay's, once it can be reached.
    let elsewhere = 0;
    let recipients: string[];
    // To a person: kept in the run log and for the page to read; nobody is woken (4.3).
    if (toPerson) recipients = [];
    else if (here) recipients = [inbox as string];
    else if (inbox !== null || relay?.connected(line)) recipients = [];
    else if (relay !== null) {
      const all = this.route(
        rules,
        subject,
        this.subscriptionsOf(line),
        name,
        publisher,
        parties,
      ).filter((s) => s !== publisher);
      recipients = all.filter(ours);
      elsewhere = all.length - recipients.length;
    } else
      recipients = this.route(
        rules,
        subject,
        this.liveSubscriptions(line),
        name,
        publisher,
        parties,
      );
    const sender: Sender = person
      ? `person:${user ?? "local"}`
      : `${caller.kind as "seat" | "source"}:${name}`;
    const deliveries: NewDelivery[] = [];
    const reports: DeliveryReport[] = [];
    const limited: RunEvent[] = [];
    // 4.10: a seat's own messages are not delivered to it. 6.2, as a defence: the seats here are
    // this device's user's, as is the publisher, so none is another user's to need `open`; were
    // one to be (a name not in the cache, taken as nobody's known), it is not delivered here.
    for (const seat of recipients.filter(
      (s) => s !== publisher && (person || reachable(rules, parties, name, s)),
    )) {
      const full = this.queueFull(line, seat, sender, rules, parties);
      if (full !== null) {
        reports.push({ seat, mode: null, limited_by: full });
        limited.push({
          ts,
          type: "limited",
          line,
          seat,
          subject,
          message_id: message.id,
          from: message.from,
          limited_by: full,
        });
        continue;
      }
      const top = acrossUsers(
        ceiling(
          rules,
          seat,
          subject,
          {
            deliver: message.deliver as DeliveryMode,
            origin: message.origin as MessageOrigin,
            capSet: store.messaging.caps(line, seat),
          },
          parties,
        ),
        rules,
        parties,
        // A person's are to their own seats (6.2).
        person ? seat : name,
        seat,
      );
      if (notify && top === "hold") {
        throw new ProtocolError(
          "not_allowed",
          `a message to ${seat} is held, never handed over, so it does not finish: send it without notify (--notify)`,
        );
      }
      const hurry = urgentHere(message, seat, parties);
      deliveries.push({ seat, sender, bytes: size, ceiling: top, urgent: hurry });
      const waits = this.o.hours?.holds(line, seat, sender) === true;
      const until = waits ? (this.o.hours?.of(line, seat).until ?? null) : null;
      reports.push({
        ...{ seat, ...this.estimate(line, seat, top, sender) },
        ...(waits
          ? { closed: { until: until === null ? null : new Date(until).toISOString() } }
          : {}),
      });
    }
    // 4.10: every recipient full is queue_full; for a Thread routed here while offline, unless
    // some recipients are another device's (the relay's to judge).
    if (reports.length > 0 && deliveries.length === 0 && (!relayed || elsewhere === 0)) {
      const why = reports.map((r) => `${r.seat} (${r.limited_by})`).join(", ");
      throw new ProtocolError("queue_full", `every recipient's queue is full: ${why}`);
    }
    // Out for the relay with it, all or nothing (5.3: kept here until the relay answers); the
    // deliveries made here recorded by (id, seat), so the relay sending it back to this device
    // does not deliver them twice (5.10).
    let over: OverLimit | null = null;
    const keep = () =>
      store.accept(
        message,
        deliveries,
        limited,
        () => {
          // Counted as it is kept (4.10): over the limit, all of it is rolled back.
          if (toPerson) {
            const asked = message.reply_to === null ? null : store.getMessage(message.reply_to);
            over = store.forPerson.charge(message, asked, this.now());
            if (over !== null) throw new OverUserLimit();
          }
          if (relayed) {
            store.cloudLines.outboxAdd(message.id, line, message.ts);
            // Kept from now; moved on when the relay takes it (it may be much later).
            const at = this.now();
            for (const d of deliveries)
              store.cloudLines.markDelivered(message.id, d.seat, line, at);
          }
          for (const d of publisher === null ? [] : deliveries) {
            // One that does not wake it is no answer to a seat that went to sleep for it (4.14); nor is
            // one that says it is only on the way.
            if (mark !== "progress" && (d.ceiling === "now" || d.ceiling === "turn")) {
              this.finish?.replied(line, name, d.seat, message.reply_to);
            }
            if (notify) this.finish?.add(line, message.id, name, d.seat);
          }
        },
        "local",
      );
    let accepted: ReturnType<typeof keep>;
    try {
      accepted = keep();
    } catch (err) {
      if (!(err instanceof OverUserLimit) || over === null) throw err;
      throw this.overUserLimit(message, over);
    }
    if (!accepted.duplicate && deliveries.length > 0) {
      this.onQueued(
        line,
        deliveries.map((d) => d.seat),
      );
    }
    if (!accepted.duplicate && relayed && person) this.noteOfPerson(message.id, null);
    if (!accepted.duplicate && relayed) relay?.sent(line);
    // 4.10: said to whoever sends to a seat here; one elsewhere spends that device's wake-ups.
    const near =
      accepted.duplicate || deliveries.length === 0 ? null : (this.o.usage?.nearDay(line) ?? null);
    return {
      id: accepted.id,
      duplicate: accepted.duplicate,
      deliveries: accepted.duplicate ? [] : reports,
      // 4.14 as of !233: what was handed to the relay is not listed in deliveries.
      relayed: !accepted.duplicate && relayed,
      ...(notify ? { notify: true } : {}),
      ...(mark === undefined ? {} : { mark }),
      // The person may be at another of their computers, which it does not reach (0042).
      ...(toPerson && oldHub ? { kept_here: true } : {}),
      ...(near === null ? {} : { near_limit: near }),
    };
  }

  /**
   * The subject a seat's `person.me` stands for (0055): its own user's. Refused when that user has a
   * seat called `me` there, for it could be meant: never guessed. Another user's does not count, or
   * by such a name they would keep others from writing to theirs.
   */
  private ownPerson(caller: Caller): string {
    if (caller.kind !== "seat") {
      throw bad(`${OWN_PERSON} is a session's own user: only a seat writes to it`);
    }
    const { line } = caller;
    const user = this.userOn(line);
    const own = personSubject(user);
    const there = this.seatExists(line, "me") || this.o.relay?.named(line, "me") === true;
    if (there && this.isUsers(line, user, "me", this.partiesOf(line))) {
      throw bad(
        `line ${line} has a seat called me: nothing was sent. For that seat, write to seat.me; for your user, to ${own}`,
      );
    }
    return own;
  }

  /** A seat's message to its user not taken (4.10): on record, and said with when there is room. */
  private overUserLimit(message: StoredMessage, over: OverLimit): ProtocolError {
    const { line, subject, from } = message;
    const next = clockTime(over.next, this.now());
    const reason =
      over.whose === "seat"
        ? `a seat writes to its user ${SEAT_HOUR_MAX} times an hour at most, not counting its first answer to each message of theirs`
        : `the seats on this computer write to their user ${ALL_HOUR_MAX} times an hour at most, all together`;
    const ts = new Date(this.now()).toISOString();
    this.record({ ts, type: "rejected", line, subject, from, reason });
    return new ProtocolError(
      "limit_reached",
      `not sent: ${reason}. The next can go at ${next}: put what is left to say into that one`,
    );
  }

  /**
   * The user a person is on `line` (0042): by their stable identifier on one on the cloud, null on
   * one only here. Throws while this device has not been told whose it is.
   */
  private userOn(line: string): string | null {
    if (this.o.relay?.isJoined(line) !== true) return null;
    const user = this.o.relay.user(line);
    if (user !== null) return user;
    throw new ProtocolError(
      "offline",
      `line ${line} is shared with other computers, and ${this.o.upstream?.(line) ?? "the cloud"} has not said yet whose this one is, which a person's message needs: try again once it is connected`,
    );
  }

  /** Whether `seat` on `line` is `user`'s (6.2), as this device was told. */
  private isUsers(line: string, user: string | null, seat: string, parties: Parties): boolean {
    if (user === null || this.o.relay === undefined) return true;
    return this.o.relay.partyOfUser(line, user) === partyOf(seat, parties);
  }

  /**
   * Whether a message from `sender` may not enter `seat`'s queue (4.10): the queue already is
   * at its count or byte limit, or the sender already holds half of either. Null when it may.
   */
  private queueFull(
    line: string,
    seat: string,
    sender: Sender,
    rules: Rules,
    parties: Parties = NO_PARTIES,
  ): QueueLimitedBy | null {
    const limits = limitsFor(rules, seat, parties);
    const u = this.o.store.messaging.queueUsage(line, seat, sender);
    // As 4.10 says it: refused once the queue already is at its limit, or the sender already
    // holds half of it; the message itself may then take either a little past.
    if (u.messages >= limits.queue_messages) return QUEUE_LIMITED_BY.messages;
    if (u.bytes >= limits.queue_bytes) return QUEUE_LIMITED_BY.bytes;
    if (u.senderMessages >= limits.queue_messages / 2) return QUEUE_LIMITED_BY.senderMessages;
    if (u.senderBytes >= limits.queue_bytes / 2) return QUEUE_LIMITED_BY.senderBytes;
    // Other users' together, and what waits for the hours without work, hold half of it at most:
    // not even several of their seats keep the owner's own out (4.10, 0061).
    const self = this.o.relay?.user(line) ?? null;
    const shared = (s: Sender) =>
      isOthers(s, seat, parties, self) || this.o.hours?.holds(line, seat, s) === true;
    if (!shared(sender)) return null;
    const theirs = this.o.store.messaging.queueBySender(line, seat).filter((q) => shared(q.sender));
    const sum = (of: "messages" | "bytes") => theirs.reduce((n, q) => n + q[of], 0);
    if (sum("messages") >= limits.queue_messages / 2) return QUEUE_LIMITED_BY.senderMessages;
    if (sum("bytes") >= limits.queue_bytes / 2) return QUEUE_LIMITED_BY.senderBytes;
    return null;
  }

  /**
   * The mode msg.publish reports (4.14: estimated from the state at accept): 4.6 item 4 with the
   * seat's current instance's capabilities, when it has one (the ceiling otherwise), then item 5;
   * and the usage limit that lowered it.
   */
  private estimate(
    line: string,
    seat: string,
    top: DeliveryMode,
    sender: Sender,
  ): { mode: DeliveryMode; limited_by: LimitName | null } {
    const caps = this.o.store.identities.seat(line, seat)?.instance?.capabilities;
    const offered = waitingMode(caps, top, this.o.store.begun.has(line, seat));
    const limitedBy = wakes(offered) ? (this.o.usage?.limitedBy(line, seat, sender) ?? null) : null;
    return { mode: limitedBy === null ? offered : "passive", limited_by: limitedBy };
  }

  /**
   * The line's subscriptions of seats that exist (registered or declared): a static one names
   * a seat that may not, or no longer (unregistered), and then counts for no one (4.14, 4.15),
   * neither delivering nor keeping a fallback from taking the message.
   */
  private liveSubscriptions(line: string): StoredSubscription[] {
    // Each seat judged once, however many subscriptions it has.
    const exists = new Map<string, boolean>();
    return this.subscriptionsOf(line).filter((s) => {
      let e = exists.get(s.seat);
      if (e === undefined) {
        e = this.seatExists(line, s.seat);
        exists.set(s.seat, e);
      }
      return e;
    });
  }

  /** Whether `seat` is a name another device holds, on a line on the cloud (as cached). */
  private heldElsewhere(line: string, seat: string): boolean {
    const { relay } = this.o;
    return relay?.isJoined(line) === true && relay.named(line, seat) && !relay.holds(line, seat);
  }

  /**
   * Whether `seat` is a seat here: not one another device holds, though a record is here, nor one
   * gone from config.json that ends its last turn (4.8, 0051).
   */
  private seatExists(line: string, seat: string): boolean {
    if (this.heldElsewhere(line, seat) || this.o.withdrawn?.(line, seat) === true) return false;
    return (
      this.o.store.identities.seat(line, seat) !== null || this.o.policy.isDeclared(line, seat)
    );
  }

  // ---- subscriptions and caps ----

  /** sub.add (4.4, 4.15): a seat subscribes; a static subscription is reported, not duplicated. */
  private async subAdd(ctx: RequestContext): Promise<unknown> {
    const seat = this.seatCaller(ctx.caller);
    const p = ctx.request.frame;
    const pattern = p["subject"];
    if (typeof pattern !== "string") throw bad("subject must be a string");
    const fallback = p["fallback"] ?? false;
    if (typeof fallback !== "boolean") throw bad("fallback must be a boolean");
    const line = seat.line;
    const rules = this.rulesOf(line);
    // 6.2: a seat's state is subscribed to by its name only within the names this user may see,
    // whether the name exists yet or not (a subscription may come before the seat); outside
    // them it answers as not there, the same either way.
    const named = parseSubject(pattern);
    if (
      named.ok &&
      named.value.kind === "sys_seat" &&
      outOfView(rules, this.partiesOf(line), named.value.seat)
    ) {
      throw new ProtocolError(
        "not_allowed",
        `no seat ${named.value.seat} on line ${line} whose state this seat may follow`,
      );
    }
    const verdict = maySubscribeByRules(rules, seat.name, pattern, this.partiesOf(line));
    if (!verdict.ok) throw new ProtocolError(verdict.code, verdict.reason);
    this.sync(line);
    const messaging = this.o.store.messaging;
    const existing = this.subscriptionOf(line, seat.name, pattern);
    if (existing?.static === true) {
      if (existing.fallback !== fallback) {
        throw new ProtocolError(
          "not_allowed",
          `${pattern} is a static subscription of ${seat.name} with fallback ${existing.fallback}; the rules file changes it`,
        );
      }
      return { seat: seat.name, subject: pattern, fallback, static: true };
    }
    const states = this.seatStates;
    if (states !== null && pattern.startsWith("$sys.seat.")) {
      const name = pattern.slice("$sys.seat.".length);
      if (states.isSource(line, name)) {
        // A source has no $sys.seat subject (4.3): its state is read with status.follow.
        throw new ProtocolError("not_allowed", `${name} is a source; it has no $sys.seat subject`);
      }
    }
    const cloud = this.cloudOf(line);
    // On a line on the cloud through the control plane (made, or queued while offline, 5.0).
    let isStatic = false;
    if (cloud !== null) {
      const made = await cloud.change(line, {
        action: "add",
        seat: seat.name,
        subject: pattern,
        fallback,
      });
      // The cloud's rules may be newer than the cache: a static one is the rules' (4.15).
      isStatic = made === "static";
    } else {
      messaging.putSubscription(line, seat.name, pattern, fallback);
      this.subscriptionsChanged(line);
    }
    // 4.7: a subscriber of $sys.seat.<seat> first gets the current value. A pattern can match
    // a $sys subject only if it starts with that literal segment (4.3: * and > never match a $
    // segment). If the current values cannot be sent, a new subscription is taken back.
    if (states !== null && pattern.startsWith("$sys.")) {
      try {
        for (const s of states.seats(line)) {
          if (!matches(pattern, `$sys.seat.${s}`)) continue;
          const current = await states.current(line, s);
          if (current !== null) this.sendSeatState(current, [seat.name]);
        }
      } catch (err) {
        if (existing === null) {
          if (cloud === null) messaging.removeSubscription(line, seat.name, pattern);
          else {
            await cloud
              .change(line, {
                action: "remove",
                seat: seat.name,
                subject: pattern,
                fallback: false,
              })
              .catch(() => {});
          }
          this.subscriptionsChanged(line);
        }
        throw err;
      }
      // Seats on other devices: their current value too, when it can be had; when it cannot
      // (offline, not answered), none is given and the subscription stands.
      for (const s of states.remoteSeats?.(line) ?? []) {
        if (!matches(pattern, `$sys.seat.${s}`)) continue;
        let current: SeatStateNotice | null = null;
        try {
          current = (await states.remoteCurrent?.(line, s)) ?? null;
        } catch {
          current = null;
        }
        if (current !== null) this.sendSeatState(current, [seat.name]);
      }
    }
    return { seat: seat.name, subject: pattern, fallback, static: isStatic };
  }

  /** sub.remove (4.4): a static subscription is removed only by the rules file. */
  private async subRemove(ctx: RequestContext): Promise<unknown> {
    const seat = this.seatCaller(ctx.caller);
    const pattern = ctx.request.frame["subject"];
    if (typeof pattern !== "string") throw bad("subject must be a string");
    this.sync(seat.line);
    if (this.subscriptionOf(seat.line, seat.name, pattern)?.static === true) {
      throw new ProtocolError(
        "not_allowed",
        `${pattern} is a static subscription of ${seat.name}; remove it from the rules file`,
      );
    }
    const cloud = this.cloudOf(seat.line);
    if (cloud !== null) {
      // Queued (kept across restarts) and sent in a frame of the cloud's: what is not a pattern
      // (at most 256 bytes, 4.3) is refused here, before it could block the queue (step 4).
      if (!isPattern(pattern)) {
        throw bad("subject must be a subject or a pattern");
      }
      const change: SubChange = {
        action: "remove",
        seat: seat.name,
        subject: pattern,
        fallback: false,
      };
      await cloud.change(seat.line, change);
    } else {
      if (this.o.store.messaging.removeSubscription(seat.line, seat.name, pattern)) {
        this.subscriptionsChanged(seat.line);
      }
    }
    return null;
  }

  /** sub.list (4.14): the line's subscriptions, or one seat's. */
  private subList(ctx: RequestContext): unknown {
    const caller = ctx.caller;
    if (caller.kind !== "seat" && caller.kind !== "unclaimed" && caller.kind !== "operator") {
      throw new ProtocolError(
        "not_allowed",
        `a caller of kind ${caller.kind} cannot list subscriptions`,
      );
    }
    const seat = ctx.request.frame["seat"];
    if (seat !== undefined && typeof seat !== "string") throw bad("seat must be a string");
    this.sync(caller.line);
    return this.subscriptionsOf(caller.line)
      .filter((s) => seat === undefined || s.seat === seat)
      .map((s) => ({ seat: s.seat, subject: s.subject, fallback: s.fallback, static: s.static }));
  }

  /** sub.exists (4.5, 4.15): whether a normal subscription exists, for a source. */
  private subExists(ctx: RequestContext): unknown {
    const caller = ctx.caller;
    if (caller.kind !== "source") {
      throw new ProtocolError("not_allowed", "only sources ask whether a subscription exists");
    }
    const pattern = ctx.request.frame["subject"];
    if (typeof pattern !== "string" || !isPattern(pattern))
      throw bad("subject must be a subject or a pattern");
    const rules = this.rulesOf(caller.line);
    const parties = this.partiesOf(caller.line);
    const may = mayAskExists(rules, caller.name, pattern, parties);
    if (!may.ok) throw new ProtocolError("not_allowed", may.reason);
    this.sync(caller.line);
    // Those of seats on other devices count too: what the source publishes reaches them.
    const live = this.liveSubscriptions(caller.line);
    const far = this.subscriptionsOf(caller.line).filter((s) =>
      this.heldElsewhere(caller.line, s.seat),
    );
    return { exists: exists(rules, pattern, [...live, ...far], parties) };
  }

  /**
   * cap.set (4.6 item 2, 4.14): the seat's own cap for a pattern, `null` to remove it. Another
   * seat's inbox or notices are refused (they are never delivered to this seat).
   */
  private capSet(ctx: RequestContext): unknown {
    const seat = this.seatCaller(ctx.caller);
    const p = ctx.request.frame;
    const pattern = p["subject"];
    if (typeof pattern !== "string" || !isPattern(pattern))
      throw bad("subject must be a subject or a pattern");
    const mode = p["deliver"];
    if (mode !== null && !MODES.includes(mode as DeliveryMode)) {
      throw bad("deliver must be now, turn, passive, hold or null");
    }
    const parsed = parseSubject(pattern);
    if (parsed.ok) {
      const v = parsed.value;
      if ((v.kind === "seat" || v.kind === "sys_notice") && v.seat !== seat.name) {
        throw new ProtocolError(
          "not_allowed",
          `${pattern} is another seat's; it never reaches ${seat.name}`,
        );
      }
    }
    this.o.store.messaging.setCap(seat.line, seat.name, pattern, mode as DeliveryMode | null);
    return null;
  }

  // ---- keeping a line in step with its rules (4.4, 4.15) ----

  /**
   * Brings the line in step with its rules when they changed since the last time: the static
   * subscriptions copied from the file; dynamic subscriptions the rules no longer allow deleted;
   * queued messages a seat may no longer receive dropped; a notice to each seat affected. Runs
   * before anything reads subscriptions or queues. Invalid rules change nothing (everything on
   * the line is refused until they are valid again).
   */
  sync(line: string): void {
    const view = this.o.rules.rules(line);
    const rules = view.rules;
    const parties = view.parties ?? NO_PARTIES;
    if (rules === null || this.synced.get(line) === rules) return;
    const store = this.o.store;
    const messaging = store.messaging;
    const noticed: string[] = [];
    // All of it or none: the static subscriptions, the deletions, the drops, their run log
    // entries and the notices commit together, and the line counts as synced only after.
    // On a line on the cloud the subscriptions are the control plane's to keep in step (5.0);
    // the queued messages are this device's.
    const onCloud = this.cloudOf(line) !== null;
    store.transaction(() => {
      const notices: Notice[] = [];
      if (!onCloud) {
        messaging.replaceStatic(line, rules.subscriptions);
        for (const s of messaging.subscriptions(line)) {
          if (s.static || maySubscribeByRules(rules, s.seat, s.subject, parties).ok) continue;
          messaging.removeSubscription(line, s.seat, s.subject);
          notices.push({ kind: "subscription_removed", seat: s.seat, pattern: s.subject });
        }
      }
      const dropped = messaging
        .deliveriesIn(line, ["queued", "failed"])
        .filter(
          (d) => !mayReceive(rules, d.seat, d.subject, parties) || !stillReaches(rules, parties, d),
        );
      messaging.dropDeliveries(dropped);
      const counts = new Map<string, { seat: string; subject: string; count: number }>();
      const ts = new Date(this.now()).toISOString();
      for (const d of dropped) {
        const key = `${d.seat}\u0000${d.subject}`;
        const c = counts.get(key) ?? { seat: d.seat, subject: d.subject, count: 0 };
        c.count++;
        counts.set(key, c);
        store.appendEvent({
          ts,
          type: "rejected",
          line,
          seat: d.seat,
          subject: d.subject,
          message_id: d.messageId,
          reason: "the rules no longer allow this seat to receive it",
        });
      }
      for (const c of counts.values()) notices.push({ kind: "queued_dropped", ...c });
      // Their senders too, each once, but for what they know already will not be delivered (4.4).
      const gone = new Map<string, { id: string; recipient: string }[]>();
      const waited = this.finish?.ended(
        line,
        dropped.map((d) => ({ id: d.messageId, how: "not_allowed" as const })),
      );
      noticed.push(...(waited?.told ?? []));
      for (const d of dropped) {
        if (knownUndelivered(d) || waited?.ids.has(d.messageId) === true) continue;
        const seat = this.senderHere(line, d.messageId, d.seat);
        if (seat === null) continue;
        gone.set(seat, [...(gone.get(seat) ?? []), { id: d.messageId, recipient: d.seat }]);
      }
      for (const [seat, messages] of gone) notices.push({ kind: "sent_dropped", seat, messages });
      for (const n of notices) {
        const { message, delivery } = this.noticeMessage(line, rules, n);
        store.acceptInTransaction(message, [delivery], [], "local");
        noticed.push(n.seat);
      }
    });
    this.synced.set(line, rules);
    if (!onCloud) this.subscriptionsChanged(line);
    if (noticed.length > 0) this.onQueued(line, noticed);
  }

  /**
   * `line` is only here from now on (left, 5.0), its subscriptions back in the local table: judged
   * by its own rules, seen before or not.
   */
  lineLeft(line: string): void {
    this.synced.delete(line);
    this.sync(line);
  }

  /**
   * Dynamic subscriptions a pull of a line on the cloud no longer has (5.10 line.rules: the rules
   * changed, and the control plane deleted those they no longer allow): each seat of this device
   * (`heldHere`) whose subscription the line's new rules do not allow gets a
   * subscription_removed notice, as when the rules tighten here (4.4). One its own sub.remove
   * took away is still allowed by the rules, and is not told.
   */
  cloudSubscriptionsGone(
    line: string,
    gone: readonly { seat: string; subject: string }[],
    heldHere: (seat: string) => boolean,
  ): void {
    const { rules, parties } = this.o.rules.rules(line);
    if (rules === null) return;
    for (const g of gone) {
      if (!heldHere(g.seat) || maySubscribeByRules(rules, g.seat, g.subject, parties).ok) continue;
      this.sendNotice(line, rules, {
        kind: "subscription_removed",
        seat: g.seat,
        pattern: g.subject,
      });
    }
  }

  /**
   * Sends a system notice (4.6) to its seat: not limited by the queue and taking no share
   * (4.10); its ceiling from the seat's caps and the `system` default.
   */
  sendNotice(line: string, rules: Rules, n: Notice): string {
    const { message, delivery } = this.noticeMessage(line, rules, n);
    this.o.store.accept(message, [delivery], [], undefined, "local");
    this.onQueued(line, [n.seat]);
    return message.id;
  }

  /** `line` was removed on another computer (5.0): each of its seats here is told. */
  lineEndingNotice(line: string, clears_at: number | null): void {
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    for (const seat of this.o.store.identities.seatsOf(line)) {
      this.sendNotice(line, rules, { kind: "line_ending", seat, line, clears_at });
    }
  }

  /**
   * A session was taken for `seat` by its name (4.6, 4.13 as of !270): a claimed notice to the
   * seat, saying which seat on which line it now is. Passive as every `$sys` notice: it goes in
   * with the next batch, never waking the session for itself.
   */
  claimedNotice(line: string, seat: string, how: ClaimedHow = {}): void {
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    // Counted once what its earlier instance had not finished is unconfirmed (beforeNewInstance).
    const unconfirmed = this.o.store.messaging.unconfirmedOf(line, seat);
    this.sendNotice(line, rules, { kind: "claimed", seat, line, ...how, unconfirmed });
  }

  /**
   * The session its user chose as they joined is told that it is this seat (5.11), and woken to go
   * on. Whether it can be: else it is told with its next turn.
   */
  admittedNotice(line: string, seat: string): boolean {
    const { store } = this.o;
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    const caps = store.identities.seat(line, seat)?.instance?.capabilities;
    const can = caps !== undefined && wakes(idleMode(caps, "turn", store.begun.has(line, seat)));
    this.sendNotice(line, rules, { kind: "admitted", seat, line });
    return can;
  }

  /** A sandboxed seat's session no longer reaches batolin: somebody joined its line (4.11). */
  replyClosedNotice(line: string, seat: string): void {
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    this.sendNotice(line, rules, { kind: "reply_closed", seat, line });
  }

  /** Nobody else is on its line any more: told with the first batch that can answer (4.11). */
  replyReopenedNotice(line: string, seat: string): void {
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    this.sendNotice(line, rules, { kind: "reply_reopened", seat, line });
  }

  /**
   * A seat's state changed (4.7): a `$sys.seat.<seat>` notice to the seats whose subscriptions
   * the rules let it reach (`to`: only these, for a new subscriber's current value). Not limited
   * by the queue and taking no share (4.10); the `system` ceiling (passive by default).
   */
  sendSeatState(n: SeatStateNotice, to?: readonly string[]): void {
    const rules = this.o.rules.rules(n.line).rules;
    if (rules === null) return;
    // 6.2: the state of a name this device does not see goes to no one here.
    if (this.unseen(n.line, n.seat)) return;
    this.sync(n.line);
    const subject = `$sys.seat.${n.seat}`;
    const recipients = route(
      rules,
      subject,
      this.liveSubscriptions(n.line),
      null,
      this.partiesOf(n.line),
    ).filter((s) => to === undefined || to.includes(s));
    if (recipients.length === 0) return;
    const one: Notice = {
      kind: "seat_state",
      seat: n.seat,
      state: n.state,
      launcher: launcherNoticeFields(n.launcher),
    };
    const built = recipients.map((r) => this.noticeMessage(n.line, rules, one, r));
    const message = (built[0] as { message: StoredMessage }).message;
    this.o.store.accept(
      message,
      built.map((b) => b.delivery),
      [],
      undefined,
      "local",
    );
    this.onQueued(n.line, recipients);
  }

  /**
   * A system notice accepted inside the caller's open transaction (e.g. inbox.ack stopping a
   * delivery at `failed`); the caller tells onQueued after its commit.
   */
  noticeInTransaction(line: string, n: Notice): string {
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    const { message, delivery } = this.noticeMessage(line, rules, n);
    return this.o.store.acceptInTransaction(message, [delivery], [], "local").id;
  }

  /**
   * A message of `n.seat` was refused, inside the caller's transaction. One notice at most waits for
   * the same seat with the same reason and recipient (4.6): this one takes the place of it, and
   * tells of both. Not of one on its way to the session now, or tried already: that may be read as
   * it is.
   */
  private refusedInTransaction(line: string, n: Extract<Notice, { kind: "message_rejected" }>) {
    const { store } = this.o;
    if (n.unopened !== undefined || n.here === true) return this.noticeInTransaction(line, n);
    for (const d of store.messaging.queueOf(line, n.seat, ["queued"])) {
      if (d.sender !== "system" || d.attempts > 0) continue;
      if (this.o.goingOut?.(d.messageId, n.seat) === true) continue;
      const was = refusedIn(store.getMessage(d.messageId)?.body ?? "");
      if (was === null || was.reason !== n.reason || was.recipient !== n.recipient) continue;
      store.messaging.dropDeliveries([d]);
      const more = { count: was.count + 1, last: n.id };
      const id = this.noticeInTransaction(line, { ...n, id: was.first, more });
      store.messaging.queuedSince(id, n.seat, d.queuedAt);
      return id;
    }
    return this.noticeInTransaction(line, n);
  }

  /**
   * The seat here that sent `messageId`, to be told what became of it at `recipient`; null when a
   * source or the system did, the recipient itself, a seat of another device, or one that sent it
   * with `notify` and is told how it ended by that alone (4.14), unless `waiting`.
   */
  senderHere(line: string, messageId: string, recipient: string, waiting = false): string | null {
    if (!waiting && this.o.store.messaging.finishWait(messageId) !== null) return null;
    const from = this.o.store.getMessage(messageId)?.from;
    if (from?.kind !== "seat" || from.name === recipient) return null;
    return this.seatExists(line, from.name) ? from.name : null;
  }

  private noticeMessage(
    line: string,
    rules: Rules,
    n: Notice,
    to: string = n.seat,
  ): { message: StoredMessage; delivery: NewDelivery } {
    const { subject, body } = notice(n, this.o.upstream?.(line) ?? "the cloud");
    const message: StoredMessage = {
      id: ulid(this.now()),
      line,
      ts: new Date(this.now()).toISOString(),
      subject,
      from: { kind: "system" },
      origin: "system",
      deliver: "now",
      reply_to: null,
      refs: [],
      body,
      sig: null,
    };
    // What the seat asked to be told wakes it, by whatever it set for notices (4.14 `notify`).
    // So does being let in, which its user clicked for (5.11).
    const top =
      n.kind === "finish" || n.kind === "admitted"
        ? "turn"
        : ceiling(
            rules,
            to,
            subject,
            {
              deliver: "now",
              origin: "system",
              capSet: this.o.store.messaging.caps(line, to),
            },
            this.partiesOf(line),
          );
    return {
      message,
      delivery: { seat: to, sender: this.causeOf(line, n, to), bytes: bytes(body), ceiling: top },
    };
  }

  /**
   * The sender a notice is kept with: `system`; where it tells that the state of another user's seat
   * changed, with that seat's name, and then it waits as their messages do in the hours without work
   * (4.6 item 6), for they can change it as often as they like. What became of a message the seat sent
   * itself never waits: it would wait all night to hear that it did not get there.
   */
  private causeOf(line: string, n: Notice, to: string): Sender {
    if (n.kind !== "seat_state") return "system";
    const parties = this.partiesOf(line);
    return partyOf(n.seat, parties) === partyOf(to, parties) ? "system" : `system:${n.seat}`;
  }

  /** Throws not_registered for a seat here whose name is not on the cloud yet (5.0). */
  private registered(line: string, seat: string): void {
    const state = this.o.notRegistered?.(line, seat) ?? null;
    if (state === null) return;
    const up = this.o.upstream?.(line) ?? "the cloud";
    if (state === "pending") {
      throw new ProtocolError(
        "not_registered",
        `seat ${seat} is being registered on line ${line}, which is on ${up} now: try again in a moment`,
        { pending: true },
      );
    }
    throw new ProtocolError(
      "not_registered",
      `seat ${seat} is declared on line ${line}, which is on ${up}, and not registered there yet`,
    );
  }

  /** Throws not_registered for a source whose name is not on the hub yet (5.0). */
  private sourceRegistered(line: string, source: string): void {
    const state = this.o.sourceState?.(line, source) ?? null;
    if (state === null) return;
    const up = this.o.upstream?.(line) ?? "the cloud";
    if (state === "refused") {
      throw new ProtocolError(
        "not_registered",
        `${up} refused source ${source} on line ${line}: its rules must bind it to this device in devices`,
      );
    }
    throw new ProtocolError(
      "not_registered",
      `source ${source} is being registered on line ${line}, which is on ${up} now: try again in a moment`,
      { pending: true },
    );
  }

  /** A seat's name could not be registered yet, and is retried (5.0): its session told, once. */
  registrationRetrying(line: string, seat: string, code: string): void {
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    const known = /^[a-z][a-z_]*$/.test(code) ? code : "unknown";
    this.sendNotice(line, rules, { kind: "registration_retrying", seat, line, code: known });
  }

  /** The hub refused a seat's name as its line was joined (5.0): its session told; the id. */
  registrationRefused(line: string, seat: string, code: string, device: string | null): string {
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    return this.sendNotice(line, rules, {
      kind: "registration_refused",
      seat,
      line,
      code,
      device,
    });
  }

  /**
   * `rows` go with their seat `gone`, unregistered or let go (4.14, 5.0): their senders here are told, in
   * the caller's transaction; those told are returned, for wake() after the commit. One never
   * handed over is refused, unless its sender knows already that it will not be delivered. One that
   * may be in the session is not told of, except to a sender that was told to wait for it.
   */
  goneWithSeat(line: string, gone: string, rows: readonly Delivery[]): string[] {
    const isNever = (d: Delivery) => d.stage === "queued" || d.stage === "failed";
    const waited = this.finish?.seatGone(
      line,
      gone,
      rows.map((d) => ({ messageId: d.messageId, never: isNever(d) })),
    );
    const told: string[] = [...(waited?.told ?? [])];
    for (const d of rows) {
      const { messageId: id, seat: recipient } = d;
      if (waited?.ids.has(id) === true) continue;
      const seat = this.senderHere(line, id, recipient);
      if (seat === null) continue;
      const never = isNever(d);
      if (never ? knownUndelivered(d) : !owesOutcome(d)) continue;
      const arrived = d.stage === "handed" && !d.awaitsAck && d.turnSeen;
      this.noticeInTransaction(
        line,
        never
          ? { kind: "message_rejected", seat, id, reason: "unregistered", recipient }
          : arrived
            ? { kind: "delivered_late", seat, id, recipient }
            : { kind: "outcome", seat, id, recipient, how: "unknown" },
      );
      told.push(seat);
    }
    return told;
  }

  /**
   * A person took `rows` out of the queue of `seat` (queue.drop, 4.14), in the caller's transaction:
   * their senders here are told, unless they know already that it is not delivered; those to wake
   * after the commit. One on another computer cannot be: the hub has forgotten the message by then.
   */
  takenOut(
    line: string,
    seat: string,
    rows: readonly Delivery[],
  ): { dropped: Dropped[]; told: string[] } {
    const waited = this.finish?.ended(
      line,
      rows.map((d) => ({ id: d.messageId, how: "dropped" as const })),
    );
    const told = [...(waited?.told ?? [])];
    const dropped = rows.map((d): Dropped => {
      const id = d.messageId;
      const from = this.o.store.getMessage(id)?.from;
      const here = from?.kind === "seat" && this.seatExists(line, from.name);
      const names = this.o.store.cloudLines.get(line)?.names ?? [];
      const there = (name: string) => names.some((n) => n.kind === "seat" && n.name === name);
      // Its own, or of a seat that is no more: nobody is left to be told.
      if (from?.kind !== "seat" || from.name === seat || !(here || there(from.name)))
        return { id, sender: null, told: false };
      const to = waited?.ids.has(id) === true ? null : this.senderHere(line, id, seat);
      if (to !== null && !knownUndelivered(d)) {
        const its = { kind: "message_rejected", id, reason: "dropped", recipient: seat } as const;
        this.noticeInTransaction(line, { ...its, seat: to });
        told.push(to);
      }
      return { id, sender: from.name, told: here };
    });
    return { dropped, told };
  }

  /**
   * A subscription change queued while offline was refused by the control plane (5.10 step
   * 4, as of !223, !225): a `subscription` run log entry, and a notice to the seat.
   */
  subscriptionRefused(line: string, change: SubChange, code: string): void {
    // Only a code of fixed syntax goes in (4.6); anything else is unknown (4.14).
    const reason = /^[a-z][a-z_]*$/.test(code) ? code : "unknown";
    this.record({
      ts: new Date(this.now()).toISOString(),
      type: "subscription",
      line,
      seat: change.seat,
      subject: change.subject,
      action: change.action,
      reason,
    });
    const rules = this.o.rules.rules(line).rules ?? DEFAULT_RULES;
    this.sendNotice(line, rules, {
      kind: "subscription_rejected",
      seat: change.seat,
      pattern: change.subject,
      action: change.action,
      code: reason,
    });
  }

  /** Tells onSubscriptionsChanged; what it throws is not the caller's. */
  subscriptionsChanged(line: string): void {
    try {
      this.onSubscriptionsChanged(line);
    } catch {
      // A listener's failure changes nothing here.
    }
  }

  /**
   * A message the relay delivers to seats of this device (5.10 msg.deliver, 5.3): each seat
   * judged again here. A seat it was already delivered to (by (id, seat), however that was,
   * within the longer of the dedup window and the line's retention) is skipped, or, refused
   * before, refused again. Otherwise refused (5.3 as of !242) when this device does not hold the
   * seat or has no such seat, or the rules here do not let it receive the subject or the sender
   * send it (not_allowed); when the seat is on its way out, no longer declared (unregistered, 4.8);
   * when the relay accepted it longer ago than that window (expired); or
   * when its queue is full (queue_full, 4.10). The others are delivered, with their records, in one
   * transaction with `also` (the queue cursor, when nothing is refused). Returns the refused,
   * for msg.reject; the caller records them (markRefused) once the relay has them.
   */
  receiveRelayed(
    message: StoredMessage,
    to: readonly string[],
    acceptedAt: number,
    holds: (seat: string) => boolean,
    /** In the transaction of what is delivered, with the seats refused (none: all done). */
    also?: (refused: readonly { seat: string; reason: string }[]) => void,
  ): { seat: string; reason: string }[] {
    const store = this.o.store;
    const line = message.line;
    const { from } = message;
    if (message.subject.startsWith("person.")) {
      this.receiveAnswer(message, acceptedAt, () => also?.([]));
      return [];
    }
    const refused: { seat: string; reason: string }[] = [];
    const { rules, parties = NO_PARTIES } = this.o.rules.rules(line);
    const window = store.cloudLines.deliveredWindow(line, store.retention().dedupMs);
    const sender: Sender =
      from.kind === "system"
        ? "system"
        : `${from.kind}:${from.kind === "person" ? from.user : from.name}`;
    const deliveries: NewDelivery[] = [];
    const records: string[] = [];
    if (rules !== null) this.sync(line);
    for (const seat of new Set(to)) {
      const before = store.cloudLines.delivered(message.id, seat);
      if (before !== null) {
        // Seen again: kept as long as the relay may still send it again (from this send).
        store.cloudLines.touchDelivered(message.id, seat, Math.max(acceptedAt, this.now()));
        if (before.rejected !== null) refused.push({ seat, reason: before.rejected });
        continue;
      }
      // Delivered here before the records were kept (from a version without them).
      if (store.messaging.delivery(message.id, seat) !== null) continue;
      const reason = this.refusal(message, seat, acceptedAt, window, holds, rules, sender, parties);
      if (reason !== null) {
        refused.push({ seat, reason });
        continue;
      }
      const top = acrossUsers(
        ceiling(
          rules as Rules,
          seat,
          message.subject,
          {
            deliver: message.deliver as DeliveryMode,
            origin: message.origin as MessageOrigin,
            capSet: store.messaging.caps(line, seat),
          },
          parties,
        ),
        rules as Rules,
        parties,
        // A notice of the system's is no user's to cap across (refused above if not here); a
        // person's are to their own seats.
        "name" in from ? from.name : seat,
        seat,
      );
      const urgent = urgentHere(message, seat, parties);
      deliveries.push({ seat, sender, bytes: messageBytes(message), ceiling: top, urgent });
      records.push(seat);
    }
    const provenance = relayedProvenance(store, line, message);
    store.transaction(() => {
      if (deliveries.length > 0) {
        if (store.getMessage(message.id) === null) {
          store.acceptInTransaction(message, deliveries, [], provenance);
        } else {
          store.messaging.insertDeliveries(message.id, line, deliveries);
        }
        for (const seat of records)
          store.cloudLines.markDelivered(message.id, seat, line, acceptedAt);
      }
      also?.(refused);
    });
    if (deliveries.length > 0) this.onQueued(line, records);
    return refused;
  }

  /**
   * A seat's answer to a person, from the relay (0042): kept, for its person to read here, and
   * nobody woken. For this device's user only (a guardrail: the relay holds to it), once, and not
   * past the retention.
   */
  private receiveAnswer(message: StoredMessage, acceptedAt: number, also: () => void): void {
    const store = this.o.store;
    const { line } = message;
    const window = store.cloudLines.deliveredWindow(line, store.retention().dedupMs);
    const user = this.o.relay?.user(line) ?? null;
    const theirs =
      message.from.kind === "seat" && user !== null && message.subject === personSubject(user);
    const provenance = relayedProvenance(store, line, message);
    store.transaction(() => {
      if (theirs && this.now() - acceptedAt <= window) {
        // Seen before, it is not kept twice (its id).
        store.acceptInTransaction(message, [], [], provenance);
      }
      also();
    });
  }

  /** Refused deliveries the relay has been told of (msg.reject answered): recorded. */
  markRefused(
    message: { id: string; line: string },
    refused: readonly { seat: string; reason: string }[],
    acceptedAt: number,
    also?: () => void,
  ): void {
    const store = this.o.store;
    store.transaction(() => {
      for (const r of refused) {
        store.cloudLines.markDelivered(message.id, r.seat, message.line, acceptedAt, r.reason);
      }
      also?.();
    });
  }

  /** Why `seat` here may not have `message` from the relay (5.3, 4.6, 4.10), or null. */
  private refusal(
    message: StoredMessage,
    seat: string,
    acceptedAt: number,
    window: number,
    holds: (seat: string) => boolean,
    rules: Rules | null,
    sender: Sender,
    parties: Parties,
  ): string | null {
    if (!holds(seat)) return "not_allowed";
    // No rule forbids it: its declaration is gone, its name on the hub only until it has stopped.
    if (this.o.withdrawn?.(message.line, seat) === true) return "unregistered";
    if (!this.seatExists(message.line, seat)) return "not_allowed";
    // The rules here, as the device's own check (5.3): no rules (invalid, not pulled) refuse.
    if (rules === null || !mayReceive(rules, seat, message.subject, parties)) return "not_allowed";
    // Across users only where an open entry lets this sender reach this seat (6.2): a name not
    // known is nobody's known, so it reaches no one of another user.
    const by = "name" in message.from ? message.from.name : null;
    if (by !== null && !reachable(rules, parties, by, seat)) {
      return "not_allowed";
    }
    // The sender's own rules, except across users on a collaborator's device: its view has no
    // rules of another user's names (they allow nothing there), and what lets them in is `open`
    // alone, checked below (6.2).
    const across = by !== null && partyOf(by, parties) !== partyOf(seat, parties);
    if (message.from.kind === "person") {
      // Their own seats only, and every seat here is this device's user's (6.2).
      if (message.from.user !== (this.o.relay?.user(message.line) ?? null)) return "not_allowed";
    } else if (!(across && rules.view === "collaborator") && !senderMay(rules, message, parties)) {
      return "not_allowed";
    }
    if (this.now() - acceptedAt > window) return "expired";
    if (this.queueFull(message.line, seat, sender, rules, parties) !== null) return "queue_full";
    return null;
  }

  /**
   * The relay says what became of a message this device sent (5.10 msg.expired, msg.rejected):
   * a run log entry, and a notice to the sending seat (4.6 as of !233). `seats` are those not
   * told before (the caller deduplicates by kind, id and seat). Written inside the caller's
   * transaction (with what it notes as told and its cursor, so none is lost); the seats to
   * wake are returned, for wake() after the commit.
   */
  relayReport(
    kind: "expired" | "rejected",
    messageId: string,
    seats: readonly string[],
    reason: string | null,
  ): { line: string; seats: string[] } | null {
    const m = this.o.store.getMessage(messageId);
    const ts = new Date(this.now()).toISOString();
    const named = seats.filter((s) => isName(s));
    const code = reason !== null && /^[a-z][a-z_]*$/.test(reason) ? reason : "unknown";
    // An expiry naming no seats: one entry, and a notice without them.
    const entries = kind === "expired" && named.length === 0 ? [null] : named;
    for (const seat of entries) {
      this.o.store.appendEvent({
        ts,
        type: kind === "expired" ? "expired" : "rejected",
        ...(m === null ? {} : { line: m.line, subject: m.subject, from: m.from }),
        ...(seat === null ? {} : { seat }),
        message_id: messageId,
        reason:
          kind === "expired"
            ? "the relay's retention passed before it was delivered"
            : `the receiving device refused it: ${code}`,
      });
    }
    if (m === null || m.from.kind !== "seat") return null;
    const sender = m.from.name;
    if (kind === "expired") {
      this.noticeInTransaction(m.line, {
        kind: "expired",
        seat: sender,
        id: m.id,
        ...(named.length === 0 ? {} : { seats: named }),
      });
    } else {
      for (const recipient of named) {
        this.refusedInTransaction(m.line, {
          kind: "message_rejected",
          seat: sender,
          id: m.id,
          reason: code,
          recipient,
        });
      }
      if (named.length === 0) return null;
    }
    return { line: m.line, seats: [sender] };
  }

  /** Seats given notices inside a transaction, once it is committed (relayReport). */
  wake(line: string, seats: readonly string[]): void {
    if (seats.length > 0) this.onQueued(line, seats);
  }

  /**
   * Whether the owner's seat `from` wrote to a seat of a collaborator's that the rules here open to
   * it by nothing: then that is why, and it is said. Null for any other: on a collaborator's
   * computer above all, which has not the owner's rules, and is answered as if the seat were not
   * there (6.2).
   */
  private notOpened(line: string, from: string, subject: string): Unopened | null {
    const parsed = parseSubject(subject);
    const { rules } = this.o.rules.rules(line);
    if (!parsed.ok || parsed.value.kind !== "seat" || rules === null) return null;
    if (rules.view === "collaborator") return null;
    const parties = this.partiesOf(line);
    const { seat } = parsed.value;
    const user = partyOf(seat, parties);
    if (user === null || isUnknownUser(user) || partyOf(from, parties) !== null) return null;
    if (openedFor(rules, { user: null, name: from }, { user, name: seat }) !== null) return null;
    return { line, seat, user, waits: this.o.relay?.opensWaiting?.(line, user) === true };
  }

  /**
   * What became of a message the relay was to deliver (5.10 msg.send's answer, or its line's
   * retention past before it was sent): a run log entry, and a notice to the sender when it is
   * a seat (4.6 as of !233).
   */
  relayOutcome(o: OutboxOutcome): void {
    const m = o.message;
    const ts = new Date(this.now()).toISOString();
    const word = (code: string) => (/^[a-z][a-z_]*$/.test(code) ? code : "unknown");
    const seat = m.from.kind === "seat" ? m.from.name : null;
    const rules = this.o.rules.rules(m.line).rules ?? DEFAULT_RULES;
    // Delivered to the subscribers here already (a Thread while offline): only beyond is lost.
    const here = this.o.store.messaging.deliveriesOf(m.id).length > 0;
    if (o.kind === "rejected") {
      const reason = word(o.reason);
      this.record({
        ts,
        type: "rejected",
        line: m.line,
        subject: m.subject,
        message_id: m.id,
        from: m.from,
        reason: `the relay refused it: ${reason}`,
      });
      if (m.from.kind === "person") this.noteOfPerson(m.id, reason);
      if (seat !== null) {
        const unopened = reason === "not_allowed" ? this.notOpened(m.line, seat, m.subject) : null;
        this.o.store.transaction(() =>
          this.refusedInTransaction(m.line, {
            ...{ kind: "message_rejected", seat, id: m.id, reason },
            ...(here ? { here } : {}),
            ...(unopened === null ? {} : { unopened }),
          }),
        );
        this.onQueued(m.line, [seat]);
      }
      return;
    }
    if (o.kind === "left") {
      // Not sent: the relay never saw it (4.14, 4.15 as of !247).
      this.record({
        ts,
        type: "not_sent",
        line: m.line,
        subject: m.subject,
        message_id: m.id,
        from: m.from,
        // Which way it was left: the cloud (its cache forgotten), or its line (0035).
        reason: o.why ?? "left_cloud",
      });
      if (m.from.kind === "person") {
        this.noteOfPerson(m.id, o.why === "hub_unsupported" ? o.why : "not_sent");
      }
      if (seat !== null) {
        this.sendNotice(m.line, rules, {
          kind: "not_sent",
          seat,
          id: m.id,
          local: here,
          ...(o.why === "left_line" ? { line: m.line } : {}),
        });
      }
      return;
    }
    if (o.kind === "expired") {
      this.record({
        ts,
        type: "expired",
        line: m.line,
        subject: m.subject,
        message_id: m.id,
        from: m.from,
        reason: "not sent to the relay within the line's retention",
      });
      if (m.from.kind === "person") this.noteOfPerson(m.id, "expired");
      if (seat !== null) {
        this.sendNotice(m.line, rules, {
          kind: "expired",
          seat,
          id: m.id,
          ...(here ? { here } : {}),
        });
      }
      return;
    }
    // To a person (0042): the device of theirs skipped, so that an answer missing there is seen.
    for (const d of o.devices ?? []) {
      this.record({
        ts,
        type: "limited",
        line: m.line,
        ...(seat === null ? {} : { seat }),
        subject: m.subject,
        message_id: m.id,
        from: m.from,
        device: d.device,
        limited_by: d.limited_by,
        reason: "the queue of that device in the relay is full",
      });
    }
    const seats = o.seats.filter((s) => isName(s));
    for (const s of seats) {
      this.record({
        ts,
        type: "limited",
        line: m.line,
        seat: s,
        subject: m.subject,
        message_id: m.id,
        from: m.from,
        // The relay does not say which of the limits of 4.10 it was.
        limited_by: "relay_queue",
        reason: "its queue in the relay is full",
      });
    }
    if (seat !== null && seats.length > 0) {
      this.sendNotice(m.line, rules, { kind: "limited", seat, id: m.id, seats });
    }
  }

  // ---- helpers ----

  /** The control plane's subscriptions when `line` is on the cloud, else null. */
  private cloudOf(line: string): Pick<CloudSubs, "table" | "change"> | null {
    const cloud = this.o.cloudSubs;
    return cloud?.isJoined(line) ? cloud : null;
  }

  /** The subscriptions `line` works by: the control plane's on a line on the cloud (5.0). */
  private subscriptionsOf(line: string): StoredSubscription[] {
    const cloud = this.cloudOf(line);
    return cloud === null ? this.o.store.messaging.subscriptions(line) : cloud.table(line);
  }

  private subscriptionOf(line: string, seat: string, pattern: string): StoredSubscription | null {
    const cloud = this.cloudOf(line);
    if (cloud === null) return this.o.store.messaging.subscription(line, seat, pattern);
    return cloud.table(line).find((s) => s.seat === seat && s.subject === pattern) ?? null;
  }

  /**
   * A Thread's recipients by the subscriptions (4.4, 4.15): on a shared line, across users only
   * where `open` lets `from` reach the seat, and fallbacks judged per user (6.2,
   * routeAcrossUsers); elsewhere as before.
   */
  private route(
    rules: Rules,
    subject: string,
    subscriptions: readonly Subscription[],
    from: string,
    publisher: string | null,
    parties: Parties,
  ): string[] {
    return parties === NO_PARTIES
      ? route(rules, subject, subscriptions, publisher, parties)
      : routeAcrossUsers(rules, subject, subscriptions, from, publisher, parties);
  }

  /**
   * Whether `name` on `line` is not seen by this device (6.2): on a line on the cloud shared with
   * collaborators, a name neither in the cache, nor held, nor declared here. Such a name answers
   * as not there.
   */
  private unseen(line: string, name: string): boolean {
    const cloud = this.o.relay?.isJoined(line) === true ? this.o.relay : null;
    return (
      cloud?.shared?.(line) === true &&
      !cloud.named(line, name) &&
      !this.o.policy.isDeclared(line, name)
    );
  }

  /** Whose the names on `line` are (6.2): none but on a line on the cloud with collaborators. */
  private partiesOf(line: string): Parties {
    return this.o.rules.rules(line).parties ?? NO_PARTIES;
  }

  private rulesOf(line: string): Rules {
    const view = this.o.rules.rules(line);
    if (view.rules === null) throw new ProtocolError("not_allowed", view.refusal);
    return view.rules;
  }

  private seatCaller(caller: Caller): { line: string; name: string } {
    if (caller.kind !== "seat") {
      throw new ProtocolError(
        "not_allowed",
        `only seats can use this request, not a ${caller.kind}`,
      );
    }
    return { line: caller.line, name: caller.name };
  }

  private record(event: RunEvent): void {
    this.o.store.appendEvent(event);
  }
}

/**
 * The mode a delivery has now (4.6 item 4; item 5 comes with the usage limits): the
 * most intrusive mode the seat's current capabilities can do that is not more intrusive than
 * the ceiling, or `hold` if none. Without capabilities (no instance yet) it is the ceiling.
 */
export function currentMode(caps: Capabilities | undefined, top: DeliveryMode): DeliveryMode {
  if (caps === undefined) return top;
  const can = new Set<DeliveryMode>([...caps.push, ...caps.take]);
  return MODES.slice(MODES.indexOf(top)).find((m) => can.has(m)) ?? "hold";
}

/**
 * currentMode for a session that is idle, or not running (4.6 item 4): one that may wake it, where
 * `turn` cannot be handed over, goes as `now`. Idle, a new turn begins either way. Should one have
 * begun by itself in that moment, it goes in between two steps of that: known, a guardrail.
 * Not before its first turn (`begun`, Begun.has): what is pushed to a session just opened may
 * be taken by the host and never get into it (#1154). It then goes in with that turn.
 */
export function idleMode(
  caps: Capabilities | undefined,
  top: DeliveryMode,
  begun: boolean,
): DeliveryMode {
  const mode = currentMode(caps, top);
  const now = begun && top === "turn" && !wakes(mode) && caps?.push.includes("now") === true;
  return now ? "now" : mode;
}

/**
 * The mode a queued message is waiting for: `turn` for one that goes once the session is idle,
 * though in a turn it could not (idleMode).
 */
export function waitingMode(
  caps: Capabilities | undefined,
  top: DeliveryMode,
  begun: boolean,
): DeliveryMode {
  return idleMode(caps, top, begun) === "now" && top === "turn" ? "turn" : currentMode(caps, top);
}

/**
 * What a queued message for a session that has not begun a turn waits for (4.14 `waits_for`; #1154):
 * `opening`, that a push goes at all; `first_words`, its first turn, where only that takes it and it
 * would else wake the session. Null: for neither. `opening`: Begun.opening.
 */
export function waitsFor(
  caps: Capabilities | undefined,
  top: DeliveryMode,
  begun: boolean,
  opening: number,
): WaitsFor | null {
  if (begun) return null;
  if (wakes(waitingMode(caps, top, false))) return opening > 0 ? "opening" : null;
  return wakes(waitingMode(caps, top, true)) ? "first_words" : null;
}

/**
 * Whether `seat` may still receive a message on `subject` (4.4: queued messages the rules no
 * longer allow are dropped): its subscribe lists still allow the subject and do not deny it.
 * Its own inbox and notices always pass.
 */
/** Whether the rules here let the sender publish the message's subject (5.3 as of !242). */
/**
 * A ceiling across users (6.2): the less intrusive of `mode` and what `open` allows from `from`
 * to `to`; unchanged for the same user's (openedCap null then). Whether it may reach at all is
 * reachable's.
 */
function acrossUsers(
  mode: DeliveryMode,
  rules: Rules,
  parties: Parties,
  from: string,
  to: string,
): DeliveryMode {
  const cap = openedCap(rules, parties, from, to);
  if (cap === null) return mode;
  return MODES.indexOf(cap) > MODES.indexOf(mode) ? cap : mode;
}

/**
 * Whether `name` is outside the names a collaborator may see (6.2): on its device, neither in its
 * own prefix nor matched by the other side of an `open` entry it is a side of. The owner sees
 * every name; a line not shared is the old path. The control plane judges the same (#95).
 */
function outOfView(rules: Rules, parties: Parties, name: string): boolean {
  if (rules.view !== "collaborator" || parties === NO_PARTIES) return false;
  // A collaborator's device is given its own entry only (5.10 sync.pull).
  const own = parties.collaborators[0];
  if (own === undefined) return true;
  if (name.startsWith(own.prefix)) return false;
  return !rules.open.some(
    (o) =>
      (o.from.user === own.user && nameMatches(o.to.match, name)) ||
      (o.to.user === own.user && nameMatches(o.from.match, name)),
  );
}

/**
 * Whether a queued delivery's sender may still reach its seat (6.2): the same user's, or an
 * `open` entry still lets it (a removed one drops what it let in, 4.4). The system's always.
 */
function stillReaches(
  rules: Rules,
  parties: Parties,
  d: { sender: Sender; seat: string },
): boolean {
  // A person writes to their own seats only (6.2).
  if (isSystem(d.sender) || d.sender.startsWith("person:")) return true;
  const name = d.sender.slice(d.sender.indexOf(":") + 1);
  return reachable(rules, parties, name, d.seat);
}

function senderMay(rules: Rules, message: StoredMessage, parties: Parties): boolean {
  const f = message.from;
  if (f.kind === "system" || f.kind === "person") return false;
  return mayPublishByRules(rules, { kind: f.kind, name: f.name }, message.subject, parties).ok;
}

function mayReceive(rules: Rules, seat: string, subject: string, parties: Parties): boolean {
  // A seat's own inbox and notices pass both checks (4.3: they bypass the lists).
  return (
    deliverable(rules, seat, subject, parties) &&
    maySubscribeByRules(rules, seat, subject, parties).ok
  );
}

/** `origin` as the kind of sender gives it (4.14). */
const ORIGIN: Record<StoredMessage["from"]["kind"], MessageOrigin> = {
  ...{ seat: "session", source: "external", person: "person", system: "system" },
};

function fromOf(caller: {
  kind: "seat" | "source";
  name: string;
  instance?: string;
}): StoredMessage["from"] {
  return caller.kind === "seat"
    ? { kind: "seat", name: caller.name, instance: caller.instance ?? "" }
    : { kind: "source", name: caller.name };
}

/** The subject an answer to a message goes to (4.6): its sender's; null for one that takes none. */
export function answerTo(from: StoredMessage["from"]): string | null {
  if (from.kind === "seat") return `seat.${from.name}`;
  return from.kind === "person" ? personSubject(from.user) : null;
}

/** The subject a person is written to on (4.3): null, the person of a line only here. */
export function personSubject(user: string | null): string {
  return user === null ? LOCAL_PERSON : `person.${encodeSegment(user)}`;
}

function bad(message: string): ProtocolError {
  return new ProtocolError("bad_request", message);
}

/**
 * Whether `seat` here takes the message as urgent (4.6): marked so, and from a seat of the same
 * user, or the person themselves (0042). Whether a person's session is interrupted at once is not another user's to say (6.2).
 */
function urgentHere(message: StoredMessage, seat: string, parties: Parties): boolean {
  const { from } = message;
  if (message.urgent !== true) return false;
  // A person writes to their own seats only (6.2).
  if (from.kind === "person") return true;
  if (from.kind !== "seat") return false;
  return partyOf(from.name, parties) === partyOf(seat, parties);
}

/**
 * Classifies a relayed message's sender provenance at ingress while `cloudLines` matches the
 * message's exact `line_version` (8.2). Fails closed (`relayed_other`) whenever ownership or
 * sender identity cannot be proven against the synced cloud cache.
 */
function relayedProvenance(store: Store, line: string, message: StoredMessage): MessageProvenance {
  const { from } = message;
  if (from.kind === "source" || from.kind === "system") return "relayed_other";
  const selfUser = store.cloudLines.selfUserOn(line);
  if (from.kind === "person") {
    return selfUser !== null && from.user === selfUser ? "relayed_own" : "relayed_other";
  }
  const cached = store.cloudLines.get(line);
  if (cached === null || cached.owner === null || selfUser === null) return "relayed_other";
  const listed = cached.names.find((n) => n.kind === "seat" && n.name === from.name);
  if (listed === undefined) return "relayed_other";
  if (listed.user !== undefined) {
    return listed.user === selfUser ? "relayed_own" : "relayed_other";
  }
  return cached.view === "owner" && cached.collaborators.length === 0
    ? "relayed_own"
    : "relayed_other";
}
