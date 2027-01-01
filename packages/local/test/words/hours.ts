import * as catalogue from "../../src/cli/words/hours.ts";
import type { Words } from "../words-list.ts";

const said = ["commands/hours.ts"];
export const words: Words = {
  catalogue,
  saidBy: {
    hours: said,
    "hours closed": said,
    "hours clear": said,
    "hours close": said,
    "hours open": said,
    "hours normal": said,
  },
  asTheyAre: ["and", "on_days"],
  // A command line to type.
  stays: [/^batolin hours \$\{name\} \[--until /],
};
