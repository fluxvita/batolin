// A device joining a LAN hub with a committed check code (5.11 "设备加入", "加入的端点"):
// POST /lan/join/commit and /lan/join/reveal, then the device polls the token endpoint with the
// device code it got (Registration's grant, as 5.10's); join.claim on a member's control channel
// makes the device.approve proposal its account's person confirms with their confirm key.
//
// The device commits to n_d (its SHA-256) before it sees n_h, and reveals n_d after: neither side
// can choose its value knowing the other's, so a man in the middle making both sides show the same
// code can only guess (2^-50 a try). The check code binds the device key, the confirm key and the
// certificate the device saw. The confirm key is registered with the device, in the approval's
// transaction (approvingIn): the one the person compared, never one given afterwards.
//
// Pending joins are limited (5.11's initial values, guardrails): 2 per source address and 32 in
// all; a commit not revealed lasts 60 s, a revealed one 5 minutes; commits are rate limited per
// source address as device_authorization is. Wrong user codes in join.claim are counted per
// account and device, 5 then locked for 15 minutes; a code claimed already is as wrong.
//
// A join with an invitation (5.11 "一段话加入", 0063; admissions.ts) goes the same way with three
// differences: it has no confirm key, its check code is of another domain with the invitation in
// it, and it waits as long as the invitation is good. It takes places of its own, and only the
// administrator sees, clears or claims it: never as a device of whoever claims it.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import {
  ADMISSION_JOINS_MAX,
  ADMISSION_POLL_S,
  type AdmissionEnd,
  type AdmissionKind,
  admitCheckCode,
  isAdmissionEnd,
  JOINS_PER_ADMISSION,
} from "../../protocol/admission.ts";
import { ControlError } from "../control/errors.ts";
import type { ControlPlane } from "../control/plane.ts";
import { rememberProof } from "../device/dpop.ts";
import {
  countFailure,
  countRate,
  keyRefusal,
  lockedUntil,
  readUserCode,
  showUserCode,
  sourceAddress,
  sourceKey,
} from "../device/register.ts";
import {
  deviceJwk,
  deviceName,
  GrantError,
  POLL_INTERVAL_S,
  type Registration,
} from "../device/registration.ts";
import { AfterReply, type DeviceConnection, type LanOps } from "../device/server.ts";
import { readForm, sendJson } from "../http.ts";
import { b64url, JwsError, type PublicJwk, publicKey, thumbprint } from "../jws.ts";
import {
  type DeviceApproveParams,
  type ProposalRequest,
  type Proposals,
  SUPERSEDED,
} from "../proposals/proposals.ts";
import { admission, OWN, tellAdmission, turnedAway } from "./admissions.ts";
import { admitAsked, admittedBy, type WaitingJoin } from "./admitting.ts";
import { addConfirmKey, ConfirmKeyRefused, currentConfirmKey } from "./confirm-keys.ts";
import { joinCheckCode } from "./join-check-code.ts";
import { ownAsked } from "./own-computers.ts";
import { ownerOf, rejoinMarked } from "./rejoins.ts";

/** The LAN chain's third step: joins in progress, their confirm keys and committed values. */
export const LAN_JOINS = `
  CREATE TABLE lan_joins (
    -- join.list's index: never used again, even after its row is gone (AUTOINCREMENT).
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    join_id          TEXT NOT NULL UNIQUE,
    device           TEXT NOT NULL,
    confirm_jwk      TEXT NOT NULL,
    confirm_key      TEXT NOT NULL,
    device_name      TEXT NOT NULL,
    source           TEXT NOT NULL,
    commit_hash      TEXT NOT NULL,
    n_h              TEXT NOT NULL,
    created          INTEGER NOT NULL,
    expires          INTEGER NOT NULL,
    device_code_hash TEXT UNIQUE,
    check_code       TEXT,
    voided           INTEGER
  ) STRICT;
  CREATE INDEX lan_joins_by_expiry ON lan_joins (expires);
`;

/** A commit not revealed lasts this long; a revealed join (its device code) this long (5.11). */
export const COMMIT_S = 60;
export const JOIN_S = 300;
/** Pending joins per source address and in all (5.11's initial values, guardrails). */
export const JOINS_PER_SOURCE = 2;
export const JOINS_MAX = 32;
/** What takes a place: a join of the usual kind, or of those with an invitation. */
const USUAL = "j.admission IS NULL";
const INVITED = "j.admission IS NOT NULL";
/**
 * Of a join somebody claimed: whether it waits still. One with an invitation does until it is let
 * in, whatever became of a proposal to do so: it can be tried again (0063).
 */
const WAITS = "(p.state = 'pending' OR (j.admission IS NOT NULL AND p.state != 'confirmed'))";

const hasConfirmKey = (db: DatabaseSync, device: string) => currentConfirmKey(db, device) !== null;

