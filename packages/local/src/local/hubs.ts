// The registrations' connections, each with its parts (hub-parts.ts), and which one a line is asked
// of (decision 0043). What works with a line's names goes on asking one object, of the shape it
// always had; that object asks the hub the line is on. With one registration, as there is still, it
// is that one's own part, nothing in between (#529).
//
// Something put into every part (a callback) goes through `each`: the objects given out have no
// such fields, for one set on them would reach nobody.

import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import type { AccountLink } from "../cloud/account-link.ts";
import type { DeclaredSeats } from "../cloud/declared.ts";
import type { DeclaredHolds } from "../cloud/declared-holds.ts";
import type { Upstream } from "../cloud/deployment.ts";
import type { ExistingSeats } from "../cloud/existing.ts";
import type { LeavingLines } from "../cloud/leaving.ts";
import type { CloudNames, NameLocks } from "../cloud/names.ts";
import type { RemoteFollows } from "../cloud/remote-follow.ts";
import type { RemoteSeatNotices } from "../cloud/remote-notices.ts";
import type { RemoteSeats, StatusReporter } from "../cloud/status-link.ts";
import type { CloudSubs } from "../cloud/subscriptions.ts";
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
export type SubsPort = Pick<
  CloudSubs,
  "isJoined" | "table" | "change" | "unreached" | "forgetSeat"
>;
/** The seats of other devices (hub-parts.ts `remote`). */
export interface RemotePort {
  seats: Pick<RemoteSeats, "isRemote" | "get" | "list">;
  follows: Pick<RemoteFollows, "follow" | "wait" | "latest">;
  notices: Pick<RemoteSeatNotices, "watch" | "reconcile" | "dropped">;
}
export type ReporterPort = Pick<StatusReporter, "changed">;
export type AccountsPort = Pick<AccountLink, "remote" | "onRemoteChanged">;
export type SyncPort = Pick<HubParts["cloudSync"], "pull" | "leave" | "gone" | "agree">;
export type LeavingPort = Pick<LeavingLines, "has" | "add" | "problem">;
export type ConfirmablePort = Pick<HubParts["confirmable"], "count">;
export type WaitingInvitesPort = Pick<HubParts["waitingInvites"], "list" | "openings">;
export type LanInboxPort = Pick<HubParts["lanInbox"], "joinsWaiting" | "inboxRev">;

/** One registration's, as far as they are gone by line. */
export type OneHub = Pick<
  HubParts,
  | "cloudNames"
  | "declaredSeats"
  | "existingSeats"
  | "declaredHolds"
  | "cloudSubs"
  | "outbox"
  | "inbox"
  | "remote"
  | "statusReporter"
  | "accountLink"
> & {
  /** Where its files are: cloud.json, the device key it signs with (registrations.ts). */
  dir: string;
  cloudSync: SyncPort & Pick<HubParts["cloudSync"], "lists">;
  /** Its place (registrations.ts), which its rows in the store are kept under. */
  hub: string;
  cloud: Pick<
    HubParts["cloud"],
    | "deviceId"
    | "status"
    | "upstream"
    | "takesPeople"
    | "takesParts"
    | "request"
    | "connectionId"
    | "start"
    | "stop"
    | "connect"
  >;
  leaving: LeavingPort;
  confirmable: ConfirmablePort & Pick<HubParts["confirmable"], "decided">;
  waitingInvites: WaitingInvitesPort & Pick<HubParts["waitingInvites"], "refresh">;
  lanInbox: LanInboxPort;
};

export class Hubs<H extends OneHub = OneHub> {
  readonly cloudNames: NamesPort;
  readonly declaredSeats: DeclaredSeatsPort;
  readonly existingSeats: ExistingSeatsPort;
  readonly declaredHolds: DeclaredHoldsPort;
  readonly cloudSubs: SubsPort;
  readonly remote: RemotePort;
  readonly statusReporter: ReporterPort;
  readonly accountLink: AccountsPort;
  readonly cloudSync: SyncPort;
  readonly leaving: LeavingPort;
  readonly confirmable: ConfirmablePort;
  readonly waitingInvites: WaitingInvitesPort;
  readonly lanInbox: LanInboxPort;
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
    this.cloudSubs = one?.cloudSubs ?? this.subs();
    this.remote = one?.remote ?? this.others();
    this.statusReporter = one?.statusReporter ?? {
      changed: (o) => this.on(o.line)?.statusReporter.changed(o),
    };
    this.accountLink = one?.accountLink ?? this.accounts();
    this.cloudSync = one?.cloudSync ?? this.sync();
    this.leaving = one?.leaving ?? this.left();
    this.confirmable = one?.confirmable ?? { count: () => this.sum((h) => h.confirmable.count()) };
    this.waitingInvites = one?.waitingInvites ?? {
      list: () => this.all.flatMap((h) => h.waitingInvites.list()),
      openings: () => this.all.flatMap((h) => h.waitingInvites.openings()),
    };
    // inboxRev is looked at for whether it changed: each only grows, and so does their sum.
    this.lanInbox = one?.lanInbox ?? {
      joinsWaiting: () => this.sum((h) => h.lanInbox.joinsWaiting()),
      inboxRev: () => this.sum((h) => h.lanInbox.inboxRev()),
    };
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

