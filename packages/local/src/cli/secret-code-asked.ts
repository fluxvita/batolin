// A code an administrator gave a person (a pairing code, a reset code), as a command is given it:
// `-` for asked for, not echoed, so that it does not stay in the shell's history.

import { AbortedError } from "../client.ts";
import { type CommandContext, UsageError } from "./command.ts";
import { inTerminal } from "./confirming.ts";
import { readSecret, type Terminal } from "./picker.ts";

/** `given`, or for `-` what is typed at `prompt` in a terminal, else the whole standard input. */
export async function secretCodeGiven(
  ctx: CommandContext,
  given: string,
  o: { what: string; option: string },
): Promise<string> {
  if (given !== "-") return given;
  if (!inTerminal(ctx)) return ctx.readStdin();
  const term = { input: ctx.stdin as Terminal["input"], output: ctx.stdout, signal: ctx.signal };
  const r = await readSecret(term, `The ${o.what} (what you paste is not shown): `);
  if (r === null || r === "interrupted" || r === "eof") {
    throw new AbortedError(`the ${o.what}'s prompt`, ctx.signal.reason);
  }
  if (r === "no_raw") {
    throw new UsageError(
      `this terminal cannot hide what is typed: put the code in a file, and give that as standard input to ${o.option} - (with --passphrase-file)`,
    );
  }
  return r;
}
