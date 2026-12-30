// The invitations of joining with one text (5.11 "一段话加入", decision record 0063): kept by
// the hub, asked for by its administrator for a line they own, with no proposal and nobody
// confirming. One is no way in: with it a computer may only ask, and the administrator lets it in.
// The joins that wait on them are joining.ts's.

import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { isName } from "@fluxvita/batolin-protocol/names.ts";
import {
  ADMISSION_MS,
  ADMISSIONS_PER_LINE,
  type AdmissionCreated,
  type AdmissionEnd,
  type AdmissionListed,
  type AdmissionOpen,
  deskOf,
  isAdmissionOpen,
  isAdmissionPrefix,
} from "../../protocol/admission.ts";
import { prefixClash } from "../control/collaborators.ts";
import { ControlError } from "../control/errors.ts";
import { checkRulesAgainstList, openingFits } from "../control/plane.ts";
import { addNotice } from "../device/notices.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";
import { LAN_NAME } from "./account-name.ts";
import { LAN, lanAdmin, lanUser } from "./account-rows.ts";
import { linesOpenTo } from "./openings.ts";
import { nameKept } from "./removal.ts";

/**
 * The LAN chain's step for them. An ended one's row stays for a while, as what a join that waited
 * on it ended for. `lan_joins.admission`: the invitation a join came with; its `confirm_jwk` and
 * `confirm_key` are empty then, for there is none. `lan_admitted`: the device each person let in so
 * was let in with, which alone may bring their first confirm key.
 */
export const LAN_ADMISSIONS = `
  CREATE TABLE lan_admissions (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    line       TEXT NOT NULL,
    prefix     TEXT NOT NULL,
    open       TEXT NOT NULL,
    user_id    TEXT NOT NULL,
    device     TEXT NOT NULL,
    by_session INTEGER NOT NULL,
    seat       TEXT,
    created    INTEGER NOT NULL,
    expires    INTEGER NOT NULL,
    -- Told that somebody asks with it, and that its places are taken: once each.
    asked      INTEGER NOT NULL DEFAULT 0,
    crowded    INTEGER NOT NULL DEFAULT 0,
    -- Why it is no longer good (AdmissionEnd), and when; null: it is, until it expires.
    ended      TEXT,
    ended_at   INTEGER
  ) STRICT;
  CREATE INDEX lan_admissions_by_line ON lan_admissions (line);
  ALTER TABLE lan_joins ADD COLUMN admission TEXT;
  ALTER TABLE lan_joins ADD COLUMN ended TEXT;
  CREATE INDEX lan_joins_by_admission ON lan_joins (admission) WHERE admission IS NOT NULL;
  CREATE TABLE lan_admitted (
    device TEXT PRIMARY KEY,
    at     INTEGER NOT NULL
  ) STRICT;
`;

/** How long the row of one that ended is kept. */
const ENDED_KEPT_MS = 7 * 24 * 3600_000;

export const ADMISSION_OPS: ReadonlySet<string> = new Set([
  "admission.create",
  "admission.list",
  "admission.cancel",
]);

export interface AdmissionRow {
  id: string;
  name: string;
  line: string;
  prefix: string;
  open: AdmissionOpen;
  /** The administrator who asked for it, and the device it was on. */
  userId: string;
  device: string;
  bySession: boolean;
  /** The seat that asked for it; null: a person did. */
  seat: string | null;
  created: number;
  expires: number;
}

const COLUMNS = "id, name, line, prefix, open, user_id, device, by_session, seat, created, expires";

function rowOf(r: Record<string, unknown>): AdmissionRow {
  return {
    ...{ id: String(r["id"]), name: String(r["name"]), line: String(r["line"]) },
    ...{ prefix: String(r["prefix"]), open: JSON.parse(String(r["open"])) as AdmissionOpen },
    ...{ userId: String(r["user_id"]), device: String(r["device"]) },
    ...{ bySession: r["by_session"] === 1, created: Number(r["created"]) },
    seat: typeof r["seat"] === "string" ? r["seat"] : null,
    expires: Number(r["expires"]),
  };
}

