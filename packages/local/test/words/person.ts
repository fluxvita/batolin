import * as catalogue from "../../src/cli/words/person.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    "collaborator rm": ["commands/collaborators.ts", "commands/invites.ts"],
    "line leave": ["commands/collaborators.ts", "commands/invites.ts"],
    "hub user add": ["commands/hub-user.ts", "user-remove-page.ts"],
    "hub user ls": ["commands/hub-user.ts"],
    "hub user remove": ["commands/hub-user.ts", "user-remove-page.ts"],
    "invite accept": ["commands/invites.ts"],
    "invite create": ["commands/collaborators.ts", "commands/invites.ts"],
    "invite decline": ["commands/invites.ts"],
    "invite ls": ["commands/invites.ts"],
    "invite open": ["commands/invites.ts"],
    "invite revoke": ["commands/invites.ts"],
  },
  englishStill: {
    "commands/collaborators.ts": ["collaboratorLs"],
  },
  stays: [
    // What was cut short, for the log: a person is told that it was interrupted.
    /^the question$/,
    // Command lines to type.
    /^batolin device join --lan \$\{.*\} --pair -$/,
    /^batolin device confirm-key reset --code -$/,
  ],
  // Two of a list; a column of names, called as everywhere.
  asTheyAre: ["and", "h_line"],
};
