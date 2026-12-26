// A session named wrong (0045, part 5): said where a person looks, in status and in the session's
// claimed notice; nothing is guessed.

import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { unclaimedNameLine, unclaimedNames } from "../src/cli/unclaimed-names.ts";
import type { UnclaimedName } from "../src/local/adapters.ts";
import { type Frame, sessionsRig } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

type Rig = Awaited<ReturnType<typeof sessionsRig>>;
const names = async (s: Rig) => {
  const r = ok(await s.from("terminal", "local.status")) as { unclaimed_names: UnclaimedName[] };
  return r.unclaimed_names.map((u) => `${u.name} ${u.reason}`);
};
/** What the seat was told as it was taken. */
const told = (s: Rig, line: string, seat: string) =>
  s.store.messaging
    .queueOf(line, seat, ["queued", "handed", "unconfirmed"])
    .map((d) => s.store.getMessage(d.messageId)?.body ?? "");

describe("local.status unclaimed_names (4.14)", () => {
  // Fails if a session whose name looks like a seat's and is none is not listed with why; if one
  // with an ordinary title, one that is a seat, that waits for one or that left it is; or if it
  // stays once it is named otherwise. Or if an ordinary title is, whose first part is no line here.
  it("a name that is none, one refused; not a title, a seat, or one that waits", async (t) => {
    const s = await sessionsRig(t);
    const { a, b, c } = s.sessions;
    await s.list({ ...a, name: "Team:Dev" }, { ...b, name: "fix: login" }, { ...c, name: "x:y:z" });
    assert.deepEqual(await names(s), ["Team:Dev bad_name"]);
    const titles = ["TODO:Fix", "http://x.test/y", "note:这个", "tam:Dev", "TEAMS:x!", "tm:Dev"];
    const say = async (name: string) => {
      await s.list({ ...a, name }, b, c);
      return (await names(s)).length;
    };
    const listed = [];
    for (const n of titles) if ((await say(n)) > 0) listed.push(n);
    assert.deepEqual(listed, ["tam:Dev", "TEAMS:x!"], "a line here, or a character off; no title");
    await s.list({ ...a, name: "team:评审" }, { ...b, name: "team:system" }, c);
    assert.equal(code(await s.claim("b", 400, "system")), "not_allowed");
    assert.deepEqual(await names(s), ["team:评审 bad_name", "team:system not_allowed"]);
    await s.list({ ...a, name: "team:dev" }, { ...b, name: "team:dev" }, c);
    assert.deepEqual(await names(s), [], "not tried by that name yet");
    ok(await s.claim("a", 200, "dev"));
    assert.equal(code(await s.claim("b", 400, "dev")), "taken");
    assert.deepEqual(await names(s), []);
    ok(await s.from("a", "session.leave"));
    assert.equal(code(await s.claim("a", 200, "dev")), "session_held");
    assert.deepEqual(await names(s), []);
    ok(await s.join("c", "team:qa"));
    await s.list({ ...c, name: "Team:QA" });
    assert.deepEqual(await names(s), [], "it is a seat, whatever its name");
    const seat = await s.from("b", "local.status");
    assert.equal((ok(seat) as Frame)["unclaimed_names"], undefined, "an operator's only");
  });
});

describe("the claimed notice (4.6)", () => {
  // Fails if a session whose name made a line is not told that it is new, with the others, the
  // likeliest first; or one on a line that was there, or the chosen one, is.
  it("a line made by the name", async (t) => {
    const s = await sessionsRig(t);
    const claim = async (id: string, pid: number, line: string) =>
      ok(
        await s.conn.a.request("adapter.claim", {
          ...{ line, seat: "dev", session_id: id, pid, host_env: { CLAUDE_CONFIG_DIR: "" } },
          capabilities: { push: [], confirms: false },
        }),
      );
    await claim("a", 200, "taem");
    assert.match(
      told(s, "taem", "dev").join(),
      /is now seat dev on line taem, a line made just now by that name \(other lines on this computer: team, default, ops\); for how/,
    );
    await claim("b", 400, "team");
    assert.match(told(s, "team", "dev").join(), /is now seat dev on line team; for how/);
    s.store.setCurrentLine("mine");
    await claim("c", 600, "mine");
    assert.match(told(s, "mine", "dev").join(), /is now seat dev on line mine; for how/);
  });

  // Fails if one back in the seat it joined is told as if it were new to it.
  it("back in the seat it joined", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.join("a", "team:dev"));
    await s.only();
    await s.list(s.sessions.a);
    assert.match(told(s, "team", "dev").join(), /this session is again seat dev on line team; /);
  });
});

// Fails if a person is not told why, or what to do; or a name acts on the terminal.
test("what status says of it", () => {
  const u = (name: string, reason: string) =>
    unclaimedNameLine(
      { host: "claude-code", session_id: "a", name, reason } as UnclaimedName,
      "en",
    );
  assert.equal(
    u("Team:Dev", "bad_name"),
    'the claude-code session “Team:Dev” is no seat: a line\'s and a seat\'s name are lowercase letters, digits, "-" and "_"; rename it, to team:dev for example, or have it run batolin join <line>:<name>',
  );
  assert.match(u("team:评审", "bad_name"), /rename it, or have it run/);
  assert.match(u("team:boss", "not_allowed"), /do not allow it \(batolin rules show --line team/);
  assert.match(u("team:dev", "name_taken"), /another computer on the line/);
  assert.match(u("team:dev", "offline"), /no seat yet: .* tried again/);
  assert.match(u("team:dev", "later"), /a reason this command does not know/);
  assert.ok(!u("a\x1b[2J:b", "bad_name").includes("\x1b"));
  assert.deepEqual(unclaimedNames({ unclaimed_names: [{ name: 1 }, null] }), []);
  assert.deepEqual(unclaimedNames({}), []);
});
