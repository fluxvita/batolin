// What a person at a terminal sees while the command line works (4.13, decision record 0049): one
// line, drawn over, that says what is waited for; and the marks for how a thing stands. Nowhere
// else: a session pays for each line it reads, and a program's output does not change by a character.

import type { Writable } from "node:stream";
import { stripVTControlCharacters, styleText } from "node:util";
import type { CommandContext } from "./command.ts";
import { asciiOnly, fit } from "./look.ts";
import { visible, width } from "./picker.ts";
import { sessionHint } from "./session-env.ts";

/** Shown once it has taken this long: what is quick does not flicker. */
const AFTER_MS = 300;
const FRAME_MS = 100;
/** From here on, how long it has taken is said too. */
const TIMED_MS = 10_000;

export type State = "done" | "attention" | "failed";

const MARKS: Record<State, { sign: string; ascii: string; style: "green" | "yellow" | "red" }> = {
  done: { sign: "✓", ascii: "+", style: "green" },
  attention: { sign: "!", ascii: "!", style: "yellow" },
  failed: { sign: "✗", ascii: "x", style: "red" },
};
const TURNING = { sign: [..."⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"], ascii: [..."|/-\\"] };

type Env = Readonly<Record<string, string | undefined>>;
type Screen = Writable & { isTTY?: boolean; columns?: number };
type Drawn = Pick<
  CommandContext,
  "env" | "stdout" | "stderr" | "signal" | "json" | "inHostSession"
>;

const coloured = (env: Env, style: Parameters<typeof styleText>[0], text: string): string =>
  (env["NO_COLOR"] ?? "") !== "" ? text : styleText(style, text, { validateStream: false });

/** The mark of a state. The word stays beside it: neither it nor its colour says anything alone. */
export function markOf(state: State, env: Env): string {
  const m = MARKS[state];
  return coloured(env, m.style, asciiOnly(env) ? m.ascii : m.sign);
}

/** The mark alone, for text that goes through CommandContext.emit; `paint` gives it its colour. */
export const signOf = (state: State, env: Env): string =>
  asciiOnly(env) ? MARKS[state].ascii : MARKS[state].sign;

/**
 * Colours the marks (signOf) a line has right after `before`, the pattern of what is there of ours:
 * a sign in another's words, further on, is theirs and stays as it is.
 */
export function paint(env: Env, before: string): (text: string) => string {
  const states = Object.keys(MARKS) as State[];
  const at = new RegExp(`^(${before})([✓✗!+x])(?= )`, "gm");
  return (text) =>
    text.replace(at, (all, head: string, sign: string) => {
      const state = states.find((s) => signOf(s, env) === sign);
      return state === undefined ? all : `${head}${markOf(state, env)}`;
    });
}

/** Whether both outputs are a terminal that can be drawn on, and no session is known to read it. */
function mayDraw(ctx: Drawn): boolean {
  return (
    !ctx.json &&
    (ctx.stdout as Screen | undefined)?.isTTY === true &&
    (ctx.stderr as Screen | undefined)?.isTTY === true &&
    ctx.env["TERM"] !== "dumb" &&
    sessionHint(ctx.env) === null
  );
}

/**
 * Whether a person looks at this command's output on a terminal. A session can have a terminal too,
 * and may have cleared its variables: by the processes above, and not known counts as a session.
 */
export async function personLooks(ctx: Drawn): Promise<boolean> {
  if (!mayDraw(ctx)) return false;
  return (await ctx.inHostSession?.().catch(() => true)) === false;
}

/** The wait under way on each terminal: one within it only changes what its line says. */
const under = new WeakMap<Writable, Line>();

/** One wait's line. What others write meanwhile goes above it. */
class Line {
  private readonly ctx: Drawn;
  private readonly out: Screen;
  private readonly env: Env;
  private readonly bar: string;
  private readonly since = Date.now();
  text: string;
  private frame = 0;
  private on = false;
  private over = false;
  /** Something not ended by a newline is on the screen: a question. Nothing moves until it is. */
  private held = false;
  /** Whether it has been on the screen at all. */
  shown = false;
  private readonly timers: NodeJS.Timeout[] = [];
  private restore: (() => void) | null = null;

  constructor(ctx: Drawn, text: string, bar: string) {
    this.bar = bar;
    this.ctx = ctx;
    this.out = ctx.stderr as Screen;
    this.env = ctx.env;
    this.text = text;
  }

  start(): void {
    this.timers.push(setTimeout(() => void this.begin(), AFTER_MS));
  }

