// Wildcard seats (4.8, decision 0031): a declaration whose name is a prefix, under which this
// device registers a name a message is sent to and starts it as a seat declared with that one
// `start`. Another device only picks the name: the command, directory, permission mode and
// environment are the declaration's; `{seat}` in its prompt is the name, nothing else is.

import { nameListed, type Rules } from "@fluxvita/batolin-protocol/rules.ts";
import {
  type Config,
  type DeclaredSeat,
  type WildcardSeat,
  wildcardMatches,
} from "../protocol/config.ts";
import type { WildcardName, WildcardNames } from "./store/wildcard-names.ts";

/**
 * Whether `rules` let a wildcard seat have `name` (4.8): the names allow it, it is no source's
 * and not the star's hub. Not the exemption a declared seat has: judged as for a new name.
 */
export function rulesAllowName(rules: Rules | null, name: string): boolean {
  if (rules === null) return false;
  if (rules.star !== null && rules.star.hub === name) return false;
  return !rules.sources.has(name) && nameListed(rules, name);
}

/** The wildcard seat of `line` whose prefix `name` matches, or null. */
export function wildcardFor(
  config: Pick<Config, "wildcards">,
  line: string,
  name: string,
): WildcardSeat | null {
  return config.wildcards.find((w) => w.line === line && wildcardMatches(w, name)) ?? null;
}

/** The seat a wildcard seat makes of `name`: declared on_message, its prompt's {seat} the name. */
export function derivedSeat(w: WildcardSeat, name: string): DeclaredSeat {
  return {
    line: w.line,
    name,
    kind: w.kind,
    run: "on_message",
    restart: "transient",
    start: {
      ...w.start,
      prompt: w.start.prompt === null ? null : w.start.prompt.replaceAll("{seat}", name),
    },
    wildcard: { prefix: w.prefix, max_running: w.max_running },
  };
}

/**
 * The seats the recorded names are, under the wildcard seats of `config` (ConfigStore's
 * derived): a name whose wildcard seat is gone, or now under another prefix, is none.
 */
export function derivedSeats(
  config: Config,
  names: readonly WildcardName[],
  /** Whether the line's rules allow the name now (and it is not the star's hub). */
  allowed: (line: string, name: string) => boolean = () => true,
): DeclaredSeat[] {
  const out: DeclaredSeat[] = [];
  for (const n of names) {
    const w = wildcardFor(config, n.line, n.name);
    if (w !== null && w.prefix === n.prefix && allowed(n.line, n.name)) {
      out.push(derivedSeat(w, n.name));
    }
  }
  return out;
}

export interface LocalWildcardsOptions {
  /** The configuration in effect (with its derived seats), or null when it is invalid. */
  config(): Config | null;
  names: Pick<WildcardNames, "add" | "under" | "has" | "touch" | "all" | "remove">;
  /** Whether the seat has a live instance now. */
  running(line: string, name: string): boolean;
  /** Whether anything is queued for the seat (not yet finished). */
  queued(line: string, name: string): boolean;
  /** A name gone here (sweep): on a line on the cloud, unregistered there too. */
  released?(line: string, name: string): void;
  now?: () => number;
  /** Whether a seat of that name is registered here already (seat.register, a claim). */
  isRegistered(line: string, name: string): boolean;
  /**
   * Whether the line's rules allow the name now (4.15 `names`, never a source's), as for any name
   * registered: not the exemption a declared seat has.
   */
  nameAllowed(line: string, name: string): boolean;
  /** Whether the name is the line's star hub (4.15 `star`): never a wildcard seat's. */
  isHub(line: string, name: string): boolean;
  /** A name let go here: its seat retired as seat.unregister does (Callers.retireName). */
  retire?(line: string, name: string): void;
  /** The names changed: the configuration's view asks for its derived seats again. */
  changed(): void;
  log(line: string): void;
}

/**
 * The wildcard seats of this device's lines not on the cloud (4.8): a name a message is sent to,
 * matching one and declared nowhere, is registered under it (up to its max_names), then a seat
 * declared like any other. On a line on the cloud the relay registers it (5.10 name.hold).
 */
