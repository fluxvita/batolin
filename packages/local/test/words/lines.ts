import * as catalogue from "../../src/cli/words/lines.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "device lines": ["commands/device-lines.ts", "cloud-lines.ts", "coming-along.ts"],
    "device lines add": [
      "commands/device-lines.ts",
      "cloud-lines.ts",
      "coming-along.ts",
      "own-lines.ts",
    ],
    "line share": ["commands/line-share.ts", "cloud-lines.ts", "proposal-wait.ts"],
  },
  englishStill: { "commands/device-lines.ts": ["deviceLinesRemove"] },
  stays: [
    // Names in the code, never shown as they are.
    /^the (?:hub|cloud)$/,
    // What was cut short, for the log: a person is told that it was interrupted.
    /^left pending: \$\{submitted\.proposal_id\}$/,
    // A command's name and usage, put together from its parts.
    /^(?:batolin )?device lines \$\{change\}/,
  ],
};
