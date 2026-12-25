// The sessions named like a seat that are none (4.14 local.status `unclaimed_names`), as status
// says it to a person: why, and what to do.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { UnclaimedName } from "../local/adapters.ts";
import { inCurly } from "../names.ts";
import { seen } from "../seen.ts";

/** Of local.status, whatever batolin it is of: what is not of the shape is left out. */
export function unclaimedNames(local: { unclaimed_names?: unknown }): UnclaimedName[] {
  if (!Array.isArray(local.unclaimed_names)) return [];
  return local.unclaimed_names.filter(
    (u): u is UnclaimedName =>
      typeof u === "object" &&
      u !== null &&
      ["host", "session_id", "name", "reason"].every((k) => typeof u[k] === "string"),
  );
}

/** One line of it; the name is a person's words, shown plain. */
export function unclaimedNameLine({ host, name, reason }: UnclaimedName): string {
  const who = `the ${seen(host)} session ${inCurly(name)} is no seat`;
  const line = name.slice(0, name.indexOf(":"));
  switch (reason as string) {
    case "bad_name": {
      const lower = name.toLowerCase();
      const fits = lower.split(":").every((p) => isName(p));
      return `${who}: a line's and a seat's name are lowercase letters, digits, "-" and "_"; rename it${
        fits ? `, to ${lower} for example` : ""
      }, or have it run batolin join <line>:<name>`;
    }
    case "not_allowed":
      return `${who}: the line's rules, or this computer's configuration, do not allow it (batolin rules show --line ${seen(line)}, batolin doctor)`;
    case "line_removed":
      return `${who}: the line ${seen(line)} was removed from this computer, and a name alone does not make it again (batolin line init ${seen(line)} does)`;
    case "no_tool":
      return `${who}: its mode has no batolin tool (dsh's Chat mode has none), so it could not answer; open a session in Standard mode`;
    case "name_taken":
      return `${who}: another computer on the line has that seat`;
    case "offline":
      return `${who} yet: the line is on a hub or cloud that is not reached, where the seat has to be registered; tried again once it is`;
    default:
      return `${who}, for a reason this command does not know (update batolin)`;
  }
}
