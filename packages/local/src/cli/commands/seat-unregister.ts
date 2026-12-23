// `batolin seat unregister <seat>` (4.13, 4.14 seat.unregister, as of !208, !217): an operator
// unregisters a seat registered on its line; a seat, run in its own session, only itself. The
// line is chosen as every command chooses it (4.13).

import { type Command, EXIT, UsageError } from "../command.ts";
import { visible } from "../picker.ts";

export const seatUnregister: Command = {
  name: "seat unregister",
  summary: "unregister a registered seat: its credential, subscriptions and queue go",
  usage: "batolin seat unregister <seat> [--line <line>]",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one seat");
    const seat = positionals[0] as string;
    const client = await ctx.connect();
    const r = (await client.request("seat.unregister", { seat })) as {
      taken_by?: { session_name: string | null } | null;
    };
    const by = r.taken_by;
    ctx.emit(r, () =>
      by == null
        ? `unregistered seat ${seat}`
        : `unregistered seat ${seat}; ${
            by.session_name === null ? "a session" : `“${visible(by.session_name)}”`
          } was waiting for it, and is that seat now`,
    );
    return EXIT.ok;
  },
};
