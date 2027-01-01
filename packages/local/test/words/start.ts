import * as catalogue from "../../src/cli/words/start.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  // With its questions, and several computers.
  saidBy: {
    start: ["commands/start.ts", "commands/several.ts", "start-questions.ts", "allow-question.ts"],
  },
  stays: [
    // Said to a session, or where no person reads at a terminal.
    /^--several asks in a terminal, /,
    /^\$\{SEVERAL\} is for an operator: /,
    /^batolin start needs --yes when /,
    /^--no-copy is for a person: /,
    /^batolin was disabled on purpose /,
    /^this computer's hub is a person's: /,
    /^default line: \$\{line\} \(its rules file is written with its first seat\)$/,
    // Said in each language, on either page.
    /^(?:English|中文)[:：] ?batolin language (?:en|zh)$/,
    // Command lines to type.
    /^batolin account add (?:<directory>$|--host \$\{)/,
    /^batolin device lines add \$\{wanted\./,
    /^batolin device join --lan (?:\$\{visible\(address\)\} )?--pair -$/,
  ],
};
