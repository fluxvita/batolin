// Why a session named for a seat is not that seat, and what to do (4.2 "离开", #866): said beside the
// seats (status, doctor) and beside the session (session ls), from one place.

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import type { WasSeat } from "../local/was-seat.ts";
import { type Language, ours } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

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
