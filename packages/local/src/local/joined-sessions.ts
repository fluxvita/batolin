// The sessions that joined a seat explicitly (4.2 "加入记录", 0045), acted on at each session list:
// one opened again is that seat again; those waiting for a seat take it first come, first; a record
// of no more use goes. What is judged is joins.ts's; how a session becomes a seat's instance is the
// adapters' (JoinPort).

import { type JoinView, judgeJoins, type OpenSession, oldDepartures, stillLeft } from "./joins.ts";
import type { JoinRecord, Joins } from "./store/joins.ts";

/** How often a session seen open is written down as seen (its record is kept for 90 days). */
const SEEN_EVERY_MS = 60 * 60 * 1000;

/**
 * For so long after an adapter attached, a session that joined and is not in its list is not known
 * to be closed (4.2, initial): it may be open and not told of yet. Longer than a dsh plugin waits
 * at most between two tries to connect (60 s).
 */
export const SETTLE_MS = 75_000;

/** What the adapters do for it. */
export interface JoinPort extends Pick<JoinView, "seatOf" | "holder" | "elsewhere"> {
  /**
   * Why the session may not be this seat now, checked as when it joined (4.2); null when it may.
   * A seat with management rights never: an operator gives it again.
   */
  refusal: (line: string, seat: string, session: JoinRecord) => JoinRefusal | null;
  /**
   * Whether the seat is not for a session that waits since `since`: it has a live instance or a
   * launch out, or one of its name has waited longer.
   */
  busy: (line: string, seat: string, since: number) => boolean;
  /**
   * Whether the name can be taken at once: on a line on the cloud it is registered first, in the
   * background; `then` is called once it is.
   */
  registered: (line: string, seat: string, then: () => void) => boolean;
  /** Why that did not succeed the last time; null when it is not known to fail. */
  unregistered: (line: string, seat: string) => JoinRefusal | null;
  /** The session becomes the seat's new instance. */
  become: (record: JoinRecord) => void;
}

/** A session that is open, with its process. */
export interface OpenWithProcess extends OpenSession {
  pid: number | null;
}

/** A session waiting for a seat by its record. */
export interface JoinWaiting {
  sessionId: string;
  pid: number | null;
  name: string | null;
  since: number;
}

/** Why a session that joined a seat, and is open, is not that seat (4.14 `joins_refused`). */
export type JoinRefusal =
  | "line_missing"
  | "not_allowed"
  | "name_taken"
  | "offline"
  | "admin"
  | "superseded"
  | "rebound"
  | "left";

/** 4.14 local.status `joins_refused`. */
export interface JoinRefused {
  host: string;
  session_id: string;
  name: string | null;
  line: string;
  seat: string;
  reason: JoinRefusal;
}

/** The most of them local.status gives (4.14). */
export const REFUSED_MAX = 50;

const at = (line: string, seat: string) => `${line}\u0000${seat}`;

export class JoinedSessions {
  private readonly joins: Joins;
  private readonly port: JoinPort;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  /** Those waiting, and those refused, by host: of its last list. */
  private readonly waiting = new Map<string, Map<string, JoinWaiting[]>>();
  private readonly refusedNow = new Map<string, JoinRefused[]>();
  /** Sessions whose process has ended by their adapter's word, with that process. */
  private readonly ended = new Map<string, number | null>();
  private readonly last = new Map<
    string,
    { open: readonly OpenWithProcess[]; complete: ReadonlySet<string> }
  >();

  constructor(joins: Joins, port: JoinPort, now: () => number, log: (line: string) => void) {
    this.joins = joins;
    this.port = port;
    this.now = now;
    this.log = log;
  }

