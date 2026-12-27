// A host's program that is not on this computer, said when a person takes the host in or declares a
// seat of it: what is declared stays so, and nothing of it starts until the program is found.

import type { Client } from "../client.ts";
import { type BuiltinState, missingCommand } from "../local/builtin-adapters.ts";
import type { CommandContext } from "./command.ts";

/** How long its adapter's start is waited for, after a change of the configuration. */
const LOOK_MS = 2_000;

/** Says so on standard error; nothing when it was found, or no adapter is to run. */
export async function sayProgramMissing(
  ctx: CommandContext,
  client: Client,
  host: string,
  seat: boolean,
): Promise<void> {
  const until = Date.now() + LOOK_MS;
  for (;;) {
    const { builtin_adapters: states = [] } = (await client.request(
      "local.status",
      {},
      { signal: ctx.signal },
    )) as { builtin_adapters?: BuiltinState[] };
    const command = missingCommand(host, states);
    if (command !== null) {
      ctx.stderr.write(
        `batolin: ${command} was not found on this computer: install it, then run batolin start in a terminal that has it${seat ? ". Until then messages for the seat wait" : ""}\n`,
      );
      return;
    }
    // Not looked for yet: the change was only just taken.
    if (states.some((s) => s.host === host && s.state !== "disabled") || Date.now() > until) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}
