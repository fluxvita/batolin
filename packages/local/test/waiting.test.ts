// The line a person sees while the command line works, and the marks of a state (cli/waiting.ts).

import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { width } from "../src/cli/picker.ts";
import { markOf, personLooks, waiting } from "../src/cli/waiting.ts";
import { until } from "./helpers.ts";
import { onTerminal } from "./pty.ts";

const HIDE = "\x1b[?25l";
const SHOW = "\x1b[?25h";
const after = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Of {
  tty?: boolean;
  /** Standard output goes elsewhere, a pager say; standard error is the terminal's. */
  piped?: boolean;
  columns?: number;
  env?: Record<string, string>;
  json?: boolean;
  session?: boolean | null;
}
/** One screen for both outputs, as a terminal is; what is left on it, played as one would. */
function terminal(o: Of = {}) {
  let out = "";
  const make = () => {
    const w = new Writable({
      write(chunk, _enc, cb) {
        out += chunk.toString();
        cb();
      },
    }) as Writable & { isTTY?: boolean; columns?: number };
    if (o.tty !== false) w.isTTY = true;
    if (o.columns !== undefined) w.columns = o.columns;
    return w;
  };
  const stop = new AbortController();
  const [stdout, stderr] = [make(), make()];
  if (o.piped) delete stdout.isTTY;
  const ctx = {
    ...{ env: { LANG: "en_US.UTF-8", TERM: "xterm", NO_COLOR: "1", ...o.env } },
    ...{ stdout, stderr, signal: stop.signal, json: o.json === true },
    ...(o.session === null ? {} : { inHostSession: async () => o.session === true }),
  };
  const left = () =>
    out
      .split("\n")
      .map((l) => stripVTControlCharacters(l.split("\x1b[2K").at(-1) as string).replace(/^\r/, ""))
      .join("\n");
  return { ctx, stop, out: () => out, left };
}

