import * as catalogue from "../../src/cli/words/next-step.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  // Of `join`, what a person's terminal is told; the rest is said to the session that runs it.
  saidBy: { join: ["next-step.ts"] },
};
