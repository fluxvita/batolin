// `batolin send <seat|subject> [--reply-to <id>] [--deliver <mode>] [--urgent] [--mark <mark>] -` (4.6, 4.13): publishes
// the standard input to seat.<seat>, or to a subject (a Thread's: 4.6 says to answer on a
// Thread with batolin send <subject>). A seat's name has no dot, a subject has: no ambiguity.
// The body from standard input, so the shell expands nothing in it.

import { isMark, MARKS, type Mark } from "@fluxvita/batolin-protocol/message.ts";
import { MODES } from "@fluxvita/batolin-protocol/rules.ts";
import type { Client } from "../../client.ts";
import { type Sent, sentNotes } from "../../near-limit.ts";
import { type Command, type CommandContext, UsageError } from "../command.ts";
import { listenHere, onlyAgy } from "../listening.ts";

interface Delivery {
  seat: string;
  mode: string | null;
}

/**
 * The message body from standard input, refused when there is nothing in it (4.6): no bytes, or
 * white space only, is most often a command that went wrong before batolin (a shell's quoting),
 * and a message saying nothing is of no use to whoever gets it. Nothing is sent.
 */
export function bodyOrRefused(body: string): string {
  if (body.trim() === "") throw new UsageError("the message body on standard input is empty");
  return body;
}

/** `--mark` (0042), as msg.publish takes it. */
export function markOf(values: Record<string, unknown>): { mark?: Mark } {
  const mark = values["mark"];
  if (mark === undefined) return {};
  if (!isMark(mark)) throw new UsageError(`--mark is one of ${MARKS.join(", ")}`);
  return { mark };
}

/** Said when the batolin that runs, an earlier one, passed `mark` over. */
export function sayUnmarked(
  ctx: Pick<CommandContext, "stderr">,
  mark: Mark | undefined,
  r: SentResult,
) {
  if (mark === undefined || r.mark === mark) return;
  ctx.stderr.write(
    "batolin: sent without its mark: the batolin that runs is older than this command; batolin start replaces it\n",
  );
}

/** What msg.publish answers a sender (4.14). */
export interface SentResult extends Sent {
  id: string;
  duplicate: boolean;
  deliveries: Delivery[];
  /** Its sender will be told how it ended (4.14). Absent from a batolin that does not know it. */
  notify?: true;
  /** The mark it was taken with (0042); absent from an earlier batolin, which knows none. */
  mark?: Mark;
}

/** What send and reply print: the result, and on standard error what the limits do to it (4.10). */
export function emitSent(
  ctx: Pick<CommandContext, "emit" | "stderr">,
  client: Pick<Client, "caller">,
  result: SentResult,
): void {
  ctx.emit(result, () =>
    [result.id, ...result.deliveries.map((d) => `${d.seat} ${d.mode}`)].join("\n"),
  );
  const line = "line" in client.caller ? client.caller.line : "default";
  for (const note of sentNotes(result, line)) ctx.stderr.write(`batolin: ${note}\n`);
}

export const send: Command = {
  name: "send",
  summary: "send standard input to a seat, or to a subject (a Thread)",
  usage:
    "batolin send <seat|subject> [--reply-to <id>] [--deliver now|turn|passive|hold] [--urgent] [--notify] [--mark progress|question|done] [--listen] -",
  options: {
    listen: { type: "boolean" },
    "reply-to": { type: "string" },
    deliver: { type: "string" },
    urgent: { type: "boolean" },
    mark: { type: "string" },
    notify: { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    const [seat, dash, ...rest] = positionals;
    if (seat === undefined || dash !== "-" || rest.length > 0) {
      throw new UsageError("give a seat or subject and - (the body is read from standard input)");
    }
    const deliver = values["deliver"];
    if (deliver !== undefined && !MODES.includes(deliver as (typeof MODES)[number])) {
      throw new UsageError("--deliver is one of now, turn, passive, hold");
    }
    if (values["listen"] === true) onlyAgy(ctx, "--listen");
    const replyTo = values["reply-to"];
    const mark = markOf(values);
    const body = bodyOrRefused(await ctx.readStdin());
    const client = await ctx.connect();
    const result = (await client.request(
      "msg.publish",
      {
        subject: seat.includes(".") ? seat : `seat.${seat}`,
        body,
        ...(typeof replyTo === "string" ? { reply_to: replyTo } : {}),
        ...(typeof deliver === "string" ? { deliver } : {}),
        ...(values["urgent"] === true ? { urgent: true } : {}),
        ...mark,
        ...(values["notify"] === true ? { notify: true } : {}),
      },
      { signal: ctx.signal },
    )) as SentResult;
    // One recipient: it either gets the message (with the mode estimated at accept) or the
    // publish fails with queue_full. A message to oneself has no delivery.
    emitSent(ctx, client, result);
    sayUnmarked(ctx, mark.mark, result);
    if (values["notify"] === true && result.notify !== true) {
      ctx.stderr.write(
        "batolin: sent, but you will not be told when it is finished: the batolin that runs is older than this command; batolin start replaces it\n",
      );
    }
    return values["listen"] === true ? listenHere(ctx, true) : undefined;
  },
};
