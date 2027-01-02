// Following seats on other devices for the local callers (5.10 status.follow, seat.wait without
// after; 4.14): one stream of the cloud per remote seat, shared by every local follower of it
// (a connection may have at most 64 open, 5.10). The cloud gives the current state first and
// each change after; a follower joining an open stream gets the latest state at once. The
// stream's end (released, not_joined, offline when the connection goes) ends every follower
// with that reason; the last follower leaving closes it.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { Upstream } from "./deployment.ts";
import type { HubOp } from "./line-names.ts";
import { type RemoteSeatStatus, remoteObject } from "./status-link.ts";
import type { StreamHandlers } from "./streams.ts";

/** What opens a stream on the control channel (CloudLink.openStream, !228). */
export interface StreamOpener {
  /** What it reaches, as a person is told (CloudLink.upstream); absent: the cloud. */
  upstream?(): Upstream;
  openStream(
    op: HubOp,
    params: Record<string, unknown>,
    handlers: StreamHandlers,
  ): Promise<{ close(): void }>;
}

/** A local follower of a remote seat. */
export interface RemoteListener {
  state(object: RemoteSeatStatus): void;
  /** The cloud's stream ended (its reason, or offline). */
  end(reason: string): void;
}

interface Entry {
  line: string;
  seat: string;
  listeners: Set<RemoteListener>;
  last: RemoteSeatStatus | null;
  opening: Promise<{ close(): void }>;
  handle: { close(): void } | null;
  ended: string | null;
}

export class RemoteFollows {
  private readonly link: StreamOpener;
  private readonly log: (line: string) => void;
  private readonly entries = new Map<string, Entry>();

  constructor(o: { link: StreamOpener; log(line: string): void }) {
    this.link = o.link;
    this.log = o.log;
  }

  /** The latest state of a remote seat followed now, or null (not followed, or none yet). */
  latest(line: string, seat: string): RemoteSeatStatus | null {
    return this.entries.get(`${line}\u0000${seat}`)?.last ?? null;
  }

  /** How many cloud streams are open or opening (tests). */
  get open(): number {
    return this.entries.size;
  }

  /**
   * Follows `seat` on `line` (on another device): `listener` hears its state now and at each
   * change, and the end. Resolves with what stops following. Rejects with ProtocolError: offline
   * when the cloud cannot be reached, or the cloud's refusal (not_found, limit_reached, …).
   */
  async follow(line: string, seat: string, listener: RemoteListener): Promise<() => void> {
    const key = `${line}\u0000${seat}`;
    let entry = this.entries.get(key);
    if (entry === undefined) {
      const fresh: Entry = {
        line,
        seat,
        listeners: new Set(),
        last: null,
        opening: Promise.resolve({ close() {} }),
        handle: null,
        ended: null,
      };
      fresh.opening = this.link.openStream(
        "status.follow",
        { line, seat },
        { onEvent: (f) => this.event(fresh, f), onEnd: (r) => this.ended(key, fresh, r) },
      );
      this.entries.set(key, fresh);
      entry = fresh;
    }
    const e = entry;
    e.listeners.add(listener);
    try {
      e.handle = await e.opening;
    } catch (err) {
      e.listeners.delete(listener);
      if (this.entries.get(key) === e) this.entries.delete(key);
      if (err instanceof ProtocolError && err.code === "offline") {
        throw new ProtocolError(
          "offline",
          `${seat} is not on this device, and ${this.link.upstream?.() ?? "the cloud"} cannot be reached: ${err.message}`,
        );
      }
      throw err;
    }
    if (e.last !== null) listener.state(e.last);
    return () => {
      if (!e.listeners.delete(listener)) return;
      if (e.listeners.size > 0 || e.ended !== null) return;
      if (this.entries.get(key) === e) this.entries.delete(key);
      e.handle?.close();
    };
  }

  /**
   * seat.wait without after on a seat on another device (5.10): until its state is one of
   * `until`; the object then. Rejects with ProtocolError: timeout, offline (the stream ended
   * with it), not_found when the seat is released or no longer visible, or the refusal to follow.
   */
  wait(
    line: string,
    seat: string,
    until: ReadonlySet<string>,
    timeoutMs: number | undefined,
    signal: AbortSignal,
  ): Promise<RemoteSeatStatus> {
    return new Promise((resolve, reject) => {
      let stop: (() => void) | null = null;
      let done = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (f: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        stop?.();
        f();
      };
      const onAbort = () =>
        finish(() => reject(signal.reason ?? new ProtocolError("internal", "aborted")));
      signal.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs !== undefined) {
        timer = setTimeout(
          () =>
            finish(() =>
              reject(
                new ProtocolError("timeout", `${seat} did not reach ${[...until].join(", ")}`),
              ),
            ),
          timeoutMs,
        );
      }
      this.follow(line, seat, {
        state: (o) => {
          if (until.has(o.state)) finish(() => resolve(o));
        },
        end: (reason) =>
          finish(() =>
            reject(
              reason === "offline"
                ? new ProtocolError(
                    "offline",
                    `${seat} is not on this device, and ${this.link.upstream?.() ?? "the cloud"} went`,
                  )
                : new ProtocolError("not_found", `${seat} is no longer there (${reason})`),
            ),
          ),
      }).then(
        (s) => {
          if (done) s();
          else stop = s;
        },
        (err: unknown) => finish(() => reject(err)),
      );
    });
  }

  /** A state from the cloud; one that is not a state is logged, the followers left at the last. */
  private event(e: Entry, f: Record<string, unknown>): void {
    if (f["event"] !== "state") return;
    const status = (f["status"] ?? {}) as Record<string, unknown>;
    const o = remoteObject(e.line, e.seat, status);
    if (typeof o === "string") {
      this.log(`cloud: a state of ${e.seat} on ${e.line} refused: ${o}`);
      return;
    }
    e.last = o;
    for (const l of [...e.listeners]) this.tell(e, () => l.state(o));
  }

  /** One listener's failure does not hold back the others. */
  private tell(e: Entry, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.log(`cloud: a follower of ${e.seat} on ${e.line} failed: ${(err as Error).message}`);
    }
  }

  private ended(key: string, e: Entry, reason: string): void {
    e.ended = reason;
    if (this.entries.get(key) === e) this.entries.delete(key);
    for (const l of [...e.listeners]) this.tell(e, () => l.end(reason));
    e.listeners.clear();
  }
}
