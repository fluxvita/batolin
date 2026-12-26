// `turn_ended` (4.14): the turn that took a message a person wrote to a seat here has ended in the
// ordinary way, and the seat did not answer the message. The page says so under it (4.13): that a
// turn ended is all batolin knows, not that anything is done. Which turn is judged as for
// `notify` (finish.ts) and seat.wait's `after`. Nothing is kept of it: a turn that began before
// this process did is passed over, as nobody saw how it went on; one missed does no harm, one
// written wrongly does.

import type { StateView } from "./states.ts";
import type { PersonTurn } from "./store/messaging.ts";
import type { Store } from "./store/store.ts";

export interface EndedTurnsOptions {
  store: Store;
  /** The seat's state now; null without a live instance. */
  view: (line: string, seat: string) => StateView | null;
  /** Whether the host's sessions have a conversation to show (4.14 `transcript`). */
  hasTranscript: (host: string) => boolean;
  /** The clock turns' starts are recorded by (States.clock). */
  now?: () => number;
  log?: (line: string) => void;
}

export class EndedTurns {
  private readonly o: EndedTurnsOptions;
  private readonly now: () => number;
  /** Turns that began before this are not looked at. */
  private readonly from: string;
  /** The messages whose turn is over, written or not: each is judged once. */
  private over = new Set<string>();
  private queued = false;
  private stopped = false;

  constructor(options: EndedTurnsOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.from = new Date(this.now()).toISOString();
  }

  stop(): void {
    this.stopped = true;
  }

  /** The seat's state changed: at once, or a short idle between two turns would be missed. */
  lookAt(line: string, seat: string): void {
    this.look({ line, seat });
  }

  /** Looks at all of them once what runs now is done. */
  soon(): void {
    if (this.queued || this.stopped) return;
    this.queued = true;
    setImmediate(() => {
      this.queued = false;
      this.look(null);
    });
  }

  private look(at: { line: string; seat: string } | null): void {
    if (this.stopped) return;
    const { store } = this.o;
    try {
      const turns = store.messaging.personTurns(this.from, at);
      // Those pruned since are never asked about again.
      if (at === null) {
        const there = new Set(turns.map((t) => t.messageId));
        this.over = new Set([...this.over].filter((id) => there.has(id)));
      }
      const ended = turns.filter((t) => !this.over.has(t.messageId) && this.isOver(t));
      if (ended.length === 0) return;
      store.transaction(() => {
        for (const t of ended) this.write(t);
      });
      for (const t of ended) this.over.add(t.messageId);
    } catch (err) {
      // Busy, full, closed: looked at again with the next change.
      this.o.log?.(`looking at the turns that ended failed: ${String(err)}`);
    }
  }

  /**
   * Whether the turn is over in the ordinary way, in the session that began it. Blocked, by an error
   * or a limit too, is not: it may go on (4.16).
   */
  private isOver(t: PersonTurn): boolean {
    const instance = this.o.store.identities.seat(t.line, t.seat)?.instance ?? null;
    if (instance === null || instance.ended !== null || instance.created > t.started) return false;
    const view = this.o.view(t.line, t.seat);
    return view?.state === "idle" && Date.parse(view.since) >= Date.parse(t.started);
  }

  private write(t: PersonTurn): void {
    const { store } = this.o;
    const instance = store.identities.seat(t.line, t.seat)?.instance;
    const host = instance?.host ?? null;
    if (instance == null || host === null || !this.o.hasTranscript(host)) return;
    if (store.messaging.answeredBy(t.line, t.seat, t.messageId)) return;
    store.appendEvent({
      ts: new Date(this.now()).toISOString(),
      type: "turn_ended",
      line: t.line,
      seat: t.seat,
      subject: `seat.${t.seat}`,
      message_id: t.messageId,
      instance: instance.instance,
    });
  }
}
