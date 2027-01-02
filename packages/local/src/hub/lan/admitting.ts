// Letting somebody in who asked with an invitation (5.11 "一段话加入", decision record 0063): what
// the administrator is shown and signs (user.admit), and carrying it out. Whatever keeps it from
// being done leaves the join waiting, its check code the same: it is claimed and confirmed anew.

import type { DatabaseSync } from "node:sqlite";
import {
  type AdmissionOpen,
  type Admitted,
  type AdmittedOwn,
  isAdmissionOpen,
} from "../../protocol/admission.ts";
import { ControlError } from "../control/errors.ts";
import { type ConfirmedOps, openingFits } from "../control/plane.ts";
import { addNotice } from "../device/notices.ts";
import { keyRefusal } from "../device/register.ts";
import { LAN_NAME } from "./account-name.ts";
import { addLanUser, LAN, lanAdmin } from "./account-rows.ts";
import { admission, endAdmission, mustBeNew } from "./admissions.ts";
import { markKnown } from "./openings.ts";
import { admittedOwn, type DeviceAdmitParams } from "./own-computers.ts";

/** user.admit's parameters as the content holds them: all the hub's, made as it is claimed. */
export interface UserAdmitParams {
  /** The join's index (join.list), and the invitation it came with. */
  join: number;
  invite: string;
  name: string;
  line: string;
  prefix: string;
  open: AdmissionOpen;
  /** The line's rules as they were: others now, and what is opened was not looked at. */
  rules_version: string;
  device_name: string;
  /** The device's key's thumbprint, its check code (the one to compare) and where it asks from. */
  device: string;
  check_code: string;
  source: string;
  /** On which of their computers it was asked for, and by which seat, if a session did. */
  asked: { device_name: string; by_session: boolean; seat: string | null };
  others: OthersAsking;
}

/** Who else waits with this invitation, as it was when this was claimed. */
export type OthersAsking = {
  device_name: string;
  check_code: string;
  address: string;
  created: string;
}[];

export const othersAsking = (others: readonly WaitingJoin[]): OthersAsking =>
  others.map((o) => ({
    ...{ device_name: o.device_name, check_code: o.check_code, address: o.source },
    created: new Date(o.created).toISOString(),
  }));

/** A join that waits with an invitation, as joining.ts has it. */
export interface WaitingJoin {
  index: number;
  device: string;
  device_name: string;
  check_code: string;
  source: string;
  created: number;
  admission: string;
}

export const gone = () =>
  new ControlError("invite_invalid", "the invitation, or the join that came with it, is over");

const versionOf = (db: DatabaseSync, line: string) =>
  (
    db.prepare("SELECT rules_version FROM lines WHERE name = ?").get(line) as
      | { rules_version: string }
      | undefined
  )?.rules_version;

/** The administrator claims `join`, with another name or another opening if they chose so. */
export function admitAsked(
  db: DatabaseSync,
  user: string,
  join: WaitingJoin,
  others: readonly WaitingJoin[],
  given: { name?: unknown; open?: unknown },
  now: number,
): UserAdmitParams {
  const its = admission(db, join.admission, now);
  if (its?.kind !== "person") throw gone();
  const name = given.name ?? its.name;
  if (typeof name !== "string" || !LAN_NAME.test(name)) {
    throw new ControlError("bad_request", "name is not an account's");
  }
  mustBeNew(db, name);
  const { line, prefix } = its;
  const open = given.open ?? its.open;
  if (!isAdmissionOpen(open, prefix)) {
    throw new ControlError("bad_request", "open is {match, to, wake}, to the one name");
  }
  const rules_version = versionOf(db, line);
  if (lanAdmin(db) !== user || rules_version === undefined) throw gone();
  openingFits(db, line, { userId: "", user: `${LAN}:${name}`, name, prefix }, open);
  const by = db.prepare("SELECT name FROM devices WHERE id = ?").get(its.device) as
    | { name: string }
    | undefined;
  return {
    ...{ join: join.index, invite: its.id, name, line, prefix, open, rules_version },
    ...{ device_name: join.device_name, device: join.device, check_code: join.check_code },
    source: join.source,
    asked: { device_name: by?.name ?? "", by_session: its.bySession, seat: its.seat },
    others: othersAsking(others),
  };
}