  private async begin(): Promise<void> {
    if (!(await personLooks(this.ctx)) || this.over || this.ctx.signal.aborted) return;
    this.takeOutputs();
    this.shown = true;
    this.draw();
    this.timers.push(setInterval(() => this.draw(), FRAME_MS));
  }

  say(text: string): boolean {
    this.text = text;
    if (this.shown) this.draw();
    return this.shown;
  }

  private draw(): void {
    if (this.over || this.held || this.ctx.signal.aborted) return;
    const ascii = asciiOnly(this.env);
    const frames = ascii ? TURNING.ascii : TURNING.sign;
    const mark = frames[this.frame++ % frames.length] as string;
    const took = Date.now() - this.since;
    const time = took < TIMED_MS ? "" : ` (${Math.floor(took / 1000)}s)`;
    const room = Math.max(
      1,
      (this.out.columns || 80) -
        1 -
        width(stripVTControlCharacters(this.bar)) -
        width(mark) -
        1 -
        width(time),
    );
    const said = fit(visible(this.text), room, ascii ? "..." : "…");
    this.raw(
      `${this.on ? "\r" : "\x1b[?25l"}\x1b[2K${this.bar}${coloured(this.env, "cyan", mark)} ${said}${time}`,
    );
    this.on = true;
  }

  private erase(): void {
    if (!this.on) return;
    this.raw("\r\x1b[2K\x1b[?25h");
    this.on = false;
  }

  /** Its own writes, past what takeOutputs puts in the way. */
  private raw: (text: string) => void = (text) => void this.out.write(text);

  /** While it is drawn, whatever is written by others takes its line away first. */
  private takeOutputs(): void {
    const streams = [...new Set([this.ctx.stdout, this.ctx.stderr])];
    const own = this.out.write.bind(this.out) as (text: string) => boolean;
    this.raw = (text) => void own(text);
    const was = streams.map((s) => ({ s, write: s.write, had: Object.hasOwn(s, "write") }));
    for (const { s, write } of was) {
      s.write = ((chunk: unknown, ...rest: unknown[]) => {
        this.erase();
        this.held = !String(chunk).endsWith("\n");
        return (write as (...a: unknown[]) => boolean).call(s, chunk, ...rest);
      }) as typeof s.write;
    }
    // Ended without its finally (process.exit): the cursor is back all the same.
    const left = () => this.erase();
    process.once("exit", left);
    this.restore = () => {
      process.off("exit", left);
      for (const { s, write, had } of was) {
        if (had) s.write = write;
        else delete (s as { write?: unknown }).write;
      }
    };
  }

  end(): void {
    this.over = true;
    for (const t of this.timers) clearInterval(t);
    this.erase();
    this.restore?.();
  }
}

/** Says something else on the line of a wait; whether that line is on the screen. */
export type Say = (text: string) => boolean;

/**
 * Does `work`; a person who has to wait for it sees `text` meanwhile. `done`: what it came to, left
 * where the line was, for a wait that was seen. Whatever is thrown is thrown on, the line gone.
 * `plain`: written at once, on standard error, where nothing is drawn. `bar`: what the lines of a
 * run of steps begin with (Steps.bar).
 */
export async function waiting<T>(
  ctx: Drawn,
  text: string,
  work: (say: Say) => Promise<T>,
  o: {
    done?: (result: T) => { state: State; text: string } | null;
    plain?: string;
    bar?: string;
    /** Says nothing within another wait, whose words tell more. */
    aside?: boolean;
  } = {},
): Promise<T> {
  // With something to say in its place, who looks is asked before; else only once it is slow.
  if (!mayDraw(ctx) || (o.plain !== undefined && !(await personLooks(ctx)))) {
    if (o.plain !== undefined) ctx.stderr.write(o.plain);
    return work(() => false);
  }
  const outer = under.get(ctx.stderr);
  const line = outer ?? new Line(ctx, text, o.bar ?? "");
  const before = line.text;
  if (outer === undefined) {
    under.set(ctx.stderr, line);
    line.start();
  } else if (o.aside !== true) line.say(text);
  let result: T;
  try {
    result = await work((t) => line.say(t));
  } finally {
    if (outer === undefined) {
      under.delete(ctx.stderr);
      line.end();
    } else line.say(before);
  }
  const came = line.shown ? (o.done?.(result) ?? null) : null;
  if (came !== null)
    ctx.stderr.write(`${o.bar ?? ""}${markOf(came.state, ctx.env)} ${visible(came.text)}\n`);
  return result;
}
