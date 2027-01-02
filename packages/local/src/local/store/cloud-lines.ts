// The store's cache of the cloud's lines (migration CLOUD_LINES; 5.0, 5.5, 5.10 sync.pull):
// which lines this device takes part in, and the snapshot of each it last pulled. The cloud's
// copy is the authority; this one is what the device works by while it cannot reach the cloud.

import type { DatabaseSync } from "node:sqlite";
import { canonicalize } from "../../hub/proposals/jcs.ts";
import { AskedLines } from "./asked-lines.ts";
import { LINE_NOT_DESCRIBED, type LineDescription, LineDescriptions } from "./line-descriptions.ts";

/** A name in a line (5.10 sync.pull `names`), as checked when pulled. */
export interface CachedName {
  kind: "seat" | "source";
  name: string;
  /** The device holding it; null when it is another user's (6.2: not told which device). */
  device: string | null;
  holder: number;
  /** The stable identifier of the user it belongs to (5.10); absent from older clouds. */
  user?: string;
}
/** A prefix held on a line (5.10 sync.pull `holds`, name.hold), as checked when pulled. */
export interface CachedHold {
  prefix: string;
  /** The device holding it; null when it is another user's (6.2: not told which device). */
  device: string | null;
  user?: string;
}

/** A subscription (5.10 sync.pull `subscriptions`), as checked when pulled. */
export interface CachedSubscription {
  seat: string;
  subject: string;
  fallback: boolean;
  /** From the rules (4.15), as the control plane says (as of !223). */
  static: boolean;
}

/** A message out for the relay (5.3 "本机待发出"). */
/** Why messages left the outbox unsent (onOutboxDropped): the run log's not_sent reason. */
export type OutboxDropped = "left_cloud" | "left_line";

export interface OutboxItem {
  messageId: string;
  line: string;
  ts: string;
  /** Sends the relay could not take for now (an error reply, no reply on a connection kept). */
  attempts: number;
  /** Not sent again before this (Unix ms); 0: at once. */
  nextAt: number;
}

/** A subscription change (sub.add, sub.remove) for the cloud, as queued (5.0). */
export interface SubChange {
  action: "add" | "remove";
  seat: string;
  subject: string;
  /** sub.add's; false for a remove. */
  fallback: boolean;
}

/** A queued change and where it is in the queue. */
export interface QueuedSubChange extends SubChange {
  seq: number;
  line: string;
}

/** A collaborator on a cloud line (5.10 sync.pull `collaborators`, 6.1): `name` shown to people. */
export interface CachedCollaborator {
  user: string;
  name: string;
  prefix: string;
}

/** Whose a cloud line is, as this device was told (5.10 sync.pull `view`, `owner`). */
export type LineView = "owner" | "collaborator";

/** A line's name and description on the hub (0058): set at least once, so with when. */
export type HubDescription = LineDescription & { at: string };

/** A line's snapshot as pulled whole (its pages put together). */
export interface PulledSnapshot {
  line: string;
  /** The cloud's version, compared only for equality. */
  version: unknown;
  retention_days: number;
  /** The rules as text (the 4.15 document the cloud sent, as JSON). */
  rulesText: string;
  /** Whether those rules can be read (null), or why not: they are then not adopted (4.15). */
  rulesProblem: string | null;
  /** The cloud's rules version (5.10 `rules_version`); null when it gave none. */
  rulesVersion?: string | null;
  names: CachedName[];
  subscriptions: CachedSubscription[];
  /** 5.10 `view`, `owner`, `collaborators`; absent (null, empty) from a cloud before them. */
  view?: LineView | null;
  owner?: string | null;
  collaborators?: CachedCollaborator[];
  /** 5.10 `holds`: the prefixes held on the line; absent (none) from a cloud before them. */
  holds?: CachedHold[];
  /** 5.10 `title`, `about`, `described` (0058); null: none, or a hub before them. */
  described?: HubDescription | null;
  /**
   * Reads this device's rules file for the line as it is now (its text, or null when there is
   * none or it cannot be read): called only when the draft has no base yet and the view is not a
   * collaborator's.
   */
  draftText?: () => string | null;
}

/** The rules part of a cached line (what the rules store reads, without names). */
export interface CloudLineRules {
  goodRulesText: string | null;
  goodAt: number | null;
  rulesProblem: string | null;
  pulledAt: number | null;
  /** Whose view of the rules they are (5.10 `view`): a collaborator's has absent keys unseen. */
  view?: LineView | null;
  /** Of the rules on the hub now, and those this device's draft was made from (4.14 rules.pull). */
  rulesVersion?: string | null;
  draftBase?: string | null;
}

/** A line taken part in, with what was last pulled of it (null fields: not pulled yet). */
export interface CachedLine {
  line: string;
  version: unknown | null;
  retentionDays: number | null;
  /** The latest rules the cloud sent. */
  rulesText: string | null;
  /** The latest rules that could be read, and their version: what is in effect. */
  goodRulesText: string | null;
  goodVersion: unknown | null;
  /** When the rules in effect were adopted (Unix ms): first pulled with that text. */
  goodAt: number | null;
  /** Why the latest rules could not be read; null when they could. */
  rulesProblem: string | null;
  names: CachedName[];
  subscriptions: CachedSubscription[];
  /** When it was last pulled (Unix ms), or null. */
  pulledAt: number | null;
  /** The cloud's rules version of the latest pull (5.10), or null. */
  rulesVersion: string | null;
  /** The rules version the draft was pulled from (4.14 rules.pull), or null. */
  draftBase: string | null;
  /** The rules last submitted (4.14 rules.push), as canonical JSON, or null. */
  draftPushed: string | null;
  /** Whose the line is (5.10): null until pulled from a cloud that says. */
  view: LineView | null;
  owner: string | null;
  collaborators: CachedCollaborator[];
  /** The prefixes held on the line (5.10 name.hold), as last pulled; absent: none. */
  holds?: CachedHold[];
}

