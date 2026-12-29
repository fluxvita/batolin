// `batolin send <seat|subject> [--reply-to <id>] [--deliver <mode>] [--urgent] [--mark <mark>] -` (4.6, 4.13): publishes
// the standard input to seat.<seat>, or to a subject (a Thread's: 4.6 says to answer on a
// Thread with batolin send <subject>). A seat's name has no dot, a subject has: no ambiguity.
// In a session `me` is its own user (0055). The body from standard input, so the shell expands
// nothing in it.
//
// Run by a person, outside any session, it is their own message (0042): in a terminal, or with
// --as-person where there is none, so that a script does not speak for them without being told to
// (it is a source's to send: batolin publish).

import { isMark, MARKS, type Mark } from "@fluxvita/batolin-protocol/message.ts";
import { MODES } from "@fluxvita/batolin-protocol/rules.ts";
import { encodeSegment, LOCAL_PERSON, OWN_PERSON } from "@fluxvita/batolin-protocol/subjects.ts";
import { type Client, RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { type Sent, sentNotes } from "../../near-limit.ts";
import { seen } from "../../seen.ts";
import { sayWaits, waitsText } from "../closed-seat.ts";
import { type Command, type CommandContext, UsageError } from "../command.ts";
import { listenHere, onlyAgy } from "../listening.ts";
import { visible } from "../picker.ts";
import { waiting } from "../waiting.ts";

interface Delivery {
  seat: string;
  mode: string | null;
  /** The seat takes no work now (0061): until when. */
  closed?: { until: string | null };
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

/**
 * The text was given as an argument, where the shell runs what is in it: how it is given instead,
 * with every option that was written, the line above all: without it the text would go to the seat
 * of that name on the session's own. `to`: the seat, subject or message id. What does not look
 * like a name or an id is not in the command to copy; an option left out so is named. The text
 * itself is not repeated.
 */
export function asInput(
  ctx: Pick<CommandContext, "line" | "json">,
  command: "send" | "reply",
  to: string,
  values: Record<string, unknown>,
): UsageError {
  const plain = (v: unknown): v is string =>
    typeof v === "string" && /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,199}$/.test(v);
  const given = plain(to) ? to : command === "send" ? "<seat>" : "<id>";
  const written = Object.entries({
    ...values,
    ...(ctx.line === undefined ? {} : { line: ctx.line }),
    ...(ctx.json ? { json: true } : {}),
  }).filter(([, v]) => v !== undefined && v !== false);
  const kept = written.filter(([, v]) => v === true || plain(v));
  const options = kept.map(([o, v]) => (v === true ? `--${o}` : `--${o} ${v}`));
  const left = written.filter((w) => !kept.includes(w)).map(([o]) => `--${o}`);
  const line = ["batolin", command, given, ...options, ...(command === "send" ? ["-"] : [])];
  const what = command === "send" ? "message" : "answer";
  // Before the command, not after it: copied along, the shell would run it.
  const without = left.length === 0 ? "" : ` (left out: ${left.join(", ")})`;
  return new UsageError(
    `the ${what} is read from standard input, not given as an argument; nothing was sent. Write${without}:\n${line.join(" ")} <<'E'\nyour ${what}\nE`,
  );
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
  /** Given to the hub for other computers (4.14). */
  relayed?: boolean;
  deliveries: Delivery[];
  /** Its sender will be told how it ended (4.14). Absent from a batolin that does not know it. */
  notify?: true;
  /** The mark it was taken with (0042); absent from an earlier batolin, which knows none. */
  mark?: Mark;
}

/**
 * What comes next of a message for one seat (4.13), in words: at the moment of sending nothing is
 * delivered yet, and the mode alone (`review now`) read as if it were.
 */
export function goesIn({ seat, mode, closed }: Delivery): string {
  if (closed !== undefined) return waitsText(seat, closed.until, true);
  switch (mode) {
    case "now":
      return `${seat}: accepted, goes in as soon as it can`;
    case "turn":
      return `${seat}: accepted, goes in once it is idle`;
    case "passive":
      return `${seat}: accepted, it sees it at its next turn`;
    case "hold":
      return `${seat}: accepted, kept until it asks for it`;
    case null:
      return `${seat}: not accepted (its queue is full)`;
    // A newer batolin's, which this command does not know.
    default:
      return `${seat}: accepted (${seen(mode)})`;
  }
}

/** What send and reply print: the result, and on standard error what the limits do to it (4.10). */
export function emitSent(
  ctx: Pick<CommandContext, "emit" | "stderr">,
  client: Pick<Client, "caller">,
  result: SentResult,
): void {
  ctx.emit(result, () => [result.id, ...result.deliveries.map(goesIn)].join("\n"));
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

/** How long a person waits for the hub's answer to a message for another computer (4.13). */
export const HUB_ANSWER_MS = 3000;
const ASK_EVERY_MS = 100;

/**
 * Says, before a person's message goes, that the seat may not answer it (4.13, 0042): sent all the
 * same. Nothing when it is not known (rules not read, an earlier batolin running).
 */
export async function sayNoAnswer(
  ctx: Pick<CommandContext, "stderr" | "signal">,
  client: Pick<Client, "caller" | "request">,
  seat: string,
): Promise<void> {
  if (client.caller.kind !== "operator") return;
  const shown = await client
    .request("rules.show", {}, { signal: ctx.signal })
    .catch((err: unknown) => {
      if (err instanceof RequestError) return {};
      throw err;
    });
  const none = (shown as { cannot_answer?: string[] } | undefined)?.cannot_answer ?? [];
  if (!none.includes(seat)) return;
  ctx.stderr.write(
    `batolin: the rules of ${seat} do not let it answer you: to allow it, add person.* to its publish.allow, in rules of version 4 (batolin rules show)\n`,
  );
}

/**
 * Waits for the hub's answer to a person's message for another computer (4.13): refused, it is an
 * error, naming what to do; not come in time, or the hub not reached, that is said. A seat is told
 * by a notice instead, and does not wait.
 */
export async function settled(
  ctx: CommandContext,
  client: Pick<Client, "caller" | "request">,
  result: SentResult,
  seat: string,
  waitMs = HUB_ANSWER_MS,
): Promise<void> {
  if (client.caller.kind !== "operator" || result.relayed !== true) return;
  await waiting(
    ctx,
    "Waiting for the hub's answer",
    () => hubAnswer(ctx, client, result, seat, Date.now() + waitMs),
    { done: (taken) => (taken ? { state: "done", text: "Sent: the hub has it" } : null) },
  );
}

/** Whether the hub took it; what else came of it is said here, or thrown. */
async function hubAnswer(
  ctx: Pick<CommandContext, "stderr" | "signal">,
  client: Pick<Client, "request">,
  result: SentResult,
  seat: string,
  end: number,
): Promise<boolean> {
  for (;;) {
    let r: { state: string; reason?: string; connected?: boolean };
    try {
      r = (await client.request("msg.sent", { message_id: result.id }, { signal: ctx.signal })) as {
        state: string;
      };
    } catch (err) {
      if (err instanceof RequestError) return false;
      throw err;
    }
    if (r.state === "taken") return true;
    if (r.state === "refused") throw await refusedBy(ctx, client, r.reason ?? "unknown", seat);
    if (r.connected === false) {
      ctx.stderr.write(
        "batolin: accepted here; the hub cannot be reached now, and it goes there once it can\n",
      );
      return false;
    }
    if (r.state === "unknown" || Date.now() >= end) {
      ctx.stderr.write("batolin: accepted here; the hub has not answered yet, see batolin log\n");
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, ASK_EVERY_MS));
  }
}

/** The error of a person's message the hub refused: which computer to upgrade, where that is it. */
async function refusedBy(
  ctx: Pick<CommandContext, "signal">,
  client: Pick<Client, "request">,
  reason: string,
  seat: string,
): Promise<RequestError> {
  if (reason !== "unsupported_target") {
    return new RequestError({
      code: "not_allowed",
      message: `not sent: the hub refused it (${reason})`,
    });
  }
  const at = (await client
    .request("status.get", { seat }, { signal: ctx.signal })
    .catch(() => [])) as { device_name?: string }[];
  const where = at[0]?.device_name === undefined ? "the computer" : quoted(at[0].device_name);
  return new RequestError({
    code: "not_allowed",
    message: `not sent: the batolin on ${where}, where ${seat} is, does not take a person's messages yet: upgrade it there`,
  });
}

/** The subject `to` names: a seat, a subject (it has a dot), or in a session `me`, its user (0055). */
export function subjectOf(to: string, caller: { kind: string }): string {
  if (to === "me" && caller.kind === "seat") return OWN_PERSON;
  return to.includes(".") ? to : `seat.${to}`;
}

export const send: Command = {
  name: "send",
  summary: "send standard input to a seat, or to a subject (a Thread)",
  usage:
    "batolin send <seat|subject> [--reply-to <id>] [--deliver now|turn|passive|hold] [--urgent] [--notify] [--mark progress|question|done] [--as-person] [--listen] -",
  options: {
    "as-person": { type: "boolean" },
    listen: { type: "boolean" },
    "reply-to": { type: "string" },
    deliver: { type: "string" },
    urgent: { type: "boolean" },
    mark: { type: "string" },
    notify: { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    const [seat, dash, ...rest] = positionals;
    if (seat !== undefined && (dash !== "-" || rest.length > 0))
      throw asInput(ctx, "send", seat, values);
    if (seat === undefined) {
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
    asWhom(ctx, client, values["as-person"] === true);
    const to = seat.startsWith("seat.") ? seat.slice("seat.".length) : seat;
    await sayNoAnswer(ctx, client, to);
    const result = (await client.request(
      "msg.publish",
      {
        subject: subjectOf(seat, client.caller),
        body,
        ...(typeof replyTo === "string" ? { reply_to: replyTo } : {}),
        ...(typeof deliver === "string" ? { deliver } : {}),
        ...(values["urgent"] === true ? { urgent: true } : {}),
        ...mark,
        ...(values["notify"] === true ? { notify: true } : {}),
      },
      { signal: ctx.signal },
    )) as SentResult;
    await settled(ctx, client, result, to);
    // One recipient: it either gets the message (with the mode estimated at accept) or the
    // publish fails with queue_full. A message to oneself has no delivery.
    emitSent(ctx, client, result);
    if (!to.includes(".")) await sayWaits(ctx, client, result, to);
    sayUnmarked(ctx, mark.mark, result);
    await whereAnswered(ctx, client, result.id);
    if (values["notify"] === true && result.notify !== true) {
      ctx.stderr.write(
        "batolin: sent, but you will not be told when it is finished: the batolin that runs is older than this command; batolin start replaces it\n",
      );
    }
    return values["listen"] === true ? listenHere(ctx, true) : undefined;
  },
};
