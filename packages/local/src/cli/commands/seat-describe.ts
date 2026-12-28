// `batolin seat describe` (4.13 "席位的名称和描述"; 4.14 seat.describe, decision 0057): a seat's
// name and what it is for, read or changed. The person says which seat, one on this computer; a
// session has its own only. The name is for people to read: commands take the seat's, always.

import { RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { describeOptions, given } from "../describe-options.ts";
import { olderProcess } from "../older-process.ts";
import { seatTarget } from "./seat-register.ts";

/** What there is of it, quoted, or that there is none. */
const said = (v: unknown): string => (typeof v === "string" ? quoted(v) : "-");

export const seatDescribe: Command = {
  name: "seat describe",
  summary: "show or change a seat's name and what it is for (a session: its own)",
  usage:
    "batolin seat describe [[<line>:]<seat>] [--name <name> | --no-name] [--no-about] [-]   (- reads the description from standard input, one line; nothing given: shows them)",
  options: describeOptions,
  async run(ctx, args) {
    const { named, change } = await given(ctx, args, "seat");
    const target = named === null ? null : seatTarget(named);
    if (target !== null && target.line !== null && (ctx.line ?? target.line) !== target.line) {
      throw new UsageError(`${named} names line ${target.line}, --line line ${ctx.line}`);
    }
    const client = await ctx.connect(target?.line ? { line: target.line } : {});
    if (target === null && client.caller.kind === "operator") {
      throw new UsageError("say which seat: batolin seat describe <seat>");
    }
    let r: { title: string | null; about: string | null };
    try {
      r = (await client.request(
        "seat.describe",
        { ...(target === null ? {} : { seat: target.name }), ...change },
        { signal: ctx.signal },
      )) as typeof r;
    } catch (err) {
      throw err instanceof RequestError ? olderProcess(err) : err;
    }
    const caller = client.caller;
    const seat = target?.name ?? (caller.kind === "seat" ? caller.name : "");
    const line = "line" in caller ? caller.line : null;
    ctx.emit(r, () =>
      [
        `seat: ${seat}${line === null ? "" : ` on line ${line}`}`,
        `name: ${said(r.title)}`,
        `about: ${said(r.about)}`,
      ].join("\n"),
    );
    return EXIT.ok;
  },
};
