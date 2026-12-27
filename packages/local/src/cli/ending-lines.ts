// The lines removed on another computer and still here (5.0 "line 被删除", local.status
// `ending_lines`), as status and doctor say them: which, by whom, when they go, and what to do. And
// the removals that stopped half-way here (4.13, `stopped_removals`), and the seats somebody took out
// of config.json by hand (4.8, `undeclared_seats`).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { inCurly, quoted } from "../names.ts";
import { seen } from "../seen.ts";
import type { Language } from "./words/catalogue.ts";
import { sharedWords } from "./words/shared.ts";

export interface EndingLine {
  line: string;
  /** The device it was confirmed on; null on a collaborator's computer. */
  by: string | null;
  /** When it goes from here (Unix ms); null: never by itself. */
  clears_at: number | null;
  /** On a collaborator's: the owner's account, when the line went with it. */
  owner_removed?: string;
}

/** Of local.status, whatever batolin it is of: what is not of the shape is left out. */
export function endingLines(local: { ending_lines?: unknown }): EndingLine[] {
  if (!Array.isArray(local.ending_lines)) return [];
  return local.ending_lines.filter(
    (e): e is EndingLine =>
      typeof e === "object" &&
      e !== null &&
      isName(e.line) &&
      (e.by === null || typeof e.by === "string") &&
      (e.owner_removed === undefined || typeof e.owner_removed === "string") &&
      (e.clears_at === null || Number.isFinite(new Date(e.clears_at).getTime())),
  );
}

/** A day as the person's calendar has it, with the time: 2026-12-31 15:04. */
function when(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function endingLineText(e: EndingLine, language: Language): string {
  const say = sharedWords(language);
  const { line } = e;
  if (e.clears_at === null && e.owner_removed !== undefined) {
    return say("gone_with_owner", { line, owner: seen(e.owner_removed) });
  }
  if (e.clears_at === null) return say("gone_by_owner", { line });
  const its = { line, time: when(e.clears_at) };
  if (e.by === null) return say("clears", its);
  return say("clears_by", { ...its, device: language === "zh" ? quoted(e.by) : inCurly(e.by) });
}

export interface LeftLine {
  line: string;
  owner: string;
  /** Unix seconds. */
  at: number;
}

/** Another person's lines this user is no longer on, still here (local.status `left_lines`, 5.0). */
export function leftLines(local: { left_lines?: unknown }): LeftLine[] {
  if (!Array.isArray(local.left_lines)) return [];
  return local.left_lines.filter(
    (l): l is LeftLine =>
      typeof l === "object" &&
      l !== null &&
      isName(l.line) &&
      typeof l.owner === "string" &&
      Number.isFinite(new Date(l.at * 1000).getTime()),
  );
}

export function leftLineText(l: LeftLine, language: Language): string {
  const its = { line: l.line, user: seen(l.owner), time: when(l.at * 1000) };
  return sharedWords(language)("off_line", its);
}

export interface StoppedRemoval {
  line: string;
  /** The last step done: begun, let_go, cleared, undeclared, moved. */
  after: string;
  why: string;
}

/** Of local.status; what is not of the shape is left out. */
export function stoppedRemovals(local: { stopped_removals?: unknown }): StoppedRemoval[] {
  if (!Array.isArray(local.stopped_removals)) return [];
  return local.stopped_removals.filter(
    (r): r is StoppedRemoval =>
      typeof r === "object" &&
      r !== null &&
      isName(r.line) &&
      typeof r.after === "string" &&
      typeof r.why === "string",
  );
}

export function stoppedRemovalText(r: StoppedRemoval, language: Language): string {
  const cleared = ["cleared", "undeclared", "moved"].includes(r.after);
  const its = { line: r.line, why: seen(r.why) };
  return sharedWords(language)(cleared ? "removal_cleared" : "removal", its);
}

export interface UndeclaredSeat {
  line: string;
  seat: string;
  queued: number;
  /** When its name and its messages go (Unix ms). */
  drops_at: number;
}

/** Of local.status; what is not of the shape is left out. */
export function undeclaredSeats(local: { undeclared_seats?: unknown }): UndeclaredSeat[] {
  if (!Array.isArray(local.undeclared_seats)) return [];
  return local.undeclared_seats.filter(
    (u): u is UndeclaredSeat =>
      typeof u === "object" &&
      u !== null &&
      isName(u.line) &&
      isName(u.seat) &&
      Number.isSafeInteger(u.queued) &&
      Number.isFinite(new Date(u.drops_at).getTime()),
  );
}

/** `now`: a time already past is one that waits for its session to stop. */
export function undeclaredSeatText(
  u: UndeclaredSeat,
  language: Language,
  now = Date.now(),
): string {
  const say = sharedWords(language);
  const seat = `${u.line}:${u.seat}`;
  if (u.queued === 0) return say("undeclared", { seat });
  if (u.drops_at <= now) return say("undeclared_stopped", { seat, n: u.queued });
  const at = new Date(u.drops_at);
  const two = (n: number) => String(n).padStart(2, "0");
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return say("undeclared_at", { seat, n: u.queued, time });
}
