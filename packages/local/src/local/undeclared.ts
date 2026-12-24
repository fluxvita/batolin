// A seat gone from config.json (4.8 "席位从配置里删掉了", decision 0051), by seat.remove or by hand.
//
// - From the moment the configuration without it is adopted, its name is no seat's for others: a
//   message to it is refused, what waits in its queue is not handed over (withdrawn).
// - What runs goes on to the end of its turn, and may still answer as the seat. An instance batolin
//   started is stopped once idle by the launcher; a session a person opened gives the seat up once
//   idle (not while it asks something), and goes on as a session.
// - Then, or at once when nothing runs, the name is let go as seat.unregister does: what was not
//   delivered is given up, its senders told.
// - Declared again meanwhile: as if it had never gone.
// - A seat registered besides (before it was declared), or that a session joined by itself, only
//   loses its declaration, and stays a seat.
//
// Which names were declared is kept in the store: the file may change while no local process runs.
// Nothing is done while config.json has no valid version.

import type { DeclaredName } from "./store/declared-names.ts";

/** How often it is looked at besides (an instance whose end nothing told of; initial value). */
export const UNDECLARED_LOOK_MS = 60_000;

export interface UndeclaredOptions {
  /**
   * The seats of the configuration in effect, those made from a wildcard seat among them (`plain`
   * false); null while it is invalid.
   */
  declared(): { line: string; name: string; plain: boolean }[] | null;
  names: {
    all(): DeclaredName[];
    get(line: string, name: string): DeclaredName | null;
    add(d: DeclaredName): void;
    remove(line: string, name: string): void;
  };
  /** Who registered the seat, as its record says; null: no record, or only its declaration. */
  registeredBy(line: string, name: string): "operator" | "session" | null;
  /** A line being removed from this device, or removed: what is on it goes with it (4.13). */
  removed(line: string): boolean;
  /** A session joined the seat by itself, and has it or comes back to it (4.2). */
  joined(line: string, name: string): boolean;
  /**
   * What is in the seat now: nothing, an instance batolin started (or one about to start), or a
   * session a person opened, idle or not.
   */
  current(line: string, name: string): "none" | "ours" | "idle" | "busy";
  /** The seat stays, as `by` registered it. */
  keep(line: string, name: string, by: "operator" | "session"): void;
  /** The name is let go: its seat retired, its queue given up and the senders told. */
  retire(line: string, name: string): void;
  /** Instances of a seat no longer declared are to be looked at (the launcher stops them). */
  stopIdle(): void;
  log(line: string): void;
}

export class Undeclared {
  private readonly o: UndeclaredOptions;
  private timer: NodeJS.Timeout | null = null;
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
    return was.registered_by ?? (this.o.joined(was.line, was.name) ? "session" : null);
  }

  /** Whether a declared seat would stay without its declaration: registered besides, or joined. */
  stays(line: string, name: string): boolean {
    const registered_by = this.o.registeredBy(line, name);
    return this.keptAs(this.o.names.get(line, name) ?? { line, name, registered_by }) !== null;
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
      if (current === "ours") this.o.stopIdle();
      if (current === "ours" || current === "busy") continue;
      this.o.retire(line, name);
      this.o.names.remove(line, name);
      this.o.log(`seat ${name} on line ${line}: no longer declared, unregistered`);
    }
  }
}
