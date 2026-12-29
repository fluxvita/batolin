// An Antigravity conversation that joins a seat (4.11, 4.14 session.join `push`): its adapter reports
// only those titled <line>:<seat>, so any other is a seat that nothing wakes, and is told so.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { type TestContext, test } from "node:test";
import { declaration as agy } from "../src/adapters/antigravity/declaration.ts";
import { main } from "../src/cli/main.ts";
import type { Adapters } from "../src/local/adapters.ts";
import { HookTurns } from "../src/local/look-for.ts";
import { localParts } from "../src/local/process.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import type { Store } from "../src/local/store/store.ts";
import { identity, inProcessWithStore, Sandbox } from "./helpers.ts";
import { code, ok } from "./world.ts";

const ID = "26075eb0-94a3-4a35-a047-88b4b6918d12";
const EUID = process.geteuid?.() ?? 0;
const row = (pid: number, ppid: number, comm: string, args: string) =>
  `${pid} ${ppid} ${EUID} Wed Dec 23 10:00:00 2026 ${comm} ${args}`;

// Fails if a conversation its adapter does not have is not told that messages do not wake it, or is
// told to join again once closed (it is that seat still, until another joins it); or one titled as
// a seat, which its adapter wakes, is told so.
test("joined under an ordinary title: not woken, and told so", async (t) => {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "team"), { recursive: true, mode: 0o700 });
  const config = { version: 1, adapters: { antigravity: { enabled: true } } };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  let clock = 0;
  let parent = 1;
  const table = () =>
    [
      row(200, 1, "agy", "/Users/alice/.local/bin/agy"),
      row(process.pid, parent, "node", "node batolin"),
    ].join("\n");
  const snapshots = new ProcessSnapshots({
    now: () => {
      clock += 5000;
      return clock;
    },
    read: async () => table(),
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots,
  }));
  await local.start(identity(sb.home));
  const adapter = await sb.raw();
  t.after(() => adapter.close());
  const hello = { client: { kind: "adapter", version: "1" }, adapter: agy() };
  assert.equal((await adapter.helloReply(hello))["ok"], true);
  ok(await adapter.request("adapter.attach"));
  const list = async (...sessions: object[]) =>
    ok(await adapter.request("adapter.sessions", { listed: [{}], sessions }));
  await list();
  parent = 200;
  const run = async (...argv: string[]) => {
    const out = new PassThrough();
    const text: string[] = [];
    out.on("data", (d: Buffer) => text.push(d.toString()));
    const env = { BATOLIN_HOME: sb.home, ANTIGRAVITY_CONVERSATION_ID: ID };
    const io = { env, stdin: Readable.from([]), stdout: out, stderr: out };
    assert.equal(await main(argv, io), 0, text.join(""));
    return text.join("");
  };
  const plain = await run("join", "team:dev");
  assert.match(plain, /messages do not wake this conversation: .*another session that joins/);
  assert.match(
    plain,
    /title it <line>:<name> in Antigravity's app .*if it is a conversation of agy, not of the app/,
  );
  assert.doesNotMatch(plain, /has to join again/);
  assert.deepEqual(JSON.parse(await run("join", "team:dev", "--json")).push, []);
  assert.match(await run("leave"), /left team:dev/);
  const row1 = { session_id: ID, pid: null, name: "team:qa", status: "IDLE", state: null };
  await list({ ...row1, host_env: {} });
  const titled = await run("join", "team:qa");
  assert.match(titled, /now seat qa on line team/);
  assert.doesNotMatch(titled, /do not wake/);
});

