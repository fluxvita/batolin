import * as catalogue from "../../src/cli/words/line-remove.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "line remove": ["commands/line-remove.ts", "cloud-lines.ts"],
  },
  englishStill: { "commands/line-remove.ts": ["lineKeep"] },
};
