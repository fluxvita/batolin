import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { DEFAULT_RULES, type LimitName, type Rules } from "@fluxvita/batolin-protocol/rules.ts";
import type { RulesSource } from "../src/local/messages.ts";
import { Store } from "../src/local/store/store.ts";
import { CountedUsage, DAY_MS, HOUR_MS, wakes } from "../src/local/usage.ts";
import { assertNotRoot, Sandbox } from "./helpers.ts";

assertNotRoot();

// The usage limits, counted (4.10): wakes against the finest tier first, sliding windows that
// refill on their own, kept across a restart, and what is left as the state objects show it.

/** A store and a counter on one clock, with the line's limits as given. */
function rig(t: TestContext, limits: Partial<Record<LimitName, number>> = {}) {
  const sb = new Sandbox(t);
  let clock = Date.parse("2026-12-01T00:00:00.000Z");
  const now = () => clock;
  let rules: Rules = { ...DEFAULT_RULES, limits };
  const source: RulesSource = { rules: () => ({ rules, refusal: "" }) };
  const open = () => {
    const store = Store.open(join(sb.home, "store.db"), { now });
    t.after(() => store.close());
    return { store, usage: new CountedUsage({ store, rules: source, now }) };
  };
  return {
    ...open(),
    reopen: open,
    advance: (ms: number) => {
      clock += ms;
    },
    setLimits: (l: Partial<Record<LimitName, number>>) => {
      rules = { ...DEFAULT_RULES, limits: l };
    },
    now,
  };
}

const wakeN = (u: CountedUsage, n: number, seat: string, sender: string) => {
  for (let i = 0; i < n; i++) u.wake("default", seat, [sender]);
};

describe("until when a limit holds (4.14 queue.list)", () => {
  // Fails if the time is that of the first wake to come back though more have to (a limit lowered,
  // a second tier used up), or a time is given where none is left to come back.
  it("when every tier used up has a wake back, not when the oldest leaves", (t) => {
    const r = rig(t, { sender_seat_hour: 3, seat_hour: 30 });
    const start = r.now();
    const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
    for (let i = 0; i < 3; i++) {
      wakeN(r.usage, 1, "dev", "seat:orch");
      r.advance(10 * 60_000);
    }
    const held = () => r.usage.heldBy("default", "dev", "seat:orch");
    assert.deepEqual(held(), { limit: "sender_seat_hour", max: 3, resets_at: at(60) });
    assert.equal(r.usage.heldBy("default", "dev", "seat:pal"), null, "another sender");
    r.setLimits({ sender_seat_hour: 1, seat_hour: 30 });
    assert.deepEqual(held(), { limit: "sender_seat_hour", max: 1, resets_at: at(80) });
    // The seat's too, by a wake of another's, later than its sender's.
    wakeN(r.usage, 1, "dev", "seat:pal");
    r.setLimits({ sender_seat_hour: 3, seat_hour: 1 });
    assert.deepEqual(held(), { limit: "sender_seat_hour", max: 3, resets_at: at(90) });
    r.setLimits({ sender_seat_hour: 0 });
    assert.deepEqual(held(), { limit: "sender_seat_hour", max: 0, resets_at: null });
    r.setLimits({ sender_seat_hour: 3 });
    r.advance(30 * 60_000);
    assert.equal(held(), null, "the first came back, as was said");
  });

  // Fails if the day's tiers are looked back over for an hour, or a source's is taken for others'.
  it("the line's day, and what comes from outside", (t) => {
    const r = rig(t, { line_day: 1, line_external_day: 1, seat_hour: 30 });
    const day = new Date(r.now() + 24 * 3_600_000).toISOString();
    wakeN(r.usage, 1, "ops", "source:gh");
    r.advance(2 * 3_600_000);
    const held = (sender: string) => r.usage.heldBy("default", "dev", sender);
    assert.deepEqual(held("source:gh"), { limit: "line_external_day", max: 1, resets_at: day });
    assert.deepEqual(held("seat:orch"), { limit: "line_day", max: 1, resets_at: day });
    r.setLimits({ line_day: 9, line_external_day: 1 });
    assert.equal(held("seat:orch"), null);
  });
});

