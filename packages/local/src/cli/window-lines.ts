// A page's lines broken here and not by the terminal (4.13, #908, #914): what goes on in the next row is
// set in under its own text, so that it is not taken for a line of the page, and a command to be
// typed stays in one piece. For a person at a window whose width is known; a pipe, --json and a
// session get the text as it is.

import type { CommandContext } from "./command.ts";
import { personReads } from "./language.ts";
import { KEPT, WIDEST, wrap } from "./look.ts";
import { width } from "./picker.ts";

/** Where the rest of a line begins that begins at `indent`. */
export type Hang = (indent: number) => number;
const SET_IN: Hang = (indent) => indent + 2;
/** Prose: straight under itself. */
export const STRAIGHT: Hang = (indent) => indent;

/** The fewest columns a description keeps beside what it describes; with fewer it goes below. */
const BESIDE_MIN = 24;

/**
 * `text` with each line longer than `columns` broken. A line goes on where `hang` says, by default
 * two columns further in than it begins; one of two columns (two spaces or more between them), under its second. A word longer
 * than the room stays whole: it may be there to be copied. So does a name beside its bar, which is
 * in short pieces already (names.ts).
 */
export function inWindow(text: string, columns: number, hang: Hang = SET_IN): string {
  const max = Math.min(columns, WIDEST);
  return text
    .split("\n")
    .flatMap((line) => {
      if (width(line) <= max || /^\s*\u2502/.test(line)) return [line];
      const [, indent = "", rest = ""] = /^(\s*)(.*)$/s.exec(line) ?? [];
      const [, left = "", gap = "", right = ""] = /^(\S.*?)(\s{2,})(\S.*)$/s.exec(rest) ?? [];
      const at = width(indent + left + gap);
      if (left !== "" && max - at >= BESIDE_MIN) {
        return under(`${indent}${left}${gap}`, " ".repeat(at), right, max);
      }
      const in_ = " ".repeat(hang(width(indent)));
      if (max - width(in_) < 1) return [line];
      // The first line has more columns than those after it: broken as if it had not.
      return under(indent, in_, rest, max);
    })
    .join("\n");
}

function under(first: string, others: string, text: string, max: number): string[] {
  const room = max - width(others);
  // A name somebody else chose, in its quotes: no row begins in the middle of it, as one of ours.
  const whole = text.replace(/"(?:\\.|[^"\\])*"/g, (q) =>
    width(q) <= room ? q.replaceAll(" ", KEPT) : q,
  );
  const lines = wrap(whole, room, { cut: false });
  return lines.map((l, i) => `${i === 0 ? first : others}${l}`);
}

type Reader = Pick<CommandContext, "env" | "json" | "inHostSession" | "stdout" | "stderr">;
const known = new WeakMap<object, Promise<number | null>>();

/** How `stream`'s lines are broken: as inWindow for a person at a window, else not at all. */
export async function lineBreaks(
  ctx: Reader,
  stream: "stdout" | "stderr",
): Promise<(text: string, hang?: Hang) => string> {
  const out = ctx[stream] as object as { columns?: number };
  let columns = known.get(out);
  if (columns === undefined) {
    // 0: a terminal that does not say how wide it is.
    const wide = out.columns ?? 0;
    columns =
      wide === 0 ? Promise.resolve(null) : personReads(ctx, out).then((p) => (p ? wide : null));
    known.set(out, columns);
  }
  const max = await columns;
  return max === null ? (text) => text : (text, hang) => inWindow(text, max, hang);
}

/**
 * Where the rest of a line stands on the page to confirm, whose own lines begin at 0, 2 and 4: never
 * at one of these, or the end of a sentence would look like an item under it.
 */
export const CONFIRM_HANG: Hang = (indent) => Math.max(indent + 4, 6);

/** Writes `text` and a line's end to standard error, its lines broken for who reads it. */
export async function note(ctx: Reader, text: string, hang?: Hang): Promise<void> {
  const broken = await lineBreaks(ctx, "stderr");
  ctx.stderr.write(`${broken(text, hang)}\n`);
}

/** ctx.emit, its text's lines broken for who reads standard output. */
export async function emitsBroken(ctx: CommandContext): Promise<CommandContext["emit"]> {
  const broken = await lineBreaks(ctx, "stdout");
  return (result, text, paint) => ctx.emit(result, () => broken(text()), paint);
}
