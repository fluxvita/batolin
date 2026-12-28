// The note at the top of a line whose wake-ups are used up (4.10, #702): what it says, and when it
// is asked for again.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { createWakesNote, WAKES_POLL_MS, wakesUsedUp } from "../src/ui/page/wakes.js";

const NOW = new Date(2026, 0, 5, 12, 0, 0).getTime();
const at = (hours: number, minutes = 0) =>
  new Date(NOW + (hours * 60 + minutes) * 60_000).toISOString();
const use = (limit: string, left: number, max: number, resets_at: string | null = at(2, 5)) => ({
  limit,
  left,
  max,
  resets_at,
});
const seat = (name: string, usage: unknown[], undelivered = 0) => ({
  seat: name,
  state: "idle",
  usage,
  undelivered,
});

describe("what a line's note says of its wake-ups", () => {
  // Fails if it is said while there are some left, or of a limit a person set to 0.
  it("nothing while there are some, or when none are wanted", () => {
    const some = [seat("dev", [use("seat_hour", 1, 30), use("line_day", 1, 1000)], 3)];
    assert.deepEqual(wakesUsedUp(some, NOW), { texts: [], next: null });
    const none = [seat("dev", [use("line_day", 0, 0, null)], 3)];
    assert.deepEqual(wakesUsedUp(none, NOW).texts, []);
    // Another device's seat: its limits are not counted here.
    assert.deepEqual(wakesUsedUp([{ seat: "far", usage: null }], NOW).texts, []);
  });

  // Fails if which limit, how many or when the first comes back is not said, or it is said once
  // for each seat.
  it("the line's day: once, with the limit and the time", () => {
    const usage = [use("seat_hour", 0, 30), use("line_day", 0, 1000)];
    const { texts, next } = wakesUsedUp([seat("dev", usage, 1), seat("ops", usage, 1)], NOW);
    assert.equal(texts.length, 1);
    assert.match(
      texts[0] ?? "",
      /^No wake-ups left on this line for this computer: all 1000 of the last 24 hours are used\./,
    );
    assert.match(
      texts[0] ?? "",
      / Wake-ups return from 14:05 on\. Limit: line_day in the line's rules\.$/,
    );
    assert.equal(next, Date.parse(at(2, 5)));
  });

  // Fails if a time of the next day reads like one of today.
  it("a time that is not today", () => {
    const { texts } = wakesUsedUp([seat("dev", [use("line_day", 0, 1000, at(20))])], NOW);
    assert.match(texts[0] ?? "", /return from tomorrow 08:00 on\./);
  });

  // Fails if the limit of outside sources is not told from the line's own.
  it("outside sources: the line's other messages still wake", () => {
    const o = [
      { seat: "github", usage: [use("line_external_day", 0, 200), use("line_day", 700, 1000)] },
    ];
    const { texts } = wakesUsedUp(o, NOW);
    assert.equal(texts.length, 1);
    assert.match(
      texts[0] ?? "",
      /^No wake-ups left for outside sources .* all 200 .* Limit: line_external_day in/,
    );
  });

  // Fails if a seat with nothing waiting is named, the time is not the earliest, or a name's
  // unseen characters reach the page as they are.
  it("seats' hours: those with messages waiting, the earliest time", () => {
    const hour = (minutes: number) => [use("seat_hour", 0, 30, at(0, minutes))];
    const { texts, next } = wakesUsedUp(
      [
        seat("d", hour(40), 1),
        seat("c", hour(20), 1),
        seat("b\u202e", hour(30), 1),
        seat("a", hour(50), 2),
        seat("quiet", hour(10), 0),
      ],
      NOW,
    );
    assert.equal(texts.length, 1);
    assert.match(
      texts[0] ?? "",
      /^No wake-ups left this hour for @a, @b⟨U\+202E⟩, @c and 1 more\./,
    );
    assert.match(texts[0] ?? "", /return from 12:20 on\. Limit: seat_hour in/);
    assert.equal(next, Date.parse(at(0, 20)));
  });
});

