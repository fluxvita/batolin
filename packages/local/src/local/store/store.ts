import type { DatabaseSync, StatementSync } from "node:sqlite";
import { parseJson } from "@fluxvita/batolin-protocol/json-strict.ts";
import { isMark, type Mark } from "@fluxvita/batolin-protocol/message.ts";
import { type Part, partsBytes } from "@fluxvita/batolin-protocol/parts.ts";
import { sessionOnlyRefusal } from "../../env.ts";
import { type AdapterDeclaration, parseAdapter } from "../../protocol/hello.ts";
import { openDatabase } from "../../sqlite.ts";
import type { StatsLog } from "../stats.ts";
import { Begun } from "./begun.ts";
import { CloudLines } from "./cloud-lines.ts";
import { CloudNotices } from "./cloud-notices.ts";
import { DeclaredNames } from "./declared-names.ts";
import { Descriptions } from "./descriptions.ts";
import { ForPerson } from "./for-person.ts";
import { KeptHours } from "./hours.ts";
import { HubSettings } from "./hub-settings.ts";
import { Identities } from "./identities.ts";
import { Joins } from "./joins.ts";
import { LauncherRecords } from "./launcher.ts";
import { LineDescriptions } from "./line-descriptions.ts";
import { LineGoneNotes } from "./line-gone.ts";
import { LineRemovals } from "./line-removals.ts";
import { Messaging, type NewDelivery } from "./messaging.ts";
import { notDelivered } from "./not-delivered.ts";
import { PresenceRow } from "./presence.ts";
import { ReportedModes } from "./reported-modes.ts";
import { MIGRATIONS, START_VALUES_INDEX } from "./schema.ts";
import { Setting } from "./setting.ts";
import { StartValues, takeOutValues } from "./start-values.ts";
import { UsageRecords, WAKES_KEPT_MS } from "./usage.ts";
import { CloudHolds, WildcardNames } from "./wildcard-names.ts";
import { WindowListens } from "./window-listens.ts";

export { StoreError } from "../../sqlite.ts";

// The local store (decision 0002, "local storage"): SQLite through node:sqlite, in WAL mode
// with synchronous=FULL, plus fullfsync on macOS (fsync there does not flush the drive's
// cache). "Persisted on accept" (4.6): accept() returns only after its transaction committed.

/** Dedup records are kept this long (4.6: 14 days, initial value, a local setting). */
export const DEDUP_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * The run log is kept this long. The specification does not say yet (4.12); 14 days, like
 * dedup, until it does. Kept in this one constant.
 */
export const EVENT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;

/** A message as stored: the 4.14 message object. */
export interface StoredMessage {
  id: string;
  line: string;
  ts: string;
  subject: string;
  from:
    | { kind: "seat"; name: string; instance: string }
    | { kind: "source"; name: string }
    /** A person (0042): their stable identifier, null on a line only here. */
    | { kind: "person"; user: string | null }
    | { kind: "system" };
  origin: string;
  deliver: string;
  /** Only when true (4.6): not to wait to go along with others. */
  urgent?: true;
  /** What its sender says it is (0042); absent for none. */
  mark?: Mark;
  reply_to: string | null;
  refs: string[];
  author?: string;
  dedup_key?: string;
  body: string;
  /** What a person's message quotes and sends along (0059); absent for none. */
  parts?: Part[];
  /** The other seats a person wrote it to (0059); absent for none. */
  also_to?: string[];
  /**
   * The sending device's signature (5.6), a string or null: always null while there is only
   * the local layer. Filled by the sending device's local process, never by the caller; kept
   * and given out as received, not checked. Always present in the message object.
   */
  sig: string | null;
  redelivered?: boolean;
}

/**
 * Durable accept-time sender provenance recorded on `messages` (8.2): distinguishes messages
 * published locally on this device (`local`), relayed messages proven at ingress to belong to this
 * device's user (`relayed_own`), and relayed messages from collaborators or unverified senders
 * (`relayed_other`). Stored apart from `StoredMessage` (the 4.14 wire shape); NULL on legacy rows.
 */
export type MessageProvenance = "local" | "relayed_own" | "relayed_other";

/** What a message counts for in a queue (4.10): its body and its parts (0059). */
export const messageBytes = (m: Pick<StoredMessage, "body" | "parts">): number =>
  Buffer.byteLength(m.body) + partsBytes(m.parts ?? []);

/** The run log's reason for a message a person took out of a queue (`expired`, 4.14). */
export const DROPPED = "dropped";

/** A run log event (4.14). */
export interface RunEvent {
  ts: string;
  type: string;
  /** Absent on device-wide events (4.14): the local configuration's `files`, launcher limits. */
  line?: string;
  seat?: string;
  subject?: string;
  message_id?: string;
  from?: StoredMessage["from"];
  mode?: string;
  /** `accepted`, `handed`: the message is marked so (4.6), and it was not taken so here. */
  urgent?: true;
  urgent_ignored?: true;
  limited_by?: string;
  reason?: string;
  /** `files` events: the file, relative to the data directory (4.14). */
  file?: string;
  /** `registration` events: the device holding the name, when it is the same user's (4.14). */
  device?: string;
  /** `registration` events: what failed, register or unregister (4.14 as of !216). */
  action?: string;
  /**
   * `degraded` instance_not_stopped: the instance not stopped (4.14 local.stop). `unconfirmed`:
   * the one it was given to.
   */
  instance?: string;
  /** `setup` events (4.13 "接入命令"): who, from the connection's identification (4.2). */
  caller?: SetupCaller;
  /** `setup` events: the command (or local.stop, written by the local process itself). */
  command?: string;
  /** `setup` events: the files changed, or about to be. */
  files?: string[];
  /** `setup` events: the accounts taken in or out. */
  accounts?: SetupAccount[];
  /** `setup` events: reported before the change (intended) or after it failed (failed). */
  outcome?: "intended" | "failed";
  /** `setup` events with outcome failed: the command line's own words. */
  message?: string;
  /** `setup` events of what a person answered after setup (4.13): where, and who had them asked. */
  answered?: "page" | "terminal";
  asked_by?: Exclude<SetupCaller, "operator" | "batolin">;
  /** In log.query and log.follow only: an event too large for a frame, given as its stub. */
  truncated?: true;
}

