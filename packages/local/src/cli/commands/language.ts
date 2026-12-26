// `batolin language [zh|en|system]` (4.13 "终端里的语言", decision 0054): the language a person reads
// in the terminal, for every command from then on; for one command, BATOLIN_LANG. It is a person's:
// a session has no say in what they read.

import { RequestError } from "../../client.ts";
import { prepareHome, resolveHome } from "../../home.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { CHOICES, type Choice, chosenLanguage, keepLanguage, LANGUAGE_FILE } from "../language.ts";
import { isSession } from "../setup-run.ts";
import { languageWords } from "../words/language.ts";

export const language: Command = {
  name: "language",
  summary: "the language batolin speaks to you in the terminal: zh, en, or your system's",
  usage: "batolin language [zh|en|system]",
  chinese: true,
  async run(ctx, { positionals }) {
    const say = languageWords(await ctx.language("stderr"));
    if (positionals.length > 1) throw new UsageError(say("one"));
    const wanted = positionals[0];
    if (wanted !== undefined && !(CHOICES as readonly string[]).includes(wanted))
      throw new UsageError(say("one_of", { choices: CHOICES.join(", ") }));
    if (await isSession(ctx, null)) {
      const message = "batolin language is for operators: run it in your own terminal";
      throw new RequestError({ code: "not_allowed", message });
    }
    const home = resolveHome(ctx.env);
    if (wanted !== undefined) keepLanguage(prepareHome(home).path, wanted as Choice);
    const { language, from } = chosenLanguage(ctx.env, home);
    // Asked only now: answered in the language just chosen.
    const answer = languageWords(await ctx.language("stdout"));
    ctx.emit({ language, from }, () =>
      from === LANGUAGE_FILE ? answer(`chosen_${language}`) : answer(`is_${language}`, { from }),
    );
    return EXIT.ok;
  },
};
