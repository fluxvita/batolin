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
  checkCode,
  countRate,
  keyRefusal,
  registerDeviceIn,
  sourceAddress,
  sourceKey,
} from "../device/register.ts";
import { deviceJwk, deviceName, GrantError, type Registration } from "../device/registration.ts";
import { JwsError, type PublicJwk, publicKey, thumbprint } from "../jws.ts";
import type { InviteCreateParams } from "../proposals/proposals.ts";
import { LAN_NAME } from "./account-name.ts";
import { addLanUser, LAN, lanAdmin, lanUser } from "./account-rows.ts";
import {
  addConfirmKey,
  ConfirmKeyRefused,
  currentConfirmKey,
  replaceConfirmKey,
} from "./confirm-keys.ts";
import { tellWaiting } from "./invites.ts";
import { forgetKnown, linesOpenTo, waitAgain } from "./openings.ts";
import { linesOwned, refuseKept, removeFirst } from "./removal.ts";
import { newSecretCode, secretHash } from "./secret-code.ts";

/**
 * The LAN chain's step for pairing codes: kept by their hash, a used or replaced one too, so that
 * who comes with it later is told which it is. `fingerprint`: of the certificate the code carries;
 * of another one, the hub's having been changed since, it is good for nothing. `used_by`: the
 * device that took it.
 */
export const LAN_PAIR_CODES = `
  CREATE TABLE lan_pair_codes (
    key_hash TEXT PRIMARY KEY,
    user_id  TEXT NOT NULL REFERENCES users (id),
    created  INTEGER NOT NULL,
    expires  INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    used     INTEGER,
    used_by  TEXT,
    replaced INTEGER
  ) STRICT;
  CREATE INDEX lan_pair_codes_by_user ON lan_pair_codes (user_id);
`;

/** How long a pairing code lasts (5.11: initial value 24 hours). */
export const PAIR_CODE_MS = 24 * 3600_000;
/** Codes handed over a minute per source address (as joins; a guardrail). */
export const PAIRS_PER_MINUTE = 10;

/** Where a device that never connected has rows besides its own: nothing else is made for it. */
const DEVICE_ROWS = [
  "access_tokens",
  "confirm_keys",
  "device_notice_cursors",
  "lan_known_devices",
] as const;

/** user.add's parameters as the content holds them. */
export interface UserAddParams {
  name: string;
  /**
   * The hub's to add: devices that came in by a code given before and never connected, whose
   * records go. Absent when there are none.
   */
  never_connected?: { device: string; device_name: string }[];
  /**
   * The administrator's own line they are invited to in the same confirmation (5.11 "一次做完"). With
   * no device of theirs to list: those that never connected go before it is made.
   */
  invite?: AlongInvite;
}

/** An invitation made along with an account: invite.create's params, but whom it is to. */
export type AlongInvite = Pick<
  InviteCreateParams,
  "line" | "prefix" | "expires_in" | "replaces" | "open"
>;

/** Whether a device of account `user` ever connected: then it is not paired again by a code. */
function hadDevice(db: DatabaseSync, user: string): boolean {
  return (
    db
      .prepare("SELECT 1 FROM devices WHERE user = ? AND last_seen IS NOT NULL LIMIT 1")
      .get(user) !== undefined
  );
}

/** The devices of account `user` that never connected, by their ids; a revoked one stays revoked. */
function neverConnected(db: DatabaseSync, user: string | null) {
  return user === null
    ? []
    : (db
        .prepare(
          "SELECT id AS device, name AS device_name FROM devices WHERE user = ? AND last_seen IS NULL AND revoked_at IS NULL ORDER BY id",
        )
        .all(user)
        .map((r) => ({ ...r })) as { device: string; device_name: string }[]);
}

