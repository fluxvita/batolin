// A person who forgot the passphrase on every device of theirs (5.11 "忘了口令", decision 0053):
// user.reset, confirmed by the administrator, voids every confirm key of the account and makes a
// reset code, given only in that confirmation's reply; the person hands it over on one device of
// theirs (`confirm_key.reset`, on the device's own connection), whose new confirm key is registered
// with it. Whoever has the code and a device of the account's could be first: so the account's
// devices are told at once that it was made (user.reset) and used (confirm_key.added), and the
// administrator that it was used, or spoilt by wrong ones, with that device's check code.

import type { DatabaseSync } from "node:sqlite";
import { ProtocolError } from "@fluxvita/batolin-protocol/errors.ts";
import { quoted } from "../../names.ts";
import { ControlError } from "../control/errors.ts";
import { addNotice } from "../device/notices.ts";
import { checkCode } from "../device/register.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";
import { JwsError, publicKey, thumbprint } from "../jws.ts";
import { LAN_NAME } from "./account-name.ts";
import { lanAdmin, lanUser } from "./account-rows.ts";
import {
  ConfirmKeyRefused,
  currentConfirmKey,
  replaceConfirmKey,
  revokeConfirmKeysOfUser,
} from "./confirm-keys.ts";
import { linesOwned, removeFirst } from "./removal.ts";
import { newSecretCode, secretHash } from "./secret-code.ts";

/**
 * The LAN chain's step for reset codes: kept by their hash, as pairing codes. `wrong`: how many
 * wrong ones the account handed over while this one waited.
 */
export const LAN_RESET_CODES = `
  CREATE TABLE lan_reset_codes (
    key_hash TEXT PRIMARY KEY,
    user_id  TEXT NOT NULL REFERENCES users (id),
    created  INTEGER NOT NULL,
    expires  INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    wrong    INTEGER NOT NULL DEFAULT 0,
    used     INTEGER,
    used_by  TEXT,
    replaced INTEGER
  ) STRICT;
  CREATE INDEX lan_reset_codes_by_user ON lan_reset_codes (user_id);
`;

/** How long a reset code lasts (5.11: initial value 1 hour). */
export const RESET_CODE_MS = 3600_000;
/** Wrong codes an account may hand over before the one that waits is void (5.11; a guardrail). */
export const RESET_WRONG_MAX = 5;

/** user.reset's parameters as the content holds them. */
export interface UserResetParams {
  name: string;
  /** The hub's to add: the account's devices in force, any one of which the code can be used on. */
  devices: { device: string; device_name: string }[];
}

const devicesOf = (db: DatabaseSync, user: string) =>
  db
    .prepare(
      "SELECT id AS device, name AS device_name FROM devices WHERE user = ? AND revoked_at IS NULL ORDER BY id",
    )
    .all(user)
    .map((r) => ({ ...r })) as { device: string; device_name: string }[];

/** The account as it may be given a code now, and its devices. Throws ControlError. */
function mayReset(db: DatabaseSync, name: string) {
  const user = lanUser(db, name);
  if (user === null)
    throw new ControlError("not_found", `there is no account lan:${name}`, { why: "reset_none" });
  if (user === lanAdmin(db)) {
    throw new ControlError(
      "not_allowed",
      "you are the administrator: with a passphrase you know on one device, revoke the other device and have it join again; with none, reset on the hub's machine (batolin hub user reset <name> --local)",
      { why: "reset_admin" },
    );
  }
  const devices = devicesOf(db, user);
  if (devices.length === 0) {
    const lines = linesOwned(db, user);
    throw new ControlError(
      "not_allowed",
      `lan:${name} has no computer left to use a code on. ${removeFirst(name, lines)}`,
      { why: "reset_no_device", lines },
    );
  }
  return { user, devices };
}

/** user.reset submitted by `by`, checked: the administrator's only. Throws ControlError. */
export function checkUserReset(
  db: DatabaseSync,
  by: { user: string },
  params: Record<string, unknown>,
): UserResetParams {
  if (lanAdmin(db) !== by.user) {
    throw new ControlError("not_allowed", "only the administrator resets an account", {
      why: "admin_resets",
    });
  }
  const { name, ...rest } = params;
  const extra = Object.keys(rest);
  if (extra.length > 0) throw new ControlError("bad_request", `unknown params: ${extra}`);
  if (typeof name !== "string" || !LAN_NAME.test(name)) {
    throw new ControlError("bad_request", "params.name is not an account's name");
  }
  return { name, devices: mayReset(db, name).devices };
}

