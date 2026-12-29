import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it, type TestContext } from "node:test";
import { localParts } from "../src/local/process.ts";
import { parseLstart } from "../src/local/process-start.ts";
import { ProcessSnapshots } from "../src/local/proctree.ts";
import { Store } from "../src/local/store/store.ts";
import {
  assertNotRoot,
  identity,
  inProcessWithStore,
  type RawConn,
  Sandbox,
  testDeclaration,
  until,
  writeFileSync,
} from "./helpers.ts";
import { ok } from "./world.ts";

assertNotRoot();

// Sessions recorded for their seats with no adapter serving them (4.14 seat.register by an
// unclaimed session, seat.rebind by pid): handed to their host's adapter once it lists them;
// ended, what they were handed and did not finish unconfirmed, once their process is gone.

const UID = process.geteuid?.() ?? 0;
const SESSION_PID = 4242;
const STARTED = "Wed Dec  2 11:03:10 2026";
const LATER = "Wed Dec  2 12:00:00 2026";
const DECLARATION = testDeclaration("claude-code", {
  host_process: { exe: ["claude"], exclude_args: [], resident_args: [] },
  default_capabilities: { push: ["now", "turn"], take: ["passive"], confirms: false },
  permission_modes: ["default", "bypassPermissions"],
  skip_permission_modes: ["bypassPermissions"],
});

const pushing = (push: string[]) => ({
  ...DECLARATION,
  default_capabilities: { push, take: ["passive"], confirms: false },
});

/**
 * A local process with the adapters, a process table the test sets (`ps`: one line per
 * process, `pid ppid start`, all claude of this user), an operator and an attached adapter.
 */
async function rig(
  t: TestContext,
  options: { checkMs?: number; cached?: boolean; seats?: Record<string, unknown>[] } & {
    push?: string[];
  } = {},
) {
  const sb = new Sandbox(t);
  mkdirSync(join(sb.home, "lines"), { mode: 0o700 });
  writeFileSync(
    join(sb.home, "config.json"),
    JSON.stringify({
      version: 1,
      ...(options.seats === undefined ? {} : { seats: options.seats }),
    }),
    { mode: 0o600 },
  );
  writeFileSync(join(sb.home, "lines/default/rules.json"), JSON.stringify({ version: 1 }), {
    mode: 0o600,
  });
  /** null: ps fails. */
  let rows: [number, number, string][] | null = [[SESSION_PID, 1, STARTED]];
  let clock = 0;
  /** How many times ps ran. */
  let reads = 0;
  /** Run once, as the next ps runs. */
  let during: () => void = () => {};
  const snapshots = new ProcessSnapshots({
    // Never served from the cache (each read sees the table as the test set it), unless
    // `cached`: then current() keeps what was read until fresh() reads again.
    now: () => {
      if (options.cached !== true) clock += 60_000;
      return clock;
    },
    read: async () => {
      reads++;
      const now = during;
      during = () => {};
      now();
      if (rows === null) throw new Error("ps failed");
      return rows
        .map(([pid, ppid, start]) => `${pid} ${ppid} ${UID} ${start} claude /opt/bin/claude`)
        .join("\n");
    },
  });
  const local = inProcessWithStore(t, sb, (store) => ({
    ...localParts(sb.paths, store, () => {}),
    snapshots,
    // Long unless a test is about it: the tests look when they choose.
    recordedCheckMs: options.checkMs ?? 3_600_000,
  }));
  await local.start(identity(sb.home));
  const store = local.store as Store;
  const conns: RawConn[] = [];
  t.after(() => {
    for (const c of conns) c.close();
  });
  const open = async (fields: Record<string, unknown> = {}) => {
    const conn = await sb.raw();
    conns.push(conn);
    const reply = await conn.helloReply(fields);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
    return conn;
  };
  const op = await open();
  const a = await open({
    client: { kind: "adapter", version: "9.9" },
    adapter: options.push === undefined ? DECLARATION : pushing(options.push),
  });
  const attached = await a.request("adapter.attach");
  assert.equal(attached["ok"], true, JSON.stringify(attached));
  const stream = attached["id"];
  const event = (name: string) => a.next((f) => f["stream"] === stream && f["event"] === name);
  await event("instances");
  /** The adapter lists these sessions (claude-code, the default environment). */
  const list = async (sessions: { session_id: string; pid: number }[]) =>
    ok(
      await a.request("adapter.sessions", {
        listed: [{}],
        sessions: sessions.map((s) => ({ ...s, name: null, status: "idle", state: null })),
      }),
    );
  const instance = (seat: string) => store.identities.seat("default", seat)?.instance ?? null;
  return {
    sb,
    local,
    store,
    snapshots,
    op,
    open,
    event,
    list,
    instance,
    reads: () => reads,
    /** The adapter's connection. */
    a,
    /** `f` runs as the next ps runs (while a hello is being identified, say). */
    whilePs: (f: () => void) => {
      during = f;
    },
    table: (r: [number, number, string][] | null) => {
      rows = r;
    },
  };
}

