// A dsh session joins and leaves a seat through its adapter (4.11 "dsh", 4.14 adapter.join and
// adapter.leave), and takes the seat of a session closed for long (4.2 "接手一个关着的会话的席位").

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { declaration as dsh } from "../src/adapters/dsh/declaration.ts";
import type { CommandContext } from "../src/cli/command.ts";
import { join as joinCommand } from "../src/cli/commands/join.ts";
import type { Adapters } from "../src/local/adapters.ts";
import { type Away, ClosedHolders } from "../src/local/closed-holders.ts";
import { localParts } from "../src/local/process.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox } from "./helpers.ts";
import { clearLine } from "./sessions-rig.ts";
import { code, ok } from "./world.ts";

// Times in sentences are this computer's (4.13).
process.env["TZ"] = "UTC";

type Frame = Record<string, unknown>;
const ENV = { DSH_HOME: "/work" };

async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "team"), { recursive: true, mode: 0o700 });
  const config = { version: 1, adapters: { dsh: { scan: [ENV] } } };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  const local = inProcessWithStore(t, sb, (store) => localParts(sb.paths, store, () => {}));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Frame) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  const adapter = async () => {
    const conn = await open({
      client: { kind: "adapter", version: "1" },
      adapter: dsh(),
    });
    ok(await conn.request("adapter.attach"));
    return conn;
  };
  const a = { conn: await adapter() };
  /** Its sessions: open with a title (null: none told), or closed. */
  const session = (id: string, name: string | null | "closed", more: Frame = {}) => ({
    ...{ session_id: id, pid: null, name: name === "closed" ? null : name },
    ...{ status: name === "closed" ? null : "idle", state: null, host_env: ENV, ...more },
  });
  const list = async (...sessions: object[]) =>
    ok(await a.conn.request("adapter.sessions", { listed: [ENV], sessions })) as {
      not_seats: Frame[];
    };
  const ask = (op: "join" | "leave", id: string, to = "team:dev", more: Frame = {}) => {
    const [line, name] = to.split(":");
    const params = { session_id: id, host_env: ENV, ...(op === "join" ? { line, name } : {}) };
    return a.conn.request(`adapter.${op}`, { ...params, ...more });
  };
  const held = (to: string) => {
    const [line, seat] = to.split(":") as [string, string];
    const i = store.identities.seat(line, seat)?.instance ?? null;
    return i === null || i.ended !== null ? null : i.sessionId;
  };
  const closed = (local.adapters as unknown as { closed: ClosedHolders }).closed;
  const settle = (ms: number) => {
    (local.adapters as Adapters).settleMs = ms;
  };
  const refused = () => local.adapters?.joined.refused().map((r) => [r.session_id, r.reason]);
  /** `line` removed: its sessions noted, then all of it cleared (batolin line remove's steps). */
  const removed = (line: string) => {
    local.lineGone?.note(line);
    clearLine(store, line);
  };
  return {
    sb,
    store,
    open,
    adapter,
    a,
    session,
    list,
    ask,
    held,
    closed,
    settle,
    refused,
    removed,
  };
}

