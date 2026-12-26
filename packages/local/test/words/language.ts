import * as catalogue from "../../src/cli/words/language.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { language: ["commands/language.ts"] },
  // Only a session is told so, which reads English.
  stays: [/^batolin language is for operators: /],
};
