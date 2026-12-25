// The sessions that joined a seat, are open, and are not that seat (4.2, 4.14 local.status
// `joins_refused`), as status and doctor say it to a person: why, and what to do.

import type { JoinRefused } from "../local/joined-sessions.ts";
import { inCurly } from "../names.ts";
import { allSeen, seen } from "../seen.ts";
import { quoteWord } from "../ui/shell.ts";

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
export function joinRefusedLine(r: JoinRefused, holder: string | null = null): string {
  const { session_id: id, name, line, seat, reason } = r;
  const who = `the ${seen(r.host)} session ${name === null ? seen(id) : inCurly(name)}`;
  const at = `${seen(line)}:${seen(seat)}`;
  const give = allSeen(`${id}${line}${seat}`)
    ? `batolin seat rebind ${seat} ${quoteWord(id)} --line ${line}`
    : "batolin seat rebind";
  const again = `to give it the seat again: ${give}`;
  switch (reason as string) {
    case "superseded":
      return `${who} is ${at} no more: ${
        holder === null ? "another session" : inCurly(holder)
      } took the seat while it was closed; to have it back: batolin join ${at} in it, once the other is closed or to wait for that, or at once: ${give}`;
    case "rebound":
      return `${who} is not ${at}: the seat was given to another session (seat rebind); to have it back: batolin join ${at} in it, or ${give}`;
    case "left":
      return `${who} is not ${at}: it left the seat itself (batolin leave); batolin join ${at} in it, or a new name, brings it back`;
    case "admin":
      return `${who} is not ${at} again by itself, a seat with management rights; ${again}`;
    case "line_missing":
      return `${who} is not ${at} again: the line ${seen(line)} is not on this computer any more`;
    case "not_allowed":
      return `${who} is not ${at} again: the line's rules, or this computer's configuration, do not allow it (batolin rules show --line ${seen(line)}, batolin doctor)`;
    case "name_taken":
      return `${who} is not ${at} again: another computer on the line has that seat`;
    case "offline":
      return `${who} is not ${at} again yet: the line is on a hub or cloud that is not reached, where the seat has to be registered; tried again once it is`;
    default:
      return `${who} is not ${at} again, for a reason this command does not know (update batolin)`;
  }
}