  /** A session list of `host` came: `open` the sessions open, `complete` the accounts it covers. */
  listed(host: string, all: readonly OpenWithProcess[], complete: ReadonlySet<string>): void {
    this.last.set(host, { open: all, complete });
    const open = all.filter((s) => {
      const k = `${host}\u0000${s.sessionId}`;
      if (!this.ended.has(k)) return true;
      if (this.ended.get(k) === s.pid) return false;
      this.ended.delete(k);
      return true;
    });
    for (const k of [...this.ended.keys()]) {
      if (k.startsWith(`${host}\u0000`) && !all.some((s) => `${host}\u0000${s.sessionId}` === k)) {
        this.ended.delete(k);
      }
    }
    const now = this.now();
    const view: JoinView = {
      ...{ now, open, complete: (account) => complete.has(account) },
      ...{ seatOf: this.port.seatOf, holder: this.port.holder, elsewhere: this.port.elsewhere },
    };
    const records = this.joins.ofHost(host).map((r) => this.seen(r, open, complete, now));
    const departures = this.joins.departuresOf(host);
    for (const d of departures) {
      // Named otherwise since: it may be taken by its name again (4.2 "离开").
      const s = open.find((o) => o.sessionId === d.sessionId && o.account === d.account);
      if (s !== undefined && !stillLeft(d, s.name)) this.joins.forgetDeparture(d);
    }
    for (const d of oldDepartures(departures, view)) this.joins.forgetDeparture(d);
    const { superseded, drop, renamed } = judgeJoins(records, view);
    for (const { record, by } of superseded) {
      this.joins.put({ ...record, supersededBy: by });
      this.log(`${record.line}:${record.seat} went to another session than ${record.sessionId}`);
    }
    for (const { record, why } of drop) {
      this.joins.drop(record);
      this.log(`${record.sessionId} is no more ${record.line}:${record.seat}: ${why}`);
    }
    // Named as another seat it may be: that one from now on. One it may not be: the seat it joined.
    for (const { record, line, seat } of renamed) {
      const name = open.find((o) => o.sessionId === record.sessionId)?.name ?? null;
      if (this.port.refusal(line, seat, record) === null) {
        this.joins.put({ ...record, line, seat, name });
      } else {
        this.joins.put({ ...record, name });
      }
    }
    const gone = new Set(drop.map((d) => d.record));
    const left = this.joins.ofHost(host).filter((r) => !gone.has(r));
    const waiting = new Map<string, JoinWaiting[]>();
    const refused: JoinRefused[] = [];
    const refuse = (r: JoinRecord, reason: JoinRefusal) => {
      const s = open.find((o) => o.sessionId === r.sessionId && o.account === r.account);
      if (s === undefined || refused.length >= REFUSED_MAX) return;
      refused.push({
        ...{ host, session_id: r.sessionId, name: s.name, line: r.line, seat: r.seat, reason },
      });
    };
    for (const r of left) {
      if (r.supersededBy !== null && this.port.seatOf(r) === null) refuse(r, "superseded");
    }
    // Named for the seat still that it left, or an operator gave to another: no more taken by that.
    for (const d of this.joins.departuresOf(host)) {
      const s = open.find((o) => o.sessionId === d.sessionId && o.account === d.account);
      const { line, seat, why } = d;
      if (s === undefined || line === null || seat === null || why === null) continue;
      if (s.name !== `${line}:${seat}` || this.port.seatOf(d) !== null) continue;
      if (refused.length >= REFUSED_MAX) break;
      refused.push({ host, session_id: d.sessionId, name: s.name, line, seat, reason: why });
    }
    for (const { line, seat, records: queue } of judgeJoins(left, view).waiting) {
      for (const r of queue) {
        const reason = this.port.refusal(line, seat, r);
        if (reason !== null) {
          refuse(r, reason);
          continue;
        }
        if (
          !this.port.busy(line, seat, r.since ?? now) &&
          !this.earlierElsewhere(host, line, seat, r.since ?? now)
        ) {
          if (this.port.registered(line, seat, () => this.again(host))) {
            this.port.become(r);
            continue;
          }
          const problem = this.port.unregistered(line, seat);
          if (problem !== null) {
            refuse(r, problem);
            continue;
          }
        }
        const s = open.find((o) => o.sessionId === r.sessionId && o.account === r.account);
        const list = waiting.get(at(line, seat)) ?? [];
        list.push({
          ...{ sessionId: r.sessionId, pid: s?.pid ?? null, name: s?.name ?? null },
          since: r.since ?? now,
        });
        waiting.set(at(line, seat), list);
      }
    }
    this.waiting.set(host, waiting);
    this.refusedNow.set(host, refused);
  }

