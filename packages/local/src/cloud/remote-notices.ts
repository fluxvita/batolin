// The `$sys.seat.<seat>` notices of seats on other devices, for this device's seats subscribed
// to them (4.7, 5.10: "本机进程给本机的调用方合成远端席位的 $sys.seat … 就用这条流"). Each remote
// seat a seat here subscribes to (any subscription matching `$sys.seat.<seat>` as 4.3 says) is
// followed on the cloud stream status.follow shares (RemoteFollows); a state that differs from
// the one last told is told, as a seat here's is. The first state of a follow is the baseline
// only: a new subscriber got the current value when it subscribed (4.7), and a remote seat just
// registered is not told at its first state, as a seat here is told only when its state itself
// changes. The last state told is kept across connections while still subscribed to, so that
// after one the current state is told only if it changed meanwhile. While offline nothing is
// told: nothing is known then; a holder device lost comes from the cloud as unknown, and is told.
//
// A seat whose follow was refused (offline, limit_reached) is not tried again before a backoff
// or the next step 6, and logged once; the notices hold at most MAX_NOTICE_STREAMS streams, so
// that explicit status.follow and seat.wait keep room among the 64 a connection may have.

import { matches } from "@fluxvita/batolin-protocol/subjects.ts";
import type { RemoteListener } from "./remote-follow.ts";
import type { OwnedLines, RemoteSeatStatus } from "./status-link.ts";

/** A subscription on a line (the subscription table's seat and subject). */
export interface LineSubscription {
  seat: string;
  subject: string;
}

/** A `$sys.seat` notice of a remote seat: no launcher (it is the holder device's). */
export interface RemoteSeatNotice {
  line: string;
  seat: string;
  state: string;
  launcher: null;
}

export interface RemoteSeatNoticesOptions {
  lines: OwnedLines;
  deviceId(): string | null;
  /** The subscriptions on a line on the cloud (its table, changes not yet made included). */
  subscriptions(line: string): LineSubscription[];
  /** Follows a remote seat on the shared cloud stream (RemoteFollows.follow). */
  follow(line: string, seat: string, listener: RemoteListener): Promise<() => void>;
  /**
   * Tells the seats here subscribed to it (Messages.sendSeatState); given here or later
   * (useNotify: the local process makes its messages after the cloud link).
   */
  notify?(n: RemoteSeatNotice): void;
  now?: () => number;
  /** Records a run log event (degraded remote_follow_limit, 4.14). */
  record?(event: { ts: string; type: "degraded"; reason: "remote_follow_limit" }): void;
  log(line: string): void;
}

interface Followed {
  line: string;
  seat: string;
  stop: (() => void) | null;
  /** Dropped (not wanted any more, or ended): a stop that comes late runs at once. */
  dropped: boolean;
  /** A state came on this follow (the first is the baseline). */
  heard: boolean;
}

const keyOf = (line: string, seat: string) => `${line}\u0000${seat}`;

/** The most cloud streams the notices hold (of the 64 a connection may have, 5.10). */
export const MAX_NOTICE_STREAMS = 32;
/** A refused follow is tried again after this, doubling, up to the most (or at step 6). */
export const REFUSED_FIRST_MS = 60_000;
export const REFUSED_MAX_MS = 10 * 60_000;

export class RemoteSeatNotices {
  private readonly o: RemoteSeatNoticesOptions;
  private readonly followed = new Map<string, Followed>();
  /** The state last told of each remote seat (kept across connections). */
  private readonly told = new Map<string, string>();
  /** Follows refused: when to try again, the wait so far. */
  private readonly refused = new Map<string, { until: number; wait: number }>();
  /** Over MAX_NOTICE_STREAMS: said once until it fits again. */
  private capped = false;
  /** The remote seats left unfollowed by the cap at the last reconcile. */
  private left: { line: string; seat: string }[] = [];
  private notify: ((n: RemoteSeatNotice) => void) | null;

  constructor(o: RemoteSeatNoticesOptions) {
    this.o = o;
    this.notify = o.notify ?? null;
  }

  /** Where the notices go (the local process's Messages.sendSeatState). */
  useNotify(notify: (n: RemoteSeatNotice) => void): void {
    this.notify = notify;
  }

  /** The remote seats a seat here subscribes to: line and seat. */
  wanted(): { line: string; seat: string }[] {
    const me = this.o.deviceId();
    if (me === null) return [];
    const out: { line: string; seat: string }[] = [];
    for (const line of this.o.lines.joined()) {
      const names = this.o.lines.get(line)?.names ?? [];
      const here = new Set(names.filter((n) => n.device === me).map((n) => n.name));
      const subs = this.o.subscriptions(line).filter((s) => here.has(s.seat));
      if (subs.length === 0) continue;
      for (const n of names) {
        if (n.kind !== "seat" || n.device === me) continue;
        if (subs.some((s) => matches(s.subject, `$sys.seat.${n.name}`))) {
          out.push({ line, seat: n.name });
        }
      }
    }
    return out;
  }

