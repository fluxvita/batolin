// `batolin seat unregister <seat>` (4.13, 4.14 seat.unregister, as of !208, !217): an operator
// unregisters a seat registered on its line; a seat, run in its own session, only itself. The
// line is chosen as every command chooses it (4.13).

import { inCurly } from "../../names.ts";
import { type Command, EXIT, UsageError } from "../command.ts";

export const seatUnregister: Command = {
  name: "seat unregister",
  summary:
    "remove a registered seat for good: the messages that wait for it are dropped. To only free it for another session, have its session run batolin leave",
  usage: "batolin seat unregister <seat> [--line <line>]",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one seat");
    const seat = positionals[0] as string;
    const client = await ctx.connect();
    const r = (await client.request("seat.unregister", { seat })) as {
      taken_by?: { session_name: string | null } | null;
      /** The session that was it, open or closed (an older batolin says none, or only a listed one). */
      session?: { host: string; session_name: string | null } | null;
    };
    const by = r.taken_by;
    const its = r.session;
    const line = "line" in client.caller ? client.caller.line : "default";
    const named = (name: string | null) => (name === null ? "" : ` ${inCurly(name)}`);
    ctx.emit(r, () =>
      [
        `unregistered seat ${seat}`,
        ...(by == null
          ? []
          : [
              `${by.session_name === null ? "a session" : inCurly(by.session_name)} was waiting for it, and is that seat now`,
            ]),
        ...(its == null
          ? []
          : [
              // Of one named otherwise its name says nothing of a seat.
              `its session${named(its.session_name)} is no seat any more${its.session_name === `${line}:${seat}` ? ", and its name does not make it one again" : ""}`,
            ]),
      ]
        .join("; ")
        // With another there now, joining would be to wait for it.
        .concat(
          its != null && by == null
            ? `. To have it back as ${seat}, run in it: batolin join ${line}:${seat}`
            : "",
          its != null && its.session_name === `${line}:${seat}` ? `. ${rename(its.host)}` : "",
        ),
    );
    return EXIT.ok;
  },
};

/** It looks like the seat still: how to tell the two apart. */
const rename = (host: string): string =>
  host === "claude-code"
    ? "It keeps its name: rename it to tell the two apart (/rename in Claude Code)"
    : "It keeps its name: give it another title there to tell the two apart";
