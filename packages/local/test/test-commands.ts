// The commands as tests run them: `start` never reads this machine's processes (their account
// variables, 4.13 step 2), so a test neither depends on the sessions running here nor reads them.

import { type StartDeps, startCommand } from "../src/cli/commands/start.ts";
import { COMMANDS } from "../src/cli/main.ts";

/** start's process reading, replaced: no processes. */
export const NO_PROCESSES: StartDeps = {
  processes: async () => new Map(),
  readEnv: async () => null,
  // Nor the system's bin directories: only the test's own HOME and PATH are looked in.
  systemDirs: [],
};

/** COMMANDS with that start. */
export const TEST_COMMANDS = COMMANDS.map((c) =>
  c.name === "start" ? startCommand(NO_PROCESSES) : c,
);
