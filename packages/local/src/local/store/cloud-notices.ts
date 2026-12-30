// The store's record of the cloud's notices (migration CLOUD_NOTICES; 5.10): each kept once per
// device by its seq, the cursor of what was acknowledged, and which were shown on the command
// line. Guardrails: a session can change the data directory, and so suppress what is shown.

import { randomUUID } from "node:crypto";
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
  | "user.reset"
  | "line.removed"
  | "hub.superseded"
  /** To the administrator: a pairing code was used (0053). */
  | "pair_code.used"
  /** To the administrator: a reset code was used, or spoilt by wrong ones (0053). */
  | "reset_code.used"
  | "reset_code.spoilt"
  /** Of invitations (5.11 "邀请"): to whom it is for, then to the line's owner. */
  | "invite.waiting"
  | "invite.accepted"
  | "invite.declined"
  | "invite.expired"
  | "invite.opened"
  | "admission.asked"
  | "admission.crowded"
  | "confirm_key.first"
  /** An account was removed (5.11 "删除账号"): to the administrator, and to owners of its lines. */
  | "user.removed"
  /** Of a person off a line (5.10): to its owner, that they left; to them, on all their devices. */
  | "collaborator.left"
  | "collaborator.removed"
  /** This device's own word: the session the person chose has its seat, or has not (5.11). */
  | "join_seated"
  | "join_not_seated"
  /** This computer's own, of no hub: an open seat runs commands without asking now (0065). */
  | "seat_stopped_asking";

/** seat_stopped_asking: which seat, and everybody it is open to. */
export interface NoticeUnasked {
  line: string;
  seat: string;
  users: { user: string; name: string }[];
}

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
  unasked?: NoticeUnasked;
  /** confirm_key.added: which key, when the hub said (an older one does not). */
  key?: NoticeKey;
  /** device.added on a LAN hub: which device, by which proposal; an older hub does not say. */
  approval?: NoticeApproval;
  /** device.added, confirm_key.added: as the hub was restored from a backup, on that device (0052). */
  restored?: true;
  /**
   * line.removed: which line, and whether it was asked for on this computer (5.10).
   * collaborator.removed: which line, whose, and as `own` whether they left by themselves.
   */
  removed?: NoticeRemoved;
  /** pair_code.used, reset_code.used, reset_code.spoilt: whose account it is, and the device's check code. */
  pairing?: NoticePairing;
  /** invite.*, collaborator.left: which line, and the other person's account. */
  invite?: NoticeInvite;
  /** user.removed: which. */
  account?: NoticeAccount;
  /** join_seated, join_not_seated: which session, by the name its host gives it, and its seat. */
  seated?: NoticeSeated;
  /** hub.superseded: the other hub (5.11). */
  other?: NoticeOther;
}

/** The other hub a hub.superseded notice is of: its certificate's code, and its own word. */
export interface NoticeOther {
  /** The certificate (its fingerprint) of the hub that told of it. */
  of: string;
  code: string;
  address: string;
  /** Since when it runs (Unix seconds). */
  since: number;
}

export interface NoticeSeated {
  line: string;
  seat: string;
  session: string | null;
  /** join_seated: whether being told of it wakes the session; if not, the person tells it. */
  woken?: boolean;
  /** join_not_seated: it is known to run commands without asking by now, or anything else. */
  why?: "never" | "other";
}

/** An account removed; `lines`: the receiver's own it took part in, null to the administrator. */
export interface NoticeAccount {
  account: string;
  lines: string[] | null;
}

/** What a notice of an invitation is of (5.11). */
export interface NoticeInvite {
  line: string;
  account: string;
  /** invite.accepted: what it opened (`now`), or will once the owner said whose computer it is. */
  opens?: "now" | "waiting" | "none";
  /** The owner's own names it is about, as the rules have them. */
  match?: OpenedName[];
  /** `waiting`: the computers nobody has compared, and until when it waits (Unix ms). */
  devices?: DeviceToAskOf[];
  until?: number;
}

/** A name, or all that begin with a prefix (4.15). */
export type OpenedName = string | { prefix: string };

/** A computer whose person is to be asked for its check code. */
export interface DeviceToAskOf {
  device_name: string;
  check_code: string;
}

/** What a notice of a code the administrator gave is of (5.11). */
export interface NoticePairing {
  account: string;
  check_code: string;
  /** confirm_key.first: whether this person administers the hub, and may remove the account. */
  admin?: true;
}

/** The line a line.removed notice is of, as it is kept. */
export interface NoticeRemoved {
  line: string;
  own: boolean;
  /** Its owner, when it went with their account. */
  account?: string;
}

