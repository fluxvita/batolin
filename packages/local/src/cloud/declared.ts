// Seats declared in config.json on the lines this device takes part in on the cloud (5.0 "离线
// 时登记", 5.10 "重连之后的顺序" step 3, as of !204, !211, !213):
//
// - one the control plane has not registered for this device yet is registered; until then it
//   is not_registered: not started, and a session that claimed it cannot send (launcher and
//   msg.publish ask notRegistered(); the launcher shows the last error, lastError());
// - every declared seat this device holds is recorded as declared (cloud_declared), however it
//   came to be held: a declared name is this device's (5.0);
// - one recorded as declared and since removed from config.json is unregistered (its removal
//   is no request, so it could not be answered offline): asked of the cloud whatever the cache
//   says (a name no longer this device's, not_owner, counts as done), unless a seat registered
//   here for the moment now uses the name, which then is no longer the declaration's;
// - the records of a line left go with it.
//
// It runs after the snapshots are pulled at each hello, and again whenever the declarations
// change while connected (each look: cheap when there is nothing to do). A failure is that
// seat's alone (5.10): logged and recorded once in the run log (a `registration` event with the
// cloud's code), then not tried again until a new hello, a change of that seat's declaration,
// or its back-off (FAILED_RETRY_FIRST_MS doubling up to FAILED_RETRY_MAX_MS) is up: a seat the
// cloud refuses does not ask it every look nor fill the run log. Offline stops the round; the
// next hello tries again. Nothing is done while config.json has no valid version: which seats
// are declared is not known then.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { CloudLines } from "../local/store/cloud-lines.ts";
import type { RunEvent } from "../local/store/store.ts";
import type { CloudNames } from "./names.ts";

/** A failed seat is tried again after this at the soonest, doubling, up to the most. */
export const FAILED_RETRY_FIRST_MS = 60_000;
export const FAILED_RETRY_MAX_MS = 60 * 60_000;

export interface DeclaredSeatsOptions {
  names: Pick<CloudNames, "isJoined" | "holds" | "register" | "unregister" | "locks">;
  lines: Pick<CloudLines, "joined" | "declared" | "addDeclared" | "removeDeclared">;
  /** The seats config.json declares, or null when it has no valid version. */
  declared(): { line: string; name: string }[] | null;
  /** Whether a seat registered here (not declared) uses the name: seat.register's. */
  registeredHere(line: string, name: string): boolean;
  /** Writes a run log event (store.appendEvent). */
  record(event: RunEvent): void;
  /** A declared seat's name was unregistered on the cloud (its queued changes go). */
  unregistered?(line: string, name: string): void;
  log(line: string): void;
  now?: () => number;
}

type Action = "register" | "unregister";

/** The last failure of a seat's registration or unregistration, while it stands. */
interface Failure {
  code: string;
  device: string | null;
  /** Not tried again before this (Unix ms). */
  retryAt: number;
  delay: number;
}

export class DeclaredSeats {
  /** A name's registration failed for the first time, and is retried. Set by the local process. */
  retrying: (line: string, seat: string, code: string) => void = () => {};
  /**
   * A seat no longer declared that is not done with here (4.8: its last turn, or whether it stays as
   * registered besides): its name waits. Set by the local process.
   */
  endingHere: (line: string, name: string) => boolean = () => false;
  private readonly o: DeclaredSeatsOptions;
  private readonly now: () => number;
  private running: Promise<void> | null = null;
  private again = false;
  /** By action, line and name. */
  private readonly failures = new Map<string, Failure>();

