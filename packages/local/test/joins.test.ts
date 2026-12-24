import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  JOIN_KEPT_MS,
  type JoinView,
  judgeJoins,
  type OpenSession,
  oldDepartures,
  seatNamed,
  stillLeft,
} from "../src/local/joins.ts";
import type { JoinRecord } from "../src/local/store/joins.ts";
import { Store } from "../src/local/store/store.ts";
import { assertNotRoot } from "./helpers.ts";

assertNotRoot();

// The sessions that joined a seat (4.2 "加入记录"): what is kept of them, and what is judged of
// them on each session list, alone (adapters.ts does what comes of it).

const NOW = 1_800_000_000_000;
const ACCOUNT = '[["CLAUDE_CONFIG_DIR",""]]';
const HOST = "claude-code";

const record = (sessionId: string, seat = "dev", over: Partial<JoinRecord> = {}): JoinRecord => ({
  ...{ host: HOST, account: ACCOUNT, sessionId, line: "team", seat, by: "session" as const },
  ...{ name: "notes", pid: 10, pidStart: "s", since: NOW - 1000, seen: NOW - 1000 },
  supersededBy: null,
  ...over,
});
const open = (
  sessionId: string,
  name: string | null = "notes",
  account = ACCOUNT,
): OpenSession => ({
  ...{ host: HOST, account, sessionId, name },
});
/** Nothing open, the list complete, no seat with an instance, unless said. */
const view = (over: Partial<JoinView> = {}): JoinView => ({
  ...{ now: NOW, open: [], complete: () => true, seatOf: () => null },
  ...{ holder: () => null, elsewhere: () => false },
  ...over,
});
const none = { superseded: [], drop: [], renamed: [], waiting: [] };

// Fails if a session that joined, open again, does not come back to its seat; does while closed; or
// one that is a seat now is moved (its own, or the one its environment says for this run).
test("open again: back to its seat; closed: nothing", () => {
  const r = record("a");
  assert.deepEqual(judgeJoins([r], view()), none);
  assert.deepEqual(judgeJoins([r], view({ open: [open("a")] })).waiting, [
    { line: "team", seat: "dev", records: [r] },
  ]);
  for (const seat of ["dev", "other"]) {
    const v = view({ open: [open("a")], seatOf: () => ({ line: "team", seat }) });
    assert.deepEqual(judgeJoins([r], v), none, seat);
  }
  // The same id in another account is another session.
  assert.deepEqual(judgeJoins([r], view({ open: [open("a", "notes", "[]")] })), none);
});

// Fails if those waiting for one seat do not take it in the order they were first seen open (at
// once: in the list's), or those of two seats are taken for one queue.
test("waiting for a seat: first come, first", () => {
  const [a, b, c] = [
    record("a", "dev", { since: NOW - 10 }),
    record("b", "dev", { since: NOW - 30 }),
    record("c", "dev", { since: null }),
  ];
  const d = record("d", "dev", { since: null });
  const all = [open("d"), open("c"), open("a"), open("b")];
  const taken = judgeJoins([a, b, c, d], view({ open: all, holder: () => "x" }));
  assert.equal(taken.waiting.length, 1);
  assert.deepEqual(
    taken.waiting[0]?.records.map((r) => r.sessionId),
    ["b", "a", "d", "c"],
  );
  const two = judgeJoins([a, record("e", "qa")], view({ open: [open("a"), open("e")] }));
  assert.deepEqual(two.waiting.map((w) => w.seat).sort(), ["dev", "qa"]);
});

// Fails if the record of a closed session outlives another's taking its seat (opened months later
// it would turn up as that seat), here or on another device; that of an open one, or of the seat's
// own session, does not; or it is judged closed by a list that does not cover its account yet.
test("superseded: closed, and the seat another session's", () => {
  const r = record("a");
  const by = (session: string) => [{ record: r, by: session }];
  assert.deepEqual(judgeJoins([r], view({ holder: () => "b" })).superseded, by("b"));
  assert.deepEqual(judgeJoins([r], view({ holder: () => "other" })).superseded, by(""));
  assert.deepEqual(judgeJoins([r], view({ elsewhere: () => true })).superseded, by(""));
  assert.deepEqual(judgeJoins([r], view({ holder: () => "a" })), none, "still its instance");
  assert.deepEqual(judgeJoins([r], view({ holder: () => "b", open: [open("a")] })).superseded, []);
  const unlisted = view({ holder: () => "b", complete: (a) => a !== ACCOUNT });
  assert.deepEqual(judgeJoins([r], unlisted), none, "not known to be closed");
});

// Fails if a superseded session comes back (the seat free again, or its name another seat's); if its
// record goes before it has been opened once, to be told, or stays once it has been.
test("superseded: told once opened, then forgotten; never back", () => {
  const r = record("a", "dev", { supersededBy: "b", since: null });
  assert.deepEqual(judgeJoins([r], view()), none, "closed: not told yet");
  assert.deepEqual(judgeJoins([r], view({ holder: () => "b" })), none);
  for (const name of ["notes", "team:qa"])
    assert.deepEqual(judgeJoins([r], view({ open: [open("a", name)] })), none, name);
  const told = { ...r, since: NOW - 5 };
  assert.deepEqual(judgeJoins([told], view({ open: [open("a")] })), none, "while open");
  assert.deepEqual(judgeJoins([told], view()).drop, [{ record: told, why: "told" }]);
  const old = { ...r, seen: NOW - JOIN_KEPT_MS - 1 };
  assert.deepEqual(judgeJoins([old], view()).drop, [{ record: old, why: "old" }]);
});

