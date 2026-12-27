// The device a LAN proposal names (5.11: device.rejoin, hub.handover): exactly one of `device`
// (its id) or `device_name` (a device of the submitter's own account, its name unique there
// among the devices not revoked). Both or neither is bad_request; a name not found, not_found.
// Another account's device is named by its id only: a name means one's own.

import type { DatabaseSync } from "node:sqlite";
import { ControlError } from "../control/errors.ts";

export interface NamedDevice {
  id: string;
  user: string;
  name: string;
  revoked_at: string | null;
}

const DEVICE_ID = /^[A-Za-z0-9_-]{43}$/;

/**
 * The device `params` names, for a proposal of `kind` submitted by account `user`; undefined when
 * there is none by that id (what the caller makes of it is its own). Throws ControlError.
 */
export function namedDevice(
  db: DatabaseSync,
  kind: string,
  user: string,
  params: Record<string, unknown>,
  none = () => new ControlError("not_found", "no device of yours by that name"),
): NamedDevice | undefined {
  const keys = Object.keys(params);
  const byId = keys.length === 1 && keys[0] === "device" && typeof params["device"] === "string";
  const byName =
    keys.length === 1 && keys[0] === "device_name" && typeof params["device_name"] === "string";
  if (!byId && !byName)
    throw new ControlError("bad_request", `${kind} takes {device} or {device_name}`);
  if (byId) {
    const id = params["device"] as string;
    if (!DEVICE_ID.test(id)) throw new ControlError("bad_request", "params.device is a device id");
    return db.prepare("SELECT id, user, name, revoked_at FROM devices WHERE id = ?").get(id) as
      | NamedDevice
      | undefined;
  }
  const d = db
    .prepare(
      "SELECT id, user, name, revoked_at FROM devices WHERE user = ? AND name = ? AND revoked_at IS NULL",
    )
    .get(user, params["device_name"] as string) as NamedDevice | undefined;
  if (d === undefined) throw none();
  return d;
}
