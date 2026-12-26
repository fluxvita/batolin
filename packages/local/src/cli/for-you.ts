// What the seats wrote to the person here (4.13, decision 0055), on the command line: how many are
// not read or wait for an answer, before the seats in batolin status; and noted as read once it was
// printed at a terminal, for who does not open the page.

import type { Client } from "../client.ts";
import type { CommandContext } from "./command.ts";
import type { Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

/**
 * Said before the seats; null for nothing to say, or what is no count of theirs. Numbers alone: a
 * person often gives this output to a session, which is not to learn from it who wrote or what.
 */
export function forYouLine(value: unknown, language: Language = "en"): string | null {
  const say = sharedWords(language);
  const { unread, questions } = (value ?? {}) as { unread?: unknown; questions?: unknown };
  const count = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0);
  const [n, q] = [count(unread), count(questions)];
  if (n === 0) return q === 0 ? null : say("for_you_waits", { n: q });
  if (q === 0) return say("for_you", { n });
  return q === 1
    ? say("for_you_one_waits", { n })
    : say("for_you_some_wait", { n, questions: String(q) });
}

/** Messages one person.mark takes at most (4.14). */
const AT_ONCE = 100;

/**
 * `shown` were printed: those the seats wrote to the person are read now, when it is a person who
 * sees them (their own command, at a terminal). A batolin that knows no such note is left alone.
 */
export async function noteRead(
  ctx: Pick<CommandContext, "json" | "stdout" | "signal">,
  client: Pick<Client, "caller" | "request">,
  shown: readonly { id: string; subject: string; from?: { kind?: string } | undefined }[],
): Promise<void> {
  if (client.caller.kind !== "operator" || ctx.json) return;
  if ((ctx.stdout as { isTTY?: boolean }).isTTY !== true) return;
  const ids = shown
    .filter((m) => m.subject.startsWith("person.") && m.from?.kind === "seat")
    .map((m) => m.id);
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    try {
      const p = { message_ids: ids.slice(i, i + AT_ONCE), as: "read" };
      await client.request("person.mark", p, { signal: ctx.signal });
    } catch {
      return;
    }
  }
}