describe("which tier limits (4.10)", () => {
  // Fails if a sender's tier to a seat is not the first checked, limits other senders, or does
  // not lower now and turn to passive (and only those).
  it("a sender's own tier first, and only for it", (t) => {
    const r = rig(t, { sender_seat_hour: 2, seat_hour: 2 });
    wakeN(r.usage, 2, "dev", "seat:orch");
    assert.equal(r.usage.limitedBy("default", "dev", "seat:orch"), "sender_seat_hour");
    // What a used-up tier lowers: what wakes (now, turn), not passive or hold.
    assert.deepEqual((["now", "turn", "passive", "hold"] as const).map(wakes), [
      true,
      true,
      false,
      false,
    ]);
    // The seat's tier is used up too; another sender is limited by that one.
    assert.equal(r.usage.limitedBy("default", "dev", "seat:pal"), "seat_hour");
    assert.equal(r.usage.limitedBy("default", "ops", "seat:orch"), null, "another seat");
  });

  // Fails if the seat's tier does not count every sender's wakes together.
  it("the seat's tier: all its wakes", (t) => {
    const r = rig(t, { seat_hour: 3 });
    for (const s of ["seat:a", "seat:b", "seat:c"]) r.usage.wake("default", "dev", [s]);
    assert.equal(r.usage.limitedBy("default", "dev", "seat:d"), "seat_hour");
  });

  // Fails if the line's external tier counts a seat's wakes, or does not limit a source.
  it("external: sources only, line-wide", (t) => {
    const r = rig(t, { line_external_day: 2 });
    r.usage.wake("default", "a", ["source:gh"]);
    r.usage.wake("default", "b", ["source:ci"]);
    assert.equal(r.usage.limitedBy("default", "c", "source:gh"), "line_external_day");
    assert.equal(r.usage.limitedBy("default", "c", "seat:orch"), null);
  });

  // Fails if the line's tier does not count wakes of every seat.
  it("the line's tier: every seat", (t) => {
    const r = rig(t, { line_day: 2 });
    r.usage.wake("default", "a", ["seat:x"]);
    r.usage.wake("default", "b", ["seat:y"]);
    assert.equal(r.usage.limitedBy("default", "c", "seat:z"), "line_day");
  });

  // Fails if the local process's own notices escape the seat's and the line's tiers (a push of
  // them is a wake like any other, 4.10, 4.16), or are given a sender's tier.
  it("system notices: the seat's and the line's tiers, no sender's", (t) => {
    const r = rig(t, { sender_seat_hour: 1, seat_hour: 2 });
    r.usage.wake("default", "dev", ["system"]);
    assert.equal(r.usage.limitedBy("default", "dev", "system"), null, "no sender's tier");
    r.usage.wake("default", "dev", ["seat:orch"]);
    assert.equal(r.usage.limitedBy("default", "dev", "system"), "seat_hour");
  });

  // Fails if a tightened limit in the rules does not apply at once.
  it("the rules as they are now", (t) => {
    const r = rig(t);
    r.usage.wake("default", "dev", ["seat:orch"]);
    assert.equal(r.usage.limitedBy("default", "dev", "seat:orch"), null);
    r.setLimits({ sender_seat_hour: 1 });
    assert.equal(r.usage.limitedBy("default", "dev", "seat:orch"), "sender_seat_hour");
  });
});

