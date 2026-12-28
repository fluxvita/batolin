// The options `seat describe` and `line describe` share (4.13): a name, a description from standard
// input, and either taken away; what cannot be meant is refused before anything is asked.

import { type CommandContext, type OptionValues, UsageError } from "./command.ts";
import { str } from "./text.ts";

export const describeOptions = {
  name: { type: "string" },
  "no-name": { type: "boolean" },
  "no-about": { type: "boolean" },
} as const;

/** What is named (null: nothing), and what is to change of it: nothing, when only asked for. */
export async function given(
  ctx: Pick<CommandContext, "readStdin">,
  { values, positionals }: { values: OptionValues; positionals: string[] },
  what: "seat" | "line",
): Promise<{
  named: string | null;
  change: { title?: string | null; about?: string | null };
}> {
  const fromInput = positionals.at(-1) === "-";
  const named = fromInput ? positionals.slice(0, -1) : positionals;
  if (named.length > 1 || named[0] === "-") throw new UsageError(`give at most one ${what}`);
  const name = str(values["name"]);
  const noName = values["no-name"] === true;
  const noAbout = values["no-about"] === true;
  if (name !== undefined && noName) throw new UsageError("--name or --no-name, not both");
  if (fromInput && noAbout) throw new UsageError("- or --no-about, not both");
  if (name?.trim() === "") throw new UsageError("--name is empty: --no-name takes it away");
  // An editor or echo ends the line it writes: that is no second line of the description.
  const about = fromInput ? (await ctx.readStdin()).replace(/[\r\n]+$/, "") : undefined;
  if (about?.trim() === "") {
    throw new UsageError("the description on standard input is empty: --no-about takes it away");
  }
  return {
    named: named[0] ?? null,
    change: {
      ...(noName ? { title: null } : name === undefined ? {} : { title: name }),
      ...(noAbout ? { about: null } : about === undefined ? {} : { about }),
    },
  };
}