/**
 * A confirmed user.reset, in the confirmation's transaction: the account's confirm keys void, its
 * code before replaced, its devices told; and a new code, returned here and kept as a hash only.
 * `by`: the name of the administrator's device it was confirmed on.
 */
export function resetUser(
  db: DatabaseSync,
  params: UserResetParams,
  fingerprint: string,
  now: number,
  by: string | null,
): { reset_code: string } {
  const { user, devices } = mayReset(db, params.name);
  // Those the administrator was shown, and no others.
  const ids = (list: { device: string }[]) => list.map((d) => d.device).join();
  if (ids(devices) !== ids(params.devices)) {
    throw new ControlError(
      "not_allowed",
      `the devices of lan:${params.name} changed since this was asked for: ask again`,
    );
  }
  // By no device of the account's: who did it is said once, by user.reset.
  revokeConfirmKeysOfUser(db, user, new Date(now));
  addNotice(db, user, { event: "user.reset", by }, now);
  db.prepare(
    "UPDATE lan_reset_codes SET replaced = ? WHERE user_id = ? AND used IS NULL AND replaced IS NULL",
  ).run(now, user);
  const { secret, code } = newSecretCode(fingerprint);
  db.prepare(
    "INSERT INTO lan_reset_codes (key_hash, user_id, created, expires, fingerprint) VALUES (?, ?, ?, ?, ?)",
  ).run(secretHash(secret), user, now, now + RESET_CODE_MS, fingerprint);
  return { reset_code: code };
}

interface CodeRow {
  user_id: string;
  expires: number;
  fingerprint: string;
  wrong: number;
  used: number | null;
  used_by: string | null;
  replaced: number | null;
}

export const CONFIRM_KEY_RESET = "confirm_key.reset";

/** `confirm_key.reset` (5.11 "控制通道里多出来的操作"): a reset code handed over by a device. */
export class ResetCodes implements LanOps {
  readonly ops: ReadonlySet<string> = new Set([CONFIRM_KEY_RESET]);
  private readonly o: {
    db: DatabaseSync;
    /** The hub certificate's, now. */
    fingerprint: string;
    now: () => number;
  };

  constructor(o: ResetCodes["o"]) {
    this.o = o;
  }

