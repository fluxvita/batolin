// batolin start's question whether sessions may run batolin's commands without Claude Code asking
// each time (4.13 step 2, decision record 0041): after the list of accounts and apart from it, once
// for each account, and No unless chosen.

import type { Choice, Question, Steps } from "./look.ts";
import { visible } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { type QuestionWords, questionWords } from "./words/start-questions.ts";

const questionIn = (say: QuestionWords): Question => ({
  title: say("allow"),
  before: [say("allow_why")],
  after: [say("allow_means"), say("allow_change")],
});

/** An account taken in, as the question has it. */
export interface AllowAccount {
  dir: string;
  /** Its settings allow them already. */
  allowed: boolean;
  /** No was answered for it before: not asked again. */
  answered: boolean;
}

/** Yes for which directories, No for which; or how the question ended without an answer. */
export type AllowAnswer = { yes: string[]; no: string[] } | "aborted" | "interrupted";

/** Yes, for those it is asked of, in words. */
function yesText(
  asked: AllowAccount[],
  all: AllowAccount[],
  say: QuestionWords,
): { yes: string; typed: string } {
  if (asked.length === 1) {
    const dir = (asked[0] as AllowAccount).dir;
    return { yes: say("allow_in", { dir }), typed: say("typed_in", { dir: visible(dir) }) };
  }
  const count = String(asked.length);
  const which =
    asked.length === all.length
      ? "all"
      : all.some((a) => a.answered && !a.allowed)
        ? "unasked"
        : "rest";
  return { yes: say(`allow_${which}`, { count }), typed: say(`typed_${which}`, { count }) };
}

/**
 * Asks of the accounts neither allowed nor answered for; null when there is none. `ask`: a
 * question of one line, for a terminal without raw mode (null: the input ended).
 */
export async function askAllow(
  steps: Steps,
  all: AllowAccount[],
  ask: (question: string) => Promise<string | null>,
  language: Language,
): Promise<AllowAnswer | null> {
  const asked = all.filter((a) => !a.allowed && !a.answered);
  if (asked.length === 0) return null;
  const dirs = asked.map((a) => a.dir);
  const say = questionWords(language);
  const question = questionIn(say);
  const { yes, typed } = yesText(asked, all, say);
  const choices: Choice[] = [{ label: say("allow_no"), hint: say("default") }, { label: yes }];
  if (asked.length > 1) choices.push({ label: say("allow_choose") });
  const at = await steps.one(question, choices);
  if (at === "interrupted") return "interrupted";
  if (at === "eof" || at === "aborted") return "aborted";
  if (at === "no_raw") {
    for (const line of [...(question.before ?? []), ...(question.after ?? [])]) steps.say(line);
    const text = await ask(typed);
    if (text === null) return "aborted";
    return /^y(es)?$/i.test(text.trim()) ? { yes: dirs, no: [] } : { yes: [], no: dirs };
  }
  if (at === 0) return { yes: [], no: dirs };
  if (at === 1) return { yes: dirs, no: [] };
  const items: Choice[] = all.map((a) => ({
    label: a.dir,
    selected: a.allowed,
    locked: a.allowed,
    ...(a.allowed ? { hint: say("allowed") } : {}),
  }));
  const { ending } = await steps.some({ title: say("allow_which") }, items, { none: say("none") });
  if (ending === "interrupted") return "interrupted";
  if (ending !== "done") return "aborted";
  const picked = all.filter((a, i) => !a.allowed && items[i]?.selected === true).map((a) => a.dir);
  return { yes: picked, no: dirs.filter((d) => !picked.includes(d)) };
}