/**
 * Who made a setup change (4.14 setup): the operator, a seat, or an unclaimed session; the local
 * process itself (`batolin`), which only brings what batolin recorded up to date.
 */
export type SetupCaller =
  | "operator"
  | "batolin"
  | { seat: string; line: string }
  | { session_id: string | null };

/** An account a setup change took in or out (4.14 setup.record). */
export interface SetupAccount {
  host: string;
  config_dir: string;
  action: "add" | "remove";
}

const SETUP_FIELDS = [
  "caller",
  "command",
  "files",
  "accounts",
  "outcome",
  "message",
  "answered",
  "asked_by",
] as const;

export interface StoreOptions {
  /** The clock (tests). */
  now?: () => number;
  /** macOS fullfsync (default on); off only to measure what it costs. */
  fullfsync?: boolean;
}

/**
 * Test-only fault injection: `midAccept` runs inside accept's transaction after the writes,
 * before COMMIT; `afterCommit` after COMMIT, before accept returns. A test kills the process
 * there to check that a message is either entirely there or not at all.
 */
export const storeFaults: {
  midAccept: (() => void) | null;
  afterCommit: (() => void) | null;
  /** Runs between checking the files and opening them (to swap the file in a test). */
  afterCheck: (() => void) | null;
  /** Runs inside a migration's transaction, after its statements, before COMMIT. */
  midMigration: ((version: number) => void) | null;
  /** Runs inside clearLine's transaction after its writes, before COMMIT. */
  midClear: (() => void) | null;
} = { midAccept: null, afterCommit: null, afterCheck: null, midMigration: null, midClear: null };

/** The shortest short id (4.6). */
export const SHORT_ID_MIN = 4;

export class Store {
  /** Seats, instances, sources and credentials. */
  readonly identities: Identities;
  /** The sessions that joined a seat, and those that left one (4.2). */
  readonly joins: Joins;
  /** The sessions a line was removed under, and whether they were told (4.13). */
  readonly lineGone: LineGoneNotes;
  /** The conversations that wait for their messages in their window (4.11). */
  readonly windowListens: WindowListens;
  /** When the local process was last there (4.14 `away`). */
  readonly presence: PresenceRow;
  /** The permission mode each session last said it is in (decision 0065). */
  readonly reportedModes: ReportedModes;
  /** What each seat was when last looked at for running commands unasked (unasked.ts). */
  readonly unasked: Setting;
  /** Whether sessions are seats by their names (4.2): `{off: true}` in a store made since. */
  private readonly names: Setting;
  /** Which sessions have begun a turn (#1154). */
  readonly begun: Begun;
  /** The hours without work, as set (4.13, 0061). */
  readonly hours: KeptHours;
  /** The digests in the place of start.env's values, and clearing the old values away (4.8). */
  readonly startValues: StartValues;
  /** The launcher's records (4.8). */
  readonly launcher: LauncherRecords;
  /** Subscriptions, caps, deliveries and host tags (4.4, 4.6, 4.10). */
  readonly messaging: Messaging;
  /** What the seats wrote to the person here, and what became of it (0055). */
  readonly forPerson: ForPerson;
  /** Seats' names and descriptions (0057). */
  readonly descriptions: Descriptions;
  /** Lines' names and descriptions, as this computer last had them (0058). */
  readonly lineDescriptions: LineDescriptions;
  /** The wakes the usage limits count (4.10). */
  readonly usage: UsageRecords;
  /** The cloud's lines this device takes part in, and their snapshots (5.0, 5.10). */
  readonly cloudLines: CloudLines;
  /** The cloud's notices to this user's devices, kept once each (5.10). */
  readonly cloudNotices: CloudNotices;
  private readonly settingsOf = new Map<string, HubSettings>();
  /** The names wildcard seats made seats of (4.8). */
  readonly wildcardNames: WildcardNames;
  /** The names config.json declares, as last seen (4.8, 0051). */
  readonly declaredNames: DeclaredNames;
  /** The prefixes this device holds on the cloud (5.10 name.hold). */
  readonly cloudHolds: CloudHolds;
  /** The lines being removed from this device, and those that were (4.13, 0047). */
  readonly lineRemovals: LineRemovals;
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly stmt: Record<string, StatementSync>;
  private readonly listeners = new Set<(event: RunEvent) => void>();
  /** Events inserted in the open transaction(), told to listeners after its commit. */
  private readonly pendingEvents: RunEvent[] = [];
  private inTransaction = false;
  /**
   * How long dedup records and run log events are kept (config.json's retention.dedup_days and
   * log_days, 4.15); the initial values until the local process sets it.
   */
  retention: () => { dedupMs: number; eventsMs: number } = () => ({
    dedupMs: DEDUP_RETENTION_MS,
    eventsMs: EVENT_RETENTION_MS,
  });

