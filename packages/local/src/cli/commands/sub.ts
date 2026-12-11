// `batolin sub ls [--seat <seat>]`, `sub add <subject> [--fallback]`, `sub rm <subject>` (4.4,
// 4.13; 4.14 sub.list, sub.add, sub.remove). Adding and removing are a seat's own: run with the
// seat's credential (BATOLIN_CREDENTIAL).

import { table } from "../../render.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { onLine, str } from "../text.ts";

interface Subscription {
  seat: string;
  subject: string;
  fallback: boolean;
  static: boolean;
}

function one(positionals: string[], what: string): string {
  if (positionals.length !== 1) throw new UsageError(`give one ${what}`);
  return positionals[0] as string;
}

export const subLs: Command = {
  name: "sub ls",
  summary: "show the subscriptions",
  usage: "batolin sub ls [--seat <seat>]",
  options: { seat: { type: "string" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length > 0) throw new UsageError(`unexpected argument ${positionals[0]}`);
    const seat = str(values["seat"]);
    const client = await ctx.connect();
    const r = (await client.request("sub.list", seat === undefined ? {} : { seat }, {
      signal: ctx.signal,
    })) as Subscription[];
    ctx.emit(r, () =>
      onLine(
        client,
        r.length === 0
          ? "no subscriptions"
          : table(
              ["SEAT", "SUBJECT", "KIND"],
              r.map((s) => [
                s.seat,
                s.subject,
                [s.fallback ? "fallback" : "", s.static ? "static" : ""]
                  .filter(Boolean)
                  .join(", ") || "-",
              ]),
            ),
      ),
    );
    return EXIT.ok;
  },
};

export const subAdd: Command = {
  name: "sub add",
  summary: "subscribe this seat to a subject (a fallback subscription with --fallback)",
  usage: "batolin sub add <subject> [--fallback]",
  options: { fallback: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    const subject = one(positionals, "subject");
    const client = await ctx.connect();
    const r = (await client.request(
      "sub.add",
      { subject, ...(values["fallback"] === true ? { fallback: true } : {}) },
      { signal: ctx.signal },
    )) as Subscription;
    ctx.emit(r, () => `${r.seat} subscribed to ${r.subject}${r.fallback ? " (fallback)" : ""}`);
    return EXIT.ok;
  },
};

export const subRm: Command = {
  name: "sub rm",
  summary: "remove this seat's subscription to a subject",
  usage: "batolin sub rm <subject>",
  async run(ctx, { positionals }) {
    const subject = one(positionals, "subject");
    const client = await ctx.connect();
    const r = await client.request("sub.remove", { subject }, { signal: ctx.signal });
    ctx.emit(r, () => `unsubscribed from ${subject}`);
    return EXIT.ok;
  },
};
