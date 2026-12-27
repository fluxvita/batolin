// `batolin queue [<line>:]<seat>` (4.13; 4.14 queue.list): the seat's messages not finished, oldest
// first, with their stage and mode.

import type { Client } from "../../client.ts";
import { table } from "../../render.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { atSeat, seatHere } from "../no-seat.ts";
import { visible } from "../picker.ts";
import { type From, onLine } from "../text.ts";
import type { Language } from "../words/catalogue.ts";
import { type QueueWords, queueWords } from "../words/queue.ts";

export interface Entry {
  message: { id: string; ts: string; subject: string; from?: From; body?: string };
  stage: "queued" | "hold" | "handed" | "unconfirmed" | "failed";
  mode: string | null;
}

/** Who a message is from, in words. */
export function senderOf(from: From | undefined, say: QueueWords): string {
  if (from === undefined) return "-";
  if (from.kind === "seat") {
    const name = `${from.name}${from.instance ? ` (${from.instance})` : ""}`;
    return say("from_seat", { name });
  }
  if (from.kind === "source") return say("from_source", { name: from.name });
  if (from.kind !== "person") return "system";
  return from.user === null ? say("from_you") : say("from_person", { name: visible(from.user) });
}

/** What waits for the seat; that there is no such seat, when it is so (#956). */
export async function waitingFor(
  ctx: CommandContext,
  client: Client,
  name: string,
  again: (target: string) => string,
  words: { say: QueueWords; language: Language },
): Promise<Entry[]> {
  const r = (await client.request("queue.list", { seat: name }, { signal: ctx.signal })) as Entry[];
  // Nothing waits for a seat that is not there either: not the same to who asks.
  if (r.length === 0) await seatHere(ctx, client, name, again, words);
  return r;
}

const EXPLAINED = ["queued", "hold", "handed", "unconfirmed", "failed", "turn", "passive"] as const;

/** The table of what waits. */
export function queuePage(r: readonly Entry[], language: Language): string {
  const say = queueWords(language);
  if (r.length === 0) return say("empty");
  const heads = (["h_stage", "h_mode", "h_from", "h_subject", "h_time"] as const).map((k) =>
    say(k),
  );
  const rows = r.map((e) => [
    ...[e.message.id, e.stage, e.mode ?? "-"],
    ...[senderOf(e.message.from, say), e.message.subject, e.message.ts],
  ]);
  const there = EXPLAINED.filter((w) => r.some((e) => e.stage === w || e.mode === w));
  const meant = language === "zh" ? there.map((w) => `${say(`is_${w}`)}\n`) : [];
  return `${table(["ID", ...heads], rows)}${meant.length === 0 ? "" : `\n${meant.join("")}`}`;
}

export const queue: Command = {
  name: "queue",
  summary: "show a seat's queued, handed and failed messages",
  usage: "batolin queue [<line>:]<seat> [--line <line>]   (a seat named drop: <line>:drop)",
  chinese: true,
  async run(ctx, { positionals }) {
    const language = await ctx.language("stderr");
    const say = queueWords(language);
    if (positionals.length !== 1) throw new UsageError(say("one_seat"));
    const { client, name } = await atSeat(ctx, positionals[0] as string, say);
    const again = (target: string) => `batolin queue ${target}`;
    const r = await waitingFor(ctx, client, name, again, { say, language });
    const out = await ctx.language("stdout");
    ctx.emit(r, () => onLine(client, queuePage(r, out)));
    return EXIT.ok;
  },
};
