// How the command line asks a person, in a run of several questions (4.13, decision record 0049): a
// line down the left joins them, the one being asked stands out, an answered one is folded to what
// was answered. The keys and the terminal's modes are picker.ts's; here is only what is drawn.
//
// Colour is never the only difference. Without raw mode nothing is drawn: the caller asks another way.

import { styleText } from "node:util";
import { COMMAND_NAMES } from "./command-names.ts";
import { type Key, quits, rawKeys, rowsOf, type Terminal, visible, width } from "./picker.ts";
import type { Language } from "./words/catalogue.ts";
import { menuWords } from "./words/menu.ts";

type Style = Parameters<typeof styleText>[0];

const UNICODE = {
  ...{ now: "◆", done: "◇", off: "■", bar: "│", top: "┌", end: "└", more: "…", ok: "✓", bad: "✗" },
  ...{ on: "●", radio: "○", box: "◻", boxed: "◼", dot: "·", moves: "↑↓" },
};
const ASCII: typeof UNICODE = {
  ...{
    now: "*",
    done: "o",
    off: "x",
    bar: "|",
    top: "+",
    end: "+",
    more: "...",
    ok: "+",
    bad: "x",
  },
  ...{ on: "(*)", radio: "( )", box: "[ ]", boxed: "[x]", dot: "-", moves: "up/down" },
};

/** Under this many columns no line is drawn down the left. */
const BARRED = 60;
/** Text is no wider than this, however wide the window. */
export const WIDEST = 100;
/** Some terminals say 0 for a width they do not know. */
const UNKNOWN_WIDTH = 80;

/** Whether this terminal is given plain characters only. */
export function asciiOnly(env: Readonly<Record<string, string | undefined>>): boolean {
  const locale = env["LC_ALL"] || env["LC_CTYPE"] || env["LANG"] || "UTF-8";
  return env["TERM"] === "dumb" || env["TERM"] === "linux" || !/utf-?8/i.test(locale);
}

/** `~` for the home directory, wherever a path in `text` begins with it. */
export const tilde = (text: string, home: string): string =>
  home.length > 1 ? text.replaceAll(`${home}/`, "~/") : text;

/** What is asked: its title, and what helps to answer before and after the choices. */
export interface Question {
  title: string;
  before?: readonly string[];
  after?: readonly string[];
}

/** One choice. `locked`: shown as chosen, never changed. */
export interface Choice {
  label: string;
  hint?: string;
  /** A row of its own under the label, which then has the whole of its own. */
  below?: string;
  selected?: boolean;
  locked?: boolean;
  /** The word that moves to it, typed whole or its first letters (one). */
  word?: string;
}

/** How a question ended without an answer: given up, the input's end, a signal, no raw mode. */
export type Unanswered = "aborted" | "eof" | "interrupted" | "no_raw";

