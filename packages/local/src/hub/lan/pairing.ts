// A person's account on a LAN hub and their first device (5.11 "人", "配对码", decision 0053):
// user.add, confirmed by the administrator, makes the account and a pairing code, given only in
// that confirmation's reply; the device that hands the code over (the token endpoint's pair_code
// grant) becomes the account's first, its confirm key with it. Whoever has the code first is the
// account: so the administrator's devices are told at once, with the device's check code.

import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";
import type { TokenAnswer } from "../device/auth.ts";
import { rememberProof } from "../device/dpop.ts";
import { addNotice } from "../device/notices.ts";
import {
  countRate,
  keyRefusal,
  registerDeviceIn,
  sourceAddress,
  sourceKey,
} from "../device/register.ts";
import { deviceJwk, deviceName, GrantError, type Registration } from "../device/registration.ts";
import { JwsError, type PublicJwk, publicKey, thumbprint } from "../jws.ts";
import { LAN_NAME } from "./account-name.ts";
import { addLanUser, lanAdmin, lanUser } from "./account-rows.ts";
import { addConfirmKey, ConfirmKeyRefused, currentConfirmKey } from "./confirm-keys.ts";
import { deviceCheckCode } from "./join-check-code.ts";
import { newSecretCode, secretHash } from "./secret-code.ts";

/**
 * The LAN chain's step for pairing codes: kept by their hash, a used or replaced one too, so that
 * who comes with it later is told which it is.
 */
export const LAN_PAIR_CODES = `
  CREATE TABLE lan_pair_codes (
    key_hash TEXT PRIMARY KEY,
    user_id  TEXT NOT NULL REFERENCES users (id),
    created  INTEGER NOT NULL,
    expires  INTEGER NOT NULL,
    used     INTEGER,
    replaced INTEGER
  ) STRICT;
  CREATE INDEX lan_pair_codes_by_user ON lan_pair_codes (user_id);
`;

export const PAIR_CODE_GRANT = "urn:batolin:params:oauth:grant-type:pair_code";
/** How long a pairing code lasts (5.11: initial value 24 hours). */
export const PAIR_CODE_MS = 24 * 3600_000;
/** Codes handed over a minute per source address (as joins; a guardrail). */
export const PAIRS_PER_MINUTE = 10;

/** user.add's parameters, as submitted and as the content holds them. */
export interface UserAddParams {
  name: string;
}

/** Whether account `user` ever had a device: one that did is not paired again by a code. */
function hadDevice(db: DatabaseSync, user: string): boolean {
  return db.prepare("SELECT 1 FROM devices WHERE user = ? LIMIT 1").get(user) !== undefined;
}

/** The account as it may be given a code now: none yet, or one no device ever came into. */
function mayPair(db: DatabaseSync, name: string): string | null {
  const user = lanUser(db, name);
  if (user !== null && hadDevice(db, user)) {
    throw new ControlError(
      "not_allowed",
      `lan:${name} has had a device: another one joins by the check code, approved on one of theirs. A new pairing code, when none of theirs is left, is not possible yet`,
    );
  }
  return user;
}

/** user.add submitted by `by`, checked: the administrator's only. Throws ControlError. */
export function checkUserAdd(
  db: DatabaseSync,
  by: { user: string },
  params: Record<string, unknown>,
): UserAddParams {
  if (lanAdmin(db) !== by.user) {
    throw new ControlError("not_allowed", "only the administrator adds accounts");
  }
  const { name, ...rest } = params;
  const extra = Object.keys(rest);
  if (extra.length > 0) throw new ControlError("bad_request", `unknown params: ${extra}`);
  if (typeof name !== "string" || !LAN_NAME.test(name)) {
    throw new ControlError(
      "bad_request",
      'params.name is 1 to 32 of a-z, 0-9, ".", "_", "-", a letter or digit first',
    );
  }
  mayPair(db, name);
  return { name };
}

/**
 * A confirmed user.add, in the confirmation's transaction: the account, unless it is there without
 * a device; its codes before replaced; and a new one, returned here and kept as a hash only.
 */
export function addUser(
  db: DatabaseSync,
  params: UserAddParams,
  fingerprint: string,
  now: number,
): { pair_code: string } {
  const user = mayPair(db, params.name) ?? addLanUser(db, params.name, new Date(now));
  db.prepare(
    "UPDATE lan_pair_codes SET replaced = ? WHERE user_id = ? AND used IS NULL AND replaced IS NULL",
  ).run(now, user);
  const { secret, code } = newSecretCode(fingerprint);
  db.prepare(
    "INSERT INTO lan_pair_codes (key_hash, user_id, created, expires) VALUES (?, ?, ?, ?)",
  ).run(secretHash(secret), user, now, now + PAIR_CODE_MS);
  return { pair_code: code };
}

/** An account as the administrator is shown it (user.list). */
export interface ListedUser {
  name: string;
  admin: boolean;
  created: string;
  devices: number;
  /** When its unused pairing code expires (Unix ms), or null: none waiting. */
  pairing_until: number | null;
}

export function listUsers(db: DatabaseSync, now: number): ListedUser[] {
  const admin = lanAdmin(db);
  const rows = db
    .prepare(
      `SELECT a.user_id, a.name, a.created,
         (SELECT count(*) FROM devices d WHERE d.user = a.user_id AND d.revoked_at IS NULL) AS devices,
         (SELECT max(expires) FROM lan_pair_codes p
           WHERE p.user_id = a.user_id AND p.used IS NULL AND p.replaced IS NULL AND p.expires > ?) AS until
       FROM lan_accounts a ORDER BY a.name`,
    )
    .all(now) as {
    user_id: string;
    name: string;
    created: string;
    devices: number;
    until: number | null;
  }[];
  return rows.map((r) => ({
    name: r.name,
    admin: r.user_id === admin,
    created: r.created,
    devices: Number(r.devices),
    pairing_until: r.until === null ? null : Number(r.until),
  }));
}

