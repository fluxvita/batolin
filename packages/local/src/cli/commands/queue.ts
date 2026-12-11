// `batolin queue <seat>` (4.13; 4.14 queue.list): the seat's messages not finished, oldest
// first, with their stage and mode.

import { table } from "../../render.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { type From, fromText, onLine } from "../text.ts";

interface Entry {
  message: { id: string; ts: string; subject: string; from?: From };
  stage: string;
  mode: string | null;
}

export const queue: Command = {
  name: "queue",
  summary: "show a seat's queued, handed and failed messages",
  usage: "batolin queue <seat>",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one seat");
    const client = await ctx.connect();
    const r = (await client.request(
      "queue.list",
      { seat: positionals[0] },
      {
        signal: ctx.signal,
      },
    )) as Entry[];
    ctx.emit(r, () =>
      onLine(
        client,
        r.length === 0
          ? "no messages"
          : table(
              ["ID", "STAGE", "MODE", "FROM", "SUBJECT", "TIME"],
              r.map((e) => [
                e.message.id,
                e.stage,
                e.mode ?? "-",
                fromText(e.message.from),
                e.message.subject,
                e.message.ts,
              ]),
            ),
      ),
    );
    return EXIT.ok;
  },
};
