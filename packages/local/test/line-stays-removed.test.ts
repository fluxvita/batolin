import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { unclaimedNameLine } from "../src/cli/unclaimed-names.ts";
import { LineEvents } from "../src/local/line-events.ts";
import { type Frame, sessionsRig } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

// A line removed from this computer does not come back because a session is still named for it, or
// has it in its environment (4.2 "删过的 line", decision 0047); only when somebody asks for it.

type Rig = Awaited<ReturnType<typeof sessionsRig>>;

/** The rig with its line `team` removed, a session `a` still named `team:dev`. */
async function removed(t: Parameters<typeof sessionsRig>[0]) {
  const s = await sessionsRig(t);
  ok(await s.from("terminal", "line.remove", { line: "team" }));
  assert.equal(s.store.lineRemovals.wasRemoved("team"), true);
  const { a, b, c } = s.sessions;
  await s.list({ ...a, name: "team:dev" }, b, c);
  return s;
}
const there = async (s: Rig, line = "team") =>
  (ok(await s.from("terminal", "line.list")) as unknown as { line: string }[]).some(
    (l) => l.line === line,
  );
const named = async (s: Rig) =>
  (ok(await s.from("terminal", "local.status")) as { unclaimed_names: Frame[] }).unclaimed_names;

describe("a line removed from this computer", () => {
  // Fails if a session's name alone makes the line again, or status does not say why it is no seat.
  it("a session named for it: no seat, and said why", async (t) => {
    const s = await removed(t);
    assert.equal(code(await s.claim("a", 200, "dev")), "not_allowed");
    assert.equal(await there(s), false);
    const [u, ...more] = await named(s);
    assert.deepEqual([u?.["name"], u?.["reason"], more], ["team:dev", "line_removed", []]);
    assert.match(
      unclaimedNameLine(u as never, "en"),
      /“team:dev” is no seat: the line team was removed from this computer/,
    );
  });

  // Fails if an environment that still says it (seat.register by the start hook), or an earlier
  // command line that does not say how it registers, makes it again.
  it("a session's environment, or an earlier command line: unknown_name", async (t) => {
    const s = await removed(t);
    for (const via of ["env", undefined]) {
      const r = await s.from(
        "b",
        "seat.register",
        { name: "dev", ...(via === undefined ? {} : { via }) },
        { line: "team" },
      );
      assert.equal(code(r), "unknown_name", String(via));
    }
    assert.equal(await there(s), false);
  });

  // Fails if a line of another name is held back too: a name still makes one that was never
  // removed.
  it("another line: as before", async (t) => {
    const s = await removed(t);
    ok(await s.from("b", "seat.register", { name: "dev", via: "env" }, { line: "other" }));
    assert.equal(await there(s, "other"), true);
  });

  // Fails if any way of asking for it does not make it, or if, once made, the session named for it
  // is still kept out.
  const ways: Record<string, (s: Rig) => Promise<unknown>> = {
    "line init": (s) => s.from("terminal", "line.init", { line: "team" }),
    "join with new_line": (s) => s.join("b", "team:qa", { new_line: true }),
    "seat register with new_line": (s) =>
      s.from(
        "b",
        "seat.register",
        { name: "qa", via: "command", new_line: true },
        { line: "team" },
      ),
  };
  for (const [way, make] of Object.entries(ways)) {
    it(`${way}: there again, and the session named for it is its seat`, async (t) => {
      const s = await removed(t);
      ok((await make(s)) as Frame);
      assert.equal(await there(s), true);
      ok(await s.from("terminal", "line.list"));
      ok(await s.claim("a", 200, "dev"));
      // Not removed any more: should it ever go another way, a name makes it as any other.
      assert.equal(s.store.lineRemovals.wasRemoved("team"), false);
    });
  }
});

// Fails if a line deleted by hand is not forgotten as one that was shared (one made since under the
// name would be cleared for it), or one still there is.
it("a line that went some other way is told of", () => {
  let lines = ["team", "ops"];
  const gone: string[] = [];
  const e = new LineEvents({
    lines: () => lines,
    append: () => {},
    gone: (line) => void gone.push(line),
    timers: null,
  });
  lines = ["ops"];
  e.check();
  assert.deepEqual(gone, ["team"]);
});

// Fails if what a person wrote while batolin was not running (a line in config.json, its directory)
// still counts as removed once it runs.
it("there already when batolin starts: a line like any other", () => {
  const again: string[] = [];
  new LineEvents({
    lines: () => ["team", "ops"],
    append: () => assert.fail("no event for what is there"),
    there: (line) => void again.push(line),
    timers: null,
  });
  assert.deepEqual(again, ["team", "ops"]);
});
