// `batolin log [--follow] [--from <time>] [--to <time>] [--seat <seat>] [--subject <pattern>]
// [--limit <n>] [--before <token>]` (4.12, 4.13; 4.14 log.query, log.follow). What a caller may
// see is decided by the local process.

import { type Command, EXIT, UsageError } from "../command.ts";
import { count, eventText, onLine, str } from "../text.ts";

export const log: Command = {
  name: "log",
  summary: "show the run log, or follow it as it is written",
  usage:
    "batolin log [--seat <seat>] [--subject <pattern>] [--from <time>] [--to <time>] [--limit <n>] [--before <token>] | batolin log --follow [--seat <seat>] [--subject <pattern>]",
  options: {
    follow: { type: "boolean" },
    from: { type: "string" },
    to: { type: "string" },
    seat: { type: "string" },
    subject: { type: "string" },
    limit: { type: "string" },
    before: { type: "string" },
  },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
    const filter: Record<string, unknown> = {};
    for (const k of ["seat", "subject"] as const) {
      const v = str(values[k]);
      if (v !== undefined) filter[k] = v;
    }
    if (values["follow"] === true) {
      for (const k of ["from", "to", "limit", "before"] as const) {
        if (values[k] !== undefined) throw new UsageError(`--${k} does not go with --follow`);
      }
      return follow(ctx, filter);
    }
    const params: Record<string, unknown> = { ...filter };
    for (const k of ["from", "to", "before"] as const) {
      const v = str(values[k]);
      if (v !== undefined) params[k] = v;
    }
    const limit = count(values["limit"], "--limit");
    if (limit !== undefined) params["limit"] = limit;
    const client = await ctx.connect();
    const r = (await client.request("log.query", params, { signal: ctx.signal })) as {
      events: Record<string, unknown>[];
      next: string | null;
    };
    ctx.emit(r, () =>
      onLine(client, r.events.length === 0 ? "no events" : r.events.map(eventText).join("\n")),
    );
    if (!ctx.json && r.next !== null) {
      ctx.stderr.write(`batolin: more events: batolin log --before ${r.next}\n`);
    }
    return EXIT.ok;
  },
};

/**
 * log.follow until interrupted or ended by the local process. Text: one event per line, and a
 * `lost` (events dropped because this reader was slow) on standard error. --json: every stream
 * event as it is, one per line.
 */
async function follow(
  ctx: Parameters<Command["run"]>[0],
  filter: Record<string, unknown>,
): Promise<number> {
  const client = await ctx.connect();
  if (!ctx.json) ctx.stdout.write(onLine(client, ""));
  const stream = await client.stream(
    "log.follow",
    filter,
    (event) => {
      if (ctx.json) {
        ctx.emit(event, () => "");
      } else if (event.event === "log") {
        ctx.stdout.write(`${eventText(event["record"] as Record<string, unknown>)}\n`);
      } else if (event.event === "lost") {
        ctx.stderr.write(
          `batolin: ${String(event["count"])} events were dropped: this reader fell behind\n`,
        );
      }
    },
    { signal: ctx.signal },
  );
  const interrupted = new Promise<null>((resolve) => {
    if (ctx.signal.aborted) resolve(null);
    ctx.signal.addEventListener("abort", () => resolve(null), { once: true });
  });
  const ended = await Promise.race([stream.ended, interrupted]);
  if (ended === null) {
    await stream.close().catch(() => {});
    return EXIT.ok;
  }
  if (ended.reason !== "closed")
    ctx.stderr.write(`batolin: the log stream ended: ${ended.reason}\n`);
  return EXIT.ok;
}
