// The states of this device's seats on lines on the cloud, reported to the cloud (5.10
// status.report): each change of a seat's state object, while the connection is ready (after
// sync.ready, step 5 of "重连之后的顺序"), and every such seat once each time it becomes ready
// (step 6). Only what other devices are shown goes: state, since, instance, waiting_for (at most
// 256 bytes) and capabilities. Nothing is queued while offline: the report at the next step 6
// carries the state then. The cloud keeps states in memory only (5.10), so this is all it has.

import type { SeatStatus, StatusObject } from "../local/status.ts";
import type { CachedLine } from "../local/store/cloud-lines.ts";

/** The longest waiting_for the cloud takes (5.10 status.report). */
export const REPORT_WAITING_FOR_BYTES = 256;

/** What status.report carries of a state object (5.10). */
export interface StatusReport {
  line: string;
  seat: string;
  state: string;
  since: string;
  instance: string | null;
  waiting_for: string | null;
  capabilities: SeatStatus["capabilities"];
}

/** The cache of the cloud's lines, as far as which seats are this device's. */
export interface OwnedLines {
  joined(): string[];
  get(line: string): Pick<CachedLine, "names"> | null;
}

/** Whether `seat` on `line` is held by `deviceId` (the cache's names, 5.10 sync.pull). */
export function heldHere(
  lines: OwnedLines,
  deviceId: string | null,
  line: string,
  seat: string,
): boolean {
  if (deviceId === null) return false;
  return (lines.get(line)?.names ?? []).some(
    (n) => n.kind === "seat" && n.name === seat && n.device === deviceId,
  );
}

/** The seats on lines on the cloud held by `deviceId`. */
export function seatsHeldHere(
  lines: OwnedLines,
  deviceId: string | null,
): { line: string; seat: string }[] {
  if (deviceId === null) return [];
  return lines
    .joined()
    .flatMap((line) =>
      (lines.get(line)?.names ?? [])
        .filter((n) => n.kind === "seat" && n.device === deviceId)
        .map((n) => ({ line, seat: n.name })),
    );
}

const keyOf = (line: string, seat: string) => `${line}\u0000${seat}`;

/** `text` cut to at most `max` bytes of UTF-8, never inside a character. */
export function cutBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > max) break;
    bytes += n;
    out += ch;
  }
  return out;
}

export interface StatusReporterOptions {
  lines: OwnedLines;
  /** The device the connection is for (cloud.json's device_id), or null. */
  deviceId(): string | null;
  /**
   * A seat's current state object, or null when it has none; given here or later (useStatus:
   * the local process makes its state objects after the cloud link).
   */
  current?(line: string, seat: string): Promise<SeatStatus | null>;
  /**
   * Sends status.report on the control channel: resolves with the reply frame, rejects (offline)
   * when there is no answer.
   */
  send(report: StatusReport): Promise<Record<string, unknown>>;
  log(line: string): void;
}

export class StatusReporter {
  private readonly o: StatusReporterOptions;
  /** Past sync.ready on the current connection (step 5): reports go. */
  private isReady = false;
  /** Per seat: a report in flight, and the latest object to report after it. */
  private readonly flights = new Map<string, { next: SeatStatus | null }>();
  /** Per seat: what was last reported on this connection (a change of nothing reported is none). */
  private readonly reported = new Map<string, string>();
  /** Per seat: how many changes were told (step 6 does not report a state older than one). */
  private readonly changes = new Map<string, number>();
  private current: ((line: string, seat: string) => Promise<SeatStatus | null>) | null;

  constructor(o: StatusReporterOptions) {
    this.o = o;
    this.current = o.current ?? null;
  }

  /** Where the current state objects come from (the local process's Status). */
  useStatus(current: (line: string, seat: string) => Promise<SeatStatus | null>): void {
    this.current = current;
  }

