import * as catalogue from "../../src/cli/words/uninstall.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { uninstall: ["commands/uninstall.ts"] },
  // A name in the code, never shown as it is.
  // A session is told in English, always.
  stays: [/^the hub$/, /^batolin uninstall is for operators, not sessions /],
};