/** Whether the very join a proposal was made for waits still, that one the last made of it. */
export const joinOf = (
  db: DatabaseSync,
  p: { join: number; invite: string; device: string; check_code: string },
  proposalId: string,
  now: number,
): boolean =>
  db
    .prepare(
      `SELECT j.id FROM lan_joins j
       JOIN device_authorizations a ON a.device_code_hash = j.device_code_hash
       WHERE j.id = ? AND j.admission = ? AND j.device = ? AND j.check_code = ?
         AND j.voided IS NULL AND j.expires > ? AND a.consumed IS NULL AND a.proposal_id = ?`,
    )
    .get(p.join, p.invite, p.device, p.check_code, now, proposalId) !== undefined;

/**
 * A confirmed user.admit, in the confirmation's transaction (5.11): the account, its device, its
 * place on the line, what is opened, and that is told; the invitation is used, and the others that
 * wait with it are done. Anything in the way throws, and nothing of it stays.
 */
export function admit(
  db: DatabaseSync,
  ops: Pick<
    ConfirmedOps,
    "addDevice" | "createInvite" | "acceptInvite" | "setDeviceLines" | "openBetween"
  >,
  user: string,
  p: UserAdmitParams,
  proposalId: string,
  now: number,
): void {
  if (!joinOf(db, p, proposalId, now) || admission(db, p.invite, now)?.kind !== "person")
    throw gone();
  if (lanAdmin(db) !== user) {
    throw new ControlError("not_allowed", "only the administrator lets somebody in");
  }
  if (versionOf(db, p.line) !== p.rules_version) {
    throw new ControlError("rules_changed", `the rules of ${p.line} changed since this was shown`);
  }
  mustBeNew(db, p.name);
  // Looked at again, not taken from what was signed: to the one name, never all of the prefix.
  if (!isAdmissionOpen(p.open, p.prefix)) {
    throw new ControlError("not_allowed", "what is opened is not to the one name alone");
  }
  if (keyRefusal(db, p.device, now) !== null) {
    throw new ControlError("not_allowed", "this device is registered already, or was revoked");
  }
  const them = addLanUser(db, p.name, new Date(now));
  const stable = `${LAN}:${p.name}`;
  ops.addDevice({ id: p.device, user: them, name: p.device_name });
  db.prepare("INSERT OR REPLACE INTO lan_admitted (device, at) VALUES (?, ?)").run(p.device, now);
  // On the line as anybody invited is, with all that is looked at for it: whose it is, the prefix.
  const { line, prefix } = p;
  ops.createInvite(user, { line, prefix, bind: stable, expires_in: 3600 }, proposalId);
  const { id } = db
    .prepare("SELECT id FROM invites WHERE line = ? AND bind = ? AND state = 'open'")
    .get(line, stable) as { id: string };
  ops.acceptInvite(them, { line, invite_id: id });
  ops.setDeviceLines(p.device, [line]);
  const { match, wake, to } = p.open;
  ops.openBetween({ line, user: stable, match, wake, to });
  // The check code was compared with the person: known to this owner, and to no other.
  markKnown(db, user, [p.device]);
  addNotice(
    db,
    user,
    { event: "invite.accepted", line, account: stable, opens: "now", match },
    now,
  );
  endAdmission(db, p.invite, "another_admitted", now, p.join);
}

/** What the token's answer says of who was let in with the device code of `hash`; null: nobody. */
export function admittedBy(db: DatabaseSync, hash: string): Admitted | AdmittedOwn | null {
  const r = db
    .prepare(
      `SELECT p.content, d.user FROM device_authorizations a
       JOIN lan_joins j ON j.device_code_hash = a.device_code_hash
       JOIN proposals p ON p.id = a.proposal_id JOIN devices d ON d.id = a.device
       WHERE a.device_code_hash = ? AND j.admission IS NOT NULL AND p.state = 'confirmed'`,
    )
    .get(hash) as { content: string; user: string } | undefined;
  if (r === undefined) return null;
  const content = JSON.parse(r.content) as
    | { kind: "user.admit"; params: UserAdmitParams }
    | { kind: "device.admit"; params: DeviceAdmitParams };
  if (content.kind === "device.admit") return admittedOwn(db, r.user, content.params);
  const { params } = content;
  const { n } = db
    .prepare("SELECT count(*) AS n FROM devices WHERE user = ? AND revoked_at IS NULL")
    .get(r.user) as { n: number };
  const { name, line, prefix, open } = params;
  return { name, line, prefix, open, devices: n };
}
