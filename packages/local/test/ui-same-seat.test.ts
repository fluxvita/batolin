// Whether a seat's name is still the one's a draft was written to (4.13, same-seat.js).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OTHER_SESSION_DRAFT, PERHAPS_OTHER_DRAFT, watchSeat } from "../src/ui/page/same-seat.js";

type Obj = Record<string, unknown> | undefined;
const noteAfter = (...seen: Obj[]) => {
  const w = watchSeat();
  for (const o of seen) w.see(o, "desk");
  return w.note();
};
const here = (session: string | null = "one") => ({ seat: "dev", session_id: session });
const there = { seat: "dev", device_name: "box" };

describe("the seat a draft was written to", () => {
  // Fails if the name going to another computer's seat is not noticed, with or without a moment in
  // which nobody has it, or is forgotten again.
  it("another computer's: another, and it stays so", () => {
    assert.equal(noteAfter(here(), there), OTHER_SESSION_DRAFT);
    assert.equal(noteAfter(here(), undefined, there), OTHER_SESSION_DRAFT);
    assert.equal(noteAfter(here(), there, here()), OTHER_SESSION_DRAFT);
    assert.equal(noteAfter(here(), there, undefined, there), OTHER_SESSION_DRAFT);
  });

  // Fails if the person, told of one, is not told that it went on to a third.
  it("twice: counted twice", () => {
    const w = watchSeat();
    w.see(here(), "desk");
    w.see(there, "desk");
    assert.equal(w.times(), 1);
    w.see(there, "desk");
    assert.equal(w.times(), 1);
    w.see({ seat: "dev", device_name: "laptop" }, "desk");
    assert.equal(w.times(), 2);
  });

  // Fails if the same seat is taken for another: one changing, one away and back, one cleared
  // (`/clear` gives a session a new id), one the hub cannot say the computer of for a while.
  it("the same one: nothing", () => {
    assert.equal(noteAfter(here()), "");
    assert.equal(noteAfter(undefined, here(), here()), "");
    assert.equal(noteAfter(here(), undefined, here()), "");
    assert.equal(noteAfter(here(), here("two")), "");
    assert.equal(noteAfter(here(), { ...here(), device_name: "desk" }), "");
    assert.equal(noteAfter(there, { seat: "dev", remote_reason: "offline" }, there), "");
  });

  // Fails if a new session under the name after a break is not told, or one that cannot be told is
  // said to be another for certain.
  it("back after nobody had it", () => {
    assert.equal(noteAfter(here(), undefined, here("two")), OTHER_SESSION_DRAFT);
    assert.equal(noteAfter(here(null), undefined, here(null)), PERHAPS_OTHER_DRAFT);
    assert.equal(noteAfter(there, undefined, there), PERHAPS_OTHER_DRAFT);
  });
});
