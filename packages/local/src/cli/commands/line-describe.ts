// `batolin line describe` and `batolin line show` (4.13 "line 的名称和描述"; 4.14 line.describe,
// decision 0058): a line's name and what it is for, everyone's who takes part in it, its owner's to
// change. The name is for people to read: commands take the line's, always.

import { type Client, RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { describeOptions, given } from "../describe-options.ts";
import { olderProcess } from "../older-process.ts";
import { localTime } from "../person-time.ts";

export interface LineWords {
  title: string | null;
  about: string | null;
  by: string | null;
  at: string | null;
  pending: boolean;
}

const said = (v: string | null): string => (v === null ? "-" : quoted(v));

/** The two, a line each, and what is to be known of them. */
export function wordsText(w: LineWords): string[] {
  return [
    `name: ${said(w.title)}`,
    `about: ${said(w.about)}`,
    ...(w.at === null
      ? []
      : [`last changed: ${localTime(w.at)}${w.by === null ? "" : ` on ${quoted(w.by)}`}`]),
    ...(w.pending ? ["not on the hub yet: other computers do not see them"] : []),
  ];
}

export async function askWords(
  ctx: CommandContext,
  client: Client,
  params: Record<string, unknown>,
): Promise<LineWords> {
  try {
    return (await client.request("line.describe", params, { signal: ctx.signal })) as LineWords;
  } catch (err) {
    // The hub's being too old for it has words of its own (the local process gives them).
    const ours = err instanceof RequestError && !/on the hub's computer/.test(err.message);
    throw ours ? olderProcess(err) : err;
  }
}

/** The line named and --line's are one, as seat describe has it. */
function oneLine(ctx: CommandContext, named: string | null): void {
  if (named !== null && (ctx.line ?? named) !== named) {
    throw new UsageError(`${named} is given, and --line ${ctx.line}`);
  }
}

const lineOf = (client: Client): string => ("line" in client.caller ? client.caller.line : "");

export const lineDescribe: Command = {
  name: "line describe",
  summary: "show or change a line's name and what it is for (its owner's to change)",
  usage:
    "batolin line describe [<line>] [--name <name> | --no-name] [--no-about] [-]   (- reads the description from standard input, one line; nothing given: shows them)",
  options: describeOptions,
  async run(ctx, args) {
    const { named, change } = await given(ctx, args, "line");
    oneLine(ctx, named);
    const client = await ctx.connect(named === null ? {} : { line: named });
    const w = await askWords(ctx, client, change);
    ctx.emit(w, () =>
      [
        `line: ${lineOf(client)}`,
        ...wordsText(w),
        ...(Object.keys(change).length === 0
          ? []
          : ["everyone who takes part in the line sees them"]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

export const lineShow: Command = {
  name: "line show",
  summary: "show one line: its name, what it is for, and how much is on it",
  usage: "batolin line show [<line>]",
  async run(ctx, { positionals }) {
    if (positionals.length > 1) throw new UsageError("give at most one line");
    const named = positionals[0];
    oneLine(ctx, named ?? null);
    const client = await ctx.connect(named === undefined ? {} : { line: named });
    const w = await askWords(ctx, client, {});
    const all = (await client.request("line.list", {}, { signal: ctx.signal })) as {
      line: string;
      joined: boolean;
      seats: number;
      sources: number;
    }[];
    const line = all.find((l) => l.line === lineOf(client)) ?? null;
    ctx.emit({ ...line, ...w }, () =>
      [
        `line: ${lineOf(client)}`,
        ...wordsText(w),
        ...(line === null
          ? []
          : [
              `on the hub: ${line.joined ? "yes" : "no, on this computer only"}`,
              `seats here: ${line.seats}`,
              `sources here: ${line.sources}`,
            ]),
      ].join("\n"),
    );
    return EXIT.ok;
  },
};
