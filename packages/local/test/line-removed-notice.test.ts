import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
  helloNotices,
  type LineRemovedNotice,
  NoticeKeeper,
  type OffLineNotice,
  parseNotice,
} from "../src/cloud/notices.ts";
import { Store } from "../src/local/store/store.ts";
import { Sandbox } from "./helpers.ts";

// The hub's line.removed notice as it comes in (5.0, 5.10): acted on before it is recorded and
// acknowledged, so that one lost to a stop in between is given again.

const ME = "M".repeat(43);
const FRAME = {
  event: "line.removed",
  seq: 1,
  at: 1_800_000_000,
  line: "team",
  version: 7,
  proposal_id: "P".repeat(22),
  by: "box",
  owner: true,
  devices: [ME],
};

const OFF = {
  ...{ event: "collaborator.removed", seq: 1, at: 1_800_000_000, line: "team", version: 7 },
  ...{ account: "lan:alice", self: false, devices: [ME], asked_on: null },
};

function keeper(
  t: TestContext,
  act: (n: LineRemovedNotice) => { own: boolean },
  offLine: (n: OffLineNotice) => void = () => {},
) {
  const store = Store.open(new Sandbox(t).paths.store, { fullfsync: false });
  t.after(() => store.close());
  const acked: number[] = [];
  const k = new NoticeKeeper({
    notices: store.cloudNotices,
    deviceId: () => ME,
    ack: async (seq) => {
      acked.push(seq);
      return { ok: true };
    },
    log: () => {},
    lineRemoved: act,
    offLine,
  });
  return { store, k, acked };
}

describe("a line.removed notice", () => {
  // Fails if one that could not be acted on is recorded or acknowledged (the hub would not give
  // it again, and the line would stay for good), or is not acted on when it is given again.
  it("not acted on: neither recorded nor acknowledged; given again, it is", async (t) => {
    let broken = true;
    const seen: string[] = [];
    const { store, k, acked } = keeper(t, (n) => {
      if (broken) throw new Error("the store is busy");
      seen.push(n.removed.line);
      return { own: false };
    });
    k.first.hello({ notices: [FRAME] });
    k.hello({ notices: [FRAME] });
    await k.settled();
    assert.deepEqual([acked, store.cloudNotices.isKept(ME, 1)], [[], false]);
    broken = false;
    k.first.hello({ notices: [FRAME] });
    assert.deepEqual(seen, ["team"], "before anything else hears hello");
    k.hello({ notices: [FRAME] });
    await k.settled();
    assert.deepEqual(acked, [1]);
    k.first.hello({ notices: [FRAME] });
    assert.equal(seen.length, 2, "recorded: not acted on any more");
  });

  // Fails if a person at the computer that removed the line is told of it as news, or one at
  // another is not, or not which line.
  it("told on the other computers, not where it was asked for", async (t) => {
    for (const own of [true, false]) {
      const { store, k } = keeper(t, () => ({ own }));
      k.event(FRAME);
      await k.settled();
      const [told] = helloNotices(store.cloudNotices, ME)?.fields.cloud_notices ?? [];
      assert.equal(told?.line, "team");
      assert.equal((told as { approved_here?: true }).approved_here, own ? true : undefined);
    }
  });

  // Fails if one that is not as the hub makes them is taken.
  it("not as it should be: refused", () => {
    assert.equal(typeof parseNotice(FRAME), "object");
    for (const over of [
      { line: "No Such" },
      { line: undefined },
      { version: "7" },
      { proposal_id: "x" },
      { by: 3 },
      { by: "a\u001b[31m" },
      { owner: "yes" },
      { devices: ME },
      { devices: [3] },
    ]) {
      assert.equal(typeof parseNotice({ ...FRAME, ...over }), "string", JSON.stringify(over));
    }
  });
});

describe("a collaborator.removed notice (5.0, #984)", () => {
  // Fails if it is looked at after the lines of the same hello: taken off the line while this
  // computer was off, and on it again since, it would leave the line it has just come back to. Or
  // if one that could not be acted on is recorded, and so never given again.
  it("in hello: acted on before the lines there; not acted on, given again", async (t) => {
    const did: string[] = [];
    let broken = false;
    const { store, k, acked } = keeper(
      t,
      () => ({ own: false }),
      (n) => {
        if (broken) throw new Error("the store is busy");
        did.push(`off ${n.removed.line}`);
      },
    );
    const hello = { notices: [OFF], lines: ["team"] };
    // As the connection's handlers hear it: the keeper's `first`, the lines, then the notices.
    const heard = () => {
      k.first.hello(hello);
      did.push(`on ${hello.lines.join()}`);
      k.hello(hello);
    };
    broken = true;
    heard();
    await k.settled();
    assert.deepEqual([did, acked, store.cloudNotices.isKept(ME, 1)], [["on team"], [], false]);
    broken = false;
    did.length = 0;
    heard();
    await k.settled();
    // Before the lines; and once more as it is kept, which is to change nothing then
    // (ending-lines.test.ts: on it again since).
    assert.deepEqual([did, acked], [["off team", "on team", "off team"], [1]]);
  });
});
