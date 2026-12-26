import * as catalogue from "../../src/cli/words/confirm-key.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "device confirm-key reset": ["commands/device-confirm-key-reset.ts", "confirm-key-by-code.ts"],
  },
  stays: [
    // Only a session is told so, which reads English.
    /^batolin device confirm-key reset is for operators: /,
    // A command line to type.
    /^batolin hub user reset <name> --local --key \$\{\w+\}$/,
  ],
};