/** A wildcard seat as local.status gives it (4.14 `wildcard_seats`). */
export interface WildcardStatus {
  line: string;
  prefix: string;
  kind: string;
  argv: string[];
  cwd: string;
  permission_mode: string | null;
  max_running: number;
  max_names: number;
  /** Its seats with a live instance now. */
  running: number;
  /** The names registered under it. */
  names: string[];
  /** Its prefix's hold on the cloud: local (line not on the cloud), pending, held, refused. */
  hold: "local" | "pending" | "held" | "refused";
  /** The cloud's error code when refused, else null. */
  hold_problem: string | null;
}

/** A wildcard seat's name idle this long goes (4.8: seven days, initial value). */
export const WILDCARD_IDLE_MS = 7 * 24 * 3600_000;
/** How often the names are looked over (gone wildcard seats, idle names). */
export const WILDCARD_SWEEP_MS = 3600_000;

export class LocalWildcards {
  private readonly o: LocalWildcardsOptions;
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: LocalWildcardsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  /** Looks the names over now, then every WILDCARD_SWEEP_MS until stop(). */
  start(): void {
    this.sweepQuietly();
    this.timer = setInterval(() => this.sweepQuietly(), WILDCARD_SWEEP_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private sweepQuietly(): void {
    try {
      this.sweep();
    } catch (err) {
      this.o.log(`wildcard seats: looking the names over failed: ${String(err)}`);
    }
  }

  /**
   * Whether `name` is a wildcard seat's name no longer made a seat (4.8): its wildcard seat gone
   * (or now another prefix's), or the line's rules no longer allowing it. A message to it is
   * refused (not_allowed) until it is let go, never queued for a seat nothing starts.
   */
  withdrawn(line: string, name: string): boolean {
    const config = this.o.config();
    if (config === null || !this.o.names.has(line, name)) return false;
    if (config.seats.some((s) => s.line === line && s.name === name && s.wildcard === undefined)) {
      return false;
    }
    return !this.makes(config, line, name);
  }

  /** Whether `config` makes a seat of the recorded `name` now (derivedSeats's test). */
  private makes(config: Config, line: string, name: string): boolean {
    const n = this.o.names.all().find((x) => x.line === line && x.name === name);
    const w = wildcardFor(config, line, name);
    return (
      n !== undefined &&
      w !== null &&
      w.prefix === n.prefix &&
      this.o.nameAllowed(line, name) &&
      !this.o.isHub(line, name)
    );
  }

  /**
   * The names that go (4.8), once their seat has no instance and nothing queued: those no longer
   * made a seat (their wildcard seat gone, or the rules no longer allowing them), and those with
   * no message for WILDCARD_IDLE_MS. Their seats are retired as seat.unregister's are, so that a
   * later message to the name registers it afresh or is refused: never queued for nothing.
   * Nothing while the configuration is invalid. The names gone.
   */
  sweep(): string[] {
    const config = this.o.config();
    if (config === null) return [];
    const now = this.now();
    const gone: string[] = [];
    for (const n of this.o.names.all()) {
      const withdrawn = !this.makes(config, n.line, n.name);
      const idle = now - n.last_message >= WILDCARD_IDLE_MS;
      if (!withdrawn && !idle) continue;
      if (this.o.running(n.line, n.name) || this.o.queued(n.line, n.name)) continue;
      if (this.o.names.remove(n.line, n.name)) {
        gone.push(n.name);
        this.o.retire?.(n.line, n.name);
        this.o.released?.(n.line, n.name);
        this.o.log(
          `wildcard seat ${n.prefix} on line ${n.line}: ${n.name} unregistered (${withdrawn ? "no longer made a seat" : "idle for seven days"})`,
        );
      }
    }
    if (gone.length > 0) this.o.changed();
    return gone;
  }

  /**
   * The prefix of the wildcard seat `name` falls under on `line` (sessions cannot take such a
   * name, 4.2), or null: none, or the name declared plainly (the plain declaration wins).
   */
  prefixOf(line: string, name: string): string | null {
    const config = this.o.config();
    if (config === null) return null;
    if (
      config.seats.some((s) => s.line === line && s.name === name && !this.o.names.has(line, name))
    ) {
      return null;
    }
    return wildcardFor(config, line, name)?.prefix ?? null;
  }

  /**
   * A message sent to `name` on `line`, which exists nowhere here: registered under its wildcard
   * seat ("claimed"), refused for the rules' names ("not_allowed") or its max_names ("limit"), or
   * null (no wildcard seat for it, a seat of that name registered otherwise, or the
   * configuration invalid).
   */
  claim(line: string, name: string): "claimed" | "not_allowed" | "limit" | null {
    const config = this.o.config();
    if (config === null) return null;
    if (config.seats.some((s) => s.line === line && s.name === name)) return null;
    if (this.o.isRegistered(line, name)) return null;
    const w = wildcardFor(config, line, name);
    if (w === null) return null;
    if (this.o.isHub(line, name) || !this.o.nameAllowed(line, name)) return "not_allowed";
    if (this.o.names.under(line, w.prefix).length >= w.max_names) return "limit";
    if (this.o.names.add(line, name, w.prefix)) {
      this.o.log(`wildcard seat ${w.prefix} on line ${line}: ${name} registered`);
      this.o.changed();
    }
    return "claimed";
  }

  /**
   * The wildcard seats of the configuration in effect, as local.status gives them (4.14); a line
   * on the cloud's hold `pending` until the cloud holds it (`onCloud`). None while invalid.
   */
  status(
    onCloud: (line: string) => boolean,
    /** The prefix's hold on the cloud as last answered (DeclaredHolds); null: not known. */
    holdOf: (
      line: string,
      prefix: string,
    ) => { hold: "pending" | "held" | "refused"; problem: string | null } | null = () => null,
  ): WildcardStatus[] {
    const config = this.o.config();
    if (config === null) return [];
    return config.wildcards.map((w) => {
      const names = this.o.names.under(w.line, w.prefix);
      return {
        line: w.line,
        prefix: w.prefix,
        kind: w.kind,
        argv: [...w.start.argv],
        cwd: w.start.cwd,
        permission_mode: w.start.permission_mode,
        max_running: w.max_running,
        max_names: w.max_names,
        running: names.filter((n) => this.o.running(w.line, n)).length,
        names,
        ...(() => {
          if (!onCloud(w.line)) return { hold: "local" as const, hold_problem: null };
          const h = holdOf(w.line, w.prefix) ?? { hold: "pending" as const, problem: null };
          return { hold: h.hold, hold_problem: h.problem };
        })(),
      };
    });
  }

  /**
   * A line on the cloud whose names changed (5.10 sync.changed): a seat name this device holds
   * there, under one of its wildcard seats and declared nowhere plainly, was registered for it
   * by the relay (name.hold): recorded as that wildcard seat's, so that it is a seat declared and
   * takes what the relay sends it. The names given are this device's on the line.
   */
  adopt(line: string, mine: readonly string[], myPrefixes: readonly string[] = []): void {
    const config = this.o.config();
    if (config === null) return;
    let added = false;
    for (const name of mine) {
      if (this.o.names.has(line, name)) continue;
      if (config.seats.some((s) => s.line === line && s.name === name)) continue;
      if (this.o.isRegistered(line, name)) continue;
      const w = wildcardFor(config, line, name);
      if (w === null) {
        // Under a prefix this device holds, but no wildcard seat of it now (removed since): the
        // name is let go there (5.10 "发给持有前缀下的新名字").
        if (myPrefixes.some((p) => name.length > p.length && name.startsWith(p))) {
          this.o.released?.(line, name);
          this.o.log(`line ${line}: ${name} was registered for a wildcard seat no longer here`);
        }
        continue;
      }
      // Past its max_names here too (hardening: the hub counts them): not taken, let go.
      if (this.o.names.under(line, w.prefix).length >= w.max_names) {
        this.o.released?.(line, name);
        this.o.log(`wildcard seat ${w.prefix} on line ${line}: ${name} is past its max_names`);
        continue;
      }
      if (this.o.names.add(line, name, w.prefix)) {
        added = true;
        this.o.log(`wildcard seat ${w.prefix} on line ${line}: ${name} registered by the hub`);
      }
    }
    if (added) this.o.changed();
  }

  /** A message for `name` on `line`: its idle days start again when it is a wildcard seat's. */
  touch(line: string, name: string): void {
    if (this.o.names.has(line, name)) this.o.names.touch(line, name);
  }
}
