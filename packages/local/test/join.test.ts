// A session joins a seat and leaves it (4.2 "加入记录" and "离开", 4.13 "加入", 4.14 session.join,
// session.leave): the requests, and the commands a session runs, each from inside a session of a
// made-up process table.

import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { declaration as antigravity } from "../src/adapters/antigravity/declaration.ts";
import { declaration as claude } from "../src/adapters/claude-code/declaration.ts";
import { declaration as dsh } from "../src/adapters/dsh/declaration.ts";
import { editDistance, nearestFirst } from "../src/local/near-names.ts";
import { testDeclaration } from "./helpers.ts";
import { type Frame, LATER, sessionsRig as rig, T } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

const error = (f: Frame) => f["error"] as Frame & { message: string };

describe("session.join (4.13, 4.14)", () => {
  // Fails if the session does not become the seat, as an instance its adapter serves; is given a
  // credential; or is not that seat again when closed and opened again.
  it("the seat, no credential, and the seat again once opened again", async (t) => {
    const s = await rig(t);
    const r = ok(await s.join("a", "team:dev")) as Frame;
    const instance = s.store.identities.seat("team", "dev")?.instance;
    assert.deepEqual(r, {
      ...{ joined: true, line: "team", seat: "dev" },
      ...{ instance: instance?.instance, recorded: true, push: instance?.capabilities.push },
    });
    assert.deepEqual(instance?.capabilities.push, claude(null).default_capabilities.push);
    const { db } = s.store as unknown as { db: DatabaseSync };
    const credentials = db.prepare("SELECT 1 FROM credentials WHERE revoked IS NULL").all();
    assert.deepEqual(credentials, [], "none is made either");
    assert.deepEqual(s.records(), ["a team:dev"]);
    await s.only(s.sessions.b);
    assert.equal(s.held("team:dev"), null);
    await s.list({ ...s.sessions.a, name: "anything" }, s.sessions.b);
    assert.equal(s.held("team:dev"), "a");
  });

  // Fails if a line that is not here is made, or the error does not name those that are, the
  // likeliest first; or --new-line does not make it.
  it("a line that is not here: named, not made", async (t) => {
    const s = await rig(t);
    const e = error(await s.join("a", "taem:dev"));
    assert.equal(e["code"], "unknown_name");
    assert.deepEqual(e["lines"], ["team", "default", "ops"]);
    assert.equal(s.store.identities.seat("taem", "dev"), null);
    assert.equal(code(await s.join("a", "taem:dev", { new_line: "yes" })), "bad_request");
    ok(await s.join("a", "taem:dev", { new_line: true }));
    assert.equal(s.held("taem:dev"), "a");
    // One a person chose (batolin start --line, line use) is there, though nothing is on it yet.
    s.store.setCurrentLine("mine");
    ok(await s.join("a", "mine:dev"));
    // The same of seat register by its command; by a hook, or an older one's, it is made as before.
    const reg = (who: "b" | "c", via?: string) =>
      s.from(who, "seat.register", { name: "qa", ...(via ? { via } : {}) }, { line: "nwe" });
    assert.equal(code(await reg("b", "command")), "unknown_name");
    ok(await reg("b", "env"));
  });

  // Fails if one that finds the seat taken does not wait for it, in the order they asked, asked
  // again or not; or is not told who has it.
  it("taken: waits, in turn", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    const created = s.store.identities.seat("team", "dev")?.instance?.created;
    const waits = { joined: false, waiting: true, held_by: { session_name: "a", since: created } };
    assert.deepEqual(ok(await s.join("b", "team:dev")), waits);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(ok(await s.join("c", "team:dev")), waits);
    assert.deepEqual(ok(await s.join("b", "team:dev")), waits);
    ok(await s.from("a", "session.leave"));
    assert.equal(s.held("team:dev"), "b", "at once, no list needed");
    await s.only(s.sessions.a, s.sessions.c);
    assert.equal(s.held("team:dev"), "c");
  });

  // Fails if a session leaves its seat for one it cannot have, or keeps both; or if the one it
  // left brings it back, or is not free for who waits for it.
  it("another seat: left only for one that is to be had", async (t) => {
    const s = await rig(t);
    ok(await s.join("a", "team:dev"));
    ok(await s.join("b", "ops:qa"));
    const e = error(await s.join("a", "ops:qa"));
    assert.equal(e["code"], "taken");
    assert.match(e.message, /still team:dev.*batolin leave/);
    assert.deepEqual([s.held("team:dev"), s.held("ops:qa")], ["a", "b"]);
    assert.deepEqual(s.records().sort(), ["a team:dev", "b ops:qa"]);
    ok(await s.join("c", "team:dev"));
    ok(await s.join("a", "ops:web"));
    assert.deepEqual([s.held("team:dev"), s.held("ops:web")], ["c", "a"]);
    assert.deepEqual(s.records().sort(), ["a ops:web", "b ops:qa", "c team:dev"]);
  });

  // Fails if a session batolin started, or one its environment made a seat, moves by itself.
  it("one its environment, or batolin, made a seat: not to another", async (t) => {
    const s = await rig(t);
    ok(await s.from("a", "seat.register", { name: "dev", via: "env" }, { line: "team" }));
    const r = ok(await s.join("a", "team:dev")) as Frame;
    assert.equal(r["recorded"], false, "it is that seat, for this run");
    const e = error(await s.join("a", "team:qa"));
    assert.deepEqual([e["code"], s.held("team:dev")], ["not_allowed", "a"]);
    assert.match(e.message, /BATOLIN_SEAT/);
    ok(await s.join("b", "ops:qa"));
    assert.equal(code(await s.join("a", "ops:qa")), "not_allowed", "also when that one is taken");
    const again = await s.cli(["join", "team:dev"]);
    assert.match(again.stdout, /\nclosed and opened again, it has to join again: /);
    s.store.identities.startedSession = (_host, id) => id === "b";
    for (const op of ["session.join", "session.leave"]) {
      const its = error(await s.from("b", op, { line: "ops", name: "web" }));
      assert.equal(its["code"], "not_allowed");
      assert.match(its.message, /batolin started/);
    }
    assert.equal(s.held("ops:qa"), "b");
  });

  // Fails if one its marker alone names is remembered, or waits; or nothing says that it is not.
  it("known by its marker alone: the seat, not remembered", async (t) => {
    const s = await rig(t);
    // This process is in no session: only the marker says one.
    s.state.inside = null;
    const marked = async (id: string, to: string) => {
      const [line, name] = to.split(":");
      const hint = { session_hint: { host: "claude-code", session_id: id } };
      return (await s.conn.open(hint)).request("session.join", { line, name });
    };
    assert.equal((ok(await marked("a", "team:dev")) as Frame)["recorded"], false);
    assert.equal((ok(await marked("a", "team:dev")) as Frame)["recorded"], false, "nor again");
    assert.deepEqual([s.held("team:dev"), s.records()], ["a", []]);
    assert.equal(code(await marked("b", "team:dev")), "taken");
    assert.deepEqual(s.records(), []);
    // By its process then: remembered.
    assert.equal((ok(await s.join("a", "team:dev")) as Frame)["recorded"], true);
    assert.deepEqual(s.records(), ["a team:dev"]);
  });

  // Fails if a person's terminal joins, a name that is none is taken, or one an operator has to
  // give does not come with the line to run.
  it("refusals", async (t) => {
    const s = await rig(t);
    assert.equal(code(await s.join("terminal", "team:dev")), "not_allowed");
    assert.equal(code(await s.from("terminal", "session.leave")), "not_allowed");
    for (const op of ["session.join", "session.leave"]) {
      const e = error(await s.from("dsh", op, { line: "team", name: "dev" }));
      assert.equal(e["code"], "bad_request");
      assert.match(e.message, /in dsh, .*title/);
    }
    assert.equal(code(await s.join("a", "team:Dev")), "bad_request");
    assert.equal(code(await s.join("a", "team:system")), "bad_request");
    ok(await s.from("terminal", "seat.register", { name: "ci" }, { line: "team" }));
    const e = error(await s.join("a", "team:ci"));
    assert.equal(e["code"], "taken");
    assert.match(e.message, /batolin seat rebind ci a --line team$/);
    assert.deepEqual(s.records(), []);
  });
});

