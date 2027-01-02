// Taking part without renaming a session (4.2, 4.13 "加入"; #1233): where this version made the
// store, a session's name makes it no seat; it joins one by a name it chooses itself, on the line
// batolin takes for it. A computer that had batolin before goes on as it was.

import assert from "node:assert/strict";
import { join as path } from "node:path";
import { describe, it } from "node:test";
import { Store } from "../src/local/store/store.ts";
import { Sandbox, seatsByName } from "./helpers.ts";
import { type Frame, sessionsRig } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

const NEW = { newly: true };
const message = (f: Frame) => String((f["error"] as Frame)["message"]);

describe("a session's name, on a computer where batolin is new (4.2)", () => {
  // Fails if a store of an earlier version, or one marked by none, counts as new; or a new one
  // forgets that it is when it is opened again.
  it("by the store: one made now, not one there was", (t) => {
    const file = path(new Sandbox(t).home, "local.db");
    const made = Store.open(file);
    assert.equal(made.byName(), false);
    made.close();
    const again = Store.open(file);
    assert.equal(again.byName(), false);
    // As an earlier version left it: with no such mark.
    seatsByName(again);
    again.close();
    const earlier = Store.open(file);
    assert.equal(earlier.byName(), true);
    earlier.close();
  });

  // Fails if the name makes a seat; status is given something to mend for it, or a mismatch; or it
  // cannot be told from a session named otherwise. And if one that joined is not its seat again.
  it("makes no seat, and nothing is wrong with it", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const named = { ...s.sessions.a, name: "team:dev" };
    await s.list(named, { ...s.sessions.b, name: "todo:fix" });
    assert.equal(code(await s.claim("a", 200, "dev")), "not_allowed");
    assert.equal(s.held("team:dev"), null);
    assert.deepEqual(s.adapters?.unclaimedNames(), [
      { host: "claude-code", session_id: "a", name: "team:dev", reason: "not_by_name" },
    ]);
    ok(await s.join("a", "team:other"));
    await s.list(named);
    assert.equal(s.adapters?.nameMismatch("team", "other"), null);
    await s.only(s.sessions.b);
    assert.equal(s.held("team:other"), null);
    await s.list(named);
    assert.equal(s.held("team:other"), "a");
  });

  // Fails if config.json's word does not come first, either way.
  it("claim in config.json comes first", async (t) => {
    const on = await sessionsRig(t, { "claude-code": { claim: "named" } }, NEW);
    ok(await on.claim("a", 200, "dev"));
    assert.equal(on.held("team:dev"), "a");
    const off = await sessionsRig(t, { "claude-code": { claim: "launched" } });
    assert.equal(code(await off.claim("a", 200, "dev")), "not_allowed");
  });

  // Fails if a session batolin started, opened again by its person, is not its seat any more: what
  // is sent there would wait while it is open. Or if doctor has it join; if joining takes it to
  // another seat; if its name moves it; or if it, or another, is a seat it was not started for.
  it("one batolin started, opened again: the seat it was started for", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const { identities } = s.store;
    const { launch } = identities.issueLaunchCredential("team", "dev", null);
    identities.bindStarted(launch, { host: "claude-code", sessionId: "a", pid: 200 });
    const seq = identities.seat("team", "dev")?.instance?.seq as number;
    identities.endInstance(seq);
    assert.equal(s.held("team:dev"), null);

    const named = { ...s.sessions.a, name: "team:dev" };
    const other = { ...s.sessions.b, name: "team:dev" };
    await s.list(named, other);
    assert.deepEqual(
      s.adapters?.unclaimedNames().filter((n) => n.reason === "not_by_name"),
      [{ host: "claude-code", session_id: "b", name: "team:dev", reason: "not_by_name" }],
    );
    assert.equal(code(await s.claim("b", 400, "dev")), "not_allowed");
    assert.equal(code(await s.claim("a", 200, "web")), "not_allowed");
    // Not claimed yet, and told to take part: the same seat, by whatever name.
    const r = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
    assert.deepEqual([r["line"], r["seat"], r["kept"]], ["team", "dev", true]);
    await s.only(s.sessions.b);
    await s.list(named);
    ok(await s.claim("a", 200, "dev"));
    assert.equal(s.held("team:dev"), "a");
    await s.list({ ...named, name: "team:web" });
    assert.deepEqual([s.held("team:dev"), s.held("team:web")], ["a", null]);
    assert.equal(s.adapters?.nameMismatch("team", "dev"), null);
    // The seat removed: not back by the name it still has, nor by taking part with another.
    await s.list(named);
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    assert.equal(code(await s.claim("a", 200, "dev")), "not_allowed");
    const anew = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
    assert.deepEqual([anew["line"], anew["seat"], anew["kept"]], ["default", "shop", undefined]);
  });

  // Fails if doctor does not say why the name did nothing, or status speaks of it.
  it("doctor says it once, status does not", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    await s.list({ ...s.sessions.a, name: "team:dev" });
    s.state.inside = null;
    const doctor = JSON.parse((await s.cli(["doctor", "--json"])).stdout) as {
      checks: { code: string; level: string; message: string }[];
    };
    const said = doctor.checks.filter((c) => c.code === "not_by_name");
    assert.deepEqual(
      said.map((c) => [c.level, c.message.includes("team:dev")]),
      [["info", true]],
    );
    assert.doesNotMatch((await s.cli(["status", "--line", "team"])).stdout, /team:dev/);
  });
});

