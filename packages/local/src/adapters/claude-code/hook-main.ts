// Entry point of the Claude Code hook: what the hook settings' command runs until the CLI exists
// (step 2), as `node <this file> hook claude-code <Event>`. Prints the context text, if any, and
// always exits 0: a hook must never affect the session (hook/run.ts).

import { performance } from "node:perf_hooks";
import { runHook } from "./hook/run.ts";
import { clientExchange } from "./wire.ts";

process.stdout.on("error", () => {});
process.stderr.on("error", () => {});

let out = "";
try {
  out = await runHook({
    event: process.argv.at(-1) ?? "",
    stdin: process.stdin,
    env: process.env,
    pid: process.pid,
    startedAt: performance.timeOrigin,
    elapsedMs: () => performance.now(),
    exchange: clientExchange({ env: process.env }),
  });
} catch {
  out = "";
}
if (out === "") process.exit(0);
process.stdout.write(out, () => process.exit(0));
