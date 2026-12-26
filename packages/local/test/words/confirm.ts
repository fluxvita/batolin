import * as catalogue from "../../src/cli/words/confirm.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    confirm: [
      "commands/confirm.ts",
      "confirm-page.ts",
      "confirming.ts",
      "invite-page.ts",
      "opened.ts",
      "user-remove-page.ts",
    ],
  },
  // What hub user remove says.
  englishStill: { "user-remove-page.ts": ["removedText"] },
  stays: [
    // Only a session is told so, which reads English.
    /^\$\{command\} is for operators: /,
    // The error's own English: said by its key (cli/passphrase.ts keyTrouble).
    /^this device's confirm key is gone$/,
  ],
};
