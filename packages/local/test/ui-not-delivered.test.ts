// What was not delivered, on the page (4.13, #731): in a seat's details, and at the top of a line
// whose seat the hub refused.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
  createLostBlock,
  createRefusedNote,
  failedCountStale,
  isSeatHere,
  lostRows,
  refusedSeats,
  refusedText,
} from "../src/ui/page/not-delivered.js";

type Rec = Record<string, unknown>;
const NOW = new Date(2026, 0, 5, 12, 0, 0).getTime();
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const seat = (name: string) => ({ kind: "seat", name });
const message = (id: string, from: Rec, to: string, body = `body of ${id}`): [string, Rec] => [
  id,
  { id, from, subject: `seat.${to}`, body },
];
const record = (type: string, id: string, to: string, over: Rec = {}): Rec => ({
  type,
  message_id: id,
  seat: to,
  line: "team",
  ts: ago(5),
  reason: "expired",
  ...over,
});

describe("what did not get to a seat, or from it", () => {
  const rowsOf = (records: Rec[], messages: [string, Rec][], givenUp: string[] = []) =>
    lostRows({ seat: "dev", records, messages: new Map(messages), givenUp: new Set(givenUp) });

  // Fails if one of the two sides is missing or taken for the other, or if another seat's is shown.
  it("to it and from it, not others'", () => {
    const rows = rowsOf(
      [
        record("expired", "a", "dev"),
        // Refused by the hub: no seat in the record, only the subject.
        {
          ...record("rejected", "b", ""),
          seat: undefined,
          subject: "seat.ops",
          reason: "x: queue_full",
        },
        record("expired", "c", "ops"),
      ],
      [
        message("a", seat("orch"), "dev", "\nfirst line\nsecond"),
        message("b", seat("dev"), "ops"),
        message("c", seat("orch"), "ops"),
      ],
    );
    assert.deepEqual(
      rows.map((r) => [r.side, r.other, r.body, r.reason]),
      [
        ["to", "@orch", "first line", "The message expired before it was delivered."],
        ["from", "@ops", "body of b", "The recipient's message queue was full."],
      ],
    );
  });

  // Fails if one failed attempt of a message that is tried again is called not delivered.
  it("failed: only what was given up, once", () => {
    const records = [
      record("failed", "a", "dev"),
      record("failed", "a", "dev"),
      record("failed", "b", "dev"),
    ];
    const messages = [message("a", seat("orch"), "dev"), message("b", seat("orch"), "dev")];
    assert.deepEqual(rowsOf(records, messages), []);
    const rows = rowsOf(records, messages, ["dev\0a"]);
    assert.deepEqual(
      rows.map((r) => r.body),
      ["body of a"],
    );
    assert.match(rows[0]?.reason ?? "", /could not be put into the session/);
  });

  // Fails if batolin's own notices, or messages refused as they were sent, are listed as lost.
  it("not batolin's notices, nor what was never taken", () => {
    const records = [
      record("expired", "a", "dev"),
      { ...record("rejected", "", "dev"), from: seat("x") },
    ];
    assert.deepEqual(rowsOf(records, [message("a", { kind: "system" }, "dev")]), []);
  });

  // Fails if the card's count is read again at every record, or not when it may have changed.
  it("the card's count: when it is read again", () => {
    assert.equal(failedCountStale({ type: "failed" }, {}), true);
    assert.equal(failedCountStale({ type: "confirmed" }, { failed_deliveries: 1 }), true);
    assert.equal(failedCountStale({ type: "confirmed" }, { failed_deliveries: 0 }), false);
    assert.equal(failedCountStale({ type: "failed" }, undefined), false);
  });
});

