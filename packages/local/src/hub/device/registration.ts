// Registering devices (5.1, 5.10): the device code flow (RFC 8628) and the join key grant.
//
// A device asks POST /oauth/device_authorization with its public key and name, a DPoP proof by that
// same key (whoever lacks the private key cannot make a pending record that shows someone else's
// check code). A person logged in enters its user code at /device (a GET only prefills it,
// web/device-pages.ts): that makes the device.approve proposal (enterUserCode, here), whose page
// shows the check code and says to refuse if the device is not at hand. Confirmed, the device is
// recorded; its next poll of the token endpoint (grant_type device_code) gets its token, once. An
// unattended device instead redeems a join key a person issued (grant_type join_key): the key
// taken, the device recorded and its token given in one transaction, attributed to the issuing
// user.
//
// Wrong user codes are counted per user, per web session and per source address, each locked for 15
// minutes after 5; device_authorization is limited to 10 a minute per source address. These are
// guardrails, as is the check code (compared by a person).

import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";
import { readForm, sendJson } from "../http.ts";
import { JwsError, type PublicJwk, publicKey, thumbprint } from "../jws.ts";
import type { ProposalExecutor, Proposals } from "../proposals/proposals.ts";
import { hasUnsafe } from "../text.ts";
import { ACCESS_TOKEN_MS, type DeviceAuth, single, type TokenAnswer } from "./auth.ts";
import { rememberProof, verifyProof } from "./dpop.ts";
import {
  countFailure,
  countRate,
  keyRefusal,
  lockedUntil,
  newUserCode,
  readUserCode,
  registerDeviceIn,
  showUserCode,
  sourceAddress,
  sourceKey,
} from "./register.ts";

export const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
export const JOIN_KEY_GRANT = "urn:batolin:params:oauth:grant-type:join_key";
/** The client every device is (5.10: client_id is fixed). */
export const CLIENT_ID = "batolin";
/** How long a device code lasts (5.10: initial value 600 s), and the polling interval (5 s). */
export const DEVICE_CODE_S = 600;
export const POLL_INTERVAL_S = 5;
/** device_authorization requests per source address a minute (5.10: initial value 10). */
export const AUTHORIZATIONS_PER_MINUTE = 10;
/** The longest device name (bytes of UTF-8). */
const DEVICE_NAME_MAX_BYTES = 64;

const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");

export interface RegistrationOptions {
  origin: string;
  db: DatabaseSync;
  auth: DeviceAuth;
  control: ProposalExecutor;
  proposals: Proposals;
  /** The configured client_ip_header, or null. */
  clientIpHeader: string | null;
  /**
   * A LAN hub's origins: every address it listens on now (a proof's htu may name any of them, as
   * DeviceAuth's). Default: `origin` alone.
   */
  origins?: () => readonly string[];
  /**
   * A LAN hub's registration (5.11 "设备加入"): devices join through its own endpoints
   * (hub/lan/joining.ts) and poll the token endpoint with the device code they get; there is no
   * /oauth/device_authorization and no join key grant. A token given carries `tokenExtras`.
   */
  lan?: {
    tokenExtras(device: string, deviceCodeHash?: string): Record<string, unknown>;
    /**
     * Of a device code given for a join with an invitation (0063): whether its token may be fetched
     * once more, the device not having connected yet. Null: of any other join.
     */
    invited(deviceCodeHash: string): { again: boolean } | null;
    /** Whether the join this device code was given for was cleared (access_denied), and why. */
    voided(deviceCodeHash: string): { why: string | null } | null;
    /** A grant of its own (5.11 pair_code), or null when it is not one. */
    grant?(
      grant: string | null,
      req: IncomingMessage,
      form: URLSearchParams,
    ): Promise<TokenAnswer> | null;
  };
  now?: () => number;
  log?: (line: string) => void;
}

