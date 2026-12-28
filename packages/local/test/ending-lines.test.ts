import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import type { LineRemovedNotice, OffLineNotice } from "../src/cloud/notices.ts";
import {
  COMMAND_GRACE_MS,
  EndingLines,
  type NoticeFrom,
  OWN_REMOVAL_MS,
} from "../src/local/ending-lines.ts";
import { ENDING_KEEP_MS } from "../src/local/line-removal.ts";
import { Store } from "../src/local/store/store.ts";
import { ulid } from "../src/ulid.ts";
import { Sandbox } from "./helpers.ts";

// What a computer makes of the hub's word that a line was removed on another one (5.0 "line 被删除",
// decision 0047): only that very line, never one made again under its name, and in its own time.

const ME = "M".repeat(43);
const P = "P".repeat(22);
const T0 = Date.parse("2026-12-24T12:00:00Z");

function world(t: TestContext) {
  let now = T0;
  const path = new Sandbox(t).paths.store;
  const store = Store.open(path, { fullfsync: false, now: () => now });
  t.after(() => store.close());
  const did: string[] = [];
  const dropped: string[] = [];
  store.cloudLines.onOutboxDropped((ids) => void dropped.push(...ids));
  const leaving = new Set<string>();
  let here = true;
  let blocked: string | null = null;
  let changes = 0;
  const ending = new EndingLines({
    removals: store.lineRemovals,
    isJoined: (line) => store.cloudLines.isJoined(line),
    exists: () => here,
    tell: (line, at) => void did.push(`told ${line} ${at === null ? "never" : at - now}`),
    clear: async (line) => {
      if (blocked !== null) throw new Error(blocked);
      did.push(`cleared ${line}`);
      ending.keep(line);
    },
    changed: () => void changes++,
    log: (l) => void did.push(`log ${l}`),
    now: () => now,
  });
  /** A notice as it comes by one registration: '' the first, any other name another. */
  const from = (hub: string): NoticeFrom => {
    const lines = store.cloudLines.of(hub);
    return {
      ...{ hub, lines, deviceId: () => ME },
      leaving: { has: (l) => leaving.has(l), remove: (l) => void leaving.delete(l) },
      gone: (line) => {
        did.push(`gone ${line}`);
        lines.setJoined(lines.joined().filter((l) => l !== line));
      },
    };
  };
  const take = (n: LineRemovedNotice, hub = "") => ending.take(n, from(hub));
  const left = (n: OffLineNotice, hub = "") => ending.left(n, from(hub));
  /** This computer takes part in `team`, at `version` (null: not pulled yet). */
  const join = (version: number | null, hub = "") => {
    const lines = store.cloudLines.of(hub);
    lines.setJoined(["team"]);
    if (version === null) return;
    lines.put({
      line: "team",
      version,
      retention_days: 14,
      rulesText: '{"version": 1}',
      rulesProblem: null,
      names: [],
      subscriptions: [],
    });
  };
  const queue = () => {
    const id = ulid();
    store.cloudLines.outboxAdd(id, "team", new Date(now).toISOString());
    return id;
  };
  const waiting = () => store.cloudLines.outbox().map((i) => i.messageId);
  const notice = (over: Partial<LineRemovedNotice["removed"]> = {}): LineRemovedNotice => ({
    seq: 1,
    event: "line.removed",
    at: now / 1000,
    device_name: "box",
    method: null,
    removed: {
      line: "team",
      own: false,
      version: 7,
      proposal_id: P,
      owner: true,
      devices: [ME],
      ...over,
    },
  });
  const off = (over: Partial<OffLineNotice["removed"]> = {}): OffLineNotice => ({
    ...{ seq: 2, event: "collaborator.removed", at: T0 / 1000, device_name: null, method: null },
    removed: {
      line: "team",
      own: false,
      version: 7,
      devices: [ME],
      account: "lan:alice",
      ...{ asked_on: null },
      ...over,
    },
  });
  return {
    path,
    off,
    store,
    ending,
    take,
    left,
    did,
    dropped,
    leaving,
    join,
    queue,
    waiting,
    notice,
    later: (ms: number) => {
      now += ms;
    },
    changes: () => changes,
    empty: () => {
      here = false;
    },
    block: (why: string | null) => {
      blocked = why;
    },
  };
}

