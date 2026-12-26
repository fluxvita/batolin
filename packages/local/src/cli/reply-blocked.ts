// Why a seat's session is sent nothing, or cannot answer (4.14 `reply_blocked`), in words: each
// reason has its own, with what can be done.
import { builtinSeatFacts } from "../local/seat-session.ts";
import { seen } from "../seen.ts";

/** A session in its host's sandbox: it is sent messages, and cannot reach batolin. Why, and what to do. */
const SANDBOX: Readonly<Record<string, readonly [string, string]>> = {
  declared: [
    "its start.options.batolin_socket is deny",
    "take that out of config.json to let it answer",
  ],
  collaborators: [
    "other people take part in its line",
    'set start.options.batolin_socket to "allow" in config.json if its session, which can read your files, may send to them',
  ],
  line_pending: [
    "who takes part in its line is not known yet",
    "it can answer again once the line has been read from its cloud or hub",
  ],
  platform: [
    "its host's sandbox is let through on macOS only so far",
    "only start.permission_mode danger-full-access, which has no sandbox at all, lets it answer here",
  ],
  socket_path: [
    "the path of its endpoint would be longer than the system takes",
    "have batolin's data directory (BATOLIN_HOME) at a shorter path",
  ],
  socket_failed: [
    "its endpoint could not be made",
    "it is tried again when the seat is next started",
  ],
};

/** Why a sandboxed session cannot answer; null for a reason that is none of those. */
export const sandboxWhy = (reason: string): string | null =>
  Object.hasOwn(SANDBOX, reason) ? (SANDBOX[reason]?.[0] ?? null) : null;

/**
 * The same of a seat whose session has batolin's tool and no sandbox (`seat_socket_for: tool`): it
 * has no other way there. What differs; the rest is as above.
 */
const TOOL: Readonly<Record<string, readonly [string, string]>> = {
  platform: [
    "this system has no such endpoint",
    "have this seat on another computer, or of another host",
  ],
};
const ofTool = (host: string | null) =>
  host !== null && builtinSeatFacts(host)?.seat_socket_for === "tool";

/** Whether it passes by itself. */
export const blockPasses = (reason: string): boolean => reason === "line_pending";

/** In a seat's note (batolin status). `host`: the seat's, where it is known. */
export function blockedNote(reason: string, host: string | null = null): string {
  if (reason === "no_tool") return "cannot answer: its mode has no batolin tool; messages wait";
  const tool = ofTool(host);
  const why = (tool ? TOOL[reason]?.[0] : undefined) ?? sandboxWhy(reason);
  if (tool && why !== null) return `receives only: batolin's tool does not work for it: ${why}`;
  return why === null ? `cannot answer (${seen(reason)})` : `receives only, cannot answer: ${why}`;
}

/** For doctor: what it is, and what to do. `cause`: more on it, from the run log. */
export function blockedFinding(
  reason: string,
  cause: string | null = null,
  host: string | null = null,
): string {
  if (reason === "no_tool") {
    return "the mode of its dsh session has no batolin tool (dsh's Chat mode has none): it cannot answer, so its messages wait; open a session in Standard mode and have it join this seat, which it can once this one has been so for 3 minutes";
  }
  const tool = ofTool(host);
  const known =
    (tool ? TOOL[reason] : undefined) ??
    (Object.hasOwn(SANDBOX, reason) ? SANDBOX[reason] : undefined);
  if (known !== undefined) {
    const by = tool ? ", as batolin's tool does not work for it" : "";
    return `it receives messages and cannot answer them${by}: ${known[0]}${cause === null ? "" : ` (${cause})`}; ${known[1]}`;
  }
  return `its session cannot answer, for a reason this command does not know (${seen(reason)}): update batolin`;
}
