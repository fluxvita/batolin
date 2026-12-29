import * as catalogue from "../../src/cli/words/colleague.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "hub user add": ["colleague-text.ts"] },
  // Command lines to type.
  stays: [
    /^\s*batolin device join --lan \$\{.*\} --pair -$/,
    /^batolin hub user add \$\{.*\} --line \$\{.*\}$/,
  ],
};
