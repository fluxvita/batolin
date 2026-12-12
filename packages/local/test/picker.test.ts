import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { describe, it } from "node:test";
import { checklist, type Terminal, typeLine } from "../src/cli/picker.ts";

// The terminal lists of batolin start (4.13 step 2): keys, and the terminal always put back in
// the mode it was in, whatever ends them.

function term(o: { write?: (chunk: string) => void; columns?: number } = {}) {
  const input = new PassThrough() as PassThrough & {
    isTTY: boolean;
    isRaw: boolean;
    setRawMode: (raw: boolean) => void;
  };
  input.isTTY = true;
  input.isRaw = false;
  const modes: boolean[] = [];
  input.setRawMode = (raw) => {
    modes.push(raw);
    input.isRaw = raw;
  };
  let text = "";
  const output = new Writable({
    write(chunk, _enc, cb) {
      o.write?.(chunk.toString());
      text += chunk.toString();
      cb();
    },
  });
  if (o.columns !== undefined) (output as Writable & { columns: number }).columns = o.columns;
  const t: Terminal = { input, output, signal: new AbortController().signal };
  return { t, input, modes, text: () => text };
}

const tick = () => new Promise((r) => setImmediate(r));

describe("picker", () => {
  // Fails if an error while drawing leaves the terminal in raw mode.
  it("an error: the terminal restored", async () => {
    const x = term({
      write: () => {
        throw new Error("gone");
      },
    });
    await assert.rejects(
      checklist(x.t, [{ title: "H", items: [{ label: "a", selected: false }] }], "add"),
      /gone/,
    );
    assert.deepEqual(x.modes, [true, false]);
  });

  // Fails if a locked entry can be toggled, or space does not toggle the others.
  it("space toggles, a locked entry stays", async () => {
    const x = term();
    const items = [
      { label: "default", selected: true, locked: true },
      { label: "other", selected: false },
    ];
    const done = checklist(x.t, [{ title: "H", items }], "add");
    await tick();
    x.input.write(" \x1b[B \r");
    const r = await done;
    assert.equal(r.ending, "done");
    assert.deepEqual(
      items.map((i) => i.selected),
      [true, true],
    );
    assert.deepEqual(x.modes, [true, false]);
  });

  // Fails if the input ending is not told apart (eof: give up), or Ctrl-C and Ctrl-D in a typed
  // line are not null (back to the list), or backspace does not take back a character.
  it("typeLine: Enter, backspace, Ctrl-C, Ctrl-D, the input ending", async () => {
    const x = term();
    const one = typeLine(x.t, "> ");
    await tick();
    x.input.write("abx\x7fc\r");
    assert.equal(await one, "abc");
    for (const key of ["\x03", "\x04"]) {
      const q = typeLine(x.t, "> ");
      await tick();
      x.input.write(key);
      assert.equal(await q, null);
    }
    const end = typeLine(x.t, "> ");
    await tick();
    x.input.end();
    assert.equal(await end, "eof");
    assert.equal(x.modes.at(-1), false);
  });

  // Fails if a line longer than the terminal is wide is counted as one row (the old list then
  // stays on the screen at each key), or a control character in a label reaches the terminal.
  it("rows at the terminal's width; control characters shown as ?", async () => {
    const x = term({ columns: 20 });
    const label = `${"d".repeat(40)}\x1b[31mred\n`;
    const done = checklist(x.t, [{ title: "H", items: [{ label, selected: false }] }], "add");
    await tick();
    x.input.write("\x1b[B\r");
    await done;
    // H (1) + "> [ ] " and the label, 59 columns (3) + "      add" (1) + the help line (3).
    assert.ok(x.text().includes("\x1b[8F\x1b[J"), "erased by 8 rows");
    assert.ok(!x.text().includes("\x1b[31m"), "no escape sequence from the label");
    assert.ok(x.text().includes("?[31mred?"));
  });

  // Fails if the list stays on the screen when it ends otherwise than confirmed (it is drawn
  // again later: two lists), a typed line given up does not end its line, or backspace on a
  // wide character takes back one column only.
  it("the list erased for a path; Ctrl-C ends the line; wide backspace", async () => {
    const x = term();
    const done = checklist(x.t, [{ title: "H", items: [{ label: "a", selected: false }] }], "add");
    await tick();
    x.input.write("\x1b[A\r");
    assert.equal((await done).ending, "extra");
    assert.ok(x.text().endsWith("\x1b[4F\x1b[J"), "the list erased");
    const q = typeLine(x.t, "> ");
    await tick();
    x.input.write("中\x7f\x03");
    assert.equal(await q, null);
    assert.ok(x.text().endsWith("> 中\b \b\b \b\n"), JSON.stringify(x.text().slice(-20)));
  });

  // Fails if a list leaves its keypress listener on the input, or the input flowing.
  it("nothing left behind: no listener, the input paused", async () => {
    const x = term();
    const done = checklist(x.t, [{ title: "H", items: [] }], "add");
    await tick();
    x.input.write("\r");
    await done;
    assert.equal(x.input.listenerCount("keypress"), 0);
    assert.equal(x.input.isPaused(), true);
  });
});
