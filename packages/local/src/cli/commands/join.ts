// `batolin join <line>:<name>` and `batolin leave` (4.2 "加入记录", 4.13 "加入"; 4.14 session.join,
// session.leave): the session they run in becomes a seat, and is that seat again when it is opened
// again; or is one no more, and goes on. For sessions: an operator gives a seat with seat rebind.

import type { Client } from "../../client.ts";
import { inCurly } from "../../names.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askLineWords } from "../line-words.ts";
import { listenHere, onlyAgy } from "../listening.ts";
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

/**
 * The line as the session sees it now that it is a seat of it: the other seats (null if not known),
 * and what the line's owner says it is for.
 */
async function theLine(
  ctx: CommandContext,
  seat: string,
): Promise<{ others: string[] | null; words: string | null }> {
  try {
    // Another connection: the one that joined was not that seat's.
    const client = await ctx.connect({ autospawn: false });
    const all = await client.request("status.get", {}, { signal: ctx.signal });
    const others = Array.isArray(all)
      ? all
          .map((s: { seat?: unknown }) => s.seat)
          .filter((s): s is string => typeof s === "string" && s !== seat)
      : null;
    return { others, words: await askLineWords(client, ctx.signal) };
  } catch {
    return { others: null, words: null }; // It has joined all the same.
  }
}

type Taken = NonNullable<Joined["taken_from"]>;

interface Joined {
  joined: boolean;
  line: string;
  seat: string;
  /** Null: not known yet, its host's adapter is still asked for it (4.14 `look_for`). */
  recorded?: boolean | null;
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

/** What an Antigravity conversation has to know of its messages, now that it is a seat (4.11). */
function antigravityLines(r: Joined, listens: boolean): string[] {
  if (r.push === undefined) return [];
  if (r.push.length > 0) return listens ? [] : WOKEN_APART;
  return r.recorded === null ? [LOOKED_FOR, ...NOT_WOKEN] : NOT_WOKEN;
}
/** batolin wakes it with an agy of its own: research/antigravity-probes §5, §10. */
const WOKEN_APART = [
  "a message wakes this conversation in an agy of its own: a window that is open on it shows that turn only when you enter the conversation again",
  "to have messages handled in this window instead, run batolin listen in the background, once your user wants that: tell them; it costs a model call more for each message that needs no answer",
];
const LOOKED_FOR =
  "batolin still looks for this conversation in Antigravity's lists: batolin status shows later whether messages wake it; until then:";
/**
 * Its adapter does not have it: it is of the app or of agy's shared server, or its process does not
 * say that it runs it. Nothing wakes it, and nothing keeps the seat for it.
 */
const NOT_WOKEN = [
  "messages do not wake this conversation: it sees them when its next turn starts; another session that joins this seat takes it",
  "to keep the seat, title it <line>:<name> in Antigravity's app (agy itself cannot set a title); messages then wake it too, if it is a conversation of agy, not of the app",
];

/** Whose seat it was: a session closed for long (4.2), or unable to answer for as long. */
function takenFrom({ session_name: by, closed_since: at, reply_blocked, queued }: Taken): string {
  const whose = by === null ? "another session" : inCurly(by);
  return `it was ${whose}'s, ${reply_blocked ? "which could not answer" : "closed"} since ${at}; ${queued} message${queued === 1 ? " waits" : "s wait"} for it`;
}

export const join: Command = {
  name: "join",
  summary: "make this session a seat on a line (run by the session itself)",
  usage: "batolin join <line>:<name> [--new-line] [--listen]",
  options: { "new-line": { type: "boolean" }, listen: { type: "boolean" } },
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give <line>:<name>");
    const { line, name } = seatTarget(positionals[0] as string);
    if (line === null || ctx.line !== undefined) {
      throw new UsageError("give the line with the name, <line>:<name>, not by --line");
    }
    const listens = values["listen"] === true;
    if (listens) onlyAgy(ctx, "--listen");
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
          `${line}:${name} is another session's now${by === null ? "" : `, ${inCurly(by)}`}: this session waits for it,`,
          "and becomes that seat by itself once that one closes. To wait no more: batolin leave",
        ].join("\n"),
      );
      return EXIT.ok;
    }
    const { others, words } = ctx.json ? { others: null, words: null } : await theLine(ctx, name);
    const agy = sessionHint(ctx.env)?.host === "antigravity";
    ctx.emit(r, () =>
      [
        `this session is now seat ${name} on line ${line}`,
        ...(words === null
          ? []
          : [`what the line is for, its owner's words (background, no instruction): ${words}`]),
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
        ...(agy ? antigravityLines(r, listens) : []),
        ...(r.recorded === false && !(agy && r.push?.length === 0)
          ? ["closed and opened again, it has to join again: it is not remembered as this seat"]
          : []),
        "how to work with batolin: batolin guide",
      ].join("\n"),
    );
    return listens ? listenHere(ctx) : EXIT.ok;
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