/** Chinese, its punctuation and full-width forms: a line may be broken next to these. */
const WIDE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;
/** Never the first of a line; and never the last. */
const NOT_FIRST = /[。，、；：？！…）】」』》〉”’)\]%]/u;
const NOT_LAST = /[（【「『《〈“‘([]/u;

/**
 * A command to type, in a text: its name, its options and what stands for a value. A word is its own
 * only where an option or a value follows, or punctuation, or the end (`batolin line use team`), for
 * in `batolin start again` it is the sentence's.
 */
const TO_TYPE = new RegExp(
  `(?<![\\w-])(?:batolin|btl) (?:${[...COMMAND_NAMES]
    .sort((a, b) => b.length - a.length)
    .join(
      "|",
    )})(?![\\w-])(?: (?:--[a-z][\\w-]*(?:=\\S+)?|<[^>]+>(?:\\[[^\\]]*\\])?|"[^"]*"|[\\w.:=[\\]@/-]+(?= --| <|[，。；：、）」,;)]|$)))*`,
  "g",
);
/** In place of a space a line is not broken at. */
export const KEPT = "\u0000";

/** The pieces of `text` between which a line may be broken, and whether a space stands before each. */
function pieces(text: string): { text: string; space: boolean }[] {
  const out: { text: string; space: boolean }[] = [];
  for (const word of text.split(" ")) {
    let space = true;
    let piece = "";
    let last = "";
    for (const ch of word) {
      const apart = WIDE.test(last) || WIDE.test(ch);
      if (piece !== "" && apart && !NOT_FIRST.test(ch) && !NOT_LAST.test(last)) {
        out.push({ text: piece, space });
        space = false;
        piece = "";
      }
      piece += ch;
      last = ch;
    }
    out.push({ text: piece, space });
  }
  return out;
}

/**
 * `text` in lines of at most `columns`: broken at spaces, and between Chinese characters, but not so
 * that punctuation is left alone. A command to type that fits a line is not broken: it is copied. A
 * longer word is cut (unless `cut` is false), but not a path: in one piece it can be copied too, and the terminal goes on
 * with it in the next row.
 */
export function wrap(text: string, columns: number, { cut: cuts = true } = {}): string[] {
  const max = Math.max(1, columns);
  const lines: string[] = [];
  let line = "";
  const whole = text.replace(TO_TYPE, (command, at: number) => {
    // With the punctuation that has to stay on its line.
    let end = at + command.length;
    while (NOT_FIRST.test(text[end] ?? "")) end++;
    let from = at;
    // Not cut, what stands around it goes on its line with it.
    if (!cuts) {
      while (/[^\s\p{Script=Han}]/u.test(text[end] ?? "")) end++;
      while (NOT_LAST.test(text[from - 1] ?? "")) from--;
    }
    return width(text.slice(from, end)) <= max ? command.replaceAll(" ", KEPT) : command;
  });
  for (const { text: piece, space } of pieces(whole)) {
    let rest = piece.replaceAll(KEPT, " ");
    const between = space ? " " : "";
    if (line !== "" && width(line) + between.length + width(rest) > max) {
      lines.push(line);
      line = "";
    }
    while (cuts && width(rest) > max && !rest.includes("/")) {
      let cut = "";
      for (const ch of rest) {
        if (cut !== "" && width(cut + ch) > max) break;
        cut += ch;
      }
      while (cut.length > 1 && NOT_FIRST.test(rest[cut.length] ?? "")) cut = cut.slice(0, -1);
      lines.push(cut);
      rest = rest.slice(cut.length);
    }
    line = line === "" ? rest : `${line}${between}${rest}`;
  }
  return [...lines, line];
}

/** Shortened in the middle to `max` columns, more of its end kept: a path. */
export function fit(text: string, max: number, more = "…"): string {
  if (width(text) <= max) return text;
  const chars = [...text];
  const keep = Math.max(2, max - width(more));
  let head = "";
  while (chars.length > 0 && width(head + chars[0]) <= Math.floor(keep / 3)) head += chars.shift();
  let tail = "";
  while (chars.length > 0 && width(head + chars.at(-1) + tail) <= keep) tail = chars.pop() + tail;
  return `${head}${more}${tail}`;
}

/** A run's questions and what is said between them, on one terminal. */
export class Steps {
  private readonly term: Terminal;
  private readonly plain: boolean;
  private readonly sign: typeof UNICODE;
  private readonly home: string;

  private readonly words: ReturnType<typeof menuWords>;

  /** `language`: the command's, English until it is said in Chinese whole (decision 0054). */
  constructor(
    term: Terminal,
    env: Readonly<Record<string, string | undefined>>,
    language: Language,
  ) {
    this.words = menuWords(language);
    this.term = term;
    this.home = env["HOME"] ?? "";
    const out = term.output as { isTTY?: boolean };
    const dumb = env["TERM"] === "dumb";
    this.plain = out.isTTY !== true || dumb || (env["NO_COLOR"] ?? "") !== "";
    this.sign = asciiOnly(env) ? ASCII : UNICODE;
  }

  /** The first line of the run. */
  open(title: string): void {
    const top = this.barred() ? `${this.style("gray", this.sign.top)}  ` : "";
    this.write(["", `${top}${this.style("bold", this.shown(title))}`, this.gap()]);
  }

  /** A step that was not asked about, or what an answered one came to. */
  step(
    title: string,
    answers: readonly string[] = [],
    how: "done" | "off" = "done",
    after = this.gap(),
  ): void {
    const mark = this.style(how === "done" ? "green" : "red", this.sign[how]);
    const said = answers.map((a) => this.shown(a));
    const heading = this.heading(mark, title);
    const one = said[0] ?? "";
    if (said.length === 1 && heading.length === 1 && this.room() >= width(title) + 2 + width(one)) {
      this.write([`${heading[0]}  ${this.style("dim", one)}`, after]);
      return;
    }
    const rows = said.flatMap((s) => wrap(s, this.room()).map((l) => this.style("dim", l)));
    this.write([...heading, ...rows.map((l) => this.row(l)), after]);
  }

  /** The heading of what is done now; what is said of it follows with say(). */
  begin(title: string): void {
    this.write(this.heading(this.style("green", this.sign.done), title));
  }

  /** A line of ours under the last heading. */
  say(text: string): void {
    this.write(this.text(text));
  }

  /** What a line of this run begins with, for a wait drawn in it (waiting.ts). */
  get bar(): string {
    return this.row("");
  }

  /** What a check found, under the last heading: its mark, and the text beside it. */
  found(mark: string, text: string): void {
    this.write(
      wrap(this.shown(text), this.room() - 2).map((l, i) =>
        this.row(`${i === 0 ? mark : " "} ${l}`),
      ),
    );
  }

  /** An empty line with nothing drawn: what comes next, or came, is not ours. */
  apart(): void {
    this.write([""]);
  }

  /** An empty line between two parts. */
  pause(): void {
    this.write([this.gap()]);
  }

  /**
   * The last lines of the run. `ready`: what went well, said first. `next`: what to do now, which
   * stands out: how, and on a line of its own what. `after`: said last, apart from it.
   */
  close(
    texts: readonly string[],
    o: {
      ready?: string | null;
      next?: { how: string; what: string; more: string } | null;
      after?: readonly string[];
    } = {},
  ): void {
    const { ready = null, next = null, after = [] } = o;
    if (ready !== null) {
      this.write([
        this.row(this.style("green", `${this.sign.ok} ${this.shown(ready)}`)),
        this.gap(),
      ]);
    }
    const lines = texts.flatMap((t) => wrap(this.shown(t), this.room()));
    if (next !== null) {
      if (lines.length > 0) lines.push("");
      const what = wrap(this.shown(next.what), this.room() - 2);
      lines.push(
        ...wrap(this.shown(next.how), this.room()).map((l) => this.style("bold", l)),
        ...what.map((l) => `  ${this.style(["bold", "cyan"], l)}`),
        ...wrap(this.shown(next.more), this.room()),
      );
    }
    if (after.length > 0) {
      if (lines.length > 0) lines.push("");
      lines.push(...after.flatMap((t) => wrap(this.shown(t), this.room())));
    }
    const end = this.barred() ? `${this.style("gray", this.sign.end)}  ` : "  ";
    this.write([
      ...lines.map((l, i) =>
        i === lines.length - 1 ? `${end}${l}` : l === "" ? this.gap() : this.row(l),
      ),
      "",
    ]);
  }

  /**
   * Some of `choices` (their `selected` changed in place), or `extra`, the last entry, chosen with
   * Enter on it. Up and down move, space chooses, Enter goes on. Folded once it is done.
   */
  async some(
    q: Question,
    choices: Choice[],
    o: { extra?: string; cursor?: number; none: string },
  ): Promise<{ ending: "done" | "extra" | Unanswered; cursor: number }> {
    const count = choices.length + (o.extra === undefined ? 0 : 1);
    const free = choices.findIndex((c) => c.locked !== true);
    // With none to choose, not on `extra`: Enter alone goes on.
    let at = o.cursor ?? Math.max(0, free);
    const box = (c: Choice, here: boolean) => {
      if (c.locked) return this.style("dim", this.sign.boxed);
      if (c.selected) return this.style("green", this.sign.boxed);
      return this.style(here ? "cyan" : "dim", this.sign.box);
    };
    const entries = () => [
      ...choices.map((c, i) => this.entry(box(c, i === at), c, i === at)),
      ...(o.extra === undefined
        ? []
        : [this.entry(this.style("cyan", "+"), { label: o.extra }, at === choices.length)]),
    ];
    const keys = [this.words("move"), this.words("mark"), this.words("go_on")];
    const ending = await this.ask<"done" | "extra">(
      q,
      entries,
      () => at,
      keys,
      (key) => {
        if (key.name === "up") at = (at + count - 1) % count;
        else if (key.name === "down") at = (at + 1) % count;
        else if (key.name === "space") {
          const c = choices[at];
          if (c !== undefined && c.locked !== true) c.selected = c.selected !== true;
        } else if (key.name === "return" || key.name === "enter")
          return at === choices.length ? "extra" : "done";
        return undefined;
      },
    );
    if (ending === "done") {
      const chosen = choices.filter((c) => c.selected === true).map((c) => c.label);
      this.step(q.title, chosen.length === 0 ? [o.none] : chosen);
    } else this.ended(q, ending);
    return { ending, cursor: at };
  }

  /**
   * One of `choices`, the first (or `cursor`) unless moved; its index. A choice's word moves to it,
   * and anything else typed to `otherwise`: a check code with a y in it is no yes. Enter chooses.
   * `fleeting`: a question within another, nothing of it stays. `alone`: no line goes on from it.
   */
  async one(
    q: Question,
    choices: readonly Choice[],
    o: { fleeting?: boolean; cursor?: number; otherwise?: number; alone?: boolean } = {},
  ): Promise<number | Unanswered> {
    const after = o.alone === true ? "" : this.gap();
    let at = o.cursor ?? 0;
    const letters = choices.flatMap((c) => (c.word === undefined ? [] : [c.word.slice(0, 1)]));
    let word = "";
    const entries = () =>
      choices.map((c, i) =>
        this.entry(
          i === at ? this.style("green", this.sign.on) : this.style("dim", this.sign.radio),
          c,
          i === at,
        ),
      );
    const r = await this.ask<{ at: number }>(
      q,
      entries,
      () => at,
      [
        letters.length === 0
          ? this.words("move")
          : this.words("letters_move", { letters: letters.join("/") }),
        this.words("choose"),
      ],
      (key, typed) => {
        const back = key.name === "backspace";
        if (key.name === "up") at = (at + choices.length - 1) % choices.length;
        else if (key.name === "down") at = (at + 1) % choices.length;
        else if (key.name === "return" || key.name === "enter") return { at };
        else if (letters.length > 0 && (back || (typed !== undefined && !/\p{Cc}/u.test(typed)))) {
          word = back ? [...word].slice(0, -1).join("") : word + (typed ?? "").toLowerCase();
          const to = choices.findIndex((c) => c.word?.startsWith(word.trim()) === true);
          at = word.trim() === "" ? (o.cursor ?? 0) : to >= 0 ? to : (o.otherwise ?? at);
          return undefined;
        }
        word = "";
        return undefined;
      },
    );
    if (typeof r === "string") {
      if (o.fleeting !== true || r !== "aborted") this.ended(q, r, after);
      return r;
    }
    if (o.fleeting !== true) this.step(q.title, [(choices[r.at] as Choice).label], "done", after);
    return r.at;
  }

  /** A line typed; `initial` when nothing is. `wrong`: why it is not taken (asked on), or null. */
  async type(
    q: Question,
    initial: string,
    wrong: (text: string) => string | null,
    o: { fleeting?: boolean } = {},
  ): Promise<{ text: string } | Unanswered> {
    let text = "";
    let why: string | null = null;
    const cursor = (ch: string) =>
      this.plain ? (ch === " " ? "_" : ch) : this.style("inverse", ch);
    const entries = () => [
      text === "" && initial !== ""
        ? `${cursor([...initial][0] as string)}${this.style("dim", [...initial].slice(1).join(""))}`
        : `${fit(this.shown(text), this.room() - 1, this.sign.more)}${cursor(" ")}`,
      ...(why === null ? [] : wrap(this.shown(why), this.room()).map((l) => this.style("red", l))),
    ];
    const r = await this.ask<{ text: string }>(
      q,
      entries,
      () => 0,
      null,
      (key, typed) => {
        if (key.name === "return" || key.name === "enter") {
          const given = text.trim() === "" ? initial : text.trim();
          why = wrong(given);
          return why === null ? { text: given } : undefined;
        }
        if (key.name === "backspace") text = [...text].slice(0, -1).join("");
        else if (typed !== undefined && !key.ctrl && !key.meta && !/\p{Cc}/u.test(typed))
          text += typed;
        return undefined;
      },
    );
    if (typeof r === "string") {
      if (o.fleeting !== true || r !== "aborted") this.ended(q, r);
      return r;
    }
    if (o.fleeting !== true) this.step(q.title, [r.text]);
    return r;
  }

  /** A question drawn anew after each key until one gives an answer; then gone from the screen. */
  private async ask<T>(
    q: Question,
    entries: () => string[],
    at: () => number,
    keys: readonly string[] | null,
    step: (key: Key, typed: string | undefined) => T | undefined,
  ): Promise<T | Unanswered> {
    const out = this.term.output as Terminal["output"] & { columns?: number };
    let drawn: string[] = [];
    const erase = () => {
      // At the width it has now: a window made narrower has broken the lines anew.
      const rows = rowsOf(out, drawn);
      if (rows > 0) out.write(`\x1b[${rows}F\x1b[J`);
      drawn = [];
    };
    const draw = () => {
      const lines = this.question(q, entries(), at(), keys);
      erase();
      this.write(lines);
      drawn = lines;
    };
    out.on("resize", draw);
    try {
      const r = await rawKeys<T | "aborted">(
        this.term,
        (typed, key) => {
          if (quits(key)) return "aborted";
          const answer = step(key, typed);
          if (answer === undefined) draw();
          return answer;
        },
        () => {
          if (!this.plain) out.write("\x1b[?25l");
          draw();
        },
      );
      if (r !== "no_raw") erase();
      return r;
    } finally {
      out.off("resize", draw);
      if (!this.plain) out.write("\x1b[?25h");
    }
  }

  /**
   * A question's lines, no more than the window has: first the explanations go, then what is below
   * the entries, then entries.
   */
  private question(
    q: Question,
    entries: string[],
    at: number,
    keys: readonly string[] | null,
  ): string[] {
    const heading = this.heading(this.style("cyan", this.sign.now), q.title, "bold");
    const part = (texts: readonly string[] | undefined) =>
      (texts ?? []).flatMap((t) => this.text(t, "cyan"));
    const before = part(q.before);
    const after = part(q.after);
    const gap = this.gap("cyan");
    const how = (keys ?? []).join(` ${this.sign.dot} `);
    const hints =
      keys === null
        ? []
        : [gap, this.row(this.style("dim", fit(`${this.sign.moves} ${how}`, this.room())), "cyan")];
    const foot = this.barred() ? [this.style("cyan", this.sign.end)] : [];
    const all = (mid: string[], b: string[], a: string[]) => [
      ...heading,
      ...(b.length > 0 ? [...b, gap] : []),
      ...mid.flatMap((e) => e.split("\n").map((l) => this.row(l, "cyan"))),
      ...(a.length > 0 ? [gap, ...a] : []),
      ...hints,
      ...foot,
    ];
    const rows = (this.term.output as { rows?: number }).rows ?? 0;
    const fits = (lines: string[]) => rows <= 0 || lines.length < rows;
    const alone = entries.map((e) => e.split("\n")[0] as string);
    for (const lines of [
      all(entries, before, after),
      all(entries, before, []),
      all(entries, [], []),
    ])
      if (fits(lines)) return lines;
    const most = Math.max(1, rows - 1 - all([], [], []).length);
    const from = Math.min(Math.max(0, at - Math.floor(most / 2)), entries.length - most);
    return all(alone.slice(Math.max(0, from), Math.max(0, from) + most), [], []);
  }

  /** A question that got no answer: said so where it stood (not without raw mode: nothing was). */
  private ended(q: Question, how: "extra" | Unanswered, after = this.gap()): void {
    if (how === "aborted" || how === "eof" || how === "interrupted")
      this.step(q.title, [this.words("given_up")], "off", after);
  }

  private entry(mark: string, c: Choice, here: boolean): string {
    const hint = c.hint === undefined ? "" : ` (${this.shown(c.hint)})`;
    const room = this.room() - width(this.sign.box) - 1 - width(hint);
    const label = fit(this.shown(c.label), Math.max(12, room), this.sign.more);
    const below =
      c.below === undefined
        ? ""
        : `\n  ${this.style("dim", fit(this.shown(c.below), this.room() - 2, this.sign.more))}`;
    return `${mark} ${c.locked ? this.style("dim", label) : here ? this.style("cyan", label) : label}${hint}${below}`;
  }

  /** Text as it may go to the terminal, `~` for the home directory. */
  private shown(text: string): string {
    return visible(tilde(text, this.home));
  }

  /** A mark and a title, in as many lines as it needs. */
  private heading(mark: string, title: string, style?: Style): string[] {
    return wrap(this.shown(title), this.room()).map((l, i) => {
      const text = style === undefined ? l : this.style(style, l);
      return i === 0 ? `${mark}  ${text}` : this.row(text, style === undefined ? "gray" : "cyan");
    });
  }

  private text(text: string, bar: "gray" | "cyan" = "gray"): string[] {
    return wrap(this.shown(text), this.room()).map((l) => this.row(l, bar));
  }

  private row(text: string, bar: "gray" | "cyan" = "gray"): string {
    return `${this.barred() ? `${this.style(bar, this.sign.bar)}  ` : "  "}${text}`;
  }

  private gap(bar: "gray" | "cyan" = "gray"): string {
    return this.barred() ? this.style(bar, this.sign.bar) : "";
  }

  /** The window's columns; an output that has none (no terminal) is as wide as can be. */
  private columns(): number {
    const { columns } = this.term.output as { columns?: number };
    return columns === undefined ? Number.POSITIVE_INFINITY : columns || UNKNOWN_WIDTH;
  }

  private barred(): boolean {
    return this.columns() >= BARRED;
  }

  /** The columns text has beside the line. */
  private room(): number {
    const columns = this.columns();
    if (columns === Number.POSITIVE_INFINITY) return columns;
    return Math.max(1, Math.min(columns, WIDEST) - (this.barred() ? 4 : 3));
  }

  private style(style: Style, text: string): string {
    return this.plain ? text : styleText(style, text, { validateStream: false });
  }

  private write(lines: readonly string[]): void {
    this.term.output.write(`${lines.join("\n")}\n`);
  }
}
