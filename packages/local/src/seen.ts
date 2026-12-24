// Text that a session, another person or something outside may have written (a message, a run
// log's reason, a directory's or a session's name), as it may go to a terminal: what a terminal
// would act on, and what is there without being seen, is shown as "?".
//
// Ordinary writing is left as it is: the variation selectors of emoji, and the zero-width joiner
// and non-joiner, which emoji and Persian are written with. A name that must not look like
// another (a device's) is held to more, where it is given (cloud/join.ts UNSEEN).

/**
 * Control characters (an escape sequence's start, C1's CSI, a line break), line and paragraph
 * separators, format characters that are not seen (direction marks, zero-width space, tag
 * characters, interlinear marks), and the Hangul fillers, which show as blank space.
 */
export const UNSEEN =
  /[\p{Cc}\p{Zl}\p{Zp}\u{FFF9}-\u{FFFB}\u115F\u1160\u3164\uFFA0]|[[\p{Cf}&&\p{Default_Ignorable_Code_Point}]--[\u200C\u200D]]/gv;

/** On a line of ours: nothing in it starts another line, moves the cursor or turns it around. */
export function seen(text: string): string {
  return text.replace(UNSEEN, "?");
}

/** Text of more than one line: its line breaks and tabs kept. */
export function seenText(text: string): string {
  return text.replaceAll("\r\n", "\n").replace(UNSEEN, (c) => (c === "\n" || c === "\t" ? c : "?"));
}

/** Whether nothing in `text` would be shown as "?": a command holding it can be given to copy. */
export const allSeen = (text: string): boolean => seen(text) === text;
