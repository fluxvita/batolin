// The command line as a test runs it on a real pseudo-terminal (pty.ts): main with this process's
// own standard input and output, and the tests' commands (no process of this computer looked at).

import { main } from "../src/cli/main.ts";
import { TEST_COMMANDS } from "./test-commands.ts";

// Ctrl-C at a question (not in raw mode) is the terminal's signal, as main.ts takes it.
const interrupted = new AbortController();
process.on("SIGINT", () => interrupted.abort("SIGINT"));

const code = await main(
  process.argv.slice(2),
  {
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    signal: interrupted.signal,
    inHostSession: async () => false,
  },
  TEST_COMMANDS,
);
process.exitCode = code;
