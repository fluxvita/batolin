// Names that somebody else chose (a device's, a session's, an account's) in what batolin says to a
// person. They are data, and must be seen to be: whoever reads has to know where the name ends and
// batolin's own words go on (5.1: a page shows what the proposer wrote as data, never as its own
// text). So a name is always in quotes, by the functions here and nowhere else: what is not seen is
// replaced, a quotation mark in it, of any kind that looks like one of the two around it, or a
// backslash, has a backslash before it, and of many blanks in a row all but the first are shown.
// On a page to be confirmed there is more to it: cli/names.ts.

import { seen } from "./seen.ts";

/**
 * What could pass for the closing mark: every quotation mark but the single ones, which are in many
 * a computer's name (\u2019) and close nothing here, and the signs that look like a double one.
 */
const MARKS = /[\p{Quotation_Mark}\u2033\u2036\u02ba\u02dd\u02ee\u05f4\u3003\\]/gu;
const SINGLE = /['\u2018\u2019\u201a\u201b\u2039\u203a\uff07]/;
/** Two single ones together pass for a double one. */
const PAIR = /(?<=['\u2018\u2019\u201a\u201b\uff07])['\u2018\u2019\u201a\u201b\uff07]/gu;

/**
 * What `seen` leaves and is not seen either, but for the joiners and the two selectors that emoji
 * and Persian are written with.
 */
const UNSEEN_TOO = /[\p{Default_Ignorable_Code_Point}--[\u200C\u200D\uFE0E\uFE0F]]/gv;

/** A blank after another one: many in a row would push what follows to where a line begins. */
const BLANKS = /(?<=[\p{Zs}\u2800])[\p{Zs}\u2800]/gu;

/** `name` as it stands between the quotes. */
export const inside = (name: unknown): string =>
  seen(String(name))
    .replace(UNSEEN_TOO, "?")
    .replace(MARKS, (c) => (SINGLE.test(c) ? c : `\\${c}`))
    .replace(PAIR, (c) => `\\${c}`)
    .replace(BLANKS, "\u2423");

/** A name in straight quotes. */
export const quoted = (name: unknown): string => `"${inside(name)}"`;

/** A name in curly quotes, as running text has it. */
export const inCurly = (name: unknown): string => `\u201c${inside(name)}\u201d`;
