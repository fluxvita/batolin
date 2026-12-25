// Names that somebody else chose (a device's, a session's, an account's) in what batolin says to a
// person. They are data, and must be seen to be: whoever reads has to know where the name ends and
// batolin's own words go on (5.1: a page shows what the proposer wrote as data, never as its own
// text). So a name is always in quotes, by the functions here and nowhere else: what is not seen as
// it is replaced, as everywhere (visible), and a quotation mark in it, of any kind that looks like
// one of the two around it, or a backslash, has a backslash before it. On a page to be confirmed a
// name is on a line of its own besides, after a fixed label.

import { visible } from "./picker.ts";

/**
 * What could pass for the closing mark: every quotation mark but the single ones, which are in many
 * a computer's name (\u2019) and close nothing here, and the signs that look like a double one.
 */
const MARKS = /[\p{Quotation_Mark}\u2033\u2036\u02ba\u02dd\u02ee\u05f4\u3003\\]/gu;
const SINGLE = /['\u2018\u2019\u201a\u201b\u2039\u203a\uff07]/;
/** Two single ones together pass for a double one. */
const PAIR = /(?<=['\u2018\u2019\u201a\u201b\uff07])['\u2018\u2019\u201a\u201b\uff07]/gu;

const inside = (name: unknown): string =>
  visible(String(name))
    .replace(MARKS, (c) => (SINGLE.test(c) ? c : `\\${c}`))
    .replace(PAIR, (c) => `\\${c}`);

/** A name in straight quotes. */
export const quoted = (name: unknown): string => `"${inside(name)}"`;

/** A name in curly quotes, as running text has it. */
export const inCurly = (name: unknown): string => `\u201c${inside(name)}\u201d`;