interface Row {
  line: string;
  version: string | null;
  retention_days: number | null;
  rules_text: string | null;
  good_rules_text: string | null;
  good_version: string | null;
  good_at: number | null;
  rules_problem: string | null;
  names: string;
  subscriptions: string;
  pulled_at: number | null;
  rules_version: string | null;
  draft_base: string | null;
  draft_pushed: string | null;
  view: string | null;
  owner: string | null;
  collaborators: string;
  holds: string;
}

/** The tables with a `hub`: what is one registration's, and goes with it. cloud_holds is let go. */
const OF_A_HUB = [
  ...["cloud_declared", "cloud_sub_queue", "cloud_outbox", "former_lines"],
  "cloud_lines",
] as const;

export class CloudLines {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  /** The registration this is the view of (`of`); null: the cache of them all. */
  private readonly hub: string | null = null;
  /** One for all the views. */
  private readonly live = {
    /** Moves on with every write: readers keep what they derived while it stands. */
    rev: 0,
    /** The lines taken part in, as last read, by view (none: read again). */
    joined: new Map<string | null, Set<string>>(),
    /** Numbers the pulls in the order they begin (in memory: overlays do not outlive the process). */
    pulls: 0,
    /** By registration, whether a message is out for its relay now (`sending`). */
    sending: new Map<string, (messageId: string) => boolean>(),
    /**
     * Taken part in with the cloud or hub before (claim), and not heard of from this one yet: whether
     * they still are, and who else is there, is not known. In memory alone.
     * By registration: the word of one says nothing of what another has not said.
     */
    unheard: new Map<string, Set<string>>(),
  };
  /** By line, the number of the pull whose snapshot is cached. */
  private readonly landed = new Map<string, number>();
  private readonly listeners = new Set<(line: string) => void>();
  private readonly goneListeners = new Set<(line: string, gone: CachedSubscription[]) => void>();
  private readonly describedListeners = new Set<
    (line: string, was: LineDescription, is: LineDescription) => void
  >();
  private readonly droppedListeners = new Set<
    (messageIds: readonly string[], why: OutboxDropped) => void
  >();