  handle(c: DeviceConnection, op: string, p: Record<string, unknown>): Record<string, never> {
    if (op !== CONFIRM_KEY_RESET) {
      throw new ProtocolError("unknown_op", `unknown request ${JSON.stringify(op)}`);
    }
    const { reset_key: secret, confirm_jwk: jwk } = p;
    if (typeof secret !== "string" || secret === "") {
      throw new ProtocolError("bad_request", "reset_key is the code's secret");
    }
    let key: string;
    try {
      key = thumbprint(publicKey(jwk).jwk);
    } catch (err) {
      if (!(err instanceof JwsError)) throw err;
      throw new ProtocolError("bad_request", "confirm_jwk is not a P-256 public JWK");
    }
    // Two keys: the device key signing a confirmation would leave the passphrase guarding nothing.
    if (key === c.device) {
      throw new ProtocolError("bad_request", "the confirm key is the device key: two keys");
    }
    const { db } = this.o;
    const now = this.o.now();
    db.exec("BEGIN IMMEDIATE");
    try {
      const refusal = this.take(c, { secret, key, jwk }, now);
      // Committed when refused too: a wrong code is counted.
      db.exec("COMMIT");
      if (refusal !== null) throw refusal;
      return {};
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
  }

  /** The code taken and the key registered, or why not; nothing but the count changed then. */
  private take(
    c: DeviceConnection,
    o: { secret: string; key: string; jwk: unknown },
    now: number,
  ): ProtocolError | null {
    const { db } = this.o;
    // The answer to it lost on the way: this very key is registered, and nothing changes. Before
    // anything about the code, which may be out of its time by now: refused, the device would go
    // back to a key that is void.
    if (currentConfirmKey(db, c.device)?.thumbprint === o.key) return null;
    const hash = secretHash(o.secret);
    const row = db
      .prepare(
        "SELECT user_id, expires, fingerprint, wrong, used, used_by, replaced FROM lan_reset_codes WHERE key_hash = ?",
      )
      .get(hash) as CodeRow | undefined;
    // Another account's is not one, whatever else it is: nothing is said of it.
    if (row === undefined || row.user_id !== c.user) return this.wrong(c, now);
    // Taken once, for one key: another key, on the same device too, needs a new code.
    if (row.used !== null) {
      const on = db.prepare("SELECT name FROM devices WHERE id = ?").get(row.used_by) as
        | { name: string }
        | undefined;
      const where =
        row.used_by === c.device
          ? "this device"
          : on === undefined
            ? "another device of yours"
            : `your device ${quoted(on.name)}`;
      return new ProtocolError(
        "not_allowed",
        `THIS RESET CODE WAS USED ALREADY, on ${where}. If that was not you, tell the hub's administrator at once: whoever used it confirms in your name. If it was, ask for a new code`,
      );
    }
    if (row.replaced !== null || row.fingerprint !== this.o.fingerprint) {
      return new ProtocolError(
        "not_allowed",
        "a newer reset code replaced this one: use that, or ask the hub's administrator for another",
      );
    }
    if (now >= row.expires || row.wrong >= RESET_WRONG_MAX) {
      return new ProtocolError(
        "not_allowed",
        "this reset code is no longer valid (it lasts an hour, and not after five wrong ones): ask the hub's administrator for a new one",
      );
    }
    // Registered before and void since (a reset after the one whose answer was lost): the device has
    // to make another, and the code is not spent on it. A code of its own, for the command to tell.
    if (db.prepare("SELECT 1 FROM confirm_keys WHERE thumbprint = ?").get(o.key) !== undefined) {
      return new ProtocolError(
        "taken",
        "this confirm key was registered before and is void: make a new one, and give the same code again",
      );
    }
    try {
      // By no device: what allowed it is the code (5.11).
      replaceConfirmKey(db, {
        ...{ device: c.device, jwk: o.jwk, now: new Date(now) },
        how: "reset_code",
      });
    } catch (err) {
      if (!(err instanceof ConfirmKeyRefused)) throw err;
      return new ProtocolError("bad_request", err.message);
    }
    db.prepare("UPDATE lan_reset_codes SET used = ?, used_by = ? WHERE key_hash = ?").run(
      now,
      c.device,
      hash,
    );
    this.tellAdmin("reset_code.used", c, now);
    return null;
  }

  /** A code that is none of the account's: counted on the one that waits, void at the fifth. */
  private wrong(c: DeviceConnection, now: number): ProtocolError {
    const waiting = this.o.db
      .prepare(
        `UPDATE lan_reset_codes SET wrong = wrong + 1
         WHERE user_id = ? AND used IS NULL AND replaced IS NULL AND expires > ? AND wrong < ?
         RETURNING wrong`,
      )
      .get(c.user, now, RESET_WRONG_MAX) as { wrong: number } | undefined;
    const left = waiting === undefined ? null : RESET_WRONG_MAX - Number(waiting.wrong);
    // Somebody who has a device of the account is trying: the administrator can ask its person.
    if (left === 0) this.tellAdmin("reset_code.spoilt", c, now);
    const more =
      left === null
        ? ""
        : left === 0
          ? "; that was the last try: ask the hub's administrator for a new one"
          : `; ${left} more ${left === 1 ? "try" : "tries"}`;
    return new ProtocolError("bad_credential", `not a reset code of your account${more}`);
  }

  /** Told to the administrator: whose code, on which device, its check code (as pair_code.used). */
  private tellAdmin(event: string, c: DeviceConnection, now: number): void {
    const { db } = this.o;
    const admin = lanAdmin(db);
    const of = db
      .prepare(
        "SELECT a.name AS account, d.name AS device FROM devices d JOIN lan_accounts a ON a.user_id = d.user WHERE d.id = ?",
      )
      .get(c.device) as { account: string; device: string } | undefined;
    if (admin === null || of === undefined) return;
    const told = { account: `lan:${of.account}`, device_name: of.device };
    addNotice(db, admin, { event, ...told, check_code: checkCode(c.device) }, now);
  }
}
