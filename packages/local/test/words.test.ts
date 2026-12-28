import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { COMMANDS } from "../src/cli/main.ts";
import { hashOf, ours, speaker } from "../src/cli/words/catalogue.ts";
import { all, CATALOGUE_FILES, COMMAND, textsOf, WORDS } from "./words-list.ts";

// What holds every catalogue, whatever is in it: nothing here names one. Each is registered in
// test/words/, and its samples are in a test of its own (words-confirm, words-doctor, …).

/** Every catalogue by its name. */
const CATALOGUES = [...WORDS].flatMap(([name, w]) =>
  [[name, w.catalogue] as const, ...Object.entries(w.also ?? {})].map(([n, c]) => ({
    ...{ name: n, en: c.en, zh: c.zh, asTheyAre: n === name ? (w.asTheyAre ?? []) : [] },
    inWords: n === name ? (w.inWords ?? []) : [],
  })),
);
/** What must be the same in both: names to fill in; commands, options, files, limits; numbers. */
const SAME: [string, RegExp][] = [
  ["names in braces", /\{\w+\}/g],
  ["commands", new RegExp(COMMAND, "g")],
  ["options", /(?<![\w-])--[a-z][a-z-]*/g],
  ["files and settings", /\b[a-z_]+(?:\.[a-z_{}]+)+/g],
  ["numbers", /(?<![\w{])\d+(?![\w}])/g],
];

describe("what a person reads, in both languages (0054)", () => {
  // Fails if a catalogue is registered by nobody: nothing below would look at it.
  it("each catalogue has its file in test/words, and each file its catalogue", () => {
    assert.deepEqual([...WORDS.keys()], CATALOGUE_FILES);
  });

  // Fails if an English text is changed and nobody looked at its Chinese.
  it("each Chinese text is of the English there is now", () => {
    for (const { name, en, zh } of CATALOGUES) {
      const of = Object.entries(en).filter(([k, e]) => zh[k]?.[0] !== hashOf(e));
      assert.deepEqual(
        of.map(([k, e]) => `${name}.${k}: read its Chinese again, then ${hashOf(e)}`),
        [],
      );
    }
  });

  // Fails if a Chinese text leaves out, or adds, a value, a command, an option or a number.
  it("the same values, commands, options, settings and numbers", () => {
    for (const { name, en, zh, asTheyAre, inWords } of CATALOGUES) {
      for (const [key, e] of Object.entries(en)) {
        const chinese = zh[key]?.[1] ?? "";
        for (const text of textsOf(e)) {
          for (const [what, pattern] of SAME) {
            const [has, wants] = [all(chinese, pattern), all(text, pattern)];
            const why = `${name}.${key}: ${what}`;
            // Let through only while it is needed.
            if (what === "numbers" && inWords.includes(key)) assert.notDeepEqual(has, wants, why);
            else assert.deepEqual(has, wants, why);
          }
        }
        // Unless there is nothing in it but what is given.
        if (!textsOf(e).some((t) => /[a-z]/i.test(t.replace(/\{\w+\}/g, "")))) continue;
        const translated = /\p{Script=Han}/u.test(chinese);
        assert.equal(translated, !asTheyAre.includes(key), `${name}.${key} is Chinese`);
      }
    }
  });

  // Fails if a name a person chose, with braces in it, is filled in once more.
  it("what is given goes in as it is", () => {
    const say = speaker({ x: "{a} and {b}" }, { x: ["", "{b} 和 {a}"] }, "zh");
    assert.equal(say("x", { a: "{b}", b: "$&" }), "$& 和 {b}");
  });

  // Fails if Chinese of ours is kept apart from the sentence, or a path that ends in Chinese runs
  // on into it.
  it("no space next to Chinese of ours; one next to what is given from elsewhere", () => {
    const say = speaker({ x: "in {a} is" }, { x: ["", "在 {a} 里"] }, "zh");
    assert.equal(say("x", { a: ours("默认环境") }), "在默认环境里");
    assert.equal(say("x", { a: ours("dsh 的环境") }), "在 dsh 的环境里");
    assert.equal(say("x", { a: "/Users/alice/项目" }), "在 /Users/alice/项目 里");
    const two = speaker({ x: "{a} {b} is" }, { x: ["", "上的{a} {b} 没有"] }, "zh");
    assert.equal(two("x", { a: ours("席位"), b: "dev" }), "上的席位 dev 没有");
    assert.equal(speaker({ x: "in {a}" }, { x: ["", ""] }, "en")("x", { a: ours("b") }), "in b");
  });

  // Fails if a space is left next to a full-width bracket, or one inside a name is taken away.
  it("no space next to a full-width bracket, in Chinese", () => {
    const say = speaker({ x: "only {a} may {b}" }, { x: ["", "只有 {a} 能 {b} 做"] }, "zh");
    assert.equal(say("x", { a: "（没有）", b: "x" }), "只有（没有）能 x 做");
    assert.equal(say("x", { a: '"a （b） c"', b: "y（z）" }), '只有 "a （b） c" 能 y（z）做');
  });
});