/** A seat `name` rebound by the operator to the claude process SESSION_PID. */
async function rebound(r: Awaited<ReturnType<typeof rig>>, name: string) {
  ok(await r.op.request("seat.register", { name }));
  ok(await r.op.request("seat.rebind", { seat: name, pid: SESSION_PID }));
  const i = r.instance(name);
  assert.equal(i?.hostPid, SESSION_PID);
  assert.equal(i?.hostEnv, null, "no adapter serves it yet");
}

describe("the session the person chose as they joined a hub (5.11)", () => {
  const chosen = (sessionId: string, start: string) => ({
    ...{ host: "claude-code", sessionId },
    process: { pid: SESSION_PID, start: parseLstart(start) as number },
  });

  // Fails if one opened again counts as having begun a turn, and what is pushed to it is lost
  // (#1154); or the one that ran batolin's command does not, and is never woken.
  it("woken only in the process it was in", async (t) => {
    for (const [start, begun] of [
      [STARTED, true],
      [LATER, false],
    ] as const) {
      // As a version whose turns nobody has tried: woken by what goes in at once (#1118).
      const r = await rig(t, { push: ["now"] });
      await r.list([{ session_id: "s5", pid: SESSION_PID }]);
      const got = await r.local.callers.seatChosen("default", "mick-desk", chosen("s5", start));
      assert.equal(got.already, false);
      assert.equal((await r.event("assigned"))["session_id"], "s5");
      assert.equal(r.store.begun.has("default", "mick-desk"), begun, start);
      assert.equal(r.local.messages?.admittedNotice("default", "mick-desk"), begun, start);
      const [m] = r.store.messaging.queueOf("default", "mick-desk", ["queued", "handed"]);
      assert.equal(m?.ceiling, "turn");
    }
  });

  // Fails if a session is displaced, or one that is a seat already is given another.
  it("a seat or a session that is taken stays so", async (t) => {
    const r = await rig(t);
    await r.list([
      { session_id: "s5", pid: SESSION_PID },
      { session_id: "s6", pid: 5006 },
    ]);
    const seat = (name: string, id: string) =>
      r.local.callers.seatChosen("default", name, chosen(id, STARTED));
    await seat("mick-desk", "s5");
    const { seq } = r.instance("mick-desk") as { seq: number };
    await assert.rejects(seat("mick-desk", "s6"), { code: "instance_changed" });
    await assert.rejects(seat("other", "s5"), { code: "taken" });
    await assert.rejects(seat("other", "gone"), { code: "not_found" });
    assert.equal((await seat("mick-desk", "s5")).already, true);
    assert.equal(r.instance("mick-desk")?.seq, seq);
    assert.equal(r.instance("other"), null);
  });
});

describe("a registering session its adapter already lists (4.14 seat.register)", () => {
  // Fails if the seat is not its adapter's at once: no assigned event, push and confirms not the
  // adapter's defaults, or take not left for the hook to report (what the session sent ignored).
  it("assigned at once", async (t) => {
    const r = await rig(t);
    await r.list([{ session_id: "s8", pid: 5008 }]);
    const u = await r.open({ session_hint: { host: "claude-code", session_id: "s8" } });
    ok(
      await u.request("seat.register", {
        name: "pal",
        capabilities: { push: [], take: ["now"], confirms: true },
      }),
    );
    const assigned = await r.event("assigned");
    assert.equal(assigned["seat"], "pal");
    assert.equal(assigned["session_id"], "s8");
    const i = r.instance("pal");
    assert.deepEqual(i?.capabilities, { push: ["now", "turn"], take: [], confirms: false });
    assert.equal(i?.hostPid, 5008);
    assert.deepEqual(i?.hostEnv, {}, "its adapter's from now on");
  });
});

