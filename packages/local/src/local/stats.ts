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
  /** With steps: its counts in each, as `buckets` has them; and what it was over the whole span. */
  received_by?: (number | null)[];
  sent_by?: (number | null)[];
  spent?: Spent;
}

/** What a seat was, for how long, in ms: together the whole span. */
export interface Spent {
  /** In a turn; also where its host cannot tell work from waiting for a person. */
  turn_ms: number;
  blocked_ms: number;
  idle_ms: number;
  /** No session. */
  closed_ms: number;
  /** batolin was not there (4.14 `away`). */
  off_ms: number;
  unknown_ms: number;
}

/** One step of the span. Null is not known, and not none. */
export interface Bucket {
  at: string;
  received: number | null;
  sent: number | null;
  not_delivered: number | null;
  free: Times;
  turn: Times;
  off_ms: number | null;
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
  /** Some of the messages are no longer kept: there were more answers than `answered` counts. */
  answered_partial?: true;
  step_ms?: number;
  buckets?: Bucket[];
}

/** The steps the span may be cut in, and how many of them at most (4.14). */
export const STEP_MIN_MS = 60_000;
export const STEP_MAX_MS = 60 * 60_000;
export const STEPS_MAX = 200;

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

export async function statsOf(
  o: StatsOptions,
  line: string,
  from: number,
  step?: number,
): Promise<Stats> {
  const { store } = o;
  const to = Math.max(from, (o.now ?? Date.now)());
  const steps = step === undefined ? null : new Steps(from, to, step);
  const since = new Date(from).toISOString();
  const here = new Set(o.seatNames(line));
  const log = await store.statsLog(line, since, steps === null ? [] : [...here]);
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
    // A source's, which may have the name of a seat.
    if (e.reason === "connected" || e.reason === "disconnected") continue;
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
    SeatStats & { ms: Record<"free" | "turn" | "answered", number[]>; by: Counts }
  >();
  const seatOf = (seat: string) => {
    let s = seats.get(seat);
    if (s === undefined) {
      const none: Times = { n: 0, half: null, most: null };
      s = {
        ...{ seat, received: 0, sent: 0, free: none, turn: none, answered: none },
        otherwise: { not_open: 0, failed: 0, limited: 0 },
        ...{ urgent: 0, along: 0, unclear: 0, ms: { free: [], turn: [], answered: [] } },
        by: { received: steps?.zeros() ?? [], sent: steps?.zeros() ?? [] },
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
    steps?.count(s.by.received, handed);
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
      else {
        s.ms[why].push(Math.max(0, handed - queued));
        steps?.waited(why, handed, Math.max(0, handed - queued));
      }
    }
  }

  const pairs = new Map<string, { from: Party; to: Party; n: number }>();
  const nameOf = (name: string): Party =>
    isOthers(name) ? { kind: "others", name: null } : { kind: "seat", name };
  for (const a of log.accepted) {
    if (a.from.kind === "system") continue;
    const n = a.at.length;
    if (a.from.kind === "seat" && here.has(a.from.name)) {
      const s = seatOf(a.from.name);
      s.sent += n;
      if (steps !== null) for (const ts of a.at) steps.count(s.by.sent, Date.parse(ts));
    }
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
    pair.n += n;
    pairs.set(k, pair);
  }
  const most = [...pairs.values()].sort((a, b) => b.n - a.n);
  const rest = most.slice(PAIRS_MAX);
  const lost = { rejected: 0, expired: 0, dropped: 0, not_sent: 0, failed: 0 };
  for (const l of log.lost) lost[l.what]++;
  const off = new Absences(log.away, log.awayKnownFrom, from, to);
  const buckets = steps?.buckets(
    [...seats.values()].map((s) => s.by),
    log.lost.map((l) => Date.parse(l.ts)),
    off,
  );
  const known = (counts: number[]) =>
    counts.map((n, i) => (buckets?.[i]?.received === null ? null : n));
  return {
    ...{ line, from: since, to: new Date(to).toISOString(), gather_ms: o.gatherMs },
    seats: [...seats.values()]
      .sort((a, b) => b.received + b.sent - (a.received + a.sent) || (a.seat < b.seat ? -1 : 1))
      .map(({ ms, by, ...s }) => ({
        ...s,
        free: timesOf(ms.free),
        turn: timesOf(ms.turn),
        answered: timesOf(ms.answered),
        ...(steps === null
          ? {}
          : {
              ...{ received_by: known(by.received), sent_by: known(by.sent) },
              spent: spentOf(
                log.states.filter((e) => e.seat === s.seat),
                log.starts.map((ts) => Date.parse(ts)),
                off,
                from,
                to,
              ),
            }),
      })),
    pairs: most.slice(0, PAIRS_MAX),
    pairs_more: rest.reduce((n, p) => n + p.n, 0),
    not_delivered: lost,
    ...(log.gone ? { answered_partial: true as const } : {}),
    ...(step === undefined || buckets === undefined ? {} : { step_ms: step, buckets }),
  };
}

interface Counts {
  received: number[];
  sent: number[];
}

/** The span cut at whole steps of UTC: its first and its last may be less than whole. */
class Steps {
  private readonly from: number;
  private readonly to: number;
  private readonly step: number;
  private readonly first: number;
  private readonly n: number;
  private readonly ms: Record<"free" | "turn", number[][]>;

  constructor(from: number, to: number, step: number) {
    this.from = from;
    this.to = to;
    this.step = step;
    this.first = Math.floor(from / step) * step;
    this.n = Math.max(1, Math.ceil((to - this.first) / step));
    if (this.n > STEPS_MAX)
      throw new ProtocolError(
        "bad_request",
        `step_ms: ${this.n} steps from then until now, at most ${STEPS_MAX}`,
      );
    const none = () => Array.from({ length: this.n }, (): number[] => []);
    this.ms = { free: none(), turn: none() };
  }

  zeros(): number[] {
    return new Array<number>(this.n).fill(0);
  }

  /** A time to come, by a clock set back since, is in the last. */
  private of(at: number): number {
    return Math.min(this.n - 1, Math.max(0, Math.floor((at - this.first) / this.step)));
  }

  count(counts: number[], at: number): void {
    const i = this.of(at);
    counts[i] = (counts[i] ?? 0) + 1;
  }

  waited(why: "free" | "turn", at: number, ms: number): void {
    this.ms[why][this.of(at)]?.push(ms);
  }

  buckets(seats: readonly Counts[], lostAt: readonly number[], off: Absences): Bucket[] {
    const lost = this.zeros();
    for (const at of lostAt) this.count(lost, at);
    const sum = (what: keyof Counts, i: number) => seats.reduce((n, s) => n + (s[what][i] ?? 0), 0);
    return lost.map((given_up, i) => {
      const at = this.first + i * this.step;
      const [start, end] = [Math.max(this.from, at), Math.min(this.to, at + this.step)];
      const off_ms = off.known(start) ? off.within(start, end) : null;
      const [received, sent] = [sum("received", i), sum("sent", i)];
      // Not there all the while, and nothing written: what there was is not known. What was last
      // noted may be from a little before it left, so that something may be written after it.
      const away = off_ms !== null && end > start && off_ms === end - start;
      const nothing = away && received + sent + given_up === 0;
      return {
        at: new Date(at).toISOString(),
        ...(nothing
          ? { received: null, sent: null, not_delivered: null }
          : { received, sent, not_delivered: given_up }),
        free: timesOf(this.ms.free[i] ?? []),
        turn: timesOf(this.ms.turn[i] ?? []),
        off_ms,
      };
    });
  }
}

/** When batolin was not there: `away` entries, which overlap where a clock was set back. */
class Absences {
  /** Apart, and in order; `before`: how much of them there was until it. */
  private readonly all: { from: number; to: number; before: number }[] = [];
  /** Nothing is known of an absence before this. */
  readonly knownFrom: number;

  constructor(away: StatsLog["away"], knownFrom: number | null, from: number, to: number) {
    this.knownFrom = knownFrom ?? Number.POSITIVE_INFINITY;
    const cut = away
      .map((a) => ({
        from: Math.max(from, this.knownFrom, Date.parse(a.from)),
        to: Math.min(to, Date.parse(a.to)),
      }))
      .filter((a) => a.to > a.from)
      .sort((a, b) => a.from - b.from);
    for (const a of cut) {
      const last = this.all.at(-1);
      if (last !== undefined && a.from <= last.to) last.to = Math.max(last.to, a.to);
      else
        this.all.push({ ...a, before: last === undefined ? 0 : last.before + last.to - last.from });
    }
  }

  known(at: number): boolean {
    return at >= this.knownFrom;
  }

  within(from: number, to: number): number {
    return to <= from ? 0 : this.until(to) - this.until(from);
  }

  private until(at: number): number {
    let [low, high] = [0, this.all.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((this.all[mid] as { from: number }).from < at) low = mid + 1;
      else high = mid;
    }
    const a = this.all[low - 1];
    return a === undefined ? 0 : a.before + Math.min(at, a.to) - a.from;
  }
}

/** What each state is told as. Not here: `starting`, `unknown`, and what is none of 4.7's. */
const SPENT: Readonly<Record<string, keyof Spent>> = {
  ...{ working: "turn_ms", running: "turn_ms", blocked: "blocked_ms", idle: "idle_ms" },
  ...{ stopped: "closed_ms", failed: "closed_ms" },
};

/** A session come anew (claimed, started) is not known until its state is told. */
function spentAs(e: StatsLog["states"][number]): keyof Spent {
  if (e.type === "exited") return "closed_ms";
  return e.type === "state" ? (SPENT[e.reason ?? ""] ?? "unknown_ms") : "unknown_ms";
}

/** One seat's states over the span. Never idle where that is not known (4.14). */
function spentOf(
  states: StatsLog["states"],
  starts: readonly number[],
  off: Absences,
  from: number,
  to: number,
): Spent {
  const spent: Spent = {
    ...{ turn_ms: 0, blocked_ms: 0, idle_ms: 0, closed_ms: 0, off_ms: 0, unknown_ms: 0 },
  };
  const told = states
    .filter((e) => e.reason !== "connected" && e.reason !== "disconnected")
    .map((e) => ({ at: Date.parse(e.ts), as: spentAs(e) }));
  const all: { at: number; as: keyof Spent }[] = [];
  // After a start of batolin nothing is known of a session until it is told of again: what it was
  // before may be over. That a seat had none is kept.
  for (const s of [...starts.map((at) => ({ at, as: null })), ...told].sort((a, b) => a.at - b.at))
    if (s.as !== null) all.push({ at: s.at, as: s.as });
    else if (all.at(-1)?.as !== "closed_ms") all.push({ at: s.at, as: "unknown_ms" });
  // Whether batolin was there is not known before that began to be noted, so neither is the seat.
  const known = Math.min(to, Math.max(from, off.knownFrom));
  spent.unknown_ms += known - from;
  const add = (as: keyof Spent, a: number, b: number) => {
    const [start, end] = [Math.max(known, a), Math.min(to, b)];
    if (end <= start) return;
    const away = off.within(start, end);
    spent.off_ms += away;
    spent[as] += end - start - away;
  };
  add("unknown_ms", known, all[0]?.at ?? to);
  all.forEach((s, i) => {
    add(s.as, s.at, all[i + 1]?.at ?? to);
  });
  return spent;
}

/** `log.stats` (4.14): an operator's; `from`: since when, no further back than the log is kept. */
export function statsHandlers(
  o: StatsOptions & { keptMs: () => number; beforehand?: () => void },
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
        const step = request.frame["step_ms"];
        if (step !== undefined && !isStep(step))
          throw new ProtocolError(
            "bad_request",
            `step_ms must be a whole number from ${STEP_MIN_MS} to ${STEP_MAX_MS}`,
          );
        o.beforehand?.();
        const oldest = (o.now ?? Date.now)() - o.keptMs();
        return statsOf(o, (caller as { line: string }).line, Math.max(from, oldest), step);
      },
    ],
  ];
}

const isStep = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= STEP_MIN_MS && v <= STEP_MAX_MS;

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
  /** When the local process was started, from the oldest of `states` on. */
  starts: string[];
  held: { type: string; seat: string | null; messageId: string | null }[];
  /** `at`: when each was accepted. */
  accepted: { from: StoredMessage["from"]; subject: string; at: string[] }[];
  /** What was given up, and when. */
  lost: { ts: string; what: keyof Stats["not_delivered"] }[];
  /** Some of the messages handed over or accepted are no longer kept. */
  gone: boolean;
  /** When batolin was not there (4.14 `away`), and since when that is noted; null: not yet. */
  away: { from: string; to: string }[];
  awayKnownFrom: number | null;
}