describe("adapter.join, adapter.leave", () => {
  // Fails if a session does not join or leave through its adapter as by itself, the adapter's
  // connection is let go for it, or it is not that seat again after its adapter was away.
  it("as the session itself", async (t) => {
    const s = await rig(t);
    const all = [s.session("a", null), s.session("b", "notes")];
    await s.list(...all);
    const r = ok(await s.ask("join", "a")) as Frame;
    const instance = s.store.identities.seat("team", "dev")?.instance;
    assert.deepEqual(r, {
      ...{ joined: true, line: "team", seat: "dev", instance: instance?.instance },
      ...{ recorded: true, push: ["turn", "passive"], seats: [], seats_more: 0 },
    });
    assert.equal(s.held("team:dev"), "a");
    const waits = ok(await s.ask("join", "b")) as Frame;
    assert.deepEqual([waits["joined"], waits["waiting"]], [false, true]);
    assert.deepEqual((await s.list(...all)).not_seats, [
      {
        ...{ host: "dsh", session_id: "b", name: "notes", line: "team", seat: "dev" },
        reason: "waiting",
      },
    ]);
    ok(await s.ask("join", "a", "team:qa"));
    assert.deepEqual([s.held("team:qa"), s.held("team:dev")], ["a", "b"]);
    assert.deepEqual((ok(await s.ask("join", "b")) as Frame)["seats"], ["qa"]);
    const person = await s.open({ line: "team" });
    for (let i = 0; i < 21; i++) {
      ok(await person.request("seat.register", { name: `x${String(i).padStart(2, "0")}` }));
    }
    const many = ok(await s.ask("join", "b")) as { seats: string[]; seats_more: number };
    assert.deepEqual([many.seats.length, many.seats_more], [20, 2]);
    assert.deepEqual(ok(await s.ask("leave", "b")), {
      left: { line: "team", seat: "dev", waiting: false },
    });
    assert.equal(s.held("team:dev"), null);
    s.a.conn.close();
    await new Promise((x) => setTimeout(x, 50));
    s.a.conn = await s.adapter();
    await s.list(...all);
    assert.equal(s.held("team:qa"), "a");
  });

  // Fails if an adapter joins for a session it does not list as open, under another account, one
  // batolin started or its environment declared; or if anyone but an adapter asks.
  it("not for any other", async (t) => {
    const s = await rig(t);
    await s.list(s.session("a", null), s.session("shut", "closed"));
    for (const [id, more] of [
      ["nobody", {}],
      ["shut", {}],
      ["a", { host_env: { DSH_HOME: "/other" } }],
      ["a", { host_env: null }],
    ] as const) {
      for (const op of ["join", "leave"] as const) {
        assert.equal(code(await s.ask(op, id, "team:dev", more)), "not_allowed", `${op} ${id}`);
      }
    }
    const person = await s.open({});
    const params = { session_id: "a", host_env: ENV, line: "team", name: "dev" };
    assert.equal(code(await person.request("adapter.join", params)), "not_allowed");
    const started = s.store.identities.startedSession.bind(s.store.identities);
    s.store.identities.startedSession = (h, id) => id === "a" || started(h, id);
    assert.equal(code(await s.ask("join", "a")), "not_allowed");
    assert.equal(s.held("team:dev"), null);
    assert.equal(code(await s.ask("join", "a", "nowhere:dev")), "not_allowed");
    s.store.identities.startedSession = started;
    assert.equal(code(await s.ask("join", "a", "nowhere:dev")), "unknown_name");
  });
});

describe("adapter.line_gone", () => {
  // Fails if a dsh session whose line was removed is not told so, by its adapter, once; if it is
  // for a session of another account, one that is a seat, or one nothing was removed under.
  it("the line removed under the session, once", async (t) => {
    const s = await rig(t);
    await s.list(s.session("a", null), s.session("b", null), s.session("c", null));
    ok(await s.ask("join", "a"));
    ok(await s.ask("join", "b", "default:qa"));
    s.removed("team");
    const gone = (id: string, env: Frame = ENV) =>
      s.a.conn.request("adapter.line_gone", { session_id: id, host_env: env });
    assert.equal(code(await gone("a", { DSH_HOME: "/other" })), "not_allowed");
    assert.deepEqual(ok(await gone("b")), {}, "a seat, on another line");
    assert.deepEqual(ok(await gone("c")), {});
    assert.deepEqual(ok(await gone("a")), { line: "team", seat: "dev" });
    assert.deepEqual(ok(await gone("a")), {}, "said once");
    const person = await s.open({});
    const asked = await person.request("adapter.line_gone", { session_id: "a", host_env: ENV });
    assert.equal(code(asked), "not_allowed");
  });
});

