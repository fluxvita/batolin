// A session joins a seat and leaves it (4.2 "加入记录" and "离开", 4.13 "加入", 4.14 session.join,
// session.leave): the requests, and the commands a session runs, each from inside a session of a
// made-up process table.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join as path } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { PassThrough, Readable } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { declaration as claude } from "../src/adapters/claude-code/declaration.ts";
import { main } from "../src/cli/main.ts";
import { editDistance, nearestFirst } from "../src/local/near-names.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, type RawConn, Sandbox, testDeclaration } from "./helpers.ts";
import { code, ok } from "./world.ts";

const EUID = process.geteuid?.() ?? 0;
const T = "Wed Dec 23 10:00:00 2026";
const LATER = "Wed Dec 23 11:00:00 2026";
const row = (pid: number, ppid: number, comm: string, args: string, start = T) =>
  `${pid} ${ppid} ${EUID} ${start} ${comm} ${args}`;
const ENV = { CLAUDE_CONFIG_DIR: "" };
type Frame = Record<string, unknown>;

/**
 * A local process whose processes are sessions a (200), b (400) and c (600), and this test's own
 * under the one `inside` names (null: a terminal's), for the commands.
 */
async function rig(t: TestContext) {
  const sb = new Sandbox(t);
  for (const line of ["default", "team", "ops"]) {
    mkdirSync(path(sb.home, "lines", line), { recursive: true, mode: 0o700 });
  }
  writeFileSync(path(sb.home, "config.json"), JSON.stringify({ version: 1 }), { mode: 0o600 });
  const state = { inside: 200 as number | null, start: T, clock: 0 };
  const table = () =>
    [
      row(200, 1, "claude", "claude", state.start),
      row(300, 200, "node", "node batolin"),
      row(400, 1, "claude", "claude"),
      row(500, 400, "node", "node batolin"),
      row(600, 1, "claude", "claude"),
      row(700, 600, "node", "node batolin"),
      row(800, 1, "zsh", "-zsh"),
      row(900, 1, "dsh", "dsh --profile web"),
      row(950, 900, "node", "node batolin"),
      row(process.pid, state.inside ?? 800, "node", "node batolin"),
    ].join("\n");
  const snapshots = new ProcessSnapshots({
    now: () => {
      state.clock += 5000;
      return state.clock;
    },
    read: async () => table(),
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots,
  }));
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
  const own = state.inside;
  state.inside = null;
  const a = await open({ client: { kind: "adapter", version: "1" }, adapter: claude(null) });
  state.inside = own;
  ok(await a.request("adapter.attach"));
  const session = (id: string, pid: number, name: string | null = id) => ({
    ...{ session_id: id, pid, name, status: "idle", state: null, host_env: ENV },
  });
  const sessions = { a: session("a", 200), b: session("b", 400), c: session("c", 600) };
  const list = async (...these: object[]) =>
    ok(await a.request("adapter.sessions", { listed: [ENV], sessions: these }));
  /** Two lists: what is not in them has exited. */
  const only = async (...these: object[]) => {
    await list(...these);
    await list(...these);
  };
  await list(...Object.values(sessions));
  /** A request from a command in that session, on a connection of its own. */
  const PID = { a: 300, b: 500, c: 700, terminal: 800, dsh: 950 };
  const from = async (who: keyof typeof PID, op: string, params: Frame = {}, more: Frame = {}) =>
    (await open({ pid: PID[who], ...more })).request(op, params);
  const join = (who: keyof typeof PID, to: string, params: Frame = {}, more: Frame = {}) => {
    const [line, name] = to.split(":");
    return from(who, "session.join", { line, name, ...params }, more);
  };
  const claim = (id: string, pid: number, seat: string) =>
    a.request("adapter.claim", {
      ...{ line: "team", seat, session_id: id, pid, host_env: ENV },
      capabilities: { push: ["now", "turn"], confirms: false },
    });
  const held = (to: string) => {
    const [line, seat] = to.split(":") as [string, string];
    const i = store.identities.seat(line, seat)?.instance ?? null;
    return i === null || i.ended !== null ? null : i.sessionId;
  };
  const records = () =>
    store.joins.ofHost("claude-code").map((r) => `${r.sessionId} ${r.line}:${r.seat}`);
  /** A command of this test's process: in the session `state.inside` names. */
  const cli = async (argv: string[], env: NodeJS.ProcessEnv = {}) => {
    const [out, err] = [new PassThrough(), new PassThrough()];
    const [text, errors]: [string[], string[]] = [[], []];
    out.on("data", (d: Buffer) => text.push(d.toString()));
    err.on("data", (d: Buffer) => errors.push(d.toString()));
    const exit = await main(argv, {
      ...{ env: { BATOLIN_HOME: sb.home, ...env }, stdin: Readable.from([]) },
      ...{ stdout: out, stderr: err },
    });
    return { code: exit, stdout: text.join(""), stderr: errors.join("") };
  };
  const conn = { a, open };
  return { sb, store, state, sessions, conn, list, only, from, join, claim, held, records, cli };
}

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
      ...{ instance: instance?.instance, recorded: true },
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
      left: { line: "team", seat: "dev" },
    });
    assert.equal(s.held("team:dev"), null);
    assert.notEqual(s.store.identities.seat("team", "dev"), null, "the name stays");
    assert.equal(code(await s.claim("a", 200, "dev")), "session_held");
    await s.only();
    await s.list(a);
    assert.equal(code(await s.claim("a", 200, "dev")), "session_held");
    assert.deepEqual(ok(await s.from("a", "session.leave")), { left: null });
    await s.list({ ...a, name: "team:qa" });
    ok(await s.claim("a", 200, "qa"));
    ok(await s.from("a", "session.leave"));
    ok(await s.join("a", "team:qa"));
    assert.deepEqual([s.held("team:qa"), s.records()], ["a", ["a team:qa"]]);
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
    const left = { left: { line: "team", seat: "dev" } };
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
    const left = await s.cli(["leave"], { BATOLIN_SEAT: "dev" });
    assert.match(left.stdout, /^this session left team:dev, .*\nits environment has BATOLIN_SEAT/);
    assert.equal((await s.cli(["leave", "--json"])).stdout, '{"left":null}\n');
    const waits = await s.cli(["join", "team:qa"]);
    assert.equal(waits.code, 0, waits.stderr);
    assert.match(waits.stdout, /^team:qa is another session's now, “b”: this session waits/);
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
    assert.equal((await s.cli(["join", "dev"])).code, 2);
    s.state.inside = null;
    for (const argv of [["join", "team:dev"], ["leave"]]) {
      const person = await s.cli(argv);
      assert.equal(person.code, 2);
      assert.match(person.stderr, /seat rebind/);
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
  assert.deepEqual(ok(r), { taken_by: { session_name: "b" } });
  assert.equal(s.held("team:dev"), "b");
  assert.deepEqual(s.records().sort(), ["b team:dev", "c team:dev"], "a's went");
  assert.deepEqual(queue(), [], "it begins empty");
  s.state.inside = null;
  const cli = await s.cli(["seat", "unregister", "dev", "--line", "team"]);
  assert.match(cli.stdout, /^unregistered seat dev; “c” was waiting for it, and is that seat now/);
  const last = await s.from("terminal", "seat.unregister", gone, { line: "team" });
  assert.deepEqual(ok(last), { taken_by: null });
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
  assert.deepEqual(ok(await gone()), { taken_by: { session_name: "b" } });
  ok(await s.from("b", "session.leave"));
  await queue();
  assert.deepEqual(ok(await gone()), { taken_by: { session_name: "o" } });
});
