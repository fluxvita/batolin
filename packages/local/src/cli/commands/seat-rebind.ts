// `batolin seat rebind <seat> <session>` (4.2, 4.13; 4.14 seat.rebind): an operator gives a seat
// to another host session on this device, named by its session id or, as a number, by its
// process id. Only an operator may; the local process refuses a session (4.13). A seat never
// registered is made only when that is said (--create, or yes when asked in a terminal): a name
// mistyped would be one more seat, unnoticed.

import { RequestError } from "../../client.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { inTerminal } from "../confirming.ts";
import { type Terminal, typeLine } from "../picker.ts";

export const seatRebind: Command = {
  name: "seat rebind",
  summary: "give a seat to another host session on this device, by process id or session id",
  usage:
    "batolin seat rebind <seat> <session id | process id> [--create] [--line <line>]   (a session id works only for a session an adapter lists)",
  options: { create: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 2)
      throw new UsageError("give a seat and a session id or process id");
    const [seat, session] = positionals as [string, string];
    // A number names a process: a session the host does not list can only be named so (4.14).
    const byPid = /^[0-9]+$/.test(session);
    const client = await ctx.connect();
    const rebind = (create: boolean) =>
      client.request(
        "seat.rebind",
        {
          seat,
          ...(byPid ? { pid: Number(session) } : { session_id: session }),
          ...(create ? { create: true } : {}),
        },
        { signal: ctx.signal },
      );
    let r: unknown;
    try {
      r = await rebind(values["create"] === true);
    } catch (err) {
      // not_found is also a session's: only a seat's is one to make.
      const noSeat =
        err instanceof RequestError && err.code === "not_found" && /^no seat /.test(err.message);
      if (!noSeat || values["create"] === true) throw err;
      if (!inTerminal(ctx)) {
        throw new RequestError({
          code: "not_found",
          message: `${err.message}: --create makes it, a new seat`,
        });
      }
      const term: Terminal = {
        input: ctx.stdin as Terminal["input"],
        output: ctx.stdout,
        signal: ctx.signal,
      };
      const answer = await typeLine(term, `There is no seat ${seat}. Make it? [y/N] `);
      if (typeof answer !== "string" || !/^y(es)?$/i.test(answer)) throw err;
      r = await rebind(true);
    }
    ctx.emit(r, () => `rebound ${seat} to ${byPid ? `process ${session}` : `session ${session}`}`);
    return EXIT.ok;
  },
};
