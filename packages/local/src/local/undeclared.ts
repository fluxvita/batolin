// A seat gone from config.json (4.8 "席位从配置里删掉了", decision 0051), by seat.remove or by hand.
//
// - From the moment the configuration without it is adopted, its name is no seat's for others: a
//   message to it is refused, what waits in its queue is not handed over (withdrawn).
// - What runs goes on to the end of its turn, and may still answer as the seat. An instance batolin
//   started is stopped once idle by the launcher; a session a person opened gives the seat up once
//   idle (not while it asks something), and goes on as a session.
// - Then the name is let go as seat.unregister does: what was not delivered is given up, its senders
//   told. At once when a person was asked (seat.remove). Of a file changed by hand nobody was asked:
//   the name and its queue stay for UNDECLARED_KEPT_MS from when it was first seen gone, and that is
//   said meanwhile (local.status `undeclared_seats`).
// - Declared again meanwhile: as if it had never gone. A session that came to the seat since then
//   has it, as one that is not declared.
// - A seat registered besides (before it was declared), or that a session joined by itself, only
//   loses its declaration, and stays a seat.
//
// Which names were declared is kept in the store: the file may change while no local process runs.
// Nothing is done while config.json has no valid version.

import type { DeclaredName } from "./store/declared-names.ts";

/** How often it is looked at besides (an instance whose end nothing told of; initial value). */
export const UNDECLARED_LOOK_MS = 60_000;
/** How long a name taken out by hand keeps its queue (initial value, 4.8). */
export const UNDECLARED_KEPT_MS = 10 * 60_000;

/** A seat gone from config.json by hand, whose name is still here (local.status). */
export interface UndeclaredSeat {
  line: string;
  seat: string;
  /** The messages not finished yet. */
  queued: number;
  /** When its name and its messages go (Unix ms), or as soon as it has stopped after that. */
  drops_at: number;
}

export interface UndeclaredOptions {
  /**
   * The seats of the configuration in effect, those made from a wildcard seat among them (`plain`
   * false); null while it is invalid.
   */
  declared(): { line: string; name: string; plain: boolean }[] | null;
  names: {
    all(): DeclaredName[];
    get(line: string, name: string): DeclaredName | null;
    add(d: Omit<DeclaredName, "gone_at">): void;
    setGone(line: string, name: string, at: number | null): void;
    remove(line: string, name: string): void;
  };
  /** Who registered the seat, as its record says; null: no record, or only its declaration. */
  registeredBy(line: string, name: string): "operator" | "session" | null;
  /** A line being removed from this device, or removed: what is on it goes with it (4.13). */
  removed(line: string): boolean;
  /** A session joined the seat by itself, and has it or comes back to it (4.2). */
  joined(line: string, name: string): boolean;
  /** A session a person opened came to the seat after `since` (Unix ms), and has it. */
  cameSince(line: string, name: string, since: number): boolean;
  queued(line: string, name: string): number;
  /**
   * What is in the seat now: nothing, an instance batolin started (or one about to start), or a
   * session a person opened, idle or not.
   */
  current(line: string, name: string): "none" | "ours" | "idle" | "busy";
  /** The seat stays, as `by` registered it. */
  keep(line: string, name: string, by: "operator" | "session"): void;
  /** The name is let go: its seat retired, its queue given up and the senders told. */
  retire(line: string, name: string): void;
  log(line: string): void;
  now?: () => number;
  /** UNDECLARED_KEPT_MS (tests). */
  keptMs?: number;
}

export class Undeclared {
  private readonly o: UndeclaredOptions;
  private timer: NodeJS.Timeout | null = null;
  /** To the earliest name's time. */
  private due: NodeJS.Timeout | null = null;
  private soon: NodeJS.Immediate | null = null;
  private looking = false;
  private stopped = false;

  constructor(o: UndeclaredOptions) {
    this.o = o;
  }

