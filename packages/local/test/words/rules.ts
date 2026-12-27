import * as catalogue from "../../src/cli/words/rules.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "rules push": ["commands/rules.ts"] },
  englishStill: {
    "commands/rules.ts": [
      ...["formatProblems", "one", "rulesCheck", "rulesPull", "rulesShow", "rulesExplain"],
      ...["rulesForget", "ABSENT_MEANS", "absentMeans"],
    ],
  },
};