  /**
   * Follows the remote seats wanted and stops the others: after a change of the subscriptions,
   * of the names on a line, or at step 6 (the follows an offline ended opened again).
   */
  reconcile(): void {
    const wanted = new Map(this.wanted().map((w) => [keyOf(w.line, w.seat), w]));
    for (const [key, f] of [...this.followed]) {
      if (!wanted.has(key)) this.drop(key, f);
    }
    // No one here subscribes (an offline may have ended the follow already): a new subscriber
    // gets the current value from sub.add, and the next follow starts from a baseline.
    for (const key of [...this.told.keys()]) if (!wanted.has(key)) this.told.delete(key);
    for (const key of [...this.refused.keys()]) if (!wanted.has(key)) this.refused.delete(key);
    const now = (this.o.now ?? Date.now)();
    const left: { line: string; seat: string }[] = [];
    for (const [key, w] of wanted) {
      if (this.followed.has(key)) continue;
      const r = this.refused.get(key);
      if (r !== undefined && now < r.until) continue;
      if (this.followed.size >= MAX_NOTICE_STREAMS) {
        left.push({ line: w.line, seat: w.seat });
        continue;
      }
      this.start(key, w.line, w.seat);
    }
    const over = left.length > 0;
    // 4.14 degraded remote_follow_limit: once on going over, again only after back within.
    if (over && !this.capped) {
      this.o.log(
        `cloud: more remote seats subscribed to than ${MAX_NOTICE_STREAMS}: some not followed`,
      );
      this.o.record?.({
        ts: new Date(now).toISOString(),
        type: "degraded",
        reason: "remote_follow_limit",
      });
    }
    this.capped = over;
    this.left = left;
  }

  /** Step 6: refused follows are tried again at once. */
  ready(): void {
    for (const r of this.refused.values()) r.until = 0;
    this.reconcile();
  }

  /** The remote seats whose $sys.seat is not followed for the cap (local.status, doctor). */
  dropped(): { line: string; seat: string }[] {
    return [...this.left];
  }

  /** How many remote seats are followed (tests). */
  get following(): number {
    return this.followed.size;
  }

  /** Stops every follow (the local process stopping). */
  stop(): void {
    for (const [key, f] of [...this.followed]) this.drop(key, f);
  }

  private start(key: string, line: string, seat: string): void {
    const f: Followed = { line, seat, stop: null, dropped: false, heard: false };
    this.followed.set(key, f);
    this.o
      .follow(line, seat, {
        state: (o) => this.heard(key, f, o.state),
        end: (reason) => this.ended(key, f, reason),
      })
      .then(
        (stop) => {
          this.refused.delete(key);
          if (f.dropped) stop();
          else f.stop = stop;
        },
        (err: Error) => {
          // Offline or refused: tried again after a backoff, or at the next step 6.
          if (this.followed.get(key) === f) this.followed.delete(key);
          f.dropped = true;
          const before = this.refused.get(key);
          const wait =
            before === undefined ? REFUSED_FIRST_MS : Math.min(before.wait * 2, REFUSED_MAX_MS);
          this.refused.set(key, { until: (this.o.now ?? Date.now)() + wait, wait });
          if (before === undefined) {
            this.o.log(`cloud: $sys.seat.${seat} on ${line} not followed: ${err.message}`);
          }
        },
      );
  }

  private heard(key: string, f: Followed, state: string): void {
    if (f.dropped) return;
    const first = !f.heard;
    f.heard = true;
    const before = this.told.get(key);
    this.told.set(key, state);
    // A follow's first state: the baseline, unless one was told before (another connection).
    if (state === before || (first && before === undefined)) return;
    try {
      this.notify?.({ line: f.line, seat: f.seat, state, launcher: null });
    } catch (err) {
      // The other listeners of the shared stream are not held back.
      this.o.log(`cloud: $sys.seat.${f.seat} on ${f.line} not told: ${(err as Error).message}`);
    }
  }

  private ended(key: string, f: Followed, reason: string): void {
    if (this.followed.get(key) === f) this.followed.delete(key);
    f.dropped = true;
    // Released, or left the line: nothing of it is kept. Offline: kept, to tell only changes.
    if (reason !== "offline") this.told.delete(key);
  }

  private drop(key: string, f: Followed): void {
    if (this.followed.get(key) === f) this.followed.delete(key);
    f.dropped = true;
    f.stop?.();
  }
}

/** The seats of other devices on `line` (the cache's names), for sub.add's current values. */
export function remoteSeatNames(
  lines: OwnedLines,
  deviceId: string | null,
  line: string,
): string[] {
  if (deviceId === null) return [];
  return (lines.get(line)?.names ?? [])
    .filter((n) => n.kind === "seat" && n.device !== deviceId)
    .map((n) => n.name);
}

/**
 * The current value of a remote seat for a new subscriber of its `$sys.seat` (4.7): the latest
 * state on the shared stream, else the cloud's (status.get). Null when it cannot be had
 * (offline, refused): the subscription stands, without a first value.
 */
export async function remoteCurrent(
  line: string,
  seat: string,
  o: {
    latest(line: string, seat: string): RemoteSeatStatus | null;
    get(line: string, seat: string): Promise<RemoteSeatStatus>;
  },
): Promise<RemoteSeatNotice | null> {
  let s = o.latest(line, seat);
  if (s === null) {
    try {
      s = await o.get(line, seat);
    } catch {
      return null;
    }
  }
  return { line, seat, state: s.state, launcher: null };
}
