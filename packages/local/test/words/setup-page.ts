import * as catalogue from "../../src/cli/words/setup-page.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: { "setup passkey rm": ["commands/setup-passkey.ts"] },
  stays: [
    // Of how it was called; and what only a session is told, which reads English.
    /^setup passkey rm (?:takes no arguments|needs --yes when )/,
    /^a session does not do this: run batolin setup passkey rm /,
  ],
};
