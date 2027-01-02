import * as catalogue from "../../src/cli/words/hub-move.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "hub handover": ["commands/hub-handover.ts"],
    "hub accept": ["commands/hub.ts"],
  },
  stays: [
    // Only a session is told so, which reads English.
    /^\$\{what\} is for an operator: /,
    // A command line to type.
    /^batolin [a-z -]+ --lan \$\{host\}/,
    // A fault of ours, for the log: never what a person did.
    /^cloud\.propose gave no proposal id$/,
  ],
};
