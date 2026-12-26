// What a person reads before they confirm a proposal about an invitation on a LAN hub (5.11 "邀请"):
// from the proposal's content alone, as every page (confirm-page.ts). Pure.

import { quoted } from "../names.ts";
import type { Draw } from "./confirm-page.ts";
import { personTime } from "./person-time.ts";
import { visible } from "./picker.ts";

/** The lines of the three confirmation pages (5.11), after who asked for it and when. */
export function invitePage(
  kind: string,
  content: Record<string, unknown>,
  draw: Pick<Draw, "say" | "user" | "line">,
): string[] {
  const { say, user } = draw;
  // A prefix is a name's beginning: in quotes, and whole when it is one, as a line's name.
  const prefixOf = draw.line;
  const p = (content["params"] ?? {}) as Record<string, unknown>;
  const line = draw.line(p["line"]);
  if (kind === "invite.revoke") return [`  ${say("uninvite", { user: user(p["user"]), line })}`];
  if (kind === "invite.create") {
    const them = user(p["bind"]);
    const until = Number(content["created"]) + Number(p["expires_in"]);
    const old = p["replaces"] as { prefix?: unknown; created?: unknown } | null | undefined;
    return [
      `  ${say("invite", { user: them, line })}`,
      `  ${say("invite_names", { prefix: prefixOf(p["prefix"]) })}`,
      `  ${say("invite_until", { time: personTime(until) })}`,
      `  ${say("invite_then")}`,
      ...(p["has_device"] === false ? [`  ${say("invite_no_device", { user: them })}`] : []),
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
  const joining = p["joining"] as { name?: unknown } | null | undefined;
  const asked = (content["initiator"] as { device_name?: unknown } | undefined)?.device_name;
  // In a command, as it is typed.
  const typed = visible(String(p["line"]));
  return [
    `  ${say("accept", { user: owner, line })}`,
    `  ${say("accept_names", { prefix: prefixOf(p["prefix"]) })}`,
    `  ${say("accept_seen", { user: owner })}`,
    `  ${say("accept_later", { user: owner })}`,
    `  ${say("accept_leave", { line: typed })}`,
    joining != null
      ? `  ${say("accept_here", { device: quoted(joining.name), line: typed })}`
      : `  ${say("accept_not_here", { device: quoted(asked), line })}`,
  ];
}