/** batolin with Antigravity on, a raw connection as its adapter, and a made-up process table. */
async function rig(t: TestContext, adapterConfig: object = {}, declared = agy()) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines", "team"), { recursive: true, mode: 0o700 });
  const config = { version: 1, adapters: { antigravity: { enabled: true, ...adapterConfig } } };
  writeFileSync(join(sb.home, "config.json"), JSON.stringify(config), { mode: 0o600 });
  let clock = 0;
  const table = [
    row(200, 1, "agy", "/Users/alice/.local/bin/agy"),
    row(300, 200, "node", "node batolin"),
    row(210, 1, "agy", "/Users/alice/.local/bin/agy"),
    row(310, 210, "node", "node batolin"),
    row(220, 1, "agy", "/Users/alice/.local/bin/agy --log-file=/x/cli-server.log server run"),
    row(320, 220, "node", "node batolin"),
    row(230, 1, "language_server", "/Applications/Antigravity.app/x/language_server --standalone"),
    row(330, 230, "node", "node batolin"),
    row(240, 1, "other", "other"),
    row(340, 240, "node", "node batolin"),
    row(250, 1, "other", "other serve"),
    row(350, 250, "node", "node batolin"),
    row(process.pid, 1, "zsh", "-zsh"),
  ].join("\n");
  const now = () => {
    clock += 5000;
    return clock;
  };
  const snapshots = new ProcessSnapshots({ now, read: async () => table });
  const up = async () => {
    const local = inProcessWithStore(t, sb, (store) => ({
      ...localParts(sb.paths, store, () => {}),
      snapshots,
    }));
    await local.start(identity(sb.home));
    return local;
  };
  let local = await up();
  let store = local.store as Store;
  const attach = async () => {
    const conn = await sb.raw();
    t.after(() => conn.close());
    const hello = { client: { kind: "adapter", version: "1" }, adapter: declared };
    assert.equal((await conn.helloReply(hello))["ok"], true);
    ok(await conn.request("adapter.attach"));
    return conn;
  };
  const a = { conn: await attach() };
  const session = (id: string, name: string | null = null) => ({
    ...{ session_id: id, pid: null, name, status: "IDLE", state: null, host_env: {} },
  });
  /** A connection from inside the agy above `pid`, of the conversation its marker says. */
  const inside = async (pid: number, id: string, client?: object) => {
    const conn = await sb.raw();
    t.after(() => conn.close());
    const session_hint = { host: declared.host, session_id: id };
    await conn.helloReply({ pid, session_hint, ...(client === undefined ? {} : { client }) });
    return conn;
  };
  return {
    ...{ sb, attach, a, session, inside },
    get store() {
      return store;
    },
    /** What config.json says of antigravity from the next start on. */
    configure: (adapter: object) => {
      const next = { version: 1, adapters: { antigravity: { enabled: true, ...adapter } } };
      writeFileSync(join(sb.home, "config.json"), JSON.stringify(next), { mode: 0o600 });
    },
    /** batolin stopped and started again: what it had in memory is gone. */
    restart: async () => {
      a.conn.close();
      await local.stop();
      local = await up();
      store = local.store as Store;
    },
    /** As in use: what is not listed just after the adapter came is not known yet (4.2). */
    settle: (ms: number) => {
      (local.adapters as Adapters).settleMs = ms;
    },
    list: async (...ids: string[]) =>
      ok(
        await a.conn.request("adapter.sessions", {
          ...{ listed: [{}], sessions: ids.map((id) => session(id)) },
        }),
      ),
    unread: async () => ok(await a.conn.request("adapter.sessions", { listed: [], sessions: [] })),
    hook: (pid: number, id: string) => inside(pid, id, { kind: "hook", version: "1" }),
    join: async (pid: number, id: string, name = "dev") =>
      (await inside(pid, id)).request("session.join", { line: "team", name }),
    asked: async (ms = 1000) =>
      a.conn.next((f) => f["event"] === "look_for", ms).catch(() => null) as Promise<Record<
        string,
        unknown
      > | null>,
    held: () => {
      const i = store.identities.seat("team", "dev")?.instance ?? null;
      return i === null || i.ended !== null ? null : i.sessionId;
    },
    record: (id: string) => store.joins.ofHost("antigravity").find((r) => r.sessionId === id),
  };
}
const OTHER = "1fa04653-9d5a-435c-894a-3675445dc581";