describe("a line removed on another computer", () => {
  // Fails if it is not left on the hub's side and told of at once, is cleared a moment before the
  // seven days are up, or not after them; or if the days count from the removal instead of from
  // when this computer learnt of it.
  it("goes on here for seven days from when it is learnt", async (t) => {
    const w = world(t);
    w.join(6);
    const n = w.notice();
    w.later(30 * 24 * 3600_000);
    w.take(n);
    assert.equal(w.changes(), 1, "announced, for the page");
    assert.deepEqual(w.did, ["gone team", `told team ${ENDING_KEEP_MS}`]);
    assert.deepEqual(
      w.ending.list().map((e) => [e.line, e.by, e.at * 1000]),
      [["team", "box", T0]],
    );
    w.later(ENDING_KEEP_MS - 1);
    await w.ending.check();
    assert.ok(!w.did.includes("cleared team"));
    w.later(1);
    await w.ending.check();
    assert.equal(w.did.at(-1), "cleared team");
  });

  // Fails if the same notice again (a stop before it was recorded) starts the days anew or tells
  // the seats twice.
  it("the notice given again changes nothing", (t) => {
    const w = world(t);
    w.join(6);
    w.take(w.notice());
    const before = w.ending.list();
    w.later(5 * 24 * 3600_000);
    w.take(w.notice());
    assert.deepEqual(w.ending.list(), before);
    assert.equal(w.did.filter((d) => d.startsWith("told")).length, 1);
  });

  // Fails if a collaborator's computer is ever cleared by itself.
  it("a collaborator's: told, never cleared", async (t) => {
    const w = world(t);
    w.join(6);
    w.take(w.notice({ owner: false }));
    assert.equal(w.did.at(-1), "told team never");
    w.later(1000 * 24 * 3600_000);
    await w.ending.check();
    assert.ok(!w.did.includes("cleared team"));
    assert.equal(w.ending.list()[0]?.clears_at, null);
  });

  // Fails if a computer that took no part in the line touches its own line of that name.
  it("not one of its devices: nothing at all", (t) => {
    const w = world(t);
    w.join(6);
    const id = w.queue();
    w.take(w.notice({ devices: ["X".repeat(43)] }));
    assert.deepEqual([w.did, w.ending.list(), w.waiting()], [[], [], [id]]);
  });

  // Fails if one a person keeps, or joins again, is cleared after all.
  it("kept, or joined again: not cleared", async (t) => {
    const w = world(t);
    w.join(6);
    w.take(w.notice());
    assert.equal(w.ending.keep("team"), true);
    assert.equal(w.ending.keep("team"), false);
    w.take(w.notice());
    w.join(9);
    w.later(ENDING_KEEP_MS);
    await w.ending.check();
    assert.ok(!w.did.includes("cleared team"));
    assert.deepEqual(w.ending.list(), []);
  });

  // Fails if one that cannot be cleared when its time is up is given up, or its reason is logged
  // every minute.
  it("cannot be cleared yet: tried again, said once", async (t) => {
    const w = world(t);
    w.join(6);
    w.take(w.notice());
    w.later(ENDING_KEEP_MS);
    w.block("config.json is broken");
    await w.ending.check();
    await w.ending.check();
    assert.equal(w.did.filter((d) => d.startsWith("log")).length, 1);
    w.block(null);
    await w.ending.check();
    assert.equal(w.did.at(-1), "cleared team");
  });

  // Fails if a line this computer was leaving already is taken to end here, or the leave is still
  // sent: to a line made since under the name.
  it("leaving it already: the leave is dropped, nothing ends", (t) => {
    const w = world(t);
    w.leaving.add("team");
    w.take(w.notice());
    assert.deepEqual([[...w.leaving], w.ending.list()], [[], []]);
  });
});

