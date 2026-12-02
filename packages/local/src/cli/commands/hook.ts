// `batolin hook claude-code <Event>`: the Claude Code hook (4.11), as the hook settings run it
// (launch.ts, hook/command.ts). It prints the context text, if any, and nothing else; it never
// fails, never changes the exit code from 0, never starts the local process, and its time budget
// counts from this process's start (hook/run.ts).

import { performance } from "node:perf_hooks";
import { runHook } from "../../adapters/claude-code/hook/run.ts";
import { clientExchange } from "../../adapters/claude-code/wire.ts";
import type { Command } from "../command.ts";

export const hookClaudeCode: Command = {
  name: "hook claude-code",
  summary: "run the Claude Code hook for an event (the hook settings run this)",
  usage: "batolin hook claude-code <Event>",
  quiet: true,
  async run(ctx, { positionals }) {
    // A closed pipe (the host stopped reading) must not turn into a crash and a nonzero exit.
    ctx.stdout.on("error", () => {});
    ctx.stderr.on("error", () => {});
    const out = await runHook({
      event: positionals.at(-1) ?? "",
      stdin: ctx.stdin,
      env: ctx.env,
      pid: process.pid,
      startedAt: performance.timeOrigin,
      elapsedMs: () => performance.now(),
      exchange: clientExchange({ env: ctx.env }),
    });
    if (out !== "") ctx.stdout.write(out);
    return 0;
  },
};
