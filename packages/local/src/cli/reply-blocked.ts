// Why a seat's session is sent nothing, or cannot answer (4.14 `reply_blocked`), in words: each
// reason has its own, with what can be done.

import { builtinSeatFacts } from "../local/seat-session.ts";
import { seen } from "../seen.ts";
import type { Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

/**
 * Why a session in its host's sandbox, which is sent messages, cannot reach batolin: each has why it
 * is so and what to do among the words (`why_…`, `fix_…`).
 */
const SANDBOX = [
  "declared",
  "collaborators",
  "line_pending",
  "platform",
  "socket_path",
  "socket_failed",
] as const;
const inSandbox = (reason: string) => SANDBOX.find((r) => r === reason);

/** Why a sandboxed session cannot answer; null for a reason that is none of those. */
export const sandboxWhy = (reason: string, language: Language): string | null => {
  const known = inSandbox(reason);
  return known === undefined ? null : sharedWords(language)(`why_${known}`);
};

/** Whether it passes by itself. */
export const blockPasses = (reason: string): boolean => reason === "line_pending";

/**
 * Of a seat whose session has batolin's tool and no sandbox (`seat_socket_for: tool`): it has no other
 * way there. The same reasons, but that a sandbox is not one.
 */
const byTool = (host: string | null) =>
  host !== null && builtinSeatFacts(host)?.seat_socket_for === "tool";

/** In a seat's note (batolin status). `host`: the seat's, where it is known. */
export function blockedNote(reason: string, language: Language, host: string | null): string {
  const say = sharedWords(language);
  if (reason === "no_tool") return say("note_no_tool");
  if (byTool(host) && inSandbox(reason) !== undefined) {
    const why = reason === "platform" ? say("why_tool_platform") : sandboxWhy(reason, language);
    return say("note_tool", { why: why ?? "" });
  }
  const why = sandboxWhy(reason, language);
  return why === null ? say("note_unknown", { reason: seen(reason) }) : say("note", { why });
}

/** For doctor: what it is, and what to do. `cause`: more on it, from the run log. */
export function blockedFinding(
  reason: string,
  cause: string | null,
  language: Language,
  host: string | null,
): string {
  const say = sharedWords(language);
  if (reason === "no_tool") return say("mute_no_tool");
  const known = inSandbox(reason);
  if (known === undefined) return say("mute_unknown", { reason: seen(reason) });
  const tool = byTool(host);
  const own = tool && known === "platform" ? "tool_platform" : known;
  const its = { why: say(`why_${own}`), fix: say(`fix_${own}`) };
  if (cause === null) return say(tool ? "mute_tool" : "mute", its);
  return say(tool ? "mute_tool_cause" : "mute_cause", { ...its, cause });
}
