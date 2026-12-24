// One question of a command's own (0049), drawn as batolin start draws its questions (look.ts).

import type { CommandContext } from "./command.ts";
import { type Choice, type Question, Steps } from "./look.ts";
import type { Terminal } from "./picker.ts";

export const terminalOf = (ctx: CommandContext): Terminal => ({
  input: ctx.stdin as Terminal["input"],
  output: ctx.stdout,
  signal: ctx.signal,
});

/** One of `choices` by its index; null when none was chosen: given up, or no way to ask. */
export async function pickOne(
  ctx: CommandContext,
  q: Question,
  choices: readonly Choice[],
): Promise<number | null> {
  const at = await new Steps(terminalOf(ctx), ctx.env).one(q, choices);
  return typeof at === "number" ? at : null;
}

/** What a check code is, said once before the first one is to be compared (0049). */
export const CHECK_CODE =
  "A check code proves that the two computers are talking to each other, with nobody in between. Compare it on both screens; say yes only when all of it is the same.";