/** The invitation `id` while it is good; null: there is none, its time is over, or it ended. */
export function admission(db: DatabaseSync, id: string, now: number): AdmissionRow | null {
  const r = db
    .prepare(`SELECT ${COLUMNS} FROM lan_admissions WHERE id = ? AND ended IS NULL AND expires > ?`)
    .get(id, now) as Record<string, unknown> | undefined;
  return r === undefined ? null : rowOf(r);
}

/**
 * Whether `name` is a new one (5.11): no account's, none that was removed and is kept, and in no
 * line's rules. The last keeps a boundary: whoever is let in under a name the rules have already
 * would come into what was meant for another. Throws name_taken.
 */
export function mustBeNew(db: DatabaseSync, name: string): void {
  // `why`, for the command line, which says it in the person's language.
  const taken = (said: string, why = "name_used") =>
    new ControlError("name_taken", `the name ${name} cannot be given: ${said}`, { why });
  if (lanUser(db, name) !== null) throw taken("there is an account of that name", "has_account");
  if (nameKept(db, name))
    throw taken("it was an account's that is removed, and is not given again");
  // Not whose: they may be another's, and a session reads this too.
  if (linesOpenTo(db, `${LAN}:${name}`).length > 0) throw taken("the rules of a line have it");
}

/** The owner's seats on `line` that are for talking with others: the names that end in -desk. */
export function desksOf(db: DatabaseSync, line: string, user: string): string[] {
  const rows = db
    .prepare(
      `SELECT n.name FROM names n JOIN devices d ON d.id = n.device
       WHERE n.line = ? AND n.kind = 'seat' AND d.user = ? ORDER BY n.name`,
    )
    .all(line, user) as { name: string }[];
  return rows.map((r) => r.name).filter((n) => n.endsWith("-desk"));
}

/**
 * It is good no more, and neither is any join waiting on it but `but`; each is told `why` when it
 * asks. In the caller's transaction. What was made to let one of them in is confirmed for nothing:
 * the join is looked at as it is carried out. The ids of those proposals, for the caller to cancel.
 */
export function endAdmission(
  db: DatabaseSync,
  id: string,
  why: AdmissionEnd,
  now: number,
  but: number | null = null,
): string[] {
  db.prepare(
    "UPDATE lan_admissions SET ended = ?, ended_at = ? WHERE id = ? AND ended IS NULL",
  ).run(...[why, now, id]);
  const made = db
    .prepare(
      `SELECT a.proposal_id AS id FROM lan_joins j
       JOIN device_authorizations a ON a.device_code_hash = j.device_code_hash
       WHERE j.admission = ? AND j.voided IS NULL AND j.id IS NOT ? AND a.proposal_id IS NOT NULL`,
    )
    .all(id, but) as { id: string }[];
  db.prepare(
    `UPDATE lan_joins SET voided = ?, ended = ?
     WHERE admission = ? AND voided IS NULL AND id IS NOT ?`,
  ).run(now, why, id, but);
  return made.map((m) => m.id);
}

/**
 * This hub takes another certificate, or another hub goes on for it (5.11): every invitation, and
 * every join that waits on one, is bound to the certificate there was, and is over. In the
 * confirmation's transaction, which cancels every proposal that waits as well.
 */
export function endAllAdmissions(db: DatabaseSync, now: number): void {
  const rows = db.prepare("SELECT id FROM lan_admissions WHERE ended IS NULL").all() as {
    id: string;
  }[];
  for (const { id } of rows) endAdmission(db, id, "hub_changed", now);
}

export interface AdmissionsOptions {
  db: DatabaseSync;
  /** The hub certificate's fingerprint, which an invitation has. */
  fingerprint: string;
  /** Whether another computer could take an invitation to where this hub is (isLocalOrigin). */
  reachable: () => boolean;
  /** Joins waiting changed: one that ended with its invitation. */
  changed: () => void;
  /** Cancels a proposal to let one of those in, in the transaction there is. */
  cancel: (proposalId: string) => void;
  now?: () => number;
}

export class Admissions implements LanOps {
  readonly ops = ADMISSION_OPS;
  private readonly o: AdmissionsOptions;
  private readonly now: () => number;