/** The account as it may be given a code now: none yet, or one no device ever came into. */
function mayPair(db: DatabaseSync, name: string): string | null {
  const user = lanUser(db, name);
  refuseKept(db, name);
  if (user !== null && user === lanAdmin(db)) {
    throw new ControlError("not_allowed", `lan:${name} is this hub's administrator`, {
      why: "add_admin",
    });
  }
  if (user !== null && hadDevice(db, user)) {
    const { n } = db
      .prepare("SELECT count(*) AS n FROM devices WHERE user = ? AND revoked_at IS NULL")
      .get(user) as { n: number };
    const lines = linesOwned(db, user);
    // The command line says it in the person's language, by in_use and lines.
    throw new ControlError(
      "not_allowed",
      `lan:${name} is in use already: another computer of theirs joins with the check code, approved on one of theirs. If none is left to them, or somebody else used the pairing code, the account can be removed. ${removeFirst(name, lines)}`,
      { in_use: n, lines },
    );
  }
  // Let in by a line's rules already: whoever used the code would reach its owner's seats at once,
  // with nobody having looked whose computer it is (5.11 "放开").
  const lines = linesOpenTo(db, `${LAN}:${name}`);
  if (lines.length > 0) {
    throw new ControlError(
      "not_allowed",
      `lan:${name} is let through in the rules of: ${lines.join(", ")}. A new code would let whoever uses it reach seats there. The owner of each line takes lan:${name} out of its rules first, and lets them in again once they are back`,
      { why: "add_let_through", lines },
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
    throw new ControlError("not_allowed", "only the administrator adds accounts", {
      why: "admin_adds",
    });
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
  const never = neverConnected(db, mayPair(db, name));
  return never.length === 0 ? { name } : { name, never_connected: never };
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
  const never = neverConnected(db, user);
  // Those the administrator was shown, and no others: one that came in since is looked at first.
  const ids = (list: { device: string }[]) => list.map((d) => d.device).join();
  if (ids(never) !== ids(params.never_connected ?? [])) {
    throw new ControlError(
      "not_allowed",
      `another device came into lan:${params.name} since this was asked for: ask again`,
    );
  }
  // Their records go, their tokens with them; not revoked, for a revoked key never comes in again
  // and it may be the person's own computer, whose answer was lost.
  for (const { device } of never) {
    for (const table of DEVICE_ROWS) {
      db.prepare(`DELETE FROM ${table} WHERE device = ?`).run(device);
    }
    db.prepare("DELETE FROM devices WHERE id = ?").run(device);
  }
  db.prepare(
    "UPDATE lan_pair_codes SET replaced = ? WHERE user_id = ? AND used IS NULL AND replaced IS NULL",
  ).run(now, user);
  waitAgain(db, `${LAN}:${params.name}`);
  const { secret, code } = newSecretCode(fingerprint);
  db.prepare(
    "INSERT INTO lan_pair_codes (key_hash, user_id, created, expires, fingerprint) VALUES (?, ?, ?, ?, ?)",
  ).run(secretHash(secret), user, now, now + PAIR_CODE_MS, fingerprint);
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

export function listUsers(db: DatabaseSync, fingerprint: string, now: number): ListedUser[] {
  const admin = lanAdmin(db);
  const rows = db
    .prepare(
      `SELECT a.user_id, a.name, a.created,
         (SELECT count(*) FROM devices d WHERE d.user = a.user_id AND d.revoked_at IS NULL) AS devices,
         (SELECT max(expires) FROM lan_pair_codes p
           WHERE p.user_id = a.user_id AND p.used IS NULL AND p.replaced IS NULL
             AND p.expires > ? AND p.fingerprint = ?) AS until
       FROM lan_accounts a ORDER BY a.name`,
    )
    .all(now, fingerprint) as {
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
    const secret = form.get("pair_key") ?? "";
    // The answer to it lost on the way, the same device comes again with the same code.
    const again = takenBefore(db, { secret, fingerprint: o.fingerprint }, device.jkt, now);
    if (again === null) {
      const refusal = keyRefusal(db, device.jkt, now);
      // What is the matter with the code first, so that its person knows whether to ask for another;
      // but a revoked key is that, whatever it comes with.
      if (refusal !== "revoked") {
        goodCode(db, { secret, fingerprint: o.fingerprint }, device.jkt, now);
      }
      if (refusal !== null) {
        const why = "this device's key cannot be registered";
        throw new GrantError(400, "access_denied", why, refusal);
      }
    }
    const confirmKey = thumbprint(confirm);
    // Two keys: the device key signing a confirmation would leave the passphrase guarding nothing.
    if (confirmKey === device.jkt) {
      throw new GrantError(400, "invalid_request", "the confirm key is the device key: two keys");
    }
    const given = registration.give(device.jkt, (tx, ops) => {
      const change = { device: device.jkt, jwk: confirm, now: new Date(now) };
      try {
        if (again !== null) {
          // As it was recorded, but for what its person may have made anew: nobody is told twice.
          tx.prepare("UPDATE devices SET name = ? WHERE id = ?").run(name, device.jkt);
          if (currentConfirmKey(tx, device.jkt)?.thumbprint !== confirmKey) {
            replaceConfirmKey(tx, change);
          }
          return;
        }
      } catch (err) {
        throw refusedKey(err);
      }
      const user = takeCode(tx, { secret, fingerprint: o.fingerprint }, device.jkt, now);
      registerDeviceIn(tx, ops, { device: device.jkt, user, name, by: "pair_code", now });
      forgetKnown(tx, device.jkt);
      try {
        if (currentConfirmKey(tx, device.jkt)?.thumbprint !== confirmKey) addConfirmKey(tx, change);
      } catch (err) {
        throw refusedKey(err);
      }
      const admin = lanAdmin(tx);
      const account = tx.prepare("SELECT name FROM lan_accounts WHERE user_id = ?").get(user) as {
        name: string;
      };
      if (admin !== null) {
        // The one device list shows for it, on any device at any time (5.10).
        const check_code = checkCode(device.jkt);
        const told = { account: `lan:${account.name}`, device_name: name, check_code };
        addNotice(tx, admin, { event: "pair_code.used", ...told }, now);
      }
      tellWaiting(tx, user, now);
    });
    return { ...given, body: { ...given.body, ...o.extras(device.jkt) } };
  } catch (err) {
    return registration.refusal(err);
  }
}

/** A confirm key the hub does not take, as the grant's refusal. */
const refusedKey = (err: unknown) =>
  err instanceof ConfirmKeyRefused ? new GrantError(400, "invalid_request", err.message) : err;

interface CodeRow {
  user_id: string;
  expires: number;
  used: number | null;
  used_by: string | null;
  replaced: number | null;
  fingerprint: string;
}

/** A code as it is taken: its secret, and the fingerprint of the certificate the hub has now. */
interface TakenCode {
  secret: string;
  fingerprint: string;
}

/** By the hash of a 128-bit secret: how long the lookup takes tells nothing of it. */
function codeRow(db: DatabaseSync, secret: string): CodeRow | undefined {
  return db
    .prepare(
      "SELECT user_id, expires, used, used_by, replaced, fingerprint FROM lan_pair_codes WHERE key_hash = ?",
    )
    .get(secretHash(secret)) as CodeRow | undefined;
}

/**
 * The account of `device`, when it took this very code, still in its time, and has never connected
 * since: the answer with its token was lost. Else null.
 */
function takenBefore(
  db: DatabaseSync,
  code: TakenCode,
  device: string,
  now: number,
): string | null {
  const row = codeRow(db, code.secret);
  if (row === undefined || row.used_by !== device || now >= row.expires) return null;
  const waiting = db
    .prepare(
      "SELECT 1 FROM devices WHERE id = ? AND user = ? AND last_seen IS NULL AND revoked_at IS NULL",
    )
    .get(device, row.user_id);
  return waiting === undefined ? null : row.user_id;
}

/** The code when it can be taken now; else what is the matter with it, as the grant's refusal. */
function goodCode(db: DatabaseSync, code: TakenCode, device: string, now: number): CodeRow {
  const row = codeRow(db, code.secret);
  if (row === undefined) {
    throw new GrantError(400, "invalid_grant", "not a pairing code of this hub");
  }
  // Taken by this very device, which never got in with it and is late, or was let go since: not
  // somebody else's doing.
  const late =
    row.used_by === device &&
    db.prepare("SELECT 1 FROM devices WHERE id = ? AND last_seen IS NOT NULL").get(device) ===
      undefined;
  if (row.used !== null && !late) {
    throw new GrantError(
      400,
      "invalid_grant",
      "this pairing code was used already",
      "pair_code_used",
    );
  }
  // One of an earlier certificate (the hub's changed since) is as one replaced.
  const replaced = row.replaced !== null || row.fingerprint !== code.fingerprint;
  if (late || replaced || now >= row.expires) {
    throw new GrantError(
      400,
      "invalid_grant",
      replaced ? "a newer pairing code replaced this one" : "this pairing code expired",
      "pair_code_expired",
    );
  }
  return row;
}

/** The code taken, once, in the transaction: its account. */
function takeCode(db: DatabaseSync, code: TakenCode, device: string, now: number): string {
  const { user_id } = goodCode(db, code, device, now);
  db.prepare("UPDATE lan_pair_codes SET used = ?, used_by = ? WHERE key_hash = ?").run(
    now,
    device,
    secretHash(code.secret),
  );
  return user_id;
}