// Fails if the adapter is not asked for a conversation that joins, with its process and what the
// hook said of it; or if, listed in time, it is not a seat as any its adapter has: pushed to, kept
// as joined, assigned; or cannot wait for a seat that another has.
test("a conversation that joins: its adapter is asked, and it is that seat for good", async (t) => {
  const s = await rig(t);
  await s.list();
  await s.hook(300, ID);
  const joining = s.join(300, ID);
  const e = await s.asked();
  assert.deepEqual(
    [e?.["session_id"], e?.["pid"], e?.["started_at"], e?.["by"]],
    [ID, 200, Date.UTC(2026, 11, 23, 10), "hook"],
  );
  await s.list(ID);
  const r = ok(await joining) as Record<string, unknown>;
  assert.deepEqual([r["joined"], r["recorded"], r["push"]], [true, true, ["turn"]]);
  assert.equal(s.record(ID)?.seat, "dev");
  assert.notEqual(await s.a.conn.next((f) => f["event"] === "assigned", 1000), null);
  const second = s.join(310, OTHER);
  assert.equal((await s.asked())?.["by"], undefined, "no hook said it");
  await s.list(ID, OTHER);
  assert.deepEqual((ok(await second) as Record<string, unknown>)["waiting"], true);
  assert.equal(s.held(), ID);
});

// Fails if a marker of another conversation than the one that process runs gets a seat, by join or
// by register; or if the hook's last word there is not what counts.
test("a marker that is not the process's conversation: refused", async (t) => {
  const s = await rig(t);
  await s.list();
  await s.hook(300, OTHER);
  await s.hook(300, ID);
  assert.equal(code(await s.join(300, OTHER)), "not_allowed");
  const other = await s.inside(300, OTHER);
  const register = { name: "dev", via: "command" };
  assert.equal(code(await other.request("seat.register", register)), "not_allowed");
  assert.equal(s.held(), null);
});

// Fails if one in a process that runs several conversations is asked for, or refused by what the
// hook said of another there; or one is asked for though only what batolin starts is taken.
test("not asked for: a shared server's, the app's, or with claim launched", async (t) => {
  const s = await rig(t);
  await s.list();
  for (const [pid, name] of [
    [320, "dev"],
    [330, "qa"],
  ] as const) {
    await s.hook(pid, OTHER);
    const r = ok(await s.join(pid, ID, name)) as Record<string, unknown>;
    assert.deepEqual([r["joined"], r["recorded"], r["push"]], [true, false, []]);
    ok(await (await s.inside(pid, ID)).request("session.leave"));
  }
  assert.equal(await s.asked(50), null);
  const only = await rig(t, { claim: "launched" });
  await only.list();
  ok(await only.join(300, ID));
  assert.equal(await only.asked(50), null);
});

// Fails if a join that is not answered in time does not say that it is not known yet; if the
// conversation, listed later, is not its adapter's and kept as joined from then on; or if an
// adapter that attaches meanwhile is not asked.
test("listed only later: not known yet, then as any other", async (t) => {
  const s = await rig(t);
  await s.list();
  s.a.conn.close();
  await new Promise((x) => setTimeout(x, 50));
  const r = ok(await s.join(300, ID)) as Record<string, unknown>;
  assert.deepEqual([r["joined"], r["recorded"], r["push"]], [true, null, []]);
  s.a.conn = await s.attach();
  assert.equal((await s.asked())?.["session_id"], ID);
  await s.list(ID);
  for (let i = 0; i < 100 && s.record(ID) === undefined; i++) {
    await new Promise((x) => setTimeout(x, 10));
  }
  const push = s.store.identities.seat("team", "dev")?.instance?.capabilities.push;
  assert.deepEqual([s.record(ID)?.seat, push], ["dev", ["turn"]]);
  // Attached anew: asked again while it is that seat, no more once it left it.
  const attachAgain = async () => {
    s.a.conn.close();
    await new Promise((x) => setTimeout(x, 50));
    s.a.conn = await s.attach();
    return (await s.asked(100))?.["session_id"];
  };
  assert.equal(await attachAgain(), ID);
  await s.list(ID);
  ok(await (await s.inside(300, ID)).request("session.leave"));
  assert.equal(await attachAgain(), undefined);
});

