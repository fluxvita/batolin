// `log.stats` (4.12, 4.14; #897): how many messages went between seats and how long they took, from
// the run log of this computer. Nothing is kept for it. What a message waited for is told by the
// states its seat went through meanwhile, so that a wait on purpose (for a turn to end, 4.6) does
// not pass for slowness. Never the text of a message.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { type Parties, partyOf } from "@fluxvita/batolin-protocol/rules.ts";
import { operatorOnly } from "./cloud-proposals.ts";
import type { RequestContext } from "./connections.ts";
import type { Store, StoredMessage } from "./store/store.ts";

/** Of fewer than this many, the slowest tenth is no figure worth giving. */
export const FEW = 10;
/** The most pairs named; the rest are counted. */
export const PAIRS_MAX = 5;
/** A turn seen to begin so shortly before the hand-over is the one that this began. */
const ITS_OWN_TURN_MS = 1_000;

/** Of how many, in how long half of them went, and nine in ten (null for too few), in ms. */
export interface Times {
  n: number;
  half: number | null;
  most: number | null;
}

/** Why a message waited, when it was for neither. */
export const OTHERWISE = ["not_open", "failed", "limited"] as const;
export type Otherwise = (typeof OTHERWISE)[number];

export interface SeatStats {
  seat: string;
  received: number;
  sent: number;
  /** Handed over to a seat that was idle all the while: batolin's own speed. */
  free: Times;
  /** Kept for a turn to end (4.6). */
  turn: Times;
  /** Waited for something else, by what. */
  otherwise: Record<Otherwise, number>;
  /** Not timed: urgent; not delivered by themselves (passive, hold); not to be told any more. */
  urgent: number;
  along: number;
  unclear: number;
  /** From the hand-over to the seat's first answer: the work, not the delivery. */
  answered: Times;
}

/** Who wrote, or to whom: a seat, or what `kind` says. */
export interface Party {
  kind: "seat" | "others" | "person" | "source" | "subject";
  name: string | null;
}

export interface Stats {
  line: string;
  from: string;
  to: string;
  /** How long a message for an idle seat is kept on purpose, for more to go along (4.6), in ms. */
  gather_ms: number;
  seats: SeatStats[];
  pairs: { from: Party; to: Party; n: number }[];
  /** Messages of the pairs not named. */
  pairs_more: number;
  /** `dropped`: a person took it out of the queue; not one of `expired`. */
  not_delivered: Record<"rejected" | "expired" | "dropped" | "not_sent" | "failed", number>;
}

export interface StatsOptions {
  store: Store;
  parties: (line: string) => Parties;
  /**
   * Which of them this computer's person is (cloud/parties.ts partyOfUser): null the line's owner;
   * undefined when that is not known.
   */
  self: (line: string) => string | null | undefined;
  /** The seats on this computer (Status.seatNames). */
  seatNames: (line: string) => string[];
  gatherMs: number;
  now?: () => number;
}

/** What a seat was seen to be, from `at` on. `none`: no session of it that takes anything. */
interface Seen {
  at: number;
  state: "idle" | "turn" | "none";
  /** The state as it was told: working and running are both in a turn. */
  as?: string;
}

export function timesOf(all: readonly number[]): Times {
  const ms = [...all].sort((a, b) => a - b);
  const at = (part: number) => ms[Math.ceil(part * ms.length) - 1] ?? null;
  return { n: ms.length, half: at(0.5), most: ms.length < FEW ? null : at(0.9) };
}

/**
 * What a message waited for between `queued` and `handed`, by what its seat was seen to be. Null
 * when that is not known: nothing is kept from before it.
 */
export function waitedFor(
  seen: readonly Seen[],
  queued: number,
  handed: number,
): "free" | "turn" | "not_open" | null {
  // The last seen by when it was queued: looked for by halves, as there may be many.
  let [low, high] = [0, seen.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((seen[mid] as Seen).at <= queued) low = mid + 1;
    else high = mid;
  }
  const first = seen[low - 1]?.state ?? null;
  if (first === null) return null;
  if (first === "none") return "not_open";
  let before = seen[low - 1] as Seen;
  let turn = first === "turn";
  for (let i = low; i < seen.length; i++) {
    const s = seen[i] as Seen;
    if (s.at > handed) break;
    // The same once more: another session, or batolin started again, and told it anew.
    if (s.state === "none" || (s.state === before.state && s.as === before.as)) return "not_open";
    if (s.state === "turn" && handed - s.at >= ITS_OWN_TURN_MS) turn = true;
    before = s;
  }
  return turn ? "turn" : "free";
}

const STATES: Readonly<Record<string, Seen["state"]>> = {
  idle: "idle",
  ...{ working: "turn", blocked: "turn", running: "turn" },
};

