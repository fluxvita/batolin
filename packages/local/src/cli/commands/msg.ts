// `batolin msg get <id>` (4.6, 4.13): the message as 4.6 wraps it for a session (`msg.get`
// with `as: text`), which is also the recipient's read receipt. With --json, the message
// object as the local process gives it.

import { type Command, UsageError } from "../command.ts";

export const msgGet: Command = {
  name: "msg get",
  summary: "show a message (and mark it read when it was sent to you)",
  usage: "batolin msg get <id>",
  async run(ctx, { positionals }) {
    const [id, ...rest] = positionals;
    if (id === undefined || rest.length > 0) throw new UsageError("give one message id");
    const client = await ctx.connect();
    const result = (await client.request(
      "msg.get",
      { message_id: id, as: ctx.json ? "object" : "text" },
      { signal: ctx.signal },
    )) as { text?: string };
    // The text is printed exactly as given: it already ends with LF (4.6).
    if (ctx.json) ctx.emit(result, () => "");
    else ctx.stdout.write(result.text ?? "");
    return undefined;
  },
};