// Fails if one that waits for a seat loses its place because batolin, or only its adapter, was
// started again: the adapter's first list is without it, and it is asked for by its record alone,
// whatever its process says by now.
for (const what of ["batolin", "its adapter"]) {
  test(`one that waits, ${what} started again: asked for again, its place kept`, async (t) => {
    const s = await rig(t);
    await s.list();
    const first = s.join(300, ID);
    await s.asked();
    await s.list(ID);
    ok(await first);
    const second = s.join(310, OTHER);
    await s.asked();
    await s.list(ID, OTHER);
    assert.equal((ok(await second) as Record<string, unknown>)["waiting"], true);
    if (what === "batolin") await s.restart();
    else {
      s.a.conn.close();
      await new Promise((x) => setTimeout(x, 50));
    }
    s.settle(60_000);
    s.a.conn = await s.attach();
    const asked = [await s.asked(), await s.asked()];
    assert.deepEqual(asked.map((e) => [e?.["session_id"], e?.["by"], e?.["pid"]]).sort(), [
      [OTHER, "joined", undefined],
      [ID, "joined", undefined],
    ]);
    await s.list(ID);
    await s.list(ID);
    assert.equal(s.record(OTHER)?.supersededBy, null);
    await s.list(ID, OTHER);
    ok(await (await s.inside(300, ID)).request("session.leave"));
    assert.equal(s.held(), OTHER);
  });
}

