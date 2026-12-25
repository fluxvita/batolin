// Notices for all of a user's devices (5.10): passkey.added, passkey.removed, passkey.reset,
// passkey.counter_regressed, device.added. Each has a sequence number counted per user. A device
// is given those past its cursor (in hello's notices, and pushed while online); its cursor moves
// only when it acknowledges (notice.ack, the highest consecutive seq it has recorded), so what it
// missed is given again and it drops repeats by seq. A notice is kept until every one of the
// user's devices that is not revoked has acknowledged it, and 90 days at most (a device offline
// longer must register again anyway).
//
// The connection layer delivers them: noticesFor() at hello, pollNotices() to push to devices
// online (the administrator's command writes from another process, so the running cloud polls),
// acknowledge() on notice.ack. These notices are guardrails: a session injected on a device can
// hold back the local warning.

import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";
import type { DeviceNotices } from "./server.ts";

/** How long a notice is kept at most (5.10: as the offline limit, 90 days). */
export const NOTICE_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
/** The most notices pollNotices() returns at once. */
const POLL_LIMIT = 500;

/** A notice as a device is given it: its event's fields, with its seq. */
export type Notice = { seq: number; event: string; at: number } & Record<string, unknown>;

/**
 * Records a notice for all of the user's devices, with the next seq for the user: from a counter
 * kept per user, never from the notices left (once they are all purged, numbering again from 1
 * would fall behind the devices' cursors and the next notice would never be given). Under the
 * write lock taken first (BEGIN IMMEDIATE, or the caller's transaction), so two writers (two
 * connections, two processes) neither take the same number nor fail on a stale snapshot. The
 * unique index on (user, seq) holds it in any case.
 */
export function addNotice(
  db: DatabaseSync,
  userId: string,
  event: Record<string, unknown> & { event: string },
  now: number,
): void {
  const insert = () => {
    const { last } = db
      .prepare(
        `INSERT INTO notice_counters (user_id, last) VALUES (?, 1)
         ON CONFLICT (user_id) DO UPDATE SET last = last + 1 RETURNING last`,
      )
      .get(userId) as { last: number };
    db.prepare("INSERT INTO user_notices (user_id, seq, event, at) VALUES (?, ?, ?, ?)").run(
      userId,
      last,
      JSON.stringify({ ...event, at: Math.floor(now / 1000) }),
      now,
    );
  };
  if (db.isTransaction) {
    insert();
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    insert();
    db.exec("COMMIT");
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * The notices' numbers are given again from here on, the storage having gone back (a hub restored
 * from a backup): another `notices_id`, so that no device takes a new notice for one it has.
 */
export function renumberNotices(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO notices_numbering (one, id) VALUES (1, ?)
     ON CONFLICT (one) DO UPDATE SET id = excluded.id`,
  ).run(randomBytes(16).toString("base64url"));
}

export class Notices implements DeviceNotices {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(
    db: DatabaseSync,
    now: () => number = Date.now,
    log: (line: string) => void = () => {},
  ) {
    this.db = db;
    this.now = now;
    this.log = log;
  }

  /**
   * A stored notice as a device is given it; null (logged) for one that cannot be read, which is
   * skipped rather than holding up every notice after it.
   */
  private notice(r: { seq: number; event: string }): Notice | null {
    try {
      return toNotice(r);
    } catch (err) {
      this.log(`notice ${r.seq} cannot be read, skipped: ${String(err)}`);
      return null;
    }
  }

  /**
   * Starts a newly registered device's cursor at its user's latest notice: it is not given what
   * came before it (5.10). Called in the registration's transaction, after its device.added. A
   * cursor already there (a device registered again) only moves forward, as every cursor does.
   */
  startCursor(device: string): void {
    this.db
      .prepare(
        `INSERT INTO device_notice_cursors (device, delivered_to)
         SELECT d.id, coalesce((SELECT last FROM notice_counters WHERE user_id = d.user), 0)
         FROM devices d WHERE d.id = ?
         ON CONFLICT (device) DO UPDATE
           SET delivered_to = max(delivered_to, excluded.delivered_to)`,
      )
      .run(device);
  }

  /** What the numbering is called (hello's `notices_id`); null for the first one. */
  numbering(): string | null {
    const r = this.db.prepare("SELECT id FROM notices_numbering").get() as
      | { id: string }
      | undefined;
    return r?.id ?? null;
  }

  /** The notices the device has not acknowledged, oldest first (hello's `notices`). */
  noticesFor(device: string): Notice[] {
    const rows = this.db
      .prepare(
        `SELECT n.seq, n.event FROM devices d
         JOIN user_notices n ON n.user_id = d.user
         LEFT JOIN device_notice_cursors c ON c.device = d.id
         WHERE d.id = ? AND n.seq > coalesce(c.delivered_to, 0)
         ORDER BY n.seq`,
      )
      .all(device) as { seq: number; event: string }[];
    return rows.map((r) => this.notice(r)).filter((n): n is Notice => n !== null);
  }

  /**
   * notice.ack (5.10): the device has recorded every notice up to `seq`. The cursor only moves
   * forward, and never past the user's latest notice. bad_request for a seq that is not a
   * non-negative integer.
   */
  acknowledge(device: string, seq: unknown): void {
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
      throw new ControlError("bad_request", "seq is a non-negative integer");
    }
    this.db
      .prepare(
        `INSERT INTO device_notice_cursors (device, delivered_to)
         SELECT d.id, min(?2, coalesce((SELECT last FROM notice_counters WHERE user_id = d.user), 0))
         FROM devices d WHERE d.id = ?1
         ON CONFLICT (device) DO UPDATE
           SET delivered_to = max(delivered_to, excluded.delivered_to)`,
      )
      .run(device, seq);
  }

  /**
   * Notices recorded after `sinceId` (an opaque, increasing position; 0 to start), oldest first,
   * for pushing to the devices online: each with its user, and the position to poll from next.
   */
  pollNotices(sinceId: number): { next: number; notices: { user: string; notice: Notice }[] } {
    const rows = this.db
      .prepare(`SELECT id, user_id, seq, event FROM user_notices WHERE id > ? ORDER BY id LIMIT ?`)
      .all(sinceId, POLL_LIMIT) as { id: number; user_id: string; seq: number; event: string }[];
    return {
      next: rows.at(-1)?.id ?? sinceId,
      notices: rows.flatMap((r) => {
        const notice = this.notice(r);
        return notice === null ? [] : [{ user: r.user_id, notice }];
      }),
    };
  }

  /** The position pollNotices() continues from now (the latest notice recorded). */
  latest(): number {
    const r = this.db.prepare("SELECT max(id) AS id FROM user_notices").get() as {
      id: number | null;
    };
    return r.id ?? 0;
  }

  /**
   * Removes the notices every one of their user's devices that is not revoked has acknowledged
   * (a device without a cursor yet holds them all), and any older than 90 days.
   */
  purge(): void {
    const now = this.now();
    this.db.prepare("DELETE FROM user_notices WHERE at <= ?").run(now - NOTICE_KEEP_MS);
    this.db
      .prepare(
        // A user with no device that is not revoked: min() is NULL and nothing goes (but by age).
        `DELETE FROM user_notices AS n
         WHERE n.seq <= (
             SELECT min(coalesce(c.delivered_to, 0)) FROM devices d
             LEFT JOIN device_notice_cursors c ON c.device = d.id
             WHERE d.user = n.user_id AND d.revoked_at IS NULL)`,
      )
      .run();
  }
}

function toNotice(r: { seq: number; event: string }): Notice {
  return { ...(JSON.parse(r.event) as { event: string; at: number }), seq: r.seq };
}
