// Interactive lists on a terminal (4.13 start, step 2): a checklist moved through with the arrow
// keys, toggled with space, confirmed with Enter; a list to choose one from; a line typed in.
// Node's own keypress events and the terminal's raw mode, no dependency. Whatever ends them (a
// key, the input ending, an error, a signal), the terminal goes back to the mode it was in.
//
// Without raw mode (no setRawMode, or it throws) nothing is drawn: the caller asks another way.

import { emitKeypressEvents } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { seen } from "../seen.ts";

/** The terminal the lists are drawn on. */
export interface Terminal {
  input: Readable & { isTTY?: boolean; isRaw?: boolean; setRawMode?: (raw: boolean) => unknown };
  output: Writable;
  /** Aborted on SIGINT or SIGTERM (CommandContext.signal). */
  signal: AbortSignal;
}

/** One entry of a checklist. `locked`: shown, never toggled (an account taken in by default). */
export interface PickItem {
  label: string;
  selected: boolean;
  locked?: boolean;
}

/** A titled group of a checklist (one per host). */
export interface PickGroup {
  title: string;
  items: PickItem[];
}

/**
 * How a list ended: confirmed (done), the extra last entry chosen (extra), given up (aborted:
 * Ctrl-C or Ctrl-D), the input ended (eof), a signal (interrupted), or no raw mode (no_raw).
 */
export type Ending = "done" | "extra" | "aborted" | "eof" | "interrupted" | "no_raw";

export interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

/**
 * Runs `step` for each key in raw mode until it returns an ending; then the terminal back in
 * the mode it was in, the listeners gone, the input paused. no_raw without touching anything.
 */
export async function rawKeys<T>(
  term: Terminal,
  step: (text: string | undefined, key: Key) => T | undefined,
  start: () => void,
): Promise<T | "eof" | "interrupted" | "no_raw"> {
  const input = term.input;
  if (typeof input.setRawMode !== "function") return "no_raw";
  const wasRaw = input.isRaw === true;
  try {
    input.setRawMode(true);
  } catch {
    return "no_raw";
  }
  emitKeypressEvents(input);
  let done: (v: T | "eof" | "interrupted") => void = () => {};
  const result = new Promise<T | "eof" | "interrupted">((resolve) => {
    done = resolve;
  });
  const onKey = (text: string | undefined, key: Key | undefined) => {
    try {
      const r = step(text, key ?? {});
      if (r !== undefined) done(r);
    } catch (err) {
      done(Promise.reject(err) as never);
    }
  };
  const onEnd = () => done("eof");
  const onAbort = () => done("interrupted");
  input.on("keypress", onKey);
  input.on("end", onEnd);
  term.signal.addEventListener("abort", onAbort, { once: true });
  try {
    if (term.signal.aborted) return "interrupted";
    // Ended at an earlier question (Ctrl-D there): its end is not told again.
    if (input.readableEnded || input.destroyed) return "eof";
    input.resume();
    start();
    return await result;
  } finally {
    input.off("keypress", onKey);
    input.off("end", onEnd);
    term.signal.removeEventListener("abort", onAbort);
    try {
      input.setRawMode(wasRaw);
    } catch {
      // Gone: nothing to put back.
    }
    input.pause();
  }
}

/** Erases the `rows` rows last drawn, the cursor at their start. */
function erase(out: Writable, rows: number): void {
  if (rows > 0) out.write(`\x1b[${rows}F\x1b[J`);
}

/** Text as it may go to the terminal, on a line of ours (seen.ts). */
export const visible = seen;

