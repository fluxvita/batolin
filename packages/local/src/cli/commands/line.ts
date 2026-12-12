// `batolin line ls` (4.13; 4.14 line.list): the lines and their counts. Which lines a caller
// sees is the local process's to decide (an operator every line of the device, a session its
// own); the command shows what it gets. `batolin line init <line>` (4.14 line.init, 0020): a
// line made before any seat is on it, with its default rules file to change first.

import { table } from "../../render.ts";
import { type Command, EXIT, UsageError } from "../command.ts";
import { isSession, SetupRecorder } from "../setup-run.ts";

interface LineSummary {
  line: string;
  seats: number;
  sources: number;
  messages_hour: number;
  limited_hour: number;
  blocked: number;
  failed: number;
  rules: { state: string; since: string | null };
}

/**
 * `ok`, `invalid`, `pending` (a line on the cloud whose rules are not pulled yet, 5.0), or
 * `stale since <time>` (the time of the version in use, 4.15).
 */
function rulesText(rules: LineSummary["rules"]): string {
  return rules.state === "stale" && rules.since !== null
    ? `stale since ${rules.since}`
    : rules.state;
}

export const lineLs: Command = {
  name: "line ls",
  summary: "list the lines with their seats, sources, messages and rules",
  usage: "batolin line ls",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const client = await ctx.connect();
    const lines = (await client.request("line.list", {}, { signal: ctx.signal })) as LineSummary[];
    ctx.emit(lines, () =>
      lines.length === 0
        ? "no lines"
        : table(
            ["LINE", "SEATS", "SOURCES", "MSG/H", "LIMITED/H", "BLOCKED", "FAILED", "RULES"],
            lines.map((l) => [
              l.line,
              String(l.seats),
              String(l.sources),
              String(l.messages_hour),
              String(l.limited_hour),
              String(l.blocked),
              String(l.failed),
              rulesText(l.rules),
            ]),
          ),
    );
    return EXIT.ok;
  },
};

export const lineInit: Command = {
  name: "line init",
  summary: "make a line before any seat is on it, with its default rules file to change first",
  usage: "batolin line init <line>",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one line");
    const line = positionals[0] as string;
    const client = await ctx.connect();
    const r = (await client.request("line.init", { line }, { signal: ctx.signal })) as {
      path: string;
      created: boolean;
      reason: string | null;
    };
    ctx.emit(r, () =>
      r.created
        ? `made line ${line}: its default rules are in ${r.path}; change them there before opening sessions`
        : r.reason === "adopted_missing"
          ? `line ${line}'s rules file was adopted and is gone: nothing written (batolin rules forget ${line} writes the default file again)`
          : `line ${line} has a rules file already: ${r.path} (nothing written)`,
    );
    return EXIT.ok;
  },
};

export const lineUse: Command = {
  name: "line use",
  summary: "set the current line: the one commands without a line act on (4.13)",
  usage: "batolin line use <line>",
  async run(ctx, { positionals }) {
    if (positionals.length !== 1) throw new UsageError("takes one line");
    const line = positionals[0] as string;
    const client = await ctx.connect();
    // A setup command (4.13 "接入命令"): sessions too, the change recorded before it is made
    // (no file: the current line is the local process's own state).
    await new SetupRecorder(ctx, client, await isSession(ctx, client), "line use").before([]);
    const r = await client.request("line.use", { line }, { signal: ctx.signal });
    ctx.emit(r, () => `the current line is ${line} now: commands without a line act on it`);
    return EXIT.ok;
  },
};
