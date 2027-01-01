import * as catalogue from "../../src/cli/words/invite-new.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "invite new": ["commands/invite-new.ts"],
    "invite cancel": ["commands/invite-new.ts"],
  },
  stays: [
    // Only a session is told so, which reads English.
    /^only a seat asks for an invitation, to its own line: /,
    /^\$\{name\} has an invitation from your user already, /,
    // A command line to type.
    /^batolin hub user add \$\{.*\} --line \$\{.*\}$/,
  ],
};
