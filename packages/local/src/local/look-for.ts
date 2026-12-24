// Asking a host's adapter for one of its sessions (4.14 `look_for`): an adapter that lists only some
// of them (Antigravity's) is asked for the one that joins or registers, and lists it from then on if
// it has it and the caller's process runs that very one. Only a list with it counts: until then the
// session is what its marker alone makes of it.
//
// Also which conversation each process of such a host last ran, by batolin's own hook in it. All of
// it rests on what callers say of themselves: a guardrail.

import type { LookForEvent } from "../adapters/claude-code/link.ts";
import { type RecordedStart, sameStart } from "./process-start.ts";

/** How long a join waits for the list with its session (4.14, initial). */
export const LOOK_WAIT_MS = 3_000;
/** After this many complete lists without it, the adapter does not take it (4.14). */
const DECLINED_LISTS = 2;
/** The most sessions asked for, and processes remembered, at a time; the oldest go first. */
const MAX_KEPT = 256;
/** The most of those that joined before asked for when an adapter attaches (4.14, initial). */
const JOINED_MAX = 200;

interface Asked {
  host: string;
  event: LookForEvent;
  /** One that joined, or registered by its command: its record is written once it is listed. */
  joins: boolean;
  found: boolean;
  missed: number;
  waiters: Set<(found: boolean) => void>;
}

const key = (host: string, sessionId: string) => `${host}\u0000${sessionId}`;

function put<K, V>(map: Map<K, V>, k: K, v: V): void {
  map.delete(k);
  map.set(k, v);
  if (map.size > MAX_KEPT) map.delete(map.keys().next().value as K);
}

export class LookFor {
  private readonly asked = new Map<string, Asked>();
  /** To the adapter's stream; nothing when it is not attached. */
  private readonly emit: (host: string, event: LookForEvent) => void;

  constructor(emit: (host: string, event: LookForEvent) => void) {
    this.emit = emit;
  }

  /** Asks for it, anew also when it was declined before; whether it was listed within `waitMs`. */
  ask(host: string, event: LookForEvent, joins: boolean, waitMs: number): Promise<boolean> {
    const k = key(host, event.session_id);
    const waiters = this.asked.get(k)?.waiters ?? new Set();
    put(this.asked, k, { ...{ host, event, joins, waiters }, found: false, missed: 0 });
    this.emit(host, event);
    if (waitMs <= 0) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (found: boolean) => {
        clearTimeout(timer);
        waiters.delete(done);
        resolve(found);
      };
      const timer = setTimeout(() => done(false), waitMs);
      waiters.add(done);
    });
  }

  /**
   * The adapter attached: asked for what it has not listed yet, and for those that `joined` a seat
   * (4.2), the one seen last first. By their records, so over a restart of this process as well.
   */
  attached(host: string, joined: readonly string[]): void {
    for (const [k, a] of [...this.asked]) {
      if (a.host !== host) continue;
      if (a.found) this.asked.delete(k);
      else {
        a.missed = 0;
        this.emit(host, a.event);
      }
    }
    for (const session_id of joined.slice(0, JOINED_MAX)) {
      if (this.asked.has(key(host, session_id))) continue;
      void this.ask(host, { session_id, by: "joined" }, true, 0);
    }
  }

  /** A list of the host's came; `complete`: it covers the environment these sessions are in. */
  listed(host: string, has: (sessionId: string) => boolean, complete: boolean): void {
    for (const [k, a] of [...this.asked]) {
      if (a.host !== host) continue;
      if (has(a.event.session_id)) {
        a.found = true;
        a.missed = 0;
      } else if (!complete) continue;
      else if (++a.missed >= DECLINED_LISTS) this.asked.delete(k);
      else continue;
      for (const done of [...a.waiters]) done(a.found);
    }
  }

  /** Whether it is not known yet if the adapter has it. */
  pending(host: string, sessionId: string): boolean {
    const a = this.asked.get(key(host, sessionId));
    return a !== undefined && !a.found;
  }

  /** Whether it is listed because it was asked for, by one that joined. */
  foundJoining(host: string, sessionId: string): boolean {
    const a = this.asked.get(key(host, sessionId));
    return a?.found === true && a.joins;
  }
}

/** The conversation each host process last ran, as batolin's hook in it said (4.14). */
export class HookTurns {
  private readonly last = new Map<number, { start: RecordedStart; sessionId: string }>();

  ran(pid: number, start: RecordedStart, sessionId: string): void {
    put(this.last, pid, { start, sessionId });
  }

  /** Null: nothing known of that process (or its pid is another's by now). */
  of(pid: number, start: RecordedStart): string | null {
    const is = this.last.get(pid);
    return is !== undefined && sameStart(is.start, start) ? is.sessionId : null;
  }
}
