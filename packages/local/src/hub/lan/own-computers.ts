// Letting another computer of the administrator's own in, which asked with an invitation for that
// (5.11 "自己的另一台电脑", decision record 0069): what they are shown and sign (device.admit), and
// carrying it out. The join is one of those with an invitation (joining.ts, admissions.ts); only
// what comes of it is another: no account is made and nothing is opened, the computer is theirs.
//
// A kind of its own, not device.approve with more in it: a computer with an earlier batolin would
// show that as it always did, without who asked for it. Of one it does not know it says not to
// confirm it, and shows all that is in it; it signs all the same if the person goes on.

import type { DatabaseSync } from "node:sqlite";
import type { AdmittedOwn, Because } from "../../protocol/admission.ts";
import { ControlError } from "../control/errors.ts";
import type { ConfirmedOps } from "../control/plane.ts";
import { keyRefusal, registerDeviceIn } from "../device/register.ts";
import { lanAdmin } from "./account-rows.ts";
import { admission, endAdmission } from "./admissions.ts";
import { gone, joinOf, type OthersAsking, othersAsking, type WaitingJoin } from "./admitting.ts";

/** device.admit's parameters as the content holds them: all the hub's, made as it is claimed. */
export interface DeviceAdmitParams {
  /** The join's index (join.list), and the invitation it came with. */
  join: number;
  invite: string;
  /** The line it takes part in. */
  line: string;
  device_name: string;
  /** The device's key's thumbprint, its check code (the one to compare) and where it asks from. */
  device: string;
  check_code: string;
  source: string;
  /**
   * On which computer it was asked for, when (Unix seconds), by which seat, if a session did, and
   * whose messages that one had before it then; null: not known.
   */
  asked: {
    device_name: string;
    at: number;
    by_session: boolean;
    seat: string | null;
    because: readonly Because[] | null;
  };
  others: OthersAsking;
}

const ownerOf = (db: DatabaseSync, line: string) =>
  (db.prepare("SELECT owner FROM lines WHERE name = ?").get(line) as { owner: string } | undefined)
    ?.owner;

/** The administrator claims `join`, a computer that says it is theirs. */
export function ownAsked(
  db: DatabaseSync,
  user: string,
  join: WaitingJoin,
  others: readonly WaitingJoin[],
  now: number,
): DeviceAdmitParams {
  const its = admission(db, join.admission, now);
  if (its?.kind !== "own" || lanAdmin(db) !== user || its.userId !== user) throw gone();
  if (ownerOf(db, its.line) !== user) throw gone();
  const by = db.prepare("SELECT name FROM devices WHERE id = ?").get(its.device) as
    | { name: string }
    | undefined;
  return {
    ...{ join: join.index, invite: its.id, line: its.line, device_name: join.device_name },
    ...{ device: join.device, check_code: join.check_code, source: join.source },
    asked: {
      ...{ device_name: by?.name ?? "", at: Math.floor(its.created / 1000) },
      ...{ by_session: its.bySession, seat: its.seat, because: its.because },
    },
    others: othersAsking(others),
  };
}

/**
 * A confirmed device.admit, in the confirmation's transaction: the computer registered as `user`'s
 * and on the line, and the invitation used. With no confirm key: it confirms nothing, and may not
 * bring a first one as somebody new may (their account has one), so it lets nobody else in.
 */
export function admitOwn(
  db: DatabaseSync,
  ops: ConfirmedOps,
  user: string,
  p: DeviceAdmitParams,
  proposalId: string,
  now: number,
): void {
  const its = admission(db, p.invite, now);
  if (!joinOf(db, p, proposalId, now) || its?.kind !== "own" || its.line !== p.line) throw gone();
  if (lanAdmin(db) !== user || its.userId !== user || ownerOf(db, p.line) !== user) {
    throw new ControlError("not_allowed", "only the administrator lets a computer of theirs in");
  }
  if (keyRefusal(db, p.device, now) !== null) {
    throw new ControlError("not_allowed", "this device is registered already, or was revoked");
  }
  registerDeviceIn(db, ops, {
    ...{ device: p.device, user, name: p.device_name, by: "device_code", now },
    proposal: proposalId,
  });
  ops.setDeviceLines(p.device, [p.line]);
  endAdmission(db, p.invite, "another_admitted", now, p.join);
}

/** What the token's answer says of a computer let in so. */
export function admittedOwn(db: DatabaseSync, user: string, p: DeviceAdmitParams): AdmittedOwn {
  const { name } = db.prepare("SELECT name FROM lan_accounts WHERE user_id = ?").get(user) as {
    name: string;
  };
  return { kind: "own", name, line: p.line };
}
