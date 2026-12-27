import * as catalogue from "../../src/cli/words/hub-restore.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "hub restore": ["commands/hub-restore.ts"] },
  // An account's name and what follows it.
  asTheyAre: ["account_row"],
  // A command to type, in the row of those there are.
  stays: [/^batolin device revoke <device>$/],
};
