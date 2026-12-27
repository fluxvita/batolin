// A code an administrator gave a person (a pairing code, a reset code), as a command is given it:
// `-` for asked for, not echoed, so that it does not stay in the shell's history.

import { AbortedError } from "../client.ts";
import { type CommandContext, UsageError } from "./command.ts";
import { inTerminal } from "./confirming.ts";
import { readSecret, type Terminal } from "./picker.ts";

/** `given`, or for `-` what is typed at `asked` in a terminal, else the whole standard input. */
export async function secretCodeGiven(
  ctx: CommandContext,
  given: string,
  o: { asked: string; notHidden: string },
): Promise<string> {
  if (given !== "-") return given;
  if (!inTerminal(ctx)) return ctx.readStdin();
  const term = { input: ctx.stdin as Terminal["input"], output: ctx.stdout, signal: ctx.signal };
  const r = await readSecret(term, o.asked);
  if (r === null || r === "interrupted" || r === "eof") {
    throw new AbortedError("a code's prompt", ctx.signal.reason);
  }
  if (r === "no_raw") throw new UsageError(o.notHidden);
  return r;
}
