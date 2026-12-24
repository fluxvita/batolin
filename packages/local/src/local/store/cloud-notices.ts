// The store's record of the cloud's notices (migration CLOUD_NOTICES; 5.10): each kept once per
// device by its seq, the cursor of what was acknowledged, and which were shown on the command
// line. Guardrails: a session can change the data directory, and so suppress what is shown.

import type { DatabaseSync, StatementSync } from "node:sqlite";

/** The notice events (5.10). */
export type NoticeEvent =
  | "passkey.added"
  | "device.added"
  | "passkey.reset"
  | "passkey.removed"
  | "passkey.counter_regressed"
  // A LAN hub's (5.11).
  | "confirm_key.added"
  | "confirm_key.revoked"
  | "user.reset";

/** A notice as the cloud sent it, checked. */
export interface Notice {
  seq: number;
  event: NoticeEvent;
  /** When it happened on the cloud (as the cloud gives it). */
  at: number;
  /** device.added, confirm_key.added, confirm_key.revoked: the device's name. */
  device_name: string | null;
  /**
   * device.added: how it joined (device_code, join_key); confirm_key.added, confirm_key.revoked,
   * user.reset: the device it was confirmed on (`by`), or null.
   */
  method: string | null;
  /** confirm_key.added: which key, when the hub said (an older one does not). */
  key?: NoticeKey;
}

/** The confirm key a confirm_key.added notice is of (5.11). */
export interface NoticeKey {
  /** The device it is, by its id. */
  device_id: string;
  /** The public key's RFC 7638 thumbprint. */
  key: string;
  /** Whether it is the first the hub has of that device. */
  first: boolean;
}

/** A notice as kept: when it came, and when the command line showed it. */
export interface KeptNotice extends Notice {
  received_at: number;
  shown_at: number | null;
}

/** How long a notice is kept: as long as the cloud keeps it (5.10, 90 days). */
export const NOTICE_RETENTION_MS = 90 * 24 * 3600 * 1000;

export class CloudNotices {
  private readonly now: () => number;
  private readonly stmt: Record<string, StatementSync>;

  constructor(db: DatabaseSync, now: () => number) {
    this.now = now;
    this.stmt = {
      insert: db.prepare(
        `INSERT OR IGNORE INTO cloud_notices
           (device_id, seq, event, at, device_name, method, received_at, key_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      seqsFrom: db.prepare(
        "SELECT seq FROM cloud_notices WHERE device_id = ? AND seq > ? ORDER BY seq",
      ),
      lowest: db.prepare("SELECT MIN(seq) AS seq FROM cloud_notices WHERE device_id = ?"),
      acked: db.prepare("SELECT acked FROM cloud_notice_cursor WHERE device_id = ?"),
      setAcked: db.prepare(
        `INSERT INTO cloud_notice_cursor (device_id, acked) VALUES (?, ?)
         ON CONFLICT (device_id) DO UPDATE SET acked = MAX(acked, excluded.acked)`,
      ),
      unshown: db.prepare(
        "SELECT * FROM cloud_notices WHERE device_id = ? AND shown_at IS NULL ORDER BY seq",
      ),
      markShown: db.prepare(
        "UPDATE cloud_notices SET shown_at = ? WHERE device_id = ? AND seq = ? AND shown_at IS NULL",
      ),
      sweep: db.prepare("DELETE FROM cloud_notices WHERE received_at < ?"),
      latest: db.prepare(
        "SELECT MAX(at) AS at FROM cloud_notices WHERE device_id = ? AND event = ?",
      ),
      placeholder: db.prepare(
        `INSERT OR IGNORE INTO cloud_notices
           (device_id, seq, event, at, device_name, method, received_at, shown_at)
         VALUES (?, ?, 'invalid', 0, NULL, NULL, ?, ?)`,
      ),
    };
  }

  private st(name: string): StatementSync {
    const statement = this.stmt[name];
    if (statement === undefined) throw new Error(`no statement ${name}`);
    return statement;
  }

  /** Keeps a notice for `deviceId`; false if it was kept already (the same seq). */
  keep(deviceId: string, n: Notice): boolean {
    const r = this.st("insert").run(
      deviceId,
      n.seq,
      n.event,
      n.at,
      n.device_name,
      n.method,
      this.now(),
      n.key === undefined ? null : JSON.stringify(n.key),
    );
    return Number(r.changes) > 0;
  }

  /**
   * Keeps a placeholder under `seq` for a notice that did not check out: shown already, so that
   * nothing is shown of it, and counted as kept so that the ones after it are acknowledged.
   */
  keepPlaceholder(deviceId: string, seq: number): void {
    const now = this.now();
    this.st("placeholder").run(deviceId, seq, now, now);
  }

  /**
   * The first seq missing above `after` when a later one is kept (a gap the cloud left), or
   * null. `after` null: from the lowest kept.
   */
  gapAfter(deviceId: string, after: number | null): number | null {
    let last = after;
    for (const row of this.st("seqsFrom").all(deviceId, after ?? -1) as { seq: number }[]) {
      if (last !== null && row.seq !== last + 1) return last + 1;
      last = row.seq;
    }
    return null;
  }

  /** The seq last acknowledged for `deviceId`, or null. */
  acked(deviceId: string): number | null {
    const row = this.st("acked").get(deviceId) as { acked: number } | undefined;
    return row?.acked ?? null;
  }

  /**
   * The highest seq kept with none missing below it (5.10 notice.ack): from the one after the
   * last acknowledged, or, before any, from the lowest kept (the cloud starts a device's cursor
   * where it joined). Null when there is nothing new to acknowledge.
   */
  contiguous(deviceId: string): number | null {
    const acked = this.acked(deviceId);
    let last: number;
    if (acked === null) {
      const low = (this.st("lowest").get(deviceId) as { seq: number | null }).seq;
      if (low === null) return null;
      last = low - 1;
    } else {
      last = acked;
    }
    const start = last;
    for (const row of this.st("seqsFrom").all(deviceId, last) as { seq: number }[]) {
      if (row.seq !== last + 1) break;
      last = row.seq;
    }
    return last > start ? last : null;
  }

  /** Records that the cloud was told `seq` (it never goes back). */
  setAcked(deviceId: string, seq: number): void {
    this.st("setAcked").run(deviceId, seq);
  }

  /** The notices of `deviceId` not shown yet, oldest first. */
  unshown(deviceId: string): KeptNotice[] {
    return (this.st("unshown").all(deviceId) as Record<string, unknown>[]).map((r) => ({
      seq: r["seq"] as number,
      event: r["event"] as NoticeEvent,
      at: r["at"] as number,
      device_name: (r["device_name"] as string | null) ?? null,
      method: (r["method"] as Notice["method"]) ?? null,
      ...(typeof r["key_json"] === "string" ? { key: JSON.parse(r["key_json"]) as NoticeKey } : {}),
      received_at: r["received_at"] as number,
      shown_at: null,
    }));
  }

  /** Marks these notices of `deviceId` shown. */
  markShown(deviceId: string, seqs: readonly number[]): void {
    const at = this.now();
    for (const seq of seqs) this.st("markShown").run(at, deviceId, seq);
  }

  /** When the latest notice of `event` kept for `deviceId` happened (Unix seconds), or null. */
  latest(deviceId: string, event: NoticeEvent): number | null {
    const r = this.st("latest").get(deviceId, event) as { at: number | null } | undefined;
    return r?.at ?? null;
  }

  /** Removes notices received before the retention; returns how many. */
  sweep(): number {
    const r = this.st("sweep").run(this.now() - NOTICE_RETENTION_MS);
    return Number(r.changes);
  }
}
