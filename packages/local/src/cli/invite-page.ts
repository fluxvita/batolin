// What a person reads before they confirm a proposal about an invitation on a LAN hub (5.11 "邀请"):
// from the proposal's content alone, as every page (confirm-page.ts). Pure.

import { checkCode } from "../hub/device/register.ts";
import { quoted } from "../names.ts";
import type { Draw } from "./confirm-page.ts";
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
export function unknownDevices(shown: unknown, draw: Pick<Draw, "say" | "user">): string[] {
  const all = list(shown) as (PageDevice & { user?: unknown })[];
  return [...new Set(all.map((d) => d.user))].flatMap((u) => [
    `  ${draw.say("rules_unchecked", { user: draw.user(u) })}`,
    ...computersToAskOf(withCodes(all.filter((d) => d.user === u)), draw.say),
  ]);
}

/** The lines of the confirmation pages (5.11), after who asked for it and when. */
export function invitePage(
  kind: string,
  content: Record<string, unknown>,
  draw: Pick<Draw, "say" | "user" | "line" | "language">,
): string[] {
  const { say, user } = draw;
  // A prefix is a name's beginning: in quotes, and whole when it is one, as a line's name.
  const prefixOf = draw.line;
  const p = (content["params"] ?? {}) as Record<string, unknown>;
  const line = draw.line(p["line"]);
  // In a command, as it is typed.
  const typed = visible(String(p["line"]));
  const opened = (match: unknown) => namesOpened(match, draw.language);
  // Said for both sides, to the line's owner.
  const wakes = (wake: unknown) => `  ${say(wake === true ? "wakes" : "wakes_none")}`;
  if (kind === "invite.revoke") return [`  ${say("uninvite", { user: user(p["user"]), line })}`];
  if (kind === "invite.open") {
    const open = (p["open"] ?? {}) as { match?: unknown; wake?: unknown };
    const them = user(p["user"]);
    return [
      `  ${say("open", { user: them, line, names: opened(open.match) })}`,
      `  ${say("open_note", { user: them })}`,
      wakes(open.wake),
      `  ${say("open_ask", { user: them })}`,
      ...computersToAskOf(withCodes(list(p["devices"])), say),
    ];
  }
  if (kind === "invite.create") {
    const them = user(p["bind"]);
    const until = Number(content["created"]) + Number(p["expires_in"]);
    const open = p["open"] as { match?: unknown; wake?: unknown } | null | undefined;
    const none = list(p["devices"]).length === 0;
    const unknown = list(p["devices"]).filter((d) => d.known !== true);
    const old = p["replaces"] as { prefix?: unknown; created?: unknown } | null | undefined;
    return [
      `  ${say("invite", { user: them, line })}`,
      `  ${say("invite_names", { prefix: prefixOf(p["prefix"]) })}`,
      `  ${say("invite_until", { time: personTime(until) })}`,
      ...(open == null
        ? [`  ${say("invite_then")}`]
        : [
            `  ${say("invite_then_see")}`,
            `  ${say(none ? "invite_open_later" : "invite_open", { names: opened(open.match) })}`,
            `  ${say("open_note", { user: them })}`,
            wakes(open.wake),
            `  ${say("invite_seen")}`,
          ]),
      ...(p["has_device"] === false ? [`  ${say("invite_no_device", { user: them })}`] : []),
      ...(open != null && none
        ? [`  ${say("invite_open_when", { line: typed, name: them.replace(/^lan:/, "") })}`]
        : []),
      ...(open != null && unknown.length > 0
        ? [
            `  ${say("invite_unchecked", { user: them })}`,
            ...computersToAskOf(withCodes(unknown), say),
          ]
        : []),
      ...(old == null
        ? []
        : [
            `  ${say("invite_replaces", {
              ...{ time: personTime(old.created), prefix: prefixOf(old.prefix) },
            })}`,
          ]),
    ];
  }
  const owner = user((p["inviter"] as { user?: unknown } | undefined)?.user);
  const open = p["open"] as { match?: unknown; wake?: unknown; at_once?: unknown } | undefined;
  const joining = p["joining"] as { name?: unknown } | null | undefined;
  const asked = (content["initiator"] as { device_name?: unknown } | undefined)?.device_name;
  return [
    `  ${say("accept", { user: owner, line })}`,
    `  ${say("accept_names", { prefix: prefixOf(p["prefix"]) })}`,
    `  ${say("accept_seen", { user: owner })}`,
    ...(open == null
      ? [`  ${say("accept_later", { user: owner })}`]
      : [
          ...(open.at_once === true ? [] : [`  ${say("accept_not_once", { user: owner })}`]),
          `  ${say("accept_open", { user: owner, names: opened(open.match) })}`,
          `  ${say(open.wake === true ? "accept_wakes" : "accept_no_wake")}`,
          `  ${say("accept_more", { user: owner })}`,
        ]),
    `  ${say("accept_note", { user: owner })}`,
    `  ${say("accept_leave", { line: typed })}`,
    joining != null
      ? `  ${say("accept_here", { device: quoted(joining.name), line: typed })}`
      : `  ${say("accept_not_here", { device: quoted(asked), line })}`,
  ];
}
