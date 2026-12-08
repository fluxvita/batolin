// `batolin send <seat> [--reply-to <id>] [--deliver <mode>] -` (4.6, 4.13): publishes the
// standard input to seat.<seat>. 4.6 fixes this form (the body from standard input, so the
// shell expands nothing in it); a session runs it from the reply line of a message block.

import { MODES } from "@fluxvita/batolin-protocol/rules.ts";
import { type Command, UsageError } from "../command.ts";

interface Delivery {
  seat: string;
  mode: string | null;
}

export const send: Command = {
  name: "send",
  summary: "send standard input to a seat",
  usage: "batolin send <seat> [--reply-to <id>] [--deliver now|turn|passive|hold] -",
  options: {
    "reply-to": { type: "string" },
    deliver: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    const [seat, dash, ...rest] = positionals;
    if (seat === undefined || dash !== "-" || rest.length > 0) {
      throw new UsageError("give a seat and - (the body is read from standard input)");
    }
    const deliver = values["deliver"];
    if (deliver !== undefined && !MODES.includes(deliver as (typeof MODES)[number])) {
      throw new UsageError("--deliver is one of now, turn, passive, hold");
    }
    const replyTo = values["reply-to"];
    const body = await ctx.readStdin();
    const client = await ctx.connect();
    const result = (await client.request(
      "msg.publish",
      {
        subject: `seat.${seat}`,
        body,
        ...(typeof replyTo === "string" ? { reply_to: replyTo } : {}),
        ...(typeof deliver === "string" ? { deliver } : {}),
      },
      { signal: ctx.signal },
    )) as { id: string; duplicate: boolean; deliveries: Delivery[] };
    // One recipient: it either gets the message (with the mode estimated at accept) or the
    // publish fails with queue_full. A message to oneself has no delivery.
    ctx.emit(result, () =>
      [result.id, ...result.deliveries.map((d) => `${d.seat} ${d.mode}`)].join("\n"),
    );
    return undefined;
  },
};
