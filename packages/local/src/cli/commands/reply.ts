// `batolin reply <id> [--urgent] [--mark <mark>] [--as-person]` (4.6, 4.13): the reply line of a delivered message. The body is read from
// standard input (so the shell expands nothing in it), and goes to the message's sending seat,
// seat.<sender>, or to the person who sent it, person.<id> (0042), with reply_to: whether the message was sent to you or on a Thread (to answer on
// the Thread, batolin send <subject>). The sender is read from the stored message (msg.get with
// mark_read false: looking it up is not reading it, nothing about its delivery changes): not
// found when it is gone or not visible to the caller (another seat's, which msg.get refuses,
// included, without its subject); a source or system cannot receive messages. Publishing is
// checked as any (4.5, 6.2). By an operator it is a person's message, under send's check (0042).

import { encodeSegment, LOCAL_PERSON } from "@fluxvita/batolin-protocol/subjects.ts";
import { type Client, RequestError } from "../../client.ts";
import { sayWaits } from "../closed-seat.ts";
import { type Command, UsageError } from "../command.ts";
import { listenHere, onlyAgy } from "../listening.ts";
import { withCommand } from "../marker-for-id.ts";
import {
  asInput,
  asWhom,
  bodyOrRefused,
  emitSent,
  markOf,
  type SentResult,
  sayNoAnswer,
  sayUnmarked,
  settled,
  whereAnswered,
} from "./send.ts";

/** Where an answer goes: the sending seat's inbox, or the person's subject; null: it takes none. */
function answered(
  from: { kind?: string; name?: string; user?: string | null } | undefined,
): string | null {
  if (from?.kind === "seat" && typeof from.name === "string") return `seat.${from.name}`;
  if (from?.kind !== "person") return null;
  return typeof from.user === "string" ? `person.${encodeSegment(from.user)}` : LOCAL_PERSON;
}

export interface Answered {
  /** The message's whole id: what was given may be a short one (4.6, 0037). */
  id: string;
  /** The subject an answer goes to. */
  to: string;
  from: { kind?: string; name?: string; user?: string | null };
}

/**
 * Whom an answer to message `id` goes to, looked up without reading it. `command`: what is named
 * instead where a marker was given for an id.
 */
export async function answeredBy(
  client: Pick<Client, "request">,
  id: string,
  signal: AbortSignal,
  command: string,
): Promise<Answered> {
  let message: { id?: string; from?: Answered["from"] };
  try {
    message = (await client.request(
      "msg.get",
      { message_id: id, as: "object", mark_read: false },
      { signal },
    )) as typeof message;
  } catch (err) {
    if (err instanceof RequestError && err.code === "not_allowed") {
      throw new RequestError({ code: "not_found", message: `no message ${id}` });
    }
    throw withCommand(err, command);
  }
  const from = message.from ?? {};
  const to = answered(from);
  if (to === null) {
    const who = from.kind === "source" ? `the source ${from.name ?? ""}` : "batolin itself";
    throw new RequestError({
      code: "not_allowed",
      message: `message ${id} is from ${who}, which cannot receive messages`,
    });
  }
  return { id: message.id ?? id, to, from };
}

export const reply: Command = {
  name: "reply",
  summary: "reply to a message's sending seat, or to the person who sent it, from standard input",
  usage:
    "batolin reply <id> [-] [--urgent] [--mark progress|question|done] [--as-person] [--listen]",
  options: {
    "as-person": { type: "boolean" },
    urgent: { type: "boolean" },
    mark: { type: "string" },
    listen: { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    const [id, ...rest] = positionals;
    if (id === undefined) throw new UsageError("give one message id");
    // A dash is what send takes for the same: standard input (#1239).
    if (rest.length > 1 || (rest[0] ?? "-") !== "-") throw asInput(ctx, "reply", id, values);
    if (values["listen"] === true) onlyAgy(ctx, "--listen");
    const mark = markOf(values);
    const client = await ctx.connect();
    asWhom(ctx, client, values["as-person"] === true);
    const { id: whole, to, from } = await answeredBy(client, id, ctx.signal, "reply");
    const body = bodyOrRefused(await ctx.readStdin());
    if (from.kind === "seat") await sayNoAnswer(ctx, client, from.name ?? "");
    let result: SentResult;
    try {
      result = (await client.request(
        "msg.publish",
        // The whole id the lookup found: `id` may be a short one (4.6, 0037).
        {
          subject: to,
          body,
          reply_to: whole,
          ...(values["urgent"] === true ? { urgent: true } : {}),
          ...mark,
        },
        { signal: ctx.signal },
      )) as SentResult;
    } catch (err) {
      if (err instanceof RequestError && err.code === "not_allowed") {
        throw new RequestError({
          code: "not_allowed",
          message: `${err.message} (batolin send <seat> --reply-to ${id} - sends it to a seat you may reach)`,
        });
      }
      throw err;
    }
    if (from.kind === "seat") await settled(ctx, client, result, from.name ?? "");
    emitSent(ctx, client, result);
    if (from.kind === "seat") await sayWaits(ctx, client, result, from.name ?? "");
    sayUnmarked(ctx, mark.mark, result);
    await whereAnswered(ctx, client, result.id);
    return values["listen"] === true ? listenHere(ctx, true) : undefined;
  },
};