  /** What the hub `line` is on is, as a person is told; null: on none. */
  upstreamOn(line: string): Upstream | null {
    return this.on(line)?.cloud.upstream() ?? null;
  }

  /** Whether the hub `line` is on is connected now. */
  connected(line: string): boolean {
    return this.on(line)?.cloud.status().state === "connected";
  }

  /** Whether it said that it takes a person's messages (0042), or quotes and files (0059). */
  takes(line: string, what: "people" | "parts"): boolean {
    const cloud = this.on(line)?.cloud;
    return (what === "people" ? cloud?.takesPeople() : cloud?.takesParts()) === true;
  }

  /** A message of `line` was put out: its hub's are sent. */
  sent(line: string): void {
    void this.on(line)?.outbox.send();
  }

  /** `fn` for every registration: what is put into each of its parts. */
  each(fn: (hub: H) => void): void {
    for (const h of this.all) fn(h);
  }

  /** The registration at `place` (registrations.ts); null: there is none. */
  place(place: string | null): H | null {
    return this.all.find((h) => h.hub === place) ?? null;
  }

  /** Every connection begun; or ended, each whatever becomes of another. */
  start(): void {
    this.each((h) => h.cloud.start());
  }

  stop(): void {
    this.each((h) => h.cloud.stop());
  }

  /** Those known, together; null: of none it is known. */
  private sum(of: (hub: H) => number | null): number | null {
    const known = this.all.map(of).filter((n) => n !== null);
    return known.length === 0 ? null : known.reduce((a, b) => a + b, 0);
  }

  /**
   * The registration whose hub lists `line` for this computer, which has one of its own (5.0): its
   * person may have it take part, or leave it. Null: none, or more than one, of which a name alone
   * says nothing.
   */
  listing(line: string): H | null {
    const all = this.all.filter((h) => h.cloudSync.lists(line));
    return all.length === 1 ? (all[0] as H) : null;
  }

  /** Asks the hub `line` is on. */
  request(
    line: string,
    op: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.at(line).cloud.request(op, params);
  }

  /**
   * The one asked where nothing says which: a person who joins, an account, a new line. With several
   * it is to be named (4.13 `--hub`); until it can be, the first.
   */
  unnamed(): H {
    return this.first;
  }

  /** The one to send a request about `line` to: its connection, and what is signed for it. */
  at(line: string): H {
    const h = this.on(line);
    if (h !== null) return h;
    throw new ProtocolError("not_joined", `this device does not take part in line ${line}`);
  }

  private sync(): SyncPort {
    return {
      pull: async (line) => this.at(line).cloudSync.pull(line),
      leave: async (line) => (await this.on(line)?.cloudSync.leave(line)) === true,
      gone: (line) => this.on(line)?.cloudSync.gone(line),
      agree: (line) => this.listing(line)?.cloudSync.agree(line) === true,
    };
  }

  private left(): LeavingPort {
    return {
      has: (line) => this.all.some((h) => h.leaving.has(line)),
      add: (line) => (this.on(line) ?? this.listing(line) ?? this.at(line)).leaving.add(line),
      problem: () => this.all.map((h) => h.leaving.problem()).find((p) => p !== null) ?? null,
    };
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

  private subs(): SubsPort {
    const on = (line: string) => this.on(line)?.cloudSubs;
    return {
      isJoined: (line) => on(line)?.isJoined(line) === true,
      table: (line) => on(line)?.table(line) ?? [],
      change: async (line, change) => this.at(line).cloudSubs.change(line, change),
      unreached: (line, ...rest) => on(line)?.unreached(line, ...rest) ?? [],
      forgetSeat: (line, seat) => on(line)?.forgetSeat(line, seat),
    };
  }

  private others(): RemotePort {
    const on = (line: string) => this.on(line)?.remote;
    return {
      seats: {
        isRemote: (line, seat) => on(line)?.seats.isRemote(line, seat) === true,
        get: async (line, seat) => this.at(line).remote.seats.get(line, seat),
        list: async (line) => (await on(line)?.seats.list(line)) ?? [],
      },
      follows: {
        follow: async (line, ...rest) => this.at(line).remote.follows.follow(line, ...rest),
        wait: async (line, ...rest) => this.at(line).remote.follows.wait(line, ...rest),
        latest: (line, seat) => on(line)?.follows.latest(line, seat) ?? null,
      },
      notices: {
        watch: (line, ...rest) => this.at(line).remote.notices.watch(line, ...rest),
        reconcile: () => this.each((h) => h.remote.notices.reconcile()),
        dropped: () => this.all.flatMap((h) => h.remote.notices.dropped()),
      },
    };
  }

  /** Every hub's: what the user's other devices there reported, one that is on two twice. */
  private accounts(): AccountsPort {
    return {
      remote: async () => (await Promise.all(this.all.map((h) => h.accountLink.remote()))).flat(),
      onRemoteChanged: (listener) => {
        const offs = this.all.map((h) => h.accountLink.onRemoteChanged(listener));
        return () => {
          for (const off of offs) off();
        };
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