  /** What status.report carries of `s`. */
  report(s: SeatStatus): StatusReport {
    return {
      line: s.line,
      seat: s.seat,
      state: s.state,
      since: s.since,
      // On a line on the cloud the instance carries the control plane's holder (4.14, !227).
      instance: s.instance,
      waiting_for:
        s.waiting_for === null ? null : cutBytes(s.waiting_for, REPORT_WAITING_FOR_BYTES),
      capabilities: s.capabilities,
    };
  }

  /**
   * A state object changed (status.follow's trigger): reported if it is this device's. The
   * trigger does not count a change of since alone; since moves with the state, which does.
   */
  changed(object: StatusObject): void {
    if (!("instance" in object)) return;
    const key = keyOf(object.line, object.seat);
    this.changes.set(key, (this.changes.get(key) ?? 0) + 1);
    if (!this.isReady) return;
    if (!heldHere(this.o.lines, this.o.deviceId(), object.line, object.seat)) return;
    this.enqueue(object);
  }

  /** Step 6: the connection is ready; every seat held here is reported once. */
  async ready(): Promise<void> {
    this.isReady = true;
    // A new connection (or the cloud restarted): every seat again, whatever was reported before.
    this.reported.clear();
    for (const { line, seat } of seatsHeldHere(this.o.lines, this.o.deviceId())) {
      if (!this.isReady || this.current === null) return;
      const key = keyOf(line, seat);
      const told = this.changes.get(key) ?? 0;
      const s = await this.current(line, seat);
      // A change told meanwhile was reported, or is on its way: this object may be older.
      if (s !== null && (this.changes.get(key) ?? 0) === told) this.enqueue(s);
    }
    await this.settled();
  }

  /** The connection is gone: nothing is reported until it is ready again. */
  disconnected(): void {
    this.isReady = false;
  }

  /** The connection's state changed (a CloudLink handler): anything but connected stops reports. */
  state(state: string): void {
    if (state !== "connected") this.disconnected();
  }

  /** The reports in flight settled (tests, and ready()). */
  async settled(): Promise<void> {
    while (this.flights.size > 0) await new Promise((r) => setImmediate(r));
  }

  private enqueue(s: SeatStatus): void {
    const key = keyOf(s.line, s.seat);
    const said = JSON.stringify(this.report(s));
    if (this.reported.get(key) === said) return;
    this.reported.set(key, said);
    const flight = this.flights.get(key);
    if (flight !== undefined) {
      flight.next = s;
      return;
    }
    const f = { next: null as SeatStatus | null };
    this.flights.set(key, f);
    this.fly(key, s, f).catch((err: Error) => {
      this.flights.delete(key);
      this.o.log(`cloud: status.report: ${err.message}`);
    });
  }

  private async fly(key: string, first: SeatStatus, f: { next: SeatStatus | null }): Promise<void> {
    let s: SeatStatus | null = first;
    while (s !== null && this.isReady) {
      // No longer held here (released, moved): nothing more of it.
      if (!heldHere(this.o.lines, this.o.deviceId(), s.line, s.seat)) {
        this.reported.delete(key);
        break;
      }
      const said = JSON.stringify(this.report(s));
      // Not taken (refused, or no answer on a connection still up): the same change goes again.
      if (!(await this.sendOne(s)) && this.reported.get(key) === said) this.reported.delete(key);
      s = f.next;
      f.next = null;
    }
    this.flights.delete(key);
  }

  /** Sends one report; whether the cloud took it. */
  private async sendOne(s: SeatStatus): Promise<boolean> {
    try {
      const reply = await this.o.send(this.report(s));
      if (reply["ok"] === true) return true;
      const error = (reply["error"] ?? {}) as Record<string, unknown>;
      this.o.log(
        `cloud: status.report ${s.seat} on ${s.line} refused: ${String(error["code"] ?? "?")}`,
      );
    } catch (err) {
      // Offline: the report at the next step 6 carries the state then.
      this.o.log(`cloud: status.report ${s.seat} on ${s.line}: ${(err as Error).message}`);
    }
    return false;
  }
}