describe("a line made again under the name", () => {
  // Fails if a message that waited for the removed line stays to be sent, to the one made since;
  // or one written for the new line goes with it.
  it("what waited for the old one is not sent; what is for the new one is", (t) => {
    const w = world(t);
    w.join(6);
    const old = w.queue();
    w.join(9);
    const fresh = w.queue();
    w.take(w.notice());
    assert.deepEqual(w.waiting(), [fresh]);
    assert.deepEqual(w.dropped, [old]);
    assert.deepEqual([w.did, w.ending.list()], [[], []], "the new line goes on");
    assert.equal(w.store.cloudLines.isJoined("team"), true);
  });

  // Fails if one that does not say which version it was for (queued by an earlier batolin) is
  // sent, or dropped without its sender being told.
  it("one that does not say which: not sent, its sender told", (t) => {
    const w = world(t);
    w.join(null);
    const id = w.queue();
    w.take(w.notice());
    assert.deepEqual([w.waiting(), w.dropped], [[], [id]]);
    assert.equal(w.store.cloudLines.isJoined("team"), true, "just joined: not known to be the old");
  });
});

describe("a line made here since, never shared", () => {
  /** All that is here of `team` cleared, as a removal does; then one made anew under the name. */
  const removedAndMadeAnew = (w: ReturnType<typeof world>) => {
    const { lineRemovals: r } = w.store;
    w.store.cloudLines.setJoined([]);
    r.begin("team", null);
    r.advance("team", "let_go");
    w.store.clearLine("team");
    r.advance("team", "undeclared");
    r.advance("team", "moved");
    w.store.finishRemoval("team");
    r.madeAgain("team");
  };
  const untouched = async (w: ReturnType<typeof world>) => {
    assert.deepEqual([w.did, w.ending.list()], [[], []]);
    w.later(ENDING_KEEP_MS);
    await w.ending.check();
    assert.deepEqual(w.did, []);
  };

  // Fails if the hub's word of a removal done here already (it comes late: the computer was closed
  // just after) ends the line a person has made since under the name; or if it is told as news.
  it("removed by the command here, the notice late: the new one is left alone", async (t) => {
    const w = world(t);
    w.join(6);
    w.store.lineRemovals.proposed(P, "team");
    removedAndMadeAnew(w);
    assert.deepEqual(w.take(w.notice()), { own: true });
    await untouched(w);
  });

  // Fails if so on another of the user's computers, where it was removed by hand meanwhile.
  it("removed on another, and by hand here: the new one is left alone", async (t) => {
    const w = world(t);
    w.join(6);
    removedAndMadeAnew(w);
    assert.deepEqual(w.take(w.notice()), { own: false });
    await untouched(w);
  });

  // Fails if one deleted by hand (its directory) and made anew is taken for the shared one.
  it("its directory deleted by hand: the new one is left alone", async (t) => {
    const w = world(t);
    w.join(6);
    w.store.cloudLines.setJoined([]);
    w.store.lineRemovals.notFormer("team");
    w.take(w.notice());
    await untouched(w);
  });

  // Fails if so once its seven days have begun.
  it("deleted by hand within the seven days: the new one is left alone", async (t) => {
    const w = world(t);
    w.join(6);
    w.take(w.notice());
    w.store.lineRemovals.notFormer("team");
    w.did.length = 0;
    await untouched(w);
  });

  // Fails if a line shared again since, and left again, ends by the notice of the one before.
  it("shared again since, and left: the notice is not of that one", async (t) => {
    const w = world(t);
    w.join(6);
    w.store.cloudLines.setJoined([]);
    w.join(9);
    w.store.cloudLines.setJoined([]);
    w.take(w.notice());
    await untouched(w);
  });

  // Fails if the line that was shared does not end when the hub's list of lines came before its
  // notice (as it does while connected).
  it("the list first, then the notice: the one that was shared ends", (t) => {
    const w = world(t);
    w.join(6);
    w.store.cloudLines.setJoined([]);
    w.take(w.notice());
    assert.deepEqual(w.did, [`told team ${ENDING_KEEP_MS}`]);
  });
});

