// A conversation cleared (4.2 "清空对话", 4.14 session.cleared): the same process under another
// session id. Its seat, and what it joined or left, go on; whichever says so first, its hook or the
// session list.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ClearedSessions } from "../src/local/cleared-sessions.ts";
import type { JoinRecord } from "../src/local/store/joins.ts";
import { until } from "./helpers.ts";
import { type Frame, LATER, sessionsRig, T } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

type Rig = Awaited<ReturnType<typeof sessionsRig>>;

/** The hook of the session in process 200, which says that it goes on as `id`. */
const cleared = async (s: Rig, id: string, more: Frame = {}) => {
  const hello = {
    ...{ client: { kind: "hook", version: "0" }, pid: 300 },
    session_hint: { host: "claude-code", session_id: id },
    ...more,
  };
  const r = ok(await (await s.conn.open(hello)).request("session.cleared")) as { moved: Frame[] };
  return r.moved.map((m) => `${m["line"]}:${m["seat"]}`);
};
/** Those, a cleared to a2. */
const after = (s: Rig, more: Frame = {}) => [
  { ...s.sessions.a, session_id: "a2", ...more },
  s.sessions.b,
  s.sessions.c,
];
const clearings = (s: Rig) => (s.adapters as unknown as { clearings: ClearedSessions }).clearings;
const instance = (s: Rig) => s.store.identities.seat("team", "dev")?.instance;
const exited = async (s: Rig, name = instance(s)?.instance) =>
  ok(await s.conn.a.request("adapter.exited", { line: "team", seat: "dev", instance: name }));

describe("session.cleared", () => {
  // Fails if the seat does not go on at once under the new id, its adapter is not told, what was
  // joined is not kept under it, or the old id opened again later has it.
  it("a seat joined: goes on, and is that seat again by its new id only", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    const old = instance(s);
    assert.deepEqual(await cleared(s, "a2"), ["team:dev"]);
    const now = instance(s);
    assert.notEqual(now?.instance, old?.instance);
    assert.deepEqual([now?.sessionId, now?.hostPid, now?.became?.by], ["a2", 200, "registered"]);
    assert.equal(now?.claimedName, null, "not one by its name");
    assert.deepEqual(now?.capabilities.push, old?.capabilities.push);
    const told = await s.conn.a.next(
      (f) => f["event"] === "assigned" && f["instance"] === now?.instance,
    );
    assert.equal(told["session_id"], "a2");
    assert.deepEqual(s.records(), ["a2 team:dev"]);
    await s.only(...after(s));
    assert.equal(instance(s)?.instance, now?.instance, "borne out by the list");
    await s.only();
    await s.list(s.sessions.a);
    assert.equal(s.held("team:dev"), null, "the conversation from before");
    await s.list(...after(s));
    assert.equal(s.held("team:dev"), "a2");
  });

  // Fails if clearing again before a list has come loses the seat.
  it("twice between two lists", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    assert.deepEqual(await cleared(s, "a2"), ["team:dev"]);
    assert.deepEqual(await cleared(s, "a3"), ["team:dev"]);
    // The list caught up, and cleared once more before the next.
    await s.list(...after(s, { session_id: "a3" }));
    await s.list(...after(s, { session_id: "a4" }));
    assert.deepEqual(await cleared(s, "a4"), ["team:dev"]);
    assert.deepEqual([s.held("team:dev"), s.records()], ["a4", ["a4 team:dev"]]);
  });

  // Fails if a seat by its session's name does not go on so, and goes on following its name.
  it("a seat by its name: as before", async (t) => {
    const s = await sessionsRig(t);
    await s.list({ ...s.sessions.a, name: "team:dev" });
    ok(await s.claim("a", 200, "dev"));
    assert.deepEqual(await cleared(s, "a2"), ["team:dev"]);
    assert.deepEqual([instance(s)?.claimedName, instance(s)?.became], ["team:dev", null]);
    assert.deepEqual(s.records(), []);
  });

  // Fails if one that waits for a seat loses its turn, or one that left is taken by its name again.
  it("one that waits, one that left: so under the new id", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("b", "team:dev"));
    ok(await s.join("a", "team:dev"));
    ok(await s.join("c", "team:dev"));
    assert.deepEqual(await cleared(s, "a2"), []);
    await s.list(...after(s));
    ok(await s.from("b", "session.leave"));
    assert.equal(s.held("team:dev"), "a2");
    const named = { name: "team:dev" };
    await s.list(...after(s, named));
    ok(await s.from("a", "session.leave"));
    const again = async (id: string) => {
      const hello = { client: { kind: "hook", version: "0" }, pid: 300 };
      const hint = { session_hint: { host: "claude-code", session_id: id } };
      ok(await (await s.conn.open({ ...hello, ...hint })).request("session.cleared"));
    };
    await again("a3");
    await s.only({ ...s.sessions.a, ...named, session_id: "a3" });
    assert.equal(code(await s.claim("a3", 200, "dev")), "session_held");
  });

  // Fails if a seat goes to an id that is another session's, was listed beside the old one, or has
  // a record; from another process, or an earlier one of the same pid; from one batolin started; or
  // from a seat's own command's session above the hook's.
  it("not to be moved", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    assert.deepEqual(await cleared(s, "a"), []);
    assert.deepEqual(await cleared(s, "b"), [], "b runs in another process");
    ok(await s.join("c", "ops:qa"));
    await s.only(s.sessions.a);
    s.store.joins.put({
      ...(s.store.joins.ofHost("claude-code")[0] as JoinRecord),
      sessionId: "z",
    });
    assert.deepEqual(await cleared(s, "z"), [], "it has a record, though never listed here");
    assert.deepEqual(await cleared(s, "b"), [], "b was listed beside a, closed since or not");
    assert.deepEqual(await cleared(s, "a2", { pid: 500 }), [], "another process");
    await s.list(...after(s).slice(0, 1), { ...s.sessions.b, session_id: "new" });
    assert.deepEqual(await cleared(s, "new"), [], "another's, never beside a");
    s.state.start = LATER;
    assert.deepEqual(await cleared(s, "a2"), [], "a pid used again");
    s.state.start = T;
    s.store.identities.startedSession = (_h, id) => id === "a";
    assert.deepEqual(await cleared(s, "a2"), [], "one batolin started");
    assert.equal(s.held("team:dev"), "a");
    assert.equal(code(await s.from("terminal", "session.cleared")), "not_allowed");
  });

  // Fails if a seat goes to what became of another conversation, which its window went on to first.
  it("another conversation in the same window, cleared: not this one's seat", async (t) => {
    const s = await sessionsRig(t);
    clearings(s).holdMs = 0;
    ok(await s.join("a", "team:dev"));
    await s.list(...after(s, { session_id: "old" }));
    assert.deepEqual(await cleared(s, "fresh"), []);
    await s.only(...after(s, { session_id: "fresh" }));
    assert.deepEqual(await cleared(s, "fresher"), []);
    await until(() => s.held("team:dev") === null);
    assert.deepEqual(s.records(), ["a team:dev"], "for when it is opened again");
    await s.list(s.sessions.a);
    assert.equal(s.held("team:dev"), "a");
  });

  // Fails if a Claude Code started inside a session, which no list has, moves that one's seat.
  it("a session inside another, not listed: not the outer one's seat", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    assert.deepEqual(await cleared(s, "inner", { pid: 370 }), []);
    s.state.unread = 350;
    assert.deepEqual(await cleared(s, "inner", { pid: 370 }), [], "nor when it cannot be read");
    assert.equal(s.held("team:dev"), "a");
  });

  // Fails if one that left its seat, or gave it up for another, has it again by clearing.
  it("a seat left just before: not back", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    ok(await s.from("a", "session.leave"));
    assert.deepEqual(await cleared(s, "a2"), []);
    assert.equal(s.held("team:dev"), null);
  });
});

