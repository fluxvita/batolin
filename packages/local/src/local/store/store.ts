import { type BigIntStats, lstatSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { sessionOnlyRefusal } from "../../env.ts";
import { createOwnFile } from "../../files.ts";
import { UnsafeHomeError } from "../../home.ts";
import { type AdapterDeclaration, parseAdapter } from "../../protocol/hello.ts";
import { Identities } from "./identities.ts";
import { LauncherRecords } from "./launcher.ts";
import { Messaging, type NewDelivery } from "./messaging.ts";
import { MIGRATIONS } from "./schema.ts";
import { UsageRecords, WAKES_KEPT_MS } from "./usage.ts";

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

/** The store cannot be used: a refusal to start, with the reason. */
export class StoreError extends UnsafeHomeError {}

/** A message as stored: the 4.14 message object. */
export interface StoredMessage {
  id: string;
  line: string;
  ts: string;
  subject: string;
  from:
    | { kind: "seat"; name: string; instance: string }
    | { kind: "source"; name: string }
    | { kind: "system" };
  origin: string;
  deliver: string;
  reply_to: string | null;
  refs: string[];
  author?: string;
  dedup_key?: string;
  body: string;
  /**
   * The sending device's signature (5.6), a string or null: always null while there is only
   * the local layer. Filled by the sending device's local process, never by the caller; kept
   * and given out as received, not checked. Always present in the message object.
   */
  sig: string | null;
  redelivered?: boolean;
}

/** A run log event (4.14). */
export interface RunEvent {
  ts: string;
  type: string;
  /** Absent on device-wide events (4.14): the local configuration's `files`, the launcher limits. */
  line?: string;
  seat?: string;
  subject?: string;
  message_id?: string;
  from?: StoredMessage["from"];
  mode?: string;
  limited_by?: string;
  reason?: string;
  /** `files` events: the file, relative to the data directory (4.14). */
  file?: string;
}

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
} = { midAccept: null, afterCommit: null, afterCheck: null, midMigration: null };

const SIDE_FILES = ["", "-wal", "-shm"] as const;

/**
 * Checks the store's files before SQLite opens them. node:sqlite opens by path and takes no
 * descriptor, so the open itself cannot use O_NOFOLLOW: instead each file that exists must be
 * a regular file owned by the effective user with one link (no symbolic link, FIFO or hard
 * link left there), and a missing database is created first with createOwnFile. Between this
 * check and the open only the same user can change the files (the directory passed its 4.2
 * check): a guardrail, not a boundary. Returns the database file's identity.
 */
function checkFiles(path: string): { dev: bigint; ino: bigint } {
  checkExisting(path, SIDE_FILES);
  try {
    createOwnFile(path, ""); // an empty file is an empty SQLite database
  } catch (err) {
    throw new StoreError(`cannot create ${path}: ${(err as Error).message}`);
  }
  try {
    const st = lstatSync(path, { bigint: true });
    return { dev: st.dev, ino: st.ino };
  } catch (err) {
    throw new StoreError(`cannot inspect ${path}: ${(err as NodeJS.ErrnoException).code ?? err}`);
  }
}

/**
 * Each of `path` + suffix that exists must be a regular file (not a symbolic link, FIFO, …)
 * owned by the effective user, with one link.
 */
