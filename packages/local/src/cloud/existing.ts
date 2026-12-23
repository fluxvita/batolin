// Seats a line had here before this device took part in it on the hub (5.0 "参加时已经在的席位", 5.10
// "重连之后的顺序" step 3): claimed by their session's name, registered by themselves or with a
// credential. Nobody registers these there again (the declared ones: declared.ts), so this does,
// after every hello and every join, and at each look while something is left:
//
// - those with a live instance, or messages not finished; an old seat with neither keeps its
//   record here only, and is registered once it has an instance again (by its claim or
//   seat.register), so that names long unused do not take up the shared line's;
// - registered: nothing changes for the session while the holder is 1, as here before; with
//   another (the name was there before and let go) its instance is renewed (process.ts
//   endStaleHolders). Its subscriptions, held back until then, are sent next (subscriptions.ts);
// - refused for good (name_taken, not_allowed): the seat is let go here (letGo: its session
//   told, then the senders of what it had not finished). Any other error: kept, tried again
//   with a back-off; offline: at the next hello, going on where it stopped.
//
// Until its name is in, sending as such a seat, or to it here, is not_registered with pending.
//
// The sources registered here go there too. One is taken only when the line's rules bind it to
// this device (`devices`): refused, it is kept with its credential, can send nothing on the line,
// and is tried again when the rules change (lineChanged), or after the back-off.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { RunEvent } from "../local/store/store.ts";
import type { CloudNames } from "./names.ts";

export const EXISTING_RETRY_FIRST_MS = 5_000;
export const EXISTING_RETRY_MAX_MS = 10 * 60_000;

/** Why a name was refused for good: the code, and the device holding it when it is the user's. */
export interface Refusal {
  code: "name_taken" | "not_allowed";
  device: string | null;
}

export interface ExistingSeatsOptions {
  names: Pick<CloudNames, "isJoined" | "holds" | "register" | "locks">;
  /** The lines this device takes part in there. */
  joined(): string[];
  /** The seats `line` has here. */
  seats(line: string): string[];
  /** The sources registered on `line` here. */
  sources(line: string): string[];
  /** Whether `seat` has a live instance, or messages not finished. */
  inUse(line: string, seat: string): boolean;
  /** Declared in config.json: registered by DeclaredSeats, never let go. */
  declared(line: string, seat: string): boolean;
  /** Calls `listener` with a line whose rules or names there changed (CloudLines). */
  onLineChanged(listener: (line: string) => void): void;
  record(event: RunEvent): void;
  log(line: string): void;
  now?: () => number;
}

/** A name being registered there (4.14 local.status `cloud.registering`). */
export interface Registering {
  line: string;
  kind: "seat" | "source";
  name: string;
  /** What the last try came to; null before any answer. */
  last_error: string | null;
  /** When it is tried again (RFC 3339); null: now, or at the next connection. */
  next_at: string | null;
}

export class ExistingSeats {
  /**
   * Lets a refused seat go here, its session and the senders told; resolves once it has gone.
   * Set by the local process.
   */
  letGo: (line: string, seat: string, why: Refusal) => Promise<void> = async () => {};
  /** A name of `line` was registered there. Set likewise. */
  registered: (line: string) => void = () => {};
  /** A name failed for the first time, and is being retried: told once. Set likewise. */
  retrying: (line: string, seat: string, code: string) => void = () => {};
  private readonly o: ExistingSeatsOptions;
  private readonly now: () => number;
  private running: Promise<void> | null = null;
  private again = false;
  /**
   * Failures but for a seat's refusal, by line and seat (a source's under sourceKey): tried again
   * no sooner than `at`.
   */
  private readonly failures = new Map<string, { code: string; at: number; delay: number }>();
  /** Being let go (told, and waited for a little): not registered again meanwhile. */
  private readonly going = new Set<string>();

  constructor(o: ExistingSeatsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    o.onLineChanged((line) => this.lineChanged(line));
  }

  /** Whether `seat`, in use here, waits for its name on the hub. */
  pending(line: string, seat: string): boolean {
    return (
      this.o.names.isJoined(line) &&
      !this.o.names.holds(line, "seat", seat) &&
      this.o.inUse(line, seat)
    );
  }

  /**
   * As pending, and the hub has not answered for the name yet: a Thread it subscribes to is held
   * until then (Messages), no longer: one that is only retried does not stop it for the others.
   */
  unanswered(line: string, seat: string): boolean {
    const key = `${line}\0${seat}`;
    return !this.failures.has(key) && !this.going.has(key) && this.pending(line, seat);
  }

  /**
   * Whether the source `name` waits for its name there: "pending" while it may come in a moment,
   * "refused" once the hub said no (the line's rules must bind it); null: it may send.
   */
  source(line: string, name: string): "pending" | "refused" | null {
    if (!this.o.names.isJoined(line) || this.o.names.holds(line, "source", name)) return null;
    const code = this.failures.get(sourceKey(line, name))?.code;
    return code === "not_allowed" || code === "name_taken" ? "refused" : "pending";
  }

