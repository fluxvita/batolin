// The markers of the messages each seat was given last (4.6 "文本里出现的两条命令"): sessions take the
// marker after "<<<" for a message's id. Kept for that alone, so that a command given one says whose
// it is and the id; never taken for the id. In memory only, for the seat they were given to only.

import { MAX_PARTS } from "@fluxvita/batolin-protocol/parts.ts";
import { MARKER } from "../markers.ts";

/** How many messages' markers are kept for a seat (4.6, initial value). */
export const MARKERS_KEPT = 64;
/** And how many markers: as many messages with every part they may have (0059). */
export const MARKERS_MAX = MARKERS_KEPT * (1 + MAX_PARTS);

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
    // A message has several when it quotes or has files (0059), and new ones each time it is given
    // again: the message is counted once, so its own oldest go when there are too many.
    const messages = new Set<string>();
    let markers = 0;
    for (const [marker, messageId] of [...its].reverse()) {
      messages.add(messageId);
      markers += 1;
      if (messages.size > MARKERS_KEPT || markers > MARKERS_MAX) its.delete(marker);
    }
  }

  /** The message `seat` was given with the marker `given`; null when it is none of them. */
  messageOf(line: string, seat: string, given: string): string | null {
    const marker = given.toLowerCase();
    if (!MARKER.test(marker)) return null;
    return this.given.get(`${line}\u0000${seat}`)?.get(marker) ?? null;
  }
}
