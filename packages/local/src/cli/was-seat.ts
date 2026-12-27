// Why a session named for a seat is not that seat, and what to do (4.2 "离开", #866): said beside the
// seats (status, doctor) and beside the session (session ls), from one place.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { WasSeat } from "../local/was-seat.ts";
import { type Language, ours } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";
import { wasSeatWords } from "./words/was-seat.ts";

/** What the local process says of it; null when that is nothing this command knows. */
export function readWasSeat(value: unknown): WasSeat | null {
  if (typeof value !== "object" || value === null) return null;
  const w = value as Record<string, unknown>;
  const known = ["left", "unregistered", "rebound", "superseded"].includes(String(w["reason"]));
  if (!isName(w["line"]) || !isName(w["seat"]) || !known) return null;
  return {
    ...{ line: w["line"], seat: w["seat"], reason: w["reason"] as WasSeat["reason"] },
    at: typeof w["at"] === "string" && !Number.isNaN(Date.parse(w["at"])) ? w["at"] : null,
    held: w["held"] === true,
    waiting: typeof w["waiting"] === "number" ? w["waiting"] : null,
    asked_no_more: w["asked_no_more"] === true,
  };
}

/** A day as the person's calendar has it. */
export function dayOf(at: string, language: Language): string {
  const d = new Date(at);
  return language === "zh"
    ? `${d.getMonth() + 1} 月 ${d.getDate()} 日`
    : new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(d);
}

/** A moment, to the minute, by this computer's clock. */
export function momentOf(at: number, language: Language): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${dayOf(d.toISOString(), language)} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function wasSeatNote(was: WasSeat, language: Language): string {
  const say = sharedWords(language);
  const on = ours(was.at === null ? "" : say("was_on", { date: ours(dayOf(was.at, language)) }));
  const seat = `${was.line}:${was.seat}`;
  if (was.reason === "rebound" || was.reason === "superseded") {
    return was.held ? say("was_given", { on, seat }) : say("was_free", { seat });
  }
  if (was.held) return say("was_held", { seat });
  return say(was.reason === "left" ? "was_left" : "was_removed", { on, seat });
}

/** Why, and what brings it back, of the three ways it comes to that and how the seat is now. */
function told(was: WasSeat, say: ReturnType<typeof wasSeatWords>, language: Language) {
  const on = ours(was.at === null ? "" : say("on", { date: ours(dayOf(was.at, language)) }));
  const given = was.reason === "rebound" || was.reason === "superseded";
  const removed = was.reason === "unregistered";
  if (was.held) {
    const why = say(given ? "given" : removed ? "removed_held" : "left_held", { on });
    return { why, how: "wait_for" } as const;
  }
  if (removed) return { why: say("removed", { on }), how: "make_anew" } as const;
  const n = was.waiting ?? 0;
  const why = given
    ? say("given_free")
    : n > 0
      ? say("left_waiting", { on, n })
      : say("left", { on });
  return { why, how: "take_again" } as const;
}

/** For the person, as they open the session again (4.13): what it is, why, and what brings it back. */
export function wasSeatForPerson(was: WasSeat, language: Language, now: number): string {
  const say = wasSeatWords(language);
  const { why, how } = told(was, say, language);
  const join = say("join", { line: was.line, name: was.seat });
  return say("named", {
    ...{ seat: `${was.line}:${was.seat}`, why: ours(why) },
    ...{ how: ours(say(how, { join: ours(join) })), when: ours(momentOf(now, language)) },
  });
}

/**
 * For a host whose window shows the person what the session is told (Antigravity, 4.11): what it is
 * and why, for the person, in their language; then a line for the session, in English, short, for
 * the person sees it too. It stays in the session's context, so that line says how to look again.
 */
export function wasSeatInWindow(
  was: WasSeat,
  command: string,
  language: Language,
  now: number,
): string {
  const say = wasSeatWords(language);
  const { why, how } = told(was, say, language);
  const seat = `${was.line}:${was.seat}`;
  const gone = how === "make_anew" ? " (what waited for the old one is gone)" : "";
  const waits = how === "wait_for" ? " (it then waits for the seat)" : "";
  return (
    `${say("in_window", { seat, why: ours(why), when: ours(momentOf(now, language)) })}\n` +
    `(For the agent: do not join by yourself. When the seat is needed, ask your user first, ` +
    `unless they have asked for it already${gone}. ` +
    `Yes: ${command} join ${seat}${waits}. No: ${command} leave. ` +
    `Whether this still holds: ${command} status.)`
  );
}

const ASK = {
  take_again: "whether to take the seat again",
  make_anew: "whether to make the seat anew (what waited for it is gone)",
  wait_for: "whether to wait for the seat",
} as const;

/**
 * The same for the session, in English: it asks before it joins, and never joins by itself. It stays
 * in the session's context, also once it is a seat again: so it says that it may hold no more.
 */
export function wasSeatForSession(was: WasSeat, command: string, now: number): string {
  const { why, how } = told(was, wasSeatWords("en"), "en");
  const seat = `${was.line}:${was.seat}`;
  return (
    `batolin, as of ${momentOf(now, "en")}: this session is named ${seat}, but it is no seat, so it ` +
    `gets no messages and can send none. ${why} When your user asks for something that needs the seat, say so first and ask: ` +
    `${ASK[how]}. If they say yes, or have asked already for this session to be that seat, run: ` +
    `${command} join ${seat}. If they say no, run: ${command} leave (you are not told of this ` +
    "again). Do not join by yourself. If it has joined a seat since then, this no longer holds; " +
    `${command} status tells.`
  );
}
