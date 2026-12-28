import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALL_LINES_MS,
  BOARD_LINES_MAX,
  BOARD_MERGE_MS,
  type BoardSource,
  Boards,
  type Inbox,
  REOPEN_MS,
} from "../src/ui/board.ts";

// board.follow (4.13, decision record 0034): one stream for the board, the lines' follows shared
// by every board, a name's values merged within BOARD_MERGE_MS, the lines changed by an update or
// by "all", the inbox pushed when local.follow's inbox_rev changes, BOARD_LINES_MAX lines at most.

type Event = Record<string, unknown>;

/** Fake timers: run by hand, in order of when they fall due. */
function clock() {
  let now = 0;
  let n = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        due.set(++n, { at: now + ms, fn });
        return n;
      },
      clearTimeout: (h: unknown) => {
        due.delete(h as number);
      },
    },
    /** Moves time on by `ms`, running what falls due. */
    advance: (ms: number) => {
      now += ms;
      for (;;) {
        const next = [...due.entries()]
          .filter(([, t]) => t.at <= now)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (next === undefined) return;
        due.delete(next[0]);
        next[1].fn();
      }
    },
  };
}

/** A source whose lines' follows are driven by the test. */
function source() {
  const followed = new Map<
    string,
    { onEvent: (e: Event) => void; end: () => void; closed: boolean }
  >();
  const opens: string[] = [];
  let lines = ["a", "b"];
  let inbox: Inbox = { rev: 0, proposals: [], joins: [] };
  const revListeners = new Set<() => void>();
  let forYou = { unread: 1, questions: 1 };
  const forYouListeners = new Set<(now: typeof forYou) => void>();
  let notices: { waiting: number; rev: number } | null = { waiting: 1, rev: 1 };
  const noticesListeners = new Set<(now: { waiting: number; rev: number }) => void>();
  const s: BoardSource = {
    follow: async (line, onEvent) => {
      opens.push(line);
      let end: () => void = () => {};
      const ended = new Promise<{ reason: string }>((r) => {
        end = () => r({ reason: "closed" });
      });
      const f = { onEvent, end, closed: false };
      followed.set(line, f);
      return {
        ended,
        close: () => {
          f.closed = true;
        },
      };
    },
    lines: async () => lines,
    inbox: async () => inbox,
    onInboxRev: (l) => {
      revListeners.add(l);
      return () => revListeners.delete(l);
    },
    forYou: async () => forYou,
    onForYou: (l) => {
      forYouListeners.add(l);
      return () => forYouListeners.delete(l);
    },
    notices: async () => notices,
    onNotices: (l) => {
      noticesListeners.add(l);
      return () => noticesListeners.delete(l);
    },
  };
  return {
    s,
    followed,
    opens,
    setLines: (l: string[]) => {
      lines = l;
    },
    setInbox: (i: Inbox) => {
      inbox = i;
      for (const l of revListeners) l();
    },
    setForYou: (now: typeof forYou) => {
      forYou = now;
      for (const l of forYouListeners) l(now);
    },
    followsForYou: () => forYouListeners.size,
    setNotices: (now: { waiting: number; rev: number }) => {
      notices = now;
      for (const l of noticesListeners) l(now);
    },
    followsNotices: () => noticesListeners.size,
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

const state = (seat: string, value: string) => ({ event: "state", status: { seat, state: value } });

describe("board.follow (4.13)", () => {
  // Fails if a board is not given how many of the seats' messages to the person there are (0055),
  // first and at each change; or it is still followed with no board left.
  it("for_you: in the result, and pushed as it changes", async () => {
    const src = source();
    const boards = new Boards(src.s, clock().timers);
    const [one, two]: [Event[], Event[]] = [[], []];
    const first = await boards.open({ lines: "all" }, (e) => one.push(e));
    assert.deepEqual((first.result as Event)["for_you"], { unread: 1, questions: 1 });
    src.setForYou({ unread: 0, questions: 1 });
    const second = await boards.open({ lines: ["a"] }, (e) => two.push(e));
    assert.deepEqual((second.result as Event)["for_you"], { unread: 0, questions: 1 });
    src.setForYou({ unread: 2, questions: 1 });
    const told = (events: Event[]) => events.filter((e) => e["type"] === "for_you");
    assert.deepEqual(told(one), [
      { type: "for_you", unread: 0, questions: 1 },
      { type: "for_you", unread: 2, questions: 1 },
    ]);
    assert.deepEqual(told(two), [{ type: "for_you", unread: 2, questions: 1 }]);
    first.board.close();
    second.board.close();
    assert.equal(src.followsForYou(), 0);
  });

  // Fails if a board that opens while the first asks is given nothing; or the answer, asked for
  // before, takes the place of a value pushed meanwhile.
  it("for_you: two boards opening at once; a value pushed before the answer", async () => {
    for (const pushed of [false, true]) {
      const src = source();
      let answer: () => void = () => {};
      src.s.forYou = () =>
        new Promise((r) => {
          answer = () => r({ unread: 1, questions: 1 });
        });
      const boards = new Boards(src.s, clock().timers);
      const both = [1, 2].map(() => boards.open({ lines: ["a"] }, () => {}));
      await settle();
      if (pushed) src.setForYou({ unread: 5, questions: 0 });
      answer();
      const now = pushed ? { unread: 5, questions: 0 } : { unread: 1, questions: 1 };
      for (const o of await Promise.all(both)) {
        assert.deepEqual((o.result as Event)["for_you"], now);
        o.board.close();
      }
    }
  });

  // Fails if a board is not given how many hub/cloud notices wait (#1004), first and at each
  // change; or it is still followed with no board left.
  it("notices: in the result, and pushed as it changes", async () => {
    const src = source();
    const boards = new Boards(src.s, clock().timers);
    const [one, two]: [Event[], Event[]] = [[], []];
    const first = await boards.open({ lines: "all" }, (e) => one.push(e));
    assert.deepEqual((first.result as Event)["notices"], { waiting: 1, rev: 1 });
    src.setNotices({ waiting: 0, rev: 2 });
    const second = await boards.open({ lines: ["a"] }, (e) => two.push(e));
    assert.deepEqual((second.result as Event)["notices"], { waiting: 0, rev: 2 });
    src.setNotices({ waiting: 3, rev: 3 });
    const told = (events: Event[]) => events.filter((e) => e["type"] === "notices");
    assert.deepEqual(told(one), [
      { type: "notices", waiting: 0, rev: 2 },
      { type: "notices", waiting: 3, rev: 3 },
    ]);
    assert.deepEqual(told(two), [{ type: "notices", waiting: 3, rev: 3 }]);
    first.board.close();
    second.board.close();
    assert.equal(src.followsNotices(), 0);
  });

  // Fails if a board that opens while the first asks gets stale notices after a push arrived.
  it("notices: two boards opening at once; a value pushed before the answer", async () => {
    for (const pushed of [false, true]) {
      const src = source();
      let answer: () => void = () => {};
      src.s.notices = () =>
        new Promise((r) => {
          answer = () => r({ waiting: 1, rev: 1 });
        });
      const boards = new Boards(src.s, clock().timers);
      const both = [1, 2].map(() => boards.open({ lines: ["a"] }, () => {}));
      await settle();
      if (pushed) src.setNotices({ waiting: 4, rev: 2 });
      answer();
      const now = pushed ? { waiting: 4, rev: 2 } : { waiting: 1, rev: 1 };
      for (const o of await Promise.all(both)) {
        assert.deepEqual((o.result as Event)["notices"], now);
        o.board.close();
      }
    }
  });

  // Fails if the result is not the lines followed and the inbox, a name's values within
  // BOARD_MERGE_MS are not merged into the last, synced does not send what waits first, or a gone
  // name's waiting value is sent after it.
  it("result; merged per name; synced flushes; gone drops what waits", async () => {
    const c = clock();
    const src = source();
    const boards = new Boards(src.s, c.timers);
    const events: Event[] = [];
    const { result } = await boards.open({ lines: ["a"] }, (e) => events.push(e));
    const { for_you: _, notices: _n, ...rest } = result as Event;
    assert.deepEqual(rest, { lines: ["a"], inbox: { rev: 0, proposals: [], joins: [] } });
    const a = src.followed.get("a");
    a?.onEvent(state("dev", "working"));
    a?.onEvent(state("dev", "idle"));
    a?.onEvent(state("qa", "idle"));
    assert.deepEqual(events, [], "not before BOARD_MERGE_MS");
    c.advance(BOARD_MERGE_MS);
    assert.deepEqual(events, [
      { type: "status", line: "a", status: { seat: "dev", state: "idle" } },
      { type: "status", line: "a", status: { seat: "qa", state: "idle" } },
    ]);
    events.length = 0;
    a?.onEvent(state("dev", "blocked"));
    a?.onEvent({ event: "synced" });
    assert.deepEqual(events, [
      { type: "status", line: "a", status: { seat: "dev", state: "blocked" } },
      { type: "synced", line: "a" },
    ]);
    events.length = 0;
    a?.onEvent(state("qa", "working"));
    a?.onEvent({ event: "gone", seat: "qa", reason: "released" });
    c.advance(BOARD_MERGE_MS);
    assert.deepEqual(events, [{ type: "gone", line: "a", seat: "qa", reason: "released" }]);
  });

  // Fails if two boards on a line open two follows of it, the second does not get what the line
  // has given so far (its first screen), or the follow stays once no board is on the line.
  it("a line's follow shared; the second board gets what it has; closed when none is on it", async () => {
    const c = clock();
    const src = source();
    const boards = new Boards(src.s, c.timers);
    const one: Event[] = [];
    const two: Event[] = [];
    const b1 = await boards.open({ lines: ["a"] }, (e) => one.push(e));
    src.followed.get("a")?.onEvent(state("dev", "idle"));
    src.followed.get("a")?.onEvent({ event: "synced" });
    const b2 = await boards.open({ lines: ["a"] }, (e) => two.push(e));
    assert.deepEqual(src.opens, ["a"], "one follow of a");
    assert.deepEqual(two, [
      { type: "status", line: "a", status: { seat: "dev", state: "idle" } },
      { type: "synced", line: "a" },
    ]);
    b1.board.close();
    assert.equal(src.followed.get("a")?.closed, false, "the other board is still on it");
    b2.board.close();
    assert.equal(src.followed.get("a")?.closed, true);
  });

  // Fails if an update does not follow the lines added and stop those dropped (told as lines), or
  // a board following "all" does not follow the device's lines as they change.
  it("update; all", async () => {
    const c = clock();
    const src = source();
    const boards = new Boards(src.s, c.timers);
    const events: Event[] = [];
    const { board } = await boards.open({ lines: ["a"] }, (e) => events.push(e));
    await board.update(["b"]);
    assert.deepEqual(events.at(-1), { type: "lines", lines: ["b"] });
    assert.equal(src.followed.get("a")?.closed, true, "a stopped");
    assert.ok(src.opens.includes("b"));
    const all: Event[] = [];
    const { result } = await boards.open({ lines: "all" }, (e) => all.push(e));
    assert.deepEqual((result as { lines: string[] }).lines, ["a", "b"]);
    src.setLines(["a", "b", "c"]);
    c.advance(ALL_LINES_MS);
    await settle();
    assert.deepEqual(all.at(-1), { type: "lines", lines: ["a", "b", "c"] });
  });

  // Fails if a board following "all" polls line.list while the run log's line events are
  // followed, does not look at the lines when one comes, does not look once and poll again when
  // their follow ends, does not poll when they cannot be followed, or keeps following them after
  // the last "all" board closed (4.13).
  it("all: told by the line events; polling only without them", async () => {
    const c = clock();
    const src = source();
    let asked = 0;
    const lines = src.s.lines;
    src.s.lines = async () => {
      asked++;
      return lines();
    };
    let change: () => void = () => {};
    let end: () => void = () => {};
    let closed = 0;
    let refuse = false;
    src.s.lineEvents = async (onChange) => {
      if (refuse) throw new Error("unknown_op");
      change = onChange;
      const ended = new Promise((r) => {
        end = () => r({ reason: "closed" });
      });
      return { ended, close: () => closed++ };
    };
    const boards = new Boards(src.s, c.timers);
    const all: Event[] = [];
    const { board } = await boards.open({ lines: "all" }, (e) => all.push(e));
    const before = asked;
    c.advance(ALL_LINES_MS * 3);
    await settle();
    assert.equal(asked, before, "no polling while the line events are followed");
    src.setLines(["a", "b", "c"]);
    change();
    await settle();
    assert.deepEqual(all.at(-1), { type: "lines", lines: ["a", "b", "c"] }, "told at once");
    // The follow ends, and cannot be had again: looked at once, then polled.
    refuse = true;
    src.setLines(["a", "c"]);
    end();
    await settle();
    assert.deepEqual(all.at(-1), { type: "lines", lines: ["a", "c"] }, "looked at as it ended");
    src.setLines(["c"]);
    c.advance(ALL_LINES_MS);
    await settle();
    assert.deepEqual(all.at(-1), { type: "lines", lines: ["c"] }, "polled without them");
    // They can be had again: the poll stops.
    refuse = false;
    c.advance(ALL_LINES_MS);
    await settle();
    const again = asked;
    c.advance(ALL_LINES_MS * 3);
    await settle();
    assert.equal(asked, again, "no polling once followed again");
    board.close();
    assert.equal(closed, 1, "the last all board closed: the follow closed");
  });

  // Fails if more than BOARD_LINES_MAX lines may be followed at once, by opening or by an update.
  it("BOARD_LINES_MAX lines at most: limit_reached", async () => {
    const c = clock();
    const src = source();
    const boards = new Boards(src.s, c.timers);
    const many = Array.from({ length: BOARD_LINES_MAX }, (_, i) => `l${i}`);
    const { board } = await boards.open({ lines: many }, () => {});
    await assert.rejects(
      boards.open({ lines: ["one-more"] }, () => {}),
      {
        code: "limit_reached",
      },
    );
    await assert.rejects(board.update([...many, "one-more"]), { code: "limit_reached" });
    await assert.rejects(
      boards.open({ lines: [...many, "x"] }, () => {}),
      { code: "bad_request" },
    );
  });

  // Fails if a line's follow that ends is not told to its boards as lost and opened again.
  it("a follow that ends: lost, then opened again", async () => {
    const c = clock();
    const src = source();
    const boards = new Boards(src.s, c.timers);
    const events: Event[] = [];
    await boards.open({ lines: ["a"] }, (e) => events.push(e));
    src.followed.get("a")?.end();
    await settle();
    assert.deepEqual(events.at(-1), { type: "lost", line: "a" });
    c.advance(REOPEN_MS);
    await settle();
    assert.deepEqual(src.opens, ["a", "a"], "opened again");
  });

  // Fails if the inbox is not pushed whole to every board when it changes.
  it("the inbox pushed when it changes", async () => {
    const c = clock();
    const src = source();
    const boards = new Boards(src.s, c.timers);
    const events: Event[] = [];
    await boards.open({ lines: [] }, (e) => events.push(e));
    src.setInbox({ rev: 1, proposals: [{ proposal_id: "p" }], joins: [] });
    await settle();
    assert.deepEqual(events.at(-1), {
      type: "inbox",
      rev: 1,
      proposals: [{ proposal_id: "p" }],
      joins: [],
    });
  });
});
