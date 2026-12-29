// The permission mode a session that is no seat last said it is in (decision 0065): its hook tells
// it with every prompt, as a seat's does. So that it is known when it is to become one whether it
// asks before it runs commands. In memory only, of this computer alone, and for as long as its
// process runs; shown to nobody but by what is decided with it. A session can say what it likes of
// itself: a guardrail.

import type { RecordedSession } from "./store/identities.ts";

/** The sessions kept; past it, the one that spoke longest ago goes. */
export const SESSIONS_KEPT = 200;

export interface SessionModesOptions {
  /** The session as its host's adapter lists it now; null: it does not. */
  listed: (host: string, sessionId: string) => { pid: number | null } | null;
}

export class SessionModes {
  private readonly o: SessionModesOptions;
  private readonly kept = new Map<string, { mode: string; pid: number | null }>();

  constructor(o: SessionModesOptions) {
    this.o = o;
  }

  note(s: RecordedSession, mode: string): void {
    if (s.host === null || s.sessionId === null) return;
    const k = key(s.host, s.sessionId);
    // Put last: the first is the one to go.
    this.kept.delete(k);
    this.kept.set(k, { mode, pid: this.o.listed(s.host, s.sessionId)?.pid ?? s.hostPid });
    const [oldest] = this.kept.keys();
    if (this.kept.size > SESSIONS_KEPT && oldest !== undefined) this.kept.delete(oldest);
  }

  /** Null when not known: it said nothing, is not open now, or was opened again since. */
  of(host: string, sessionId: string): string | null {
    const now = this.o.listed(host, sessionId);
    const said = this.kept.get(key(host, sessionId));
    if (now === null || said === undefined) return null;
    if (now.pid === said.pid) return said.mode;
    this.kept.delete(key(host, sessionId));
    return null;
  }
}

const key = (host: string, sessionId: string) => `${host}\u0000${sessionId}`;
