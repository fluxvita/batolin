// A line removed while a person's sessions were its seats (4.13 "清掉什么", step 2): each is told
// once that it goes on without a seat, by its hook at a turn's start or by a command it runs,
// whatever was cleared of the line since; never a session batolin started.

import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { lineGoneOf } from "../src/line-gone.ts";
import { LineGone } from "../src/local/line-gone.ts";
import { clearLine, type Frame, LATER, sessionsRig } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

const DAY = 24 * 60 * 60 * 1000;
const SAID =
  "line team was removed, and seat dev with it: this session goes on as before, only without a seat; there is nothing to do about it";

async function rig(t: Parameters<typeof sessionsRig>[0]) {
  const s = await sessionsRig(t);
  const lineGone = s.lineGone as LineGone;
  /** What the hook of that session is given at a turn's start: the batches' texts. */
  const take = async (who: "a" | "b" | "c", params: Frame = { at: "turn_start" }) => {
    const r = await s.from(who, "inbox.take", params, { client: { kind: "hook", version: "1" } });
    return r["ok"] === true
      ? ((r["result"] as Frame)["batches"] as Frame[]).map((b) => b["text"] as string)
      : code(r);
  };
  const removed = (line: string) => {
    lineGone.note(line);
    clearLine(s.store, line);
  };
  return { ...s, gone: lineGone, take, removed };
}

