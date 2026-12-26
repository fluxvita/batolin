// What a person reads in the terminal, by key, in English and in Chinese (decision 0054, 3). The
// English is the source: the Chinese is typed by its keys, so none can be missing or left over, and
// each Chinese text says by a hash which English it was made from (test/words.test.ts). Each entry
// is a whole sentence or line, what varies in it given by name: `{name}`. No sentence is put
// together from pieces, whose order is not the same in both languages.

import { createHash } from "node:crypto";
import type { Language } from "../language.ts";

export type { Language };

/** One English text, or two where the number `{n}` decides: Chinese has one for both. */
export type English = string | { readonly one: string; readonly other: string };

type Names<S> = S extends `${string}{${infer N}}${infer R}` ? N | Names<R> : never;
type TextOf<E> = E extends { one: infer A; other: infer B } ? A | B : E;
/**
 * Words of ours given to a text, from this catalogue: Chinese next to Chinese takes no space. What
 * comes from elsewhere is never taken for them, though it end in Chinese: a path would run on into
 * the sentence.
 */
export interface Ours {
  readonly ours: string;
}
export const ours = (text: string): Ours => ({ ours: text });
type Given = Readonly<Record<string, string | number | Ours>>;
const textOf = (given: string | number | Ours) =>
  typeof given === "object" ? given.ours : String(given);

/** What a text needs given: nothing, or each name in it. */
export type Params<E> = [Names<TextOf<E>>] extends [never]
  ? []
  : [{ [K in Names<TextOf<E>>]: K extends "n" ? number : string | Ours }];

/** The Chinese by the English's keys: the hash of the English it was made from, then the text. */
export type Chinese<C> = { readonly [K in keyof C]: readonly [of: string, text: string] };

/** Which English a Chinese text was made from. */
export const hashOf = (e: English): string =>
  createHash("sha256")
    .update(typeof e === "string" ? e : `${e.one}\0${e.other}`)
    .digest("hex")
    .slice(0, 8);

/** In one pass: a name in braces inside what is given stays as it is. */
const fill = (text: string, p: Given) =>
  text.replace(/\{(\w+)\}/g, (all, name: string) =>
    Object.hasOwn(p, name) ? textOf(p[name] as Given[string]) : all,
  );

/**
 * As fill, in Chinese: a space stands between Chinese and what is given, and none next to a
 * full-width bracket, which what is given may begin or end with, nor next to Chinese of ours. Only
 * the text's own spaces are looked at, never those inside what is given.
 */
const fillChinese = (text: string, p: Given) =>
  text.replace(
    /( ?)\{(\w+)\}( ?)/g,
    (all, before: string, name: string, after: string, at: number) => {
      if (!Object.hasOwn(p, name)) return all;
      const value = p[name] as Given[string];
      const given = textOf(value);
      const own = typeof value === "object";
      const joins = (a: string | undefined, b: string | undefined) =>
        own && HAN.test(a ?? "") && HAN.test(b ?? "");
      const first = given.startsWith("（") || joins(text[at - 1], given[0]);
      const last = given.endsWith("）") || joins(given.at(-1), text[at + all.length]);
      return `${first ? "" : before}${given}${last ? "" : after}`;
    },
  );
const HAN = /^\p{Script=Han}$/u;

/** Says the texts of one catalogue. */
export type Say<C> = <K extends keyof C & string>(key: K, ...given: Params<C[K]>) => string;

/** What says the texts of a catalogue in `language`. What is given goes in as it is: made visible
 * before, where somebody else wrote it. */
export function speaker<const C extends Readonly<Record<string, English>>>(
  en: C,
  zh: Chinese<C>,
  language: Language,
): Say<C> {
  return (key, ...[given]) => {
    const p = (given ?? {}) as Given;
    if (language === "zh") return fillChinese(zh[key][1], p);
    const e: English = en[key] as English;
    return fill(typeof e === "string" ? e : p["n"] === 1 ? e.one : e.other, p);
  };
}

/** Names in a row whose syntax is fixed (seats, lines, subjects): never one a person made up. */
export const inARow = (names: readonly string[], language: Language): string =>
  names.join(language === "zh" ? "、" : ", ");
