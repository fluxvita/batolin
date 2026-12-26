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
import { acceptedWaits, namesOpened } from "./opened.ts";

/** What each notice says. */
const SAYS: Record<
  string,
  (device: string, how: string, by: string, line: string, account: string) => string
> = {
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
    by === ""
      ? "your account's confirm keys were reset on the hub's machine: your devices confirm nothing until each has a new one"
      : `your account's confirm keys were reset by the hub's administrator${by}: your devices confirm nothing until one of them is given the reset code (batolin device confirm-key reset --code -). If you did not ask for it, ask them why at once`,
  "line.removed": (device, _how, _by, line, account) =>
    account !== ""
      ? `the line ${line} is gone from the hub: its owner ${account} was removed by the hub's administrator`
      : `the line ${line} was removed${device === "" ? " by its owner" : ` (confirmed on your device ${device})`}`,
  "user.removed": (_device, _how, by, _line, account) =>
    `the account ${account} was removed from this hub${by}`,
};

const HOW: Record<string, string> = {
  device_code: " (device code flow)",
  join_key: " (with a join key)",
};

/** How a device was added on a LAN hub: approved on a device of the account (device approve). */
const LAN_HOW: Record<string, string> = {
  device_code: " (approved with a check code on one of your devices)",
  pair_code: " (with the pairing code of your account)",
};

/** To a LAN hub's administrator, of the codes they gave (0053): `on`, the device and its check code. */
const OF_CODES: Record<string, (account: string, on: string) => string> = {
  "pair_code.used": (account, on) =>
    `${account} joined with the pairing code you gave, on ${on}: ask them whether it is the one their computer shows (batolin device list there). If it is not, somebody else has the account`,
  "reset_code.used": (account, on) =>
    `the reset code you gave ${account} was used, on ${on}: ask them whether that was them, on the computer that shows this code (batolin device list there). If it was not, somebody else confirms in their name: reset the account again, have them use the new code on another computer, and revoke that one there at once`,
  "reset_code.spoilt": (account, on) =>
    `the reset code you gave ${account} is void: five wrong ones were given, the last on ${on}. Ask them whether that was them. If it was not, somebody else has that device: have them use the new code on another one, and revoke that one there at once. For a new code: batolin hub user reset ${account.replace(/^lan:/, "")}`,
};

const NOTHING_OPENED = (account: string, line: string) =>
  `${account} accepted your invitation to ${line}. Their seats and yours cannot write to each other until you allow it in the line's rules.`;

/** user.removed as an owner of its lines is told (SAYS has the administrator's). */
const ACCOUNT_LEFT = "user.removed from lines";
/** Which text a notice has. */
const kindOf = (n: Record<string, unknown>) =>
  n["action"] === "user.removed" && Array.isArray(n["lines"]) ? ACCOUNT_LEFT : plain(n["action"]);

/** Of invitations (5.11 "邀请"): the other person's account, and the line. */
const OF_INVITES: Record<
  string,
  (account: string, line: string, n: Record<string, unknown>) => string
> = {
  "invite.waiting": (account, line) =>
    `${account} invites you to the line ${line}: batolin invite accept ${line}, or batolin invite decline ${line}`,
  "invite.opened": (account, line) =>
    `${account} confirmed your computer: seats of theirs and yours on ${line} can write to each other now`,
  "invite.accepted": (account, line, n) => {
    if (n["opens"] === "waiting") {
      const devices = Array.isArray(n["devices"]) ? n["devices"] : [];
      return acceptedWaits(line, account, devices, n["until"] as number | undefined);
    }
    if (n["opens"] === "now") {
      return `${account} accepted your invitation to ${line}: your seats ${namesOpened(n["match"])} and theirs can write to each other now`;
    }
    return NOTHING_OPENED(account, line);
  },
  // To the owners of lines it took part in: nothing done to their own account.
  [ACCOUNT_LEFT]: (account, _line, n) =>
    `the hub's administrator removed the account ${account}: it no longer takes part in ${(n["lines"] as unknown[]).map(plain).join(", ")}`,
  "invite.declined": (account, line) => `${account} declined your invitation to ${line}`,
  "invite.expired": (account, line) =>
    `your invitation of ${account} to ${line} was not accepted in time. To ask again: batolin invite create ${line} --to ${account.replace(/^lan:/, "")}`,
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
  const lines = notices.map((n) => {
    const action = kindOf(n);
    const at = when(n["at"]);
    const says = SAYS[action];
    const what =
      OF_INVITES[action] !== undefined
        ? OF_INVITES[action](plain(n["account"]), plain(n["line"]), n)
        : OF_CODES[action] !== undefined
          ? OF_CODES[action](
              plain(n["account"]),
              `${inCurly(plain(n["device"]))}, check code ${plain(n["check_code"])}`,
            )
          : says === undefined
            ? `notice ${action}`
            : says(
                typeof n["device"] === "string" && n["device"] !== ""
                  ? inCurly(plain(n["device"]))
                  : "",
                (lan ? LAN_HOW : HOW)[plain(n["reason"])] ?? "",
                // The device it was confirmed on (a LAN hub's notices' by), when there was one.
                n["how"] === "reset_code"
                  ? " (with the reset code of your account)"
                  : typeof n["reason"] === "string" && n["reason"] !== ""
                    ? ` (confirmed on ${action === "user.reset" ? "their" : "your"} device ${inCurly(plain(n["reason"]))})`
                    : "",
                inCurly(plain(n["line"])),
                plain(n["account"]),
              );
    return `batolin: !! ${at}: ${what}`;
  });
  // An invitation is nothing done to the account: no warning goes with it.
  if (notices.every((n) => OF_INVITES[kindOf(n)] !== undefined)) {
    return [`batolin: !! notices from ${upstream}:`, ...lines, ""].join("\n");
  }
  return [
    `batolin: !! notices from ${upstream} about your account:`,
    ...lines,
    lan
      ? "batolin: !! if this was not you, look at your devices (batolin device list) and revoke one you do not know (batolin device revoke <name>)"
      : "batolin: !! if this was not you, check your passkeys and devices on the cloud's pages",
    "",
  ].join("\n");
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
export function slowStart(
  stderr: Writable,
  json: boolean,
  /** Says it on the line of the wait (waiting.ts); false where none is drawn. */
  onLine: (text: string) => boolean = () => false,
): { onSlowStart?: (ms: number) => void } {
  if (json || (stderr as { isTTY?: boolean }).isTTY !== true) return {};
  return {
    onSlowStart: (ms) => {
      const more = `${Math.ceil(ms / 1000)} seconds more at most`;
      if (onLine(`batolin is still starting; ${more}`)) return;
      stderr.write(`batolin is still starting; waiting for it, ${more}\n`);
    },
  };
}