describe("a wait at a terminal", () => {
  // Fails if what is quick draws anything, its result line included.
  it("quick: nothing", async () => {
    const s = terminal();
    const r = await waiting(s.ctx, "Checking", () => after(50).then(() => 7), {
      done: () => ({ state: "done", text: "Checked" }),
    });
    await after(400);
    assert.equal(r, 7);
    assert.equal(s.out(), "");
  });

  // Fails if a slow one is not shown, does not move, or leaves more than its result; or if the
  // cursor stays hidden.
  it("slow: shown, moving, then folded to what it came to", async () => {
    const s = terminal();
    await waiting(s.ctx, "Checking", () => after(700), {
      done: () => ({ state: "attention", text: "2 things" }),
    });
    const frames = new Set(s.out().match(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g));
    assert.ok(frames.size >= 2, "it moves");
    assert.match(s.out(), /[⠋⠙⠹] Checking/);
    assert.equal(s.left(), "! 2 things\n");
    assert.ok(s.out().lastIndexOf(SHOW) > s.out().lastIndexOf(HIDE));
  });

  // Fails if off a terminal, for a program, or for a session, known by its variables or by its
  // processes alone, one byte is written; or if it is drawn when that cannot be told.
  it("nobody at a terminal: not a byte", async () => {
    for (const [why, o] of Object.entries({
      "no terminal": { tty: false },
      "standard output elsewhere": { piped: true },
      "--json": { json: true },
      dumb: { env: { TERM: "dumb" } },
      "a session's variables": { env: { CLAUDE_CODE_SESSION_ID: "s" } },
      "a session by its processes": { session: true },
      "not known": { session: null },
    } satisfies Record<string, Of>)) {
      const s = terminal(o);
      await waiting(s.ctx, "Checking", () => after(450), {
        done: () => ({ state: "done", text: "Checked" }),
      });
      assert.equal(s.out(), "", why);
      assert.equal(await personLooks(s.ctx), false, why);
    }
    assert.equal(await personLooks(terminal().ctx), true);
  });

  // Fails if what a command writes meanwhile is mixed up with the line, or lost; if anything moves
  // while a question stands on the screen; or if the outputs are not as they were afterwards.
  it("others' lines go above it; a question holds it still", async () => {
    const s = terminal();
    const { write } = s.ctx.stdout;
    await waiting(s.ctx, "Checking", async () => {
      await after(450);
      s.ctx.stdout.write("one\n");
      await after(150);
      s.ctx.stderr.write("Passphrase: ");
      const asked = s.out();
      await after(300);
      assert.equal(s.out(), asked, "nothing moves");
      s.ctx.stderr.write("\n");
      await after(150);
    });
    assert.equal(s.left(), "one\nPassphrase: \n");
    assert.equal(s.ctx.stdout.write, write);
  });

  // Fails if a line is wider than the window, which would leave rows behind it; if plain characters
  // are not kept to where they have to be; or if no colour means no mark.
  it("narrow, plain, without colour", async () => {
    const s = terminal({ columns: 20, env: { LANG: "C" } });
    await waiting(s.ctx, "Looking for hubs on this network", () => after(600));
    for (const l of s.out().split("\x1b[2K").slice(1)) {
      assert.ok(width(stripVTControlCharacters(l).replace("\r", "")) < 20, l);
    }
    assert.match(s.out(), /[|/\\-] Look.*\.\.\./);
    assert.ok(
      [...s.out()].every((c) => c.charCodeAt(0) < 128),
      s.out(),
    );
    const plain = { NO_COLOR: "1", LANG: "en_US.UTF-8" };
    const all = (env: object) =>
      (["done", "attention", "failed"] as const).map((m) => markOf(m, { ...env }));
    assert.deepEqual(all(plain), ["✓", "!", "✗"]);
    assert.deepEqual(all({ ...plain, LANG: "C" }), ["+", "!", "x"]);
    assert.deepEqual(all({ LANG: "en_US.UTF-8" }).map(stripVTControlCharacters), ["✓", "!", "✗"]);
    assert.notEqual(markOf("done", { LANG: "en_US.UTF-8" }), "✓", "in colour");
  });

  // Fails if a wait within a wait draws a second line, or the first one's words do not come back.
  it("one within another: one line", async () => {
    const s = terminal();
    await waiting(s.ctx, "Outer", async (say) => {
      await after(450);
      await waiting(s.ctx, "Inner", () => after(250));
      await waiting(s.ctx, "Aside", () => after(250), { aside: true });
      await after(150);
      say("Last");
      await after(150);
    });
    const said = s.out().match(/Outer|Inner|Aside|Last/g) ?? [];
    assert.deepEqual(
      said.filter((w, i) => w !== said[i - 1]),
      ["Outer", "Inner", "Outer", "Last"],
    );
    assert.equal(s.left(), "");
  });
});

describe("a wait on a real terminal", () => {
  const env = { PATH: process.env["PATH"], LANG: "en_US.UTF-8", NO_COLOR: "1" };
  const script = fileURLToPath(new URL("./pty-waiting.ts", import.meta.url));
  /** What a terminal is left with: the last of what was drawn on each row. */
  const rows = (out: string) =>
    out.split("\r\n").map((l) => stripVTControlCharacters(l.split("\x1b[2K").at(-1) as string));

  // Fails if, however it ends, a half line stays, the cursor stays hidden, or what comes after is
  // written behind the line.
  for (const [how, code, left] of [
    ["done", 0, ["✓ Found one hub", "after", ""]],
    ["fails", 1, ["no network", ""]],
    ["exits", 3, [""]],
    ["waits", 1, ["interrupted", ""]],
  ] as const) {
    it(how === "waits" ? "Ctrl-C" : how, async (t) => {
      const term = onTerminal(t, [how], env, script);
      await until(() => term.out().includes("Looking for hubs"), 10_000);
      if (how === "waits") await term.type("Looking for hubs", "\x03");
      assert.equal(await term.exit, code, term.out());
      assert.deepEqual(rows(term.out().replace("^C", "")), left, JSON.stringify(term.out()));
      assert.ok(term.out().lastIndexOf(SHOW) > term.out().lastIndexOf(HIDE), "the cursor is back");
    });
  }
});
