// Why a seat's session is sent nothing, or cannot answer (4.14 `reply_blocked`), in words: each
// reason has its own, with what can be done.
import { seen } from "../seen.ts";

/** In a seat's note (batolin status). */
export function blockedNote(reason: string): string {
  if (reason === "no_tool") return "cannot answer: its mode has no batolin tool; messages wait";
  return `cannot answer (${seen(reason)})`;
}

/** For doctor: what it is, and what to do. */
export function blockedFinding(reason: string): string {
  if (reason === "no_tool") {
    return "the mode of its dsh session has no batolin tool (dsh's Chat mode has none): it cannot answer, so its messages wait; open a session in Standard mode and have it join this seat, which it can once this one has been so for 3 minutes";
  }
  return `its session cannot answer, for a reason this command does not know (${seen(reason)}): update batolin`;
}
