// The cloud's notices on the command line (4.14 `cloud_notices`, 5.10): what happened to the
// person's account, shown prominently on standard error the next time the command line runs as
// an operator. A guardrail: a session on this device can suppress it. Said as the deployment is:
// a LAN hub has no pages, passkeys or device code flow.

import type { Writable } from "node:stream";
import type { Client } from "../client.ts";
import type { Upstream } from "../cloud/deployment.ts";
import { UNSEEN } from "../cloud/join.ts";
import { theRegistration } from "../cloud/registrations.ts";
import { readConfirmKey } from "../confirm-key.ts";
import { thumbprint } from "../hub/jws.ts";
import { inCurly } from "../names.ts";
import { hubFollowedText } from "./doctor-lan.ts";

/** What each notice says. */
const SAYS: Record<string, (device: string, how: string, by: string, line: string) => string> = {
  "passkey.added": () => "a passkey was registered on your account",
  "passkey.removed": () => "a passkey was removed from your account",
  "passkey.reset": () => "your passkeys were reset by the deployment's administrator",
  "passkey.counter_regressed": () =>
    "a passkey's signature counter went back (it may have been copied); its confirmation was refused",
  "device.added": (device, how) => `device ${device} was registered on your account${how}`,
  "confirm_key.added": (device, _how, by) =>
    `a confirm key was registered for your device ${device}${by}`,
  "confirm_key.revoked": (device, _how, by) =>
    `the confirm key of your device ${device} was revoked${by}: it confirms nothing until it has another`,
  "user.reset": (_device, _how, by) =>
    `your account's confirm keys were reset${by || " on the hub's machine"}: your devices confirm nothing until each has a new one`,
  "line.removed": (device, _how, _by, line) =>
    `the line ${line} was removed${device === "" ? " by its owner" : ` (confirmed on your device ${device})`}`,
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

/**
 * `notices` without a device approved on this one, and without the confirm key this device has just
 * registered itself (5.11): warning a
 * person of what they did here a moment ago would only alarm them. All three must hold: it is
 * this device's, its first, and the very key in this data directory; anything else is told. A
 * guardrail: a program of the same user could put another confirm-key.json there. `deviceId`,
 * the local process's word on which device this is, is asked only when there is such a notice.
 */
export async function worthTelling(
  notices: readonly Record<string, unknown>[],
  home: string,
  deviceId: () => Promise<string | null>,
): Promise<readonly Record<string, unknown>[]> {
  return withoutOwnKey(
    // A device approved right here, and its confirm key (5.11), by the local process's own record.
    notices.filter((n) => n["approved_here"] !== true),
    home,
    deviceId,
  );
}

async function withoutOwnKey(
  notices: readonly Record<string, unknown>[],
  home: string,
  deviceId: () => Promise<string | null>,
): Promise<readonly Record<string, unknown>[]> {
  const first = (n: Record<string, unknown>) =>
    n["action"] === "confirm_key.added" && n["first"] === true;
  if (!notices.some(first)) return notices;
  let device: string | null = null;
  let key: string | null = null;
  try {
    device = await deviceId();
    const file = readConfirmKey(theRegistration(home).dir);
    if (file !== null) key = thumbprint(file.public_jwk);
  } catch {
    // Not there, or not to be read: every notice told.
  }
  if (device === null || key === null) return notices;
  return notices.filter((n) => !(first(n) && n["device_id"] === device && n["key"] === key));
}

/** The notices as the lines written to standard error. */
export function noticesText(
  notices: readonly Record<string, unknown>[],
  upstream: Upstream = "the cloud",
): string {
  const lan = upstream === "the hub";
  // This device's own word (0052), not the hub's.
  const own = notices
    .filter((n) => n["action"] === "hub.followed")
    .map((n) => {
      const f = { from: plain(n["from"]), to: plain(n["address"]) };
      const text = hubFollowedText({
        ...f,
        certificate: plain(n["reason"]),
        until: plain(n["until"]),
      });
      return `batolin: !! ${when(n["at"])}: ${text}\n`;
    })
    .join("");
  const theirs = notices.filter((n) => n["action"] !== "hub.followed");
  if (theirs.length === 0) return own;
  const lines = theirs.map((n) => {
    const action = plain(n["action"]);
    const at = when(n["at"]);
    const says = SAYS[action];
    const what =
      action === "hub.superseded"
        ? `another hub of your network runs, made with your hub's key: certificate ${plain(n["reason"])}, at ${plain(n["address"])}, since ${when(n["since"])} by its own word. Your hub goes on as it was. On its computer, batolin hub superseded asks whether the other is one you restored; if not, somebody has a backup of your hub`
        : says === undefined
          ? `notice ${action}`
          : says(
              typeof n["device"] === "string" && n["device"] !== ""
                ? inCurly(plain(n["device"]))
                : "",
              (lan ? LAN_HOW : HOW)[plain(n["reason"])] ?? "",
              // The device it was confirmed on (a LAN hub's notices' by), when there was one.
              typeof n["reason"] === "string" && n["reason"] !== ""
                ? ` (confirmed on your device ${inCurly(plain(n["reason"]))})`
                : "",
              inCurly(plain(n["line"])),
            );
    return `batolin: !! ${at}: ${what}`;
  });
  return `${own}${[
    `batolin: !! notices from ${upstream} about your account:`,
    ...lines,
    lan
      ? "batolin: !! if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)"
      : "batolin: !! if this was not you, check your passkeys and devices on the cloud's pages",
    "",
  ].join("\n")}`;
}

/**
 * This device's id where it is registered, from the local process; null when it is not, or on a
 * reserved connection: that takes one local.status, the command's own (4.14).
 */
export async function thisDevice(
  client: Pick<Client, "reserved" | "request">,
  signal: AbortSignal,
): Promise<string | null> {
  if (client.reserved) return null;
  const s = (await client.request("local.status", {}, { signal })) as {
    cloud?: { device_id?: string | null };
  };
  return s.cloud?.device_id ?? null;
}

/**
 * What a connection says to a person at a terminal when the local process is long in starting
 * (4.14): once. Nothing elsewhere: a session pays for each line, a program reads none.
 */
export function slowStart(stderr: Writable, json: boolean): { onSlowStart?: (ms: number) => void } {
  if (json || (stderr as { isTTY?: boolean }).isTTY !== true) return {};
  return {
    onSlowStart: (ms) =>
      stderr.write(
        `batolin is still starting; waiting for it, ${Math.ceil(ms / 1000)} seconds more at most\n`,
      ),
  };
}