  /**
   * The adapter says the session's process is gone: closed, also in a list read before that, until
   * a list is without it, or has it with another process. Who waits for its seat takes it now.
   */
  exited(host: string, sessionId: string): void {
    const last = this.last.get(host);
    if (last === undefined) return;
    for (const s of last.open) {
      if (s.sessionId === sessionId) this.ended.set(`${host}\u0000${sessionId}`, s.pid);
    }
    this.again(host);
    this.othersAgain(host);
  }

  /** Whether a session of another host has waited for the seat since before `since`. */
  private earlierElsewhere(host: string, line: string, seat: string, since: number): boolean {
    for (const [other, waiting] of this.waiting) {
      if (other !== host && waiting.get(at(line, seat))?.some((w) => w.since < since)) return true;
    }
    return false;
  }

  /** A seat is free: who has waited longest takes it, whatever its host. */
  freed(host: string): void {
    this.again(host);
    this.othersAgain(host);
  }

  private othersAgain(host: string): void {
    for (const other of [...this.last.keys()]) if (other !== host) this.again(other);
  }

  /** The session of this process goes on under another id: open still, in the last list too. */
  goesOnAs(host: string, pid: number, sessionId: string): void {
    const last = this.last.get(host);
    if (last === undefined) return;
    const open = last.open.map((s) => (s.pid === pid ? { ...s, sessionId } : s));
    this.last.set(host, { ...last, open });
  }

  /** Judged again with the host's last list; nothing once its adapter is gone. */
  again(host: string): void {
    const last = this.last.get(host);
    if (last !== undefined) this.listed(host, last.open, last.complete);
  }

  /** What the list says of a record: open since when, its name if none was known, last seen. */
  private seen(
    r: JoinRecord,
    open: readonly OpenWithProcess[],
    complete: ReadonlySet<string>,
    now: number,
  ): JoinRecord {
    const s = open.find((o) => o.sessionId === r.sessionId && o.account === r.account);
    let next = r;
    if (s === undefined) {
      // A superseded one keeps it: it was open since, and told.
      if (r.since !== null && complete.has(r.account) && r.supersededBy === null) {
        next = { ...r, since: null };
      }
    } else {
      next = {
        ...r,
        since: r.since ?? now,
        name: r.name ?? s.name,
        // Another process: its start is not known by the list.
        ...(s.pid === r.pid ? {} : { pid: s.pid, pidStart: null }),
        seen: now - r.seen >= SEEN_EVERY_MS ? now : r.seen,
      };
    }
    const changed = (Object.keys(next) as (keyof JoinRecord)[]).some((k) => next[k] !== r[k]);
    if (changed) this.joins.put(next);
    return next;
  }

  /** The adapter went: what it listed is no more known. */
  gone(host: string): void {
    this.last.delete(host);
    this.waiting.delete(host);
    this.refusedNow.delete(host);
  }

  /** Those waiting for the seat, in the order they take it (4.14 `same_name`). */
  waitingFor(line: string, seat: string): JoinWaiting[] {
    return [...this.waiting.values()]
      .flatMap((m) => m.get(at(line, seat)) ?? [])
      .sort((a, b) => a.since - b.since);
  }

  /**
   * The host's open sessions that joined a seat and are not it, for its adapter to tell them: those
   * that wait, and those whose seat went to another.
   */
  notSeats(host: string): (Omit<JoinRefused, "reason"> & { reason: string })[] {
    const waiting = [...(this.waiting.get(host) ?? [])].flatMap(([k, list]) => {
      const [line, seat] = k.split("\u0000") as [string, string];
      return list.map((w) => ({
        ...{ host, session_id: w.sessionId, name: w.name, line, seat, reason: "waiting" },
      }));
    });
    const gone = (this.refusedNow.get(host) ?? []).filter((r) => r.reason === "superseded");
    return [...waiting, ...gone];
  }

  /** Those open that may not be the seat they joined, and why (doctor). */
  refused(): JoinRefused[] {
    return [...this.refusedNow.values()].flat();
  }
}
