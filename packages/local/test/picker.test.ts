import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { describe, it } from "node:test";
import { checklist, type Terminal, typeLine } from "../src/cli/picker.ts";

// The terminal lists of batolin start (4.13 step 2): keys, and the terminal always put back in
// the mode it was in, whatever ends them.

function term(o: { write?: (chunk: string) => void } = {}) {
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
});