/** The approval a device.added notice is of (5.11). */
export interface NoticeApproval {
  device_id: string;
  proposal_id: string;
}

/** The confirm key a confirm_key.added notice is of (5.11). */
export interface NoticeKey {
  /** The device it is, by its id. */
  device_id: string;
  /** The public key's RFC 7638 thumbprint. */
  key: string;
  /** Whether it is the first the hub has of that device. */
  first: boolean;
  /** Registered with a reset code (5.11). */
  how?: "reset_code";
}

/**
 * A notice as kept: when it came, when it was said (the command line showed it, or the person put
 * it away on the page), and when it was put away. `id`: its own, whatever the hub numbers it.
 */
export interface KeptNotice extends Notice {
  id: string;
  received_at: number;
  shown_at: number | null;
  put_away_at: number | null;
}

/** How long a notice is kept: as long as the cloud keeps it (5.10, 90 days). */
export const NOTICE_RETENTION_MS = 90 * 24 * 3600 * 1000;

/**
 * How long an approval made on this device is remembered (5.11): longer than the notices of it,
 * which come after it, or one not said would turn up as news once the approval was forgotten.
 */
export const APPROVAL_RETENTION_MS = NOTICE_RETENTION_MS + 24 * 3600 * 1000;

/** 2^62, as SQL reads it: farther from 0 than any seq (2^53 at most) in either direction. */
const FAR = "4611686018427387904";

export class CloudNotices {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly stmt: Record<string, StatementSync>;
  /** Told when what is there, or was said of it, changes (local.follow's `notices`). */
  onChange: () => void = () => {};

  constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
    this.stmt = {
      insert: db.prepare(
        `INSERT OR IGNORE INTO cloud_notices
           (device_id, seq, event, at, device_name, method, received_at, key_json, id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      isKept: db.prepare("SELECT 1 FROM cloud_notices WHERE device_id = ? AND seq = ?"),
      seqsFrom: db.prepare(
        "SELECT seq FROM cloud_notices WHERE device_id = ? AND seq > ? ORDER BY seq",
      ),
      // From 1: below are those of an earlier numbering (renumbered).
      lowest: db.prepare(
        "SELECT MIN(seq) AS seq FROM cloud_notices WHERE device_id = ? AND seq > 0",
      ),
      acked: db.prepare("SELECT acked FROM cloud_notice_cursor WHERE device_id = ?"),
      setAcked: db.prepare(
        `INSERT INTO cloud_notice_cursor (device_id, acked) VALUES (?, ?)
         ON CONFLICT (device_id) DO UPDATE SET acked = MAX(acked, excluded.acked)`,
      ),
      unshown: db.prepare(
        `SELECT * FROM cloud_notices WHERE device_id = ? AND shown_at IS NULL AND received_at >= ?
         ORDER BY received_at, seq`,
      ),
      // Newest first; not the placeholders.
      all: db.prepare(
        `SELECT * FROM cloud_notices WHERE device_id = ? AND event <> 'invalid' AND received_at >= ?
         ORDER BY received_at DESC, seq DESC`,
      ),
      markShown: db.prepare(
        "UPDATE cloud_notices SET shown_at = ? WHERE id = ? AND shown_at IS NULL",
      ),
      putAway: db.prepare(
        `UPDATE cloud_notices SET shown_at = ?1, put_away_at = ?1
         WHERE id = ?2 AND shown_at IS NULL`,
      ),
      sweep: db.prepare("DELETE FROM cloud_notices WHERE received_at < ?"),
      approve: db.prepare(
        "INSERT OR REPLACE INTO own_approvals (proposal_id, device_id, confirm_key, at) VALUES (?, ?, ?, ?)",
      ),
      approved: db.prepare(
        "SELECT 1 FROM own_approvals WHERE proposal_id = ? AND device_id = ? AND at >= ?",
      ),
      approvedKey: db.prepare(
        "SELECT 1 FROM own_approvals WHERE device_id = ? AND confirm_key = ? AND at >= ?",
      ),
      sweepApprovals: db.prepare("DELETE FROM own_approvals WHERE at < ?"),
      latest: db.prepare(
        "SELECT MAX(at) AS at FROM cloud_notices WHERE device_id = ? AND event = ?",
      ),
      placeholder: db.prepare(
        `INSERT OR IGNORE INTO cloud_notices
           (device_id, seq, event, at, device_name, method, received_at, shown_at, id)
         VALUES (?, ?, 'invalid', 0, NULL, NULL, ?, ?, ?)`,
      ),
    };
  }

  private st(name: string): StatementSync {
    const statement = this.stmt[name];
    if (statement === undefined) throw new Error(`no statement ${name}`);
    return statement;
  }

  /** Keeps one of this computer's own: below zero, where no hub numbers any. */
  keepOwn(deviceId: string, n: Pick<Notice, "event" | "at" | "unasked" | "seated">): void {
    const { low } = this.db
      .prepare(
        "SELECT min(seq, 0) AS low FROM (SELECT min(seq) AS seq FROM cloud_notices WHERE device_id = ?)",
      )
      .get(deviceId) as { low: number | null };
    this.keep(deviceId, { ...n, seq: (low ?? 0) - 1, device_name: null, method: null });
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
      detailOf(n),
      randomUUID(),
    );
    if (Number(r.changes) === 0) return false;
    this.onChange();
    return true;
  }

  /** What the hub called the numbering of its notices last (renumbered); null when never said. */
  numbering(deviceId: string): string | null {
    const r = this.db
      .prepare("SELECT notices_id AS id FROM cloud_notice_numbering WHERE device_id = ?")
      .get(deviceId) as { id: string } | undefined;
    return r?.id ?? null;
  }

  /**
   * The hub calls the numbering of its notices `id` (5.10 `notices_id`). Another than it said last:
   * what is kept here is of the earlier one, and no new notice is taken for it, nor waited for
   * after it. It stays, in its order, for what was not shown yet. Whether it was another.
   */
  renumbered(deviceId: string, id: string): boolean {
    if (this.numbering(deviceId) === id) return false;
    this.countAnew(deviceId, id);
    return true;
  }

  /** As renumbered, whatever it was called last; `id` null: a hub that never said. */
  countAnew(deviceId: string, id: string | null): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // Counted anew as -n to -1, in their order: by way of numbers far below any other, so that
      // no two meet. Done in SQL: a seq near 2^53, which a hub may give, is past what JS reads.
      this.db
        .prepare(
          `UPDATE cloud_notices SET seq = r.n - ${FAR}
           FROM (SELECT rowid AS id, row_number() OVER (ORDER BY seq) AS n
                 FROM cloud_notices WHERE device_id = ?) AS r
           WHERE cloud_notices.rowid = r.id`,
        )
        .run(deviceId);
      this.db
        .prepare(
          `UPDATE cloud_notices SET seq = seq + ${FAR} - 1
             - (SELECT count(*) FROM cloud_notices WHERE device_id = ?1)
           WHERE device_id = ?1`,
        )
        .run(deviceId);
      this.db.prepare("DELETE FROM cloud_notice_cursor WHERE device_id = ?").run(deviceId);
      if (id === null) {
        this.db.prepare("DELETE FROM cloud_notice_numbering WHERE device_id = ?").run(deviceId);
      } else {
        this.db
          .prepare(
            `INSERT INTO cloud_notice_numbering (device_id, notices_id) VALUES (?, ?)
           ON CONFLICT (device_id) DO UPDATE SET notices_id = excluded.notices_id`,
          )
          .run(deviceId, id);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Whether the notice `seq` is kept for `deviceId` already. */
  isKept(deviceId: string, seq: number): boolean {
    return this.st("isKept").get(deviceId, seq) !== undefined;
  }

  /**
   * Keeps a placeholder under `seq` for a notice that did not check out: shown already, so that
   * nothing is shown of it, and counted as kept so that the ones after it are acknowledged.
   */
  keepPlaceholder(deviceId: string, seq: number): void {
    const now = this.now();
    this.st("placeholder").run(deviceId, seq, now, now, randomUUID());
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

  /** What came before this is over, also while sweep() has not come by yet. */
  private oldest(): number {
    return this.now() - NOTICE_RETENTION_MS;
  }

  /** The notices of `deviceId` not shown yet, oldest first. */
  unshown(deviceId: string): KeptNotice[] {
    return (this.st("unshown").all(deviceId, this.oldest()) as Record<string, unknown>[]).map(
      toKept,
    );
  }

  /** Every notice of `deviceId` kept, newest first, said or not. */
  all(deviceId: string): KeptNotice[] {
    return (this.st("all").all(deviceId, this.oldest()) as Record<string, unknown>[]).map(toKept);
  }

  /** `a.device`, with its confirm key, was approved by `proposal`, confirmed here (5.11). */
  recordApproval(proposal: string, a: { device: string; confirmKey: string }): void {
    this.st("sweepApprovals").run(this.now() - APPROVAL_RETENTION_MS);
    this.st("approve").run(proposal, a.device, a.confirmKey, this.now());
  }

  /**
   * Whether `n` tells of a device approved right here, or of its first confirm key: by this
   * device's own record alone, never by what the hub says of who did it. A hub tampered with would
   * say just that.
   */
  approvedHere(n: Notice): boolean {
    if (n.event === "line.removed" || n.event === "collaborator.removed")
      return n.removed?.own === true;
    const since = this.now() - APPROVAL_RETENTION_MS;
    if (n.event === "confirm_key.added") {
      if (n.key?.first !== true) return false;
      return this.st("approvedKey").get(n.key.device_id, n.key.key, since) !== undefined;
    }
    if (n.event !== "device.added" || n.approval === undefined) return false;
    const { proposal_id, device_id } = n.approval;
    return this.st("approved").get(proposal_id, device_id, since) !== undefined;
  }

  /**
   * Marks these notices shown, by their ids: the hub may have numbered them anew since they were
   * read.
   */
  markShown(ids: readonly string[]): void {
    const at = this.now();
    for (const id of ids) this.st("markShown").run(at, id);
    if (ids.length > 0) this.onChange();
  }

  /** The person puts this notice away on the page: said, too. False: it was said already. */
  putAway(id: string): boolean {
    if (Number(this.st("putAway").run(this.now(), id).changes) === 0) return false;
    this.onChange();
    return true;
  }

  /** When the latest notice of `event` kept for `deviceId` happened (Unix seconds), or null. */
  latest(deviceId: string, event: NoticeEvent): number | null {
    const r = this.st("latest").get(deviceId, event) as { at: number | null } | undefined;
    return r?.at ?? null;
  }

  /**
   * When the hub with the certificate `fingerprint` last told of another made with its key
   * (hub.superseded; Unix seconds), or null. One of an earlier certificate is over.
   */
  supersededAt(deviceId: string, fingerprint: string): number | null {
    const r = this.db
      .prepare(
        `SELECT MAX(at) AS at FROM cloud_notices
         WHERE device_id = ? AND event = 'hub.superseded' AND key_json ->> 'of' = ?`,
      )
      .get(deviceId, fingerprint) as { at: number | null };
    return r.at;
  }

  /** Removes notices received before the retention; returns how many. */
  sweep(): number {
    const r = this.st("sweep").run(this.oldest());
    return Number(r.changes);
  }
}

function detailOf(n: Notice): string | null {
  const detail =
    n.unasked ??
    n.key ??
    n.approval ??
    n.removed ??
    n.pairing ??
    n.invite ??
    n.account ??
    n.other ??
    n.seated;
  if (n.restored === true) return JSON.stringify({ ...detail, restored: true });
  return detail === undefined ? null : JSON.stringify(detail);
}

function toKept(r: Record<string, unknown>): KeptNotice {
  return {
    id: r["id"] as string,
    seq: r["seq"] as number,
    event: r["event"] as NoticeEvent,
    at: r["at"] as number,
    device_name: (r["device_name"] as string | null) ?? null,
    method: (r["method"] as Notice["method"]) ?? null,
    ...more(r["event"], r["key_json"]),
    received_at: r["received_at"] as number,
    shown_at: r["shown_at"] as number | null,
    put_away_at: r["put_away_at"] as number | null,
  };
}

/** What key_json holds, by the notice's event. */
function more(event: unknown, json: unknown): Partial<Notice> {
  if (typeof json !== "string") return {};
  if (event === "line.removed" || event === "collaborator.removed")
    return { removed: JSON.parse(json) as NoticeRemoved };
  if (/^(?:pair_code\.used|confirm_key\.first)$|^reset_code\./.test(String(event)))
    return { pairing: JSON.parse(json) as NoticePairing };
  if (event === "seat_stopped_asking") return { unasked: JSON.parse(json) as NoticeUnasked };
  if (event === "user.removed") return { account: JSON.parse(json) as NoticeAccount };
  if (event === "collaborator.left" || /^(?:invite|admission)\./.test(String(event)))
    return { invite: JSON.parse(json) as NoticeInvite };
  if (event === "join_seated" || event === "join_not_seated")
    return { seated: JSON.parse(json) as NoticeSeated };
  if (event === "hub.superseded") return { other: JSON.parse(json) as NoticeOther };
  const { restored, ...detail } = JSON.parse(json) as { restored?: true; device_id?: string };
  return {
    ...(restored === true ? { restored } : {}),
    // Alone, when the hub said neither which device nor which key.
    ...(detail.device_id === undefined
      ? {}
      : event === "device.added"
        ? { approval: detail as NoticeApproval }
        : { key: detail as NoticeKey }),
  };
}