describe("session.join with a name alone (4.13 加入, 4.14)", () => {
  // Fails if the line is not the current one, or default where there is none; or the reply does not
  // say by what it was taken, and what the session is to write.
  it("the line is taken for it", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const first = ok(await s.from("a", "session.join", { name: "shop" })) as Frame;
    assert.deepEqual(
      [first["line"], first["seat"], first["line_by"], first["to_describe"]],
      ["default", "shop", "default", ["title", "about"]],
    );
    s.store.setCurrentLine("team");
    const second = ok(await s.from("b", "session.join", { name: "docs" })) as Frame;
    assert.deepEqual([second["line"], second["line_by"]], ["team", "current"]);
    assert.deepEqual(s.records().sort(), ["a default:shop", "b team:docs"]);
    // A new line is named, also by one that is a seat.
    assert.equal(
      code(await s.from("a", "session.join", { name: "x", new_line: true })),
      "bad_request",
    );
    assert.equal(
      code(await s.from("c", "session.join", { name: "x", new_line: true })),
      "bad_request",
    );
  });

  // Fails if a name of its own choice takes a seat somebody has: open, closed, or left; or waits
  // for it. Named by the person, it does as before.
  it("a name there is already: refused, neither waited for nor taken", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    ok(await s.join("a", "default:shop"));
    const open = await s.from("b", "session.join", { name: "shop" });
    assert.equal(code(open), "taken");
    assert.match(message(open), /choose another name/);
    await s.only(s.sessions.b);
    assert.equal(s.held("default:shop"), null);
    assert.equal(code(await s.from("b", "session.join", { name: "shop" })), "taken");
    assert.deepEqual(s.records(), ["a default:shop"]);
    // Its own, which it left, it may have again.
    await s.list(s.sessions.a, s.sessions.b);
    ok(await s.from("a", "session.leave"));
    assert.equal(code(await s.from("b", "session.join", { name: "shop" })), "taken");
    ok(await s.from("a", "session.join", { name: "shop" }));
    // One declared, whose session is still to come.
    const { policy } = s.adapters as unknown as { policy: { isDeclared: unknown } };
    policy.isDeclared = (line: string, seat: string) => line === "default" && seat === "nightly";
    const declared = await s.from("b", "session.join", { name: "nightly" });
    assert.equal(code(declared), "taken");
    assert.match(message(declared), /choose another name/);
    assert.equal(s.store.identities.seat("default", "nightly"), null);
  });

  // Fails if a session is asked to write what its seat is for where that goes to a hub which is not
  // known to be this computer's own.
  it("on somebody else's hub: not asked to describe itself", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const join = () => s.from("a", "session.join", { name: "shop" });
    assert.deepEqual((ok(await join()) as Frame)["to_describe"], ["title", "about"]);
    const { cloudLines } = s.store;
    const { isJoined, ownerDeviceOn } = cloudLines;
    t.after(() => {
      Object.assign(cloudLines, { isJoined, ownerDeviceOn });
    });
    cloudLines.isJoined = () => true;
    cloudLines.ownerDeviceOn = () => "another-device";
    assert.deepEqual((ok(await join()) as Frame)["to_describe"], []);
  });

  // Fails if a seat with management rights is had by asking for it this way, or the refusal tells
  // the session how it would be given it.
  it("a name with management rights: refused as ever", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const { policy } = s.adapters as unknown as { policy: { hasAdmin: unknown } };
    const { hasAdmin } = policy;
    policy.hasAdmin = (line: string, seat: string) => line === "default" && seat === "orch";
    t.after(() => {
      policy.hasAdmin = hasAdmin;
    });
    const r = await s.from("a", "session.join", { name: "orch" });
    assert.equal(code(r), "not_allowed");
    assert.doesNotMatch(message(r), /rebind/);
    assert.equal(s.held("default:orch"), null);
  });

  // Fails if a session that is a seat by its name is moved, or goes on leaving with its name.
  it("one that is a seat by its name: stays that seat, as one that joined", async (t) => {
    const s = await sessionsRig(t);
    ok(await s.claim("a", 200, "dev"));
    const r = ok(await s.from("a", "session.join", { name: "anything" })) as Frame;
    assert.deepEqual(
      [r["line"], r["seat"], r["kept"], r["recorded"], r["line_by"]],
      ["team", "dev", true, true, undefined],
    );
    await s.list({ ...s.sessions.a, name: "fix the login" });
    assert.equal(s.held("team:dev"), "a");
    assert.deepEqual(s.records(), ["a team:dev"]);
  });

  // Fails if a session with other people on the line is put there unasked.
  it("a line with other users on it: only when named", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const { cloudLines } = s.store;
    const { get, isJoined } = cloudLines;
    t.after(() => {
      Object.assign(cloudLines, { get, isJoined });
    });
    const line = { view: "owner", owner: "lan:ann", collaborators: [{ user: "lan:bo" }] };
    cloudLines.get = ((l: string) => (l === "default" ? line : null)) as unknown as typeof get;
    const r = await s.from("a", "session.join", { name: "shop" });
    assert.equal(code(r), "not_allowed");
    assert.match(message(r), /ask your user/);
    assert.equal(s.store.identities.seat("default", "shop"), null);
    // Taken part in, and not known yet who else does.
    cloudLines.get = (() => null) as typeof get;
    cloudLines.isJoined = () => true;
    const unknown = await s.from("a", "session.join", { name: "shop" });
    assert.equal(code(unknown), "not_allowed");
    assert.match(message(unknown), /other people take part in line default, or may: ask your user/);
  });

  // Fails if the command does not tell the session what to write and to tell its user.
  it("batolin join <name>: what it chose, what is still to be written", async (t) => {
    const s = await sessionsRig(t, {}, NEW);
    const r = await s.cli(["join", "shop"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /this session is now seat shop on line default/);
    assert.match(r.stdout, /batolin seat describe --name/);
    assert.match(r.stdout, /tell your user in one sentence/);
    assert.equal((await s.cli(["join", "x", "--new-line"])).code, 2);
    const again = await s.cli(["join", "other"]);
    assert.match(again.stdout, /this session is now seat shop on line default/);
    assert.match(again.stdout, /was that seat already/);
  });
});
