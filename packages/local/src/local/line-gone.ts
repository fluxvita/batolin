// A line removed while sessions a person opened were its seats (4.13 "清掉什么", step 2): each goes
// on without a seat, and is told so once, the next time it has to do with batolin: by its hook at
// its next turn's start (inbox.take), by a command it runs (hello `line_removed`), or by the tool
// of a host that has only that (adapter.line_gone). Never woken for it.

import { sameSession } from "./callers.ts";
import type { RecordedSession } from "./store/identities.ts";
import type { Store } from "./store/store.ts";

/** What a session is told, and what to do once that is written to it (true) or could not be. */
export interface LineGoneTold {
  line: string;
  seat: string;
  written(ok: boolean): void;
}

export class LineGone {
  private readonly store: Store;
  private readonly now: () => number;
  /** Being told on a connection now: not on another as well. */
  private readonly telling = new Set<number>();

  constructor(store: Store, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
    // A seat again, wherever: "without a seat" is not so any more. The line's own instance, which
    // is there until the removal clears it, is not that.
    store.identities.onSeatChange((line, seat) => {
      const instance = store.identities.seat(line, seat)?.instance ?? null;
      if (instance === null || instance.ended !== null || instance.host === null) return;
      for (const n of this.notes(instance)) {
        if (n.instance !== instance.seq) store.lineGone.drop(n.id);
      }
    });
  }

  /**
   * `line` is being removed: noted for each session on it that a person opened, before anything of
   * the line is cleared. Called again (a removal gone on with), it adds nothing.
   */
  note(line: string): void {
    const { identities, lineGone } = this.store;
    for (const seat of identities.seatsOf(line)) {
      const i = identities.seat(line, seat)?.instance ?? null;
      if (i === null || i.ended !== null || i.host === null) continue;
      if (identities.launched(i.seq)) continue;
      if (i.sessionId !== null && identities.startedSession(i.host, i.sessionId)) continue;
      lineGone.add(line, seat, i.seq, i, this.now());
    }
  }

  /** What `session`, no seat now, has not been told yet; null when nothing. */
  take(session: RecordedSession | null): LineGoneTold | null {
    if (session === null) return null;
    const n = this.notes(session).find((x) => !x.told && !this.telling.has(x.id));
    if (n === undefined) return null;
    this.telling.add(n.id);
    return {
      line: n.line,
      seat: n.seat,
      written: (ok) => {
        this.telling.delete(n.id);
        if (ok) this.store.lineGone.told(n.id);
      },
    };
  }

  /**
   * By its process, which goes on under another id once cleared; or by its host's id for it, which
   * goes on in another process once closed and resumed. sameSession alone goes by the process
   * whenever both are known.
   */
  private notes(session: RecordedSession) {
    const same = (noted: RecordedSession) =>
      sameSession(noted, session) ||
      (noted.sessionId !== null &&
        noted.sessionId === session.sessionId &&
        noted.host === session.host);
    return this.store.lineGone.of(session, same, this.now());
  }
}
