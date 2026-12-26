// A session named for a seat that it is not any more (4.2 "离开", #866): what a person sees in its
// name is not what it is, so it is said, and why, wherever the session is met.

import type { DepartureRecord, JoinRecord } from "./store/joins.ts";

/** 4.14 `was_seat`: in hello for a session's own hook or command, in session.list for a person. */
export interface WasSeat {
  line: string;
  seat: string;
  /** It left; the seat was removed; it was given to, or taken by, another session. */
  reason: "left" | "unregistered" | "rebound" | "superseded";
  /** When, in ISO 8601; null when that was not kept. */
  at: string | null;
  /** Another session is that seat now. */
  held: boolean;
  /** How many messages wait for the seat; null when there is no such seat. */
  waiting: number | null;
  /** Its person said that they do not want it back: not asked again until it is named otherwise. */
  asked_no_more: boolean;
}

/**
 * What it was, from what is kept of it: the later of the two when there are both. Null when nothing
 * is, or when the session, `name` as it is called now, is not named for that seat.
 */
export function wasSeat(
  departure: DepartureRecord | null,
  record: JoinRecord | null,
  name: string | null,
  now: {
    held(line: string, seat: string): boolean;
    waiting(line: string, seat: string): number | null;
  },
): WasSeat | null {
  const left =
    departure !== null &&
    departure.line !== null &&
    departure.seat !== null &&
    departure.why !== null
      ? {
          ...{ line: departure.line, seat: departure.seat, reason: departure.why },
          // Of one that lost it while closed, only when it answered is kept.
          at: departure.why === "superseded" ? null : new Date(departure.seen).toISOString(),
          asked_no_more: departure.askedNoMore === true,
        }
      : null;
  const lost =
    record !== null && record.supersededBy !== null
      ? {
          line: record.line,
          seat: record.seat,
          reason: "superseded" as const,
          at: null,
          asked_no_more: false,
        }
      : null;
  // Leaving takes the record away (Joins.leave): with both, the record is the later one.
  const was = lost ?? left;
  if (was === null || name !== `${was.line}:${was.seat}`) return null;
  const held = now.held(was.line, was.seat);
  const waiting = now.waiting(was.line, was.seat);
  // Removed after it had left, or lost it: there is no seat to take again. When is not kept.
  if (waiting === null && was.reason !== "unregistered") {
    return { ...was, reason: "unregistered", at: null, held, waiting };
  }
  return { ...was, held, waiting };
}