/** What batolin help says of the commands: in Chinese later, with the others' (0054, 4). */
const HELP = new Set(
  COMMANDS.flatMap((c) => [c.name, c.summary, ...c.usage.split("\n").map((l) => l.trim())]),
);

/** The commands said in Chinese, with the files that write what they say. */
const SAID_BY = new Map([...WORDS.values()].flatMap((w) => Object.entries(w.saidBy ?? {})));
/** A line of it, whole, or a command in one. A few words that stand in one too are a sentence's. */
const inHelp = (s: string) =>
  HELP.has(s) || (/^(?:batolin|btl) /.test(s) && [...HELP].some((h) => h.includes(s)));

const without = (source: string, names: readonly string[]) =>
  names.reduce((left, name) => {
    const begins = new RegExp(
      `^(?:export )?(?:async )?(?:const|function) ${name}\\b[\\s\\S]*?^(?:\\}|\\};|  ".*";)$`,
      "m",
    );
    assert.match(left, begins, name);
    return left.replace(begins, "");
  }, source);
/** A command line to type, not a sentence: English anywhere. */
const TYPED = [/^batolin [a-z -]+ (?:--lan )?\$\{[^ ]*$/, /^batolin [a-z -]+ --[a-z-]+$/];

describe("a command said in Chinese is so whole (0054, 4)", () => {
  // Fails if a command is marked and nobody listed its files here, or the other way round.
  it("the commands marked are those listed", () => {
    const marked = COMMANDS.filter((c) => c.chinese === true).map((c) => c.name);
    assert.deepEqual(marked.sort(), [...SAID_BY.keys()].sort());
  });

  // Fails if a few words are let through because some command's help has them in it.
  it("what help says lets through its lines and commands, not a part of a line", () => {
    assert.ok(
      [...HELP].some((h) => h.includes("the local process")),
      "help has it",
    );
    assert.equal(inHelp("the local process"), false);
    assert.equal(inHelp("batolin start --several"), true);
    assert.equal(inHelp(COMMANDS[0]?.summary ?? ""), true);
  });

  // Fails if such a command writes a sentence of its own, past the catalogue: it would be English
  // on a Chinese page.
  // Or if an exception is made that no file needs any more: it would let the next one through.
  it("no sentence past the catalogue", () => {
    const written = new Set([...SAID_BY.values()].flat());
    for (const [name, w] of WORDS) {
      const nobodys = Object.keys(w.englishStill ?? {}).filter((f) => !written.has(f));
      assert.deepEqual(nobodys, [], `no such file is said by a command: test/words/${name}.ts`);
      const used = new Set<RegExp>();
      for (const file of new Set(Object.values(w.saidBy ?? {}).flat())) {
        const whole = readFileSync(new URL(`../src/cli/${file}`, import.meta.url), "utf8");
        const still = [...WORDS.values()].flatMap((o) => o.englishStill?.[file] ?? []);
        const source = without(whole, still)
          .replace(/\/\*[\s\S]*?\*\//g, "")
          // What goes into the run's log.
          .replace(/\brecorder\.(?:changed|failed)\([^;]*;/g, "")
          .replace(/^\s*(?:\/\/|import\b|\} from\b).*$/gm, "");
        const own = [...source.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)]
          .map((m) => (m[1] ?? m[2] ?? "").replace(/\\n$/, "").trim())
          .filter((s) => /[a-z]{2,} [a-z]{2,}/.test(s.replace(/\$\{[^}]*\}/g, "")))
          .filter((s) => !inHelp(s) && !new RegExp(`^${COMMAND}$`).test(s))
          .filter((s) => !TYPED.some((r) => r.test(s)))
          .filter((s) => {
            const stays = (w.stays ?? []).filter((r) => r.test(s));
            for (const r of stays) used.add(r);
            return stays.length === 0;
          });
        assert.deepEqual(own, [], `${file} (test/words/${name}.ts)`);
      }
      const idle = (w.stays ?? []).filter((r) => !used.has(r));
      assert.deepEqual(idle, [], `needed no more: test/words/${name}.ts`);
    }
  });
});
