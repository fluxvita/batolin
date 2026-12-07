// `batolin seat register <name>` (4.1, 4.2; 4.14 seat.register): an operator registers a seat
// to send from, and gets its credential once.

import { type Command, EXIT, UsageError } from "../command.ts";

export const seatRegister: Command = {
  name: "seat register",
  summary: "register a seat and show its credential (shown only once)",
  usage: "batolin seat register <name> [--line <line>]",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one name");
    const client = await ctx.connect();
    const r = (await client.request("seat.register", { name: positionals[0] })) as {
      seat: string;
      instance: string;
      credential?: string;
    };
    ctx.emit(r, () =>
      [
        `seat: ${r.seat}`,
        `instance: ${r.instance}`,
        ...(r.credential ? [`credential: ${r.credential}`] : []),
        // 4.13 "会话怎么知道 batolin": one fixed line pointing at the guide, with only the seat's
        // name put in (4.6); --json stays seat.register's result as it is.
        `see \`batolin guide\` for how seat ${r.seat} works with batolin`,
      ].join("\n"),
    );
    if (r.credential) {
      ctx.stderr.write(
        "batolin: keep the credential: it is shown only this once; pass it as BATOLIN_CREDENTIAL\n",
      );
    }
    return EXIT.ok;
  },
};