describe("the list before the hook", () => {
  // Fails if the seat goes to one that waits, is pushed messages, or is said to have exited, before
  // the hook has had its moment; or the hook then does not move it.
  it("kept a moment, then moved", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    ok(await s.join("b", "team:dev"));
    await s.only(...after(s));
    await exited(s);
    assert.equal(s.held("team:dev"), "a");
    const batch = { ids: [], mode: "now" as const, text: "" };
    assert.equal(await s.adapters?.push("team", "dev", batch), false);
    assert.deepEqual(await cleared(s, "a2"), ["team:dev"]);
    assert.equal(s.held("team:dev"), "a2");
    assert.equal(await s.adapters?.push("team", "dev", batch), true);
  });

  // Fails if a seat whose hook says nothing is kept for good; or the hook that comes late does not
  // move it while it is free, or takes it from who has it since.
  it("no word: exited; a late one, while the seat is free", async (t) => {
    const s = await sessionsRig(t);
    clearings(s).holdMs = 20;
    ok(await s.join("a", "team:dev"));
    await s.list(...after(s));
    await until(() => s.held("team:dev") === null);
    assert.deepEqual(await cleared(s, "a2"), ["team:dev"]);
    assert.equal(s.held("team:dev"), "a2");
    ok(await s.join("b", "team:dev"));
    await s.list({ ...s.sessions.a, session_id: "a3" }, s.sessions.b);
    await s.list({ ...s.sessions.a, session_id: "a3" }, s.sessions.b);
    await until(() => s.held("team:dev") === "b" || s.held("team:dev") === "a3");
  });
});

describe("the list after the hook", () => {
  const scan = async (s: Rig, at: number | null, ...sessions: object[]) =>
    ok(
      await s.conn.a.request("adapter.sessions", {
        ...{ listed: [{ CLAUDE_CONFIG_DIR: "" }], sessions },
        ...(at === null ? {} : { scan_started_at: at }),
      }),
    );

  // Fails if a list read before the move takes it back; or one read after it does not, when the
  // process has another id than the hook gave (which nothing could check).
  it("a list read before: nothing; read after: as it says", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    const before = Date.now() - 1000;
    await cleared(s, "made-up");
    await scan(s, before, ...Object.values(s.sessions));
    await scan(s, before, ...Object.values(s.sessions));
    await exited(s);
    assert.equal(s.held("team:dev"), "made-up");
    await scan(s, Date.now() + 1000, ...after(s));
    assert.equal(s.held("team:dev"), "a2");
    assert.deepEqual(s.records(), ["a2 team:dev"]);
  });

  // Fails if an adapter that does not say when its scan started is believed at once, or never.
  it("not said when it was read: the second one", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    await cleared(s, "made-up");
    await scan(s, null, ...after(s));
    assert.equal(s.held("team:dev"), "made-up");
    await scan(s, null, ...after(s));
    assert.equal(s.held("team:dev"), "a2");
  });
});

// Fails if a seat may be moved long after it ended.
it("ended lately: a minute", () => {
  let now = 0;
  const c = new ClearedSessions(() => now);
  c.ended(1);
  now = 60_000;
  assert.equal(c.endedLately(1), true);
  now = 60_001;
  assert.equal(c.endedLately(1), false);
});