// A subagent's command has a conversation id of its own, in the process of the conversation it works
// for (research/antigravity-probes §13). Fails if it can join, or takes the main one's seat or its
// record; or if the main one is refused after it. Also when batolin was started again since, and
// has not heard which conversation the process runs.
for (const again of [false, true]) {
  test(`a subagent's commands leave the main one's seat alone${again ? ", batolin restarted" : ""}`, async (t) => {
    const s = await rig(t);
    await s.list();
    await s.hook(300, ID);
    const joined = s.join(300, ID);
    await s.asked();
    await s.list(ID);
    ok(await joined);
    if (again) {
      await s.restart();
      s.a.conn = await s.attach();
      await s.asked();
      await s.list(ID);
    }
    const seen = [];
    for (const name of ["dev", "qa"]) {
      const sub = s.join(300, OTHER, name);
      if (again) {
        await s.asked(50);
        await s.list(ID);
        await s.list(ID);
      }
      const r = await sub;
      seen.push(r["ok"] === true ? null : code(r));
      if (!again) assert.match(JSON.stringify(r), /a subagent's is one of its own/);
    }
    // Not heard yet what the process runs: another seat it gets, by its marker alone (never pushed
    // to, not recorded), as any conversation its adapter does not list.
    assert.deepEqual(seen, again ? ["taken", null] : ["not_allowed", "not_allowed"]);
    assert.equal(s.record(OTHER), undefined);
    ok(await (await s.inside(300, OTHER)).request("session.leave"));
    assert.deepEqual([s.record(ID)?.seat, s.record(ID)?.supersededBy, s.held()], ["dev", null, ID]);
    ok(await s.join(300, ID));
    assert.equal(s.held(), ID);
  });
}

// Fails if a conversation that joined before `claim` was set to launched is asked for by its record:
// batolin is to have only what it started then.
test("joined before, claim launched since: not asked for by its record", async (t) => {
  const s = await rig(t);
  await s.list();
  const joined = s.join(300, ID);
  await s.asked();
  await s.list(ID);
  ok(await joined);
  assert.equal(s.record(ID)?.supersededBy, null);
  s.configure({ claim: "launched" });
  await s.restart();
  s.a.conn = await s.attach();
  assert.equal(await s.asked(100), null);
});

// Fails if what batolin's hook said in a process is taken for another that has its pid by now; or if
// a session batolin started is asked for (its adapter has it, and it stays the seat it is).
test("not by a reused pid; not one that batolin started", async (t) => {
  const turns = new HookTurns();
  turns.ran(200, 1_000_000, ID);
  assert.equal(turns.of(200, 1_000_500), ID);
  assert.equal(turns.of(200, 1_060_000), null);
  const s = await rig(t);
  await s.list();
  const { identities } = s.store;
  const started = identities.startedSession.bind(identities);
  identities.startedSession = (h, id) => id === ID || started(h, id);
  await s.join(300, ID);
  assert.equal(await s.asked(50), null);
});

// Fails if an adapter that leaves it out of two complete lists is not taken to decline (the join
// would wait on, and say that it is not known yet), or a list not read counts as one.
test("declined: left out of two complete lists", async (t) => {
  const s = await rig(t);
  await s.list();
  let answered = false;
  const joining = s.join(300, ID).finally(() => {
    answered = true;
  });
  await s.asked();
  await s.list();
  await s.unread();
  await s.unread();
  await new Promise((x) => setTimeout(x, 30));
  assert.equal(answered, false);
  await s.list();
  const r = ok(await joining) as Record<string, unknown>;
  assert.deepEqual([r["joined"], r["recorded"], r["push"]], [true, false, []]);
});

// Fails if only Antigravity's adapter is asked, and not another that declares that its lists leave
// some out; if one that does not declare it is; or if a process it declares to run several is one.
test("another host: asked as its adapter declares", async (t) => {
  const { accounts: _one, transcript: _record, ...base } = agy();
  const other = {
    ...{ ...base, host: "other" },
    host_process: {
      ...{ exe: ["other"], exclude_args: ["serve"], resident_args: [] },
      multi_session_args: ["serve"],
    },
  };
  const s = await rig(t, {}, other);
  await s.list();
  const joining = s.join(340, ID);
  assert.equal((await s.asked())?.["pid"], 240);
  await s.list(ID);
  assert.equal((ok(await joining) as Record<string, unknown>)["joined"], true);
  ok(await s.join(350, OTHER, "qa"));
  assert.equal(await s.asked(50), null, "of a process that runs several");
  const { lists_some_sessions: _some, ...all } = other;
  const plain = await rig(t, {}, all);
  await plain.list();
  ok(await plain.join(340, ID));
  assert.equal(await plain.asked(50), null, "its lists leave none out");
});

// Fails if a marker-only conversation in a process that runs several (such as Antigravity's app)
// is handed to its adapter in `instances` when the adapter reconnects (which would let a spoofed
// marker claim another conversation across an adapter restart), or if `seat.transcript.follow`
// asks the adapter to open its record instead of refusing with `not_available`.
test("a marker-only session in the app: not in instances on adapter reconnect, transcript not_available", async (t) => {
  const s = await rig(t);
  await s.list();
  const r = ok(await s.join(330, ID, "qa")) as Record<string, unknown>;
  assert.deepEqual([r["joined"], r["recorded"], r["push"]], [true, false, []]);
  assert.equal(s.store.identities.seat("team", "qa")?.instance?.hostEnv, null);

  const pmConn = await s.sb.raw();
  t.after(() => pmConn.close());
  assert.equal(
    (
      await pmConn.helloReply({
        line: "team",
        pid: 330,
        session_hint: { host: "antigravity", session_id: OTHER },
      })
    )["ok"],
    true,
  );
  ok(
    await pmConn.request("seat.register", {
      name: "pm",
      via: "command",
      capabilities: { push: [], take: ["passive"], confirms: true },
    }),
  );
  assert.equal(s.store.identities.seat("team", "pm")?.instance?.hostEnv, null);
  assert.equal(s.store.identities.seat("team", "pm")?.instance?.capabilities.confirms, true);

  // `seat.transcript.follow` refuses with `not_available` without asking the adapter.
  const op = await s.sb.raw();
  t.after(() => op.close());
  assert.equal((await op.helloReply({ line: "team" }))["ok"], true);
  const txReply = await op.request("seat.transcript.follow", { seat: "qa" });
  assert.equal(code(txReply), "not_available");
  assert.equal((txReply["error"] as { reason?: unknown })?.reason, "not_served");
  assert.equal(
    await s.a.conn.next((f) => f["event"] === "transcript.open", 50).catch(() => null),
    null,
    "adapter must never be asked to open an unserved marker-only session's record",
  );

  // Reconnecting the adapter must NOT clear `confirms` or include the `hostEnv === null`
  // marker-only sessions in `instances`.
  s.a.conn.close();
  await new Promise((x) => setTimeout(x, 50));
  assert.equal(s.store.identities.seat("team", "pm")?.instance?.capabilities.confirms, true);
  s.a.conn = await s.attach();
  const init = await s.a.conn.next((f) => f["event"] === "instances", 1000);
  assert.deepEqual(
    init["instances"],
    [],
    "marker-only session must not leak into attach instances",
  );
  assert.equal(s.store.identities.seat("team", "pm")?.instance?.capabilities.confirms, true);
});
