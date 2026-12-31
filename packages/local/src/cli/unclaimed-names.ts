// The sessions named like a seat that are none (4.14 local.status `unclaimed_names`), as status
// says it to a person: why, and what to do.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { UnclaimedName } from "../local/adapters.ts";
import { inCurly, quoted } from "../names.ts";
import { seen } from "../seen.ts";
import type { Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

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

/** Those a person has to do something about: not where names make no seats (doctor says it). */
export const namesToMend = (local: { unclaimed_names?: unknown }): UnclaimedName[] =>
  unclaimedNames(local).filter((u) => u.reason !== NOT_BY_NAME);

export const NOT_BY_NAME = "not_by_name";

/** One line of it; the name is a person's words, shown plain. */
export function unclaimedNameLine(
  { host, name, reason }: UnclaimedName,
  language: Language,
): string {
  const say = sharedWords(language);
  const named = language === "zh" ? quoted : inCurly;
  const its = { who: say("session", { host: seen(host), name: named(name) }) };
  const line = seen(name.slice(0, name.indexOf(":")));
  // A newer batolin's local process may give one this command does not know.
  switch (reason as string) {
    case "bad_name": {
      const example = name.toLowerCase();
      return example.split(":").every((p) => isName(p))
        ? say("name_bad_as", { ...its, example })
        : say("name_bad", its);
    }
    case "not_allowed":
      return say("name_not_allowed", { ...its, line });
    case "line_removed":
      return say("name_line_removed", { ...its, line });
    case "no_tool":
      return say("name_no_tool", its);
    case "name_taken":
      return say("name_taken", its);
    case "offline":
      return say("name_offline", its);
    default:
      return say("name_unknown", its);
  }
}
