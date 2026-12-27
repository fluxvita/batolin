// What a command about one seat says when there is no such seat on the line it looks at (4.13, #956):
// that, and to a person the lines of this computer that have one of that name. An empty answer would
// be taken for "nothing there".

import { type Client, RequestError } from "../client.ts";
import { quoted } from "../names.ts";
import type { CommandContext } from "./command.ts";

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

/**
 * Throws unless `name` is a seat of this computer on the client's line. `again`: the command for the
 * seat of another line, given as `<line>:<seat>`.
 */
export async function seatHere(
  ctx: CommandContext,
  client: Client,
  name: string,
  again: (target: string) => string,
): Promise<void> {
  const { caller } = client;
  const line = "line" in caller ? caller.line : "default";
  const seat = await seatNamed(ctx, client, name);
  if (seat === null) {
    const none = `there is no seat ${quoted(name)} on line ${line}`;
    // A session knows its own line, and is not told of the others.
    const others = caller.kind === "operator" ? await linesWith(ctx, client, name, line) : [];
    throw new RequestError({
      code: "not_found",
      message:
        others.length > 0
          ? `${none}; there is one on ${others.join(", ")}: ${others.map((l) => again(`${l}:${name}`)).join(", or ")}`
          : caller.kind === "operator"
            ? `${none}: batolin status ${line} shows those there are`
            : none,
    });
  }
  if (!("remote_reason" in seat)) return;
  const on = typeof seat.device_name === "string" ? ` (${quoted(seat.device_name)})` : "";
  throw new RequestError({
    code: "not_local",
    message: `seat ${name} is on another computer${on}: run this there`,
  });
}
