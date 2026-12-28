// The catalogues of what a person reads in both languages (0054), each registered in a file of its
// own, test/words/<catalogue>.ts: what the tests in words.test.ts hold it to. A command said in
// Chinese is added by adding its file; nothing is listed here.

import { readdirSync } from "node:fs";
import { COMMANDS } from "../src/cli/main.ts";
import type { English } from "../src/cli/words/catalogue.ts";

export interface Catalogue {
  en: Record<string, English>;
  zh: Record<string, readonly [string, string]>;
}

export interface Words {
  catalogue: Catalogue;
  /** Others that are kept elsewhere, by name. */
  also?: Record<string, Catalogue>;
  /** The commands said in Chinese with it, each with the files (from src/cli) that write its words. */
  saidBy?: Record<string, readonly string[]>;
  /** What of such a file is another command's, English still: from where each begins to its end. */
  englishStill?: Record<string, readonly string[]>;
  /** Sentences in those files, and in no other, that are English on purpose; why, beside each. */
  stays?: readonly RegExp[];
  /** Texts with nothing to translate, by key. */
  asTheyAre?: readonly string[];
  /** Texts whose number is a figure in one language and a word in the other, by key. */
  inWords?: readonly string[];
}

const names = (dir: string) =>
  readdirSync(new URL(dir, import.meta.url))
    .filter((f) => f.endsWith(".ts"))
    .map((f) => f.slice(0, -3))
    .sort();
/** The catalogues there are, but for what they are made with. */
export const CATALOGUE_FILES = names("../src/cli/words/").filter((n) => n !== "catalogue");

export const WORDS = new Map<string, Words>();
for (const name of names("./words/")) {
  const { words } = (await import(new URL(`./words/${name}.ts`, import.meta.url).href)) as {
    words: Words;
  };
  WORDS.set(name, words);
}

export const textsOf = (e: English) => (typeof e === "string" ? [e] : [e.one, e.other]);

/** The 0-9 of the characters a name may have are no numbers; 10-20 and 0-95 are. */
export const all = (text: string, pattern: RegExp) =>
  [...new Set(text.replace(/(?<!\d)0-9(?!\d)/g, "").match(pattern) ?? [])].sort();
/** A command of batolin's as it is typed, the longest name first. */
export const COMMAND = `\\b(?:batolin|btl) (?:${COMMANDS.map((c) => c.name)
  .sort((a, b) => b.length - a.length)
  .join("|")})(?![\\w-])`;
