// `batolin listen [--off]` (4.13, decision 0050): run by a conversation of agy, in the background.
// It ends once there are messages for its seat; agy then starts a turn in the window it is open
// in, whose hook brings them in.

import { type Command, EXIT, UsageError } from "../command.ts";
import { listenHere, onlyAgy } from "../listening.ts";

export const listen: Command = {
  name: "listen",
  summary: "wait in this agy window for this conversation's messages (run it in the background)",
  usage: "batolin listen [--off]",
  options: { off: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    onlyAgy(ctx, "batolin listen");
    if (values["off"] !== true) return listenHere(ctx);
    const client = await ctx.connect();
    const s = await client.stream("seat.listen", { off: true }, () => {}, { signal: ctx.signal });
    ctx.emit(
      s.result,
      () =>
        "this conversation waits in its window no more: a message wakes it in an agy of its own again",
    );
    return EXIT.ok;
  },
};
