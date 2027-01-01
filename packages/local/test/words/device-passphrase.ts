import * as catalogue from "../../src/cli/words/device-passphrase.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "device passphrase": ["commands/device-passphrase.ts"] },
  stays: [
    // Only a session is told so, which reads English.
    /^batolin device passphrase is for operators: /,
  ],
};