export async function statsOf(o: StatsOptions, line: string, from: number): Promise<Stats> {
  const { store } = o;
  const to = (o.now ?? Date.now)();
  const since = new Date(from).toISOString();
  const log = await store.statsLog(line, since);
  const here = new Set(o.seatNames(line));
  const parties = o.parties(line);
  // By who this computer's person is, never by a seat: there may be none here, or one not known yet
  // whose it is. A name that nobody is known to have is another's.
  const self = o.self(line);
  const isOthers = (name: string) =>
    !here.has(name) && (self === undefined || partyOf(name, parties) !== self);

  const seen = new Map<string, Seen[]>();
  const limited = new Set<string>();
  const failed = new Set<string>();
  const of = (seat: string | null, id: string | null) => `${seat}\u0000${id}`;
  for (const e of log.states) {
    const state = e.type === "state" ? (STATES[e.reason ?? ""] ?? "none") : "none";
    const list = seen.get(e.seat) ?? [];
    list.push({ at: Date.parse(e.ts), state, as: e.reason ?? "" });
    seen.set(e.seat, list);
  }
  // In the order of their times, which a clock set back may have mixed.
  for (const list of seen.values()) list.sort((a, b) => a.at - b.at);
  for (const e of log.held) (e.type === "limited" ? limited : failed).add(of(e.seat, e.messageId));

  const seats = new Map<
    string,
    SeatStats & { ms: Record<"free" | "turn" | "answered", number[]> }
  >();
  const seatOf = (seat: string) => {
    let s = seats.get(seat);
    if (s === undefined) {
      const none: Times = { n: 0, half: null, most: null };
      s = {
        ...{ seat, received: 0, sent: 0, free: none, turn: none, answered: none },
        otherwise: { not_open: 0, failed: 0, limited: 0 },
        ...{ urgent: 0, along: 0, unclear: 0, ms: { free: [], turn: [], answered: [] } },
      };
      seats.set(seat, s);
    }
    return s;
  };
  for (const seat of here) seatOf(seat);

  // Handed over more than once (it failed, and went again): from the first.
  const counted = new Set<string>();
  for (const h of log.handed) {
    const k = of(h.seat, h.messageId);
    if (counted.has(k)) continue;
    counted.add(k);
    const s = seatOf(h.seat);
    s.received++;
    const handed = Date.parse(h.ts);
    if (h.answered !== null) s.ms.answered.push(Math.max(0, Date.parse(h.answered) - handed));
    if (h.urgent) s.urgent++;
    else if (h.mode === "passive" || h.mode === "hold") s.along++;
    else if (failed.has(k)) s.otherwise.failed++;
    else if (limited.has(k)) s.otherwise.limited++;
    else {
      // Queued here, by this computer's clock. That goes with an old message, sooner than the log:
      // then when it was written, where that was here too.
      const at = h.queued ?? (h.from?.kind === "seat" && here.has(h.from.name) ? h.accepted : null);
      const queued = at === null ? null : Date.parse(at);
      const why = queued === null ? null : waitedFor(seen.get(h.seat) ?? [], queued, handed);
      if (why === null || queued === null) s.unclear++;
      else if (why === "not_open") s.otherwise.not_open++;
      else s.ms[why].push(Math.max(0, handed - queued));
    }
  }

  const pairs = new Map<string, { from: Party; to: Party; n: number }>();
  const nameOf = (name: string): Party =>
    isOthers(name) ? { kind: "others", name: null } : { kind: "seat", name };
  for (const a of log.accepted) {
    if (a.from.kind === "system") continue;
    if (a.from.kind === "seat" && here.has(a.from.name)) seatOf(a.from.name).sent += a.n;
    const by: Party =
      a.from.kind === "seat"
        ? nameOf(a.from.name)
        : { kind: a.from.kind, name: a.from.kind === "source" ? a.from.name : null };
    const seat = /^seat\.([^.]+)$/.exec(a.subject)?.[1];
    const whom: Party =
      seat !== undefined
        ? nameOf(seat)
        : a.subject.startsWith("person.")
          ? { kind: "person", name: null }
          : { kind: "subject", name: a.subject };
    const k = JSON.stringify([by, whom]);
    const pair = pairs.get(k) ?? { from: by, to: whom, n: 0 };
    pair.n += a.n;
    pairs.set(k, pair);
  }
  const most = [...pairs.values()].sort((a, b) => b.n - a.n);
  const rest = most.slice(PAIRS_MAX);
  return {
    ...{ line, from: since, to: new Date(to).toISOString(), gather_ms: o.gatherMs },
    seats: [...seats.values()]
      .sort((a, b) => b.received + b.sent - (a.received + a.sent) || (a.seat < b.seat ? -1 : 1))
      .map(({ ms, ...s }) => ({
        ...s,
        free: timesOf(ms.free),
        turn: timesOf(ms.turn),
        answered: timesOf(ms.answered),
      })),
    pairs: most.slice(0, PAIRS_MAX),
    pairs_more: rest.reduce((n, p) => n + p.n, 0),
    not_delivered: log.notDelivered,
  };
}

/** `log.stats` (4.14): an operator's; `from`: since when, no further back than the log is kept. */
export function statsHandlers(
  o: StatsOptions & { keptMs: () => number },
): [string, (ctx: RequestContext) => unknown][] {
  return [
    [
      "log.stats",
      (ctx) => {
        const { caller, request } = ctx;
        operatorOnly(caller, "log.stats");
        const given = request.frame["from"];
        const from = typeof given === "string" ? Date.parse(given) : Number.NaN;
        if (Number.isNaN(from)) throw new ProtocolError("bad_request", "from must be a time");
        const oldest = (o.now ?? Date.now)() - o.keptMs();
        return statsOf(o, (caller as { line: string }).line, Math.max(from, oldest));
      },
    ],
  ];
}

/** A line's part of the log, as statsOf goes through it (Store.statsLog). */
export interface StatsLog {
  handed: {
    ts: string;
    seat: string;
    messageId: string;
    mode: string | null;
    urgent: boolean;
    from: StoredMessage["from"] | null;
    /** When it was put in the seat's queue here; null once that is not kept any more. */
    queued: string | null;
    /** When it was accepted, by its writer's clock. */
    accepted: string | null;
    /** The seat's first answer to it. */
    answered: string | null;
  }[];
  states: { ts: string; seat: string; type: string; reason: string | null }[];
  held: { type: string; seat: string | null; messageId: string | null }[];
  accepted: { from: StoredMessage["from"]; subject: string; n: number }[];
  notDelivered: Stats["not_delivered"];
}
