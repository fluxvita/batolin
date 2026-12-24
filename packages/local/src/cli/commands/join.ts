// `batolin join <line>:<name>` and `batolin leave` (4.2 "加入记录", 4.13 "加入"; 4.14 session.join,
// session.leave): the session they run in becomes a seat, and is that seat again when it is opened
// again; or is one no more, and goes on. For sessions: an operator gives a seat with seat rebind.

import type { Client } from "../../client.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { noSuchLine } from "../new-line.ts";
import { visible } from "../picker.ts";
import { sessionHint } from "../session-env.ts";
import { seatTarget } from "./seat-register.ts";

/** The most other seats of the line named. */
const OTHERS_MAX = 20;

function forSessions(client: Client, command: string): void {
  if (client.caller.kind !== "operator") return;
  throw new UsageError(
    `batolin ${command} is run by a session, for itself; from a terminal, give a session a seat with batolin seat rebind`,
  );
}

/** The other seats of the line, as the session sees them now that it is one; null if not known. */
async function otherSeats(ctx: CommandContext, seat: string): Promise<string[] | null> {
  try {
    // Another connection: the one that joined was not that seat's.
    const client = await ctx.connect({ autospawn: false });
    const all = await client.request("status.get", {}, { signal: ctx.signal });
    if (!Array.isArray(all)) return null;
    return all
      .map((s: { seat?: unknown }) => s.seat)
      .filter((s): s is string => typeof s === "string" && s !== seat);
  } catch {
    return null; // It has joined all the same.
  }
}

type Taken = NonNullable<Joined["taken_from"]>;

interface Joined {
  joined: boolean;
  line: string;
  seat: string;
  recorded?: boolean;
  /** What it can be pushed; absent from an older local process. */
  push?: string[];
  held_by?: { session_name: string | null; since: string };
  taken_from?: {
    session_name: string | null;
    closed_since: string;
    reply_blocked?: true;
    queued: number;
  };
}

/**
 * An Antigravity conversation whose title is no seat's: its adapter does not have it (it reports
 * only those titled so, 4.11), so nothing wakes it, and nothing keeps the seat for it.
 */
const notWoken = (ctx: CommandContext, r: Joined) =>
  r.push?.length === 0 && sessionHint(ctx.env)?.host === "antigravity";
const NOT_WOKEN = [
  "messages do not wake this conversation: it sees them when its next turn starts; another session that joins this seat takes it",
  "to keep the seat, title it <line>:<name> in Antigravity's app (agy itself cannot set a title); messages then wake it too, if it is a conversation of agy, not of the app",
];

/** Whose seat it was: a session closed for long (4.2), or unable to answer for as long. */
function takenFrom({ session_name: by, closed_since: at, reply_blocked, queued }: Taken): string {
  const whose = by === null ? "another session" : `“${visible(by)}”`;
  return `it was ${whose}'s, ${reply_blocked ? "which could not answer" : "closed"} since ${at}; ${queued} message${queued === 1 ? " waits" : "s wait"} for it`;
}

export const join: Command = {
  name: "join",
  summary: "make this session a seat on a line (run by the session itself)",
  usage: "batolin join <line>:<name> [--new-line]",
  options: { "new-line": { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give <line>:<name>");
    const { line, name } = seatTarget(positionals[0] as string);
    if (line === null || ctx.line !== undefined) {
      throw new UsageError("give the line with the name, <line>:<name>, not by --line");
    }
    const client = await ctx.connect();
    forSessions(client, "join");
    let r: Joined;
    try {
      r = (await client.request(
        "session.join",
        { line, name, ...(values["new-line"] === true ? { new_line: true } : {}) },
        { signal: ctx.signal },
      )) as Joined;
    } catch (err) {
      throw noSuchLine(err, line, `batolin join ${line}:${name}`);
    }
    if (!r.joined) {
      const by = r.held_by?.session_name ?? null;
      ctx.emit(r, () =>
        [
          `${line}:${name} is another session's now${by === null ? "" : `, “${visible(by)}”`}: this session waits for it,`,
          "and becomes that seat by itself once that one closes. To wait no more: batolin leave",
        ].join("\n"),
      );
      return EXIT.ok;
    }
    const others = ctx.json ? null : await otherSeats(ctx, name);
    ctx.emit(r, () =>
      [
        `this session is now seat ${name} on line ${line}`,
        ...(r.taken_from === undefined ? [] : [takenFrom(r.taken_from)]),
        ...(others === null
          ? []
          : [
              others.length === 0
                ? "no other seats on this line yet"
                : `other seats on this line: ${others.slice(0, OTHERS_MAX).map(visible).join(", ")}${
                    others.length > OTHERS_MAX ? `, and ${others.length - OTHERS_MAX} more` : ""
                  }`,
            ]),
        ...(notWoken(ctx, r)
          ? NOT_WOKEN
          : r.recorded === false
            ? ["closed and opened again, it has to join again: it is not remembered as this seat"]
            : []),
        "how to work with batolin: batolin guide",
      ].join("\n"),
    );
    return EXIT.ok;
  },
};

export const leave: Command = {
  name: "leave",
  summary: "leave this session's seat, or stop waiting for one; the session goes on",
  usage: "batolin leave",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const client = await ctx.connect();
    forSessions(client, "leave");
    const r = (await client.request("session.leave", {}, { signal: ctx.signal })) as {
      left: { line: string; seat: string; waiting?: boolean } | null;
    };
    ctx.emit(r, () => {
      if (r.left === null) return "this session is no seat, and waits for none";
      if (r.left.waiting === true) {
        return `this session no longer waits for ${r.left.line}:${r.left.seat}`;
      }
      const declared = (ctx.env["BATOLIN_SEAT"] ?? "") !== "";
      return [
        `this session left ${r.left.line}:${r.left.seat}, and goes on without a seat; the name and what is queued for it stay`,
        ...(declared
          ? ["its environment has BATOLIN_SEAT: started again with that, it is that seat again"]
          : []),
      ].join("\n");
    });
    return EXIT.ok;
  },
};
