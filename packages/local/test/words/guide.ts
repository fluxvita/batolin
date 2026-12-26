import { GUIDE_PARTS } from "../../src/cli/guide-parts.ts";
import * as catalogue from "../../src/cli/words/guide.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  // Each host's page, beside its adapter.
  also: {
    "guide-host": {
      en: Object.fromEntries(Object.entries(GUIDE_PARTS).map(([h, p]) => [h, p.person.en])),
      zh: Object.fromEntries(Object.entries(GUIDE_PARTS).map(([h, p]) => [h, p.person.zh])),
    },
  },
  // Not commands/guide.ts: what is written there a session reads. Its two sentences for a person,
  // of a wrong command line, are held to by cli-guide-page.test.ts.
  saidBy: { guide: ["guide-page.ts", "guide-parts.ts"] },
  // At the end of the text a session reads.
  stays: [/^Some things differ from host to host\. /],
};
