// A LAN hub's confirm_by (5.11): who confirms a proposal now, in proposal.submit's reply and in
// proposal.confirm's while it awaits another confirmation (a hub.handover's target).

import { LAN_NAME } from "../hub/lan/account-name.ts";

/** Who confirms: an account (`lan:<name>`), on any of its devices (null) or on the one named. */
export interface ConfirmBy {
  account: string;
  device_name: string | null;
}

/** Text a terminal shows as it is: no control or format characters, at most 64 bytes. */
function showable(t: unknown): t is string {
  return (
    typeof t === "string" && t !== "" && Buffer.byteLength(t) <= 64 && !/[\p{Cc}\p{Cf}]/u.test(t)
  );
}

/** A hub's confirm_by when it is one (an account name, a device name shown as it is); else null. */
export function confirmByOf(by: unknown): ConfirmBy | null {
  if (typeof by !== "object" || by === null) return null;
  const { account, device_name } = by as { account?: unknown; device_name?: unknown };
  if (
    typeof account !== "string" ||
    !account.startsWith("lan:") ||
    !LAN_NAME.test(account.slice("lan:".length))
  ) {
    return null;
  }
  if (device_name !== null && !showable(device_name)) return null;
  return { account, device_name };
}