/** A refused token request, as the OAuth layer answers it. */
export class GrantError extends Error {
  readonly status: number;
  readonly error: string;
  readonly batolin: string | undefined;
  /** Seconds to wait (Retry-After), when the refusal is a limit. */
  readonly retryAfter: number | undefined;
  constructor(
    status: number,
    error: string,
    description: string,
    batolin?: string,
    retryAfter?: number,
  ) {
    super(description);
    this.status = status;
    this.error = error;
    this.batolin = batolin;
    this.retryAfter = retryAfter;
  }
}

export class Registration {
  private readonly o: RegistrationOptions;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(options: RegistrationOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
  }

  /** The device authorization endpoint's address. */
  get authorizationEndpoint(): string {
    return `${this.o.origin}/oauth/device_authorization`;
  }

  /** Whether the join key grant is taken here (not on a LAN hub, 5.11). */
  get takesJoinKeys(): boolean {
    return this.o.lan === undefined;
  }

  /** Every address of `path` a proof may name (one but on a LAN hub). */
  private addresses(path: string): string[] {
    return (this.o.origins?.() ?? [this.o.origin]).map((o) => `${o}${path}`);
  }

  /** Answers the request; false if it is not one of these. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", this.o.origin);
    const method = req.method ?? "GET";
    if (url.pathname === "/oauth/device_authorization" && this.o.lan === undefined) {
      if (method !== "POST") {
        res.setHeader("allow", "POST");
        sendJson(res, 405, this.oauthBody("invalid_request", "POST only"));
        return true;
      }
      const answer = await this.authorize(req);
      for (const [name, value] of Object.entries(answer.headers ?? {})) res.setHeader(name, value);
      sendJson(res, answer.status, answer.body);
      return true;
    }
    return false;
  }

  // ---- POST /oauth/device_authorization ----

  private async authorize(req: IncomingMessage): Promise<TokenAnswer> {
    const now = this.now();
    try {
      const form = await readForm(req);
      if (form === null)
        throw new GrantError(400, "invalid_request", "a form-encoded body is expected");
      const repeated = [...new Set(form.keys())].find((k) => form.getAll(k).length > 1);
      if (repeated !== undefined) {
        throw new GrantError(400, "invalid_request", `${repeated} is given more than once`);
      }
      if (form.get("client_id") !== CLIENT_ID) {
        throw new GrantError(401, "invalid_client", `client_id is ${CLIENT_ID}`);
      }
      const source = sourceAddress(req, this.o.clientIpHeader);
      // A guardrail on flooding, per source address (one proxy, without client_ip_header).
      if (
        countRate(this.o.db, "device_authorization", sourceKey(source), 60_000, now) >
        AUTHORIZATIONS_PER_MINUTE
      ) {
        // 5.10: 429 with Retry-After; slow_down is the token endpoint's (RFC 8628).
        throw new GrantError(
          429,
          "temporarily_unavailable",
          "too many device authorizations from this address",
          "limit_reached",
          60,
        );
      }
      const jwk = deviceJwk(form.get("device_jwk"));
      const name = deviceName(form.get("device_name"));
      const device = await this.provenKey(req, "/oauth/device_authorization", jwk, now);
      const refusal = keyRefusal(this.o.db, device.jkt, now);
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
      if (!rememberProof(this.o.db, device.proof, now)) {
        throw new GrantError(400, "invalid_dpop_proof", "the proof was used already");
      }
      const deviceCode = randomBytes(32).toString("base64url");
      const userCode = this.record(deviceCode, device.jkt, name, source, now);
      const shownCode = showUserCode(userCode);
      return {
        status: 200,
        body: {
          device_code: deviceCode,
          user_code: shownCode,
          verification_uri: `${this.o.origin}/device`,
          verification_uri_complete: `${this.o.origin}/device?user_code=${shownCode}`,
          expires_in: DEVICE_CODE_S,
          interval: POLL_INTERVAL_S,
        },
      };
    } catch (err) {
      return this.refusal(err);
    }
  }

  /**
   * Records a pending authorization under a user code no other pending one has, for
   * `lifetimeS` (a LAN hub's join: 300 s, 5.11); that code.
   */
  record(
    deviceCode: string,
    device: string,
    name: string,
    source: string,
    now: number,
    lifetimeS = DEVICE_CODE_S,
  ): string {
    const db = this.o.db;
    // Expired an hour ago (as the sweep): a code past its time still answers expired_token a while.
    db.prepare("DELETE FROM device_authorizations WHERE expires <= ? AND consumed IS NULL").run(
      now - 3_600_000,
    );
    for (let attempt = 0; ; attempt++) {
      const userCode = newUserCode();
      try {
        db.prepare(
          `INSERT INTO device_authorizations
             (device_code_hash, user_code, device, device_name, source, created, expires, interval_s)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          sha256(deviceCode),
          userCode,
          device,
          name,
          source,
          now,
          now + lifetimeS * 1000,
          POLL_INTERVAL_S,
        );
        return userCode;
      } catch (err) {
        // 20^8 codes: a clash is rare, and a few tries end it.
        if (
          attempt < 5 &&
          /UNIQUE constraint failed: device_authorizations\.user_code/.test(String(err))
        ) {
          continue;
        }
        throw err;
      }
    }
  }

  // ---- /device ----

  // ---- a person enters a user code (the cloud's /device page; a LAN hub's join.claim) ----

  /**
   * `user` enters `typed` (what they typed for the user code): counted against `keys` (the
   * user, their web session, their source address, …) when wrong, locked for a quarter of an
   * hour after 5 (5.10). Claimed by this user (of two entering it at once, one), the
   * device.approve proposal is made and recorded with the code, in one transaction.
   */
  enterUserCode(
    user: string,
    typed: readonly string[],
    keys: [string, string][],
  ):
    | { kind: "locked" }
    | { kind: "invalid" }
    | { kind: "proposed"; proposalId: string }
    | { kind: "taken" } {
    const now = this.now();
    if (lockedUntil(this.o.db, keys, now) > now) return { kind: "locked" };
    const code = typed.length === 1 ? readUserCode(typed[0] as string) : null;
    const pending =
      code === null
        ? undefined
        : (this.o.db
            .prepare(
              `SELECT user_code, device, device_name, source, created, expires, user_id, proposal_id
               FROM device_authorizations
               WHERE user_code = ? AND expires > ? AND consumed IS NULL`,
            )
            .get(code, now) as
            | {
                user_code: string;
                device: string;
                device_name: string;
                source: string;
                created: number;
                expires: number;
                user_id: string | null;
                proposal_id: string | null;
              }
            | undefined);
    // One already entered by another user is not this user's to approve: a wrong code to them.
    if (pending === undefined || (pending.user_id !== null && pending.user_id !== user)) {
      countFailure(this.o.db, keys, now);
      return { kind: "invalid" };
    }
    if (pending.proposal_id !== null) return { kind: "proposed", proposalId: pending.proposal_id };
    // Claimed by this user (of two entering it at once, one), proposed, and the proposal recorded
    // with the code, in one transaction: none of it is left half done.
    const db = this.o.db;
    let made: { proposal_id: string } | null = null;
    db.exec("BEGIN IMMEDIATE");
    try {
      const claimed = db
        .prepare(
          "UPDATE device_authorizations SET user_id = ? WHERE user_code = ? AND user_id IS NULL",
        )
        .run(user, pending.user_code);
      if (Number(claimed.changes) === 1) {
        made = this.o.proposals.create(
          {
            kind: "device.approve",
            params: {
              device_name: pending.device_name,
              device: pending.device,
              authorized_at: Math.floor(pending.created / 1000),
              source: pending.source,
            },
          },
          { user, device: null },
          // Confirmable as long as the device code lasts (5.10).
          pending.expires,
        );
        db.prepare("UPDATE device_authorizations SET proposal_id = ? WHERE user_code = ?").run(
          made.proposal_id,
          pending.user_code,
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    return made === null ? { kind: "taken" } : { kind: "proposed", proposalId: made.proposal_id };
  }

  // ---- POST /oauth/token: the device code and join key grants ----

  /** grant_type device_code (RFC 8628 3.4, 3.5). */
  async deviceCodeGrant(req: IncomingMessage, form: URLSearchParams): Promise<TokenAnswer> {
    const now = this.now();
    try {
      // RFC 8628 3.4: the client identifies itself.
      if (form.get("client_id") !== CLIENT_ID) {
        throw new GrantError(401, "invalid_client", `client_id is ${CLIENT_ID}`);
      }
      const proof = await this.proofFor(req, "/oauth/token", now);
      if (!proof.ok) throw new GrantError(400, "invalid_dpop_proof", proof.reason);
      const hash = sha256(form.get("device_code") ?? "");
      const row = this.o.db
        .prepare(
          `SELECT device, created, expires, interval_s, last_poll, proposal_id, consumed
           FROM device_authorizations WHERE device_code_hash = ?`,
        )
        .get(hash) as
        | {
            device: string;
            created: number;
            expires: number;
            interval_s: number;
            last_poll: number | null;
            proposal_id: string | null;
            consumed: number | null;
          }
        | undefined;
      if (row === undefined) throw new GrantError(400, "invalid_grant", "no such device code");
      if (row.device !== proof.jkt) {
        throw new GrantError(400, "invalid_dpop_proof", "the proof is not by this device's key");
      }
      if (!rememberProof(this.o.db, proof, now)) {
        throw new GrantError(400, "invalid_dpop_proof", "the proof was used already");
      }
      const invited = this.o.lan?.invited(hash) ?? null;
      const again = row.consumed !== null && invited?.again === true;
      if (row.consumed !== null && !again) {
        throw new GrantError(400, "invalid_grant", "used already");
      }
      if (now >= row.expires) throw new GrantError(400, "expired_token", "the device code expired");
      if (row.last_poll !== null && now - row.last_poll < row.interval_s * 1000) {
        this.o.db
          .prepare(
            "UPDATE device_authorizations SET interval_s = interval_s + 5, last_poll = ? WHERE device_code_hash = ?",
          )
          .run(now, hash);
        throw new GrantError(400, "slow_down", `poll every ${row.interval_s + 5} s at most`);
      }
      this.o.db
        .prepare("UPDATE device_authorizations SET last_poll = ? WHERE device_code_hash = ?")
        .run(now, hash);
      const voided = this.o.lan?.voided(hash) ?? null;
      if (voided !== null) {
        throw new GrantError(
          ...[400, "access_denied", "the join was cleared (join.reject)", voided.why ?? undefined],
        );
      }
      const proposal = row.proposal_id === null ? null : this.o.proposals.get(row.proposal_id);
      const decided = row.proposal_id === null ? "pending" : proposal?.state;
      // Not let in this time is not refused: it waits, and may be let in yet (0063).
      const state = invited !== null && decided !== "confirmed" ? "pending" : decided;
      if (state === "pending") {
        throw new GrantError(400, "authorization_pending", "not confirmed yet");
      }
      if (state !== "confirmed") {
        // Why, when the cloud decided it (failed: not_allowed; cancelled: passkey_reset, …).
        throw new GrantError(
          400,
          "access_denied",
          `not approved (${state ?? "gone"})`,
          proposal?.reason ?? undefined,
        );
      }
      const given = this.give(row.device, (db) => {
        if (again) {
          // The answer was lost: another token, and the one before is good no more.
          db.prepare("DELETE FROM access_tokens WHERE device = ?").run(row.device);
          return;
        }
        const taken = db
          .prepare(
            "UPDATE device_authorizations SET consumed = ? WHERE device_code_hash = ? AND consumed IS NULL",
          )
          .run(now, hash);
        if (Number(taken.changes) !== 1) throw new GrantError(400, "invalid_grant", "used already");
        // Two codes for one key, both approved: the first redeemed gives the token, and a code
        // made before the device got a token gives none.
        const last = db.prepare("SELECT last_renewed FROM devices WHERE id = ?").get(row.device) as
          | { last_renewed: number | null }
          | undefined;
        if (last?.last_renewed != null && last.last_renewed > row.created) {
          throw new GrantError(400, "invalid_grant", "this device got its token by another code");
        }
      });
      // A LAN hub's: the account, network id, epoch and fingerprint the device checks (5.11).
      return this.o.lan === undefined
        ? given
        : { ...given, body: { ...given.body, ...this.o.lan.tokenExtras(row.device, hash) } };
    } catch (err) {
      return this.refusal(err);
    }
  }

  /**
   * grant_type join_key (5.10): the key taken once (atomically, by its hash), its bound name
   * matched, its user admitted, the device recorded as theirs and its token given, in one
   * transaction; any refusal leaves the key as it was.
   */
  async joinKeyGrant(req: IncomingMessage, form: URLSearchParams): Promise<TokenAnswer> {
    const now = this.now();
    try {
      const jwk = deviceJwk(form.get("device_jwk"));
      const name = deviceName(form.get("device_name"));
      const device = await this.provenKey(req, "/oauth/token", jwk, now);
      if (!rememberProof(this.o.db, device.proof, now)) {
        throw new GrantError(400, "invalid_dpop_proof", "the proof was used already");
      }
      // A revoked key says so, as at device_authorization; other refusals come with the record.
      if (keyRefusal(this.o.db, device.jkt, now) === "revoked") {
        throw new GrantError(400, "access_denied", "this device's key was revoked", "revoked");
      }
      // By the key's SHA-256: the lookup compares hashes of a 256-bit secret, which tells an
      // attacker timing it nothing about the key itself.
      const keyHash = sha256(form.get("join_key") ?? "");
      return this.give(device.jkt, (db, ops) => {
        const key = db
          .prepare(
            `UPDATE join_keys SET used = ?1 WHERE key_hash = ?2 AND used IS NULL AND expires > ?1
             RETURNING user_id, device_name`,
          )
          .get(now, keyHash) as { user_id: string; device_name: string | null } | undefined;
        if (key === undefined) throw new GrantError(400, "invalid_grant", "not a valid join key");
        if (key.device_name !== null && key.device_name !== name) {
          throw new GrantError(400, "invalid_grant", "the join key is bound to another name");
        }
        // Its user's admission is checked with the device's standing, in this transaction.
        registerDeviceIn(db, ops, {
          device: device.jkt,
          user: key.user_id,
          name,
          by: "join_key",
          now,
        });
      });
    } catch (err) {
      return this.refusal(err);
    }
  }

  /**
   * In one transaction: `take` (the code or key, the device recorded), the device's standing,
   * and its token. A throw anywhere rolls all of it back.
   */
  give(
    device: string,
    take: (
      db: DatabaseSync,
      ops: Parameters<Parameters<ProposalExecutor["inTransaction"]>[0]>[0],
    ) => void,
  ): TokenAnswer {
    const issued = this.o.control.inTransaction((ops) => {
      take(this.o.db, ops);
      const standing = this.o.auth.standing(device, { offline: false });
      if (standing === null) throw new GrantError(400, "invalid_grant", "no such device");
      if (typeof standing === "string") {
        throw new GrantError(400, "access_denied", standing, standing);
      }
      return this.o.auth.issueIn(device);
    });
    return {
      status: 200,
      body: {
        access_token: issued.token,
        token_type: "DPoP",
        expires_in: ACCESS_TOKEN_MS / 1000,
        device_id: device,
        server_time: this.now(),
      },
    };
  }

  /** A LAN hub's own grant, answered; null when `grant` is none of its. */
  lanGrant(
    grant: string | null,
    req: IncomingMessage,
    form: URLSearchParams,
  ): Promise<TokenAnswer> | null {
    return this.o.lan?.grant?.(grant, req, form) ?? null;
  }

  /** The request's DPoP proof, checked for a POST to `path` at any of this cloud's addresses. */
  async proofFor(req: IncomingMessage, path: string, now: number) {
    const proof = single(req.headersDistinct, "dpop");
    let first: Awaited<ReturnType<typeof verifyProof>> | null = null;
    for (const htu of this.addresses(path)) {
      const r = await verifyProof(proof, { htm: "POST", htu }, now);
      if (r.ok) return r;
      first ??= r;
    }
    return first as Awaited<ReturnType<typeof verifyProof>>;
  }

  /**
   * The DPoP proof checked for a POST to `path`, its key `jwk`'s: the key's thumbprint and the
   * proof. Throws GrantError.
   */
  async provenKey(req: IncomingMessage, path: string, jwk: PublicJwk, now: number) {
    const proof = await this.proofFor(req, path, now);
    if (!proof.ok) throw new GrantError(400, "invalid_dpop_proof", proof.reason);
    const jkt = thumbprint(jwk);
    if (proof.jkt !== jkt) {
      throw new GrantError(400, "invalid_dpop_proof", "the proof is not by device_jwk's key");
    }
    return { jkt, proof };
  }

  /** Removes what has run out: device codes, rate windows, failure counts with no lock left. */
  sweep(): void {
    const now = this.now();
    this.o.db.prepare("DELETE FROM device_authorizations WHERE expires <= ?").run(now - 3_600_000);
    this.o.db.prepare("DELETE FROM rate_counts WHERE window_start <= ?").run(now - 3_600_000);
    this.o.db
      .prepare("DELETE FROM code_failures WHERE locked_until <= ?1 AND updated <= ?1 - ?2")
      .run(now, 3_600_000);
  }

  /** A refusal as the OAuth layer answers it (GrantError, ControlError); anything else thrown. */
  refusal(err: unknown): TokenAnswer {
    if (err instanceof GrantError) {
      return {
        status: err.status,
        body: this.oauthBody(err.error, err.message, err.batolin),
        ...(err.retryAfter === undefined
          ? {}
          : { headers: { "retry-after": String(err.retryAfter) } }),
      };
    }
    if (err instanceof ControlError) {
      return { status: 400, body: this.oauthBody("access_denied", err.message, err.code) };
    }
    throw err;
  }

  private oauthBody(error: string, description: string, batolin?: string) {
    return {
      error,
      error_description: description,
      ...(batolin === undefined ? {} : { batolin_error: batolin }),
      server_time: this.now(),
    };
  }
}

/**
 * The device's public key: exactly a P-256 public JWK ({kty, crv, x, y}, canonical coordinates,
 * nothing else), as a DPoP proof's header must be (0028): one key, one thumbprint.
 */
export function deviceJwk(value: string | null): PublicJwk {
  let jwk: unknown;
  try {
    jwk = JSON.parse(value ?? "");
  } catch {
    throw new GrantError(400, "invalid_request", "device_jwk is not JSON");
  }
  try {
    return publicKey(jwk).jwk;
  } catch (err) {
    if (!(err instanceof JwsError)) throw err;
    throw new GrantError(400, "invalid_request", `device_jwk: ${err.message}`);
  }
}

/** The name a device gives itself: trimmed, at most 64 bytes, every character visible. */
export function deviceName(value: string | null): string {
  const name = (value ?? "").trim();
  if (name === "" || Buffer.byteLength(name) > DEVICE_NAME_MAX_BYTES || hasUnsafe(name)) {
    throw new GrantError(
      400,
      "invalid_request",
      "device_name is a name of at most 64 bytes, every character visible",
    );
  }
  return name;
}