describe("keeping the note", () => {
  function note(t: TestContext) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
    const g = globalThis as { document?: unknown };
    const had = g.document;
    g.document = {
      createElement: (tag: string) => ({ tag, className: "", textContent: "", append() {} }),
      createTextNode: (text: string) => ({ textContent: text }),
    };
    t.after(() => {
      g.document = had;
    });
    const s = {
      line: "team" as string | null,
      connected: true,
      asked: [] as (string | null)[],
      answer: (): Promise<unknown> => Promise.resolve({ ok: true, result: [] }),
    };
    const box = {
      hidden: true,
      dataset: {} as Record<string, string>,
      children: [] as { textContent: string }[],
      replaceChildren(...c: { textContent: string }[]) {
        this.children = c;
      },
    };
    const ctrl = createWakesNote({
      ask: (op, _params, line) => {
        assert.equal(op, "status.get");
        s.asked.push(line ?? null);
        return s.answer();
      },
      box: box as never,
      line: () => s.line,
      connected: () => s.connected,
    });
    const settle = async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    const usedUp = (resets: string) => () =>
      Promise.resolve({ ok: true, result: [seat("dev", [use("line_day", 0, 10, resets)])] });
    return { s, box, ctrl, settle, usedUp };
  }

  // Fails if the note stays once the first wake-up is back, or is not there while none are.
  it("there while they are used up, gone when the first is back", async (t) => {
    const { s, box, ctrl, settle, usedUp } = note(t);
    s.answer = usedUp(at(0, 0.5));
    await ctrl.refresh();
    assert.equal(box.hidden, false);
    assert.equal(box.children.length, 1);
    s.answer = () => Promise.resolve({ ok: true, result: [seat("dev", [use("line_day", 1, 10)])] });
    t.mock.timers.tick(30_000);
    await settle();
    assert.equal(s.asked.length, 1, "not before it is due");
    t.mock.timers.tick(1_000);
    await settle();
    assert.equal(s.asked.length, 2);
    assert.equal(box.hidden, true);
  });

  // Fails if a message held back is noticed only at the next minute, several are asked about one by
  // one, or the asking stops after it.
  it("a message held back: asked soon and once; then every minute", async (t) => {
    const { s, box, ctrl, settle, usedUp } = note(t);
    await ctrl.refresh();
    assert.equal(box.hidden, true);
    s.answer = usedUp(at(5));
    ctrl.onRecord({ type: "accepted" });
    t.mock.timers.tick(1_000);
    await settle();
    assert.equal(s.asked.length, 1);
    ctrl.onRecord({ type: "limited" });
    ctrl.onRecord({ type: "limited" });
    t.mock.timers.tick(1_000);
    await settle();
    assert.equal(s.asked.length, 2);
    assert.equal(box.hidden, false);
    t.mock.timers.tick(WAKES_POLL_MS);
    await settle();
    assert.equal(s.asked.length, 3);
  });

  // Fails if a question that got no answer is the last one, or takes away what is said.
  it("no answer: what is said stays, asked again after a minute", async (t) => {
    const { s, box, ctrl, settle, usedUp } = note(t);
    s.answer = usedUp(at(5));
    await ctrl.refresh();
    s.answer = () => Promise.resolve({ ok: false, error: { code: "timeout" } });
    t.mock.timers.tick(WAKES_POLL_MS);
    await settle();
    assert.equal(s.asked.length, 2);
    assert.equal(box.hidden, false);
    s.answer = () => Promise.resolve({ ok: true, result: [] });
    t.mock.timers.tick(WAKES_POLL_MS);
    await settle();
    assert.equal(s.asked.length, 3);
    assert.equal(box.hidden, true);
  });

  // Fails if what was asked of one line is said of another.
  it("another line shown meanwhile: its own only", async (t) => {
    const { s, box, ctrl, settle, usedUp } = note(t);
    let answer: (v: unknown) => void = () => {};
    s.answer = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    const first = ctrl.refresh();
    s.line = "other";
    s.answer = () => Promise.resolve({ ok: true, result: [] });
    ctrl.lineChanged();
    answer(await usedUp(at(1))());
    await first;
    await settle();
    assert.deepEqual(s.asked, ["team", "other"]);
    assert.equal(box.hidden, true);
  });
});
