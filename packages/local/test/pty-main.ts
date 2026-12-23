// The command line as a test runs it on a real pseudo-terminal (pty.ts): main with this process's
// own standard input and output, and the tests' commands (no process of this computer looked at).

import { main } from "../src/cli/main.ts";
import { TEST_COMMANDS } from "./test-commands.ts";

const code = await main(
  process.argv.slice(2),
  {
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    inHostSession: async () => false,
  },
  TEST_COMMANDS,
);
process.exitCode = code;
