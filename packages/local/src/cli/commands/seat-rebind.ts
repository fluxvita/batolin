// `batolin seat rebind <seat> <session>` (4.2, 4.13; 4.14 seat.rebind): an operator gives a seat
// to another host session on this device, named by its session id or, as a number, by its
// process id. Only an operator may; the local process refuses a session (4.13).

import { type Command, EXIT, UsageError } from "../command.ts";

export const seatRebind: Command = {
  name: "seat rebind",
  summary: "give a seat to another host session on this device, by process id or session id",
  usage:
    "batolin seat rebind <seat> <session id | process id> [--line <line>]   (a session id works only for a session an adapter lists)",
  async run(ctx, { positionals }) {
    if (positionals.length !== 2)
      throw new UsageError("give a seat and a session id or process id");
    const [seat, session] = positionals as [string, string];
    // A number names a process: a session the host does not list can only be named so (4.14).
    const byPid = /^[0-9]+$/.test(session);
    const client = await ctx.connect();
    const r = await client.request(
      "seat.rebind",
      { seat, ...(byPid ? { pid: Number(session) } : { session_id: session }) },
      { signal: ctx.signal },
    );
    ctx.emit(r, () => `rebound ${seat} to ${byPid ? `process ${session}` : `session ${session}`}`);
    return EXIT.ok;
  },
};
