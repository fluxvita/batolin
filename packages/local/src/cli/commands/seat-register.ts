// `batolin seat register [<line>:]<name>` (4.1, 4.2, 4.13; 4.14 seat.register): an operator
// registers a seat to send from, or a session registers itself, and gets its credential once.
// `<line>:` registers on that line (the connection's hello carries it); another line given by
// --line or BATOLIN_LINE as well is a usage error, the same one is fine. Without it an
// unclaimed session lands on default (the current line is an operator's only).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { RequestError } from "../../client.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { inTerminal } from "../confirming.ts";
import { noSuchLine } from "../new-line.ts";
import { type Terminal, typeLine } from "../picker.ts";

/** The line and name of `[<line>:]<name>`; the line null when not written. */
export function seatTarget(arg: string): { line: string | null; name: string } {
  const at = arg.indexOf(":");
  if (at < 0) return { line: null, name: arg };
  const line = arg.slice(0, at);
  const name = arg.slice(at + 1);
  if (!isName(line) || name.includes(":")) {
    throw new UsageError("give [<line>:]<name>: a line name, one colon, then the seat's name");
  }
  return { line, name };
}

export const seatRegister: Command = {
  name: "seat register",
  summary: "register a seat and show its credential (shown only once)",
  usage: "batolin seat register [<line>:]<name> [--new-line] [--line <line>]",
  options: { "new-line": { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one name");
    const { line, name } = seatTarget(positionals[0] as string);
    const envLine = ctx.env["BATOLIN_LINE"];
    for (const [other, how] of [
      [ctx.line, "--line"],
      [envLine === "" ? undefined : envLine, "BATOLIN_LINE"],
    ] as const) {
      if (line !== null && other !== undefined && other !== line) {
        throw new UsageError(`${line}:${name} names line ${line}, ${how} line ${other}`);
      }
    }
    const client = await ctx.connect(line === null ? {} : { line });
    type Registered = {
      seat: string;
      instance: string;
      credential?: string;
      recorded?: boolean;
    };
    const register = (create: boolean) =>
      client.request("seat.register", {
        ...{ name, via: "command" },
        ...(create ? { new_line: true } : {}),
      }) as Promise<Registered>;
    let r: Registered;
    try {
      r = await register(values["new-line"] === true);
    } catch (err) {
      const on = client.caller.kind === "adapter" ? "" : client.caller.line;
      const none = noSuchLine(err, on, `batolin seat register ${on}:${name}`);
      const missing = err instanceof RequestError && err.code === "unknown_name";
      if (!missing || client.caller.kind !== "operator" || !inTerminal(ctx)) throw none;
      const term: Terminal = {
        input: ctx.stdin as Terminal["input"],
        output: ctx.stdout,
        signal: ctx.signal,
      };
      const answer = await typeLine(
        term,
        `There is no line ${on} on this computer. Make it? [y/N] `,
      );
      if (typeof answer !== "string" || !/^y(es)?$/i.test(answer)) throw none;
      r = await register(true);
    }
    ctx.emit(r, () =>
      [
        `seat: ${r.seat}`,
        `instance: ${r.instance}`,
        ...(r.credential ? [`credential: ${r.credential}`] : []),
        ...(r.recorded === false
          ? ["closed and opened again, this session has to register again"]
          : []),
        // 4.13 "会话怎么知道 batolin": one fixed line pointing at the guide, with only the seat's
        // name put in (4.6); --json stays seat.register's result as it is.
        `see \`batolin guide\` for how seat ${r.seat} works with batolin`,
      ].join("\n"),
    );
    if (r.credential) {
      ctx.stderr.write(
        "batolin: keep the credential: it is shown only this once; pass it as BATOLIN_CREDENTIAL\n",
      );
    }
    return EXIT.ok;
  },
};
