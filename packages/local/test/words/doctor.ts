import * as catalogue from "../../src/cli/words/doctor.ts";
import type { Words } from "../words-list.ts";

export const words: Words = {
  catalogue,
  saidBy: {
    doctor: [
      "commands/doctor.ts",
      "commands/doctor-probe.ts",
      "doctor-accounts.ts",
      "doctor-connections.ts",
      "doctor-lan.ts",
      "doctor-trust.ts",
      "hook-check.ts",
      "loaded-plugins.ts",
    ],
  },
  stays: [
    // Only a session is told so, which reads English.
    /^doctor --probe is for operators, not sessions$/,
    // Names in the code, never shown as they are; and what a command has in place of an address.
    /^the (?:hub|cloud)$/,
    /^<hub address>$/,
    // A command line to type.
    /^batolin account add --host \$\{/,
  ],
  // A host's own word, or none in Chinese.
  asTheyAre: ["plugin_profile", "plugin_home", "where_waits"],
};
