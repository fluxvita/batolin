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
import type { Language } from "./language.ts";
import { ours } from "./words/catalogue.ts";
import { noticeWords } from "./words/notices.ts";

type Said = Record<"device" | "by" | "line" | "reason" | "at" | "since", string> & {
  lan: boolean;
};

/** What each notice says; null for one this command does not know. */
function saysOf(action: string, n: Said, say: ReturnType<typeof noticeWords>): string | null {
  const { device, by, line, lan } = n;
  switch (action) {
    case "passkey.added":
      return say("passkey_added");
    case "passkey.removed":
      return say("passkey_removed");
    case "passkey.reset":
      return say("passkey_reset");
    case "passkey.counter_regressed":
      return say("passkey_counter");
    case "device.added": {
      // On a LAN hub: approved on a device of the account (device approve).
      const how =
        n.reason === "device_code"
          ? say(lan ? "how_checked" : "how_code")
          : n.reason === "join_key" && !lan
            ? say("how_key")
            : "";
      return say("device_added", { device, how: ours(how) });
    }
    case "confirm_key.added":
      return say("key_added", { device, by: ours(by) });
    case "confirm_key.revoked":
      return say("key_revoked", { device, by: ours(by) });
    case "user.reset":
      return say("user_reset", { by: ours(by === "" ? say("on_hub") : by) });
    case "line.removed":
      return device === "" ? say("line_by_owner", { line }) : say("line_removed", { line, device });
    case "hub.superseded":
      return say("hub_superseded", { code: n.reason, origin: n.at, time: n.since });
    default:
      return null;
  }
}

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
  language: Language = "en",
): string {
  const lan = upstream === "the hub";
  // This device's own word (0052), not the hub's.
  const own = notices
    .filter((n) => n["action"] === "hub.followed")
    .map((n) => {
      const f = { from: plain(n["from"]), to: plain(n["address"]) };
      const text = hubFollowedText(
        {
          ...f,
          certificate: plain(n["reason"]),
          until: plain(n["until"]),
        },
        language,
      );
      return `batolin: !! ${when(n["at"])}: ${text}\n`;
    })
    .join("");
  const theirs = notices.filter((n) => n["action"] !== "hub.followed");
  if (theirs.length === 0) return own;
  const say = noticeWords(language);
  const named = (v: unknown) => (typeof v === "string" && v !== "" ? inCurly(plain(v)) : "");
  const lines = theirs.map((n) => {
    const action = plain(n["action"]);
    const at = when(n["at"]);
    // The device it was confirmed on (a LAN hub's notices' by), when there was one.
    const on = named(n["reason"]);
    const what = saysOf(
      action,
      {
        device: named(n["device"]),
        by: on === "" ? "" : say("by_device", { device: on }),
        line: inCurly(plain(n["line"])),
        reason: plain(n["reason"]),
        lan,
        ...{ at: plain(n["address"]), since: when(n["since"]) },
      },
      say,
    );
    return `batolin: !! ${at}: ${what ?? say("unknown", { action })}`;
  });
  return `${own}${[
    `batolin: !! ${say(lan ? "from_hub" : "from_cloud")}`,
    ...lines,
    `batolin: !! ${say(lan ? "not_you_hub" : "not_you_cloud")}`,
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
export function slowStart(
  stderr: Writable,
  json: boolean,
  /** Says it on the line of the wait (waiting.ts); false where none is drawn. */
  onLine: (text: string) => boolean = () => false,
  /** Found out only once there is something to say. */
  language: () => Promise<Language> = async () => "en",
): { onSlowStart?: (ms: number) => void } {
  if (json || (stderr as { isTTY?: boolean }).isTTY !== true) return {};
  return {
    onSlowStart: (ms) => {
      const n = Math.ceil(ms / 1000);
      const tell = (l: Language) => {
        const say = noticeWords(l);
        if (!onLine(say("starting", { n }))) stderr.write(`${say("starting_waits", { n })}\n`);
      };
      void language().then(tell, () => tell("en"));
    },
  };
}
