// `batolin hook claude-code <Event>`: the Claude Code hook (4.11), as the hook settings run it
// (launch.ts, hook/command.ts). It prints the context text, if any, and nothing else; it never
// fails, never changes the exit code from 0, never starts the local process, and its time budget
// counts from this process's start (hook/run.ts).

import { performance } from "node:perf_hooks";
import { hintCommand, selfCommand } from "../../adapters/claude-code/hook/output.ts";
import { runHook } from "../../adapters/claude-code/hook/run.ts";
import { clientExchange } from "../../adapters/claude-code/wire.ts";
import { checkHome, isDisabled, resolveEndpoint } from "../../home.ts";
import { onPath } from "../../path-lookup.ts";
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
    // 4.13 uninstall: with the disabled mark the hook says nothing and succeeds, so the host
    // does not show a failing hook every turn (also while doctor has the local process up). The
    // data directory is looked into only once it passes the checks of 4.2; whatever fails here,
    // the hook still exits 0.
    try {
      const home = resolveEndpoint(ctx.env).home;
      if (home !== null && isDisabled(checkHome(home).path)) return 0;
    } catch {
      // Not a data directory that passes the checks: the hook goes on as without the mark.
    }
    const out = await runHook({
      event: positionals.at(-1) ?? "",
      stdin: ctx.stdin,
      env: ctx.env,
      pid: process.pid,
      startedAt: performance.timeOrigin,
      elapsedMs: () => performance.now(),
      exchange: clientExchange({ env: ctx.env }),
      // The batolin a session can run: on its PATH, or the one running this hook (the shim).
      command: hintCommand(
        onPath("batolin", ctx.env["PATH"]),
        selfCommand(ctx.env, process.execPath, process.argv[1] ?? ""),
      ),
    });
    if (out !== "") ctx.stdout.write(out);
    return 0;
  },
};