  private constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
    this.identities = new Identities(db, now);
    this.startValues = new StartValues(db);
    this.launcher = new LauncherRecords(db, this.startValues.digest);
    this.joins = new Joins(db);
    this.lineGone = new LineGoneNotes(db);
    this.windowListens = new WindowListens(db);
    this.presence = new PresenceRow(db);
    this.begun = new Begun(db, this.identities);
    this.hours = new KeptHours(db);
    this.reportedModes = new ReportedModes(db, this.identities);
    this.unasked = new Setting(db, "unasked");
    this.names = new Setting(db, "names");
    this.messaging = new Messaging(db, now);
    this.forPerson = new ForPerson(db);
    this.descriptions = new Descriptions(db);
    this.lineDescriptions = new LineDescriptions(db);
    this.messaging.onRemoved = (id) => this.forPerson.removed(id);
    this.usage = new UsageRecords(db, now);
    this.cloudLines = new CloudLines(db, now);
    this.cloudNotices = new CloudNotices(db, now);
    this.wildcardNames = new WildcardNames(db, now);
    this.declaredNames = new DeclaredNames(db);
    this.cloudHolds = new CloudHolds(db);
    this.lineRemovals = new LineRemovals(db, now);
    // Launches an earlier local process left pending can no longer be reported to this one.
    this.identities.orphanLeftoverLaunches();
    this.stmt = {
      messageById: db.prepare("SELECT * FROM messages WHERE id = ?"),
      messageProvenanceById: db.prepare("SELECT provenance FROM messages WHERE id = ?"),
      seenId: db.prepare("SELECT ts FROM seen_ids WHERE id = ?"),
      insertSeen: db.prepare(
        "INSERT INTO seen_ids (id, ts) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET ts = excluded.ts",
      ),
      pruneSeen: db.prepare("DELETE FROM seen_ids WHERE ts < ?"),
      dedupGet: db.prepare(
        "SELECT message_id, ts FROM dedup WHERE line = ? AND source = ? AND subject = ? AND dedup_key = ?",
      ),
      insertMessage: db.prepare(
        `INSERT INTO messages (id, line, ts, subject, from_kind, from_name, from_instance, origin,
           deliver, reply_to, refs, author, dedup_key, body, redelivered, sig, urgent, mark, parts,
           also_to, provenance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      upsertDedup: db.prepare(
        `INSERT INTO dedup (line, source, subject, dedup_key, message_id, ts) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (line, source, subject, dedup_key) DO UPDATE SET message_id = excluded.message_id, ts = excluded.ts`,
      ),
      insertEvent: db.prepare(
        `INSERT INTO events (ts, type, line, seat, subject, message_id, from_json, mode, limited_by, reason, file, device, action, instance, setup_json, urgent, urgent_ignored)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      history: db.prepare(
        `SELECT * FROM messages WHERE line = ? AND subject = ? AND (ts, id) < (?, ?)
         ORDER BY ts DESC, id DESC LIMIT ?`,
      ),
      pruneDedup: db.prepare("DELETE FROM dedup WHERE ts < ?"),
      pruneEvents: db.prepare("DELETE FROM events WHERE ts < ?"),
    };
  }

