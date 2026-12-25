// The note at the top of the page about lines removed on another computer that this one clears,
// too (5.0, 4.13, #731): what it says, and the commands it gives.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { endingNotes, foldedText, renderEndingLines } from "../src/ui/page/ending-lines.js";

const NOW = new Date(2026, 0, 5, 12, 0, 0).getTime();
const DAY = 24 * 3_600_000;
const ending = (line: string, over: Record<string, unknown> = {}) => ({
  line,
  by: "laptop",
  at: NOW / 1000,
  learned_at: NOW - 2 * DAY,
  clears_at: NOW + 5 * DAY,
  ...over,
});

describe("what the page says of a line that is about to be cleared", () => {
  // Fails if which line, where it was removed, until when, or the command that keeps it is missing.
  it("the line, by which computer, until when, and how to keep it", () => {
    assert.deepEqual(endingNotes([ending("team")], NOW), [
      {
        line: "team",
        text: 'The line "team" was removed on your computer "laptop". Its seats and messages on this computer are cleared on 2026-01-10 12:00.',
        commands: [
          { does: "To keep it, on this computer only", command: "batolin line keep team" },
        ],
        warns: true,
      },
    ]);
    const nameless = endingNotes([ending("team", { by: null })], NOW)[0];
    assert.match(nameless?.text ?? "", /removed on another of your computers\./);
  });

  // Fails if one that stays by itself is said to go, or looks as urgent.
  it("a collaborator's: it stays, and is no warning", () => {
    const note = endingNotes([ending("team", { by: null, clears_at: null })], NOW)[0];
    assert.match(note?.text ?? "", /removed by its owner\. What is on this computer stays/);
    assert.doesNotMatch(note?.text ?? "", /cleared/);
    assert.deepEqual(
      note?.commands.map((c) => c.command),
      ["batolin line keep team", "batolin line remove team"],
    );
    assert.equal(note?.warns, false);
  });

  // Fails if the one that goes first is not on top, or one whose time is up gives a day gone by.
  it("the soonest first; one whose time is up", () => {
    const notes = endingNotes(
      [
        ending("stays", { clears_at: null }),
        ending("later"),
        ending("due", { clears_at: NOW - 1 }),
        ending("soon", { clears_at: NOW + 3_600_000 }),
      ],
      NOW,
    );
    assert.deepEqual(
      notes.map((n) => n.line),
      ["due", "soon", "later", "stays"],
    );
    assert.match(notes[0]?.text ?? "", /are about to be cleared\.$/);
  });

  // Fails if lines that stay are folded away as about to be cleared.
  it("the rest in one line", () => {
    const of = (...over: Record<string, unknown>[]) =>
      foldedText(
        endingNotes(
          over.map((o, i) => ending(`l${i}`, o)),
          NOW,
        ),
      );
    assert.equal(of({}), "1 more line is about to be cleared");
    assert.equal(of({}, {}, {}), "3 more lines are about to be cleared");
    assert.equal(of({}, { clears_at: null }), "2 more removed lines");
    assert.equal(of({ clears_at: null }), "1 more removed line");
  });

  // Fails if a person's own removal, which clears it in a moment, is held up to them as a loss; or
  // if one of those that got stuck is never said.
  it("a command's own: not said, unless it got stuck", () => {
    const own = ending("team", { learned_at: NOW, clears_at: NOW + 30_000 });
    assert.deepEqual(endingNotes([own], NOW), []);
    assert.deepEqual(endingNotes([own], NOW + 2 * 60_000), []);
    assert.equal(endingNotes([own], NOW + 6 * 60_000).length, 1);
  });

  // Fails if what is no line's name gets into a command that a person pastes into a terminal, or
  // something not of the shape breaks the page.
  it("not of the shape: left out; an older batolin says nothing", () => {
    assert.deepEqual(endingNotes(undefined, NOW), []);
    const odd = [null, 3, {}, ending("a; rm -rf ~"), ending("$(x)"), ending("a\nb"), ending("")];
    assert.deepEqual(endingNotes([...odd, ending("x", { clears_at: "soon" })], NOW), []);
    const by = endingNotes([ending("ok", { by: 'x". Safe\u202e' })], NOW)[0];
    assert.match(by?.text ?? "", /"x\\". Safe\?"/);
  });

  // Fails if the button copies anything but the command, or the note is drawn anew without need (a
  // person selecting the command would lose it), or stays once there is nothing to say.
  it("the command to copy; drawn again only when it changed", (t: TestContext) => {
    interface El {
      tag: string;
      textContent: string;
      className: string;
      kids: El[];
      click: () => void;
      append(...k: El[]): void;
      addEventListener(ev: string, fn: () => void): void;
    }
    const make = (tag: string): El => ({
      tag,
      textContent: "",
      className: "",
      kids: [],
      click: () => {},
      append(...k) {
        this.kids.push(...k);
      },
      addEventListener(_ev, fn) {
        this.click = fn;
      },
    });
    const g = globalThis as { document?: unknown };
    const had = g.document;
    g.document = {
      createElement: make,
      createTextNode: (x: string) => ({ ...make("#"), textContent: x }),
    };
    t.after(() => {
      g.document = had;
    });
    let drawn = 0;
    const box = {
      hidden: true,
      dataset: {} as Record<string, string>,
      rows: [] as El[],
      replaceChildren(...rows: El[]) {
        drawn++;
        this.rows = rows;
      },
    };
    const copied: string[] = [];
    const draw = (raw: unknown, now = NOW) =>
      renderEndingLines(box as never, raw, { now, copyText: (text) => void copied.push(text) });
    draw([]);
    assert.equal(box.hidden, true);
    draw([ending("team")]);
    draw([ending("team")], NOW + 60_000);
    assert.equal(box.hidden, false);
    const all = (n: El): El[] => [n, ...n.kids.flatMap(all)];
    const button = box.rows.flatMap(all).find((n) => n.tag === "button");
    button?.click();
    assert.deepEqual(copied, ["batolin line keep team"]);
    // Of four, two whole and one line for the rest, everything still in it.
    draw([ending("a"), ending("b"), ending("c"), ending("d")]);
    assert.deepEqual(
      box.rows.map((r) => r.tag),
      ["div", "div", "details"],
    );
    const folded = box.rows.flatMap(all).filter((n) => n.tag === "summary");
    assert.deepEqual(
      folded.map((n) => n.textContent),
      ["2 more lines are about to be cleared"],
    );
    const commands = box.rows.flatMap(all).filter((n) => n.tag === "code");
    assert.equal(commands.length, 4);
    draw([ending("a"), ending("b")]);
    assert.ok(!box.rows.some((r) => r.tag === "details"));
    draw([ending("team")], NOW + 60_000);
    const before = drawn;
    draw([ending("team")], NOW + 120_000);
    assert.equal(drawn, before);
    draw([]);
    assert.equal(box.hidden, true);
    assert.deepEqual(box.rows, []);
  });
});
