// The lines removed on another computer and still here (5.0 "line 被删除", local.status
// `ending_lines`), as status and doctor say them: which, by whom, when they go, and what to do. And
// the removals that stopped half-way here (4.13, `stopped_removals`), and the seats somebody took out
// of config.json by hand (4.8, `undeclared_seats`).

import { isName } from "@fluxvita/batolin-protocol/names.ts";
import { inCurly } from "../names.ts";
import { seen } from "../seen.ts";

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

export function endingLineText(e: EndingLine): string {
  const { line } = e;
  if (e.clears_at === null && e.owner_removed !== undefined) {
    return `the line ${line} is gone from the hub: its owner ${seen(e.owner_removed)} was removed by the hub's administrator. What is on this computer stays, as a line of its own: batolin line remove ${line} clears it, batolin line keep ${line} keeps it and says no more`;
  }
  if (e.clears_at === null) {
    return `line ${line} was removed by its owner; what is on this computer stays, as a line of its own: batolin line remove ${line} clears it, batolin line keep ${line} keeps it and says no more`;
  }
  const where =
    e.by === null ? "on another of your computers" : `on your computer ${inCurly(e.by)}`;
  return `line ${line} was removed ${where}: its seats and messages here are cleared on ${when(e.clears_at)}. To keep it, on this computer only: batolin line keep ${line}; to clear it now: batolin line remove ${line}`;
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

export function stoppedRemovalText(r: StoppedRemoval): string {
  const cleared = ["cleared", "undeclared", "moved"].includes(r.after);
  const rest = cleared ? "its seats and messages are gone already, and the rest" : "it";
  return `removing line ${r.line} stopped half-way: ${seen(r.why)}; ${rest} goes on by itself once that is mended`;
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
export function undeclaredSeatText(u: UndeclaredSeat, now = Date.now()): string {
  const name = `${u.line}:${u.seat}`;
  const gone = `seat ${name} is no longer in config.json`;
  if (u.queued === 0) return gone;
  const its = u.queued === 1 ? "its 1 message is" : `its ${u.queued} messages are`;
  const at = new Date(u.drops_at);
  const two = (n: number) => String(n).padStart(2, "0");
  const when =
    u.drops_at <= now ? "once it has stopped" : `at ${two(at.getHours())}:${two(at.getMinutes())}`;
  return `${gone}: ${its} dropped ${when}; put it back to keep them, or batolin seat rm ${name} to have it done now`;
}
