// A LAN hub handing itself over to another computer (5.11 "移交中枢", "移交时交出状态"; decision
// 0026), the old hub's side.
//
// - hub.handover {device}: submitted by the administrator's device, confirmed twice: by the
//   administrator, then by the target device's account (the same account twice when the target
//   is the administrator's own device; each a confirmation of its own, with its own challenge).
//   The first is only recorded (the proposal stays pending, and expires as any); the second
//   carries it out: the hub is then handing over ("moving").
// - Moving: recorded here (one row, persisted: a restart is still moving, timed from the same
//   start), every pending proposal cancelled (hub_moved), every change refused (hub_moving),
//   nothing delivered by the relay. Ten minutes without a hub.transfer.commit taken, and it is
//   unfrozen: the hand-over failed (transfer_failed).
// - hub.transfer: the target's connection only, once per proposal; checked first (the new hub's
//   address, certificate and fingerprint, recorded for the commit); then every table to hand
//   over, in chunks, and their digest.
// - hub.transfer.commit: the commit and the unfreezing are decided under one write lock, so only
//   one of them happens. Taken: hub.moved signed with the certificate's key and recorded ("moved")
//   before it is answered; pushed to every device; from then on the hub answers every connection
//   with it and takes nothing more, until it expires and the hub removes its key and its state.
//   It is never unfrozen once moved.

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { stableIdOf } from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import type { DeviceConnection, LanStreamPort } from "../device/server.ts";
import { canonicalize } from "../proposals/jcs.ts";
import type { HandoverParams, LanKinds, Proposals } from "../proposals/proposals.ts";
import { endAllAdmissions } from "./admissions.ts";
import { certificateProblem } from "./certificate.ts";
import { currentConfirmKey } from "./confirm-keys.ts";
import { namedDevice } from "./device-param.ts";
import { deviceSchemaOf } from "./device-schemas.ts";
import { type Mismatch, mismatch, mismatchError, type Side } from "./hub-schema.ts";
import {
  type AddressCheck,
  MOVED_S,
  type Moved,
  type MovedContent,
  movedAddressProblem,
  signMoved,
} from "./moved.ts";

/**
 * The LAN chain's hand-overs (5.11): a hub.handover proposal's first confirmation (`staged`),
 * and the hand-over it starts (`moving`, then `moved` or `failed`), with what its transfer and
 * its commit need. At most one is moving or moved: checked in the transaction that starts one.
 */
export const LAN_HANDOVERS = `
  CREATE TABLE lan_handovers (
    proposal_id     TEXT PRIMARY KEY,
    target_device   TEXT NOT NULL,
    target_user     TEXT NOT NULL,
    state           TEXT NOT NULL CHECK (state IN ('staged', 'moving', 'moved', 'failed')),
    staged_at       INTEGER NOT NULL,
    started_at      INTEGER,
    stream_opened   INTEGER NOT NULL DEFAULT 0,
    address         TEXT,
    fingerprint     TEXT,
    certificate     TEXT,
    digest          TEXT,
    moved_content   TEXT,
    moved_signature TEXT,
    exp             INTEGER
  ) STRICT;
`;

/** The control channel's hand-over operations (5.11). */
export const HANDOVER_OPS: ReadonlySet<string> = new Set(["hub.transfer", "hub.transfer.commit"]);

/** How long a hand-over may take to be committed (5.11: initial value 10 minutes). */
export const TRANSFER_MS = 10 * 60_000;

/** A chunk's rows as JCS text stay under this many bytes (well under a frame, 5.10). */
const CHUNK_BYTES = 512 * 1024;

/**
 * What a hand-over hands over, in this order (5.11: the accounts, the names not given again, the devices, the confirm keys'
 * public keys, the lines, the rules, the invitations, the names, the prefixes held for wildcard seats, the
 * subscriptions, the notices, the relay's queue). Not handed over: tokens and what only guards
 * against floods (access_tokens, dpop_jti, rate_counts, code_failures), what a LAN hub does not
 * use (device_authorizations, join_keys), the joins waiting (they join again), the
 * proposals still pending (cancelled), the pairing codes (they carry this hub's certificate: the new
 * hub gives new ones), what each device last said of the hub's storage version
 * (lan_device_schemas: the new hub learns it from each next hello, 0040), and the databases' own
 * bookkeeping (meta, but for the administrator).
 */