describe("refilled by time, kept by the store (4.10)", () => {
  // Fails if a spent wake does not come back once it leaves its window (an hour; a day for the
  // line's tiers), or comes back earlier.
  it("each wake comes back when it leaves its window", (t) => {
    const r = rig(t, { sender_seat_hour: 1, line_day: 2 });
    r.usage.wake("default", "dev", ["seat:orch"]);
    r.advance(HOUR_MS - 1);
    assert.equal(r.usage.limitedBy("default", "dev", "seat:orch"), "sender_seat_hour");
    r.advance(1);
    assert.equal(r.usage.limitedBy("default", "dev", "seat:orch"), null);
    r.usage.wake("default", "dev", ["seat:orch"]);
    assert.equal(r.usage.limitedBy("default", "ops", "seat:pal"), "line_day");
    r.advance(DAY_MS - HOUR_MS);
    assert.equal(r.usage.limitedBy("default", "ops", "seat:pal"), null, "the first left the day");
  });

  // Fails if a restart (the store opened again) gives the limits back.
  it("kept across a restart", (t) => {
    const r = rig(t, { seat_hour: 1 });
    r.usage.wake("default", "dev", ["seat:orch"]);
    r.store.close();
    const again = r.reopen();
    assert.equal(again.usage.limitedBy("default", "dev", "seat:pal"), "seat_hour");
  });

  // Fails if wakes older than a day are kept (the store would only grow), or newer ones go.
  it("pruned after a day", (t) => {
    const r = rig(t, { line_day: 2 });
    r.usage.wake("default", "dev", ["seat:orch"]);
    r.advance(DAY_MS + 1);
    r.usage.wake("default", "dev", ["seat:orch"]);
    assert.equal(r.store.prune().wakes, 2, "the old wake: its row and its sender's");
    assert.equal(r.store.usage.count({ kind: "line", line: "default", external: false }, "").n, 1);
  });

  // Fails if a start is not a wake of the seat and the line, or is one of a sender.
  it("a start: the seat's and the line's", (t) => {
    const r = rig(t, { seat_hour: 1, sender_seat_hour: 1 });
    r.usage.chargeStart("default", "dev");
    assert.equal(r.usage.limitedBy("default", "dev", "seat:orch"), "seat_hour");
    r.setLimits({ sender_seat_hour: 1 });
    assert.equal(r.usage.limitedBy("default", "dev", "seat:orch"), null, "no sender's tier");
  });
});

describe("what is left (4.14 usage)", () => {
  // Fails if a seat's or a source's usage leaves out a tier 4.14 lists, counts wrong, or gives
  // a resets_at other than when the next spent wake comes back (null when none is spent; null
  // always for the queue).
  it("seat and source", (t) => {
    const r = rig(t, { seat_hour: 5, line_day: 9, line_external_day: 4 });
    assert.deepEqual(r.usage.seatLeft("default", "dev"), [
      { limit: "seat_hour", left: 5, max: 5, resets_at: null },
      { limit: "line_day", left: 9, max: 9, resets_at: null },
      { limit: "queue_messages", left: 1000, max: 1000, resets_at: null },
      { limit: "queue_bytes", left: 32 * 1024 * 1024, max: 32 * 1024 * 1024, resets_at: null },
    ]);
    const first = new Date(r.now()).toISOString();
    r.usage.wake("default", "dev", ["source:gh"]);
    r.advance(1000);
    r.usage.wake("default", "dev", ["seat:orch"]);
    const back = (ms: number) => new Date(Date.parse(first) + ms).toISOString();
    assert.deepEqual(r.usage.seatLeft("default", "dev").slice(0, 2), [
      { limit: "seat_hour", left: 3, max: 5, resets_at: back(HOUR_MS) },
      { limit: "line_day", left: 7, max: 9, resets_at: back(DAY_MS) },
    ]);
    assert.deepEqual(r.usage.sourceLeft("default"), [
      { limit: "line_external_day", left: 3, max: 4, resets_at: back(DAY_MS) },
      { limit: "line_day", left: 7, max: 9, resets_at: back(DAY_MS) },
    ]);
  });
});

describe("the line's day running out (4.10)", () => {
  // Fails if it is said before 80 % is used, not said from there on, not taken back once the
  // wakes leave the window, or said of a limit of 0 (set so that nothing wakes).
  it("from 80 % used, until enough came back", (t) => {
    const r = rig(t, { line_day: 10 });
    wakeN(r.usage, 7, "dev", "seat:a");
    assert.equal(r.usage.nearDay("default"), null);
    r.advance(1000);
    r.usage.wake("default", "ops", ["seat:a"]);
    const back = new Date(r.now() - 1000 + DAY_MS).toISOString();
    assert.deepEqual(r.usage.nearDay("default"), {
      ...{ limit: "line_day", left: 2, max: 10, resets_at: back },
    });
    wakeN(r.usage, 2, "ops", "seat:b");
    assert.equal(r.usage.nearDay("default")?.left, 0);
    r.advance(DAY_MS - 1000);
    assert.equal(r.usage.nearDay("default"), null, "the first seven came back");
    r.setLimits({ line_day: 0 });
    assert.equal(r.usage.nearDay("default"), null);
  });
});
