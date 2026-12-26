// Names somebody else chose on a page to be confirmed (names.ts has how one stands in quotes):
// under a fixed label, on lines of its own, each short and each begun with the same bar; or, inside
// a line, cut short. A long name that the window broke would else go on where a line of the page
// begins.

import { inside, quoted } from "../names.ts";
import { width } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";

/** The most columns of a name on one line of a page: with its bar it fits a window of 40. */
export const NAME_COLUMNS = 32;
/** The most columns of a name inside a line of a page. */
export const SHORT_COLUMNS = 24;

/** `text` in pieces of at most `max` columns, no backslash parted from what it is before. */
function pieces(text: string, max: number): string[] {
  const out = [""];
  for (const [piece] of text.matchAll(/\\?./gsu)) {
    if (width(`${out.at(-1)}${piece}`) > max) out.push("");
    out[out.length - 1] += piece;
  }
  return out;
}

/** A name on a page, under its label (with its colon): a device's, say. */
export const nameLines = (label: string, name: unknown): string[] => [
  `  ${label}`,
  ...pieces(quoted(name), NAME_COLUMNS).map((l) => `  \u2502 ${l}`),
];

/** A name inside a line of a page, in quotes: a long one cut, and how long it is said. */
export function short(name: unknown, language: Language = "en"): string {
  const [first, ...rest] = pieces(inside(name), SHORT_COLUMNS);
  const n = [...String(name)].length;
  if (rest.length === 0) return quoted(name);
  return `"${first}\u2026"${language === "zh" ? `（共 ${n} 个字符）` : ` (${n} characters)`}`;
}
