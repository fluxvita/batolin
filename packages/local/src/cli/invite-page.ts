// What a person reads before they confirm a proposal about an invitation on a LAN hub (5.11 "邀请"):
// from the proposal's content alone, as every page (confirm-page.ts). Pure.

import { quoted } from "../names.ts";
import { personTime } from "./person-time.ts";
import { visible } from "./picker.ts";

/** The lines of the three confirmation pages (5.11), after who asked for it and when. */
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
  if (kind === "invite.create") {
    const them = say.user(p["bind"]);
    const until = Number(content["created"]) + Number(p["expires_in"]);
    const old = p["replaces"] as { prefix?: unknown; created?: unknown } | null | undefined;
    return [
      `  invite ${them} to the line ${line}`,
      `  their seats there get names that begin with ${say.prefix(p["prefix"])}`,
      `  they accept it on their own computer, until ${personTime(until)}`,
      "  once they accept, you see their seats on this line, by name and state; their seats and yours still cannot write to each other",
      ...(p["has_device"] === false
        ? [`  ${them} has no device yet: they see the invitation once their first one has joined`]
        : []),
      ...(old == null
        ? []
        : [
            `  it takes the place of the invitation you made at ${personTime(old.created)} (names with ${say.prefix(old.prefix)}), which is void then`,
          ]),
    ];
  }
  const owner = say.user((p["inviter"] as { user?: unknown } | undefined)?.user);
  const joining = p["joining"] as { name?: unknown } | null | undefined;
  const asked = (content["initiator"] as { device_name?: unknown } | undefined)?.device_name;
  return [
    `  accept the invitation of ${owner} to the line ${line}`,
    `  your seats there get names that begin with ${say.prefix(p["prefix"])}`,
    `  ${owner} sees your account's name, and your seats there with their state; you do not see anyone else's`,
    `  nobody's seats and yours can write to each other yet. ${owner} can allow that later, and let such messages wake your sessions, WITHOUT ASKING YOU AGAIN`,
    `  you can leave at any time: batolin line leave ${visible(String(p["line"]))}`,
    joining != null
      ? `  this computer, ${quoted(joining.name)}, takes part in the line; another of yours: batolin device lines add ${visible(String(p["line"]))}, there`
      : `  the computer ${quoted(asked)} has a line ${line} of its own already, so it does NOT take part: that one stays as it is, with its seats and messages`,
  ];
}
