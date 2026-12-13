// The cloud's notices on the command line (4.14 `cloud_notices`, 5.10): what happened to the
// person's account, shown prominently on standard error the next time the command line runs as
// an operator. A guardrail: a session on this device can suppress it. Said as the deployment is:
// a LAN hub has no pages, passkeys or device code flow.

import type { Upstream } from "../cloud/deployment.ts";
import { UNSEEN } from "../cloud/join.ts";

/** What each notice says. */
const SAYS: Record<string, (device: string, how: string, by: string) => string> = {
  "passkey.added": () => "a passkey was registered on your account",
  "passkey.removed": () => "a passkey was removed from your account",
  "passkey.reset": () => "your passkeys were reset by the deployment's administrator",
  "passkey.counter_regressed": () =>
    "a passkey's signature counter went back (it may have been copied); its confirmation was refused",
  "device.added": (device, how) => `device “${device}” was registered on your account${how}`,
  "confirm_key.added": (device, _how, by) =>
    `a confirm key was registered for your device “${device}”${by}`,
  "confirm_key.revoked": (device, _how, by) =>
    `the confirm key of your device “${device}” was revoked${by}: it confirms nothing until it has another`,
  "user.reset": (_device, _how, by) =>
    `your account's confirm keys were reset${by || " on the hub's machine"}: your devices confirm nothing until each has a new one`,
};

const HOW: Record<string, string> = {
  device_code: " (device code flow)",
  join_key: " (with a join key)",
};

/** How a device was added on a LAN hub: approved on a device of the account (device approve). */
const LAN_HOW: Record<string, string> = {
  device_code: " (approved with a check code on one of your devices)",
};

/** Text without characters that are not seen as they are (as device names): nothing a
 * terminal would act on, nothing hidden. */
function plain(value: unknown): string {
  return typeof value === "string" ? value.replace(new RegExp(`[${UNSEEN}]`, "gu"), "?") : "";
}

/** A notice's time (Unix seconds) as RFC 3339, or ? when it is not one a Date can show. */
function when(at: unknown): string {
  if (typeof at !== "number" || !Number.isSafeInteger(at)) return "?";
  const d = new Date(at * 1000);
  return Number.isNaN(d.getTime()) ? "?" : d.toISOString();
}

/** The notices as the lines written to standard error. */
export function noticesText(
  notices: readonly Record<string, unknown>[],
  upstream: Upstream = "the cloud",
): string {
  const lan = upstream === "the hub";
  const lines = notices.map((n) => {
    const action = plain(n["action"]);
    const at = when(n["at"]);
    const says = SAYS[action];
    const what =
      says === undefined
        ? `notice ${action}`
        : says(
            plain(n["device"]),
            (lan ? LAN_HOW : HOW)[plain(n["reason"])] ?? "",
            // The device it was confirmed on (a LAN hub's notices' by), when there was one.
            typeof n["reason"] === "string" && n["reason"] !== ""
              ? ` (confirmed on your device “${plain(n["reason"])}”)`
              : "",
          );
    return `batolin: !! ${at}: ${what}`;
  });
  return [
    `batolin: !! notices from ${upstream} about your account:`,
    ...lines,
    lan
      ? "batolin: !! if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)"
      : "batolin: !! if this was not you, check your passkeys and devices on the cloud's pages",
    "",
  ].join("\n");
}
