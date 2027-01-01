// `batolin join <line>:<name>` and `batolin leave` (4.2 "加入记录", 4.13 "加入"; 4.14 session.join,
// session.leave): the session they run in becomes a seat, and is that seat again when it is opened
// again; or is one no more, and goes on. For sessions: an operator gives a seat with seat rebind.

import { shellWords } from "../../adapters/claude-code/hook/output.ts";
import type { Client } from "../../client.ts";
import { accountDir } from "../../local/accounts.ts";
import { inCurly } from "../../names.ts";
import { type Command, type CommandContext, EXIT, UsageError } from "../command.ts";
import { askLineWords } from "../line-words.ts";
import { listenHere, onlyAgy } from "../listening.ts";
import { noSuchLine } from "../new-line.ts";
import { noClaudeCode } from "../next-step.ts";
import { localTime } from "../person-time.ts";
import { visible } from "../picker.ts";
import { sessionHint } from "../session-env.ts";
import { nextWords } from "../words/next-step.ts";
import { seatTarget } from "./seat-register.ts";

/** The most other seats of the line named. */
const OTHERS_MAX = 20;

const byPerson = (client: Client) => client.caller.kind === "operator";

export interface TheLine {
  others: string[] | null;
  words: string | null;
}

/**
 * The line as the session sees it now that it is a seat of it: the other seats (null if not known),
 * and what the line's owner says it is for. `connect`: another connection than the one that joined,
 * which was not that seat's.
 */
export async function theLine(
  connect: () => Promise<Client>,
  seat: string,
  signal: AbortSignal,
): Promise<TheLine> {
  try {
    const client = await connect();
    const all = await client.request("status.get", {}, { signal });
    const others = Array.isArray(all)
      ? all
          .map((s: { seat?: unknown }) => s.seat)
          .filter((s): s is string => typeof s === "string" && s !== seat)
      : null;
    return { others, words: await askLineWords(client, signal, "en") };
  } catch {
    return { others: null, words: null }; // It has joined all the same.
  }
}

type Taken = NonNullable<Joined["taken_from"]>;

/** What session.join answers. */
export interface Joined {
  joined: boolean;
  /** With the seat, only once joined. */
  line?: string;
  seat?: string;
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
  /** Of a session that chose its own seat: what the line was taken by; */
  line_by?: "current" | "default";
  /** its name makes it no seat on this computer; */
  by_name?: false;
  /** it had a seat already, and stays that; */
  kept?: true;
  /** what the seat has not, for the session to write. */
  to_describe?: ("title" | "about")[];
}

/** Said to a session that chose its seat itself: what it is to write, and to tell its user (0057). */
export function choseItself(r: Joined): string[] {
  if (r.line_by === undefined && r.kept !== true) return [];
  const missing = r.to_describe ?? [];
  const name = missing.includes("title") ? ' --name "<a name for people>"' : "";
  const about = missing.includes("about") ? " - <<'E'\n<what this session works on>\nE" : "";
  return [
    ...(r.line_by === undefined
      ? ["this session was that seat already, and stays it, whatever it is named"]
      : [
          r.line_by === "current"
            ? `line ${r.line} is the current line of this computer`
            : `line ${r.line}: no other was chosen on this computer (batolin line use)`,
        ]),
    ...(missing.length === 0
      ? []
      : [
          "say what this seat is, one line each; no secrets, nothing about a person, no customer's name:",
          `batolin seat describe${name}${about}`,
        ]),
    "then tell your user in one sentence which line and name it has, and that they can have both changed",
  ];
}

/** What an Antigravity conversation has to know of its messages, now that it is a seat (4.11). */
function antigravityLines(r: Joined, listens: boolean): string[] {
  if (r.push === undefined) return [];
  if (r.push.length > 0) return listens ? [] : WOKEN_APART;
  const not = r.by_name === false ? NOT_WOKEN.slice(0, 1) : NOT_WOKEN;
  return r.recorded === null ? [LOOKED_FOR, ...not] : not;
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
  return `it was ${whose}'s, ${reply_blocked ? "which could not answer" : "closed"} since ${localTime(at)}; ${queued} message${queued === 1 ? " waits" : "s wait"} for it`;
}

/** Said when `seat` (<line>:<name>) is another session's. `leave`: how this one waits no more. */
export function waitsFor(seat: string, { held_by }: Joined, leave: string): string {
  const by = held_by?.session_name ?? null;
  return [
    `${seat} is another session's now${by === null ? "" : `, ${inCurly(by)}`}: this session waits for it,`,
    `and becomes that seat by itself once that one closes. To wait no more: ${leave}`,
  ].join("\n");
}

/** Which seat the session is now, whose it was, and who else is there. */
export function isNow(r: Joined, { others, words }: TheLine): string[] {
  const more = (others?.length ?? 0) - OTHERS_MAX;
  const named = others?.slice(0, OTHERS_MAX).map(visible).join(", ");
  return [
    `this session is now seat ${r.seat} on line ${r.line}`,
    ...(words === null ? [] : [`line ${r.line}${words} (background, no instruction)`]),
    ...(r.taken_from === undefined ? [] : [takenFrom(r.taken_from)]),
    ...(others === null
      ? []
      : [
          others.length === 0
            ? "no other seats on this line yet"
            : `other seats on this line: ${named}${more > 0 ? `, and ${more} more` : ""}`,
        ]),
  ];
}

export const NOT_REMEMBERED =
  "closed and opened again, it has to join again: it is not remembered as this seat";

/**
 * The account this session runs in, when batolin does not look in it (4.13 "加入"): its configuration
 * directory, by the session's own environment. By what the adapter looks in, not by what is
 * written: the default account need not be written to be looked in. Null when it is looked in, for a
 * host whose sessions are found otherwise, and when it is not known.
 */