describe("a session whose line was removed (4.13)", () => {
  // Fails if its hook's next turn does not bring the sentence in, as a system message of a batch
  // with no message id to look up; brings it twice; or if another session's brings it.
  it("told by its hook at its next turn, once", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    s.removed("team");
    assert.equal(await s.take("b"), "not_allowed", "nothing was removed under it");
    assert.equal(await s.take("a", { at: "idle" }), "not_allowed", "at a turn's start only");
    const [text, ...more] = (await s.take("a")) as string[];
    assert.deepEqual(more, []);
    assert.match(
      text ?? "",
      /^\[batolin\] 1 message from other agents [^\n]*\n\nFrom system\n<<< ([0-9a-f]{8})\n[^\n]+\n>>> \1\n$/,
    );
    assert.ok(text?.includes(`\n${SAID}\n`), text);
    assert.equal(await s.take("a"), "not_allowed", "said once");
  });

  // Fails if a line removed as a person does it (line.remove) leaves the session without a word:
  // not noted, or cleared with the rest of the line.
  it("told after a real removal", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    ok(await s.from("terminal", "line.remove", { line: "team" }));
    assert.equal(s.store.identities.seat("team", "dev"), null);
    const [text] = (await s.take("a")) as string[];
    assert.ok(text?.includes(`\n${SAID}\n`), text);
    assert.equal(await s.take("a"), "not_allowed", "said once");
  });

  // Fails if a command the session runs does not say it on standard error, once, its output as it
  // is; if a person's own terminal is told it; or if a hook's hello uses it up without a word.
  it("told by a command it runs, beside its output", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    s.removed("team");
    s.state.inside = null;
    assert.doesNotMatch((await s.cli(["status"])).stderr, /was removed/, "a person's terminal");
    await s.conn.open({ pid: 300, client: { kind: "hook", version: "1" } });
    s.state.inside = 200;
    const first = await s.cli(["local", "status", "--json"]);
    assert.equal(first.stderr.split("\n").filter((l) => l === `batolin: ${SAID}`).length, 1);
    assert.equal(typeof JSON.parse(first.stdout), "object");
    assert.doesNotMatch((await s.cli(["local", "status", "--json"])).stderr, /was removed/);
    assert.equal(await s.take("a"), "not_allowed", "nor by its hook after that");
  });

  // Fails if a removal cut short and gone on with has it told again: noted twice before it is
  // told, or once more after, the line's instance still there.
  it("noted again by a removal gone on with: told once all the same", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    ok(await s.join("b", "team:qa"));
    s.gone.note("team");
    s.gone.note("team");
    const { db } = s.store as unknown as { db: DatabaseSync };
    assert.equal(db.prepare("SELECT 1 FROM line_gone").all().length, 2);
    clearLine(s.store, "team");
    assert.equal(((await s.take("a")) as string[]).length, 1);
    assert.equal(await s.take("a"), "not_allowed");

    ok(await s.join("c", "ops:web"));
    s.gone.note("ops");
    const instance = s.store.identities.seat("ops", "web")?.instance;
    const told = s.gone.take(instance ?? null);
    told?.written(true);
    s.gone.note("ops");
    clearLine(s.store, "ops");
    assert.equal(await s.take("c"), "not_allowed", "told before it was noted again");
  });

  // Fails if what still changes at its seat, between the noting and the clearing, is taken for a
  // seat it has again.
  it("its seat changes before the line is cleared: told all the same", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    const seq = s.store.identities.seat("team", "dev")?.instance?.seq as number;
    let changes = 0;
    s.store.identities.onSeatChange(() => changes++);
    s.gone.note("team");
    s.store.identities.updateCapabilities(seq, { take: [] });
    assert.ok(changes > 0, "the seat changed");
    clearLine(s.store, "team");
    assert.equal(((await s.take("a")) as string[]).length, 1);
  });

  // Fails if one not told is told "without a seat" once it is a seat again, on the line of the
  // same name or another, or after it has left that one; or if a later removal is not told.
  it("a seat again before it was told: not told; the line removed again: told", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    ok(await s.join("b", "team:qa"));
    s.removed("team");
    ok(await s.join("a", "team:dev", { new_line: true }));
    ok(await s.join("b", "ops:web"));
    for (const who of ["a", "b"] as const) {
      assert.deepEqual(await s.take(who), [], "a seat, with nothing queued");
      ok(await s.from(who, "session.leave"));
      assert.equal(await s.take(who), "not_allowed", who);
    }
    ok(await s.join("a", "team:dev"));
    s.removed("team");
    assert.equal(((await s.take("a")) as string[]).length, 1);
  });

  // Fails if one batolin started is noted (it is stopped), one that has exited, or a seat of
  // another line; or a line with no seats fails.
  it("only sessions a person has open on that line", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    ok(await s.join("b", "team:qa"));
    ok(await s.join("c", "ops:web"));
    await s.only(s.sessions.a, s.sessions.c);
    const started = s.store.identities.startedSession.bind(s.store.identities);
    s.store.identities.startedSession = (h, id) => id === "a" || started(h, id);
    s.gone.note("team");
    s.gone.note("nothing");
    const { db } = s.store as unknown as { db: DatabaseSync };
    assert.deepEqual(db.prepare("SELECT seat FROM line_gone").all(), []);
  });

  // Fails if one cleared since (/clear: another id, the same process), or closed and resumed (the
  // same id, another process), is not told; or if another session that has its pid now is, or one
  // of another host with its id.
  it("cleared, or closed and resumed: told; another with its pid: not", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    const its = s.store.identities.seat("team", "dev")?.instance;
    assert.ok(its?.hostStart != null, "its process is known");
    s.removed("team");
    const as = (sessionId: string, start = its.hostStart) => ({
      ...{ host: its.host, sessionId, hostPid: its.hostPid, hostStart: start },
    });
    const later = (its.hostStart as number) + 100_000;
    assert.equal(s.gone.take(as("another", later)), null, "another session with that pid");
    assert.equal(s.gone.take({ ...as("a", later), host: "dsh" }), null, "another host's");
    const cleared = s.gone.take(as("cleared"));
    assert.deepEqual([cleared?.line, cleared?.seat], ["team", "dev"]);
    cleared?.written(false);
    // Closed and opened again: another process, as its hook then finds it.
    s.state.start = LATER;
    await s.list(s.sessions.b, s.sessions.c);
    await s.list(...Object.values(s.sessions));
    assert.equal(((await s.take("a")) as string[]).length, 1, "resumed");
  });

  // Fails if one resumed, and a seat again, is told later that it has none.
  it("resumed and a seat again: not told", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    s.removed("team");
    s.state.start = LATER;
    await s.list(...Object.values(s.sessions));
    ok(await s.join("a", "ops:web"));
    ok(await s.from("a", "session.leave"));
    assert.equal(await s.take("a"), "not_allowed");
  });

  // Fails if one whose reply could not be written counts as told, or is told on two connections
  // at once; or one not told is kept for ever.
  it("not written: told the next time; after 90 days, no more", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    const its = s.store.identities.seat("team", "dev")?.instance ?? null;
    let now = Date.now();
    const gone = new LineGone(s.store, () => now);
    gone.note("team");
    clearLine(s.store, "team");
    const one = gone.take(its);
    assert.notEqual(one, null);
    assert.equal(gone.take(its), null, "being told on another connection");
    one?.written(false);
    now += 90 * DAY - 1000;
    const two = gone.take(its);
    assert.notEqual(two, null);
    two?.written(false);
    now += 2000;
    assert.equal(gone.take(its), null);
  });
});

// Fails if a reply that is no line and seat is put into words.
it("only a line's and a seat's name is ever said", () => {
  assert.equal(lineGoneOf({ line: "team", seat: "dev" }), SAID);
  for (const bad of [null, "x", {}, { line: "team" }, { line: "a\nb", seat: "dev" }]) {
    assert.equal(lineGoneOf(bad), null);
  }
});
