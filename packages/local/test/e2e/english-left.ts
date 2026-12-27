// English left on a page said in Chinese (0054), for the tests that walk through several commands.
// A sentence at a time, the samples in test/fixtures have each beside its English.

import { COMMAND_NAMES } from "../../src/cli/command-names.ts";

const NAMES = [...COMMAND_NAMES].sort((a, b) => b.length - a.length).join("|");
/**
 * What is no sentence of ours: a command by its name with its options, what stands for their values
 * and an address, not the words that go on after it; a path; the line that is in English on
 * purpose.
 */
const NOT_OURS: readonly RegExp[] = [
  new RegExp(
    `\\b(?:batolin|btl) (?:${NAMES})(?![\\w-])` +
      "(?: (?:--[a-z][a-z-]*|[<[][^>\\]]*[>\\]]+|[\\d.:]+))*",
    "g",
  ),
  /(?:~|\/)[\w.@/-]+/g,
  /English: .*/g,
];

/**
 * Four words in a row, which no name or term here has. Three or fewer ("nothing was sent") are not
 * seen by this.
 */
export const englishLeft = (page: string): string[] =>
  page.split("\n").flatMap((l) => {
    const rest = NOT_OURS.reduce((text, r) => text.replace(r, "·"), l);
    return /[A-Za-z][a-z']+(?: [A-Za-z][a-z']+){3,}/.exec(rest)?.[0] ?? [];
  });
