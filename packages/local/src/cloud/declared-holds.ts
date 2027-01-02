// The prefixes of this device's wildcard seats held on the cloud (5.10 name.hold, 4.8, decision
// 0031): each wildcard seat of a line taken part in is held (its max_names with it) once the
// connection is ready, when a line is joined, and when the configuration changes; one held
// before and since gone from config.json, or whose line was left, is let go (name.unhold).
// What the cloud answered is kept per prefix for local.status and doctor: held, refused with its
// code, or pending (not asked yet, or offline). One run at a time; offline stops it, the next
// hello runs it again.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { HubOp } from "./line-names.ts";

export interface DeclaredHoldsOptions {
  /** A request on the control channel (CloudLink.request): the reply frame. */
  request(op: HubOp, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The lines on the cloud this device takes part in. */
  joined(): readonly string[];
  /** The wildcard seats of config.json, or null when it has no valid version. */
  wildcards(): { line: string; prefix: string; max_names: number }[] | null;
  /** What this device holds, as it recorded (store.cloudHolds). */
  held: {
    all(): { line: string; prefix: string }[];
    add(line: string, prefix: string): void;
    remove(line: string, prefix: string): void;
  };
  log(line: string): void;
}

/** A prefix's hold as local.status gives it (4.14 wildcard_seats `hold`, `hold_problem`). */
export interface HoldState {
  hold: "pending" | "held" | "refused";
  problem: string | null;
}

const key = (line: string, prefix: string) => `${line}\u0000${prefix}`;

/** Thrown inside a run when the cloud cannot be reached: the rest waits for the next hello. */
class Offline extends Error {}

export class DeclaredHolds {
  private readonly o: DeclaredHoldsOptions;
  private readonly states = new Map<string, HoldState & { max: number }>();
  private running: Promise<void> | null = null;
  private again = false;

  constructor(o: DeclaredHoldsOptions) {
    this.o = o;
  }

  /** The hold of `prefix` on `line`, as last answered; pending when not known. */
  state(line: string, prefix: string): HoldState {
    const s = this.states.get(key(line, prefix));
    return s === undefined
      ? { hold: "pending", problem: null }
      : { hold: s.hold, problem: s.problem };
  }

  /** The connection went: what was answered is no longer known to stand. */
  offline(): void {
    this.states.clear();
  }

  /** Holds and lets go as the configuration says; one run at a time (asked meanwhile: again). */
  reconcile(): Promise<void> {
    if (this.running !== null) {
      this.again = true;
      return this.running;
    }
    const run = (async () => {
      try {
        do {
          this.again = false;
          await this.once();
        } while (this.again);
      } catch (err) {
        if (!(err instanceof Offline)) throw err;
      } finally {
        this.running = null;
      }
    })();
    this.running = run;
    return run;
  }

  private async once(): Promise<void> {
    const wildcards = this.o.wildcards();
    // Which wildcard seats there are is not known: nothing held, nothing let go.
    if (wildcards === null) return;
    const joined = new Set(this.o.joined());
    const wanted = wildcards.filter((w) => joined.has(w.line));
    for (const w of wanted) {
      const had = this.states.get(key(w.line, w.prefix));
      if (had !== undefined && had.max === w.max_names && had.hold !== "pending") continue;
      const reply = await this.ask("name.hold", {
        line: w.line,
        prefix: w.prefix,
        max_names: w.max_names,
      });
      if (reply === null) {
        this.o.held.add(w.line, w.prefix);
        this.states.set(key(w.line, w.prefix), { hold: "held", problem: null, max: w.max_names });
        this.o.log(`cloud: wildcard seat ${w.prefix} held on line ${w.line}`);
      } else {
        this.states.set(key(w.line, w.prefix), {
          hold: "refused",
          problem: reply,
          max: w.max_names,
        });
        this.o.log(
          `cloud: wildcard seat ${w.prefix} on line ${w.line}: the hold was refused: ${reply}`,
        );
      }
    }
    const keep = new Set(wanted.map((w) => key(w.line, w.prefix)));
    for (const h of this.o.held.all()) {
      if (keep.has(key(h.line, h.prefix))) continue;
      // A line left lets its holds go on the cloud with its names: only forgotten here.
      if (joined.has(h.line)) await this.ask("name.unhold", { line: h.line, prefix: h.prefix });
      this.o.held.remove(h.line, h.prefix);
      this.states.delete(key(h.line, h.prefix));
      this.o.log(`cloud: wildcard seat ${h.prefix} on line ${h.line} let go`);
    }
  }

  /** The request: null when done, the refusal's code otherwise; Offline when unreachable. */
  private async ask(op: HubOp, params: Record<string, unknown>): Promise<string | null> {
    let reply: Record<string, unknown>;
    try {
      reply = await this.o.request(op, params);
    } catch (err) {
      if (err instanceof ProtocolError && err.code === "offline") throw new Offline();
      throw err;
    }
    if (reply["ok"] === true) return null;
    const error = (reply["error"] ?? {}) as { code?: unknown };
    return typeof error.code === "string" ? error.code : "internal";
  }
}
