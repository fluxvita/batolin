import * as catalogue from "../../src/cli/words/device-join.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "device join": [
      "commands/device-join.ts",
      "../cloud/join.ts",
      "../cloud/lan-join.ts",
      "../cloud/pair-join.ts",
      "secret-code-asked.ts",
      "../cloud/own-hub.ts",
      "own-lines.ts",
    ],
  },
  stays: [
    // Only a session is told so, which reads English.
    /^batolin device join is for operators: /,
    // What was cut short, for the log: a person is told that it was interrupted.
    /^waiting for the confirmation$/,
  ],
};
