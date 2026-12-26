// `batolin session ls` (4.13; 4.14 session.list, decision 0057): the sessions open on this computer,
// which seat each is, and which a seat can be given to. Only the person may ask.

import { type Client, RequestError } from "../../client.ts";
import { quoted } from "../../names.ts";
import { table } from "../../render.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { olderProcess } from "../older-process.ts";
import { readWasSeat, wasSeatNote } from "../was-seat.ts";

interface Listed {
  host: string;
  session_id: string;
  session_name: string | null;
  account_label: string | null;
  cwd: string | null;
  busy: boolean | null;
  seat: { line: string; seat: string } | null;
  why_not: string | null;
  /** 4.14 `was_seat`; an older local process does not say. */
  was_seat?: unknown;
}

/** Why a seat cannot be given to it, but for its being one, which its own column says. */
const WHY_NOT: Readonly<Record<string, string>> = {
  is_seat: "",
  started_by_batolin: "started by batolin: takes no other seat",
  host_off: "its program is not enabled in batolin",
};

/** Why it takes no seat; else the seat it is still named for, and is not any more. */
function noteOf(s: Listed): string {
  if (s.why_not !== null) return WHY_NOT[s.why_not] ?? s.why_not;
  const was = readWasSeat(s.was_seat);
  return was === null ? "" : `named like a seat, and is none: ${wasSeatNote(was, "en")}`;
}

/** Whether a session of Antigravity's could be open and not be here (4.11): it is used here. */
async function hasAntigravity(client: Client, ctx: CommandContext, all: Listed[]) {
  if (all.some((s) => s.host === "antigravity")) return true;
  try {
    const s = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      configured_accounts?: { host: string }[] | null;
    };
    return (s.configured_accounts ?? []).some((a) => a.host === "antigravity");
  } catch (err) {
    if (err instanceof RequestError) return false;
    throw err;
  }
}

export const sessionLs: Command = {
  name: "session ls",
  summary: "list the sessions open on this computer, and which seat each is",
  usage: "batolin session ls",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const client = await ctx.connect();
    let r: { sessions: Listed[]; more: number };
    try {
      r = (await client.request("session.list", {}, { signal: ctx.signal })) as typeof r;
    } catch (err) {
      throw err instanceof RequestError ? olderProcess(err) : err;
    }
    const some = !ctx.json && (await hasAntigravity(client, ctx, r.sessions));
    ctx.emit(r, () => {
      const rows = r.sessions.map((s) => [
        s.host,
        s.session_name === null ? "-" : quoted(s.session_name),
        s.busy === null ? "-" : s.busy ? "busy" : "idle",
        s.seat === null ? "-" : `${s.seat.line}:${s.seat.seat}`,
        // Quoted too: a directory can be named like the columns after it, the id among them.
        s.cwd === null ? "-" : quoted(s.cwd),
        s.account_label === null ? "-" : quoted(s.account_label),
        s.session_id,
        noteOf(s),
      ]);
      return [
        rows.length === 0
          ? "no open sessions"
          : table(
              ["HOST", "NAME", "STATE", "SEAT", "DIRECTORY", "ACCOUNT", "SESSION", "NOTE"],
              rows,
            ).trimEnd(),
        ...(r.more > 0 ? [`and ${r.more} more, not listed`] : []),
        ...(some
          ? [
              "of Antigravity's conversations, only those that are seats, or are named like one, are known here",
            ]
          : []),
      ].join("\n");
    });
    return EXIT.ok;
  },
};
