// batolin start's question whether sessions may run batolin's commands without Claude Code asking
// each time (4.13 step 2, decision record 0041): after the list of accounts and apart from it, once
// for each account, and No unless chosen.

import type { Terminal } from "./picker.ts";
import { checklist, chooseOne, visible } from "./picker.ts";

const BEFORE = [
  "",
  "Your sessions use batolin by running its commands (batolin send, batolin reply …). Claude Code asks you before each of them.",
  "",
];
const QUESTION = "Let sessions run batolin's commands without asking you?";
const NO = "No, keep asking (default)";
const AFTER = [
  "",
  "Yes helps when sessions work while you are away: with No, they stop at each command until you answer. With Yes, a session can also message other sessions and set them to work before you see it. Either is fine, and you can change it at any time: batolin account allow-batolin",
];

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
function yesText(asked: AllowAccount[], all: AllowAccount[]): string {
  if (asked.length === 1) return `Yes, in ${(asked[0] as AllowAccount).dir}`;
  if (asked.length === all.length) return `Yes, in all ${asked.length} accounts`;
  // The others: some allowed already, or No answered for them at an earlier start.
  return all.some((a) => a.answered && !a.allowed)
    ? `Yes, in the ${asked.length} accounts not asked about yet`
    : `Yes, in the ${asked.length} accounts not allowed yet`;
}

/**
 * Asks of the accounts neither allowed nor answered for; null when there is none. `ask`: a
 * question of one line, for a terminal without raw mode (null: the input ended).
 */
export async function askAllow(
  term: Terminal,
  all: AllowAccount[],
  ask: (question: string) => Promise<string | null>,
): Promise<AllowAnswer | null> {
  const asked = all.filter((a) => !a.allowed && !a.answered);
  if (asked.length === 0) return null;
  const dirs = asked.map((a) => a.dir);
  const yes = yesText(asked, all);
  term.output.write(`${BEFORE.join("\n")}\n`);
  const options = [NO, yes, ...(asked.length > 1 ? ["Choose accounts…"] : [])];
  const at = await chooseOne(term, QUESTION, options, AFTER);
  if (at === "interrupted") return "interrupted";
  if (at === "eof" || at === null) return "aborted";
  if (at === "no_raw") {
    term.output.write(`${AFTER.slice(1).join("\n")}\n`);
    const text = await ask(`${QUESTION} ${visible(yes)}? [y/N] `);
    if (text === null) return "aborted";
    return /^y(es)?$/i.test(text.trim()) ? { yes: dirs, no: [] } : { yes: [], no: dirs };
  }
  if (at === 0) return { yes: [], no: dirs };
  if (at === 1) return { yes: dirs, no: [] };
  const items = all.map((a) => ({
    label: a.allowed ? `${a.dir}  (allowed already)` : a.dir,
    selected: a.allowed,
    locked: a.allowed,
  }));
  const { ending } = await checklist(term, [{ title: QUESTION, items }], "None of them");
  if (ending === "interrupted") return "interrupted";
  if (ending !== "done" && ending !== "extra") return "aborted";
  const chosen = all.filter((a, i) => ending === "done" && !a.allowed && items[i]?.selected);
  const picked = chosen.map((a) => a.dir);
  return { yes: picked, no: dirs.filter((d) => !picked.includes(d)) };
}