function checkExisting(path: string, suffixes: readonly string[]): void {
  const euid = process.geteuid?.() ?? -1;
  for (const suffix of suffixes) {
    const file = `${path}${suffix}`;
    let st: BigIntStats;
    try {
      st = lstatSync(file, { bigint: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw new StoreError(`cannot inspect ${file}: ${(err as NodeJS.ErrnoException).code ?? err}`);
    }
    if (!st.isFile()) throw new StoreError(`${file} is not a regular file`);
    if (st.uid !== BigInt(euid))
      throw new StoreError(`${file} is owned by uid ${st.uid}, not by uid ${euid}`);
    if (st.nlink !== 1n) throw new StoreError(`${file} has ${st.nlink} hard links; expected 1`);
  }
}

export class Store {
  /** Seats, instances, sources and credentials. */
  readonly identities: Identities;
  /** The launcher's records (4.8). */
  readonly launcher: LauncherRecords;
  /** Subscriptions, caps, deliveries and host tags (4.4, 4.6, 4.10). */
  readonly messaging: Messaging;
  /** The wakes the usage limits count (4.10). */
  readonly usage: UsageRecords;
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
    this.launcher = new LauncherRecords(db);
    this.messaging = new Messaging(db, now);
    this.usage = new UsageRecords(db, now);
    // Launches an earlier local process left pending can no longer be reported to this one.
    this.identities.orphanLeftoverLaunches();
    this.stmt = {
      messageById: db.prepare("SELECT * FROM messages WHERE id = ?"),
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
           deliver, reply_to, refs, author, dedup_key, body, redelivered, sig)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      upsertDedup: db.prepare(
        `INSERT INTO dedup (line, source, subject, dedup_key, message_id, ts) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (line, source, subject, dedup_key) DO UPDATE SET message_id = excluded.message_id, ts = excluded.ts`,
      ),
      insertEvent: db.prepare(
        `INSERT INTO events (ts, type, line, seat, subject, message_id, from_json, mode, limited_by, reason, file)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    const checked = checkFiles(path);
    storeFaults.afterCheck?.();
    let db: DatabaseSync;
    try {
      db = new DatabaseSync(path);
    } catch (err) {
      throw new StoreError(`cannot open ${path}: ${(err as Error).message}`);
    }
    try {
      const file = (
        db.prepare("PRAGMA database_list").all() as { name: string; file: string }[]
      ).find((d) => d.name === "main")?.file;
      const opened = file === undefined || file === "" ? null : lstatSync(file, { bigint: true });
      if (opened === null || opened.dev !== checked.dev || opened.ino !== checked.ino) {
        throw new StoreError(`the store opened is not ${path} as checked (${file ?? "no file"})`);
      }
      const macos = process.platform === "darwin";
      const fullfsync = macos && options.fullfsync !== false;
      setPragma(db, "journal_mode", "WAL", "wal");
      setPragma(db, "synchronous", "FULL", 2);
      setPragma(db, "foreign_keys", "ON", 1);
      if (macos) {
        setPragma(db, "fullfsync", fullfsync ? "ON" : "OFF", fullfsync ? 1 : 0);
        setPragma(db, "checkpoint_fullfsync", fullfsync ? "ON" : "OFF", fullfsync ? 1 : 0);
      }
      migrate(db, path);
      // SQLite opened (or created) -wal and -shm itself, after the check: check them again
      // under the same rules, so one planted in between is not kept in use.
      checkExisting(path, ["-wal", "-shm"]);
    } catch (err) {
      db.close();
      throw err instanceof StoreError
        ? err
        : new StoreError(`cannot set up ${path}: ${(err as Error).message}`);
    }
    return new Store(db, options.now ?? Date.now);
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
  ): { id: string; duplicate: boolean } {
    const result = this.transaction(() => {
      const r = this.acceptInTransaction(message, deliveries, events);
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
      from.kind === "system" ? null : from.name,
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
    );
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
   * without a line; optionally from/to (RFC 3339, inclusive), one seat, events with a
   * sequence number below `before`. Each comes with its sequence number (the page token).
   */
  queryEvents(filter: {
    line: string;
    from?: string;
    to?: string;
    seat?: string;
    before?: number;
    limit: number;
  }): { seq: number; event: RunEvent }[] {
    const where = ["(line = ? OR line IS NULL)"];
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

  getMessage(id: string): StoredMessage | null {
    const row = this.stmt["messageById"]?.get(id) as Row | undefined;
    return row === undefined ? null : toMessage(row);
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
  ] as const) {
    if (r[k] !== null) e[k] = r[k] as string;
  }
  if (r["from_json"] !== null)
    e.from = JSON.parse(r["from_json"] as string) as StoredMessage["from"];
  return e;
}

type Row = Record<string, string | number | null>;

function toMessage(r: Row): StoredMessage {
  const kind = r["from_kind"] as string;
  const from: StoredMessage["from"] =
    kind === "seat"
      ? { kind, name: r["from_name"] as string, instance: r["from_instance"] as string }
      : kind === "source"
        ? { kind, name: r["from_name"] as string }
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
  return m;
}

/** Sets a pragma and reads it back; throws StoreError if the value did not take. */
function setPragma(db: DatabaseSync, name: string, value: string, expect: string | number): void {
  db.exec(`PRAGMA ${name} = ${value}`);
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined;
  const got = row === undefined ? undefined : Object.values(row)[0];
  if (got !== expect) {
    throw new StoreError(`PRAGMA ${name} is ${JSON.stringify(got)} after setting it to ${value}`);
  }
}

/** Applies the migrations not yet applied; refuses a store newer than this code. */
function migrate(db: DatabaseSync, path: string): void {
  const version = Number(
    (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
  );
  if (version > MIGRATIONS.length) {
    throw new StoreError(
      `${path} has schema version ${version}, newer than this batolin knows (${MIGRATIONS.length}); ` +
        "it was written by a newer version",
    );
  }
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(MIGRATIONS[v] as string);
      storeFaults.midMigration?.(v + 1);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw new StoreError(
        `migrating ${path} to version ${v + 1} failed: ${(err as Error).message}`,
      );
    }
  }
}