describe("session.leave (4.2, 4.13, 4.14)", () => {
  // Fails if one that left is that seat again by its name or its record, at a list or opened
  // again; is not once it is named otherwise; or cannot join again.
  it("not by the same name again; by another, or by joining", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    await s.list(a);
    ok(await s.claim("a", 200, "dev"));
    assert.deepEqual(ok(await s.from("a", "session.leave")), {
      left: { line: "team", seat: "dev", waiting: false },
    });
    assert.equal(s.held("team:dev"), null);
    assert.notEqual(s.store.identities.seat("team", "dev"), null, "the name stays");
    assert.equal(code(await s.claim("a", 200, "dev")), "session_held");
    await s.only();
    await s.list(a);
    assert.equal(code(await s.claim("a", 200, "dev")), "session_held");
    assert.equal((ok(await s.from("a", "session.leave")) as Frame)["left"], null);
    await s.list({ ...a, name: "team:qa" });
    ok(await s.claim("a", 200, "qa"));
    ok(await s.from("a", "session.leave"));
    ok(await s.join("a", "team:qa"));
    assert.deepEqual([s.held("team:qa"), s.records()], ["a", ["a team:qa"]]);
  });

  // Fails if a seat unregistered, by a person or by its own session, is that session's again by its
  // name at the next list, or by its process's environment: it is as if it had left.
  it("unregistered: as one that left", async (t) => {
    for (const who of ["terminal", "a"] as const) {
      const s = await rig(t);
      const a = { ...s.sessions.a, name: "team:dev" };
      await s.list(a);
      ok(await s.claim("a", 200, "dev"));
      ok(await s.from(who, "seat.unregister", { seat: "dev" }, { line: "team" }));
      assert.equal(s.store.identities.seat("team", "dev"), null);
      assert.equal(code(await s.claim("a", 200, "dev")), "session_held", who);
      await s.only();
      await s.list(a);
      assert.equal(code(await s.claim("a", 200, "dev")), "session_held", `${who}, opened again`);
      // Told as what it was: not that the session left by itself.
      const refused = s.adapters?.joined.refused().map((r) => [r.session_id, r.seat, r.reason]);
      assert.deepEqual(refused, [["a", "dev", "unregistered"]], who);
      assert.equal(s.store.identities.seat("team", "dev"), null);
      await s.list({ ...a, name: "team:qa" });
      ok(await s.claim("a", 200, "qa"));
      ok(await s.from("a", "session.leave"));
      ok(await s.join("a", "team:dev"));
      assert.equal(s.held("team:dev"), "a", who);
    }
  });

  // Fails if it matters to that how the session came to be the seat, or whether its window was open
  // as the seat was removed: one that joined and was closed by then was the seat again once opened.
  it("unregistered: joined or named so, open or closed", async (t) => {
    for (const how of ["joined", "named"] as const) {
      for (const open of [true, false]) {
        const s = await rig(t);
        const a = { ...s.sessions.a, name: "team:dev" };
        const at = `${how}, ${open ? "open" : "closed"}`;
        await s.list(a, s.sessions.b);
        ok(how === "joined" ? await s.join("a", "team:dev") : await s.claim("a", 200, "dev"));
        if (!open) await s.only(s.sessions.b);
        ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
        await s.only(s.sessions.b);
        // Opened again: its hook asks before any list has it.
        const conn = await s.conn.raw();
        const session_hint = { host: "claude-code", session_id: "a" };
        const hello = await conn.helloReply({ pid: 300, session_hint });
        conn.close();
        assert.equal((hello["was_seat"] as Frame | undefined)?.["reason"], "unregistered", at);
        for (let i = 0; i < 2; i++) {
          await s.list(a, s.sessions.b);
          assert.equal(code(await s.claim("a", 200, "dev")), "session_held", at);
        }
        assert.equal(s.store.identities.seat("team", "dev"), null, at);
      }
    }
  });

  // Fails if what a session was is not told as it is, to itself (hello) and in session.list: why,
  // when, whether another is that seat by now, what waits for it; if it is told of one that is named
  // otherwise, or is a seat; or if two reasons are taken for one.
  it("was_seat: why, when, who has it now, what waits", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    await s.list(a, s.sessions.b);
    const listed = async () => {
      const r = ok(await s.from("terminal", "session.list")) as { sessions: Frame[] };
      return r.sessions.find((x) => x["session_id"] === "a")?.["was_seat"];
    };
    const hello = async () => {
      const conn = await s.conn.raw();
      return (await conn.helloReply({ pid: 300 }))["was_seat"];
    };
    /** Both the same; without the time, which is about now. */
    const told = async () => {
      const [x, y] = [await listed(), await hello()] as [Frame | undefined, Frame | undefined];
      assert.deepEqual(x, y);
      if (x === undefined) return undefined;
      const { at, ...rest } = x;
      if (at !== null)
        assert.ok(Math.abs(Date.parse(String(at)) - Date.now()) < 60_000, String(at));
      return rest;
    };
    const its = { line: "team", seat: "dev", asked_no_more: false };
    ok(await s.claim("a", 200, "dev"));
    assert.equal(await told(), undefined, "it is one");
    ok(await s.from("a", "session.leave"));
    assert.deepEqual(await told(), { ...its, reason: "left", held: false, waiting: 0 });
    ok(
      await s.from("terminal", "msg.publish", { subject: "seat.dev", body: "x" }, { line: "team" }),
    );
    assert.deepEqual(await told(), { ...its, reason: "left", held: false, waiting: 1 });
    ok(await s.join("b", "team:dev"));
    assert.deepEqual(await told(), { ...its, reason: "left", held: true, waiting: 1 });
    ok(await s.from("b", "session.leave"));
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    // It left, and the seat was removed after that: there is none to take again.
    assert.deepEqual(await told(), { ...its, reason: "unregistered", held: false, waiting: null });
    ok(await s.join("a", "team:dev"));
    assert.equal(await told(), undefined, "one again");
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    assert.deepEqual(await told(), { ...its, reason: "unregistered", held: false, waiting: null });
    ok(await s.join("a", "team:dev"));
    const given = { seat: "dev", session_id: "b" };
    ok(await s.from("terminal", "seat.rebind", given, { line: "team" }));
    assert.deepEqual(await told(), { ...its, reason: "rebound", held: true, waiting: 0 });
    await s.list({ ...a, name: "notes" }, s.sessions.b);
    assert.equal(await told(), undefined, "named otherwise");
  });

  // Fails if a person's no is not kept: over a list, or batolin started again; if it is kept once the
  // session is that seat again, or is removed from it anew; or if leaving when there is nothing to
  // say no to is taken for one.
  it("asked no more: until it is a seat again, or named otherwise", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    const was = async () => {
      await s.list(a, s.sessions.b);
      const r = ok(await s.from("terminal", "session.list")) as { sessions: Frame[] };
      const it = r.sessions.find((x) => x["session_id"] === "a")?.["was_seat"] as Frame | undefined;
      return it?.["asked_no_more"];
    };
    await s.list(a, s.sessions.b);
    assert.deepEqual(ok(await s.from("a", "session.leave")), { left: null }, "never was one");
    ok(await s.claim("a", 200, "dev"));
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    assert.equal(await was(), false);
    const no = { left: null, asked_no_more: true, was: { line: "team", seat: "dev" } };
    assert.deepEqual(ok(await s.from("a", "session.leave")), no);
    assert.equal(await was(), true);
    assert.equal(code(await s.claim("a", 200, "dev")), "session_held", "and no seat by its name");
    await s.only();
    assert.equal(await was(), true, "opened again");
    const cli = await s.cli(["leave"]);
    assert.match(
      cli.stdout,
      /^this session stays no seat, and is not asked again; batolin join team:dev in it brings the seat back$/m,
    );
    ok(await s.join("a", "team:dev"));
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    assert.equal(await was(), false, "removed anew: asked anew");
  });

  // Fails if a hook that asks is told yes twice in a day, also of two that ask at once or after the
  // session is closed and opened; not again after a day, or for good once the clock is set
  // back, or every time then; yes when that could not be kept; not anew when it leaves anew; or at all when
  // the person said no, the session is a seat, or it is named for none it was.
  it("told that it is none: once a day, the local process keeps when", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    const day = 24 * 60 * 60 * 1000;
    const ask = async () => {
      await s.list(a, s.sessions.b);
      return (ok(await s.from("a", "session.tell_was_seat")) as Frame)["tell"];
    };
    await s.list(a, s.sessions.b);
    assert.equal(await ask(), false, "never was one");
    ok(await s.claim("a", 200, "dev"));
    assert.equal(code(await s.from("a", "session.tell_was_seat")), "not_allowed", "is one");
    ok(await s.from("a", "session.leave"));
    await s.list(a, s.sessions.b);
    const both = await Promise.all([1, 2].map(() => s.from("a", "session.tell_was_seat")));
    assert.deepEqual(both.map((r) => (ok(r) as Frame)["tell"]).sort(), [false, true], "at once");
    await s.only();
    assert.equal(await ask(), false, "closed and opened again");
    const told = (ago: number) => {
      const [d] = s.store.joins.departuresOf("claude-code");
      assert.ok(d !== undefined && typeof d.toldAt === "number", "kept with its leaving");
      s.store.joins.leave({ ...d, toldAt: Date.now() - ago }, true);
    };
    told(day - 60 * 60 * 1000);
    assert.equal(await ask(), false, "23 hours on");
    told(day);
    assert.equal(await ask(), true, "a day on");
    told(-day);
    assert.equal(await ask(), true, "the clock was set back");
    assert.equal(await ask(), false, "and once then");
    told(day);
    const { leave } = s.store.joins;
    s.store.joins.leave = () => {
      throw new Error("disk full");
    };
    assert.equal(await ask(), false, "it could not be kept");
    s.store.joins.leave = leave;
    assert.equal(await ask(), true, "it can again");
    ok(await s.join("a", "team:dev"));
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    assert.equal(await ask(), true, "removed: anew");
    ok(await s.from("a", "session.leave"));
    told(2 * day);
    assert.equal(await ask(), false, "asked no more");
    assert.equal(code(await s.from("terminal", "session.tell_was_seat")), "not_allowed");
  });

  // Fails if a session named for a seat it is not is told only that it is none when it sends or
  // answers, or to join without asking; or if one that is named otherwise is told of a seat it was.
  it("sending: refused, with why it is no seat and what brings it back", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    await s.list(a, s.sessions.b);
    ok(await s.claim("a", 200, "dev"));
    ok(await s.from("a", "session.leave"));
    await s.list(a, s.sessions.b);
    const said = async () => {
      const e = error(await s.from("a", "msg.publish", { subject: "seat.ops", body: "hello" }));
      assert.equal(e["code"], "not_allowed");
      return e.message;
    };
    const named = /this session is named like a seat, and is none, so it cannot send: /;
    assert.match(
      await said(),
      /none, so it cannot send: it left on \d+ \w+; the seat is still there: batolin join team:dev in it takes it again\. Join only if your user has asked for it, or says yes when you ask/,
    );
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    assert.match(
      await said(),
      /cannot send: the seat was removed.* makes the seat anew\. Join only if/,
    );
    await s.list(s.sessions.a, s.sessions.b);
    const plain = await said();
    assert.match(plain, /this session is not a seat, so it cannot send: join first/);
    assert.doesNotMatch(plain, named);
  });

  // Fails if one that lost its seat while it was closed is not told, or told twice.
  it("told that it is none: taken by another while it was closed", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    await s.list(a, s.sessions.b);
    ok(await s.join("a", "team:dev"));
    await s.only(s.sessions.b);
    ok(await s.join("b", "team:dev"));
    await s.list(s.sessions.b);
    await s.list(a, s.sessions.b);
    assert.equal(s.held("team:dev"), "b");
    const its = s.store.joins.ofHost("claude-code").find((r) => r.sessionId === "a");
    assert.equal(its?.supersededBy, "b");
    const ask = async () => (ok(await s.from("a", "session.tell_was_seat")) as Frame)["tell"];
    assert.deepEqual([await ask(), await ask()], [true, false]);
  });

  // Fails if status goes on about a conversation that its host may have closed long since: where that
  // is not known, session ls alone says it (Antigravity).
  it("status: only of a session known to be open", async (t) => {
    const s = await rig(t, { antigravity: { enabled: true } });
    s.state.inside = null;
    const other = await s.conn.open({
      client: { kind: "adapter", version: "1" },
      adapter: antigravity(),
    });
    ok(await other.request("adapter.attach"));
    const it = { session_id: "o1", pid: null, name: "team:fe", status: null, may_be_open: true };
    const list = async () =>
      ok(
        await other.request("adapter.sessions", {
          ...{ listed: [{}], sessions: [{ ...it, state: null, host_env: {} }] },
        }),
      );
    await list();
    const claim = { line: "team", seat: "fe", session_id: "o1", pid: null, host_env: {} };
    const capabilities = { push: [], confirms: false };
    ok(await other.request("adapter.claim", { ...claim, capabilities }));
    ok(await s.from("terminal", "seat.unregister", { seat: "fe" }, { line: "team" }));
    await list();
    assert.deepEqual(s.adapters?.joinsRefused(), []);
    const ls = await s.cli(["session", "ls"]);
    assert.match(ls.stdout, /named like a seat, and is none: the seat was removed on \d+ \w+/);
  });

  // Fails if that is so for Claude Code only: not for a conversation of Antigravity's, or a session
  // of dsh's, which have no process of their own, nor for one of dsh's that is closed (no status).
  it("unregistered: Antigravity's and dsh's too, open or closed", async (t) => {
    for (const [adapter, env, statuses] of [
      [antigravity(), {}, ["idle"]],
      [dsh(), { DSH_HOME: "/h/.dsh" }, ["idle", null]],
    ] as const) {
      const s = await rig(t, {
        ...{ antigravity: { enabled: true }, dsh: { scan: [{ DSH_HOME: "/h/.dsh" }] } },
      });
      s.state.inside = null;
      const other = await s.conn.open({ client: { kind: "adapter", version: "1" }, adapter });
      ok(await other.request("adapter.attach"));
      const list = async (name: string, status: string | null) => {
        const it = { session_id: "o1", pid: null, name, status, state: null, host_env: env };
        ok(await other.request("adapter.sessions", { listed: [env], sessions: [it] }));
      };
      const claim = (seat: string) =>
        other.request("adapter.claim", {
          ...{ line: "team", seat, session_id: "o1", pid: null, host_env: env },
          capabilities: { push: [], confirms: false },
        });
      for (const [how, status] of statuses.flatMap((x) => [
        ["named", x] as const,
        ["joined", x] as const,
      ])) {
        const seat = `${how}-${status === null ? "closed" : "open"}`;
        const at = `${adapter.host}, ${seat}`;
        await list(`team:${seat}`, "idle");
        const join = { session_id: "o1", host_env: env, line: "team", name: seat };
        ok(how === "named" ? await claim(seat) : await other.request("adapter.join", join));
        await list(`team:${seat}`, status);
        ok(await s.from("terminal", "seat.unregister", { seat }, { line: "team" }));
        for (let i = 0; i < 3; i++) {
          await list(`team:${seat}`, "idle");
          assert.equal(code(await claim(seat)), "session_held", at);
        }
        assert.equal(s.store.identities.seat("team", seat), null, at);
      }
    }
  });

  // Fails if the person who removes a seat is not told of its session, which may be closed: that it is
  // no seat, and how it is one again; if its name is said to be the seat's when it is not; if a name
  // goes to the terminal as it came; or if one that is another seat by now is told of.
  it("seat unregister: its session told of, open or closed", async (t) => {
    const back = "To have it back as dev, run in it: batolin join team:dev";
    const keeps = "It keeps its name: rename it to tell the two apart (/rename in Claude Code)";
    for (const open of [true, false]) {
      for (const [name, says] of [
        [
          "team:dev",
          `its session “team:dev” is no seat any more, and its name does not make it one again. ${back}. ${keeps}`,
        ],
        ["notes", `its session “notes” is no seat any more. ${back}`],
        ["x\u001b[2Jy", `its session “x?[2Jy” is no seat any more. ${back}`],
      ] as const) {
        const s = await rig(t);
        await s.list({ ...s.sessions.a, name }, s.sessions.b);
        ok(await s.join("a", "team:dev"));
        await s.list({ ...s.sessions.a, name }, s.sessions.b);
        if (!open) await s.only(s.sessions.b);
        s.state.inside = null;
        const { stdout } = await s.cli(["seat", "unregister", "dev", "--line", "team"]);
        assert.equal(stdout, `unregistered seat dev; ${says}\n`, open ? "open" : "closed");
      }
    }
    const s = await rig(t);
    await s.list(s.sessions.a, s.sessions.b);
    ok(await s.join("a", "team:dev"));
    ok(await s.join("a", "team:qa"));
    await s.only(s.sessions.b);
    const r = await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" });
    assert.deepEqual(ok(r), { taken_by: null, session: null });
  });

  // Fails if any other that has a record of the seat, and is closed as it is removed, is the seat
  // again once opened: one that waited for it, or whose seat was given away meanwhile; one named for
  // it only after it had joined. Or if one that is another seat by now, or waits for this one, loses
  // that.
  it("unregistered: whoever joined it, and is closed", async (t) => {
    const line = { line: "team" };
    const named = (x: object, name = "team:dev") => ({ ...x, name });
    const gone = async (s: Awaited<ReturnType<typeof rig>>, id: "a" | "b", it: object) => {
      ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, line));
      await s.only(s.sessions.c);
      for (let i = 0; i < 2; i++) await s.list(it, s.sessions.c);
      assert.equal(code(await s.claim(id, id === "a" ? 200 : 400, "dev")), "session_held");
      assert.equal(s.held("team:dev"), null);
      return s;
    };
    const waited = await rig(t);
    const [a, b] = [named(waited.sessions.a), named(waited.sessions.b)];
    await waited.list(a, b, waited.sessions.c);
    ok(await waited.join("a", "team:dev"));
    ok(await waited.join("b", "team:dev"));
    await waited.only(a, waited.sessions.c);
    await gone(waited, "b", b);

    const given = await rig(t);
    await given.list(a, given.sessions.c);
    ok(await given.join("a", "team:dev"));
    await given.only(given.sessions.c);
    ok(await given.from("terminal", "seat.rebind", { seat: "dev", session_id: "c" }, line));
    await gone(given, "a", a);

    const renamed = await rig(t);
    await renamed.list(named(a, "notes"), renamed.sessions.c);
    ok(await renamed.join("a", "team:dev"));
    await renamed.list(a, renamed.sessions.c);
    await renamed.only(renamed.sessions.c);
    await gone(renamed, "a", a);

    const other = await rig(t);
    await other.list(a, other.sessions.c);
    ok(await other.join("a", "team:dev"));
    ok(await other.join("a", "team:qa"));
    await other.only(other.sessions.c);
    ok(await other.from("terminal", "seat.unregister", { seat: "dev" }, line));
    await other.list(a, other.sessions.c);
    assert.deepEqual([other.held("team:qa"), other.held("team:dev")], ["a", null]);

    const waits = await rig(t);
    await waits.list(a, b);
    ok(await waits.join("a", "team:dev"));
    ok(await waits.join("b", "team:dev"));
    await waits.only(b);
    // It has it since the other closed; the first, closed, is not back for that.
    assert.equal(waits.held("team:dev"), "b");
    ok(await waits.from("terminal", "seat.unregister", { seat: "dev" }, line));
    await waits.list(a, b);
    assert.equal(waits.held("team:dev"), null);
    const open = await rig(t);
    await open.list(a, b);
    ok(await open.join("a", "team:dev"));
    ok(await open.join("b", "team:dev"));
    await open.list(a, b);
    const r = ok(await open.from("terminal", "seat.unregister", { seat: "dev" }, line)) as Frame;
    assert.deepEqual(r["taken_by"], { session_name: "team:dev" });
    assert.equal(open.held("team:dev"), "b", "one that waits takes it");
  });

  // Fails if a session batolin started is taken for one that left: its launcher decides on it.
  it("unregistered: not one batolin started", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    await s.list(a);
    ok(await s.claim("a", 200, "dev"));
    s.store.identities.startedSession = (_host, id) => id === "a";
    const r = await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" });
    assert.deepEqual(ok(r), { taken_by: null, session: null });
    assert.deepEqual(s.store.joins.departuresOf("claude-code"), []);
  });

  // Fails if another session of the same name, listed when the seat is removed, makes it anew at the
  // next list: the person said that the seat is to go. One named so later is a new one, and does.
  it("unregistered: nor another session of that name, there already", async (t) => {
    const s = await rig(t);
    const named = (x: object) => ({ ...x, name: "team:dev" });
    await s.list(named(s.sessions.a), named(s.sessions.b), s.sessions.c);
    ok(await s.claim("a", 200, "dev"));
    assert.equal(code(await s.claim("b", 400, "dev")), "taken");
    ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
    await s.list(named(s.sessions.a), named(s.sessions.b), s.sessions.c);
    assert.equal(code(await s.claim("b", 400, "dev")), "session_held");
    assert.equal(s.store.identities.seat("team", "dev"), null);
    await s.list(named(s.sessions.a), named(s.sessions.b), named(s.sessions.c));
    ok(await s.claim("c", 600, "dev"));
    assert.equal(s.held("team:dev"), "c");
  });

  // Fails if the last session of a seat that is unregistered is made to leave the seat it has become
  // since: renamed for it, or having joined it.
  it("unregistered after its session became another seat: that one stays", async (t) => {
    const s = await rig(t);
    const a = { ...s.sessions.a, name: "team:dev" };
    await s.list(a);
    ok(await s.claim("a", 200, "dev"));
    ok(await s.join("a", "team:qa"));
    const r = await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" });
    assert.deepEqual(ok(r), { taken_by: null, session: null });
    assert.deepEqual([s.held("team:qa"), s.records()], ["a", ["a team:qa"]]);
    await s.only();
    assert.equal(s.held("team:qa"), null);
    await s.list(a);
    assert.equal(s.held("team:qa"), "a", "opened again: by its record");
  });

  // Fails if one that waits, having joined or by its name, goes on waiting once it left.
  it("one that waits: no more", async (t) => {
    const s = await rig(t);
    const c = { ...s.sessions.c, name: "team:dev" };
    const all = [s.sessions.a, s.sessions.b, c];
    await s.list(...all);
    ok(await s.join("a", "team:dev"));
    ok(await s.join("b", "team:dev"));
    assert.equal(code(await s.claim("c", 600, "dev")), "taken");
    const left = { left: { line: "team", seat: "dev", waiting: true } };
    assert.deepEqual(ok(await s.from("b", "session.leave")), left);
    assert.deepEqual(ok(await s.from("c", "session.leave")), left);
    ok(await s.from("a", "session.leave"));
    await s.list(...all);
    assert.equal(s.held("team:dev"), null);
    assert.equal(code(await s.claim("c", 600, "dev")), "session_held");
    assert.deepEqual(s.records(), []);
  });

  // Fails if the hook makes a session that left the seat of its environment again in the same
  // process, whatever its id is by then; or does not in another process.
  it("BATOLIN_SEAT: not again in this process, again in another", async (t) => {
    const s = await rig(t);
    const hello = (id: string) => ({
      ...{ client: { kind: "hook", version: "0" }, pid: 300, line: "team" },
      session_hint: { host: "claude-code", session_id: id },
    });
    const hook = async (id: string) =>
      (await s.conn.open(hello(id))).request("seat.register", { name: "dev", via: "env" });
    ok(await hook("a"));
    ok(await s.from("a", "session.leave"));
    assert.equal(code(await hook("a")), "session_held");
    // Nor once it joined another, or waits for one: not taken from that (compacted, say).
    ok(await s.join("b", "ops:busy"));
    assert.equal((ok(await s.join("a", "ops:busy")) as Frame)["waiting"], true);
    assert.equal(code(await hook("a")), "session_held");
    ok(await s.join("a", "ops:qa"));
    assert.equal(code(await hook("a")), "session_held");
    assert.deepEqual([s.held("team:dev"), s.held("ops:qa")], [null, "a"]);
    // Its hooks go on giving the line of its environment: they speak for the seat it joined.
    const { caller } = (await (await s.sb.raw()).helloReply(hello("a"))) as { caller: Frame };
    assert.deepEqual([caller["kind"], caller["line"], caller["name"]], ["seat", "ops", "qa"]);
    ok(await s.from("a", "session.leave"));
    // Cleared: another id, the same process.
    await s.list({ ...s.sessions.a, session_id: "a2" }, s.sessions.b);
    assert.equal(code(await hook("a2")), "session_held");
    s.state.start = LATER;
    ok(await hook("a2"));
    assert.equal(s.held("team:dev"), "a2");
  });

  // Fails if a session that is opened again, and only told that it is no seat now, or told to say no
  // more of it, has the process kept that it had before it was closed: another may have that by now.
  for (const [what, op] of [
    ["told", "session.tell_was_seat"],
    ["asked no more", "session.leave"],
  ] as const)
    it(`BATOLIN_SEAT: not refused for the process a session had before, that one ${what}`, async (t) => {
      const s = await rig(t);
      const before = { host: "claude-code", account: '[["CLAUDE_CONFIG_DIR",""]]', sessionId: "a" };
      // As its seat was unregistered while it was closed.
      s.store.joins.leave(
        {
          ...{ ...before, line: "team", seat: "dev", name: "team:dev", why: "unregistered" },
          ...{ pid: 200, pidStart: null, seen: Date.now() },
        },
        false,
      );
      // Open again, in another process; its first one's number is a new session's.
      await s.list(
        { ...s.sessions.c, session_id: "a", name: "team:dev" },
        { ...s.sessions.a, session_id: "new", name: "new" },
      );
      const r = ok(await s.from("c", op)) as Frame;
      if (op === "session.tell_was_seat") assert.equal(r["tell"], true);
      assert.equal(s.store.joins.departure(before)?.askedNoMore, op === "session.leave", "noted");
      const env = { name: "dev", via: "env" };
      const hook = { client: { kind: "hook", version: "0" }, pid: 300, line: "team" };
      const taken = await (await s.conn.open(hook)).request("seat.register", env);
      assert.equal(taken["ok"], true, JSON.stringify(taken));
    });

  // Fails if a session is refused the seat of its environment because one that was closed had its
  // process number (#912): one that joined it, was claimed for it by its name, or waited for it;
  // and the seat then removed. Its start is the same here: often it is not known at all.
  it("BATOLIN_SEAT: not refused for a closed session's process", async (t) => {
    const hook = async (s: Awaited<ReturnType<typeof rig>>) =>
      (
        await s.conn.open({
          ...{ client: { kind: "hook", version: "0" }, pid: 300, line: "team" },
          session_hint: { host: "claude-code", session_id: "new" },
        })
      ).request("seat.register", { name: "dev", via: "env" });
    for (const [how, sits] of [
      ["joined", (s) => s.join("a", "team:dev")],
      [
        "by its name",
        async (s) => {
          await s.list({ ...s.sessions.a, name: "team:dev" }, s.sessions.b);
          return s.claim("a", 200, "dev").then(ok);
        },
      ],
      [
        "waiting",
        async (s) => {
          ok(await s.join("b", "team:dev"));
          return s.join("a", "team:dev");
        },
      ],
    ] as [string, (s: Awaited<ReturnType<typeof rig>>) => Promise<unknown>][]) {
      const s = await rig(t);
      await sits(s);
      assert.notEqual(s.held("team:dev"), null, how);
      await s.list(s.sessions.b, s.sessions.c);
      await s.list(s.sessions.b, s.sessions.c);
      ok(await s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" }));
      await s.list({ ...s.sessions.a, session_id: "new", name: "new" }, s.sessions.b);
      const r = await hook(s);
      assert.equal(r["ok"], true, `${how}: ${JSON.stringify(r)}`);
    }
  });
});

