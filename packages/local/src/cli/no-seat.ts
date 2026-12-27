// What a command about one seat says when there is no such seat on the line it looks at (4.13, #956):
// that, and to a person the lines of this computer that have one of that name. An empty answer would
// be taken for "nothing there".

import { type Client, RequestError } from "../client.ts";
import { quoted } from "../names.ts";
import { type CommandContext, UsageError } from "./command.ts";
import { seatTarget } from "./commands/seat-register.ts";
import { inARow, type Language, ours } from "./words/catalogue.ts";
import type { QueueWords } from "./words/queue.ts";

/** As many lines are looked at: one connection each. */
const LINES_MAX = 20;

/** A state object (4.14) of a seat has these; a source's has no `instance`. */
type Named = { device_name?: string | null; remote_reason?: unknown; instance?: unknown };

/** What `name` is on the client's line: a seat's state object, or null for a source or nothing. */
async function seatNamed(ctx: CommandContext, client: Client, name: string): Promise<Named | null> {
  try {
    const its = (await client.request(
      "status.get",
      { seat: name },
      { signal: ctx.signal },
    )) as Named[];
    return its.find((o) => "instance" in o) ?? null;
  } catch (err) {
    if (err instanceof RequestError && err.code === "not_found") return null;
    throw err;
  }
}

/**
 * The other lines on this computer with a seat `name`, as far as they answer: one that does not (its
 * seat of that name is on another computer, and the hub is away) is left out, for that there is
 * no such seat on this line is true all the same.
 */
async function linesWith(
  ctx: CommandContext,
  client: Client,
  name: string,
  not: string,
): Promise<string[]> {
  const lines = (await client.request("line.list", {}, { signal: ctx.signal })) as {
    line: string;
    seats: number;
  }[];
  const found: string[] = [];
  for (const { line } of lines.filter((l) => l.line !== not && l.seats > 0).slice(0, LINES_MAX)) {
    try {
      const there = await ctx.connect({ line });
      if ((await seatNamed(ctx, there, name)) !== null) found.push(line);
    } catch (err) {
      if (!(err instanceof RequestError)) throw err;
    }
  }
  return found;
}

/** Connects to the line of `arg`, `[<line>:]<seat>`; gives the seat's name with it. */
export async function atSeat(
  ctx: CommandContext,
  arg: string,
  say: QueueWords,
): Promise<{ client: Client; name: string }> {
  let its: ReturnType<typeof seatTarget>;
  try {
    its = seatTarget(arg);
  } catch (err) {
    throw err instanceof UsageError ? new UsageError(say("target_form")) : err;
  }
  const { line, name } = its;
  if (line !== null && (ctx.line ?? line) !== line) {
    throw new UsageError(say("two_lines", { named: arg, line: ctx.line as string }));
  }
  return { client: await ctx.connect(line === null ? {} : { line }), name };
}

/**
 * Throws unless `name` is a seat of this computer on the client's line. `again`: the command for the
 * seat of another line, given as `<line>:<seat>`.
 */
export async function seatHere(
  ctx: CommandContext,
  client: Client,
  name: string,
  again: (target: string) => string,
  { say, language }: { say: QueueWords; language: Language },
): Promise<void> {
  const { caller } = client;
  const line = "line" in caller ? caller.line : "default";
  const seat = await seatNamed(ctx, client, name);
  if (seat === null) {
    // A session knows its own line, and is not told of the others.
    const person = caller.kind === "operator";
    const others = person ? await linesWith(ctx, client, name, line) : [];
    const its = { name: quoted(name), line };
    const commands = others.map((l) => again(`${l}:${name}`));
    throw new RequestError({
      code: "not_found",
      message:
        others.length > 0
          ? say("no_seat_but", {
              ...its,
              lines: ours(inARow(others, language)),
              commands: commands.reduce((one, two) => say("or", { one, two })),
            })
          : say(person ? "no_seat_see" : "no_seat", its),
    });
  }
  if (!("remote_reason" in seat)) return;
  throw new RequestError({
    code: "not_local",
    message:
      typeof seat.device_name === "string"
        ? say("seat_away_on", { name, device: quoted(seat.device_name) })
        : say("seat_away", { name }),
  });
}
