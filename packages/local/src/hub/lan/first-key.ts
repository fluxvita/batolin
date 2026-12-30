// `confirm_key.first` (5.11 "第一把确认密钥", decision record 0063): somebody let in with an
// invitation has no confirm key, and brings their first one once they need it. The hub takes one,
// from the very device they were let in with, over its own connection, and only while no device of
// the account ever had any: whoever copied that device's key could bring one too, once, and it is
// told to all who would want to know.

import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";
import { addNotice } from "../device/notices.ts";
import { checkCode } from "../device/register.ts";
import type { DeviceConnection, LanOps } from "../device/server.ts";
import { JwsError, publicKey, thumbprint } from "../jws.ts";
import { LAN, lanAdmin } from "./account-rows.ts";
import { addConfirmKey, ConfirmKeyRefused, currentConfirmKey } from "./confirm-keys.ts";

export const CONFIRM_KEY_FIRST = "confirm_key.first";

const refused = () =>
  new ControlError(
    "not_allowed",
    "a first confirm key is taken once, from the computer somebody was let in with: a passphrase forgotten is set anew with a reset code",
  );

export class FirstKey implements LanOps {
  readonly ops: ReadonlySet<string> = new Set([CONFIRM_KEY_FIRST]);
  private readonly db: DatabaseSync;
  private readonly now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  handle(c: DeviceConnection, _op: string, params: Record<string, unknown>): Record<string, never> {
    const { db } = this;
    let key: string;
    try {
      key = thumbprint(publicKey(params["confirm_jwk"]).jwk);
    } catch (err) {
      if (!(err instanceof JwsError)) throw err;
      throw new ControlError("bad_request", "confirm_jwk is not a P-256 public JWK");
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      // Given again, the answer lost: done already.
      if (currentConfirmKey(db, c.device)?.thumbprint !== key) this.take(c, params["confirm_jwk"]);
      db.exec("COMMIT");
    } catch (err) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw err;
    }
    return {};
  }

  private take(c: DeviceConnection, jwk: unknown): void {
    const { db } = this;
    const now = this.now();
    const letIn = db.prepare("SELECT 1 FROM lan_admitted WHERE device = ?").get(c.device);
    const any = db
      .prepare(
        "SELECT 1 FROM confirm_keys k JOIN devices d ON d.id = k.device WHERE d.user = ? LIMIT 1",
      )
      .get(c.user);
    if (letIn === undefined || any !== undefined) throw refused();
    try {
      addConfirmKey(db, { device: c.device, jwk, now: new Date(now), how: "first" });
    } catch (err) {
      // Another device's, or the device revoked as it asked.
      if (err instanceof ConfirmKeyRefused) throw refused();
      throw err;
    }
    const who = db
      .prepare(
        `SELECT d.name AS device_name, a.name FROM devices d
         JOIN lan_accounts a ON a.user_id = d.user WHERE d.id = ?`,
      )
      .get(c.device) as { device_name: string; name: string };
    const owners = db
      .prepare(
        `SELECT DISTINCT l.owner FROM collaborators c JOIN lines l ON l.name = c.line
         WHERE c.user_id = ?`,
      )
      .all(c.user) as { owner: string }[];
    const others = new Set([lanAdmin(db), ...owners.map((o) => o.owner)]);
    const { device_name } = who;
    for (const user of others) {
      if (user === null || user === c.user) continue;
      // Whoever may remove the account is told how, any other owner whom to turn to.
      const about = { account: `${LAN}:${who.name}`, device_name, admin: user === lanAdmin(db) };
      const check_code = checkCode(c.device);
      addNotice(db, user, { event: CONFIRM_KEY_FIRST, ...about, check_code }, now);
    }
  }
}
