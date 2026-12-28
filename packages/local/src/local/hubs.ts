// The registrations' connections, each with its parts (hub-parts.ts), and which one a line is asked
// of (decision 0043). What works with a line's names goes on asking one object, of the shape it
// always had; that object asks the hub the line is on. With one registration, as there is still, it
// is that one's own part, nothing in between. By and by for every part (#529): the names so far.
//
// Something put into every part (a callback) goes through `each`: the objects given out have no
// such fields, for one set on them would reach nobody.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { DeclaredSeats } from "../cloud/declared.ts";
import type { DeclaredHolds } from "../cloud/declared-holds.ts";
import type { ExistingSeats } from "../cloud/existing.ts";
import type { CloudNames, NameLocks } from "../cloud/names.ts";
import type { HubParts } from "./hub-parts.ts";
import type { CloudLines } from "./store/cloud-lines.ts";

export type NamesPort = Pick<
  CloudNames,
  "isJoined" | "holds" | "holderOf" | "named" | "register" | "unregister"
> & { readonly locks: Pick<NameLocks, "run"> };
export type DeclaredSeatsPort = Pick<DeclaredSeats, "notRegistered" | "lastError" | "reconcile">;
export type ExistingSeatsPort = Pick<
  ExistingSeats,
  "pending" | "unanswered" | "source" | "registering"
>;
export type DeclaredHoldsPort = Pick<DeclaredHolds, "state">;

/** One registration's, as far as they are gone by line. */
export type OneHub = Pick<
  HubParts,
  "cloudNames" | "declaredSeats" | "existingSeats" | "declaredHolds"
> & {
  /** Its place (registrations.ts), which its rows in the store are kept under. */
  hub: string;
  cloud: Pick<HubParts["cloud"], "deviceId">;
  leaving: Pick<HubParts["leaving"], "has">;
};

export class Hubs<H extends OneHub = OneHub> {
  readonly cloudNames: NamesPort;
  readonly declaredSeats: DeclaredSeatsPort;
  readonly existingSeats: ExistingSeatsPort;
  readonly declaredHolds: DeclaredHoldsPort;
  private readonly all: readonly H[];
  private readonly first: H;
  private readonly lines: Pick<CloudLines, "hubOf">;
  /** The only one, asked of anything; null: it is gone by line. */
  private readonly only: H | null;

  /** `throughAlways`: tests only, one registration too is gone by line, as several are. */
  constructor(
    all: readonly [H, ...H[]],
    lines: Pick<CloudLines, "hubOf">,
    { throughAlways = false } = {},
  ) {
    this.all = all;
    this.first = all[0];
    this.lines = lines;
    const one = all.length === 1 && !throughAlways ? all[0] : null;
    this.only = one;
    this.cloudNames = one?.cloudNames ?? this.names();
    this.declaredSeats = one?.declaredSeats ?? this.declared();
    this.existingSeats = one?.existingSeats ?? this.existing();
    this.declaredHolds = one?.declaredHolds ?? {
      state: (line, prefix) =>
        this.on(line)?.declaredHolds.state(line, prefix) ?? { hold: "pending", problem: null },
    };
  }

  /**
   * The registration `line` is of: whose line it is; or, off its list already, whose hub has not
   * been told yet that it was left (0035). Null: on none, or on none any more. Never a guess: asked
   * of another, a hub would answer for a line it knows nothing of. One alone is asked of anything.
   */
  on(line: string): H | null {
    if (this.only !== null) return this.only;
    const hub = this.lines.hubOf(line);
    return (
      (hub === null
        ? this.all.find((h) => h.leaving.has(line))
        : this.all.find((h) => h.hub === hub)) ?? null
    );
  }

  /** This device's id where `line` is (each registration has its own); null: none, or not known. */
  deviceIdOn(line: string): string | null {
    return this.on(line)?.cloud.deviceId() ?? null;
  }

  /** `fn` for every registration: what is put into each of its parts. */
  each(fn: (hub: H) => void): void {
    for (const h of this.all) fn(h);
  }

  /** The one to send a request about `line` to. */
  private at(line: string): H {
    const h = this.on(line);
    if (h !== null) return h;
    throw new ProtocolError("not_joined", `this device does not take part in line ${line}`);
  }

  private names(): NamesPort {
    const on = (line: string) => this.on(line)?.cloudNames;
    return {
      isJoined: (line) => on(line)?.isJoined(line) === true,
      holds: (line, kind, name) => on(line)?.holds(line, kind, name) === true,
      holderOf: (line, kind, name) => on(line)?.holderOf(line, kind, name) ?? null,
      named: (line, kind, name) => on(line)?.named(line, kind, name) === true,
      register: async (line, kind, name) => this.at(line).cloudNames.register(line, kind, name),
      unregister: async (line, kind, name) => this.at(line).cloudNames.unregister(line, kind, name),
      // The process's, the same in each: by the line's hub, it would be another once that changes.
      locks: { run: (line, name, fn) => this.first.cloudNames.locks.run(line, name, fn) },
    };
  }

  private declared(): DeclaredSeatsPort {
    return {
      notRegistered: (line, seat) =>
        this.on(line)?.declaredSeats.notRegistered(line, seat) === true,
      lastError: (line, seat) => this.on(line)?.declaredSeats.lastError(line, seat) ?? null,
      reconcile: async () => {
        await Promise.all(this.all.map((h) => h.declaredSeats.reconcile()));
      },
    };
  }

  private existing(): ExistingSeatsPort {
    const on = (line: string) => this.on(line)?.existingSeats;
    return {
      pending: (line, seat) => on(line)?.pending(line, seat) === true,
      unanswered: (line, seat) => on(line)?.unanswered(line, seat) === true,
      source: (line, name) => on(line)?.source(line, name) ?? null,
      registering: () => this.all.flatMap((h) => h.existingSeats.registering()),
    };
  }
}
