// The messages seats wrote to the person here (4.13 "给你的", 4.14 person.inbox, decision 0055), and
// what became of each: read, dismissed, answered. Whose a message is is noted when it is kept, not
// made out from the address there is now: the line may have left the hub since, the device may be
// another account's. On this computer only; a row goes with its message (removeFinishedMessages).

import type { DatabaseSync } from "node:sqlite";
import { encodeSegment, LOCAL_PERSON } from "@fluxvita/batolin-protocol/subjects.ts";
import type { StoredMessage } from "./store.ts";

/**
 * `cloud`: what the hub or cloud is known by (cloud_cache_owner's) whose user it was to, null for
 * the person of a line only here, '' when it was kept before this was noted. An answer that did
 * not arrive (`failed`) answers nothing. Those kept before count as read, and wait for nothing.
 */
export const FOR_PERSON = `
  CREATE TABLE for_person (
    message_id TEXT PRIMARY KEY,
    cloud      TEXT,
    read       INTEGER NOT NULL DEFAULT 0,
    dismissed  INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE person_answers (
    message_id TEXT PRIMARY KEY,
    question   TEXT NOT NULL,
    failed     INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX person_answers_by_question ON person_answers (question);
  INSERT INTO for_person (message_id, cloud, read, dismissed)
    SELECT id, CASE WHEN subject = 'person.local' THEN NULL ELSE '' END, 1, 1 FROM messages
    WHERE from_kind = 'seat' AND subject LIKE 'person.%';
`;

/**
 * The run log's events by which a message did not arrive: refused, never sent, too late; dropped
 * while it waited here, the rules changed since (`rejected`) or its seat gone (`expired`).
 */
const NOT_ARRIVED: ReadonlySet<string> = new Set(["rejected", "not_sent", "expired"]);

export type MarkAs = "read" | "dismissed";

/** What local.status says of them (4.14 `for_you`). */
export interface ForYou {
  unread: number;
  questions: number;
}

export interface InboxState {
  read: boolean;
  answered: boolean;
  dismissed: boolean;
}

const ANSWERED =
  "EXISTS (SELECT 1 FROM person_answers a WHERE a.question = f.message_id AND a.failed = 0)";
const WAITING = `(m.mark = 'question' AND f.dismissed = 0 AND NOT ${ANSWERED})`;
const FROM = "FROM for_person f JOIN messages m ON m.id = f.message_id";

export class ForPerson {
  private readonly db: DatabaseSync;
  /** Told that something of them changed, in the transaction that changed it. */
  onChange: () => void = () => {};

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** `m` was kept just now, in the caller's transaction. */
  kept(m: StoredMessage): void {
    if (m.from.kind === "seat" && m.subject.startsWith("person.")) {
      this.db
        .prepare(
          `INSERT INTO for_person (message_id, cloud)
           VALUES (?, ${m.subject === LOCAL_PERSON ? "NULL" : "coalesce((SELECT origin FROM cloud_cache_owner WHERE id = 1), '')"})`,
        )
        .run(m.id);
      this.onChange();
      return;
    }
    if (m.from.kind !== "person" || m.reply_to === null) return;
    // An answer the person wrote is one they have read what it answers for.
    const theirs = this.db
      .prepare("UPDATE for_person SET read = 1 WHERE message_id = ?")
      .run(m.reply_to);
    if (Number(theirs.changes) === 0) return;
    this.db
      .prepare("INSERT OR IGNORE INTO person_answers (message_id, question) VALUES (?, ?)")
      .run(m.id, m.reply_to);
    this.onChange();
  }

  /**
   * The run log took an event of message `id`: an answer that did not arrive answers nothing. One
   * handed to its session did, whatever is dropped of it later (an ack that never came).
   */
  logged(type: string, id: string | undefined): void {
    if (id === undefined || !NOT_ARRIVED.has(type)) return;
    const r = this.db
      .prepare(
        `UPDATE person_answers SET failed = 1 WHERE message_id = ?1
           AND NOT EXISTS (SELECT 1 FROM events WHERE message_id = ?1 AND type = 'handed')`,
      )
      .run(id);
    if (Number(r.changes) > 0) this.onChange();
  }

  /** Message `id` was removed (its retention over), in the caller's transaction. */
  removed(id: string): void {
    const r = this.db.prepare("DELETE FROM for_person WHERE message_id = ?").run(id);
    if (Number(r.changes) === 0) return;
    this.db.prepare("DELETE FROM person_answers WHERE question = ?").run(id);
    this.onChange();
  }

  /**
   * Whose are shown (0055): a line's only here, always; on a hub or cloud, those to the account
   * this device is of there now, and every account's while it is of none.
   */
  private mine(): { sql: string; args: string[] } {
    const owner = this.db
      .prepare("SELECT origin, user FROM cloud_cache_owner WHERE id = 1")
      .get() as { origin: string; user: string | null } | undefined;
    if (owner === undefined) return { sql: "1", args: [] };
    // Not told yet whose it is: nobody's but the person's of this computer alone.
    if (owner.user === null) return { sql: "f.cloud IS NULL", args: [] };
    return {
      sql: "(f.cloud IS NULL OR (f.cloud IN (?, '') AND m.subject = ?))",
      args: [owner.origin, `person.${encodeSegment(owner.user)}`],
    };
  }

  counts(): ForYou {
    const { sql, args } = this.mine();
    const r = this.db
      .prepare(
        `SELECT coalesce(sum(f.read = 0), 0) AS unread, coalesce(sum(${WAITING}), 0) AS questions
         ${FROM} WHERE ${sql}`,
      )
      .get(...args) as { unread: number; questions: number };
    return { unread: Number(r.unread), questions: Number(r.questions) };
  }

  /** The newest `limit` before message `before` (its id), or only those that wait for an answer. */
  page(o: { waiting: boolean; before?: string; limit: number }): ({ id: string } & InboxState)[] {
    const { sql, args } = this.mine();
    const rows = this.db
      .prepare(
        `SELECT f.message_id AS id, f.read, f.dismissed, ${ANSWERED} AS answered ${FROM}
         WHERE ${sql}${o.waiting ? ` AND ${WAITING}` : ""}${o.before === undefined ? "" : " AND f.message_id < ?"}
         ORDER BY f.message_id DESC LIMIT ?`,
      )
      .all(...args, ...(o.before === undefined ? [] : [o.before]), o.limit) as {
      id: string;
      read: number;
      dismissed: number;
      answered: number;
    }[];
    return rows.map((r) => ({
      id: r.id,
      read: r.read === 1,
      answered: r.answered === 1,
      dismissed: r.dismissed === 1,
    }));
  }

  /**
   * Notes `ids` as read, or as needing no answer (read too), in the caller's transaction. False,
   * nothing noted, when one is not this person's.
   */
  mark(ids: readonly string[], as: MarkAs): boolean {
    const { sql, args } = this.mine();
    const is = this.db.prepare(`SELECT 1 ${FROM} WHERE f.message_id = ? AND ${sql}`);
    if (!ids.every((id) => is.get(id, ...args) !== undefined)) return false;
    const set = this.db.prepare(
      `UPDATE for_person SET read = 1${as === "dismissed" ? ", dismissed = 1" : ""} WHERE message_id = ?`,
    );
    for (const id of ids) set.run(id);
    this.onChange();
    return true;
  }
}
