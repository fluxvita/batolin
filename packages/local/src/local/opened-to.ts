// Whom a seat of this computer is open to (4.14 `opened_to`, 5.11; decision 0065): the other users
// whose seats may write to it, by the line's rules as they are now.

import {
  type DeliveryMode,
  openedTo,
  type Parties,
  partyOf,
  type Rules,
} from "@fluxvita/batolin-protocol/rules.ts";
import type { CachedLine } from "./store/cloud-lines.ts";

export interface OpenedTo {
  user: string;
  /** As people know them. */
  name: string;
  deliver: DeliveryMode;
}

/** Null when it is not known: no rules now, or not known whose the seat is. */
export function openedToOf(
  line: Pick<CachedLine, "owner" | "collaborators"> | null,
  its: { rules: Rules | null; parties: Parties },
  seat: string,
): OpenedTo[] | null {
  // Not on a hub, or on one from before there were others: nobody else is on it.
  if (line?.owner == null) return [];
  if (its.rules === null) return null;
  const others = line.collaborators ?? [];
  const self = partyOf(seat, its.parties);
  if (self !== null && !others.some((c) => c.user === self)) return null;
  return openedTo(its.rules, { user: self, name: seat }).flatMap(({ user, deliver }) => {
    const id = user ?? line.owner;
    if (id == null) return [];
    const named = others.find((c) => c.user === id)?.name;
    return [{ user: id, name: named ?? id.replace(/^lan:/, ""), deliver }];
  });
}
