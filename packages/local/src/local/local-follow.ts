// local.follow (4.14, decision record 0034): the local process's status pushed to an operator,
// for batolin ui. The first event is local.status's whole reply; after it an event carries only
// the top-level fields that changed of those with a source of change (FOLLOWED_FIELDS), sent from
// where they change (touch()), never by polling, several changes within MERGE_MS merged into one.
// resident_processes is read only when asked (it reads host processes' environments): not pushed.
//
// touch() is cheap and may be called for anything that might have changed one of them: the status
// is built again once per MERGE_MS and compared field by field, so a touch that changed nothing
// sends nothing.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { RequestContext, Stream, StreamHandler } from "./connections.ts";

/** The top-level fields of local.status pushed when they change (4.14 local.follow). */
export const FOLLOWED_FIELDS = [
  "user",
  "cloud",
  "adapters",
  "builtin_adapters",
  "accounts",
  "remote_accounts",
  "paused_accounts",
  "wildcard_seats",
  "current_line",
  "for_you",
  "notices",
  "invites",
  "openings",
  "ending_lines",
  "left_lines",
  "hours",
] as const;

/** Changes within this long go out as one event (4.14, initial value). */
export const MERGE_MS = 250;

export interface LocalFollowOptions {
  /**
   * local.status's reply for an operator; `resident` false leaves out resident_processes (read
   * only when asked).
   */
  status(resident: boolean): Promise<Record<string, unknown>>;
  timers?: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
  log?(line: string): void;
}

interface Follower {
  stream: Stream;
  /** What it was last given of each followed field, as JSON. */
  last: Map<string, string>;
}

export class LocalFollow {
  private readonly o: LocalFollowOptions;
  private readonly timers: NonNullable<LocalFollowOptions["timers"]>;
  private readonly followers = new Set<Follower>();
  private timer: unknown = null;
  /** A look is under way; another touch meanwhile looks again after it. */
  private looking = false;
  private again = false;

  constructor(o: LocalFollowOptions) {
    this.o = o;
    this.timers = o.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
  }

  streams(): [string, StreamHandler][] {
    return [["local.follow", { policy: "lossy", open: (ctx, stream) => this.open(ctx, stream) }]];
  }

  /** Something one of the followed fields comes from may have changed: looked at within MERGE_MS. */
  touch(): void {
    if (this.followers.size === 0 || this.timer !== null) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.look();
    }, MERGE_MS);
  }

  private open(ctx: RequestContext, stream: Stream): unknown {
    if (ctx.caller.kind !== "operator") {
      throw new ProtocolError("not_allowed", "local.follow is an operator's");
    }
    const f: Follower = { stream, last: new Map() };
    stream.onClose(() => this.followers.delete(f));
    void this.o
      .status(true)
      .then((status) => {
        if (stream.closed) return;
        for (const k of FOLLOWED_FIELDS) f.last.set(k, JSON.stringify(status[k] ?? null));
        this.followers.add(f);
        stream.emit("status", { status });
      })
      .catch((err: unknown) => {
        this.o.log?.(`local.follow: ${String(err)}`);
        stream.end("internal");
      });
    return null;
  }

  /** Builds the status once and gives each follower the fields that changed for it. */
  private async look(): Promise<void> {
    if (this.looking) {
      this.again = true;
      return;
    }
    this.looking = true;
    try {
      const status = await this.o.status(false);
      for (const f of this.followers) {
        const changed: Record<string, unknown> = {};
        for (const k of FOLLOWED_FIELDS) {
          const now = JSON.stringify(status[k] ?? null);
          if (f.last.get(k) === now) continue;
          f.last.set(k, now);
          changed[k] = status[k] ?? null;
        }
        if (Object.keys(changed).length > 0) f.stream.emit("status", { status: changed });
      }
    } catch (err) {
      this.o.log?.(`local.follow: ${String(err)}`);
    } finally {
      this.looking = false;
      if (this.again) {
        this.again = false;
        this.touch();
      }
    }
  }
}

/**
 * A signal that something local.follow follows may have changed, for the parts made before the
 * local process (the cloud link's state, the decision inbox's counts): they touch it, the
 * process's LocalFollow listens.
 */
export class ChangeSignal {
  private readonly listeners = new Set<() => void>();

  on(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  touch(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {
        // A listener's failure is not the signal's.
      }
    }
  }
}
