// Sessions recorded for their seats without an adapter serving them (4.14 seat.register by an
// unclaimed session, seat.rebind by pid): the host process recorded with its start time, or only
// the session id. Looked at every RECORDED_CHECK_MS, and when an adapter's list arrives:
//
// - its host's adapter lists the session (by the recorded process, pid and start time both
//   matching; or by the session id when only that was recorded) and no other seat has it: the
//   instance becomes that adapter's (`assigned`, push and confirms its defaults, take kept; the
//   credential and the queue unchanged; a `claimed` run log entry with reason `assigned`);
// - the recorded process is gone, or its pid now is another process's, and no connection is
//   identified as the seat: the instance has exited. What it was handed and has not finished
//   becomes unconfirmed, then the instance ends.
//
// What is recorded comes from the caller (4.2): a guardrail.

import type { AdapterDeclarations } from "./adapter-declarations.ts";
import type { HostSession, HostSessions } from "./host-sessions.ts";
import { sameStart } from "./process-start.ts";
import type { ProcessTable } from "./proctree.ts";
import type { InstanceRecord } from "./store/identities.ts";
import type { Store } from "./store/store.ts";

/** How often recorded sessions are looked at (an initial value, not in config.json). */
export const RECORDED_CHECK_MS = 5_000;

export interface RecordedOptions {
  store: Store;
  hostSessions: HostSessions;
  declarations: AdapterDeclarations;
  snapshots: { current(): Promise<ProcessTable | null>; fresh(): Promise<ProcessTable | null> };
  /** The instance is its adapter's now: its account environment, `assigned`, a new scan set. */
  assign: (line: string, seat: string, instance: InstanceRecord) => void;
  /** Whether a connection is identified as the seat (it lives while one is, 4.14). */
  connected: (line: string, seat: string) => boolean;
  /** The seat's instance ended (the launcher may start it again). */
  ended?: (line: string, seat: string) => void;
  now?: () => number;
  intervalMs?: number;
  log?: (line: string) => void;
}

export class RecordedSessions {
  private readonly o: RecordedOptions;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** One look at a time; a request for another while one runs makes one more after it. */
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;

  constructor(o: RecordedOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  start(): void {
    if (this.timer !== null || this.stopped) return;
    this.timer = setInterval(() => this.check(), this.o.intervalMs ?? RECORDED_CHECK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Looks at the recorded sessions (also when an adapter's list arrived). */
  check(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    this.running = this.look()
      .catch((err: unknown) => this.o.log?.(`checking recorded sessions failed: ${String(err)}`))
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          void this.check();
        }
      });
    return this.running;
  }

  private async look(): Promise<void> {
    // Nothing recorded: no process table is read.
    if (this.o.store.identities.recordedInstances().length === 0) return;
    const table = await this.o.snapshots.current();
    if (this.stopped) return;
    // Read again after the await: what changed meanwhile is seen as it is now.
    const gone: { line: string; seat: string; instance: InstanceRecord }[] = [];
    for (const { line, seat, instance } of this.o.store.identities.recordedInstances()) {
      const listed = this.listed(line, seat, instance, table);
      if (listed !== null) {
        this.handOver(line, seat, instance, listed, table);
        continue;
      }
      if (this.isGone(instance, table)) gone.push({ line, seat, instance });
    }
    if (gone.length === 0) return;
    // A shared snapshot may be older than an instance recorded just now: gone in a fresh one.
    const now = await this.o.snapshots.fresh();
    if (this.stopped) return;
    for (const { line, seat, instance } of this.o.store.identities.recordedInstances()) {
      if (!gone.some((g) => g.instance.seq === instance.seq)) continue;
      if (!this.isGone(instance, now)) continue;
      // A connection identified as the seat (one its session started, outliving it): it lives.
      if (this.o.connected(line, seat)) continue;
      this.exited(line, seat, instance);
    }
  }

  /**
   * Whether the recorded process is gone, or its pid another process's now. Only a recorded
   * process tells; if the table cannot be read, it lives.
   */
  private isGone(instance: InstanceRecord, table: ProcessTable | null): boolean {
    if (instance.hostPid === null || instance.hostStart === null || table === null) return false;
    const running = table.get(instance.hostPid);
    return running === undefined || !sameStart(running.start, instance.hostStart);
  }

  /** Its session as an adapter lists it, with an id and no other seat's; null otherwise. */
  private listed(
    line: string,
    seat: string,
    instance: InstanceRecord,
    table: ProcessTable | null,
  ): HostSession | null {
    let s: HostSession | null;
    if (instance.hostPid !== null) {
      // The same process: its pid listed, and its start time the one recorded.
      const running = table?.get(instance.hostPid);
      if (running === undefined || !sameStart(running.start, instance.hostStart)) return null;
      s = this.o.hostSessions.byPid(instance.hostPid);
    } else if (instance.host !== null && instance.sessionId !== null) {
      s = this.o.hostSessions.bySessionId(instance.host, instance.sessionId);
    } else {
      return null;
    }
    if (s === null || s.sessionId === null) return null;
    // Unclaimed, or matched to this very instance (its recorded session id or pid).
    const c = s.claimed;
    if (c !== null && (c.line !== line || c.seat !== seat || c.instance !== instance.instance)) {
      return null;
    }
    return s;
  }

  private handOver(
    line: string,
    seat: string,
    instance: InstanceRecord,
    s: HostSession,
    table: ProcessTable | null,
  ): void {
    const defaults = this.o.declarations.get(s.host)?.default_capabilities;
    const handed = this.o.store.identities.handToAdapter(instance.seq, {
      host: s.host,
      sessionId: s.sessionId as string,
      hostPid: s.pid,
      // Its process as the table has it now: a reused pid is told apart later (4.2).
      hostStart: s.pid === null ? null : (table?.get(s.pid)?.start ?? null),
      defaults: { push: defaults?.push ?? [], confirms: defaults?.confirms ?? false },
    });
    if (handed === null) return;
    this.o.assign(line, seat, handed);
    this.o.store.appendEvent({
      ts: new Date(this.now()).toISOString(),
      type: "claimed",
      line,
      seat,
      reason: "assigned",
    });
  }

  private exited(line: string, seat: string, instance: InstanceRecord): void {
    this.o.store.messaging.markUnconfirmed({ line, seat, since: instance.created });
    // Ending it changes the seat: its state is computed again (status, $sys.seat).
    this.o.store.identities.endInstance(instance.seq);
    this.o.ended?.(line, seat);
  }
}
