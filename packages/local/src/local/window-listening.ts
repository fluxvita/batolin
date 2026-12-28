// A conversation open in a window that waits there for its messages (4.11, 4.14 seat.listen,
// decision 0050). The command it left running in the background has a request open here; when there
// is a message that may wake the seat, the request is answered, the command ends, and the host
// starts a turn in that very window, whose hook takes the messages. Not taken in time, they go as
// they would without it: in a turn of the adapter's own. Delivery asks, at the moment it would push
// (gate); it alone decides what may go, and marks what has gone.

/** How long what woke a window may take to be taken there, and a window to wait again (4.11). */
export const TAKE_IN_MS = 15_000;

/** What ends a wait: messages, or `off`. Null: the connection went, or this process stops. */
export type ListenEnd = "messages" | "off" | null;

/** For Delivery: push now, leave it (looked at again when something changes), or look in `ms`. */
export type Gate = "push" | "leave" | { ms: number };

interface Seat {
  waiting: ((end: ListenEnd) => void) | null;
  /** When it was woken, until its messages are taken or that takes too long. */
  wokenAt: number | null;
  /** Since when it could wait again: its turn's end, or its command's going. */
  freeSince: number | null;
  /** Its window is closed: there is nothing to give a while to. Until a command waits again. */
  closed: boolean;
}

const key = (line: string, seat: string) => `${line}\u0000${seat}`;

export interface WindowListeningOptions {
  /** Whether the seat's conversation has it on (store.windowListens). */
  on: (line: string, seat: string) => boolean;
  /** The seat's command began to wait (States.listening). */
  began: (line: string, seat: string) => void;
  /** Looks at what can go to the seat (Delivery.pushFor). */
  look: (line: string, seat: string) => void;
  /** Whether the process of the window it waited in is gone, by the process table. */
  gone?: (line: string, seat: string) => Promise<boolean>;
  now?: () => number;
  takeInMs?: number;
}

export class WindowListening {
  private readonly o: WindowListeningOptions;
  private readonly seats = new Map<string, Seat>();

  constructor(o: WindowListeningOptions) {
    this.o = o;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private at(line: string, seat: string): Seat {
    const k = key(line, seat);
    let s = this.seats.get(k);
    if (s === undefined) {
      s = { waiting: null, wokenAt: null, freeSince: null, closed: false };
      this.seats.set(k, s);
    }
    return s;
  }

  /** Whether a command of the seat's waits here now. */
  waits(line: string, seat: string): boolean {
    return this.seats.get(key(line, seat))?.waiting != null;
  }

  /**
   * Waits until there is something for the seat: `ended` is told once, with what ended it. One at a
   * time: the caller has looked (waits). Returns what ends it when its connection goes.
   */
  wait(line: string, seat: string, ended: (end: ListenEnd) => void): () => void {
    const s = this.at(line, seat);
    const done = (end: ListenEnd) => {
      if (s.waiting !== done) return;
      s.waiting = null;
      s.freeSince = this.now();
      ended(end);
      // Its connection went: what comes has to be looked at again, once it had time to return.
      if (end === null) this.o.look(line, seat);
    };
    s.waiting = done;
    s.wokenAt = null;
    s.closed = false;
    this.o.began(line, seat);
    this.o.look(line, seat);
    return () => done(null);
  }

  /** Turned off, or the seat is another conversation's: the wait ends with nothing. */
  end(line: string, seat: string): void {
    this.seats.get(key(line, seat))?.waiting?.("off");
    this.seats.delete(key(line, seat));
  }

  /**
   * Something is ready to go to the seat, which is `idle` or not. In a window that waits, the
   * window is woken for it; one that was woken, or has just ended a turn, has a while to take it.
   * `woke`: called when it is woken, which counts as a wake (4.10).
   */
  gate(line: string, seat: string, idle: boolean, woke: () => void): Gate {
    if (!this.o.on(line, seat)) return "push";
    // Never into a turn that runs: its hook took what there was at its start, and another process
    // must not write the same conversation.
    if (!idle) return "leave";
    const s = this.at(line, seat);
    const now = this.now();
    if (s.waiting !== null) {
      s.wokenAt = now;
      woke();
      s.waiting("messages");
      return { ms: this.takeIn };
    }
    // Not known since when (this process has just started): from now.
    s.freeSince ??= now;
    const left = Math.max(s.wokenAt ?? 0, s.freeSince) + this.takeIn - now;
    // A clock set back does not hold it up for longer than that.
    if (left > 0 && left <= this.takeIn && !s.closed) {
      this.lookForWindow(line, seat, s);
      return { ms: left };
    }
    s.wokenAt = null;
    return "push";
  }

  /**
   * Whether the window is there still, looked up beside the while it is given: Delivery cannot
   * wait for the answer with what it is about to push, which could be taken meanwhile.
   */
  private lookForWindow(line: string, seat: string, s: Seat): void {
    void this.o.gone?.(line, seat).then(
      (gone) => {
        if (!gone || s.waiting !== null || this.seats.get(key(line, seat)) !== s) return;
        s.closed = true;
        this.o.look(line, seat);
      },
      () => {},
    );
  }

  private get takeIn(): number {
    return this.o.takeInMs ?? TAKE_IN_MS;
  }

  /** Whether the turn that starts in the seat's window may be given what wakes it, too (4.11). */
  takesTurns(line: string, seat: string): boolean {
    const s = this.seats.get(key(line, seat));
    return s !== undefined && (s.waiting !== null || s.wokenAt !== null) && this.o.on(line, seat);
  }

  /** A turn of the seat's started, its messages taken; or ended. */
  turn(line: string, seat: string, what: "taken" | "ended"): void {
    const s = this.seats.get(key(line, seat));
    if (s === undefined) return;
    if (what === "taken") s.wokenAt = null;
    else s.freeSince = this.now();
  }

  /** This process stops: every wait ends with nothing, its command connects again. */
  stop(): void {
    const all = [...this.seats.values()];
    this.seats.clear();
    for (const s of all) {
      const ended = s.waiting;
      ended?.(null);
    }
  }
}
