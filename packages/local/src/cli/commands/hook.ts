// `batolin hook claude-code <Event>`: the Claude Code hook (4.11), as the hook settings run it
// (launch.ts, hook/command.ts). It prints the context text, if any, and nothing else; it never
// fails, never changes the exit code from 0, never starts the local process, and its time budget
// counts from this process's start (hook/run.ts).

import { performance } from "node:perf_hooks";
import { nothingFor, runAntigravityHook } from "../../adapters/antigravity/hook.ts";
import { hintCommand, selfCommand } from "../../adapters/claude-code/hook/output.ts";
import { runHook, type WasSeatSaid } from "../../adapters/claude-code/hook/run.ts";
import { clientExchange } from "../../adapters/claude-code/wire.ts";
import { checkHome, isDisabled, resolveEndpoint, resolveHome } from "../../home.ts";
import { onPath } from "../../path-lookup.ts";
import type { Command, CommandContext } from "../command.ts";
import { chosenLanguage } from "../language.ts";
import { readWasSeat, wasSeatForPerson, wasSeatForSession, wasSeatInWindow } from "../was-seat.ts";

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
    const command = hintCommand(
      onPath("batolin", ctx.env["PATH"]),
      selfCommand(ctx.env, process.execPath, process.argv[1] ?? ""),
    );
    const out = await runHook({
      event: positionals.at(-1) ?? "",
      stdin: ctx.stdin,
      env: ctx.env,
      pid: process.pid,
      startedAt: performance.timeOrigin,
      elapsedMs: () => performance.now(),
      exchange: clientExchange({ env: ctx.env }),
      // The batolin a session can run: on its PATH, or the one running this hook (the shim).
      command,
      wasSeat: (value) => wasSeatSaid(ctx.env, value, command),
    });
    if (out !== "") ctx.stdout.write(out);
    return 0;
  },
};

/** What the hook says of `was_seat`: the person's part in the language they read in a terminal. */
export function wasSeatSaid(
  env: CommandContext["env"],
  value: unknown,
  command: string,
  now = Date.now(),
): WasSeatSaid | null {
  const was = readWasSeat(value);
  if (was === null) return null;
  if (was.asked_no_more) return "quiet";
  const { language } = chosenLanguage(env, resolveHome(env));
  return {
    person: wasSeatForPerson(was, language, now),
    session: wasSeatForSession(was, command, now),
    window: wasSeatInWindow(was, command, language, now),
  };
}

/**
 * `batolin hook antigravity <Event>`: the Antigravity hook (4.11), as batolin's plugin runs it.
 * Like the Claude Code hook it never fails, never changes the exit code from 0 and never starts
 * the local process; it always prints an explicit output, "nothing to do" included (4.11).
 */
export const hookAntigravity: Command = {
  name: "hook antigravity",
  summary: "run the Antigravity hook for an event (batolin's plugin runs this)",
  usage: "batolin hook antigravity <Event>",
  quiet: true,
  async run(ctx, { positionals }) {
    ctx.stdout.on("error", () => {});
    ctx.stderr.on("error", () => {});
    const event = positionals.at(-1) ?? "";
    // 4.13 uninstall: with the disabled mark the hook does nothing and succeeds.
    try {
      const home = resolveEndpoint(ctx.env).home;
      if (home !== null && isDisabled(checkHome(home).path)) {
        ctx.stdout.write(nothingFor(event));
        return 0;
      }
    } catch {
      // Not a data directory that passes the checks: the hook goes on as without the mark.
    }
    const command = hintCommand(
      onPath("batolin", ctx.env["PATH"]),
      selfCommand(ctx.env, process.execPath, process.argv[1] ?? ""),
    );
    const out = await runAntigravityHook({
      event,
      stdin: ctx.stdin,
      env: ctx.env,
      pid: process.pid,
      startedAt: performance.timeOrigin,
      elapsedMs: () => performance.now(),
      exchange: clientExchange({ env: ctx.env }),
      command,
      wasSeat: (value) => wasSeatSaid(ctx.env, value, command),
    });
    ctx.stdout.write(out);
    return 0;
  },
};