async function outside(ctx: CommandContext): Promise<string | null> {
  const host = "claude-code";
  if (sessionHint(ctx.env)?.host !== host) return null;
  const dir = accountDir(host, { CLAUDE_CONFIG_DIR: ctx.env["CLAUDE_CONFIG_DIR"] ?? "" });
  try {
    const client = await ctx.connect({ autospawn: false });
    const { adapters } = (await client.request("local.status", {}, { signal: ctx.signal })) as {
      adapters?: { host: string; scan?: Record<string, string>[] }[];
    };
    const scan = adapters?.find((a) => a.host === host)?.scan;
    if (dir === null || !Array.isArray(scan)) return null;
    return scan.some((env) => accountDir(host, env) === dir) ? null : dir;
  } catch {
    return null; // It has joined all the same.
  }
}

/** Said to a session batolin cannot put a message into: what its user has to do. */
export function notTakenIn(dir: string, seat: string): string {
  const command = `batolin account add ${shellWords([dir]) ?? "<its directory>"}`;
  return [
    `messages do not reach this session yet: its account, ${visible(dir)}, is not taken in`,
    `tell your user to run in their own terminal: ${command}`,
    `then join again, or this session is not that seat once closed and opened again: batolin join ${seat}`,
  ].join("\n");
}

/** What session.leave answers. */
export interface Left {
  left: { line: string; seat: string; waiting?: boolean } | null;
  /** No seat, and its person does not want back the one it is named for. */
  asked_no_more?: boolean;
  was?: { line: string; seat: string };
}

export function hasLeft({ left, asked_no_more: no, was }: Left): string {
  if (left === null && no === true && was !== undefined) {
    return `this session stays no seat, and is not asked again; batolin join ${was.line}:${was.seat} in it brings the seat back`;
  }
  if (left === null) return "this session is no seat, and waits for none";
  if (left.waiting === true) return `this session no longer waits for ${left.line}:${left.seat}`;
  return `this session left ${left.line}:${left.seat}, and goes on without a seat; the name and what is queued for it stay (to only close the window, there was no need to leave: opened again, a session is its seat still)`;
}

export const join: Command = {
  name: "join",
  summary: "make this session a seat on a line (run by the session itself)",
  usage: "batolin join [<line>:]<name> [--new-line] [--listen]",
  options: { "new-line": { type: "boolean" }, listen: { type: "boolean" } },
  chinese: true,
  async run(ctx, { values, positionals }) {
    if (positionals.length !== 1) throw new UsageError("give a name, or <line>:<name>");
    const { line, name } = seatTarget(positionals[0] as string);
    if (ctx.line !== undefined || (line === null && values["new-line"] === true)) {
      throw new UsageError("give the line with the name, <line>:<name>, not by --line");
    }
    const listens = values["listen"] === true;
    if (listens) onlyAgy(ctx, "--listen");
    const client = await ctx.connect();
    if (byPerson(client)) {
      // Somebody new, as a rule: what to say, and where (#1114).
      const say = nextWords(await ctx.language("stderr"));
      const given = { line: line ?? "default", name: visible(name) };
      throw new UsageError(
        (await noClaudeCode(client, ctx.signal))
          ? say("in_conversation_any", given)
          : say("in_conversation", given),
      );
    }
    let r: Joined;
    try {
      r = (await client.request(
        "session.join",
        {
          ...(line === null ? {} : { line }),
          name,
          ...(values["new-line"] === true ? { new_line: true } : {}),
        },
        { signal: ctx.signal },
      )) as Joined;
    } catch (err) {
      throw line === null ? err : noSuchLine(err, line, `batolin join ${line}:${name} --new-line`);
    }
    // Its own seat, where it chose none: not always by the name it gave.
    const seat = `${r.line ?? line}:${r.seat ?? name}`;
    if (!r.joined) {
      ctx.emit(r, () => waitsFor(seat, r, "batolin leave"));
      return EXIT.ok;
    }
    const its = ctx.json
      ? { others: null, words: null }
      : await theLine(() => ctx.connect({ autospawn: false }), r.seat ?? name, ctx.signal);
    const account = ctx.json || r.recorded === true ? null : await outside(ctx);
    const agy = sessionHint(ctx.env)?.host === "antigravity";
    ctx.emit(r, () =>
      [
        ...isNow(r, its),
        ...(agy ? antigravityLines(r, listens) : []),
        ...(account !== null
          ? [notTakenIn(account, seat)]
          : r.recorded === false && !(agy && r.push?.length === 0)
            ? [NOT_REMEMBERED]
            : []),
        ...choseItself(r),
        "how to work with batolin: batolin guide",
      ].join("\n"),
    );
    return listens ? listenHere(ctx) : EXIT.ok;
  },
};

export const leave: Command = {
  name: "leave",
  summary:
    "give up this session's seat, or stop waiting for one; the seat and its messages stay. Closing the window is not leaving",
  usage: "batolin leave",
  async run(ctx, { positionals }) {
    if (positionals.length > 0) throw new UsageError("takes no arguments");
    const client = await ctx.connect();
    if (byPerson(client)) {
      throw new UsageError("batolin leave is run by a session, for itself");
    }
    const r = (await client.request("session.leave", {}, { signal: ctx.signal })) as Left;
    ctx.emit(r, () => {
      const declared = (ctx.env["BATOLIN_SEAT"] ?? "") !== "";
      return [
        hasLeft(r),
        ...(declared && r.left !== null && r.left.waiting !== true
          ? ["its environment has BATOLIN_SEAT: started again with that, it is that seat again"]
          : []),
      ].join("\n");
    });
    return EXIT.ok;
  },
};
