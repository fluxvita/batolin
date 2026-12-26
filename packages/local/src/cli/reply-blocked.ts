// Why a seat's session is sent nothing, or cannot answer (4.14 `reply_blocked`), in words: each
// reason has its own, with what can be done.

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
export const sandboxWhy = (reason: string, language: Language = "en"): string | null => {
  const known = inSandbox(reason);
  return known === undefined ? null : sharedWords(language)(`why_${known}`);
};

/** Whether it passes by itself. */
export const blockPasses = (reason: string): boolean => reason === "line_pending";

/** In a seat's note (batolin status). */
export function blockedNote(reason: string, language: Language = "en"): string {
  const say = sharedWords(language);
  if (reason === "no_tool") return say("note_no_tool");
  const why = sandboxWhy(reason, language);
  return why === null ? say("note_unknown", { reason: seen(reason) }) : say("note", { why });
}

/** For doctor: what it is, and what to do. `cause`: more on it, from the run log. */
export function blockedFinding(
  reason: string,
  cause: string | null = null,
  language: Language = "en",
): string {
  const say = sharedWords(language);
  if (reason === "no_tool") return say("mute_no_tool");
  const known = inSandbox(reason);
  if (known === undefined) return say("mute_unknown", { reason: seen(reason) });
  const its = { why: say(`why_${known}`), fix: say(`fix_${known}`) };
  return cause === null ? say("mute", its) : say("mute_cause", { ...its, cause });
}