// Fails if a record is kept, or lost, on the wrong side of 90 days; one open is dropped for its age.
test("old: 90 days not seen", () => {
  const at = record("a", "dev", { seen: NOW - JOIN_KEPT_MS });
  const past = record("b", "dev", { seen: NOW - JOIN_KEPT_MS - 1 });
  assert.deepEqual(judgeJoins([at, past], view()).drop, [{ record: past, why: "old" }]);
  assert.deepEqual(judgeJoins([past], view({ open: [open("b")] })).drop, []);
  assert.deepEqual(judgeJoins([past], view({ complete: () => false })).drop, []);
});

// Fails if a session named as another seat since does not go there (renamed while closed too), or
// any other name moves it: its old one, one that is no seat's, that of the seat it joined.
test("renamed to another seat's name: the record goes along", () => {
  const r = record("a", "dev", { name: "team:old" });
  const judged = (name: string | null) => judgeJoins([r], view({ open: [open("a", name)] }));
  assert.deepEqual(judged("team:qa"), {
    ...{ superseded: [], drop: [], waiting: [] },
    renamed: [{ record: r, line: "team", seat: "qa" }],
  });
  for (const name of ["team:old", "team:dev", "fix: login", "Team:QA", "notes", null]) {
    const j = judged(name);
    assert.deepEqual([j.renamed, j.waiting.length], [[], 1], String(name));
  }
});

test("seatNamed: a line, a colon and a seat", () => {
  assert.deepEqual(seatNamed("team:dev"), { line: "team", seat: "dev" });
  for (const n of [null, "", "team", ":dev", "team:", "a:b:c", "team: dev", "队:dev"])
    assert.equal(seatNamed(n), null, String(n));
});

// Fails if one that left is taken by the same name again, or never by another; or is remembered for
// good, or forgotten while open.
test("left: until its name is another, 90 days at most", () => {
  const d = {
    host: HOST,
    account: ACCOUNT,
    sessionId: "a",
    name: "team:dev",
    pid: 1,
    pidStart: "s",
    ...({ line: "team", seat: "dev", why: "left" } as const),
  };
  const seen = NOW - JOIN_KEPT_MS - 1;
  assert.equal(stillLeft({ ...d, seen }, "team:dev"), true);
  assert.equal(stillLeft({ ...d, seen }, "team:qa"), false);
  assert.deepEqual(oldDepartures([{ ...d, seen }], view()), [{ ...d, seen }]);
  assert.deepEqual(oldDepartures([{ ...d, seen: seen + 1 }], view()), []);
  assert.deepEqual(oldDepartures([{ ...d, seen }], view({ open: [open("a")] })), []);
  assert.deepEqual(oldDepartures([{ ...d, seen }], view({ complete: () => false })), []);
});

function store(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "bl-joins-"));
  const s = Store.open(join(dir, "batolin.db"));
  t.after(() => {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return s.joins;
}

// Fails if a session has two records, or one of joining beside one of leaving; the same id in
// another account or host is taken for it; or a seat or line gone leaves records of it.
test("kept: one record a session; gone with its seat and line", (t) => {
  const j = store(t);
  const a = record("a");
  j.put(a);
  assert.deepEqual(j.get(a), a);
  assert.equal(j.get({ ...a, account: "[]" }), null);
  assert.equal(j.get({ ...a, host: "dsh" }), null);
  j.put({ ...a, seat: "qa", since: null, pid: null, pidStart: null, name: null });
  assert.deepEqual(
    j.ofHost(HOST).map((r) => [r.seat, r.since, r.pid, r.name]),
    [["qa", null, null, null]],
  );
  const d = {
    ...{ host: HOST, account: ACCOUNT, sessionId: "a" },
    name: "n",
    pid: 1,
    pidStart: "s",
    ...({ line: "team", seat: "dev", why: "left" } as const),
  };
  j.leave({ ...d, seen: NOW });
  assert.equal(j.get(a), null);
  assert.deepEqual(j.departure(a), { ...d, seen: NOW });
  j.put(a);
  assert.equal(j.departure(a), null, "joined again: it has not left");
  j.put(record("b", "qa"));
  j.put({ ...record("c", "dev"), line: "other" });
  j.dropSeat("team", "dev");
  assert.deepEqual(
    j
      .ofHost(HOST)
      .map((r) => r.sessionId)
      .sort(),
    ["b", "c"],
  );
  j.dropLine("other");
  assert.deepEqual(
    j.ofHost(HOST).map((r) => r.sessionId),
    ["b"],
  );
  assert.equal(j.drop(record("b")), true);
  assert.equal(j.drop(record("b")), false);
  j.leave({ ...d, seen: NOW });
  j.forgetDeparture(a);
  assert.deepEqual(j.departuresOf(HOST), []);
});
