// What a session is told of the line removed under it (4.13 "清掉什么", step 2): the same sentence
// from its hook, from a command it runs, and from dsh's tool.

import { isName } from "@fluxvita/batolin-protocol/names.ts";

/** Throws on what is not a seat and a line: nothing else is ever in it. */
export function lineGoneText(line: string, seat: string): string {
  if (!isName(seat) || !isName(line)) throw new Error(`not a seat and line: ${seat}, ${line}`);
  return `line ${line} was removed, and seat ${seat} with it: this session goes on as before, only without a seat; there is nothing to do about it`;
}

/** The sentence for a reply's `{line, seat}`, as it came; null when it has none. */
export function lineGoneOf(gone: unknown): string | null {
  if (typeof gone !== "object" || gone === null) return null;
  const { line, seat } = gone as Record<string, unknown>;
  return isName(line) && isName(seat) ? lineGoneText(line, seat) : null;
}
