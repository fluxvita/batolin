import * as catalogue from "../../src/cli/words/status.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  // Its --follow too. seat show and wait, in the same file, are English still.
  saidBy: {
    status: [
      "commands/status.ts",
      "line-words.ts",
      "ending-lines.ts",
      "for-you.ts",
      "joins-refused.ts",
      "reply-blocked.ts",
      "unclaimed-names.ts",
      "doctor-wildcard.ts",
      "../near-limit.ts",
    ],
  },
  englishStill: {
    // What send says.
    "../near-limit.ts": ["sentNotes"],
    "commands/status.ts": [
      "described",
      "showSeat",
      "usageText",
      "openText",
      "seatShow",
      "followSeat",
      "entryLine",
      "wait",
    ],
  },
  // A command line to type.
  stays: [/^batolin seat rebind \$\{seat\} /],
};
