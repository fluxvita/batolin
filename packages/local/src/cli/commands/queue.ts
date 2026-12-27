// `batolin queue [<line>:]<seat>` (4.13; 4.14 queue.list): the seat's messages not finished, oldest
// first, with their stage and mode.

import { table } from "../../render.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { seatHere } from "../no-seat.ts";
import { type From, fromText, onLine } from "../text.ts";
import { seatTarget } from "./seat-register.ts";

interface Entry {
  message: { id: string; ts: string; subject: string; from?: From };
  stage: string;
  mode: string | null;
}

export const queue: Command = {
  name: "queue",
  summary: "show a seat's queued, handed and failed messages",
  usage: "batolin queue [<line>:]<seat> [--line <line>]",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one seat");
    const { line, name } = seatTarget(positionals[0] as string);
    if (line !== null && (ctx.line ?? line) !== line) {
      throw new UsageError(`${line}:${name} is given, and --line ${ctx.line}`);
    }
    const client = await ctx.connect(line === null ? {} : { line });
    const p = { seat: name };
    const r = (await client.request("queue.list", p, { signal: ctx.signal })) as Entry[];
    // Nothing waits for a seat that is not there either: not the same to who asks (#956).
    if (r.length === 0) await seatHere(ctx, client, name, (target) => `batolin queue ${target}`);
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
