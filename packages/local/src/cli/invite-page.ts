// What a person reads before they confirm a proposal about an invitation on a LAN hub (5.11 "邀请"):
// from the proposal's content alone, as every page (confirm-page.ts). Pure.

import { checkCode } from "../hub/device/register.ts";
import { quoted } from "../names.ts";
import { computersToAskOf, namesOpened } from "./opened.ts";
import { personTime } from "./person-time.ts";
import { visible } from "./picker.ts";

interface PageDevice {
  device?: unknown;
  name?: unknown;
  joined?: unknown;
  known?: unknown;
}

/** Their check codes made here, from the devices' ids: never one the hub gives beside them. */
const withCodes = (devices: readonly PageDevice[]) =>
  devices.map((d) => ({ ...d, check_code: codeOf(d.device) }));

function codeOf(device: unknown): string {
  try {
    return checkCode(String(device));
  } catch {
    return "?";
  }
}

const list = (v: unknown) => (Array.isArray(v) ? (v as PageDevice[]) : []);

/** line.rules (5.11 "放开"): whom the rules let in, on computers this owner compared with nobody. */
export function unknownDevices(shown: unknown, user: (v: unknown) => string): string[] {
  const all = list(shown) as (PageDevice & { user?: unknown })[];
  return [...new Set(all.map((d) => d.user))].flatMap((u) => [
    `  these rules let messages of ${user(u)}'s through, and nobody has checked yet that these computers are theirs. ASK ${user(u)} FIRST, in person or by phone, not by batolin: does "batolin device list" on their computer show the same check code?`,
    ...computersToAskOf(withCodes(all.filter((d) => d.user === u))),
  ]);
}

/** The lines of the confirmation pages (5.11), after who asked for it and when. */
export function invitePage(
  kind: string,
  content: Record<string, unknown>,
  /** A line's name and a user as the page writes them. */
  say: { line(v: unknown): string; user(v: unknown): string; prefix(v: unknown): string },
): string[] {
  const p = (content["params"] ?? {}) as Record<string, unknown>;
  const line = say.line(p["line"]);
  if (kind === "invite.revoke") {
    return [
      `  take back the invitation of ${say.user(p["user"])} to the line ${line}: they cannot accept it any more`,
    ];
  }
  if (kind === "invite.open") {
    const open = (p["open"] ?? {}) as { match?: unknown; wake?: unknown };
    const them = say.user(p["user"]);
    return [
      `  let these seats of yours and all of ${them}'s on the line ${line} write to each other: ${namesOpened(open.match)}`,
      wakes(open.wake),
      `  ASK ${them} FIRST, in person or by phone, not by batolin: does "batolin device list" on their computer show this check code?`,
      ...computersToAskOf(withCodes(list(p["devices"]))),
    ];
  }
  if (kind === "invite.create") {
    const them = say.user(p["bind"]);
    const until = Number(content["created"]) + Number(p["expires_in"]);
    const open = p["open"] as { match?: unknown; wake?: unknown } | null | undefined;
    const none = list(p["devices"]).length === 0;
    const unknown = list(p["devices"]).filter((d) => d.known !== true);
    const old = p["replaces"] as { prefix?: unknown; created?: unknown } | null | undefined;
    return [
      `  invite ${them} to the line ${line}`,
      `  their seats there get names that begin with ${say.prefix(p["prefix"])}`,
      `  they accept it on their own computer, until ${personTime(until)}`,
      ...(open == null
        ? [
            "  once they accept, you see their seats on this line, by name and state; their seats and yours still cannot write to each other",
          ]
        : [
            "  once they accept, you see their seats on this line, by name and state",
            `  ${none ? "" : "once they accept, "}these seats of yours and all of theirs can write to each other: ${namesOpened(open.match)}`,
            wakes(open.wake),
            "  they see these seats of yours, by name and state",
          ]),
      ...(p["has_device"] === false
        ? [`  ${them} has no device yet: they see the invitation once their first one has joined`]
        : []),
      ...(open != null && none
        ? [
            `  this is opened only once you have confirmed which computer is theirs (batolin invite open ${visible(String(p["line"]))} --to ${them.replace(/^lan:/, "")}); you are told when they have accepted`,
          ]
        : []),
      ...(open != null && unknown.length > 0
        ? [
            `  nobody has checked yet that these computers are ${them}'s. ASK THEM FIRST, in person or by phone, not by batolin: does "batolin device list" on their computer show the same check code?`,
            ...computersToAskOf(withCodes(unknown)),
          ]
        : []),
      ...(old == null
        ? []
        : [
            `  it takes the place of the invitation you made at ${personTime(old.created)} (names with ${say.prefix(old.prefix)}), which is void then`,
          ]),
    ];
  }
  const owner = say.user((p["inviter"] as { user?: unknown } | undefined)?.user);
  const open = p["open"] as { match?: unknown; wake?: unknown; at_once?: unknown } | undefined;
  const joining = p["joining"] as { name?: unknown } | null | undefined;
  const asked = (content["initiator"] as { device_name?: unknown } | undefined)?.device_name;
  return [
    `  accept the invitation of ${owner} to the line ${line}`,
    `  your seats there get names that begin with ${say.prefix(p["prefix"])}`,
    `  ${owner} sees your account's name, and your seats there with their state; you do not see anyone else's`,
    ...(open == null
      ? [
          `  nobody's seats and yours can write to each other yet. ${owner} can allow that later, and let such messages wake your sessions, WITHOUT ASKING YOU AGAIN`,
        ]
      : [
          ...(open.at_once === true
            ? []
            : [`  not at once: ${owner} first asks you which computer is yours, and confirms it`]),
          `  from then on these seats of ${owner} and all of yours can write to each other: ${namesOpened(open.match)}`,
          open.wake === true
            ? "  such messages WAKE your sessions, which uses your usage"
            : "  such messages do not wake your sessions: they come with the next turn",
          `  ${owner} can open more later, WITHOUT ASKING YOU AGAIN`,
        ]),
    `  you can leave at any time: batolin line leave ${visible(String(p["line"]))}`,
    joining != null
      ? `  this computer, ${quoted(joining.name)}, takes part in the line; another of yours: batolin device lines add ${visible(String(p["line"]))}, there`
      : `  the computer ${quoted(asked)} has a line ${line} of its own already, so it does NOT take part: that one stays as it is, with its seats and messages`,
  ];
}

/** Said for both sides, to the line's owner. */
const wakes = (wake: unknown) =>
  wake === true
    ? "  such messages WAKE sessions on both sides: your sessions use your usage, theirs use theirs"
    : "  such messages do not wake a session: they come with its next turn";
