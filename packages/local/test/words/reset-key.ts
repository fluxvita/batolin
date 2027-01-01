import * as catalogue from "../../src/cli/words/reset-key.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "device reset-key": ["commands/device-reset-key.ts"] },
  // A name in the code, never shown as it is.
  stays: [/^the hub$/],
};
