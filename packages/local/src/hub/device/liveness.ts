// Whether a device is still there (5.10 "心跳", 5.5): the cloud pings each connection every 30
// seconds and takes it as gone after two pings in a row without a pong; once a device's last
// connection is gone, a grace period (60 seconds) passes before the control plane is told the
// device is lost (its seats become `unknown`). A reconnect within it is not a loss. Timers are
// injected, so tests run on a fake clock.

/** Timers as the cloud uses them. */
export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const REAL_TIMERS: Timers = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

/** 5.10: a ping every 30 seconds; two unanswered in a row and the connection is gone. */
export const PING_INTERVAL_MS = 30_000;
export const PINGS_UNANSWERED = 2;
/** 5.5: how long a device may be gone before it is lost (initial value). */
export const GRACE_MS = 60_000;

/**
 * One connection's heartbeat: `ping` every interval; `gone` once that many pings in a row
 * went unanswered. `pong` answers the latest ping. Stops by itself once gone.
 */
export class Heartbeat {
  private readonly timers: Timers;
  private readonly intervalMs: number;
  private readonly limit: number;
  private readonly ping: () => void;
  private readonly gone: () => void;
  private handle: unknown = null;
  /** Pings sent since the last pong. */
  private unanswered = 0;

  constructor(
    timers: Timers,
    ping: () => void,
    gone: () => void,
    o: { intervalMs?: number; unanswered?: number } = {},
  ) {
    this.timers = timers;
    this.ping = ping;
    this.gone = gone;
    this.intervalMs = o.intervalMs ?? PING_INTERVAL_MS;
    this.limit = o.unanswered ?? PINGS_UNANSWERED;
  }

  start(): void {
    this.stop();
    this.unanswered = 0;
    this.schedule();
  }

  pong(): void {
    this.unanswered = 0;
  }

  stop(): void {
    if (this.handle !== null) this.timers.clearTimeout(this.handle);
    this.handle = null;
  }

  private schedule(): void {
    this.handle = this.timers.setTimeout(() => this.tick(), this.intervalMs);
  }

  private tick(): void {
    this.handle = null;
    if (this.unanswered >= this.limit) {
      this.gone();
      return;
    }
    this.unanswered++;
    this.ping();
    this.schedule();
  }
}

/**
 * Devices gone and not yet lost: `gone(device)` starts the grace period, `back(device)` ends
 * it (no loss); when it runs out, `lost(device)`.
 */
export class Grace {
  private readonly timers: Timers;
  private readonly ms: number;
  private readonly lost: (device: string) => void;
  private readonly pending = new Map<string, unknown>();

  constructor(timers: Timers, lost: (device: string) => void, ms: number = GRACE_MS) {
    this.timers = timers;
    this.lost = lost;
    this.ms = ms;
  }

  gone(device: string): void {
    this.back(device);
    this.pending.set(
      device,
      this.timers.setTimeout(() => {
        this.pending.delete(device);
        this.lost(device);
      }, this.ms),
    );
  }

  back(device: string): void {
    const h = this.pending.get(device);
    if (h === undefined) return;
    this.timers.clearTimeout(h);
    this.pending.delete(device);
  }

  /** Whether the device is within its grace period. */
  waiting(device: string): boolean {
    return this.pending.has(device);
  }

  stop(): void {
    for (const h of this.pending.values()) this.timers.clearTimeout(h);
    this.pending.clear();
  }
}
