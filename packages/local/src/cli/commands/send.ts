// `batolin send <seat|subject> [--reply-to <id>] [--deliver <mode>] [--urgent] -` (4.6, 4.13): publishes
// the standard input to seat.<seat>, or to a subject (a Thread's: 4.6 says to answer on a
// Thread with batolin send <subject>). A seat's name has no dot, a subject has: no ambiguity.
// The body from standard input, so the shell expands nothing in it.
//
// Run by a person, outside any session, it is their own message (0042): in a terminal, or with
// --as-person where there is none, so that a script does not speak for them without being told to
// (it is a source's to send: batolin publish).

import { MODES } from "@fluxvita/batolin-protocol/rules.ts";
import { encodeSegment, LOCAL_PERSON } from "@fluxvita/batolin-protocol/subjects.ts";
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

/** What msg.publish answers a sender (4.14). */
export interface SentResult extends Sent {
  id: string;
  duplicate: boolean;
  /** Given to the hub for other computers (4.14). */
  relayed?: boolean;
  deliveries: Delivery[];
  /** Its sender will be told how it ended (4.14). Absent from a batolin that does not know it. */
  notify?: true;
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

/**
 * Refuses to send as a person what nobody at a terminal, or --as-person, says is one's: a script's,
 * or a session's whose process batolin cannot place (8.2), which is taken for the operator.
 */
export function asWhom(
  ctx: Pick<CommandContext, "stderr">,
  client: Pick<Client, "caller">,
  asPerson: boolean,
): void {
  const { kind } = client.caller;
  if (kind !== "operator") {
    if (asPerson) throw new UsageError(`--as-person is for a person's own terminal, not a ${kind}`);
    return;
  }
  // The body is often piped in: it is where the command reports to that tells a person is there.
  if (asPerson || (ctx.stderr as { isTTY?: boolean }).isTTY === true) return;
  throw new UsageError(
    "this would be sent as the user's own message, as batolin sees no session here: an agent must not send it, and tells its user instead; a person without a terminal says --as-person; a script sends as a source",
  );
}

/**
 * Tells a person at a terminal where the answer will be: no session of theirs is told of it. On a
 * line shared with other computers they have a subject of their own, which the message sent says.
 */
export async function whereAnswered(
  ctx: Pick<CommandContext, "stderr" | "json" | "signal">,
  client: Pick<Client, "caller" | "request">,
  id: string,
): Promise<void> {
  const { caller } = client;
  if (caller.kind !== "operator" || ctx.json) return;
  if ((ctx.stderr as { isTTY?: boolean }).isTTY !== true) return;
  let user: string | null = null;
  try {
    const p = { message_id: id, as: "object", mark_read: false };
    const m = (await client.request("msg.get", p, { signal: ctx.signal })) as {
      from?: { user?: string | null };
    };
    user = m.from?.user ?? null;
  } catch {
    // Sent all the same: a wrong place to look would be worse than none.
    return;
  }
  const subject = user === null ? LOCAL_PERSON : `person.${encodeSegment(user)}`;
  ctx.stderr.write(
    `batolin: an answer to you is kept here: batolin msg recent ${subject} --line ${caller.line}\n`,
  );
}

export const send: Command = {
  name: "send",
  summary: "send standard input to a seat, or to a subject (a Thread)",
  usage:
    "batolin send <seat|subject> [--reply-to <id>] [--deliver now|turn|passive|hold] [--urgent] [--notify] [--as-person] [--listen] -",
  options: {
    "as-person": { type: "boolean" },
    listen: { type: "boolean" },
    "reply-to": { type: "string" },
    deliver: { type: "string" },
    urgent: { type: "boolean" },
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
    const body = bodyOrRefused(await ctx.readStdin());
    const client = await ctx.connect();
    asWhom(ctx, client, values["as-person"] === true);
    const result = (await client.request(
      "msg.publish",
      {
        subject: seat.includes(".") ? seat : `seat.${seat}`,
        body,
        ...(typeof replyTo === "string" ? { reply_to: replyTo } : {}),
        ...(typeof deliver === "string" ? { deliver } : {}),
        ...(values["urgent"] === true ? { urgent: true } : {}),
        ...(values["notify"] === true ? { notify: true } : {}),
      },
      { signal: ctx.signal },
    )) as SentResult;
    // One recipient: it either gets the message (with the mode estimated at accept) or the
    // publish fails with queue_full. A message to oneself has no delivery.
    emitSent(ctx, client, result);
    await whereAnswered(ctx, client, result.id);
    if (values["notify"] === true && result.notify !== true) {
      ctx.stderr.write(
        "batolin: sent, but you will not be told when it is finished: the batolin that runs is older than this command; batolin start replaces it\n",
      );
    }
    return values["listen"] === true ? listenHere(ctx, true) : undefined;
  },
};