describe("removed from this computer", () => {
  // Fails if the clearing does not wait for the command that is about to do it, or never comes
  // when the command was cut short; or if a confirmation long after counts as this moment's.
  it("the command's to do; cut short, done a moment later", async (t) => {
    const w = world(t);
    w.join(6);
    w.store.lineRemovals.proposed(P, "team");
    w.later(60_000);
    assert.deepEqual(w.take(w.notice()), { own: true });
    assert.deepEqual(w.did, ["gone team"], "nobody told: it goes now");
    await w.ending.check();
    assert.ok(!w.did.includes("cleared team"));
    w.later(COMMAND_GRACE_MS);
    await w.ending.check();
    assert.equal(w.did.at(-1), "cleared team");
  });

  it("confirmed long after it was asked for: seven days, as anywhere", (t) => {
    const w = world(t);
    w.join(6);
    w.store.lineRemovals.proposed(P, "team");
    w.later(OWN_REMOVAL_MS + 1000);
    w.take(w.notice());
    assert.equal(w.did.at(-1), `told team ${ENDING_KEEP_MS}`);
  });

  // Fails if a notice coming after the command has cleared the line brings anything back.
  it("the line gone already: nothing", (t) => {
    const w = world(t);
    w.empty();
    w.take(w.notice());
    assert.deepEqual([w.did, w.ending.list()], [[], []]);
  });
});

describe("the same name at two hubs (0043)", () => {
  // Fails if the word of one hub, that its line was removed, ends the line another hub has of that
  // name here: taken off it, or cleared in time, with what waits to go out there.
  it("another hub's: nothing of it ends", (t) => {
    const w = world(t);
    w.join(3);
    const id = w.queue();
    w.take(w.notice(), "second");
    assert.deepEqual([w.did, w.ending.list(), w.waiting()], [[], [], [id]]);
    assert.ok(w.store.cloudLines.isJoined("team"));
    w.take(w.notice());
    assert.equal(w.did[0], "gone team", "its own hub's word is taken");
    assert.equal(w.ending.list().length, 1);
  });

  // Fails if a line now on one hub ends by the word of another it was on before.
  it("on another before: its word ends nothing of what is here now", (t) => {
    const w = world(t);
    w.join(3, "second");
    w.store.cloudLines.of("second").setJoined([]);
    w.join(3);
    w.take(w.notice(), "second");
    assert.deepEqual([w.did, w.ending.list()], [[], []]);
    assert.ok(w.store.cloudLines.isJoined("team"));
  });

  // Fails if a line that was on one hub, and since on another, ends by the word of the first, when
  // it is on neither now; or does not by that of the one it was last on.
  it("on one, then on another: only the last one's word ends it", (t) => {
    const w = world(t);
    w.join(3);
    w.store.cloudLines.of("").setJoined([]);
    w.join(3, "second");
    w.store.cloudLines.of("second").setJoined([]);
    w.take(w.notice());
    assert.deepEqual(w.ending.list(), []);
    w.take(w.notice(), "second");
    assert.equal(w.ending.list().length, 1);
  });
});

