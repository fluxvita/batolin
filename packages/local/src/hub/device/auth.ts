// Devices' tokens and authentication (5.1, 5.10). An access token is opaque, 256 random bits,
// kept by its hash; its record holds the device and the device key's thumbprint (cnf.jkt), and
// every use comes with a DPoP proof by that key. There is no refresh token: a device renews
// with an assertion signed by its key (jwt-bearer). Renewal, the connection handshake and
// renewal on a connection all check the device is not revoked, its user is on the admission
// list (a removal suspends: not_admitted), and (renewal) it has not been offline past the limit
// (reregister_required).
//
// The connection layer uses authenticate() at the handshake and renew() for auth.renew, and
// ends a connection when onEnded() says its user is no longer admitted. A revoked device's
// connection is ended by the revocation itself (the control plane and the relay), not here.

import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { checkTimes, JwsError, publicKey, verifyJws } from "../jws.ts";
import { purgeExpired, REPLAY_KEEP_MS, rememberJti, rememberProof, verifyProof } from "./dpop.ts";
import { countRate } from "./register.ts";

/** How long an access token lasts (5.10: initial value 1 hour). */
export const ACCESS_TOKEN_MS = 60 * 60 * 1000;
/** How long a device may go without renewing before it must register again (5.1: 90 days). */
export const OFFLINE_LIMIT_MS = 90 * 24 * 60 * 60 * 1000;
/**
 * Renewals per device a minute (5.10: initial value 10), beyond which slow_down: flow control,
 * counted in control.db so other processes add to it.
 */
export const RENEWALS_PER_MINUTE = 10;
/** The longest a renewal assertion may be valid for (5.10: 60 s). */
export const ASSERTION_MAX_S = 60;

/** Why a device's token or connection is refused (5.10's error codes). */
export type DeviceRefusal =
  | "token_expired"
  | "revoked"
  | "reregister_required"
  | "not_admitted"
  | "bad_credential";

export type Authenticated = { ok: true; device: string; user: string; expiresAt: number };
export type HandshakeRefused = {
  ok: false;
  status: 401;
  wwwAuthenticate: string;
  /** server_time: the cloud's clock, Unix milliseconds (5.10). */
  body: { batolin_error: DeviceRefusal; server_time: number };
};

/** Request headers as Node gives them in headersDistinct: every value, never joined. */
export type DistinctHeaders = Readonly<Record<string, readonly string[] | undefined>>;

/**
 * The one value of a header that may appear at most once (RFC 9449: Authorization and DPoP):
 * undefined when absent, null when repeated.
 */
export function single(headers: DistinctHeaders, name: string): string | undefined | null {
  const values = headers[name];
  if (values === undefined || values.length === 0) return undefined;
  return values.length === 1 ? values[0] : null;
}

/** The token endpoint's answer: a status and a JSON body. */
export interface TokenAnswer {
  status: number;
  body: Record<string, unknown>;
  /** Headers to send with it (Retry-After on a limit). */
  headers?: Record<string, string>;
}

/**
 * Whether a user may hold devices: in a public deployment, their identity on the admission list
 * (the cloud's accounts and admission.ts); on a LAN hub, every one of its accounts (5.11).
 */
export interface Admission {
  admits(user: string): boolean;
  /** admits() for many users at once: the list read once, as it is now. */
  snapshot(): (user: string) => boolean;
}

export interface DeviceAuthOptions {
  /** The configured origin: the token endpoint and the connection address are under it. */
  origin: string;
  /**
   * A LAN hub's origins: every address it listens on now (5.11: a DPoP proof's htu may name any
   * of them). Without it, `origin` alone.
   */
  origins?: () => readonly string[];
  /**
   * What a renewal assertion's `aud` must be: a LAN hub's `lan:<network_id>` (5.11: never an
   * address, which two hubs may share). Without it, the token endpoint under `origin`.
   */
  audience?: string;
  db: DatabaseSync;
  /** Whether a user may hold devices now (5.10: the public deployment's admission list). */
  admission: Admission;
  now?: () => number;
}

/** The longest renewal assertion taken (bytes). */
const ASSERTION_MAX_BYTES = 8192;

const hash = (token: string) => createHash("sha256").update(token).digest("base64url");

export class DeviceAuth {
  private readonly o: DeviceAuthOptions;
  private readonly now: () => number;
  private readonly listeners = new Set<(device: string, code: "not_admitted") => void>();
  /** Devices whose user was found not admitted by sweep(), until admitted again. */
  private readonly suspended = new Set<string>();