  /**
   * Opens (creating if needed) the store at `path`, checks its files, sets and reads back its
   * pragmas, confirms the file opened is the one checked, and migrates it. Throws StoreError
   * with the reason; the local process then refuses to start.
   */
  static open(path: string, options: StoreOptions = {}): Store {
    let isNew = false;
    const db = openDatabase(path, {
      migrations: MIGRATIONS,
      beforeMigrate: (raw) => {
        const { user_version } = raw.prepare("PRAGMA user_version").get() as Record<string, number>;
        isNew = user_version === 0;
      },
      ...(options.fullfsync === undefined ? {} : { fullfsync: options.fullfsync }),
      afterCheck: () => storeFaults.afterCheck?.(),
      withMigration: (raw, v) => {
        if (v === START_VALUES_INDEX + 1) takeOutValues(raw, isNew);
        // Made just now: nobody here has seats by their sessions' names. An earlier one is not
        // marked. With the last step, in its transaction: never one that is new and not marked.
        if (isNew && v === MIGRATIONS.length) new Setting(raw, "names").write({ off: true });
      },
      midMigration: (v) => storeFaults.midMigration?.(v),
    });
    try {
      db.exec("PRAGMA secure_delete = OFF");
      return new Store(db, options.now ?? Date.now);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  /** Whether a session is a seat by its name where config.json does not say (4.2, 4.15 `claim`). */
  byName(): boolean {
    return this.names.read<unknown>()["off"] !== true;
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  /**
   * Accepts a message: persisted, with its `accepted` run log event, in one transaction that
   * has committed when this returns (4.6: acknowledge only after). A message whose id arrived
   * within DEDUP_RETENTION_MS, or a source's message whose (line, source, subject, dedup_key)
   * arrived within it, is a duplicate: nothing is written and the original id returned. Both
   * windows count from arrival, and dedup by id does not depend on the message being stored.
   * `deliveries` (one per recipient seat) and `events` (e.g. `limited`) are written in the same
   * transaction.
   */
  accept(
    message: StoredMessage,
    deliveries: readonly NewDelivery[] = [],
    events: readonly RunEvent[] = [],
    /** More writes of the same message's acceptance, in its transaction (not for a duplicate). */
    also?: () => void,
    provenance: MessageProvenance | null = null,
  ): { id: string; duplicate: boolean } {
    const result = this.transaction(() => {
      const r = this.acceptInTransaction(message, deliveries, events, provenance);
      if (!r.duplicate) also?.();
      if (!r.duplicate) storeFaults.midAccept?.();
      return r;
    });
    if (!result.duplicate) storeFaults.afterCommit?.();
    return result;
  }

  /**
   * accept's work inside a transaction the caller has open (e.g. a rules sync that drops
   * deliveries and sends notices all at once): nothing is committed here.
   */
  acceptInTransaction(
    message: StoredMessage,
    deliveries: readonly NewDelivery[] = [],
    events: readonly RunEvent[] = [],
    provenance: MessageProvenance | null = null,
  ): { id: string; duplicate: boolean } {
    // `message.ts` is stored as given. On the local path (msg.publish) the local process fills
    // it with now() and never takes one from the client, so a local message is never too old;
    // the age check of 4.6 applies to messages that arrive with their own timestamp (relayed
    // from another device, or through an ingress). The dedup windows count from arrival, by this
    // clock.
    if (!this.db.isTransaction) throw new Error("acceptInTransaction needs an open transaction");
    const original = this.duplicateOf(message);
    if (original !== null) return { id: original, duplicate: true };
    const arrived = new Date(this.now()).toISOString();
    const dedup = this.dedupScope(message);
    const from = message.from;
    this.stmt["insertMessage"]?.run(
      message.id,
      message.line,
      message.ts,
      message.subject,
      from.kind,
      from.kind === "system" ? null : from.kind === "person" ? from.user : from.name,
      from.kind === "seat" ? from.instance : null,
      message.origin,
      message.deliver,
      message.reply_to,
      JSON.stringify(message.refs),
      message.author ?? null,
      message.dedup_key ?? null,
      message.body,
      message.redelivered === true ? 1 : 0,
      message.sig,
      message.urgent === true ? 1 : 0,
      message.mark ?? null,
      message.parts === undefined ? null : JSON.stringify(message.parts),
      message.also_to === undefined ? null : JSON.stringify(message.also_to),
      provenance,
    );
    this.forPerson.kept(message);
    // Arrival time, not the message's ts: a sender's slow clock cannot shorten the window.
    if (dedup !== null) this.stmt["upsertDedup"]?.run(...dedup, message.id, arrived);
    this.stmt["insertSeen"]?.run(message.id, arrived);
    this.insertEvent({
      ts: message.ts,
      type: "accepted",
      line: message.line,
      subject: message.subject,
      message_id: message.id,
      from: message.from,
      ...urgentFields(message, deliveries),
    });
    this.messaging.insertDeliveries(message.id, message.line, deliveries);
    for (const e of events) this.insertEvent(e);
    return { id: message.id, duplicate: false };
  }

  /**
   * Runs `fn` in one BEGIN IMMEDIATE transaction: committed when this returns, rolled back if
   * it throws. Not nestable.
   */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    this.inTransaction = true;
    try {
      const result = fn();
      this.db.exec("COMMIT");
      this.inTransaction = false;
      // Listeners hear of events only once they are committed.
      const committed = this.pendingEvents.splice(0);
      for (const e of committed) this.notify(e);
      return result;
    } catch (err) {
      this.inTransaction = false;
      this.pendingEvents.length = 0;
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * Calls `listener` with each run log event once it is committed (log.follow). Returns the
   * function that removes it.
   */
  onEvent(listener: (event: RunEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(e: RunEvent): void {
    for (const l of [...this.listeners]) {
      try {
        l(e);
      } catch {
        // A listener's failure is its own; the event is stored either way.
      }
    }
  }

  /**
   * Run log events for log.query (4.14), newest first: the line's and the device-wide ones
   * without a line; optionally from/to (RFC 3339, inclusive), one seat, some types, events with a
   * sequence number below `before`. Each comes with its sequence number (the page token).
   */
  queryEvents(filter: {
    line: string;
    from?: string;
    to?: string;
    seat?: string;
    types?: readonly string[];
    before?: number;
    limit: number;
  }): { seq: number; event: RunEvent }[] {
    // A line's own events, the device-wide ones (no line), and every `line` event: an operator's
    // view of one line is told of the others appearing and of the current line changing (4.14;
    // the caller's own filter takes out the others' for a seat).
    const where = ["(line = ? OR line IS NULL OR type = 'line')"];
    const args: (string | number)[] = [filter.line];
    if (filter.from !== undefined) {
      where.push("ts >= ?");
      args.push(filter.from);
    }
    if (filter.to !== undefined) {
      where.push("ts <= ?");
      args.push(filter.to);
    }
    if (filter.seat !== undefined) {
      where.push("seat = ?");
      args.push(filter.seat);
    }
    if (filter.types !== undefined) {
      where.push(`type IN (${filter.types.map(() => "?").join(", ")})`);
      args.push(...filter.types);
    }
    if (filter.before !== undefined) {
      where.push("seq < ?");
      args.push(filter.before);
    }
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY seq DESC LIMIT ?`)
      .all(...args, filter.limit) as Record<string, unknown>[];
    return rows.map((r) => ({ seq: Number(r["seq"]), event: toEvent(r) }));
  }

  /**
   * What log.stats goes through (stats.ts): a line's messages since `from`, and its seats' states.
   * `seats`: those whose state is needed from `from` on, besides the ones handed something.
   * Some seconds' worth of messages may come meanwhile: between two readings the others have a turn.
   */
  async statsLog(line: string, from: string, seats: readonly string[]): Promise<StatsLog> {
    const rows = async (sql: string, ...args: string[]) => {
      await new Promise((next) => setImmediate(next));
      return this.db.prepare(sql).all(...args) as Record<string, unknown>[];
    };
    const text = (v: unknown) => v as string | null;
    const parsed = (v: unknown) =>
      v === null ? null : (JSON.parse(v as string) as StoredMessage["from"]);
    const answers = new Map<string, string>();
    for (const r of await rows(
      `SELECT reply_to, from_name, min(ts) AS ts FROM messages
       WHERE line = ? AND ts >= ? AND reply_to IS NOT NULL AND from_kind = 'seat'
       GROUP BY reply_to, from_name`,
      ...[line, from],
    ))
      answers.set(`${r["reply_to"]}\u0000${r["from_name"]}`, r["ts"] as string);
    const accepted = new Map<string, string>();
    const writers = new Map<string, StatsLog["accepted"][number]>();
    for (const r of await rows(
      `SELECT ts, message_id, subject, from_json FROM events
       WHERE line = ? AND ts >= ? AND type = 'accepted' AND from_json IS NOT NULL`,
      ...[line, from],
    )) {
      accepted.set(r["message_id"] as string, r["ts"] as string);
      const subject = r["subject"] as string;
      const k = `${r["from_json"]}\u0000${subject}`;
      const w = writers.get(k);
      const ts = r["ts"] as string;
      if (w !== undefined) w.at.push(ts);
      else
        writers.set(k, {
          ...{ from: parsed(r["from_json"]) as StoredMessage["from"], subject, at: [ts] },
        });
    }
    const handed = (
      await rows(
        `SELECT e.ts, e.seat, e.message_id, e.mode, e.urgent, e.urgent_ignored, e.from_json,
              d.queued_at FROM events e
       LEFT JOIN deliveries d ON d.message_id = e.message_id AND d.seat = e.seat
       WHERE e.line = ? AND e.ts >= ? AND e.type = 'handed' ORDER BY e.seq`,
        ...[line, from],
      )
    )
      .map((r) => ({
        ts: r["ts"] as string,
        seat: r["seat"] as string,
        messageId: r["message_id"] as string,
        mode: text(r["mode"]),
        urgent: r["urgent"] === 1 && r["urgent_ignored"] !== 1,
        from: parsed(r["from_json"]),
        queued: text(r["queued_at"] ?? null),
        accepted: accepted.get(r["message_id"] as string) ?? null,
        answered: answers.get(`${r["message_id"]}\u0000${r["seat"]}`) ?? null,
      }))
      .filter((h) => h.from?.kind !== "system");
    // From before the first of them was queued: what its seat was then.
    const first = handed.reduce((t, h) => ((h.queued ?? h.ts) < t ? (h.queued ?? h.ts) : t), from);
    const STATES = "type IN ('state', 'claimed', 'started', 'exited') AND seat IS NOT NULL";
    const before: Record<string, unknown>[] = [];
    for (const seat of new Set([...handed.map((h) => h.seat), ...seats]))
      before.push(
        ...(await rows(
          `SELECT ts, seat, type, reason FROM events
         WHERE seat = ? AND ts < ? AND line = ? AND ${STATES} ORDER BY ts DESC, seq DESC LIMIT 1`,
          ...[seat, first, line],
        )),
      );
    const since = await rows(
      `SELECT ts, seat, type, reason FROM events
       WHERE line = ? AND ts >= ? AND ${STATES} ORDER BY seq`,
      ...[line, first],
    );
    const oldest = before.reduce(
      (t, r) => ((r["ts"] as string) < t ? (r["ts"] as string) : t),
      first,
    );
    const starts = await rows(
      "SELECT ts FROM events WHERE type = 'process_started' AND ts >= ? ORDER BY seq",
      oldest,
    );
    const held = await rows(
      `SELECT type, seat, message_id FROM events
       WHERE line = ? AND ts >= ? AND type IN ('limited', 'failed') AND message_id IS NOT NULL`,
      ...[line, first],
    );
    const lost = await rows(
      `SELECT CASE WHEN e.type = 'expired' AND e.reason = '${DROPPED}' THEN 'dropped' ELSE e.type END
                AS what, min(e.ts) AS ts
       FROM events e LEFT JOIN messages m ON m.id = e.message_id
       WHERE e.line = ? AND e.ts >= ? AND e.type IN ('rejected', 'expired', 'not_sent')
         AND e.subject IS NOT NULL AND coalesce(m.from_kind, '') <> 'system'
         AND coalesce(json_extract(e.from_json, '$.kind'), '') <> 'system'
       GROUP BY what, coalesce(e.message_id, e.seq) || coalesce(e.seat, '')`,
      ...[line, from],
    );
    const failed = await rows(
      `SELECT 'failed' AS what, updated AS ts FROM deliveries
       WHERE line = ? AND stage = 'failed' AND queued_at >= ? AND sender NOT GLOB 'system*'`,
      ...[line, from],
    );
    const gone = await rows(
      `SELECT 1 FROM events e
       WHERE e.line = ? AND e.ts >= ? AND e.type IN ('accepted', 'handed')
         AND json_extract(e.from_json, '$.kind') <> 'system'
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = e.message_id) LIMIT 1`,
      ...[line, from],
    );
    const away = await rows(
      `SELECT action AS "from", ts AS "to" FROM events WHERE type = 'away' AND ts >= ? ORDER BY seq`,
      from,
    );
    return {
      handed,
      states: [...before, ...since] as unknown as StatsLog["states"],
      starts: starts.map((r) => r["ts"] as string),
      held: held.map((r) => ({
        ...{ type: r["type"] as string, seat: text(r["seat"]) },
        messageId: text(r["message_id"]),
      })),
      accepted: [...writers.values()],
      lost: [...lost, ...failed] as unknown as StatsLog["lost"],
      gone: gone.length > 0,
      away: away as unknown as StatsLog["away"],
      awayKnownFrom: this.presence.read()?.since ?? null,
    };
  }

  /**
   * Messages of a line older than `before` (a message of the line), newest first, at most
   * `limit` (msg.recent with a pattern scans these pages).
   */
  lineHistory(line: string, limit: number, before?: StoredMessage): StoredMessage[] {
    const ts = before?.ts ?? "9999-12-31T23:59:59.999Z";
    const id = before?.id ?? "~";
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE line = ? AND (ts, id) < (?, ?) ORDER BY ts DESC, id DESC LIMIT ?`,
      )
      .all(line, ts, id, limit) as Row[];
    return rows.map(toMessage);
  }

  /**
   * The id of the message `message` would duplicate (4.6), or null: its own id seen within
   * DEDUP_RETENTION_MS (or still stored), or a source's (line, source, subject, dedup_key) seen
   * within it. msg.publish asks before its queue check (4.15's order); accept asks again.
   */
  duplicateOf(message: StoredMessage): string | null {
    const now = this.now();
    const seen = this.stmt["seenId"]?.get(message.id) as { ts: string } | undefined;
    // Within the window, or still stored (a message is never stored twice).
    const stored = this.stmt["messageById"]?.get(message.id) !== undefined;
    const window = this.retention().dedupMs;
    if (stored || (seen !== undefined && Date.parse(seen.ts) >= now - window)) {
      return message.id;
    }
    const dedup = this.dedupScope(message);
    if (dedup !== null) {
      const row = this.stmt["dedupGet"]?.get(...dedup) as
        | { message_id: string; ts: string }
        | undefined;
      if (row !== undefined && Date.parse(row.ts) >= now - window) return row.message_id;
    }
    return null;
  }

  /** Appends a run log event (committed when this returns). */
  appendEvent(event: RunEvent): void {
    this.insertEvent(event);
  }

  /** What the person here wrote in the last day that did not get to a session (#993). */
  notDelivered(): ReturnType<typeof notDelivered> {
    return notDelivered(this.db, this.now(), this.cloudLines.selfUser());
  }

  getMessage(id: string): StoredMessage | null {
    const row = this.stmt["messageById"]?.get(id) as Row | undefined;
    return row === undefined ? null : toMessage(row);
  }

  /** Recorded accept-time provenance for `id`, or null when unrecorded/missing (8.2). */
  messageProvenance(id: string): MessageProvenance | null {
    const row = this.stmt["messageProvenanceById"]?.get(id) as
      | { provenance: string | null }
      | undefined;
    const p = row?.provenance;
    return p === "local" || p === "relayed_own" || p === "relayed_other" ? p : null;
  }

  /**
   * A message id as the text delivered into a session gives it (4.6 "短 id", decision record
   * 0037): the shortest suffix of at least 4 characters that no other message of `line` kept here
   * ends with. Unique on the line, so among the recipient's messages too; the whole id if no
   * shorter one is.
   */
  shortId(line: string, id: string): string {
    const other = this.db.prepare(
      "SELECT 1 FROM messages WHERE line = ? AND id != ? AND substr(id, -?) = ? LIMIT 1",
    );
    for (let k = SHORT_ID_MIN; k < id.length; k++) {
      const suffix = id.slice(-k);
      if (other.get(line, id, k, suffix) === undefined) return suffix;
    }
    return id;
  }

  /**
   * The ids of messages kept here that start or end with `part` (already upper case, Crockford
   * base32), on `line` when given; at most `limit`, newest first.
   */
  messageIdsMatching(line: string | null, part: string, limit: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT id FROM messages WHERE (? IS NULL OR line = ?)
           AND (substr(id, 1, ?) = ? OR substr(id, -?) = ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(line, line, part.length, part, part.length, part, limit) as { id: string }[];
    return rows.map((r) => r.id);
  }

  /**
   * Messages of a subject, newest first: at most `limit`, older than `before` (a message id)
   * when given.
   */
  history(line: string, subject: string, limit: number, before?: string): StoredMessage[] {
    let ts = "9999-12-31T23:59:59.999Z";
    let id = "~"; // after every ULID character
    if (before !== undefined) {
      const ref = this.getMessage(before);
      // `before` must be a message of this line and subject; any other gives no page.
      if (ref === null || ref.line !== line || ref.subject !== subject) return [];
      ts = ref.ts;
      id = ref.id;
    }
    const rows = this.stmt["history"]?.all(line, subject, ts, id, limit) as Row[];
    return rows.map(toMessage);
  }

  /**
   * Recent non-system messages involving `seat` on `line`, newest first (seat.brief): sent by
   * `seat`, addressed directly to `seat.<seat>`, or delivered to `seat`. Uses bounded per-index
   * subqueries (`messages_by_subject`, covering `deliveries_by_seat_msg`, covering
   * `messages_by_from`) materialized into a small candidate set (`<= 3 * limit` rows) before
   * deduplication and PK lookup so none of the three subqueries ever triggers a table scan or a
   * temp B-tree sort.
   */
  recentSeatMessages(line: string, seat: string, limit: number): StoredMessage[] {
    if (limit <= 0) return [];
    const rows = this.db
      .prepare(
        `WITH cand(id) AS MATERIALIZED (
           SELECT id FROM (
             SELECT id FROM messages
             WHERE line = ? AND subject = ? AND from_kind != 'system'
             ORDER BY ts DESC, id DESC LIMIT ?
           )
           UNION ALL
           SELECT id FROM (
             SELECT d.message_id AS id FROM deliveries d
             WHERE d.line = ? AND d.seat = ? AND d.sender != 'system' AND d.sender NOT GLOB 'system:*'
             ORDER BY d.message_id DESC LIMIT ?
           )
           UNION ALL
           SELECT id FROM (
             SELECT id FROM messages
             WHERE line = ? AND from_kind = 'seat' AND from_name = ?
             ORDER BY ts DESC, id DESC LIMIT ?
           )
         )
         SELECT m.* FROM (SELECT DISTINCT id FROM cand) c
         CROSS JOIN messages m ON m.id = c.id
         WHERE m.line = ? AND m.from_kind != 'system'
         ORDER BY m.ts DESC, m.id DESC LIMIT ?`,
      )
      .all(line, `seat.${seat}`, limit, line, seat, limit, line, seat, limit, line, limit) as Row[];
    return rows.map(toMessage);
  }

  /**
   * Removes dedup records and run log events past their retention (Store.retention). Messages
   * and their deliveries are cleaned up by cleanup.ts, which calls this too.
   */
  prune(): { dedup: number; ids: number; events: number; wakes: number } {
    const now = this.now();
    const { dedupMs, eventsMs } = this.retention();
    const dedupBefore = new Date(now - dedupMs).toISOString();
    const eventsBefore = new Date(now - eventsMs).toISOString();
    const dedup = Number(this.stmt["pruneDedup"]?.run(dedupBefore).changes ?? 0);
    const ids = Number(this.stmt["pruneSeen"]?.run(dedupBefore).changes ?? 0);
    const events = Number(this.stmt["pruneEvents"]?.run(eventsBefore).changes ?? 0);
    // The usage limits look back a day at most (4.10).
    const wakes = this.usage.prune(new Date(now - WAKES_KEPT_MS).toISOString());
    // What came down from the relay: kept for the longer of the window and the retention.
    this.cloudLines.pruneDelivered(now, dedupMs);
    return { dedup, ids, events, wakes };
  }

  // ---- adapter declarations (4.14 `adapter`, 4.11 `session_only_env`) ----

  /**
   * An adapter said hello with `declaration`: it becomes its host's latest, and its session-only
   * variables are added to those of earlier declarations (none is dropped). A name that may not
   * be session-only is not kept, whatever checked it before.
   */
  recordAdapterDeclaration(declaration: AdapterDeclaration): void {
    const putName = this.db.prepare(
      "INSERT INTO session_only_env (host, name) VALUES (?, ?) ON CONFLICT DO NOTHING",
    );
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO adapter_declarations (host, declaration, declared) VALUES (?, ?, ?)
           ON CONFLICT (host) DO UPDATE SET declaration = excluded.declaration,
             declared = excluded.declared`,
        )
        .run(declaration.host, JSON.stringify(declaration), new Date(this.now()).toISOString());
      for (const name of declaration.session_only_env) {
        if (sessionOnlyRefusal(name) === null) putName.run(declaration.host, name);
      }
    });
  }

  /** Each host's latest declaration; one that no longer passes the checks is left out. */
  adapterDeclarations(): AdapterDeclaration[] {
    const rows = this.db
      .prepare("SELECT declaration FROM adapter_declarations ORDER BY host")
      .all() as { declaration: string }[];
    const out: AdapterDeclaration[] = [];
    for (const r of rows) {
      try {
        out.push(parseAdapter(JSON.parse(r.declaration)));
      } catch {
        // Written by another version, or damaged: as if never declared.
      }
    }
    return out;
  }

  /** Every session-only variable recorded, with the host whose adapter declared it. */
  sessionOnlyEnvByHost(): { host: string; name: string }[] {
    return this.db.prepare("SELECT host, name FROM session_only_env ORDER BY host, name").all() as {
      host: string;
      name: string;
    }[];
  }

  /**
   * Every session-only variable any adapter has declared (4.11), kept across restarts and while
   * the adapter is offline.
   */
  sessionOnlyEnv(): string[] {
    return (
      this.db.prepare("SELECT DISTINCT name FROM session_only_env ORDER BY name").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
  }

  /**
   * Takes away everything the store has of `line`, whose removal is under way (4.13 "清掉什么",
   * step 3), in one transaction with the record that it did, and with an `expired` entry in the
   * run log for each message that will not be delivered (as seat.unregister's).
   */
  clearLine(line: string): void {
    const live = (
      this.db.prepare("SELECT seq FROM instances WHERE line = ? AND ended IS NULL").all(line) as {
        seq: number;
      }[]
    ).map((r) => Number(r.seq));
    this.transaction(() => {
      const ts = new Date(this.now()).toISOString();
      const dropped = this.lineRemovals.clear(line);
      this.hours.forget(line);
      for (const d of dropped) {
        this.insertEvent({
          ts,
          type: "expired",
          line,
          seat: d.seat,
          subject: d.subject,
          message_id: d.messageId,
          reason: "unregistered",
        });
      }
      storeFaults.midClear?.();
    });
    this.identities.lineCleared(line, this.lineRemovals.get(line)?.seats ?? [], live);
  }

  /**
   * The removal of `line` is complete (4.13, step 6): remembered, told in the run log; if it is
   * the current line, the one named when it was begun is now, or `default` when none was.
   * Returns the new current line, or null when that did not change.
   */
  finishRemoval(line: string): string | null {
    return this.transaction(() => {
      const use = this.lineRemovals.get(line)?.use ?? "default";
      this.lineRemovals.finish(line);
      this.insertEvent({
        ts: new Date(this.now()).toISOString(),
        type: "line",
        line,
        action: "removed",
      });
      if (this.currentLine() !== line) return null;
      this.setCurrentLine(use);
      return use;
    });
  }

  /** The current line (4.13 "当前 line"): set by line.use; null while never set. */
  currentLine(): string | null {
    const r = this.db
      .prepare("SELECT value FROM local_settings WHERE key = 'current_line'")
      .get() as { value: string } | undefined;
    return r?.value ?? null;
  }

  setCurrentLine(line: string): void {
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES ('current_line', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(line);
  }

  /** What is remembered of the hub of one registration, by its place ("" the first). */
  hubSettings(hub: string): HubSettings {
    const its =
      this.settingsOf.get(hub) ?? new HubSettings(this.db, this.now, this.cloudNotices, hub);
    this.settingsOf.set(hub, its);
    return its;
  }

  /**
   * The account environments each host had in the local configuration last adopted (4.13
   * "拿掉一个账号或关掉一种宿主"), canonical, by host; null when none was recorded yet. Kept across
   * restarts: an account removed while the local process was not running is still found.
   */
  adoptedAccounts(): Record<string, string[]> | null {
    const r = this.db
      .prepare("SELECT value FROM local_settings WHERE key = 'adopted_accounts'")
      .get() as { value: string } | undefined;
    if (r === undefined) return null;
    const v = parseJson(r.value);
    if (!v.ok || typeof v.value !== "object" || v.value === null || Array.isArray(v.value)) {
      return null;
    }
    const out: Record<string, string[]> = Object.create(null);
    for (const [host, envs] of Object.entries(v.value as Record<string, unknown>)) {
      if (Array.isArray(envs) && envs.every((e) => typeof e === "string")) out[host] = envs;
    }
    return out;
  }

  setAdoptedAccounts(accounts: Record<string, string[]>): void {
    this.db
      .prepare(
        `INSERT INTO local_settings (key, value) VALUES ('adopted_accounts', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      )
      .run(JSON.stringify(accounts));
  }

  /** The pragmas in effect on this connection, as SQLite reports them (tests, doctor). */
  settings(): Record<string, unknown> {
    const get = (name: string) =>
      Object.values((this.db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown>) ?? {})[0];
    return Object.fromEntries(
      [
        "journal_mode",
        "synchronous",
        "foreign_keys",
        "fullfsync",
        "checkpoint_fullfsync",
        "user_version",
      ].map((n) => [n, get(n)]),
    );
  }

  /** Counts, for tests and diagnostics. */
  counts(): { messages: number; dedup: number; ids: number; events: number } {
    const count = (table: string) =>
      Number((this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
    return {
      messages: count("messages"),
      dedup: count("dedup"),
      ids: count("seen_ids"),
      events: count("events"),
    };
  }

  /** How many run log events of `type` on `line` were written at or after `since` (RFC 3339). */
  countEvents(line: string, type: RunEvent["type"], since: string): number {
    const r = this.db
      .prepare("SELECT count(*) AS n FROM events WHERE ts >= ? AND line = ? AND type = ?")
      .get(since, line, type) as { n: number };
    return Number(r.n);
  }

  /** Run log events, oldest first (tests). */
  events(): RunEvent[] {
    const rows = this.db.prepare("SELECT * FROM events ORDER BY seq").all() as Record<
      string,
      unknown
    >[];
    return rows.map(toEvent);
  }

  private dedupScope(m: StoredMessage): [string, string, string, string] | null {
    if (m.from.kind !== "source" || m.dedup_key === undefined) return null;
    return [m.line, m.from.name, m.subject, m.dedup_key];
  }

  private insertEvent(e: RunEvent): void {
    this.forPerson.logged(e.type, e.message_id);
    this.stmt["insertEvent"]?.run(
      e.ts,
      e.type,
      e.line ?? null,
      e.seat ?? null,
      e.subject ?? null,
      e.message_id ?? null,
      e.from === undefined ? null : JSON.stringify(e.from),
      e.mode ?? null,
      e.limited_by ?? null,
      e.reason ?? null,
      e.file ?? null,
      e.device ?? null,
      e.action ?? null,
      e.instance ?? null,
      setupJson(e),
      e.urgent === true ? 1 : null,
      e.urgent_ignored === true ? 1 : null,
    );
    if (this.inTransaction) this.pendingEvents.push(e);
    else this.notify(e);
  }
}

function toEvent(r: Record<string, unknown>): RunEvent {
  const e: RunEvent = { ts: r["ts"] as string, type: r["type"] as string };
  for (const k of [
    "line",
    "seat",
    "subject",
    "message_id",
    "mode",
    "limited_by",
    "reason",
    "file",
    "device",
    "action",
    "instance",
  ] as const) {
    if (r[k] !== null) e[k] = r[k] as string;
  }
  for (const k of ["urgent", "urgent_ignored"] as const) if (r[k] === 1) e[k] = true;
  if (r["from_json"] !== null)
    e.from = JSON.parse(r["from_json"] as string) as StoredMessage["from"];
  if (r["setup_json"] !== null && r["setup_json"] !== undefined) {
    Object.assign(e, JSON.parse(r["setup_json"] as string) as Partial<RunEvent>);
  }
  return e;
}

/**
 * What a run log event says of `urgent` (4.6): that the message is, and, for `deliveries` of it,
 * when it was not taken so.
 */
export function urgentFields(
  message: StoredMessage | null,
  deliveries: readonly { urgent?: boolean }[],
): Pick<RunEvent, "urgent" | "urgent_ignored"> {
  if (message?.urgent !== true) return {};
  const ignored = deliveries.some((d) => d.urgent !== true);
  return { urgent: true, ...(ignored ? { urgent_ignored: true } : {}) };
}

/** A setup event's own fields as one JSON object, or null for any other event. */
function setupJson(e: RunEvent): string | null {
  const o: Record<string, unknown> = {};
  for (const k of SETUP_FIELDS) if (e[k] !== undefined) o[k] = e[k];
  return Object.keys(o).length === 0 ? null : JSON.stringify(o);
}

type Row = Record<string, string | number | null>;

function toMessage(r: Row): StoredMessage {
  const kind = r["from_kind"] as string;
  const from: StoredMessage["from"] =
    kind === "seat"
      ? { kind, name: r["from_name"] as string, instance: r["from_instance"] as string }
      : kind === "source"
        ? { kind, name: r["from_name"] as string }
        : kind === "person"
          ? { kind, user: r["from_name"] as string | null }
          : { kind: "system" };
  const m: StoredMessage = {
    id: r["id"] as string,
    line: r["line"] as string,
    ts: r["ts"] as string,
    subject: r["subject"] as string,
    from,
    origin: r["origin"] as string,
    deliver: r["deliver"] as string,
    reply_to: (r["reply_to"] as string | null) ?? null,
    refs: JSON.parse(r["refs"] as string) as string[],
    body: r["body"] as string,
    sig: (r["sig"] as string | null | undefined) ?? null,
  };
  if (r["author"] !== null) m.author = r["author"] as string;
  if (r["dedup_key"] !== null) m.dedup_key = r["dedup_key"] as string;
  if (r["redelivered"] === 1) m.redelivered = true;
  if (r["urgent"] === 1) m.urgent = true;
  if (isMark(r["mark"])) m.mark = r["mark"];
  if (typeof r["parts"] === "string") m.parts = JSON.parse(r["parts"]) as Part[];
  if (typeof r["also_to"] === "string") m.also_to = JSON.parse(r["also_to"]) as string[];
  return m;
}