  constructor(o: AdmissionsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  handle(c: DeviceConnection, op: string, params: Record<string, unknown>): unknown {
    if (lanAdmin(this.o.db) !== c.user) {
      throw new ControlError("not_allowed", "invitations of this kind are the administrator's");
    }
    if (op === "admission.list") return this.list();
    if (op === "admission.cancel") return this.cancel(params);
    return this.create(c, params);
  }

  private create(c: DeviceConnection, p: Record<string, unknown>): AdmissionCreated {
    const { db } = this.o;
    const now = this.now();
    // `id` and `op` are the frame's own (4.14).
    const { id: _id, op: _op, name, line, by_session: asked = false, seat, ...given } = p;
    const more = Object.keys(given).filter((k) => k !== "prefix" && k !== "open");
    if (typeof name !== "string" || !LAN_NAME.test(name)) throw bad("name is not an account's");
    if (!isName(line)) throw bad("line must be a line name");
    if (typeof asked !== "boolean" || more.length > 0) {
      throw bad("params are name, line, prefix, open, by_session and seat");
    }
    // Which session, or that none did: never one without the other.
    if (asked ? !isName(seat) : seat !== undefined) {
      throw bad("seat is the name of the seat that asks, with by_session alone");
    }
    // What a session asks for is the default: anything wider is the person's own to choose.
    if (asked && (given["prefix"] !== undefined || given["open"] !== undefined)) {
      throw new ControlError(
        "not_allowed",
        "a session asks for an invitation as it is by default: prefix and open are a person's",
      );
    }
    if (!this.o.reachable()) {
      throw new ControlError(
        "not_allowed",
        "this hub is on no address of a private network, and the other computer would not take an invitation to it: use a pairing code (batolin hub user add)",
        { why: "address" },
      );
    }
    const owner = db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as
      | { owner: string }
      | undefined;
    const here = db
      .prepare("SELECT 1 FROM device_lines WHERE device = ? AND line = ?")
      .get(c.device, line);
    if (owner?.owner !== c.user || here === undefined) {
      throw new ControlError(
        "not_allowed",
        `${line} is no line of yours that this computer takes part in`,
      );
    }
    mustBeNew(db, name);
    const prefix = given["prefix"] ?? `${name.replaceAll(".", "-")}-`;
    if (!isAdmissionPrefix(prefix)) throw bad("prefix is a name's beginning, with room for desk");
    const open = given["open"] ?? this.byDefault(line, c.user, prefix);
    if (!isAdmissionOpen(open, prefix)) {
      throw bad(`open is {match: [names], to: "${deskOf(prefix)}", wake: true or false}`);
    }
    const id = randomBytes(16).toString("base64url");
    const expires = now + ADMISSION_MS;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("DELETE FROM lan_admissions WHERE coalesce(ended_at, expires) < ?").run(
        now - ENDED_KEPT_MS,
      );
      // One for a name at a time: the one before is void, and its prefix does not stand in the way.
      const before = db
        .prepare("SELECT id FROM lan_admissions WHERE name = ? AND ended IS NULL AND expires > ?")
        .all(name, now) as { id: string }[];
      // A person's to replace: a session would end the one they gave, and who asks with it already.
      if (asked && before.length > 0) {
        throw new ControlError(
          "not_allowed",
          `${name} is invited already: a person cancels that first (batolin invite cancel ${name}), or invites them anew`,
          { why: "invited" },
        );
      }
      for (const b of before) this.end(b.id, now);
      const { n } = db
        .prepare(
          "SELECT count(*) AS n FROM lan_admissions WHERE line = ? AND ended IS NULL AND expires > ?",
        )
        .get(line, now) as { n: number };
      if (n >= ADMISSIONS_PER_LINE) {
        throw new ProtocolError(
          "limit_reached",
          `${line} has ${n} invitations that nobody used yet: cancel one first (batolin invite ls)`,
        );
      }
      this.prefixFree(line, prefix, now);
      openingFits(
        ...[db, line, { userId: "", user: `${LAN}:${name}`, name, prefix }, open as never],
      );
      db.prepare(
        `INSERT INTO lan_admissions (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        ...[id, name, line, prefix, JSON.stringify(open), c.user, c.device, asked ? 1 : 0],
        ...[asked ? String(seat) : null, now, expires],
      );
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    this.o.changed();
    const { name: from } = db
      .prepare("SELECT name FROM lan_accounts WHERE user_id = ?")
      .get(c.user) as { name: string };
    return { ...{ id, expires, name, line, prefix, open }, fingerprint: this.o.fingerprint, from };
  }

  /** The seats of the owner's for talking with others, woken by what is written to them. */
  private byDefault(line: string, user: string, prefix: string): AdmissionOpen {
    const match = desksOf(this.o.db, line, user);
    if (match.length === 0) {
      throw new ControlError(
        "bad_request",
        `no seat of yours on ${line} has a name that ends in -desk: say which to open`,
        { why: "no_desk" },
      );
    }
    return { match, to: deskOf(prefix), wake: true };
  }

  /** Against who is on the line and is invited to it (5.10), and the others invited so. */
  private prefixFree(line: string, prefix: string, now: number): void {
    const { db } = this.o;
    const { text } = db.prepare("SELECT text FROM line_rules WHERE line = ?").get(line) as {
      text: string;
    };
    const why = prefixClash(db, line, prefix, checkRulesAgainstList(db, text, line), now);
    if (why !== null) throw new ControlError("name_taken", `the prefix ${prefix}: ${why}`);
    const others = db
      .prepare("SELECT prefix FROM lan_admissions WHERE line = ? AND ended IS NULL AND expires > ?")
      .all(line, now) as { prefix: string }[];
    const clash = others.find((o) => o.prefix.startsWith(prefix) || prefix.startsWith(o.prefix));
    if (clash !== undefined) {
      throw new ControlError(
        "name_taken",
        `the prefix ${prefix}: somebody invited to ${line} has ${clash.prefix}`,
      );
    }
  }

  private list(): AdmissionListed[] {
    const now = this.now();
    const rows = this.o.db
      .prepare(
        `SELECT a.id, a.name, a.line, a.created, a.expires, a.by_session, a.seat, d.name AS device_name,
           (SELECT count(*) FROM lan_joins j WHERE j.admission = a.id AND j.voided IS NULL
              AND j.device_code_hash IS NOT NULL AND j.expires > ?1) AS asking
         FROM lan_admissions a LEFT JOIN devices d ON d.id = a.device
         WHERE a.ended IS NULL AND a.expires > ?1 ORDER BY a.created, a.id`,
      )
      .all(now) as Record<string, unknown>[];
    return rows.map((r) => ({
      ...{ id: String(r["id"]), name: String(r["name"]), line: String(r["line"]) },
      ...{ created: Number(r["created"]), expires: Number(r["expires"]) },
      ...{ by_session: r["by_session"] === 1, seat: (r["seat"] as string | null) ?? null },
      ...{ device_name: String(r["device_name"] ?? ""), asking: Number(r["asking"]) },
    }));
  }

  /** One cancelled, or asked for anew: what would have let somebody in with it goes too. */
  private end(id: string, now: number): void {
    for (const p of endAdmission(this.o.db, id, "invite_cancelled", now)) this.o.cancel(p);
  }

  private cancel(p: Record<string, unknown>): Record<string, never> {
    const { db } = this.o;
    const now = this.now();
    const its = typeof p["invite"] === "string" ? admission(db, p["invite"], now) : null;
    if (its === null) throw new ControlError("not_found", "there is no such invitation");
    db.exec("BEGIN IMMEDIATE");
    try {
      this.end(its.id, now);
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    this.o.changed();
    return {};
  }
}

/**
 * The administrator's devices are told, once for each invitation: that somebody asks with it, or
 * that its places are taken and somebody was turned away. In the caller's transaction, or alone.
 */
export function tellAdmission(
  db: DatabaseSync,
  a: AdmissionRow,
  what: "asked" | "crowded",
  now: number,
): void {
  const first = db
    .prepare(`UPDATE lan_admissions SET ${what} = 1 WHERE id = ? AND ${what} = 0`)
    .run(a.id);
  if (Number(first.changes) === 0) return;
  addNotice(db, a.userId, { event: `admission.${what}`, name: a.name, line: a.line }, now);
}

const bad = (message: string) => new ControlError("bad_request", message);
