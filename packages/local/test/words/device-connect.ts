import * as catalogue from "../../src/cli/words/device-connect.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "device connect": ["commands/device-connect.ts"] },
  // Which it is connected to, not a sentence.
  stays: [/^the hub$/],
};
