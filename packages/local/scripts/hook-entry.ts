// A stand-in for `batolin hook claude-code <Event>` until the CLI exists: runs runHook with the
// stand-in exchange and prints its output. Always exits 0.
//
//   node packages/local/scripts/hook-entry.ts hook claude-code <Event>

import { performance } from "node:perf_hooks";
import { runHook } from "../src/adapters/claude-code/hook/run.ts";
import { standinExchange } from "./hook-standin.ts";

const out = await runHook({
  event: process.argv.at(-1) ?? "",
  stdin: process.stdin,
  env: process.env,
  pid: process.pid,
  startedAt: performance.timeOrigin,
  elapsedMs: () => performance.now(),
  exchange: standinExchange(process.env["BATOLIN_SOCKET"]),
});
process.stdout.write(out, () => process.exit(0));