/** How many columns `ch` takes: 2 for East Asian wide and emoji, else 1. */
function columns(ch: string): number {
  const c = ch.codePointAt(0) ?? 0;
  return (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
    ? 2
    : 1;
}

/** The columns `text` takes on the terminal. */
export function width(text: string): number {
  let n = 0;
  for (const ch of text) n += columns(ch);
  return n;
}

/** Writes `lines` (each a line), returning the rows they take at the terminal's width. */
function writeLines(out: Writable, lines: readonly string[]): number {
  out.write(`${lines.join("\n")}\n`);
  return rowsOf(out, lines);
}

/** The rows `lines` take on `out`; their colours take none. */
export function rowsOf(out: Writable, lines: readonly string[]): number {
  const cols = (out as { columns?: number }).columns;
  if (cols === undefined || cols <= 0) return lines.length;
  return lines.reduce(
    (rows, l) => rows + Math.max(1, Math.ceil(width(stripVTControlCharacters(l)) / cols)),
    0,
  );
}

/** Ctrl-C or Ctrl-D. */
export const quits = (key: Key) => key.ctrl === true && (key.name === "c" || key.name === "d");

/**
 * A checklist (4.13 start): `groups` drawn under their titles, then `extra` as the last entry
 * (Enter on it ends with extra). Up and down move, space toggles, Enter confirms; Ctrl-C or
 * Ctrl-D give up. The items' `selected` are changed in place; `cursor` is where it was left.
 */
export async function checklist(
  term: Terminal,
  groups: readonly PickGroup[],
  extra: string,
  cursor = 0,
): Promise<{ ending: Ending; cursor: number }> {
  const items = groups.flatMap((g) => g.items);
  const count = items.length + 1;
  let at = Math.min(Math.max(cursor, 0), count - 1);
  let drawn = 0;
  const draw = () => {
    erase(term.output, drawn);
    const lines: string[] = [];
    let i = 0;
    for (const g of groups) {
      if (g.items.length === 0) continue;
      lines.push(visible(g.title));
      for (const it of g.items) {
        const box = it.selected ? "[x]" : "[ ]";
        lines.push(`${i === at ? ">" : " "} ${box} ${visible(it.label)}`);
        i++;
      }
    }
    lines.push(`${at === items.length ? ">" : " "}     ${visible(extra)}`);
    lines.push("↑↓ move · space toggle · Enter confirm · Ctrl-C give up");
    drawn = writeLines(term.output, lines);
  };
  const ending = await rawKeys<Ending>(
    term,
    (_text, key) => {
      if (quits(key)) return "aborted";
      if (key.name === "up") at = (at + count - 1) % count;
      else if (key.name === "down") at = (at + 1) % count;
      else if (key.name === "space" && at < items.length) {
        const it = items[at] as PickItem;
        if (!it.locked) it.selected = !it.selected;
      } else if (key.name === "return" || key.name === "enter") {
        return at === items.length ? "extra" : "done";
      } else return undefined;
      draw();
      return undefined;
    },
    draw,
  );
  // Anything but confirming: the list goes from the screen (it is drawn again if it comes back).
  if (ending !== "done") erase(term.output, drawn);
  return { ending, cursor: at };
}

/** Choosing one of `options` (Enter), or none (Ctrl-C, Ctrl-D: null). */
export async function chooseOne(
  term: Terminal,
  title: string,
  options: readonly string[],
  /** Lines under the options: what helps to choose. */
  note: readonly string[] = [],
): Promise<number | null | "eof" | "interrupted" | "no_raw"> {
  let at = 0;
  let drawn = 0;
  const draw = () => {
    erase(term.output, drawn);
    const lines = [
      visible(title),
      ...options.map((o, i) => `${i === at ? ">" : " "} ${visible(o)}`),
      ...note.map(visible),
    ];
    drawn = writeLines(term.output, lines);
  };
  const r = await rawKeys<{ index: number | null }>(
    term,
    (_text, key) => {
      if (quits(key)) return { index: null };
      if (key.name === "up") at = (at + options.length - 1) % options.length;
      else if (key.name === "down") at = (at + 1) % options.length;
      else if (key.name === "return" || key.name === "enter") return { index: at };
      else return undefined;
      draw();
      return undefined;
    },
    draw,
  );
  return typeof r === "string" ? r : r.index;
}

/**
 * A line typed after `prompt`, in raw mode (so Ctrl-C does not end the process): printable
 * characters added, backspace removes, Enter gives it; Ctrl-C or Ctrl-D give null.
 */
export async function typeLine(
  term: Terminal,
  prompt: string,
): Promise<string | null | "eof" | "interrupted" | "no_raw"> {
  let text = "";
  const r = await rawKeys<{ line: string | null }>(
    term,
    (typed, key) => {
      if (quits(key)) {
        term.output.write("\n");
        return { line: null };
      }
      if (key.name === "return" || key.name === "enter") {
        term.output.write("\n");
        return { line: text.trim() };
      }
      if (key.name === "backspace") {
        const chars = [...text];
        const last = chars.pop();
        if (last !== undefined) {
          text = chars.join("");
          // A wide character takes two columns: both taken back.
          term.output.write("\b \b".repeat(columns(last)));
        }
        return undefined;
      }
      if (typed !== undefined && key.ctrl !== true && key.meta !== true && !/\p{Cc}/u.test(typed)) {
        text += typed;
        term.output.write(typed);
      }
      return undefined;
    },
    () => term.output.write(visible(prompt)),
  );
  return typeof r === "string" ? r : r.line;
}

/** Waits up to `ms`; whether Enter (or Ctrl-C, Ctrl-D, the input's end, a signal) came first. */
export async function enterWithin(term: Terminal, ms: number): Promise<boolean> {
  const time = AbortSignal.timeout(ms);
  const r = await rawKeys<true>(
    { ...term, signal: AbortSignal.any([term.signal, time]) },
    (_text, key) =>
      quits(key) || key.name === "return" || key.name === "enter" ? true : undefined,
    () => {},
  );
  return !(r === "interrupted" && time.aborted && !term.signal.aborted);
}

/**
 * A secret typed after `prompt` (a passphrase), in raw mode and never echoed: printable
 * characters added, backspace removes one, Enter gives it as typed (not trimmed: spaces are
 * part of a passphrase); Ctrl-C or Ctrl-D give null.
 */
export async function readSecret(
  term: Terminal,
  prompt: string,
): Promise<string | null | "eof" | "interrupted" | "no_raw"> {
  let text = "";
  const r = await rawKeys<{ secret: string | null }>(
    term,
    (typed, key) => {
      if (quits(key)) {
        term.output.write("\n");
        return { secret: null };
      }
      if (key.name === "return" || key.name === "enter") {
        term.output.write("\n");
        return { secret: text };
      }
      if (key.name === "backspace") {
        text = [...text].slice(0, -1).join("");
        return undefined;
      }
      if (typed !== undefined && key.ctrl !== true && key.meta !== true && !/\p{Cc}/u.test(typed)) {
        text += typed;
      }
      return undefined;
    },
    () => term.output.write(visible(prompt)),
  );
  return typeof r === "string" ? r : r.secret;
}