describe("a recorded session its adapter lists later (4.14)", () => {
  /** A hello from inside the session SESSION_PID (pid 4300, its child) with `credential`. */
  async function fromInside(r: Awaited<ReturnType<typeof rig>>, credential: unknown) {
    r.table([
      [SESSION_PID, 1, STARTED],
      [4300, SESSION_PID, STARTED],
    ]);
    const conn = await r.sb.raw();
    return conn.helloReply({ credential, pid: 4300 });
  }

  // Fails if the credential of a seat whose instance its adapter claimed is refused from inside
  // that session (the instance records the session's pid, not its start time).
  it("a claimed instance: its seat's credential works from inside it", async (t) => {
    const r = await rig(t);
    await r.list([{ session_id: "s5", pid: SESSION_PID }]);
    ok(
      await r.a.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s5",
        pid: SESSION_PID,
        host_env: {},
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    assert.equal(r.instance("pal")?.hostPid, SESSION_PID);
    const { credential } = r.store.identities.issueCredential("seat", "default", "pal");
    const reply = await fromInside(r, credential);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
  });

  // Fails if the credential batolin started an instance with is refused from inside that
  // session: a `batolin send` in a session batolin started would fail.
  it("a started instance: its credential works from inside it", async (t) => {
    const r = await rig(t, {
      seats: [
        {
          line: "default",
          name: "dev",
          kind: "claude-code",
          run: "always",
          start: { argv: ["claude"], cwd: "/srv" },
        },
      ],
    });
    const launch = await r.event("launch");
    const credential = (launch["start"] as { env: Record<string, string> }).env[
      "BATOLIN_CREDENTIAL"
    ];
    assert.ok(credential);
    ok(
      await r.a.request("adapter.started", {
        launch: launch["launch"],
        session_id: "s6",
        pid: SESSION_PID,
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    await r.list([{ session_id: "s6", pid: SESSION_PID }]);
    const reply = await fromInside(r, credential);
    assert.equal(reply["ok"], true, JSON.stringify(reply));
  });

  /** pal claimed by its adapter: session s5 at SESSION_PID, recorded with no start time. */
  async function claimedPal(r: Awaited<ReturnType<typeof rig>>) {
    await r.list([{ session_id: "s5", pid: SESSION_PID }]);
    ok(
      await r.a.request("adapter.claim", {
        line: "default",
        seat: "pal",
        session_id: "s5",
        pid: SESSION_PID,
        host_env: {},
        capabilities: { push: ["now", "turn"], confirms: false },
      }),
    );
    assert.equal(r.instance("pal")?.hostStart, null);
    return r.store.identities.issueCredential("seat", "default", "pal").credential;
  }

  // Fails if a claimed seat's credential is accepted from a session another seat was rebound
  // to by its pid, once that pid is the claimed session's old one, now another process's (the
  // claimed session gone, not yet judged so): a pid alone is not the session (4.14).
  it("a claimed seat's credential, in a session rebound to its reused pid: refused", async (t) => {
    const r = await rig(t);
    const credential = await claimedPal(r);
    // The claimed session goes from the list (one list: not yet judged exited); its pid is
    // another process's, which the operator rebinds x to.
    await r.list([]);
    r.table([
      [SESSION_PID, 1, LATER],
      [4300, SESSION_PID, LATER],
    ]);
    ok(await r.op.request("seat.register", { name: "x" }));
    ok(await r.op.request("seat.rebind", { seat: "x", pid: SESSION_PID }));
    assert.equal(r.instance("pal")?.ended, null, "pal still has its instance");
    const conn = await r.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply({ credential, pid: 4300 });
    assert.equal((reply["error"] as Record<string, unknown>)?.["code"], "bad_credential");
  });

  // Fails if a claimed seat's credential is accepted inside another session rebound by pid.
  it("a claimed seat's credential, in another session rebound by pid: refused", async (t) => {
    const r = await rig(t);
    const credential = await claimedPal(r);
    r.table([
      [SESSION_PID, 1, STARTED],
      [4400, 1, STARTED],
      [4401, 4400, STARTED],
    ]);
    ok(await r.op.request("seat.register", { name: "x" }));
    ok(await r.op.request("seat.rebind", { seat: "x", pid: 4400 }));
    const conn = await r.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply({ credential, pid: 4401 });
    assert.equal((reply["error"] as Record<string, unknown>)?.["code"], "bad_credential");
  });

  // Fails if a claimed seat's credential is accepted inside another listed session that now
  // has the claimed session's pid: the session ids differ, whatever the pid (the order of the
  // comparisons, 4.2).
  it("a claimed seat's credential, in a listed session reusing its pid: refused", async (t) => {
    const r = await rig(t);
    const credential = await claimedPal(r);
    await r.list([{ session_id: "s8", pid: SESSION_PID }]);
    const reply = await fromInside(r, credential);
    assert.equal((reply["error"] as Record<string, unknown>)?.["code"], "bad_credential");
  });

  // Fails if a session hint naming the same session id under another host kind is taken for
  // the claimed session.
  it("a claimed seat's credential, with another host kind's hint: refused", async (t) => {
    const r = await rig(t);
    const credential = await claimedPal(r);
    const conn = await r.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply({
      credential,
      session_hint: { host: "other-host", session_id: "s5" },
    });
    assert.equal((reply["error"] as Record<string, unknown>)?.["code"], "bad_credential");
  });

  // Fails if the session's own credential stops identifying it once it is handed to its
  // adapter (4.14: the credential and the queue are unchanged; its calls are still the seat's).
  // As the command line connects from inside the session: its credential, its pid (a process
  // of the session), its session hint.
  it("its credential still works from inside it, after the hand-over", async (t) => {
    const r = await rig(t);
    r.table([
      [SESSION_PID, 1, STARTED],
      [4300, SESSION_PID, STARTED],
    ]);
    const hint = { host: "claude-code", session_id: "s9" };
    const u = await r.open({ session_hint: hint });
    const reg = ok(await u.request("seat.register", { name: "tester" }));
    await r.list([{ session_id: "s9", pid: SESSION_PID }]);
    await until(() => r.instance("tester")?.hostPid === SESSION_PID);
    assert.deepEqual(r.instance("tester")?.hostEnv, {}, "its adapter's now");
    const conn = await r.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply({
      credential: reg["credential"],
      pid: 4300,
      session_hint: hint,
    });
    assert.equal(reply["ok"], true, JSON.stringify(reply));
  });

  // Fails if the hand-over does not record the process's start time: a process that later
  // takes over its pid would then be taken for the session (4.2).
  it("handed over: its process's start time kept, a reused pid told apart", async (t) => {
    const r = await rig(t);
    const hint = { host: "claude-code", session_id: "s9" };
    const u = await r.open({ session_hint: hint });
    const reg = ok(await u.request("seat.register", { name: "tester" }));
    await r.list([{ session_id: "s9", pid: SESSION_PID }]);
    await until(() => r.instance("tester")?.hostPid === SESSION_PID);
    assert.notEqual(r.instance("tester")?.hostStart, null);
    // The pid is another process's now (started later), with a command under it.
    r.table([
      [SESSION_PID, 1, LATER],
      [4300, SESSION_PID, LATER],
    ]);
    const conn = await r.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply({ credential: reg["credential"], pid: 4300 });
    assert.equal((reply["error"] as Record<string, unknown>)?.["code"], "bad_credential");
  });

  // Fails if a session registered by its session id is not handed to the adapter once listed:
  // assigned, push and confirms the defaults, take kept, the credential still good, a claimed
  // run log entry with reason assigned.
  it("by its session id", async (t) => {
    const r = await rig(t);
    const u = await r.open({ session_hint: { host: "claude-code", session_id: "s9" } });
    const reg = ok(await u.request("seat.register", { name: "pal" }));
    const before = r.instance("pal");
    assert.equal(before?.hostEnv, null);
    assert.deepEqual(before?.capabilities.take, ["now", "turn", "passive"]);
    await r.list([{ session_id: "s9", pid: 5009 }]);
    const assigned = await r.event("assigned");
    assert.equal(assigned["seat"], "pal");
    const i = r.instance("pal");
    assert.equal(i?.instance, before?.instance, "the same instance");
    assert.deepEqual(i?.capabilities, {
      push: ["now", "turn"],
      take: ["now", "turn", "passive"],
      confirms: false,
    });
    assert.deepEqual(i?.hostEnv, {});
    assert.ok(
      r.store
        .events()
        .some((e) => e.type === "claimed" && e.seat === "pal" && e.reason === "assigned"),
    );
    // Its credential still identifies it.
    await r.open({ credential: reg["credential"] });
  });

  // Fails if a process recorded with its start time is handed over without both matching: by
  // pid alone, a process that took over the pid would be taken for the session.
  it("by its process: pid and start time", async (t) => {
    const r = await rig(t);
    await rebound(r, "bot");
    // The pid now is another process's (started later): not the session; it has exited.
    r.table([[SESSION_PID, 1, LATER]]);
    await r.list([{ session_id: "s1", pid: SESSION_PID }]);
    await until(() => r.instance("bot") === null || r.instance("bot")?.ended !== null);
    assert.ok(!r.store.events().some((e) => e.type === "claimed" && e.reason === "assigned"));
    // Again, the same process this time, not listed when rebound: handed over once listed.
    r.table([[SESSION_PID, 1, STARTED]]);
    await r.list([]);
    await rebound(r, "bot");
    await r.list([{ session_id: "s1", pid: SESSION_PID }]);
    await until(() => r.instance("bot")?.sessionId === "s1");
    assert.deepEqual(r.instance("bot")?.hostEnv, {});
  });

  // Fails if a session another seat has is handed to this one.
  it("not one another seat has", async (t) => {
    const r = await rig(t);
    const ids = r.store.identities;
    const caps = { push: [], take: [], confirms: false };
    const theirs = ids.newInstance("default", "lead", "session", caps, {
      host: "claude-code",
      sessionId: "s7",
      hostPid: null,
      hostStart: null,
    });
    ids.setHost(theirs.seq, { hostEnv: {} });
    ids.newInstance("default", "pal", "session", caps, {
      host: "claude-code",
      sessionId: "s7",
      hostPid: null,
      hostStart: null,
    });
    await r.list([{ session_id: "s7", pid: 5007 }]);
    await r.local.recorded?.check();
    assert.equal(r.instance("pal")?.hostEnv, null);
    assert.equal(r.instance("pal")?.hostPid, null);
  });
});

describe("a recorded process gone (4.14)", () => {
  /** bot rebound to the session; a connection from inside it (pid 4300) takes its message. */
  async function handedThenGone(t: TestContext, confirms: boolean) {
    const r = await rig(t);
    await rebound(r, "bot");
    const seq = r.instance("bot")?.seq as number;
    r.store.identities.updateCapabilities(seq, { confirms });
    r.table([
      [SESSION_PID, 1, STARTED],
      [4300, SESSION_PID, STARTED],
    ]);
    const bot = await r.open({ pid: 4300 });
    ok(await r.op.request("seat.register", { name: "orch" }));
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    const orch = await r.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    const taken = ok(await bot.request("inbox.take", { at: "turn_start" }));
    assert.equal((taken["batches"] as unknown[]).length, 1);
    const before = r.store.messaging.delivery(id, "bot");
    assert.equal(before?.stage, "handed");
    // The session goes, and with it the connection it started.
    r.table([]);
    bot.close();
    await until(() => !r.local.callers.connected("seat", "default", "bot"));
    await r.local.recorded?.check();
    return { r, id, before };
  }

  // Fails if a process gone does not end the instance, or what it was handed and has not
  // confirmed (a host that confirms) is not unconfirmed.
  it("handed, not confirmed: unconfirmed; the instance ended", async (t) => {
    const { r, id } = await handedThenGone(t, true);
    assert.equal(r.store.identities.seat("default", "bot")?.instance?.ended !== null, true);
    assert.equal(r.store.messaging.delivery(id, "bot")?.stage, "unconfirmed");
    const status = ok(await r.op.request("status.get", { seat: "bot" })) as unknown as {
      state: string;
    }[];
    assert.equal(status[0]?.state, "stopped");
  });

  // Fails if what was taken into its turn on a host that cannot confirm (finished when handed)
  // is touched.
  it("taken into its turn, no confirmation to wait for: left finished", async (t) => {
    const { r, id, before } = await handedThenGone(t, false);
    assert.equal(r.store.identities.seat("default", "bot")?.instance?.ended !== null, true);
    assert.deepEqual(r.store.messaging.delivery(id, "bot"), before);
  });

  // Fails if a process table that cannot be read is taken for the process gone, or stops the
  // look at the recorded sessions after it (one known by its session id is still handed over).
  it("no table: it lives; the others are still looked at", async (t) => {
    const r = await rig(t);
    await rebound(r, "bot");
    const u = await r.open({ session_hint: { host: "claude-code", session_id: "s9" } });
    ok(await u.request("seat.register", { name: "pal" }));
    r.table(null);
    await r.list([{ session_id: "s9", pid: 5009 }]);
    await r.local.recorded?.check();
    assert.equal(r.instance("bot")?.ended, null);
    assert.deepEqual(r.instance("pal")?.hostEnv, {});
  });

  // Fails if the instance ends while a connection identified as the seat is still open (one
  // its session started, outliving it: the seat lives, 4.14).
  it("a connection identified as the seat outlives the process: it lives", async (t) => {
    const r = await rig(t);
    await rebound(r, "bot");
    r.table([
      [SESSION_PID, 1, STARTED],
      [4300, SESSION_PID, STARTED],
    ]);
    const bot = await r.open({ pid: 4300 });
    r.table([]);
    await r.local.recorded?.check();
    assert.equal(r.instance("bot")?.ended, null);
    bot.close();
    await until(() => !r.local.callers.connected("seat", "default", "bot"));
    await r.local.recorded?.check();
    assert.notEqual(r.instance("bot")?.ended, null);
  });

  // Fails if what an earlier instance of the seat left handed (awaiting an ack) is unconfirmed
  // when this instance's process goes: only what this one was handed is.
  it("only what this instance was handed", async (t) => {
    const r = await rig(t);
    ok(await r.op.request("seat.register", { name: "orch" }));
    ok(await r.op.request("seat.register", { name: "bot" }));
    const { credential } = r.store.identities.issueCredential("seat", "default", "orch");
    const orch = await r.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    // Handed to the earlier instance, before the later one began, awaiting an ack.
    (r.store as unknown as { db: DatabaseSync }).db
      .prepare(
        `UPDATE deliveries SET stage = 'handed', awaits_ack = 1,
           handed_at = '2026-01-01T00:00:00.000Z' WHERE message_id = ?`,
      )
      .run(id);
    // A later instance: the session's process, recorded.
    r.store.identities.newInstance(
      "default",
      "bot",
      "session",
      { push: [], take: ["now", "turn", "passive"], confirms: true },
      {
        host: "claude-code",
        sessionId: null,
        hostPid: SESSION_PID,
        hostStart: parseLstart(STARTED),
      },
    );
    r.table([]);
    await r.local.recorded?.check();
    assert.notEqual(r.instance("bot")?.ended, null);
    assert.equal(r.store.messaging.delivery(id, "bot")?.stage, "handed", "the earlier one's");
  });

  // Fails if the process table is read more than once when nothing is gone, or at all when
  // nothing is recorded.
  it("ps once, and only when something is recorded", async (t) => {
    const r = await rig(t);
    let before = r.reads();
    await r.local.recorded?.check();
    assert.equal(r.reads(), before, "nothing recorded");
    await rebound(r, "bot");
    before = r.reads();
    await r.local.recorded?.check();
    assert.equal(r.reads(), before + 1);
  });

  // Fails if a shared process table read before the instance was recorded is what judges it
  // gone: a fresh one is read before.
  it("a table older than the instance: read afresh", async (t) => {
    const r = await rig(t, { cached: true });
    r.table([]);
    await r.snapshots.current();
    r.table([[SESSION_PID, 1, STARTED]]);
    r.store.identities.newInstance(
      "default",
      "bot",
      "session",
      { push: [], take: [], confirms: false },
      {
        host: "claude-code",
        sessionId: null,
        hostPid: SESSION_PID,
        hostStart: parseLstart(STARTED),
      },
    );
    await r.local.recorded?.check();
    assert.equal(r.instance("bot")?.ended, null);
  });

  // Fails if the recorded sessions are not looked at on their own (an adapter offline: no list
  // comes), or still after the local process stopped.
  it("looked at every so often, until the local process stops", async (t) => {
    const r = await rig(t, { checkMs: 20 });
    await rebound(r, "bot");
    let ended = 0;
    const launcher = r.local.launcher;
    assert.ok(launcher);
    const poke = launcher.poke.bind(launcher);
    launcher.poke = () => {
      ended++;
      poke();
    };
    const pokesBefore = ended;
    r.table([]);
    await until(() => r.instance("bot")?.ended !== null, 3000);
    // The launcher hears of it (a seat that runs always starts again).
    await until(() => ended > pokesBefore);
    r.local.stop();
    await new Promise((res) => setTimeout(res, 100));
    const log = readFileSync(r.sb.paths.log, "utf8");
    assert.ok(!log.includes("recorded sessions"), log);
  });
});

describe("a recorded session judged to skip confirmation (4.11)", () => {
  // Fails if handing the session to its adapter turns push back on for a seat judged to skip
  // confirmation (it stays off until the instance changes, which this is not).
  it("handed to its adapter: push stays off", async (t) => {
    const r = await rig(t);
    const u = await r.open({ session_hint: { host: "claude-code", session_id: "s9" } });
    const reg = ok(await u.request("seat.register", { name: "pal" }));
    const hook = await r.open({ credential: reg["credential"] });
    ok(
      await hook.request("seat.report", {
        seq: Date.now(),
        observed: { permission_mode: "bypassPermissions" },
      }),
    );
    assert.notEqual(r.instance("pal")?.skipsConfirmation, null);
    await r.list([{ session_id: "s9", pid: 5009 }]);
    await until(() => r.instance("pal")?.hostPid === 5009);
    assert.deepEqual(r.instance("pal")?.capabilities.push, []);
    assert.deepEqual(r.instance("pal")?.reported, { push: ["now", "turn"], confirms: false });
  });
});

describe("rebound by pid to a session its adapter lists (4.14 seat.rebind)", () => {
  // Fails if the seat is not the adapter's at once, as when a session registers.
  it("the adapter's at once", async (t) => {
    const r = await rig(t);
    await r.list([{ session_id: "s1", pid: SESSION_PID }]);
    ok(await r.op.request("seat.register", { name: "bot" }));
    ok(await r.op.request("seat.rebind", { seat: "bot", pid: SESSION_PID }));
    const i = r.instance("bot");
    assert.deepEqual(i?.hostEnv, {});
    assert.equal(i?.sessionId, "s1");
    assert.deepEqual(i?.capabilities, { push: ["now", "turn"], take: [], confirms: false });
    const assigned = await r.event("assigned");
    assert.equal(assigned["seat"], "bot");
  });
});

describe("a seat with no host session whose last connection closes (4.14)", () => {
  /** A harness seat whose host confirms, with a message taken and no ack. */
  /** What bot is registered with: its host confirms. */
  const REGISTERED = { push: [], take: ["now", "turn", "passive"], confirms: true };

  async function harness(t: TestContext) {
    const r = await rig(t);
    const ids = r.store.identities;
    const botCred = ok(
      await r.op.request("seat.register", { name: "bot", capabilities: REGISTERED }),
    )["credential"] as string;
    ok(await r.op.request("seat.register", { name: "orch" }));
    const { credential } = ids.issueCredential("seat", "default", "orch");
    const orch = await r.open({ credential });
    const id = ok(await orch.request("msg.publish", { subject: "seat.bot", body: "x" }))[
      "id"
    ] as string;
    const first = await r.open({ credential: botCred });
    ok(await first.request("inbox.take", { at: "turn_start" }));
    assert.equal(r.store.messaging.delivery(id, "bot")?.stage, "handed");
    return { r, id, botCred, first };
  }

  // Fails if its last connection closing does not end the instance (what it was handed and did
  // not confirm unconfirmed, its state stopped), or the next hello with its credential is not
  // a new instance.
  it("the instance exits; the next hello is a new one", async (t) => {
    const { r, id, botCred, first } = await harness(t);
    const before = r.instance("bot")?.instance;
    first.close();
    await until(() => r.instance("bot")?.ended !== null);
    assert.equal(r.store.messaging.delivery(id, "bot")?.stage, "unconfirmed");
    const status = ok(await r.op.request("status.get", { seat: "bot" })) as unknown as {
      state: string;
    }[];
    assert.equal(status[0]?.state, "stopped");
    await r.open({ credential: botCred });
    const after = r.instance("bot");
    assert.notEqual(after?.instance, before);
    assert.equal(after?.ended, null);
    assert.deepEqual(after?.capabilities, REGISTERED, "what it was registered with");
  });

  // Fails if the next instance starts with what the one before was left with (take expired,
  // push off) rather than what the seat was registered with (4.14).
  it("the next instance: what the seat was registered with", async (t) => {
    const { r, botCred, first } = await harness(t);
    const seq = r.instance("bot")?.seq as number;
    r.store.identities.updateCapabilities(seq, { push: [], take: [], confirms: false });
    first.close();
    await until(() => r.instance("bot")?.ended !== null);
    await r.open({ credential: botCred });
    assert.deepEqual(r.instance("bot")?.capabilities, REGISTERED);
  });

  // Fails if a seat registered with no capabilities does not start over with the defaults.
  it("registered with none: the defaults", async (t) => {
    const r = await rig(t);
    const cred = ok(await r.op.request("seat.register", { name: "plain" }))["credential"] as string;
    const seq = r.instance("plain")?.seq as number;
    const conn = await r.open({ credential: cred });
    r.store.identities.updateCapabilities(seq, { take: [] });
    conn.close();
    await until(() => r.instance("plain")?.ended !== null);
    await r.open({ credential: cred });
    assert.deepEqual(r.instance("plain")?.capabilities, {
      push: [],
      take: ["now", "turn", "passive"],
      confirms: false,
    });
  });

  // Fails if a connection closing while another is still identified as the seat ends it (the
  // taking side's short connection is not the last).
  it("not while another connection is open", async (t) => {
    const { r, id, botCred, first } = await harness(t);
    const other = await r.open({ credential: botCred });
    first.close();
    await until(() => r.local.callers.connected("seat", "default", "bot"));
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(r.instance("bot")?.ended, null);
    assert.equal(r.store.messaging.delivery(id, "bot")?.stage, "handed");
    other.close();
    await until(() => r.instance("bot")?.ended !== null);
  });

  // Fails if a connection of an earlier instance closing (the seat registered again: it was
  // told caller_changed) ends the instance that replaced it.
  it("an earlier instance's connection closing: the current one stays", async (t) => {
    const { r, first } = await harness(t);
    ok(await r.op.request("seat.register", { name: "bot" }));
    const current = r.instance("bot")?.instance;
    await first.next((f) => f["id"] === null);
    first.close();
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(r.instance("bot")?.instance, current);
    assert.equal(r.instance("bot")?.ended, null);
  });

  // Fails if the local process stopping (its connections closing) ends the seats' instances:
  // a restart marks what is unfinished instead, and the seat is the same one after it.
  it("not when the local process stops", async (t) => {
    const { r } = await harness(t);
    const seq = r.instance("bot")?.seq as number;
    r.local.stop();
    await new Promise((res) => setTimeout(res, 100));
    const store = Store.open(r.sb.paths.store);
    t.after(() => store.close());
    assert.equal(store.identities.instance(seq)?.ended, null);
  });

  // Fails if a seat whose instance is a recorded session is judged by its connections: it lives
  // while its process does, whatever connections come and go (here, recorded by pid only).
  it("a recorded session is not judged by its connections", async (t) => {
    const r = await rig(t);
    const ids = r.store.identities;
    ids.newInstance(
      "default",
      "bot",
      "session",
      { push: [], take: ["now", "turn", "passive"], confirms: false },
      { host: null, sessionId: null, hostPid: SESSION_PID, hostStart: parseLstart(STARTED) },
    );
    const { credential } = ids.issueCredential("seat", "default", "bot");
    const conn = await r.open({ credential });
    conn.close();
    await until(() => !r.local.callers.connected("seat", "default", "bot"));
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(r.instance("bot")?.ended, null);
  });

  // Fails if a hello with the credential of a seat whose ended instance was a host session gets
  // a new instance with no session: only a seat with no host session starts over by hello.
  it("a hello does not start over a seat whose instance was a host session", async (t) => {
    const r = await rig(t);
    const u = await r.open({ session_hint: { host: "claude-code", session_id: "s9" } });
    const reg = ok(await u.request("seat.register", { name: "pal" }));
    const ended = r.instance("pal");
    r.store.identities.endInstance(ended?.seq as number);
    await r.open({ credential: reg["credential"] });
    assert.equal(r.instance("pal")?.instance, ended?.instance);
  });

  // Fails if a hello refused at its last check (its credential revoked while it was being
  // identified) has started the seat's next instance all the same.
  it("a hello refused at its last check starts nothing", async (t) => {
    const { r, botCred, first } = await harness(t);
    first.close();
    await until(() => r.instance("bot")?.ended !== null);
    const ended = r.instance("bot")?.instance;
    r.whilePs(() => r.store.identities.revokeSeatCredentials("default", "bot"));
    const conn = await r.sb.raw();
    t.after(() => conn.close());
    const reply = await conn.helloReply({ credential: botCred, pid: 4300 });
    assert.equal((reply["error"] as Record<string, unknown>)?.["code"], "bad_credential");
    assert.equal(r.instance("bot")?.instance, ended, "no new instance");
  });
});
