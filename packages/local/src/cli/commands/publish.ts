// `batolin publish <subject> [--dedup-key <key>] [--author <author>] [--deliver <mode>]
// [--reply-to <id>] [--ref <id>]... -` (4.6, 4.13; 4.14 msg.publish): publishes the standard
// input to a subject. A script on this device publishes as a source, with the source's
// credential (BATOLIN_CREDENTIAL) and a dedup key (4.4).

import { MODES } from "@fluxvita/batolin-protocol/rules.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { str } from "../text.ts";

interface Delivery {
  seat: string;
  mode: string | null;
  limited_by?: string | null;
}

export const publish: Command = {
  name: "publish",
  summary: "publish standard input to a subject (as a source: with --dedup-key)",
  usage:
    "batolin publish <subject> [--dedup-key <key>] [--author <author>] [--deliver now|turn|passive|hold] [--reply-to <id>] [--ref <id>]... -",
  options: {
    "dedup-key": { type: "string" },
    author: { type: "string" },
    deliver: { type: "string" },
    "reply-to": { type: "string" },
    ref: { type: "string", multiple: true },
  },
  async run(ctx, { values, positionals }) {
    const [subject, dash, ...rest] = positionals;
    if (subject === undefined || dash !== "-" || rest.length > 0) {
      throw new UsageError("give a subject and - (the body is read from standard input)");
    }
    const deliver = str(values["deliver"]);
    if (deliver !== undefined && !MODES.includes(deliver as (typeof MODES)[number])) {
      throw new UsageError("--deliver is one of now, turn, passive, hold");
    }
    const params: Record<string, unknown> = { subject };
    const fields = { "dedup-key": "dedup_key", author: "author", "reply-to": "reply_to" } as const;
    for (const [option, field] of Object.entries(fields)) {
      const v = str(values[option]);
      if (v !== undefined) params[field] = v;
    }
    if (deliver !== undefined) params["deliver"] = deliver;
    const refs = values["ref"];
    if (Array.isArray(refs) && refs.length > 0) params["refs"] = refs;
    params["body"] = await ctx.readStdin();
    const client = await ctx.connect();
    const r = (await client.request("msg.publish", params, { signal: ctx.signal })) as {
      id: string;
      duplicate: boolean;
      deliveries: Delivery[];
    };
    ctx.emit(r, () =>
      [
        r.duplicate ? `${r.id} (a duplicate: the message published before)` : r.id,
        ...r.deliveries.map(
          (d) => `${d.seat} ${d.mode ?? "-"}${d.limited_by ? ` (limited by ${d.limited_by})` : ""}`,
        ),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};
