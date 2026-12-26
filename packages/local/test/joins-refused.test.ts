import assert from "node:assert/strict";
import { test } from "node:test";
import { joinRefusedLine, joinsRefused } from "../src/cli/joins-refused.ts";
import type { JoinRefused } from "../src/local/joined-sessions.ts";

const refused = (reason: string, over: Partial<JoinRefused> = {}): JoinRefused => ({
  ...{ host: "claude-code", session_id: "4f1c-a", name: "notes", line: "team", seat: "dev" },
  reason: reason as JoinRefused["reason"],
  ...over,
});

// Fails if a person is not told why a session that joined a seat is not that seat, or not what to
// do where they can do it; or what a session is named acts on the terminal.
test("what is said of a session that is not back in its seat", () => {
  assert.equal(
    joinRefusedLine(refused("superseded"), "other\x1b[2J", "en"),
    "the claude-code session “notes” is team:dev no more: “other?[2J” took the seat while it was closed; to have it back: batolin join team:dev in it, once the other is closed or to wait for that, or at once: batolin seat rebind dev 4f1c-a --line team",
  );
  assert.match(joinRefusedLine(refused("superseded"), null, "en"), /another session took the seat/);
  assert.match(
    joinRefusedLine(refused("admin"), null, "en"),
    /management rights; .*batolin seat rebind dev/,
  );
  assert.match(
    joinRefusedLine(refused("rebound"), null, "en"),
    /given to another session \(seat rebind\); .*batolin join team:dev in it, or batolin seat rebind dev/,
  );
  assert.match(
    joinRefusedLine(refused("left"), null, "en"),
    /named like a seat, and is none: it left; the seat is still there: batolin join team:dev in it/,
  );
  assert.match(
    joinRefusedLine(refused("line_missing"), null, "en"),
    /line team is not on this computer/,
  );
  assert.match(
    joinRefusedLine(refused("not_allowed"), null, "en"),
    /do not allow it \(batolin rules show/,
  );
  assert.match(
    joinRefusedLine(refused("name_taken"), null, "en"),
    /another computer on the line has/,
  );
  assert.match(
    joinRefusedLine(refused("offline"), null, "en"),
    /not reached.*tried again once it is/,
  );
  assert.match(
    joinRefusedLine(refused("later"), null, "en"),
    /a reason this command does not know/,
  );
  assert.match(
    joinRefusedLine(refused("admin", { name: null }), null, "en"),
    /session 4f1c-a is not/,
  );
  const odd = joinRefusedLine(refused("admin", { session_id: "a\x1bb" }), null, "en");
  assert.match(odd, /again: batolin seat rebind$/, "no command with what is not seen");
});

test("joinsRefused: of any batolin's local.status", () => {
  assert.deepEqual(joinsRefused({}), []);
  assert.deepEqual(joinsRefused({ joins_refused: "x" }), []);
  const r = refused("admin");
  assert.deepEqual(joinsRefused({ joins_refused: [null, {}, r, { ...r, line: 1 }] }), [r]);
});
