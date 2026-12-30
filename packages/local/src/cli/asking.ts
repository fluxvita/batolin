// One question of a command's own (0049), drawn as batolin start draws its questions (look.ts).

import { AbortedError } from "../client.ts";
import type { CommandContext } from "./command.ts";
import { type Choice, type Question, Steps } from "./look.ts";
import type { Terminal } from "./picker.ts";
import { note } from "./window-lines.ts";
import type { Language } from "./words/catalogue.ts";
import { menuWords } from "./words/menu.ts";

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
  language: Language,
  /** Where it stands at first. */
  cursor = 0,
): Promise<number | null> {
  const o = { alone: true, cursor };
  const at = await new Steps(terminalOf(ctx), ctx.env, language).one(q, choices, o);
  return typeof at === "number" ? at : null;
}

/**
 * A yes or no question. Enter alone is `byDefault`; at the input's end it is a no. Ctrl-C ends the
 * command, as its signal does (AbortedError), rather than go on to its next question. Drawn on
 * standard error when standard output is not the terminal's, or is JSON. `before`: what helps to
 * answer, under the question; where no list can be drawn, above it.
 */
export const yesNoIn =
  (language: Language) =>
  async (
    ctx: CommandContext,
    question: string,
    byDefault = false,
    before: readonly string[] = [],
  ): Promise<boolean> => {
    const say = menuWords(language);
    const choices: Choice[] = [
      { label: say("yes"), word: "yes" },
      { label: say("no"), word: "no" },
    ];
    const at = await drawn(ctx, { title: question, before }, choices, {
      cursor: byDefault ? 0 : 1,
      otherwise: 1,
      language,
    });
    if (at !== "no_raw") return at === 0;
    for (const one of before) await note(ctx, one);
    // Answered with the same letters in every language (decision 0054, 3).
    const line = await readLine(ctx, `${question} ${byDefault ? "[Y/n]" : "[y/N]"} `, true);
    if (line === null) return false;
    return line === "" ? byDefault : /^y(es)?$/i.test(line);
  };

/** yesNo for a command that is not said in Chinese yet. */
export const yesNo = yesNoIn("en");

/**
 * `choices` drawn (Steps.one): an index, null at the input's end, or no_raw. Throws AbortedError
 * when given up.
 */
export async function drawn(
  ctx: CommandContext,
  q: Question,
  choices: readonly Choice[],
  o: { cursor?: number; otherwise?: number; language: Language },
): Promise<number | null | "no_raw"> {
  const term = terminalOf(ctx);
  if (typeof term.input.setRawMode !== "function") return "no_raw";
  const out = ctx.stdout as { isTTY?: boolean };
  const steps = new Steps(
    { ...term, output: ctx.json || out.isTTY !== true ? ctx.stderr : ctx.stdout },
    ctx.env,
    o.language,
  );
  steps.apart();
  const at = await steps.one(q, choices, { ...o, alone: true });
  if (at === "aborted" || at === "interrupted") {
    throw new AbortedError("the question", ctx.signal.reason);
  }
  return at === "eof" ? null : at;
}

/**
 * A line typed on the terminal after `question` (on stderr); null at the input's end, also of a
 * line not ended yet when `whole`.
 */
export async function readLine(
  ctx: CommandContext,
  question: string,
  whole = false,
): Promise<string | null> {
  ctx.stderr.write(question);
  // Interrupted already: that is not told again.
  if (ctx.signal.aborted) return null;
  return new Promise<string | null>((done) => {
    let text = "";
    const onData = (chunk: Buffer | string) => {
      text += chunk.toString();
      if (text.includes("\n")) finish(text.slice(0, text.indexOf("\n")));
    };
    const onEnd = () => finish(text === "" || whole ? null : text);
    const onAbort = () => finish(null);
    const finish = (a: string | null) => {
      ctx.stdin.off("data", onData);
      ctx.stdin.off("end", onEnd);
      ctx.signal.removeEventListener("abort", onAbort);
      ctx.stdin.pause();
      done(a === null ? null : a.trim());
    };
    ctx.stdin.on("data", onData);
    ctx.stdin.on("end", onEnd);
    ctx.signal.addEventListener("abort", onAbort, { once: true });
    ctx.stdin.resume();
  });
}