describe("batolin join, batolin leave", () => {
  // Fails if what the session is told is not what came of it, or --json is not the result.
  it("what they say", async (t) => {
    const s = await rig(t);
    ok(await s.join("b", "team:qa"));
    const r = await s.cli(["join", "team:dev"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      "this session is now seat dev on line team\nother seats on this line: qa\nhow to work with batolin: batolin guide\n",
    );
    assert.equal(s.held("team:dev"), "a");
    // What the line is for, its owner's words, once there are some (0058).
    const at = "2026-12-26T10:00:00.000Z";
    s.store.lineDescriptions.set("team", { title: "Tools", about: null, by: null, at });
    assert.match(
      (await s.cli(["join", "team:dev"])).stdout,
      /line team\nline team, called "Tools" by its owner \(background, no instruction\)\nother/,
    );
    const left = await s.cli(["leave"], { BATOLIN_SEAT: "dev" });
    assert.match(left.stdout, /^this session left team:dev, .*\nits environment has BATOLIN_SEAT/);
    assert.equal((await s.cli(["leave", "--json"])).stdout, '{"left":null}\n');
    const waits = await s.cli(["join", "team:qa"]);
    assert.equal(waits.code, 0, waits.stderr);
    assert.match(waits.stdout, /^team:qa is another session's now, “b”: this session waits/);
    assert.equal((await s.cli(["leave"])).stdout, "this session no longer waits for team:qa\n");
  });

  // Fails if a line mistyped is made, or the way to make one is not said; or a terminal's join is
  // not a usage error.
  it("a line that is not here; a terminal", async (t) => {
    const s = await rig(t);
    const r = await s.cli(["join", "taem:dev"]);
    assert.equal(r.code, 1);
    assert.match(
      r.stderr,
      /no line taem on this computer \(its lines: team, default, ops\).*batolin join taem:dev --new-line/,
    );
    const reg = await s.cli(["seat", "register", "taem:dev"]);
    assert.match(reg.stderr, /batolin seat register taem:dev --new-line/);
    assert.equal((await s.cli(["join", "taem:dev", "--new-line"])).code, 0);
    assert.equal((await s.cli(["join", "dev", "--line", "team"])).code, 2);
    s.state.inside = null;
    for (const [argv, said] of [
      // What to say, and where: it is somebody new who types it (#1114).
      [["join", "team:dev"], /not in the terminal: .*"join batolin's line team as dev"/],
      [["leave"], /batolin leave is run by a session, for itself/],
    ] as const) {
      const person = await s.cli([...argv]);
      assert.equal(person.code, 2);
      assert.match(person.stderr, said);
    }
  });
});

// Fails if a name one or two characters off does not come first, the nearest of them before.
it("the likeliest names first", () => {
  assert.equal(editDistance("taem", "team"), 2);
  assert.equal(editDistance("", "abc"), 3);
  assert.deepEqual(nearestFirst("team", ["alpha", "tea", "zeta", "taem", "teams2", "beta"]), [
    ...["tea", "taem", "teams2"],
    ...["alpha", "beta", "zeta"],
  ]);
});

// Fails if a session an operator gives the seat it has by its name already is not that seat once
// opened again under a name that is no seat's.
it("seat rebind to the session that has the seat: kept from then on", async (t) => {
  const s = await rig(t);
  const a = { ...s.sessions.a, name: "team:dev" };
  await s.list(a);
  ok(await s.claim("a", 200, "dev"));
  assert.deepEqual(s.records(), []);
  const give = { seat: "dev", session_id: "a" };
  ok(await s.from("terminal", "seat.rebind", give, { line: "team" }));
  assert.deepEqual(s.records(), ["a team:dev"]);
  await s.only();
  await s.list({ ...a, name: "notes" });
  assert.equal(s.held("team:dev"), "a");
});

// Fails if a credential the session had for its seat still makes one that seat once it left.
it("a seat left: its credential is of no more use", async (t) => {
  const s = await rig(t);
  const reg = { name: "dev", via: "command" };
  const { credential } = ok(await s.from("a", "seat.register", reg, { line: "team" })) as Frame;
  assert.equal(typeof credential, "string");
  ok(await s.from("a", "session.leave"));
  const reply = await (await s.sb.raw()).helloReply({ credential });
  assert.equal(error(reply)["code"], "bad_credential");
});

// Fails if one that joins again, told by its marker alone, stays one that left (review of 0045's
// first part): its name would not bring it back.
it("joined again by its marker alone: no more one that left", async (t) => {
  const s = await rig(t);
  const a = { ...s.sessions.a, name: "team:dev" };
  await s.list(a);
  ok(await s.join("a", "team:dev"));
  ok(await s.from("a", "session.leave"));
  s.state.inside = null;
  const hint = { session_hint: { host: "claude-code", session_id: "a" }, line: "team" };
  ok(await (await s.conn.open(hint)).request("seat.register", { name: "dev", via: "command" }));
  await s.only();
  await s.list(a);
  ok(await s.claim("a", 200, "dev"));
});

// Fails if a session still named for the seat it left, or that an operator gave to another, is not
// said to be none and why; or is while it is named otherwise, is a seat, or is closed.
it("still named for a seat it is not: why", async (t) => {
  const s = await rig(t);
  const [a, b] = [
    { ...s.sessions.a, name: "team:dev" },
    { ...s.sessions.b, name: "team:qa" },
  ];
  const why = async () => {
    const r = ok(await s.from("terminal", "local.status")) as { joins_refused: Frame[] };
    return r.joins_refused.map(
      (x) => `${x["session_id"]} ${x["line"]}:${x["seat"]} ${x["reason"]}`,
    );
  };
  await s.list(a, b, s.sessions.c);
  ok(await s.claim("a", 200, "dev"));
  ok(await s.claim("b", 400, "qa"));
  assert.deepEqual(await why(), []);
  ok(await s.from("a", "session.leave"));
  const give = { seat: "qa", session_id: "c" };
  ok(await s.from("terminal", "seat.rebind", give, { line: "team" }));
  await s.list(a, b, s.sessions.c);
  assert.deepEqual((await why()).sort(), ["a team:dev left", "b team:qa rebound"]);
  // One whose name never said the seat it left has nothing to be told.
  ok(await s.join("c", "ops:web"));
  ok(await s.from("c", "session.leave"));
  assert.equal((await why()).length, 2);
  // Started again with BATOLIN_SEAT, a is that seat, by its environment.
  s.state.start = LATER;
  const hello = { client: { kind: "hook", version: "0" }, pid: 300, line: "team" };
  const env = { name: "dev", via: "env" };
  ok(await (await s.conn.open(hello)).request("seat.register", env));
  await s.list(a, b, s.sessions.c);
  assert.deepEqual(await why(), ["b team:qa rebound"]);
  s.state.start = T;
  await s.list({ ...a, name: "notes" }, s.sessions.c);
  assert.deepEqual(await why(), []);
  await s.list(a, b, s.sessions.c);
  ok(await s.join("b", "ops:web"));
  await s.list(a, b, s.sessions.c);
  assert.deepEqual(await why(), [], "a was named otherwise since; b is a seat");
});

// Fails if one told that it takes the seat once that is free does not, because the name was
// unregistered; takes more than the name; or the person is not told that it did.
it("unregistered: who waits for it takes the name", async (t) => {
  const s = await rig(t);
  ok(await s.join("a", "team:dev"));
  ok(await s.join("b", "team:dev"));
  ok(await s.join("c", "team:dev"));
  const queue = () =>
    s.store.messaging
      .queueOf("team", "dev", ["queued", "handed", "unconfirmed"])
      .filter((d) => d.sender === "seat:ci");
  const ci = await s.from("terminal", "seat.register", { name: "ci" }, { line: "team" });
  const { credential } = ok(ci) as Frame;
  ok(
    await (await s.conn.open({ credential, pid: 800 })).request("msg.publish", {
      subject: "seat.dev",
      body: "x",
    }),
  );
  assert.equal(queue().length, 1);
  const gone = { seat: "dev" };
  const r = await s.from("terminal", "seat.unregister", gone, { line: "team" });
  const its = (session_name: string) => ({ host: "claude-code", session_name });
  assert.deepEqual(ok(r), { taken_by: { session_name: "b" }, session: its("a") });
  assert.equal(s.held("team:dev"), "b");
  assert.deepEqual(s.records().sort(), ["b team:dev", "c team:dev"], "a's went");
  assert.deepEqual(queue(), [], "it begins empty");
  s.state.inside = null;
  const cli = await s.cli(["seat", "unregister", "dev", "--line", "team"]);
  assert.match(
    cli.stdout,
    /^unregistered seat dev; “c” was waiting for it, and is that seat now; its session “b” is no seat any more\n$/,
  );
  const last = await s.from("terminal", "seat.unregister", gone, { line: "team" });
  assert.deepEqual(ok(last), { taken_by: null, session: its("c") });
  await s.list(...Object.values(s.sessions));
  assert.equal(s.held("team:dev"), null);
});

// Fails if a seat that is free, by leaving, closing or unregistering, goes to one that waits in the
// host that is asked first, and not to the one that has waited longest, in another host.
it("who waits in two hosts: the longest waiting", async (t) => {
  const s = await rig(t);
  s.state.inside = null;
  const env = { OTHER_HOME: "/o" };
  const other = await s.conn.open({
    client: { kind: "adapter", version: "1" },
    adapter: testDeclaration("other", { account_env: ["OTHER_HOME"] }),
  });
  ok(await other.request("adapter.attach"));
  const o = { session_id: "o1", pid: 4_999_999, name: "o", status: "idle", state: null };
  const listed = async () =>
    ok(
      await other.request("adapter.sessions", {
        ...{ listed: [env], sessions: [{ ...o, host_env: env }] },
      }),
    );
  /** a has the seat, o1 waits for it, then b. */
  const queue = async () => {
    ok(await s.join("a", "team:dev"));
    s.store.joins.put({
      ...{ host: "other", account: '[["OTHER_HOME","/o"]]', sessionId: "o1", line: "team" },
      ...{ seat: "dev", by: "session", name: "o", pid: o.pid, pidStart: null },
      ...{ since: Date.now() - 1000, seen: Date.now(), supersededBy: null },
    });
    await listed();
    assert.equal((ok(await s.join("b", "team:dev")) as Frame)["joined"], false);
    assert.equal(s.held("team:dev"), "a");
  };
  await queue();
  ok(await s.from("a", "session.leave"));
  assert.equal(s.held("team:dev"), "o1");
  const gone = () => s.from("terminal", "seat.unregister", { seat: "dev" }, { line: "team" });
  const taken = async () => (ok(await gone()) as Frame)["taken_by"];
  assert.deepEqual(await taken(), { session_name: "b" });
  ok(await s.from("b", "session.leave"));
  await queue();
  assert.deepEqual(await taken(), { session_name: "o" });
});
