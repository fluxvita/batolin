// A seat that takes no work for now (4.14 `closed`, decision 0061), as its state object has it, a
// report carries it, and another computer is told: judged alike in each place.

import { isRfc3339 } from "@fluxvita/batolin-protocol/message.ts";

export interface SeatClosed {
  /** Until when; null: it does not change by itself, or is not told. */
  until: string | null;
  /** The owner's own seats are not held back. Of their sources, hours.get alone tells. */
  others_only: boolean;
}

const TIME_CHARS = 40;

/** What a report or an answer says of it; what is not right is as if it were not there. */
export function closedIn(p: Readonly<Record<string, unknown>>): SeatClosed | null {
  const c = p["closed"];
  if (typeof c !== "object" || c === null || Array.isArray(c)) return null;
  const { until, others_only } = c as Record<string, unknown>;
  if (typeof others_only !== "boolean") return null;
  const time = typeof until === "string" && until.length <= TIME_CHARS && isRfc3339(until);
  return { until: time ? (until as string) : null, others_only };
}
