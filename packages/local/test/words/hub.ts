import * as catalogue from "../../src/cli/words/hub.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "hub start": ["commands/hub.ts"],
    "hub status": ["commands/hub.ts"],
    "hub stop": ["commands/hub.ts"],
    // A code for another person: commands/hub-user.ts, with hub user add.
    "hub user reset": ["commands/hub.ts"],
  },
  englishStill: {
    "commands/hub.ts": [
      "hubAccept",
      "sayLeftBehind",
      "GONE_CONSEQUENCE",
      "STILL_PAUSED",
      "abandon",
      "handoverToMe",
    ],
  },
  stays: [
    // Only a session is told so, which reads English.
    /^\$\{what\} is for an operator: /,
    // A command line to type.
    /^batolin [a-z -]+ --lan \$\{host\}/,
  ],
};