  constructor(options: DeviceAuthOptions) {
    this.o = options;
    this.now = options.now ?? Date.now;
  }

  /** The token endpoint's address. */
  get tokenEndpoint(): string {
    return `${this.o.origin}/oauth/token`;
  }

  /** Every address of the token endpoint a request may name (one but on a LAN hub). */
  private tokenEndpoints(): string[] {
    return (this.o.origins?.() ?? [this.o.origin]).map((o) => `${o}/oauth/token`);
  }

  /** Every address of the device connection a proof may name (one but on a LAN hub). */
  private connectionUrls(): string[] {
    return (this.o.origins?.() ?? [this.o.origin]).map(
      (o) => `${o.replace(/^https:/, "wss:")}/v1/device`,
    );
  }

  /** The device connection's address (5.10: wss://<cloud>/v1/device); the origin is https. */
  get connectionUrl(): string {
    return `${this.o.origin.replace(/^https:/, "wss:")}/v1/device`;
  }

  /**
   * A new access token for the device, bound to its key (the device id is the key's thumbprint,
   * so cnf.jkt is the id). Every way a device gets a token counts as renewing (the offline limit
   * starts again), in the same transaction.
   */
  issue(device: string): { token: string; expiresAt: number } {
    const db = this.o.db;
    db.exec("BEGIN IMMEDIATE");
    try {
      const issued = this.issueIn(device);
      db.exec("COMMIT");
      return issued;
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * issue() inside the caller's transaction (a registration: the code or key taken, the device
   * recorded and its token given together, or none of it). The device's earlier tokens are void
   * from now on (5.10): a connection they opened goes on, and changes to the new token with
   * auth.renew before its own runs out.
   */
  issueIn(device: string): { token: string; expiresAt: number } {
    const now = this.now();
    const token = randomBytes(32).toString("base64url");
    this.o.db.prepare("DELETE FROM access_tokens WHERE device = ?").run(device);
    this.o.db
      .prepare(
        "INSERT INTO access_tokens (token_hash, device, jkt, issued, expires) VALUES (?, ?, ?, ?, ?)",
      )
      .run(hash(token), device, device, now, now + ACCESS_TOKEN_MS);
    this.o.db.prepare("UPDATE devices SET last_renewed = ? WHERE id = ?").run(now, device);
    return { token, expiresAt: now + ACCESS_TOKEN_MS };
  }

  /**
   * Where the device stands now: its user, or why it may not have a token (revoked, offline past
   * the limit, its user not admitted). Null when there is no such device.
   */
  standing(
    device: string,
    options: { offline: boolean; admits?: (user: string) => boolean },
  ): { user: string } | DeviceRefusal | null {
    const r = this.o.db
      .prepare("SELECT user, created, revoked_at, last_renewed FROM devices WHERE id = ?")
      .get(device) as
      | { user: string; created: string; revoked_at: string | null; last_renewed: number | null }
      | undefined;
    if (r === undefined) return null;
    if (r.revoked_at !== null) return "revoked";
    const last = r.last_renewed ?? Date.parse(r.created);
    if (options.offline && this.now() - last > OFFLINE_LIMIT_MS) return "reregister_required";
    const admits = options.admits ?? ((u: string) => this.o.admission.admits(u));
    if (!admits(r.user)) return "not_admitted";
    return { user: r.user };
  }

  /**
   * POST /oauth/token with grant_type jwt-bearer: a renewal (5.10). The DPoP proof's key is the
   * device's (its thumbprint the device id); the assertion is signed by the same key, iss and
   * sub that id, aud this endpoint, valid at most 60 s, its jti used once. `dpop` is every DPoP
   * header the request had (more than one is refused).
   */
  async renewal(form: URLSearchParams, dpop: readonly string[] | undefined): Promise<TokenAnswer> {
    const now = this.now();
    if (dpop !== undefined && dpop.length > 1) {
      return this.oauthError(400, "invalid_dpop_proof", "more than one DPoP header");
    }
    const proof = await anyAddress(this.tokenEndpoints(), (htu) =>
      verifyProof(dpop?.[0], { htm: "POST", htu }, now),
    );
    if (!proof.ok) return this.oauthError(400, "invalid_dpop_proof", proof.reason);
    const assertion = form.get("assertion");
    if (assertion === null) return this.oauthError(400, "invalid_request", "no assertion");
    let claims: Record<string, unknown>;
    try {
      // Signed by the proof's key, which is then in no header (typ JWT, 5.10).
      const verified = verifyJws(assertion, {
        typ: "JWT",
        key: publicKey(proof.jwk).key,
        maxBytes: ASSERTION_MAX_BYTES,
      });
      claims = verified.payload;
      checkTimes(claims, now);
      for (const name of ["iss", "sub", "aud", "exp", "iat", "jti"]) {
        if (!(name in claims)) throw new JwsError(`the assertion has no ${name}`, "claims");
      }
    } catch (err) {
      if (!(err instanceof JwsError)) throw err;
      return this.oauthError(400, "invalid_grant", `the assertion does not verify: ${err.message}`);
    }
    // The audience is the token endpoint, alone (a string, not a list naming it among others).
    if (typeof claims["aud"] !== "string") {
      return this.oauthError(400, "invalid_grant", "the assertion's aud is not the endpoint alone");
    }
    if (claims["aud"] !== (this.o.audience ?? this.tokenEndpoint)) {
      return this.oauthError(
        400,
        "invalid_grant",
        "the assertion's aud is not this endpoint's (or this network's)",
      );
    }
    if (claims["iss"] !== proof.jkt || claims["sub"] !== proof.jkt) {
      return this.oauthError(
        400,
        "invalid_grant",
        "the assertion is not the proof key's device's",
        "bad_credential",
      );
    }
    const iat = claims["iat"] as number;
    const exp = claims["exp"] as number;
    if (exp - iat > ASSERTION_MAX_S || iat > Math.floor(now / 1000) + ASSERTION_MAX_S) {
      return this.oauthError(400, "invalid_grant", "the assertion is valid for too long");
    }
    const jti = claims["jti"];
    if (typeof jti !== "string" || jti.length < 16 || jti.length > 256) {
      return this.oauthError(400, "invalid_grant", "the assertion's jti is missing or malformed");
    }
    const standing = this.standing(proof.jkt, { offline: true });
    if (standing === null)
      return this.oauthError(400, "invalid_grant", "no such device", "bad_credential");
    // A known device's key: only now are the proof's and the assertion's jtis remembered.
    if (!rememberProof(this.o.db, proof, now)) {
      return this.oauthError(400, "invalid_dpop_proof", "the proof was used already");
    }
    const keepUntil = Math.max(now + REPLAY_KEEP_MS, exp * 1000);
    if (!rememberJti(this.o.db, proof.jkt, `assertion:${jti}`, keepUntil)) {
      return this.oauthError(400, "invalid_grant", "the assertion was used already");
    }
    // Flow control per device, counted only for a known device's key.
    if (countRate(this.o.db, "renewal", proof.jkt, 60_000, now) > RENEWALS_PER_MINUTE) {
      return this.oauthError(400, "slow_down", `at most ${RENEWALS_PER_MINUTE} renewals a minute`);
    }
    if (typeof standing === "string")
      return this.oauthError(400, "invalid_grant", standing, standing);
    const issued = this.issue(proof.jkt);
    return {
      status: 200,
      body: {
        access_token: issued.token,
        token_type: "DPoP",
        expires_in: ACCESS_TOKEN_MS / 1000,
        device_id: proof.jkt,
        server_time: now,
      },
    };
  }

  /**
   * The handshake of the device connection (5.10): a GET, with its token and its proof for
   * GET wss://<cloud>/v1/device. `headersDistinct` as Node gives it: an Authorization or DPoP
   * header that appears more than once is refused (Node's headers keeps only the first
   * Authorization and joins DPoP headers).
   */
  async authenticate(req: {
    method?: string | undefined;
    headersDistinct: DistinctHeaders;
  }): Promise<Authenticated | HandshakeRefused> {
    const authorization = single(req.headersDistinct, "authorization");
    const dpop = single(req.headersDistinct, "dpop");
    if (authorization === null || dpop === null || req.method !== "GET") {
      return this.refused("bad_credential", "invalid_request");
    }
    // No credentials at all: no error code (RFC 6750 3.1).
    if (authorization === undefined) return this.refused("bad_credential", null);
    const token = /^DPoP ([A-Za-z0-9_-]{20,128})$/i.exec(authorization)?.[1];
    if (token === undefined) return this.refused("bad_credential", "invalid_token");
    const checked = await this.check(token, dpop, null);
    return checked.ok
      ? checked
      : this.refused(
          checked.code,
          checked.code === "bad_credential" && checked.proof
            ? "invalid_dpop_proof"
            : "invalid_token",
        );
  }

  /**
   * auth.renew on an open connection (5.10): a new token and a new proof (GET, the connection's
   * address, the new token's ath), both the connection's device's.
   */
  async renew(
    conn: { device: string },
    params: { access_token: unknown; dpop: unknown },
  ): Promise<{ ok: true; expiresAt: number } | { ok: false; code: DeviceRefusal }> {
    if (typeof params.access_token !== "string") return { ok: false, code: "bad_credential" };
    const checked = await this.check(params.access_token, params.dpop, conn.device);
    return checked.ok
      ? { ok: true, expiresAt: checked.expiresAt }
      : { ok: false, code: checked.code };
  }

  /**
   * Called when a device's connection must end because its user is no longer admitted (only
   * then: a revocation ends connections on its own path).
   */
  onEnded(listener: (device: string, code: "not_admitted") => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notAdmitted(device: string): void {
    for (const l of [...this.listeners]) {
      try {
        l(device, "not_admitted");
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /**
   * Looks at every device not revoked: those whose user the admission list no longer admits end
   * their connections (not_admitted), once until admitted again. The list is read once a round,
   * as it is now (an edit takes effect here too). Expired tokens and replay entries go.
   */
  sweep(): void {
    const now = this.now();
    purgeExpired(this.o.db, now);
    this.o.db.prepare("DELETE FROM access_tokens WHERE expires <= ?").run(now);
    const admits = this.o.admission.snapshot();
    const rows = this.o.db.prepare("SELECT id FROM devices WHERE revoked_at IS NULL").all() as {
      id: string;
    }[];
    for (const { id } of rows) {
      const standing = this.standing(id, { offline: false, admits });
      if (standing === "not_admitted") {
        if (!this.suspended.has(id)) {
          this.suspended.add(id);
          this.notAdmitted(id);
        }
      } else {
        this.suspended.delete(id);
      }
    }
  }

  private async check(
    token: string,
    dpop: unknown,
    device: string | null,
  ): Promise<
    | { ok: true; device: string; user: string; expiresAt: number }
    | { ok: false; code: DeviceRefusal; proof?: true }
  > {
    const now = this.now();
    const proof = await anyAddress(this.connectionUrls(), (htu) =>
      verifyProof(dpop, { htm: "GET", htu, accessToken: token }, now),
    );
    if (!proof.ok) return { ok: false, code: "bad_credential", proof: true };
    const r = this.o.db
      .prepare("SELECT device, jkt, expires FROM access_tokens WHERE token_hash = ?")
      .get(hash(token)) as { device: string; jkt: string; expires: number } | undefined;
    if (r === undefined) return { ok: false, code: "bad_credential" };
    // The token's cnf.jkt is its device (5.10), and the proof is by that key.
    if (r.jkt !== r.device || r.jkt !== proof.jkt) return { ok: false, code: "bad_credential" };
    if (device !== null && r.device !== device) return { ok: false, code: "bad_credential" };
    // The token's own key: only now is the proof's jti remembered.
    if (!rememberProof(this.o.db, proof, now)) {
      return { ok: false, code: "bad_credential", proof: true };
    }
    if (r.expires <= now) return { ok: false, code: "token_expired" };
    const standing = this.standing(r.device, { offline: false });
    if (standing === null) return { ok: false, code: "bad_credential" };
    if (typeof standing === "string") return { ok: false, code: standing };
    return { ok: true, device: r.device, user: standing.user, expiresAt: r.expires };
  }

  /** A refusal; `error` null when the request had no credentials (RFC 6750 3.1). */
  private refused(code: DeviceRefusal, error: string | null): HandshakeRefused {
    return {
      ok: false,
      status: 401,
      wwwAuthenticate: `DPoP ${error === null ? "" : `error="${error}", `}algs="ES256"`,
      body: { batolin_error: code, server_time: this.now() },
    };
  }

  private oauthError(
    status: number,
    error: string,
    description: string,
    batolin?: DeviceRefusal,
  ): TokenAnswer {
    return {
      status,
      body: {
        error,
        error_description: description,
        ...(batolin === undefined ? {} : { batolin_error: batolin }),
        server_time: this.now(),
      },
    };
  }
}

/**
 * The first proof that verifies for one of `addresses`, else the first's refusal. verifyProof
 * only reads: its jti is remembered by the caller, once, after this.
 */
async function anyAddress<T extends { ok: boolean }>(
  addresses: readonly string[],
  verify: (htu: string) => Promise<T>,
): Promise<T> {
  let first: T | null = null;
  for (const htu of addresses) {
    const r = await verify(htu);
    if (r.ok) return r;
    first ??= r;
  }
  return first as T;
}