describe("another person's line this user is no longer on (5.0, #984)", () => {
  const left = [{ line: "team", owner: "lan:alice", at: T0 / 1000 }];

  // Fails if it is not off the line, is not said until a person says otherwise, clears or tells
  // anything here by itself, or sends what waited for it to a line of that name later; if the day
  // is when this computer learnt of it; or if it is spoken of as removed by its owner too.
  it("off it, and said until it is kept, cleared or joined again", async (t) => {
    const w = world(t);
    w.join(6);
    const waited = w.queue();
    const n = w.off();
    w.later(ENDING_KEEP_MS * 5);
    w.left(n);
    assert.deepEqual(w.did, ["gone team"], "its seats are not told, nothing is cleared");
    assert.deepEqual([w.ending.leftLines(), w.ending.list()], [left, []]);
    assert.deepEqual([w.waiting(), w.dropped], [[], [waited]]);
    await w.ending.check();
    assert.deepEqual(w.did, ["gone team"]);
    // Its owner removes the line later: this computer is not among those told, and says it once.
    w.take(w.notice({ version: 9, owner: false, devices: [] }));
    assert.deepEqual([w.ending.leftLines(), w.ending.list()], [left, []]);
    assert.equal(w.ending.keep("team"), true);
    assert.deepEqual(w.ending.leftLines(), []);
    assert.equal(w.ending.keep("team"), false);
  });

  // Fails if one hub's word that this user is off its line takes another hub's of that name off here,
  // drops what waits for it, or is said of a line that was on another since (0043).
  it("two hubs with a line of that name: only that hub's own", (t) => {
    const w = world(t);
    w.join(3);
    const id = w.queue();
    w.left(w.off(), "second");
    assert.deepEqual([w.did, w.ending.leftLines(), w.waiting()], [[], [], [id]]);
    assert.ok(w.store.cloudLines.isJoined("team"));
    const since = world(t);
    since.join(3);
    since.store.cloudLines.of("").setJoined([]);
    since.join(3, "second");
    // The late word of the first, now that it is on the second.
    since.left(since.off());
    assert.deepEqual([since.did, since.ending.leftLines()], [[], []]);
    assert.ok(since.store.cloudLines.isJoined("team"));
    since.store.cloudLines.of("second").setJoined([]);
    since.left(since.off());
    assert.deepEqual([since.did, since.ending.leftLines()], [[], []]);
    since.left(since.off(), "second");
    assert.deepEqual(since.ending.leftLines(), left);
  });

  // Fails if whose line it was is kept as of another hub than the one whose word it is: an owner is
  // named by their own hub.
  it("kept with the hub whose word it is", (t) => {
    const w = world(t);
    w.store.cloudLines.of("").claim("lan:net-1", ME);
    w.store.cloudLines.of("second").claim("lan:net-2", ME);
    w.join(3, "second");
    w.left(w.off(), "second");
    assert.deepEqual(w.ending.leftLines(), left);
    const db = new DatabaseSync(w.path, { readOnly: true });
    const kept = db.prepare("SELECT line, cloud FROM left_lines").all();
    db.close();
    assert.deepEqual(
      kept.map((r) => ({ ...r })),
      [{ line: "team", cloud: "lan:net-2" }],
    );
  });

  // Fails if the computer the person left from says it, or one whose line of that name is another:
  // never shared, joined anew since, or being removed.
  it("only that very line, and only where it is to be said", (t) => {
    const elsewhere = world(t);
    elsewhere.join(6);
    elsewhere.left(elsewhere.off({ devices: ["N".repeat(43)] }));
    assert.deepEqual([elsewhere.did, elsewhere.ending.leftLines()], [[], []]);
    // Where they left it themselves: known, for what refuses a message to it, and not said.
    const here = world(t);
    here.join(6);
    here.left(here.off({ own: true, asked_on: ME }));
    assert.deepEqual([here.did, here.ending.leftLines()], [["gone team"], []]);
    assert.equal(here.ending.leftOwner("team"), "lan:alice");
    const own = world(t);
    own.left(own.off());
    assert.deepEqual([own.did, own.ending.leftLines()], [[], []], "never shared");
    const anew = world(t);
    anew.join(8);
    anew.left(anew.off());
    assert.deepEqual([anew.did, anew.ending.leftLines()], [[], []], "on it again since");
    // Off it while this computer was off, and on it again since: the notice, the lines, and the
    // notice once more, the new one's version not pulled yet, then pulled.
    for (const version of [null, 9]) {
      const back = world(t);
      back.join(6);
      back.left(back.off());
      back.join(version);
      back.ending.keep("team");
      back.left(back.off());
      assert.deepEqual([back.did, back.ending.leftLines()], [["gone team"], []], `at ${version}`);
      assert.deepEqual(back.store.cloudLines.joined(), ["team"]);
    }
    const leaving = world(t);
    leaving.join(6);
    leaving.leaving.add("team");
    leaving.left(leaving.off());
    assert.deepEqual([leaving.leaving.size, leaving.ending.leftLines()], [0, []]);
    const nothing = world(t);
    nothing.join(6);
    nothing.empty();
    nothing.left(nothing.off());
    assert.deepEqual(nothing.ending.leftLines(), [], "no such line here");
  });
});