  start(): void {
    this.look();
    this.timer = setInterval(() => this.look(), UNDECLARED_LOOK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    if (this.soon !== null) clearImmediate(this.soon);
    if (this.due !== null) clearTimeout(this.due);
    this.due = null;
    this.timer = null;
    this.soon = null;
  }

  /** Looks soon: something it goes by changed, perhaps in the middle of a request. */
  lookSoon(): void {
    if (this.stopped || this.soon !== null) return;
    this.soon = setImmediate(() => {
      this.soon = null;
      this.look();
    });
  }

  /**
   * Whether `name` was declared, is so no longer and is on its way out: refused to senders, nothing
   * of its queue handed over.
   */
  withdrawn(line: string, name: string): boolean {
    const was = this.gone(line, name);
    return was !== null && this.keptAs(was) === null;
  }

  /** Whether `name` is no longer declared and what becomes of its seat is not settled yet. */
  pending(line: string, name: string): boolean {
    return this.gone(line, name) !== null;
  }

  private gone(line: string, name: string): DeclaredName | null {
    const was = this.o.names.get(line, name);
    if (was === null || this.o.removed(line)) return null;
    const now = this.o.declared();
    return now === null || now.some((s) => s.line === line && s.name === name) ? null : was;
  }

  /** As whose the seat stays without its declaration; null: it goes. */
  private keptAs(was: DeclaredName): "operator" | "session" | null {
    const { line, name, gone_at } = was;
    if (was.registered_by !== null) return was.registered_by;
    const since = gone_at !== null && gone_at > 0 && this.o.cameSince(line, name, gone_at);
    return since || this.o.joined(line, name) ? "session" : null;
  }

  /** Whether a declared seat would stay without its declaration: registered besides, or joined. */
  stays(line: string, name: string): boolean {
    const registered_by = this.o.registeredBy(line, name);
    return (
      this.keptAs(this.o.names.get(line, name) ?? { line, name, registered_by, gone_at: null }) !==
      null
    );
  }

  /**
   * A person who was asked took the declaration out, or says so of one gone already: its name goes as
   * soon as it has stopped, without the time a change by hand is given.
   */
  release(line: string, name: string): void {
    this.o.names.add({ line, name, registered_by: this.o.registeredBy(line, name) });
    this.o.names.setGone(line, name, 0);
    this.lookSoon();
  }

  /** When a name gone by hand goes (Unix ms); null: it is declared, or goes as soon as it can. */
  dropsAt(line: string, name: string): number | null {
    const was = this.gone(line, name);
    if (was === null || was.gone_at === 0 || this.keptAs(was) !== null) return null;
    return (was.gone_at ?? this.now()) + this.keptMs();
  }

  /** The names gone by hand that are still here (local.status `undeclared_seats`). */
  list(): UndeclaredSeat[] {
    return this.o.names.all().flatMap(({ line, name }) => {
      const drops_at = this.dropsAt(line, name);
      return drops_at === null
        ? []
        : [{ line, seat: name, queued: this.o.queued(line, name), drops_at }];
    });
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  private keptMs(): number {
    return this.o.keptMs ?? UNDECLARED_KEPT_MS;
  }

  /** Remembers what is declared, and carries on with what no longer is. */
  look(): void {
    if (this.stopped || this.looking) return;
    this.looking = true;
    try {
      this.once();
    } catch (err) {
      this.o.log(`seats no longer declared: ${String(err)}`);
    } finally {
      this.looking = false;
    }
  }

  private once(): void {
    const now = this.o.declared();
    if (now === null) return;
    const key = (s: { line: string; name: string }) => `${s.line}\u0000${s.name}`;
    const known = new Map(this.o.names.all().map((d) => [key(d), d]));
    const declared = new Set<string>();
    let next: number | null = null;
    for (const s of now) {
      declared.add(key(s));
      if (!s.plain || known.has(key(s)) || this.o.removed(s.line)) continue;
      const { line, name } = s;
      this.o.names.add({ line, name, registered_by: this.o.registeredBy(line, name) });
    }
    for (const was of known.values()) {
      const { line, name } = was;
      if (declared.has(key(was))) {
        // A wildcard seat makes it now: that one's to keep (4.8).
        if (!now.some((s) => s.plain && key(s) === key(was))) this.o.names.remove(line, name);
        else if (was.gone_at !== null) this.o.names.setGone(line, name, null);
        continue;
      }
      // Its line's removal takes the record too.
      if (this.o.removed(line)) continue;
      const by = this.keptAs(was);
      if (by !== null) {
        this.o.keep(line, name, by);
        this.o.names.remove(line, name);
        this.o.log(`seat ${name} on line ${line}: no longer declared, still registered`);
        continue;
      }
      const current = this.o.current(line, name);
      const at = this.now();
      let since = was.gone_at;
      // Seen for the first time; or the clock was put back since, and it is not to wait longer.
      if (since === null || since > at) {
        this.o.names.setGone(line, name, at);
        since = at;
      }
      const left = since === 0 ? 0 : since + this.keptMs() - at;
      if (left > 0) {
        next = Math.min(next ?? left, left);
        continue;
      }
      if (current === "ours" || current === "busy") continue;
      this.o.retire(line, name);
      this.o.names.remove(line, name);
      this.o.log(`seat ${name} on line ${line}: no longer declared, unregistered`);
    }
    if (this.due !== null) clearTimeout(this.due);
    this.due = next === null ? null : setTimeout(() => this.look(), next + 1);
    this.due?.unref();
  }
}