export const HANDED_OVER: readonly { db: "control" | "relay"; table: string; where?: string }[] = [
  { db: "control", table: "users" },
  { db: "control", table: "user_ids" },
  { db: "control", table: "lan_accounts" },
  // Before the lines and their rules, whose rows would put the names in here again.
  { db: "control", table: "lan_kept_names" },
  { db: "control", table: "meta", where: "key = 'lan_admin'" },
  { db: "control", table: "devices" },
  { db: "control", table: "confirm_keys" },
  { db: "control", table: "lines" },
  { db: "control", table: "line_rules" },
  { db: "control", table: "collaborators" },
  { db: "control", table: "invites" },
  { db: "control", table: "lan_invite_opens" },
  { db: "control", table: "lan_known_devices" },
  { db: "control", table: "lan_admitted" },
  { db: "control", table: "device_lines" },
  { db: "control", table: "names" },
  { db: "control", table: "name_holders" },
  { db: "control", table: "name_holds" },
  { db: "control", table: "removed_lines" },
  { db: "control", table: "versions_floor" },
  { db: "control", table: "subscriptions" },
  { db: "control", table: "user_notices" },
  { db: "control", table: "notice_counters" },
  { db: "control", table: "notices_numbering" },
  { db: "control", table: "device_notice_cursors" },
  { db: "control", table: "proposals", where: "state != 'pending'" },
  { db: "control", table: "lan_rejoins" },
  { db: "relay", table: "items" },
  { db: "relay", table: "item_seats" },
  { db: "relay", table: "sends" },
  { db: "relay", table: "relay_devices" },
  { db: "relay", table: "rejects" },
  { db: "relay", table: "source_dedup" },
];

