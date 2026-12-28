// `batolin msg recent <subject> [--limit <n>] [--before <id>]` (4.12, 4.13; 4.14 msg.recent):
// the latest messages on a subject, newest first. A caller that may see envelopes only (4.14)
// gets no bodies, and none are printed.

import { seenText } from "../../seen.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { noteRead } from "../for-you.ts";
import { count, type From, fromText, onLine, str } from "../text.ts";

interface Message {
  id: string;
  ts: string;
  subject: string;
  from?: From;
  body?: string;
}

export const msgRecent: Command = {
  name: "msg recent",
  summary: "show the latest messages on a subject",
  usage: "batolin msg recent <subject> [--limit <n>] [--before <id>]",
  options: { limit: { type: "string" }, before: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give one subject");
    const params: Record<string, unknown> = { subject: positionals[0] };
    const limit = count(values["limit"], "--limit");
    if (limit !== undefined) params["limit"] = limit;
    const before = str(values["before"]);
    if (before !== undefined) params["before"] = before;
    const client = await ctx.connect();
    const r = (await client.request("msg.recent", params, { signal: ctx.signal })) as {
      messages: Message[];
      next: string | null;
    };
    ctx.emit(r, () =>
      onLine(
        client,
        r.messages.length === 0
          ? "no messages"
          : r.messages
              .map((m) => {
                const head = `${m.id}  ${m.ts}  ${fromText(m.from)}  ${m.subject}`;
                if (m.body === undefined) return head;
                // Any session's words: cleaned first, so each line is seen to be under its message.
                const body = seenText(m.body).replace(/\n$/, "");
                return `${head}\n${body.replace(/^/gm, "  ")}`;
              })
              .join("\n"),
      ),
    );
    await noteRead(ctx, client, r.messages);
    if (!ctx.json && r.next !== null) {
      ctx.stderr.write(
        `batolin: more messages: batolin msg recent ${String(params["subject"])} --before ${r.next}\n`,
      );
    }
    return EXIT.ok;
  },
};