  /** What its person agreed to take part in, on this computer (asked-lines.ts). */
  readonly asked: AskedLines;

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
    this.asked = new AskedLines(db, now);
  }

  /**
   * The cache of one registration (decision 0043): of its lines only, whatever another hub says of a
   * line of the same name, and what it forgets or takes in is its own. It shares everything else,
   * listeners too, with the cache of them all, which reads across them and writes as the first.
   * What changes is in `live`, one for them all: a field set on a view would be that view's alone.
   */
  of(hub: string): CloudLines {
    return Object.create(this, { hub: { value: hub } }) as CloudLines;
  }

  /** The registration written as. */
  private get writes(): string {
    return this.hub ?? "";
  }

  /** Whether `line` is another registration's than the one this is the view of. */
  private anothers(line: string): boolean {
    return this.hub !== null && (this.hubOf(line) ?? this.hub) !== this.hub;
  }

  /** Whose what is kept for `line` now is: its hub's; of a line on none, this view's. */
  private hubFor(line: string): string {
    return this.hub ?? this.hubOf(line) ?? "";
  }

  /** The registration whose line `line` is; null: on none. */
  hubOf(line: string): string | null {
    const row = this.db.prepare("SELECT hub FROM cloud_lines WHERE line = ?").get(line) as
      | { hub: string }
      | undefined;
    return row?.hub ?? null;
  }

  /**
   * Calls `listener` with a line whose cache changed (pulled, joined, left, forgotten), after
   * the change. Returns the function that removes it.
   */
  onLineChanged(listener: (line: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Called after a pull with the dynamic subscriptions the line's previous snapshot had and this
   * one does not, whatever took them away (a rule change on the cloud, 5.10 line.rules, or this
   * device's own sub.remove): the listener tells which. Not for the first pull of a line.
   */
  onSubscriptionsGone(listener: (line: string, gone: CachedSubscription[]) => void): () => void {
    this.goneListeners.add(listener);
    return () => this.goneListeners.delete(listener);
  }

  /**
   * Calls `listener` with the messages taken out of the outbox unsent, and why: the cache was
   * forgotten (cloud.json gone, or naming another cloud or device: left_cloud), or their line is
   * no longer taken part in (a leave, the hub's word: left_line). Their senders are told.
   */
  onOutboxDropped(
    listener: (messageIds: readonly string[], why: OutboxDropped) => void,
  ): () => void {
    this.droppedListeners.add(listener);
    return () => this.droppedListeners.delete(listener);
  }

  /**
   * Whether a message is out for the relay now, its answer awaited (CloudOutbox.sending): a line
   * left meanwhile does not take it out, its answer does (0035).
   * Each registration's outbox says it of its own; asked here, whichever view asks, of them all: a
   * message taken for unsent while its hub may have it is the worse mistake.
   */
  get sending(): (messageId: string) => boolean {
    return (id) => [...this.live.sending.values()].some((is) => is(id));
  }

  set sending(is: (messageId: string) => boolean) {
    this.live.sending.set(this.writes, is);
  }

  private dropped(ids: readonly string[], why: OutboxDropped = "left_cloud"): void {
    if (ids.length === 0) return;
    for (const l of this.droppedListeners) {
      try {
        l(ids, why);
      } catch {
        // A listener's failure is not the store's.
      }
    }
  }

  private tell(lines: Iterable<string>): void {
    for (const line of lines) {
      for (const l of this.listeners) {
        try {
          l(line);
        } catch {
          // A listener's failure is not the store's.
        }
      }
    }
  }

  /** A number that changes whenever anything cached changes (only this store writes it). */
  revision(): number {
    return this.live.rev;
  }

  private changed(): void {
    this.live.rev++;
    this.live.joined.clear();
  }

  /**
   * A pull begins: its number, greater than any before. Taken before its first request, so a
   * change the cloud answered before it is in its snapshot.
   */
  beginPull(): number {
    return ++this.live.pulls;
  }

  /** The number of the last pull begun: a change the cloud answers now is in later ones only. */
  lastPullBegun(): number {
    return this.live.pulls;
  }

  /**
   * Whether `line`'s cached snapshot is from a pull begun after `mark` (lastPullBegun() when a
   * change was answered): it then shows that change, or what replaced it, and an overlay kept
   * for the change can go. A pull begun earlier that lands late does not count.
   */
  pulledSince(line: string, mark: number): boolean {
    return (this.landed.get(line) ?? 0) > mark;
  }

  /**
   * Calls `listener` when a pull shows another name or description than the last one did (0058):
   * changed on another device. Not for the first pull of a line.
   */
  onDescribed(
    listener: (line: string, was: LineDescription, is: LineDescription) => void,
  ): () => void {
    this.describedListeners.add(listener);
    return () => this.describedListeners.delete(listener);
  }

  /** The line's name and description on the hub, as last known; null: none, or not on the hub. */
  describedOf(line: string): HubDescription | null {
    if (this.anothers(line)) return null;
    const r = this.db.prepare("SELECT described FROM cloud_lines WHERE line = ?").get(line) as
      | { described: string | null }
      | undefined;
    return r?.described == null ? null : (JSON.parse(r.described) as HubDescription);
  }

  /** The hub has these as the line's now. Kept beside too, for when the line is left (0058). */
  setDescribed(line: string, d: HubDescription): void {
    if (this.anothers(line)) return;
    const done = this.db
      .prepare("UPDATE cloud_lines SET described = ? WHERE line = ?")
      .run(JSON.stringify(d), line);
    if (Number(done.changes) > 0) new LineDescriptions(this.db).set(line, d);
  }

  /** The rules part of `line`'s cache, read alone (no names, no subscriptions); or null. */
  rulesOf(line: string): CloudLineRules | null {
    if (this.anothers(line)) return null;
    const r = this.db
      .prepare(
        `SELECT good_rules_text, good_at, rules_problem, pulled_at, view, rules_version, draft_base
         FROM cloud_lines WHERE line = ?`,
      )
      .get(line) as
      | {
          good_rules_text: string | null;
          good_at: number | null;
          rules_problem: string | null;
          pulled_at: number | null;
          view: string | null;
          rules_version: string | null;
          draft_base: string | null;
        }
      | undefined;
    if (r === undefined) return null;
    return {
      goodRulesText: r.good_rules_text,
      goodAt: r.good_at,
      rulesProblem: r.rules_problem,
      pulledAt: r.pulled_at,
      view: r.view === "owner" || r.view === "collaborator" ? r.view : null,
      rulesVersion: r.rules_version,
      draftBase: r.draft_base,
    };
  }

  /**
   * Called with the lines about to be no longer taken part in (left, another hub joined, the hub
   * forgotten), while their cache and queue are still there.
   */
  beforeLeft: (lines: readonly string[]) => void = () => {};

  /**
   * Whether a line of this name is here, one of this computer's own (5.0: a seat or a source, a
   * message that waits, its directory, a seat declared). Set by the local process.
   */
  lineHere: (line: string, hub: string) => boolean = () => false;

  /** What the hub this is the cache of is known by (claim); null: never claimed. */
  link(): string | null {
    const r = this.db.prepare("SELECT origin FROM cloud_owners WHERE hub = ?").get(this.writes) as
      | { origin: string }
      | undefined;
    return r?.origin ?? null;
  }

  /**
   * Of the hub's list, the lines to take part in: those that are already, those whose name is not
   * here, and of the rest what the person of this computer agreed to. `refused`: the others that
   * were not on its list before.
   */
  ofList(lines: readonly string[]): { taken: string[]; refused: string[] } {
    const link = this.link();
    const its = new Set(this.of(this.writes).joined());
    const not = lines.filter(
      (l) =>
        !its.has(l) &&
        this.lineHere(l, this.writes) &&
        (link === null || !this.asked.agreed(link, l)),
    );
    const refused = link === null ? not : this.asked.refuse(link, not);
    const taken = lines.filter((l) => !not.includes(l));
    if (link !== null) {
      const given = taken.filter((l) => !its.has(l) && !this.asked.agreed(link, l));
      if (given.length > 0) this.asked.given(link, given);
    }
    return { taken, refused };
  }

  /** The device whose cache this is (claim), or null. */
  ownerDevice(): string | null {
    const r = this.db
      .prepare("SELECT device_id FROM cloud_owners WHERE hub = ?")
      .get(this.writes) as { device_id: string } | undefined;
    return r?.device_id ?? null;
  }

  /** The device whose cache the one of `line`'s hub is; null: `line` is on none. */
  ownerDeviceOn(line: string): string | null {
    const hub = this.hubOf(line);
    return hub === null ? null : this.of(hub).ownerDevice();
  }

  /** The lines taken part in, sorted. */
  joined(): string[] {
    const rows = this.db
      .prepare("SELECT line FROM cloud_lines WHERE hub IS coalesce(?, hub) ORDER BY line")
      .all(this.hub) as { line: string }[];
    return rows.map((r) => r.line);
  }

  /** This view's registration's `live.unheard`, to change it. */
  private unheard(): Set<string> {
    const its = this.live.unheard.get(this.writes) ?? new Set<string>();
    this.live.unheard.set(this.writes, its);
    return its;
  }

  /** Whether it is not known yet if `line` is taken part in: another cloud or hub, not heard yet. */
  isUnheard(line: string): boolean {
    // Asked of them all, one that has not said is enough: who else is there is not known.
    return this.hub === null
      ? [...this.live.unheard.values()].some((its) => its.has(line))
      : this.unheard().has(line);
  }

  /**
   * The cloud or hub has said which lines it has here (hello's, lines.changed), and they are set
   * (setJoined, which others call as well, without its word): what was not known is, but for
   * `held`, those it names that are not taken part in for now. Each is told of, in its list or not.
   */
  listHeard(held: readonly string[] = []): void {
    const unheard = this.unheard();
    const known = [...unheard].filter((line) => !held.includes(line));
    for (const line of known) unheard.delete(line);
    this.tell(known);
  }

  /** Whether `line` is taken part in. */
  isJoined(line: string): boolean {
    const known = this.live.joined.get(this.hub) ?? new Set(this.joined());
    this.live.joined.set(this.hub, known);
    return known.has(line);
  }

  /** Whether the instance `seq` was on this device before it joined `line` (5.0). */
  hereBefore(line: string, seq: number): boolean {
    if (this.anothers(line)) return false;
    const r = this.db
      .prepare("SELECT instances_before FROM cloud_lines WHERE line = ?")
      .get(line) as { instances_before: number } | undefined;
    return r !== undefined && seq <= r.instances_before;
  }

  /**
   * Sets the lines taken part in (hello's `lines`, lines.changed, a leave): the others' rows go,
   * new ones get an empty row. The outbox's messages of a line no longer taken part in go
   * unsent, their senders told (onOutboxDropped). Returns the lines added and removed.
   */
  setJoined(
    lines: readonly string[],
    /** They are a hello's: what was kept until then goes in the same step (asked-lines.ts). */
    greeted = false,
  ): { added: string[]; removed: string[] } {
    const hub = this.writes;
    const before = new Set(this.of(hub).joined());
    // A name another hub has here already: that line stays that hub's (an alias comes with 0043's
    // next step). Never mixed: what one hub says would else be taken for the other's.
    const after = new Set(lines.filter((l) => (this.hubOf(l) ?? hub) === hub));
    const added = [...after].filter((l) => !before.has(l)).sort();
    const removed = [...before].filter((l) => !after.has(l)).sort();
    const gone = new Set(removed);
    if (removed.length > 0) this.beforeLeft(removed);
    // Not one out for the relay now: its answer says what became of it (CloudOutbox).
    const dropped = this.of(hub)
      .outbox()
      .filter((i) => gone.has(i.line) && !this.sending(i.messageId))
      .map((i) => i.messageId);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Which line it was, for the hub's word that it was removed, which may come later (5.0).
      const former = this.db.prepare(
        `INSERT OR REPLACE INTO former_lines (line, version, hub)
         SELECT line, version, hub FROM cloud_lines WHERE line = ?`,
      );
      const del = this.db.prepare("DELETE FROM cloud_lines WHERE line = ?");
      const undeclare = this.db.prepare("DELETE FROM cloud_declared WHERE line = ? AND hub = ?");
      const unqueue = this.db.prepare("DELETE FROM cloud_sub_queue WHERE line = ? AND hub = ?");
      const unsend = this.db.prepare("DELETE FROM cloud_outbox WHERE message_id = ?");
      for (const l of removed) {
        former.run(l);
        del.run(l);
        undeclare.run(l, hub);
        unqueue.run(l, hub);
        this.landed.delete(l);
      }
      for (const id of dropped) unsend.run(id);
      const ins = this.db.prepare(
        `INSERT INTO cloud_lines (line, hub, instances_before)
         VALUES (?, ?, (SELECT coalesce(max(seq), 0) FROM instances))`,
      );
      const shared = this.db.prepare("DELETE FROM former_lines WHERE line = ? AND hub = ?");
      for (const l of added) {
        ins.run(l, hub);
        shared.run(l, hub);
      }
      const link = this.link();
      this.asked.settled(link, [...added, ...removed]);
      if (greeted && link !== null) this.asked.greeted(link);
      this.db.exec("COMMIT");
      this.changed();
      this.tell([...added, ...removed]);
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    this.dropped(dropped, "left_line");
    return { added, removed };
  }

  /**
   * This device's user on the cloud (5.10 hello's reply `user`), as last told; null before a
   * hello that said, or when the cache is not claimed.
   */
  selfUser(hub = this.writes): string | null {
    const r = this.db.prepare("SELECT user FROM cloud_owners WHERE hub = ?").get(hub) as
      | { user: string | null }
      | undefined;
    return r?.user ?? null;
  }

  /** This device's user on the hub that has `line`; null: not told yet, or on none. */
  selfUserOn(line: string): string | null {
    const hub = this.hubOf(line);
    return hub === null ? null : this.selfUser(hub);
  }

  /** Whose `seat` on `line` is, by the names pulled last; null: not said, or no such seat. */
  userOf(line: string, seat: string): string | null {
    return this.get(line)?.names.find((n) => n.kind === "seat" && n.name === seat)?.user ?? null;
  }

  /** Records this device's user from a hello's reply (the cache claimed first); null: none. */
  setSelfUser(user: string | null): void {
    this.db.prepare("UPDATE cloud_owners SET user = ? WHERE hub = ?").run(user, this.writes);
  }

  /** Forgets every line, and whose cache it was. */
  clear(): void {
    const mine = this.of(this.writes);
    const before = mine.joined();
    if (before.length > 0) this.beforeLeft(before);
    const dropped = mine.outbox().map((i) => i.messageId);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.asked.left();
      this.forget(this.writes);
      this.db.prepare("DELETE FROM cloud_owners WHERE hub = ?").run(this.writes);
      this.db.exec("COMMIT");
      this.changed();
      const unheard = this.unheard();
      const all = new Set([...before, ...unheard]);
      unheard.clear();
      this.tell(all);
      this.dropped(dropped);
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Takes out all that is `hub`'s, and nothing of another's; in the caller's transaction. */
  private forget(hub: string): void {
    for (const line of this.of(hub).joined()) this.landed.delete(line);
    for (const table of OF_A_HUB) {
      this.db.prepare(`DELETE FROM ${table} WHERE hub = ?`).run(hub);
    }
  }

  /**
   * Makes the cache this cloud's and device's: if it was another's, everything in it is
   * forgotten first. True when something was forgotten. `cloud` is what a cloud is known by
   * (linkOf): a LAN hub's network, whatever its address, or a public deployment's origin, which is
   * `origin` too. A network's cache kept by an earlier batolin is under the hub's address.
   */
  claim(cloud: string, deviceId: string, origin = cloud): boolean {
    const owner = this.db
      .prepare("SELECT origin, device_id FROM cloud_owners WHERE hub = ?")
      .get(this.writes) as { origin: string; device_id: string } | undefined;
    if (owner?.device_id === deviceId) {
      if (owner.origin === cloud) return false;
      if (owner.origin === origin) {
        this.db.prepare("UPDATE cloud_owners SET origin = ? WHERE hub = ?").run(cloud, this.writes);
        this.db.prepare("UPDATE for_person SET cloud = ? WHERE cloud = ?").run(cloud, origin);
        return false;
      }
    }
    const mine = this.of(this.writes);
    const before = mine.joined();
    if (before.length > 0) this.beforeLeft(before);
    const dropped = mine.outbox().map((i) => i.messageId);
    // To be cleared here, and its person not having said to keep them (5.0): the hub may have them
    // back, and which hub it was is forgotten below.
    const ending = (
      this.db
        .prepare(
          `SELECT line FROM ending_lines AS e WHERE clears_at IS NOT NULL AND ? =
             (SELECT hub FROM former_lines AS f WHERE f.line = e.line ORDER BY seq DESC LIMIT 1)`,
        )
        .all(this.writes) as { line: string }[]
    ).map((r) => r.line);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Under what the hub is known by now, when it was kept under its address before.
      const was = owner?.origin === origin ? cloud : (owner?.origin ?? null);
      this.asked.registered(cloud, was, [...before, ...ending]);
      this.forget(this.writes);
      this.db
        .prepare(
          `INSERT INTO cloud_owners (hub, origin, device_id) VALUES (?, ?, ?)
           ON CONFLICT (hub) DO UPDATE SET origin = excluded.origin, device_id = excluded.device_id,
             user = NULL`,
        )
        .run(this.writes, cloud, deviceId);
      this.db.exec("COMMIT");
      this.changed();
      // First: whoever is told looks at once. With those of a claim before, not heard of either.
      const unheard = this.unheard();
      for (const line of before) unheard.add(line);
      this.tell(before);
      this.dropped(dropped);
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return owner !== undefined;
  }

  /** The seats this device registered on the cloud as declared ones (5.10 step 3). */
  declared(): { line: string; name: string }[] {
    const rows = this.db
      .prepare(
        "SELECT line, name FROM cloud_declared WHERE hub IS coalesce(?, hub) ORDER BY line, name",
      )
      .all(this.hub) as { line: string; name: string }[];
    return rows.map((r) => ({ line: r.line, name: r.name }));
  }

  /** Records that `name` on `line` was registered as a declared seat. */
  addDeclared(line: string, name: string): void {
    if (this.anothers(line)) return;
    this.db
      .prepare(
        "INSERT INTO cloud_declared (line, name, hub) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
      )
      .run(line, name, this.hubFor(line));
  }

  /** Forgets that `name` on `line` was registered as a declared seat. */
  removeDeclared(line: string, name: string): void {
    this.db
      .prepare("DELETE FROM cloud_declared WHERE line = ? AND name = ? AND hub IS coalesce(?, hub)")
      .run(line, name, this.hub);
  }

  /** The queued subscription changes, of `line` or of every line, in the order made. */
  queued(line?: string): QueuedSubChange[] {
    const rows = (
      line === undefined
        ? this.db
            .prepare("SELECT * FROM cloud_sub_queue WHERE hub IS coalesce(?, hub) ORDER BY seq")
            .all(this.hub)
        : this.db
            .prepare(
              "SELECT * FROM cloud_sub_queue WHERE line = ? AND hub IS coalesce(?, hub) ORDER BY seq",
            )
            .all(line, this.hub)
    ) as {
      seq: number;
      line: string;
      seat: string;
      subject: string;
      action: "add" | "remove";
      fallback: number;
    }[];
    return rows.map((r) => ({
      seq: Number(r.seq),
      line: r.line,
      action: r.action,
      seat: r.seat,
      subject: r.subject,
      fallback: r.fallback === 1,
    }));
  }

  /**
   * Queues a change of a line taken part in; an earlier one queued for the same seat and
   * subject goes (each change sets the subscription whole, so the last is all that counts).
   */
  enqueue(line: string, c: SubChange): void {
    if (this.anothers(line)) return;
    // Inside the caller's transaction when there is one (joining a line), else its own.
    const own = !this.db.isTransaction;
    if (own) this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "DELETE FROM cloud_sub_queue WHERE line = ? AND seat = ? AND subject = ? AND hub = ?",
        )
        .run(line, c.seat, c.subject, this.hubFor(line));
      this.db
        .prepare(
          `INSERT INTO cloud_sub_queue (line, seat, subject, action, fallback, hub)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(line, c.seat, c.subject, c.action, c.fallback ? 1 : 0, this.hubFor(line));
      if (own) this.db.exec("COMMIT");
    } catch (err) {
      if (own && this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Takes a change off the queue (sent and answered). */
  dequeue(seq: number): void {
    this.db.prepare("DELETE FROM cloud_sub_queue WHERE seq = ?").run(seq);
  }

  /** Takes a seat's changes off the queue (its name is no longer this device's). */
  dequeueSeat(line: string, seat: string): void {
    this.db
      .prepare(
        "DELETE FROM cloud_sub_queue WHERE line = ? AND seat = ? AND hub IS coalesce(?, hub)",
      )
      .run(line, seat, this.hub);
  }

  // ---- the messages for the relay (5.3 "本机待发出") ----

  /** Puts an accepted message out for the relay; inside the caller's transaction. */
  outboxAdd(messageId: string, line: string, ts: string): void {
    this.db
      .prepare(
        `INSERT INTO cloud_outbox (message_id, line, ts, line_version, hub)
         VALUES (?1, ?2, ?3, (SELECT version FROM cloud_lines WHERE line = ?2), ?4)
         ON CONFLICT DO NOTHING`,
      )
      .run(messageId, line, ts, this.hubFor(line));
  }

  /**
   * The line `line` as it was up to `version` is no more (5.0): what waits for it goes unsent,
   * their senders told; also what does not say which version it was for (queued by an earlier
   * batolin). What was queued for one made since under the name stays.
   */
  dropOutboxUpTo(line: string, version: number): void {
    const old = (
      this.db
        .prepare(
          `SELECT message_id, line_version FROM cloud_outbox
           WHERE line = ? AND hub IS coalesce(?, hub)`,
        )
        .all(line, this.hub) as {
        message_id: string;
        line_version: string | null;
      }[]
    )
      .filter((r) => {
        const v: unknown = r.line_version === null ? null : JSON.parse(r.line_version);
        return typeof v !== "number" || v <= version;
      })
      .map((r) => r.message_id)
      .filter((id) => !this.sending(id));
    if (old.length === 0) return;
    const unsend = this.db.prepare("DELETE FROM cloud_outbox WHERE message_id = ?");
    for (const id of old) unsend.run(id);
    this.dropped(old, "left_line");
  }

  /** The messages out for the relay, in the order of their ts. */
  outbox(): OutboxItem[] {
    const rows = this.db
      .prepare("SELECT * FROM cloud_outbox WHERE hub IS coalesce(?, hub) ORDER BY ts, message_id")
      .all(this.hub) as {
      message_id: string;
      line: string;
      ts: string;
      attempts: number;
      next_at: number;
    }[];
    return rows.map((r) => ({
      messageId: r.message_id,
      line: r.line,
      ts: r.ts,
      attempts: Number(r.attempts),
      nextAt: Number(r.next_at),
    }));
  }

  /**
   * The relay took it: out of the outbox, and what was delivered here of it kept from `at` (it
   * may come back for its retention from then), together.
   */
  outboxTaken(messageId: string, at: number): void {
    const own = !this.db.isTransaction;
    if (own) this.db.exec("BEGIN IMMEDIATE");
    try {
      this.outboxDone(messageId);
      this.touchDelivered(messageId, null, at);
      if (own) this.db.exec("COMMIT");
    } catch (err) {
      if (own && this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** The relay answered for it (taken, or refused for good): out of the outbox. */
  outboxDone(messageId: string): void {
    this.db.prepare("DELETE FROM cloud_outbox WHERE message_id = ?").run(messageId);
  }

  /** The relay could not take it for now: tried again at `nextAt` (Unix ms). */
  outboxLater(messageId: string, attempts: number, nextAt: number): void {
    this.db
      .prepare("UPDATE cloud_outbox SET attempts = ?, next_at = ? WHERE message_id = ?")
      .run(attempts, nextAt, messageId);
  }

  // ---- what comes down from the relay (5.10 "中继队列" 下行) ----

  /** Whether any relayed delivery on `line` has been recorded here (`cloud_delivered`). */
  hasDeliveredOn(line: string): boolean {
    return (
      this.db.prepare("SELECT 1 FROM cloud_delivered WHERE line = ? LIMIT 1").get(line) !==
      undefined
    );
  }

  /** A delivery made here (or refused, with its reason) for `messageId` to `seat`, or null. */
  delivered(messageId: string, seat: string): { rejected: string | null } | null {
    const r = this.db
      .prepare("SELECT rejected FROM cloud_delivered WHERE message_id = ? AND seat = ?")
      .get(messageId, seat) as { rejected: string | null } | undefined;
    return r === undefined ? null : { rejected: r.rejected };
  }

  /** Records a delivery made here (rejected: refused, with that reason); in the caller's transaction. */
  markDelivered(
    messageId: string,
    seat: string,
    line: string,
    at: number,
    rejected: string | null = null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO cloud_delivered (message_id, seat, line, at, rejected) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (message_id, seat) DO UPDATE SET rejected = excluded.rejected`,
      )
      .run(messageId, seat, line, at, rejected);
  }

  /**
   * The record of a delivery (of every seat's, with no seat) seen again at `at`: kept from the
   * later of then and when it was made, as long as the relay may still send it again.
   */
  touchDelivered(messageId: string, seat: string | null, at: number): void {
    if (seat === null) {
      this.db
        .prepare("UPDATE cloud_delivered SET at = max(at, ?) WHERE message_id = ?")
        .run(at, messageId);
    } else {
      this.db
        .prepare("UPDATE cloud_delivered SET at = max(at, ?) WHERE message_id = ? AND seat = ?")
        .run(at, messageId, seat);
    }
  }

  /**
   * How long a delivery's record is kept, for `line`: the longer of the dedup window and the
   * line's retention (5.10), so a message the relay may still send again is known.
   */
  deliveredWindow(line: string, dedupMs: number): number {
    const days = this.get(line)?.retentionDays ?? 14;
    return Math.max(dedupMs, days * 24 * 60 * 60 * 1000);
  }

  /** Removes the records of deliveries past their window (deliveredWindow). */
  pruneDelivered(now: number, dedupMs: number): number {
    const lines = (
      this.db.prepare("SELECT DISTINCT line FROM cloud_delivered").all() as { line: string }[]
    ).map((r) => r.line);
    let removed = 0;
    const del = this.db.prepare("DELETE FROM cloud_delivered WHERE line = ? AND at < ?");
    for (const line of lines) {
      removed += Number(del.run(line, now - this.deliveredWindow(line, dedupMs)).changes);
    }
    removed += Number(
      this.db
        .prepare("DELETE FROM cloud_relay_notices WHERE at < ?")
        .run(now - Math.max(dedupMs, 90 * 24 * 60 * 60 * 1000)).changes,
    );
    return removed;
  }

  /** The relay queue position made durable for `deviceId` (hello's queue), or null. */
  cursor(deviceId: string): { id: string; seq: number } | null {
    const r = this.db
      .prepare("SELECT queue_id, seq FROM cloud_queue_cursor WHERE device_id = ?")
      .get(deviceId) as { queue_id: string; seq: number } | undefined;
    return r === undefined ? null : { id: r.queue_id, seq: Number(r.seq) };
  }

  /** Moves the cursor; in the caller's transaction, with what was made durable up to it. */
  setCursor(deviceId: string, id: string, seq: number): void {
    this.db
      .prepare(
        `INSERT INTO cloud_queue_cursor (device_id, queue_id, seq) VALUES (?, ?, ?)
         ON CONFLICT (device_id) DO UPDATE SET queue_id = excluded.queue_id, seq = excluded.seq`,
      )
      .run(deviceId, id, seq);
  }

  /**
   * Notes that a relay notice (msg.expired, msg.rejected) for `messageId` and `seat` was told;
   * false if it already was. In the caller's transaction.
   */
  noteRelayNotice(kind: string, messageId: string, seat: string, at: number): boolean {
    const r = this.db
      .prepare(
        `INSERT INTO cloud_relay_notices (kind, message_id, seat, at) VALUES (?, ?, ?, ?)
         ON CONFLICT DO NOTHING`,
      )
      .run(kind, messageId, seat, at);
    return Number(r.changes) > 0;
  }

  /** Forgets `line` (not taken part in any more). */
  remove(line: string): void {
    if (this.anothers(line)) return;
    const hub = this.hubFor(line);
    for (const table of ["cloud_lines", "cloud_declared", "cloud_sub_queue"]) {
      this.db.prepare(`DELETE FROM ${table} WHERE line = ? AND hub = ?`).run(line, hub);
    }
    this.landed.delete(line);
    this.changed();
    this.tell([line]);
  }

  /** What is cached of `line`, or null when it is not taken part in. */
  get(line: string): CachedLine | null {
    if (this.anothers(line)) return null;
    const r = this.db.prepare("SELECT * FROM cloud_lines WHERE line = ?").get(line) as
      | Row
      | undefined;
    if (r === undefined) return null;
    return {
      line: r.line,
      version: r.version === null ? null : JSON.parse(r.version),
      retentionDays: r.retention_days,
      rulesText: r.rules_text,
      goodRulesText: r.good_rules_text,
      goodVersion: r.good_version === null ? null : JSON.parse(r.good_version),
      goodAt: r.good_at,
      rulesProblem: r.rules_problem,
      names: JSON.parse(r.names) as CachedName[],
      subscriptions: JSON.parse(r.subscriptions) as CachedSubscription[],
      pulledAt: r.pulled_at,
      rulesVersion: r.rules_version,
      draftBase: r.draft_base,
      draftPushed: r.draft_pushed,
      view: r.view === "owner" || r.view === "collaborator" ? r.view : null,
      owner: r.owner,
      collaborators: JSON.parse(r.collaborators) as CachedCollaborator[],
      holds: JSON.parse(r.holds) as CachedHold[],
    };
  }

  /**
   * Records `line`'s rules draft (4.14): the rules version it was pulled from, and/or the rules
   * last submitted (canonical JSON; null forgets them). False when the line is not taken part in.
   */
  setDraft(line: string, part: { base?: string; pushed?: string | null }): boolean {
    if (this.anothers(line)) return false;
    const keepPushed = part.pushed === undefined;
    const r = this.db
      .prepare(
        `UPDATE cloud_lines SET draft_base = coalesce(?, draft_base),
           draft_pushed = CASE WHEN ? THEN draft_pushed ELSE ? END WHERE line = ?`,
      )
      .run(part.base ?? null, keepPushed ? 1 : 0, part.pushed ?? null, line);
    return Number(r.changes) > 0;
  }

  /**
   * Replaces the snapshot of `s.line` with what was pulled, in one statement. Rules that cannot
   * be read leave the last ones that could in effect (4.15). Ignored (false) when the line is
   * not taken part in any more. `began` is the pull's number (beginPull()); a snapshot put
   * without one counts as from a pull begun now.
   */
  put(s: PulledSnapshot, began: number = this.beginPull()): boolean {
    // What one hub says of a line that is another's is not of that line.
    if (this.anothers(s.line)) return false;
    const before = this.db
      .prepare("SELECT subscriptions, pulled_at FROM cloud_lines WHERE line = ?")
      .get(s.line) as { subscriptions: string; pulled_at: number | null } | undefined;
    const wasDescribed = this.describedOf(s.line);
    const version = JSON.stringify(s.version);
    const good = s.rulesProblem === null;
    const result = this.db
      .prepare(
        `UPDATE cloud_lines SET version = ?, retention_days = ?, rules_text = ?,
           good_at = CASE WHEN ? AND (good_at IS NULL OR good_rules_text IS NULL
                                      OR good_rules_text != ?)
                          THEN ? ELSE good_at END,
           good_rules_text = CASE WHEN ? THEN ? ELSE good_rules_text END,
           good_version = CASE WHEN ? THEN ? ELSE good_version END,
           rules_problem = ?, names = ?, subscriptions = ?, pulled_at = ?, rules_version = ?,
           view = ?, owner = ?, collaborators = ?, holds = ?
         WHERE line = ?`,
      )
      .run(
        version,
        s.retention_days,
        s.rulesText,
        good ? 1 : 0,
        s.rulesText,
        this.now(),
        good ? 1 : 0,
        s.rulesText,
        good ? 1 : 0,
        version,
        s.rulesProblem,
        JSON.stringify(s.names),
        JSON.stringify(s.subscriptions),
        this.now(),
        s.rulesVersion ?? null,
        s.view ?? null,
        s.owner ?? null,
        JSON.stringify(s.collaborators ?? []),
        JSON.stringify(s.holds ?? []),
        s.line,
      );
    const done = Number(result.changes) > 0;
    // The rules last submitted are the cloud's now (the proposal confirmed): the draft's base
    // moves on to this version, so it can be changed again without pulling (4.14 rules.push).
    if (done && typeof s.rulesVersion === "string") {
      const row = this.db
        .prepare("SELECT draft_pushed FROM cloud_lines WHERE line = ?")
        .get(s.line) as { draft_pushed: string | null } | undefined;
      if (row?.draft_pushed != null && sameRules(s.rulesText, row.draft_pushed)) {
        this.db
          .prepare("UPDATE cloud_lines SET draft_base = ? WHERE line = ?")
          .run(s.rulesVersion, s.line);
      }
      // No base yet (newly taken part in, never pulled): the rules file there becomes the draft
      // (5.0 "第一次参加一条 line"), and when it is these very rules (line share's, say), it is
      // based on this version, as after rules pull. Never written here; a collaborator's is a view.
      const unbased =
        s.draftText !== undefined &&
        s.view !== "collaborator" &&
        (
          this.db.prepare("SELECT draft_base FROM cloud_lines WHERE line = ?").get(s.line) as
            | { draft_base: string | null }
            | undefined
        )?.draft_base === null;
      // The file read only then, not at every pull.
      const draft = unbased ? (s.draftText?.() ?? null) : null;
      if (draft !== null) {
        let canonical: string | null = null;
        try {
          canonical = canonicalize(JSON.parse(s.rulesText));
        } catch {
          canonical = null;
        }
        if (canonical !== null && sameRules(draft, canonical)) {
          this.db
            .prepare("UPDATE cloud_lines SET draft_base = ? WHERE line = ? AND draft_base IS NULL")
            .run(s.rulesVersion, s.line);
        }
      }
    }
    // None: a hub of before, or none set. What is kept here stays, and is not shown (0058).
    if (s.described != null) this.setDescribed(s.line, s.described);
    else this.db.prepare("UPDATE cloud_lines SET described = NULL WHERE line = ?").run(s.line);
    if (done) this.landed.set(s.line, began);
    this.changed();
    if (done) this.tell([s.line]);
    if (done && before !== undefined && before.pulled_at !== null) {
      const [was, is] = [wasDescribed ?? LINE_NOT_DESCRIBED, s.described ?? LINE_NOT_DESCRIBED];
      if (was.title !== is.title || was.about !== is.about) {
        for (const l of this.describedListeners) {
          try {
            l(s.line, was, is);
          } catch {
            // A listener's failure is not the store's.
          }
        }
      }
      const now = new Set(s.subscriptions.map((x) => `${x.seat}\u0000${x.subject}`));
      const gone = (JSON.parse(before.subscriptions) as CachedSubscription[]).filter(
        (x) => !x.static && !now.has(`${x.seat}\u0000${x.subject}`),
      );
      if (gone.length > 0) {
        for (const l of this.goneListeners) {
          try {
            l(s.line, gone);
          } catch {
            // A listener's failure is not the store's.
          }
        }
      }
    }
    return done;
  }
}

/** Whether the rules `text` (JSON) are, parsed, the JCS text `canonical` (false with none). */
function sameRules(text: string, canonical: string): boolean {
  try {
    return canonicalize(JSON.parse(text)) === canonical;
  } catch {
    return false;
  }
}
