// What a person reads of seats opened between two people (5.11 "放开"): which, and whose computer to
// ask about first. Names come from another computer: quoted, or shown with what is unseen made seen.

import type { WaitingOpening } from "../cloud/waiting-invites.ts";
import { quoted } from "../names.ts";
import { nameLines } from "./names.ts";
import { personTime } from "./person-time.ts";
import { visible } from "./picker.ts";

/** The owner's names, as a person writes them: a prefix with `*` after it. */
export function namesOpened(match: unknown): string {
  const one = (m: unknown) => {
    const prefix = (m as { prefix?: unknown } | null)?.prefix;
    return visible(typeof prefix === "string" ? `${prefix}*` : String(m));
  };
  return (Array.isArray(match) ? match : []).map(one).join(", ");
}

/** `--open`'s names as the rules write them; null for what is no name, nor a prefix and `*`. */
export function namesToOpen(given: readonly string[]): (string | { prefix: string })[] | null {
  const out = given.map((g) => {
    const name = g.endsWith("*") ? g.slice(0, -1) : g;
    if (!/^[a-z0-9_-]{1,64}$/.test(name)) return null;
    return g.endsWith("*") ? { prefix: name } : name;
  });
  return out.some((x) => x === null) ? null : (out as (string | { prefix: string })[]);
}

const WRONG =
  "  another code, or a computer they do not know: somebody else may have used their pairing code. Do not confirm, and tell this hub's administrator";

/** The computers of a page: each by the name it gave itself, its check code, and when it came in. */
export function computersToAskOf(
  devices: readonly { name?: unknown; check_code: string; joined?: unknown }[],
): string[] {
  return [
    ...devices.flatMap((d) => [
      ...nameLines("device name", d.name),
      `  its check code: ${visible(d.check_code)}, joined at ${personTime(d.joined)}`,
    ]),
    WRONG,
  ];
}

export const waitingOpenings = (s: { openings?: unknown }): WaitingOpening[] =>
  Array.isArray(s.openings) ? (s.openings as WaitingOpening[]) : [];

/** What status, doctor and the notice say of one that waits. */
export function waitingOpeningLine(o: WaitingOpening): string {
  if (o.role === "invited") {
    return `${o.line}: ${o.user} still has to confirm which computer is yours; until then your seats and theirs cannot write to each other`;
  }
  return acceptedWaits(o.line, o.user, o.devices ?? [], o.until);
}

export function acceptedWaits(
  line: string,
  user: string,
  devices: readonly { device_name: string; check_code: string }[],
  until: number | undefined,
): string {
  const on = devices.map((d) => `${quoted(d.device_name)} (check code ${visible(d.check_code)})`);
  const ask =
    on.length === 0
      ? "confirm whose computer it is"
      : `ask them whether ${on.length === 1 ? "it is" : "they are"} theirs, then`;
  const end = until === undefined ? "" : `; after ${personTime(until / 1000)} it is not opened`;
  return `${user} accepted ${line}${on.length === 0 ? "" : `, on ${on.join(", ")}`}: ${ask}: batolin invite open ${line} --to ${user.replace(/^lan:/, "")}. Until then, no message passes${end}`;
}
