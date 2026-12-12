// The `$sys.seat.<seat>` notices of seats not on this device, for this device's seats subscribed
// to them (4.7, 5.10: "本机进程给本机的调用方合成远端席位的 $sys.seat … 就用这条流"). Not on this
// device: another device's, or another user's that this device's user sees (`device` null, 6.2;
// the cloud gives only those). Each remote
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
//
// The other internal use shares those streams and that budget (5.10): a status.follow that
// follows a whole line (4.14, no `seats`) watches each remote seat on it (watch). A remote seat
// is followed once for both; a watcher hears every state, and `unknown` when it cannot be
// followed (over the budget, refused, its stream ended), until it is followed again.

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

/** A watcher of a remote seat (a whole-line status.follow, 4.14). */
export interface RemoteWatcher {
  state(object: RemoteSeatStatus): void;
  /** It is not followed now: over the budget, refused, or its stream ended (offline, …). */
  unknown(): void;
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
  /** The watchers of each remote seat (whole-line status.follow). */
  private readonly watchers = new Map<string, Set<RemoteWatcher>>();
  private notify: ((n: RemoteSeatNotice) => void) | null;

  constructor(o: RemoteSeatNoticesOptions) {
    this.o = o;
    this.notify = o.notify ?? null;
  }

  /** Where the notices go (the local process's Messages.sendSeatState). */
  useNotify(notify: (n: RemoteSeatNotice) => void): void {
    this.notify = notify;
  }

  /**
   * Watches a remote seat for a whole-line status.follow (4.14): followed within the budget,
   * shared with the notices. Returns the function that stops watching.
   */
  watch(line: string, seat: string, w: RemoteWatcher): () => void {
    const key = keyOf(line, seat);
    let set = this.watchers.get(key);
    if (set === undefined) {
      set = new Set();
      this.watchers.set(key, set);
    }
    set.add(w);
    const wasLeft = this.isLeft(key);
    this.reconcile();
    // Not followed (over the budget, or refused for now): it says so at once, unless reconcile
    // just did (newly left out by the cap).
    if (!this.followed.has(key) && !(this.isLeft(key) && !wasLeft)) this.tellUnknown(key, w);
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      const s = this.watchers.get(key);
      s?.delete(w);
      if (s !== undefined && s.size === 0) this.watchers.delete(key);
      this.reconcile();
    };
  }

  /** The remote seats a seat here subscribes to, then those watched: line and seat. */
  wanted(): { line: string; seat: string }[] {
    const me = this.o.deviceId();
    if (me === null) return [];
    const out: { line: string; seat: string }[] = [];
    const seen = new Set<string>();
    for (const line of this.o.lines.joined()) {
      const names = this.o.lines.get(line)?.names ?? [];
      const here = new Set(names.filter((n) => n.device === me).map((n) => n.name));
      const subs = this.o.subscriptions(line).filter((s) => here.has(s.seat));
      if (subs.length === 0) continue;
      for (const n of names) {
        if (n.kind !== "seat" || n.device === me) continue;
        if (subs.some((s) => matches(s.subject, `$sys.seat.${n.name}`))) {
          out.push({ line, seat: n.name });
          seen.add(keyOf(line, n.name));
        }
      }
    }
    // Watched: while the cache still has it as another device's seat (released, its slot is
    // another's even before its watcher stops).
    for (const key of this.watchers.keys()) {
      if (seen.has(key)) continue;
      const [line, seat] = key.split("\u0000") as [string, string];
      const names = this.o.lines.get(line)?.names ?? [];
      if (names.some((n) => n.kind === "seat" && n.name === seat && n.device !== me)) {
        out.push({ line, seat });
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
    const wasLeft = new Set(this.left.map((l) => keyOf(l.line, l.seat)));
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
    // Watchers of a seat newly left out by the cap hear it is not followed.
    for (const l of left) {
      const key = keyOf(l.line, l.seat);
      if (!wasLeft.has(key)) for (const w of this.watchers.get(key) ?? []) this.tellUnknown(key, w);
    }
  }

  /** Whether the cap left `key` out at the last reconcile. */
  private isLeft(key: string): boolean {
    return this.left.some((l) => keyOf(l.line, l.seat) === key);
  }

  /** Tells one watcher its seat is not followed now. */
  private tellUnknown(key: string, w: RemoteWatcher): void {
    try {
      w.unknown();
    } catch (err) {
      this.o.log(`cloud: a watcher of ${key.split("\u0000")[1]} failed: ${(err as Error).message}`);
    }
  }

  /** Tells every watcher of `key` (a state, or that it is not followed). */
  private tellWatchers(key: string, fn: (w: RemoteWatcher) => void): void {
    for (const w of [...(this.watchers.get(key) ?? [])]) {
      try {
        fn(w);
      } catch (err) {
        this.o.log(
          `cloud: a watcher of ${key.split("\u0000")[1]} failed: ${(err as Error).message}`,
        );
      }
    }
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
        state: (o) => {
          if (f.dropped) return;
          this.tellWatchers(key, (w) => w.state(o));
          this.heard(key, f, o.state);
        },
        end: (reason) => this.ended(key, f, reason),
      })
      .then(
        (stop) => {
          this.refused.delete(key);
          if (f.dropped) stop();
          else f.stop = stop;
        },
        (err: Error) => {
          // Dropped meanwhile and followed again since (or not at all): this one is past.
          if (f.dropped && this.followed.get(key) !== f) return;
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
          this.tellWatchers(key, (w) => w.unknown());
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
    this.tellWatchers(key, (w) => w.unknown());
    // Released, or left the line: nothing of it is kept. Offline: kept, to tell only changes.
    if (reason !== "offline") this.told.delete(key);
    // Its slot is free: one left out by the cap is followed now (5.10). Not when offline: then
    // every stream ends, none can open, and step 6 follows again (ready).
    if (reason !== "offline") queueMicrotask(() => this.reconcile());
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
