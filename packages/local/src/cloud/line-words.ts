// A line's name and description as a hub gives them (5.10 sync.pull, line.describe; decision 0058),
// checked in one place whichever way they came: they are shown on this computer, and may be of
// another person's writing.

import { isRfc3339 } from "@fluxvita/batolin-protocol/message.ts";
import type { HubDescription } from "../local/store/cloud-lines.ts";
import { describedIn } from "../protocol/description.ts";
import { seen } from "../seen.ts";

/** The longest time and the longest device name taken. */
const TIME_CHARS = 40;
const BY_CHARS = 256;

/**
 * Null when there are none: never set, a hub before them, or not said when. One of the two that is
 * not right is as if it were not there.
 */
export function hubWords(
  words: Record<string, unknown>,
  { by, at }: { by?: unknown; at?: unknown },
): HubDescription | null {
  if (typeof at !== "string" || at.length > TIME_CHARS || !isRfc3339(at)) return null;
  const { title = null, about = null } = describedIn(words);
  return { title, about, by: typeof by === "string" ? seen(by).slice(0, BY_CHARS) : null, at };
}
