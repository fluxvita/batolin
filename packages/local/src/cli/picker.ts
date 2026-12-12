// Interactive lists on a terminal (4.13 start, step 2): a checklist moved through with the arrow
// keys, toggled with space, confirmed with Enter; a list to choose one from; a line typed in.
// Node's own keypress events and the terminal's raw mode, no dependency. Whatever ends them (a
// key, the input ending, an error, a signal), the terminal goes back to the mode it was in.
//
// Without raw mode (no setRawMode, or it throws) nothing is drawn: the caller asks another way.

import { emitKeypressEvents } from "node:readline";
import type { Readable, Writable } from "node:stream";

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

interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

/**
 * Runs `step` for each key in raw mode until it returns an ending; then the terminal back in
 * the mode it was in, the listeners gone, the input paused. no_raw without touching anything.
 */
async function rawKeys<T>(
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

/** Erases the `lines` lines last drawn, the cursor at their start. */
function erase(out: Writable, lines: number): void {
  if (lines > 0) out.write(`\x1b[${lines}F\x1b[J`);
}

/** Ctrl-C or Ctrl-D. */
const quits = (key: Key) => key.ctrl === true && (key.name === "c" || key.name === "d");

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
      lines.push(g.title);
      for (const it of g.items) {
        const box = it.selected ? "[x]" : "[ ]";
        lines.push(`${i === at ? ">" : " "} ${box} ${it.label}`);
        i++;
      }
    }
    lines.push(`${at === items.length ? ">" : " "}     ${extra}`);
    lines.push("↑↓ move · space toggle · Enter confirm · Ctrl-C give up");
    term.output.write(`${lines.join("\n")}\n`);
    drawn = lines.length;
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
  return { ending, cursor: at };
}

/** Choosing one of `options` (Enter), or none (Ctrl-C, Ctrl-D: null). */
export async function chooseOne(
  term: Terminal,
  title: string,
  options: readonly string[],
): Promise<number | null | "eof" | "interrupted" | "no_raw"> {
  let at = 0;
  let drawn = 0;
  const draw = () => {
    erase(term.output, drawn);
    const lines = [title, ...options.map((o, i) => `${i === at ? ">" : " "} ${o}`)];
    term.output.write(`${lines.join("\n")}\n`);
    drawn = lines.length;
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
      if (quits(key)) return { line: null };
      if (key.name === "return" || key.name === "enter") {
        term.output.write("\n");
        return { line: text.trim() };
      }
      if (key.name === "backspace") {
        if (text.length > 0) {
          text = [...text].slice(0, -1).join("");
          term.output.write("\b \b");
        }
        return undefined;
      }
      if (typed !== undefined && key.ctrl !== true && key.meta !== true && !/\p{Cc}/u.test(typed)) {
        text += typed;
        term.output.write(typed);
      }
      return undefined;
    },
    () => term.output.write(prompt),
  );
  return typeof r === "string" ? r : r.line;
}
