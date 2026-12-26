// `batolin language [zh|en|system]` (4.13 "终端里的语言", decision 0054): the language a person reads
// in the terminal, for every command from then on; for one command, BATOLIN_LANG. It is a person's:
// a session has no say in what they read.

import { RequestError } from "../../client.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { CHOICES, type Choice, chosenLanguage, keepLanguage } from "../language.ts";
import { isSession } from "../setup-run.ts";

const NAMES = { en: "English", zh: "Chinese" } as const;

export const language: Command = {
  name: "language",
  summary: "the language batolin speaks to you in the terminal: zh, en, or your system's",
  usage: "batolin language [zh|en|system]",
  async run(ctx, { positionals }) {
    if (positionals.length > 1) throw new UsageError("takes one language at most");
    const wanted = positionals[0];
    if (wanted !== undefined && !(CHOICES as readonly string[]).includes(wanted))
      throw new UsageError(`the language is one of ${CHOICES.join(", ")}`);
    if (await isSession(ctx, null)) {
      const message = "batolin language is for operators: run it in your own terminal";
      throw new RequestError({ code: "not_allowed", message });
    }
    const home = resolveHome(ctx.env);
    if (wanted !== undefined) keepLanguage(prepareHome(home).path, wanted as Choice);
    const { language, from } = chosenLanguage(ctx.env, home);
    ctx.emit({ language, from }, () => `${NAMES[language]} (${language}, from ${from})`);
    return EXIT.ok;
  },
};