/**
 * The token endpoint's pair_code grant (5.11 "加入的端点"): the device proves its key, hands over
 * the code's secret and its confirm key, and is the account's from then on, all in one
 * transaction; any refusal leaves the code as it was.
 */
export async function pairCodeGrant(
  o: {
    db: DatabaseSync;
    registration: Registration;
    fingerprint: string;
    extras: (device: string) => Record<string, unknown>;
    /** Handing over (5.11): nothing is recorded that would not go along. */
    frozen: () => boolean;
    now: () => number;
  },
  req: IncomingMessage,
  form: URLSearchParams,
): Promise<TokenAnswer> {
  const { db, registration } = o;
  const now = o.now();
  try {
    if (o.frozen()) {
      throw new GrantError(
        503,
        "temporarily_unavailable",
        "this hub is being handed over: try again in a moment",
        "hub_moving",
        30,
      );
    }
    const source = sourceKey(sourceAddress(req, null));
    if (countRate(db, "lan_pair", source, 60_000, now) > PAIRS_PER_MINUTE) {
      throw new GrantError(
        429,
        "temporarily_unavailable",
        "too many pairing codes from this address",
        "limit_reached",
        60,
      );
    }
    const jwk = deviceJwk(form.get("device_jwk"));
    const name = deviceName(form.get("device_name"));
    let confirm: PublicJwk;
    try {
      confirm = publicKey(JSON.parse(form.get("confirm_jwk") ?? "")).jwk;
    } catch (err) {
      if (!(err instanceof JwsError) && !(err instanceof SyntaxError)) throw err;
      throw new GrantError(400, "invalid_request", "confirm_jwk is not a P-256 public JWK");
    }
    const device = await registration.provenKey(req, "/oauth/token", jwk, now);
    if (!rememberProof(db, device.proof, now)) {
      throw new GrantError(400, "invalid_dpop_proof", "the proof was used already");
    }
    const refusal = keyRefusal(db, device.jkt, now);
    if (refusal !== null) {
      throw new GrantError(400, "access_denied", "this device's key cannot be registered", refusal);
    }
    const confirmKey = thumbprint(confirm);
    // Two keys: the device key signing a confirmation would leave the passphrase guarding nothing.
    if (confirmKey === device.jkt) {
      throw new GrantError(400, "invalid_request", "the confirm key is the device key: two keys");
    }
    const given = registration.give(device.jkt, (tx, ops) => {
      const user = takeCode(tx, form.get("pair_key") ?? "", device.jkt, now);
      registerDeviceIn(tx, ops, { device: device.jkt, user, name, by: "pair_code", now });
      if (currentConfirmKey(tx, device.jkt)?.thumbprint !== confirmKey) {
        try {
          addConfirmKey(tx, { device: device.jkt, jwk: confirm, now: new Date(now) });
        } catch (err) {
          if (err instanceof ConfirmKeyRefused) {
            throw new GrantError(400, "invalid_request", err.message);
          }
          throw err;
        }
      }
      const admin = lanAdmin(tx);
      const account = tx.prepare("SELECT name FROM lan_accounts WHERE user_id = ?").get(user) as {
        name: string;
      };
      if (admin !== null) {
        const check_code = deviceCheckCode({
          device: device.jkt,
          confirmKey,
          certificate: o.fingerprint,
        });
        const told = { account: `lan:${account.name}`, device_name: name, check_code };
        addNotice(tx, admin, { event: "pair_code.used", ...told }, now);
      }
    });
    return { ...given, body: { ...given.body, ...o.extras(device.jkt) } };
  } catch (err) {
    return registration.refusal(err);
  }
}

/**
 * The code taken once, in the transaction: its account. The device that took it and never got its
 * token (the answer lost) may take it again. Looked up by the hash of a 128-bit secret: a timing
 * tells nothing of it.
 */
function takeCode(db: DatabaseSync, secret: string, device: string, now: number): string {
  const hash = secretHash(secret);
  const row = db
    .prepare("SELECT user_id, expires, used, replaced FROM lan_pair_codes WHERE key_hash = ?")
    .get(hash) as
    | { user_id: string; expires: number; used: number | null; replaced: number | null }
    | undefined;
  if (row === undefined)
    throw new GrantError(400, "invalid_grant", "not a pairing code of this hub");
  if (row.used !== null) {
    const mine = db
      .prepare("SELECT 1 FROM devices WHERE id = ? AND user = ? AND last_renewed IS NULL")
      .get(device, row.user_id);
    if (mine !== undefined) return row.user_id;
    throw new GrantError(
      400,
      "invalid_grant",
      "this pairing code was used already",
      "pair_code_used",
    );
  }
  if (row.replaced !== null || now >= row.expires) {
    throw new GrantError(
      400,
      "invalid_grant",
      row.replaced !== null
        ? "a newer pairing code replaced this one"
        : "this pairing code expired",
      "pair_code_expired",
    );
  }
  db.prepare("UPDATE lan_pair_codes SET used = ? WHERE key_hash = ?").run(now, hash);
  return row.user_id;
}