  constructor(o: DeclaredSeatsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  /** A declared seat on a line on the cloud that is not this device's there yet (5.0). */
  notRegistered(line: string, seat: string): boolean {
    return this.o.names.isJoined(line) && !this.o.names.holds(line, "seat", seat);
  }

  /**
   * The last automatic registration's error for a declared seat (launcher.not_registered's
   * last_error and device, 4.14 as of !213); null when none failed (or not tried yet).
   */
  lastError(line: string, seat: string): { code: string; device: string | null } | null {
    const f = this.failures.get(key("register", line, seat));
    return f === undefined ? null : { code: f.code, device: f.device };
  }

  /**
   * A person starts the seat: its registration, failed before or not tried yet, is tried at once
   * (4.13). Whether the control plane answered: if not (offline), lastError is of an earlier time.
   */
  async tryNow(line: string, seat: string): Promise<boolean> {
    if (!this.notRegistered(line, seat)) return true;
    const k = key("register", line, seat);
    const before = this.failures.get(k);
    if (before !== undefined) before.retryAt = 0;
    await this.reconcile();
    // Each failure is a new entry.
    return !this.notRegistered(line, seat) || this.failures.get(k) !== before;
  }

  /**
   * A new hello: every seat that failed is tried again (after the pulls). The failures are kept
   * (due now), so the same failure on a connection that keeps coming back is not recorded again,
   * and last_error stays until a try says otherwise.
   */
  afterHello(): Promise<void> {
    for (const f of this.failures.values()) f.retryAt = 0;
    return this.reconcile();
  }

  /**
   * Registers and unregisters as the declarations say; one run at a time (asked meanwhile:
   * once more after).
   */
  reconcile(): Promise<void> {
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    // Marked as running before anything is done: a reconcile asked from within a round (a
    // callback, synchronously) finds it running instead of starting another.
    let started!: () => void;
    const gate = new Promise<void>((r) => {
      started = r;
    });
    const run = (async () => {
      await gate;
      try {
        do {
          this.again = false;
          await this.once();
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    this.running = run;
    started();
    return run;
  }

  private async once(): Promise<void> {
    const declared = this.o.declared();
    if (declared === null) return;
    const joined = new Set(this.o.lines.joined());
    const wanted = new Set(declared.map((d) => `${d.line}\0${d.name}`));
    // A failure whose seat's declaration changed (no longer declared, or declared again)
    // stands no more.
    // A failure on a line no longer taken part in stands no more either (left, and maybe
    // joined again later: tried afresh then).
    for (const k of [...this.failures.keys()]) {
      const [action, line, name] = k.split("\0") as [Action, string, string];
      if ((action === "register") !== wanted.has(`${line}\0${name}`) || !joined.has(line)) {
        this.failures.delete(k);
      }
    }
    for (const { line, name } of declared) {
      if (!joined.has(line)) continue;
      if (this.o.names.holds(line, "seat", name)) {
        // A declared name held, however it came to be: the declaration's (5.0).
        this.o.lines.addDeclared(line, name);
        continue;
      }
      if (this.waiting("register", line, name)) continue;
      try {
        // Under the name's lock (shared with seat.register and seat.unregister).
        await this.o.names.locks.run(line, name, async () => {
          if (this.o.names.holds(line, "seat", name)) return;
          await this.o.names.register(line, "seat", name);
        });
        this.o.lines.addDeclared(line, name);
        this.failures.delete(key("register", line, name));
        this.o.log(`cloud: declared seat ${name} registered on line ${line}`);
      } catch (err) {
        if (this.stop(err)) return;
        this.failed("register", line, name, err);
      }
    }
    for (const { line, name } of this.o.lines.declared()) {
      if (wanted.has(`${line}\0${name}`)) continue;
      // A line left: its names went with it on the cloud.
      if (!joined.has(line)) {
        this.o.lines.removeDeclared(line, name);
        continue;
      }
      // Registered here for the moment since the declaration went: the name is that seat's.
      if (this.o.registeredHere(line, name)) {
        this.o.lines.removeDeclared(line, name);
        continue;
      }
      if (this.endingHere(line, name)) continue;
      if (this.waiting("unregister", line, name)) continue;
      try {
        // Under the name's lock: a session's seat.register of it waits, and then asks the cloud
        // (unregistered names are not held). Judged again under the lock: a seat registered
        // here for the moment meanwhile keeps the name. Whatever the cache says (it may be
        // missing or behind): not_owner counts as done.
        const done = await this.o.names.locks.run(line, name, async () => {
          if (this.o.registeredHere(line, name)) return false;
          await this.o.names.unregister(line, "seat", name);
          return true;
        });
        this.o.lines.removeDeclared(line, name);
        if (!done) continue;
        this.o.unregistered?.(line, name);
        this.failures.delete(key("unregister", line, name));
        this.o.log(`cloud: seat ${name} no longer declared, unregistered on line ${line}`);
      } catch (err) {
        if (this.stop(err)) return;
        this.failed("unregister", line, name, err);
      }
    }
  }

  /** Whether a failure of this stands and its back-off is not up. */
  private waiting(action: Action, line: string, name: string): boolean {
    const f = this.failures.get(key(action, line, name));
    return f !== undefined && this.now() < f.retryAt;
  }

  /** Offline: the rest waits for the next connection. */
  private stop(err: unknown): boolean {
    return err instanceof ProtocolError && err.code === "offline";
  }

  /**
   * A declared seat's registration or unregistration failed (5.10 step 3, as of !211, !216):
   * logged, and a `registration` run log event with the action, the cloud's code (and the
   * device, for a name the same user's other device holds), once while the same failure
   * stands. No system notice: the seat has no instance yet, and none is sent later either.
   */
  private failed(action: Action, line: string, name: string, err: unknown): void {
    const code =
      err instanceof ProtocolError
        ? typeof err.extra["cloud_code"] === "string"
          ? err.extra["cloud_code"]
          : err.code
        : "internal";
    const device =
      err instanceof ProtocolError && typeof err.extra["device"] === "string"
        ? err.extra["device"]
        : null;
    const k = key(action, line, name);
    const before = this.failures.get(k);
    const delay =
      before === undefined
        ? FAILED_RETRY_FIRST_MS
        : Math.min(before.delay * 2, FAILED_RETRY_MAX_MS);
    this.failures.set(k, { code, device, retryAt: this.now() + delay, delay });
    if (before === undefined && action === "register") this.retrying(line, name, code);
    if (before !== undefined && before.code === code && before.device === device) return;
    this.o.log(`cloud: ${action} of declared seat ${name} on line ${line} failed: ${String(err)}`);
    this.o.record({
      ts: new Date(this.now()).toISOString(),
      type: "registration",
      line,
      seat: name,
      action,
      reason: code,
      ...(device === null ? {} : { device }),
    });
  }
}

function key(action: Action, line: string, name: string): string {
  return `${action}\0${line}\0${name}`;
}