/** Commits a minute per source address (as device_authorization, 5.10). */
export const COMMITS_PER_MINUTE = 10;

export const JOINING_OPS: ReadonlySet<string> = new Set([
  "join.list",
  "join.reject",
  "join.claim",
  "device.withdraw",
]);

export interface JoiningOptions {
  db: DatabaseSync;
  registration: Registration;
  proposals: Proposals;
  /** device.withdraw revokes the caller's device through it (its confirm key with it). */
  control: Pick<ControlPlane, "inTransaction">;
  /** The hub certificate's fingerprint (SHA-256 of the DER, base64url), as hub.json has it. */
  fingerprint: string;
  networkId: string;
  epoch: number;
  now?: () => number;
  /** For the expiry of a join waiting (joins.changed); real timers otherwise. */
  timers?: {
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();

/** 32 bytes in base64url, strictly; else invalid_request naming `name`. */
function bytes32(form: URLSearchParams, name: string): Buffer {
  let b: Buffer;
  try {
    b = b64url(form.get(name) ?? "");
  } catch {
    throw new GrantError(400, "invalid_request", `${name} is not base64url`);
  }
  if (b.length !== 32) throw new GrantError(400, "invalid_request", `${name} is 32 bytes`);
  return b;
}

/** A join that takes a place. */
interface PendingJoin {
  id: number;
  source: string;
  device: string;
  /** Unix ms. */
  expires: number;
  admission: string | null;
}

export class Joining implements LanOps {
  readonly ops = JOINING_OPS;
  private readonly o: JoiningOptions;
  private readonly now: () => number;
  private readonly timers: NonNullable<JoiningOptions["timers"]>;
  private readonly changeListeners = new Set<() => void>();
  /** join.list as last told (its rows as JSON): none at first. */
  private lastSeen = "[]";
  /** The timer for the earliest expiry of a join waiting. */
  private expiry: unknown = null;

  constructor(options: JoiningOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? {
      setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
  }

  /**
   * Called when the joins waiting for approval (join.list) change: one revealed, claimed,
   * rejected, decided or expired (5.11 joins.changed). Returns what removes it.
   */
  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /**
   * Looks at join.list again: the listeners are told when it differs from the last look, and the
   * next expiry is waited for. Called after each change here, and on each change of the pending
   * proposals (a join's approval decided leaves the list).
   */
  recheck(): void {
    const now = this.now();
    const rows = this.waiting(now);
    const seen = JSON.stringify(rows);
    const changed = seen !== this.lastSeen;
    this.lastSeen = seen;
    this.timers.clearTimeout(this.expiry);
    this.expiry = null;
    if (rows.length > 0) {
      const next = Math.min(...rows.map((r) => r.expires));
      this.expiry = this.timers.setTimeout(() => this.recheck(), Math.max(0, next - now) + 1);
    }
    if (!changed) return;
    for (const l of [...this.changeListeners]) {
      try {
        l();
      } catch {
        // A listener's failure is not Joining's.
      }
    }
  }

  /** Stops waiting for expiries (the hub closing). */
  close(): void {
    this.timers.clearTimeout(this.expiry);
    this.expiry = null;
  }

  // ---- POST /lan/join/commit, /lan/join/reveal ----

  /** Answers the request; false if it is not one of these. */
  async route(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (path !== "/lan/join/commit" && path !== "/lan/join/reveal") return false;
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      sendJson(res, 405, { error: "invalid_request", error_description: "POST only" });
      return true;
    }
    let answer: { status: number; body: Record<string, unknown>; headers?: Record<string, string> };
    try {
      const form = await readForm(req);
      if (form === null) {
        throw new GrantError(400, "invalid_request", "a form-encoded body is expected");
      }
      const repeated = [...new Set(form.keys())].find((k) => form.getAll(k).length > 1);
      if (repeated !== undefined) {
        throw new GrantError(400, "invalid_request", `${repeated} is given more than once`);
      }
      const body =
        path === "/lan/join/commit" ? await this.commit(req, form) : await this.reveal(req, form);
      answer = { status: 200, body };
    } catch (err) {
      answer = this.o.registration.refusal(err);
    }
    for (const [name, value] of Object.entries(answer.headers ?? {})) res.setHeader(name, value);
    sendJson(res, answer.status, answer.body);
    if (path === "/lan/join/reveal" && answer.status === 200) this.recheck();
    return true;
  }

  /**
   * Joins taking a place now: not voided, not expired, not done, their approval not decided; of
   * `source`'s when given, counted by its key as the rate is (an IPv6 address by its /64: one host
   * has the whole /64 to choose from).
   */
  private pending(now: number, source?: string, which = USUAL): PendingJoin[] {
    const rows = this.o.db
      .prepare(
        `SELECT j.id, j.source, j.device, j.expires, j.admission FROM lan_joins j
         LEFT JOIN device_authorizations a ON a.device_code_hash = j.device_code_hash
         LEFT JOIN proposals p ON p.id = a.proposal_id
         WHERE j.expires > ? AND j.voided IS NULL AND a.consumed IS NULL AND ${which}
           AND (p.id IS NULL OR ${WAITS})`,
      )
      .all(now) as unknown as PendingJoin[];
    if (source === undefined) return rows;
    const key = sourceKey(source);
    return rows.filter((r) => sourceKey(r.source) === key);
  }

  private async commit(req: IncomingMessage, form: URLSearchParams) {
    const now = this.now();
    const db = this.o.db;
    const source = sourceAddress(req, null);
    if (countRate(db, "lan_join_commit", sourceKey(source), 60_000, now) > COMMITS_PER_MINUTE) {
      throw new GrantError(
        429,
        "temporarily_unavailable",
        "too many joins from this address",
        "limit_reached",
        60,
      );
    }
    const jwk = deviceJwk(form.get("device_jwk"));
    const name = deviceName(form.get("device_name"));
    const invite = form.get("invite");
    if (invite !== null) return this.commitInvited(req, form, { invite, jwk, name, source, now });
    let confirm: PublicJwk;
    try {
      confirm = publicKey(JSON.parse(form.get("confirm_jwk") ?? "")).jwk;
    } catch (err) {
      if (!(err instanceof JwsError) && !(err instanceof SyntaxError)) throw err;
      throw new GrantError(400, "invalid_request", "confirm_jwk is not a P-256 public JWK");
    }
    const commit = bytes32(form, "commit");
    const rejoin = form.get("rejoin");
    if (rejoin !== null && rejoin !== "true" && rejoin !== "false") {
      throw new GrantError(400, "invalid_request", "rejoin is true or false");
    }
    const device = await this.o.registration.provenKey(req, "/lan/join/commit", jwk, now);
    const confirmKey = thumbprint(confirm);
    // Rejoining (5.11 "移交中枢", rejoins.ts): a device marked for it, its key the one recorded
    // (proven above), its confirm key the one in force for it. Its record stays as it is.
    const again = rejoin === "true";
    if (again) {
      if (
        !rejoinMarked(db, device.jkt, now) ||
        currentConfirmKey(db, device.jkt)?.thumbprint !== confirmKey
      ) {
        throw new GrantError(
          400,
          "invalid_grant",
          "this device is not marked for rejoining, or its confirm key is not the one it has here",
        );
      }
    }
    const refusal = again ? null : keyRefusal(db, device.jkt, now);
    if (refusal !== null) {
      throw new GrantError(
        400,
        "access_denied",
        refusal === "revoked"
          ? "this device's key was revoked: it is never registered again"
          : "this device is registered already",
        refusal,
      );
    }
    // Two keys: the device key signing a confirmation would leave the passphrase guarding nothing.
    if (confirmKey === device.jkt) {
      throw new GrantError(400, "invalid_request", "the confirm key is the device key: two keys");
    }
    // A device approved before that never got its token joins again with the confirm key it was
    // approved with (5.10: approved again, its record overwritten); another key only by a reset.
    const before = db
      .prepare("SELECT last_renewed FROM devices WHERE id = ? AND revoked_at IS NULL")
      .get(device.jkt) as { last_renewed: number | null } | undefined;
    const registered = currentConfirmKey(db, device.jkt);
    const approvedAgain =
      before !== undefined && before.last_renewed === null && registered?.thumbprint === confirmKey;
    if (registered !== null && !approvedAgain && !again) {
      throw new GrantError(
        400,
        "invalid_request",
        "this device has a confirm key already: only a reset replaces it",
      );
    }
    if (
      !approvedAgain &&
      !again &&
      db.prepare("SELECT 1 FROM confirm_keys WHERE thumbprint = ?").get(confirmKey)
    ) {
      throw new GrantError(400, "invalid_request", "this confirm key is registered already");
    }
    if (!rememberProof(db, device.proof, now)) {
      throw new GrantError(400, "invalid_dpop_proof", "the proof was used already");
    }
    // This device's own from before (its command ended, its window closed) gives way to this one:
    // its key is proven above, so nobody else can void them. They take no place.
    const all = this.pending(now);
    const own = all.filter((j) => j.device === device.jkt);
    const others = (list: PendingJoin[]) => list.filter((j) => j.device !== device.jkt);
    const here = others(this.pending(now, source));
    const full =
      here.length >= JOINS_PER_SOURCE ? here : others(all).length >= JOINS_MAX ? others(all) : null;
    if (full !== null) {
      const s = Math.max(1, Math.ceil((Math.min(...full.map((j) => j.expires)) - now) / 1000));
      const wait = s > 90 ? `${Math.ceil(s / 60)} minutes` : `${s} seconds`;
      throw new GrantError(
        429,
        "temporarily_unavailable",
        `too many joins are pending: the first of them expires in ${wait}; try again then, or have a member clear one (batolin device approve --reject)`,
        "limit_reached",
        s,
      );
    }
    for (const j of own) this.voidJoin(j.id, now, "join_superseded");
    db.prepare("DELETE FROM lan_joins WHERE expires <= ?").run(now - 3_600_000);
    const joinId = randomBytes(16).toString("base64url");
    const nH = randomBytes(32).toString("base64url");
    db.prepare(
      `INSERT INTO lan_joins (join_id, device, confirm_jwk, confirm_key, device_name, source,
         commit_hash, n_h, created, expires, rejoin)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      joinId,
      device.jkt,
      JSON.stringify(confirm),
      confirmKey,
      name,
      source,
      commit.toString("base64url"),
      nH,
      now,
      now + COMMIT_S * 1000,
      again ? 1 : 0,
    );
    return { join_id: joinId, n_h: nH, network_id: this.o.networkId, expires_in: COMMIT_S };
  }

  /**
   * A commit with an invitation (0063). Whether the invitation is good is said only to who has its
   * id, which is no secret; whoever has it may take one of its places and no more.
   */
  private async commitInvited(
    req: IncomingMessage,
    form: URLSearchParams,
    a: { invite: string; jwk: PublicJwk; name: string; source: string; now: number },
  ) {
    const { db } = this.o;
    const { now, source } = a;
    if (form.has("confirm_jwk") || form.has("rejoin")) {
      throw new GrantError(400, "invalid_request", "an invite goes without confirm_jwk and rejoin");
    }
    const commit = bytes32(form, "commit");
    const device = await this.o.registration.provenKey(req, "/lan/join/commit", a.jwk, now);
    const its = admission(db, a.invite, now);
    if (its === null) {
      throw new GrantError(400, "invalid_grant", "this invitation is not good, or not any more");
    }
    const refusal = keyRefusal(db, device.jkt, now);
    if (refusal !== null || hasConfirmKey(db, device.jkt)) {
      const revoked = refusal === "revoked";
      throw new GrantError(
        400,
        "access_denied",
        revoked
          ? "this device's key was revoked: it is never registered again"
          : "this device is registered already",
        refusal ?? undefined,
      );
    }
    if (!rememberProof(db, device.proof, now)) {
      throw new GrantError(400, "invalid_dpop_proof", "the proof was used already");
    }
    // This device's own from before gives way, as of a join of the usual kind.
    const waiting = this.pending(now, undefined, INVITED);
    const own = waiting.filter((j) => j.device === device.jkt);
    const others = waiting.filter((j) => j.device !== device.jkt);
    const here = others.filter((j) => j.admission === its.id);
    const key = sourceKey(source);
    if (
      here.length >= JOINS_PER_ADMISSION ||
      here.some((j) => sourceKey(j.source) === key) ||
      others.length >= ADMISSION_JOINS_MAX
    ) {
      tellAdmission(db, its, "crowded", now);
      throw new GrantError(
        429,
        "temporarily_unavailable",
        "others are asking with this invitation already: whoever sent it can clear them",
        "limit_reached",
        ADMISSION_POLL_S,
      );
    }
    for (const j of own) this.voidJoin(j.id, now, "join_superseded");
    db.prepare("DELETE FROM lan_joins WHERE expires <= ?").run(now - 3_600_000);
    const joinId = randomBytes(16).toString("base64url");
    const nH = randomBytes(32).toString("base64url");
    db.prepare(
      `INSERT INTO lan_joins (join_id, device, confirm_jwk, confirm_key, device_name, source,
         commit_hash, n_h, created, expires, admission)
       VALUES (?, ?, '', '', ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ...[joinId, device.jkt, a.name, source, commit.toString("base64url"), nH],
      ...[now, now + COMMIT_S * 1000, its.id],
    );
    return { join_id: joinId, n_h: nH, network_id: this.o.networkId, expires_in: COMMIT_S };
  }

  private async reveal(req: IncomingMessage, form: URLSearchParams) {
    const now = this.now();
    const db = this.o.db;
    const row = db
      .prepare(
        `SELECT join_id, device, confirm_key, device_name, source, commit_hash, n_h, admission
         FROM lan_joins
         WHERE join_id = ? AND expires > ? AND voided IS NULL AND device_code_hash IS NULL`,
      )
      .get(form.get("join_id") ?? "", now) as
      | {
          join_id: string;
          device: string;
          confirm_key: string;
          device_name: string;
          source: string;
          commit_hash: string;
          n_h: string;
          admission: string | null;
        }
      | undefined;
    if (row === undefined) throw new GrantError(400, "invalid_grant", "no such join");
    const its = row.admission === null ? null : admission(db, row.admission, now);
    if (row.admission !== null && its === null) {
      throw new GrantError(400, "invalid_grant", "this invitation is not good any more");
    }
    // By the key that committed, or nothing changes: whoever knows the join id cannot void it.
    const proof = await this.o.registration.proofFor(req, "/lan/join/reveal", now);
    if (!proof.ok) throw new GrantError(400, "invalid_dpop_proof", proof.reason);
    if (proof.jkt !== row.device) {
      throw new GrantError(400, "invalid_dpop_proof", "the proof is not by the joining key");
    }
    if (!rememberProof(db, proof, now)) {
      throw new GrantError(400, "invalid_dpop_proof", "the proof was used already");
    }
    const nD = bytes32(form, "n_d");
    if (!timingSafeEqual(sha256(nD), b64url(row.commit_hash))) {
      db.prepare("UPDATE lan_joins SET voided = ? WHERE join_id = ?").run(now, row.join_id);
      throw new GrantError(400, "invalid_grant", "n_d is not what was committed: the join is void");
    }
    const both = {
      ...{ device: row.device, certificate: this.o.fingerprint },
      ...{ nD: nD.toString("base64url"), nH: row.n_h },
    };
    const checkCode =
      its === null
        ? joinCheckCode({ ...both, confirmKey: row.confirm_key })
        : admitCheckCode({ ...both, invite: its.id }, its.kind);
    // As long as the invitation is good: nobody has to be there to let them in at once.
    const lifetime = its === null ? JOIN_S : Math.floor((its.expires - now) / 1000);
    // Of one's own both computers are at hand: the person waits for it.
    const interval = its?.kind === "person" ? ADMISSION_POLL_S : POLL_INTERVAL_S;
    const deviceCode = randomBytes(32).toString("base64url");
    let userCode: string;
    db.exec("BEGIN IMMEDIATE");
    try {
      userCode = this.o.registration.record(
        deviceCode,
        row.device,
        row.device_name,
        row.source,
        now,
        lifetime,
      );
      db.prepare(
        `UPDATE lan_joins SET device_code_hash = ?, check_code = ?, expires = ?
         WHERE join_id = ?`,
      ).run(
        ...[
          sha256(deviceCode).toString("base64url"),
          checkCode,
          now + lifetime * 1000,
          row.join_id,
        ],
      );
      if (its !== null) tellAdmission(db, its, "asked", now);
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    return {
      device_code: deviceCode,
      user_code: showUserCode(userCode),
      check_code: checkCode,
      interval,
      expires_in: lifetime,
    };
  }

  // ---- join.claim ----

  /** LanOps: join.list, join.reject, join.claim, device.withdraw. */
  handle(c: DeviceConnection, op: string, params: Record<string, unknown>): unknown {
    switch (op) {
      case "join.list":
        return this.list(this.isAdmin(c.user));
      case "join.reject": {
        const done = this.reject(params, this.isAdmin(c.user));
        this.recheck();
        return done;
      }
      case "device.withdraw":
        return this.withdraw(c);
      default: {
        const done = this.claim(c, params);
        this.recheck();
        return done;
      }
    }
  }

  /** How many joins wait for approval now (join.list's), for hub status (5.11). */
  waitingCount(): number {
    return this.waiting(this.now()).length;
  }

  /** Revealed joins waiting for approval, a claimed one included: not their user codes. */
  private waiting(now: number): {
    index: number;
    device_name: string;
    source: string;
    created: number;
    rejoin: number;
    expires: number;
    device: string;
    check_code: string;
    admission: string | null;
    kind: AdmissionKind | null;
    name: string | null;
    line: string | null;
  }[] {
    return this.o.db
      .prepare(
        `SELECT j.id AS "index", j.device_name, j.source, j.created, j.rejoin, j.expires,
           j.device, j.check_code, j.admission, i.line,
           CASE WHEN i.id IS NULL THEN NULL WHEN i.name = '${OWN}' THEN 'own' ELSE 'person' END AS kind,
           CASE i.name WHEN '${OWN}' THEN u.name ELSE i.name END AS name
         FROM lan_joins j
         JOIN device_authorizations a ON a.device_code_hash = j.device_code_hash
         LEFT JOIN proposals p ON p.id = a.proposal_id
         LEFT JOIN lan_admissions i ON i.id = j.admission
         LEFT JOIN lan_accounts u ON u.user_id = i.user_id
         WHERE j.expires > ? AND j.voided IS NULL AND a.consumed IS NULL
           AND (p.id IS NULL OR ${WAITS})
         ORDER BY j.id`,
      )
      .all(now) as ReturnType<Joining["waiting"]>;
  }

  /**
   * join.list (5.11): every member may see them, to clear one when someone fills the places.
   * The index is the join's own, never given again. One with an invitation: the administrator
   * alone, with whom it is for and the check code to compare.
   */
  private list(admin: boolean) {
    return this.waiting(this.now())
      .filter((w) => admin || w.admission === null)
      .map((w) => ({
        index: w.index,
        device_name: w.device_name,
        address: w.source,
        created: new Date(w.created).toISOString(),
        rejoin: w.rejoin === 1,
        ...(w.admission === null
          ? {}
          : {
              admission: {
                ...(w.kind === "own" ? { kind: "own" as const } : {}),
                ...{ id: w.admission, name: String(w.name), line: String(w.line) },
              },
              check_code: w.check_code,
            }),
      }));
  }

  /** join.reject (5.11): the join voided; the new device's poll gets access_denied. */
  private reject(params: Record<string, unknown>, admin: boolean): Record<string, never> {
    const index = params["index"];
    const now = this.now();
    const its = this.waiting(now).find((w) => w.index === index);
    // Another's: not said that it is there.
    if (its === undefined || (its.admission !== null && !admin)) {
      throw new ProtocolError("not_found", "no join is waiting with this index");
    }
    this.voidJoin(its.index, now, "join_rejected", its.admission === null ? null : "not_them");
    if (its.admission !== null) this.away(its.admission, now);
    return {};
  }

  /** One with the invitation `id` was turned away: what that ends, if anything (turnedAway). */
  private away(id: string, now: number): void {
    const { db } = this.o;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const p of turnedAway(db, id, now)) this.o.proposals.cancel(p, "join_rejected");
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  /** The join voided and an approval made for it cancelled, at once: not left to be confirmed. */
  private voidJoin(
    index: number,
    now: number,
    why: string,
    ended: AdmissionEnd | null = null,
  ): void {
    const db = this.o.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE lan_joins SET voided = ?, ended = ? WHERE id = ?").run(now, ended, index);
      const claimed = db
        .prepare(
          `SELECT a.proposal_id FROM lan_joins j
           JOIN device_authorizations a ON a.device_code_hash = j.device_code_hash
           WHERE j.id = ? AND a.proposal_id IS NOT NULL`,
        )
        .get(index) as { proposal_id: string } | undefined;
      if (claimed !== undefined) this.o.proposals.cancel(claimed.proposal_id, why);
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * device.withdraw (5.11): the caller's own device revoked, without a confirmation: its names
   * released, its confirm key revoked with it, its connections ended with `revoked`.
   */
  private withdraw(c: DeviceConnection): AfterReply {
    // The administrator's last device withdrawn would leave no one to approve a device, confirm
    // user.add or reset locally (5.11): refused.
    const admin = this.o.db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
      | { value: string }
      | undefined;
    if (admin?.value === c.user) {
      const live = this.o.db
        .prepare("SELECT count(*) AS n FROM devices WHERE user = ? AND revoked_at IS NULL")
        .get(c.user) as { n: number };
      if (live.n <= 1) {
        throw new ProtocolError(
          "not_allowed",
          "this is the administrator's last device: join another one first, or hand the hub over",
        );
      }
    }
    // Answered first; then revoked, and the connection ends with revoked.
    return new AfterReply({}, () =>
      this.o.control.inTransaction((ops) => ops.revokeDevice(c.device)),
    );
  }

  /**
   * Whether the join a device code was given for was voided (join.reject): access_denied; `why`: of
   * one with an invitation, in one of four words (0063), told to who proves the device's key alone.
   */
  voided(deviceCodeHash: string): { why: AdmissionEnd | null } | null {
    const r = this.o.db
      .prepare("SELECT ended FROM lan_joins WHERE device_code_hash = ? AND voided IS NOT NULL")
      .get(deviceCodeHash) as { ended: string | null } | undefined;
    return r === undefined ? null : { why: isAdmissionEnd(r.ended) ? r.ended : null };
  }

  /** What became of the token of a join with an invitation (0063); null: it is of another kind. */
  invited(deviceCodeHash: string): { again: boolean } | null {
    const r = this.o.db
      .prepare(
        `SELECT d.last_seen, d.id FROM lan_joins j LEFT JOIN devices d ON d.id = j.device
         WHERE j.device_code_hash = ? AND j.admission IS NOT NULL`,
      )
      .get(deviceCodeHash) as { last_seen: number | null; id: string | null } | undefined;
    return r === undefined ? null : { again: r.id !== null && r.last_seen === null };
  }

  /**
   * join.claim of a join with an invitation (0063), by the administrator, as often as they like:
   * the proposal made of it before is void, and what they compared for it with it.
   */
  private claimInvited(
    c: DeviceConnection,
    index: number,
    given: { name?: unknown; open?: unknown },
    now: number,
  ): { proposal_id: string } {
    const { db } = this.o;
    type Invited = WaitingJoin & { kind: AdmissionKind | null };
    const waits = this.waiting(now).filter((w) => w.admission !== null) as Invited[];
    const its = waits.find((w) => w.index === index) as Invited;
    const others = waits.filter((w) => w.admission === its.admission && w.index !== index);
    const of = db
      .prepare(
        `SELECT a.device_code_hash AS hash, a.proposal_id, a.expires FROM lan_joins j
         JOIN device_authorizations a ON a.device_code_hash = j.device_code_hash WHERE j.id = ?`,
      )
      .get(index) as { hash: string; proposal_id: string | null; expires: number };
    db.exec("BEGIN IMMEDIATE");
    try {
      const request = this.admitting(c.user, its, others, given, now);
      if (of.proposal_id !== null) this.o.proposals.cancel(of.proposal_id, SUPERSEDED);
      const made = this.o.proposals.create(request, { user: c.user, device: null }, of.expires);
      db.prepare("UPDATE device_authorizations SET proposal_id = ? WHERE device_code_hash = ?").run(
        ...[made.proposal_id, of.hash],
      );
      db.exec("COMMIT");
      return { proposal_id: made.proposal_id };
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  /** What is asked of the administrator for `its`: by what its invitation is for, and by nothing else. */
  private admitting(
    user: string,
    its: WaitingJoin & { kind: AdmissionKind | null },
    others: readonly WaitingJoin[],
    given: { name?: unknown; open?: unknown },
    now: number,
  ): ProposalRequest {
    const { db } = this.o;
    if (its.kind !== "own") {
      return { kind: "user.admit", params: admitAsked(db, user, its, others, given, now) };
    }
    if (given.name !== undefined || given.open !== undefined) {
      throw new ProtocolError("bad_request", "name and open are for somebody else's computer");
    }
    return { kind: "device.admit", params: ownAsked(db, user, its, others, now) };
  }

  /**
   * join.claim (5.11): by the user code the new device shows, or by join.list's index. A wrong
   * user code counts towards the lock (5 a quarter of an hour, per account and device); an index
   * does not and is not locked (it is no secret: nothing to guess), not_found all the same.
   */
  private claim(c: DeviceConnection, params: Record<string, unknown>): { proposal_id: string } {
    const now = this.now();
    const db = this.o.db;
    const typed = params["user_code"];
    const index = params["index"];
    if ((typed === undefined) === (index === undefined)) {
      throw new ProtocolError("bad_request", "give either user_code or index");
    }
    const byIndex = index !== undefined;
    if (byIndex && (typeof index !== "number" || !Number.isSafeInteger(index))) {
      throw new ProtocolError("bad_request", "index must be an index from join.list");
    }
    const { name, open } = params;
    if (
      byIndex &&
      this.isAdmin(c.user) &&
      this.waiting(now).some((w) => w.index === index && w.admission !== null)
    ) {
      return this.claimInvited(c, index as number, { name, open }, now);
    }
    if (name !== undefined || open !== undefined) {
      throw new ProtocolError("bad_request", "name and open are for a join with an invitation");
    }
    const keys: [string, string][] = [["lan_join_claim", `${c.user}\n${c.device}`]];
    if (!byIndex && lockedUntil(db, keys, now) > now) {
      throw new ProtocolError(
        "limit_reached",
        "too many wrong user codes from this device: wait a quarter of an hour",
      );
    }
    const missing = byIndex
      ? "no join is waiting with this index"
      : "no join is pending with this user code";
    /** Not found: a user code's counted towards the lock, an index's not. */
    const miss = (): never => {
      if (!byIndex) countFailure(db, keys, now);
      throw new ProtocolError("not_found", missing);
    };
    const code = typeof typed === "string" ? readUserCode(typed) : null;
    // Unclaimed, unexpired, not done, of a join not voided: any other is as a wrong code.
    const pending = `FROM device_authorizations a JOIN lan_joins j ON j.device_code_hash = a.device_code_hash
               WHERE a.expires > ? AND a.consumed IS NULL AND a.user_id IS NULL AND j.voided IS NULL
                 -- One with an invitation is nobody's own device: never approved as one.
                 AND ${USUAL}`;
    const columns = `SELECT a.user_code, a.device, a.device_name, a.source, a.created, a.expires,
                 j.confirm_key, j.check_code, j.rejoin`;
    const row =
      !byIndex && code === null
        ? undefined
        : ((byIndex
            ? db.prepare(`${columns} ${pending} AND j.id = ?`).get(now, index as number)
            : db.prepare(`${columns} ${pending} AND a.user_code = ?`).get(now, code as string)) as
            | {
                user_code: string;
                device: string;
                device_name: string;
                source: string;
                created: number;
                expires: number;
                confirm_key: string;
                check_code: string;
                rejoin: number;
              }
            | undefined);
    // A rejoin is claimed by the device's own account, or by the administrator on its behalf
    // (5.11 "移交中枢"); for anyone else it is as a wrong code.
    const owner = row?.rejoin === 1 ? ownerOf(db, row.device) : null;
    // A rejoin's approval names the device as registered, never as the joining side says.
    const registered =
      row?.rejoin === 1
        ? (db.prepare("SELECT name FROM devices WHERE id = ?").get(row.device) as
            | { name: string }
            | undefined)
        : undefined;
    const account = owner === null ? null : this.accountName(owner);
    const claimable =
      row !== undefined &&
      (row.rejoin !== 1 ||
        (owner !== null && account !== null && (owner === c.user || this.isAdmin(c.user))));
    if (row === undefined || !claimable) return miss();
    let made: { proposal_id: string } | null = null;
    db.exec("BEGIN IMMEDIATE");
    try {
      const claimed = db
        .prepare(
          "UPDATE device_authorizations SET user_id = ? WHERE user_code = ? AND user_id IS NULL",
        )
        .run(c.user, row.user_code);
      if (Number(claimed.changes) === 1) {
        made = this.o.proposals.create(
          {
            kind: "device.approve",
            params: {
              device_name: registered?.name ?? row.device_name,
              device: row.device,
              authorized_at: Math.floor(row.created / 1000),
              source: row.source,
              confirm_key: row.confirm_key,
              check_code: row.check_code,
              ...(row.rejoin === 1
                ? {
                    rejoin: true as const,
                    account: account as string,
                    // The administrator approving another account's device (5.11).
                    on_behalf: owner !== c.user,
                  }
                : {}),
            },
          },
          { user: c.user, device: null },
          // Confirmable as long as the device code lasts.
          row.expires,
        );
        db.prepare("UPDATE device_authorizations SET proposal_id = ? WHERE user_code = ?").run(
          made.proposal_id,
          row.user_code,
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    if (made === null) {
      // Claimed meanwhile by another: as wrong.
      return miss();
    }
    return { proposal_id: made.proposal_id };
  }

  // ---- the approval and the token ----

  /**
   * device.approve's part on a LAN hub, in the confirmation's transaction: the confirm key of the
   * join this approval was made for, its thumbprint the one in the params (the one the person
   * compared, in the check code), registered with the device. Anything else fails the proposal.
   */
  approvingIn(proposalId: string, params: DeviceApproveParams, by: string | null = null): void {
    const row = this.o.db
      .prepare(
        `SELECT j.confirm_jwk, j.confirm_key FROM device_authorizations a
         JOIN lan_joins j ON j.device_code_hash = a.device_code_hash
         WHERE a.proposal_id = ? AND j.voided IS NULL`,
      )
      .get(proposalId) as { confirm_jwk: string; confirm_key: string } | undefined;
    if (row === undefined) {
      throw new ControlError("not_allowed", "this approval is not of a join on this hub");
    }
    const jwk = JSON.parse(row.confirm_jwk) as PublicJwk;
    if (
      params.confirm_key === undefined ||
      params.confirm_key !== row.confirm_key ||
      thumbprint(jwk) !== params.confirm_key
    ) {
      throw new ControlError(
        "not_allowed",
        "the confirm key is not the one the join was made with",
      );
    }
    // Approved again (never got its token): the key it was approved with stays.
    if (currentConfirmKey(this.o.db, params.device)?.thumbprint === params.confirm_key) return;
    try {
      addConfirmKey(this.o.db, { device: params.device, jwk, now: new Date(this.now()), by });
    } catch (err) {
      if (err instanceof ConfirmKeyRefused) throw new ControlError("not_allowed", err.message);
      throw err;
    }
  }

  /** lan:<name> of account `user`, or null. */
  private accountName(user: string): string | null {
    const r = this.o.db.prepare("SELECT name FROM lan_accounts WHERE user_id = ?").get(user) as
      | { name: string }
      | undefined;
    return r === undefined ? null : `lan:${r.name}`;
  }

  private isAdmin(user: string): boolean {
    const r = this.o.db.prepare("SELECT value FROM meta WHERE key = 'lan_admin'").get() as
      | { value: string }
      | undefined;
    return r?.value === user;
  }

  /** What a token given to a joined device carries besides 5.10's (5.11 "加入的端点"). */
  tokenExtras(device: string, deviceCodeHash?: string): Record<string, unknown> {
    const r = this.o.db
      .prepare(
        "SELECT a.name FROM devices d JOIN lan_accounts a ON a.user_id = d.user WHERE d.id = ?",
      )
      .get(device) as { name: string } | undefined;
    const admitted = deviceCodeHash === undefined ? null : admittedBy(this.o.db, deviceCodeHash);
    return {
      ...(admitted === null ? {} : { admitted }),
      ...(r === undefined ? {} : { account: `lan:${r.name}` }),
      network_id: this.o.networkId,
      epoch: this.o.epoch,
      fingerprint: this.o.fingerprint,
    };
  }
}