/** A chunk's bytes in the digest (5.11): its 4-byte big-endian length, then its JCS bytes. */
export function chunkBytes(chunk: { seq: number; table: string; rows: unknown[] }): Buffer {
  const body = Buffer.from(canonicalize(chunk), "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

interface Row {
  proposal_id: string;
  target_device: string;
  target_user: string;
  state: "staged" | "moving" | "moved" | "failed";
  staged_at: number;
  started_at: number | null;
  stream_opened: number;
  address: string | null;
  fingerprint: string | null;
  certificate: string | null;
  digest: string | null;
  moved_content: string | null;
  moved_signature: string | null;
  exp: number | null;
}

export interface HandoverOptions {
  db: DatabaseSync;
  relayDb: DatabaseSync;
  proposals: Proposals;
  networkId: string;
  /** This hub's epoch (hub.json). */
  epoch: number;
  /** The certificate's private key (key.pem), which signs hub.moved. */
  keyPem: string;
  /** Pushes hub.moved to every connection, which then ends (DeviceServer.movedAll). */
  movedAll: (event: Record<string, unknown>) => void;
  /** It is handed over: what was kept of this hub for going back goes. Never throws. */
  moved?: () => void;
  /** The relay pushes again (unfrozen). */
  resume: () => void;
  /** The hand-over expired: the hub removes its key and its state, and stops (start.ts). */
  retire: () => void;
  /**
   * This hub as schema_mismatch names it (0040): its machine's device name, its batolin's
   * version, its hub storage version.
   */
  ownSide: () => Side;
  /** How the new hub's address is checked (moved.ts AddressCheck; movedAddressProblem). */
  addressCheck?: AddressCheck;
  now?: () => number;
  log?: (line: string) => void;
}

const PROPOSAL_ID = /^[A-Za-z0-9_-]{22}$/;
const B64URL_43 = /^[A-Za-z0-9_-]{43}$/;

export class Handover {
  private readonly o: HandoverOptions;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(o: HandoverOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => {});
  }

  private row(where: string, ...args: (string | number)[]): Row | null {
    return (
      (this.o.db.prepare(`SELECT * FROM lan_handovers WHERE ${where}`).get(...args) as
        | Row
        | undefined) ?? null
    );
  }

  /** The hand-over moving or moved, if any. */
  private active(): Row | null {
    return this.row("state IN ('moving', 'moved')");
  }

  /** Whether the hub is frozen (5.11): handing over, or handed over (for good). */
  frozen(): boolean {
    return this.active() !== null;
  }

  /** Whether this hub has been handed over (`moved`, not merely `moving`). */
  handedOver(): boolean {
    return this.row("state = 'moved'") !== null;
  }

  /** The hub.moved event, once handed over; null before. */
  movedEvent(): Record<string, unknown> | null {
    const r = this.row("state = 'moved'");
    if (r === null || r.moved_content === null || r.moved_signature === null) return null;
    return {
      event: "hub.moved",
      moved: { content: r.moved_content, signature: r.moved_signature },
    };
  }

  // ---- the proposal and its two confirmations ----

  /** hub.handover's checks and carrying out, for Proposals (5.11). */
  kinds(): Pick<LanKinds, "checkHandover" | "handover"> {
    return {
      checkHandover: (by, params) => this.check(by, params),
      handover: (id, params, now) => this.start(id, params, now),
    };
  }

  private check(
    by: { user: string; device: string | null },
    params: Record<string, unknown>,
  ): HandoverParams {
    const db = this.o.db;
    const admin = db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
      | { value: string }
      | undefined;
    if (admin?.value !== by.user) {
      throw new ControlError("not_allowed", "only the administrator hands the hub over");
    }
    // The target by its id, or by its name among the administrator's own devices (5.11).
    const d = namedDevice(db, "hub.handover", by.user, params);
    if (this.frozen()) throw new ControlError("hub_moving", "a hand-over is under way");
    if (d === undefined || d.revoked_at !== null) {
      throw new ControlError("not_found", "no such device (or revoked)");
    }
    const device = d.id;
    if (currentConfirmKey(db, device) === null) {
      throw new ControlError("not_allowed", "the target device has no confirm key in force");
    }
    const user = stableIdOf(db, d.user);
    if (user === null) throw new ControlError("not_found", "the target device's account");
    // 0040, check 1: equal hub storage versions, by what the target last said; else not made.
    const m = this.mismatch(device);
    if (m !== null) {
      const e = mismatchError(m);
      throw new ControlError("schema_mismatch", e.message, e.extra);
    }
    return { device, device_name: d.name, user };
  }

  /** This hub's storage version against what `device` last said in its hello (0040). */
  private mismatch(device: string): Mismatch | null {
    const name = this.o.db.prepare("SELECT name FROM devices WHERE id = ?").get(device) as
      | { name: string }
      | undefined;
    const said = deviceSchemaOf(this.o.db, device);
    return mismatch(this.o.ownSide(), {
      device_name: name?.name ?? null,
      version: said?.version ?? null,
      hub_schema: said?.hub_schema ?? null,
    });
  }

  /**
   * The account that may confirm `proposalId` now, if it is a pending hub.handover: the
   * administrator (its initiator) first, then the target's account. Null for another proposal.
   */
  confirmer(proposalId: string, initiatorUser: string): { user: string; first: boolean } | null {
    const p = this.o.proposals.get(proposalId);
    if (p === null || p.content.kind !== "hub.handover" || p.state !== "pending") return null;
    const staged = this.row("proposal_id = ? AND state = 'staged'", proposalId);
    if (staged === null) return { user: initiatorUser, first: true };
    return { user: staged.target_user, first: false };
  }

  /** The administrator's confirmation: recorded; the target's account confirms next. */
  confirmFirst(proposalId: string, params: HandoverParams): void {
    const target = this.o.db.prepare("SELECT user FROM devices WHERE id = ?").get(params.device) as
      | { user: string }
      | undefined;
    if (target === undefined) throw new ControlError("not_found", "the target device is gone");
    this.o.db
      .prepare(
        `INSERT INTO lan_handovers (proposal_id, target_device, target_user, state, staged_at)
         VALUES (?, ?, ?, 'staged', ?) ON CONFLICT (proposal_id) DO NOTHING`,
      )
      .run(proposalId, params.device, target.user, this.now());
    // Who confirms it changed (the target's account now): their devices are told (5.11).
    this.o.proposals.notifyPendingChanged(proposalId);
  }

  /**
   * A staged hand-over rejected before the target's account confirmed it (5.11 "撤回": withdrawn
   * by the administrator, or not taken by the target's account): its staged record goes.
   */
  withdrawn(proposalId: string): void {
    this.o.db
      .prepare("DELETE FROM lan_handovers WHERE proposal_id = ? AND state = 'staged'")
      .run(proposalId);
  }

  /** Pending hub.handover proposals the account `user` is to confirm second. */
  awaiting(user: string): string[] {
    return (
      this.o.db
        .prepare(
          `SELECT h.proposal_id AS id FROM lan_handovers h JOIN proposals p ON p.id = h.proposal_id
           WHERE h.state = 'staged' AND h.target_user = ? AND p.state = 'pending'`,
        )
        .all(user) as { id: string }[]
    ).map((r) => r.id);
  }

  /**
   * Both confirmed: the hand-over starts, in the confirmation's transaction (Proposals.confirm).
   * Refused while another is moving or moved.
   */
  private start(proposalId: string, params: HandoverParams, now: number): void {
    if (this.frozen()) throw new ControlError("hub_moving", "a hand-over is under way");
    // The target checked again (5.11): revoked meanwhile, or its confirm key gone, it fails.
    const target = this.o.db
      .prepare("SELECT revoked_at FROM devices WHERE id = ?")
      .get(params.device) as { revoked_at: string | null } | undefined;
    if (target === undefined || target.revoked_at !== null) {
      throw new ControlError("not_allowed", "the target device is revoked");
    }
    if (currentConfirmKey(this.o.db, params.device) === null) {
      throw new ControlError("not_allowed", "the target device has no confirm key in force");
    }
    // 0040, check 3, in the transaction that enters moving: the target may have changed its
    // batolin since. Not a ControlError: the confirmation is not taken (all rolled back) and the
    // proposal stays pending, rather than failed.
    const m = this.mismatch(params.device);
    if (m !== null) throw mismatchError(m);
    const r = this.o.db
      .prepare(
        `UPDATE lan_handovers SET state = 'moving', started_at = ?
         WHERE proposal_id = ? AND state = 'staged' AND target_device = ?`,
      )
      .run(now, proposalId, params.device);
    if (Number(r.changes) !== 1) {
      throw new ControlError("not_allowed", "the administrator's confirmation is not recorded");
    }
    this.o.proposals.cancelPending("hub_moved", proposalId, now);
    endAllAdmissions(this.o.db, now);
    this.log(`hand-over ${proposalId} to ${params.device}: moving`);
  }

  // ---- the transfer and the commit ----

  /** The control channel's hub.transfer and hub.transfer.commit (LanOps). */
  handle(
    c: DeviceConnection,
    op: string,
    params: Record<string, unknown>,
    streams: LanStreamPort,
  ): unknown {
    if (op === "hub.transfer") return this.transfer(c, params, streams);
    if (op === "hub.transfer.commit") return this.commit(c, params);
    throw new ProtocolError("unknown_op", `unknown request ${JSON.stringify(op)}`);
  }

  /**
   * hub.transfer (5.11): checked, then every table in chunks on a stream. not_allowed: this
   * connection is not the target's, the hub is not moving for this proposal, or its stream was
   * opened already. bad_request (the stream not opened, so it may be asked again): the new hub's
   * address, certificate or fingerprint not as they must be.
   */
  private transfer(
    c: DeviceConnection,
    params: Record<string, unknown>,
    streams: LanStreamPort,
  ): Record<string, never> {
    const id = params["proposal_id"];
    const { address, fingerprint, certificate } = params;
    const db = this.o.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = typeof id === "string" ? this.row("proposal_id = ?", id) : null;
      if (
        r === null ||
        r.state !== "moving" ||
        r.target_device !== c.device ||
        r.stream_opened !== 0
      ) {
        throw new ProtocolError(
          "not_allowed",
          "not this hand-over's target, not handing over, or its transfer was opened already",
        );
      }
      const problem = newHubProblem(
        address,
        fingerprint,
        certificate,
        this.o.addressCheck ?? movedAddressProblem,
      );
      if (problem !== null) throw new ProtocolError("bad_request", problem);
      db.prepare(
        `UPDATE lan_handovers SET stream_opened = 1, address = ?, fingerprint = ?, certificate = ?
         WHERE proposal_id = ?`,
      ).run(address as string, fingerprint as string, certificate as string, r.proposal_id);
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    // The state as it is now, read before this reply: what follows it is this snapshot.
    let tables: { table: string; rows: Record<string, unknown>[] }[];
    try {
      tables = this.snapshot();
    } catch (err) {
      this.log(`hand-over ${String(id)}: reading the state failed: ${String(err)}`);
      throw new ProtocolError("internal", "the state could not be read");
    }
    const stream = streams.open(() => {});
    void this.send(stream, id as string, tables);
    return {};
  }

  /**
   * Every table handed over, read at once: each database in one read transaction, all of it
   * before anything is awaited, so that what goes is one state (items with their seats). The
   * hub is frozen meanwhile, its sweeps of these tables held (start.ts).
   */
  private snapshot(): { table: string; rows: Record<string, unknown>[] }[] {
    const read = (db: DatabaseSync, tables: (typeof HANDED_OVER)[number][]) => {
      db.exec("BEGIN");
      try {
        return tables.map((t) => {
          const where = t.where === undefined ? "" : ` WHERE ${t.where}`;
          const rows = db.prepare(`SELECT * FROM ${t.table}${where} ORDER BY rowid`).all();
          return { table: t.table, rows: rows.map((r) => ({ ...r })) };
        });
      } finally {
        db.exec("COMMIT");
      }
    };
    const control = read(
      this.o.db,
      HANDED_OVER.filter((t) => t.db === "control"),
    );
    const relay = read(
      this.o.relayDb,
      HANDED_OVER.filter((t) => t.db === "relay"),
    );
    const all = [...control, ...relay];
    return HANDED_OVER.map((t) => all.find((x) => x.table === t.table) as (typeof all)[number]);
  }

  /** `tables` (the snapshot), chunk by chunk, after the reply; the digest recorded before the end. */
  private async send(
    stream: ReturnType<LanStreamPort["open"]>,
    proposalId: string,
    tables: { table: string; rows: Record<string, unknown>[] }[],
  ): Promise<void> {
    await stream.opened;
    const hash = createHash("sha256");
    let seq = 0;
    try {
      for (const t of tables) {
        let batch: unknown[] = [];
        let bytes = 0;
        const flush = async (): Promise<boolean> => {
          seq++;
          const chunk = { seq, table: t.table, rows: batch };
          hash.update(chunkBytes(chunk));
          batch = [];
          bytes = 0;
          return stream.emit({ event: "hub.chunk", stream: stream.id, ...chunk });
        };
        for (const row of t.rows) {
          const size = canonicalize(row).length;
          if (batch.length > 0 && bytes + size > CHUNK_BYTES) {
            if (!(await flush())) return;
          }
          batch.push(row);
          bytes += size;
        }
        // Every table has its chunk, an empty one too: the target knows it was handed over.
        if (!(await flush())) return;
      }
      const digest = hash.digest("base64url");
      this.o.db
        .prepare("UPDATE lan_handovers SET digest = ? WHERE proposal_id = ? AND state = 'moving'")
        .run(digest, proposalId);
      stream.end({ event: "hub.chunk", stream: stream.id, seq: seq + 1, done: true, digest });
    } catch (err) {
      this.log(`hand-over ${proposalId}: the transfer failed: ${String(err)}`);
      stream.end({ event: "end", stream: stream.id, reason: "internal" });
    }
  }

  /**
   * hub.transfer.commit (5.11): under the write lock that the unfreezing takes too. Moved
   * already for this proposal and its target: the same hub.moved again, never signed anew.
   * Otherwise: transfer_failed when not this target's, or not moving for this proposal (unfrozen
   * meanwhile); bad_request when the digest is not the stream's. Taken: hub.moved signed and
   * recorded, then answered, then pushed to every device.
   */
  private commit(c: DeviceConnection, params: Record<string, unknown>): { moved: Moved } {
    const id = params["proposal_id"];
    const digest = params["digest"];
    if (typeof id !== "string" || !PROPOSAL_ID.test(id)) {
      throw new ProtocolError("bad_request", "proposal_id");
    }
    const db = this.o.db;
    let moved: Moved;
    let fresh = false;
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = this.row("proposal_id = ?", id);
      if (r === null || r.target_device !== c.device) {
        throw new ProtocolError("transfer_failed", "not this hand-over's target");
      }
      if (r.state === "moved" && r.moved_content !== null && r.moved_signature !== null) {
        moved = { content: r.moved_content, signature: r.moved_signature };
      } else {
        if (r.state !== "moving") {
          throw new ProtocolError("transfer_failed", "the hand-over is over: it was unfrozen");
        }
        // Past its ten minutes: as good as unfrozen, whenever the sweep comes to it (5.11).
        if ((r.started_at as number) + TRANSFER_MS <= this.now()) {
          throw new ProtocolError("transfer_failed", "the hand-over took too long: it is unfrozen");
        }
        if (typeof digest !== "string" || r.digest === null || digest !== r.digest) {
          throw new ProtocolError("bad_request", "the digest is not the transfer's");
        }
        const at = Math.floor(this.now() / 1000);
        const content: MovedContent = {
          v: 1,
          network_id: this.o.networkId,
          epoch: this.o.epoch + 1,
          address: r.address as string,
          fingerprint: r.fingerprint as string,
          certificate: r.certificate as string,
          at,
          exp: at + MOVED_S,
        };
        moved = signMoved(this.o.keyPem, content);
        db.prepare(
          `UPDATE lan_handovers SET state = 'moved', moved_content = ?, moved_signature = ?, exp = ?
           WHERE proposal_id = ?`,
        ).run(moved.content, moved.signature, content.exp, id);
        fresh = true;
      }
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    if (fresh) {
      this.log(`hand-over ${id}: moved`);
      this.o.moved?.();
      // After this reply is out: every device told, its connection ended (the target's too).
      const event = { event: "hub.moved", moved };
      setImmediate(() => this.o.movedAll(event));
    }
    return { moved };
  }

  // ---- time ----

  /**
   * The hand-over's clock (start.ts sweeps): moving past TRANSFER_MS, unfrozen and failed
   * (transfer_failed), decided under the write lock the commit takes; moved past its exp, the hub
   * retires.
   */
  sweep(): void {
    const now = this.now();
    const db = this.o.db;
    let unfrozen: string | null = null;
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = this.row("state = 'moving'");
      if (r !== null && (r.started_at as number) + TRANSFER_MS <= now) {
        db.prepare("UPDATE lan_handovers SET state = 'failed' WHERE proposal_id = ?").run(
          r.proposal_id,
        );
        db.prepare(
          `UPDATE proposals SET state = 'failed', reason = 'transfer_failed', announced = 0,
             decided = ? WHERE id = ?`,
        ).run(now, r.proposal_id);
        unfrozen = r.proposal_id;
      }
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    if (unfrozen !== null) {
      this.log(`hand-over ${unfrozen}: not committed in time: unfrozen (transfer_failed)`);
      this.o.proposals.announceDecided();
      this.o.resume();
    }
    const moved = this.row("state = 'moved'");
    if (moved !== null && moved.exp !== null && moved.exp * 1000 <= now) {
      this.log(
        `hand-over ${moved.proposal_id}: hub.moved expired: removing this hub's key and state`,
      );
      this.o.retire();
    }
  }
}

/** Why the new hub's address, certificate or fingerprint are not as they must be, or null. */
function newHubProblem(
  address: unknown,
  fingerprint: unknown,
  certificate: unknown,
  addressCheck: AddressCheck,
): string | null {
  const a = addressCheck(address);
  if (a !== null) return a;
  if (typeof certificate !== "string" || !/^[A-Za-z0-9_-]+$/.test(certificate)) {
    return "the certificate is not base64url";
  }
  const der = Buffer.from(certificate, "base64url");
  if (der.toString("base64url") !== certificate) return "the certificate is not base64url";
  const problem = certificateProblem(der);
  if (problem !== null) return `the certificate: ${problem}`;
  if (typeof fingerprint !== "string" || !B64URL_43.test(fingerprint)) {
    return "the fingerprint is not 43 base64url characters";
  }
  if (createHash("sha256").update(der).digest("base64url") !== fingerprint) {
    return "the fingerprint is not the certificate's";
  }
  return null;
}
