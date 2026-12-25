// The markers of the messages each seat was given last (4.6 "文本里出现的两条命令"): sessions take the
// marker after "<<<" for a message's id. Kept for that alone, so that a command given one says whose
// it is and the id; never taken for the id. In memory only, for the seat they were given to only.

import { MARKER } from "../markers.ts";

/** How many messages' markers are kept for a seat (4.6, initial value). */
export const MARKERS_KEPT = 64;

export class GivenMarkers {
  /** By line and seat: each marker's message, the oldest first. */
  private readonly given = new Map<string, Map<string, string>>();

  /** `marked`, messages by the markers they went out with, went to `seat`. */
  gave(line: string, seat: string, marked: readonly (readonly [string, string])[]): void {
    const key = `${line}\u0000${seat}`;
    const its = this.given.get(key) ?? new Map<string, string>();
    this.given.set(key, its);
    // Given again (msg get), it has another marker: the session may have either before it.
    for (const [marker, messageId] of marked) {
      its.delete(marker);
      its.set(marker, messageId);
    }
    for (const oldest of its.keys()) {
      if (its.size <= MARKERS_KEPT) break;
      its.delete(oldest);
    }
  }

  /** The message `seat` was given with the marker `given`; null when it is none of them. */
  messageOf(line: string, seat: string, given: string): string | null {
    const marker = given.toLowerCase();
    if (!MARKER.test(marker)) return null;
    return this.given.get(`${line}\u0000${seat}`)?.get(marker) ?? null;
  }
}