describe("the seat of a session closed for long", () => {
  // Fails if one that joins does not take it once it has been closed long enough, waiting or
  // asking then, with its queue; one of the seat's name does; or the run log, the reply, or the
  // session that had it, opened again, does not say so.
  it("taken by one that joins, not by one of its name", async (t) => {
    const s = await rig(t);
    s.closed.afterMs = 40;
    const [a, b] = [s.session("a", "mine"), s.session("b", "other")];
    await s.list(a, b);
    ok(await s.ask("join", "a"));
    const shut = s.session("a", "closed");
    const named = s.session("n", "team:dev");
    await s.list(shut, b, named);
    const claim = () =>
      s.a.conn.request("adapter.claim", {
        ...{ line: "team", seat: "dev", session_id: "n", pid: null, host_env: ENV },
        capabilities: { push: ["turn"], confirms: true },
      });
    assert.equal(code(await claim()), "taken");
    const early = ok(await s.ask("join", "b")) as Frame;
    assert.equal(early["joined"], false, "not yet");
    await new Promise((x) => setTimeout(x, 60));
    assert.equal(code(await claim()), "taken", "by its name: never");
    assert.equal(s.held("team:dev"), "a");
    await s.list(shut, b, named);
    assert.equal(s.held("team:dev"), "b", "the one that joined, though it came later");
    const log = s.store.events().find((e) => e.reason === "taken_over");
    assert.deepEqual([log?.type, log?.line, log?.seat], ["claimed", "team", "dev"]);
    assert.match(log?.message ?? "", /^from mine, closed for 0 min/);
    const { not_seats } = await s.list(a, b);
    assert.deepEqual(not_seats, [
      {
        ...{ host: "dsh", session_id: "a", name: "mine", line: "team", seat: "dev" },
        reason: "superseded",
      },
    ]);
  });

  // Fails if one that is another seat, or none, has to wait for a seat that it could take; or is
  // not told whose it was.
  it("asked for then: at once, from another seat too", async (t) => {
    const s = await rig(t);
    s.closed.afterMs = 20;
    const b = s.session("b", null);
    await s.list(s.session("a", "mine"), b);
    ok(await s.ask("join", "a"));
    ok(await s.ask("join", "b", "team:qa"));
    await s.list(s.session("a", "closed"), b);
    assert.equal(code(await s.ask("join", "b")), "taken", "still qa");
    await new Promise((x) => setTimeout(x, 40));
    await s.list(s.session("a", "closed"), b);
    const r = ok(await s.ask("join", "b")) as { joined: boolean; taken_from: Frame };
    assert.equal(r.joined, true);
    assert.deepEqual([r.taken_from["session_name"], r.taken_from["queued"]], ["mine", 0]);
    assert.ok(Date.parse(r.taken_from["closed_since"] as string) <= Date.now());
    assert.deepEqual([s.held("team:dev"), s.held("team:qa")], ["b", null]);
  });

  // Fails if the command does not say whose seat it took, and that messages wait.
  it("batolin join says whose it was", async () => {
    const text: string[] = [];
    const taken_from = { session_name: "mine", closed_since: "2026-12-24T01:02:03Z", queued: 1 };
    const client = {
      caller: { kind: "unclaimed", line: "default" },
      request: async (op: string) =>
        op === "session.join" ? { joined: true, line: "team", seat: "dev", taken_from } : [],
    };
    const ctx = {
      ...{ env: {}, json: false, signal: new AbortController().signal },
      connect: async () => client,
      emit: (_r: unknown, say: () => string) => text.push(say()),
    };
    const args = { values: {}, positionals: ["team:dev"] };
    await joinCommand.run(ctx as unknown as CommandContext, args);
    assert.match(text[0] ?? "", /it was “mine”'s, closed since 2026-12-24 01:02; 1 message waits/);
  });

  // Fails if a seat of one batolin started, one that may be open for all its adapter knows, or one
  // whose adapter came back only now, is taken.
  it("not one that batolin started, may be open, or was not watched", async (t) => {
    const s = await rig(t);
    s.closed.afterMs = 0;
    const b = s.session("b", null);
    await s.list(s.session("a", null), b);
    ok(await s.ask("join", "a"));
    const seq = s.store.identities.seat("team", "dev")?.instance?.seq as number;
    await s.list(s.session("a", "closed", { may_be_open: true }), b);
    assert.equal(s.closed.longAway(seq), null);
    const { identities } = s.store;
    const started = identities.startedSession.bind(identities);
    identities.startedSession = (h, id) => id === "a" || started(h, id);
    await s.list(s.session("a", "closed"), b);
    assert.equal(s.closed.longAway(seq), null);
    identities.startedSession = started;
    await s.list(s.session("a", "closed"), b);
    assert.notEqual(s.closed.longAway(seq), null);
    s.a.conn.close();
    await new Promise((x) => setTimeout(x, 50));
    assert.equal(s.closed.longAway(seq), null, "its adapter went");
  });

  // Fails if the time is not counted from when it was first listed closed, without a break: opened
  // in between, its account not listed, or the lists apart as when the computer slept.
  it("counted without a break", () => {
    let now = 1_000_000;
    const c = new ClosedHolders(() => now);
    const list = (ms: number, why: Away | null = "closed") => {
      now += ms;
      c.listed("dsh");
      c.saw("dsh", 1, why);
    };
    const watch = (ms: number) => {
      for (let i = 0; i < ms; i += 5000) list(5000);
    };
    list(0);
    const start = now;
    watch(175_000);
    assert.equal(c.longAway(1), null);
    watch(5000);
    assert.deepEqual(c.longAway(1), { since: start, why: "closed" });
    now += 30_001;
    assert.equal(c.longAway(1), null, "no list since");
    list(0);
    assert.equal(c.longAway(1), null, "slept: anew");
    watch(180_000);
    assert.notEqual(c.longAway(1), null);
    list(5000, null);
    list(5000);
    assert.equal(c.longAway(1), null, "opened in between");
    watch(175_000);
    list(5000, "blocked");
    assert.equal(c.longAway(1), null, "closed, then open and unable to answer: anew");
  });
});

describe("a dsh session whose mode has no batolin tool (4.11 dsh)", () => {
  const blocked = { reply_blocked: "no_tool" };
  const seatOf = async (s: Awaited<ReturnType<typeof rig>>) => {
    const person = await s.open({ line: "team" });
    const all = ok(await person.request("status.get", {})) as unknown as Frame[];
    const local = ok(await person.request("local.status", {})) as { unclaimed_names: Frame[] };
    const blocked = all.find((o) => o["seat"] === "dev")?.["reply_blocked"];
    return { blocked, unclaimed: local.unclaimed_names };
  };

  // Fails if one titled as a seat is not told of as none for that reason (its adapter does not
  // claim it), or a value this version does not know does not count.
  it("titled as a seat: none, and why", async (t) => {
    const s = await rig(t);
    await s.list(
      s.session("a", "team:dev", blocked),
      s.session("b", "team:qa", { reply_blocked: "new_reason" }),
      s.session("c", "team:ops", { reply_blocked: 7 }),
      s.session("d", "team:ok"),
    );
    const { unclaimed } = await seatOf(s);
    assert.deepEqual(
      unclaimed.map((u) => [u["name"], u["reason"]]),
      [
        ["team:dev", "no_tool"],
        ["team:qa", "new_reason"],
        ["team:ops", "unknown"],
      ],
    );
  });

  // Fails if a seat whose session lost the tool is let go or not marked; if one that joins does not
  // take it once that has lasted, or does before; if one of its name does; if the tool, back in
  // between, does not start the count anew; or if the one that takes it is not told how it was.
  it("a seat that lost it: kept, marked, taken after a while by one that joins", async (t) => {
    const s = await rig(t);
    s.closed.afterMs = 60;
    const b = s.session("b", null);
    const named = s.session("n", "team:dev");
    const has = s.session("a", "mine");
    const lost = s.session("a", "mine", blocked);
    const wait = () => new Promise((x) => setTimeout(x, 80));
    await s.list(has, b);
    ok(await s.ask("join", "a"));
    assert.equal((await seatOf(s)).blocked, null);
    await s.list(lost, b);
    assert.deepEqual([s.held("team:dev"), (await seatOf(s)).blocked], ["a", "no_tool"]);
    await wait();
    await s.list(has, b);
    await s.list(lost, b, named);
    assert.equal((ok(await s.ask("join", "b")) as Frame)["joined"], false, "counted anew");
    ok(await s.ask("leave", "b"));
    await wait();
    await s.list(lost, b, named);
    assert.equal(s.held("team:dev"), "a", "not by its name");
    const r = ok(await s.ask("join", "b")) as { joined: boolean; taken_from: Frame };
    assert.deepEqual([r.joined, r.taken_from["reply_blocked"]], [true, true]);
    assert.equal(s.held("team:dev"), "b");
    const log = s.store.events().find((e) => e.reason === "taken_over");
    assert.match(log?.message ?? "", /^from mine, unable to answer for 0 min/);
  });
});

describe("just after the adapter came: what it does not list is not known yet (4.2)", () => {
  const again = async (s: Awaited<ReturnType<typeof rig>>) => {
    s.a.conn.close();
    await new Promise((x) => setTimeout(x, 50));
    s.a.conn = await s.adapter();
  };

  const three = async (t: TestContext) => {
    const s = await rig(t);
    const [a, b, c] = [s.session("a", null), s.session("b", null), s.session("c", null)];
    await s.list(a, b, c);
    for (const id of ["a", "b", "c"]) ok(await s.ask("join", id));
    s.settle(60_000);
    await again(s);
    return { ...s, a1: a, b1: b, c1: c };
  };

  // Fails if one that waits loses its place for not being in the first lists (#574), or its turn to
  // one that came after it.
  it("those that wait keep their place and their order", async (t) => {
    const s = await three(t);
    await s.list(s.a1);
    await s.list(s.a1);
    assert.deepEqual(s.refused(), []);
    await s.list(s.a1, s.b1, s.c1);
    ok(await s.ask("leave", "a"));
    assert.equal(s.held("team:dev"), "b");
  });

  // Fails if one that is listed is kept from a free seat by one that is not there yet; or if that
  // one, its seat another's by then, does not wait for it once it is listed.
  it("the later one listed first: it goes on; the other then waits", async (t) => {
    const s = await three(t);
    await s.list(s.a1, s.c1);
    ok(await s.ask("leave", "a"));
    assert.equal(s.held("team:dev"), "c");
    const { not_seats } = await s.list(s.a1, s.b1, s.c1);
    assert.deepEqual(
      not_seats.map((x) => [x["session_id"], x["reason"]]),
      [["b", "waiting"]],
    );
    ok(await s.ask("leave", "c"));
    assert.equal(s.held("team:dev"), "b");
  });

  // Fails if one that was closed all the while is never judged so; or is before its time.
  it("later it is judged by the list, as ever", async (t) => {
    const s = await rig(t);
    const [a, b] = [s.session("a", null), s.session("b", null)];
    await s.list(a, b);
    for (const id of ["a", "b"]) ok(await s.ask("join", id));
    const record = () => s.store.joins.ofHost("dsh").find((r) => r.sessionId === "b");
    s.settle(300);
    await again(s);
    await s.list(a);
    assert.equal(record()?.supersededBy, null);
    await new Promise((x) => setTimeout(x, 350));
    await s.list(a);
    assert.equal(record()?.supersededBy, "a");
  });
});
