// The sessions that joined a seat, are open, and are not that seat (4.2, 4.14 local.status
// `joins_refused`), as status and doctor say it to a person: why, and what to do.

import type { JoinRefused } from "../local/joined-sessions.ts";
import { inCurly, quoted } from "../names.ts";
import { allSeen, seen } from "../seen.ts";
import { quoteWord } from "../ui/shell.ts";
import { readWasSeat, wasSeatNote } from "./was-seat.ts";
import { type Language, ours } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

/** Of local.status, whatever batolin it is of: what is not of the shape is left out. */
export function joinsRefused(local: { joins_refused?: unknown }): JoinRefused[] {
  if (!Array.isArray(local.joins_refused)) return [];
  return local.joins_refused.filter(
    (r): r is JoinRefused =>
      typeof r === "object" &&
      r !== null &&
      ["host", "session_id", "line", "seat", "reason"].every((k) => typeof r[k] === "string"),
  );
}

/**
 * One line of it. `holder`: the name of the session that has the seat now, when known: other
 * people's and sessions' words, shown plain.
 */
export function joinRefusedLine(r: JoinRefused, holder: string | null, language: Language): string {
  const say = sharedWords(language);
  const { session_id: id, name, line, seat, reason } = r;
  const named = language === "zh" ? quoted : inCurly;
  const its = {
    who: say("session", { host: seen(r.host), name: name === null ? seen(id) : named(name) }),
    seat: `${seen(line)}:${seen(seat)}`,
  };
  // Named for it still: with what the local process says of the seat now.
  const was = readWasSeat(r);
  if (was !== null && (reason === "left" || reason === "unregistered")) {
    return say("was_named", { who: its.who, why: ours(wasSeatNote(was, language)) });
  }
  const command = allSeen(`${id}${line}${seat}`)
    ? `batolin seat rebind ${seat} ${quoteWord(id)} --line ${line}`
    : "batolin seat rebind";
  // A newer batolin's local process may give one this command does not know.
  switch (reason as string) {
    case "superseded":
      return say("join_superseded", {
        ...its,
        other: holder === null ? ours(say("another_session")) : named(holder),
        command,
      });
    case "rebound":
      return say("join_rebound", { ...its, command });
    case "admin":
      return say("join_admin", { ...its, command });
    case "line_missing":
      return say("join_line_missing", { ...its, line: seen(line) });
    case "not_allowed":
      return say("join_not_allowed", { ...its, line: seen(line) });
    case "name_taken":
      return say("join_name_taken", its);
    case "offline":
      return say("join_offline", its);
    default:
      return say("join_unknown", its);
  }
}
