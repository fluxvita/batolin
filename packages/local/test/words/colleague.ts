import * as catalogue from "../../src/cli/words/colleague.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "hub user add": ["colleague-text.ts"] },
  // The command to type, and what the text is made of.
  stays: [/^\s*batolin device join --lan \$\{.*\} --pair -$/],
};
