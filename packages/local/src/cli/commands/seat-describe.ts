// `batolin seat describe` (4.13 "席位的名称和描述"; 4.14 seat.describe, decision 0057): a seat's
// name and what it is for, read or changed. The person says which seat, one on this computer; a
// session has its own only. The name is for people to read: commands take the seat's, always.

import { RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { olderProcess } from "../older-process.ts";
import { str } from "../text.ts";
import { seatTarget } from "./seat-register.ts";

/** What there is of it, quoted, or that there is none. */
const said = (v: unknown): string => (typeof v === "string" ? quoted(v) : "-");

export const seatDescribe: Command = {
  name: "seat describe",
  summary: "show or change a seat's name and what it is for (a session: its own)",
  usage:
    "batolin seat describe [[<line>:]<seat>] [--name <name> | --no-name] [--no-about] [-]   (- reads the description from standard input, one line; nothing given: shows them)",
  options: {
    name: { type: "string" },
    "no-name": { type: "boolean" },
    "no-about": { type: "boolean" },
  },
  async run(ctx, { values, positionals }) {
    const fromInput = positionals.at(-1) === "-";
    const named = fromInput ? positionals.slice(0, -1) : positionals;
    if (named.length > 1 || named[0] === "-") throw new UsageError("give at most one seat");
    const name = str(values["name"]);
    const noName = values["no-name"] === true;
    const noAbout = values["no-about"] === true;
    if (name !== undefined && noName) throw new UsageError("--name or --no-name, not both");
    if (fromInput && noAbout) throw new UsageError("- or --no-about, not both");
    if (name?.trim() === "") throw new UsageError("--name is empty: --no-name takes it away");
    const target = named[0] === undefined ? null : seatTarget(named[0]);
    if (target !== null && target.line !== null && (ctx.line ?? target.line) !== target.line) {
      throw new UsageError(`${named[0]} names line ${target.line}, --line line ${ctx.line}`);
    }
    // An editor or echo ends the line it writes: that is no second line of the description.
    const about = fromInput ? (await ctx.readStdin()).replace(/[\r\n]+$/, "") : undefined;
    if (about?.trim() === "") {
      throw new UsageError("the description on standard input is empty: --no-about takes it away");
    }
    const client = await ctx.connect(target?.line ? { line: target.line } : {});
    if (target === null && client.caller.kind === "operator") {
      throw new UsageError("say which seat: batolin seat describe <seat>");
    }
    const change = {
      ...(noName ? { title: null } : name === undefined ? {} : { title: name }),
      ...(noAbout ? { about: null } : about === undefined ? {} : { about }),
    };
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