interface El {
  tag: string;
  textContent: string;
  className: string;
  kids: El[];
  append(...k: El[]): void;
}
/** A page of the least there is; what a box holds, as lines of text. */
function fakePage(t: TestContext) {
  const make = (tag: string): El => ({
    tag,
    textContent: "",
    className: "",
    kids: [],
    append(...k) {
      this.kids.push(...k);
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
  const box = {
    hidden: true,
    dataset: {} as Record<string, string>,
    rows: [] as El[],
    replaceChildren(...rows: El[]) {
      this.rows = rows;
    },
  };
  const lines = (n: El): string[] =>
    n.kids.length === 0 ? [n.textContent] : n.kids.flatMap(lines);
  return { box, said: () => box.rows.flatMap(lines) };
}

describe("the block in a seat's details", () => {
  // Fails if more than five are shown or the rest is not said, or if what others wrote is not in
  // quotes, or longer than a line.
  it("five of them, the others counted; what was written, in quotes and cut", async (t) => {
    const { box, said } = fakePage(t);
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const asked: Rec[] = [];
    const block = createLostBlock({
      ask: async (op, params) => {
        asked.push({ op, ...params });
        if (op === "log.query") {
          return { ok: true, result: { events: ids.map((id) => record("expired", id, "dev")) } };
        }
        const id = String(params?.["message_id"]);
        return { ok: true, result: message(id, seat("orch"), "dev", 'say "hi" '.repeat(30))[1] };
      },
      box: box as never,
      open: () => ({ line: "team", seat: "dev" }),
      now: () => NOW,
    });
    await block.refresh();
    assert.deepEqual(asked[0]?.["types"], ["rejected", "expired", "not_sent", "failed"]);
    assert.equal(asked[0]?.["from"], ago(24 * 60));
    const lines = said();
    assert.deepEqual(lines.slice(0, 2), ["Not delivered, last 24 hours", "To this seat"]);
    assert.equal(lines.length, 2 + 5 + 1);
    assert.match(lines[2] ?? "", / · from @orch · "say \\"hi\\" .*…" · The message expired/);
    assert.equal(lines.at(-1), "and 2 more: batolin log --seat dev");
  });

  // Fails if what other seats did not get pushes out what this one did not, or if a message is read
  // again each time something else is not delivered.
  it("its own asked for by themselves; a message read once", async (t) => {
    const { box, said } = fakePage(t);
    const read: string[] = [];
    const others = Array.from({ length: 200 }, (_, i) => record("expired", `x${i}`, "ops"));
    const block = createLostBlock({
      ask: async (op, params) => {
        if (op === "log.query") {
          const events = params?.["seat"] === "dev" ? [record("expired", "a", "dev")] : others;
          return { ok: true, result: { events } };
        }
        const id = String(params?.["message_id"]);
        read.push(id);
        return { ok: true, result: message(id, seat("orch"), id === "a" ? "dev" : "ops")[1] };
      },
      box: box as never,
      open: () => ({ line: "team", seat: "dev" }),
      now: () => NOW,
    });
    await block.refresh();
    assert.equal(read[0], "a");
    assert.equal(read.length, 60);
    assert.match(said()[2] ?? "", /"body of a"/);
    await block.refresh();
    assert.equal(read.filter((id) => id === "a").length, 1);
    assert.equal(new Set(read).size, read.length);
  });

  // Fails if what was read for one seat is shown in another's details, or stays when they close.
  it("other details open meanwhile: theirs only", async (t) => {
    const { box } = fakePage(t);
    let open: { line: string | null; seat: string | null } = { line: "team", seat: "dev" };
    const answers: ((v: unknown) => void)[] = [];
    const block = createLostBlock({
      ask: (op, params) =>
        op === "log.query"
          ? new Promise((resolve) => {
              answers.push(resolve);
            })
          : Promise.resolve({
              ok: true,
              result: message(String(params?.["message_id"]), seat("orch"), "dev")[1],
            }),
      box: box as never,
      open: () => open,
      now: () => NOW,
    });
    const first = block.refresh();
    open = { line: null, seat: null };
    block.changed();
    for (const answer of answers) {
      answer({ ok: true, result: { events: [record("expired", "a", "dev")] } });
    }
    await first;
    assert.equal(box.hidden, true);
  });

  // Fails if a message the person took out of a queue (expired with reason "dropped") is shown under
  // "Not delivered, last 24 hours" instead of "Taken out by you, last 24 hours" (#966).
  it("groups queue.drop records under 'Taken out by you, last 24 hours', never under 'Not delivered'", async (t) => {
    const { box, said } = fakePage(t);
    const block = createLostBlock({
      ask: async (op, params) => {
        if (op === "log.query") {
          return {
            ok: true,
            result: {
              events: [record("expired", "drop-1", "dev", { reason: "dropped" })],
            },
          };
        }
        const id = String(params?.["message_id"]);
        return { ok: true, result: message(id, seat("orch"), "dev", "cancel this task")[1] };
      },
      box: box as never,
      open: () => ({ line: "team", seat: "dev" }),
      now: () => NOW,
    });
    await block.refresh();
    const lines = said();
    assert.equal(lines.includes("Not delivered, last 24 hours"), false, JSON.stringify(lines));
    assert.deepEqual(lines.slice(0, 2), ["Taken out by you, last 24 hours", "To this seat"]);
    assert.match(lines[2] ?? "", / · from @orch · "cancel this task"$/);
  });
});

describe("a seat whose name the hub refused", () => {
  const refused = (over: Rec = {}): Rec => ({
    type: "registration",
    action: "register",
    line: "team",
    seat: "dev",
    reason: "name_taken",
    device: "box",
    ts: ago(5),
    ...over,
  });
  const seats = (records: Rec[], here: string[] = []) =>
    refusedSeats("team", records, (s) => here.includes(s), NOW).map((r) => r.seat);

  // Fails if one that is a seat here (declared, or not let go yet) is said to be none; if one got
  // since is; or one refused for a while only, on another line, or yesterday.
  it("those that are seats no more", () => {
    assert.deepEqual(seats([refused()]), ["dev"]);
    assert.deepEqual(seats([refused()], ["dev"]), []);
    assert.deepEqual(seats([{ type: "claimed", line: "team", seat: "dev" }, refused()]), []);
    assert.deepEqual(seats([refused({ reason: "internal" }), refused()]), []);
    assert.deepEqual(seats([refused({ action: "unregister" })]), []);
    assert.deepEqual(seats([refused({ line: "other" })]), []);
    assert.deepEqual(seats([refused({ ts: ago(24 * 60 + 1) })]), []);
    assert.deepEqual(seats([refused({ seat: "a; rm -rf ~" })]), []);
  });

  // Fails if the seat of that name on the computer that has it, which the page shows, is taken for
  // this computer's: nothing would be said just when another computer has the name.
  it("a seat of the same name on another computer is not here", () => {
    assert.equal(isSeatHere({ seat: "dev", device_name: "box" }, "desk"), false);
    assert.equal(isSeatHere({ seat: "dev", remote_reason: "offline" }, "desk"), false);
    assert.equal(isSeatHere({ seat: "dev", device_name: "desk" }, "desk"), true);
    assert.equal(isSeatHere({ seat: "dev" }, "desk"), true);
    assert.equal(isSeatHere(undefined, "desk"), false);
  });

  // Fails if who has the name, or how to take part under another, is not said.
  it("what is said", () => {
    const r = { line: "team", seat: "dev", code: "name_taken", device: "box" };
    assert.equal(
      refusedText(r),
      '@dev is no longer a seat of this line here: your computer "box" has that name. Its session goes on. For another name, run in it: batolin join team:<name>',
    );
    const unknown = refusedText({ ...r, code: "not_allowed", device: "" });
    assert.match(unknown, /here: the hub did not give it the name \(not_allowed\)\. Its session/);
  });

  // Fails if it is not said as it happens, before the seat is let go, or after another line is
  // shown; or if its details do not get the same words.
  it("said once it is let go, on its line only", async (t) => {
    const { box, said } = fakePage(t);
    let line = "team";
    const here = new Set(["dev"]);
    const note = createRefusedNote({
      ask: async () => ({ ok: true, result: { events: [] } }),
      box: box as never,
      line: () => line,
      isHere: (s) => here.has(s),
      now: () => NOW,
    });
    await note.refresh();
    note.onRecord("team", refused());
    assert.equal(box.hidden, true, "a seat still, for a moment");
    assert.equal(note.whyGone("dev"), null);
    here.clear();
    note.draw();
    assert.equal(box.hidden, false);
    assert.equal(note.whyGone("dev"), said()[0]);
    line = "other";
    note.draw();
    assert.equal(box.hidden, true, "before anything is asked of the other line");
    await note.refresh();
    assert.equal(box.hidden, true);
  });
});
