// `batolin msg get <id>` (4.6, 4.13): the message as 4.6 wraps it for a session (`msg.get`
// with `as: text`), which is also the recipient's read receipt. With --json, the message
// object as the local process gives it.

import { seenText } from "../../seen.ts";
import { type Command, UsageError } from "../command.ts";
import { noteRead } from "../for-you.ts";
import { withCommand } from "../marker-for-id.ts";

export const msgGet: Command = {
  name: "msg get",
  summary: "show a message (and mark it read when it was sent to you)",
  usage: "batolin msg get <id>",
  async run(ctx, { positionals }) {
    const [id, ...rest] = positionals;
    if (id === undefined || rest.length > 0) throw new UsageError("give one message id");
    const client = await ctx.connect();
    const result = (await client
      .request(
        "msg.get",
        { message_id: id, as: ctx.json ? "object" : "text" },
        { signal: ctx.signal },
      )
      .catch((err) => {
        throw withCommand(err, "msg get");
      })) as { text?: string };
    // The text is printed exactly as given: it already ends with LF (4.6). Only on a terminal is
    // what it would act on shown as "?": a session that reads it, or a pipe, gets the message.
    const text = result.text ?? "";
    const terminal = (ctx.stdout as { isTTY?: boolean }).isTTY === true;
    if (ctx.json) ctx.emit(result, () => "");
    else ctx.stdout.write(terminal ? seenText(text) : text);
    if (terminal && !ctx.json && client.caller.kind === "operator") {
      // Its whole id and whose it is, which the text does not say.
      const p = { message_id: id, as: "object", mark_read: false };
      const m = await client.request("msg.get", p, { signal: ctx.signal }).catch(() => null);
      if (m !== null) await noteRead(ctx, client, [m as Parameters<typeof noteRead>[2][number]]);
    }
    return undefined;
  },
};