  /** What is being registered, or retried, on the lines joined; the declared seats not. */
  registering(): Registering[] {
    const out: Registering[] = [];
    const add = (line: string, kind: "seat" | "source", name: string, key: string) => {
      const f = this.failures.get(key);
      out.push({
        line,
        kind,
        name,
        last_error: f?.code ?? null,
        next_at: f === undefined || f.at === 0 ? null : new Date(f.at).toISOString(),
      });
    };
    for (const line of this.o.joined()) {
      for (const seat of this.o.seats(line)) {
        const key = `${line}\0${seat}`;
        if (!this.o.declared(line, seat) && !this.going.has(key) && this.pending(line, seat)) {
          add(line, "seat", seat, key);
        }
      }
      for (const name of this.o.sources(line)) {
        if (this.source(line, name) !== null) add(line, "source", name, sourceKey(line, name));
      }
    }
    return out;
  }

  /** The line's rules or names changed: a source refused may be taken now. */
  private lineChanged(line: string): void {
    for (const name of this.o.sources(line)) {
      const f = this.failures.get(sourceKey(line, name));
      if (f !== undefined) f.at = 0;
    }
  }

  /** A new hello: what failed is tried again. */
  afterHello(): Promise<void> {
    for (const f of this.failures.values()) f.at = 0;
    return this.reconcile();
  }

  /** Registers what is left; one run at a time (asked meanwhile: once more after). */
  reconcile(): Promise<void> {
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.once();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async once(): Promise<void> {
    // A run starts after its caller has gone on, so that `running` is set.
    await Promise.resolve();
    for (const line of this.o.joined()) {
      for (const seat of this.o.seats(line)) {
        const key = `${line}\0${seat}`;
        if (this.o.names.holds(line, "seat", seat) || !this.o.inUse(line, seat)) {
          this.failures.delete(key);
          continue;
        }
        if (this.o.declared(line, seat) || this.going.has(key)) continue;
        const failed = this.failures.get(key);
        if (failed !== undefined && this.now() < failed.at) continue;
        try {
          // Under the name's lock (shared with seat.register, a claim, seat.unregister).
          await this.o.names.locks.run(line, seat, async () => {
            if (this.o.names.holds(line, "seat", seat)) return;
            // Gone while waiting for the lock, or the line left: nothing to register.
            if (!this.o.names.isJoined(line) || !this.o.inUse(line, seat)) return;
            await this.o.names.register(line, "seat", seat);
            this.registered(line);
            this.o.log(`cloud: seat ${seat}, here before, registered on line ${line}`);
          });
          this.failures.delete(key);
        } catch (err) {
          const code = err instanceof ProtocolError ? err.code : "internal";
          if (code === "offline") return;
          const device =
            err instanceof ProtocolError && typeof err.extra["device"] === "string"
              ? err.extra["device"]
              : null;
          if (code === "name_taken" || code === "not_allowed") {
            this.recordRefusal(line, seat, code, device);
            this.failures.delete(key);
            this.going.add(key);
            // Not waited for: the others need not wait for this one's session.
            void this.letGo(line, seat, { code, device })
              .catch((e) => this.o.log(`cloud: letting ${seat} go on ${line}: ${String(e)}`))
              .finally(() => this.going.delete(key));
          } else this.failed(key, line, seat, code, err);
        }
      }
      if (!(await this.sources(line))) return;
    }
  }

  /** Registers `line`'s sources; false when offline. */
  private async sources(line: string): Promise<boolean> {
    for (const name of this.o.sources(line)) {
      const key = sourceKey(line, name);
      if (this.o.names.holds(line, "source", name)) {
        this.failures.delete(key);
        continue;
      }
      const failed = this.failures.get(key);
      if (failed !== undefined && this.now() < failed.at) continue;
      try {
        await this.o.names.locks.run(line, name, async () => {
          if (!this.o.names.isJoined(line) || this.o.names.holds(line, "source", name)) return;
          await this.o.names.register(line, "source", name);
          this.o.log(`cloud: source ${name}, here before, registered on line ${line}`);
        });
        this.failures.delete(key);
      } catch (err) {
        const code = err instanceof ProtocolError ? err.code : "internal";
        if (code === "offline") return false;
        this.failed(key, line, name, code, err, "source");
      }
    }
    return true;
  }

  private failed(
    key: string,
    line: string,
    seat: string,
    code: string,
    err: unknown,
    kind: "seat" | "source" = "seat",
  ): void {
    const before = this.failures.get(key);
    const delay =
      before === undefined
        ? EXISTING_RETRY_FIRST_MS
        : Math.min(before.delay * 2, EXISTING_RETRY_MAX_MS);
    this.failures.set(key, { code, at: this.now() + delay, delay });
    if (before === undefined && kind === "seat") this.retrying(line, seat, code);
    if (before?.code === code) return;
    this.o.log(`cloud: registering ${kind} ${seat} on line ${line} failed: ${String(err)}`);
    this.recordRefusal(line, seat, code, null);
  }

  private recordRefusal(line: string, seat: string, code: string, device: string | null): void {
    this.o.record({
      ts: new Date(this.now()).toISOString(),
      type: "registration",
      line,
      seat,
      action: "register",
      reason: code,
      ...(device === null ? {} : { device }),
    });
  }
}

/** A source's key among the failures: no seat's (a name has no NUL). */
function sourceKey(line: string, name: string): string {
  return `${line}\0source\0${name}`;
}
