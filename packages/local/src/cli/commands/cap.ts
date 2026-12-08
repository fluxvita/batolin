// `batolin cap set <subject> <now|turn|passive|hold|none>` (4.6, 4.13; 4.14 cap.set): this
// seat's ceiling on how intrusively a subject's messages may reach it; `none` removes it.

import { MODES } from "@fluxvita/batolin-protocol/rules.ts";
import { type Command, EXIT, UsageError } from "../command.ts";

export const capSet: Command = {
  name: "cap set",
  summary: "set this seat's delivery ceiling for a subject (none removes it)",
  usage: "batolin cap set <subject> <now|turn|passive|hold|none>",
  async run(ctx, { positionals }) {
    const [subject, mode, ...rest] = positionals;
    if (subject === undefined || mode === undefined || rest.length > 0) {
      throw new UsageError("give a subject and a mode");
    }
    if (mode !== "none" && !MODES.includes(mode as (typeof MODES)[number])) {
      throw new UsageError("the mode is one of now, turn, passive, hold, none");
    }
    const client = await ctx.connect();
    const r = await client.request(
      "cap.set",
      { subject, deliver: mode === "none" ? null : mode },
      { signal: ctx.signal },
    );
    ctx.emit(r, () =>
      mode === "none"
        ? `removed the ceiling for ${subject}`
        : `the ceiling for ${subject} is ${mode}`,
    );
    return EXIT.ok;
  },
};
